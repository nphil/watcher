import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const folder = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'people');

test('the People core never imports the Scrypted SDK, the rest of the plugin or the host require', async () => {
    const files = (await readdir(folder)).filter(name => name.endsWith('.ts'));
    assert.ok(files.length >= 10);
    for (const name of files) {
        const source = await readFile(join(folder, name), 'utf8');
        const imports = [...source.matchAll(/^\s*(?:import|export)\b[^;]*?from\s+['"]([^'"]+)['"]/gms)].map(match => match[1]);
        for (const specifier of imports) {
            assert.ok(specifier.startsWith('./') || specifier.startsWith('node:'), `${name} imports ${specifier}`);
        }
        assert.doesNotMatch(source, /@scrypted|sdkFix|__non_webpack_require__/, `${name} mentions the host`);
    }
});
