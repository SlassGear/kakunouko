// A tool that updates itself, goes back and says what happened. test/update.mjs drives it.
const { app } = require('electron');
const { appendFileSync, readFileSync } = require('node:fs');
const path = require('node:path');
const { Kit, createUpdater } = require('./index.cjs');

const resources = process.resourcesPath;
const test = JSON.parse(readFileSync(path.join(resources, 'test.json'), 'utf8'));
process.env.SLASSGEAR_HOME = test.home;
const say = text => appendFileSync(test.log, `${app.getVersion()} ${text}\n`);
process.on('uncaughtException', error => { say(`error ${error.stack}`); app.exit(1); });
process.on('unhandledRejection', error => { say(`error ${error?.stack ?? error}`); app.exit(1); });

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  say('started');
  const kit = await Kit.open({ program: path.join(resources, process.platform === 'win32' ? 'kakunouko.exe' : 'kakunouko'),
    lock: path.join(resources, 'components.json'), version: app.getVersion(), appPath: process.env.APPIMAGE ?? process.execPath });
  let asked = 0;
  const updater = createUpdater({ kit, channel: 'site', releaseUrls: test.releaseUrls, keys: test.keys, downloadBases: test.downloadBases,
    busy: async () => (asked++ < 1 ? 'rendering' : null), shutdown: async () => say('shutdown') });
  updater.onChange(s => { if (s.state !== 'downloading') say(s.state + (s.detail ? ` ${s.key} ${s.detail}` : '')); });
  const runs = readFileSync(test.log, 'utf8').split('\n').filter(line => line.endsWith(' started')).length;
  if (runs === 1) {
    await updater.check();
    await updater.download();
    await updater.installAndRestart();
  } else if (runs === 2) {
    await updater.check();
    say(`previous ${(await updater.previous())?.version}`);
    await updater.prepareGoBack();
    await updater.installAndRestart();
  } else {
    await kit.close();
    say('done');
    app.exit(0);
  }
});
