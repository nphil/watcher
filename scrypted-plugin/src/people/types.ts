// What People needs from the outside world, and what it hands back. Types only: nothing in `src/people/` (apart from the files named
// `*-scrypted*`, which are outside this folder) imports the Scrypted SDK, so the whole feature can run next to another recorder (Frigate, for
// example) by writing one new adapter that implements `RecorderAdapter`. See "Recorder independence / moving to Frigate" in the README.

import type { DetectedFace } from './faces';
import type { RawImage } from './image';

/** A camera as the recorder knows it. `recorderId` means nothing outside that recorder. */
export interface RecorderCamera {
    recorderId: string;
    name: string;
}

/** One "something was detected" message from the recorder. Boxes are shares of the picture (0..1), so they survive any resolution. */
export interface RecorderDetection {
    recorderCameraId: string;
    /** `person` is what People reacts to. Everything else is ignored. */
    className: string;
    score: number;
    box: { x: number; y: number; w: number; h: number };
    /** Milliseconds since 1970 of the moment the detector looked. */
    at: number;
    /** The recorder's own id for this object, if it tracks objects (Frigate does; the Scrypted NVR gives one per detection). Optional. */
    trackId?: string;
    /** A handle the adapter can turn back into the exact picture the detector saw (Scrypted: the detection id). Opaque to People. */
    frameRef?: string;
}

/** A recording of a visit, as far as the recorder can tell right now. */
export type ClipAnswer =
    | { state: 'ready'; path: string; contentType: string }
    | { state: 'pending' }
    | { state: 'none' };

export interface RecorderAdapter {
    /** Short name of the recorder: `scrypted`, `frigate`. Stored with the camera mapping. */
    readonly name: string;
    /** The cameras the recorder has right now. */
    listCameras(): Promise<RecorderCamera[]>;
    /**
     * The picture for a detection: the detector's own frame when `frameRef` is given and still available, otherwise the camera's picture
     * from `at` (or the closest available). Null when no picture can be had.
     */
    getFrame(recorderCameraId: string, at: number, frameRef?: string): Promise<RawImage | null>;
    /** The recording of a visit on a camera between two moments; may say `pending` while the recorder is still writing it. */
    findClip(recorderCameraId: string, visitId: string, startedAt: number, endedAt: number): Promise<ClipAnswer>;
    /** Optional: remove a recording this adapter made for a visit that is now deleted. Never called for a file the recorder owns. */
    discardClip?(path: string): Promise<void>;
}

/** Reads and writes pictures. Supplied by the host (the Scrypted adapter and the seed script use `sharp`). */
export interface ImageCodec {
    decode(bytes: Uint8Array): Promise<RawImage>;
    encodeJpeg(image: RawImage, quality: number): Promise<Uint8Array>;
}

/** The face part of the pipeline, as the service uses it (a fake stands in for it in unit tests). */
export interface FaceEngineLike {
    detect(image: RawImage, threshold?: number): Promise<DetectedFace[]>;
    embed(image: RawImage, face: DetectedFace): Promise<{ embedding: Float32Array; aligned: RawImage }>;
    release?(): Promise<void>;
}

/** The reasons a visit (or one picture of it) has no name. */
export type UnnamedReason = 'night' | 'low_quality' | 'no_face' | 'no_match' | 'ambiguous';

/** What the API sends back. A file is served by the host (it knows how to stream with ranges). */
export type ApiReply =
    | { status: number; json: unknown }
    | { status: number; bytes: Uint8Array; contentType: string; cacheControl?: string }
    | { status: number; file: { path: string; contentType: string } };

export interface ApiRequest {
    method: string;
    /** Path under `people/`, split on `/`, already decoded. */
    parts: string[];
    query: Record<string, string>;
    body: unknown;
}

/** Events the feature raises for whoever is listening (the plugin's long-poll stream, which Home Assistant and the panel read). */
export type PeopleEventType = 'person_visit_new' | 'person_visit_updated' | 'person_visit_deleted' | 'people_changed';
export type PeopleEmit = (type: PeopleEventType, data: unknown) => void;
