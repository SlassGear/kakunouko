const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { Settings, sourceOf } = require('../lib/settings.cjs');

test('settings: defaults, older and damaged files, and what the page may change', t => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'hangar-settings-'));
  t.after(() => fs.rmSync(folder, { recursive: true }));
  const file = path.join(folder, 'launcher.json'), settings = new Settings(file), defaults = { theme: 'system', locale: '', opened: {}, folder: '' };
  assert.deepEqual(settings.read(), defaults);
  for (const text of ['', '{', 'null', '[]', '{"theme":"neon","locale":"fr","opened":{"a":"soon","b":1}}', '{"opened":"x"}', '{"folder":"near"}']) {
    fs.writeFileSync(file, text);
    assert.deepEqual(settings.read(), defaults, text);
  }
  fs.writeFileSync(file, '{"theme":"dark","locale":"en"}'); // As before there was a third look.
  assert.deepEqual(settings.read(), { theme: 'dark', locale: 'en', opened: {}, folder: '' });
  const time = new Date('2026-12-31T06:20:00Z');
  settings.opened('rift-frame', time);
  const opened = { 'rift-frame': time.toISOString() };
  assert.deepEqual(settings.change({ theme: 'slassgear', opened: {}, folder }), { theme: 'slassgear', locale: 'en', opened, folder: '' });
  assert.deepEqual(settings.change({ locale: 'zh-CN' }), { theme: 'slassgear', locale: 'zh-CN', opened, folder: '' });
  assert.equal(settings.folder(folder).folder, folder);
  assert.equal(settings.change({ theme: 'neon' }).theme, 'system');
  assert.deepEqual(['system', 'light', 'dark', 'slassgear'].map(sourceOf), ['system', 'light', 'dark', 'dark']);
});
