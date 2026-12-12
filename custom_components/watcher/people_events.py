"""Plugin People events, as Home Assistant reads them.

The plugin publishes `person_visit_new` once when a visit of a person at a door has settled, `person_visit_updated` when a name
changes later (a correction, a merge) and `people_changed` when cameras, settings or people change. Only `person_visit_new`
becomes an announcement, and only once per visit, exactly like the animal visits in announced.py.
"""

from __future__ import annotations

from typing import Any


def person_visit_from_event(event: dict[str, Any]) -> dict[str, Any] | None:
    """Return the visit inside a plugin `person_visit_new` event; every other type is ignored."""
    if event.get("type") != "person_visit_new":
        return None
    data = event.get("data")
    return data if isinstance(data, dict) else None


def is_people_changed(event: Any) -> bool:
    """True for the event that says People cameras, settings or people changed."""
    return isinstance(event, dict) and event.get("type") == "people_changed"


def person_event_type(visit: dict[str, Any]) -> str:
    """`known` when the visit was given a name, else `unknown`."""
    return "known" if visit.get("known") is True else "unknown"


def person_event_attributes(visit: dict[str, Any], camera_name: str) -> dict[str, Any]:
    """What an automation sees: who, whether Watcher is sure, how sure, which visit."""
    return {
        "who": visit.get("personName"),
        "known": visit.get("known") is True,
        "confidence": visit.get("confidence"),
        "visit_id": visit.get("id"),
        "camera": camera_name,
        # Why a visit has no name ("night", "ambiguous", "no_match", "no_face", "low_quality"); None for a named one.
        "reason": visit.get("reason"),
        # Whether the camera's alert choice (Off / Known / Unknown / All) wants this visit announced.
        "notify": bool(visit.get("notify", False)),
    }
