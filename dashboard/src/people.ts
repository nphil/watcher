// The words and rules of the People tab, kept apart from the screen so they can be tested. The server (the Scrypted plugin, through the integration's
// `watcher/people/*` commands) sends plain objects; every reader here keeps only what is usable and drops the rest, so an older or newer server
// shows less rather than breaking the tab.

export type PersonAlert = "off" | "known" | "unknown" | "all";
export type UnnamedReason = "night" | "low_quality" | "no_face" | "no_match" | "ambiguous";
export type TeachRefusal = "no_face" | "night" | "low_score" | "too_small" | "other_model";
export type TeachAction = "person" | "new_person" | "not_face" | "unknown";

export interface PersonVisit {
  id: string;
  camera: string;
  cameraName: string;
  startedAt: number;
  personId: string | null;
  personName: string | null;
  known: boolean;
  reason: UnnamedReason | null;
  confidence: number | null;
  faces: number;
  bestFaceId: string | null;
  /** Signed picture and clip links (the clip only once it is ready). */
  photo: string | null;
  clip: string | null;
  clipState: "pending" | "ready" | "none";
  reviewed: boolean;
}

export interface PersonFace { id: string; image: string | null; status: string | null; personName: string | null; score: number | null; night: boolean }
export interface Person { id: string; name: string; photos: number; lastSeenAt: number | null }
export interface PersonPhoto { id: string; image: string; takenAt: number | null; cameraKey: string | null; confirmed: boolean }
export interface PeopleCamera { key: string; name: string; enabled: boolean; alert: PersonAlert }
export interface PeopleSettings { threshold: number; margin: number; nightNaming: boolean }
export interface TeachResult { visit: PersonVisit | null; person: Person | null; refused: TeachRefusal | null; message: string }

type Raw = Record<string, unknown>;
const record = (value: unknown): Raw | null => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Raw : null;
const text = (value: unknown): string | null => typeof value === "string" && value ? value : null;
const finite = (value: unknown): number | null => typeof value === "number" && Number.isFinite(value) ? value : null;

export const ALERT_OPTIONS: readonly { value: PersonAlert; label: string }[] = [
  { value: "off", label: "Off" },
  { value: "known", label: "Known" },
  { value: "unknown", label: "Unknown" },
  { value: "all", label: "All" },
];

/** What each alert choice does, in one line under the camera's row. */
export const ALERT_ABOUT: Record<PersonAlert, string> = {
  off: "No notification about people.",
  known: "Notify when someone Watcher knows is seen.",
  unknown: "Notify when someone Watcher doesn't know is seen.",
  all: "Notify for every person.",
};

export function alertChoice(value: unknown): PersonAlert {
  return value === "known" || value === "unknown" || value === "all" ? value : "off";
}

export function asVisit(value: unknown): PersonVisit | null {
  const raw = record(value);
  const id = text(raw?.id);
  const startedAt = finite(raw?.startedAt);
  if (!raw || !id || startedAt === null) return null;
  const name = text(raw.personName);
  const clip = text(raw.clip);
  const state = raw.clipState === "ready" || raw.clipState === "pending" ? raw.clipState : "none";
  const reason = raw.reason;
  return {
    id, startedAt, personName: name, personId: text(raw.personId),
    camera: text(raw.camera) ?? "", cameraName: text(raw.cameraName) ?? text(raw.camera) ?? "Camera",
    known: raw.known === true && !!name,
    reason: reason === "night" || reason === "low_quality" || reason === "no_face" || reason === "no_match" || reason === "ambiguous" ? reason : null,
    confidence: finite(raw.confidence), faces: finite(raw.faces) ?? 0, bestFaceId: text(raw.bestFaceId),
    photo: text(raw.photo), clip: state === "ready" ? clip : null, clipState: state, reviewed: raw.reviewed === true,
  };
}

export function asVisits(value: unknown): PersonVisit[] {
  const list = record(value)?.visits;
  return Array.isArray(list) ? list.map(asVisit).filter((visit): visit is PersonVisit => visit !== null) : [];
}

export function asFaces(value: unknown): PersonFace[] {
  const list = record(value)?.faces;
  if (!Array.isArray(list)) return [];
  return list.flatMap((item) => {
    const raw = record(item);
    const id = text(raw?.id);
    if (!raw || !id) return [];
    return [{ id, image: text(raw.image), status: text(raw.status), personName: text(raw.personName), score: finite(raw.score), night: raw.night === true }];
  });
}

export function asPerson(value: unknown): Person | null {
  const raw = record(value);
  const id = text(raw?.id);
  const name = text(raw?.name);
  return raw && id && name ? { id, name, photos: finite(raw.photos) ?? 0, lastSeenAt: finite(raw.lastSeenAt) } : null;
}

/** People A to Z, ignoring case. */
export function asPeople(value: unknown): Person[] {
  const list = record(value)?.people;
  const people = Array.isArray(list) ? list.map(asPerson).filter((person): person is Person => person !== null) : [];
  return people.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
}

export function asPhotos(value: unknown): PersonPhoto[] {
  const list = record(value)?.photos;
  if (!Array.isArray(list)) return [];
  return list.flatMap((item) => {
    const raw = record(item);
    const id = text(raw?.id);
    const image = text(raw?.image);
    return raw && id && image ? [{ id, image, takenAt: finite(raw.takenAt), cameraKey: text(raw.cameraKey), confirmed: raw.confirmed === true }] : [];
  });
}

export function asCameras(value: unknown): PeopleCamera[] {
  const list = record(value)?.cameras;
  if (!Array.isArray(list)) return [];
  return list.flatMap((item) => {
    const raw = record(item);
    const key = text(raw?.key);
    return raw && key ? [{ key, name: text(raw.name) ?? key, enabled: raw.enabled === true, alert: alertChoice(raw.alert) }] : [];
  });
}

export function asSettings(value: unknown): PeopleSettings | null {
  const raw = record(record(value)?.settings ?? value);
  const threshold = finite(raw?.threshold);
  const margin = finite(raw?.margin);
  return raw && threshold !== null && margin !== null ? { threshold, margin, nightNaming: raw.nightNaming === true } : null;
}

export interface PeopleStatus { engine: "idle" | "loading" | "ready" | "error"; engineMessage: string; unreviewed: number; cameras: PeopleCamera[]; settings: PeopleSettings | null }

export function asStatus(value: unknown): PeopleStatus | null {
  const raw = record(value);
  if (!raw) return null;
  const engine = record(raw.engine);
  const state = engine?.state;
  return {
    engine: state === "loading" || state === "ready" || state === "error" ? state : "idle", engineMessage: text(engine?.message) ?? "",
    unreviewed: Math.max(0, Math.round(finite(raw.unreviewed) ?? 0)), cameras: asCameras(raw), settings: asSettings(raw),
  };
}

export function asTeach(value: unknown): TeachResult {
  const raw = record(value);
  const refused = raw?.refused;
  return {
    visit: asVisit(raw?.visit), person: asPerson(raw?.person), message: text(raw?.message) ?? "",
    refused: refused === "no_face" || refused === "night" || refused === "low_score" || refused === "too_small" || refused === "other_model" ? refused : null,
  };
}

/** The visit's heading: the name, or why there is none. */
export function visitTitle(visit: Pick<PersonVisit, "known" | "personName">): string {
  return visit.known && visit.personName ? visit.personName : "Unknown person";
}

const REASON: Record<UnnamedReason, string> = {
  night: "Night-vision picture, too small or too close a call. Relatives look alike in it.",
  low_quality: "The face was too small or blurry to name.",
  no_face: "No face was visible.",
  no_match: "Doesn't look like anyone Watcher knows.",
  ambiguous: "Looked like more than one person.",
};

/** One line under the heading: how sure Watcher is, or why it didn't name them. */
export function visitDetail(visit: Pick<PersonVisit, "known" | "reason" | "confidence" | "reviewed">): string {
  if (visit.known) {
    const sure = visit.confidence === null ? "" : `${Math.round(Math.max(0, Math.min(1, visit.confidence)) * 100)}% match`;
    return visit.reviewed ? "Confirmed by you" : sure || "Named by Watcher";
  }
  return visit.reason ? REASON[visit.reason] : "Not named yet.";
}

/** The visits still waiting for an answer: nobody has looked at them, and (named or not) they are worth a look. */
export function needsReview(visit: Pick<PersonVisit, "reviewed">): boolean { return !visit.reviewed; }

/** Why a face was not kept as a reference photo. The server's own message is shown when there is one. */
export function refusalNote(result: Pick<TeachResult, "refused" | "message">): string | null {
  if (!result.refused) return null;
  if (result.message) return result.message;
  switch (result.refused) {
    case "night": return "Saved as the answer, but this night-vision picture isn't kept as a reference photo.";
    case "low_score": return "Saved as the answer, but the face is too unclear to become a reference photo.";
    case "too_small": return "Saved as the answer, but the face is too small to become a reference photo.";
    case "no_face": return "There is no face in this picture to learn from.";
    default: return "Saved as the answer, but the picture isn't kept as a reference photo.";
  }
}

/** What to say after a teaching answer: the quality warning outranks the plain "Saved". */
export function teachToast(action: TeachAction, result: TeachResult, name: string | null): { message: string; kind: "success" | "info" } {
  const note = refusalNote(result);
  if (note) return { message: note, kind: "info" };
  if (action === "not_face") return { message: "Marked as not a face", kind: "success" };
  if (action === "unknown") return { message: "Marked as don't know", kind: "success" };
  return { message: name ? `Saved: ${name}` : "Saved", kind: "success" };
}

/** Whom a person can be merged into: everybody else. */
export function mergeTargets(people: readonly Person[], id: string): Person[] {
  return people.filter((person) => person.id !== id);
}

/** A new name is usable when it has letters and no other person has it already (ignoring case and spaces at the ends). */
export function nameProblem(name: string, people: readonly Person[], selfId: string | null = null): string | null {
  const trimmed = name.trim();
  if (!trimmed) return "Type a name.";
  if (trimmed.length > 60) return "Use a shorter name.";
  const same = people.find((person) => person.id !== selfId && person.name.trim().toLowerCase() === trimmed.toLowerCase());
  return same ? `${same.name} already exists. Merge them instead.` : null;
}

export type VisitFilter = "all" | "known" | "unknown" | "review";
export const VISIT_FILTERS: readonly { value: VisitFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "known", label: "Known" },
  { value: "unknown", label: "Unknown" },
  { value: "review", label: "To review" },
];

/** The query for the visits list: the plugin's `who` and `unreviewed`, and a camera key when one is picked. */
export function visitQuery(filter: VisitFilter, camera: string, limit: number, before?: number): Record<string, unknown> {
  const query: Record<string, unknown> = { limit };
  if (filter === "known" || filter === "unknown") query.who = filter;
  if (filter === "review") query.unreviewed = true;
  if (camera) query.camera = camera;
  if (before !== undefined) query.before = before;
  return query;
}

/** Merges a newer page of visits into the list (newest first, one entry per id, a changed visit replaces its old entry). */
export function mergeVisits(current: readonly PersonVisit[], incoming: readonly PersonVisit[]): PersonVisit[] {
  const byId = new Map<string, PersonVisit>();
  for (const visit of current) byId.set(visit.id, visit);
  for (const visit of incoming) byId.set(visit.id, visit);
  return [...byId.values()].sort((a, b) => b.startedAt - a.startedAt);
}

/** Face statuses that can't be a reference photo: nothing to teach from. */
export function teachable(face: Pick<PersonFace, "status" | "image">): boolean {
  return !!face.image && face.status !== "not_face";
}
