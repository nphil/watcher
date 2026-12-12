import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { PeopleStore, cameraKeyFor, DEFAULT_SETTINGS } from '../src/people/store.ts';
import { axis } from './people-fakes.mjs';

const MODEL = 'buffalo_l/w600k_r50';
const reference = (personId, vector, extra = {}) => ({ personId, embedding: vector, model: MODEL, crop: Uint8Array.of(1, 2), cameraKey: 'front_door', takenAt: 1000, confirmed: true, detScore: 0.9, facePx: 80, source: 'teach', ...extra });

test('camera keys are our own stable names, mapped from whatever ids the recorder uses', () => {
    assert.equal(cameraKeyFor('Front Door Camera'), 'front_door');
    assert.equal(cameraKeyFor('Back Door'), 'back_door');
    assert.equal(cameraKeyFor('  '), 'camera');
    const store = new PeopleStore(':memory:');
    const front = store.upsertCamera('scrypted', '104', 'Front Door Camera');
    assert.equal(front.key, 'front_door');
    assert.equal(front.enabled, true, 'front and back door are on by default');
    assert.equal(front.alert, 'off', 'alerts are off by default');
    assert.equal(store.upsertCamera('scrypted', '88', 'Backyard Camera').enabled, false);
    // The same camera again (renamed in the recorder) is the same camera; a clash on the key gets its own key.
    assert.equal(store.upsertCamera('scrypted', '104', 'Front Door Camera (new)').key, 'front_door');
    assert.equal(store.upsertCamera('frigate', 'front_door', 'Front Door').key, 'front_door_2');
    assert.equal(store.cameraForRecorder('scrypted', '104').key, 'front_door');
    assert.equal(store.cameraForRecorder('frigate', 'front_door').key, 'front_door_2');
    store.mapCamera('scrypted', '204', 'front_door');
    assert.equal(store.cameraForRecorder('scrypted', '204').key, 'front_door', 'a replaced camera keeps its key and so its history');
    assert.equal(store.updateCamera('front_door', { alert: 'known', enabled: false }).alert, 'known');
    assert.equal(store.updateCamera('nope', { enabled: true }), null);
});

test('settings have defaults, change by patch, and survive a reopen', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'people-store-'));
    try {
        const path = join(dir, 'people.sqlite');
        const store = new PeopleStore(path);
        assert.deepEqual(store.getSettings(), DEFAULT_SETTINGS);
        assert.equal(store.getSettings().nightNaming, false);
        store.setSettings({ nightNaming: true, threshold: 0.3 });
        const person = store.createPerson('Isabel', 5);
        store.addReference(reference(person.id, axis(1)), 6);
        store.close();
        const again = new PeopleStore(path);
        assert.equal(again.getSettings().nightNaming, true);
        assert.equal(again.getSettings().threshold, 0.3);
        assert.equal(again.getSettings().margin, 0.05);
        assert.equal(again.listPeople()[0].name, 'Isabel');
        assert.deepEqual([...again.referenceVectors(MODEL)[0].vectors[0]], [...axis(1)]);
        again.close();
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('people: name lookup ignores case, rename, photo counts, and vectors only for the model asked for', () => {
    const store = new PeopleStore(':memory:');
    const isabel = store.createPerson('Isabel', 1);
    assert.equal(store.personByName('ISABEL').id, isabel.id);
    store.addReference(reference(isabel.id, axis(1)), 2);
    store.addReference(reference(isabel.id, axis(2), { model: 'other/model' }), 3);
    assert.equal(store.listPeople()[0].photos, 2);
    const vectors = store.referenceVectors(MODEL);
    assert.equal(vectors.length, 1);
    assert.equal(vectors[0].vectors.length, 1, 'a vector of another model is never compared');
    assert.equal(store.renamePerson(isabel.id, 'Isa').name, 'Isa');
});

test('merge moves photos, visits, faces and corrections; delete person leaves their visits unnamed', () => {
    const store = new PeopleStore(':memory:');
    store.upsertCamera('scrypted', '104', 'Front Door Camera');
    const a = store.createPerson('A', 1);
    const b = store.createPerson('B', 1);
    store.addReference(reference(b.id, axis(2)), 2);
    const visit = store.createVisit({ cameraKey: 'front_door', recorderCameraId: '104', at: 10 });
    store.updateVisit(visit.id, { personId: b.id, source: 'auto', confidence: 0.5 });
    const face = store.addFace({ visitId: visit.id, at: 10, embedding: axis(2), model: MODEL, crop: null, detScore: 0.9, facePx: 70, night: false });
    store.setFaceVerdict(face.id, { status: 'named', personId: b.id, score: 0.5, second: 0.1 });
    store.addCorrection({ visitId: visit.id, action: 'person', personId: b.id }, 3);
    assert.deepEqual(store.mergePeople(b.id, a.id), [visit.id]);
    assert.equal(store.getPerson(b.id), null);
    assert.equal(store.listReferences(a.id).length, 1);
    assert.equal(store.getVisit(visit.id).personId, a.id);
    assert.equal(store.getFace(face.id).personId, a.id);
    assert.equal(store.listCorrections(visit.id)[0].personId, a.id);
    assert.throws(() => store.mergePeople(a.id, a.id));
    assert.deepEqual(store.deletePerson(a.id), [visit.id]);
    const left = store.getVisit(visit.id);
    assert.equal(left.personId, null);
    assert.equal(left.notify, false);
    assert.equal(store.listReferences(a.id).length, 0, 'photos go with the person');
    assert.ok(store.getFace(face.id), 'the face rows stay');
});

test('deleting a photo clears the link from the face it came from', () => {
    const store = new PeopleStore(':memory:');
    store.upsertCamera('scrypted', '104', 'Front Door Camera');
    const person = store.createPerson('A', 1);
    const visit = store.createVisit({ cameraKey: 'front_door', recorderCameraId: '104', at: 10 });
    const face = store.addFace({ visitId: visit.id, at: 10, embedding: axis(1), model: MODEL, crop: Uint8Array.of(9), detScore: 0.9, facePx: 70, night: false });
    const photo = store.addReference(reference(person.id, axis(1), { faceId: face.id, visitId: visit.id }), 2);
    assert.equal(store.referenceOfFace(face.id).id, photo.id);
    assert.equal(store.deleteReference(photo.id), true);
    assert.equal(store.referenceOfFace(face.id), null);
    assert.equal(store.deleteReference(photo.id), false);
});

test('visits: filters (camera, known, unknown, a person, unreviewed), newest first, paging by time', () => {
    const store = new PeopleStore(':memory:');
    store.upsertCamera('scrypted', '104', 'Front Door Camera');
    store.upsertCamera('scrypted', '103', 'Back Door Camera');
    const person = store.createPerson('A', 1);
    const make = (camera, at, who) => {
        const visit = store.createVisit({ cameraKey: camera, recorderCameraId: '1', at });
        store.updateVisit(visit.id, { endedAt: at + 5, personId: who ?? null, settled: true });
        return visit.id;
    };
    const v1 = make('front_door', 100, person.id);
    const v2 = make('back_door', 200, null);
    const v3 = make('front_door', 300, null);
    assert.deepEqual(store.listVisits().map(v => v.id), [v3, v2, v1]);
    assert.deepEqual(store.listVisits({ camera: 'front_door' }).map(v => v.id), [v3, v1]);
    assert.deepEqual(store.listVisits({ who: 'known' }).map(v => v.id), [v1]);
    assert.deepEqual(store.listVisits({ who: 'unknown' }).map(v => v.id), [v3, v2]);
    assert.deepEqual(store.listVisits({ who: person.id }).map(v => v.id), [v1]);
    assert.deepEqual(store.listVisits({ before: 300, limit: 1 }).map(v => v.id), [v2]);
    store.updateVisit(v3, { reviewed: true });
    assert.deepEqual(store.listVisits({ unreviewed: true }).map(v => v.id), [v2, v1], 'unreviewed means: nobody has looked at it yet');
    assert.deepEqual(store.unnamedSince(150).map(v => v.id), [v2], 'unnamed, not yet reviewed, recent enough');
});

test('retention: old visits go with their faces and corrections, old face pictures go but references keep theirs', () => {
    const store = new PeopleStore(':memory:');
    store.upsertCamera('scrypted', '104', 'Front Door Camera');
    const person = store.createPerson('A', 1);
    const day = 86_400_000;
    const now = 200 * day;
    const old = store.createVisit({ cameraKey: 'front_door', recorderCameraId: '104', at: now - 100 * day });
    store.updateVisit(old.id, { endedAt: now - 100 * day + 1000 });
    const oldFace = store.addFace({ visitId: old.id, at: now - 100 * day, embedding: axis(1), model: MODEL, crop: Uint8Array.of(1), detScore: 0.9, facePx: 70, night: false });
    store.addCorrection({ visitId: old.id, action: 'unknown' }, now - 100 * day);
    const recent = store.createVisit({ cameraKey: 'front_door', recorderCameraId: '104', at: now - 40 * day });
    store.updateVisit(recent.id, { endedAt: now - 40 * day + 1000 });
    const keptFace = store.addFace({ visitId: recent.id, at: now - 40 * day, embedding: axis(1), model: MODEL, crop: Uint8Array.of(1), detScore: 0.9, facePx: 70, night: false });
    const taught = store.addFace({ visitId: recent.id, at: now - 40 * day, embedding: axis(1), model: MODEL, crop: Uint8Array.of(7), detScore: 0.9, facePx: 70, night: false });
    store.addReference(reference(person.id, axis(1), { faceId: taught.id }), now - 40 * day);
    const purged = store.purge(now, 90, 30);
    assert.deepEqual(purged.map(v => v.id), [old.id]);
    assert.equal(store.getVisit(old.id), null);
    assert.equal(store.getFace(oldFace.id), null);
    assert.equal(store.listCorrections(old.id).length, 0);
    assert.equal(store.faceCrop(keptFace.id), null, 'a face picture older than 30 days is dropped');
    assert.deepEqual([...store.faceCrop(taught.id)], [7], 'a face a reference was made from keeps its picture');
    assert.equal(store.faceEmbedding(keptFace.id).model, MODEL, 'its numbers stay (the visit can still be re-checked)');
    assert.equal(store.listReferences(person.id).length, 1);
});
