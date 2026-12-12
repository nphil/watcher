// Front Door (104): add object zone 'People' (Intersect, person only) so a person who touches the lower part of the
// picture counts. The two existing zones are Contain (whole box inside), which drops anyone standing at the door.
// Also: Scrypted iPhone notifier (226) stops sending its own "Animal" push (animal alerts come from Home Assistant only).
// Logs old -> new to docs/detector-changes.md. Revert: zones back to ["Front Door","Front Yard"]; add "Animal" back on 226.
process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
import { connectScryptedClient } from '@scrypted/client';
import fs from 'node:fs';
const sdk = await connectScryptedClient({ baseUrl: process.env.SCRYPTED_URL || 'https://192.168.1.69:10443', pluginId: '@scrypted/core', username: process.env.SCRYPTED_USER, password: process.env.SCRYPTED_PASS });
const LOG = new URL('../../docs/detector-changes.md', import.meta.url);
const device = id => {
  const d = sdk.systemManager.getDeviceById(id);
  const get = async k => (await d.getSettings()).find(s => s.key === k);
  const set = async (k, v, note) => {
    const o = (await get(k))?.value;
    if (JSON.stringify(o) === JSON.stringify(v)) { console.log('same', k); return; }
    await d.putSetting(k, v);
    fs.appendFileSync(LOG, `| ${new Date().toISOString()} | ${d.name} (${id}) | \`${k}\` | \`${JSON.stringify(o)}\` | \`${JSON.stringify(v)}\` | ${note} |\n`);
    console.log('set', k, JSON.stringify(o)?.slice(0, 90), '->', JSON.stringify(v).slice(0, 120));
    await new Promise(r => setTimeout(r, 1500));
  };
  return { get, set };
};

const O = 'objectdetectionplugin:134:';
const cam = device('104');
const yard = await cam.get(O + 'zone-Front Yard');
const zones = (await cam.get(O + 'zones')).value || [];
if (!zones.includes('People')) await cam.set(O + 'zones', [...zones, 'People'], 'Front Door: add object zone People. Revert: zones back to ["Front Door","Front Yard"]');
await cam.set(O + 'zone-People', yard.value, 'People polygon = same area as Front Yard (lower ~40% of the picture)');
await cam.set(O + 'zoneinfo-type-People', 'Intersect', 'People zone: touching counts (Front Door and Front Yard stay Contain)');
await cam.set(O + 'zoneinfo-classes-People', ['person'], 'People zone: person only, so vehicles and animals keep the old rule');
for (const k of ['zones', 'zone-People', 'zoneinfo-type-People', 'zoneinfo-filterMode-People', 'zoneinfo-classes-People', 'zoneinfo-type-Front Yard', 'zoneinfo-type-Front Door']) {
  const s = await cam.get(O + k); console.log('readback 104', k, s ? JSON.stringify(s.value).slice(0, 160) : 'MISSING');
}

const phone = device('226');
const cur = (await phone.get('defaultNotifications')).value || [];
await phone.set('defaultNotifications', cur.filter(x => x !== 'Animal'), 'Scrypted iPhone push: Animal off (animal alerts come from Home Assistant). Revert: add "Animal" back');
console.log('readback 226', JSON.stringify((await phone.get('defaultNotifications')).value));
sdk.disconnect(); setTimeout(() => process.exit(0), 300);
