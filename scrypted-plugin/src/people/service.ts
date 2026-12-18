// People, end to end: detections in, named visits out. Knows nothing about Scrypted (or any recorder): it talks to `RecorderAdapter`.
//
// A "person visit" starts at the first person detection on a watched camera and ends after `idleEndMs` without one. While it lasts, a few
// pictures are looked at (never more than one per `frameIntervalMs`, never more than `maxFramesPerVisit`). In each: find a face with SCRFD
// in the head part of the person's box, straighten it, embed it with ArcFace, compare it with the enrolled people (match.ts).
// The visit gets one name by vote over its faces.

import { EMBEDDING_MODEL } from './faces';
import type { DetectedFace } from './faces';
import { colourSpread, cropImage, resizeBilinear } from './image';
import type { PixelBox, RawImage } from './image';
import { decideFace, decideVisit, sawStranger, scorePeople } from './match';
import type { FrameVerdict, PersonVectors } from './match';
import { PeopleStore } from './store';
import type { AlertChoice, CameraRow, FaceRow, FaceStatus, PeopleSettings, PersonRow, ReferenceRow, VisitPatch, VisitRow } from './store';
import type { FaceEngineLike, ImageCodec, PeopleEmit, RecorderAdapter, RecorderDetection, UnnamedReason } from './types';

/** The detector class People reacts to. */
export const PERSON_CLASS = 'person';
/** A detection below this is not taken for a person. */
export const MIN_PERSON_SCORE = 0.4;
/** The head region: this much of the top of the person's box, widened by `HEAD_WIDEN` on each side. */
export const HEAD_FRACTION = 0.6;
export const HEAD_WIDEN = 0.15;
/** A head region smaller than this (pixels, either side) is too small to hold a usable face. */
export const MIN_HEAD_PX = 48;
export const MAX_FACES_PER_FRAME = 2;
/** Pictures waiting to be looked at: beyond this, new ones are dropped (the visit simply has fewer pictures). */
export const MAX_BACKLOG = 12;
/** Mean colour spread (max-min of R,G,B, averaged) below which a face is a night-vision (greyscale) one. */
export const NIGHT_SPREAD = 4;
export const FACE_CROP_MAX = 224;
export const PHOTO_MAX = 320;
export const JPEG_QUALITY = 82;
/** Unnamed visits this recent are looked at again after teaching. */
export const RECHECK_DAYS = 14;
/** A visit's clip is looked for this long after it ends, then given up on. */
export const CLIP_WAIT_MS = 3 * 3_600_000;
// What a recorder adds around a visit (a few seconds before and after) is the adapter's business: it is given the visit's own start and end.
const ENGINE_RETRY_MS = 10 * 60_000;

export type EngineState = { state: 'idle' } | { state: 'loading' } | { state: 'ready' } | { state: 'error'; message: string; at: number };

export interface PeopleServiceOptions {
    store: PeopleStore;
    adapter: RecorderAdapter;
    codec: ImageCodec;
    /** Builds the face engine (downloading the models first when needed). Called again, at most every ten minutes, after a failure. */
    engine: () => Promise<FaceEngineLike>;
    emit: PeopleEmit;
    now?: () => number;
    log?: (message: string) => void;
}

interface OpenVisit {
    id: string;
    cameraKey: string;
    recorderCameraId: string;
    lastDetectionAt: number;
    lastSampleAt: number;
    /** Pictures taken or waiting. */
    planned: number;
    bestQuality: number;
    announced: boolean;
}

/** One visit, as the API and the event stream show it. Media are plugin paths; Home Assistant signs them. */
export interface VisitView {
    id: string;
    camera: string;
    cameraName: string;
    startedAt: number;
    lastSeenAt: number;
    endedAt: number | null;
    settled: boolean;
    personId: string | null;
    personName: string | null;
    known: boolean;
    source: 'auto' | 'user' | null;
    reason: UnnamedReason | null;
    confidence: number | null;
    frames: number;
    faces: number;
    bestFaceId: string | null;
    photo: string | null;
    clip: string | null;
    clipState: 'pending' | 'ready' | 'none';
    notify: boolean;
    reviewed: boolean;
}

export type TeachAction =
    | { kind: 'person'; personId?: string; name?: string; faceId?: string }
    | { kind: 'not_face'; faceId?: string }
    | { kind: 'unknown' };

export type ReferenceRefusal = 'no_face' | 'night' | 'low_score' | 'too_small' | 'other_model';

export interface TeachResult {
    visit: VisitView;
    person: PersonRow | null;
    reference: ReferenceRow | null;
    /** Why the face was NOT kept as a reference photo (the visit was still named). */
    refused: ReferenceRefusal | null;
    message: string;
}

/** The part of the person's box where a face can be: the top, a little wider than the person. */
export function headRegion(box: { x: number; y: number; w: number; h: number }, width: number, height: number): PixelBox {
    const w = box.w * width;
    return { x: box.x * width - w * HEAD_WIDEN, y: box.y * height, w: w * (1 + 2 * HEAD_WIDEN), h: box.h * height * HEAD_FRACTION };
}

/** The face with a generous border, for the small picture kept with it. */
export function faceCropBox(face: DetectedFace): PixelBox {
    const w = face.box[2] - face.box[0];
    const h = face.box[3] - face.box[1];
    return { x: face.box[0] - w * 0.5, y: face.box[1] - h * 0.5, w: w * 2, h: h * 2 };
}

function fitWithin(image: RawImage, longest: number): RawImage {
    const biggest = Math.max(image.width, image.height);
    if (biggest <= longest) return image;
    const scale = longest / biggest;
    return resizeBilinear(image, Math.max(1, Math.round(image.width * scale)), Math.max(1, Math.round(image.height * scale)));
}

export class PeopleService {
    private readonly store: PeopleStore;
    private readonly adapter: RecorderAdapter;
    private readonly codec: ImageCodec;
    private readonly makeEngine: () => Promise<FaceEngineLike>;
    private readonly emit: PeopleEmit;
    private readonly clock: () => number;
    private readonly log: (message: string) => void;
    private readonly open = new Map<string, OpenVisit>();
    private chain: Promise<unknown> = Promise.resolve();
    private backlog = 0;
    private engine: FaceEngineLike | null = null;
    private engineLoading: Promise<FaceEngineLike | null> | null = null;
    private engineState: EngineState = { state: 'idle' };
    private lastClipPoll = 0;
    private camerasSyncedAt = 0;
    private timer: NodeJS.Timeout | undefined;

    constructor(options: PeopleServiceOptions) {
        this.store = options.store;
        this.adapter = options.adapter;
        this.codec = options.codec;
        this.makeEngine = options.engine;
        this.emit = options.emit;
        this.clock = options.now ?? Date.now;
        this.log = options.log ?? (() => {});
    }

    // ---- lifecycle ----------------------------------------------------------------------------------------------------------------------

    async start(): Promise<void> {
        await this.syncCameras();
        // A visit still open from before a restart cannot continue (its pictures are gone): close it where it stood.
        for (const visit of this.store.openVisits()) {
            this.store.updateVisit(visit.id, { endedAt: visit.lastSeenAt });
            this.evaluate(visit.id, true);
        }
        this.timer = setInterval(() => this.tick(this.clock()), 5_000);
        this.timer.unref?.();
    }

    stop(): void {
        clearInterval(this.timer);
        this.timer = undefined;
    }

    /** Waits for everything queued so far (tests, and a clean shutdown). */
    async idle(): Promise<void> {
        await this.chain;
    }

    async release(): Promise<void> {
        this.stop();
        await this.idle().catch(() => {});
        await this.engine?.release?.();
        this.engine = null;
    }

    engineStatus(): EngineState {
        return this.engineState;
    }

    async syncCameras(): Promise<CameraRow[]> {
        const before = new Set(this.store.listCameras().map(camera => camera.key));
        const cameras = await this.adapter.listCameras();
        for (const camera of cameras) this.store.upsertCamera(this.adapter.name, camera.recorderId, camera.name);
        this.camerasSyncedAt = this.clock();
        const after = this.store.listCameras();
        // Home Assistant makes People entities per camera; a camera it has not heard of yet must reach it.
        if (after.some(camera => !before.has(camera.key))) this.emit('people_changed', {});
        return after;
    }

    // ---- detections in ------------------------------------------------------------------------------------------------------------------

    onDetection(detection: RecorderDetection): void {
        if (detection.className !== PERSON_CLASS || detection.score < MIN_PERSON_SCORE) return;
        const camera = this.store.cameraForRecorder(this.adapter.name, detection.recorderCameraId);
        if (!camera) {
            // A camera added to the recorder since the last look: learn about it (at most once a minute) and ignore this detection.
            if (this.clock() - this.camerasSyncedAt > 60_000) void this.syncCameras().catch(error => this.log(`People: camera list failed: ${error}`));
            return;
        }
        if (!camera.enabled) return;
        const settings = this.store.getSettings();
        let open = this.open.get(camera.key);
        if (open && detection.at - open.lastDetectionAt > settings.idleEndMs) {
            this.endVisit(open);
            open = undefined;
        }
        if (!open) {
            const visit = this.store.createVisit({ cameraKey: camera.key, recorderCameraId: detection.recorderCameraId, at: detection.at, trackId: detection.trackId });
            open = {
                id: visit.id, cameraKey: camera.key, recorderCameraId: detection.recorderCameraId, lastDetectionAt: detection.at,
                lastSampleAt: -Infinity, planned: 0, bestQuality: -1, announced: false,
            };
            this.open.set(camera.key, open);
        }
        open.lastDetectionAt = Math.max(open.lastDetectionAt, detection.at);
        this.store.updateVisit(open.id, { lastSeenAt: open.lastDetectionAt });
        if (open.planned >= settings.maxFramesPerVisit || detection.at - open.lastSampleAt < settings.frameIntervalMs) return;
        if (this.backlog >= MAX_BACKLOG) return;
        open.lastSampleAt = detection.at;
        open.planned++;
        this.enqueue(() => this.processFrame(open, detection, settings));
    }

    /** Ends visits that have gone quiet and looks for clips. Called every few seconds. */
    tick(now: number): void {
        const settings = this.store.getSettings();
        for (const open of [...this.open.values()]) {
            if (now - open.lastDetectionAt > settings.idleEndMs) this.endVisit(open);
        }
        if (now - this.lastClipPoll >= 60_000) {
            this.lastClipPoll = now;
            this.enqueue(() => this.pollClips(now));
            this.purge(now, settings);
        }
    }

    private endVisit(open: OpenVisit): void {
        this.open.delete(open.cameraKey);
        // Behind every picture still waiting, so the verdict sees them all.
        this.enqueue(async () => {
            this.store.updateVisit(open.id, { endedAt: open.lastDetectionAt });
            this.evaluate(open.id, true);
            await this.refreshClip(open.id);
        });
    }

    private enqueue(work: () => Promise<void>): void {
        this.backlog++;
        this.chain = this.chain.then(work).catch(error => this.log(`People: ${error instanceof Error ? error.message : String(error)}`)).finally(() => {
            this.backlog--;
        });
    }

    // ---- the face engine ----------------------------------------------------------------------------------------------------------------

    private async ensureEngine(): Promise<FaceEngineLike | null> {
        if (this.engine) return this.engine;
        if (this.engineState.state === 'error' && this.clock() - this.engineState.at < ENGINE_RETRY_MS) return null;
        if (!this.engineLoading) {
            this.engineState = { state: 'loading' };
            this.engineLoading = this.makeEngine()
                .then(engine => {
                    this.engine = engine;
                    this.engineState = { state: 'ready' };
                    return engine;
                })
                .catch(error => {
                    const message = error instanceof Error ? error.message : String(error);
                    this.engineState = { state: 'error', message, at: this.clock() };
                    this.log(`People: face models unavailable: ${message}`);
                    return null;
                })
                .finally(() => {
                    this.engineLoading = null;
                });
        }
        return this.engineLoading;
    }

    /** Runs `work` with the engine, one job at a time (the work queue guarantees that). For the seed import. */
    async withEngine<T>(work: (engine: FaceEngineLike) => Promise<T>): Promise<T> {
        const run = this.chain.then(async () => {
            const engine = await this.ensureEngine();
            if (!engine) {
                const detail = this.engineState.state === 'error' ? `: ${this.engineState.message}` : '';
                throw new Error(`the face models are not available${detail}`);
            }
            return work(engine);
        });
        this.chain = run.catch(() => {});
        return run;
    }

    // ---- one picture --------------------------------------------------------------------------------------------------------------------

    private async processFrame(open: OpenVisit, detection: RecorderDetection, settings: PeopleSettings): Promise<void> {
        const engine = await this.ensureEngine();
        if (!engine) return;
        const frame = await this.adapter.getFrame(detection.recorderCameraId, detection.at, detection.frameRef);
        if (!frame) return;
        const visit = this.store.getVisit(open.id);
        if (!visit) return;
        this.store.updateVisit(open.id, { frames: visit.frames + 1 });

        const region = cropImage(frame, headRegion(detection.box, frame.width, frame.height));
        let found = 0;
        if (region.image.width >= MIN_HEAD_PX && region.image.height >= MIN_HEAD_PX) {
            const faces = (await engine.detect(region.image)).sort((a, b) => (b.box[2] - b.box[0]) * b.score - (a.box[2] - a.box[0]) * a.score);
            for (const face of faces.slice(0, MAX_FACES_PER_FRAME)) {
                await this.keepFace(open, engine, region.image, face, detection.at, frame, detection.box);
                found++;
            }
        }
        if (!found && open.bestQuality < 0) await this.keepPhoto(open, frame, detection.box, -0.5);
        this.evaluate(open.id, false);
    }

    private async keepFace(open: OpenVisit, engine: FaceEngineLike, region: RawImage, face: DetectedFace, at: number, frame: RawImage, box: RecorderDetection['box']): Promise<void> {
        const { embedding } = await engine.embed(region, face);
        const facePx = face.box[2] - face.box[0];
        const faceArea = cropImage(region, { x: face.box[0], y: face.box[1], w: facePx, h: face.box[3] - face.box[1] }).image;
        const night = colourSpread(faceArea) < NIGHT_SPREAD;
        const cropBox = cropImage(region, faceCropBox(face)).image;
        const crop = await this.codec.encodeJpeg(fitWithin(cropBox, FACE_CROP_MAX), JPEG_QUALITY);
        const row = this.store.addFace({ visitId: open.id, at, embedding, model: EMBEDDING_MODEL, crop, detScore: face.score, facePx, night });
        const quality = face.score * facePx;
        if (quality > open.bestQuality) {
            open.bestQuality = quality;
            await this.keepPhoto(open, frame, box, quality);
            this.store.updateVisit(open.id, { bestFaceId: row.id });
        }
    }

    private async keepPhoto(open: OpenVisit, frame: RawImage, box: RecorderDetection['box'], quality: number): Promise<void> {
        const person = cropImage(frame, { x: box.x * frame.width, y: box.y * frame.height, w: box.w * frame.width, h: box.h * frame.height }).image;
        if (!person.width || !person.height) return;
        this.store.setVisitPhoto(open.id, await this.codec.encodeJpeg(fitWithin(person, PHOTO_MAX), JPEG_QUALITY));
        open.bestQuality = Math.max(open.bestQuality, quality);
    }

    // ---- deciding -----------------------------------------------------------------------------------------------------------------------

    /** What one stored face comes to, given the enrolled people and the settings. */
    faceVerdict(face: FaceRow, embedding: Float32Array, people: readonly PersonVectors[], settings: PeopleSettings): { status: FaceStatus; personId: string | null; score: number | null; second: number | null } {
        const large = face.facePx >= settings.largeFacePx;
        // A night face is judged by the stricter night rule unless every night face is to be named; a small one is not judged at all.
        const strict = face.night && !settings.nightNaming;
        if (strict && !large) return { status: 'night', personId: null, score: null, second: null };
        const minScore = large ? Math.min(settings.minNameScore, settings.minLargeNameScore) : settings.minNameScore;
        if (face.detScore < minScore || face.facePx < settings.minNamePx) return { status: 'low_quality', personId: null, score: null, second: null };
        const scores = scorePeople(embedding, people, settings.topK);
        const decision = decideFace(scores, settings);
        if (decision.kind === 'named') {
            const sure = !strict || decideFace(scores, { ...settings, threshold: Math.max(settings.threshold, settings.nightThreshold), margin: Math.max(settings.margin, settings.nightMargin) }).kind === 'named';
            // Good enough by day but not by night: the night is the reason it stays unnamed.
            if (!sure) return { status: 'night', personId: null, score: decision.score, second: decision.second };
            return { status: 'named', personId: decision.personId, score: decision.score, second: decision.second };
        }
        return { status: decision.kind, personId: null, score: decision.score, second: 'second' in decision ? decision.second : null };
    }

    /**
     * (Re)computes the faces' verdicts and the visit's name from what is stored. The name is final-ish once two faces agree, the picture
     * limit is reached, or the visit has ended; the first time that happens the world is told about the visit. Visits a person has
     * looked at keep the name that person gave.
     */
    evaluate(visitId: string, ended: boolean): VisitRow | null {
        const visit = this.store.getVisit(visitId);
        if (!visit) return null;
        const settings = this.store.getSettings();
        const people = this.store.referenceVectors(EMBEDDING_MODEL);
        const faces = this.store.listFaces(visitId).filter(face => face.status !== 'not_face');
        const verdicts: FrameVerdict[] = [];
        const compared: { status: FaceStatus; score: number | null }[] = [];
        for (const face of faces) {
            const stored = this.store.faceEmbedding(face.id);
            if (!stored || stored.model !== EMBEDDING_MODEL) continue;
            const verdict = this.faceVerdict(face, stored.embedding, people, settings);
            this.store.setFaceVerdict(face.id, verdict);
            compared.push(verdict);
            verdicts.push(verdict.status === 'named' ? { kind: 'named', personId: verdict.personId!, score: verdict.score! } : { kind: verdict.status as Exclude<FaceStatus, 'named' | 'not_face'> });
        }
        const pictures = new Set(faces.map(face => face.at)).size;
        for (let i = pictures; i < visit.frames; i++) verdicts.push({ kind: 'no_face' });

        const open = [...this.open.values()].find(entry => entry.id === visitId);
        const decided = decideVisit(verdicts);
        const votes = decided.named ? decided.votes : 0;
        const settled = visit.settled || ended || visit.endedAt !== null || votes >= 2 || (open ? open.planned >= settings.maxFramesPerVisit && this.backlogFor(open) === 0 : true);

        const wasSettled = visit.settled;
        const next: VisitPatch = { faces: faces.length };
        let changed = false;
        if (visit.source !== 'user') {
            const personId = decided.named ? decided.personId : null;
            const reason = decided.named ? null : decided.reason;
            changed = visit.personId !== personId || visit.reason !== reason;
            next.personId = personId;
            next.source = personId ? 'auto' : null;
            next.reason = reason;
            next.confidence = decided.named ? decided.confidence : null;
            // The alert decision is made once, when the visit is first announced. Later changes are updates and never alert.
            if (!wasSettled) {
                const camera = this.store.getCamera(visit.cameraKey);
                // "Unknown person" is a claim too: it needs a face that looked like nobody, not just a person whose face was not seen.
                const announce = personId !== null || sawStranger(compared, settings.strangerBelow);
                next.notify = camera && announce ? wantsAlert(camera.alert, personId !== null) : false;
            }
        }
        if (settled && !wasSettled) next.settled = true;
        const updated = this.store.updateVisit(visitId, next);
        if (updated && settled && !wasSettled) {
            this.emit('person_visit_new', this.view(updated));
        } else if (updated && wasSettled && changed) {
            this.emit('person_visit_updated', this.view({ ...updated, notify: false }));
        }
        return updated;
    }

    private backlogFor(open: OpenVisit): number {
        // Pictures planned for this visit that are not stored yet.
        const visit = this.store.getVisit(open.id);
        return visit ? Math.max(0, open.planned - visit.frames) : 0;
    }

    // ---- views --------------------------------------------------------------------------------------------------------------------------

    view(visit: VisitRow): VisitView {
        const person = visit.personId ? this.store.getPerson(visit.personId) : null;
        const camera = this.store.getCamera(visit.cameraKey);
        return {
            id: visit.id, camera: visit.cameraKey, cameraName: camera?.name ?? visit.cameraKey, startedAt: visit.startedAt, lastSeenAt: visit.lastSeenAt,
            endedAt: visit.endedAt, settled: visit.settled, personId: visit.personId, personName: person?.name ?? null, known: person !== null,
            source: visit.source, reason: visit.reason, confidence: visit.confidence, frames: visit.frames, faces: visit.faces,
            bestFaceId: visit.bestFaceId, photo: visit.hasPhoto ? `people/media/person_photo/${visit.id}` : null,
            clip: visit.clipState === 'ready' ? `people/media/person_clip/${visit.id}` : null, clipState: visit.clipState, notify: visit.notify, reviewed: visit.reviewed,
        };
    }

    // ---- clips and retention ------------------------------------------------------------------------------------------------------------

    private async refreshClip(visitId: string): Promise<void> {
        const visit = this.store.getVisit(visitId);
        if (!visit || visit.endedAt === null || visit.clipState === 'ready') return;
        const answer = await this.adapter.findClip(visit.recorderCameraId, visit.id, visit.startedAt, visit.endedAt);
        if (answer.state === 'ready') {
            this.store.updateVisit(visit.id, { clipState: 'ready', clipPath: answer.path });
            this.emit('person_visit_updated', this.view(this.store.getVisit(visit.id)!));
        } else if (answer.state === 'none' || this.clock() - visit.endedAt > CLIP_WAIT_MS) {
            this.store.updateVisit(visit.id, { clipState: 'none' });
        }
    }

    private async pollClips(now: number): Promise<void> {
        for (const visit of this.store.pendingClips(now - CLIP_WAIT_MS - 3_600_000)) await this.refreshClip(visit.id);
    }

    private purge(now: number, settings: PeopleSettings): void {
        for (const visit of this.store.purge(now, settings.visitDays, settings.cropDays)) {
            this.discard(visit.clipPath);
            this.emit('person_visit_deleted', { id: visit.id });
        }
    }

    private discard(clipPath: string | null): void {
        if (clipPath) void this.adapter.discardClip?.(clipPath).catch(error => this.log(`People: could not remove a clip: ${error}`));
    }

    // ---- teaching -----------------------------------------------------------------------------------------------------------------------

    /** The face a correction refers to: the one named, else the visit's best, else its largest. */
    private faceFor(visit: VisitRow, faceId?: string): FaceRow | null {
        if (faceId) {
            const face = this.store.getFace(faceId);
            return face && face.visitId === visit.id ? face : null;
        }
        const faces = this.store.listFaces(visit.id).filter(face => face.status !== 'not_face');
        return faces.find(face => face.id === visit.bestFaceId) ?? faces.sort((a, b) => b.detScore * b.facePx - a.detScore * a.facePx)[0] ?? null;
    }

    /** Why this face may not become someone's reference photo, or null when it may. */
    referenceRefusal(face: FaceRow | null, settings: PeopleSettings): ReferenceRefusal | null {
        if (!face || !face.hasCrop) return 'no_face';
        if (face.model !== EMBEDDING_MODEL) return 'other_model';
        if (face.night) return 'night';
        if (face.detScore < settings.minTeachScore) return 'low_score';
        if (face.facePx < settings.minTeachPx) return 'too_small';
        return null;
    }

    teach(visitId: string, action: TeachAction): TeachResult {
        const visit = this.store.getVisit(visitId);
        if (!visit) throw new PeopleError(404, 'no such visit');
        const settings = this.store.getSettings();
        const face = this.faceFor(visit, 'faceId' in action ? action.faceId : undefined);
        if ('faceId' in action && action.faceId && !face) throw new PeopleError(404, 'no such face in this visit');

        if (action.kind === 'unknown') {
            this.store.updateVisit(visit.id, { reviewed: true });
            this.store.addCorrection({ visitId, action: 'unknown' }, this.clock());
            return this.finishTeach(visit.id, null, null, null, 'Marked as someone you do not know. Nothing was learned.');
        }
        if (action.kind === 'not_face') {
            if (!face) throw new PeopleError(404, 'this visit has no face to remove');
            const reference = this.store.referenceOfFace(face.id);
            if (reference) this.store.deleteReference(reference.id);
            this.store.setFaceVerdict(face.id, { status: 'not_face', personId: null, score: null, second: null });
            this.store.addCorrection({ visitId, faceId: face.id, action: 'not_a_face' }, this.clock());
            const visitNow = this.store.getVisit(visitId)!;
            if (visitNow.bestFaceId === face.id) this.store.updateVisit(visitId, { bestFaceId: null });
            this.evaluate(visitId, true);
            return this.finishTeach(visitId, null, null, null, 'Removed that face from the visit.');
        }

        let person: PersonRow | null = null;
        if (action.personId) {
            person = this.store.getPerson(action.personId);
            if (!person) throw new PeopleError(404, 'no such person');
        } else if (action.name?.trim()) person = this.store.personByName(action.name.trim()) ?? this.store.createPerson(action.name.trim(), this.clock());
        if (!person) throw new PeopleError(400, 'say who this is (a person id or a name)');

        let reference: ReferenceRow | null = null;
        const refused = this.referenceRefusal(face, settings);
        if (!refused && face) {
            const stored = this.store.faceEmbedding(face.id)!;
            const existing = this.store.referenceOfFace(face.id);
            if (existing) this.store.deleteReference(existing.id);
            reference = this.store.addReference({
                personId: person.id, embedding: stored.embedding, model: stored.model, crop: this.store.faceCrop(face.id), cameraKey: visit.cameraKey,
                takenAt: face.at, confirmed: true, detScore: face.detScore, facePx: face.facePx, source: 'teach', visitId: visit.id, faceId: face.id,
            }, this.clock());
        }
        this.store.updateVisit(visit.id, { personId: person.id, source: 'user', reason: null, confidence: null, reviewed: true, notify: false, settled: true });
        this.store.addCorrection({ visitId, faceId: face?.id ?? null, action: 'person', personId: person.id, referenceId: reference?.id ?? null }, this.clock());
        const message = reference
            ? `Saved this face as a photo of ${person.name}.`
            : `Named the visit ${person.name}, but this face was not kept as a reference photo: ${REFUSAL_TEXT[refused ?? 'no_face']}.`;
        return this.finishTeach(visit.id, person, reference, refused, message);
    }

    private finishTeach(visitId: string, person: PersonRow | null, reference: ReferenceRow | null, refused: ReferenceRefusal | null, message: string): TeachResult {
        const visit = this.view(this.store.getVisit(visitId)!);
        this.emit('person_visit_updated', { ...visit, notify: false });
        if (reference) this.recheckRecent();
        this.emit('people_changed', {});
        return { visit, person, reference, refused, message };
    }

    /** Looks again at recent unnamed visits with the people known now. Returns the visits that got a name. */
    recheckRecent(): string[] {
        const named: string[] = [];
        for (const visit of this.store.unnamedSince(this.clock() - RECHECK_DAYS * 86_400_000)) {
            if (this.open.has(visit.cameraKey) && this.open.get(visit.cameraKey)!.id === visit.id) continue;
            const after = this.evaluate(visit.id, true);
            if (after?.personId) named.push(visit.id);
        }
        return named;
    }

    // ---- managing people ----------------------------------------------------------------------------------------------------------------

    createPerson(name: string): PersonRow {
        const clean = name.trim();
        if (!clean) throw new PeopleError(400, 'a person needs a name');
        if (this.store.personByName(clean)) throw new PeopleError(409, `there is already a person called ${clean}`);
        const person = this.store.createPerson(clean, this.clock());
        this.emit('people_changed', {});
        return person;
    }

    renamePerson(id: string, name: string): PersonRow {
        const clean = name.trim();
        if (!clean) throw new PeopleError(400, 'a person needs a name');
        const clash = this.store.personByName(clean);
        if (clash && clash.id !== id) throw new PeopleError(409, `there is already a person called ${clean}; merge them instead`);
        const person = this.store.renamePerson(id, clean);
        if (!person) throw new PeopleError(404, 'no such person');
        this.emit('people_changed', {});
        return person;
    }

    mergePeople(from: string, into: string): PersonRow {
        if (from === into) throw new PeopleError(400, 'cannot merge a person into themselves');
        if (!this.store.getPerson(from) || !this.store.getPerson(into)) throw new PeopleError(404, 'no such person');
        for (const id of this.store.mergePeople(from, into)) this.announceUpdate(id);
        this.emit('people_changed', {});
        return this.store.getPerson(into)!;
    }

    deletePerson(id: string): void {
        if (!this.store.getPerson(id)) throw new PeopleError(404, 'no such person');
        for (const visitId of this.store.deletePerson(id)) this.announceUpdate(visitId);
        this.emit('people_changed', {});
    }

    /** Removes a reference photo. A wrong photo can keep the right person from being named, so recent unnamed visits are looked at again. */
    deleteReference(id: string): void {
        if (!this.store.deleteReference(id)) throw new PeopleError(404, 'no such photo');
        this.recheckRecent();
        this.emit('people_changed', {});
    }

    private announceUpdate(visitId: string): void {
        const visit = this.store.getVisit(visitId);
        if (visit) this.emit('person_visit_updated', { ...this.view(visit), notify: false });
    }

    deleteVisit(id: string): void {
        const clipPath = this.store.getVisit(id)?.clipPath ?? null;
        if (!this.store.deleteVisit(id)) throw new PeopleError(404, 'no such visit');
        this.discard(clipPath);
        this.emit('person_visit_deleted', { id });
    }

    setCamera(key: string, patch: { enabled?: boolean; alert?: AlertChoice }): CameraRow {
        const camera = this.store.updateCamera(key, patch);
        if (!camera) throw new PeopleError(404, 'no such camera');
        this.emit('people_changed', {});
        return camera;
    }
}

const REFUSAL_TEXT: Record<ReferenceRefusal, string> = {
    no_face: 'no usable face picture was saved for it',
    night: 'it is a night-vision picture, which cannot tell relatives apart',
    low_score: 'the face is too blurry or turned away',
    too_small: 'the face is too small',
    other_model: 'it was made by an older face model',
};

export function wantsAlert(choice: AlertChoice, known: boolean): boolean {
    return choice === 'all' || (choice === 'known' && known) || (choice === 'unknown' && !known);
}

export class PeopleError extends Error {
    readonly status: number;

    constructor(status: number, message: string) {
        super(message);
        this.status = status;
    }
}
