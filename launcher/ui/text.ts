import { explain as explainKit, type Problem } from '@slassgear/libkakunouko-react';
import type { Locale } from './host';

/** Chinese, English. What the kit's page says is in its own table. */
const table = {
  name: ['格纳库', 'Kakunouko'],
  tools: ['工具', 'Tools'],
  shared: ['共用内容', 'Shared content'],
  tasks: ['任务', 'Tasks'],
  settings: ['设置', 'Settings'],
  search: ['搜索', 'Search'],
  searchFor: ['搜索工具和页面', 'Search'],
  searchNone: ['没有找到', 'Nothing found'],
  pages: ['页面', 'Pages'],
  openTool: ['打开 {name}', 'Open {name}'],
  manageTool: ['管理 {name}', 'Manage {name}'],
  siteOf: ['{name} 官网', '{name} website'],

  installed: ['已安装', 'Installed'],
  more: ['其他 SG 工具', 'Other SG tools'],
  none: ['还没有找到 SG 工具', 'No SG tools found yet'],
  noneNote: ['支持格纳库的工具打开过一次后会出现在这里。部分工具要等下一个版本。', 'A tool that supports Kakunouko appears here once it has been opened. Some tools will with their next version.'],
  open: ['打开', 'Open'],
  opening: ['正在打开', 'Opening'],
  openWeb: ['在线打开', 'Open'],
  site: ['官网', 'Website'],
  offline: ['网盘离线包', 'Offline bundle'],
  offlineOf: ['{name} 网盘离线包', '{name} offline bundle'],
  offlineDownload: ['网盘离线包', 'Offline bundle download'],
  offlineShort: ['仅限 Windows，含安装包和模型', 'Windows only, installer and models'],
  offlineNote: ['网盘离线包仅限 Windows，含安装包和模型，体积很大（见下载页），国内下载通常更快。', 'Offline bundles are for Windows only. They hold the installer and the models and are very large; the page shows the size.'],
  offlineFor: ['从夸克或百度网盘下载，通常更快。离线包仅限 Windows，体积很大，大小和内容见下载页。版本要与已安装的 {version} 一致，下载后在下面的“离线包”里导入。', 'Download the models from Quark or Baidu cloud storage. Bundles are for Windows only and very large; the page shows size and content. The version has to match yours, {version}. Then import the bundle under “Offline bundle” below.'],
  openDownloads: ['打开下载页', 'Open the download page'],
  paused: ['监修中', 'Under review'],
  pausedShort: ['暂不提供下载', 'No downloads for now'],
  pausedNote: ['这个工具正在监修，暂时不提供下载。已经安装的可以照常使用。', 'This tool is under review and has no downloads for now. If it is installed, it keeps working.'],
  details: ['管理', 'Manage'],
  back: ['返回', 'Back'],
  version: ['版本 {version}', 'Version {version}'],
  lastUsed: ['最近使用', 'Last used'],
  lastOpened: ['上次打开 {when}', 'Last opened {when}'],
  today: ['今天 {time}', 'today at {time}'],
  notInstalled: ['未安装', 'Not installed'],
  allTools: ['全部 SG 工具', 'All SG tools'],
  reveal: ['打开所在文件夹', 'Show in folder'],
  desktop: ['桌面应用', 'Desktop app'],
  local: ['本地程序', 'Local program'],
  web: ['网页工具', 'Web tool'],
  disconnectedNote: ['这个工具所在的磁盘没有连接。接上后就能打开。', 'The disk with this tool is not connected. Connect it to open the tool.'],
  disconnected: ['所在磁盘未连接', 'Its disk is not connected'],

  allReady: ['内容已就绪', 'Everything is ready'],
  someMissing: ['{n} 项未安装', '{n} not installed'],
  someDamaged: ['有内容损坏，需要修复', 'Damaged content needs repair'],
  someOffline: ['有内容所在的磁盘未连接', 'The disk of some content is not connected'],
  ready: ['已就绪', 'Ready'],
  damaged: ['需要修复', 'Needs repair'],
  noDisk: ['磁盘未连接', 'Disk missing'],
  canUpdate: ['可更新', 'Update ready'],
  updateTo: ['可更新到 {version}', 'Update to {version}'],

  update: ['更新与退回', 'Updates'],
  noUpdates: ['这个工具还不能在这里检查更新，请到官网查看新版本。', 'Updates of this tool cannot be checked here yet. See the website for new versions.'],
  noOwnUpdates: ['格纳库是预览版，不会自动更新，请到官网下载新版本。', 'This is a preview of Kakunouko and does not update itself. New versions are on the website.'],
  goBack: ['退回 {version}', 'Go back to {version}'],
  website: ['前往官网', 'Open the website'],

  sharedNote: ['模型、运行环境和更新安装包由所有 SG 工具共用，同样的内容只存一份。', 'All SG tools share models, runtimes and update installers. The same content is stored once.'],

  taken: ['已占用 {size}', '{size} in use'],
  canClean: ['{size} 可以清理', '{size} can be deleted'],
  severalTools: ['多个工具共用', 'Shared by several tools'],
  notNeeded: ['不再需要', 'No longer needed'],
  yours: ['自己放入的模型', 'Models you added'],

  noTasks: ['没有任务', 'No tasks'],
  noTasksNote: ['安装、修复、更新和搬移都会列在这里，按顺序进行。', 'Installs, repairs, updates and moves are listed here and run one after another.'],
  clear: ['清除已结束的', 'Clear finished'],
  cancel: ['取消', 'Cancel'],
  queued: ['排队中', 'Waiting its turn'],
  running: ['正在进行', 'In progress'],
  done: ['已完成', 'Done'],
  failed: ['没有完成', 'Failed'],
  cancelled: ['已取消', 'Cancelled'],
  stopping: ['正在取消', 'Cancelling'],
  'task.install': ['安装', 'Install'],
  'task.repair': ['检查并修复', 'Check and repair'],
  'task.locations.set': ['更改存放位置', 'Change a location'],
  'task.locations.move': ['搬移内容', 'Move content'],
  'task.bundle.import': ['导入离线包', 'Import a bundle'],
  'task.bundle.create': ['制作离线包', 'Create a bundle'],
  'task.clean': ['清理', 'Delete unused content'],
  'task.checkup': ['体检', 'Check-up'],
  'task.diagnostics': ['导出诊断信息', 'Export diagnostics'],
  'task.update': ['下载更新', 'Download an update'],
  'task.install-update': ['安装更新', 'Install an update'],
  'stage.download': ['正在下载', 'Downloading'],
  'stage.verify': ['正在校验', 'Checking'],
  'stage.unpack': ['正在解压', 'Unpacking'],
  'stage.copy': ['正在复制', 'Copying'],
  'stage.waiting': ['等待其他 SG 工具退出', 'Waiting for other SG tools to close'],
  'stage.closing.running': ['请关闭这个工具，之后自动安装', 'Close the tool and the installation starts'],
  'stage.closing.task': ['等待其他任务完成', 'Waiting for other tasks'],

  theme: ['外观', 'Appearance'],
  'theme.system': ['跟随系统', 'Same as system'],
  'theme.light': ['浅色', 'Light'],
  'theme.dark': ['深色', 'Dark'],
  'theme.slassgear': ['SlassGear', 'SlassGear'],
  language: ['语言', 'Language'],
  aboutNote: ['格纳库是可选的。卸载它不影响任何 SG 工具，也不会删除模型。', 'Kakunouko is optional. Removing it changes no SG tool and deletes no models.'],
  close: ['关闭', 'Close'],
  retry: ['重试', 'Try again'],
  dismiss: ['知道了', 'Dismiss'],

  'error.tool.unknown': ['没有找到这个工具，它可能已经卸载。', 'This tool was not found. It may have been removed.'],
  'error.tool.offline': ['{folder} 所在的磁盘没有连接。', 'The disk with {folder} is not connected.'],
  'error.tool.startFailed': ['没能打开 {path}。', '{path} could not be opened.'],
  'error.tool.updating': ['正在更新，完成后会自动打开。', 'It is being updated and opens afterwards.'],
  'error.tool.lockMissing': ['没有找到这个工具的内容清单。请先打开它一次。', 'The list of what this tool needs was not found. Open the tool once.'],
  'error.lock.invalid': ['读不懂这个工具的内容清单，格纳库可能需要更新。', 'The list of what this tool needs cannot be read. Kakunouko may need an update.'],
  'error.store.busy': ['另一个 SG 工具正在下载、搬移或清理内容，请稍后重试。', 'Another SG tool is downloading, moving or deleting content. Try again later.'],
} as const satisfies Record<string, readonly [string, string]>;

export type Key = keyof typeof table;
export type T = (key: Key, values?: Record<string, unknown>) => string;

export const translator = (locale: Locale): T => (key, values = {}) =>
  table[key][locale === 'zh-CN' ? 0 : 1].replace(/\{(\w+)\}/g, (_, name: string) => String(values[name] ?? ''));

export const isKey = (key: string): key is Key => Object.hasOwn(table, key);

export function explain(problem: Problem, locale: Locale): string {
  const key = `error.${problem.key}`;
  return isKey(key) ? translator(locale)(key, problem.values) : explainKit(problem, locale);
}
