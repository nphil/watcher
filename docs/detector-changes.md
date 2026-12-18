# Detector changes (revert log)

Every Scrypted setting or file changed for the "spotter" (first-stage animal detector) work is listed here with old and new value.
Revert a setting by putting the old value back (Scrypted UI, or `node detector-eval/deploy/scrypted_set.mjs <device id> <key> <old value>`).
Whole detector: `detector-eval/deploy/rollback_detector.sh [--unpatch]`.

| time (UTC) | device | setting | old | new | note |
|---|---|---|---|---|---|
| 2026-10-02T01:09:51.363Z | ONNX Object Detection (152) | `model` | `"Default"` | `"kestrel_ens_c448"` | ONNX plugin detector model (revert: set back to Default) |

## Files and source edits (not Scrypted settings)

| time (UTC) | what | where | revert |
|---|---|---|---|
| 2026-10-01 ~21:05 | ONNX plugin source patched (3 edits: accept local detector models in `files/local-models/`); original saved | `/mnt/nvme/appdata/scrypted/plugins/@scrypted/onnx/zip/unzipped/ort/__init__.py` (+ `.orig`) | `detector-eval/deploy/rollback_detector.sh --unpatch` |
| 2026-10-01 ~21:05 | New model file `kestrel_ens_c448` (today's yolov9c@320 for person/vehicle/animal + MegaDetector cedar@448 for animals, fused into one ONNX, 202 MB) | `/mnt/nvme/appdata/scrypted/plugins/@scrypted/onnx/files/local-models/kestrel_ens_c448/model.onnx` | delete the folder after rollback |

The first row of the table above (ONNX Object Detection device 152, setting `model`: `Default` -> `kestrel_ens_c448`) is the only Scrypted setting changed. No camera, zone, threshold, classifier, Kestrel or Home Assistant setting was touched.
A Scrypted plugin update replaces `zip/unzipped/` (patch lost); the plugin then resets unknown model names to Default by itself. Re-apply with `detector-eval/deploy/install_detector.sh kestrel_ens_c448`.

**Backup (2026-10-02T01:18:28.832Z):** all object-detection (134) and motion (135) settings of Backyard Camera (88) saved to `/data/home/Kestrel/detector-eval/data/backup/camera88_zones_1790903908837.json` before the Backyard zone change.
| 2026-10-02T01:19:05.393Z | Backyard Camera (88) | `objectdetectionplugin:135:zones` | `["Path"]` | `["Path","Yard"]` | Backyard: add motion zone Yard (Path untouched). Revert: zones back to ["Path"] |
| 2026-10-02T01:19:06.907Z | Backyard Camera (88) | `objectdetectionplugin:135:zone-Yard` | `"[]"` | `"[[0.098,0.238],[0.215,0.148],[0.745,0.248],[0.745,0.995],[0.351,0.999],[0.115,0.688]]"` | Yard polygon (normalised) = lawn without the brush right of the tree |
| 2026-10-02T01:19:08.420Z | Backyard Camera (88) | `objectdetectionplugin:135:zoneinfo-type-Yard` | `"Intersect"` | `"Intersect"` | Yard motion zone type |
| 2026-10-02T01:19:09.931Z | Backyard Camera (88) | `objectdetectionplugin:135:zoneinfo-filterMode-Yard` | `"Default"` | `"include"` | Yard motion zone filter mode |
| 2026-10-02T01:19:11.444Z | Backyard Camera (88) | `objectdetectionplugin:134:zoneinfo-classes-Grass` | `["person","animal"]` | `["animal"]` | Backyard: Grass object zone animal only. Revert: ["person","animal"] |
| 2026-10-09T02:37:42.262Z | Plant Room Cat Feeder (240) | `eventsRecorder:maxLength` | `900` | `60` | Nitin 2026-10-08: align cat feeder event clips with other cameras; keep 80 GB long-term store |
| 2026-10-09T02:37:43.085Z | Plant Room Cat Feeder (240) | `eventsRecorder:minDelayBetweenClips` | `1` | `10` | Nitin 2026-10-08: align cat feeder event clips with other cameras; keep 80 GB long-term store |
| 2026-10-09T02:37:43.897Z | Plant Room Cat Feeder (240) | `eventsRecorder:postEventSeconds` | `15` | `10` | Nitin 2026-10-08: align cat feeder event clips with other cameras; keep 80 GB long-term store |
| 2026-10-09T02:39:08.583Z | Plant Room Cat Feeder (240) | `eventsRecorder:maxSpaceInGb` | `80` | `20` | Nitin 2026-10-08: match other cameras (20 GB) |
| 2026-12-12T01:22:29.895Z | Front Door Camera (104) | `objectdetectionplugin:134:zones` | `["Front Door","Front Yard"]` | `["Front Door","Front Yard","People"]` | Front Door: add object zone People. Revert: zones back to ["Front Door","Front Yard"] |
| 2026-12-12T01:22:31.579Z | Front Door Camera (104) | `objectdetectionplugin:134:zone-People` | `"[]"` | `"[[0.032163742690058485,0.5695729659332373],[0.4872076023391813,0.618925217629721],[0.8572733918128654,0.6333196243745287],[0.9952485380116959,0.6826718760710124],[0.9970760233918129,0.9979779285763247],[0.003837719298245626,0.9959215847556379]]"` | People polygon = same area as Front Yard (lower ~40% of the picture) |
| 2026-12-12T01:22:33.516Z | Front Door Camera (104) | `objectdetectionplugin:134:zoneinfo-classes-People` | `["vehicle","person","animal","face","package"]` | `["person"]` | People zone: person only, so vehicles and animals keep the old rule |
| 2026-12-12T01:22:36.249Z | Scrypted iPhone App (nphilip89) (226) | `defaultNotifications` | `["Familiar People","People","Package","Doorbell","Animal"]` | `["Familiar People","People","Package","Doorbell"]` | Scrypted iPhone push: Animal off (animal alerts come from Home Assistant). Revert: add "Animal" back |
| 2026-12-12T03:13:35.000Z | Kestrel plugin (250) | `cameras` | `["88","103","104","106"]` | `[]` | Watcher 2.0.0 migration: the new plugin `@nphil/watcher` (253) took over the same four cameras, so the old plugin is parked (its data stays). Revert: put the four ids back. |
| 2026-12-18T16:05:41.474Z | Scrypted iPhone App (nphilip89) (247) | `defaultNotifications` | `["Familiar People","Doorbell"]` | `["Doorbell"]` | Familiar People off: names now come from Watcher People through the Home Assistant automation "Watcher - Person at the door notification". Revert: add `Familiar People` back. |
| 2026-12-18T16:05:42.112Z | Scrypted iPhone App (nphilip89) (226) | `defaultNotifications` | `["Familiar People","People","Package","Doorbell"]` | `["People","Package","Doorbell"]` | Same change on the second iPhone notifier. Revert: add `Familiar People` back. |

## Watcher 2.0.0 migration, 2026-12-11 (not Scrypted settings)

- Scrypted: installed `@nphil/watcher` (device 253); copied the old plugin's database, pictures and clips into it with `scrypted-plugin/scripts/migrate-from-kestrel.py --replace-db` (hard links; the old data is untouched; the new plugin's first, empty database was kept beside it as `watcher.sqlite.before-migration-*`). Seeded People (35 photos, 4 people), alerts Off.
- Home Assistant: backup `pre-watcher-rebrand` taken first; the 11 entities were renamed `kestrel_` to `watcher_`, the old config entry deleted, the Marketplace copy of the repository uninstalled and reinstalled at v2.0.0, the Watcher integration added with the old options, and the notification automation re-pointed. Copies of what was replaced are in `/data/home/Homelabber/ha-backups/watcher-rebrand-20261211/`; a copy of the old database is in `/mnt/user/appdata/watcher-rebrand-backup/` on the Unraid host.
