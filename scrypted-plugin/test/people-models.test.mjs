import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { MODEL_SPECS, ensureModels, modelsDir } from '../src/people/models.ts';

const bytes = Buffer.from('pretend this is a neural network');
const spec = { file: 'tiny.onnx', sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length, urls: ['https://bad.example/tiny', 'https://good.example/tiny'] };
const body = content => new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(content)); controller.close(); } });

async function withDir(work) {
    const dir = await mkdtemp(join(tmpdir(), 'people-models-'));
    try {
        await work(dir);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
}

test('the model list names the licence-bound files by checksum, with a second place to get each from', () => {
    assert.deepEqual(MODEL_SPECS.map(model => model.file), ['det_10g.onnx', 'w600k_r50.onnx']);
    for (const model of MODEL_SPECS) {
        assert.match(model.sha256, /^[0-9a-f]{64}$/);
        assert.ok(model.urls.length >= 2);
    }
});

test('a model is downloaded once, checked against its checksum, and not downloaded again', async () => {
    await withDir(async dir => {
        const asked = [];
        const fetcher = async url => {
            asked.push(url);
            return url.startsWith('https://bad') ? { ok: false, status: 404, body: null } : { ok: true, status: 200, body: body(bytes) };
        };
        const paths = await ensureModels(dir, fetcher, () => {}, [spec]);
        assert.deepEqual(asked, spec.urls, 'the first place failed, the second worked');
        assert.deepEqual(await readFile(paths['tiny.onnx']), bytes);
        await ensureModels(dir, fetcher, () => {}, [spec]);
        assert.equal(asked.length, 2, 'already there and intact: no new download');
        assert.deepEqual(await readdir(modelsDir(dir)), ['tiny.onnx'], 'no leftover partial file');
    });
});

test('a file with the wrong content is refused and never kept; a damaged copy is fetched again', async () => {
    await withDir(async dir => {
        const wrong = async () => ({ ok: true, status: 200, body: body(Buffer.from('pretend this is a n3ural network')) });
        await assert.rejects(ensureModels(dir, wrong, () => {}, [spec]), /downloaded file is wrong/);
        assert.equal(existsSync(join(modelsDir(dir), 'tiny.onnx')), false);
        assert.deepEqual(await readdir(modelsDir(dir)), []);
        await writeFile(join(modelsDir(dir), 'tiny.onnx'), 'damaged');
        const good = async () => ({ ok: true, status: 200, body: body(bytes) });
        await ensureModels(dir, good, () => {}, [spec]);
        assert.deepEqual(await readFile(join(modelsDir(dir), 'tiny.onnx')), bytes);
    });
});
