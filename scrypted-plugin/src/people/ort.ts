// The small part of ONNX Runtime that People uses, described here so nothing else has to import its (large) typings, and the
// loader that picks it up at run time.
//
// The runtime is `onnxruntime-web`: ONNX Runtime compiled to WebAssembly, which runs on any CPU in plain Node with no native
// download and no GPU libraries. (The native `onnxruntime-node` package downloads a few hundred MB of GPU libraries while it installs
// and a failed install would stop the whole plugin from loading.) Speed on this server: about half a second per face with 4 threads.

export interface OrtTensor {
    readonly data: Float32Array;
    readonly dims: readonly number[];
}

export interface OrtSession {
    readonly inputNames: readonly string[];
    readonly outputNames: readonly string[];
    run(feeds: Record<string, OrtTensor>): Promise<Record<string, OrtTensor>>;
    release?(): Promise<void>;
}

export interface OrtModule {
    Tensor: new (type: 'float32', data: Float32Array, dims: number[]) => OrtTensor;
    InferenceSession: {
        create(model: Uint8Array, options?: Record<string, unknown>): Promise<OrtSession>;
    };
    env: { wasm: { numThreads?: number } };
}

/** Pin: the version the plugin's package.json asks for, and the one the speed and parity numbers in the README were measured with. */
export const ORT_PACKAGE = 'onnxruntime-web';

/** Loads the runtime through `requireModule` (the host's own `require`: webpack must not bundle it). */
export function loadOrt(requireModule: (name: string) => unknown, threads: number): OrtModule {
    const ort = requireModule(ORT_PACKAGE) as OrtModule;
    ort.env.wasm.numThreads = Math.max(1, Math.floor(threads));
    return ort;
}

/** Opens one model file's bytes as a session on the CPU (WebAssembly) backend. */
export function openSession(ort: OrtModule, model: Uint8Array): Promise<OrtSession> {
    return ort.InferenceSession.create(model, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
}
