// The page in a real browser on top of the real program. SHOTS=<folder> keeps pictures.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer as createHttp } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import tailwind from '@tailwindcss/vite';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import kitModule from '../../electron/src/kit.cjs';

const here = import.meta.dirname, root = path.resolve(here, '../../..');
const temp = mkdtempSync(path.join(os.tmpdir(), 'kakunouko-'));
const exe = process.platform === 'win32' ? '.exe' : '';
const program = process.env.KAKUNOUKO ?? path.join(temp, 'kakunouko' + exe);
const shots = process.env.SHOTS;
const at = (...names) => path.join(temp, ...names);
const files = {};
let slow = false, vite, web, browser, base;

before(async () => {
  if (!process.env.KAKUNOUKO) execFileSync('go', ['build', '-o', program, './cmd/kakunouko'], { cwd: root });
  mkdirSync(at('pack/bin'), { recursive: true });
  writeFileSync(at('pack/bin/tool'), randomBytes(500_000));
  execFileSync('tar', ['-czf', 'p.tar.gz', '-C', 'pack', 'bin'], { cwd: temp });
  files['p.tar.gz'] = readFileSync(at('p.tar.gz'));
  files['m.bin'] = randomBytes(3 << 20);
  web = createHttp(async (request, response) => {
    const data = files[request.url.split('/').pop()];
    const start = Number(/bytes=(\d+)/.exec(request.headers.range ?? '')?.[1] ?? 0);
    response.writeHead(start ? 206 : 200, { 'Content-Length': data.length - start, ...start && { 'Content-Range': `bytes ${start}-${data.length - 1}/${data.length}` } });
    for (let i = start; i < data.length && !response.destroyed; i += 65536) {
      response.write(data.subarray(i, i + 65536));
      if (slow) await new Promise(resolve => setTimeout(resolve, 100));
    }
    response.end();
  }).listen(0, '127.0.0.1');
  vite = await createServer({ root: here, configFile: false, plugins: [tailwind()], logLevel: 'error', server: { port: 0, host: '127.0.0.1', fs: { allow: [path.dirname(here)] } } });
  await vite.listen();
  base = vite.resolvedUrls.local[0];
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  await vite?.close();
  web?.close();
  rmSync(temp, { recursive: true, force: true });
});

function writeLock() {
  const pin = name => ({ name, size: files[name].length, sha256: createHash('sha256').update(files[name]).digest('hex') });
  const common = { version: '1', platform: 'any', license: 'x' };
  writeFileSync(at('components.json'), JSON.stringify({
    schema: 'slassgear.components', schema_version: 1, app: 'test',
    components: [
      { ...common, id: 'pack', kind: 'pack', format: 'tar.gz', checks: ['bin/tool'], files: [pin('p.tar.gz')], sources: [{ type: 'url', base: 'https://example.invalid/' }] },
      { ...common, id: 'model', kind: 'model', path: 'sub/m.bin', files: [pin('m.bin')], sources: [{ type: 'huggingface', repo: 'o/r', revision: 'a'.repeat(40), file: 'm.bin' }] },
    ],
    features: [{ id: 'all', components: ['pack', 'model'] }],
  }));
}

/** A page with its own home. `dialogs` answers the system dialogs in turn. */
async function open(t, name, query = '') {
  writeLock();
  const home = at(name);
  mkdirSync(home, { recursive: true });
  process.env.SLASSGEAR_HOME = path.join(home, 'root');
  const kit = await kitModule.Kit.open({ program, lock: at('components.json'), version: '1.0.0' });
  await kit.call('locations.set', { kind: 'models', path: path.join(home, 'models'), keep: false }); // Never the user's own.
  const address = `http://127.0.0.1:${web.address().port}/`;
  await kit.call('mirrors.set', { models: address, packs: address });
  const page = await browser.newPage({ viewport: { width: 960, height: 900 } });
  const it = { home, kit, page, dialogs: [], released: 0, errors: [], actions: [], update: { state: { state: 'idle' }, notices: [], previous: null } };
  page.on('pageerror', error => it.errors.push(String(error)));
  page.on('console', message => message.type() === 'error' && it.errors.push(message.text()));
  const running = new Map();
  await page.exposeFunction('hostCall', async (id, method, params) => {
    const stop = new AbortController();
    running.set(id, stop);
    try {
      return { result: await kit.call(method, params, { signal: stop.signal, progress: p => page.evaluate(([i, value]) => window.progress[i]?.(value), [id, p]).catch(() => {}) }) };
    } catch (error) {
      return { problem: { key: error.key, detail: error.message, values: error.values } };
    }
  });
  await page.exposeFunction('hostCancel', id => running.get(id)?.abort());
  await page.exposeFunction('hostDialog', kind => {
    if (kind === 'release') { it.released++; return null; }
    return it.dialogs.shift() ?? null;
  });
  await page.exposeFunction('hostUpdate', action => { if (action === 'get') return it.update; it.actions.push(action); });
  it.show = async update => { Object.assign(it.update, update); await page.evaluate(() => window.changed()); };
  it.shot = async label => shots && page.screenshot({ path: path.join(shots, `${label}.png`), fullPage: true });
  it.button = (label, scope = page) => scope.getByRole('button', { name: label, exact: true });
  await page.goto(base + query);
  t.after(async () => { await page.close(); await kit.close(); });
  return it;
}

test('install, cancel, continue, move and clean', async t => {
  const it = await open(t, '用户 a');
  const { page, button } = it;
  await page.getByText('需下载').waitFor();
  await it.shot('1-new');
  slow = true;
  await button('安装').click();
  await page.getByText('/s').first().waitFor();
  await it.shot('2-progress');
  assert.ok(await button('更改').first().isDisabled());
  await button('取消').click();
  slow = false;
  await button('继续下载').click();
  await button('检查并修复').waitFor();
  assert.equal(await page.getByRole('alert').count(), 0);

  // A bad disk damages what we installed without touching its time: that is fetched again.
  const model = path.join(it.home, 'models/sub/m.bin');
  const bytes = readFileSync(model), time = path.join(it.home, 'time');
  execFileSync('touch', ['-r', model, time]); // Node would round it.
  bytes[5] ^= 1;
  writeFileSync(model, bytes);
  execFileSync('touch', ['-r', time, model]);
  await button('检查并修复').click();
  await button('取消').waitFor({ state: 'detached' });
  await button('检查并修复').waitFor();
  assert.deepEqual(readFileSync(model), files['m.bin']);

  // Written since: it may be the user's own, so it takes a second yes.
  writeFileSync(model, bytes.subarray(0, 1000));
  await page.reload();
  await page.getByText('已损坏').first().waitFor();
  assert.equal(await button('安装').count(), 0);
  await button('检查并修复').click();
  await page.getByText('的内容不对').waitFor();
  assert.equal(statSync(model).size, 1000);
  await button('下载新文件，旧文件改名保留').click();
  await page.getByText('的内容不对').waitFor({ state: 'detached' });
  await button('取消').waitFor({ state: 'detached' });
  await button('检查并修复').waitFor();
  assert.deepEqual(readFileSync(model), files['m.bin']);

  // A file of the user stays unless asked for.
  writeFileSync(path.join(it.home, 'models/mine.bin'), 'mine');
  const place = page.getByRole('group', { name: '模型' });
  it.dialogs.push(path.join(it.home, 'big', 'models'));
  await button('更改', place).click();
  await page.getByLabel('把现有内容搬过去').check();
  await page.getByLabel('连同我自己放入的模型').waitFor();
  await it.shot('3-move');
  await button('应用').click();
  await place.getByText('继续读取').waitFor();
  assert.ok(existsSync(path.join(it.home, 'big/models/sub/m.bin')) && !existsSync(model));
  assert.equal(readFileSync(path.join(it.home, 'models/mine.bin'), 'utf8'), 'mine');
  assert.ok(it.released >= 2);

  it.dialogs.push(path.join(it.home, 'big', 'models', 'inner'));
  await button('更改', place).click();
  await page.getByLabel('把现有内容搬过去').check();
  await button('应用').click();
  await page.getByText('不能互相包含').waitFor();

  await button('查看占用').click();
  await page.getByText('用于 test').first().waitFor();
  assert.equal(await page.getByRole('checkbox', { disabled: false }).count(), 0); // All is needed.
  await button('开始体检').click();
  await page.getByText('主模型 已就绪').waitFor();
  it.dialogs.push(path.join(it.home, 'report.zip'));
  await button('导出诊断信息').click();
  await page.getByText('已导出').waitFor();
  assert.ok(existsSync(path.join(it.home, 'report.zip')));
  await it.shot('4-full');

  // Hand everything to a computer without a network.
  it.dialogs.push(path.join(it.home, 'out'));
  mkdirSync(path.join(it.home, 'out'));
  await button('制作离线包').click();
  const made = page.getByRole('region', { name: '离线包' }).getByText(path.join(it.home, 'out'));
  await made.waitFor();
  const bundle = (await made.textContent()).trim();
  assert.deepEqual(it.errors, []);

  const other = await open(t, 'offline');
  await other.kit.call('mirrors.set', { models: 'http://127.0.0.1:1/', packs: 'http://127.0.0.1:1/' });
  other.dialogs.push(bundle);
  await other.button('导入离线包').click();
  await other.page.getByText('将安装 2 项').waitFor();
  await other.shot('5-bundle');
  await other.button('安装', other.page.getByRole('region', { name: '离线包' })).click();
  await other.button('检查并修复').waitFor();
  assert.deepEqual(readFileSync(path.join(other.home, 'models/sub/m.bin')), files['m.bin']);
});

test('a chosen file that is gone is forgotten, and a folder without permission is read', { skip: process.platform === 'win32' }, async t => {
  const it = await open(t, 'chosen');
  const { page, button } = it, file = path.join(it.home, 'mine', 'x.bin');
  mkdirSync(path.dirname(file));
  writeFileSync(file, files['m.bin']);
  await page.locator('summary').first().click();
  assert.equal(await button('不再使用指定的文件').count(), 0);
  it.dialogs.push(file);
  await button('使用已有文件').click();
  await button('不再使用指定的文件').waitFor();
  rmSync(file);
  await page.reload();
  await page.locator('summary').first().click();
  await it.shot('6-chosen');
  await button('不再使用指定的文件').click();
  await button('不再使用指定的文件').waitFor({ state: 'detached' });

  const library = path.join(it.home, 'library');
  mkdirSync(path.join(library, 'sub'), { recursive: true });
  writeFileSync(path.join(library, 'sub/m.bin'), files['m.bin']);
  chmodSync(library, 0o555);
  t.after(() => chmodSync(library, 0o755));
  const place = page.getByRole('group', { name: '模型' });
  it.dialogs.push(library);
  await button('更改', place).click();
  await button('应用', place).click();
  await page.getByText('不能写入').waitFor();
  await it.shot('7-read-only');
  await button('只读取这里的模型', place).click();
  await place.getByText(library).waitFor();
  const { models } = await it.kit.call('locations.get');
  assert.deepEqual(models.map(l => l.path), [path.join(it.home, 'models'), library]);
  assert.deepEqual(it.errors, []);
});

test('a damaged file of the user is replaced only after a second yes', async t => {
  const it = await open(t, 'own');
  const file = path.join(it.home, 'models/sub/m.bin');
  mkdirSync(path.dirname(file), { recursive: true });
  const other = Buffer.alloc(files['m.bin'].length, 7);
  writeFileSync(file, other);
  await it.page.reload();
  await it.button('安装').click();
  await it.page.getByText('的内容不对').waitFor();
  assert.deepEqual(readFileSync(file), other);
  await it.shot('6-replace');
  await it.button('下载新文件，旧文件改名保留').click();
  await it.button('检查并修复').waitFor();
  assert.deepEqual(readFileSync(file), files['m.bin']);
});

test('updates', async t => {
  const it = await open(t, 'updates', '?locale=en&dark');
  const { page, button } = it;
  const section = page.getByRole('region', { name: 'App updates' });
  await it.show({ state: { state: 'available', version: '1.1.0', notes: { en: 'Faster', 'zh-CN': '更快' }, size: 300e6, how: 'in-app' }, previous: { version: '0.9.0' },
    notices: [{ id: 'a', level: 'info', until: '', text: { en: 'The mirror is down today.', 'zh-CN': '' } }] });
  await section.getByText('The mirror is down today.').waitFor();
  await it.shot('7-update-en');
  await button('Download (286 MB)', section).click();
  await it.show({ state: { state: 'downloading', version: '1.1.0', percent: 40, rate: 5e6 } });
  assert.equal(await section.getByRole('progressbar').getAttribute('aria-valuenow'), '40');
  await it.show({ state: { state: 'ready', version: '1.1.0' } });
  await button('Restart and install', section).click();
  await it.show({ state: { state: 'waiting', version: '1.1.0', reason: 'render' } });
  await button('Cancel', section).click();
  await it.show({ state: { state: 'latest' } });
  await button('Go back to 0.9.0').click();
  await it.show({ state: { state: 'failed', key: 'release.invalid', detail: 'not JSON' } });
  await section.getByText('is not valid and was not used').waitFor();
  // Asked for in the window, so the answer stays there; found out on its own, it does not.
  await it.show({ state: { state: 'failed', key: 'update.failed', detail: 'x', version: '1.1.0' } });
  const told = page.getByRole('status').filter({ hasText: 'did not finish' });
  await button('Try again', told).click();
  await it.show({ state: { state: 'failed', key: 'release.unreachable', detail: 'x', check: true } });
  await page.getByRole('status').filter({ hasText: 'Could not check for updates' }).waitFor();
  await it.show({ state: { state: 'queued', version: '1.1.0' } });
  await button('Cancel', section).click();
  assert.deepEqual(it.actions, ['download', 'installAndRestart', 'cancel', 'prepareGoBack', 'check', 'cancel']);
  assert.deepEqual(it.errors, []);
});

test('only some of the parts', async t => {
  const { page } = await open(t, 'parts', '?locale=en&sections=locations,usage');
  await page.getByRole('region', { name: 'Locations' }).waitFor();
  assert.deepEqual(await page.getByRole('region').evaluateAll(all => all.map(e => e.ariaLabel)), ['Locations', 'Space', 'App updates']);
});

test('as cards', async t => {
  const it = await open(t, 'cards', '?cards');
  const { page } = it;
  const part = page.getByRole('region', { name: '存放位置' });
  await part.waitFor();
  const [title, first] = await Promise.all([part.getByRole('heading').boundingBox(), part.getByRole('group').first().boundingBox()]);
  assert.ok(first.y >= title.y + title.height, 'the title is above its card');
  await it.shot('8-cards');
  assert.deepEqual(it.errors, []);
});
