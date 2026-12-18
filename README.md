<p align="center"><img src="assets/banner.png" alt="Watcher: a camera intelligence layer that knows who and what is on your cameras" width="100%"></p>

# Watcher

**A camera intelligence layer. It knows who and what is on your cameras and learns from your corrections.**

Watcher sits on top of the [Scrypted](https://scrypted.app) NVR and Home Assistant. It has two jobs:

- **Wildlife**: it names the birds and animals your cameras **see** and **hear**, keeps a life list, and sends a
  notification that opens straight to the clip.
- **People**: it names the regular visitors at your doors (family, friends, delivery regulars) from their faces, and
  never guesses between look-alikes.

Both learn from you: every "Wrong?" or "This is Alex" teaches it, and a correction fixes the visit everywhere at once.
Everything runs on your own machines. It shows up in Home Assistant as a **Cameras** panel in the sidebar plus
entities you can use in automations.

Watcher deliberately does **not** copy what Scrypted already does well (recording
timelines, scrubbing, search) — every view links out to Scrypted for those.

| Live | Wildlife | People | AI check-up (phone, glass theme) |
|---|---|---|---|
| ![Live](docs/screenshots/live-wide-neumorphism-light.png) | ![Wildlife](docs/screenshots/wildlife-wide-neumorphism-light.png) | ![People](docs/screenshots/people-wide-neumorphism-light.png) | ![AI check-up](docs/screenshots/insights-phone-glass-dark.png) |

(The screenshots come from the panel's built-in test page, with made-up cameras, species and people.)

## Wildlife: what is in your yard

- **Live** — every Scrypted camera in one grid with honest status chips
  (Online / Unstable / Offline, "Snapshot only" where there is no stream). Tap for
  the focused player; "Open in Scrypted" for history.
- **Visit** — where a notification lands: the snapshot immediately, a
  "Saving clip…" progress bar while the recorder finishes, then the clip plays.
  Tap an old notification later and it just plays.
  A round **Show detection boxes** button on the clip (top right) draws what the camera's
  detector saw over the playback: a box around each animal with the name the wildlife
  classifier gave it at that moment ("Coyote", or "Animal 82%" before it had decided), so
  you can see exactly what the model made of the animal before you correct it. Tap a box to
  open "What was it?". Your choice is remembered; visits recorded before this feature, and
  clips with no boxes, simply have no button.
  An administrator can delete a visit's clip from its page ("Delete clip"), or prune many
  at once under the gear button (Settings, **Saved clips**): all clips older than 1 month,
  3 months, 6 months or a year, or those from visits marked *Not an animal* / *Can't tell*.
  Every delete first says how many clips go and how much space that frees, and that photos
  and visits are kept; only the video is removed.
  Clips from visits nobody has confirmed (the label is still the model's own guess) are removed
  on their own after 90 days, by the 03:30 nightly maintenance: confirm or correct a visit to
  keep its clip. Only the video goes; the visit and its photos stay, and the visit page says why.
- **Wildlife** — your life list: every species seen or heard, best photo (or a
  labelled reference photo with its photographer and licence), first/last seen,
  which cameras, what time of day, new-this-year badges, and the recorded call for
  heard species.
- **Play reference** — on any species (its sheet, and a heard visit) *Play reference*
  plays what it actually sounds like, labelled *Reference · Xeno-canto* or
  *Reference · iNaturalist* so it is never mistaken for one of your own recordings,
  with who recorded it and under which licence. Birds get a *Song* and a *Call* when
  the source has them.
- **Corrections** — "Wrong?" on any visit: pick the right species (suggestions
  first), *Not an animal* or *Can't tell*. The visit is fixed everywhere at once,
  similar-looking animals at that camera are relabelled after a few corrections of
  the same mix-up, and the retrain tool can teach the model itself.
- **AI check-up** — a review queue for unsure calls, cameras that trigger AI checks
  with nothing found, detector / GPU / storage health, and BirdNET status.
- **BirdNET-Go link check** — every 5 minutes Watcher checks that BirdNET-Go still
  answers its API the way Watcher expects and that its detections still reach the
  plugin over MQTT. `binary_sensor.watcher_birdnet_go_link` turns on when something
  broke, and after 15 minutes a Home Assistant repair names what (unreachable, API
  changed after an update, or detections not arriving). A quiet night is not a problem.
- **Notifications** — one per visit, with the snapshot, deep-linked to the visit. A camera visit alerts only once it has a few detection frames (setting
  *Frames before an animal alert*, default 3) and is not a fixed object (a bucket, a plant), a person, or a box across
  the whole picture (rain, glare). A shorter visit still alerts when the detector and the species classifier were both
  sure of it. Held-back visits stay in review with the reason.

Built in the **Lucent** design language on the shared
[lucent-ha](https://github.com/nphil/lucent-ha) toolkit: it takes its colours
from your Home Assistant theme (flat or glass), keeps the menu button one tap
away, closes a sheet with Back before leaving a page, remembers each tab's
scroll, works from 320 px phones to wide screens, and stays light — one ~75 KB
(gzipped) bundle, bounded storage, no polling. After Home Assistant restarts,
open pictures and recordings come back by themselves, with no reload.

## People: who is at the door

Watcher can name the regular visitors at the cameras you switch it on for (Front Door and Back Door by default). It runs inside the Scrypted plugin, on the CPU only: no new container and no GPU memory. About 10-30 faces a day is the expected load.

**How it works.** When Scrypted's NVR reports a `person`, Watcher takes a few pictures of that visit (at most 8, 1.5 s apart), looks for a face in the person box (SCRFD, `det_10g`), straightens it to 112x112 using the five landmarks, and turns it into 512 numbers (ArcFace, `w600k_r50`; InsightFace `buffalo_l`). Those numbers are compared with the reference photos of each person you taught it.

**When it names someone.** Only when all of this holds, otherwise the visit stays "unknown":
- the mean of the best 3 similarities for that person is at least 0.275, and
- it beats the second-best person by at least 0.05 (so a relative who looks alike is never guessed), and
- the picture is in colour, or it is a night-vision (greyscale) picture with a large face (100 pixels wide or more) that scores at least 0.30 and beats the second-best person by at least 0.10. Smaller night faces are never named unless you switch on "name every face at night" (default off; relatives are hard to tell apart in infrared).

One name per visit, by vote over the pictures. Names are never spread to new photos by themselves: only a photo you confirmed (or the seed import) becomes a reference.

**Teaching it.** Panel > People > review: for a visit choose "This is <person>", "New person", "Not a face" or "Don't know". A face that is sharp and big enough becomes a confirmed reference photo; if it is not good enough you are told, and nothing is stored. After teaching, or after deleting a reference photo, recent unnamed visits are re-checked. The People manager shows every reference photo of each person and lets you delete a photo, rename, merge two people, or delete a person.

**Home Assistant.** Per People camera: `event.watcher_<camera>_person` (types `known` / `unknown`; attributes `who`, `known`, `confidence`, `visit_id`, `camera`, `reason`, `notify`) and `image.watcher_<camera>_latest_person`. Per camera you choose which visits set `notify` (Off / Known people / Unknown people / All; default **Off**). Websocket commands are `watcher/people/*` (`people_api.py`).

**Settings** (panel, People > Settings): which cameras, "name every face at night", threshold, margin, alert choice per camera. Plugin setting `peopleDataDir` (empty = `<plugin data>/people`) holds `people.sqlite`, `people-models/` and clips.

**Privacy.** Reference photos are small face crops, visits keep one picture per visit for 90 days, face crops for 30 days (crops of taught references are kept). Everything stays in the data folder on your machine; nothing is sent anywhere except the one-time model download.

**Models and licence.** The model files are not in this repository: InsightFace's pretrained models are for non-commercial research use only. On first use the plugin downloads them into `<peopleDataDir>/people-models/` and checks the SHA-256 (`det_10g.onnx` `5838f7fe...5b91`, 16,923,827 bytes; `w600k_r50.onnx` `4c06341c...9e43`, 174,383,860 bytes); a file with the wrong checksum is refused. It runs on `onnxruntime-web` (WASM, CPU), an optional plugin dependency that Scrypted installs with the plugin (checked live: the models downloaded with the sizes above and People answered on the first call).

**Measured** (the first bullets on this repository's pipeline; the last one live):
- Parity with Python InsightFace on 160 real face crops: cosine min 0.981, 5th percentile 0.9954, median 0.99959 (same faces found, no extras).
- Replay on a **rebuilt** labelled set (the original set was lost; labels are per photo-minute and 4 faces were fixed by eye), n = 149 faces, 36 visits, leave-one-visit-out, defaults, night gate on: **0 wrong names**. A resident 83 named / 19 unnamed (visits 24/25), her mother 15/1, her father 9/2, a related visitor 11/8 (visits 5/5), an unknown man 0/1. These are face-region crops from stills, not full doorbell frames.
- Speed on a busy server (load ~8-10, 4 WASM threads): about 0.5 s to find the face and 0.3 s to embed it, per face.
- Live, inside Scrypted after the 2.0.0 migration (35 seeded photos; the other face crops of the rebuilt set as held-out photos through `people/identify`): the resident 57 of 84 named correctly, 0 wrong (11 not named, 1 ambiguous, 15 crops with no findable face because they were already tight crops); the related visitor 13 of 29 named correctly, 2 named as the resident; mother 11 and father 7 named. About 2 s per picture (detect and embed, one call at a time). A second resident enrolled afterwards with 13 photos: 11 of 13 held-out photos named, 0 wrong, and nobody else's test crop came back under his name.
- First 35 hours live (4 person visits at the two doors): all four were recorded and none was named, correctly: two unknown callers by day, two visits at night under the night rule. No wrong names. 3 to 4 s per picture on a heavily loaded server. A real named visit has not been observed yet.

**Check the models on a photo.** `POST people/identify` with `{"image": "<base64>"}` runs the camera's own scoring on the best face in a picture and returns the decision, the name, the top three scores and the time. It stores nothing, so it is safe to try held-out photos.

**Deploying / seeding.** After installing the plugin the models download themselves. To enrol the first people run, from `scrypted-plugin/`: `node scripts/people-seed.mjs --dir <seed folder> --url <plugin address> --key <API key> [--dry-run]` (folder holds `seed.json` plus crops; it is safe to run twice).

### Recorder independence / moving to Frigate

People does not depend on Scrypted. `scrypted-plugin/src/people/*` imports no Scrypted SDK (a test enforces it) and talks to the recorder through one interface, `RecorderAdapter` in `people/types.ts`: `listCameras()`, `getFrame(cameraId, frameRef)`, `findClip(cameraId, visitId, startedAt, endedAt)` and optional `discardClip(path)`. Detections go in through `PeopleService.onDetection(...)`. Inference is a private ONNX runtime in Node, not a Scrypted device. Cameras have a stable key of our own (`front_door`) with a map from recorder ids (`camera_map`); the data folder is configurable.

Scrypted-specific today: `scrypted-plugin/src/people-scrypted.ts` (the adapter: NVR detections, frames, clip cutting, HTTP serving), the small hook in `main.ts` (create/start/release, `people/*` routes, `peopleDataDir` setting) and the `person_*` event names in `store.ts`.

A Frigate adapter must: subscribe to `frigate/events` (MQTT) and call `onDetection` for `person` events; fetch a picture from `/api/events/<id>/snapshot.jpg` or `/api/<camera>/latest.jpg`; return clips from `/api/<camera>/start/<t>/end/<t>/clip.mp4` or the export API; list cameras from `/api/config`.

Frigate would change: it has end-of-event and track ids, so the idle-timeout that ends a visit could use them; and Frigate's own face recognition would make the matcher partly redundant (this one stays useful for the relative-safe margin rule and the teaching flow). Gaps: Scrypted gives no end event, so visits end after 30 s of quiet; Frigate would not need that.

## How it fits together

```
cameras ─▶ Scrypted NVR ─▶ Wildlife Classifier (ONNX, GPU) ─┐
                         ├▶ Events Recorder (clips) ─────────┤
                         └▶ People: faces, on the CPU ───────┤
camera mics ─▶ BirdNET-Go (HA app, Perch v2) ─▶ MQTT ────────┤
                                                             ▼
                              Watcher Scrypted plugin (visits, corrections, media, API)
                                                             │  key-authenticated LAN API
                                                             ▼
                              Watcher HA integration ─▶ entities, WebSocket API, signed media
                                                             ▼
                                                  Cameras panel (sidebar)
```

| Folder | What it is |
|---|---|
| [`scrypted-plugin/`](scrypted-plugin) | `@nphil/watcher` — the Scrypted plugin: turns detections and BirdNET calls into visits, links clips, stores corrections and learning data in SQLite with strict retention, serves the API and media. |
| [`custom_components/watcher/`](custom_components/watcher) | The Home Assistant integration (HACS): config flow, entities, WebSocket API for the panel, authenticated media proxy, brand icons. |
| [`dashboard/`](dashboard) | The panel (Lit + TypeScript on lucent-ha), built into the integration. |
| [`classifier/`](classifier) | The Wildlife Classifier: EVA-02 (iNaturalist 2021) trimmed to your local species, exported to ONNX for Scrypted; evaluation and the retrain tool. |
| [`audio-eval/`](audio-eval) | The bird-sound model bake-off behind the BirdNET-Go settings ([results](audio-eval/results.md)). |
| [`tools/`](tools) | Reproducible brand and banner renderers. |

## The models, and how well they do

**Seeing — Wildlife Classifier.** [EVA-02 Large fine-tuned on iNaturalist 2021](https://huggingface.co/timm/eva02_large_patch14_clip_336.merged2b_ft_inat21),
cut down to the birds and mammals recorded near home (268 classes for the Atlanta
area). On 390 photos taken 2023 or later (so neither model trained on them),
against Scrypted's stock bird classifier:

| Birds | Watcher | Stock |
|---|---|---|
| Clear photo, first guess right | **86%** | 40% |
| Camera-quality crop | **64%** | 17% |
| Night (IR) | **42%** | 4% |

Mammals, which the stock model can't name at all: 87% / 62% / 44%. About 100 ms per
animal on a Tesla P40. Details: [`classifier/README.md`](classifier/README.md).

**Hearing — BirdNET-Go with Google Perch v2.** Tested on 483 local bird calls mixed
into real audio from the cameras: Perch v2 beat BirdNET v2.4 at every loudness
level (59/50/32% vs 53/37/11% loud/medium/faint) with **zero** false alarms on bird-free
audio. Audio "clean-up" filters didn't reliably help, so none run live.
Details: [`audio-eval/results.md`](audio-eval/results.md).

## Install

1. **Classifier** — build and install into Scrypted's ONNX plugin
   ([`classifier/README.md`](classifier/README.md)), attach it as the *Animal Classifier*
   on your exterior cameras.
2. **Scrypted plugin** — `cd scrypted-plugin && npm install && npm run build &&
   npm run scrypted-deploy <scrypted-host>:10443`. In its settings pick the cameras
   to watch; copy the API key it shows.
3. **Home Assistant integration** — HACS → Custom repositories → add
   `https://github.com/nphil/watcher` (Integration) → install → restart → add
   *Watcher* (needs Home Assistant 2026.12 or newer) with the plugin URL (`http://<scrypted-host>:11080/endpoint/@nphil/watcher/public/`)
   and the key. A **Cameras** item appears in the sidebar.
4. **Optional: hearing** — install the BirdNET-Go app, enable the Perch v2 model,
   add the camera streams by name, and point its MQTT at your broker (topic
   `birdnet`, HA discovery off); map stream names to cameras in the plugin settings.
   Set the app's `BIRDSONGS_FOLDER` option to a folder under `/media` (create it first; a
   NAS share with a size limit, mounted at `/media/BirdCalls`, works well): Home
   Assistant's backups include app folders but not `/media`, so the recordings would
   otherwise grow every nightly backup by several GB.
   Perch hears more than birds: mammals and frogs are kept (event types `mammal` /
   `other`), insects are ignored.
   **Bird-call previews** (optional): run the `kestrel-audio` service on a machine
   with a GPU (or a few CPU cores), then enter its address and key under Settings →
   Devices & Services → Watcher → Configure. Each heard call is then played as the
   moment the model matched, made loud and, only where a re-check proves it helps,
   cleaned up, with an *Original* toggle to hear BirdNET-Go's full recording. Home
   Assistant sends the service every new call and, gradually, past calls too (the
   *Backfill past calls (days)* setting: 30 by default, 0 sends only new calls;
   raising it later only sends what is missing). If the service is off or
   unreachable, calls simply play the original recording.
   BirdNET-Go sometimes announces a call with detection number 0 but a real clip
   (the same species was heard on the other camera moments earlier). Those calls
   are played from the clip by its name, always as the original recording, because
   the preview service is keyed by detection number.
   **Local species filter**: the panel's gear button (Settings) shows how many species
   BirdNET-Go currently allows near you and lets a Home Assistant administrator choose
   how strict that is (Loose 1%, Balanced 3%, Strict 5%, Very strict 10%). Watcher
   changes only BirdNET-Go's range-filter threshold and keeps its other settings;
   BirdNET-Go then rebuilds its species list, which takes a few seconds.
   **Bird recordings**: Settings also shows how full the folder BirdNET-Go saves its
   recordings to is (read where Home Assistant can see it, so a share with a size limit
   counts against that limit; otherwise from BirdNET-Go's own disk list) and how many
   recordings are kept for good, and lets a Home Assistant administrator choose how long
   they are kept: 30, 60 or 90 days, or *Until space runs low* (the oldest go once the
   folder is 85% full). BirdNET-Go removes the oldest first and never a kept recording,
   and Watcher changes only its retention policy and age or percentage. BirdNET-Go cannot
   combine a time limit with a space limit, so every 15 minutes Watcher checks the folder:
   at 90% full it switches a time limit to *Until space runs low* and raises a Home
   Assistant notification, and it refuses a time limit while the folder is that full.
   A change that could remove recordings asks first. There is no *Clean up now* (BirdNET-Go
   has no such call; it tidies up by itself every 15 minutes) and no recordings count
   (BirdNET-Go keeps its detection rows when it removes a recording, so only scanning the
   folder could count them). BirdNET-Go's clean-up leaves the spectrogram pictures alone
   (its `keepSpectrograms` setting).
   **Keep this recording**: BirdNET-Go removes recordings by the rule chosen under
   *Bird recordings* above. A heard visit's page has a *Keep recording* button (a Home
   Assistant administrator can press it; everyone else sees whether it is on). It
   locks that detection in BirdNET-Go, and BirdNET-Go's clean-up skips locked
   detections, so the sound stays for good; pressing it again lets the normal
   clean-up apply. Calls announced with detection number 0 (see above) have no
   BirdNET-Go detection of their own to lock, so they show no button.
   **Both models agreed**: BirdNET-Go runs BirdNET v3.0 and Perch together and keeps which of them heard
   each call. The Home Assistant integration reads that list for every new heard visit and tells the plugin
   (it never changes BirdNET-Go). When two different models named the visit's species, the visit page and
   the review list show a small *Both models agreed* chip and the plugin counts it as evidence toward
   *Likely* (the 60 % floor and the rare-bird rule still apply, and two models naming different animals is
   still a *Check*). BirdNET-Go's own *unlikely* tag is trusted too: such a call is never *Likely* and goes
   to *Check* with the reason "BirdNET-Go thinks this may not be a real call." Agreement is a hint, not proof
   (`audio-eval/results.md` measured it as no better than one model alone).
   **Corrections reach BirdNET-Go**: when a Home Assistant administrator confirms a heard visit, picks another
   species or marks it *Not an animal*, Watcher also tells BirdNET-Go (reviewed *correct*, species changed,
   or *false positive*). It waits 11 seconds so the 10-second *Undo* can still take it back. This is best
   effort: if BirdNET-Go is slow or down, the correction in Watcher stands, one warning is logged and the
   attempt shows in the integration's diagnostics (`birdnet_reviews`; the models lookup above is
   `birdnet_models`). Locked detections are never touched, and "also heard" is not sent. BirdNET-Go has no
   way to clear a review, so an *Undo* after the change was sent puts the earlier answer back where there
   was one and otherwise leaves BirdNET-Go's verdict as it is (the diagnostics say so).
5. **Optional: reference sounds and photos** — nothing to set up: *Play reference* uses
   recordings from [iNaturalist](https://www.inaturalist.org). For clearer, quality-rated
   songs and calls, add a free [Xeno-canto](https://xeno-canto.org) API key (shown on
   your account page there) under Settings → Devices & Services → Watcher → Configure;
   it is tried first and iNaturalist fills in what it lacks. A species is looked up
   the first time you press the button and the answer is kept 45 days (7 days when
   nothing was found). A recording is downloaded the first time it is played and kept
   on the Home Assistant host (at most 64 MB in `.storage/watcher_reference`, least
   recently played removed first). (Cornell's Macaulay Library, which Merlin uses, is
   not an option: its search is behind a bot check.)
   **Reference photos** work the same way and need nothing either: a species without a
   photo of your own gets BirdNET-Go's picture if it has one (birds), else iNaturalist's
   default photo (mammals, frogs, insects), else the picture of its Wikipedia article.
   The panel names the photographer and licence under the picture. Looked-up pictures
   are kept 30 days (a week when no source has one) and downloaded on first view into
   `.storage/watcher_reference_photos` (at most 48 MB, least recently shown removed first).
   **Species descriptions** are the same kind of lookup: a species' sheet shows the first few
   sentences of its Wikipedia article (the article of its scientific name, which BirdNET-Go or
   iNaturalist tells Watcher), credited and linked, under the article's CC BY-SA 4.0 licence. They
   are kept 30 days (a week when there is no article) in `.storage/watcher.species_descriptions`
   and asked for when a sheet opens: the sheet opens at once and its *About* text fills in when Wikipedia
   answers; a slow or missing article just leaves it out.
   **Weather and spectrogram** on a recording need nothing to set up either, but need BirdNET-Go:
   a heard visit (or a sighting with its call linked) shows the weather when the bird called, in
   your Home Assistant's temperature unit, if BirdNET-Go has a weather source set up, and a
   spectrogram (a picture of the sound, drawn by BirdNET-Go from the saved recording). Watcher
   keeps neither; it asks BirdNET-Go when a sheet opens and remembers the weather in memory.
   When BirdNET-Go is slow, or has not drawn a picture yet, the recording shows a quiet
   *Picture not ready* instead of a broken image and the panel asks again by itself while the
   picture is on screen (after 2 seconds, then 15, 45, 120 and 300 seconds, about 8 minutes in all, then it
   stops); Watcher's own answer to a picture never takes longer than 10 seconds, and opening a
   sighting's recordings asks the Scrypted plugin once, however many recordings it has.
6. **Optional: notifications** — an automation on the `event.watcher_*` entities;
   each event carries `species`, `visit_id`, `notify` and `first_ever`, and the visit
   page is `/watcher/visit?v=<visit_id>`. An event fires once, when a visit is first
   created; later changes to that visit (its clip finishing, a correction, a merge)
   never fire it again, not even after Home Assistant restarts.

**Camera clips stopped (visits say "No clip was saved").** Watcher looks for a visit's clip at the
Events Recorder plugin first; if that has none 90 seconds after the visit started, Watcher cuts the
clip itself from Scrypted NVR's continuous recording (5 s before the visit to 10 s after it, at most
60 s, H.264). Visits that already ended with no clip are given the same second chance at start-up and
once a day, as long as the NVR still has the footage (its "Video Retention (Days)", 3 by default), so
an outage of the Events Recorder is recovered rather than lost. Every clip is also copied into
Watcher's own store on the NVR disk (`/NVR/watcher/clips/<camera>/<visit>.mp4`), which neither the
Events Recorder's pruning nor the NVR's retention touches (only a delete does: yours, or the nightly removal, after 90 days, of clips from visits nobody confirmed). The Events Recorder's published 0.0.52
(2026-10-05) does not load in Scrypted, and when it does run it saves a snapshot for every detection
update. `python3 tools/patch_events_recorder.py` downloads that release, fixes both and redeploys it;
re-run it if Scrypted reinstalls 0.0.52, and retire it once upstream ships a release that loads.

## Upgrading from Kestrel (1.x)

Watcher 2.0.0 is Kestrel under a new name, and Scrypted and Home Assistant treat a new name as a new thing, so nothing
carries over by itself. Two one-time steps move everything; neither deletes anything of the old install.

1. **Scrypted plugin.** Install `@nphil/watcher` next to the old `@nphil/kestrel` (it starts with an empty database and
   a new key). Stop it (Scrypted's plugin page, or `kill` through the plugin service), then on the Scrypted host run
   `python3 scrypted-plugin/scripts/migrate-from-kestrel.py --dry-run` and, if it looks right, the same with `--replace-db`
   (the new plugin has already made a database of its own). It copies the database (history, settings, and the API key
   Home Assistant already holds), the pictures and the clips (hard links where the disk is the same, so it costs almost no
   space) and rewrites the file paths stored in the database; the old plugin is never changed. Start the new plugin again,
   check that `health`, `species` and `visits` answer the same with `X-Watcher-Key` as they do for the old plugin with
   `X-Kestrel-Key`, then park the old plugin by emptying its *Wildlife cameras* setting (its data stays, so you can switch
   it back on).
2. **Home Assistant.** The Marketplace cannot update Kestrel to Watcher in place: it refuses both the update and an
   uninstall while a `kestrel` config entry exists (the domain changed). So:
   1. Rename the entity ids from `kestrel_…` to `watcher_…` in *Settings > Entities* (Home Assistant moves the history
      to the new id), or leave them and accept new ones.
   2. Delete the Kestrel integration entry, uninstall Kestrel in the Marketplace, then install Watcher (version 2.0.0 or later)
      from the same repository. No restart is needed for a new integration.
   3. Add the *Watcher* integration: plugin address `…/endpoint/@nphil/watcher/public` and the same API key. Re-enter the
      options (event wait, audio service address and key, Xeno-canto key) in its *Configure* dialog.
   4. Change anything of yours that names `event.kestrel_…`, the `/kestrel/…` panel address or a `custom:kestrel-…` card.

   If you install Watcher by copying `custom_components/watcher` (so the Kestrel entry still exists), adding *Watcher* offers
   **Take over Kestrel** instead: one click moves the entities, device, saved data and cached recordings across, **keeping
   every entity's registry id and settings** (area, name, hidden) and renaming `kestrel_…` to `watcher_…`. Watcher stops a
   still-running Kestrel entry itself (it unloads it, it does not disable it), removes it, and retries if it will not stop.

Some names intentionally still say `kestrel`: the separate audio service (`kestrel-audio`, header `X-Kestrel-Audio-Key`),
the detector model id `kestrel_ens_c448` that Scrypted's ONNX plugin points at, the history in
[`docs/detector-changes.md`](docs/detector-changes.md), and the American Kestrel (a bird). They are separate pieces with
their own deployments; renaming them is a separate decision.

## Privacy and footprint

- Everything runs locally, with one exception: *Play reference*, the reference photos and the
  species descriptions ask iNaturalist, Wikipedia (and Xeno-canto, if you added a key) for a
  recording, a picture or a few sentences about a species **by name**, from the Home Assistant
  host. No picture, recording
  or camera data is sent, the browser never contacts those sites, and your Xeno-canto
  key goes only to Xeno-canto and is never written to a log or to diagnostics.
- The plugin API requires a key; media reaches the browser only through Home
  Assistant with signed, expiring links.
- Snapshots and crops are kept 30 days (except the best photo per species and
  corrected examples), visit history 3 years, learning data capped; Watcher stays
  within a 300 MB budget and reports its size on the AI check-up page.
- Microphones near doors hear people: choose which cameras BirdNET-Go listens to,
  and keep its web UI behind Home Assistant.

## Development

Repository map, how to run every test set and the release steps are in [AGENTS.md](AGENTS.md).

- Home Assistant integration tests need no Home Assistant install:
  `python3 -m unittest discover -s tests -v`.
- Tests that load the real integration into Home Assistant (`tests/ha`) use Home Assistant's own
  test harness: `pip install "pytest-homeassistant[bluetooth]"`, then `pytest`. A weekly GitHub
  run repeats them against the current Home Assistant beta.
- Plugin tests: see [scrypted-plugin/README.md](scrypted-plugin/README.md). Panel: [dashboard/README.md](dashboard/README.md).

### Watcher bench: fake wildlife on demand

`tools/watcher_bench` makes any animal show up in a test copy of Watcher, so a screen can be checked without waiting
for a real bird. The idea comes from the bench in [Birdsong](https://github.com/dopeytree/birdsong). Nothing in it
touches your real cameras, Scrypted, MQTT or Home Assistant, and it needs no network.

```
node --experimental-strip-types tools/watcher_bench/bench.mjs serve      # then open http://127.0.0.1:8770/bench
```

- **What it runs.** A small Watcher plugin of its own, built from the plugin's real parts (the store on a temp
  database, the heard-call ingest, the sighting-and-call linker, the detection-box recorder), next to the dashboard's
  test page. It rebuilds the test page first, so it shows your current dashboard code. Ctrl-C stops it and deletes its
  temp folder (under `$CODY_DATA_SCRATCH`, else the system temp folder).
- **Heard.** Type a few letters of an animal and pick it. The bench sends a message shaped like BirdNET-Go's MQTT
  message (BirdNET v3.0, Perch, old 2.4 or none; "the two disagree"; tagged "unlikely"; common, rare or unknown occurrence; a clip name)
  through the plugin's own reader. You see the tier Watcher gives it (Likely, Possible, Check), repeats and first-ever
  flags. An insect call is dropped, as the real plugin does.
- **Seen.** An animal walks across a camera, 12 detection events with a moving box (named after the first second,
  with a second unnamed animal passing), plus a 3 second clip. Open the visit and switch the box button on to check the
  overlay on a 16:9, 4:3 and portrait picture (cameras 88, 103, 104).
- **Again, Drop, Reset.** Again sends the same thing as a new moment (a bird heard again soon folds into its visit as a
  repeat). Drop takes back the newest visit. Reset wipes the sandbox.
- **From a terminal** (a running bench is needed for everything but `search`):
  `bench.mjs search card`, `bench.mjs hear "great horned owl" --model disagree`, `bench.mjs hear "winter wren" --unlikely`, `bench.mjs see coyote --camera 103` (`--frames 2` a brief sighting, `--still` a motionless animal that is held as a fixed object after three of them, `--person` a person at the animal),
  `bench.mjs again | drop | reset | state`; `--json` gives the raw answer.
- **Species** come from `classifier/species/atlanta.json` (what a camera can name) merged with
  `tools/watcher_bench/data/birdnet-go-labels.txt`, a snapshot of the BirdNET-Go add-on's range-filter list (refresh it
  by saving that list's `label` fields over the file).
- **The test page can show it without the bench page:** `/watcher/wildlife?bench=1` reads the bench's data.
  Visits made in the bench can be opened and corrected there like the fixtures; the correction stays in the page.
- **Tests:** `node --experimental-strip-types --test tools/watcher_bench/test/*.test.mjs` checks every message and
  event shape against the plugin's real readers and runs the sandbox end to end.
- **Not covered:** it does not publish to a real MQTT broker, and BirdNET-Go's live message shape could not be captured
  (the broker wants a login), so the message follows what the plugin reads (`scrypted-plugin/src/heard.ts`).

## Licences

- Watcher code: MIT ([LICENSE](LICENSE)).
- EVA-02 iNat21 weights (timm): CC BY-NC 4.0 — personal, non-commercial use; the
  exported classifier inherits this.
- Inter typeface (`tools/fonts`): SIL Open Font License.
- BirdNET-Go and its models keep their own licences.
- Reference recordings belong to their recordists (Xeno-canto: Creative Commons,
  mostly BY-NC-SA; iNaturalist: the observer's licence, sometimes all rights
  reserved). Watcher names the recordist and links to the recording's page; it is for
  personal, non-commercial listening.
- Reference photos belong to their photographers (iNaturalist: the photographer's
  licence, often all rights reserved; Wikipedia: the Wikimedia Commons licence, shown
  with the picture). Watcher names the photographer and links to the source; it is for
  personal, non-commercial viewing.
- Species descriptions are the opening sentences of the species' Wikipedia article, shared under
  CC BY-SA 4.0 ([creativecommons.org](https://creativecommons.org/licenses/by-sa/4.0/)). Watcher
  credits Wikipedia and links to the article.
