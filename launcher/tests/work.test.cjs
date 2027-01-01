const assert = require('node:assert/strict');
const test = require('node:test');
const { setTimeout: sleep } = require('node:timers/promises');
const { Sessions } = require('../lib/sessions.cjs');
const { Tasks } = require('../lib/tasks.cjs');
const { repairClosed } = require('../lib/tools.cjs');
const { Updates } = require('../lib/updates.cjs');

const failure = key => Object.assign(new Error(key), { key });
const later = () => { let end; const promise = new Promise(resolve => { end = resolve; }); return { promise, end }; };

/** Kits that note what happens; `call` runs the function it is given. */
function kits(idle) {
  const log = [];
  const sessions = new Sessions(async app => {
    if (app === 'bad') throw failure('tool.lockMissing');
    log.push(`open ${app}`);
    return { call: async run => run(), close: async () => { log.push(`close ${app}`); } };
  }, idle);
  return { log, sessions };
}

test('a session is shared, and closed when nobody uses it', async () => {
  const { log, sessions } = kits(30);
  const work = later();
  const busy = sessions.call('a', () => work.promise);
  await sessions.call('a', () => 1);
  await sleep(80);
  assert.deepEqual(log, ['open a']);
  work.end(5);
  assert.equal(await busy, 5);
  await sleep(80);
  assert.deepEqual(log, ['open a', 'close a']);
  await sessions.call('a', () => 1);
  await sessions.renew('a');
  assert.deepEqual(log, ['open a', 'close a', 'open a', 'close a']);
});

test('moving waits for the others and holds them back', async () => {
  const { log, sessions } = kits(10_000);
  const work = later(), move = later();
  const busy = sessions.call('a', () => work.promise).then(() => log.push('a done'));
  await sessions.call('c', () => 1);
  const moving = sessions.alone('b', () => sessions.call('b', () => { log.push('moving'); return move.promise; }));
  const second = sessions.alone('a', async () => log.push('second'));
  await sleep(20);
  assert.ok(!log.includes('moving') && log.includes('close c'));
  work.end();
  await busy;
  await sleep(20);
  assert.ok(log.indexOf('close a') < log.indexOf('moving') && log.includes('close a'));
  let waited = false;
  const next = sessions.call('c', () => { waited = true; });
  await sleep(20);
  assert.ok(!waited && !log.includes('second'));
  move.end();
  await Promise.all([moving, second, next]);
  assert.ok(waited && log.includes('second'));
  await sessions.closeAll();
  await assert.rejects(sessions.alone('a', async () => { throw failure('x'); }), { key: 'x' });
  await sessions.call('c', () => 1); // The gate is open again.
  await sessions.closeAll();
  assert.equal(log.filter(x => x.startsWith('open')).length, log.filter(x => x.startsWith('close')).length);
});

test('a kit that ended or did not start is started again', async () => {
  const { log, sessions } = kits(10_000);
  await assert.rejects(sessions.call('bad', () => 1), { key: 'tool.lockMissing' });
  assert.equal(sessions.all.size, 0);
  await assert.rejects(sessions.call('a', () => { throw failure('kit.gone'); }), { key: 'kit.gone' });
  await sessions.call('a', () => 1);
  await assert.rejects(sessions.call('a', () => { throw failure('disk.full'); }), { key: 'disk.full' });
  assert.equal(log.filter(x => x === 'open a').length, 2);
  await sessions.closeAll();
});

test('tasks run in order, except those that only wait', async () => {
  const tasks = new Tasks(), first = later(), log = [];
  const one = tasks.run({ app: 'a', name: 'install' }, async (_signal, progress) => { progress({ percent: 1 }); await first.promise; log.push(1); return 'ok'; });
  const two = tasks.run({ app: 'b', name: 'install' }, async () => { log.push(2); throw failure('disk.full'); }).catch(e => e.key);
  const three = tasks.run({ app: 'b', name: 'install' }, async () => log.push(3)).catch(e => e.key);
  const now = tasks.run({ app: 'c', name: 'install-update', queued: false }, async () => log.push(0));
  await now;
  assert.deepEqual(tasks.toJSON().map(t => t.state), ['done', 'queued', 'queued', 'running']);
  assert.deepEqual(tasks.active('b').length, 2);
  tasks.cancel(3);
  first.end();
  assert.deepEqual(await Promise.all([one, two, three]), ['ok', 'disk.full', 'cancelled']);
  assert.deepEqual(log, [0, 1, 2]);
  assert.deepEqual(tasks.toJSON().map(t => t.state), ['done', 'cancelled', 'failed', 'done']);
  assert.ok(tasks.toJSON().every(t => !('stop' in t)));
});

test('a running task is stopped, and the list stays short', async () => {
  const tasks = new Tasks();
  const running = tasks.run({ app: 'a', name: 'install' }, signal => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(failure('cancelled')))));
  await sleep(5);
  for (let i = 0; i < 40; i++) await tasks.run({ app: 'b', name: 'usage', queued: false }, async () => {});
  assert.equal(tasks.list.length, 31); // The unfinished one stays however old it is.
  tasks.cancel(1);
  assert.ok(tasks.list.at(-1).stopping);
  await assert.rejects(running, { key: 'cancelled' });
  tasks.clear();
  assert.deepEqual(tasks.toJSON(), []);
});

test('a held session stays, and whoever needs the folders waits for it', async () => {
  const { log, sessions } = kits(10);
  const work = later();
  const held = sessions.hold('a', async () => { await work.promise; return sessions.call('a', () => 'inside'); });
  await sleep(60);
  assert.deepEqual(log, ['open a']);
  let moved = false;
  const moving = sessions.alone('b', async () => { moved = true; });
  await sleep(20);
  assert.equal(moved, false);
  work.end();
  assert.equal(await held, 'inside'); // Its own calls pass the gate.
  await moving;
  assert.deepEqual(log, ['open a', 'close a']);
});

test('renewing lets calls in progress finish', async () => {
  const { log, sessions } = kits(10_000);
  const work = later();
  const busy = sessions.call('a', async () => { await work.promise; log.push('answer'); });
  const renewed = sessions.renew('a');
  await sessions.call('a', () => log.push('next')); // Already with the new list.
  const alone = sessions.alone('b', async () => log.push('alone'));
  await sleep(20);
  assert.ok(!log.includes('alone'));
  work.end();
  await Promise.all([busy, renewed, alone]);
  assert.deepEqual(log.filter(x => x !== 'close a'), ['open a', 'open a', 'next', 'answer', 'alone']);
  assert.ok(log.indexOf('answer') < log.lastIndexOf('close a'));
});

/** Updates around a kit's updater that only notes what it is asked. */
function updates(own, more = {}) {
  const tasks = new Tasks(), options = {}, holds = [];
  const it = new Updates({
    tasks, find: () => ({ path: process.execPath, version: '1.0.0' }), call: async () => {}, releases: {}, changed() {}, after: async () => {}, own: { app: own, path: '/own/launcher', shutdown: async () => { holds.push('shutdown'); } },
    hold: async (app, action) => { holds.push(`hold ${app}`); try { return await action(); } finally { holds.push(`free ${app}`); } },
    createUpdater: o => {
      options[o.kit.info.app] = o;
      return { state: { state: 'ready' }, notices: [], onChange: () => () => {}, cancel() {}, download: async () => { holds.push('download'); return { state: 'ready' }; }, previous: async () => null };
    },
    mustBeOwn() {}, ...more,
  });
  return { it, tasks, options, holds };
}

test('the launcher waits for the updates of other tools before it restarts', async () => {
  const { it, tasks, options } = updates('launcher');
  await it.get('launcher');
  assert.equal(await options.launcher.busy(), null);
  const work = later();
  const other = tasks.run({ app: 'x', name: 'install-update', queued: false }, () => work.promise);
  assert.equal(await options.launcher.busy(), 'task');
  work.end();
  await other;
  const own = later(), mine = tasks.run({ app: 'launcher', name: 'install-update', queued: false }, () => own.promise);
  assert.equal(await options.launcher.busy(), null);
  own.end();
  await mine;
});

test('every desktop tool and the launcher have an address on the site', () => {
  const releases = require('../releases.json'), { tools } = require('../catalog.json');
  assert.deepEqual(Object.keys(releases).sort(), ['kakunouko-launcher', ...tools.filter(tool => tool.kind === 'desktop').map(tool => tool.app)].sort());
  for (const [app, addresses] of Object.entries(releases)) assert.deepEqual(addresses, [`https://slassgear.com/downloads/${app}/release.json`]);
});

test('the folder of installers stays during a download', async () => {
  const { it, holds } = updates('launcher');
  await it.download('x');
  assert.deepEqual(holds, ['hold x', 'download', 'free x']);
});

test('an update waits for a move, and for a tool that is gone it fails', async () => {
  let tool = { path: process.execPath, version: '1.0.0' };
  const { it, tasks, options } = updates('launcher', { find: () => tool });
  await it.get('x');
  for (const name of ['repair', 'locations.move', 'clean']) {
    const work = later(), task = tasks.run({ app: 'other', name }, () => work.promise);
    await sleep(1);
    assert.equal(await options.x.busy(), 'task', name);
    work.end();
    await task;
  }
  tool = undefined;
  await assert.rejects(options.x.busy(), { key: 'tool.unknown' });
});

test('the tool is looked at again once its update has the folders for itself', async () => {
  const gate = later(), asked = [];
  const { it, options } = updates('launcher', { hold: async (_app, action) => { await gate.promise; return action(); } });
  await it.get('x');
  let open = false;
  const done = options.x.managed.install('/none', '', async () => { asked.push('still'); return !open; });
  await sleep(5);
  assert.deepEqual(asked, []);
  open = true;
  gate.end();
  assert.equal(await done, false);
});

test('a repair stops when the tool is opened before anything was replaced', async () => {
  let open = false;
  const run = steps => (signal, report) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(failure('cancelled')));
    (async () => { for (const stage of steps) { report({ stage, component: 'a' }); await sleep(20); } resolve('done'); })();
  });
  const signal = new AbortController().signal, seen = [];
  assert.equal(await repairClosed(async () => open, run(['verify', 'download', 'unpack']), signal, p => seen.push(p.stage)), 'done');
  assert.deepEqual(seen, ['verify', 'download', 'unpack']);
  await assert.rejects(repairClosed(async () => true, run([]), signal, () => {}), { key: 'store.inUse' });
  await assert.rejects(repairClosed(async () => open, run(['verify', 'unpack', 'unpack', 'unpack']), signal, p => { open = p.stage === 'unpack'; }), { key: 'store.inUse' });
  open = false;
  await assert.rejects(repairClosed(async () => open, run(['verify', 'verify']), signal, () => { open = true; }), { key: 'store.inUse' });
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 5);
  await assert.rejects(repairClosed(async () => false, run(['verify', 'verify']), stop.signal, () => {}), { key: 'cancelled' });
});

test('a cancel during the installation counts when the update has to wait again', async () => {
  const again = later(), listeners = new Set();
  let cancelled = 0;
  const updater = {
    state: { state: 'ready' }, notices: [], onChange: l => { listeners.add(l); return () => listeners.delete(l); },
    set(state) { this.state = { state }; for (const l of listeners) l(this.state); },
    cancel() { if (this.state.state === 'waiting') { cancelled++; this.set('ready'); } },
    async installAndRestart() { this.set('installing'); await again.promise; this.set('waiting'); await sleep(5); if (this.state.state === 'waiting') this.set('idle'); },
  };
  const { it, tasks } = updates('launcher', { createUpdater: () => updater });
  const done = it.installAndRestart('x');
  await sleep(1);
  it.cancel('x');
  again.end();
  await assert.rejects(done, { key: 'cancelled' });
  assert.equal(cancelled, 1);
  assert.equal(tasks.list[0].state, 'cancelled');
});

test('a fixed task cannot be cancelled', async () => {
  const tasks = new Tasks();
  let finish;
  const done = tasks.run({ app: 'deck', name: 'uninstall', queued: false, fixed: true }, signal => new Promise(resolve => { finish = () => resolve(signal.aborted); }));
  tasks.cancel(tasks.list[0].id);
  assert.equal(tasks.list[0].stopping, false);
  finish();
  assert.equal(await done, false);
});

test('what somebody put into the folder only stops a version that would delete it', async () => {
  let version = '0.4.2', previous = '0.4.1';
  const { it, options, holds } = updates('launcher', { mustBeOwn: () => { throw failure('update.inside'); } });
  const create = it.createUpdater;
  it.createUpdater = o => ({ ...create(o), get state() { return { state: 'ready', version }; }, previous: async () => ({ version: previous }), prepareGoBack: async () => { holds.push('back'); return { state: 'ready' }; } });
  await it.download('tape-deck');
  assert.ok(holds.includes('download'));
  await assert.rejects(it.prepareGoBack('tape-deck'), { key: 'update.inside' });
  previous = '0.4.2';
  await it.prepareGoBack('tape-deck');
  assert.ok(holds.includes('back'));
  version = '0.4.1';
  assert.throws(() => it.download('tape-deck'), { key: 'update.inside' });
  await assert.rejects(options['tape-deck'].managed.install('/none', '', async () => true), { key: 'update.inside' });
});

test('an update stops at what somebody put into the folder, before the download and before the installation', async () => {
  let files = ['/deck/songs'];
  const { it, options, holds } = updates('launcher', { mustBeOwn: () => { if (files.length) throw failure('update.inside'); } });
  assert.throws(() => it.download('x'), { key: 'update.inside' });
  assert.deepEqual(holds, []);
  await it.get('x');
  await assert.rejects(options.x.managed.install('/none', '', async () => true), { key: 'update.inside' });
  assert.throws(() => it.download('launcher'), { key: 'update.inside' });
  await it.get('launcher');
  await assert.rejects(options.launcher.shutdown(), { key: 'update.inside' });
  files = [];
  await options.launcher.shutdown();
  assert.deepEqual(holds, ['hold x', 'free x', 'shutdown']);
  await it.download('x');
  assert.ok(holds.includes('download'));
});
