// The SlassGear look: the hangar itself, with the machine of the chosen tool in front.
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { ArrowUpRight, HardDrive, LayoutGrid, ListChecks, Play, Search, Settings as Gear } from 'lucide-react';
import emblem from '../branding/emblem.svg';
import { isWide, scene } from './art';
import { Badge } from './components/badge';
import { Button } from './components/button';
import { Named } from './components/tooltip';
import { ask, entries, entryOf, host, pageOf } from './host';
import { Model } from './model';
import { nameOf, roleOf } from './names';
import { Code, colourOf, Machine, type Shared } from './parts';
import type { Opener, View } from './state';
import { lastOpened, saysOf, Status } from './status';
import type { Page } from './main';
import type { NavigationProps } from './workbench';

export function Backdrop({ app }: { app: string | null }) {
  return <div aria-hidden className="absolute inset-0 overflow-hidden bg-ground">
    <img src={scene} alt="" className={`size-full object-cover object-[50%_30%] ${app ? 'scale-[1.03]' : 'scale-110 blur-lg'}`} />
    {app ? <>
      <div className="absolute inset-0 bg-[linear-gradient(90deg,#0b0a10f2_0,#0b0a10c7_40%,#0b0a1026_74%),linear-gradient(0deg,#0b0a10f7_6%,#0b0a1000_58%)]" />
      <div style={colourOf(app)} className="absolute -top-10 -right-16 h-[90%] w-[65%] bg-[radial-gradient(closest-side,color-mix(in_srgb,var(--unit)_44%,transparent),transparent)]" />
      <div className="absolute inset-x-0 top-0 h-16 bg-linear-to-b from-[#0b0a10b3] to-transparent" />
    </> : <div className="absolute inset-0 bg-[#0b0a10e0]" />}
  </div>;
}

export function Rail({ page, active, go, search, settings, t }: NavigationProps) {
  const look = 'no-drag relative grid size-11.5 shrink-0 cursor-pointer place-items-center rounded-xl text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring aria-[current]:bg-primary aria-[current]:text-primary-foreground';
  const tab = (id: Page, icon: ReactNode, name: string, extra?: ReactNode) => <Named name={name}>
    <button type="button" className={look} aria-current={page === id ? 'page' : undefined} onClick={() => go(id)}>{icon}<span className="sr-only">{name}</span>{extra}</button>
  </Named>;
  return <aside className="drag relative z-10 flex w-18 shrink-0 flex-col items-center gap-1.5 overflow-y-auto border-r border-border bg-[#0b0a1080] py-3.5 max-[900px]:w-16">
    <img src={emblem} width={34} height={34} alt={t('name')} className="mb-3 shrink-0" />
    <nav className="space-y-1.5">
      {tab('tools', <LayoutGrid className="size-5" aria-hidden />, t('tools'))}
      {tab('shared', <HardDrive className="size-5" aria-hidden />, t('shared'))}
      {tab('tasks', <ListChecks className="size-5" aria-hidden />, t('tasks'), active > 0 && <Badge variant="signal" className="absolute top-0.5 right-0.5 min-w-4.5 px-1 py-0 leading-4.5">{active}</Badge>)}
    </nav>
    <div className="mt-auto space-y-1.5 pt-3">
      <Named name={t('search')}><button type="button" className={look} onClick={search} data-dialog="search" aria-label={t('search')} aria-keyshortcuts="Control+K Meta+K"><Search className="size-5" aria-hidden /></button></Named>
      <Named name={t('settings')}><button type="button" className={look} onClick={settings} data-dialog="settings" aria-label={t('settings')}><Gear className="size-5" aria-hidden /></button></Named>
    </div>
  </aside>;
}

export function HangarHome({ views, installable, setups, chosen, onChoose, opener, manage, t, locale }: Shared & {
  views: View[]; installable: string[]; setups: string[]; chosen: string; onChoose(app: string): void; opener: Opener; manage(app: string): void;
}) {
  const strip = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState<string | null>(null);
  const apps = [...views.map(view => view.tool.app), ...entries.map(entry => entry.app).filter(app => !views.some(view => view.tool.app === app))];
  const view = views.find(row => row.tool.app === chosen), entry = entryOf(chosen);
  const starting = opener.opening.has(chosen);
  const site = (address: string) => ask(host.page(pageOf(address, locale)));

  const tileOf = (app: string) => strip.current?.querySelector<HTMLElement>(`[data-app="${CSS.escape(app)}"]`);
  // The one that was opened last may be far to the right.
  useEffect(() => {
    const show = () => { // Sideways only: the page itself stays where it is.
      const row = strip.current?.getBoundingClientRect(), tile = tileOf(chosen)?.getBoundingClientRect();
      if (row && tile) strip.current!.scrollLeft += Math.min(0, tile.left - row.left - 24) + Math.max(0, tile.right - row.right + 24);
    };
    show();
    addEventListener('resize', show);
    return () => removeEventListener('resize', show);
  }, [chosen, apps.length]);
  function choose(app: string) {
    onChoose(app);
    tileOf(app)?.focus();
  }
  function onKey(event: KeyboardEvent) {
    const now = apps.indexOf(chosen), last = apps.length - 1;
    const next = { ArrowRight: now === last ? 0 : now + 1, ArrowLeft: now <= 0 ? last : now - 1, Home: 0, End: last }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    choose(apps[next]!);
  }

  return <div className="flex flex-1 flex-col" style={colourOf(chosen)}>
    <div role="tabpanel" id="hangar-tool" aria-label={nameOf(chosen)} className="relative flex min-h-0 flex-1 items-center px-10 max-[900px]:px-6">
      <div className="relative z-10 max-w-[31rem] max-[900px]:max-w-[21rem]">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">{entry && <Badge variant="secondary">{t(entry.kind)}</Badge>}{entry?.paused && <Badge variant="secondary">{t('paused')}</Badge>}<Code app={chosen} />{view && <Status view={view} t={t} className="flex flex-wrap gap-x-3 rounded-full bg-black/65 px-2.5 py-0.5 [&_.text-muted-foreground]:text-foreground" />}</div>
        <h1 className="mt-3 mb-3 text-[3.25rem] leading-[1.04] font-semibold tracking-[-0.035em] text-balance max-[900px]:mt-2 max-[900px]:mb-2 max-[900px]:text-4xl">{nameOf(chosen)}</h1>
        <p className="max-w-[26rem] text-[0.9375rem] leading-relaxed text-muted-foreground max-[900px]:text-sm">{entry ? entry.about[locale] : roleOf(chosen, locale)}</p>
        <div className="mt-6 flex flex-wrap items-center gap-2.5 max-[900px]:mt-4">
          {view ? <>
            <Button variant="default" size="lg" disabled={!view.tool.connected || starting} onClick={() => opener.open(chosen)}><Play className="fill-current" aria-hidden />{t(starting ? 'opening' : 'open')}</Button>
            <Button variant="secondary" size="lg" data-manage={chosen} onClick={() => manage(chosen)}>{t('details')}</Button>
          </> : entry && <>
            {installable.includes(chosen) && <Button variant="default" size="lg" data-manage={chosen} onClick={() => manage(chosen)}>{t(setups.includes(chosen) ? 'installing' : 'install')}</Button>}
            {entry.open && <Button variant="default" size="lg" onClick={() => site(entry.open!)}>{t('openWeb')}<ArrowUpRight aria-hidden /></Button>}
            <Button variant={entry.open || installable.includes(chosen) ? 'secondary' : 'default'} size="lg" onClick={() => site(entry.page)}>{t('site')}<ArrowUpRight aria-hidden /></Button>
            {entry.offline && <Button variant="secondary" size="lg" onClick={() => site(entry.offline!)}>{t('offline')}<ArrowUpRight aria-hidden /></Button>}
          </>}
        </div>
        <p className="mt-3 max-w-[26rem] text-xs text-pretty text-muted-foreground">{view ? [t('version', { version: view.tool.version }), lastOpened(view.tool, locale, t)].filter(Boolean).join(' · ') : entry?.paused ? t('pausedNote') : installable.includes(chosen) ? t('installHint') : !views.length && !installable.length && t('noneNote')}</p>
        {!view && entry?.offline && <p className="mt-1.5 max-w-[26rem] text-xs text-pretty text-muted-foreground">{t('offlineNote')}</p>}
      </div>
      <Machine key={chosen} app={chosen} className={`absolute drop-shadow-[0_26px_30px_#000a] motion-safe:animate-in motion-safe:duration-300 motion-safe:fade-in motion-safe:zoom-in-95 ${
        !entry ? 'right-24 size-56 opacity-60' : isWide(chosen) ? 'right-8 bottom-[14%] w-[45%]' : 'right-14 bottom-0 h-[min(27rem,94%)] max-[900px]:right-4'}`} />
    </div>
    <div ref={strip} role="tablist" aria-label={t('tools')} onKeyDown={onKey} onWheel={event => { if (!event.deltaX && strip.current) strip.current.scrollLeft += event.deltaY; }} className="relative z-10 flex shrink-0 gap-2.5 overflow-x-auto px-10 pt-3 pb-5 max-[900px]:px-6 max-[900px]:pb-3.5">
      {apps.map(app => {
        const row = views.find(v => v.tool.app === app), now = app === chosen;
        const first = row && saysOf(row, t)[0], kind = entryOf(app)?.kind;
        return <button key={app} type="button" role="tab" data-app={app} aria-selected={now} aria-controls="hangar-tool" tabIndex={now ? 0 : -1} onClick={() => choose(app)} onPointerEnter={() => setNear(app)} onPointerLeave={() => setNear(null)} style={colourOf(app)} title={nameOf(app)}
          className="group relative flex h-35 min-w-29 flex-1 cursor-pointer flex-col justify-end overflow-hidden rounded-2xl border border-border bg-card px-3 py-2.5 text-left outline-none transition-[translate,border-color] hover:-translate-y-0.5 focus-visible:ring-3 focus-visible:ring-ring aria-selected:border-(--unit) aria-selected:shadow-[0_0_0_1px_var(--unit),0_8px_30px_color-mix(in_srgb,var(--unit)_32%,transparent)] max-[900px]:h-28">
          <span aria-hidden className="absolute inset-0 bg-[radial-gradient(80%_70%_at_50%_34%,color-mix(in_srgb,var(--unit)_32%,transparent),transparent)]" />
          <Model app={app} lively={now || near === app} className={`absolute top-1.5 left-1/2 size-22 -translate-x-1/2 max-[900px]:top-1 max-[900px]:size-16 ${row || now ? '' : 'opacity-75'}`} />
          <span className="relative truncate text-xs font-semibold">{nameOf(app)}</span>
          <span className="relative flex items-center gap-1.5 text-[0.6875rem] text-muted-foreground">
            {first && <span aria-hidden className={`size-1.5 shrink-0 rounded-full ${first.tone}`} />}<span className="truncate">{first?.short ?? (row ? t('version', { version: row.tool.version }) : t(kind === 'web' ? 'web' : 'notInstalled'))}</span></span>
        </button>;
      })}
    </div>
  </div>;
}
