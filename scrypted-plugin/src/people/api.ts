// The People HTTP API, as plain functions of (method, path, query, body). The host (the Scrypted plugin, or a standalone service) only
// has to move bytes in and out; every route, check and answer lives here. Paths are relative to `people/`.

import { enrollPhoto } from './enroll';
import { EMBEDDING_MODEL } from './faces';
import { decideFace, scorePeople } from './match';
import { PeopleError } from './service';
import type { PeopleService, TeachAction } from './service';
import { ALERT_CHOICES } from './store';
import type { AlertChoice, PeopleStore, PeopleSettings, ReferenceRow, VisitRow } from './store';
import type { ApiReply, ApiRequest, ImageCodec } from './types';

const json = (body: unknown, status = 200): ApiReply => ({ status, json: body });

const CACHE_SHORT = 'private, max-age=60';
const CACHE_LONG = 'private, max-age=86400';

/** The settings a person may change from the panel. The rest are defaults for whoever edits the database. */
const EDITABLE: Record<string, (value: unknown) => unknown> = {
    threshold: value => number(value, 0.1, 0.9),
    margin: value => number(value, 0, 0.5),
    nightNaming: value => {
        if (typeof value !== 'boolean') throw new PeopleError(400, 'nightNaming must be true or false');
        return value;
    },
};

function number(value: unknown, min: number, max: number): number {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) throw new PeopleError(400, `must be a number from ${min} to ${max}`);
    return value;
}

function text(body: Record<string, unknown>, key: string): string {
    const value = body[key];
    if (typeof value !== 'string' || !value.trim()) throw new PeopleError(400, `${key} is required`);
    return value.trim();
}

function record(body: unknown): Record<string, unknown> {
    return body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
}

function clipType(path: string): string {
    if (path.endsWith('.mp4')) return 'video/mp4';
    if (path.endsWith('.webm')) return 'video/webm';
    return 'video/x-matroska';
}

export class PeopleApi {
    private readonly service: PeopleService;
    private readonly store: PeopleStore;
    private readonly codec: ImageCodec;

    constructor(service: PeopleService, store: PeopleStore, codec: ImageCodec) {
        this.service = service;
        this.store = store;
        this.codec = codec;
    }

    async handle(request: ApiRequest): Promise<ApiReply> {
        try {
            return await this.route(request);
        } catch (error) {
            if (error instanceof PeopleError) return json({ error: error.message }, error.status);
            throw error;
        }
    }

    private async route(request: ApiRequest): Promise<ApiReply> {
        const { method, parts, query } = request;
        const body = record(request.body);
        const [head, id, action] = parts;
        const get = method === 'GET';
        const post = method === 'POST';

        if (get && head === 'status' && parts.length === 1) return json(this.status());
        if (head === 'media' && get && parts.length === 3) return this.media(parts[1], parts[2]);
        if (head === 'settings' && parts.length === 1) {
            if (get) return json({ settings: this.settings() });
            if (post) return json({ settings: this.updateSettings(body) });
        }
        if (head === 'cameras') {
            if (get && parts.length === 1) return json({ cameras: this.store.listCameras() });
            if (post && parts.length === 2) return json({ camera: this.updateCamera(id, body) });
        }
        if (head === 'visits') {
            if (get && parts.length === 1) return json(this.visits(query));
            if (get && parts.length === 2) return json(this.visitDetail(id));
            if (post && action === 'teach' && parts.length === 3) return json(this.teach(id, body));
            if (post && action === 'delete' && parts.length === 3) {
                this.service.deleteVisit(id);
                return json({ ok: true });
            }
        }
        if (head === 'persons') {
            if (get && parts.length === 1) return json({ people: this.store.listPeople() });
            if (post && parts.length === 1) return json({ person: this.service.createPerson(text(body, 'name')) }, 201);
            if (get && parts.length === 2) return json(this.personDetail(id));
            if (post && action === 'rename' && parts.length === 3) return json({ person: this.service.renamePerson(id, text(body, 'name')) });
            if (post && action === 'merge' && parts.length === 3) return json({ person: this.service.mergePeople(id, text(body, 'into')) });
            if (post && action === 'delete' && parts.length === 3) {
                this.service.deletePerson(id);
                return json({ ok: true });
            }
        }
        if (head === 'photos' && post && action === 'delete' && parts.length === 3) {
            this.service.deleteReference(id);
            return json({ ok: true });
        }
        if (head === 'import' && post && id === 'photo' && parts.length === 2) return json(await this.importPhoto(body));
        if (head === 'identify' && post && parts.length === 1) return json(await this.identify(body));
        return json({ error: 'not found' }, 404);
    }

    // ---- reads --------------------------------------------------------------------------------------------------------------------------

    private status(): unknown {
        return {
            engine: this.service.engineStatus(),
            cameras: this.store.listCameras(),
            people: this.store.listPeople().length,
            settings: this.settings(),
            unreviewed: this.store.listVisits({ unreviewed: true, limit: 200 }).length,
        };
    }

    private settings(): Pick<PeopleSettings, 'threshold' | 'margin' | 'nightNaming'> {
        const { threshold, margin, nightNaming } = this.store.getSettings();
        return { threshold, margin, nightNaming };
    }

    private updateSettings(body: Record<string, unknown>): unknown {
        const patch: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(body)) {
            const check = EDITABLE[key];
            if (!check) throw new PeopleError(400, `unknown setting ${key}`);
            patch[key] = check(value);
        }
        this.store.setSettings(patch as Partial<PeopleSettings>);
        return this.settings();
    }

    private updateCamera(key: string, body: Record<string, unknown>): unknown {
        const patch: { enabled?: boolean; alert?: AlertChoice } = {};
        if ('enabled' in body) {
            if (typeof body.enabled !== 'boolean') throw new PeopleError(400, 'enabled must be true or false');
            patch.enabled = body.enabled;
        }
        if ('alert' in body) {
            if (!ALERT_CHOICES.includes(body.alert as AlertChoice)) throw new PeopleError(400, `alert must be one of ${ALERT_CHOICES.join(', ')}`);
            patch.alert = body.alert as AlertChoice;
        }
        return this.service.setCamera(key, patch);
    }

    private visits(query: Record<string, string>): unknown {
        const limit = Number(query.limit) || 50;
        const rows = this.store.listVisits({
            camera: query.camera || undefined, who: query.who || undefined, before: Number(query.before) || undefined, limit,
            unreviewed: query.unreviewed === '1' || query.unreviewed === 'true',
        });
        return { visits: rows.map(row => this.service.view(row)) };
    }

    private visitDetail(id: string): unknown {
        const row = this.store.getVisit(id);
        if (!row) throw new PeopleError(404, 'no such visit');
        const names = new Map(this.store.listPeople().map(person => [person.id, person.name]));
        const faces = this.store.listFaces(id).map(face => ({
            id: face.id, at: face.at, status: face.status, personId: face.personId, personName: face.personId ? (names.get(face.personId) ?? null) : null,
            score: face.score, second: face.second, detScore: face.detScore, facePx: face.facePx, night: face.night, referenceId: face.referenceId,
            image: face.hasCrop ? `people/media/person_face/${face.id}` : null,
        }));
        return { visit: this.service.view(row), faces, corrections: this.store.listCorrections(id) };
    }

    private personDetail(id: string): unknown {
        const person = this.store.getPerson(id);
        if (!person) throw new PeopleError(404, 'no such person');
        return { person, photos: this.store.listReferences(id).map(row => this.referenceView(row)) };
    }

    private referenceView(row: ReferenceRow): unknown {
        return { ...row, image: `people/media/person_ref/${row.id}` };
    }

    // ---- writes -------------------------------------------------------------------------------------------------------------------------

    private teach(visitId: string, body: Record<string, unknown>): unknown {
        const kind = body.action;
        const faceId = typeof body.faceId === 'string' ? body.faceId : undefined;
        let action: TeachAction;
        if (kind === 'person' || kind === 'new_person') {
            const name = typeof body.name === 'string' ? body.name : undefined;
            const personId = typeof body.personId === 'string' ? body.personId : undefined;
            if (kind === 'new_person' && !name?.trim()) throw new PeopleError(400, 'name is required for a new person');
            action = { kind: 'person', personId: kind === 'new_person' ? undefined : personId, name: kind === 'new_person' ? name : undefined, faceId };
        } else if (kind === 'not_face') {
            action = { kind: 'not_face', faceId };
        } else if (kind === 'unknown') {
            action = { kind: 'unknown' };
        } else {
            throw new PeopleError(400, 'action must be person, new_person, not_face or unknown');
        }
        const result = this.service.teach(visitId, action);
        return { ...result, reference: result.reference ? this.referenceView(result.reference) : null };
    }

    private async importPhoto(body: Record<string, unknown>): Promise<unknown> {
        const name = text(body, 'name');
        const key = text(body, 'key');
        const image = Buffer.from(text(body, 'image'), 'base64');
        const camera = typeof body.camera === 'string' ? body.camera : null;
        const takenAt = typeof body.takenAt === 'number' ? body.takenAt : undefined;
        return enrollPhoto(this.service, this.store, this.codec, { name, key, image, cameraKey: camera, takenAt });
    }

    /** Who the best face in a picture is, by the same scoring the cameras use. Read-only: it stores nothing. For checking the model against a held-out photo. */
    private async identify(body: Record<string, unknown>): Promise<unknown> {
        const image = await this.codec.decode(Buffer.from(text(body, 'image'), 'base64'));
        const started = Date.now();
        const found = await this.service.withEngine(async engine => {
            const faces = await engine.detect(image);
            const best = faces.sort((a, b) => (b.box[2] - b.box[0]) * b.score - (a.box[2] - a.box[0]) * a.score)[0];
            return best ? { face: best, ...(await engine.embed(image, best)) } : null;
        });
        if (!found) return { face: null, ms: Date.now() - started };
        const settings = this.store.getSettings();
        const scores = scorePeople(found.embedding, this.store.referenceVectors(EMBEDDING_MODEL), settings.topK);
        const decision = decideFace(scores, settings);
        const names = new Map(this.store.listPeople().map(person => [person.id, person.name]));
        return {
            face: { score: found.face.score, px: found.face.box[2] - found.face.box[0] },
            decision: decision.kind,
            name: decision.kind === 'named' ? names.get(decision.personId) ?? null : null,
            ranking: scores.slice(0, 3).map(item => ({ name: names.get(item.personId) ?? item.personId, score: Number(item.score.toFixed(4)) })),
            ms: Date.now() - started,
        };
    }

    // ---- media --------------------------------------------------------------------------------------------------------------------------

    private media(kind: string, id: string): ApiReply {
        const picture = (bytes: Uint8Array | null, cache: string): ApiReply =>
            bytes ? { status: 200, bytes, contentType: 'image/jpeg', cacheControl: cache } : { status: 404, json: { error: 'not found' } };
        switch (kind) {
            case 'person_photo': return picture(this.store.visitPhoto(id), CACHE_SHORT);
            case 'person_face': return picture(this.store.faceCrop(id), CACHE_LONG);
            case 'person_ref': return picture(this.store.referenceCrop(id), CACHE_LONG);
            case 'person_camera': {
                const visit = this.store.latestPhotoVisit(id);
                return picture(visit ? this.store.visitPhoto(visit) : null, 'no-store');
            }
            case 'person_clip': {
                const visit: VisitRow | null = this.store.getVisit(id);
                return visit?.clipState === 'ready' && visit.clipPath ? { status: 200, file: { path: visit.clipPath, contentType: clipType(visit.clipPath) } } : { status: 404, json: { error: 'no clip' } };
            }
            default: return { status: 404, json: { error: 'not found' } };
        }
    }
}
