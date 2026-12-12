// Reading and writing pictures with `sharp` (which the plugin already ships with). The host passes its own `require`, so this file never
// names a host: the Scrypted plugin, the seed script and a standalone service all use it the same way.

import type { RawImage } from './image';
import type { ImageCodec } from './types';

interface SharpInstance {
    removeAlpha(): SharpInstance;
    raw(): SharpInstance;
    jpeg(options: { quality: number }): SharpInstance;
    toBuffer(options: { resolveWithObject: true }): Promise<{ data: Buffer; info: { width: number; height: number; channels: number } }>;
    toBuffer(): Promise<Buffer>;
}

type SharpModule = (input: Uint8Array, options?: { raw: { width: number; height: number; channels: 3 } }) => SharpInstance;

/** 1-, 3- or 4-channel pixels to RGB. */
function toRgb(data: Uint8Array, channels: number, pixels: number): Uint8Array {
    if (channels === 3) return data;
    const out = new Uint8Array(pixels * 3);
    for (let i = 0; i < pixels; i++) {
        for (let c = 0; c < 3; c++) out[i * 3 + c] = data[i * channels + (channels >= 3 ? c : 0)];
    }
    return out;
}

export function createSharpCodec(requireModule: (name: string) => unknown): ImageCodec {
    const sharp = requireModule('sharp') as SharpModule;
    return {
        async decode(bytes) {
            const { data, info } = await sharp(bytes).removeAlpha().raw().toBuffer({ resolveWithObject: true });
            return { width: info.width, height: info.height, data: toRgb(data, info.channels, info.width * info.height) };
        },
        async encodeJpeg(image: RawImage, quality) {
            return sharp(image.data, { raw: { width: image.width, height: image.height, channels: 3 } }).jpeg({ quality }).toBuffer();
        },
    };
}
