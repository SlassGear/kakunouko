const { app, BrowserWindow, dialog, ipcMain, nativeTheme, shell } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { Kit, createUpdater } = require('./kit/index.cjs');
const { Sessions, ALONE } = require('./lib/sessions.cjs');
const { Tasks } = require('./lib/tasks.cjs');
const { Settings, sourceOf } = require('./lib/settings.cjs');
const { Installs, reaches, defaultFolder, programIn, mustBeFree, setUp, entriesOf } = require('./lib/installs.cjs');
const { shippedOf, wayOf, ownPart, insideOf, linksIn, foreignIn, keepsFiles, outermost, leftOf, remove } = require('./lib/removal.cjs');
const { Updates, install, TARGET } = require('./lib/updates.cjs');
const { problem, sharedRoot, listTools, lockOf, listsInReach, tidy, featuresOf, isRunning, repairClosed, cleanEnvironment } = require('./lib/tools.cjs');

// Not the name of the program `kakunouko`: on Windows the two must not meet in one folder.
const OWN = 'kakunouko-launcher';
const SITE = 'https://slassgear.com/';
const LOOKS = ['status', 'path', 'locations.get', 'locations.check', 'mirrors.get', 'mirrors.set', 'model.choose', 'bundle.inspect', 'usage'];
const WORK = ['install', 'repair', 'locations.set', 'locations.move', 'bundle.import', 'bundle.create', 'clean', 'checkup', 'diagnostics'];
const FRESH = 6 * 60 * 60; // Seconds for which an answer about updates is good.

app.setName('Kakunouko');
const resource = name => path.join(app.isPackaged ? process.resourcesPath : __dirname, name);
const program = path.join(app.isPackaged ? path.join(process.resourcesPath, 'bin') : path.join(__dirname, 'kit', 'bin'),
  process.platform === 'win32' ? 'kakunouko.exe' : 'kakunouko');
const root = sharedRoot();

let win = null, quitting = false;
const send = (channel, ...args) => { if (win && !win.isDestroyed()) win.webContents.send(channel, ...args); };
const plain = error => ({ key: error.key ?? 'internal', detail: String(error.message ?? error), values: error.values ?? {} });
/** Electron drops the fields of errors on their way, so they travel as values. */
const handle = (channel, action) => ipcMain.handle(channel, async (_event, ...args) => {
  try {
    return { result: await action(...args) };
  } catch (error) {
    return { problem: plain(error) };
  }
});

const catalog = require('./catalog.json').tools;
const entryOf = name => catalog.find(tool => tool.app === name);
const installs = new Installs(path.join(app.getPath('userData'), 'installed.json'), root);
const lookUp = () => installs.lookUp(catalog.filter(tool => tool.program).map(tool => tool.app), app.getPath('userData'));

let tools = [];
function readTools() {
  const now = installs.merge(listTools(root), (name, version) => {
    const { lock, lockSince } = entryOf(name) ?? {}; // Older versions keep their content elsewhere.
    return lock && (!lockSince || reaches(version, lockSince)) ? lock : undefined;
  });
  if (JSON.stringify(now) === JSON.stringify(tools)) return;
  tools = now;
  send('tools');
}
function find(name) {
  const tool = tools.find(t => t.app === name);
  if (!tool) throw problem('tool.unknown', `${name} is not installed`);
  return tool;
}
const locks = () => path.join(app.getPath('userData'), 'locks');
const lockFile = async (name, options) => (name === OWN ? resource('components.json') : lockOf(find(name), locks(), options));

/** Updates ask only for the name of the tool and the folder of installers, so they need no list of its own. */
const UPDATES = 'updates:';
function lockForUpdates(name) {
  if (name === OWN) return resource('components.json');
  const file = path.join(locks(), 'updates', `${path.basename(name)}.json`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(resource('components.json'), 'utf8')), app: name }));
  return file;
}

/** Where the release records are. A tool under review offers no downloads. */
function releases() {
  const all = JSON.parse(fs.readFileSync((!app.isPackaged && process.env.KAKUNOUKO_LAUNCHER_RELEASES) || resource('releases.json'), 'utf8'));
  for (const tool of catalog) if (tool.paused) delete all[tool.app];
  return all;
}

const tasks = new Tasks();
const sessions = new Sessions(async name => Kit.open({ program, version: '',
  lock: name.startsWith(UPDATES) ? lockForUpdates(name.slice(UPDATES.length)) : await lockFile(name) }));
const updates = new Updates({
  createUpdater, tasks, find: name => { readTools(); return tools.find(t => t.app === name); },
  call: (name, ...args) => sessions.call(UPDATES + name, ...args), hold: (name, action) => sessions.hold(UPDATES + name, action),
  releases: releases(),
  changed: name => send('updates', name),
  setUp: (name, program, file, sha512) => setUp(program, file, sha512, install, installs.leftBy(name)),
  installed: async (name, row) => {
    installs.add(name, row);
    await lookUp();
    readTools();
    // Now, or what it shares with others would look unused until somebody turns to it.
    await lockFile(name).catch(() => {});
    send('tools');
  },
  after: async name => {
    await sessions.renew(name);
    if (process.platform !== 'win32') await start(find(name));
    send('tools');
  },
  own: { app: OWN, path: app.isPackaged ? app.getPath('exe') : '', shutdown: async () => {
    quitting = true;
    await sessions.closeAll();
    app.releaseSingleInstanceLock(); // The new version may start before this one is gone, and must not take itself for a second window.
  } },
});

/** Tools that are not here and can be installed from here. */
const installable = name => Boolean(TARGET && entryOf(name)?.program && updates.active(name) && !tools.some(t => t.app === name));
const placeOf = name => updates.placeOf(name) ?? programIn(settings.read().folder || defaultFolder(), entryOf(name).program);

async function open(name) {
  const tool = find(name);
  notRemoving(name);
  if (!tool.connected) throw problem('tool.offline', `${tool.path} is not connected`, { folder: path.dirname(tool.path) });
  if (tasks.active(name).some(t => t.name === 'install-update' && t.progress === null)) throw problem('tool.updating', `${name} is being updated`);
  await start(tool);
  try {
    settings.opened(name);
    send('tools');
  } catch { /* It is open; only the time is not kept. */ }
}

const removing = new Set();
function notRemoving(name) {
  if (removing.has(name)) throw problem('tool.removing', `${name} is being uninstalled`);
}

/** All that would be lost with the folder of a program: shared content, other tools, links, and what is not from its package. */
async function placesIn(name, program, version) {
  const folder = path.dirname(program), others = [app.getPath('exe'), ...tools.map(tool => tool.path).filter(file => file !== program)];
  const [locations, usage] = await Promise.all([sessions.call(OWN, 'locations.get'), sessions.call(OWN, 'usage')]);
  const shared = insideOf(folder, [...Object.values(locations).flat().map(row => row.path), ...usage.map(row => row.path)]);
  const found = [...(process.platform === 'win32' ? foreignIn(program, { shipped: shippedOf(name, version) }) : []), ...insideOf(folder, [root, ...others]), ...shared, ...linksIn(folder)];
  return { inside: outermost(found), movable: shared.length > 0 };
}

/** Work that keeps the shared folders for itself or changes where they are. */
const sharing = () => tasks.active().some(task => ALONE.includes(task.name) || task.name.startsWith('locations.'));

/** How a tool can be uninstalled, and what is in the way of it. */
async function removalOf(name) {
  const { path: program, connected, version } = find(name);
  if (!connected) throw problem('tool.offline', `${program} is not connected`, { folder: path.dirname(program) });
  if (sharing()) throw problem('remove.busy', 'The shared folders are in use'); // Or this would wait for hours.
  const way = wayOf(program, await entriesOf(name, app.getPath('userData'))), part = ownPart(program);
  const keeps = process.platform === 'win32' && part !== program && keepsFiles(program);
  // Without an answer nobody knows what would be deleted, so nothing is.
  const found = part === program || keeps && way !== 'manual' ? {} : await placesIn(name, program, version).catch(error => ({ unread: plain(error) }));
  return { way, path: program, part, keeps, inside: [], movable: false, unread: null, ...found, running: await isRunning(program) };
}

/** Uninstalls the tool in the way that the user agreed to. Null: the user closed its uninstaller. */
async function uninstall(name, agreed) {
  notRemoving(name);
  if (sharing() || tasks.active(name).length) throw problem('remove.busy', `${name} has unfinished tasks`);
  removing.add(name);
  try {
    await Promise.all([sessions.renew(name), sessions.renew(UPDATES + name)]);
    const now = await removalOf(name);
    if (now.unread) throw problem(now.unread.key, now.unread.detail, now.unread.values);
    if (now.inside.length) throw problem('remove.inside', now.inside.join('\n'), { path: now.part });
    if (now.way === 'manual' || now.way !== agreed.way || now.path !== agreed.path) throw problem('remove.changed', `${now.way} ${now.path}`);
    if (now.running) throw problem('remove.running', `${now.path} is open`);
    await tasks.run({ app: name, name: 'uninstall', queued: false, fixed: true }, async () => {
      if (!await remove(now.path, now.way, { trash: file => shell.trashItem(file), entries: () => entriesOf(name, app.getPath('userData')) })) throw problem('cancelled', 'cancelled');
    });
    const left = now.part === now.path ? '' : leftOf(now.part);
    installs.forget(name, now.keeps ? left : '');
    return { left };
  } catch (error) {
    if (error.key === 'cancelled') return null;
    throw error;
  } finally {
    removing.delete(name);
    await lookUp().catch(() => {});
    readTools();
    send('tools'); // Also when it is still there: it may be another copy now.
  }
}

function start(tool) {
  return new Promise((resolve, reject) => {
    const failed = error => reject(problem('tool.startFailed', String(error), { path: tool.path }));
    let child;
    try {
      child = spawn(tool.path, [], { cwd: path.dirname(tool.path), detached: true, stdio: 'ignore', env: cleanEnvironment() });
    } catch (error) {
      return failed(error); // Some errors, as that of a broken file on Windows, do not come as an event.
    }
    child.once('error', failed);
    child.once('spawn', () => { child.unref(); resolve(); });
  });
}

/** Tools come, go and change their version while the launcher is open. */
function watchTools() {
  const folder = path.join(root, 'apps');
  fs.mkdirSync(folder, { recursive: true });
  let timer;
  const soon = () => { clearTimeout(timer); timer = setTimeout(readTools, 200); };
  const again = () => lookUp().then(soon, soon);
  fs.watch(folder, soon).on('error', () => {});
  app.on('browser-window-focus', again); // An uninstalled tool leaves its entry unchanged.
  readTools();
  return lookUp().then(readTools);
}

const settings = new Settings(path.join(app.getPath('userData'), 'launcher.json'));
const language = ({ locale }) => locale || (app.getLocale().startsWith('zh') ? 'zh-CN' : 'en');

/** The window before its page is drawn, and the system's buttons on top of it. */
const BAR = 48;
const ground = () => (settings.read().theme === 'slassgear' ? '#0b0a10' : nativeTheme.shouldUseDarkColors ? '#141417' : '#ffffff');
const buttons = () => ({ color: '#00000000', symbolColor: nativeTheme.shouldUseDarkColors ? '#ededf0' : '#18181b', height: BAR });
let worn = '';
/** The system tells of its colours more often than they change. */
function dress() {
  const now = JSON.stringify([ground(), buttons()]);
  if (!win || win.isDestroyed() || now === worn) return;
  worn = now;
  win.setBackgroundColor(ground());
  if (process.platform !== 'darwin') win.setTitleBarOverlay(buttons());
}

function serve() {
  const calls = new Map();
  handle('info', () => {
    const { theme, locale } = settings.read();
    return { version: app.getVersion(), own: OWN, settings: { theme, locale }, locale: language({ locale }), platform: process.platform };
  });
  handle('settings', change => {
    const { theme, locale } = settings.change(change);
    nativeTheme.themeSource = sourceOf(theme);
    dress();
    return { settings: { theme, locale }, locale: language({ locale }) };
  });
  handle('tools', () => {
    const { opened } = settings.read();
    return tools.map(tool => ({ ...tool, updates: updates.active(tool.app), opened: opened[tool.app] ?? null }));
  });
  handle('installable', () => catalog.map(tool => tool.app).filter(installable));
  handle('place', async (name, choose) => {
    if (!installable(name)) throw problem('tool.unknown', `${name} cannot be installed`);
    if (choose && !updates.placeOf(name)) {
      const { filePaths } = await dialog.showOpenDialog(win, { defaultPath: settings.read().folder || undefined, properties: ['openDirectory', 'createDirectory'] });
      if (filePaths[0]) settings.folder(filePaths[0]);
    }
    return placeOf(name);
  });
  handle('features', async (name, extract) => featuresOf(await lockFile(name, { extract: extract === true })));
  handle('open', open);
  handle('reveal', name => shell.showItemInFolder(name === OWN ? process.env.APPIMAGE || app.getPath('exe') : find(name).path));
  handle('removal', removalOf);
  handle('running', name => isRunning(find(name).path));
  handle('uninstall', uninstall);
  handle('systemApps', () => {
    if (process.platform !== 'win32') throw problem('request.unknown', 'systemApps');
    return shell.openExternal('ms-settings:appsfeatures');
  });
  handle('page', address => {
    const url = new URL(address, SITE);
    if (url.origin === new URL(SITE).origin) return shell.openExternal(url.href);
    throw problem('internal', `${address} is not on the site`);
  });
  handle('choose', async (kind, name) => {
    if (kind === 'save') {
      const { filePath } = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath('documents'), path.basename(name)), filters: [{ name: 'ZIP', extensions: ['zip'] }] });
      return filePath || null;
    }
    const { filePaths } = await dialog.showOpenDialog(win, { properties: kind === 'folder' ? ['openDirectory', 'createDirectory'] : ['openFile'] });
    return filePaths[0] ?? null;
  });

  handle('call', async (id, name, method, params) => {
    const stop = new AbortController();
    // Read when the work begins: a tool may have been installed while this waited for its turn.
    const lists = async () => (['usage', 'clean'].includes(method) ? { locks: await listsInReach(tools, locks()) } : {});
    const run = async (signal, report, more) => sessions.call(name, method, { ...params, ...(more ?? await lists()) }, { signal, progress: p => { report?.(p); send('progress', id, p); } });
    try {
      if (!LOOKS.includes(method)) notRemoving(name);
      if (removing.size && [...ALONE, 'locations.set', 'model.choose'].includes(method)) throw problem('tool.removing', 'A tool is being uninstalled'); // It was checked where they are.
      if (LOOKS.includes(method)) {
        calls.set(id, () => stop.abort());
        // A list of a later format must not hide what takes space. Deleting then refuses.
        return await run(stop.signal).catch(error => (method === 'usage' && error.key === 'lock.invalid' ? run(stop.signal, null, {}) : Promise.reject(error)));
      }
      if (!WORK.includes(method)) throw problem('request.unknown', method);
      const result = tasks.run({ app: name, name: method, feature: params?.feature }, (signal, report) => {
        if (!ALONE.includes(method)) return run(signal, report);
        return sessions.alone(name, () => (method === 'repair' ? repairClosed(async () => isRunning(find(name).path), run, signal, report) : run(signal, report)));
      });
      const task = tasks.list[0];
      calls.set(id, () => tasks.cancel(task.id));
      return await result;
    } finally {
      calls.delete(id);
    }
  });
  ipcMain.on('cancel', (_event, id) => calls.get(id)?.());

  handle('tasks', () => tasks.toJSON());
  handle('tasks.cancel', id => tasks.cancel(id));
  handle('tasks.clear', () => tasks.clear());
  tasks.on('change', () => send('tasks', tasks.toJSON()));

  handle('updates', (name, action) => {
    if (name !== OWN && !installable(name)) find(name);
    if (action === 'get') return updates.get(name);
    if (!['check', 'cancel'].includes(action)) notRemoving(name);
    if (['check', 'download', 'cancel', 'install', 'installAndRestart', 'prepareGoBack'].includes(action)) {
      if (action === 'install') {
        if (removing.size) throw problem('tool.removing', 'A tool is being uninstalled'); // It could go into that folder.
        if (!installable(name)) throw problem('tool.unknown', `${name} cannot be installed`);
        const place = placeOf(name), around = [app.getPath('exe'), ...tools.map(tool => tool.path)].filter(file => ownPart(file) !== file).map(file => path.dirname(file)).find(folder => insideOf(folder, [place]).length);
        if (process.platform === 'win32' && around) throw problem('install.nested', `${place} is in the folder of another program`, { path: around }); // It would go with that one.
        mustBeFree(place, installs.leftBy(name)); // Before a long download.
      }
      const done = action === 'install' ? updates.install(name, placeOf(name)) : updates[action](name);
      done?.catch?.(() => {}); // The state and the list of tasks say it.
      return action === 'check' ? done?.then(() => {}) : undefined;
    }
    throw problem('request.unknown', String(action));
  });
}

function createWindow() {
  worn = JSON.stringify([ground(), buttons()]);
  win = new BrowserWindow({
    width: 1120, height: 760, minWidth: 760, minHeight: 540, show: false,
    backgroundColor: ground(), titleBarStyle: 'hidden', ...(process.platform !== 'darwin' && { titleBarOverlay: buttons() }),
    title: 'Kakunouko', icon: path.join(__dirname, 'branding', 'icon.png'), autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.once('ready-to-show', () => win.show());
  win.webContents.on('will-navigate', event => event.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.on('close', event => {
    if (quitting || tasks.active().every(task => task.fixed)) return; // An uninstaller goes on by itself.
    event.preventDefault();
    const zh = language(settings.read()) === 'zh-CN';
    dialog.showMessageBox(win, {
      type: 'question', cancelId: 1, defaultId: 1,
      buttons: zh ? ['退出', '继续任务'] : ['Quit', 'Keep going'],
      message: zh ? '还有任务没有完成' : 'Some tasks are not finished',
      detail: zh ? '退出会停止它们。已下载的部分会保留，下次接着下载。' : 'Quitting stops them. What was downloaded is kept and continues next time.',
    }).then(({ response }) => {
      if (response !== 0) return;
      quitting = true;
      win.close();
    });
  });
  win.loadFile(path.join(__dirname, 'dist', 'index.html'));
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });
  app.whenReady().then(() => {
    nativeTheme.themeSource = sourceOf(settings.read().theme);
    nativeTheme.on('updated', dress);
    const known = watchTools();
    tidy(tools, locks());
    serve();
    createWindow();
    // Windows knows of tools that have not run since they were installed.
    known.then(() => { for (const name of [OWN, ...tools.map(t => t.app)]) updates.check(name, FRESH)?.catch(() => {}); });
  });
  app.on('window-all-closed', async () => {
    for (const task of tasks.active()) tasks.cancel(task.id);
    await sessions.closeAll();
    app.quit();
  });
}
