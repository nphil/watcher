"""The one-time move from Kestrel (domain `kestrel`) to Watcher, inside a real Home Assistant.

A Kestrel installation has one config entry, one service device, 11 entities of its own (5 event, 4 image,
2 binary_sensor), the Marketplace's `update` entity for the Kestrel repository (not ours, so 12 rows in all)
and some saved data. After Watcher sets up, the entities must be the same registry rows under the
`watcher` integration (same registry id, so area, labels, name and disabled state follow), the entity
ids start `watcher_`, the saved data is carried over, and the old entry is gone.
"""

from __future__ import annotations

import shutil
from pathlib import Path
from typing import Any
from unittest.mock import patch

import pytest
from homeassistant.config_entries import ConfigEntryState, ConfigFlow
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import ConfigEntryNotReady
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.helpers import area_registry as ar
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.storage import Store
from homeassistant.setup import async_setup_component

try:  # Home Assistant 2026.11 and later
    from pytest_homeassistant.common import MockConfigEntry, MockModule, mock_config_flow, mock_integration, mock_platform
except ImportError:  # the discontinued harness, still needed for 2026.10
    from pytest_homeassistant_custom_component.common import MockConfigEntry, MockModule, mock_config_flow, mock_integration, mock_platform

from custom_components.watcher.client import WatcherApiError
from custom_components.watcher.const import CONF_API_KEY, CONF_URL, DOMAIN
from custom_components.watcher.migration import async_take_over_kestrel

UNIQUE_ID = "watcher-test-entry"  # the config_entry fixture's unique id: the hash of the key, in real life
OLD_URL = "http://scrypted.test:11080/endpoint/@nphil/kestrel/public"
NEW_URL = "http://scrypted.test:11080/endpoint/@nphil/watcher/public"

# (entity domain, old unique id, old entity id object, original name)
OLD_ENTITIES = [
    ("event", "kestrel_front_yard_animal", "kestrel_front_yard_animal", "Front Yard animal"),
    ("event", "kestrel_front_yard_person", "kestrel_front_yard_person", "Front Yard person"),
    ("event", "kestrel_back_garden_animal", "kestrel_back_garden_animal", "Back Garden animal"),
    ("event", "kestrel_back_garden_person", "kestrel_back_garden_person", "Back Garden person"),
    ("event", "kestrel_heard_animal", "kestrel_heard_animal", "Heard animal"),
    ("image", "kestrel_front_yard_latest_animal", "kestrel_front_yard_latest_animal", "Front Yard latest animal"),
    ("image", "kestrel_front_yard_latest_person", "kestrel_front_yard_latest_person", "Front Yard latest person"),
    ("image", "kestrel_back_garden_latest_animal", "kestrel_back_garden_latest_animal", "Back Garden latest animal"),
    ("image", "kestrel_back_garden_latest_person", "kestrel_back_garden_latest_person", "Back Garden latest person"),
    ("binary_sensor", "kestrel_connection", "kestrel_connection", "Connection"),
    ("binary_sensor", "kestrel_birdnet_link", "kestrel_birdnet_go_link", "BirdNET-Go link"),
]


@pytest.fixture
def old_entry(hass: HomeAssistant) -> MockConfigEntry:
    entry = MockConfigEntry(
        domain="kestrel",
        title="Kestrel",
        data={CONF_URL: OLD_URL, CONF_API_KEY: "test-key-0123456789"},
        options={"poll_timeout": 45, "audio_url": "http://audio.test:8080", "audio_key": "audio-key"},
        unique_id=UNIQUE_ID,
    )
    entry.add_to_hass(hass)
    return entry


@pytest.fixture
def kestrel_registry(hass: HomeAssistant, old_entry: MockConfigEntry) -> dict[str, Any]:
    """What a Kestrel 1.x installation leaves in the registries: 11 of its entities, its device, and the Marketplace's update entity."""
    device = dr.async_get(hass).async_get_or_create(
        config_entry_id=old_entry.entry_id,
        identifiers={("kestrel", UNIQUE_ID)},
        name="Kestrel",
        manufacturer="Kestrel",
    )
    registry = er.async_get(hass)
    ids: dict[str, str] = {}
    for domain, unique_id, object_id, name in OLD_ENTITIES:
        entity = registry.async_get_or_create(
            domain,
            "kestrel",
            unique_id,
            config_entry=old_entry,
            device_id=device.id,
            suggested_object_id=object_id,
            original_name=name,
        )
        assert entity.entity_id == f"{domain}.{object_id}"
        ids[unique_id] = entity.id
    # Customisations that must follow the entity: an area, a user-chosen name, a disabled entity.
    area = ar.async_get(hass).async_create("Garden")
    registry.async_update_entity("event.kestrel_front_yard_animal", area_id=area.id, name="Garden animals")
    registry.async_update_entity("image.kestrel_back_garden_latest_person", disabled_by=er.RegistryEntryDisabler.USER)

    marketplace = MockConfigEntry(domain="marketplace", title="Marketplace")
    marketplace.add_to_hass(hass)
    update = registry.async_get_or_create(
        "update",
        "marketplace",
        "nphil/kestrel",
        config_entry=marketplace,
        suggested_object_id="kestrel_update",
    )
    assert update.entity_id == "update.kestrel_update"
    ids["update"] = update.id
    return {"ids": ids, "device_id": device.id, "area_id": area.id}


async def _set_up(hass: HomeAssistant, entry: MockConfigEntry) -> None:
    assert await async_setup_component(hass, "http", {})
    entry.add_to_hass(hass)
    with (
        patch("homeassistant.components.frontend.add_extra_js_url"),
        patch("homeassistant.components.panel_custom.async_register_panel"),
    ):
        assert await hass.config_entries.async_setup(entry.entry_id)
        await hass.async_block_till_done()


def _snapshot(hass: HomeAssistant) -> dict[str, tuple[Any, ...]]:
    return {
        entry.id: (entry.entity_id, entry.platform, entry.unique_id, entry.config_entry_id, entry.device_id, entry.area_id, entry.name, entry.disabled_by)
        for entry in er.async_get(hass).entities.values()
    }


async def test_takeover_keeps_registry_ids_and_renames_everything(
    hass: HomeAssistant,
    config_entry: MockConfigEntry,
    plugin: None,
    old_entry: MockConfigEntry,
    kestrel_registry: dict[str, Any],
) -> None:
    ids = kestrel_registry["ids"]
    await _set_up(hass, config_entry)

    registry = er.async_get(hass)
    by_id = {entry.id: entry for entry in registry.entities.values()}
    for domain, unique_id, object_id, _name in OLD_ENTITIES:
        moved = by_id[ids[unique_id]]  # the SAME registry row
        assert moved.platform == DOMAIN
        assert moved.unique_id == unique_id.replace("kestrel_", "watcher_", 1)
        assert moved.config_entry_id == config_entry.entry_id
        assert moved.entity_id == f"{domain}.{object_id.replace('kestrel_', 'watcher_', 1)}"
        assert moved.device_id == kestrel_registry["device_id"]  # still the same device row
    assert by_id[ids["kestrel_birdnet_link"]].entity_id == "binary_sensor.watcher_birdnet_go_link"

    # Customisations followed the rows.
    assert by_id[ids["kestrel_front_yard_animal"]].area_id == kestrel_registry["area_id"]
    assert by_id[ids["kestrel_front_yard_animal"]].name == "Garden animals"
    assert by_id[ids["kestrel_back_garden_latest_person"]].disabled_by is er.RegistryEntryDisabler.USER

    # Nothing is left under the old name, and the Marketplace's update entity was not touched.
    assert not [entry for entry in registry.entities.values() if entry.platform == "kestrel"]
    update = by_id[ids["update"]]
    assert (update.entity_id, update.platform, update.unique_id) == ("update.kestrel_update", "marketplace", "nphil/kestrel")

    # The device is the same row, now Watcher's, and the old entry is gone.
    device = dr.async_get(hass).async_get(kestrel_registry["device_id"])
    assert device is not None
    assert device.identifiers == {(DOMAIN, UNIQUE_ID)}
    assert device.config_entry_id == config_entry.entry_id
    assert hass.config_entries.async_entries("kestrel") == []
    assert hass.config_entries.async_get_entry(old_entry.entry_id) is None

    # Home Assistant now serves the new entities.
    assert hass.states.get("event.watcher_front_yard_animal") is not None
    assert hass.states.get("event.kestrel_front_yard_animal") is None


async def test_saved_data_is_carried_over(
    hass: HomeAssistant,
    config_entry: MockConfigEntry,
    plugin: None,
    old_entry: MockConfigEntry,
    kestrel_registry: dict[str, Any],
) -> None:
    await Store(hass, 1, f"kestrel.announced.{old_entry.entry_id}").async_save({"visits": ["v1", "v2"]})
    await Store(hass, 1, "kestrel.reference_photos").async_save({"photos": {"x": 1}})
    storage = hass.config.path(".storage")
    old_dir = Path(storage, "kestrel_reference")
    new_dir = Path(storage, f"{DOMAIN}_reference")
    shutil.rmtree(new_dir, ignore_errors=True)  # the harness's config folder is shared between tests
    old_dir.mkdir(parents=True)
    (old_dir / "xc-1.mp3").write_bytes(b"audio")
    (old_dir / "xc-2.mp3").write_bytes(b"old copy")
    new_dir.mkdir()
    (new_dir / "xc-2.mp3").write_bytes(b"newer copy")  # a file Watcher already downloaded wins

    await _set_up(hass, config_entry)

    assert await Store(hass, 1, f"{DOMAIN}.announced.{config_entry.entry_id}").async_load() == {"visits": ["v1", "v2"]}
    assert await Store(hass, 1, f"{DOMAIN}.reference_photos").async_load() == {"photos": {"x": 1}}
    assert await Store(hass, 1, f"kestrel.announced.{old_entry.entry_id}").async_load() is None
    assert await Store(hass, 1, "kestrel.reference_photos").async_load() is None
    assert (new_dir / "xc-1.mp3").read_bytes() == b"audio"
    assert (new_dir / "xc-2.mp3").read_bytes() == b"newer copy"
    assert not old_dir.exists()
    shutil.rmtree(new_dir, ignore_errors=True)


async def test_running_it_again_changes_nothing(
    hass: HomeAssistant,
    config_entry: MockConfigEntry,
    plugin: None,
    old_entry: MockConfigEntry,
    kestrel_registry: dict[str, Any],
) -> None:
    await _set_up(hass, config_entry)
    before = _snapshot(hass)

    assert await async_take_over_kestrel(hass, config_entry) is False
    with (
        patch("homeassistant.components.frontend.add_extra_js_url"),
        patch("homeassistant.components.panel_custom.async_register_panel"),
    ):
        assert await hass.config_entries.async_reload(config_entry.entry_id)
        await hass.async_block_till_done()

    assert _snapshot(hass) == before
    assert len(before) == 12


async def test_a_fresh_install_has_nothing_to_move(hass: HomeAssistant, config_entry: MockConfigEntry, plugin: None) -> None:
    await _set_up(hass, config_entry)
    registry = er.async_get(hass)
    assert await async_take_over_kestrel(hass, config_entry) is False
    assert {entry.platform for entry in registry.entities.values()} == {DOMAIN}
    assert all(entry.unique_id.startswith("watcher_") for entry in registry.entities.values())
    assert hass.config_entries.async_entries("kestrel") == []


class OldKestrelFlow(ConfigFlow):
    """Stands in for the old integration's config flow, so its entry can be set up for real."""

    VERSION = 1


@pytest.fixture
def old_kestrel_flow():
    with mock_config_flow("kestrel", OldKestrelFlow):
        yield


async def _start_old_kestrel(hass: HomeAssistant, old_entry: MockConfigEntry, *, unload_ok: bool = True) -> None:
    """Run the old Kestrel integration for real (its code was not removed before the restart)."""

    async def setup_entry(hass: HomeAssistant, entry: Any) -> None:
        return None

    async def unload_entry(hass: HomeAssistant, entry: Any) -> None:
        if not unload_ok:
            raise RuntimeError("the old integration cannot stop")

    mock_integration(hass, MockModule("kestrel", async_setup_entry=setup_entry, async_unload_entry=unload_entry))
    mock_platform(hass, "kestrel.config_flow", None)
    assert await hass.config_entries.async_setup(old_entry.entry_id)
    assert old_entry.state is ConfigEntryState.LOADED


async def test_a_still_installed_kestrel_is_stopped_and_taken_over(
    hass: HomeAssistant,
    old_kestrel_flow: None,
    config_entry: MockConfigEntry,
    plugin: None,
    old_entry: MockConfigEntry,
    kestrel_registry: dict[str, Any],
) -> None:
    """The old code may still be installed: its running entry is unloaded (not disabled), then everything moves as usual."""
    await _start_old_kestrel(hass, old_entry)
    await _set_up(hass, config_entry)

    assert hass.config_entries.async_entries("kestrel") == []
    registry = er.async_get(hass)
    assert registry.async_get("event.watcher_front_yard_animal").id == kestrel_registry["ids"]["kestrel_front_yard_animal"]
    # Stopping the old entry must not leave the entities disabled by their (removed) config entry.
    assert [entry.entity_id for entry in registry.entities.values() if entry.disabled_by is er.RegistryEntryDisabler.CONFIG_ENTRY] == []
    assert registry.async_get("image.watcher_back_garden_latest_person").disabled_by is er.RegistryEntryDisabler.USER
    assert registry.async_get("event.watcher_front_yard_animal").disabled_by is None
    assert hass.states.get("event.watcher_front_yard_animal") is not None


async def test_the_takeover_waits_when_the_old_entry_will_not_stop(
    hass: HomeAssistant,
    old_kestrel_flow: None,
    config_entry: MockConfigEntry,
    plugin: None,
    old_entry: MockConfigEntry,
    kestrel_registry: dict[str, Any],
) -> None:
    """If Kestrel cannot be stopped nothing is moved and Watcher retries, so no entity ends up half-moved or duplicated."""
    await _start_old_kestrel(hass, old_entry, unload_ok=False)
    before = _snapshot(hass)
    config_entry.add_to_hass(hass)
    with (
        patch("homeassistant.components.frontend.add_extra_js_url"),
        patch("homeassistant.components.panel_custom.async_register_panel"),
        pytest.raises(ConfigEntryNotReady),
    ):
        await async_take_over_kestrel(hass, config_entry)
    assert _snapshot(hass) == before
    assert hass.config_entries.async_get_entry(old_entry.entry_id) is not None


async def test_the_flow_offers_the_takeover_and_copies_the_connection(
    hass: HomeAssistant,
    plugin: None,
    old_entry: MockConfigEntry,
    kestrel_registry: dict[str, Any],
) -> None:
    assert await async_setup_component(hass, "http", {})
    result = await hass.config_entries.flow.async_init(DOMAIN, context={"source": "user"})
    assert result["type"] is FlowResultType.FORM
    assert result["step_id"] == "takeover"
    assert NEW_URL in result["description_placeholders"]["url"]

    with (
        patch("homeassistant.components.frontend.add_extra_js_url"),
        patch("homeassistant.components.panel_custom.async_register_panel"),
    ):
        result = await hass.config_entries.flow.async_configure(result["flow_id"], {})
        await hass.async_block_till_done()
    assert result["type"] is FlowResultType.CREATE_ENTRY
    entry = result["result"]
    assert entry.unique_id == UNIQUE_ID
    assert entry.data == {CONF_URL: NEW_URL, CONF_API_KEY: "test-key-0123456789"}
    assert entry.options == dict(old_entry.options)
    assert entry.state is ConfigEntryState.LOADED
    assert hass.config_entries.async_entries("kestrel") == []
    assert hass.states.get("event.watcher_front_yard_animal") is not None


async def test_the_flow_keeps_kestrel_when_the_new_plugin_does_not_answer(
    hass: HomeAssistant,
    old_entry: MockConfigEntry,
    kestrel_registry: dict[str, Any],
) -> None:
    async def down(self: Any) -> list[dict[str, Any]]:
        raise WatcherApiError("down", status=None)

    result = await hass.config_entries.flow.async_init(DOMAIN, context={"source": "user"})
    with patch("custom_components.watcher.client.WatcherClient.async_get_cameras", down):
        result = await hass.config_entries.flow.async_configure(result["flow_id"], {})
    assert result["type"] is FlowResultType.FORM
    assert result["errors"] == {"base": "cannot_connect"}
    assert hass.config_entries.async_entries(DOMAIN) == []
    assert hass.config_entries.async_get_entry(old_entry.entry_id) is not None
