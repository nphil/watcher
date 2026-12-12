// The Scrypted side of People: the ONLY file of the feature that imports the Scrypted SDK. Everything under `src/people/` talks to the recorder
// through the `RecorderAdapter` interface (people/types.ts); this file implements it for Scrypted and wires the pieces together:
//
//   - listens to the object detections of the cameras People is switched on for and hands the `person` ones to the service;
//   - gets the picture a detection was made from (`getDetectionInput`, else a fresh `takePicture`);
//   - finds the recording of a visit by cutting it out of the NVR's recording (the same call the animal clips use);
//   - answers the plugin's `people/*` routes (a `file` reply is streamed here, with byte ranges, because only the host knows how).
//
// A Frigate adapter would replace this file and nothing else. See "Recorder independence / moving to Frigate" in the README.

import { createReadStream } from 'node:fs';
import { mkdir, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Camera, FFmpegInput, HttpRequest, HttpResponse, MediaObject, ObjectDetector, VideoRecorder } from '@scrypted/sdk';
import { ScryptedInterface, ScryptedMimeTypes } from '@scrypted/sdk';
import { CLIP_STORE_DIR, cutClip, isInsideStore, keptClipFile } from './clipfiles';
import { nvrClipWindow } from './clips';
import { PeopleApi } from './people/api';
import { createSharpCodec } from './people/codec';
import { loadFaceEngine } from './people/engine';
import type { RawImage } from './people/image';
import { PeopleService } from './people/service';
import { PeopleStore } from './people/store';
import type { ApiReply, ClipAnswer, ImageCodec, PeopleEmit, RecorderAdapter, RecorderCamera, RecorderDetection } from './people/types';
import { sdk } from './sdkFix';

declare const __non_webpack_require__: (id: string) => unknown;

/** Where the recordings of People's visits are kept: next to, never inside, the animal clip store. */
export const PEOPLE_CLIP_DIR = join(dirname(CLIP_STORE_DIR), 'people-clips');
const FRAME_TIMEOUT_MS = 10_000;
const NVR_TIMEOUT_MS = 60_000;
/** The NVR may not have written a visit's footage yet: ask again for this long after the visit ended, then give up. */
const CLIP_UNAVAILABLE_GIVE_UP_MS = 15 * 60_000;
const SQLITE_FILE = 'people.sqlite';

interface DetectionBody {
    className?: string;
    score?: number;
    id?: string;
    boundingBox?: [number, number, number, number];
}
interface DetectionEventBody {
    detections?: DetectionBody[];
    detectionId?: string;
    inputDimensions?: [number, number];
    timestamp?: number;
}

export interface ScryptedPeopleHost {
    /** The folder for People's database and models (configurable in the plugin's settings). */
    dataDir: string;
    console: Console;
    publish: PeopleEmit;
}

function systemValue<T>(id: string, property: string): T | undefined {
    return sdk.systemManager.getSystemState()[id]?.[property]?.value as T | undefined;
}

/** A detection event's person detections as the recorder-neutral shape. Boxes are pixels of `inputDimensions`; People wants shares. */
export function personDetections(recorderCameraId: string, event: DetectionEventBody, receivedAt: number): RecorderDetection[] {
    const dims = event.inputDimensions;
    if (!Array.isArray(event.detections) || !dims || !(dims[0] > 0) || !(dims[1] > 0)) return [];
    const at = Number.isFinite(event.timestamp) && (event.timestamp as number) > 0 ? Number(event.timestamp) : receivedAt;
    const out: RecorderDetection[] = [];
    for (const detection of event.detections) {
        if (detection.className !== 'person' || !detection.boundingBox) continue;
        const [x, y, w, h] = detection.boundingBox;
        out.push({
            recorderCameraId, className: 'person', score: detection.score ?? 0, at,
            box: { x: x / dims[0], y: y / dims[1], w: w / dims[0], h: h / dims[1] },
            trackId: detection.id, frameRef: event.detectionId,
        });
    }
    return out;
}

class ScryptedRecorder implements RecorderAdapter {
    readonly name = 'scrypted';
    private readonly codec: ImageCodec;
    private readonly console: Console;
    // Cutting a clip is ffmpeg work next to the NVR: one at a time.
    private cutting: Promise<unknown> = Promise.resolve();

    constructor(codec: ImageCodec, console: Console) {
        this.codec = codec;
        this.console = console;
    }

    async listCameras(): Promise<RecorderCamera[]> {
        const cameras: RecorderCamera[] = [];
        for (const id of Object.keys(sdk.systemManager.getSystemState())) {
            if (!systemValue<string[]>(id, 'interfaces')?.includes(ScryptedInterface.VideoCamera)) continue;
            const device = sdk.systemManager.getDeviceById(id);
            if (device) cameras.push({ recorderId: id, name: device.name || `Camera ${id}` });
        }
        return cameras;
    }

    async getFrame(recorderCameraId: string, _at: number, frameRef?: string): Promise<RawImage | null> {
        const camera = sdk.systemManager.getDeviceById(recorderCameraId) as unknown as ObjectDetector & Camera | undefined;
        if (!camera) return null;
        let source: MediaObject | undefined;
        if (frameRef && typeof camera.getDetectionInput === 'function') {
            try {
                source = await camera.getDetectionInput(frameRef);
            } catch {
                source = undefined;
            }
        }
        if (!source && typeof camera.takePicture === 'function') {
            try {
                source = await camera.takePicture({ reason: 'event', timeout: FRAME_TIMEOUT_MS });
            } catch (error) {
                this.console.warn(`People: no picture from camera ${recorderCameraId}: ${String(error)}`);
                return null;
            }
        }
        if (!source) return null;
        const jpeg = await sdk.mediaManager.convertMediaObjectToBuffer(source, 'image/jpeg');
        return this.codec.decode(jpeg);
    }

    async findClip(recorderCameraId: string, visitId: string, startedAt: number, endedAt: number): Promise<ClipAnswer> {
        const destination = keptClipFile(PEOPLE_CLIP_DIR, recorderCameraId, visitId);
        const run = this.cutting.then(() => this.cut(recorderCameraId, visitId, startedAt, endedAt, destination));
        this.cutting = run.catch(() => undefined);
        const outcome = await run;
        if (outcome === 'ok') return { state: 'ready', path: destination, contentType: 'video/mp4' };
        if (outcome === 'none') return { state: 'none' };
        // Footage the NVR has not written yet (or a cut that failed once) is asked for again; much later it is given up on.
        return Date.now() - endedAt > CLIP_UNAVAILABLE_GIVE_UP_MS ? { state: 'none' } : { state: 'pending' };
    }

    async discardClip(path: string): Promise<void> {
        if (isInsideStore(PEOPLE_CLIP_DIR, path)) await rm(path, { force: true });
    }

    private async cut(cameraId: string, visitId: string, startedAt: number, endedAt: number, destination: string): Promise<'ok' | 'none' | 'retry'> {
        const camera = sdk.systemManager.getDeviceById(cameraId) as unknown as VideoRecorder | undefined;
        if (!camera || typeof camera.getRecordingStream !== 'function' || !systemValue<string[]>(cameraId, 'interfaces')?.includes(ScryptedInterface.VideoRecorder)) return 'none';
        const window = nvrClipWindow(startedAt, endedAt);
        const { promise: noAnswer, reject } = Promise.withResolvers<never>();
        const timer = setTimeout(() => reject(new Error('The NVR did not answer in time')), NVR_TIMEOUT_MS);
        let input: FFmpegInput;
        try {
            const fetchInput = async (): Promise<FFmpegInput> => {
                const recording = await camera.getRecordingStream({ startTime: window.start, duration: window.duration });
                return JSON.parse((await sdk.mediaManager.convertMediaObjectToBuffer(recording, ScryptedMimeTypes.FFmpegInput)).toString()) as FFmpegInput;
            };
            input = await Promise.race([fetchInput(), noAnswer]);
        } catch (error) {
            if (!String(error).includes('recording_unavailable')) this.console.warn(`People: the NVR would not give the recording of visit ${visitId}: ${String(error)}`);
            return 'retry';
        } finally {
            clearTimeout(timer);
        }
        if (!input.inputArguments?.length) return 'retry';
        await mkdir(dirname(destination), { recursive: true });
        const outcome = await cutClip({ ffmpegPath: input.ffmpegPath || await sdk.mediaManager.getFFmpegPath(), inputArguments: input.inputArguments, durationMs: window.duration, destination });
        if (!outcome.ok) {
            this.console.warn(`People: cutting the clip of visit ${visitId} failed: ${outcome.reason}`);
            return 'retry';
        }
        return 'ok';
    }
}

function headerValue(headers: HttpRequest['headers'], name: string): string | undefined {
    for (const [key, value] of Object.entries(headers ?? {})) if (key.toLowerCase() === name) return value;
    return undefined;
}

async function* readRange(path: string, start: number, end: number): AsyncGenerator<Buffer, void> {
    for await (const chunk of createReadStream(path, { start, end })) yield Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
}

function sendJson(response: HttpResponse, code: number, body: unknown): void {
    response.send(JSON.stringify(body), { code, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
}

/** Sends a `file` reply with byte-range support (video players ask for ranges). */
async function sendFile(request: HttpRequest, response: HttpResponse, file: { path: string; contentType: string }): Promise<void> {
    let size: number;
    try {
        size = (await stat(file.path)).size;
    } catch {
        sendJson(response, 404, { error: 'Media not found' });
        return;
    }
    const range = headerValue(request.headers, 'range');
    const headers = { 'Content-Type': file.contentType, 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, no-store' };
    if (!range) {
        response.sendFile(file.path, { headers });
        return;
    }
    const match = range.match(/^bytes=(\d*)-(\d*)$/);
    let start = 0;
    let end = size - 1;
    if (match && !match[1] && match[2]) start = Math.max(0, size - Number(match[2]));
    else if (match && match[1]) {
        start = Number(match[1]);
        end = match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
    }
    if (!match || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= size || end < start) {
        response.send(JSON.stringify({ error: 'Byte range is not satisfiable' }), { code: 416, headers: { 'Content-Type': 'application/json', 'Content-Range': `bytes */${size}` } });
        return;
    }
    response.sendStream(readRange(file.path, start, end), { code: 206, headers: { ...headers, 'Content-Length': String(end - start + 1), 'Content-Range': `bytes ${start}-${end}/${size}` } });
}

export class ScryptedPeople {
    private readonly host: ScryptedPeopleHost;
    private store: PeopleStore | undefined;
    private service: PeopleService | undefined;
    private api: PeopleApi | undefined;
    private listeners = new Map<string, { removeListener(): void }>();
    private syncTimer: NodeJS.Timeout | undefined;

    constructor(host: ScryptedPeopleHost) {
        this.host = host;
    }

    async start(): Promise<void> {
        const { dataDir, console } = this.host;
        await mkdir(dataDir, { recursive: true });
        await mkdir(PEOPLE_CLIP_DIR, { recursive: true }).catch(error => console.warn(`People: ${PEOPLE_CLIP_DIR} cannot be created, so no visit clip can be kept: ${String(error)}`));
        const requireModule = (name: string): unknown => __non_webpack_require__(name);
        const codec = createSharpCodec(requireModule);
        this.store = new PeopleStore(join(dataDir, SQLITE_FILE));
        const service = new PeopleService({
            store: this.store,
            adapter: new ScryptedRecorder(codec, console),
            codec,
            engine: () => loadFaceEngine({ dataDir, requireModule, log: message => console.log(message) }),
            emit: this.host.publish,
            log: message => console.log(message),
        });
        this.service = service;
        this.api = new PeopleApi(service, this.store, codec);
        await service.start();
        this.watchCameras();
        // Cameras are added and removed in Scrypted; People picks up the change here and when it is switched on or off.
        this.syncTimer = setInterval(() => this.watchCameras(), 60_000);
    }

    /** Listens to the detections of the cameras People is switched on for, and to no others. */
    private watchCameras(): void {
        const store = this.store;
        const service = this.service;
        if (!store || !service) return;
        void service.syncCameras().then(() => {
            const wanted = new Set(store.listCameras().filter(camera => camera.enabled).map(camera => camera.recorderId));
            for (const [id, listener] of this.listeners) {
                if (wanted.has(id)) continue;
                listener.removeListener();
                this.listeners.delete(id);
            }
            for (const id of wanted) {
                if (this.listeners.has(id)) continue;
                try {
                    const listener = sdk.systemManager.listenDevice(id, ScryptedInterface.ObjectDetector, (_source, _details, data) => {
                        for (const detection of personDetections(id, data as DetectionEventBody, Date.now())) service.onDetection(detection);
                    });
                    this.listeners.set(id, listener);
                } catch (error) {
                    this.host.console.warn(`People: cannot watch camera ${id}: ${String(error)}`);
                }
            }
        }).catch(error => this.host.console.warn(`People: camera list failed: ${String(error)}`));
    }

    /** Answers a `people/*` request. `parts` is the path after `people/`. */
    async serve(request: HttpRequest, response: HttpResponse, parts: string[], query: URLSearchParams): Promise<void> {
        if (!this.api) {
            sendJson(response, 503, { error: 'People is not ready' });
            return;
        }
        let body: unknown;
        if (request.body) {
            try {
                body = JSON.parse(request.body);
            } catch {
                sendJson(response, 400, { error: 'Request body must be JSON' });
                return;
            }
        }
        const reply: ApiReply = await this.api.handle({ method: (request.method || 'GET').toUpperCase(), parts, query: Object.fromEntries(query), body });
        if ('json' in reply) sendJson(response, reply.status, reply.json);
        else if ('bytes' in reply) response.send(Buffer.from(reply.bytes), { code: reply.status, headers: { 'Content-Type': reply.contentType, 'Cache-Control': reply.cacheControl ?? 'private, max-age=3600' } });
        else await sendFile(request, response, reply.file);
    }

    async release(): Promise<void> {
        clearInterval(this.syncTimer);
        for (const listener of this.listeners.values()) listener.removeListener();
        this.listeners.clear();
        this.service?.stop();
        await this.service?.release();
        this.store?.close();
    }
}
