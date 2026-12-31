const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { Installs, reaches, registryKey, readEntry } = require('../lib/installs.cjs');
const { listTools } = require('../lib/tools.cjs');

function world(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hangar-installs-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (file, text = '') => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); return file; };
  const says = (app, program, version) => write(path.join(root, 'apps', `${app}.json`), JSON.stringify({ app, path: program, lock: 'its own', versions: [{ version }] }));
  const it = new Installs(path.join(root, 'installed.json'), root);
  const seen = (away = () => false) => it.merge(listTools(root, away), app => (app === 'deck' ? 'resources/list.json' : undefined), away).map(x => [x.app, x.version, x.connected]);
  return { root, write, says, it, seen, program: write(path.join(root, 'tools/deck/Deck')) };
}

test('what was installed counts until the tool says something else', t => {
  const { root, says, it, seen, program } = world(t);
  assert.deepEqual(seen(), []);
  it.add('deck', { path: program, version: '1.1.0' });
  assert.deepEqual(seen(), [['deck', '1.1.0', true]]);
  assert.equal(it.merge([], () => 'resources/list.json')[0].lock, path.join(path.dirname(program), 'resources/list.json'));
  assert.equal(it.merge([], () => undefined)[0].lock, '');
  says('deck', program, '1.1.0');
  assert.deepEqual(seen(), [['deck', '1.1.0', true]]);
  assert.deepEqual(it.read(), {}); // It speaks for itself.
  it.add('deck', { path: program, version: '1.2.0' }); // An update; it has not run since.
  assert.deepEqual(seen(), [['deck', '1.2.0', true]]);
  assert.equal(it.merge(listTools(root), () => 'x')[0].lock, 'its own');
  says('deck', program, '1.3.0'); // Updated in another way.
  assert.deepEqual(seen(), [['deck', '1.3.0', true]]);
  says('deck', program, '1.1.0'); // Back again, which must not bring 1.2.0 back.
  assert.deepEqual(seen(), [['deck', '1.1.0', true]]);
});

test('a file that was replaced by hand, and a folder that was deleted with the tool', t => {
  const { root, says, write, it, seen, program } = world(t);
  says('deck', program, '1.0.0');
  it.add('deck', { path: program, version: '1.1.0' });
  assert.deepEqual(seen(), [['deck', '1.1.0', true]]);
  write(program, 'the old one again');
  says('deck', program, '1.0.0');
  assert.deepEqual(seen(), [['deck', '1.0.0', true]]);
  const far = write(path.join(root, 'a/b/Far'));
  it.add('far', { path: far, version: '1.0.0' });
  fs.rmSync(path.join(root, 'a'), { recursive: true });
  assert.deepEqual(seen(), [['deck', '1.0.0', true]]);
});

test('an uninstalled tool, one on a missing disk, and a damaged file', t => {
  const { root, write, it, seen, program } = world(t);
  it.add('deck', { path: program, version: '1.1.0' });
  fs.rmSync(program);
  assert.deepEqual(seen(), []);
  if (process.platform === 'win32') it.add('deck', { path: 'Q:\\tools\\deck\\Deck.exe', version: '1.1.0' }); // There the whole drive is missing.
  assert.deepEqual(seen(() => true), [['deck', '1.1.0', false]]);
  for (const text of ['', '{', 'null', '{"deck":1}', '{"deck":{"path":"near","version":"1"}}']) {
    write(path.join(root, 'installed.json'), text);
    assert.deepEqual(seen(), [], text);
  }
});

test('what Windows knows is up to date, but another copy that ran last is the one in use', t => {
  const { says, write, it, seen, program, root } = world(t);
  it.registry = { deck: { path: program, version: '2.0.0' } };
  assert.deepEqual(seen(), [['deck', '2.0.0', true]]);
  says('deck', program, '1.0.0');
  assert.deepEqual(seen(), [['deck', '2.0.0', true]]);
  says('deck', write(path.join(root, 'portable/x/Deck')), '1.5.0');
  assert.deepEqual(seen(), [['deck', '1.5.0', true]]);
});

test('the entry of an installer in the registry', () => {
  const { UUID } = require('builder-util-runtime');
  assert.equal(registryKey('tape-deck'), UUID.v5('io.github.slassgear.tape-deck', UUID.parse('50e065bc-3134-11e6-9bab-38c9862bdaf3')));
  const text = 'Windows Registry Editor Version 5.00\r\n\r\n[HKEY_CURRENT_USER\\X]\r\n"DisplayName"="Tape Deck 0.4.1"\r\n' +
    '"UninstallString"="\\"C:\\\\Users\\\\小明\\\\My Apps\\\\Tape Deck\\\\Uninstall Tape Deck.exe\\" /currentuser"\r\n"DisplayVersion"="0.4.1"\r\n';
  assert.deepEqual(readEntry(text), { path: 'C:\\Users\\小明\\My Apps\\Tape Deck\\Tape Deck.exe', version: '0.4.1' });
  assert.equal(readEntry('Windows Registry Editor Version 5.00\r\n'), null);
});

test('from which version on a package has its list', () => {
  for (const [version, want] of Object.entries({ '0.14.1': false, '0.15.0': true, '0.15.0-preview.1': true, '0.15.1': true, '1.0.0': true, '0.9.9': false })) assert.equal(reaches(version, '0.15.0'), want, version);
});
