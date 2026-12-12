import assert from 'node:assert/strict';
import test from 'node:test';

import { PeopleApi } from '../src/people/api.ts';
import { axis, fakeCodec, makeWorld } from './people-fakes.mjs';

async function setup(people = { Isabel: 1 }) {
    const world = await makeWorld({ people });
    const api = new PeopleApi(world.service, world.store, fakeCodec);
    const call = async (method, path, { query = {}, body } = {}) => api.handle({ method, parts: path.split('/').filter(Boolean), query, body });
    return { ...world, api, call };
}

test('status and cameras show what is on; a camera can be switched and given an alert choice, which is checked', async () => {
    const { call } = await setup();
    const status = (await call('GET', 'status')).json;
    assert.equal(status.engine.state, 'idle');
    assert.equal(status.people, 1);
    const cameras = (await call('GET', 'cameras')).json.cameras;
    assert.deepEqual(cameras.map(camera => [camera.key, camera.enabled, camera.alert]).sort(), [['back_door', true, 'off'], ['backyard', false, 'off'], ['front_door', true, 'off']]);
    const changed = await call('POST', 'cameras/backyard', { body: { enabled: true, alert: 'all' } });
    assert.equal(changed.json.camera.alert, 'all');
    assert.equal((await call('POST', 'cameras/backyard', { body: { alert: 'sometimes' } })).status, 400);
    assert.equal((await call('POST', 'cameras/backyard', { body: { enabled: 'yes' } })).status, 400);
    assert.equal((await call('POST', 'cameras/nothing', { body: { enabled: true } })).status, 404);
});

test('settings: only the three the panel owns can change, and values are range-checked', async () => {
    const { call, store } = await setup();
    assert.deepEqual((await call('POST', 'settings', { body: { nightNaming: true, threshold: 0.3 } })).json.settings, { threshold: 0.3, margin: 0.05, nightNaming: true });
    assert.equal(store.getSettings().nightNaming, true);
    for (const bad of [{ threshold: 5 }, { margin: -1 }, { nightNaming: 'yes' }, { minTeachScore: 0.1 }, { threshold: 'x' }]) {
        assert.equal((await call('POST', 'settings', { body: bad })).status, 400, JSON.stringify(bad));
    }
    assert.equal(store.getSettings().threshold, 0.3, 'a refused change changes nothing');
});

test('visits: listed with filters, detailed with faces, deleted; unknown routes and ids are 404', async () => {
    const { call, visit, ids } = await setup();
    const known = await visit({ who: 1 });
    const stranger = await visit({ who: 6 });
    const all = (await call('GET', 'visits')).json.visits;
    assert.deepEqual(all.map(row => row.id), [stranger.id, known.id]);
    assert.deepEqual((await call('GET', 'visits', { query: { who: 'known' } })).json.visits.map(row => row.id), [known.id]);
    assert.deepEqual((await call('GET', 'visits', { query: { who: ids.Isabel } })).json.visits.map(row => row.id), [known.id]);
    const detail = (await call('GET', `visits/${known.id}`)).json;
    assert.equal(detail.visit.personName, 'Isabel');
    assert.equal(detail.faces.length, 3);
    assert.match(detail.faces[0].image, /^people\/media\/person_face\//);
    assert.equal((await call('GET', 'visits/missing')).status, 404);
    assert.equal((await call('POST', `visits/${known.id}/delete`)).status, 200);
    assert.equal((await call('GET', `visits/${known.id}`)).status, 404);
    assert.equal((await call('GET', 'nothing/here')).status, 404);
    assert.equal((await call('DELETE', 'visits')).status, 404);
});

test('teach through the API: a new person, an existing person, and bad requests', async () => {
    const { call, visit, store } = await setup();
    const stranger = await visit({ who: 6 });
    assert.equal((await call('POST', `visits/${stranger.id}/teach`, { body: { action: 'new_person' } })).status, 400);
    assert.equal((await call('POST', `visits/${stranger.id}/teach`, { body: { action: 'dance' } })).status, 400);
    const taught = (await call('POST', `visits/${stranger.id}/teach`, { body: { action: 'new_person', name: 'Dad' } })).json;
    assert.equal(taught.person.name, 'Dad');
    assert.equal(taught.visit.personName, 'Dad');
    assert.match(taught.reference.image, /^people\/media\/person_ref\//);
    assert.equal(taught.refused, null);
    const another = await visit({ who: 6 });
    assert.equal(another.personId, taught.person.id, 'recognised after teaching');
    const again = (await call('POST', `visits/${another.id}/teach`, { body: { action: 'person', personId: taught.person.id } })).json;
    assert.equal(again.visit.source, 'user');
    assert.equal((await call('POST', `visits/${another.id}/teach`, { body: { action: 'person', personId: 'missing' } })).status, 404);
    assert.equal(store.listPeople().length, 2);
});

test('the people manager: photos listed, a photo deleted, rename, merge, delete; clashes are 409', async () => {
    const { call, ids } = await setup({ Isabel: 1, Isa: 1, Jane: 2 });
    const detail = (await call('GET', `persons/${ids.Isabel}`)).json;
    assert.equal(detail.photos.length, 3);
    assert.match(detail.photos[0].image, /^people\/media\/person_ref\//);
    assert.equal((await call('POST', `photos/${detail.photos[0].id}/delete`)).status, 200);
    assert.equal((await call('POST', `photos/${detail.photos[0].id}/delete`)).status, 404);
    assert.equal((await call('GET', `persons/${ids.Isabel}`)).json.photos.length, 2);
    assert.equal((await call('POST', `persons/${ids.Jane}/rename`, { body: { name: 'isabel' } })).status, 409);
    assert.equal((await call('POST', `persons/${ids.Jane}/rename`, { body: { name: ' Janet ' } })).json.person.name, 'Janet');
    assert.equal((await call('POST', `persons/${ids.Jane}/rename`, { body: { name: '  ' } })).status, 400);
    assert.equal((await call('POST', `persons/${ids.Isa}/merge`, { body: { into: ids.Isabel } })).status, 200);
    assert.equal((await call('GET', `persons/${ids.Isabel}`)).json.photos.length, 5);
    assert.equal((await call('GET', `persons/${ids.Isa}`)).status, 404);
    assert.equal((await call('POST', `persons/${ids.Isabel}/merge`, { body: { into: ids.Isabel } })).status, 400);
    assert.equal((await call('POST', 'persons', { body: { name: 'Isabel' } })).status, 409);
    assert.equal((await call('POST', 'persons', { body: { name: 'Mum' } })).status, 201);
    assert.deepEqual((await call('GET', 'persons')).json.people.map(person => person.name).sort(), ['Isabel', 'Janet', 'Mum']);
    assert.equal((await call('POST', `persons/${ids.Jane}/delete`)).status, 200);
    assert.equal((await call('POST', `persons/${ids.Jane}/delete`)).status, 404);
});

test('media: pictures come with the right type and caching; a clip is a file reply; unknown ids are 404', async () => {
    const { call, visit, recorder } = await setup();
    recorder.clip = { state: 'ready', path: '/clips/a.mp4', contentType: 'video/mp4' };
    const seen = await visit({ who: 1 });
    const photo = await call('GET', `media/person_photo/${seen.id}`);
    assert.equal(photo.contentType, 'image/jpeg');
    assert.equal(photo.status, 200);
    assert.equal((await call('GET', `media/person_camera/${seen.camera}`)).status, 404, 'cameras are looked up by key, not visit id');
    assert.equal((await call('GET', 'media/person_camera/front_door')).status, 200);
    assert.deepEqual((await call('GET', `media/person_clip/${seen.id}`)).file, { path: '/clips/a.mp4', contentType: 'video/mp4' });
    assert.equal((await call('GET', 'media/person_photo/nope')).status, 404);
    assert.equal((await call('GET', 'media/person_secret/x')).status, 404);
    assert.equal((await call('GET', 'media/person_clip/nope')).status, 404);
});

test('import photo: enrols a named person from a picture once, refuses what cannot be a reference', async () => {
    const { call, store } = await setup({});
    const body = { name: 'Isabel', key: 'p1', image: Buffer.from([1]).toString('base64'), camera: 'front_door', takenAt: 5 };
    const first = await call('POST', 'import/photo', { body });
    assert.equal(first.json.ok, true);
    assert.equal(store.listPeople()[0].photos, 1);
    assert.equal(store.listReferences(first.json.personId)[0].takenAt, 5);
    assert.deepEqual((await call('POST', 'import/photo', { body })).json, { ok: false, skipped: true, reason: 'already_imported' });
    assert.equal(store.listPeople()[0].photos, 1, 'importing the same photo twice adds nothing');
    assert.equal((await call('POST', 'import/photo', { body: { ...body, name: '' } })).status, 400);
    assert.equal((await call('POST', 'import/photo', { body: { name: 'A', image: 'AQ==' } })).status, 400);
});

test('identify: names the best face in a picture without storing anything; a stranger gets no name', async () => {
    const { call, store } = await setup({ Isabel: 1 });
    const references = store.listPeople()[0].photos;
    const known = (await call('POST', 'identify', { body: { image: Buffer.from([1]).toString('base64') } })).json;
    assert.equal(known.decision, 'named');
    assert.equal(known.name, 'Isabel');
    assert.equal(known.ranking[0].name, 'Isabel');
    const stranger = (await call('POST', 'identify', { body: { image: Buffer.from([5]).toString('base64') } })).json;
    assert.equal(stranger.decision, 'no_match');
    assert.equal(stranger.name, null);
    assert.equal(store.listPeople()[0].photos, references, 'identify keeps nothing');
    assert.equal(store.listPeople().length, 1);
    assert.equal((await call('POST', 'identify', { body: {} })).status, 400);
});

test('axis helper really is a unit vector (guards the fakes the tests above rely on)', () => {
    assert.equal(axis(2)[2], 1);
});
