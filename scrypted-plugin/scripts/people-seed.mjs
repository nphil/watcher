// Enrols people from a folder of photos into a running Watcher plugin (People). Run it once by hand, after the plugin is deployed and the
// face models have downloaded (the first call downloads them: allow a minute or two).
//
//   node scripts/people-seed.mjs --dir <seed folder> --url <plugin address> --key <API key> [--dry-run]
//
//   --dir   a folder with `seed.json` and the pictures it names (see below)
//   --url   the plugin's address, e.g. https://scrypted.example:10443/endpoint/@nphil/watcher/public
//   --key   the plugin's API key (Scrypted > Watcher > Settings), or the WATCHER_API_KEY environment variable
//
// seed.json: { "version": 1, "people": [ { "name": "Jane", "photos": [ { "key": "<stable id>", "file": "crops/a.jpg", "camera": "front_door", "takenAt": 1700000000000 } ] } ] }
//   `key` makes the import repeatable: a photo whose key was imported before is skipped. `camera` (our camera key) and `takenAt` (milliseconds since 1970) are optional.
//
// The pictures go over the plugin's own API, so the script needs no access to the plugin's disk. Each photo goes through the same checks as a
// face taught in the panel (a clear, big enough, daylight face); the script says which ones were turned away and why. Nothing is deleted.

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { dir: { type: 'string' }, url: { type: 'string' }, key: { type: 'string' }, 'dry-run': { type: 'boolean', default: false } } });
const key = values.key ?? process.env.WATCHER_API_KEY;
if (!values.dir || !values.url || (!key && !values['dry-run'])) {
    console.error('usage: node scripts/people-seed.mjs --dir <seed folder> --url <plugin address> --key <API key> [--dry-run]');
    process.exit(2);
}

const seed = JSON.parse(await readFile(join(values.dir, 'seed.json'), 'utf8'));
if (seed.version !== 1 || !Array.isArray(seed.people)) throw new Error('seed.json is not a version 1 seed file');
const endpoint = values.url.replace(/\/+$/, '') + '/people/import/photo';

const tally = { added: 0, skipped: 0, refused: {}, failed: 0 };
for (const person of seed.people) {
    for (const photo of person.photos) {
        if (values['dry-run']) {
            console.log(`would import ${photo.file} as ${person.name}`);
            continue;
        }
        const image = (await readFile(join(values.dir, photo.file))).toString('base64');
        const response = await fetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Watcher-Key': key },
            body: JSON.stringify({ name: person.name, key: photo.key, image, camera: photo.camera ?? null, takenAt: photo.takenAt }),
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok) {
            tally.failed++;
            console.error(`${photo.file}: HTTP ${response.status} ${result.error ?? ''}`);
        } else if (result.ok) {
            tally.added++;
        } else if (result.skipped) {
            tally.skipped++;
        } else {
            tally.refused[result.reason] = (tally.refused[result.reason] ?? 0) + 1;
            console.log(`${person.name}: ${photo.file} not used (${result.reason})`);
        }
    }
}
console.log(values['dry-run'] ? 'dry run: nothing sent' : `added ${tally.added}, already there ${tally.skipped}, turned away ${JSON.stringify(tally.refused)}, failed ${tally.failed}`);
