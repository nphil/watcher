// The People database: its own SQLite file (`people.sqlite` in the data folder), never mixed into the animal store, so it can move with the
// feature to another recorder. Cameras are known here by a key of OUR making (`front_door`); the recorder's own id is only a mapping row.

import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type { StatementSync } from 'node:sqlite';

import { DEFAULT_MATCH } from './match';
import type { PersonVectors } from './match';
import type { UnnamedReason } from './types';

export const SCHEMA_VERSION = 1;

export type AlertChoice = 'off' | 'known' | 'unknown' | 'all';
export const ALERT_CHOICES: readonly AlertChoice[] = ['off', 'known', 'unknown', 'all'];

/** Cameras People watches until somebody changes it. */
export const DEFAULT_ENABLED_CAMERAS: readonly string[] = ['front_door', 'back_door'];

export interface PeopleSettings {
    /** Lowest score to name someone, and how far ahead of the next person they must be. */
    threshold: number;
    margin: number;
    topK: number;
    /**
     * Name people on every night-vision (greyscale) picture. Off: only a LARGE night face is named, and only with a score of at least
     * `nightThreshold` and a lead of `nightMargin` over the next person, because relatives are hard to tell apart in infrared.
     */
    nightNaming: boolean;
    nightThreshold: number;
    nightMargin: number;
    /** A face must be at least this good to be NAMED. Loose on purpose: it only keeps out hopeless faces. */
    minNameScore: number;
    minNamePx: number;
    /** A face at least `largeFacePx` wide is large: it may be named from a lower detector score (side views of a close face score low). */
    largeFacePx: number;
    minLargeNameScore: number;
    /** A face must be at least this good to become a reference photo someone's future name rests on. Stricter. */
    minTeachScore: number;
    minTeachPx: number;
    /** An unnamed visit alerts as an unknown person only if its faces all scored under this against everyone enrolled. */
    strangerBelow: number;
    /** A visit ends after this long without a person detection. */
    idleEndMs: number;
    /** At most one picture of a visit is looked at every this often, and at most this many per visit. */
    frameIntervalMs: number;
    maxFramesPerVisit: number;
    /** Visits (with their face rows) are deleted after this many days; face crops after `cropDays`. References are never deleted automatically. */
    visitDays: number;
    cropDays: number;
}

export const DEFAULT_SETTINGS: PeopleSettings = {
    threshold: DEFAULT_MATCH.threshold,
    margin: DEFAULT_MATCH.margin,
    topK: DEFAULT_MATCH.topK,
    nightNaming: false,
    nightThreshold: 0.3,
    nightMargin: 0.1,
    minNameScore: 0.55,
    minNamePx: 40,
    largeFacePx: 100,
    minLargeNameScore: 0.5,
    minTeachScore: 0.6,
    minTeachPx: 56,
    strangerBelow: 0.2,
    idleEndMs: 30_000,
    frameIntervalMs: 1_500,
    maxFramesPerVisit: 8,
    visitDays: 90,
    cropDays: 30,
};

export interface CameraRow {
    key: string;
    name: string;
    enabled: boolean;
    alert: AlertChoice;
    recorder: string;
    recorderId: string;
}

export interface PersonRow {
    id: string;
    name: string;
    createdAt: number;
    photos: number;
    lastSeenAt: number | null;
}

export interface ReferenceInput {
    personId: string;
    embedding: Float32Array;
    model: string;
    crop: Uint8Array | null;
    cameraKey: string | null;
    takenAt: number;
    confirmed: boolean;
    detScore: number;
    facePx: number;
    source: 'seed' | 'teach';
    visitId?: string | null;
    faceId?: string | null;
}

export interface ReferenceRow {
    id: string;
    personId: string;
    model: string;
    cameraKey: string | null;
    takenAt: number;
    confirmed: boolean;
    detScore: number;
    facePx: number;
    source: string;
    visitId: string | null;
    faceId: string | null;
    createdAt: number;
}

export type FaceStatus = 'named' | 'ambiguous' | 'no_match' | 'night' | 'low_quality' | 'not_face';

export interface FaceInput {
    visitId: string;
    at: number;
    embedding: Float32Array;
    model: string;
    crop: Uint8Array | null;
    detScore: number;
    facePx: number;
    night: boolean;
}

export interface FaceRow {
    id: string;
    visitId: string;
    at: number;
    model: string;
    detScore: number;
    facePx: number;
    night: boolean;
    status: FaceStatus | null;
    personId: string | null;
    score: number | null;
    second: number | null;
    hasCrop: boolean;
    referenceId: string | null;
}

export interface VisitRow {
    id: string;
    cameraKey: string;
    recorderCameraId: string;
    startedAt: number;
    lastSeenAt: number;
    endedAt: number | null;
    settled: boolean;
    personId: string | null;
    /** Who set the name: the matcher, or the person who looked at it. */
    source: 'auto' | 'user' | null;
    reason: UnnamedReason | null;
    confidence: number | null;
    frames: number;
    faces: number;
    bestFaceId: string | null;
    hasPhoto: boolean;
    clipState: 'pending' | 'ready' | 'none';
    clipPath: string | null;
    notify: boolean;
    reviewed: boolean;
    trackId: string | null;
}

export interface VisitPatch {
    lastSeenAt?: number;
    endedAt?: number | null;
    settled?: boolean;
    personId?: string | null;
    source?: 'auto' | 'user' | null;
    reason?: UnnamedReason | null;
    confidence?: number | null;
    frames?: number;
    faces?: number;
    bestFaceId?: string | null;
    clipState?: VisitRow['clipState'];
    clipPath?: string | null;
    notify?: boolean;
    reviewed?: boolean;
}

export interface VisitFilter {
    camera?: string;
    /** `known`, `unknown`, or a person id. */
    who?: string;
    before?: number;
    limit?: number;
    unreviewed?: boolean;
}

export interface CorrectionRow {
    id: string;
    visitId: string;
    faceId: string | null;
    at: number;
    action: string;
    personId: string | null;
    referenceId: string | null;
    note: string | null;
}

interface RawRow {
    [column: string]: number | string | Uint8Array | null | bigint;
}

const newId = (): string => randomBytes(8).toString('hex');

function blobOf(vector: Float32Array): Uint8Array {
    return new Uint8Array(vector.buffer.slice(vector.byteOffset, vector.byteOffset + vector.byteLength));
}

function vectorOf(blob: Uint8Array): Float32Array {
    const copy = new Uint8Array(blob.byteLength);
    copy.set(blob);
    return new Float32Array(copy.buffer);
}

/** `Front Door Camera` -> `front_door`. */
export function cameraKeyFor(name: string): string {
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/_camera$/, '');
    return slug || 'camera';
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS cameras (
    key TEXT PRIMARY KEY, name TEXT NOT NULL, enabled INTEGER NOT NULL, alert TEXT NOT NULL DEFAULT 'off'
);
CREATE TABLE IF NOT EXISTS camera_map (
    recorder TEXT NOT NULL, recorder_id TEXT NOT NULL, camera_key TEXT NOT NULL REFERENCES cameras(key) ON DELETE CASCADE,
    PRIMARY KEY (recorder, recorder_id)
);
CREATE TABLE IF NOT EXISTS people (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS reference_photos (
    id TEXT PRIMARY KEY,
    person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    embedding BLOB NOT NULL, model TEXT NOT NULL, crop BLOB,
    camera_key TEXT, taken_at INTEGER NOT NULL, confirmed INTEGER NOT NULL,
    det_score REAL NOT NULL, face_px REAL NOT NULL, source TEXT NOT NULL,
    visit_id TEXT, face_id TEXT, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS reference_photos_person ON reference_photos(person_id);
CREATE TABLE IF NOT EXISTS person_visits (
    id TEXT PRIMARY KEY,
    camera_key TEXT NOT NULL, recorder_camera_id TEXT NOT NULL,
    started_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL, ended_at INTEGER,
    settled INTEGER NOT NULL DEFAULT 0,
    person_id TEXT REFERENCES people(id) ON DELETE SET NULL,
    source TEXT, reason TEXT, confidence REAL,
    frames INTEGER NOT NULL DEFAULT 0, faces INTEGER NOT NULL DEFAULT 0,
    best_face_id TEXT, photo BLOB,
    clip_state TEXT NOT NULL DEFAULT 'pending', clip_path TEXT,
    notify INTEGER NOT NULL DEFAULT 0, reviewed INTEGER NOT NULL DEFAULT 0, track_id TEXT
);
CREATE INDEX IF NOT EXISTS person_visits_started ON person_visits(started_at DESC);
CREATE INDEX IF NOT EXISTS person_visits_camera ON person_visits(camera_key, started_at DESC);
CREATE TABLE IF NOT EXISTS visit_faces (
    id TEXT PRIMARY KEY,
    visit_id TEXT NOT NULL REFERENCES person_visits(id) ON DELETE CASCADE,
    at INTEGER NOT NULL, embedding BLOB NOT NULL, model TEXT NOT NULL, crop BLOB,
    det_score REAL NOT NULL, face_px REAL NOT NULL, night INTEGER NOT NULL,
    status TEXT, person_id TEXT, score REAL, second REAL, reference_id TEXT
);
CREATE INDEX IF NOT EXISTS visit_faces_visit ON visit_faces(visit_id);
CREATE TABLE IF NOT EXISTS person_corrections (
    id TEXT PRIMARY KEY, visit_id TEXT NOT NULL, face_id TEXT, at INTEGER NOT NULL,
    action TEXT NOT NULL, person_id TEXT, reference_id TEXT, note TEXT
);
`;

const VISIT_COLUMNS = `id, camera_key, recorder_camera_id, started_at, last_seen_at, ended_at, settled, person_id, source, reason, confidence,
    frames, faces, best_face_id, photo IS NOT NULL AS has_photo, clip_state, clip_path, notify, reviewed, track_id`;

export class PeopleStore {
    readonly db: DatabaseSync;
    private readonly statements = new Map<string, StatementSync>();

    constructor(path: string) {
        this.db = new DatabaseSync(path);
        this.db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA synchronous=NORMAL;');
        this.db.exec(SCHEMA);
        this.db.prepare("INSERT OR IGNORE INTO meta(key, value) VALUES ('schema', ?)").run(String(SCHEMA_VERSION));
    }

    close(): void {
        this.statements.clear();
        this.db.close();
    }

    private sql(text: string): StatementSync {
        let statement = this.statements.get(text);
        if (!statement) {
            statement = this.db.prepare(text);
            this.statements.set(text, statement);
        }
        return statement;
    }

    private all(text: string, ...params: (string | number | Uint8Array | null)[]): RawRow[] {
        return this.sql(text).all(...params) as unknown as RawRow[];
    }

    private get(text: string, ...params: (string | number | Uint8Array | null)[]): RawRow | undefined {
        return this.sql(text).get(...params) as unknown as RawRow | undefined;
    }

    private run(text: string, ...params: (string | number | Uint8Array | null)[]): void {
        this.sql(text).run(...params);
    }

    transaction<T>(work: () => T): T {
        this.db.exec('BEGIN');
        try {
            const result = work();
            this.db.exec('COMMIT');
            return result;
        } catch (error) {
            this.db.exec('ROLLBACK');
            throw error;
        }
    }

    // ---- settings -----------------------------------------------------------------------------------------------------------------------

    getSettings(): PeopleSettings {
        const row = this.get("SELECT value FROM meta WHERE key = 'settings'");
        const stored = row ? (JSON.parse(String(row.value)) as Partial<PeopleSettings>) : {};
        return { ...DEFAULT_SETTINGS, ...stored };
    }

    setSettings(patch: Partial<PeopleSettings>): PeopleSettings {
        const merged = { ...this.getSettings(), ...patch };
        this.run("INSERT INTO meta(key, value) VALUES ('settings', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", JSON.stringify(merged));
        return merged;
    }

    // ---- cameras ------------------------------------------------------------------------------------------------------------------------

    private cameraFrom(row: RawRow): CameraRow {
        return {
            key: String(row.key), name: String(row.name), enabled: Boolean(row.enabled), alert: String(row.alert) as AlertChoice,
            recorder: String(row.recorder ?? ''), recorderId: String(row.recorder_id ?? ''),
        };
    }

    /** Registers (or refreshes the name of) a recorder's camera; returns it with our own key. */
    upsertCamera(recorder: string, recorderId: string, name: string): CameraRow {
        const mapped = this.get('SELECT camera_key FROM camera_map WHERE recorder = ? AND recorder_id = ?', recorder, recorderId);
        if (mapped) {
            this.run('UPDATE cameras SET name = ? WHERE key = ?', name, String(mapped.camera_key));
            return this.getCamera(String(mapped.camera_key))!;
        }
        const base = cameraKeyFor(name);
        let key = base;
        for (let n = 2; this.get('SELECT 1 FROM cameras WHERE key = ?', key); n++) key = `${base}_${n}`;
        this.run('INSERT INTO cameras(key, name, enabled, alert) VALUES (?, ?, ?, ?)', key, name, DEFAULT_ENABLED_CAMERAS.includes(key) ? 1 : 0, 'off');
        this.run('INSERT INTO camera_map(recorder, recorder_id, camera_key) VALUES (?, ?, ?)', recorder, recorderId, key);
        return this.getCamera(key)!;
    }

    /** Points a recorder's camera at an existing key (used when moving to another recorder, so history stays with the camera). */
    mapCamera(recorder: string, recorderId: string, cameraKey: string): void {
        if (!this.getCamera(cameraKey)) throw new Error(`no camera ${cameraKey}`);
        this.run('INSERT INTO camera_map(recorder, recorder_id, camera_key) VALUES (?, ?, ?) ON CONFLICT(recorder, recorder_id) DO UPDATE SET camera_key = excluded.camera_key', recorder, recorderId, cameraKey);
    }

    private static readonly CAMERA_SQL = `SELECT c.key, c.name, c.enabled, c.alert, m.recorder, m.recorder_id FROM cameras c
        LEFT JOIN camera_map m ON m.camera_key = c.key`;

    getCamera(key: string): CameraRow | null {
        const row = this.get(`${PeopleStore.CAMERA_SQL} WHERE c.key = ? ORDER BY m.recorder LIMIT 1`, key);
        return row ? this.cameraFrom(row) : null;
    }

    cameraForRecorder(recorder: string, recorderId: string): CameraRow | null {
        const row = this.get(`${PeopleStore.CAMERA_SQL} WHERE m.recorder = ? AND m.recorder_id = ?`, recorder, recorderId);
        return row ? this.cameraFrom(row) : null;
    }

    listCameras(): CameraRow[] {
        return this.all(`${PeopleStore.CAMERA_SQL} ORDER BY c.name`).map(row => this.cameraFrom(row));
    }

    updateCamera(key: string, patch: { enabled?: boolean; alert?: AlertChoice }): CameraRow | null {
        if (!this.getCamera(key)) return null;
        if (patch.enabled !== undefined) this.run('UPDATE cameras SET enabled = ? WHERE key = ?', patch.enabled ? 1 : 0, key);
        if (patch.alert !== undefined) this.run('UPDATE cameras SET alert = ? WHERE key = ?', patch.alert, key);
        return this.getCamera(key);
    }

    // ---- people -------------------------------------------------------------------------------------------------------------------------

    private personFrom(row: RawRow): PersonRow {
        return {
            id: String(row.id), name: String(row.name), createdAt: Number(row.created_at), photos: Number(row.photos ?? 0),
            lastSeenAt: row.last_seen === null || row.last_seen === undefined ? null : Number(row.last_seen),
        };
    }

    private static readonly PERSON_SQL = `SELECT p.id, p.name, p.created_at,
        (SELECT COUNT(*) FROM reference_photos r WHERE r.person_id = p.id) AS photos,
        (SELECT MAX(v.started_at) FROM person_visits v WHERE v.person_id = p.id) AS last_seen FROM people p`;

    createPerson(name: string, now = Date.now()): PersonRow {
        const id = newId();
        this.run('INSERT INTO people(id, name, created_at) VALUES (?, ?, ?)', id, name, now);
        return this.getPerson(id)!;
    }

    getPerson(id: string): PersonRow | null {
        const row = this.get(`${PeopleStore.PERSON_SQL} WHERE p.id = ?`, id);
        return row ? this.personFrom(row) : null;
    }

    personByName(name: string): PersonRow | null {
        const row = this.get(`${PeopleStore.PERSON_SQL} WHERE p.name = ? COLLATE NOCASE`, name);
        return row ? this.personFrom(row) : null;
    }

    listPeople(): PersonRow[] {
        return this.all(`${PeopleStore.PERSON_SQL} ORDER BY p.name COLLATE NOCASE`).map(row => this.personFrom(row));
    }

    renamePerson(id: string, name: string): PersonRow | null {
        this.run('UPDATE people SET name = ? WHERE id = ?', name, id);
        return this.getPerson(id);
    }

    /** Deletes a person and their reference photos. Their visits stay, now unnamed. Returns the ids of the visits that lost their name. */
    deletePerson(id: string): string[] {
        return this.transaction(() => {
            const visits = this.all('SELECT id FROM person_visits WHERE person_id = ?', id).map(row => String(row.id));
            this.run("UPDATE person_visits SET person_id = NULL, source = NULL, reason = 'no_match', confidence = NULL, notify = 0 WHERE person_id = ?", id);
            this.run("UPDATE visit_faces SET person_id = NULL, status = 'no_match' WHERE person_id = ?", id);
            this.run('DELETE FROM people WHERE id = ?', id);
            return visits;
        });
    }

    /** Moves everything of `from` to `into` and removes `from`. Returns the visits that changed. */
    mergePeople(from: string, into: string): string[] {
        if (from === into) throw new Error('cannot merge a person into themselves');
        return this.transaction(() => {
            const visits = this.all('SELECT id FROM person_visits WHERE person_id = ?', from).map(row => String(row.id));
            this.run('UPDATE reference_photos SET person_id = ? WHERE person_id = ?', into, from);
            this.run('UPDATE person_visits SET person_id = ? WHERE person_id = ?', into, from);
            this.run('UPDATE visit_faces SET person_id = ? WHERE person_id = ?', into, from);
            this.run('UPDATE person_corrections SET person_id = ? WHERE person_id = ?', into, from);
            this.run('DELETE FROM people WHERE id = ?', from);
            return visits;
        });
    }

    // ---- reference photos ---------------------------------------------------------------------------------------------------------------

    private referenceFrom(row: RawRow): ReferenceRow {
        return {
            id: String(row.id), personId: String(row.person_id), model: String(row.model),
            cameraKey: row.camera_key === null ? null : String(row.camera_key), takenAt: Number(row.taken_at), confirmed: Boolean(row.confirmed),
            detScore: Number(row.det_score), facePx: Number(row.face_px), source: String(row.source),
            visitId: row.visit_id === null ? null : String(row.visit_id), faceId: row.face_id === null ? null : String(row.face_id),
            createdAt: Number(row.created_at),
        };
    }

    private static readonly REFERENCE_COLUMNS = `id, person_id, model, camera_key, taken_at, confirmed, det_score, face_px, source, visit_id,
        face_id, created_at`;

    addReference(input: ReferenceInput, now = Date.now()): ReferenceRow {
        const id = newId();
        this.run(
            `INSERT INTO reference_photos(id, person_id, embedding, model, crop, camera_key, taken_at, confirmed, det_score, face_px, source,
                visit_id, face_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            id, input.personId, blobOf(input.embedding), input.model, input.crop, input.cameraKey, input.takenAt, input.confirmed ? 1 : 0,
            input.detScore, input.facePx, input.source, input.visitId ?? null, input.faceId ?? null, now,
        );
        if (input.faceId) this.run('UPDATE visit_faces SET reference_id = ? WHERE id = ?', id, input.faceId);
        return this.getReference(id)!;
    }

    getReference(id: string): ReferenceRow | null {
        const row = this.get(`SELECT ${PeopleStore.REFERENCE_COLUMNS} FROM reference_photos WHERE id = ?`, id);
        return row ? this.referenceFrom(row) : null;
    }

    listReferences(personId: string): ReferenceRow[] {
        return this.all(`SELECT ${PeopleStore.REFERENCE_COLUMNS} FROM reference_photos WHERE person_id = ? ORDER BY taken_at DESC`, personId)
            .map(row => this.referenceFrom(row));
    }

    referenceCrop(id: string): Uint8Array | null {
        const row = this.get('SELECT crop FROM reference_photos WHERE id = ?', id);
        return row && row.crop ? (row.crop as Uint8Array) : null;
    }

    deleteReference(id: string): boolean {
        this.run('UPDATE visit_faces SET reference_id = NULL WHERE reference_id = ?', id);
        const had = this.getReference(id) !== null;
        this.run('DELETE FROM reference_photos WHERE id = ?', id);
        return had;
    }

    /** Every enrolled person's vectors for one embedding model (vectors of another model cannot be compared and are left out). */
    referenceVectors(model: string): PersonVectors[] {
        const byPerson = new Map<string, Float32Array[]>();
        for (const row of this.all('SELECT person_id, embedding FROM reference_photos WHERE model = ?', model)) {
            const list = byPerson.get(String(row.person_id)) ?? [];
            list.push(vectorOf(row.embedding as Uint8Array));
            byPerson.set(String(row.person_id), list);
        }
        return [...byPerson.entries()].map(([personId, vectors]) => ({ personId, vectors }));
    }

    /** A reference made from this face, if any. */
    referenceOfFace(faceId: string): ReferenceRow | null {
        const row = this.get(`SELECT ${PeopleStore.REFERENCE_COLUMNS} FROM reference_photos WHERE face_id = ?`, faceId);
        return row ? this.referenceFrom(row) : null;
    }

    // ---- visits -------------------------------------------------------------------------------------------------------------------------

    private visitFrom(row: RawRow): VisitRow {
        return {
            id: String(row.id), cameraKey: String(row.camera_key), recorderCameraId: String(row.recorder_camera_id),
            startedAt: Number(row.started_at), lastSeenAt: Number(row.last_seen_at), endedAt: row.ended_at === null ? null : Number(row.ended_at),
            settled: Boolean(row.settled), personId: row.person_id === null ? null : String(row.person_id),
            source: row.source === null ? null : (String(row.source) as VisitRow['source']),
            reason: row.reason === null ? null : (String(row.reason) as UnnamedReason), confidence: row.confidence === null ? null : Number(row.confidence),
            frames: Number(row.frames), faces: Number(row.faces), bestFaceId: row.best_face_id === null ? null : String(row.best_face_id),
            hasPhoto: Boolean(row.has_photo), clipState: String(row.clip_state) as VisitRow['clipState'],
            clipPath: row.clip_path === null ? null : String(row.clip_path), notify: Boolean(row.notify), reviewed: Boolean(row.reviewed),
            trackId: row.track_id === null ? null : String(row.track_id),
        };
    }

    createVisit(input: { cameraKey: string; recorderCameraId: string; at: number; trackId?: string | null }): VisitRow {
        const id = newId();
        this.run(
            'INSERT INTO person_visits(id, camera_key, recorder_camera_id, started_at, last_seen_at, track_id) VALUES (?, ?, ?, ?, ?, ?)',
            id, input.cameraKey, input.recorderCameraId, input.at, input.at, input.trackId ?? null,
        );
        return this.getVisit(id)!;
    }

    getVisit(id: string): VisitRow | null {
        const row = this.get(`SELECT ${VISIT_COLUMNS} FROM person_visits WHERE id = ?`, id);
        return row ? this.visitFrom(row) : null;
    }

    listVisits(filter: VisitFilter = {}): VisitRow[] {
        const where: string[] = [];
        const params: (string | number)[] = [];
        if (filter.camera) { where.push('camera_key = ?'); params.push(filter.camera); }
        if (filter.who === 'known') where.push('person_id IS NOT NULL');
        else if (filter.who === 'unknown') where.push('person_id IS NULL');
        else if (filter.who) { where.push('person_id = ?'); params.push(filter.who); }
        if (filter.before) { where.push('started_at < ?'); params.push(filter.before); }
        if (filter.unreviewed) where.push('reviewed = 0');
        const limit = Math.min(Math.max(filter.limit ?? 50, 1), 200);
        const sql = `SELECT ${VISIT_COLUMNS} FROM person_visits ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY started_at DESC LIMIT ${limit}`;
        return this.all(sql, ...params).map(row => this.visitFrom(row));
    }

    /** Visits with no name that are recent enough to be worth looking at again after someone teaches the system. */
    unnamedSince(since: number): VisitRow[] {
        return this.all(
            `SELECT ${VISIT_COLUMNS} FROM person_visits WHERE person_id IS NULL AND reviewed = 0 AND started_at >= ? ORDER BY started_at DESC`,
            since,
        ).map(row => this.visitFrom(row));
    }

    openVisits(): VisitRow[] {
        return this.all(`SELECT ${VISIT_COLUMNS} FROM person_visits WHERE ended_at IS NULL`).map(row => this.visitFrom(row));
    }

    /** Visits whose clip is not found yet, newest first. */
    pendingClips(since: number): VisitRow[] {
        return this.all(
            `SELECT ${VISIT_COLUMNS} FROM person_visits WHERE clip_state = 'pending' AND ended_at IS NOT NULL AND started_at >= ? ORDER BY started_at DESC`,
            since,
        ).map(row => this.visitFrom(row));
    }

    updateVisit(id: string, patch: VisitPatch): VisitRow | null {
        const columns: Record<string, string> = {
            lastSeenAt: 'last_seen_at', endedAt: 'ended_at', settled: 'settled', personId: 'person_id', source: 'source', reason: 'reason',
            confidence: 'confidence', frames: 'frames', faces: 'faces', bestFaceId: 'best_face_id', clipState: 'clip_state', clipPath: 'clip_path',
            notify: 'notify', reviewed: 'reviewed',
        };
        const sets: string[] = [];
        const params: (string | number | null)[] = [];
        for (const [name, value] of Object.entries(patch)) {
            if (value === undefined) continue;
            sets.push(`${columns[name]} = ?`);
            params.push(typeof value === 'boolean' ? (value ? 1 : 0) : value);
        }
        if (sets.length) this.sql(`UPDATE person_visits SET ${sets.join(', ')} WHERE id = ?`).run(...params, id);
        return this.getVisit(id);
    }

    setVisitPhoto(id: string, photo: Uint8Array): void {
        this.run('UPDATE person_visits SET photo = ? WHERE id = ?', photo, id);
    }

    visitPhoto(id: string): Uint8Array | null {
        const row = this.get('SELECT photo FROM person_visits WHERE id = ?', id);
        return row && row.photo ? (row.photo as Uint8Array) : null;
    }

    /** The photo of the newest visit on a camera (for a "latest picture" entity). */
    latestPhotoVisit(cameraKey: string): string | null {
        const row = this.get('SELECT id FROM person_visits WHERE camera_key = ? AND photo IS NOT NULL ORDER BY started_at DESC LIMIT 1', cameraKey);
        return row ? String(row.id) : null;
    }

    deleteVisit(id: string): boolean {
        const had = this.getVisit(id) !== null;
        this.run('UPDATE reference_photos SET visit_id = NULL, face_id = NULL WHERE visit_id = ?', id);
        this.run('DELETE FROM person_corrections WHERE visit_id = ?', id);
        this.run('DELETE FROM person_visits WHERE id = ?', id);
        return had;
    }

    // ---- faces of a visit ---------------------------------------------------------------------------------------------------------------

    private faceFrom(row: RawRow): FaceRow {
        return {
            id: String(row.id), visitId: String(row.visit_id), at: Number(row.at), model: String(row.model), detScore: Number(row.det_score),
            facePx: Number(row.face_px), night: Boolean(row.night), status: row.status === null ? null : (String(row.status) as FaceStatus),
            personId: row.person_id === null ? null : String(row.person_id), score: row.score === null ? null : Number(row.score),
            second: row.second === null ? null : Number(row.second), hasCrop: Boolean(row.has_crop),
            referenceId: row.reference_id === null ? null : String(row.reference_id),
        };
    }

    private static readonly FACE_COLUMNS = `id, visit_id, at, model, det_score, face_px, night, status, person_id, score, second,
        crop IS NOT NULL AS has_crop, reference_id`;

    addFace(input: FaceInput): FaceRow {
        const id = newId();
        this.run(
            'INSERT INTO visit_faces(id, visit_id, at, embedding, model, crop, det_score, face_px, night) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
            id, input.visitId, input.at, blobOf(input.embedding), input.model, input.crop, input.detScore, input.facePx, input.night ? 1 : 0,
        );
        return this.getFace(id)!;
    }

    getFace(id: string): FaceRow | null {
        const row = this.get(`SELECT ${PeopleStore.FACE_COLUMNS} FROM visit_faces WHERE id = ?`, id);
        return row ? this.faceFrom(row) : null;
    }

    listFaces(visitId: string): FaceRow[] {
        return this.all(`SELECT ${PeopleStore.FACE_COLUMNS} FROM visit_faces WHERE visit_id = ? ORDER BY at`, visitId).map(row => this.faceFrom(row));
    }

    faceEmbedding(id: string): { embedding: Float32Array; model: string } | null {
        const row = this.get('SELECT embedding, model FROM visit_faces WHERE id = ?', id);
        return row ? { embedding: vectorOf(row.embedding as Uint8Array), model: String(row.model) } : null;
    }

    faceCrop(id: string): Uint8Array | null {
        const row = this.get('SELECT crop FROM visit_faces WHERE id = ?', id);
        return row && row.crop ? (row.crop as Uint8Array) : null;
    }

    setFaceVerdict(id: string, verdict: { status: FaceStatus; personId: string | null; score: number | null; second: number | null }): void {
        this.run('UPDATE visit_faces SET status = ?, person_id = ?, score = ?, second = ? WHERE id = ?', verdict.status, verdict.personId, verdict.score, verdict.second, id);
    }

    // ---- corrections --------------------------------------------------------------------------------------------------------------------

    addCorrection(input: { visitId: string; faceId?: string | null; action: string; personId?: string | null; referenceId?: string | null; note?: string | null }, now = Date.now()): CorrectionRow {
        const id = newId();
        this.run(
            'INSERT INTO person_corrections(id, visit_id, face_id, at, action, person_id, reference_id, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
            id, input.visitId, input.faceId ?? null, now, input.action, input.personId ?? null, input.referenceId ?? null, input.note ?? null,
        );
        return {
            id, visitId: input.visitId, faceId: input.faceId ?? null, at: now, action: input.action, personId: input.personId ?? null,
            referenceId: input.referenceId ?? null, note: input.note ?? null,
        };
    }

    listCorrections(visitId: string): CorrectionRow[] {
        return this.all('SELECT id, visit_id, face_id, at, action, person_id, reference_id, note FROM person_corrections WHERE visit_id = ? ORDER BY at', visitId).map(row => ({
            id: String(row.id), visitId: String(row.visit_id), faceId: row.face_id === null ? null : String(row.face_id), at: Number(row.at),
            action: String(row.action), personId: row.person_id === null ? null : String(row.person_id),
            referenceId: row.reference_id === null ? null : String(row.reference_id), note: row.note === null ? null : String(row.note),
        }));
    }

    // ---- retention ----------------------------------------------------------------------------------------------------------------------

    /** Drops visits older than `visitDays` and face crops older than `cropDays`. Reference photos are never touched. Returns the removed visits. */
    purge(now: number, visitDays: number, cropDays: number): VisitRow[] {
        const visitCut = now - visitDays * 86_400_000;
        const cropCut = now - cropDays * 86_400_000;
        const old = this.all(`SELECT ${VISIT_COLUMNS} FROM person_visits WHERE started_at < ? AND ended_at IS NOT NULL`, visitCut).map(row => this.visitFrom(row));
        this.transaction(() => {
            for (const visit of old) this.deleteVisit(visit.id);
            this.run('UPDATE visit_faces SET crop = NULL WHERE at < ? AND crop IS NOT NULL AND reference_id IS NULL', cropCut);
        });
        return old;
    }
}
