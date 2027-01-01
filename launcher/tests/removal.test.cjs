const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { keepsFrom, shippedOf, wayOf, ownPart, insideOf, linksIn, foreignIn, outermost, leftOf, remove } = require('../lib/removal.cjs');
const { Installs, mustBeFree, valueIn } = require('../lib/installs.cjs');

const windows = process.platform === 'win32';
function world(t) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'hangar-removal-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const at = (...parts) => path.join(root, ...parts);
  const write = (...parts) => { fs.mkdirSync(path.dirname(at(...parts)), { recursive: true }); fs.writeFileSync(at(...parts), ''); return at(...parts); };
  return { at, write };
}

test('Windows: only the uninstaller that Windows names for this very folder is run', { skip: !windows }, t => {
  const { at, write } = world(t), program = write('Deck', 'Deck.exe'), folder = at('Deck'), entry = { path: program, folder, all: false };
  assert.equal(wayOf(program, [entry]), 'manual'); // No uninstaller next to it.
  write('Deck', 'Uninstall Deck.exe');
  assert.equal(wayOf(program, [entry]), 'quiet');
  assert.equal(wayOf(program, [{ ...entry, path: program.toUpperCase(), folder: `${folder.toLowerCase()}\\` }]), 'quiet');
  assert.equal(wayOf(program, [{ ...entry, all: true }]), 'wizard');
  const other = at('Other');
  for (const entries of [[], [{ ...entry, path: path.join(other, 'Deck.exe') }], [{ ...entry, folder: other }], [{ ...entry, folder: '' }], [{ ...entry, folder: at() }], [entry, { ...entry, all: true }]]) assert.equal(wayOf(program, entries), 'manual');
  assert.equal(wayOf(program, [entry, { path: path.join(other, 'Deck.exe'), folder: other, all: true }]), 'quiet');
  assert.equal(ownPart(program), folder);
});

test('Linux: one AppImage goes to the trash, everything else is up to the user', { skip: windows }, t => {
  const { at, write } = world(t), image = write('apps', 'Deck.AppImage');
  assert.equal(wayOf(image), 'trash');
  assert.equal(ownPart(image), image);
  fs.symlinkSync(image, at('Link.AppImage'));
  assert.equal(wayOf(at('Link.AppImage')), 'manual');
  assert.equal(wayOf(at('missing.AppImage')), 'manual');
  const single = write('bin', 'dock'), program = write('Deck', 'deck');
  fs.mkdirSync(at('Deck/resources'));
  for (const file of [single, program]) assert.equal(wayOf(file), 'manual');
  assert.equal(ownPart(single), single); // Other programs may be in that folder.
  assert.equal(ownPart(program), at('Deck'));
});

test('what would be deleted with the folder, by its name or by where it really is', t => {
  const { at, write } = world(t);
  write('Deck', 'models', 'a');
  write('far', 'a');
  fs.symlinkSync(at('Deck'), at('alias'), 'junction');
  fs.symlinkSync(at('far'), at('Deck', 'out'), 'junction');
  const inside = [at('Deck'), at('Deck/models'), at('Deck/not yet/there'), at('alias/models'), at('alias/new'), at('Deck/out')];
  const outside = [at(), at('Deck 2'), at('Deck..'), at('far'), at('far/x'), path.join(at(), '..')];
  assert.deepEqual(insideOf(at('Deck'), [...inside, ...outside]), inside);
  assert.deepEqual(insideOf(at('alias'), [at('Deck/models')]), [at('Deck/models')]);
  if (windows) assert.deepEqual(insideOf(at('Deck'), [at('DECK/MODELS')]), [at('DECK/MODELS')]);
  fs.symlinkSync(at(), at('Deck', 'models', 'up'), 'junction'); // It is not followed, or it would not end.
  assert.deepEqual(linksIn(at('Deck')).sort(), [at('Deck/models/up'), at('Deck/out')]);
  assert.deepEqual(outermost([at('Deck/models/a'), at('Deck/models'), at('Deck/models'), at('Deck/models 2'), at('Deck/..x')]), [at('Deck/models'), at('Deck/models 2'), at('Deck/..x')]);
});

test('what is not from the package of the tool is seen, whatever it is', t => {
  const { at, write } = world(t), program = write('Deck', 'Tape Deck.exe');
  // As in the packages of Rift Frame 0.15.0 and Tape Deck 0.3.2.
  for (const name of ['chrome_100_percent.pak', 'd3dcompiler_47.dll', 'dxcompiler.dll', 'ffmpeg.dll', 'icudtl.dat', 'LICENSE.electron.txt', 'LICENSES.chromium.html', 'resources.pak', 'snapshot_blob.bin', 'v8_context_snapshot.bin', 'vk_swiftshader_icd.json', 'vulkan-1.dll', 'Uninstall Tape Deck.exe', 'Uninstall Kakunouko.exe', 'desktop.ini']) write('Deck', name);
  write('Deck', 'resources', 'app.asar');
  write('Deck', 'locales', 'zh-CN.pak');
  assert.deepEqual(foreignIn(program), []);
  const theirs = [write('Deck', 'Rift Frame', 'Rift Frame.exe'), write('Deck', 'x.safetensors'), write('Deck', 'tape-deck', 'song.wav'), write('Deck', 'notes.txt'), write('Deck', 'version', 'x'), write('Deck', 'voices.pak', 'x')].map(file => at('Deck', path.relative(at('Deck'), file).split(path.sep)[0]));
  const deeper = [write('Deck', 'resources', 'models', 'm.bin'), write('Deck', 'locales', 'song.mp3')];
  assert.deepEqual(foreignIn(program).sort(), [...theirs, path.dirname(deeper[0]), deeper[1]].sort());
  write('Deck', 'resources', 'installed-files.txt'); // Its uninstaller deletes nothing else.
  assert.deepEqual(foreignIn(program), []);
});

test('with the list of the published versions, what is deep in the folders of the package is seen too', t => {
  const { at, write } = world(t), shipped = shippedOf('tape-deck', '0.4.1');
  assert.ok(shipped.length > 700);
  for (const other of ['0.4.2', '0.1.9']) assert.equal(shippedOf('tape-deck', other), undefined);
  assert.equal(shippedOf('unknown', '0.4.1'), undefined);
  assert.deepEqual(['0.4.1', '0.4.2', '0.10.0', undefined].map(version => keepsFrom('tape-deck', version)), [false, true, true, false]);
  for (const odd of ['x', 'v0.4.2', '0.5', '0.4.1+b', '']) assert.equal(keepsFrom('tape-deck', odd), false, odd);
  assert.equal(keepsFrom('unknown', '9.0.0'), false);
  const inside = shipped.find(file => file.startsWith('resources/studio/') && file.split('/').length > 3), program = write('Deck', 'Tape Deck.exe');
  write('Deck', ...inside.split('/'));
  for (const name of ['Uninstall Tape Deck.exe', 'resources/elevate.exe', 'resources/app-update.yml']) write('Deck', ...name.split('/'));
  assert.deepEqual(foreignIn(program, { shipped }), []);
  const theirs = write('Deck', ...path.posix.dirname(inside).split('/'), 'my.safetensors');
  assert.deepEqual(foreignIn(program), []);
  assert.deepEqual(foreignIn(program, { shipped }), [theirs]);
});

test('a tool can go back into the folder that its uninstaller left to the user', t => {
  const { at, write } = world(t), installs = new Installs(at('installed.json'), at('shared'));
  write('Deck', 'songs', 'a.mp3');
  assert.equal(installs.leftBy('tape-deck'), '');
  installs.forget('tape-deck', at('Deck'));
  assert.equal(installs.leftBy('tape-deck'), at('Deck'));
  if (windows) {
    const program = at('Deck/Tape Deck.exe');
    assert.throws(() => mustBeFree(program), { key: 'install.taken' });
    mustBeFree(program, installs.leftBy('tape-deck'));
    write('Deck', 'Tape Deck.exe');
    assert.throws(() => mustBeFree(program, installs.leftBy('tape-deck')), { key: 'install.taken' });
  }
  installs.forget('tape-deck');
  assert.equal(installs.leftBy('tape-deck'), '');
});

test('files that could not be deleted are told, and an empty folder goes', t => {
  const { at, write } = world(t), file = write('Deck', 'open.dll');
  assert.equal(leftOf(at('Deck')), at('Deck'));
  assert.ok(fs.existsSync(file));
  fs.rmSync(file);
  assert.equal(leftOf(at('Deck')), '');
  assert.equal(fs.existsSync(at('Deck')), false);
  assert.equal(leftOf(at('Deck')), '');
});

test('moving to the trash never turns into deleting', async t => {
  const { write } = world(t), program = write('Deck.AppImage');
  await assert.rejects(remove(program, 'trash', { trash: async () => { throw new Error('no trash'); } }), { key: 'remove.failed', message: /no trash/ });
  await assert.rejects(remove(program, 'trash', { trash: async () => {} }), { key: 'remove.failed' });
  assert.ok(fs.existsSync(program));
  assert.equal(await remove(program, 'trash', { trash: async file => fs.rmSync(file) }), true);
  await assert.rejects(remove(program, 'manual', {}), { key: 'request.unknown' });
});

/** An uninstaller that begins, and what is still going on at each look. */
function uninstaller({ steps = [], error } = {}) {
  const calls = [];
  const run = (...args) => {
    calls.push(args);
    const child = Object.assign(new EventEmitter(), { unref() {} });
    setImmediate(() => (error ? child.emit('error', new Error(error)) : child.emit('spawn')));
    return child;
  };
  return { calls, run, every: 1, working: async () => { const step = steps.shift(); return typeof step === 'function' ? step() ?? true : step ?? false; } };
}

test('the uninstaller has ended when the program and its entry are gone', async t => {
  const { at, write } = world(t), program = write('Deck', 'Deck.exe');
  let entries = [{ path: program }];
  const its = uninstaller({ steps: [true, false, false, true, () => fs.rmSync(program), true, () => { entries = []; }] });
  assert.equal(await remove(program, 'quiet', { ...its, entries: async () => entries }), true);
  assert.deepEqual(entries, []);
  const [[file, args, options]] = its.calls;
  assert.equal(file, at('Deck', 'Uninstall Deck.exe'));
  assert.deepEqual(args, ['/currentuser', '/S']);
  assert.ok(path.relative(at('Deck'), options.cwd).startsWith('..')); // Or the folder could not go.
});

test('a closed wizard changes nothing, and a quiet one that did nothing has failed', async t => {
  const { write } = world(t), program = write('Deck', 'Deck.exe'), entries = async () => [{ path: program }];
  const wizard = uninstaller({ steps: [true, true] });
  assert.equal(await remove(program, 'wizard', { ...wizard, entries }), false);
  assert.deepEqual(wizard.calls[0][1], ['/allusers']);
  await assert.rejects(remove(program, 'quiet', { ...uninstaller(), entries }), { key: 'remove.failed', values: { path: program } });
  await assert.rejects(remove(program, 'quiet', { ...uninstaller({ error: 'EACCES' }), entries }), { key: 'remove.failed', message: /EACCES/ });
  await assert.rejects(remove(program, 'quiet', { ...uninstaller(), working: async () => true, entries, limit: 30 }), { key: 'remove.unfinished' });
  await assert.rejects(remove(program, 'wizard', { ...uninstaller(), working: async () => { throw new Error('no tasklist'); }, entries }), { key: 'remove.unfinished' });
});

test('what was installed from here is forgotten, and the folder of the uninstaller is read', t => {
  const { at, write } = world(t), it = new Installs(at('installed.json'), at()), program = write('Deck.AppImage');
  it.add('deck', { path: program, version: '1.0.0' });
  it.add('rail', { path: program, version: '1.0.0' });
  it.registry = { deck: { path: program, version: '1.0.0' } };
  it.forget('deck');
  assert.deepEqual([Object.keys(it.read()), it.registry], [['rail'], {}]);
  assert.equal(valueIn('"InstallLocation"="D:\\\\工具\\\\Tape Deck"\r\n', 'InstallLocation'), 'D:\\工具\\Tape Deck');
  assert.equal(valueIn('', 'InstallLocation'), '');
});
