"""People inside a real Home Assistant: the per-camera person entities, the announcements, and the websocket commands the panel uses.

The plugin is replaced by `FakePlugin`, which answers the `people/*` routes from a table and hands over events when a test pushes them.
"""

from __future__ import annotations

import asyncio
from collections.abc import Callable, Iterator
from typing import Any
from unittest.mock import patch

import pytest
from homeassistant.components import image as image_component
from homeassistant.core import HomeAssistant
from homeassistant.helpers import entity_registry as er
from homeassistant.setup import async_setup_component

from custom_components.watcher.client import WatcherApiError, WatcherClient
from custom_components.watcher.const import DOMAIN
from custom_components.watcher.people_events import (
    is_people_changed,
    person_event_attributes,
    person_event_type,
    person_visit_from_event,
)

try:  # Home Assistant 2026.11 and later
    from pytest_homeassistant.common import MockConfigEntry
except ImportError:  # the discontinued harness, still needed for 2026.10
    from pytest_homeassistant_custom_component.common import MockConfigEntry

FRONT = {"key": "front_door", "name": "Front door", "enabled": True, "alert": "off"}
BACK = {"key": "back_door", "name": "Back door", "enabled": False, "alert": "off"}


def person_visit(visit_id: str, camera: str = "front_door", name: str | None = "Alex") -> dict[str, Any]:
    return {
        "id": visit_id, "camera": camera, "cameraName": camera, "startedAt": 1, "personName": name, "known": name is not None,
        "reason": None if name else "no_match", "confidence": 0.9 if name else None, "notify": True,
        "photo": f"people/media/person_photo/{visit_id}",
    }


class FakePlugin:
    """What the Watcher plugin answers on its `people/*` routes, and the events it publishes."""

    def __init__(self) -> None:
        self.cameras: list[dict[str, Any]] = [dict(FRONT), dict(BACK)]
        self.has_people = True
        self.calls: list[tuple[str, str, dict[str, Any] | None, Any]] = []
        self.replies: dict[tuple[str, str], Any] = {}
        self.media_calls: list[tuple[str, str]] = []
        self._events: asyncio.Queue[list[dict[str, Any]]] = asyncio.Queue()
        self._seq = 10

    def push(self, *events: dict[str, Any]) -> None:
        self._events.put_nowait(list(events))

    async def request(self, method: str, path: str, **kwargs: Any) -> Any:
        params, body = kwargs.get("params"), kwargs.get("json")
        if path.startswith("events"):
            if params and params.get("timeout") == 0:  # the first run's look at what happened before: old visits that must stay quiet
                return {"seq": self._seq, "events": [{"type": "person_visit_new", "data": person_visit("visit-before-start")}]}
            events = await self._events.get()
            self._seq += 1
            return {"seq": self._seq, "events": events}
        self.calls.append((method, path, params, body))
        if path.startswith("people/") and not self.has_people:
            raise WatcherApiError("not found", status=404)
        if path == "people/cameras" and method == "GET":
            return {"cameras": self.cameras}
        return self.replies.get((method, path), {"ok": True})


@pytest.fixture
def fake() -> FakePlugin:
    return FakePlugin()


@pytest.fixture
def plugin(fake: FakePlugin) -> Iterator[None]:
    async def get_cameras(self: Any) -> list[dict[str, Any]]:
        return [{"id": "cam1", "name": "Front Yard", "wildlife": True}]

    async def nothing(*args: Any, **kwargs: Any) -> None:
        return None

    async def media_bytes(self: Any, kind: str, media_id: str) -> bytes:
        fake.media_calls.append((kind, media_id))
        return b"\xff\xd8person"

    async def request(self: Any, method: str, path: str, **kwargs: Any) -> Any:
        return await fake.request(method, path, **kwargs)

    with (
        patch("custom_components.watcher.client.WatcherClient.async_get_cameras", get_cameras),
        patch("custom_components.watcher.client.WatcherClient.async_request", request),
        patch("custom_components.watcher.client.WatcherClient.async_get_media_bytes", media_bytes),
        patch("custom_components.watcher.coordinator.WatcherCoordinator._async_load_species_map", nothing),
    ):
        yield


def _unique_ids(hass: HomeAssistant, entry: MockConfigEntry, domain: str) -> set[str]:
    return {entity.unique_id for entity in er.async_entries_for_config_entry(er.async_get(hass), entry.entry_id) if entity.domain == domain}


def _entity_id(hass: HomeAssistant, domain: str, unique_id: str) -> str:
    entity_id = er.async_get(hass).async_get_entity_id(domain, DOMAIN, unique_id)
    assert entity_id is not None, f"no {domain} entity {unique_id}"
    return entity_id


async def _settle(hass: HomeAssistant) -> None:
    for _ in range(3):
        await asyncio.sleep(0)
        await hass.async_block_till_done()


# ---- entities ------------------------------------------------------------------------------------------------------------------------


async def test_person_entities_exist_only_for_the_cameras_people_is_on_for(hass: HomeAssistant, setup_watcher, fake: FakePlugin) -> None:
    assert _unique_ids(hass, setup_watcher, "event") >= {"watcher_front_door_person"}
    assert "watcher_back_door_person" not in _unique_ids(hass, setup_watcher, "event")
    assert _unique_ids(hass, setup_watcher, "image") >= {"watcher_front_door_latest_person"}
    assert "watcher_back_door_latest_person" not in _unique_ids(hass, setup_watcher, "image")


async def test_a_camera_switched_on_later_gets_its_entities_when_the_plugin_says_people_changed(hass: HomeAssistant, setup_watcher, fake: FakePlugin) -> None:
    fake.cameras = [dict(FRONT), {**BACK, "enabled": True}]
    fake.push({"type": "people_changed", "data": {}})
    await _settle(hass)
    assert "watcher_back_door_person" in _unique_ids(hass, setup_watcher, "event")
    assert "watcher_back_door_latest_person" in _unique_ids(hass, setup_watcher, "image")


async def test_a_plugin_without_people_leaves_the_rest_of_watcher_working(hass: HomeAssistant, config_entry: MockConfigEntry, plugin: None, fake: FakePlugin) -> None:
    fake.has_people = False
    assert await async_setup_component(hass, "http", {})
    config_entry.add_to_hass(hass)
    with patch("homeassistant.components.frontend.add_extra_js_url"), patch("homeassistant.components.panel_custom.async_register_panel"):
        assert await hass.config_entries.async_setup(config_entry.entry_id)
        await hass.async_block_till_done()
    assert hass.states.get("binary_sensor.watcher_connection").state == "on"
    assert not any("person" in unique_id for unique_id in _unique_ids(hass, config_entry, "event"))


async def test_a_person_visit_fires_the_cameras_event_once(hass: HomeAssistant, setup_watcher, fake: FakePlugin) -> None:
    entity_id = _entity_id(hass, "event", "watcher_front_door_person")
    fired: list[Any] = []
    hass.bus.async_listen("state_changed", lambda event: fired.append(event.data["new_state"]) if event.data["entity_id"] == entity_id else None)

    fake.push({"type": "person_visit_new", "data": person_visit("visit-1")})
    await _settle(hass)
    state = hass.states.get(entity_id)
    assert state.attributes["event_type"] == "known"
    assert state.attributes["who"] == "Alex"
    assert state.attributes["visit_id"] == "visit-1"
    assert state.attributes["notify"] is True
    first = state.state

    fake.push({"type": "person_visit_new", "data": person_visit("visit-1")}, {"type": "person_visit_updated", "data": person_visit("visit-1", name="Sam")})
    await _settle(hass)
    assert hass.states.get(entity_id).state == first, "the same visit never fires twice, and an update is not an announcement"
    assert hass.states.get(entity_id).attributes["who"] == "Alex"


async def test_an_unnamed_visit_fires_unknown_and_another_cameras_visit_fires_nothing_here(hass: HomeAssistant, setup_watcher, fake: FakePlugin) -> None:
    entity_id = _entity_id(hass, "event", "watcher_front_door_person")
    fake.push({"type": "person_visit_new", "data": person_visit("visit-2", name=None)}, {"type": "person_visit_new", "data": person_visit("visit-3", camera="back_door")})
    await _settle(hass)
    state = hass.states.get(entity_id)
    assert state.attributes["event_type"] == "unknown"
    assert state.attributes["who"] is None
    assert state.attributes["reason"] == "no_match"
    assert state.attributes["visit_id"] == "visit-2"


async def test_visits_from_before_the_first_start_are_not_announced(hass: HomeAssistant, setup_watcher, fake: FakePlugin) -> None:
    entity_id = _entity_id(hass, "event", "watcher_front_door_person")
    assert hass.states.get(entity_id).attributes.get("event_type") is None
    fake.push({"type": "person_visit_new", "data": person_visit("visit-before-start")})
    await _settle(hass)
    assert hass.states.get(entity_id).attributes.get("event_type") is None


async def test_the_latest_person_image_is_the_plugins_picture_for_that_camera(hass: HomeAssistant, setup_watcher, fake: FakePlugin) -> None:
    entity_id = _entity_id(hass, "image", "watcher_front_door_latest_person")
    image = await image_component.async_get_image(hass, entity_id)
    assert image.content == b"\xff\xd8person"
    assert ("person_camera", "front_door") in fake.media_calls


# ---- websocket commands -------------------------------------------------------------------------------------------------------------

COMMANDS: list[tuple[dict[str, Any], str, str, dict[str, Any] | None, Any]] = [
    ({"type": "watcher/people/status"}, "GET", "people/status", None, None),
    ({"type": "watcher/people/cameras"}, "GET", "people/cameras", None, None),
    ({"type": "watcher/people/camera/set", "camera": "front_door", "alert": "known", "enabled": True}, "POST", "people/cameras/front_door", None, {"alert": "known", "enabled": True}),
    ({"type": "watcher/people/settings/get"}, "GET", "people/settings", None, None),
    ({"type": "watcher/people/settings/set", "settings": {"nightNaming": True, "threshold": 0.5}}, "POST", "people/settings", None, {"nightNaming": True, "threshold": 0.5}),
    ({"type": "watcher/people/visits", "camera": "front_door", "who": "known", "limit": 24, "unreviewed": True, "before": 99}, "GET", "people/visits", {"camera": "front_door", "who": "known", "limit": 24, "unreviewed": "1", "before": 99}, None),
    ({"type": "watcher/people/visit", "visit_id": "v 1"}, "GET", "people/visits/v%201", None, None),
    ({"type": "watcher/people/teach", "visit_id": "v1", "action": "person", "person_id": "p1", "face_id": "f1"}, "POST", "people/visits/v1/teach", None, {"action": "person", "personId": "p1", "faceId": "f1"}),
    ({"type": "watcher/people/teach", "visit_id": "v1", "action": "new_person", "name": "Casey"}, "POST", "people/visits/v1/teach", None, {"action": "new_person", "name": "Casey"}),
    ({"type": "watcher/people/teach", "visit_id": "v1", "action": "not_face"}, "POST", "people/visits/v1/teach", None, {"action": "not_face"}),
    ({"type": "watcher/people/visit/delete", "visit_id": "v1"}, "POST", "people/visits/v1/delete", None, None),
    ({"type": "watcher/people/persons"}, "GET", "people/persons", None, None),
    ({"type": "watcher/people/person", "person_id": "p1"}, "GET", "people/persons/p1", None, None),
    ({"type": "watcher/people/person/create", "name": "Casey"}, "POST", "people/persons", None, {"name": "Casey"}),
    ({"type": "watcher/people/person/rename", "person_id": "p1", "name": "Alexandra"}, "POST", "people/persons/p1/rename", None, {"name": "Alexandra"}),
    ({"type": "watcher/people/person/merge", "person_id": "p1", "into": "p2"}, "POST", "people/persons/p1/merge", None, {"into": "p2"}),
    ({"type": "watcher/people/person/delete", "person_id": "p1"}, "POST", "people/persons/p1/delete", None, None),
    ({"type": "watcher/people/photo/delete", "photo_id": "ph1"}, "POST", "people/photos/ph1/delete", None, None),
]


@pytest.mark.parametrize(("message", "method", "path", "params", "body"), COMMANDS, ids=[f"{m['type'].split('people/')[1]}-{i}" for i, (m, *_rest) in enumerate(COMMANDS)])
async def test_each_command_goes_to_its_plugin_route(hass: HomeAssistant, hass_ws_client: Callable[..., Any], setup_watcher, fake: FakePlugin, message, method, path, params, body) -> None:
    client = await hass_ws_client(hass)
    fake.calls.clear()
    await client.send_json({"id": 1, **message})
    response = await client.receive_json()
    assert response["success"], response
    assert fake.calls[-1] == (method, path, params, body)


async def test_pictures_and_clips_in_an_answer_become_signed_links(hass: HomeAssistant, hass_ws_client: Callable[..., Any], setup_watcher, fake: FakePlugin) -> None:
    fake.replies[("GET", "people/visits")] = {"visits": [{**person_visit("v1"), "clip": "people/media/person_clip/v1", "clipState": "ready"}]}
    fake.replies[("GET", "people/persons/p1")] = {"person": {"id": "p1", "name": "Alex"}, "photos": [{"id": "ph1", "image": "people/media/person_ref/ph1"}]}
    client = await hass_ws_client(hass)
    await client.send_json({"id": 1, "type": "watcher/people/visits"})
    visit = (await client.receive_json())["result"]["visits"][0]
    assert visit["photo"].startswith("/api/watcher/media/person_photo/v1?authSig=")
    assert visit["clip"].startswith("/api/watcher/media/person_clip/v1?authSig=")
    await client.send_json({"id": 2, "type": "watcher/people/person", "person_id": "p1"})
    photo = (await client.receive_json())["result"]["photos"][0]
    assert photo["image"].startswith("/api/watcher/media/person_ref/ph1?authSig=")


@pytest.mark.parametrize(
    "message",
    [
        {"type": "watcher/people/camera/set", "camera": "front_door", "alert": "sometimes"},
        {"type": "watcher/people/teach", "visit_id": "v1", "action": "adopt"},
        {"type": "watcher/people/settings/set", "settings": {"threshold": 5}},
        {"type": "watcher/people/visits", "limit": 1000},
    ],
)
async def test_a_bad_request_is_refused_before_it_reaches_the_plugin(hass: HomeAssistant, hass_ws_client: Callable[..., Any], setup_watcher, fake: FakePlugin, message) -> None:
    client = await hass_ws_client(hass)
    fake.calls.clear()
    await client.send_json({"id": 1, **message})
    response = await client.receive_json()
    assert response["success"] is False
    assert response["error"]["code"] == "invalid_format"
    assert fake.calls == []


async def test_a_plugin_error_reaches_the_panel_as_an_error(hass: HomeAssistant, hass_ws_client: Callable[..., Any], setup_watcher, fake: FakePlugin) -> None:
    fake.has_people = False
    client = await hass_ws_client(hass)
    await client.send_json({"id": 1, "type": "watcher/people/status"})
    response = await client.receive_json()
    assert response["success"] is False


# ---- the small pure parts -----------------------------------------------------------------------------------------------------------


def test_only_person_visit_new_is_an_announcement() -> None:
    visit = person_visit("v1")
    assert person_visit_from_event({"type": "person_visit_new", "data": visit}) == visit
    assert person_visit_from_event({"type": "person_visit_updated", "data": visit}) is None
    assert person_visit_from_event({"type": "person_visit_new", "data": "nope"}) is None
    assert is_people_changed({"type": "people_changed"}) and not is_people_changed({"type": "camera"}) and not is_people_changed(None)


def test_the_event_says_known_only_for_a_named_visit() -> None:
    assert person_event_type(person_visit("v1")) == "known"
    assert person_event_type({**person_visit("v1"), "known": "yes"}) == "unknown"
    assert person_event_attributes(person_visit("v2", name=None), "Front door") == {
        "who": None, "known": False, "confidence": None, "visit_id": "v2", "camera": "Front door", "reason": "no_match", "notify": True,
    }


def test_person_media_kinds_have_plugin_routes_and_others_are_refused() -> None:
    client = WatcherClient(None, "http://watcher.test:10443", "key-0123456789")  # type: ignore[arg-type]
    for kind in ("person_photo", "person_face", "person_ref", "person_camera", "person_clip"):
        assert client.media_url(kind, "a b") == f"http://watcher.test:10443/people/media/{kind}/a%20b"
    with pytest.raises(WatcherApiError):
        client.media_url("person_secret", "x")
