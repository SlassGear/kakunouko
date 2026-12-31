// The light and the dark look: a side bar, and the page as a panel next to it.
import type { ReactNode } from 'react';
import { ArrowUpRight, HardDrive, LayoutGrid, ListChecks, Play, Search, Settings2, Settings as Gear } from 'lucide-react';
import type { Usage } from '@slassgear/libkakunouko-react';
import emblem from '../branding/emblem.svg';
import { isWide, scene } from './art';
import { Badge } from './components/badge';
import { Button } from './components/button';
import { Named } from './components/tooltip';
import { ask, entries, entryOf, host, pageOf, type Entry } from './host';
import { nameOf, roleOf } from './names';
import { Code, colourOf, Logo, Machine, type Shared } from './parts';
import type { Opener, View } from './state';
import { lastOpened, latestOf, saysOf, Status } from './status';
import type { Page } from './main';
import { UsageMeter } from './usage';

export interface NavigationProps extends Shared {
  page: Page; managed: string | null; views: View[]; active: number; usage: Usage[] | null;
  go(page: Page): void; manage(app: string): void; search(): void; settings(): void;
}

const item = 'flex h-8.5 w-full shrink-0 cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-left text-sm font-medium text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 aria-[current]:bg-card aria-[current]:text-foreground aria-[current]:shadow-xs aria-[current]:ring-1 aria-[current]:ring-border dark:aria-[current]:bg-secondary max-[900px]:justify-center max-[900px]:px-0';
const label = 'min-w-0 truncate max-[900px]:sr-only';

export function Sidebar({ page, managed, views, active, usage, go, manage, search, settings, t }: NavigationProps) {
  const tab = (id: Page, icon: ReactNode, name: string, extra?: ReactNode) => <Named name={name} className="min-[901px]:hidden">
    <button type="button" className={`${item} relative`} aria-current={page === id && !(id === 'tools' && managed) ? 'page' : undefined} onClick={() => go(id)}>{icon}<span className={label}>{name}</span>{extra}</button>
  </Named>;
  return <aside className="drag flex w-63 shrink-0 flex-col gap-0.5 overflow-y-auto px-3 pb-3 max-[900px]:w-15 max-[900px]:px-2.5">
    <div className="flex h-12 shrink-0 items-center gap-2.5 px-1.5 max-[900px]:justify-center max-[900px]:px-0"><img src={emblem} width={26} height={26} alt="" /><span className="font-semibold max-[900px]:sr-only">{t('name')}</span></div>
    <Named name={t('search')} className="min-[901px]:hidden">
      <button type="button" onClick={search} data-dialog="search" aria-label={t('search')} aria-keyshortcuts="Control+K Meta+K"
        className="mt-1 mb-3 flex h-8.5 w-full shrink-0 cursor-pointer items-center gap-2.5 rounded-lg border border-border bg-card px-2.5 text-sm text-muted-foreground outline-none hover:border-input focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 max-[900px]:justify-center max-[900px]:px-0">
        <Search className="size-4 shrink-0" aria-hidden /><span className="truncate max-[900px]:hidden">{t('searchFor')}</span>
        <kbd className="ml-auto shrink-0 font-mono text-[0.6875rem] whitespace-nowrap max-[900px]:hidden">Ctrl K</kbd></button>
    </Named>
    <nav className="space-y-0.5">
      {tab('tools', <LayoutGrid className="size-4 shrink-0" aria-hidden />, t('tools'))}
      {tab('shared', <HardDrive className="size-4 shrink-0" aria-hidden />, t('shared'))}
      {tab('tasks', <ListChecks className="size-4 shrink-0" aria-hidden />, t('tasks'), active > 0 &&
        <span className="ml-auto text-xs tabular-nums max-[900px]:absolute max-[900px]:top-0.5 max-[900px]:right-0.5 max-[900px]:rounded-full max-[900px]:bg-primary max-[900px]:px-1 max-[900px]:text-[0.625rem] max-[900px]:leading-4 max-[900px]:text-primary-foreground">{active}</span>)}
    </nav>
    {views.length > 0 && <div className="mt-4 space-y-0.5 max-[900px]:border-t max-[900px]:border-border max-[900px]:pt-3">
      <p aria-hidden className="px-2.5 pb-1 text-xs text-muted-foreground max-[900px]:hidden">{t('installed')}</p>
      {views.map(view => {
        const { app } = view.tool, first = saysOf(view, t)[0];
        return <Named key={app} name={nameOf(app)} className="min-[901px]:hidden">
          <button type="button" className={`${item} sg-host relative`} aria-current={page === 'tools' && managed === app ? 'page' : undefined} onClick={() => manage(app)} aria-label={t('manageTool', { name: nameOf(app) })}>
            <Logo app={app} size={20} /><span className={label}>{nameOf(app)}</span>
            {first && <span aria-hidden title={first.text} className={`ml-auto size-1.5 shrink-0 rounded-full max-[900px]:absolute max-[900px]:top-1 max-[900px]:right-1 ${first.tone}`} />}</button>
        </Named>;
      })}
    </div>}
    <div className="mt-auto space-y-0.5 pt-4">
      <UsageMeter usage={usage} t={t} onOpen={() => go('shared')} />
      <Named name={t('settings')} className="min-[901px]:hidden">
        <button type="button" className={item} onClick={settings} data-dialog="settings"><Gear className="size-4 shrink-0" aria-hidden /><span className={label}>{t('settings')}</span></button>
      </Named>
    </div>
  </aside>;
}

function Row({ view, opener, onManage, t, locale }: Shared & { view: View; opener: Opener; onManage(): void }) {
  const { tool } = view, starting = opener.opening.has(tool.app);
  return <li className="sg-host flex items-center gap-3.5 px-4 py-3" aria-label={nameOf(tool.app)}>
    <Logo app={tool.app} size={38} />
    <div className="min-w-0 flex-1">
      <p className="flex items-baseline gap-2"><span className="truncate font-medium" title={nameOf(tool.app)}>{nameOf(tool.app)}</span><Code app={tool.app} /></p>
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">{entryOf(tool.app)?.paused && <Badge variant="secondary">{t('paused')}</Badge>}<span className="truncate">{[!entryOf(tool.app)?.paused && roleOf(tool.app, locale), t('version', { version: tool.version })].filter(Boolean).join(' · ')}</span></p>
    </div>
    <Status view={view} t={t} className="w-44 shrink-0 max-[900px]:w-36" />
    <Button variant="ghost" data-manage={tool.app} onClick={onManage}><Settings2 aria-hidden />{t('details')}</Button>
    <Button disabled={!tool.connected || starting} onClick={() => opener.open(tool.app)}>{t(starting ? 'opening' : 'open')}</Button>
  </li>;
}

/** `install` leads to the page that installs it; `busy` says that this goes on. */
function CatalogCard({ entry, install, busy, locale, t }: Shared & { entry: Entry; install?: () => void; busy: boolean }) {
  const go = (address: string) => ask(host.page(pageOf(address, locale)));
  return <li className="sg-host flex flex-wrap content-center items-center gap-x-3 gap-y-2.5 rounded-xl border border-border bg-card px-3.5 py-3" aria-label={nameOf(entry.app)}>
    <Logo app={entry.app} size={36} />
    <div className="min-w-0 flex-1">
      <p className="flex items-baseline gap-2"><span className="truncate font-medium" title={nameOf(entry.app)}>{nameOf(entry.app)}</span><Code app={entry.app} /></p>
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">{entry.paused && <Badge variant="secondary">{t('paused')}</Badge>}<span className="truncate">{entry.paused ? t('pausedShort') : `${roleOf(entry.app, locale)} · ${t(entry.kind)}`}</span></p>
    </div>
    {install ? <Button variant="default" data-manage={entry.app} onClick={install}>{t(busy ? 'installing' : 'install')}</Button>
      : entry.open ? <Button onClick={() => go(entry.open!)}>{t('openWeb')}<ArrowUpRight className="size-3.5" aria-hidden /></Button>
      : <Button variant="ghost" onClick={() => go(entry.page)}>{t('site')}<ArrowUpRight className="size-3.5" aria-hidden /></Button>}
    {entry.offline && <div className="flex basis-full items-center gap-3 border-t border-border pt-2.5">
      <Button onClick={() => go(entry.offline!)}>{t('offline')}<ArrowUpRight className="size-3.5" aria-hidden /></Button>
      <span className="min-w-0 text-xs text-muted-foreground">{t('offlineShort')}</span>
    </div>}
  </li>;
}

/** The tool that was used last. It is dark in both looks, as the machines are. */
function Latest({ view: { tool }, opener, onManage, t, locale }: Shared & { view: View; opener: Opener; onManage(): void }) {
  const about = entryOf(tool.app)?.about[locale], starting = opener.opening.has(tool.app);
  return <section aria-label={tool.opened ? t('lastUsed') : nameOf(tool.app)} style={colourOf(tool.app)}
    className="relative flex min-h-48 overflow-hidden rounded-2xl bg-[radial-gradient(90%_170%_at_88%_50%,color-mix(in_srgb,var(--unit)_58%,#15151a),#17171c_72%)] p-6 text-white">
    <div className="relative z-10 flex max-w-[56%] flex-col">
      <p className="text-xs text-white/75">{lastOpened(tool, locale, t) || t('version', { version: tool.version })}</p>
      <h1 className="mt-1 text-2xl leading-tight font-semibold tracking-tight">{nameOf(tool.app)}</h1>
      {about && <p className="mt-1.5 mb-4 text-sm text-white/80">{about}</p>}
      <div className="mt-auto flex gap-2">
        <Button className="bg-white text-zinc-900 hover:bg-white/85" disabled={!tool.connected || starting} onClick={() => opener.open(tool.app)}><Play className="size-3.5 fill-current" aria-hidden />{t(starting ? 'opening' : 'open')}</Button>
        <Button className="bg-white/15 text-white hover:bg-white/25 hover:text-white" variant="ghost" onClick={onManage}>{t('details')}</Button>
      </div>
    </div>
    <Machine app={tool.app} className={`absolute drop-shadow-[0_14px_20px_#0009] ${isWide(tool.app) ? 'top-1/2 right-6 w-[38%] -translate-y-1/2' : 'top-4 right-10 h-60'}`} />
  </section>;
}

export function Workbench({ views, installable, setups, opener, manage, ...x }: Shared & { views: View[]; installable: string[]; setups: string[]; opener: Opener; manage(app: string): void }) {
  const { t } = x;
  const rest = entries.filter(entry => !views.some(view => view.tool.app === entry.app)), latest = latestOf(views);
  return <div className="space-y-7">
    {latest && <Latest view={latest} opener={opener} onManage={() => manage(latest.tool.app)} {...x} />}
    <section aria-label={t('installed')} className="space-y-2.5">
      {views.length === 0 ? <div className="grid grid-cols-2 overflow-hidden rounded-2xl border border-border">
        <div className="self-center p-8"><h1 className="text-xl font-semibold tracking-tight">{t('none')}</h1><p className="mt-1.5 text-sm text-muted-foreground">{t(installable.length ? 'installHint' : 'noneNote')}</p></div>
        <img src={scene} alt="" draggable={false} className="h-60 w-full object-cover" />
      </div> : <>
        <h2 className="text-sm font-semibold">{t('installed')}</h2>
        <ul className="divide-y divide-border rounded-xl border border-border">
          {views.map(view => <Row key={view.tool.app} view={view} opener={opener} onManage={() => manage(view.tool.app)} {...x} />)}
        </ul>
      </>}
    </section>
    {rest.length > 0 && <section aria-label={t('more')} className="space-y-2.5">
      <h2 className="text-sm font-semibold">{t(views.length ? 'more' : 'allTools')}</h2>
      <ul className="grid gap-2.5 min-[860px]:grid-cols-2">{rest.map(entry => <CatalogCard key={entry.app} entry={entry} install={installable.includes(entry.app) ? () => manage(entry.app) : undefined} busy={setups.includes(entry.app)} {...x} />)}</ul>
    </section>}
  </div>;
}
