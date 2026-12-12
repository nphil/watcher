// The rules of the People tab (src/people.ts): reading what the server sends, the words under a visit, the teaching answers and their quality
// message, names, and the visits query. Run with: cd dashboard && npm test
import assert from "node:assert/strict";
import { test } from "node:test";
import { alertChoice, asCameras, asPeople, asPhotos, asStatus, asTeach, asVisit, asVisits, mergeTargets, mergeVisits, nameProblem, needsReview, refusalNote, teachToast, teachable, visitDetail, visitQuery, visitTitle } from "../src/people.ts";

const raw = { id: "v1", camera: "front_door", cameraName: "Front door", startedAt: 1_700_000_000_000, personId: "p1", personName: "Alex", known: true, confidence: 0.912, faces: 2, bestFaceId: "f1", photo: "/p/1", clip: "/c/1", clipState: "ready", reviewed: false };

test("a visit is read as sent; one without an id or a time is dropped, and a name needs 'known' to count", () => {
  assert.deepEqual(asVisit(raw), { id: "v1", camera: "front_door", cameraName: "Front door", startedAt: 1_700_000_000_000, personId: "p1", personName: "Alex", known: true, reason: null, confidence: 0.912, faces: 2, bestFaceId: "f1", photo: "/p/1", clip: "/c/1", clipState: "ready", reviewed: false });
  assert.equal(asVisit({ ...raw, id: "" }), null);
  assert.equal(asVisit({ ...raw, startedAt: "soon" }), null);
  assert.equal(asVisit({ ...raw, known: false })?.known, false);
  assert.equal(asVisit({ ...raw, personName: null })?.known, false, "known without a name is shown as unknown");
  assert.equal(asVisits({ visits: [raw, { nope: 1 }, null] }).length, 1);
  assert.deepEqual(asVisits(null), []);
});

test("a clip link is kept only once the clip is ready", () => {
  assert.equal(asVisit({ ...raw, clipState: "pending" })?.clip, null);
  assert.equal(asVisit({ ...raw, clipState: "pending" })?.clipState, "pending");
  assert.equal(asVisit({ ...raw, clip: null, clipState: "ready" })?.clip, null);
  assert.equal(asVisit({ ...raw, clipState: "weird" })?.clipState, "none");
});

test("the heading is the name, or 'Unknown person'; the line under it says how sure, or why nobody was named", () => {
  assert.equal(visitTitle({ known: true, personName: "Alex" }), "Alex");
  assert.equal(visitTitle({ known: false, personName: null }), "Unknown person");
  assert.equal(visitDetail({ known: true, reason: null, confidence: 0.912, reviewed: false }), "91% match");
  assert.equal(visitDetail({ known: true, reason: null, confidence: 0.9, reviewed: true }), "Confirmed by you");
  assert.equal(visitDetail({ known: true, reason: null, confidence: null, reviewed: false }), "Named by Kestrel");
  assert.match(visitDetail({ known: false, reason: "night", confidence: null, reviewed: false }), /Night-vision/);
  assert.match(visitDetail({ known: false, reason: "low_quality", confidence: null, reviewed: false }), /too small or blurry/);
  assert.equal(visitDetail({ known: false, reason: null, confidence: null, reviewed: false }), "Not named yet.");
  assert.equal(needsReview({ reviewed: false }), true);
  assert.equal(needsReview({ reviewed: true }), false);
});

test("a face too poor to be a reference photo is told to the person, and outranks 'Saved'", () => {
  const refused = asTeach({ visit: raw, person: { id: "p1", name: "Alex", photos: 3 }, refused: "night", message: "" });
  assert.equal(refused.refused, "night");
  assert.match(refusalNote(refused) ?? "", /night-vision picture isn't kept/);
  assert.deepEqual(teachToast("person", refused, "Alex").kind, "info");
  assert.equal(refusalNote({ refused: "too_small", message: "The server's own words" }), "The server's own words", "the server's message wins");
  assert.match(refusalNote({ refused: "low_score", message: "" }) ?? "", /too unclear/);
  assert.match(refusalNote({ refused: "too_small", message: "" }) ?? "", /too small/);
  const kept = asTeach({ visit: raw, person: { id: "p1", name: "Alex", photos: 4 }, refused: null, message: "Saved." });
  assert.equal(refusalNote(kept), null);
  assert.deepEqual(teachToast("person", kept, "Alex"), { message: "Saved: Alex", kind: "success" });
  assert.equal(teachToast("not_face", kept, null).message, "Marked as not a face");
  assert.equal(teachToast("unknown", kept, null).message, "Marked as don't know");
  assert.equal(asTeach({ refused: "bogus" }).refused, null);
});

test("people are listed A to Z; a person without a name or id is dropped", () => {
  const people = asPeople({ people: [{ id: "b", name: "sam", photos: 3 }, { id: "a", name: "Alex", photos: 5, lastSeenAt: 5 }, { id: "x" }, { name: "none" }] });
  assert.deepEqual(people.map((person) => person.name), ["Alex", "sam"]);
  assert.equal(people[0].lastSeenAt, 5);
  assert.equal(people[1].lastSeenAt, null);
});

test("photos need an id and a link; faces to teach from need a picture and not be marked 'not a face'", () => {
  assert.deepEqual(asPhotos({ photos: [{ id: "1", image: "/i/1", takenAt: 9, cameraKey: "front_door", confirmed: true }, { id: "2" }] }), [{ id: "1", image: "/i/1", takenAt: 9, cameraKey: "front_door", confirmed: true }]);
  assert.equal(teachable({ image: "/f", status: "named" }), true);
  assert.equal(teachable({ image: null, status: "named" }), false);
  assert.equal(teachable({ image: "/f", status: "not_face" }), false);
});

test("alert choices are Off unless the server says otherwise; an unknown value is Off", () => {
  assert.deepEqual(["off", "known", "unknown", "all", "everything", undefined, 3].map(alertChoice), ["off", "known", "unknown", "all", "off", "off", "off"]);
  const cameras = asCameras({ cameras: [{ key: "front_door", name: "Front door", enabled: true, alert: "all" }, { key: "back_door", enabled: false }, { name: "no key" }] });
  assert.deepEqual(cameras, [{ key: "front_door", name: "Front door", enabled: true, alert: "all" }, { key: "back_door", name: "back_door", enabled: false, alert: "off" }]);
});

test("the status gives the engine's state, the review count and the settings", () => {
  const status = asStatus({ engine: { state: "error", message: "model missing" }, cameras: [], unreviewed: 4.2, settings: { threshold: 0.45, margin: 0.06, nightNaming: true } });
  assert.deepEqual({ ...status, cameras: [] }, { engine: "error", engineMessage: "model missing", unreviewed: 4, cameras: [], settings: { threshold: 0.45, margin: 0.06, nightNaming: true } });
  assert.equal(asStatus({ engine: { state: "who knows" } })?.engine, "idle");
  assert.equal(asStatus({ engine: { state: "ready" } })?.settings, null, "no settings, none shown");
  assert.equal(asStatus("nope"), null);
});

test("a name must have letters and not belong to somebody else; the person's own name is fine", () => {
  const people = asPeople({ people: [{ id: "a", name: "Alex" }, { id: "b", name: "Sam" }] });
  assert.equal(nameProblem("  ", people), "Type a name.");
  assert.equal(nameProblem("x".repeat(61), people), "Use a shorter name.");
  assert.match(nameProblem(" alex ", people) ?? "", /already exists/);
  assert.equal(nameProblem("Alex", people, "a"), null, "renaming a person to their own name is not a clash");
  assert.equal(nameProblem("Casey", people), null);
  assert.deepEqual(mergeTargets(people, "a").map((person) => person.id), ["b"]);
});

test("the visits query carries only what is chosen, and the review filter asks for unreviewed visits", () => {
  assert.deepEqual(visitQuery("all", "", 24), { limit: 24 });
  assert.deepEqual(visitQuery("known", "front_door", 24, 77), { limit: 24, who: "known", camera: "front_door", before: 77 });
  assert.deepEqual(visitQuery("review", "", 10), { limit: 10, unreviewed: true });
});

test("a newer page replaces a visit it contains, keeps the rest, and stays newest first", () => {
  const visit = (id, startedAt, personName = null) => asVisit({ ...raw, id, startedAt, personName, known: !!personName });
  const merged = mergeVisits([visit("a", 30), visit("b", 20)], [visit("b", 20, "Alex"), visit("c", 10)]);
  assert.deepEqual(merged.map((item) => item.id), ["a", "b", "c"]);
  assert.equal(merged[1].personName, "Alex");
});
