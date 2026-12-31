const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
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

test('a tool in the root of a disk that is not connected', linux, t => {
  const base = path.join(folder(t), 'media'), away = file => tools.awayDisk(path.join(base, file), [base], 'me');
  for (const dir of ['empty', 'there/Other', 'me/there/Other', 'me/empty']) fs.mkdirSync(path.join(base, dir), { recursive: true });
  for (const [file, want] of Object.entries({
    'gone/T.AppImage': true, 'empty/T.AppImage': true, 'there/T.AppImage': false, 'there/Tool/T.AppImage': false,
    'me/gone/T.AppImage': true, 'me/empty/T.AppImage': true, 'me/there/T.AppImage': false, 'me/there/Tool/T.AppImage': false,
  })) assert.equal(away(file), want, file);
  assert.equal(away('../elsewhere/T.AppImage'), false);

  const root = folder(t);
  write(path.join(root, 'apps/x.json'), JSON.stringify({ app: 'x', path: path.join(base, 'gone/T.AppImage'), lock: '/x' }));
  assert.deepEqual(tools.listTools(root), []);
  assert.deepEqual(tools.listTools(root, () => true).map(x => x.connected), [false]);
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
    features: [{ id: 'both', components: ['a'] }, { id: 'win', components: ['a', 'w'] }, { id: 'lin', components: ['l'], title: { 'zh-CN': '林', en: 'Lin' } }],
  }));
  assert.deepEqual(tools.featuresOf(file, 'linux-x64'), [{ id: 'both', title: undefined }, { id: 'lin', title: { 'zh-CN': '林', en: 'Lin' } }]);
  assert.deepEqual(tools.featuresOf(file, 'windows-x64'), ['both', 'win'].map(id => ({ id, title: undefined })));
});

test('features for a single file are left out when another feature has it', t => {
  const file = write(path.join(folder(t), 'lock.json'), JSON.stringify({
    components: ['a', 'b', 'c'].map(id => ({ id, platform: 'any' })),
    features: [{ id: 'model', components: ['a', 'b'] }, { id: 'a-only', components: ['a'] }, { id: 'c-only', components: ['c'] }, { id: 'a', components: ['a'] }],
  }));
  assert.deepEqual(tools.featuresOf(file).map(f => f.id), ['model', 'c-only', 'a']);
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
  await assert.rejects(tools.lockOf(tool, cache), /Command failed|spawn/); // It was asked.
  await assert.rejects(tools.lockOf(tool, cache, { extract: false }), /is inside/);
  await assert.rejects(tools.lockOf({ ...tool, lock: '/tmp/.mount_gone/resources/../../../x.json' }, cache), /not a plain path/);
  fs.writeFileSync(program, 'ELF     AI\u0001', { mode: 0o755 }); // Type 1 would start the tool instead.
  await assert.rejects(tools.lockOf(tool, cache), /is missing/);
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
  fs.copyFileSync('/bin/sh', program);
  fs.chmodSync(program, 0o755);
  assert.equal(await tools.isRunning(program), false);
  const child = spawn(program, ['-c', 'read _'], { stdio: ['pipe', 'ignore', 'ignore'] });
  await new Promise(resolve => child.once('spawn', resolve));
  assert.equal(await tools.isRunning(program), true);
  child.kill();
  await new Promise(resolve => child.once('close', resolve));
  assert.equal(await tools.isRunning(program), false);

  const sha512 = createHash('sha512').update('new').digest('base64');
  write(path.join(temp, 'new/file'), 'changed');
  await assert.rejects(install({ path: program }, path.join(temp, 'new/file'), sha512), { key: 'update.damaged' });
  assert.notEqual(fs.readFileSync(program, 'latin1').length, 'changed'.length);
  await install({ path: program }, write(path.join(temp, 'new/file'), 'new'), sha512);
  assert.equal(fs.readFileSync(program, 'utf8'), 'new');
  assert.equal(fs.statSync(program).mode & 0o111, 0o111);
  await assert.rejects(install({ path: program }, path.join(temp, 'missing'), sha512));
  assert.equal(fs.readFileSync(program, 'utf8'), 'new');
  assert.deepEqual(fs.readdirSync(temp).sort(), ['T.AppImage', 'new']);
  if (process.getuid() === 0) return;
  fs.chmodSync(temp, 0o555);
  try {
    await assert.rejects(install({ path: program }, path.join(temp, 'new/file'), sha512), { key: 'file.denied' });
  } finally {
    fs.chmodSync(temp, 0o755);
  }
});

test('a program that cannot be opened for writing is looked up, and runs in doubt', linux, async t => {
  if (process.getuid() === 0) return;
  const temp = folder(t), program = path.join(temp, 'T.AppImage');
  fs.copyFileSync('/bin/sh', program);
  fs.chmodSync(program, 0o555);
  assert.equal(await tools.isRunning(program), false);
  const child = spawn(program, ['-c', 'read _'], { stdio: ['pipe', 'ignore', 'ignore'] });
  await new Promise(resolve => child.once('spawn', resolve));
  assert.equal(await tools.isRunning(program), true);
  // Replaced below it: the new file is free, but the old program goes on.
  fs.copyFileSync('/bin/sh', `${program}.new`);
  fs.chmodSync(`${program}.new`, 0o755);
  fs.renameSync(`${program}.new`, program);
  assert.equal(await tools.isRunning(program), true);
  child.kill();
  await new Promise(resolve => child.once('close', resolve));
  assert.equal(await tools.isRunning(program), false);
  fs.chmodSync(program, 0o555);
  assert.equal(await tools.isRunning(program, async () => { throw new Error('no list'); }), true);
  assert.equal(await tools.isRunning(path.join(temp, 'none')), false);
});

test('the lists that cleaning has to know', linux, async t => {
  const cache = folder(t), program = write(path.join(cache, 'S.AppImage'), 'ELF     AI\u0002');
  const { size, mtimeMs } = fs.statSync(program), now = `${size}-${Math.round(mtimeMs)}`;
  const tool = (app, connected, lock = '/tmp/.mount_gone/resources/components.json') => ({ app, path: program, lock, connected });
  const list = (name, age) => { write(path.join(cache, name), '{}'); fs.utimesSync(path.join(cache, name), 1e9 - age, 1e9 - age); return path.join(cache, name); };
  const own = list('own.json', 0), shot = list(`shot-${now}.json`, 5), rail = list('shot-rail-1-2.json', 1);
  list('shot-rail-1-1.json', 9);
  assert.deepEqual(await tools.listsInReach([tool('shot', true), tool('shot-rail', false), tool('tar', true, own), tool('none', false)], cache), [shot, rail, own]);
  assert.deepEqual(await tools.listsInReach([tool('shot-rail', true), tool('rail', false), tool('shot', false)], cache), [shot]); // Another file is there now.
});

test('taking out a list leaves those of a tool with a longer name', linux, async t => {
  const real = process.env.APPIMAGE_FOR_TEST, cache = folder(t);
  for (const name of ['shot-1-2.json', 'shot-rail-1-2.json']) write(path.join(cache, name), '{}');
  if (!real) return tools.forgetLists('shot', cache), assert.deepEqual(fs.readdirSync(cache), ['shot-rail-1-2.json']);
  await tools.lockOf({ app: 'shot', path: real, lock: '/tmp/.mount_gone/resources/components.json', connected: true }, cache);
  assert.ok(fs.existsSync(path.join(cache, 'shot-rail-1-2.json')) && !fs.existsSync(path.join(cache, 'shot-1-2.json')));
});

test('tasklist prints a quoted row for a program, and a sentence in any language for none', () => {
  assert.equal(tools.listsAProgram('"\ufffd\ufffd\ufffd.exe","4312","Console","1","92,120 K"\r\n'), true);
  assert.equal(tools.listsAProgram('INFO: No tasks are running which match the specified criteria.\r\n'), false);
  assert.equal(tools.listsAProgram('\ufffd\ufffd\u03e2: \u00fb\u043f\r\n'), false);
});

test('leftovers of a killed launcher go', t => {
  const temp = folder(t), cache = path.join(temp, 'locks'), program = write(path.join(temp, 'tool/T.AppImage'));
  write(path.join(cache, '.unpack-abc/squashfs-root/x'));
  write(path.join(cache, 'x-1-2.json'));
  write(path.join(temp, 'tool/.T.AppImage.new'));
  write(path.join(temp, 'tool/.other.new'));
  tools.tidy([{ path: program }, { path: path.join(temp, 'none/T') }], cache);
  assert.deepEqual(fs.readdirSync(cache), ['x-1-2.json']);
  assert.deepEqual(fs.readdirSync(path.dirname(program)).sort(), ['.other.new', 'T.AppImage']);
});
