// A launcher that updates another tool and takes it back. test/managed.mjs drives it.
const { app } = require('electron');
const { appendFileSync, copyFileSync, readFileSync } = require('node:fs');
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
  let version = '1.0.0', refuse = true;
  const updater = createUpdater({ kit, channel: 'site', releaseUrls: [test.site + 'latest.json'], keys: test.keys, downloadBases: [test.site],
    busy: async () => null, shutdown: async () => {},
    managed: {
      version: () => version, target: 'linux-x64-appimage',
      install: async file => {
        if (refuse) throw Object.assign(new Error('refused'), { key: 'file.denied' });
        copyFileSync(file, test.installed);
        version = /-([\d.]+)\.AppImage$/.exec(path.basename(file))[1];
      },
    } });
  updater.onChange(s => { if (s.state !== 'downloading') say(s.state + (s.key ? ` ${s.key}` : '')); });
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
  await kit.close();
  app.exit(0);
});
