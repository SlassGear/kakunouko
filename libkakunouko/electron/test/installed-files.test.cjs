const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const list = require('../nsis/installed-files.cjs');

test('the list names every file, then the folders from the inside out', async t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'list-')), app = path.join(temp, 'app');
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const write = (...parts) => { const file = path.join(temp, ...parts); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, 'x\n'); };
  write('app/Tool.exe');
  write('app/resources/studio/部件/a.txt');
  fs.mkdirSync(path.join(temp, 'installer'));
  fs.writeFileSync(path.join(temp, 'installer/earlier-files.txt'), 'resources/presets/old.png\n');
  const run = platform => list({ appOutDir: app, electronPlatformName: platform, packager: { projectDir: temp } });
  await run('linux');
  assert.equal(fs.existsSync(path.join(app, 'resources/installed-files.txt')), false);
  await run('win32');
  const byKind = (a, b) => (a === 'Tool.exe' ? -1 : b === 'Tool.exe' ? 1 : 0); // Who reads the folder decides about the order of its files.
  assert.deepEqual(fs.readFileSync(path.join(app, 'resources/installed-files.txt'), 'utf16le').split('\n').toSorted(byKind), ['Tool.exe', 'resources\\studio\\部件\\a.txt',
    'resources\\installed-files.txt', 'resources\\app-update.yml', 'resources\\elevate.exe', 'resources\\presets\\old.png',
    'resources\\studio\\部件\\', 'resources\\studio\\', 'resources\\presets\\', 'resources\\', '']);
  for (const wrong of ['../other.txt', 'C:\\x', '\\x', 'a\\..\\b', 'a\\', 'songs/*']) {
    fs.writeFileSync(path.join(temp, 'installer/earlier-files.txt'), `${wrong}\n`);
    await assert.rejects(run('win32'), /cannot handle/, wrong);
  }
});
