import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { AlertGate, GATE_MAX_WAIT_MS, GATE_QUIET_MS, PersonMemory, decideGate, isFixedObject, personOverlaps, signatureOf } from '../src/alert-gate.ts';
import { WatcherStore } from '../src/store.ts';

// One frame of one animal. `at` is a share of the frame, so a still animal repeats the same numbers.
const frame = (t, x = 0.5, y = 0.5, w = 0.1, h = 0.15, score = 0.8) => ({ t, boxes: [{ x, y, w, h, className: 'animal', score }] });
const still = (count, x = 0.5, y = 0.5, w = 0.1, h = 0.15) => Array.from({ length: count }, (_, i) => frame(1_000 + i * 300, x, y, w, h));
const walking = count => Array.from({ length: count }, (_, i) => frame(1_000 + i * 300, 0.1 + i * 0.05));
const decide = (frames, extra = {}) => decideGate({ frames, minFrames: 3, ended: true, persons: [], earlier: () => [], ...extra });

test('rule 1: a visit with fewer than the wanted frames is brief once it has ended, and waits while it may still grow', () => {
    assert.deepEqual(decide(walking(2)), { state: 'hold', reason: 'brief' });
    assert.deepEqual(decide([]), { state: 'hold', reason: 'brief' });
    assert.deepEqual(decide(walking(2), { ended: false }), { state: 'wait' });
    assert.deepEqual(decide(walking(3), { ended: false }), { state: 'allow' });
    assert.deepEqual(decide(walking(2), { minFrames: 2 }), { state: 'allow' });
});

test('rule 1: one frame is enough when the setting is 1, which is the old behaviour', () => {
    assert.deepEqual(decide(walking(1), { minFrames: 1, ended: false }), { state: 'allow' });
});

test('rule 2: a box that does not move and matches the still boxes of three earlier visits is a fixed object', () => {
    const bucket = () => signatureOf(still(4, 0.79, 0.77, 0.09, 0.15));
    const earlier = [bucket(), bucket(), signatureOf(still(2, 0.795, 0.77, 0.088, 0.17))];
    assert.deepEqual(decide(still(5, 0.8, 0.77, 0.09, 0.15), { earlier: () => earlier }), { state: 'hold', reason: 'fixed_object' });
    assert.equal(isFixedObject(signatureOf(still(5, 0.8, 0.77, 0.09, 0.15)), earlier.slice(0, 2)), false, 'two earlier visits are not several');
});

test('rule 2: moving boxes, other places, other sizes and visits a person confirmed never make a fixed object', () => {
    const earlier = [0, 1, 2].map(() => signatureOf(still(4, 0.79, 0.77, 0.09, 0.15)));
    assert.deepEqual(decide(walking(6), { earlier: () => earlier }), { state: 'allow' }, 'an animal that walks is not fixed, wherever it started');
    assert.deepEqual(decide(still(5, 0.3, 0.3, 0.09, 0.15), { earlier: () => earlier }), { state: 'allow' }, 'another place');
    assert.deepEqual(decide(still(5, 0.79, 0.77, 0.2, 0.3), { earlier: () => earlier }), { state: 'allow' }, 'twice the size');
    const movingEarlier = [0, 1, 2].map(() => signatureOf(walking(5)));
    assert.deepEqual(decide(still(5, 0.15, 0.5, 0.1, 0.15), { earlier: () => movingEarlier }), { state: 'allow' }, 'earlier visits that moved do not count');
});

test('rule 3: a person covering the animal at about the same time holds the alert, a person elsewhere or at another time does not', () => {
    const frames = still(4, 0.4, 0.4, 0.1, 0.3);
    const person = (t, x = 0.38, y = 0.3, w = 0.16, h = 0.5) => ({ t, boxes: [{ x, y, w, h }] });
    assert.deepEqual(decide(frames, { persons: [person(1_300)] }), { state: 'hold', reason: 'person' });
    assert.deepEqual(decide(frames, { persons: [person(1_300, 0.8, 0.1)] }), { state: 'allow' }, 'a person across the yard');
    assert.deepEqual(decide(frames, { persons: [person(30_000)] }), { state: 'allow' }, 'a person a while later');
    assert.deepEqual(decide(walking(1), { persons: [person(1_000, 0.1, 0.4)], ended: false }), { state: 'hold', reason: 'person' }, 'seen at once, no waiting for frames');
    // A person near the animal for one second of six is a passer-by, not the animal.
    assert.equal(personOverlaps(still(20, 0.4, 0.4, 0.1, 0.3), [person(1_000)]), false);
    assert.equal(personOverlaps(still(20, 0.4, 0.4, 0.1, 0.3), [1_000, 2_500, 4_000, 5_500].map(t => person(t))), true);
});

test('the person memory keeps two minutes per camera and answers for a window', () => {
    const memory = new PersonMemory();
    memory.note('103', { t: 1_000, boxes: [] });
    memory.note('103', { t: 200_000, boxes: [] });
    memory.note('88', { t: 200_000, boxes: [] });
    assert.deepEqual(memory.near('103', 0, 300_000).map(item => item.t), [200_000]);
    assert.equal(memory.near('88', 0, 300_000).length, 1);
});

// --- The gate itself, over a real store and a fake clock -------------------------------------------
async function withGate(run) {
    const directory = await mkdtemp(join(tmpdir(), 'watcher-gate-test-'));
    const store = new WatcherStore(join(directory, 'watcher.sqlite'));
    const timers = [];
    const announced = [];
    const clock = { now: 100_000, persons: [], minFrames: 3, throws: false };
    const gate = new AlertGate({
        now: () => clock.now,
        minFrames: () => clock.minFrames,
        frames: id => { if (clock.throws) throw new Error('boom'); return store.getTrack(id).frames; },
        earlier: (camera, before, since, except) => store.earlierTracks(camera, before, since, except),
        persons: () => clock.persons,
        setAlert: (id, alert) => store.setSeenAlert(id, alert),
        announce: visit => announced.push(visit),
        schedule: (run, ms) => { const timer = { run, ms, cancelled: false }; timers.push(timer); return () => { timer.cancelled = true; }; },
        warn: () => undefined,
    });
    const make = (id, startedAt, extra = {}) => {
        const visit = {
            id, camera: { id: '103', name: 'Back Door' }, kind: 'seen', startedAt, species: 'Unidentified animal', grp: 'mammal', status: 'auto', score: 0.8,
            snapshot: null, crop: null, clip: { state: 'pending', expectedReadyAt: startedAt + 45_000 }, heard: null, audio: null, suggestions: [], firstEver: false,
            muted: false, notify: false, seenAlert: { allowed: false, reason: 'pending' }, ...extra,
        };
        store.saveVisit(visit, { cropFile: `${id}.jpg` });
        return visit;
    };
    const live = () => timers.filter(timer => !timer.cancelled);
    try { await run({ store, gate, clock, make, announced, timers, live }); }
    finally { gate.dispose(); store.close(); await rm(directory, { recursive: true, force: true }); }
}

test('a labelled visit is announced with its alert the moment its third frame arrives, and not before', () => withGate(({ store, gate, clock, make, announced, live }) => {
    const visit = make('a', 100_000);
    store.appendTrackFrames('a', [frame(100_000, 0.2)]);
    gate.hold(visit);
    assert.equal(announced.length, 0);
    assert.equal(store.getVisit('a').notify, false);
    assert.equal(live().length, 1, 'waits for more frames, with a deadline');
    store.appendTrackFrames('a', [frame(100_300, 0.25)]);
    gate.activity('a');
    assert.equal(announced.length, 0);
    store.appendTrackFrames('a', [frame(100_600, 0.3)]);
    clock.now = 100_600;
    gate.activity('a');
    assert.equal(announced.length, 1);
    assert.deepEqual(announced[0].seenAlert, { allowed: true, reason: 'allowed' });
    assert.equal(announced[0].notify, true);
    assert.equal(live().length, 0);
    assert.equal(gate.has('a'), false);
}));

test('a visit that goes quiet below the wanted frames is announced held back as a brief sighting, and stays stored', () => withGate(({ store, gate, clock, make, announced, live }) => {
    const visit = make('b', 100_000);
    store.appendTrackFrames('b', [frame(100_000)]);
    gate.hold(visit);
    const [timer] = live();
    assert.equal(timer.ms, GATE_QUIET_MS);
    clock.now += GATE_QUIET_MS;
    timer.run();
    assert.equal(announced.length, 1);
    assert.deepEqual(store.getVisit('b').seenAlert, { allowed: false, reason: 'brief' });
    assert.equal(store.getVisit('b').notify, false);
    assert.equal(store.listReview({ cameraId: '103', now: clock.now }).length, 1, 'it is still on the review list');
}));

test('more activity pushes the deadline back, and a visit never waits longer than the cap', () => withGate(({ store, gate, clock, make, announced, live }) => {
    const visit = make('c', 100_000);
    store.appendTrackFrames('c', [frame(100_000)]);
    gate.hold(visit);
    clock.now = 103_000;
    gate.activity('c');
    assert.equal(live().length, 1);
    assert.equal(live()[0].ms, GATE_QUIET_MS);
    clock.now = 100_000 + GATE_MAX_WAIT_MS + 1;
    gate.activity('c');
    assert.equal(announced.length, 1, 'decided with what it has at the cap');
    assert.equal(announced[0].seenAlert.reason, 'brief');
}));

test('a visit made after its frames (an unidentified animal) is decided at once, with no extra wait', () => withGate(({ store, gate, clock, make, announced }) => {
    clock.now = 131_000;
    const visit = make('d', 100_000);
    store.appendTrackFrames('d', [frame(100_000, 0.2), frame(100_300, 0.25), frame(100_600, 0.3), frame(130_000, 0.4)]);
    gate.hold(visit);
    assert.equal(announced.length, 1);
    assert.equal(announced[0].seenAlert.reason, 'allowed');
}));

test('a quiet visit found after a restart is decided at once', () => withGate(({ store, gate, clock, make, announced }) => {
    clock.now = 500_000;
    const visit = make('e', 100_000);
    store.appendTrackFrames('e', [frame(100_000)]);
    gate.hold(visit, { ended: true });
    assert.equal(announced[0].seenAlert.reason, 'brief');
    assert.deepEqual(store.pendingAlertVisits().map(item => item.id), []);
}));

test('the bucket is held from the third sighting on, using the camera\'s stored history', () => withGate(({ store, gate, clock, make, announced }) => {
    for (const [index, id] of ['b1', 'b2', 'b3'].entries()) {
        make(id, 10_000 + index * 3_600_000, { seenAlert: { allowed: true, reason: 'allowed' }, notify: true });
        store.appendTrackFrames(id, still(4, 0.79, 0.77, 0.09, 0.15 + index * 0.01));
    }
    // A real animal a person confirmed, in the same place, is not evidence.
    make('real', 20_000, { status: 'confirmed', species: 'Common Raccoon' });
    store.appendTrackFrames('real', still(4, 0.79, 0.77, 0.09, 0.15));
    clock.now = 20_000_000;
    const fourth = make('b4', 12_000_000);
    store.appendTrackFrames('b4', still(5, 0.8, 0.77, 0.09, 0.15));
    gate.hold(fourth);
    assert.deepEqual(store.getVisit('b4').seenAlert, { allowed: false, reason: 'fixed_object' });
    assert.equal(announced.length, 1);
    // The same box on another camera is another thing.
    const other = make('o1', 12_100_000, { camera: { id: '88', name: 'Backyard' } });
    store.appendTrackFrames('o1', still(5, 0.8, 0.77, 0.09, 0.15));
    gate.hold(other);
    assert.deepEqual(store.getVisit('o1').seenAlert, { allowed: true, reason: 'allowed' });
}));

test('a person at the animal holds a visit and the reason is stored', () => withGate(({ store, gate, clock, make, announced }) => {
    const visit = make('p', 100_000);
    store.appendTrackFrames('p', still(4, 0.4, 0.4, 0.1, 0.3).map(item => ({ ...item, t: item.t + 99_000 })));
    clock.persons = [{ t: 100_400, boxes: [{ x: 0.38, y: 0.3, w: 0.16, h: 0.5 }] }];
    clock.now = 101_000;
    gate.hold(visit);
    assert.equal(announced[0].seenAlert.reason, 'person');
}));

test('a failure inside the rules lets the alert through instead of losing the sighting', () => withGate(({ store, gate, clock, make, announced }) => {
    const visit = make('x', 100_000);
    clock.throws = true;
    gate.hold(visit);
    assert.deepEqual(store.getVisit('x').seenAlert, { allowed: true, reason: 'allowed' });
    assert.equal(announced.length, 1);
}));
