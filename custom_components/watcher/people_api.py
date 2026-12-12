"""Home Assistant websocket commands for People: the panel's whole view of the plugin's `people/*` routes."""

from __future__ import annotations

from typing import Any
from urllib.parse import quote

import voluptuous as vol
from homeassistant.components import websocket_api
from homeassistant.core import HomeAssistant

from .websocket_api import _async_api_call

ALERT_CHOICES = ("off", "known", "unknown", "all")
TEACH_ACTIONS = ("person", "new_person", "not_face", "unknown")


def _id(value: str) -> str:
    return quote(value, safe="")


def _command(schema: dict[Any, Any], method: str, path: Any, body: Any = None, params: Any = None) -> Any:
    """Build one command that forwards to a plugin route. `path`, `body` and `params` take the message."""

    @websocket_api.websocket_command(schema)
    @websocket_api.async_response
    async def handler(hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict) -> None:
        await _async_api_call(
            hass, connection, msg, method, path(msg) if callable(path) else path,
            body=body(msg) if body else None, params=params(msg) if params else None,
        )

    return handler


def _present(msg: dict, *keys: str) -> dict[str, Any]:
    return {key: msg[key] for key in keys if key in msg}


COMMANDS = (
    _command({vol.Required("type"): "watcher/people/status"}, "GET", "people/status"),
    _command({vol.Required("type"): "watcher/people/cameras"}, "GET", "people/cameras"),
    _command(
        {vol.Required("type"): "watcher/people/camera/set", vol.Required("camera"): str, vol.Optional("enabled"): bool, vol.Optional("alert"): vol.In(ALERT_CHOICES)},
        "POST", lambda m: f"people/cameras/{_id(m['camera'])}", body=lambda m: _present(m, "enabled", "alert"),
    ),
    _command({vol.Required("type"): "watcher/people/settings/get"}, "GET", "people/settings"),
    _command(
        {vol.Required("type"): "watcher/people/settings/set", vol.Required("settings"): {vol.Optional("threshold"): vol.All(vol.Coerce(float), vol.Range(min=0.1, max=0.9)), vol.Optional("margin"): vol.All(vol.Coerce(float), vol.Range(min=0, max=0.5)), vol.Optional("nightNaming"): bool}},
        "POST", "people/settings", body=lambda m: m["settings"],
    ),
    _command(
        {vol.Required("type"): "watcher/people/visits", vol.Optional("camera"): str, vol.Optional("who"): str, vol.Optional("before"): vol.Coerce(int), vol.Optional("limit"): vol.All(int, vol.Range(min=1, max=100)), vol.Optional("unreviewed"): bool},
        "GET", "people/visits", params=lambda m: {**_present(m, "camera", "who", "before", "limit"), **({"unreviewed": "1"} if m.get("unreviewed") else {})},
    ),
    _command({vol.Required("type"): "watcher/people/visit", vol.Required("visit_id"): str}, "GET", lambda m: f"people/visits/{_id(m['visit_id'])}"),
    _command(
        {vol.Required("type"): "watcher/people/teach", vol.Required("visit_id"): str, vol.Required("action"): vol.In(TEACH_ACTIONS), vol.Optional("person_id"): str, vol.Optional("name"): str, vol.Optional("face_id"): str},
        "POST", lambda m: f"people/visits/{_id(m['visit_id'])}/teach",
        body=lambda m: {"action": m["action"], **{k: m[s] for s, k in (("person_id", "personId"), ("name", "name"), ("face_id", "faceId")) if s in m}},
    ),
    _command({vol.Required("type"): "watcher/people/visit/delete", vol.Required("visit_id"): str}, "POST", lambda m: f"people/visits/{_id(m['visit_id'])}/delete"),
    _command({vol.Required("type"): "watcher/people/persons"}, "GET", "people/persons"),
    _command({vol.Required("type"): "watcher/people/person", vol.Required("person_id"): str}, "GET", lambda m: f"people/persons/{_id(m['person_id'])}"),
    _command({vol.Required("type"): "watcher/people/person/create", vol.Required("name"): str}, "POST", "people/persons", body=lambda m: {"name": m["name"]}),
    _command(
        {vol.Required("type"): "watcher/people/person/rename", vol.Required("person_id"): str, vol.Required("name"): str},
        "POST", lambda m: f"people/persons/{_id(m['person_id'])}/rename", body=lambda m: {"name": m["name"]},
    ),
    _command(
        {vol.Required("type"): "watcher/people/person/merge", vol.Required("person_id"): str, vol.Required("into"): str},
        "POST", lambda m: f"people/persons/{_id(m['person_id'])}/merge", body=lambda m: {"into": m["into"]},
    ),
    _command({vol.Required("type"): "watcher/people/person/delete", vol.Required("person_id"): str}, "POST", lambda m: f"people/persons/{_id(m['person_id'])}/delete"),
    _command({vol.Required("type"): "watcher/people/photo/delete", vol.Required("photo_id"): str}, "POST", lambda m: f"people/photos/{_id(m['photo_id'])}/delete"),
)


def async_setup_people_api(hass: HomeAssistant) -> None:
    """Register the People websocket commands (called once, next to the rest of the websocket API)."""
    for handler in COMMANDS:
        websocket_api.async_register_command(hass, handler)
