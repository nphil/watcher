"""One-time takeover of a Kestrel config entry.

This integration was called Kestrel (domain `kestrel`) until 2.0.0. Home Assistant treats a new domain
as a new integration, so the old config entry, devices, entities and saved data would be left behind.
`async_take_over_kestrel` moves them over with Home Assistant's own registry calls, so every entity keeps
its registry id (and with it its device, area, labels and customisations) and only its integration,
unique id and `kestrel_` entity id change. It does nothing when there is no Kestrel entry, stops a Kestrel
entry that is still running (the old code may still be installed), and can be run again after a partial run. This is the only code that names the old domain; delete it when no
installation can still hold a Kestrel entry.
"""

from __future__ import annotations

import logging
import shutil
from pathlib import Path

from homeassistant.config_entries import ConfigEntry, ConfigEntryState
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import ConfigEntryNotReady
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.storage import Store

from . import reference_photos, reference_sounds, species_descriptions
from .announced import STORAGE_VERSION as ANNOUNCED_VERSION
from .const import CONF_URL, DOMAIN

_LOGGER = logging.getLogger(__name__)

OLD_DOMAIN = "kestrel"
OLD_PLUGIN_PATH = "/@nphil/kestrel/"
NEW_PLUGIN_PATH = "/@nphil/watcher/"

# Saved data that was keyed by the old domain: (old key, new key, storage version).
_SHARED_STORES = (
    (f"{OLD_DOMAIN}.reference_photos", reference_photos.STORAGE_KEY, reference_photos.STORAGE_VERSION),
    (f"{OLD_DOMAIN}.reference_sounds", reference_sounds.STORAGE_KEY, reference_sounds.STORAGE_VERSION),
    (f"{OLD_DOMAIN}.species_descriptions", species_descriptions.STORAGE_KEY, species_descriptions.STORAGE_VERSION),
)
# Cached downloads under <config>/.storage: (old folder, new folder).
_CACHE_DIRS = (
    ("kestrel_reference_photos", reference_photos.PHOTO_DIR),
    ("kestrel_reference", reference_sounds.AUDIO_DIR),
)


def old_entries(hass: HomeAssistant, unique_id: str | None = None) -> list[ConfigEntry]:
    """The Kestrel config entries, optionally only the one with this unique id."""
    return [
        entry
        for entry in hass.config_entries.async_entries(OLD_DOMAIN)
        if unique_id is None or entry.unique_id == unique_id
    ]


def new_plugin_url(url: str) -> str:
    """The plugin lives under a new package name, so its address changes; a custom address is kept."""
    return url.replace(OLD_PLUGIN_PATH, NEW_PLUGIN_PATH)


def _renamed(value: str) -> str:
    prefix = f"{OLD_DOMAIN}_"
    return f"{DOMAIN}_{value[len(prefix):]}" if value.startswith(prefix) else value


def _move_dir(old: Path, new: Path) -> None:
    """Move the old cache folder to the new name; files already in the new folder win."""
    if not old.is_dir():
        return
    if not new.exists():
        shutil.move(old, new)
        return
    for item in old.iterdir():
        if not (new / item.name).exists():
            shutil.move(item, new / item.name)
    shutil.rmtree(old)


async def async_take_over_kestrel(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Move the Kestrel entry with the same unique id into `entry`. False when there was nothing to do."""
    olds = old_entries(hass, entry.unique_id)
    if not olds:
        return False
    for old in olds:
        await _async_stop_old_entry(hass, old)

    for old in olds:
        _move_registry(hass, old, entry)
        await _async_move_saved_data(hass, old, entry)
        await hass.config_entries.async_remove(old.entry_id)
        _LOGGER.info("Watcher took over the Kestrel entry %s", old.entry_id)
    return True


async def _async_stop_old_entry(hass: HomeAssistant, old: ConfigEntry) -> None:
    """Unload a Kestrel entry that is still running (its code was not removed before the restart).

    Unloading, not disabling: a disabled entry marks its entities `disabled_by: config_entry`, and that
    would follow them to Watcher. The entry is deleted right after the move, so nothing reloads it.
    """
    if old.state is ConfigEntryState.FAILED_UNLOAD:
        raise ConfigEntryNotReady("The old Kestrel entry could not be stopped; restart Home Assistant")
    if old.state not in (ConfigEntryState.LOADED, ConfigEntryState.SETUP_RETRY, ConfigEntryState.SETUP_IN_PROGRESS):
        return
    _LOGGER.info("Stopping the old Kestrel entry %s so Watcher can take over its entities", old.entry_id)
    try:
        stopped = await hass.config_entries.async_unload(old.entry_id)
    except Exception as err:  # noqa: BLE001 - an old integration's unload may fail in any way
        raise ConfigEntryNotReady(f"The old Kestrel entry did not stop ({err}); Watcher will try again") from err
    if not stopped:
        raise ConfigEntryNotReady("The old Kestrel entry did not stop; Watcher will try again")


def _move_registry(hass: HomeAssistant, old: ConfigEntry, entry: ConfigEntry) -> None:
    device_registry = dr.async_get(hass)
    entity_registry = er.async_get(hass)

    # A device keeps its registry id; it moves to the new entry and takes the new identifiers. The entities
    # move first: Home Assistant drops an entity whose device changes owner under it.
    moves: list[tuple[dr.DeviceEntry, set[tuple[str, str]]]] = []
    moved_devices: dict[str, str] = {}
    for device in dr.async_entries_for_config_entry(device_registry, old.entry_id):
        identifiers = {(DOMAIN if domain == OLD_DOMAIN else domain, value) for domain, value in device.identifiers}
        existing = next(
            (
                other
                for other in dr.async_entries_for_config_entry(device_registry, entry.entry_id)
                if other.id != device.id and other.identifiers & identifiers
            ),
            None,
        )
        if existing is not None:
            moved_devices[device.id] = existing.id  # a Watcher device with these identifiers exists: the entities go there
        else:
            moves.append((device, identifiers))

    for item in er.async_entries_for_config_entry(entity_registry, old.entry_id):
        unique_id = _renamed(item.unique_id)
        if entity_registry.async_get_entity_id(item.domain, DOMAIN, unique_id) is not None:
            continue  # already there: the old copy goes away with the old entry
        changes: dict[str, str] = {}
        if item.device_id in moved_devices:
            changes["new_device_id"] = moved_devices[item.device_id]
        moved = entity_registry.async_update_entity_platform(
            item.entity_id,
            DOMAIN,
            new_config_entry_id=entry.entry_id,
            new_unique_id=unique_id,
            **changes,
        )
        object_id = moved.entity_id.split(".", 1)[1]
        if object_id.startswith(f"{OLD_DOMAIN}_"):
            new_entity_id = f"{moved.domain}.{_renamed(object_id)}"
            if entity_registry.async_get(new_entity_id) is None:
                entity_registry.async_update_entity(moved.entity_id, new_entity_id=new_entity_id)

    for device, identifiers in moves:
        device_registry.async_update_device(device.id, new_config_entry_id=entry.entry_id, new_identifiers=identifiers)
    for old_device_id in moved_devices:
        device_registry.async_remove_device(old_device_id)


async def _async_move_saved_data(hass: HomeAssistant, old: ConfigEntry, entry: ConfigEntry) -> None:
    """Carry the announced-visit memory and the species caches over, then delete the old copies."""
    pairs = [
        (f"{OLD_DOMAIN}.announced.{old.entry_id}", f"{DOMAIN}.announced.{entry.entry_id}", ANNOUNCED_VERSION),
        *_SHARED_STORES,
    ]
    for old_key, new_key, version in pairs:
        old_store: Store = Store(hass, version, old_key)
        data = await old_store.async_load()
        if data is None:
            continue
        new_store: Store = Store(hass, version, new_key)
        if await new_store.async_load() is None:
            await new_store.async_save(data)
        await old_store.async_remove()

    storage = Path(hass.config.path(".storage"))
    for old_dir, new_dir in _CACHE_DIRS:
        await hass.async_add_executor_job(_move_dir, storage / old_dir, storage / new_dir)
