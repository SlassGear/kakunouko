// A launcher that updates another tool and takes it back. test/managed.mjs drives it.
const { app } = require('electron');
const { createHash } = require('node:crypto');
const { appendFileSync, copyFileSync, readFileSync, readdirSync, readlinkSync, rmSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const { Kit, createUpdater } = require('../../index.cjs');

const test = JSON.parse(readFileSync(process.env.MANAGED_TEST, 'utf8'));
const say = text => appendFileSync(test.log, text + '\n');
const end = error => { say(`error ${error?.stack ?? error}`); app.exit(1); };
process.on('uncaughtException', end);
process.on('unhandledRejection', end);

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  // As a visitor, so what the tool said about itself stays as it is.
  const kit = await Kit.open({ program: test.program, lock: test.lock, version: '' });
  let version = '1.0.0', refuse = true, busy = async () => null, before = null;
  const create = record => createUpdater({ kit, channel: 'site', releaseUrls: [test.site + record], stallSeconds: 1,
    busy: () => busy(), shutdown: async () => {},
    managed: {
      version: () => version, path: () => test.installed, target: 'linux-x64-appimage',
      install: async (file, sha512, still) => {
        if (before) await before();
        if (!await still()) return false;
        if (createHash('sha512').update(readFileSync(file)).digest('base64') !== sha512) throw new Error('not what the record says');
        if (refuse) throw Object.assign(new Error('refused'), { key: 'file.denied' });
        copyFileSync(file, test.installed);
        version = /-([\d.]+)\.AppImage$/.exec(path.basename(file))[1];
      },
    } });
  const listen = u => u.onChange(s => { if (s.state !== 'downloading') say(s.state + (s.key ? ` ${s.key}` : '')); });

  say('-- a server that sends something else');
  const other = create('changed.json');
  listen(other);
  await other.check();
  await other.download();
  await other.installAndRestart().catch(error => say(error.message));

  say('-- one answers too late, one does not stop, one fails and goes on, the last one is slow');
  const patient = create('slow.json');
  listen(patient);
  await patient.check();
  await patient.download();
  await new Promise(resolve => setTimeout(resolve, 1000)); // Whatever comes late must not touch it.
  const opened = process.platform === 'linux' ? readdirSync('/proc/self/fd').filter(fd => {
    try { return readlinkSync(`/proc/self/fd/${fd}`).includes('Tool-1.1.0'); } catch { return false; }
  }) : [];
  say(`kept ${readFileSync(path.join(test.kept, 'Tool-1.1.0.AppImage'), 'utf8')}, ${opened.length} files left open`);
  rmSync(test.kept, { recursive: true });

  say('-- update and go back');
  const updater = create('latest.json');
  listen(updater);
  const update = async () => { await updater.check(); await updater.download(); await updater.installAndRestart(); };
  await update();
  refuse = false;
  await update();
  say(`now ${version} ${readFileSync(test.installed, 'utf8')}`);
  await updater.check();
  say(`previous ${(await updater.previous()).version}`);
  await updater.prepareGoBack();
  await updater.installAndRestart();
  say(`now ${version} ${readFileSync(test.installed, 'utf8')}`);

  say('-- the kept installer is changed after it was checked');
  await updater.check();
  await updater.download();
  writeFileSync(path.join(test.kept, 'Tool-1.1.0.AppImage'), 'evil 1.1.0');
  await updater.installAndRestart();
  say(`now ${version} ${readFileSync(test.installed, 'utf8')}`);
  await update();
  say(`now ${version} ${readFileSync(test.installed, 'utf8')}`);

  say('-- the list of kept installers is changed too');
  const list = path.join(test.kept, 'installers.json'), rows = JSON.parse(readFileSync(list, 'utf8'));
  writeFileSync(path.join(test.kept, 'Tool-1.0.0.AppImage'), 'evil 1.0.0');
  const row = rows.find(r => r.version === '1.0.0');
  row.file.sha512 = createHash('sha512').update('evil 1.0.0').digest('base64');
  writeFileSync(list, JSON.stringify(rows));
  await updater.check();
  await updater.prepareGoBack();
  await updater.installAndRestart();
  say(`now ${version} ${readFileSync(test.installed, 'utf8')}`);

  say('-- the tool updates itself while it is waited for');
  await updater.check();
  await updater.download();
  writeFileSync(test.installed, 'tool 1.2.0');
  busy = async () => { if (version === '1.2.0') return null; version = '1.2.0'; return 'running'; };
  await updater.installAndRestart();
  say(`now ${version} ${readFileSync(test.installed, 'utf8')}`);

  say('-- the tool is opened after the last look, then closed');
  version = '1.0.0';
  let open = 0;
  busy = async () => (open > 0 && open-- ? 'running' : null);
  before = async () => { before = null; open = 2; };
  await updater.check();
  await updater.download();
  await updater.installAndRestart();
  say(`now ${version} ${readFileSync(test.installed, 'utf8')}`);

  say('-- the file of the tool is replaced, but it has not run yet');
  version = '1.0.0';
  busy = async () => null;
  await updater.check();
  await updater.download();
  writeFileSync(test.installed, 'by hand');
  await updater.installAndRestart();
  say(`now ${readFileSync(test.installed, 'utf8')}`);

  say('-- the tool is gone while it is waited for');
  await updater.download();
  let asked = 0;
  busy = async () => { if (asked++) throw Object.assign(new Error('gone'), { key: 'tool.unknown' }); return 'running'; };
  await updater.installAndRestart();
  busy = async () => null;
  await updater.check();
  await kit.close();
  app.exit(0);
});
