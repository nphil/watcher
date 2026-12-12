// Finding faces and turning them into numbers, with InsightFace's `buffalo_l` models run by ONNX Runtime inside this process:
//   1. SCRFD (`det_10g.onnx`) finds faces and their five landmarks (eyes, nose, mouth corners).
//   2. The face is straightened and cut to 112x112 so the landmarks sit at fixed places (ArcFace's alignment).
//   3. ArcFace (`w600k_r50.onnx`) turns that picture into 512 numbers; two pictures of one person give vectors that point the same way.
// Step 2 is what makes step 3 work: without it the model is nearly useless. Every constant here is InsightFace's own.
// Nothing in this file knows about Scrypted or about where the pictures come from.

import { type Affine, type RawImage, applyAffine, resizeBilinear, warpAffine } from './image';
import type { OrtModule, OrtSession } from './ort';

/** Identifies the embedding model. Every stored vector carries it, and vectors of different models are never compared. */
export const EMBEDDING_MODEL = 'buffalo_l/w600k_r50';
export const EMBEDDING_SIZE = 512;
export const DETECTOR_MODEL = 'buffalo_l/det_10g';
const DET_SIZE = 640;
const DET_STRIDES = [8, 16, 32];
const DET_ANCHORS = 2;
const NMS_IOU = 0.4;
const ALIGNED_SIZE = 112;

/** Where the five landmarks sit in the 112x112 aligned picture (InsightFace `arcface_dst`): left eye, right eye, nose, left and right mouth corner. */
export const ARCFACE_TEMPLATE: readonly number[] = [
    38.2946, 51.6963, 73.5318, 51.5014, 56.0252, 71.7366, 41.5493, 92.3655, 70.7299, 92.2041,
];

export interface DetectedFace {
    /** Left, top, right, bottom in pixels of the picture that was searched. */
    box: [number, number, number, number];
    /** The detector's confidence, 0..1. */
    score: number;
    /** Ten numbers: x and y of the five landmarks, in pixels of the picture that was searched. */
    landmarks: number[];
}

/**
 * The similarity transform (rotate, scale, move; no stretching) that carries the five detected landmarks closest (least squares) onto the
 * template: the same answer as skimage's `SimilarityTransform.estimate`, which InsightFace uses.
 */
export function estimateAlignment(landmarks: readonly number[], template: readonly number[] = ARCFACE_TEMPLATE): Affine {
    const n = landmarks.length / 2;
    let sx = 0, sy = 0, dx = 0, dy = 0;
    for (let i = 0; i < n; i++) {
        sx += landmarks[2 * i]; sy += landmarks[2 * i + 1];
        dx += template[2 * i]; dy += template[2 * i + 1];
    }
    sx /= n; sy /= n; dx /= n; dy /= n;
    // Treat each point as a complex number; the best scale-and-rotation is the complex number c that minimises |c * a - b|^2 over the centred points.
    let re = 0, im = 0, norm = 0;
    for (let i = 0; i < n; i++) {
        const ax = landmarks[2 * i] - sx;
        const ay = landmarks[2 * i + 1] - sy;
        const bx = template[2 * i] - dx;
        const by = template[2 * i + 1] - dy;
        re += ax * bx + ay * by;
        im += ax * by - ay * bx;
        norm += ax * ax + ay * ay;
    }
    if (!norm) throw new Error('The landmarks are all in one place');
    const a = re / norm;
    const b = im / norm;
    return [a, -b, dx - (a * sx - b * sy), b, a, dy - (b * sx + a * sy)];
}

/** The straightened 112x112 picture of a face. */
export function alignFace(image: RawImage, landmarks: readonly number[]): RawImage {
    return warpAffine(image, estimateAlignment(landmarks), ALIGNED_SIZE, ALIGNED_SIZE);
}

function toTensorData(image: RawImage, mean: number, std: number): Float32Array {
    const plane = image.width * image.height;
    const out = new Float32Array(plane * 3);
    const d = image.data;
    for (let i = 0; i < plane; i++) {
        out[i] = (d[i * 3] - mean) / std;
        out[plane + i] = (d[i * 3 + 1] - mean) / std;
        out[2 * plane + i] = (d[i * 3 + 2] - mean) / std;
    }
    return out;
}

/** Overlap of two boxes in InsightFace's convention (pixel edges count, hence the +1). */
function overlap(a: Float64Array, ia: number, b: Float64Array, ib: number): number {
    const xx1 = Math.max(a[ia * 5], b[ib * 5]);
    const yy1 = Math.max(a[ia * 5 + 1], b[ib * 5 + 1]);
    const xx2 = Math.min(a[ia * 5 + 2], b[ib * 5 + 2]);
    const yy2 = Math.min(a[ia * 5 + 3], b[ib * 5 + 3]);
    const w = Math.max(0, xx2 - xx1 + 1);
    const h = Math.max(0, yy2 - yy1 + 1);
    const inter = w * h;
    const areaA = (a[ia * 5 + 2] - a[ia * 5] + 1) * (a[ia * 5 + 3] - a[ia * 5 + 1] + 1);
    const areaB = (b[ib * 5 + 2] - b[ib * 5] + 1) * (b[ib * 5 + 3] - b[ib * 5 + 1] + 1);
    return inter / (areaA + areaB - inter);
}

/**
 * Turns SCRFD's raw outputs into faces. `outputs` are the nine tensors in model order: scores for strides 8, 16, 32, then box distances, then
 * landmark distances. Coordinates come back in the 640x640 input; callers divide by their resize scale.
 */
export function decodeScrfd(outputs: readonly Float32Array[], threshold: number): { boxes: Float64Array; kps: Float64Array; count: number } {
    const fmc = DET_STRIDES.length;
    const boxes: number[] = [];
    const kps: number[] = [];
    for (let idx = 0; idx < fmc; idx++) {
        const stride = DET_STRIDES[idx];
        const scores = outputs[idx];
        const bbox = outputs[idx + fmc];
        const points = outputs[idx + fmc * 2];
        const cells = DET_SIZE / stride;
        for (let i = 0; i < scores.length; i++) {
            if (scores[i] < threshold) continue;
            const cell = Math.floor(i / DET_ANCHORS);
            const cx = (cell % cells) * stride;
            const cy = Math.floor(cell / cells) * stride;
            boxes.push(cx - bbox[i * 4] * stride, cy - bbox[i * 4 + 1] * stride, cx + bbox[i * 4 + 2] * stride, cy + bbox[i * 4 + 3] * stride, scores[i]);
            for (let k = 0; k < 5; k++) kps.push(cx + points[i * 10 + 2 * k] * stride, cy + points[i * 10 + 2 * k + 1] * stride);
        }
    }
    const count = boxes.length / 5;
    // Best first, then drop every box that overlaps a better one too much.
    const order = Array.from({ length: count }, (_, i) => i).sort((a, b) => boxes[b * 5 + 4] - boxes[a * 5 + 4] || a - b);
    const all = Float64Array.from(boxes);
    const kept: number[] = [];
    for (const candidate of order) {
        if (kept.every(other => overlap(all, candidate, all, other) <= NMS_IOU)) kept.push(candidate);
    }
    const keptBoxes = new Float64Array(kept.length * 5);
    const keptKps = new Float64Array(kept.length * 10);
    kept.forEach((from, to) => {
        keptBoxes.set(all.subarray(from * 5, from * 5 + 5), to * 5);
        for (let k = 0; k < 10; k++) keptKps[to * 10 + k] = kps[from * 10 + k];
    });
    return { boxes: keptBoxes, kps: keptKps, count: kept.length };
}

export interface FaceEngineOptions {
    ort: OrtModule;
    detector: OrtSession;
    recognizer: OrtSession;
}

/** Finds faces and embeds them. One call at a time: callers queue. */
export class FaceEngine {
    private readonly ort: OrtModule;
    private readonly detector: OrtSession;
    private readonly recognizer: OrtSession;

    constructor(options: FaceEngineOptions) {
        this.ort = options.ort;
        this.detector = options.detector;
        this.recognizer = options.recognizer;
    }

    /** Faces in the picture, best first. `threshold` is the detector's own cut-off (InsightFace uses 0.5). */
    async detect(image: RawImage, threshold = 0.5): Promise<DetectedFace[]> {
        // Shrink to fit 640x640, keep the shape, pad right and bottom with black (InsightFace does the same).
        const ratio = image.height / image.width;
        const newHeight = ratio > 1 ? DET_SIZE : Math.trunc(DET_SIZE * ratio);
        const newWidth = ratio > 1 ? Math.trunc(DET_SIZE / ratio) : DET_SIZE;
        const scale = newHeight / image.height;
        const small = resizeBilinear(image, Math.max(1, newWidth), Math.max(1, newHeight));
        const canvas: RawImage = { width: DET_SIZE, height: DET_SIZE, data: new Uint8Array(DET_SIZE * DET_SIZE * 3) };
        for (let y = 0; y < small.height; y++) canvas.data.set(small.data.subarray(y * small.width * 3, (y + 1) * small.width * 3), y * DET_SIZE * 3);
        const input = new this.ort.Tensor('float32', toTensorData(canvas, 127.5, 128), [1, 3, DET_SIZE, DET_SIZE]);
        const result = await this.detector.run({ [this.detector.inputNames[0]]: input });
        const outputs = this.detector.outputNames.map(name => result[name].data);
        const { boxes, kps, count } = decodeScrfd(outputs, threshold);
        const faces: DetectedFace[] = [];
        for (let i = 0; i < count; i++) {
            faces.push({
                box: [boxes[i * 5] / scale, boxes[i * 5 + 1] / scale, boxes[i * 5 + 2] / scale, boxes[i * 5 + 3] / scale],
                score: boxes[i * 5 + 4],
                landmarks: Array.from(kps.subarray(i * 10, i * 10 + 10), value => value / scale),
            });
        }
        return faces;
    }

    /** The 512-number description of a face, length 1, and the straightened picture it was made from. */
    async embed(image: RawImage, face: DetectedFace): Promise<{ embedding: Float32Array; aligned: RawImage }> {
        const aligned = alignFace(image, face.landmarks);
        const input = new this.ort.Tensor('float32', toTensorData(aligned, 127.5, 127.5), [1, 3, ALIGNED_SIZE, ALIGNED_SIZE]);
        const result = await this.recognizer.run({ [this.recognizer.inputNames[0]]: input });
        const raw = result[this.recognizer.outputNames[0]].data;
        return { embedding: normalise(raw), aligned };
    }

    async release(): Promise<void> {
        await Promise.allSettled([this.detector.release?.(), this.recognizer.release?.()]);
    }
}

export function normalise(vector: ArrayLike<number>): Float32Array {
    let sum = 0;
    for (let i = 0; i < vector.length; i++) sum += vector[i] * vector[i];
    const norm = Math.sqrt(sum) || 1;
    const out = new Float32Array(vector.length);
    for (let i = 0; i < vector.length; i++) out[i] = vector[i] / norm;
    return out;
}

/** Where a landmark ends up after alignment (used to check the maths: the five points must land on the template). */
export function mapLandmarks(landmarks: readonly number[], matrix: Affine): number[] {
    const out: number[] = [];
    for (let i = 0; i < landmarks.length; i += 2) out.push(...applyAffine(matrix, landmarks[i], landmarks[i + 1]));
    return out;
}
