"""Latest animal image entities."""

from __future__ import annotations

from typing import Any

from homeassistant.components.image import ImageEntity
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.entity_platform import AddEntitiesCallback
from homeassistant.helpers.update_coordinator import CoordinatorEntity

from .client import WatcherApiError
from .coordinator import WatcherCoordinator
from .entity import camera_slug, device_info


async def async_setup_entry(
    hass: HomeAssistant,
    entry: ConfigEntry[WatcherCoordinator],
    async_add_entities: AddEntitiesCallback,
) -> None:
    """Create one latest-animal image entity per wildlife camera."""
    coordinator = entry.runtime_data
    known: set[str] = set()

    @callback
    def add_camera_images(cameras: list[dict[str, Any]]) -> None:
        entities: list[WatcherLatestAnimalImage] = []
        for camera in cameras:
            camera_id = str(camera.get("id", ""))
            slug = camera_slug(camera)
            if not camera_id or slug in known:
                continue
            known.add(slug)
            entities.append(WatcherLatestAnimalImage(hass, coordinator, camera))
        if entities:
            async_add_entities(entities, update_before_add=True)

    entry.async_on_unload(coordinator.async_register_camera_callback(add_camera_images))

    known_people: set[str] = set()

    @callback
    def add_people_images(cameras: list[dict[str, Any]]) -> None:
        entities = [WatcherLatestPersonImage(hass, coordinator, camera) for camera in cameras if str(camera["key"]) not in known_people]
        known_people.update(str(camera["key"]) for camera in cameras)
        if entities:
            async_add_entities(entities, update_before_add=True)

    entry.async_on_unload(coordinator.async_register_people_callback(add_people_images))


class WatcherLatestAnimalImage(CoordinatorEntity[WatcherCoordinator], ImageEntity):
    """The plugin's most recent animal snapshot for one camera."""

    _attr_translation_key = "latest_animal"
    _attr_icon = "mdi:camera-image"
    _attr_has_entity_name = False

    def __init__(
        self,
        hass: HomeAssistant,
        coordinator: WatcherCoordinator,
        camera: dict[str, Any],
    ) -> None:
        CoordinatorEntity.__init__(self, coordinator)
        ImageEntity.__init__(self, hass)
        self._camera_id = str(camera["id"])
        self._camera_name = str(camera.get("name") or f"Camera {self._camera_id}")
        slug = camera_slug(camera)
        self._attr_unique_id = f"watcher_{slug}_latest_animal"
        self._attr_suggested_object_id = self._attr_unique_id
        self._attr_name = f"{self._camera_name} latest animal"
        self._attr_device_info = device_info(coordinator)

    @property
    def available(self) -> bool:
        return True

    async def async_image(self) -> bytes | None:
        try:
            return await self.coordinator.client.async_get_media_bytes("camera", self._camera_id + ".jpg")
        except WatcherApiError:
            return None


class WatcherLatestPersonImage(CoordinatorEntity[WatcherCoordinator], ImageEntity):
    """The plugin's most recent picture of a person at one camera."""

    _attr_translation_key = "latest_person"
    _attr_icon = "mdi:account-box"
    _attr_has_entity_name = False

    def __init__(self, hass: HomeAssistant, coordinator: WatcherCoordinator, camera: dict[str, Any]) -> None:
        CoordinatorEntity.__init__(self, coordinator)
        ImageEntity.__init__(self, hass)
        self._camera_key = str(camera["key"])
        self._camera_name = str(camera.get("name") or self._camera_key)
        slug = camera_slug({"id": self._camera_key, "name": self._camera_name})
        self._attr_unique_id = f"watcher_{slug}_latest_person"
        self._attr_suggested_object_id = self._attr_unique_id
        self._attr_name = f"{self._camera_name} latest person"
        self._attr_device_info = device_info(coordinator)

    @property
    def available(self) -> bool:
        return True

    async def async_image(self) -> bytes | None:
        try:
            return await self.coordinator.client.async_get_media_bytes("person_camera", self._camera_key)
        except WatcherApiError:
            return None
