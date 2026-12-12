// Builds the face engine from the model files in the data folder (downloading them first when they are missing).

import { readFile } from 'node:fs/promises';

import { FaceEngine } from './faces';
import { DETECTOR_FILE, RECOGNIZER_FILE, ensureModels } from './models';
import type { Fetcher } from './models';
import { loadOrt, openSession } from './ort';

export interface EngineLoadOptions {
    dataDir: string;
    /** The host's own `require` (webpack must not bundle the runtime). */
    requireModule: (name: string) => unknown;
    threads?: number;
    fetcher?: Fetcher;
    log?: (message: string) => void;
}

export async function loadFaceEngine(options: EngineLoadOptions): Promise<FaceEngine> {
    const paths = await ensureModels(options.dataDir, options.fetcher, options.log);
    const ort = loadOrt(options.requireModule, options.threads ?? 3);
    const [detector, recognizer] = await Promise.all([readFile(paths[DETECTOR_FILE]), readFile(paths[RECOGNIZER_FILE])]);
    return new FaceEngine({ ort, detector: await openSession(ort, detector), recognizer: await openSession(ort, recognizer) });
}
