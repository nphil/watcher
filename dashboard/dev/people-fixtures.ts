// The People tab's fake server: answers `watcher/people/*` like the integration does, from a few made-up people and visits. Nothing here is a real
// face: the pictures are drawn by dev/serve.mjs from the id of the link (a coloured head), and the names are invented.
// Harness settings (see harness.ts): `people=empty` nobody known and no visits, `people=off` the server has no People (the tab says so),
// `fail=peopleteach` makes a teaching answer fail, `fail=peoplesave` makes a rename, merge, delete or camera change fail.
import type { PeopleAnswerOptions } from "./people-types.ts";

type Raw = Record<string, unknown>;
const media = (kind: string, id: string): string => `/api/watcher/media/${kind}/${encodeURIComponent(id)}`;
const HOUR = 3_600_000;

interface Visit { id: string; camera: string; startedAt: number; personId: string | null; reason: string | null; confidence: number | null; reviewed: boolean; clip: "ready" | "pending" | "none"; faces: string[] }
interface Face { id: string; visit: string; status: string; night: boolean; poor: boolean; person: string | null }
interface Photo { id: string; person: string; takenAt: number; camera: string; confirmed: boolean }

const CAMERAS = [{ key: "front_door", name: "Front door" }, { key: "back_door", name: "Back door" }, { key: "driveway", name: "Driveway" }];

export function createPeopleFixtures(now: number) {
  let people = [{ id: "p-alex", name: "Alex" }, { id: "p-sam", name: "Sam" }, { id: "p-jordan", name: "Jordan" }];
  let photos: Photo[] = [
    ...[0, 1, 2, 3, 4].map((n): Photo => ({ id: `ph-alex-${n}`, person: "p-alex", takenAt: now - (n + 1) * 26 * HOUR, camera: n % 2 ? "back_door" : "front_door", confirmed: n === 0 })),
    ...[0, 1, 2].map((n): Photo => ({ id: `ph-sam-${n}`, person: "p-sam", takenAt: now - (n + 2) * 30 * HOUR, camera: "front_door", confirmed: n === 1 })),
    { id: "ph-jordan-0", person: "p-jordan", takenAt: now - 90 * HOUR, camera: "driveway", confirmed: true },
  ];
  let cameras = CAMERAS.map((camera, index) => ({ ...camera, enabled: index < 2, alert: index === 0 ? "unknown" : "off", recorder: "scrypted", recorderId: camera.key }));
  let nightNaming = false;
  const rows: Array<[string, string, string | null, string | null, number | null, boolean, Visit["clip"], string[]]> = [
    ["v1", "front_door", "p-alex", null, 0.91, false, "ready", ["good", "good"]],
    ["v2", "front_door", null, "no_match", null, false, "ready", ["good", "poor"]],
    ["v3", "back_door", "p-sam", null, 0.84, true, "none", ["good"]],
    ["v4", "driveway", null, "night", null, false, "pending", ["night", "night"]],
    ["v5", "front_door", null, "low_quality", null, false, "ready", ["poor"]],
    ["v6", "back_door", "p-jordan", null, 0.77, false, "ready", ["good", "good"]],
    ["v7", "front_door", null, "ambiguous", null, false, "none", ["good", "good"]],
    ["v8", "back_door", "p-alex", null, 0.88, true, "ready", ["good"]],
  ];
  const visits: Visit[] = rows.map(([id, camera, personId, reason, confidence, reviewed, clip, kinds], index) => ({ id, camera, startedAt: now - (index * 53 + 4) * 60_000, personId, reason, confidence, reviewed, clip, faces: kinds.map((kind, n) => `${id}-f${n}-${kind}`) }));
  const faces = (): Face[] => visits.flatMap((visit) => visit.faces.map((id) => ({ id, visit: visit.id, status: id.endsWith("-night") ? "night" : id.endsWith("-poor") ? "low_quality" : visit.personId ? "named" : "no_match", night: id.endsWith("-night"), poor: id.endsWith("-poor"), person: visit.personId })));
  const name = (id: string | null): string | null => people.find((person) => person.id === id)?.name ?? null;
  const camName = (key: string): string => CAMERAS.find((camera) => camera.key === key)?.name ?? key;
  const view = (visit: Visit): Raw => ({
    id: visit.id, camera: visit.camera, cameraName: camName(visit.camera), startedAt: visit.startedAt, lastSeenAt: visit.startedAt + 20_000, endedAt: visit.startedAt + 30_000, settled: true,
    personId: visit.personId, personName: name(visit.personId), known: !!visit.personId, source: visit.reviewed ? "user" : "auto", reason: visit.personId ? null : visit.reason,
    confidence: visit.confidence, frames: 4, faces: visit.faces.length, bestFaceId: visit.faces[0] ?? null, photo: media("person_photo", visit.id),
    clip: visit.clip === "ready" ? media("person_clip", visit.id) : null, clipState: visit.clip, notify: false, reviewed: visit.reviewed,
  });
  const personRow = (id: string): Raw => {
    const own = visits.filter((visit) => visit.personId === id);
    return { id, name: name(id), createdAt: now - 400 * HOUR, photos: photos.filter((photo) => photo.person === id).length, lastSeenAt: own.length ? Math.max(...own.map((visit) => visit.startedAt)) : null };
  };
  const missing = (what: string): never => { throw Object.assign(new Error(`no such ${what}`), { code: "not_found" }); };
  const person = (id: unknown): string => people.some((item) => item.id === id) ? String(id) : missing("person");

  return function answer(message: Raw, { fails, setting }: PeopleAnswerOptions): unknown {
    const type = String(message.type);
    if (setting("people") === "off") throw Object.assign(new Error("not found"), { code: "not_found" });
    const empty = setting("people") === "empty";
    const unreviewed = (): number => visits.filter((visit) => !visit.reviewed).length;
    const save = (): void => { if (fails("peoplesave")) throw new Error("Watcher could not save that"); };
    switch (type) {
      case "watcher/people/status": return { engine: { state: setting("engine") === "error" ? "error" : "ready", ...(setting("engine") === "error" ? { message: "the model didn't download" } : {}) }, cameras, people: empty ? 0 : people.length, settings: { threshold: 0.45, margin: 0.06, nightNaming }, unreviewed: empty ? 0 : unreviewed() };
      case "watcher/people/cameras": return { cameras };
      case "watcher/people/camera/set": {
        save();
        const key = String(message.camera);
        cameras = cameras.map((camera) => camera.key === key ? { ...camera, ...("enabled" in message ? { enabled: message.enabled === true } : {}), ...("alert" in message ? { alert: String(message.alert) } : {}) } : camera);
        return { camera: cameras.find((camera) => camera.key === key) };
      }
      case "watcher/people/settings/get": return { settings: { threshold: 0.45, margin: 0.06, nightNaming } };
      case "watcher/people/settings/set": save(); nightNaming = (message.settings as Raw).nightNaming === true; return { settings: { threshold: 0.45, margin: 0.06, nightNaming } };
      case "watcher/people/visits": {
        if (empty) return { visits: [] };
        let list = [...visits].sort((a, b) => b.startedAt - a.startedAt);
        if (message.camera) list = list.filter((visit) => visit.camera === message.camera);
        if (message.who === "known") list = list.filter((visit) => visit.personId);
        if (message.who === "unknown") list = list.filter((visit) => !visit.personId);
        if (message.unreviewed) list = list.filter((visit) => !visit.reviewed);
        if (typeof message.before === "number") list = list.filter((visit) => visit.startedAt < (message.before as number));
        return { visits: list.slice(0, Number(message.limit) || 50).map(view) };
      }
      case "watcher/people/visit": {
        const visit = visits.find((item) => item.id === message.visit_id) ?? missing("visit");
        return { visit: view(visit), faces: faces().filter((face) => face.visit === visit.id).map((face) => ({ id: face.id, status: face.status, personId: face.person, personName: name(face.person), score: face.poor ? 0.2 : 0.7, night: face.night, image: media("person_face", face.id) })), corrections: [] };
      }
      case "watcher/people/teach": {
        if (fails("peopleteach")) throw new Error("Watcher could not save that");
        const visit = visits.find((item) => item.id === message.visit_id) ?? missing("visit");
        const action = String(message.action);
        let target: string | null = null;
        if (action === "new_person") { target = `p-${String(message.name).toLowerCase().replace(/\W+/g, "")}`; people = [...people, { id: target, name: String(message.name).trim() }]; }
        else if (action === "person") target = person(message.person_id);
        visit.reviewed = true;
        if (action === "person" || action === "new_person") visit.personId = target;
        else if (action === "unknown" || action === "not_face") visit.personId = action === "unknown" ? null : visit.personId;
        const face = faces().find((item) => item.id === message.face_id);
        const refused = target && face?.night ? "night" : target && face?.poor ? "low_score" : null;
        if (target && !refused) photos = [...photos, { id: `ph-${Date.now()}`, person: target, takenAt: Date.now(), camera: visit.camera, confirmed: true }];
        return { visit: view(visit), person: target ? personRow(target) : null, reference: null, refused, message: refused === "night" ? `Saved as ${name(target)}, but this night-vision face isn't kept as a reference photo.` : refused ? "Saved, but the face is too unclear to become a reference photo." : "Saved." };
      }
      case "watcher/people/visit/delete": save(); { const at = visits.findIndex((item) => item.id === message.visit_id); if (at < 0) missing("visit"); visits.splice(at, 1); } return { ok: true };
      case "watcher/people/persons": return { people: empty ? [] : people.map((item) => personRow(item.id)) };
      case "watcher/people/person": { const id = person(message.person_id); return { person: personRow(id), photos: photos.filter((photo) => photo.person === id).map((photo) => ({ id: photo.id, personId: id, image: media("person_ref", photo.id), takenAt: photo.takenAt, cameraKey: photo.camera, confirmed: photo.confirmed })) }; }
      case "watcher/people/person/create": { save(); const id = `p-${String(message.name).toLowerCase().replace(/\W+/g, "")}`; people = [...people, { id, name: String(message.name).trim() }]; return { person: personRow(id) }; }
      case "watcher/people/person/rename": { save(); const id = person(message.person_id); people = people.map((item) => item.id === id ? { ...item, name: String(message.name).trim() } : item); return { person: personRow(id) }; }
      case "watcher/people/person/merge": {
        save();
        const id = person(message.person_id);
        const into = person(message.into);
        photos = photos.map((photo) => photo.person === id ? { ...photo, person: into } : photo);
        for (const visit of visits) if (visit.personId === id) visit.personId = into;
        people = people.filter((item) => item.id !== id);
        return { person: personRow(into) };
      }
      case "watcher/people/person/delete": { save(); const id = person(message.person_id); people = people.filter((item) => item.id !== id); photos = photos.filter((photo) => photo.person !== id); for (const visit of visits) if (visit.personId === id) visit.personId = null; return { ok: true }; }
      case "watcher/people/photo/delete": save(); photos = photos.filter((photo) => photo.id !== message.photo_id); return { ok: true };
      default: throw new Error(`Unexpected fixture command: ${type}`);
    }
  };
}

export const PEOPLE_WS_TYPES = ["status", "cameras", "camera/set", "settings/get", "settings/set", "visits", "visit", "teach", "visit/delete", "persons", "person", "person/create", "person/rename", "person/merge", "person/delete", "photo/delete"].map((name) => `watcher/people/${name}`);
