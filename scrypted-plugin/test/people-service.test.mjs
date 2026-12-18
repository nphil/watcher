import assert from 'node:assert/strict';
import test from 'node:test';

import { EMBEDDING_MODEL } from '../src/people/faces.ts';
import { MAX_BACKLOG, PeopleService, headRegion, wantsAlert } from '../src/people/service.ts';
import { PERSON_BOX, axis, between, fakeEngine, makeWorld, picture } from './people-fakes.mjs';

test('a visit of a known face is named once, announced once, with a photo and a face picture', async () => {
    const world = await makeWorld({ people: { Isabel: 1, Jane: 2 } });
    const visit = await world.visit({ who: 1 });
    assert.equal(visit.personId, world.ids.Isabel);
    assert.equal(visit.source, 'auto');
    assert.ok(visit.confidence > 0.99);
    assert.equal(visit.reason, null);
    assert.equal(visit.cameraKey, 'front_door');
    assert.ok(visit.hasPhoto);
    assert.ok(world.store.visitPhoto(visit.id));
    assert.equal(world.store.listFaces(visit.id).length, 3 * 1);
    assert.ok(world.store.listFaces(visit.id).every(face => face.hasCrop && face.model === EMBEDDING_MODEL));
    assert.equal(world.events.filter(event => event.type === 'person_visit_new').length, 1);
    assert.equal(world.events.find(event => event.type === 'person_visit_new').data.personName, 'Isabel');
});

test('two relatives who look alike are never guessed: the margin turns it into "ambiguous"', async () => {
    // Midway between Isabel (axis 1) and Jane (axis 2): equally close to both.
    const world = await makeWorld({ engine: fakeEngine({ mixes: { 5: between(1, 2, Math.SQRT1_2) } }), people: { Isabel: 1, Jane: 2 } });
    const visit = await world.visit({ who: 5 });
    assert.equal(visit.personId, null);
    assert.equal(visit.reason, 'ambiguous');
});

test('a stranger stays unnamed; night-vision pictures are not named unless the setting is on', async () => {
    const world = await makeWorld({ people: { Isabel: 1 } });
    const stranger = await world.visit({ who: 6 });
    assert.equal(stranger.personId, null);
    assert.equal(stranger.reason, 'no_match');
    const night = await world.visit({ who: 1, night: true });
    assert.equal(night.personId, null);
    assert.equal(night.reason, 'night');
    world.store.setSettings({ nightNaming: true });
    const again = await world.visit({ who: 1, night: true });
    assert.equal(again.personId, world.ids.Isabel);
});

test('a large night face is named only when it is well ahead of the next person; a small one never is', async () => {
    // 0.75 like Isabel and 0.66 like Jane: far enough apart by day (0.05), not by night (0.1).
    const mixes = { 5: between(1, 2, 0.75) };
    const large = await makeWorld({ engine: fakeEngine({ facePx: 110, mixes }), people: { Isabel: 1, Jane: 2 } });
    assert.equal((await large.visit({ who: 1, night: true })).personId, large.ids.Isabel, 'a clear match is named at night');
    assert.equal((await large.visit({ who: 5 })).personId, large.ids.Isabel, 'the close call is named by day');
    const close = await large.visit({ who: 5, night: true });
    assert.equal(close.personId, null);
    assert.equal(close.reason, 'night');
    const stranger = await large.visit({ who: 6, night: true });
    assert.equal(stranger.reason, 'no_match', 'a large night face of nobody enrolled is a stranger, as by day');
    const small = await makeWorld({ engine: fakeEngine({ facePx: 80 }), people: { Isabel: 1, Jane: 2 } });
    assert.equal((await small.visit({ who: 1, night: true })).reason, 'night');
});

test('removing a wrong reference photo names the recent visits it was blocking', async () => {
    const world = await makeWorld({ people: { Isabel: 1, Jane: 2 } });
    // A photo of Isabel filed under Jane by mistake: Isabel's face now matches both of them.
    const wrong = world.store.addReference({ personId: world.ids.Jane, embedding: axis(1), model: EMBEDDING_MODEL, crop: null, cameraKey: 'front_door', takenAt: world.clock.now, confirmed: true, detScore: 0.9, facePx: 80, source: 'seed' }, world.clock.now);
    for (const reference of world.store.listReferences(world.ids.Jane)) if (reference.id !== wrong.id) world.store.deleteReference(reference.id);
    const visit = await world.visit({ who: 1 });
    assert.equal(visit.reason, 'ambiguous');
    world.service.deleteReference(wrong.id);
    assert.equal(world.store.getVisit(visit.id).personId, world.ids.Isabel);
});

test('a large face may be named from a lower detector score than a small one', async () => {
    const large = await makeWorld({ engine: fakeEngine({ score: 0.52, facePx: 110 }), people: { Isabel: 1 } });
    assert.equal((await large.visit({ who: 1 })).personId, large.ids.Isabel);
    const small = await makeWorld({ engine: fakeEngine({ score: 0.52, facePx: 80 }), people: { Isabel: 1 } });
    assert.equal((await small.visit({ who: 1 })).reason, 'low_quality');
    const hopeless = await makeWorld({ engine: fakeEngine({ score: 0.45, facePx: 110 }), people: { Isabel: 1 } });
    assert.equal((await hopeless.visit({ who: 1 })).reason, 'low_quality');
});

test('a picture with no face, or a face too poor to name, says why', async () => {
    const noFace = await makeWorld({ engine: { async detect() { return []; }, async embed() { throw new Error('unused'); } }, people: { Isabel: 1 } });
    assert.equal((await noFace.visit({ who: 1 })).reason, 'no_face');
    const poor = await makeWorld({ engine: fakeEngine({ score: 0.3 }), people: { Isabel: 1 } });
    assert.equal((await poor.visit({ who: 1 })).reason, 'low_quality');
});

test('work per visit is bounded: pictures are spaced out, capped, and the queue never grows past its limit', async () => {
    const world = await makeWorld({ people: { Isabel: 1 } });
    world.recorder.next = picture(1);
    // 60 detections 100 ms apart: one picture per 1.5 s, at most 8.
    for (let i = 0; i < 60; i++) {
        world.service.onDetection({ recorderCameraId: '104', className: 'person', score: 0.9, box: PERSON_BOX, at: world.clock.now + i * 100 });
    }
    await world.service.idle();
    assert.equal(world.engine.calls.detect, 4);
    for (let i = 0; i < 40; i++) {
        world.service.onDetection({ recorderCameraId: '104', className: 'person', score: 0.9, box: PERSON_BOX, at: world.clock.now + 10_000 + i * 2_000 });
    }
    await world.service.idle();
    assert.equal(world.engine.calls.detect, 8);
    assert.ok(MAX_BACKLOG >= 1);
});

test('detections of other things, weak people, cameras that are off, and unknown cameras are ignored', async () => {
    const world = await makeWorld({ people: { Isabel: 1 } });
    const base = { recorderCameraId: '104', box: PERSON_BOX, at: world.clock.now };
    world.service.onDetection({ ...base, className: 'animal', score: 0.9 });
    world.service.onDetection({ ...base, className: 'person', score: 0.1 });
    world.service.onDetection({ ...base, recorderCameraId: '88', className: 'person', score: 0.9 });
    world.service.onDetection({ ...base, recorderCameraId: '999', className: 'person', score: 0.9 });
    await world.service.idle();
    assert.equal(world.store.listVisits().length, 0);
    assert.deepEqual(world.store.listCameras().filter(camera => camera.enabled).map(camera => camera.key).sort(), ['back_door', 'front_door']);
});

test('the alert choice decides once, when the visit is announced', async () => {
    const world = await makeWorld({ people: { Isabel: 1 } });
    assert.equal((await world.visit({ who: 1 })).notify, false, 'default is off');
    world.service.setCamera('front_door', { alert: 'known' });
    assert.equal((await world.visit({ who: 1 })).notify, true);
    assert.equal((await world.visit({ who: 6 })).notify, false);
    world.service.setCamera('front_door', { alert: 'unknown' });
    assert.equal((await world.visit({ who: 6 })).notify, true);
    assert.equal(wantsAlert('all', false), true);
    assert.equal(wantsAlert('off', true), false);
});

test('an unknown-person alert needs a face that looked like nobody enrolled', async () => {
    // No face seen at all: someone walked past with their back to the camera.
    const noFace = await makeWorld({ engine: { async detect() { return []; }, async embed() { throw new Error('unused'); } }, people: { Isabel: 1 } });
    noFace.service.setCamera('front_door', { alert: 'all' });
    const unseen = await noFace.visit({ who: 1 });
    assert.equal(unseen.reason, 'no_face');
    assert.equal(unseen.notify, false);

    // A face that scores just under the naming threshold is probably Isabel seen badly, not a stranger.
    const world = await makeWorld({ engine: fakeEngine({ mixes: { 5: between(1, 6, 0.25), 7: between(1, 6, 0.1) } }), people: { Isabel: 1 } });
    world.service.setCamera('front_door', { alert: 'all' });
    const near = await world.visit({ who: 5 });
    assert.equal(near.reason, 'no_match');
    assert.equal(near.notify, false);
    const stranger = await world.visit({ who: 7 });
    assert.equal(stranger.reason, 'no_match');
    assert.equal(stranger.notify, true);
});

test('teaching: name an unknown visit, keep a good face, then re-check the recent unnamed visits', async () => {
    const world = await makeWorld({ people: { Isabel: 1 } });
    const first = await world.visit({ who: 6 });
    const second = await world.visit({ who: 6 });
    assert.equal(first.personId, null);
    const result = world.service.teach(first.id, { kind: 'person', name: 'Dad' });
    assert.equal(result.person.name, 'Dad');
    assert.ok(result.reference, 'a good face becomes a confirmed reference photo');
    assert.equal(result.reference.confirmed, true);
    assert.equal(result.refused, null);
    const after = world.store.getVisit(first.id);
    assert.equal(after.personId, result.person.id);
    assert.equal(after.source, 'user');
    assert.equal(world.store.getVisit(second.id).personId, result.person.id, 'the other unnamed visit of the same face is named by the re-check');
    assert.equal(world.store.getVisit(second.id).source, 'auto');
    assert.equal(world.store.listCorrections(first.id)[0].action, 'person');
    assert.ok(world.events.some(event => event.type === 'person_visit_updated' && event.data.id === second.id && event.data.personName === 'Dad' && event.data.notify === false));
});

test('teaching with a face that is too poor names the visit but keeps no photo, and says so', async () => {
    const world = await makeWorld({ engine: fakeEngine({ score: 0.58 }), people: { Isabel: 1 } });
    const visit = await world.visit({ who: 6 });
    const result = world.service.teach(visit.id, { kind: 'person', name: 'Dad' });
    assert.equal(result.reference, null);
    assert.equal(result.refused, 'low_score');
    assert.match(result.message, /not kept/);
    assert.equal(world.store.getVisit(visit.id).personId, result.person.id);
    assert.equal(world.store.listPeople().find(person => person.name === 'Dad').photos, 0);
});

test('teaching on a night-vision face is refused as a reference but still names the visit', async () => {
    const world = await makeWorld({ people: { Isabel: 1 } });
    const visit = await world.visit({ who: 6, night: true });
    const result = world.service.teach(visit.id, { kind: 'person', personId: world.ids.Isabel });
    assert.equal(result.refused, 'night');
    assert.equal(world.store.listReferences(world.ids.Isabel).length, 3);
});

test('"not a face" removes the face from the visit and from the references; "unknown" teaches nothing', async () => {
    const world = await makeWorld({ people: { Isabel: 1 } });
    const visit = await world.visit({ who: 6 });
    const taught = world.service.teach(visit.id, { kind: 'person', name: 'Dad' });
    const faceId = taught.reference.faceId;
    assert.ok(faceId);
    world.service.teach(visit.id, { kind: 'not_face', faceId });
    assert.equal(world.store.getFace(faceId).status, 'not_face');
    assert.equal(world.store.listReferences(taught.person.id).length, 0, 'the reference made from that face is gone');
    const other = await world.visit({ who: 6 });
    const unknown = world.service.teach(other.id, { kind: 'unknown' });
    assert.equal(unknown.person, null);
    assert.equal(world.store.getVisit(other.id).reviewed, true);
    assert.equal(world.store.getVisit(other.id).personId, null);
});

test('a name a person gave is never changed by the matcher; deleting a person unnames their visits', async () => {
    const world = await makeWorld({ people: { Isabel: 1, Jane: 2 } });
    const visit = await world.visit({ who: 1 });
    world.service.teach(visit.id, { kind: 'person', personId: world.ids.Jane });
    world.service.recheckRecent();
    world.service.evaluate(visit.id, true);
    assert.equal(world.store.getVisit(visit.id).personId, world.ids.Jane);
    world.service.deletePerson(world.ids.Jane);
    assert.equal(world.store.getVisit(visit.id).personId, null);
});

test('merging two people moves their photos and visits; the same-name check stops duplicates', async () => {
    const world = await makeWorld({ people: { Isabel: 1, Isa: 1 } });
    const visit = await world.visit({ who: 1 });
    world.service.mergePeople(world.ids.Isa, world.ids.Isabel);
    assert.equal(world.store.listReferences(world.ids.Isabel).length, 6);
    assert.equal(world.store.getPerson(world.ids.Isa), null);
    assert.ok(world.store.getVisit(visit.id));
    assert.throws(() => world.service.createPerson('isabel'), /already/);
    assert.throws(() => world.service.mergePeople(world.ids.Isabel, world.ids.Isabel), /themselves/);
});

test('deleting a reference photo changes who is recognised; deleting a visit removes its clip', async () => {
    const world = await makeWorld({ people: { Isabel: 1 } });
    for (const reference of world.store.listReferences(world.ids.Isabel)) world.service.deleteReference(reference.id);
    const visit = await world.visit({ who: 1 });
    assert.equal(visit.personId, null, 'with no reference photos nobody can be named');
    world.recorder.clip = { state: 'ready', path: '/clips/x.mp4', contentType: 'video/mp4' };
    const again = await world.visit({ who: 1 });
    assert.equal(world.store.getVisit(again.id).clipState, 'ready');
    world.service.deleteVisit(again.id);
    assert.deepEqual(world.recorder.discarded, ['/clips/x.mp4']);
    assert.equal(world.store.getVisit(again.id), null);
    assert.ok(world.events.some(event => event.type === 'person_visit_deleted' && event.data.id === again.id));
});

test('clips: the recorder is asked for the visit itself (no padding), "pending" is asked again later', async () => {
    const world = await makeWorld({ people: { Isabel: 1 } });
    const visit = await world.visit({ who: 1 });
    assert.equal(world.store.getVisit(visit.id).clipState, 'pending');
    const ask = world.recorder.clipAsks.at(-1);
    assert.equal(ask.visitId, visit.id);
    assert.equal(ask.startedAt, visit.startedAt);
    assert.equal(ask.endedAt, world.store.getVisit(visit.id).endedAt);
    world.recorder.clip = { state: 'ready', path: '/clips/y.mp4', contentType: 'video/mp4' };
    world.clock.now += 61_000;
    world.service.tick(world.clock.now);
    await world.service.idle();
    assert.equal(world.store.getVisit(visit.id).clipState, 'ready');
    assert.equal(world.service.view(world.store.getVisit(visit.id)).clip, `people/media/person_clip/${visit.id}`);
});

test('old visits are purged after the retention days, with their clip; references stay', async () => {
    const world = await makeWorld({ people: { Isabel: 1 } });
    const visit = await world.visit({ who: 1 });
    world.clock.now += 91 * 86_400_000;
    world.service.tick(world.clock.now);
    await world.service.idle();
    assert.equal(world.store.getVisit(visit.id), null);
    assert.equal(world.store.listReferences(world.ids.Isabel).length, 3);
});

test('a face engine that cannot load does not break the plugin: the visit is kept, unnamed, and the error is visible', async () => {
    const world = await makeWorld({ people: { Isabel: 1 } });
    const broken = await makeWorld({ people: {} });
    const service = new PeopleService({ store: broken.store, adapter: broken.recorder, codec: { decode: async () => picture(1), encodeJpeg: async () => new Uint8Array(1) }, engine: async () => { throw new Error('models missing'); }, emit: () => {}, now: () => broken.clock.now });
    service.onDetection({ recorderCameraId: '104', className: 'person', score: 0.9, box: PERSON_BOX, at: broken.clock.now });
    await service.idle();
    assert.equal(service.engineStatus().state, 'error');
    assert.match(service.engineStatus().message, /models missing/);
    assert.equal(broken.store.listVisits().length, 1);
    assert.equal(world.service.engineStatus().state, 'idle');
});

test('the head region is the top of the person box, a little wider than the person', () => {
    const region = headRegion({ x: 0.2, y: 0.1, w: 0.5, h: 0.8 }, 200, 400);
    assert.deepEqual([region.x, region.y, region.w, region.h], [25, 40, 130, 192]);
});

test('axis vectors used by these tests are unit length', () => {
    assert.equal(axis(3).reduce((a, b) => a + b * b, 0), 1);
    assert.ok(Math.abs(between(1, 2, 0.6).reduce((a, b) => a + b * b, 0) - 1) < 1e-6);
});
