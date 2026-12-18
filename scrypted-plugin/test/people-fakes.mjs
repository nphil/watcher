// Stand-ins for the parts of People that need a recorder, a picture library or the neural networks, so the service and the API can be tested
// with plain numbers. A "picture" is a solid colour; WHO is in it is its first red value; the fake face engine turns that into a vector.

import { EMBEDDING_MODEL } from '../src/people/faces.ts';
import { PeopleService } from '../src/people/service.ts';
import { PeopleStore } from '../src/people/store.ts';

export const DIM = 16;

/** A unit vector along axis `axis`. */
export function axis(axis) {
    const v = new Float32Array(DIM);
    v[axis] = 1;
    return v;
}

/** A unit vector between two axes: `mix` of the first, the rest of the second. */
export function between(a, b, mix) {
    const v = new Float32Array(DIM);
    v[a] = mix;
    v[b] = Math.sqrt(1 - mix * mix);
    return v;
}

/** A solid picture. Person `who` is its red value; `night` makes it grey (all three channels equal), like infrared. */
export function picture(who, { night = false, width = 200, height = 400 } = {}) {
    const data = new Uint8Array(width * height * 3);
    for (let i = 0; i < data.length; i += 3) {
        data[i] = who;
        data[i + 1] = night ? who : 90;
        data[i + 2] = night ? who : 40;
    }
    return { width, height, data };
}

/** Red value 1..7 is the axis of that person; every picture of person n embeds to axis n. `facePx` is how wide the one face it finds is. */
export function fakeEngine({ score = 0.9, mixes = {}, facePx = 80 } = {}) {
    return {
        calls: { detect: 0, embed: 0 },
        async detect() {
            this.calls.detect++;
            return [{ box: [10, 10, 10 + facePx, 10 + facePx], score, landmarks: [30, 40, 70, 40, 50, 55, 35, 70, 65, 70] }];
        },
        async embed(image) {
            this.calls.embed++;
            const who = image.data[0];
            return { embedding: mixes[who] ?? axis(who), aligned: image };
        },
    };
}

/** Pictures are one byte (who) on the way in; JPEG is three marker bytes on the way out. */
export const fakeCodec = {
    async decode(bytes) {
        return picture(bytes[0]);
    },
    async encodeJpeg() {
        return Uint8Array.from([0xff, 0xd8, 0xff]);
    },
};

export class FakeRecorder {
    constructor() {
        this.name = 'fake';
        this.cameras = [{ recorderId: '104', name: 'Front Door Camera' }, { recorderId: '103', name: 'Back Door Camera' }, { recorderId: '88', name: 'Backyard Camera' }];
        this.next = picture(1);
        this.clip = { state: 'pending' };
        this.clipAsks = [];
        this.discarded = [];
    }

    async listCameras() {
        return this.cameras;
    }

    async getFrame() {
        return this.next;
    }

    async findClip(recorderCameraId, visitId, startedAt, endedAt) {
        this.clipAsks.push({ recorderCameraId, visitId, startedAt, endedAt });
        return this.clip;
    }

    async discardClip(path) {
        this.discarded.push(path);
    }
}

export const PERSON_BOX = { x: 0.2, y: 0.1, w: 0.5, h: 0.8 };

/** A world: store in memory, a clock the test moves, a recorder, a service, and the events it emitted. */
export async function makeWorld({ engine = fakeEngine(), people = {} } = {}) {
    const clock = { now: 1_800_000_000_000 };
    const store = new PeopleStore(':memory:');
    const recorder = new FakeRecorder();
    const events = [];
    const service = new PeopleService({
        store, adapter: recorder, codec: fakeCodec, engine: async () => engine, emit: (type, data) => events.push({ type, data }), now: () => clock.now,
    });
    await service.syncCameras();
    const ids = {};
    for (const [name, axisNumber] of Object.entries(people)) {
        const person = store.createPerson(name, clock.now);
        ids[name] = person.id;
        for (let i = 0; i < 3; i++) store.addReference({ personId: person.id, embedding: axis(axisNumber), model: EMBEDDING_MODEL, crop: null, cameraKey: 'front_door', takenAt: clock.now, confirmed: true, detScore: 0.9, facePx: 80, source: 'seed' }, clock.now);
    }
    /** One visit: `count` detections two seconds apart, all processed; then the quiet that ends it. */
    async function visit({ who = 1, night = false, count = 3, camera = '104', pictureOf } = {}) {
        recorder.next = pictureOf ?? picture(who, { night });
        for (let i = 0; i < count; i++) {
            service.onDetection({ recorderCameraId: camera, className: 'person', score: 0.9, box: PERSON_BOX, at: clock.now, trackId: 't1', frameRef: 'f' });
            clock.now += 2_000;
            await service.idle();
        }
        clock.now += 40_000;
        service.tick(clock.now);
        await service.idle();
        return store.listVisits({ limit: 1 })[0];
    }
    return { clock, store, recorder, events, service, ids, visit, engine };
}
