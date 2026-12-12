// The two face models are NOT shipped with the plugin (InsightFace's pretrained models are free for research and non-commercial use only).
// They are downloaded once, on first use, into `<data folder>/people-models/` and checked against a fixed SHA-256 before they are trusted.

import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { finished } from 'node:stream/promises';

export interface ModelSpec {
    file: string;
    sha256: string;
    bytes: number;
    /** Tried in order; every one serves the identical file (the checksum decides). */
    urls: string[];
}

export const MODEL_SPECS: ModelSpec[] = [
    {
        file: 'det_10g.onnx',
        sha256: '5838f7fe053675b1c7a08b633df49e7af5495cee0493c7dcf6697200b85b5b91',
        bytes: 16_923_827,
        urls: [
            'https://huggingface.co/public-data/insightface/resolve/main/models/buffalo_l/det_10g.onnx',
            'https://huggingface.co/immich-app/buffalo_l/resolve/main/detection/model.onnx',
        ],
    },
    {
        file: 'w600k_r50.onnx',
        sha256: '4c06341c33c2ca1f86781dab0e829f88ad5b64be9fba56e56bc9ebdefc619e43',
        bytes: 174_383_860,
        urls: [
            'https://huggingface.co/public-data/insightface/resolve/main/models/buffalo_l/w600k_r50.onnx',
            'https://huggingface.co/immich-app/buffalo_l/resolve/main/recognition/model.onnx',
        ],
    },
];

export const DETECTOR_FILE = MODEL_SPECS[0].file;
export const RECOGNIZER_FILE = MODEL_SPECS[1].file;

export interface FetchedBody {
    ok: boolean;
    status: number;
    body: ReadableStream<Uint8Array> | null;
}

export type Fetcher = (url: string) => Promise<FetchedBody>;

export function modelsDir(dataDir: string): string {
    return join(dataDir, 'people-models');
}

async function sha256OfFile(path: string): Promise<string> {
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(path)) hash.update(chunk);
    return hash.digest('hex');
}

async function present(path: string, spec: ModelSpec): Promise<boolean> {
    try {
        return (await stat(path)).size === spec.bytes && (await sha256OfFile(path)) === spec.sha256;
    } catch {
        return false;
    }
}

async function downloadTo(url: string, part: string, spec: ModelSpec, fetcher: Fetcher): Promise<void> {
    const response = await fetcher(url);
    if (!response.ok || !response.body) throw new Error(`${url}: HTTP ${response.status}`);
    const hash = createHash('sha256');
    const out = createWriteStream(part);
    let size = 0;
    try {
        const reader = response.body.getReader();
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            hash.update(value);
            size += value.length;
            if (!out.write(value)) await once(out, 'drain');
        }
        out.end();
        await finished(out);
    } catch (error) {
        out.destroy();
        throw error;
    }
    const digest = hash.digest('hex');
    if (size !== spec.bytes || digest !== spec.sha256) {
        throw new Error(`${spec.file}: downloaded file is wrong (${size} bytes, sha256 ${digest.slice(0, 12)}…); expected ${spec.sha256.slice(0, 12)}…`);
    }
}

/** Makes sure both model files are in `<dataDir>/people-models/`, downloading what is missing or damaged. Returns their paths. */
export async function ensureModels(
    dataDir: string,
    fetcher: Fetcher = url => fetch(url),
    log: (message: string) => void = () => {},
    specs: ModelSpec[] = MODEL_SPECS,
): Promise<Record<string, string>> {
    const dir = modelsDir(dataDir);
    await mkdir(dir, { recursive: true });
    const paths: Record<string, string> = {};
    for (const spec of specs) {
        const path = join(dir, spec.file);
        paths[spec.file] = path;
        if (await present(path, spec)) continue;
        const part = `${path}.part`;
        const failures: string[] = [];
        let done = false;
        for (const url of spec.urls) {
            try {
                log(`People: downloading ${spec.file} (${Math.round(spec.bytes / 1e6)} MB)`);
                await downloadTo(url, part, spec, fetcher);
                await rename(part, path);
                done = true;
                break;
            } catch (error) {
                failures.push(error instanceof Error ? error.message : String(error));
                await rm(part, { force: true });
            }
        }
        if (!done) throw new Error(`could not download ${spec.file}: ${failures.join('; ')}`);
    }
    return paths;
}
