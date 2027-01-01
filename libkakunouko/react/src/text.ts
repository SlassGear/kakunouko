import type { Locale, Problem, Text } from './types';

/** Chinese, English. */
const table = {
  components: ['运行环境与模型', 'Components and models'],
  ready: ['已就绪', 'Ready'],
  missing: ['未安装', 'Not installed'],
  partial: ['下载未完成', 'Download not finished'],
  unverified: ['待校验', 'Not checked yet'],
  damaged: ['已损坏', 'Damaged'],
  offline: ['磁盘未连接', 'Disk not connected'],
  toDownload: ['需下载 {size}', '{size} to download'],
  onDisk: ['占用 {size}', '{size} on disk'],
  install: ['安装', 'Install'],
  resume: ['继续下载', 'Continue'],
  verify: ['校验', 'Check'],
  repair: ['检查并修复', 'Check and repair'],
  replace: ['下载新文件，旧文件改名保留', 'Download a new one and keep this under another name'],
  details: ['查看 {count} 项', 'Show {count} items'],
  forgetFile: ['不再使用指定的文件', 'Forget the file I chose'],
  readOnly: ['只读取这里的模型', 'Only read the models there'],
  useFile: ['使用已有文件', 'Use a file I have'],

  locations: ['存放位置', 'Locations'],
  models: ['模型', 'Models'],
  packs: ['运行环境', 'Runtime'],
  updates: ['更新安装包', 'Update installers'],
  shared: ['所有 SG 工具共用', 'Shared by all SG tools'],
  receives: ['新内容放这里', 'New content goes here'],
  alsoRead: ['继续读取', 'Also read'],
  free: ['剩余 {size}', '{size} free'],
  change: ['更改', 'Change'],
  onlyFirst: ['不再读取其他文件夹', 'Stop reading the others'],
  chosen: ['新位置', 'New folder'],
  required: ['未安装的内容还需 {size}', 'What is not installed yet needs {size}'],
  chooseOther: ['换个位置', 'Choose another'],
  setNew: ['只让新内容放到这里', 'Only put new content here'],
  setNewNote: ['现有内容留在原处，继续使用。', 'What you have stays where it is and is still used.'],
  move: ['把现有内容搬过去', 'Move what you have'],
  moveNote: ['共 {size}。复制并校验后才删除原件，期间请不要断开磁盘。', '{size}. Originals are deleted only after their copies are verified. Keep both disks connected.'],
  moveOwn: ['连同我自己放入的模型（{size}）', 'Also the models I put there myself ({size})'],
  only: ['直接使用那里已有的内容', 'Use what is already there'],
  onlyNote: ['不再读取原来的文件夹，也不删除它。', 'The current folder is no longer read. It is not deleted.'],
  apply: ['应用', 'Apply'],
  cancel: ['取消', 'Cancel'],

  sources: ['下载源', 'Download sources'],
  sourcesNote: ['默认自动选择能用的下载源。填写后只用这个地址。', 'Working sources are chosen automatically. An address given here is the only one used.'],
  modelMirror: ['模型镜像', 'Model mirror'],
  packMirror: ['运行环境镜像', 'Runtime mirror'],
  automatic: ['自动', 'Automatic'],
  save: ['保存', 'Save'],

  bundle: ['离线包', 'Offline bundle'],
  bundleNote: ['在没有网络的电脑上安装，或分享给别人。', 'Install without a network, or pass it on.'],
  bundleImport: ['导入离线包', 'Import a bundle'],
  bundleCreate: ['制作离线包', 'Create a bundle'],
  bundleWill: ['将安装 {count} 项', '{count} items will be installed'],
  bundleNothing: ['离线包里的内容都已安装。', 'Everything in the bundle is installed already.'],
  bundleMissing: ['离线包和这台电脑都没有：{names}', 'Neither in the bundle nor on this computer: {names}'],
  bundleCopy: ['复制到模型文件夹', 'Copy to the model folder'],
  bundleCopyNote: ['{size}，放到 {folder}', '{size} to {folder}'],
  bundleReference: ['直接使用离线包里的模型', 'Use the models inside the bundle'],
  bundleReferenceNote: ['不占用额外空间，但不能删除或移走离线包。', 'Needs no extra space, but the bundle must stay where it is.'],

  usage: ['占用与清理', 'Space'],
  usageShow: ['查看占用', 'Show what takes space'],
  usageNote: ['只能删除由 SG 工具安装、并且不再有工具需要的内容。', 'Only what SG tools installed and no tool needs any more can be deleted.'],
  usedBy: ['用于 {apps}', 'Used by {apps}'],
  unused: ['没有工具需要', 'Not needed by any tool'],
  theirs: ['由你放入', 'Put there by you'],
  remove: ['删除所选（{size}）', 'Delete selected ({size})'],
  freed: ['已释放 {size}', '{size} freed'],
  empty: ['还没有内容。', 'Nothing yet.'],

  checkup: ['体检', 'Check-up'],
  checkupRun: ['开始体检', 'Run'],
  checkupNote: ['检查显卡、磁盘、组件和网络，不会改动任何内容。', 'Looks at the graphics card, disks, components and network. Changes nothing.'],
  checkupFine: ['没有发现问题', 'No problems found'],
  diagnostics: ['导出诊断信息', 'Export diagnostics'],
  exported: ['已导出，用户名、路径和密钥已隐去。', 'Exported. User names, paths and keys are left out.'],
  driver: ['请先安装 NVIDIA 显卡驱动。', 'Install the NVIDIA graphics driver first.'],

  'gpu.found': ['显卡 {name}，驱动 {driver}', '{name}, driver {driver}'],
  'gpu.missing': ['没有找到 NVIDIA 显卡或驱动', 'No NVIDIA graphics card or driver found'],
  'component.ready': ['{component} 已就绪', '{component} is ready'],
  'component.damaged': ['{component} 已损坏', '{component} is damaged'],
  'component.unverified': ['{component} 还没有校验', '{component} was not checked yet'],
  'component.offline': ['{component} 所在的磁盘没有连接', 'The disk with {component} is not connected'],
  'component.missing': ['{component} 未安装', '{component} is not installed'],
  'disk.low': ['{folder} 空间不足：需要 {need}，剩余 {free}', 'Not enough space in {folder}: {need} needed, {free} free'],
  'source.reachable': ['{host} 可以连接（{ms} 毫秒）', '{host} answers ({ms} ms)'],
  'source.unreachable': ['{host} 无法连接', '{host} does not answer'],
  'source.noneReachable': ['所有下载源都无法连接', 'No download source answers'],

  'stage.download': ['正在下载', 'Downloading'],
  'stage.verify': ['正在校验', 'Checking'],
  'stage.unpack': ['正在解压', 'Unpacking'],
  'stage.copy': ['正在复制', 'Copying'],
  'stage.waiting': ['等待其他 SG 工具退出', 'Waiting for other SG tools to close'],
  starting: ['正在准备', 'Preparing'],
  stopping: ['正在取消', 'Cancelling'],
  left: ['约剩 {time}', 'about {time} left'],
  minutes: ['{n} 分钟', '{n} min'],
  hours: ['{h} 小时 {n} 分钟', '{h} h {n} min'],
  seconds: ['不到 1 分钟', 'under a minute'],

  app: ['应用更新', 'App updates'],
  version: ['当前版本 {version}', 'Version {version}'],
  check: ['检查更新', 'Check for updates'],
  checking: ['正在检查更新', 'Checking for updates'],
  latest: ['已是最新版本', 'This is the latest version'],
  available: ['新版本 {version}', 'Version {version} is available'],
  download: ['下载更新（{size}）', 'Download ({size})'],
  downloadPage: ['前往下载页', 'Open the download page'],
  availableNamed: ['{name} 有新版本 {version}', '{name} {version} is available'],
  queuedVersion: ['排队中，其他任务完成后下载 {version}', '{version} will be downloaded after the other tasks'],
  problemDetails: ['详细信息', 'Details'],
  downloadingVersion: ['正在下载 {version}', 'Downloading {version}'],
  readyVersion: ['{version} 已准备好', '{version} is ready'],
  restart: ['重启并安装', 'Restart and install'],
  waitingClose: ['关闭这个工具后自动安装 {version}', '{version} will be installed once you close the tool'],
  waitingVersion: ['当前任务结束后安装 {version}', '{version} will be installed when the current task ends'],
  installing: ['正在安装 {version}', 'Installing {version}'],
  goBack: ['退回 {version}', 'Go back to {version}'],
  retry: ['重试', 'Try again'],
  notes: ['更新内容', 'What is new'],

  'error.adopt.other': ['这个文件夹里不是需要的版本。', 'This folder holds a different version.'],
  'error.bundle.damaged': ['离线包里的 {file} 已损坏，请重新复制或下载。', '{file} in the bundle is damaged. Copy or download it again.'],
  'error.bundle.empty': ['这个文件夹里没有可用的离线包内容。', 'This folder holds nothing this app can use.'],
  'error.bundle.fileMissing': ['离线包缺少 {file}。', '{file} is missing from the bundle.'],
  'error.bundle.otherVersion': ['离线包里的 {file} 不是这个版本需要的文件。', '{file} in the bundle belongs to another version.'],
  'error.bundle.notFound': ['找不到离线包，或无法打开：{path}', 'The bundle cannot be found or opened: {path}'],
  'error.clean.needed': ['{path} 又有工具需要了，没有删除。', '{path} is needed again and was not deleted.'],
  'error.component.notReady': ['{component} 还没有准备好。', '{component} is not ready.'],
  'error.disk.full': ['{folder} 空间不足：需要 {need}，剩余 {free}。请换个位置或清理磁盘。', 'Not enough space in {folder}: {need} needed, {free} free. Choose another folder or free some space.'],
  'error.file.denied': ['无法写入 {file}，可能正被其他程序或杀毒软件占用。', '{file} cannot be written. Another program or the virus scanner may be using it.'],
  'error.file.wrong': ['{path} 的内容不对。', '{path} has the wrong content.'],
  'error.location.changed': ['模型文件夹刚刚改变，请重新确认。', 'The model folder has just changed. Please confirm again.'],
  'error.location.fileTooLarge': ['这个磁盘的文件系统放不下单个 {limit} 以上的文件，请换成 NTFS 或 exFAT 磁盘。', 'This disk cannot hold files above {limit}. Use one with NTFS or exFAT.'],
  'error.location.nested': ['新位置和现在的位置不能互相包含。', 'The new folder and the current one must not be inside each other.'],
  'error.location.notWritable': ['{folder} 不能写入。', '{folder} cannot be written to.'],
  'error.location.offline': ['{folder} 所在的磁盘没有连接。请重新连接；如果文件夹已经删除，请另选位置，再点“不再读取其他文件夹”。', 'The disk with {folder} is not connected. Connect it. If the folder was deleted, choose another one, then “Stop reading the others”.'],
  'error.location.tooLong': ['路径太长，请选择 {limit} 个字符以内的位置。', 'The path is too long. Choose one of at most {limit} characters.'],
  'error.mirror.invalid': ['镜像地址不对：{address}', 'This mirror address is not valid: {address}'],
  'error.move.conflict': ['{path} 已经有不同的内容，没有覆盖。', '{path} already holds something else and was not overwritten.'],
  'error.move.damaged': ['复制到 {path} 的内容与原件不同，原件没有删除。请检查这块磁盘。', 'The copy at {path} differs from its original, which was kept. Check that disk.'],
  'error.move.linked': ['{path} 是指回原文件夹 {folder} 的链接。请先删除这个链接再搬移，没有改动任何文件。', '{path} is a link that leads back into the old folder {folder}. Remove that link before moving. No file was changed.'],
  'error.network.allFailed': ['所有下载源都失败了。请检查网络，或使用离线包。', 'All download sources failed. Check the network or use an offline bundle.'],
  'error.pack.incomplete': ['{component} 解压后不完整。', '{component} is incomplete after unpacking.'],
  'error.platform.unsupported': ['不支持这个系统。', 'This system is not supported.'],
  'error.store.damaged': ['{file} 无法读取。', '{file} cannot be read.'],
  'error.store.newer': ['共用设置由更新版本的 SG 工具写入，请更新这个工具。', 'A newer SG tool wrote the shared settings. Update this one.'],
  'error.store.busy': ['另一个 SG 工具正在下载、搬移或清理内容，请稍后重试。', 'Another SG tool is downloading, moving or deleting content. Try again later.'],
  'error.store.inUse': ['有打开的 SG 工具可能正在使用这些内容，也可能就是这个工具。请关闭后重试，已下载的部分会保留。', 'An open SG tool, perhaps this one, may be using this content. Close it and try again. What was downloaded is kept.'],
  'error.kit.gone': ['下载组件意外退出，请重启应用。', 'The download program ended unexpectedly. Restart the app.'],
  'error.release.unreachable': ['没能检查更新。请检查网络后重试。', 'Could not check for updates. Check the network and try again.'],
  'error.release.invalid': ['收到的更新信息不正确，没有使用。', 'The update information is not valid and was not used.'],
  'error.update.damaged': ['下载好的安装包后来被改动过，没有安装。请重试，会重新下载。', 'The installer was changed after it was downloaded and was not used. Try again to download it anew.'],
  'error.update.inside': ['更新会清空程序文件夹，而 {path} 里有不属于程序的内容：{names}。请先把它们移到别处。什么也没有改动。', 'An update empties the program folder, and {path} holds things that are not part of the program: {names}. Move them somewhere else first. Nothing was changed.'],
  'error.update.failed': ['更新没有完成。', 'The update did not finish.'],
  'error.unknown': ['操作没有完成。', 'That did not work.'],
} as const satisfies Record<string, readonly [string, string]>;

export type Key = keyof typeof table;
export type Values = Record<string, unknown>;
export type Translator = (key: Key, values?: Values) => string;

export function bytes(n: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1000 && i < units.length - 1) { n /= 1024; i++; }
  return `${i > 1 && n < 100 ? n.toFixed(1) : Math.round(n)} ${units[i]}`;
}

const sizes = new Set(['need', 'free', 'size']);

export const translator = (locale: Locale): Translator => (key, values = {}) =>
  table[key][locale === 'zh-CN' ? 0 : 1].replace(/\{(\w+)\}/g, (_, name: string) => {
    const value = values[name];
    return typeof value === 'number' && (sizes.has(name) || (name === 'limit' && value > 1e6)) ? bytes(value) : String(value ?? '');
  });

export const known = (key: string): key is Key => Object.hasOwn(table, key);
export const pick = (text: Text, locale: Locale) => text[locale] ?? text.en;

export function problemOf(error: unknown): Problem {
  const e = error as Partial<Problem> & { message?: string } | null;
  return { key: e?.key ?? 'unknown', detail: e?.detail ?? e?.message ?? String(error), values: e?.values ?? {} };
}

/** An error in the user's language. The technical detail stays in `detail`. */
export function explain(error: unknown, locale: Locale): string {
  const { key, values } = problemOf(error);
  return translator(locale)(known(`error.${key}`) ? `error.${key}` as Key : 'error.unknown', values);
}

export function duration(seconds: number, t: Translator): string {
  const n = Math.round(seconds / 60);
  if (n < 1) return t('seconds');
  return n < 60 ? t('minutes', { n }) : t('hours', { h: Math.floor(n / 60), n: n % 60 });
}
