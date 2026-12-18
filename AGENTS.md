# Watcher: guide for people and agents working in this repository

Watcher is a camera intelligence layer: it knows who and what is on your cameras and learns from your corrections.
**Wildlife** names the birds and animals the cameras see and hear. **People** names the regular visitors at the doors.
It was called Kestrel until 2.0.0 (see "Names that still say kestrel"). GitHub: `nphil/watcher` (renamed from `nphil/kestrel`; the
repository id, which the Marketplace tracks, is unchanged and the old address redirects). Owner: Nitin; live system: Scrypted at
`192.168.1.69`, Home Assistant at `192.168.1.146`. Both run Watcher since the 2.0.0 migration (the Scrypted plugin `@nphil/watcher`,
device 253; the Home Assistant integration `watcher`).

**Where things are on this server.** The working clone is `/data/home/Watcher` (it holds the untracked `.scrypted-cred` and `.watcher-key`).
The old folder `/data/home/Kestrel` was NOT moved and is not this repository's checkout any more in spirit: it keeps the big untracked
evaluation data (`detector-eval/`, `classifier/` training sets and models, `audio-eval/` recordings, labelled frames), which belongs
to no commit. Read from it by absolute path when you need that data; do not move it without checking what else points at it.

## Layout

| Path | What it is |
|---|---|
| `scrypted-plugin/` | `@nphil/watcher`, the Scrypted plugin (TypeScript). Visits, corrections, media, clips, People, the key-protected HTTP API. SQLite in `<plugin data>/watcher/watcher.sqlite`. `src/people/*` imports no Scrypted SDK (a test enforces it); the Scrypted glue is `src/people-scrypted.ts` and a small hook in `src/main.ts`. |
| `custom_components/watcher/` | The Home Assistant integration (domain `watcher`): config flow, entities, WebSocket API (`watcher/...`), signed media proxy, brand icons in `brand/`, the built panel in `frontend/`. `migration.py` is the one-time takeover from the old `kestrel` integration. |
| `dashboard/` | The panel (Lit + TypeScript on lucent-ha). `npm run build` writes the hashed bundle into `custom_components/watcher/frontend/` (commit the new file, delete the old hash). Has a fixture harness in `dev/`. |
| `classifier/` | The Wildlife Classifier (EVA-02, ONNX) and the retrain tool. Model weights are not committed. |
| `detector-eval/`, `audio-eval/` | Evaluation work behind the detector and the BirdNET-Go settings. |
| `tools/` | `render_brand.py` / `render_banner.py` (brand art from `assets/watcher-icon-source.png`), `patch_events_recorder.py`, `watcher_bench/` (fake wildlife for a test copy). |
| `tests/` | Home Assistant integration tests: stub-based unittest files in `tests/`, real-Home-Assistant tests in `tests/ha/`. |
| `docs/` | Notes and screenshots. `docs/detector-changes.md` is history; leave it. |

## Run the tests (each is a few seconds to a minute)

| Set | Command (from the repository root) |
|---|---|
| Home Assistant, real harness | `pytest -q -W ignore` (uses `pytest.ini`, `tests/ha`; needs `pip install "pytest-homeassistant[bluetooth]"`) |
| Home Assistant, stub based | `python3 -m unittest discover -s tests` and `python3 -m unittest tests.test_migrate_scrypted` |
| Scrypted plugin | `cd scrypted-plugin && npm install`, then each `npm run test:<name>` (`store`, `species`, `seen`, `clips`, `track`, `align`, `heard`, `seasonal`, `events`, `live`, `learning`, `purge`, `review-groups`, `gate`, `people`), and `npm run build` as the type check |
| Panel | `cd dashboard && npm install && npm run typecheck && npm test` |
| Bench | `node --experimental-strip-types --test tools/watcher_bench/test/*.test.mjs` |

On this server the Home Assistant venv is `/data/home/.cache/kestrel-ha-venv` (Home Assistant 2026.12.2; the folder keeps its old name).
All sets above pass at 2.0.1.

## Build, deploy, release

- **Plugin:** `cd scrypted-plugin && npm install && npm run build && npm run scrypted-deploy <host>:10443` (Scrypted login needed).
  Scrypted's `/server/volume` is `/mnt/nvme/appdata/scrypted` and its `/NVR` is `/mnt/endurancessd/NVR` on the host.
- **Integration:** installed through the Home Assistant Marketplace (what HACS became in 2026.11) as a custom repository
  `nphil/watcher`. A release is a version bump in `manifest.json`, `const.py` (`INTEGRATION_VERSION`) and the plugin's `package.json`,
  a commit on `main`, and a GitHub release tagged `vX.Y.Z` (latest before the rename: `v1.7.0`; the rename is `v2.0.0`; latest `v2.0.1`). Home Assistant
  then offers the update; a restart loads it. `hacs.json` states the oldest Home Assistant (2026.12.0: the takeover code uses its
  registry APIs). The Marketplace cannot update across the domain change `kestrel` to `watcher` (see README "Upgrading from Kestrel").
- **Panel change:** rebuild (`npm run build`), then the new bundle in `custom_components/watcher/frontend/` ships with the integration.
- Work on a branch; merge to `main` with Nitin's go-ahead. Live changes (Scrypted, Home Assistant, containers) need
  his OK for each step, and a written plan for anything that moves data.

## Rules

- Docs are part of the change: update this file, the README and the sub-README that describes what you changed, in the same commit.
- Confirmed face data (reference photos, people database) lives in the plugin's data folder. Never delete, wipe or rebuild it,
  and never commit face pictures, embeddings or model weights (`det_10g.onnx`, `w600k_r50.onnx` are downloaded on first use).
- People never depends on Scrypted: keep recorder access behind `RecorderAdapter` (`scrypted-plugin/src/people/types.ts`);
  the README section "Recorder independence / moving to Frigate" says what a Frigate adapter needs.
- Secrets: the plugin API key, the audio service key and tokens never go in code, logs, docs or commit messages.
- Checks run on the code in question only (its tests), not whole-system runs.
- This repository is public. No names of household members or visitors, no times when people are home or away, and no face
  pictures in code, docs, tests or commit messages. Those belong in `docs/private/` (ignored by git).

## Private notes on this server (not in git)

- `docs/private/`: the measurement reports behind the December 2026 work (camera and zone audit, false animal alerts, face
  audit and model comparison, model research, the migration plan, the first live checks) and `HANDOFF.md`, which lists the
  open decisions with the household details this file leaves out. Read `HANDOFF.md` before continuing People or alert work.
- `~/.cache/watcher-seed/people-seed/`: the owner-confirmed enrolment photos and `seed.json` used to seed People. The live
  copy is the plugin's `people.sqlite`; this folder is the way to re-seed after a loss. Never commit it or delete it.
- `docs/detector-changes.md` (in git): every Scrypted setting changed for this project, old and new value, with the revert.

## State and open work (18 December 2026)

Live: Wildlife with the alert gate (`scrypted-plugin/src/alert-gate.ts`: brief sightings, fixed objects, person-not-animal,
whole-picture boxes), People on the door cameras, a person-only Intersect zone on the Front Door camera, and no animal or
familiar-face push from Scrypted itself. People alerts go out from Home Assistant (automation "Watcher - Person at the door
notification", which sends what the plugin marks `notify`; the two door cameras are set to All, the others Off).
The plugin runs 2.0.2 and the Home Assistant integration 2.0.1 (2.0.2 changed only the plugin, so it has no release tag).

Second live check, 11-18 December (private report `docs/private/check-2026-12-18.md`):
- Front Door zone: Scrypted now catches 27 of 29 people the camera itself saw (93 %, night 8 of 9), against 25 of 99 before.
  Both misses were a person only partly in frame for 1-2 s. No extra false person detections; vehicle, animal and package
  counts did not rise.
- Alert gate: Backyard false animal alerts 0.43 per night (3 in 7 nights) against 2.1 before; Back Door 0 against 0.5. The
  person rule fired twice, both correctly; the fixed-object rule never fired. Cost: the 3-frame hold held 4 real animals.
  Two of the 3 false alerts left were a new kind (the whole frame full of rain or haze streaks, 30+ frames). One held visit
  had 3 stored frames but was held as brief: the gate may decide too early (not yet investigated).
  The Home Assistant notification ran for every alerted visit and for none of the held ones.
- People: 99 visits, none dropped. 11 named automatically, 10 confirmed right by eye and 1 unconfirmed; no wrong name, no stranger
  named. The night rule and the face-quality gate (0.55) left several large, clear faces of enrolled people unnamed. One
  reference photo taught during review shows only plants.
- Home Assistant: connection steady since 13 December; nothing named kestrel left except the separate audio service.

Changed on 18 December after that check (2.0.1; the numbers behind each rule are in `scrypted-plugin/README.md`):
- Alert gate: the quiet time now counts from when detections arrive (the cause of the 3-frame visit held as brief); a short
  visit alerts when the detector (0.8) and the species classifier (0.6) were both sure; a box over half the picture is held
  (`whole_frame`). Replayed on the 346 stored visits with boxes: no known false alert added, 5 known real animals gained,
  the 3 streak visits held.
- People: a large night face (100 px) is named under a stricter test (0.30, 0.10 ahead); a large face may be named from a
  detector score of 0.50; deleting a reference photo re-checks recent visits. Replayed on the 100 stored faces: no wrong name.
  Five reference photos the owner judged wrong or useless were removed (copies in `~/.cache/watcher-seed/removed-2026-12-18/`);
  two of them had been the cause of every "ambiguous" night face.
- People alerts reached the phone the same day, and "Unknown person" came for an enrolled person whose face was not in view:
  every unnamed visit had set `notify`. Plugin 2.0.2: an unnamed visit alerts only when it showed a stranger (a compared face,
  all under `strangerBelow` 0.20). Replayed on the 63 unnamed door visits: 4 alert (clear faces of visitors) against 63.
- Not yet seen on new real events: the clear-sighting pass, the whole-picture hold, the stranger rule.

Waiting for the owner's decision (details in `docs/private/HANDOFF.md`):
- Remove the parked old plugin, its data, the backups and the one-time migration code (not before 19 December).
- Rename the separate `kestrel-audio` service or leave it.

Planned, in this order:
1. Cheaper review: label the obvious visits automatically, ask only about uncertain ones, and extend review to people.
   Keep labelled pictures for good (the recorder deletes video after 3 days).
2. Fine-tune a current detector on the labelled pictures once there are a few hundred per camera, and switch only if it
   beats the installed model on a fixed test set from these cameras. A newer model alone fixed none of the measured problems.
3. Before porting anything to Frigate: run it beside Scrypted on two cameras for two weeks and measure the same things.

## Names that still say kestrel (on purpose)

The count is small; everything else says Watcher. Do not "finish the rename" without Nitin deciding.

- The separate audio service: container and repo `kestrel-audio` (`nphil/kestrel-audio`), its Python package `kestrel_audio`, and the
  `X-Kestrel-Audio-Key` header (`AUDIO_KEY_HEADER` in `custom_components/watcher/const.py`). User-facing text says "audio service".
- The detector model id `kestrel_ens_c448` (set in Scrypted's ONNX plugin) and the `kestrel_ensemble*` names in `detector-eval/`.
- `docs/detector-changes.md` and `audio-eval/preview_eval/` records (history).
- The American Kestrel, a bird (species lists and the BirdNET-Go label snapshot).
- The one-time migration: `custom_components/watcher/migration.py`, the `takeover` step in `config_flow.py` and its strings,
  `tests/ha/test_migration.py`, `scrypted-plugin/scripts/migrate-from-kestrel.py`, `tests/test_migrate_scrypted.py`. They name the old
  identifiers because they move data away from them. The live system was migrated without the in-Home-Assistant takeover (the
  Marketplace blocks it, see README), so that code only serves installs that copy the folder by hand. Remove it all when no one needs it.
- Scrypted still holds the parked old plugin `@nphil/kestrel` (device 250, its *Wildlife cameras* setting emptied) and the Unraid host has
  its data (`/mnt/nvme/appdata/scrypted/plugins/@nphil/kestrel`, `/mnt/endurancessd/NVR/kestrel`). Both go in a later clean-up.
