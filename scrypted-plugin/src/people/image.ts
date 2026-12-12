// Picture maths for People, on plain RGB pixel buffers. No dependencies at all (not the Scrypted SDK, not sharp), so it runs anywhere
// and the unit tests exercise it directly.
//
// The resize and the warp reproduce OpenCV on purpose: the face model was calibrated on pictures that OpenCV resized and warped
// (InsightFace's own pipeline), and a different resampling moves a face's numbers a little. `test/people-image.test.mjs` holds values
// measured from OpenCV itself.

/** An 8-bit RGB picture, row by row, 3 bytes per pixel. */
export interface RawImage {
    width: number;
    height: number;
    data: Uint8Array;
}

export function newImage(width: number, height: number): RawImage {
    return { width, height, data: new Uint8Array(width * height * 3) };
}

/** A rectangle in pixels: left, top, width, height. */
export interface PixelBox {
    x: number;
    y: number;
    w: number;
    h: number;
}

/** The part of `src` inside the box (clamped to the picture). Returns the cut-out and where its top-left corner was. */
export function cropImage(src: RawImage, box: PixelBox): { image: RawImage; x: number; y: number } {
    const x0 = Math.max(0, Math.floor(box.x));
    const y0 = Math.max(0, Math.floor(box.y));
    const x1 = Math.min(src.width, Math.ceil(box.x + box.w));
    const y1 = Math.min(src.height, Math.ceil(box.y + box.h));
    const width = Math.max(0, x1 - x0);
    const height = Math.max(0, y1 - y0);
    const image = newImage(width, height);
    for (let row = 0; row < height; row++) {
        const from = ((y0 + row) * src.width + x0) * 3;
        image.data.set(src.data.subarray(from, from + width * 3), row * width * 3);
    }
    return { image, x: x0, y: y0 };
}

const COEF_BITS = 11;
const COEF_ONE = 1 << COEF_BITS;

/** Round half away from zero for positive numbers, like OpenCV's cvRound for the values used here. */
function cvRound(value: number): number {
    return Math.floor(value + 0.5) | 0;
}

/**
 * Bilinear resize of an RGB picture, matching `cv2.resize(img, (w, h))` (INTER_LINEAR): pixel centres at half-pixel positions,
 * no smoothing when shrinking, 11-bit fixed-point weights. Exactly half size in both directions averages 2x2 blocks (OpenCV does the same).
 */
export function resizeBilinear(src: RawImage, width: number, height: number): RawImage {
    const out = newImage(width, height);
    if (width === src.width && height === src.height) {
        out.data.set(src.data);
        return out;
    }
    if (src.width === width * 2 && src.height === height * 2) {
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                for (let c = 0; c < 3; c++) {
                    const a = ((2 * y) * src.width + 2 * x) * 3 + c;
                    const b = a + src.width * 3;
                    out.data[(y * width + x) * 3 + c] = (src.data[a] + src.data[a + 3] + src.data[b] + src.data[b + 3] + 2) >> 2;
                }
            }
        }
        return out;
    }
    const scaleX = src.width / width;
    const scaleY = src.height / height;
    const x0 = new Int32Array(width);
    const x1 = new Int32Array(width);
    const wx = new Int32Array(width); // weight of the right-hand neighbour, 0..2048
    for (let x = 0; x < width; x++) {
        let fx = (x + 0.5) * scaleX - 0.5;
        let sx = Math.floor(fx);
        fx -= sx;
        if (sx < 0) { fx = 0; sx = 0; }
        if (sx >= src.width - 1) { fx = 0; sx = src.width - 1; }
        x0[x] = sx;
        x1[x] = Math.min(sx + 1, src.width - 1);
        wx[x] = cvRound(fx * COEF_ONE);
    }
    const rowA = new Int32Array(width * 3);
    const rowB = new Int32Array(width * 3);
    let haveA = -1;
    let haveB = -1;
    const horizontal = (sy: number, into: Int32Array): void => {
        const base = sy * src.width * 3;
        for (let x = 0; x < width; x++) {
            const a = base + x0[x] * 3;
            const b = base + x1[x] * 3;
            const w1 = wx[x];
            const w0 = COEF_ONE - w1;
            into[x * 3] = src.data[a] * w0 + src.data[b] * w1;
            into[x * 3 + 1] = src.data[a + 1] * w0 + src.data[b + 1] * w1;
            into[x * 3 + 2] = src.data[a + 2] * w0 + src.data[b + 2] * w1;
        }
    };
    for (let y = 0; y < height; y++) {
        let fy = (y + 0.5) * scaleY - 0.5;
        let sy = Math.floor(fy);
        fy -= sy;
        if (sy < 0) { fy = 0; sy = 0; }
        if (sy >= src.height - 1) { fy = 0; sy = src.height - 1; }
        const sy1 = Math.min(sy + 1, src.height - 1);
        const w1 = cvRound(fy * COEF_ONE);
        const w0 = COEF_ONE - w1;
        // Two source rows at a time; the next output row usually reuses one of them.
        if (haveA !== sy) {
            if (haveB === sy) { rowA.set(rowB); haveA = haveB; } else { horizontal(sy, rowA); haveA = sy; }
        }
        if (haveB !== sy1) { horizontal(sy1, rowB); haveB = sy1; }
        const dst = y * width * 3;
        for (let i = 0; i < width * 3; i++) {
            out.data[dst + i] = (rowA[i] * w0 + rowB[i] * w1 + (1 << 21)) >> 22;
        }
    }
    return out;
}

/** A 2x3 affine matrix [[a, b, tx], [c, d, ty]] stored row by row: maps a point (x, y) to (a x + b y + tx, c x + d y + ty). */
export type Affine = [number, number, number, number, number, number];

export function invertAffine(m: Affine): Affine {
    const det = m[0] * m[4] - m[1] * m[3];
    if (!det) throw new Error('The matrix cannot be inverted');
    const d = 1 / det;
    const a = m[4] * d;
    const b = -m[1] * d;
    const c = -m[3] * d;
    const e = m[0] * d;
    return [a, b, -(a * m[2] + b * m[5]), c, e, -(c * m[2] + e * m[5])];
}

export function applyAffine(m: Affine, x: number, y: number): [number, number] {
    return [m[0] * x + m[1] * y + m[2], m[3] * x + m[4] * y + m[5]];
}

/**
 * `cv2.warpAffine(src, m, (width, height))` with bilinear sampling and black outside the picture. `m` maps source points to output
 * points (the way InsightFace's alignment matrix does); it is inverted here. OpenCV 5 samples at the exact position (older 4.x
 * rounded it to 1/32 of a pixel); the reference embeddings were made with 5.
 */
export function warpAffine(src: RawImage, forward: Affine, width: number, height: number): RawImage {
    const out = newImage(width, height);
    const inv = invertAffine(forward);
    const sw = src.width;
    const sh = src.height;
    const px = src.data;
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const u = inv[0] * x + inv[1] * y + inv[2];
            const v = inv[3] * x + inv[4] * y + inv[5];
            const sx = Math.floor(u);
            const sy = Math.floor(v);
            const fx = u - sx;
            const fy = v - sy;
            const w00 = (1 - fx) * (1 - fy);
            const w01 = fx * (1 - fy);
            const w10 = (1 - fx) * fy;
            const w11 = fx * fy;
            const in0 = sx >= 0 && sx < sw;
            const in1 = sx + 1 >= 0 && sx + 1 < sw;
            const row0 = sy >= 0 && sy < sh;
            const row1 = sy + 1 >= 0 && sy + 1 < sh;
            const o = (y * width + x) * 3;
            for (let c = 0; c < 3; c++) {
                const value = (in0 && row0 ? px[(sy * sw + sx) * 3 + c] * w00 : 0) + (in1 && row0 ? px[(sy * sw + sx + 1) * 3 + c] * w01 : 0)
                    + (in0 && row1 ? px[((sy + 1) * sw + sx) * 3 + c] * w10 : 0) + (in1 && row1 ? px[((sy + 1) * sw + sx + 1) * 3 + c] * w11 : 0);
                out.data[o + c] = Math.floor(value + 0.5);
            }
        }
    }
    return out;
}

/** How coloured a picture is: the mean over pixels of (largest - smallest) colour value. Near 0 for night-vision (greyscale) frames. */
export function colourSpread(image: RawImage): number {
    const n = image.width * image.height;
    if (!n) return 0;
    let total = 0;
    const d = image.data;
    for (let i = 0; i < d.length; i += 3) {
        const r = d[i];
        const g = d[i + 1];
        const b = d[i + 2];
        total += Math.max(r, g, b) - Math.min(r, g, b);
    }
    return total / n;
}
