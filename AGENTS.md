# Watcher: guide for people and agents working in this repository

Watcher is a camera intelligence layer: it knows who and what is on your cameras and learns from your corrections.
**Wildlife** names the birds and animals the cameras see and hear. **People** names the regular visitors at the doors.
It was called Kestrel until 2.0.0 (see "Names that still say kestrel"). GitHub: `nphil/watcher` once the repository is renamed (it is still `nphil/kestrel` until the live migration; the repository id, which the
Marketplace tracks, stays the same). Owner: Nitin; live system: Scrypted at `192.168.1.69`, Home Assistant at `192.168.1.146`.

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

On this server the Home Assistant venv is `/data/home/.cache/kestrel-ha-venv` (Home Assistant 2026.12.2). At the commit that renamed the
project, `python3 -m unittest discover -s tests` already had 10 failures and 2 errors (event announcement, checker notice,
poll logging, websocket subscription tests) that were not caused by the rename; check the baseline before assuming a failure is yours.

## Build, deploy, release

- **Plugin:** `cd scrypted-plugin && npm install && npm run build && npm run scrypted-deploy <host>:10443` (Scrypted login needed).
  Scrypted's `/server/volume` is `/mnt/nvme/appdata/scrypted` and its `/NVR` is `/mnt/endurancessd/NVR` on the host.
- **Integration:** installed through the Home Assistant Marketplace (what HACS became in 2026.11) as a custom repository
  `nphil/watcher`. A release is a version bump in `manifest.json`, `const.py` (`INTEGRATION_VERSION`) and the plugin's `package.json`,
  a commit on `main`, and a GitHub release tagged `vX.Y.Z` (latest before the rename: `v1.7.0`; the rename is `v2.0.0`). Home Assistant
  then offers the update; a restart loads it. `hacs.json` states the oldest Home Assistant (2026.12.0: the takeover code uses its
  registry APIs).
- **Panel change:** rebuild (`npm run build`), then the new bundle in `custom_components/watcher/frontend/` ships with the integration.
- Never push or merge to `main` without Nitin's go-ahead; work on a branch. Live changes (Scrypted, Home Assistant, containers) need
  his OK for each step, and a written plan for anything that moves data.

## Rules

- Docs are part of the change: update this file, the README and the sub-README that describes what you changed, in the same commit.
- Confirmed face data (reference photos, people database) lives in the plugin's data folder. Never delete, wipe or rebuild it,
  and never commit face pictures, embeddings or model weights (`det_10g.onnx`, `w600k_r50.onnx` are downloaded on first use).
- People never depends on Scrypted: keep recorder access behind `RecorderAdapter` (`scrypted-plugin/src/people/types.ts`);
  the README section "Recorder independence / moving to Frigate" says what a Frigate adapter needs.
- Secrets: the plugin API key, the audio service key and tokens never go in code, logs, docs or commit messages.
- Checks run on the code in question only (its tests), not whole-system runs.

## Names that still say kestrel (on purpose)

The count is small; everything else says Watcher. Do not "finish the rename" without Nitin deciding.

- The separate audio service: container and repo `kestrel-audio` (`nphil/kestrel-audio`), its Python package `kestrel_audio`, and the
  `X-Kestrel-Audio-Key` header (`AUDIO_KEY_HEADER` in `custom_components/watcher/const.py`). User-facing text says "audio service".
- The detector model id `kestrel_ens_c448` (set in Scrypted's ONNX plugin) and the `kestrel_ensemble*` names in `detector-eval/`.
- `docs/detector-changes.md` and `audio-eval/preview_eval/` records (history).
- The American Kestrel, a bird (species lists and the BirdNET-Go label snapshot).
- The one-time migration: `custom_components/watcher/migration.py`, the `takeover` step in `config_flow.py` and its strings,
  `tests/ha/test_migration.py`, `scrypted-plugin/scripts/migrate-from-kestrel.py`, `tests/test_migrate_scrypted.py`. They name the old
  identifiers because they move data away from them. Remove them once the live system has been migrated and the old names are gone.
