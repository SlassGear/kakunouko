const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const tools = require('../lib/tools.cjs');
const { install } = require('../lib/updates.cjs');

const linux = { skip: process.platform !== 'linux' };
function folder(t) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'hangar-unit-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  return temp;
}
const write = (file, text = '', mode = 0o644) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text, { mode }); return file; };

test('tools: installed, uninstalled, on a missing disk, and unreadable entries', t => {
  const root = folder(t);
  assert.deepEqual(tools.listTools(root), []);
  const entry = (app, program, more = {}) => write(path.join(root, 'apps', `${app}.json`),
    JSON.stringify({ schema_version: 1, app, path: program, lock: path.join(root, 'x.json'), versions: [{ version: '2.0.0' }, { version: '1.0.0' }], ...more }));
  entry('here', write(path.join(root, 'tools/here/Tool')));
  entry('removed', path.join(root, 'tools/removed/Tool'));
  entry('disk', path.join(root, 'media/disk/tools/Tool'));
  entry('other-name', path.join(root, 'tools/here/Tool'), { app: 'here' });
  entry('relative', 'Tool');
  write(path.join(root, 'apps/broken.json'), '{');
  assert.deepEqual(tools.listTools(root).map(x => [x.app, x.version, x.connected]), [['disk', '2.0.0', false], ['here', '2.0.0', true]]);
});

test('the shared folder is where kakunouko has it', () => {
  assert.equal(tools.sharedRoot({ SLASSGEAR_HOME: path.resolve('/a/b') }), path.resolve('/a/b'));
  if (process.platform !== 'linux') return;
  assert.equal(tools.sharedRoot({ XDG_DATA_HOME: '/data' }), '/data/slassgear');
  assert.equal(tools.sharedRoot({ XDG_DATA_HOME: 'data' }), path.join(os.homedir(), '.local/share/slassgear'));
});

test('only features of this platform', t => {
  const file = write(path.join(folder(t), 'lock.json'), JSON.stringify({
    components: [{ id: 'a', platform: 'any' }, { id: 'w', platform: 'windows-x64' }, { id: 'l', platform: 'linux-x64' }],
    features: [{ id: 'both', components: ['a'] }, { id: 'win', components: ['a', 'w'] }, { id: 'lin', components: ['l'] }],
  }));
  assert.deepEqual(tools.featuresOf(file, 'linux-x64'), ['both', 'lin']);
  assert.deepEqual(tools.featuresOf(file, 'windows-x64'), ['both', 'win']);
});

test('another tool does not see our own AppImage', () => {
  const env = { APPIMAGE: '/a/K.AppImage', APPDIR: '/tmp/.mount_K', ARGV0: 'K', OWD: '/a', HOME: '/home/x',
    PATH: '/tmp/.mount_K/usr/bin:/usr/bin', LD_LIBRARY_PATH: '/tmp/.mount_K/usr/lib:', URL: 'http://localhost:1' };
  assert.deepEqual(tools.cleanEnvironment(env), { HOME: '/home/x', PATH: '/usr/bin', URL: 'http://localhost:1' });
});

test('the lock inside an AppImage is taken out once per version', linux, async t => {
  const temp = folder(t), cache = path.join(temp, 'cache'), program = path.join(temp, 'T.AppImage');
  fs.writeFileSync(program, 'ELF     AI\u0002', { mode: 0o755 }); // Marked as one, but it cannot run.
  const tool = { app: 'x', path: program, lock: '/tmp/.mount_gone/resources/components.json', connected: true };
  await assert.rejects(tools.lockOf({ ...tool, connected: false }, cache), { key: 'tool.lockMissing' });
  await assert.rejects(tools.lockOf({ ...tool, lock: '/gone/components.json' }, cache), { key: 'tool.lockMissing' });
  await assert.rejects(tools.lockOf(tool, cache), { key: 'tool.lockMissing' }); // Does not run.
  assert.deepEqual(fs.readdirSync(cache), []);
  const real = process.env.APPIMAGE_FOR_TEST;
  if (!real) return;
  const own = { app: 'x', path: real, lock: '/tmp/.mount_gone/resources/components.json', connected: true };
  const kept = await tools.lockOf(own, cache);
  assert.equal(JSON.parse(fs.readFileSync(kept, 'utf8')).schema, 'slassgear.components');
  const { ino } = fs.statSync(kept);
  assert.equal(await tools.lockOf(own, cache), kept);
  assert.equal(fs.statSync(kept).ino, ino);
  assert.deepEqual(fs.readdirSync(cache), [path.basename(kept)]);
});

test('which installs can be updated', t => {
  const temp = folder(t);
  if (process.platform === 'win32') {
    const program = write(path.join(temp, 'Tool.exe'));
    assert.equal(tools.targetOf(program), '');
    write(path.join(temp, 'Uninstall Tool.exe'));
    assert.equal(tools.targetOf(program), 'windows-x64-nsis');
  } else {
    assert.equal(tools.targetOf('/a/Tool.AppImage'), 'linux-x64-appimage');
    assert.equal(tools.targetOf('/a/tool'), '');
  }
});

test('a running program is seen, and its file is replaced under the same name', linux, async t => {
  const temp = folder(t), program = path.join(temp, 'T.AppImage');
  fs.copyFileSync('/usr/bin/sleep', program);
  fs.chmodSync(program, 0o755);
  assert.equal(tools.isRunning(program), false);
  const child = spawn(program, ['30'], { stdio: 'ignore' });
  await new Promise(resolve => child.once('spawn', resolve));
  assert.equal(tools.isRunning(program), true);
  child.kill();
  await new Promise(resolve => child.once('close', resolve));
  assert.equal(tools.isRunning(program), false);

  await install({ path: program }, write(path.join(temp, 'new/file'), 'new'));
  assert.equal(fs.readFileSync(program, 'utf8'), 'new');
  assert.equal(fs.statSync(program).mode & 0o111, 0o111);
  await assert.rejects(install({ path: program }, path.join(temp, 'missing')));
  assert.equal(fs.readFileSync(program, 'utf8'), 'new');
  assert.deepEqual(fs.readdirSync(temp).sort(), ['T.AppImage', 'new']);
  if (process.getuid() === 0) return;
  fs.chmodSync(temp, 0o555);
  try {
    await assert.rejects(install({ path: program }, path.join(temp, 'new/file')), { key: 'file.denied' });
  } finally {
    fs.chmodSync(temp, 0o755);
  }
});
