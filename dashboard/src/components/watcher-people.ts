import { BASE_CSS, type ToastOptions } from "lucent-ha";
import { LitElement, css, html, nothing, type PropertyValues, type TemplateResult } from "lit";
import { callWS } from "../api.ts";
import { ago, dateTime } from "../format.ts";
import {
  ALERT_ABOUT, ALERT_OPTIONS, VISIT_FILTERS, alertChoice, asCameras, asFaces, asPeople, asPerson, asPhotos, asStatus, asTeach, asVisit, asVisits,
  mergeTargets, mergeVisits, nameProblem, needsReview, teachToast, teachable, visitDetail, visitQuery, visitTitle,
  type PeopleCamera, type PeopleSettings, type PeopleStatus, type Person, type PersonFace, type PersonPhoto, type PersonVisit, type TeachAction, type VisitFilter,
} from "../people.ts";
import type { HomeAssistant, PeoplePushType } from "../types.ts";

const PAGE = 24;
/** A burst of events (a visit is updated every few seconds while someone stands there) is answered with one refresh. */
const REFRESH_MS = 600;
const SECTIONS = [{ value: "visits", label: "Recent visits" }, { value: "people", label: "People" }, { value: "settings", label: "Settings" }];
const ON_OFF = [{ value: "on", label: "On" }, { value: "off", label: "Off" }];

type Section = "visits" | "people" | "settings";
type Phase = "loading" | "ready" | "failed";
/** What a two-step button is about to do. Nothing is deleted or merged by one tap. */
type Ask = "delete-visit" | "delete-person" | "merge" | "delete-photo";

/** The People tab: who was seen at the door, a way to teach Watcher who they are, a manager for the people it knows and their reference photos,
 * and the settings (cameras, naming at night, an alert choice per camera). The server is the Scrypted plugin behind the integration's
 * `watcher/people/*` commands; this element keeps no copy of a face, only the signed links the server hands out. Fires `toast` (ToastOptions). */
export class WatcherPeople extends LitElement {
  static properties = {
    hass: { attribute: false },
    /** Sheets add a browser-history step in the panel, so Back closes them. */
    history: { type: Boolean },
    _phase: { state: true }, _section: { state: true }, _filter: { state: true }, _camera: { state: true },
    _status: { state: true }, _visits: { state: true }, _more: { state: true }, _people: { state: true },
    _open: { state: true }, _faces: { state: true }, _faceId: { state: true }, _naming: { state: true }, _newName: { state: true },
    _person: { state: true }, _photos: { state: true }, _renameTo: { state: true }, _mergeInto: { state: true }, _addName: { state: true }, _photoId: { state: true },
    _ask: { state: true }, _busy: { state: true }, _problem: { state: true },
  };

  declare hass: HomeAssistant | undefined;
  declare history: boolean;
  declare _phase: Phase;
  declare _section: Section;
  declare _filter: VisitFilter;
  declare _camera: string;
  declare _status: PeopleStatus | null;
  declare _visits: PersonVisit[];
  declare _more: boolean;
  declare _people: Person[];
  declare _open: PersonVisit | null;
  declare _faces: PersonFace[];
  declare _faceId: string | null;
  declare _naming: boolean;
  declare _newName: string;
  declare _person: Person | null;
  declare _photos: PersonPhoto[];
  declare _renameTo: string;
  declare _mergeInto: string;
  declare _addName: string;
  declare _photoId: string | null;
  declare _ask: Ask | null;
  declare _busy: boolean;
  declare _problem: string;
  private _started = false;
  private _refreshTimer: number | undefined;
  /** Bumps whenever a sheet is opened or closed, so a slow answer for a sheet that is gone is dropped. */
  private _sheetRun = 0;

  constructor() {
    super();
    this.history = false;
    this._phase = "loading"; this._section = "visits"; this._filter = "all"; this._camera = "";
    this._status = null; this._visits = []; this._more = false; this._people = [];
    this._open = null; this._faces = []; this._faceId = null; this._naming = false; this._newName = "";
    this._person = null; this._photos = []; this._renameTo = ""; this._mergeInto = ""; this._addName = ""; this._photoId = null;
    this._ask = null; this._busy = false; this._problem = "";
  }

  protected willUpdate(changed: PropertyValues): void {
    if (changed.has("hass") && this.hass && !this._started) { this._started = true; void this._load(); }
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    window.clearTimeout(this._refreshTimer);
  }

  /** The panel forwards the plugin's events here; the tab refreshes behind what is on screen. */
  onPush(_type: PeoplePushType): void {
    window.clearTimeout(this._refreshTimer);
    this._refreshTimer = window.setTimeout(() => void this._refresh(), REFRESH_MS);
  }

  private _say(toast: ToastOptions): void {
    this.dispatchEvent(new CustomEvent<ToastOptions>("toast", { detail: toast, bubbles: true, composed: true }));
  }

  // ---- loading ------------------------------------------------------------------------------------------------------------------

  private async _load(): Promise<void> {
    const hass = this.hass;
    if (!hass) return;
    this._phase = "loading";
    try {
      this._status = asStatus(await callWS<unknown>(hass, "watcher/people/status"));
      if (!this._status) throw new Error("No status");
      await Promise.all([this._loadVisits(false), this._loadPeople()]);
      this._phase = "ready";
    } catch { this._phase = "failed"; }
  }

  private _query(before?: number): Record<string, unknown> { return visitQuery(this._filter, this._camera, PAGE, before); }

  /** Loads the first page again, or the page after the last visit shown. The newest page replaces what it covers, so a deleted visit goes. */
  private async _loadVisits(older: boolean): Promise<void> {
    const hass = this.hass;
    if (!hass) return;
    const last = this._visits[this._visits.length - 1];
    const page = asVisits(await callWS<unknown>(hass, "watcher/people/visits", this._query(older ? last?.startedAt : undefined)));
    this._more = page.length >= PAGE;
    if (older) this._visits = mergeVisits(this._visits, page);
    else {
      const oldest = page[page.length - 1]?.startedAt ?? 0;
      this._visits = page.length >= PAGE ? [...page, ...this._visits.filter((visit) => visit.startedAt < oldest)] : page;
    }
  }

  private async _refresh(): Promise<void> {
    const hass = this.hass;
    if (!hass || this._phase !== "ready") return;
    try {
      this._status = asStatus(await callWS<unknown>(hass, "watcher/people/status")) ?? this._status;
      await Promise.all([this._loadVisits(false), this._loadPeople()]);
    } catch { /* the next event or tap shows it as it is by then */ }
  }

  private async _loadPeople(): Promise<void> {
    if (!this.hass) return;
    this._people = asPeople(await callWS<unknown>(this.hass, "watcher/people/persons"));
  }

  private async _setSection(section: Section): Promise<void> {
    this._section = section;
    this._problem = "";
    if (section === "people") {
      try { await this._loadPeople(); } catch { this._problem = "The list of people didn't load. Try again."; }
    }
  }

  private async _setFilter(filter: VisitFilter, camera = this._camera): Promise<void> {
    this._filter = filter;
    this._camera = camera;
    this._problem = "";
    try { await this._loadVisits(false); } catch { this._problem = "Visits didn't load. Try again."; }
  }

  // ---- one visit: look, then teach ------------------------------------------------------------------------------------------------

  private async _openVisit(visit: PersonVisit): Promise<void> {
    const run = ++this._sheetRun;
    this._open = visit; this._faces = []; this._faceId = visit.bestFaceId; this._naming = false; this._newName = ""; this._ask = null; this._problem = "";
    if (!this.hass) return;
    try {
      const raw = await callWS<unknown>(this.hass, "watcher/people/visit", { visit_id: visit.id });
      if (run !== this._sheetRun) return;
      const faces = asFaces(raw);
      const fresh = asVisit((raw as { visit?: unknown } | null)?.visit);
      if (fresh) this._open = fresh;
      this._faces = faces;
      this._faceId = faces.some((face) => face.id === (fresh ?? visit).bestFaceId) ? (fresh ?? visit).bestFaceId : faces.find(teachable)?.id ?? null;
    } catch { if (run === this._sheetRun) this._problem = "The faces in this visit didn't load. You can still answer."; }
  }

  private _closeVisit = (): void => { this._sheetRun++; this._open = null; this._ask = null; this._problem = ""; };

  private async _teach(action: TeachAction, who?: { id?: string; name?: string }): Promise<void> {
    const visit = this._open;
    if (!visit || !this.hass || this._busy) return;
    this._busy = true;
    this._problem = "";
    const fields: Record<string, unknown> = { visit_id: visit.id, action };
    if (who?.id) fields.person_id = who.id;
    if (who?.name) fields.name = who.name;
    if (this._faceId && action !== "unknown") fields.face_id = this._faceId;
    try {
      const result = asTeach(await callWS<unknown>(this.hass, "watcher/people/teach", fields));
      const saved = result.visit ?? { ...visit, reviewed: true };
      this._visits = this._visits.map((item) => item.id === saved.id ? saved : item);
      this._busy = false;
      this._say({ ...teachToast(action, result, result.person?.name ?? who?.name ?? null), durationMs: result.refused ? 9000 : 4000 });
      void this._refresh();
      this._advance(visit.id);
    } catch {
      this._busy = false;
      this._problem = "That answer wasn't saved. Try again.";
    }
  }

  /** In the review list, the next visit still waiting is opened; otherwise the sheet closes. */
  private _advance(from: string): void {
    if (this._filter === "review") {
      const next = this._visits.find((visit) => visit.id !== from && needsReview(visit));
      if (next) { void this._openVisit(next); return; }
    }
    this._closeVisit();
  }

  private async _deleteVisit(): Promise<void> {
    const visit = this._open;
    if (!visit || !this.hass || this._busy) return;
    this._busy = true;
    try {
      await callWS<unknown>(this.hass, "watcher/people/visit/delete", { visit_id: visit.id });
      this._visits = this._visits.filter((item) => item.id !== visit.id);
      this._busy = false;
      this._say({ message: "Visit deleted", kind: "success", durationMs: 3500 });
      this._closeVisit();
      void this._refresh();
    } catch { this._busy = false; this._problem = "That visit wasn't deleted. Try again."; }
  }

  // ---- the people Watcher knows ----------------------------------------------------------------------------------------------------

  private async _openPerson(person: Person): Promise<void> {
    const run = ++this._sheetRun;
    this._person = person; this._photos = []; this._renameTo = person.name; this._mergeInto = ""; this._photoId = null; this._ask = null; this._problem = "";
    if (!this.hass) return;
    try {
      const raw = await callWS<unknown>(this.hass, "watcher/people/person", { person_id: person.id });
      if (run !== this._sheetRun) return;
      this._photos = asPhotos(raw);
      this._person = asPerson((raw as { person?: unknown } | null)?.person) ?? person;
    } catch { if (run === this._sheetRun) this._problem = "The photos didn't load. Try again."; }
  }

  private _closePerson = (): void => { this._sheetRun++; this._person = null; this._ask = null; this._problem = ""; };

  /** Runs one change to the people list, then shows the list as the server has it. `then` says what the sheet does afterwards. */
  private async _change(run: () => Promise<unknown>, done: string, failed: string, then: "stay" | "close"): Promise<boolean> {
    if (this._busy) return false;
    this._busy = true;
    this._problem = "";
    try {
      await run();
    } catch (error) {
      this._busy = false;
      this._ask = null;
      this._problem = (error as { code?: string } | null)?.code === "conflict" ? "Another person already has that name. Merge them instead." : failed;
      return false;
    }
    this._busy = false;
    this._ask = null;
    this._say({ message: done, kind: "success", durationMs: 3500 });
    try { await this._loadPeople(); await this._loadVisits(false); this._status = asStatus(await callWS<unknown>(this.hass as HomeAssistant, "watcher/people/status")) ?? this._status; } catch { /* shown as it is on the next refresh */ }
    if (then === "close") this._closePerson();
    return true;
  }

  private async _rename(): Promise<void> {
    const person = this._person;
    if (!person || !this.hass) return;
    const problem = nameProblem(this._renameTo, this._people, person.id);
    if (problem) { this._problem = problem; return; }
    const hass = this.hass;
    const name = this._renameTo.trim();
    if (await this._change(() => callWS<unknown>(hass, "watcher/people/person/rename", { person_id: person.id, name }), `Renamed to ${name}`, "That name wasn't saved. Try again.", "stay")) this._person = { ...person, name };
  }

  private async _merge(): Promise<void> {
    const person = this._person;
    const into = this._people.find((item) => item.id === this._mergeInto);
    if (!person || !into || !this.hass) return;
    const hass = this.hass;
    await this._change(() => callWS<unknown>(hass, "watcher/people/person/merge", { person_id: person.id, into: into.id }), `${person.name} merged into ${into.name}`, "They weren't merged. Try again.", "close");
  }

  private async _deletePerson(): Promise<void> {
    const person = this._person;
    if (!person || !this.hass) return;
    const hass = this.hass;
    await this._change(() => callWS<unknown>(hass, "watcher/people/person/delete", { person_id: person.id }), `${person.name} deleted`, "That person wasn't deleted. Try again.", "close");
  }

  private async _deletePhoto(): Promise<void> {
    const person = this._person;
    const photoId = this._photoId;
    if (!person || !photoId || !this.hass) return;
    const hass = this.hass;
    if (await this._change(() => callWS<unknown>(hass, "watcher/people/photo/delete", { photo_id: photoId }), "Photo deleted", "That photo wasn't deleted. Try again.", "stay")) {
      this._photos = this._photos.filter((photo) => photo.id !== photoId);
      this._photoId = null;
    }
  }

  private async _addPerson(): Promise<void> {
    const hass = this.hass;
    if (!hass) return;
    const problem = nameProblem(this._addName, this._people);
    if (problem) { this._problem = problem; return; }
    const name = this._addName.trim();
    if (await this._change(() => callWS<unknown>(hass, "watcher/people/person/create", { name }), `${name} added`, "That person wasn't added. Try again.", "stay")) this._addName = "";
  }

  // ---- settings -------------------------------------------------------------------------------------------------------------------------

  private async _setCamera(camera: PeopleCamera, patch: { enabled?: boolean; alert?: string }): Promise<void> {
    if (!this.hass || this._busy) return;
    this._busy = true;
    this._problem = "";
    try {
      const raw = await callWS<unknown>(this.hass, "watcher/people/camera/set", { camera: camera.key, ...patch });
      const saved = asCameras({ cameras: [(raw as { camera?: unknown } | null)?.camera] })[0] ?? { ...camera, ...patch, alert: alertChoice(patch.alert ?? camera.alert) };
      if (this._status) this._status = { ...this._status, cameras: this._status.cameras.map((item) => item.key === camera.key ? saved : item) };
    } catch { this._problem = `${camera.name} wasn't saved. Nothing was changed.`; }
    this._busy = false;
  }

  private async _setNight(on: boolean): Promise<void> {
    if (!this.hass || this._busy || !this._status?.settings) return;
    this._busy = true;
    this._problem = "";
    try {
      await callWS<unknown>(this.hass, "watcher/people/settings/set", { settings: { nightNaming: on } });
      this._status = { ...this._status, settings: { ...this._status.settings as PeopleSettings, nightNaming: on } };
    } catch { this._problem = "That setting wasn't saved. Nothing was changed."; }
    this._busy = false;
  }

  // ---- drawing ------------------------------------------------------------------------------------------------------------------

  static styles = [BASE_CSS, css`
    :host { display: block; min-width: 0; }
    h2, h3, h4, p { margin: 0; }
    .sr-only { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
    .page { display: grid; gap: var(--lu-space-4); }
    .top { display: grid; gap: var(--lu-space-3); }
    .toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: var(--lu-space-2) var(--lu-space-3); }
    .toolbar watcher-lu-segmented { flex: 1 1 16rem; }
    .field { box-sizing: border-box; width: 100%; min-height: var(--lu-target); padding: 0 var(--lu-space-4); border: 1px solid var(--lu-edge-raised); border-radius: var(--lu-radius-control); color: var(--lu-ink); background: var(--lu-tile); font: 400 var(--lu-type-body) var(--lu-font); }
    .field::placeholder { color: var(--lu-ink-3); }
    select.field { width: auto; min-width: 10rem; max-width: 100%; }
    .muted { color: var(--lu-ink-2); font-size: var(--lu-type-label); }
    .problem { display: flex; gap: var(--lu-space-2); align-items: center; padding: var(--lu-space-3); border-radius: var(--lu-radius-control); color: var(--lu-ink); background: var(--lu-tile); border: 1px solid var(--lu-edge-raised); font-size: var(--lu-type-label); }
    .cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 11rem), 1fr)); gap: var(--lu-space-3); min-width: 0; }
    .visit { display: grid; align-content: start; gap: var(--lu-space-2); min-width: 0; padding: var(--lu-space-2); text-align: left; font: inherit; color: inherit; cursor: pointer; border: 0; }
    .visit:focus-visible, .photo:focus-visible, .face:focus-visible { outline: 2px solid var(--lu-accent, currentColor); outline-offset: 2px; }
    .visit watcher-lu-image { --lu-image-radius: var(--lu-radius-control); }
    .visit strong { font-size: var(--lu-type-body); font-weight: 620; overflow-wrap: anywhere; }
    .visit .line { display: flex; flex-wrap: wrap; align-items: center; gap: var(--lu-space-1) var(--lu-space-2); min-width: 0; }
    .rows { display: grid; gap: var(--lu-space-2); margin: 0; padding: 0; list-style: none; }
    .row { display: flex; align-items: center; justify-content: space-between; gap: var(--lu-space-3); min-height: var(--lu-target); padding: var(--lu-space-3) var(--lu-space-4); min-width: 0; }
    .row > div { display: grid; gap: 2px; min-width: 0; }
    .row strong { font-weight: 620; overflow-wrap: anywhere; }
    .cam { display: grid; gap: var(--lu-space-3); padding: var(--lu-space-4); }
    .cam .head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--lu-space-2); }
    .add { display: flex; flex-wrap: wrap; gap: var(--lu-space-2); }
    .add .field { flex: 1 1 12rem; }
    .body { display: grid; gap: var(--lu-space-4); min-width: 0; }
    .body watcher-lu-image, .body video { border-radius: var(--lu-radius-card); width: 100%; }
    .body video { display: block; max-height: 22rem; background: #000; }
    .who { display: grid; gap: var(--lu-space-1); }
    .who strong { font-size: var(--lu-type-title); font-weight: 620; line-height: 1.2; overflow-wrap: anywhere; }
    .section-title { font-size: var(--lu-type-label); font-weight: 620; color: var(--lu-ink-2); }
    .faces, .photos { display: grid; grid-template-columns: repeat(auto-fill, minmax(5rem, 1fr)); gap: var(--lu-space-2); min-width: 0; }
    .face, .photo { position: relative; display: block; width: 100%; min-width: 0; min-height: 44px; padding: 0; border: 2px solid transparent; border-radius: var(--lu-radius-control); overflow: hidden; background: var(--lu-tile); cursor: pointer; color: inherit; font: inherit; }
    .face img, .photo img { display: block; width: 100%; aspect-ratio: 1; object-fit: cover; }
    .face[aria-pressed="true"], .photo[aria-pressed="true"] { border-color: var(--lu-accent, currentColor); }
    .photo small { position: absolute; inset: auto 0 0 0; padding: 2px var(--lu-space-1); background: rgb(0 0 0 / .6); color: #fff; font-size: var(--lu-type-caption); text-align: left; }
    .actions { display: flex; flex-wrap: wrap; gap: var(--lu-space-2); }
    .confirm { display: grid; gap: var(--lu-space-2); padding: var(--lu-space-3); border-radius: var(--lu-radius-control); border: 1px solid var(--lu-edge-raised); }
    .engine { display: flex; flex-wrap: wrap; align-items: center; gap: var(--lu-space-2); }
    @media (prefers-reduced-motion: reduce) { * { transition: none !important; } }
  `];

  private _renderEngine() {
    const status = this._status;
    if (!status || status.engine === "ready") return nothing;
    const text = status.engine === "error" ? `Face recognition has a problem: ${status.engineMessage || "it didn't start"}.` : "Face recognition is starting. New visits are named once it is ready.";
    return html`<p class="problem" role="status"><ha-icon .icon=${status.engine === "error" ? "mdi:alert-circle-outline" : "mdi:timer-sand"}></ha-icon><span>${text}</span></p>`;
  }

  private _renderVisits() {
    const status = this._status;
    const cameras = status?.cameras ?? [];
    const options = VISIT_FILTERS.map((option) => option.value === "review" && status?.unreviewed ? { ...option, count: status.unreviewed } : option);
    const empty = this._filter === "review" ? { icon: "mdi:check-circle-outline", heading: "All caught up", message: "No visits are waiting for you." } : { icon: "mdi:account-search-outline", heading: "No visits yet", message: this._camera || this._filter !== "all" ? "Nothing matches this filter." : "Watcher lists a visit here when a camera sees a person. Choose the cameras to watch in Settings." };
    return html`
      <div class="toolbar">
        <watcher-lu-segmented label="Show visits" .options=${options} .value=${this._filter} @lu-change=${(event: CustomEvent<{ value: string }>) => { event.stopPropagation(); void this._setFilter(event.detail.value as VisitFilter); }}></watcher-lu-segmented>
        ${cameras.length > 1 ? html`<select class="field" aria-label="Camera" .value=${this._camera} @change=${(event: Event) => void this._setFilter(this._filter, (event.currentTarget as HTMLSelectElement).value)}>
          <option value="">All cameras</option>${cameras.map((camera) => html`<option value=${camera.key} ?selected=${camera.key === this._camera}>${camera.name}</option>`)}
        </select>` : nothing}
      </div>
      ${this._visits.length ? html`<div class="cards">${this._visits.map((visit) => this._renderCard(visit))}</div>
        ${this._more ? html`<div class="actions"><watcher-lu-button kind="secondary" label="Show older" @click=${() => void this._loadVisits(true).catch(() => { this._problem = "Older visits didn't load. Try again."; })}></watcher-lu-button></div>` : nothing}`
        : html`<watcher-lu-state kind="empty" icon=${empty.icon} heading=${empty.heading} message=${empty.message}></watcher-lu-state>`}`;
  }

  private _renderCard(visit: PersonVisit) {
    const title = visitTitle(visit);
    return html`<button type="button" class="visit sheet" aria-label=${`${title}, ${visit.cameraName}, ${ago(visit.startedAt)}. Open`} @click=${() => void this._openVisit(visit)}>
      ${visit.photo ? html`<watcher-lu-image ratio="4/3" fit="cover" .src=${visit.photo} alt=${`${title} at ${visit.cameraName}`}></watcher-lu-image>` : html`<watcher-lu-state kind="empty" compact icon="mdi:image-off-outline" heading="No picture"></watcher-lu-state>`}
      <strong>${title}</strong>
      <span class="muted">${visit.cameraName} · ${ago(visit.startedAt)}</span>
      <span class="line">${visit.known ? nothing : html`<watcher-lu-chip label="Unknown"></watcher-lu-chip>`}${needsReview(visit) ? html`<watcher-lu-chip kind="info" label="To review"></watcher-lu-chip>` : nothing}${visit.clipState === "ready" ? html`<watcher-lu-chip label="Clip"></watcher-lu-chip>` : nothing}</span>
    </button>`;
  }

  private _renderPeople() {
    return html`
      <div class="add"><input class="field" type="text" maxlength="60" placeholder="Add a person" aria-label="Name of a new person" .value=${this._addName} @input=${(event: Event) => { this._addName = (event.currentTarget as HTMLInputElement).value; }} @keydown=${(event: KeyboardEvent) => { if (event.key === "Enter") void this._addPerson(); }}>
        <watcher-lu-button kind="secondary" icon="mdi:plus" label="Add" ?disabled=${this._busy || !this._addName.trim()} @click=${() => void this._addPerson()}></watcher-lu-button></div>
      ${this._people.length ? html`<ul class="rows">${this._people.map((person) => html`<li><button type="button" class="row sheet" style="width:100%;border:0;font:inherit;color:inherit;cursor:pointer;text-align:left" aria-label=${`${person.name}, ${person.photos} ${person.photos === 1 ? "photo" : "photos"}. Open`} @click=${() => void this._openPerson(person)}>
          <div><strong>${person.name}</strong><span class="muted">${person.photos} ${person.photos === 1 ? "photo" : "photos"}${person.lastSeenAt ? ` · seen ${ago(person.lastSeenAt)}` : ""}</span></div>
          <ha-icon .icon=${"mdi:chevron-right"}></ha-icon></button></li>`)}</ul>`
        : html`<watcher-lu-state kind="empty" icon="mdi:account-group-outline" heading="Nobody yet" message="Open a visit and say who it is. Each answer with a clear face becomes a reference photo."></watcher-lu-state>`}`;
  }

  private _renderSettings() {
    const status = this._status;
    const cameras = status?.cameras ?? [];
    const settings = status?.settings;
    return html`
      ${cameras.length ? cameras.map((camera) => html`<section class="cam sheet" aria-label=${camera.name}>
        <div class="head"><h3>${camera.name}</h3></div>
        <div><p class="section-title">Watch this camera</p>
          <watcher-lu-segmented label=${`Watch ${camera.name}`} .options=${ON_OFF} .value=${camera.enabled ? "on" : "off"} ?disabled=${this._busy} @lu-change=${(event: CustomEvent<{ value: string }>) => { event.stopPropagation(); void this._setCamera(camera, { enabled: event.detail.value === "on" }); }}></watcher-lu-segmented></div>
        <div><p class="section-title">Notify about people</p>
          <watcher-lu-segmented label=${`${camera.name} alerts`} .options=${ALERT_OPTIONS} .value=${camera.alert} ?disabled=${this._busy || !camera.enabled} @lu-change=${(event: CustomEvent<{ value: string }>) => { event.stopPropagation(); void this._setCamera(camera, { alert: event.detail.value }); }}></watcher-lu-segmented>
          <p class="muted">${camera.enabled ? ALERT_ABOUT[camera.alert] : "Turn the camera on to choose alerts."}</p></div>
      </section>`) : html`<watcher-lu-state kind="empty" icon="mdi:cctv" heading="No cameras yet" message="Cameras appear here once the server has found them."></watcher-lu-state>`}
      ${settings ? html`<section class="cam sheet" aria-label="Names at night">
        <div class="head"><h3>Name every face at night</h3></div>
        <watcher-lu-segmented label="Name every face at night" .options=${ON_OFF} .value=${settings.nightNaming ? "on" : "off"} ?disabled=${this._busy} @lu-change=${(event: CustomEvent<{ value: string }>) => { event.stopPropagation(); void this._setNight(event.detail.value === "on"); }}></watcher-lu-segmented>
        <p class="muted">Night-vision pictures are grey, and relatives look alike in them. Off: only a large, clear face is named. On: Watcher names small faces too, and gets it wrong more often.</p>
      </section>` : nothing}`;
  }

  private _renderVisitSheet() {
    const visit = this._open;
    const title = visit ? visitTitle(visit) : "";
    const others = visit ? this._people.filter((person) => person.id !== visit.personId) : [];
    return html`<watcher-lu-sheet .open=${!!visit} .history=${this.history} engine="native" layer="person-visit" heading=${title || "Visit"} subheading=${visit ? `${visit.cameraName} · ${dateTime(visit.startedAt)}` : ""} @lu-close=${this._closeVisit}>
      ${visit ? html`<div class="body" aria-busy=${this._busy ? "true" : "false"}>
        ${visit.clip ? html`<video controls playsinline preload="none" aria-label="Clip of this visit" poster=${visit.photo ?? nothing} src=${visit.clip}></video>`
          : visit.photo ? html`<watcher-lu-image ratio="4/3" fit="contain" .src=${visit.photo} alt=${`${title} at ${visit.cameraName}`}></watcher-lu-image>` : nothing}
        ${visit.clipState === "pending" ? html`<p class="muted">The clip isn't ready yet.</p>` : nothing}
        <div class="who"><strong>${title}</strong><span class="muted">${visitDetail(visit)}</span></div>
        ${this._faces.length ? html`<div><p class="section-title">Faces Watcher saw. Tap the one you mean.</p>
          <div class="faces">${this._faces.filter((face) => face.image).map((face) => html`<button type="button" class="face" aria-pressed=${face.id === this._faceId ? "true" : "false"} aria-label=${face.personName ? `Face, looks like ${face.personName}` : "Face"} @click=${() => { this._faceId = face.id; }}><img src=${face.image as string} alt="" loading="lazy"></button>`)}</div></div>` : nothing}
        ${this._problem ? html`<p class="problem" role="alert"><ha-icon .icon=${"mdi:alert-circle-outline"}></ha-icon><span>${this._problem}</span></p>` : nothing}
        <div><p class="section-title">Who is this?</p>
          <div class="actions">
            ${visit.known && visit.personId ? html`<watcher-lu-button kind="primary" icon="mdi:check" label=${`Yes, this is ${visit.personName}`} ?disabled=${this._busy} @click=${() => void this._teach("person", { id: visit.personId as string })}></watcher-lu-button>` : nothing}
            ${others.map((person) => html`<watcher-lu-button kind=${visit.known ? "secondary" : "primary"} label=${`This is ${person.name}`} ?disabled=${this._busy} @click=${() => void this._teach("person", { id: person.id })}></watcher-lu-button>`)}
            <watcher-lu-button kind="secondary" icon="mdi:plus" label="Someone new" ?disabled=${this._busy} @click=${() => { this._naming = !this._naming; }}></watcher-lu-button>
          </div></div>
        ${this._naming ? html`<div class="add"><input class="field" type="text" maxlength="60" placeholder="Their name" aria-label="Name of the new person" .value=${this._newName} @input=${(event: Event) => { this._newName = (event.currentTarget as HTMLInputElement).value; }}>
          <watcher-lu-button kind="primary" label="Save" ?disabled=${this._busy || !this._newName.trim()} @click=${() => { const problem = nameProblem(this._newName, this._people); if (problem) this._problem = problem; else void this._teach("new_person", { name: this._newName.trim() }); }}></watcher-lu-button></div>` : nothing}
        <div class="actions">
          <watcher-lu-button kind="quiet" icon="mdi:close" label="Not a face" ?disabled=${this._busy} @click=${() => void this._teach("not_face")}></watcher-lu-button>
          <watcher-lu-button kind="quiet" icon="mdi:help" label="Don't know" ?disabled=${this._busy} @click=${() => void this._teach("unknown")}></watcher-lu-button>
          <watcher-lu-button kind="quiet" icon="mdi:delete-outline" label="Delete visit" ?disabled=${this._busy} @click=${() => { this._ask = "delete-visit"; }}></watcher-lu-button>
        </div>
        ${this._ask === "delete-visit" ? html`<div class="confirm" role="alertdialog" aria-label="Delete this visit"><p>Delete this visit and its pictures? This can't be undone.</p>
          <div class="actions"><watcher-lu-button kind="primary" label="Delete visit" ?disabled=${this._busy} @click=${() => void this._deleteVisit()}></watcher-lu-button><watcher-lu-button kind="quiet" label="Keep it" @click=${() => { this._ask = null; }}></watcher-lu-button></div></div>` : nothing}
      </div>` : nothing}
    </watcher-lu-sheet>`;
  }

  private _renderPersonSheet() {
    const person = this._person;
    const targets = person ? mergeTargets(this._people, person.id) : [];
    const picked = this._photos.find((photo) => photo.id === this._photoId);
    const into = this._people.find((item) => item.id === this._mergeInto);
    return html`<watcher-lu-sheet .open=${!!person} .history=${this.history} engine="native" layer="person" heading=${person?.name ?? "Person"} subheading=${person ? `${this._photos.length || person.photos} reference ${(this._photos.length || person.photos) === 1 ? "photo" : "photos"}` : ""} @lu-close=${this._closePerson}>
      ${person ? html`<div class="body" aria-busy=${this._busy ? "true" : "false"}>
        ${this._problem ? html`<p class="problem" role="alert"><ha-icon .icon=${"mdi:alert-circle-outline"}></ha-icon><span>${this._problem}</span></p>` : nothing}
        <div><p class="section-title">Reference photos</p>
          ${this._photos.length ? html`<div class="photos">${this._photos.map((photo) => html`<button type="button" class="photo" aria-pressed=${photo.id === this._photoId ? "true" : "false"} aria-label=${`Photo${photo.takenAt ? ` from ${ago(photo.takenAt)}` : ""}${photo.confirmed ? ", confirmed by you" : ""}`} @click=${() => { this._photoId = photo.id === this._photoId ? null : photo.id; this._ask = null; }}><img src=${photo.image} alt="" loading="lazy">${photo.confirmed ? html`<small>Confirmed</small>` : nothing}</button>`)}</div>`
            : html`<p class="muted">No reference photos yet. Answer a visit with this person's name to add one.</p>`}
          ${picked ? html`<div class="actions"><watcher-lu-button kind="secondary" icon="mdi:delete-outline" label="Delete this photo" ?disabled=${this._busy} @click=${() => { this._ask = "delete-photo"; }}></watcher-lu-button></div>` : nothing}
          ${this._ask === "delete-photo" && picked ? html`<div class="confirm" role="alertdialog" aria-label="Delete this photo"><p>Delete this reference photo? ${person.name} is then matched on the other photos.</p>
            <div class="actions"><watcher-lu-button kind="primary" label="Delete photo" ?disabled=${this._busy} @click=${() => void this._deletePhoto()}></watcher-lu-button><watcher-lu-button kind="quiet" label="Keep it" @click=${() => { this._ask = null; }}></watcher-lu-button></div></div>` : nothing}</div>
        <div><p class="section-title">Rename</p>
          <div class="add"><input class="field" type="text" maxlength="60" aria-label="Name" .value=${this._renameTo} @input=${(event: Event) => { this._renameTo = (event.currentTarget as HTMLInputElement).value; }} @keydown=${(event: KeyboardEvent) => { if (event.key === "Enter") void this._rename(); }}>
            <watcher-lu-button kind="secondary" label="Save name" ?disabled=${this._busy || !this._renameTo.trim() || this._renameTo.trim() === person.name} @click=${() => void this._rename()}></watcher-lu-button></div></div>
        ${targets.length ? html`<div><p class="section-title">Merge into someone else</p>
          <p class="muted">Use this when two people are really one. The photos and visits move to the person you choose.</p>
          <div class="add"><select class="field" aria-label="Merge into" .value=${this._mergeInto} @change=${(event: Event) => { this._mergeInto = (event.currentTarget as HTMLSelectElement).value; this._ask = null; }}>
              <option value="">Choose a person</option>${targets.map((target) => html`<option value=${target.id} ?selected=${target.id === this._mergeInto}>${target.name}</option>`)}</select>
            <watcher-lu-button kind="secondary" icon="mdi:call-merge" label="Merge" ?disabled=${this._busy || !into} @click=${() => { this._ask = "merge"; }}></watcher-lu-button></div>
          ${this._ask === "merge" && into ? html`<div class="confirm" role="alertdialog" aria-label="Merge people"><p>Merge ${person.name} into ${into.name}? ${person.name} goes away and this can't be undone.</p>
            <div class="actions"><watcher-lu-button kind="primary" label=${`Merge into ${into.name}`} ?disabled=${this._busy} @click=${() => void this._merge()}></watcher-lu-button><watcher-lu-button kind="quiet" label="Cancel" @click=${() => { this._ask = null; }}></watcher-lu-button></div></div>` : nothing}</div>` : nothing}
        <div class="actions"><watcher-lu-button kind="quiet" icon="mdi:delete-outline" label="Delete person" ?disabled=${this._busy} @click=${() => { this._ask = "delete-person"; }}></watcher-lu-button></div>
        ${this._ask === "delete-person" ? html`<div class="confirm" role="alertdialog" aria-label="Delete this person"><p>Delete ${person.name} and every reference photo? Their past visits stay, but unnamed. This can't be undone.</p>
          <div class="actions"><watcher-lu-button kind="primary" label=${`Delete ${person.name}`} ?disabled=${this._busy} @click=${() => void this._deletePerson()}></watcher-lu-button><watcher-lu-button kind="quiet" label="Keep" @click=${() => { this._ask = null; }}></watcher-lu-button></div></div>` : nothing}
      </div>` : nothing}
    </watcher-lu-sheet>`;
  }

  render(): TemplateResult {
    if (this._phase === "loading") return html`<section class="page" aria-busy="true"><h2 class="sr-only">People</h2><watcher-lu-state kind="loading" variant="tiles" tile="custom" count="6" ratio="4/3" heading="Loading people"></watcher-lu-state></section>`;
    if (this._phase === "failed") {
      return html`<section class="page"><h2 class="sr-only">People</h2><watcher-lu-state kind="empty" icon="mdi:account-off-outline" heading="People isn't available" message="Watcher couldn't reach it. The Watcher server may be offline or too old to have People."><div slot="action"><watcher-lu-button kind="secondary" label="Try again" @click=${() => void this._load()}></watcher-lu-button></div></watcher-lu-state></section>`;
    }
    return html`<section class="page" aria-label="People">
      <h2 class="sr-only">People</h2>
      <div class="top">
        <watcher-lu-segmented label="People sections" .options=${SECTIONS} .value=${this._section} @lu-change=${(event: CustomEvent<{ value: string }>) => { event.stopPropagation(); void this._setSection(event.detail.value as Section); }}></watcher-lu-segmented>
        ${this._renderEngine()}
        ${this._problem && !this._open && !this._person ? html`<p class="problem" role="alert"><ha-icon .icon=${"mdi:alert-circle-outline"}></ha-icon><span>${this._problem}</span></p>` : nothing}
      </div>
      ${this._section === "visits" ? this._renderVisits() : this._section === "people" ? this._renderPeople() : this._renderSettings()}
      ${this._renderVisitSheet()}${this._renderPersonSheet()}
    </section>`;
  }
}

customElements.define("watcher-people", WatcherPeople);

declare global { interface HTMLElementTagNameMap { "watcher-people": WatcherPeople } }
