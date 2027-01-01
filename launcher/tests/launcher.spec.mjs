import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { bin, packaged, world } from './world.mjs';

let it, run;
const both = { 'h3-comfyui': ['runtime-pack', 'main'] };
test.beforeEach(async () => { it = await world(); });
test.afterEach(async () => {
  await run?.app.close().catch(() => {});
  run = undefined;
  await it.end();
});
const region = name => run.page.getByRole('region', { name });
const button = (name, inside = run.page) => inside.getByRole('button', { name, exact: true });
const tab = name => run.page.getByRole('navigation').getByRole('button', { name });
const row = name => run.page.getByRole('listitem', { name });
const look = name => run.page.getByRole('radio', { name });
/** Where the first page shows a tool: its row, or in the hangar the stage after a click on its tile. */
async function shown(name) {
  const tile = run.page.getByRole('tab', { name });
  if (await run.page.getByRole('tablist').count() === 0) return row(name);
  await tile.click();
  return run.page.getByRole('tabpanel', { name });
}

test('a computer without tools shows the catalogue; look and language stay', async () => {
  run = await it.start();
  await expect(run.page.getByText('还没有找到 SG 工具')).toBeVisible();
  await expect(region('其他 SG 工具').getByRole('listitem')).toHaveCount(7);
  await button('在线打开', row('Null Matte')).click();
  await button('官网', row('Rift Frame')).click();
  expect(await run.asked()).toEqual(['https://slassgear.com/apps/matting/', 'https://slassgear.com/tools/h3-character-studio/']);
  // The bundles on the network drives open at their row. A tool under review has none, and no other download.
  for (const name of ['Rift Frame', 'Tape Deck']) await button('网盘离线包', row(name)).click();
  expect((await run.asked()).slice(2)).toEqual(['https://slassgear.com/downloads/#h3-offline-win', 'https://slassgear.com/downloads/#ace-offline-win']);
  await expect(button('网盘离线包')).toHaveCount(2);
  for (const name of ['Shot Rail', 'The Silent Cartographer']) await expect(row(name)).toContainText('监修中');
  await expect(run.page.getByText('监修中')).toHaveCount(2);
  await expect(row('Shot Rail')).toContainText('暂不提供下载');
  await button('设置').click();
  await expect(run.page.getByText('还不能在这里检查更新')).toBeVisible();
  await button('前往官网').click();
  expect((await run.asked()).at(-1)).toBe('https://slassgear.com/downloads/#kakunouko');
  await expect(button('检查更新')).toHaveCount(0);
  await expect(look('浅色')).toBeChecked();
  await look('深色').click();
  await expect(run.page.locator('html')).toHaveClass('dark');
  await run.page.getByLabel('语言').selectOption('en');
  await expect(run.page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
  expect(run.errors).toEqual([]);
  await run.app.close();
  run = await it.start();
  await expect(run.page.locator('html')).toHaveClass('dark');
  await expect(run.page.getByText('No SG tools found yet')).toBeVisible();
  await run.page.evaluate(() => document.querySelector('main').scrollTo(0, 9999));
  await run.shot('workbench-empty-en');
  await button('Website', row('Shot Rail')).click();
  await button('Offline bundle', row('Tape Deck')).click();
  expect(await run.asked()).toEqual(['https://slassgear.com/en/tools/shot-rail/', 'https://slassgear.com/en/downloads/#ace-offline-win']);
});

for (const theme of ['light', 'slassgear']) test(`open, install, cancel, repair, and what it takes: ${theme}`, async () => {
  const hangar = theme === 'slassgear';
  const rift = it.addTool('rift-frame', both), maps = it.addTool('silent-cartographer', { runtime: ['runtime-pack'], 'core-krea2': ['main', 'extra'] },
    { titles: { 'core-krea2': { 'zh-CN': 'Krea 2', en: 'Krea 2' } } });
  it.addTool('some-new-tool', { stuff: ['extra'] });
  await it.useSite(rift.lock);
  const before = readFileSync(it.at('shared/apps/rift-frame.json'), 'utf8');
  run = await it.start({ theme });
  await (hangar ? expect(run.page.getByRole('tab')).toHaveCount(8) : expect(region('已安装').getByRole('listitem')).toHaveCount(3));
  await expect(await shown('Rift Frame')).toContainText('1 项未安装');
  await expect(await shown('The Silent Cartographer')).toContainText('2 项未安装');
  await expect(await shown('some-new-tool')).toContainText('版本 1.0.0');
  await button('打开', await shown('Rift Frame')).click();
  await expect.poll(rift.log).toMatch(/^1\.0\.0 args=0 appimage="" /);

  it.slow = true;
  await button('管理', await shown('The Silent Cartographer')).click();
  await expect(region('运行环境与模型')).toContainText('Krea 2');
  await button('安装', region('运行环境与模型')).nth(1).click();
  await expect(run.page.getByTestId('task-strip')).toContainText('The Silent Cartographer · 安装 · Krea 2 · 正在下载');
  await button('返回').click();
  await button('管理', await shown('Rift Frame')).click();
  // Waits behind the first, which has begun with a model that both use.
  await region('运行环境与模型').getByRole('button', { name: /^(安装|继续下载)$/ }).click();
  await tab('任务').click();
  const list = run.page.getByRole('list', { name: '任务' }).getByRole('listitem');
  await expect(list).toHaveCount(2);
  await expect(list.nth(0)).toContainText('正在下载');
  await expect(list.nth(1)).toContainText('排队中');
  await run.shot(`tasks-running-${theme}`);
  await button('取消', list.nth(0)).click();
  await expect(list.filter({ hasText: 'The Silent Cartographer' })).toContainText('已取消');
  it.slow = false;
  await expect(list.filter({ hasText: 'Rift Frame' })).toContainText('已完成');
  await button('清除已结束的').click();
  await expect(run.page.getByText('没有任务', { exact: true })).toBeVisible();

  await tab('工具').click();
  await expect(await shown('Rift Frame')).toContainText('内容已就绪');
  // What Rift Frame installed counts for the other tool as well.
  await expect(await shown('The Silent Cartographer')).toContainText('1 项未安装');
  const model = path.join(it.at('home/Models/shared/test/main.safetensors')), good = readFileSync(model);
  writeFileSync(model, good.subarray(0, 1000));
  await tab('共用内容').click();
  await tab('工具').click();
  await expect(await shown('Rift Frame')).toContainText('需要修复');
  await button('管理', await shown('Rift Frame')).click();
  await button('检查并修复').click();
  await button('下载新文件，旧文件改名保留').click(); // Somebody wrote the file, so it takes a second yes.
  await expect.poll(() => existsSync(model) && readFileSync(model).equals(good)).toBe(true);
  await button('开始体检').click();
  await expect(region('体检')).toContainText('main 已就绪');

  await tab('共用内容').click();
  await expect(region('占用与清理')).toContainText('用于 Rift Frame, The Silent Cartographer');
  await run.answer(it.at('big disk'));
  await button('更改', run.page.getByRole('group', { name: '模型' })).click();
  await run.page.getByText('把现有内容搬过去').click();
  await button('应用').click();
  await expect.poll(() => existsSync(it.at('big disk/test/main.safetensors'))).toBe(true);
  await expect(run.page.getByTestId('task-strip')).toHaveCount(0);
  expect(existsSync(model)).toBe(false);
  await tab('工具').click();
  await expect(await shown('Rift Frame')).toContainText('内容已就绪');
  expect(readFileSync(it.at('shared/apps/rift-frame.json'), 'utf8')).toBe(before);
  expect(maps.log()).toBe('');
  expect(run.errors).toEqual([]);
});

test('the launcher and a tool install the same content at once', async () => {
  const rift = it.addTool('rift-frame', both);
  await it.useSite(rift.lock);
  run = await it.start();
  it.slow = true;
  await button('管理', row('Rift Frame')).click();
  const other = it.kakunouko(rift.lock, 'install');
  await button('安装', region('运行环境与模型')).click();
  const { code, err } = await other;
  expect(code, err).toBe(0);
  await expect(button('检查并修复')).toBeVisible();
  expect(it.requests.filter(name => name === 'main.safetensors')).toHaveLength(1);
  expect(it.requests.filter(name => name === 'runtime.tar.gz')).toHaveLength(1);
});

test('tools go on without the launcher', async () => {
  const rift = it.addTool('rift-frame', both);
  await it.useSite(rift.lock);
  run = await it.start();
  await button('管理', row('Rift Frame')).click();
  await button('安装', region('运行环境与模型')).click();
  await expect(button('检查并修复')).toBeVisible();
  await run.app.close();
  run = undefined;
  // What an uninstall takes away. The program folder holds nothing that a tool names.
  rmSync(it.at('profile'), { recursive: true });
  expect(readdirSync(it.at('shared/apps'))).toEqual(['rift-frame.json']);
  const settings = readFileSync(it.at('shared/settings.json'), 'utf8') + readFileSync(it.at('shared/verified.json'), 'utf8');
  for (const text of ['kakunouko-launcher', JSON.stringify(it.at('profile')).slice(1, -1)]) expect(settings).not.toContain(text);
  execFileSync(rift.program, { env: it.env });
  expect(rift.log()).toMatch(/^1\.0\.0 /);
  const status = await it.kakunouko(rift.lock, 'status');
  expect(status.code, status.err).toBe(0);
  expect(status.out.match(/"state": ?"ready"/g)).toHaveLength(2);
  expect((await it.kakunouko(rift.lock, 'repair')).code).toBe(0);
});

test('nothing is repaired below a tool that is open', async () => {
  const rift = it.addTool('rift-frame', both, { stay: true });
  await it.useSite(rift.lock);
  run = await it.start();
  await button('打开', row('Rift Frame')).click();
  await expect.poll(rift.log).toContain('1.0.0 ');
  await button('管理', row('Rift Frame')).click();
  await button('安装', region('运行环境与模型')).click();
  const packs = it.at('shared/components');
  await expect(button('检查并修复')).toBeVisible();
  const file = path.join(packs, readdirSync(packs).find(name => name.startsWith('runtime-pack-')), 'bin/tool'), good = readFileSync(file);
  writeFileSync(file, 'changed');
  await button('检查并修复').click();
  await expect(region('运行环境与模型')).toContainText('请关闭后重试');
  expect(readFileSync(file, 'utf8')).toBe('changed');
  rift.quit();
  await expect.poll(async () => {
    await button('检查并修复').click();
    await expect(button('取消', region('运行环境与模型'))).toHaveCount(0);
    return readFileSync(file).equals(good);
  }).toBe(true);
});

/** Puts two versions of an installer on the server, and a record that names them at these folders of it. */
function release(app, folders = [''], old, [fresh, before] = ['1.1.0', '1.0.0']) {
  const windows = process.platform === 'win32', target = windows ? 'windows-x64-nsis' : 'linux-x64-appimage';
  const files = version => {
    const name = `Tool-${version}${windows ? '.exe' : '.AppImage'}`;
    writeFileSync(it.at('site', name), readFileSync(bin(`tool-${version}`)));
    const all = JSON.parse(execFileSync(bin('kakunouko-release'), ['installers', `${target}=${it.at('site', name)}`], { encoding: 'utf8' }));
    all[target].urls = folders.map(folder => it.site + folder + name);
    return all;
  };
  writeFileSync(it.at('site', `${app}.json`), JSON.stringify({ schema: 'slassgear.release', schema_version: 1, app, channel: 'site', version: old ?? fresh,
    published_at: '2026-01-01T00:00:00Z', notes: { 'zh-CN': '更快', en: 'Faster' }, files: files(fresh), notices: [], ...(!old && { previous: { version: before, files: files(before) } }) }));
  return [`${it.site}${app}.json`];
}

for (const theme of ['light', 'slassgear']) test(`update a tool that is open, and go back: ${theme}`, async () => {
  const rift = it.addTool('rift-frame', both, { stay: true });
  it.setReleases({ 'rift-frame': release('rift-frame', ['changed/', '']) }); // The first address sends something else.

  run = await it.start({ theme });
  await expect(await shown('Rift Frame')).toContainText('可更新到 1.1.0');
  await button('打开', await shown('Rift Frame')).click();
  await expect.poll(rift.log).toContain('1.0.0 ');
  await button('管理', await shown('Rift Frame')).click();
  const part = region('应用更新');
  await part.getByRole('button', { name: /^下载更新/ }).click();
  await button('重启并安装').click();
  await expect(run.page.getByTestId('task-strip')).toContainText('请关闭这个工具，之后自动安装');
  await run.shot(`update-waiting-${theme}`);
  expect(readFileSync(rift.program).equals(readFileSync(bin('tool-1.0.0')))).toBe(true);
  rift.quit();
  await expect.poll(rift.log).toContain('\n1.1.0 ');
  expect(readFileSync(rift.program).equals(readFileSync(bin('tool-1.1.0')))).toBe(true);
  await expect(part).toContainText('当前版本 1.1.0');
  await expect(run.page.getByTestId('task-strip')).toHaveCount(0);
  await expect(button('退回 1.0.0')).toBeVisible();
  await button('检查更新').click();
  await expect(part).toContainText('已是最新版本');
  await button('退回 1.0.0').click();
  rift.quit();
  await button('重启并安装').click();
  await expect.poll(() => rift.log().split('\n').filter(line => line.startsWith('1.0.0 ')).length).toBe(2);
  await expect(part).toContainText('当前版本 1.0.0');
  rift.quit();
  expect(run.errors).toEqual([]);
});

/** Where a new tool goes below `folder`. */
const placed = (folder, name) => (process.platform === 'win32' ? path.join(folder, name, `${name}.exe`) : path.join(folder, `${name.replaceAll(' ', '-')}.AppImage`));

for (const theme of ['light', 'slassgear']) test(`install a tool that is not there, and open it: ${theme}`, async () => {
  it.setReleases({ 'tape-deck': release('tape-deck', ['changed/', '']), 'shot-rail': release('shot-rail') }); // The first address sends something else.
  const folder = it.at('my tools'), program = placed(folder, 'Tape Deck');
  mkdirSync(folder);
  run = await it.start({ theme });
  await expect(button('安装', await shown('Shot Rail'))).toHaveCount(0); // Under review.
  await expect(button('安装', await shown('Rift Frame'))).toHaveCount(0); // Nobody offers it here.
  // Nor does the main process do it when the page asks.
  const refused = await run.page.evaluate(() => Promise.all(['shot-rail', 'rift-frame', '../x', 'kakunouko-launcher'].flatMap(app => [window.launcher.place(app, true), window.launcher.updates(app, 'install')])));
  expect(refused.map(answer => answer.problem?.key)).toEqual(Array(8).fill('tool.unknown'));
  await button('安装', await shown('Tape Deck')).click();
  const part = region('安装'), place = part.getByRole('group', { name: '安装位置' });
  await expect(part).toContainText('版本 1.1.0');
  if (process.platform === 'linux') await expect(place).toContainText(placed(it.at('home/Applications'), 'Tape Deck'));
  await run.answer(folder);
  await button('更改', place).click();
  await expect(place).toContainText(program);
  await run.shot(`install-${theme}`);

  it.slow = true;
  const start = part.getByRole('button', { name: /^安装 \(/ });
  await start.click();
  await expect(run.page.getByTestId('task-strip')).toContainText('Tape Deck · 安装工具');
  await button('取消', part).click();
  await expect(start).toBeVisible();
  it.slow = false;
  expect(existsSync(program)).toBe(false);
  await start.click();
  await expect(run.page.getByRole('main')).toContainText(program); // Now the page of an installed tool.
  await expect(button('打开')).toBeFocused();
  await expect(region('应用更新')).toContainText('当前版本 1.1.0');
  await expect(region('应用更新')).toContainText('已是最新版本');
  expect(readFileSync(program).equals(readFileSync(bin('tool-1.1.0')))).toBe(true);
  await run.shot(`installed-${theme}`);

  // It is still known after a restart, although it has never run.
  await run.app.close();
  run = await it.start({ theme });
  const log = it.prepare(program, 'tape-deck', { engine: ['runtime-pack'] });
  await button('打开', await shown('Tape Deck')).click();
  await expect.poll(log).toContain('1.1.0 ');
  await expect(await shown('Tape Deck')).toContainText('1 项未安装'); // From its own list, once it has named itself.
  expect(run.errors).toEqual([]);

  rmSync(process.platform === 'win32' ? path.dirname(program) : program, { recursive: true });
  await run.app.close();
  run = await it.start({ theme });
  await expect(button('安装', await shown('Tape Deck'))).toBeVisible();
});

test('a tool is not installed from a wrong file, nor over something that is there', async () => {
  it.setReleases({ 'tape-deck': release('tape-deck', ['changed/']), 'rift-frame': release('rift-frame', [''], '0.14.1') });
  const folder = it.at('my tools'), taken = placed(folder, 'Rift Frame');
  mkdirSync(path.dirname(taken), { recursive: true });
  writeFileSync(taken, 'mine');
  run = await it.start();
  await run.answer(folder);
  await button('安装', row('Tape Deck')).click();
  await button('更改').click();
  await region('安装').getByRole('button', { name: /^安装 \(/ }).click();
  await expect(region('安装').getByRole('alert')).toContainText('校验不通过');
  await expect(button('重试')).toBeVisible();
  await run.shot('install-failed');
  expect(existsSync(placed(folder, 'Tape Deck'))).toBe(false);
  await button('返回').click();
  await button('安装', row('Rift Frame')).click();
  await expect(region('安装')).toContainText('版本 0.14.1');
  const asked = it.requests.length;
  await region('安装').getByRole('button', { name: /^安装 \(/ }).click();
  await expect(region('安装').getByRole('alert')).toContainText('已经存在，没有改动它');
  expect(readFileSync(taken, 'utf8')).toBe('mine');
  await run.answer(it.at('other'));
  expect(it.requests).toHaveLength(asked); // Said before the download.
  await button('更改').click();
  await expect(region('安装').getByRole('alert')).toHaveCount(0); // That was about the old place.
  await region('安装').getByRole('button', { name: /^安装 \(/ }).click();
  await expect(run.page.getByRole('main')).toContainText('在工具自己的界面里安装和管理'); // Before 0.15.0 it has no list for the launcher.
  expect(existsSync(placed(it.at('other'), 'Rift Frame'))).toBe(true);
  await expect(run.page.getByTestId('task-strip')).toHaveCount(0); // Or leaving asks first.
});

test('a new place is for the next tool, not for the one that is on its way', async () => {
  it.setReleases({ 'tape-deck': release('tape-deck'), 'rift-frame': release('rift-frame') });
  run = await it.start();
  const start = region('安装').getByRole('button', { name: /^安装 \(/ }), first = it.at('first'), second = it.at('second');
  await run.answer(first, second);
  await button('安装', row('Tape Deck')).click();
  await button('更改').click();
  it.slow = true;
  await start.click();
  await button('返回').click();
  await expect(button('正在安装', row('Tape Deck'))).toBeVisible();
  await button('安装', row('Rift Frame')).click();
  await button('更改').click();
  await expect(region('安装')).toContainText(second);
  await start.click();
  await expect(region('安装')).toContainText('排队中');
  await button('取消', region('安装')).click();
  await expect(tab('任务')).toContainText('1'); // One that never began is over at once.
  await start.click();
  await button('返回').click();
  await button('正在安装', row('Tape Deck')).click();
  await expect(region('安装')).toContainText(first);
  await expect(button('更改')).toHaveCount(0);
  it.slow = false;
  await expect.poll(() => [placed(first, 'Tape Deck'), placed(second, 'Rift Frame')].map(existsSync), { timeout: 20_000 }).toEqual([true, true]);
  expect(existsSync(placed(second, 'Tape Deck'))).toBe(false);
  await expect(run.page.getByTestId('task-strip')).toHaveCount(0); // Or leaving asks first.
});

test('an update that would delete what the user put next to the tool does not start', async () => {
  test.skip(process.platform !== 'win32', 'Elsewhere only one file is replaced');
  const versions = ['0.15.0', '0.13.0']; // Both empty the folder. For later ones the list of what they really brought counts.
  it.setReleases({ 'rift-frame': release('rift-frame', [''], undefined, versions) });
  const rift = it.addTool('rift-frame', both, { version: versions[1] }), songs = path.join(rift.folder, 'my songs');
  mkdirSync(songs);
  run = await it.start();
  await button('管理', row('Rift Frame')).click();
  await run.page.getByRole('button', { name: /^下载更新/ }).click();
  await expect(run.page.getByRole('alert')).toContainText('my songs');
  expect(it.requests.filter(name => /exe$/.test(name))).toEqual([]);
  rmSync(songs, { recursive: true });
  await run.page.getByRole('button', { name: /^下载更新/ }).click();
  await expect(button('重启并安装')).toBeVisible();
  await expect(run.page.getByRole('alert')).toHaveCount(0);
  mkdirSync(songs); // It came later.
  await button('重启并安装').click();
  await expect(run.page.getByRole('main')).toContainText('更新会清空程序文件夹');
  expect(existsSync(songs)).toBe(true);
  expect(readFileSync(rift.program).equals(readFileSync(bin('tool-0.13.0')))).toBe(true);
});

test('what the user put next to the tool does not stop an update to a version that keeps it', async () => {
  test.skip(process.platform !== 'win32', 'Elsewhere only one file is replaced');
  it.setReleases({ 'rift-frame': release('rift-frame') });
  const rift = it.addTool('rift-frame', both), song = path.join(rift.folder, 'my songs/one.mp3');
  mkdirSync(path.dirname(song));
  writeFileSync(song, 'la');
  run = await it.start();
  await button('管理', row('Rift Frame')).click();
  await run.page.getByRole('button', { name: /^下载更新/ }).click();
  await button('重启并安装').click();
  await expect.poll(rift.log).toContain('1.1.0 ');
  expect(readFileSync(song, 'utf8')).toBe('la');
});

test('a tool is not installed into the folder of another one', async () => {
  test.skip(process.platform !== 'win32', 'Elsewhere it is one file');
  it.setReleases({ 'tape-deck': release('tape-deck') });
  const rift = it.addTool('rift-frame', both);
  run = await it.start();
  await run.answer(rift.folder);
  await button('安装', row('Tape Deck')).click();
  await button('更改').click();
  await region('安装').getByRole('button', { name: /^安装 \(/ }).click();
  await expect(region('安装').getByRole('alert')).toContainText('另一个程序的文件夹');
  expect(existsSync(placed(rift.folder, 'Tape Deck'))).toBe(false);
});

test('go back to an installer that is still there, without any address', async () => {
  const rift = it.addTool('rift-frame', both, { version: '1.1.0' });
  const windows = process.platform === 'win32', target = windows ? 'windows-x64-nsis' : 'linux-x64-appimage';
  const folder = it.at('shared/updates/rift-frame'), name = `Tool-1.0.0${windows ? '.exe' : '.AppImage'}`;
  mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(folder, name), readFileSync(bin('tool-1.0.0')));
  const files = JSON.parse(execFileSync(bin('kakunouko-release'), ['installers', `${target}=${path.join(folder, name)}`], { encoding: 'utf8' }));
  writeFileSync(path.join(folder, 'installers.json'), JSON.stringify([{ version: '1.0.0', file: files[target] }]));
  run = await it.start();
  await button('管理', row('Rift Frame')).click();
  await expect(region('更新与退回')).toContainText('还不能在这里检查更新');
  await button('退回 1.0.0').click();
  await button('重启并安装').click();
  await expect.poll(rift.log).toContain('1.0.0 ');
  await expect(region('更新与退回')).toContainText('版本 1.0.0');
  await expect(button('退回 1.0.0')).toHaveCount(0);
});

test('an installer that is not what the record says is not installed', async () => {
  const rift = it.addTool('rift-frame', both);
  it.setReleases({ 'rift-frame': release('rift-frame', ['changed/']) });
  run = await it.start({ locale: 'en' });
  await button('Manage', row('Rift Frame')).click();
  await region('App updates').getByRole('button', { name: /^Download/ }).click();
  await expect(region('App updates')).toContainText('The update did not finish');
  await expect(button('Restart and install')).toHaveCount(0);
  expect(readFileSync(rift.program).equals(readFileSync(bin('tool-1.0.0')))).toBe(true);
});

test('updates of the launcher and of a tool are told apart, wait their turn once, and a failure stays in sight', async () => {
  it.addTool('rift-frame', both);
  it.addTool('tape-deck', both);
  const target = process.platform === 'win32' ? 'windows-x64-nsis' : 'linux-x64-appimage';
  it.setReleases({ 'rift-frame': release('rift-frame'), 'tape-deck': release('tape-deck', ['changed/']), 'kakunouko-launcher': release('kakunouko-launcher', ['changed/']) });
  // The launcher in a test is not an installed one, so its own part only offers the page. The record of the tool carries a notice.
  const record = JSON.parse(readFileSync(it.at('site/rift-frame.json')));
  record.notices = [{ id: 'n', level: 'warning', until: '2099-01-01T00:00:00Z', text: { 'zh-CN': '旧版模型要重新下载', en: 'Download the old models again' } }];
  writeFileSync(it.at('site/big.bin'), Buffer.alloc(8 << 20));
  const big = JSON.parse(execFileSync(bin('kakunouko-release'), ['installers', `${target}=${it.at('site/big.bin')}`], { encoding: 'utf8' }));
  big[target].urls = [it.site + 'big.bin'];
  record.files = big;
  writeFileSync(it.at('site/rift-frame.json'), JSON.stringify(record));
  run = await it.start();
  await expect(run.page.getByRole('main').getByText('格纳库 有新版本 1.1.0')).toBeVisible();
  await button('管理', row('Rift Frame')).click();
  await expect(region('应用更新')).toContainText('旧版模型要重新下载');
  it.slow = true;
  await region('应用更新').getByRole('button', { name: /^下载更新/ }).click();
  await expect(region('应用更新')).toContainText('正在下载 1.1.0');
  await button('返回').click();
  await expect(row('Rift Frame')).toContainText('可更新到 1.1.0');
  await button('管理', row('Tape Deck')).click();
  const part = region('应用更新');
  await part.getByRole('button', { name: /^下载更新/ }).click();
  await expect(part).toContainText('排队中，其他任务完成后下载 1.1.0');
  await tab('任务').click();
  await button('取消', run.page.getByRole('listitem').filter({ hasText: 'Tape Deck' })).click();
  await tab('工具').click();
  await button('管理', row('Tape Deck')).click();
  await part.getByRole('button', { name: /^下载更新/ }).click();
  await expect(part).toContainText('排队中');
  await run.shot('update-queued');
  await tab('任务').click();
  await expect(run.page.getByRole('list', { name: '任务' }).getByRole('listitem').filter({ hasText: 'Tape Deck' }).filter({ hasText: '排队中' })).toHaveCount(1);
  await button('取消', run.page.getByRole('listitem').filter({ hasText: 'Rift Frame' })).click();
  it.slow = false;
  await tab('工具').click();
  await button('管理', row('Tape Deck')).click();
  await expect(part).toContainText('更新没有完成');
  await expect(button('重试', part)).toBeVisible();
});

test('a broken record is no update, and a tool under review is not asked about', async () => {
  it.addTool('rift-frame', both);
  it.addTool('shot-rail', both);
  writeFileSync(it.at('site/broken.json'), '<html>');
  it.setReleases({ 'rift-frame': [it.site + 'broken.json'], 'shot-rail': release('shot-rail') });
  run = await it.start({ locale: 'en' });
  await button('Manage', row('Rift Frame')).click();
  await expect(region('App updates')).toContainText('is not valid and was not used');
  await button('Back').click();
  await button('Manage', row('Shot Rail')).click();
  await expect(region('Updates')).toContainText('under review');
  await expect(button('Check for updates')).toHaveCount(0);
  expect(it.requests).not.toContain('shot-rail.json');
});

test('a new version of the launcher is offered, for a copy that cannot replace itself on the website', async () => {
  it.setReleases({ 'kakunouko-launcher': release('kakunouko-launcher') });
  run = await it.start();
  const notice = run.page.getByRole('main').getByRole('status').filter({ hasText: '1.1.0' });
  await expect(notice).toBeVisible();
  await run.shot('launcher-update');
  if (packaged && process.platform === 'win32') return expect(notice.getByRole('button', { name: /^下载更新/ })).toBeVisible();
  await notice.getByRole('button', { name: '前往下载页' }).click();
  expect((await run.asked()).at(-1)).toBe('https://slassgear.com/downloads/#kakunouko');
});

test('a look changes at once, stops nothing, and is not the third one unless chosen', async () => {
  const rift = it.addTool('rift-frame', both);
  await it.useSite(rift.lock);
  mkdirSync(it.at('profile'), { recursive: true });
  writeFileSync(it.at('profile/launcher.json'), JSON.stringify({ theme: 'neon', locale: 'zh-CN' })); // A look that does not exist.
  run = await it.start();
  const html = run.page.locator('html');
  await expect(html).not.toHaveClass(/slassgear/);
  await button('设置').click();
  await expect(look('跟随系统')).toBeChecked();
  await button('关闭').click();
  await button('管理', row('Rift Frame')).click();
  await run.answer(it.at('big disk'));
  await tab('共用内容').click();
  await button('更改', run.page.getByRole('group', { name: '模型' })).click();
  await expect(run.page.getByText('把现有内容搬过去').or(run.page.getByText(it.at('big disk')))).toBeVisible();
  it.slow = true;
  await button('设置').click();
  for (const [name, classes] of [['深色', 'dark'], ['SlassGear', 'dark slassgear'], ['浅色', ''], ['SlassGear', 'dark slassgear']]) {
    await look(name).click();
    await expect(html).toHaveClass(classes);
  }
  await button('关闭').click();
  await expect(run.page.getByText(it.at('big disk'))).toBeVisible(); // What was begun is still there.
  await button('取消').click();
  await tab('工具').click();
  await button('管理', await shown('Rift Frame')).click();
  await button('安装', region('运行环境与模型')).click();
  await expect(run.page.getByTestId('task-strip')).toContainText('正在下载');
  await button('设置').click();
  await look('深色').click();
  await button('关闭').click();
  await expect(region('运行环境与模型')).toBeVisible();
  await expect(button('取消', region('运行环境与模型'))).toBeVisible();
  it.slow = false;
  await expect(button('检查并修复')).toBeVisible();
  expect(it.requests.filter(name => name === 'main.safetensors')).toHaveLength(1);
  await button('设置').click();
  await look('SlassGear').click();
  await expect(html).toHaveClass('dark slassgear');
  expect(run.errors).toEqual([]);
  await run.app.close();
  run = await it.start();
  await expect(run.page.locator('html')).toHaveClass('dark slassgear');
  await expect(run.page.getByRole('tablist')).toBeVisible();
});

for (const theme of ['dark', 'slassgear']) test(`search with the keyboard alone: ${theme}`, async () => {
  const rift = it.addTool('rift-frame', both), maps = it.addTool('silent-cartographer', both);
  run = await it.start({ theme });
  const { keyboard } = run.page, dialog = run.page.getByRole('dialog', { name: '搜索' }), options = dialog.getByRole('option');
  for (const typed of ['rift', '像素角色', 'sg-01', 'SG 01']) {
    await keyboard.press('Control+k');
    await expect(dialog.getByRole('combobox')).toBeFocused();
    await keyboard.type(typed);
    await expect(options.first()).toContainText('打开 Rift Frame');
    if (typed === 'rift') await run.shot(`search-${theme}`);
    await keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
  }
  await keyboard.press('Control+k');
  await keyboard.type('安静');
  await keyboard.press('Enter');
  await expect.poll(maps.log).toMatch(/^1\.0\.0 /);
  expect(rift.log()).toBe('');
  await keyboard.press('Control+k');
  await keyboard.type('rift');
  await keyboard.press('ArrowDown');
  await keyboard.press('Enter');
  await expect(region('运行环境与模型')).toBeVisible();
  await keyboard.press('Control+k');
  await keyboard.type('nothing like this');
  await expect(dialog.getByText('没有找到')).toBeVisible();
  await keyboard.press('Control+k');
  await expect(dialog).toHaveCount(0);
  await button('搜索').click();
  await keyboard.type('beat');
  await keyboard.press('Enter');
  expect(await run.asked()).toEqual(['https://slassgear.com/apps/cadence/']);
  await keyboard.press('Control+k');
  await keyboard.type('监修');
  await expect(options.filter({ hasText: 'Shot Rail 官网' })).toHaveCount(1);
  await expect(options.filter({ hasText: '打开 The Silent Cartographer' })).toHaveCount(1);
  await keyboard.press('Control+a');
  await keyboard.type('网盘');
  await expect(options).toHaveText([/^Rift Frame 网盘离线包/, /^Tape Deck 网盘离线包/]);
  await keyboard.press('Control+a');
  await keyboard.type('离线包'); // What shows the word comes before the pages that only know of it.
  await expect(options.first()).toHaveText(/^Rift Frame 网盘离线包/);
  await expect(options.filter({ hasText: '管理 Rift Frame' })).toHaveCount(1);
  await keyboard.type(' sg-03');
  await keyboard.press('Enter');
  expect((await run.asked()).at(-1)).toBe('https://slassgear.com/downloads/#ace-offline-win');
  await keyboard.press('Control+k');
  await keyboard.type('appearance light');
  await keyboard.press('Enter');
  await expect(run.page.locator('html')).toHaveClass('');
  expect(run.errors).toEqual([]);
});

test('the hangar without tools, with the arrow keys, and what was opened last', async () => {
  run = await it.start({ theme: 'slassgear' });
  const stage = name => run.page.getByRole('tabpanel', { name }), tile = name => run.page.getByRole('tab', { name });
  await expect(tile(/./)).toHaveCount(7);
  await expect(stage('Rift Frame')).toContainText('工具打开过一次后会出现在这里');
  await run.shot('hangar-empty');
  await tile('Rift Frame').press('ArrowLeft');
  await expect(tile('Beat Cel')).toBeFocused();
  await button('在线打开', stage('Beat Cel')).click();
  await tile('Beat Cel').press('Home');
  await button('官网', stage('Rift Frame')).click();
  expect(await run.asked()).toEqual(['https://slassgear.com/apps/cadence/', 'https://slassgear.com/tools/h3-character-studio/']);
  await button('网盘离线包', stage('Rift Frame')).click();
  expect((await run.asked()).at(-1)).toBe('https://slassgear.com/downloads/#h3-offline-win');
  await tile('The Silent Cartographer').click();
  await expect(stage('The Silent Cartographer')).toContainText('暂时不提供下载');
  await expect(button('网盘离线包')).toHaveCount(0);
  await run.shot('hangar-paused');
  it.addTool('rift-frame', both);
  it.addTool('shot-rail', both);
  await button('打开', await shown('Shot Rail')).click();
  await expect(stage('Shot Rail')).toContainText('上次打开 今天');
  await run.app.close();
  run = await it.start();
  await expect(stage('Shot Rail')).toBeVisible();
  expect(run.errors).toEqual([]);
});

for (const theme of ['light', 'slassgear']) test(`a tool that cannot be started, or is on another disk: ${theme}`, async () => {
  const rift = it.addTool('rift-frame', both);
  run = await it.start({ theme });
  writeFileSync(rift.program, '');
  chmodSync(rift.program, 0o644);
  await button('打开', await shown('Rift Frame')).click();
  await expect(run.page.getByRole('alert')).toContainText('没能打开');
  await run.shot(`cannot-open-${theme}`);
  await button('知道了').click();
  await expect(run.page.getByRole('alert')).toHaveCount(0);
  rmSync(it.at('tools'), { recursive: true }); // Its folder and the one above are gone, as with a disk.
  await run.app.evaluate(({ app }) => { app.emit('browser-window-focus'); });
  await expect(await shown('Rift Frame')).toContainText('所在磁盘未连接');
  await expect(button('打开', await shown('Rift Frame'))).toBeDisabled();
  await run.shot(`away-${theme}`);
  expect(run.errors).toEqual([]);
});

for (const theme of ['light', 'slassgear']) test(`the keyboard goes back to where it was, and trouble is seen: ${theme}`, async () => {
  const rift = it.addTool('rift-frame', both);
  run = await it.start({ theme, size: [760, 540] });
  const { keyboard } = run.page, dialog = run.page.getByRole('dialog');
  await button('设置').press('Enter');
  await expect(button('关闭')).toBeFocused();
  await keyboard.press('Escape');
  await expect(button('设置')).toBeFocused();
  await expect(run.page.locator('[data-slot=tooltip-content]')).toHaveCount(0);
  await button('搜索').press('Enter');
  await keyboard.type('设置');
  await keyboard.press('Enter');
  await expect(run.page.getByRole('dialog', { name: '设置' })).toBeVisible();
  await keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(button('搜索')).toBeFocused();
  await button('设置').press('Enter');
  await look(theme === 'light' ? 'SlassGear' : '浅色').click();
  await keyboard.press('Escape');
  await expect(button('设置')).toBeFocused(); // Another button than before, in the other layout.
  await button('管理', await shown('Rift Frame')).click();
  await expect(region('体检')).toBeAttached();
  await run.page.locator('main').evaluate(e => e.scrollTo(0, e.scrollHeight));
  writeFileSync(rift.program, '');
  chmodSync(rift.program, 0o644);
  await keyboard.press('Control+k');
  await keyboard.type('rift');
  await keyboard.press('Enter');
  await expect(run.page.getByRole('alert')).toBeInViewport({ ratio: 1 });
  await button('返回').press('Enter');
  await expect(run.page.locator('[data-manage=rift-frame]')).toBeFocused();
  await run.page.getByRole('alert').getByText('详细信息').click();
  await button('知道了').click(); // Nothing lies over it.
  await expect(run.page.getByRole('alert')).toHaveCount(0);
  await button('管理', await shown('Rift Frame')).press('Enter');
  await expect(button('返回')).toBeFocused();
  await button('返回').press('Enter');
  await keyboard.press('Control+k');
  await keyboard.type('管理 rift');
  await keyboard.press('Enter');
  await expect(button('返回')).toBeFocused();
  for (const look of ['深色', 'slassgear']) { // Into the other layout and back, from a button that goes with the old one.
    await tab('任务').focus();
    await keyboard.press('Control+k');
    await keyboard.type(look);
    await keyboard.press('Enter');
    await expect(dialog).toHaveCount(0);
    await expect.poll(() => run.page.evaluate(() => document.activeElement.tagName)).toBe('BUTTON');
  }
  rmSync(it.at('profile/launcher.json'));
  mkdirSync(it.at('profile/launcher.json')); // Cannot be written.
  await button('设置').click();
  await look('深色').click();
  await expect(dialog.getByRole('alert')).toBeVisible();
  expect(run.errors).toEqual([]);
});

test('the machines on the tiles: only the chosen one and the one under the pointer move', async () => {
  it.addTool('rift-frame', both);
  it.addTool('my-own-tool', { stuff: ['extra'] });
  run = await it.start({ theme: 'slassgear' });
  const tile = name => run.page.getByRole('tab', { name });
  await expect(run.page.locator('[role=tab] svg.sg-mech')).toHaveCount(7);
  await expect(tile('my-own-tool').locator('img')).toBeVisible();
  const drawn = name => tile(name).locator('svg.sg-mech').evaluate(e => e.innerHTML);
  const moves = async name => { const first = await drawn(name); await run.page.waitForTimeout(400); return await drawn(name) !== first; };
  await tile('Rift Frame').click();
  await run.page.mouse.move(400, 200);
  expect([await moves('Rift Frame'), await moves('Tape Deck')]).toEqual([true, false]);
  await run.page.evaluate(() => dispatchEvent(new Event('blur')));
  await expect.poll(() => moves('Rift Frame'), { timeout: 12_000 }).toBe(false); // Once its movement is over.
  await tile('Shot Rail').hover();
  expect(await moves('Shot Rail')).toBe(false);
  await run.page.mouse.move(400, 200);
  await run.page.evaluate(() => dispatchEvent(new Event('focus')));
  expect(await moves('Rift Frame')).toBe(true);
  await tile('Tape Deck').hover();
  expect(await moves('Tape Deck')).toBe(true);
  await run.page.mouse.move(400, 200);
  await run.page.emulateMedia({ reducedMotion: 'reduce' });
  await run.page.waitForTimeout(200);
  expect(await moves('Rift Frame')).toBe(false);
  expect(run.errors).toEqual([]);
});

const linux = process.platform === 'linux';
const uninstalling = name => run.page.getByRole('dialog', { name: `卸载 ${name}？` });
const askToUninstall = async name => {
  await button('管理', await shown(name)).click();
  await button('卸载…', region('卸载')).click();
  await expect(uninstalling(name)).toBeVisible();
};

for (const theme of ['light', 'slassgear']) test(`uninstall a tool, and what it used stays: ${theme}`, async () => {
  test.skip(!linux, 'With real installers in real-update.mjs');
  it.setReleases({ 'rift-frame': release('rift-frame') });
  const rift = it.addTool('rift-frame', both);
  await it.useSite(rift.lock);
  await it.kakunouko(rift.lock, 'install');
  run = await it.start({ theme });
  await askToUninstall('Rift Frame');
  const dialog = uninstalling('Rift Frame');
  await expect(button('取消', dialog)).toBeFocused();
  await expect(dialog).toContainText(rift.program);
  await expect(dialog).toContainText('移到回收站');
  await expect(dialog).toContainText(/只有它在用的有 [\d.]+ MB/);
  const [size] = /[\d.]+ MB/.exec(await dialog.textContent());
  await run.shot(`uninstall-${theme}`);
  await run.page.keyboard.press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(button('卸载…')).toBeFocused();
  expect(existsSync(rift.program)).toBe(true);

  await button('卸载…').click();
  await button('卸载', dialog).click();
  const notice = run.page.getByRole('status').filter({ hasText: 'Rift Frame 已卸载' });
  await expect(notice).toContainText(`占用 ${size}`);
  await expect(dialog).toHaveCount(0);
  await expect(button('知道了')).toBeFocused();
  expect(existsSync(rift.program)).toBe(false);
  expect(existsSync(it.at('home/.local/share/Trash/files/Tool.AppImage'))).toBe(true);
  await expect(button('安装', await shown('Rift Frame'))).toBeVisible();
  await run.shot(`uninstalled-${theme}`);
  await button('查看可清理的内容').click();
  await expect(notice).toHaveCount(0);
  await expect(tab('共用内容')).toBeFocused();
  await expect(run.page.getByRole('main')).toContainText(`${size} 可以清理`);
  expect(run.errors).toEqual([]);

  await run.app.close();
  run = await it.start({ theme });
  await button('安装', await shown('Rift Frame')).click();
  await run.page.getByRole('button', { name: /^安装 \(/ }).click();
  const program = placed(it.at('home/Applications'), 'Rift Frame');
  await expect(button('打开')).toBeVisible();
  const log = it.prepare(program, 'rift-frame', both);
  await button('打开').click();
  await expect.poll(log).toContain('1.1.0 ');
  await tab('工具').click();
  await expect(await shown('Rift Frame')).toContainText('内容已就绪'); // Nothing has to be downloaded again.
});

test('a tool that runs or has work to do is not uninstalled', async () => {
  test.skip(!linux, 'There it has to be in the registry');
  const rift = it.addTool('rift-frame', both, { stay: true });
  await it.useSite(rift.lock);
  run = await it.start();
  await button('打开', row('Rift Frame')).click();
  await expect.poll(rift.log).toContain('1.0.0 ');
  await askToUninstall('Rift Frame');
  const dialog = uninstalling('Rift Frame'), go = button('卸载', dialog);
  await expect(dialog).toContainText('请先保存并关闭它');
  await expect(go).toBeDisabled();
  await run.shot('uninstall-running');
  rift.quit();
  await expect(go).toBeEnabled();
  await expect(dialog).not.toContainText('请先保存并关闭它');

  // Opened again right before the click. The page may say what it likes.
  const agreed = { way: 'trash', path: rift.program };
  const refused = change => run.page.evaluate(([app, how]) => window.launcher.uninstall(app, how).then(answer => answer.problem?.key), ['rift-frame', { ...agreed, ...change }]);
  const tool = spawn(rift.program, [], { env: it.env, stdio: 'ignore' }), ended = new Promise(resolve => tool.once('close', resolve));
  await expect.poll(rift.log).toMatch(/1\.0\.0 .*\n.*1\.0\.0 /);
  expect(await refused({})).toBe('remove.running');
  rift.quit();
  await ended;
  for (const change of [{ way: 'quiet' }, { way: 'manual' }, { path: it.at('shared') }]) expect(await refused(change)).toBe('remove.changed');
  await button('取消', dialog).click();

  it.slow = true;
  await button('安装', region('运行环境与模型')).click();
  await expect(run.page.getByTestId('task-strip')).toBeVisible();
  await button('卸载…').click();
  await expect(dialog).toContainText('有任务还没完成');
  await expect(go).toBeDisabled();
  expect(await refused({})).toBe('remove.busy');
  await button('查看任务', dialog).click();
  await button('取消').click();
  await expect(run.page.getByRole('main')).toContainText('已取消');
  expect(existsSync(rift.program)).toBe(true);
  expect(run.errors).toEqual([]);
});

test('a repair of another tool is waited for, not queued behind', async () => {
  const rift = it.addTool('rift-frame', both);
  it.addTool('shot-rail', { upscale: ['main'] });
  await it.useSite(rift.lock);
  await it.kakunouko(rift.lock, 'install');
  run = await it.start();
  const pack = readdirSync(it.at('shared/components')).find(name => !name.startsWith('.'));
  rmSync(it.at('shared/components', pack, 'bin/tool'));
  it.slow = 3000; // It is still at it when it is cancelled.
  const answer = run.page.evaluate(() => window.launcher.call(9001, 'rift-frame', 'repair', { feature: 'h3-comfyui' }).then(done => done.problem?.key));
  await expect(run.page.getByTestId('task-strip')).toBeVisible();
  const refused = await run.page.evaluate(() => Promise.all([window.launcher.removal('shot-rail'), window.launcher.uninstall('shot-rail', {})]).then(all => all.map(one => one.problem?.key)));
  expect(refused).toEqual(['remove.busy', 'remove.busy']);
  await askToUninstall('Shot Rail');
  await expect(uninstalling('Shot Rail')).toContainText('有任务还没完成');
  await run.page.evaluate(() => window.launcher.cancel(9001));
  expect(await answer).toBe('cancelled');
  await expect(uninstalling('Shot Rail')).toContainText(linux ? '会保留' : '不能在这里自动卸载'); // By itself.
  await expect(uninstalling('Shot Rail')).not.toContainText('有任务还没完成');
});

test('only what no other tool needs is counted as its own', async () => {
  test.skip(!linux, 'There it has to be in the registry');
  const rift = it.addTool('rift-frame', both);
  it.addTool('shot-rail', { upscale: ['main'] });
  await it.useSite(rift.lock);
  await it.kakunouko(rift.lock, 'install');
  run = await it.start();
  await expect(run.page.getByTestId('usage-meter')).toBeVisible();
  await askToUninstall('Rift Frame');
  await expect(uninstalling('Rift Frame')).toContainText('模型和运行环境、你的项目和设置');
});

test('a tool that cannot go to the trash stays, and nothing else starts meanwhile', async () => {
  test.skip(!linux, 'There it has to be in the registry');
  const rift = it.addTool('rift-frame', both);
  run = await it.start();
  await run.app.evaluate(({ shell }) => { shell.trashItem = () => new Promise((_, reject) => { globalThis.fail = () => reject(new Error('no trash here')); }); });
  await run.page.keyboard.press('Control+k');
  await run.page.getByRole('combobox').fill('卸载 rift');
  await run.page.keyboard.press('Enter');
  const dialog = uninstalling('Rift Frame');
  await expect(dialog).toBeVisible();
  await run.page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => run.page.evaluate(() => document.activeElement !== document.body)).toBe(true);
  await run.page.keyboard.press('Control+k');
  await run.page.getByRole('combobox').fill('卸载 rift');
  await run.page.keyboard.press('Enter');
  await button('卸载', dialog).click();
  const going = run.page.getByRole('dialog', { name: '正在卸载 Rift Frame' });
  await expect(going).toBeVisible();
  await expect(button('关闭', going)).toBeFocused();
  await run.page.keyboard.press('Control+k');
  await expect(run.page.getByRole('dialog')).toHaveCount(1);
  const keys = await run.page.evaluate(() => Promise.all([window.launcher.open('rift-frame'), window.launcher.uninstall('rift-frame', {}), window.launcher.updates('rift-frame', 'download'),
    window.launcher.call(9001, 'rift-frame', 'install', {}), window.launcher.call(9002, 'kakunouko-launcher', 'locations.set', { kind: 'models', path: '/x' })]).then(all => all.map(answer => answer.problem?.key)));
  expect(keys).toEqual(Array(5).fill('tool.removing'));
  await button('关闭', going).click(); // It goes on, and says how it ended.
  await tab('任务').click();
  await expect(run.page.getByRole('listitem')).toContainText('卸载');
  await expect(button('取消')).toHaveCount(0);
  await button('设置').click();
  await run.app.evaluate(() => globalThis.fail());
  await expect(run.page.getByRole('dialog')).toHaveCount(1); // Not on top of the settings.
  await expect(dialog).toContainText(`程序还在 ${rift.program}`);
  await expect(button('打开所在文件夹', dialog)).toBeVisible();
  await run.shot('uninstall-failed');
  expect(existsSync(rift.program)).toBe(true);
  await run.app.evaluate(({ shell }, from) => { shell.trashItem = async file => process.getBuiltinModule('fs').renameSync(file, `${from}.trashed`); }, rift.program);
  await button('重试', dialog).click();
  await expect(run.page.getByRole('status').filter({ hasText: 'Rift Frame 已卸载。' })).toBeVisible();
  await expect(row('Rift Frame')).not.toContainText('版本 1.0.0');
  expect(run.errors).toEqual([]);
});

test('a copy that has no uninstaller shows its folder, and what must not go with it', async () => {
  const rift = it.addTool('rift-frame', both), folder = it.at('unpacked'), program = path.join(folder, process.platform === 'win32' ? 'Tool.exe' : 'tool');
  mkdirSync(path.join(folder, 'resources'), { recursive: true });
  cpSync(rift.program, program);
  it.prepare(program, 'rift-frame', both);
  execFileSync(program, { env: it.env });
  rmSync(rift.folder, { recursive: true });
  run = await it.start();
  await askToUninstall('Rift Frame');
  const dialog = uninstalling('Rift Frame');
  await expect(dialog).toContainText('不能在这里自动卸载');
  await expect(dialog.getByText(folder, { exact: true })).toBeVisible();
  await expect(button('卸载', dialog)).toHaveCount(0);
  await expect(button('打开 Windows 已安装的应用', dialog)).toHaveCount(linux ? 0 : 1);
  await run.shot('uninstall-by-hand');
  await button('关闭', dialog).click();

  await it.kakunouko(rift.lock, 'locations', 'set', 'models', path.join(folder, 'my models'));
  await button('卸载…').click();
  await expect(dialog.getByRole('alert')).toContainText(path.join(folder, 'my models'));
  await expect(dialog).not.toContainText('会保留');
  await run.shot('uninstall-inside');
  await button('去搬移', dialog).click();
  await expect(tab('共用内容')).toHaveAttribute('aria-current', 'page');
  expect(existsSync(program)).toBe(true);
  expect(run.errors).toEqual([]);
});

test('who went on to another page stays there, and a tool that went by itself is not asked about', async () => {
  test.skip(!linux, 'There it has to be in the registry');
  const rift = it.addTool('rift-frame', both), rail = it.addTool('shot-rail', { upscale: ['main'] });
  await it.useSite(rift.lock);
  await it.kakunouko(rift.lock, 'install');
  run = await it.start();
  await run.app.evaluate(({ shell }) => { shell.trashItem = file => new Promise(resolve => { globalThis.go = () => { process.getBuiltinModule('fs').renameSync(file, `${file}.trashed`); resolve(); }; }); });
  await askToUninstall('Rift Frame');
  await button('卸载', uninstalling('Rift Frame')).click();
  await button('关闭').click();
  await tab('工具').click();
  await button('管理', row('Shot Rail')).click();
  await run.app.evaluate(() => globalThis.go());
  const notice = run.page.getByRole('status').filter({ hasText: 'Rift Frame 已卸载' });
  await expect(notice).toBeVisible();
  await expect(run.page.getByRole('main')).toContainText(rail.program);
  await run.page.evaluate(() => document.querySelector('main').scrollTo(0, 9999));
  await expect(notice).toBeInViewport(); // Wherever one is on the page.
  await run.shot('uninstalled-elsewhere');
  await tab('工具').click();
  await expect(notice).toHaveCount(0); // It is old news on the next page.

  await askToUninstall('Shot Rail');
  rmSync(rail.program);
  await button('卸载', uninstalling('Shot Rail')).click();
  await expect(uninstalling('Shot Rail')).toContainText('Shot Rail 已经不在这台电脑上了');
  await expect(run.page.getByRole('alert')).toHaveCount(0);
  await button('关闭').click();
  expect(run.errors).toEqual([]);
});

test('uninstalling the launcher itself is up to the system', async () => {
  run = await it.start();
  await run.app.evaluate(({ shell }) => { shell.showItemInFolder = file => { globalThis.asked.push(file); }; });
  await button('设置').click();
  await button(linux ? '打开所在文件夹' : '打开 Windows 已安装的应用', region('卸载格纳库')).click();
  await expect.poll(run.asked).toHaveLength(1);
  if (!linux) expect(await run.asked()).toEqual(['ms-settings:appsfeatures']);
});

test('the side bar knows of content that another tool installed', async () => {
  const rift = it.addTool('rift-frame', both);
  it.addTool('shot-rail', { upscale: ['main'] });
  await it.useSite(rift.lock);
  run = await it.start();
  const dot = run.page.getByRole('complementary').getByRole('button', { name: '管理 Shot Rail' }).locator('[title]');
  await expect(dot).toHaveAttribute('title', '1 项未安装');
  await button('管理', row('Rift Frame')).click();
  await button('安装', region('运行环境与模型')).click();
  await expect(button('检查并修复')).toBeVisible();
  await expect(dot).toHaveAttribute('title', '内容已就绪');
});

test('leaving while something runs asks first', async () => {
  const rift = it.addTool('rift-frame', both);
  await it.useSite(rift.lock);
  run = await it.start();
  it.slow = true;
  await button('管理', row('Rift Frame')).click();
  await button('安装', region('运行环境与模型')).click();
  await expect(run.page.getByTestId('task-strip')).toBeVisible();
  const close = () => run.app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].close(); });
  await run.answer(1);
  await close();
  await expect(run.page.getByTestId('task-strip')).toBeVisible();
  await run.answer(0);
  const ended = run.app.waitForEvent('close');
  await close();
  await ended;
  run = undefined;
});

for (const [theme, locale] of [['light', 'zh-CN'], ['dark', 'en'], ['dark', 'zh-CN'], ['light', 'en'], ['slassgear', 'zh-CN'], ['slassgear', 'en']]) {
  test(`every page fits: ${theme} ${locale}`, async () => {
    const rift = it.addTool('rift-frame', both);
    it.addTool('silent-cartographer', { runtime: ['runtime-pack'], 'core-krea2': ['main'], 'core-moss': ['extra'], 'pack-sr-upscalers': ['main'] });
    it.addTool('shot-rail', { runtime: ['runtime-pack'], upscale: ['main'] });
    await it.useSite(rift.lock);
    await it.kakunouko(rift.lock, 'install');
    it.setReleases({ 'tape-deck': release('tape-deck') });
    run = await it.start({ theme, locale });
    const zh = locale === 'zh-CN';
    for (const [width, height] of [[1120, 760], [760, 540]]) {
      await run.app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height]);
      await expect.poll(() => run.page.evaluate(() => innerWidth)).toBe(width);
      const picture = async name => {
        const wide = await run.page.evaluate(() => [...document.querySelectorAll('main, header, aside, [role=dialog], [role=tabpanel]')].filter(e => e.scrollWidth > e.clientWidth + 1).map(e => e.tagName));
        expect(wide, name).toEqual([]);
        // Every button lies in the window from left to right with its whole text; the tiles may scroll.
        const cut = await run.page.evaluate(() => [...document.querySelectorAll('button:not([role=tab])')].filter(e => {
          const box = e.getBoundingClientRect();
          return box.width > 0 && (box.left < 0 || box.right > innerWidth + 1 || !e.closest('aside') && e.scrollWidth > e.clientWidth + 1);
        }).map(e => e.textContent || e.ariaLabel));
        expect(cut, name).toEqual([]);
        await run.page.evaluate(() => Promise.all([...document.images].map(image => image.decode().catch(() => {}))));
        await run.shot(`${name}-${width}-${theme}-${locale}`);
      };
      await tab(zh ? '工具' : 'Tools').click();
      await expect(await shown('The Silent Cartographer')).toContainText(/\d/);
      await expect(await shown('Rift Frame')).toContainText(zh ? '内容已就绪' : 'Everything is ready');
      await picture('tools');
      await (await shown('Tape Deck')).getByRole('button', { name: zh ? '网盘离线包' : 'Offline bundle' }).scrollIntoViewIfNeeded();
      await picture('more');
      const short = await run.page.evaluate(() => [...document.querySelectorAll('li [title]')].filter(e => e.scrollWidth > e.clientWidth).map(e => e.title));
      expect(short).toEqual([]);
      await button(zh ? '安装' : 'Install', await shown('Tape Deck')).click();
      await expect(region(zh ? '安装' : 'Install')).toContainText('1.1.0');
      await picture('install');
      await tab(zh ? '工具' : 'Tools').click();
      await button(zh ? '管理' : 'Manage', await shown('Rift Frame')).click();
      await expect(region(zh ? '网盘离线包' : 'Offline bundle download')).toContainText('1.0.0');
      await button(zh ? '打开下载页' : 'Open the download page').click();
      expect((await run.asked()).at(-1)).toBe(`https://slassgear.com/${zh ? '' : 'en/'}downloads/#h3-offline-win`);
      await picture('tool-offline');
      await button(zh ? '卸载…' : 'Uninstall…').click();
      await expect(run.page.getByRole('dialog')).toContainText(process.platform === 'win32' ? (zh ? '不能在这里自动卸载' : 'cannot be uninstalled from here') : zh ? '会保留' : 'Kept');
      await picture('uninstall');
      await run.page.keyboard.press('Escape');
      await tab(zh ? '工具' : 'Tools').click();
      await button(zh ? '管理' : 'Manage', await shown('The Silent Cartographer')).click();
      await expect(region(zh ? '体检' : 'Check-up')).toBeVisible();
      await expect(run.page.getByRole('main').getByText(zh ? '监修中' : 'Under review', { exact: true })).toBeVisible();
      await expect(run.page.getByRole('main').getByText(zh ? '暂时不提供下载' : 'no downloads for now')).toBeVisible();
      await expect(button(zh ? '打开下载页' : 'Open the download page')).toHaveCount(0);
      await picture('tool');
      await tab(zh ? '共用内容' : 'Shared content').click();
      await expect(region(zh ? '占用与清理' : 'Space')).toBeVisible();
      await expect(run.page.getByText('main.safetensors').first()).toBeVisible();
      await picture('shared');
      await button(zh ? '设置' : 'Settings').click();
      await expect(run.page.getByRole('dialog')).toBeVisible();
      await picture('settings');
      await button(zh ? '关闭' : 'Close').click();
      await tab(zh ? '任务' : 'Tasks').click();
      await picture('tasks');
    }
    expect(run.errors).toEqual([]);
  });
}
