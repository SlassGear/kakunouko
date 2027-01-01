const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const list = require('../nsis/installed-files.cjs');
const { foreignIn } = require('../src/program-folder.cjs');

test('the list names every file, then the folders from the inside out', async t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'list-')), app = path.join(temp, 'app');
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const write = (...parts) => { const file = path.join(temp, ...parts); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, 'x\n'); };
  write('app/Tool.exe');
  write('app/resources/studio/部件/a.txt');
  fs.mkdirSync(path.join(temp, 'installer'));
  fs.writeFileSync(path.join(temp, 'installer/earlier-files.txt'), '# from 1.0.0 until 1.2.3\nTool.exe\nresources/presets/old.png\n');
  const run = platform => list({ appOutDir: app, electronPlatformName: platform, packager: { projectDir: temp } });
  await run('linux');
  assert.equal(fs.existsSync(path.join(app, 'resources/installed-files.txt')), false);
  await run('win32');
  const byKind = (a, b) => (a === 'Tool.exe' ? -1 : b === 'Tool.exe' ? 1 : 0); // Who reads the folder decides about the order of its files.
  assert.deepEqual(fs.readFileSync(path.join(app, 'resources/installed-files.txt'), 'utf16le').split('\n').toSorted(byKind), ['Tool.exe', 'resources\\studio\\部件\\a.txt',
    'resources\\installed-files.txt', 'resources\\earlier-files.txt', 'resources\\app-update.yml', 'resources\\elevate.exe',
    'resources\\studio\\部件\\', 'resources\\studio\\', 'resources\\', '']);
  assert.deepEqual(fs.readFileSync(path.join(app, 'resources/earlier-files.txt'), 'utf16le').split('\n'), ['# from 1.0.0 until 1.2.3', 'Tool.exe', 'resources\\presets\\old.png',
    'resources\\installed-files.txt', 'resources\\earlier-files.txt', 'resources\\app-update.yml', 'resources\\elevate.exe', 'resources\\presets\\', 'resources\\', '']);
  // Another version without a list must not come back while somebody keeps things in the folder.
  const program = path.join(app, 'Tool.exe'), names = version => foreignIn(program, { version }).map(file => path.relative(app, file)).sort();
  write('app/Uninstall Tool.exe');
  write('app/resources/studio/__pycache__/a.pyc');
  assert.deepEqual(names('1.2.3'), []);
  write('app/songs/a.mp3');
  write('app/resources/studio/b.txt');
  assert.deepEqual(names('1.2.3'), [path.join('resources', 'studio', 'b.txt'), 'songs']);
  assert.deepEqual(names('0.9.0').length, 2);
  for (const safe of ['1.2.4', '1.10.0', '2.0.0', undefined]) assert.deepEqual(names(safe), []);
  for (const wrong of ['../other.txt', 'C:\\x', '\\x', 'a\\..\\b', 'a\\', 'songs/*']) {
    fs.writeFileSync(path.join(temp, 'installer/earlier-files.txt'), `# from 1.0.0 until 1.2.3\n${wrong}\n`);
    await assert.rejects(run('win32'), /cannot handle/, wrong);
  }
  fs.writeFileSync(path.join(temp, 'installer/earlier-files.txt'), 'a.txt\n');
  await assert.rejects(run('win32'), /must begin with/);
});
