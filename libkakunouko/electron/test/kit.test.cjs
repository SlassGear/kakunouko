const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdtempSync, rmSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Kit } = require('../src/kit.cjs');

const root = path.resolve(__dirname, '../../..');
const temp = mkdtempSync(path.join(os.tmpdir(), 'kakunouko-'));
const program = process.env.KAKUNOUKO ?? path.join(temp, process.platform === 'win32' ? 'k.exe' : 'k');
if (!process.env.KAKUNOUKO) execFileSync('go', ['build', '-o', program, './cmd/kakunouko'], { cwd: root });
process.env.SLASSGEAR_HOME = path.join(temp, '数据 a');
const open = lock => Kit.open({ program, lock: path.join(root, 'examples', lock), version: '1.0.0' });
test.after(() => rmSync(temp, { recursive: true, force: true }));

test('calls, errors, cancelling and closing', async () => {
  const kit = await open('rift-frame.components.json');
  assert.equal(kit.info.app, 'rift-frame');
  const [a, b] = await Promise.all([kit.call('status', { feature: 'h3-comfyui' }), kit.call('locations.get')]);
  assert.ok(a.length > 1 && b.models[0].path);
  await assert.rejects(kit.call('path', { component: 'toonout' }), { key: 'component.notReady' });
  // The model folder must not be the user's own.
  await kit.call('locations.set', { kind: 'models', path: path.join(temp, 'models'), keep: false });
  await kit.call('mirrors.set', { models: 'http://127.0.0.1:1/', packs: 'http://127.0.0.1:1/' });
  await assert.rejects(kit.call('install', { feature: 'h3-comfyui' }, { signal: AbortSignal.abort() }), error => ['cancelled', 'network.allFailed', 'disk.full'].includes(error.key));
  const left = kit.call('checkup', { feature: 'h3-comfyui' }).catch(error => error.key);
  await kit.close();
  assert.ok(['cancelled', 'kit.gone'].includes(await left) || Array.isArray(await left));
  await assert.rejects(kit.call('usage'), { key: 'kit.gone' });
});

test('opening fails with a reason', async () => {
  await assert.rejects(open('release-payload.json'), { key: 'lock.invalid' });
  await assert.rejects(Kit.open({ program: path.join(temp, 'none'), lock: 'x', version: '1' }), { key: 'kit.gone' });
});
