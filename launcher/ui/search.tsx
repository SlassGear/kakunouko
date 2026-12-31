import { useState, type ReactNode } from 'react';
import { ArrowUpRight, HardDrive, LayoutGrid, ListChecks, Moon, Settings as Gear, Settings2, Sun, SunMoon, Trash2, Warehouse } from 'lucide-react';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from './components/command';
import { Dialog, DialogContent, DialogTitle } from './components/dialog';
import { ask, entries, entryOf, host, pageOf, type Theme } from './host';
import type { Page } from './main';
import { nameOf, unitOf } from './names';
import { Code, Logo, type Shared } from './parts';
import type { Opener, View } from './state';

/** Every part of what was typed has to be in the names. Better than letters far apart. First what shows all of it. */
const match = (_value: string, typed: string, words: string[] = []) => {
  const parts = typed.toLowerCase().split(/\s+/), within = (text: string) => parts.every(part => text.toLowerCase().includes(part));
  return within(words[0] ?? '') ? 1 : within(words.join(' ')) ? 0.5 : 0;
};

export function SearchDialog({ views, installable, opener, go, manage, uninstall, settings, setTheme, onClose, t, locale }: Shared & {
  views: View[]; installable: string[]; opener: Opener; go(page: Page): void; manage(app: string): void; uninstall(app: string): void; settings(): void; setTheme(theme: Theme): void; onClose(): void;
}) {
  const [typed, setTyped] = useState('');
  const rest = entries.filter(entry => !views.some(view => view.tool.app === entry.app));
  const site = (address: string) => ask(host.page(pageOf(address, locale)));
  // In both languages, and with the number written in any way.
  const namesOf = (app: string) => { const unit = unitOf(app); const more = entryOf(app)?.paused ? ['监修中 under review'] : []; return unit ? [...more, unit.name, unit.zh, unit.en.role, `SG-${unit.id}`, `SG${unit.id}`, `SG ${unit.id}`, `SG-${Number(unit.id)}`, `SG${Number(unit.id)}`] : [app]; };
  const item = (id: string, icon: ReactNode, text: string, words: string[], action: () => void, { app, disabled }: { app?: string; disabled?: boolean } = {}) =>
    <CommandItem key={id} value={id} keywords={[text, ...words]} disabled={disabled} onSelect={() => { onClose(); action(); }}>{icon}<span className="min-w-0 truncate">{text}</span>{app && <span className="ml-auto"><Code app={app} /></span>}</CommandItem>;
  const offline = (app: string) => { const at = entryOf(app)?.offline; return at && item(`offline ${app}`, <ArrowUpRight className={small} aria-hidden />, t('offlineOf', { name: nameOf(app) }), [...namesOf(app), '网盘 离线包 下载 夸克 百度 network drive offline bundle download quark baidu'], () => site(at), { app }); };
  const small = 'size-4 mx-1 text-muted-foreground';
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent name="search" className="top-[12vh] max-w-[min(36rem,calc(100%-3rem))] translate-y-0 overflow-hidden">
      <DialogTitle className="sr-only">{t('search')}</DialogTitle>
      <Command filter={match} loop label={t('search')}>
        <CommandInput value={typed} onValueChange={setTyped} placeholder={t('searchFor')} />
        <CommandList label={t('search')}>
          <CommandEmpty>{t('searchNone')}</CommandEmpty>
          {views.length > 0 && <CommandGroup heading={t('installed')}>
            {views.map(({ tool: { app, connected } }) => item(`open ${app}`, <Logo app={app} size={24} />, t('openTool', { name: nameOf(app) }), namesOf(app), () => opener.open(app), { app, disabled: !connected || opener.opening.has(app) }))}
            {views.map(({ tool: { app } }) => item(`manage ${app}`, <Settings2 className={small} aria-hidden />, t('manageTool', { name: nameOf(app) }), [...namesOf(app), '更新 退回 安装 修复 离线包 体检 update install repair offline bundle check-up'], () => manage(app), { app }))}
            {views.map(({ tool }) => offline(tool.app))}
            {views.map(({ tool: { app, connected } }) => item(`uninstall ${app}`, <Trash2 className={small} aria-hidden />, t('uninstallName', { name: nameOf(app) }), [...namesOf(app), '卸载 删除 移除 uninstall remove delete'], () => uninstall(app), { app, disabled: !connected }))}
          </CommandGroup>}
          {rest.length > 0 && <CommandGroup heading={t(views.length ? 'more' : 'allTools')}>
            {rest.filter(({ app }) => installable.includes(app)).map(({ app }) => item(`install ${app}`, <Logo app={app} size={24} />, t('installOf', { name: nameOf(app) }), [...namesOf(app), '安装 下载 install download'], () => manage(app), { app }))}
            {rest.map(({ app, open, page }) => item(`site ${app}`, <Logo app={app} size={24} />, t(open ? 'openTool' : 'siteOf', { name: nameOf(app) }), namesOf(app), () => site(open ?? page), { app }))}
            {rest.map(({ app }) => offline(app))}
          </CommandGroup>}
          <CommandGroup heading={t('pages')}>
            {item('page tools', <LayoutGrid className={small} aria-hidden />, t('tools'), ['工具 tools'], () => go('tools'))}
            {item('page shared', <HardDrive className={small} aria-hidden />, t('shared'), ['共用内容 存放位置 占用 清理 下载源 镜像 模型 shared content locations space clean download sources mirror models'], () => go('shared'))}
            {item('page tasks', <ListChecks className={small} aria-hidden />, t('tasks'), ['任务 tasks'], () => go('tasks'))}
            {item('page settings', <Gear className={small} aria-hidden />, t('settings'), ['设置 外观 语言 settings appearance language'], settings)}
            {item('page site', <ArrowUpRight className={small} aria-hidden />, t('website'), ['官网 website'], () => site(''))}
          </CommandGroup>
          <CommandGroup heading={t('theme')}>
            {([['system', SunMoon], ['light', Sun], ['dark', Moon], ['slassgear', Warehouse]] as const).map(([theme, Icon]) =>
              item(`look ${theme}`, <Icon className={small} aria-hidden />, t(`theme.${theme}`), [`外观 主题 appearance theme ${theme}`], () => setTheme(theme)))}
          </CommandGroup>
        </CommandList>
      </Command>
    </DialogContent>
  </Dialog>;
}
