import { useEffect, useState, useSyncExternalStore } from 'react';
import { ArrowLeft, ArrowUpRight, FolderOpen, Settings2 } from 'lucide-react';
import { EnvironmentPage, UpdateNotice, UpdateSection, type Environment, type Problem } from '@slassgear/libkakunouko-react';
import emblem from '../branding/emblem.svg';
import { ask, entries, entryOf, environmentOf, host, pageOf, updatesOf, type Entry, type Tool, type UpdateInfo } from './host';
import { nameOf, roleOf, unitOf } from './names';
import { Button, Empty, Section, Trouble, type Shared } from './parts';
import { UnitLogo } from './slassgear-vi';

function Logo({ app, size }: { app: string; size: number }) {
  const unit = unitOf(app);
  return unit ? <UnitLogo id={unit.id} size={size} still /> : <img src={emblem} width={size} height={size} alt="" />;
}

const code = (app: string) => { const unit = unitOf(app); return unit && <span className="shrink-0 font-mono text-xs text-muted-foreground">SG-{unit.id}</span>; };

function useEnvironmentOf(tool: Tool, extract: boolean) {
  const [env, setEnv] = useState<Environment | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    let gone = false;
    setProblem(null);
    environmentOf(tool.app, tool.version, extract).then(value => { if (!gone) setEnv(value); }, error => { if (!gone) setProblem(error); });
    return () => { gone = true; };
  }, [tool.app, tool.version, extract, turn]);
  return { env, problem, retry: () => setTurn(turn + 1) };
}

function useUpdateInfo(app: string): UpdateInfo | null {
  const [info, setInfo] = useState<UpdateInfo | null>(null);
  useEffect(() => {
    let gone = false;
    const read = () => { ask(host.updates(app, 'get')).then(value => { if (!gone) setInfo(value as UpdateInfo); }, () => {}); };
    read();
    const stop = host.onUpdates(changed => { if (changed === app) read(); });
    return () => { gone = true; stop(); };
  }, [app]);
  return info;
}

function useOpen(app: string) {
  const [problem, setProblem] = useState<Problem | null>(null);
  const [opening, setOpening] = useState(false);
  async function open() {
    setProblem(null);
    setOpening(true);
    try {
      await ask(host.open(app));
      await new Promise(resolve => setTimeout(resolve, 2000)); // It takes a moment to show; a second click would open it twice.
    } catch (error) {
      setProblem(error as Problem);
    }
    setOpening(false);
  }
  return { open, opening, problem, dismiss: () => setProblem(null) };
}

const nothing = () => () => {};

/** One line about the content of a tool. */
function Content({ env, t }: Shared & { env: Environment | null }) {
  const now = useSyncExternalStore(env?.subscribe ?? nothing, () => env?.snapshot);
  useEffect(() => { env?.refresh().catch(() => {}); }, [env]);
  if (!now?.loaded) return null;
  const features = Object.values(now.features), all = new Map(features.flat().map(s => [s.id, s]));
  const states = new Set([...all.values()].map(s => s.state));
  if (states.has('damaged')) return <span className="text-destructive">{t('someDamaged')}</span>;
  if (states.has('offline')) return <span className="text-destructive">{t('someOffline')}</span>;
  const missing = features.filter(list => list.some(s => ['missing', 'partial'].includes(s.state))).length;
  return missing ? t('someMissing', { n: missing }) : t('allReady');
}

function InstalledRow({ tool, onManage, ...x }: Shared & { tool: Tool; onManage(): void }) {
  const { t, locale } = x;
  const { env, problem } = useEnvironmentOf(tool, false);
  const info = useUpdateInfo(tool.app);
  const start = useOpen(tool.app);
  return <li className="space-y-3 px-4 py-3.5" aria-label={nameOf(tool.app)}>
    <div className="flex items-center gap-4">
      <Logo app={tool.app} size={44} />
      <div className="min-w-0 flex-1">
        <p className="flex items-baseline gap-2"><span className="truncate font-medium">{nameOf(tool.app)}</span>{code(tool.app)}</p>
        <p className="truncate text-xs text-muted-foreground">{roleOf(tool.app, locale)}</p>
        <p className="text-xs text-muted-foreground">
          {t('version', { version: tool.version })}
          {info?.state.state === 'available' && <span className="text-signal"> · {t('updateTo', { version: info.state.version })}</span>}
          {!tool.connected ? <span className="text-destructive"> · {t('disconnected')}</span>
            : !problem && env && <> · <Content env={env} {...x} /></>}
        </p>
      </div>
      <Button kind="quiet" onClick={onManage}><Settings2 className="size-4" aria-hidden />{t('details')}</Button>
      <Button kind="primary" disabled={!tool.connected || start.opening} onClick={start.open}>{t(start.opening ? 'opening' : 'open')}</Button>
    </div>
    {start.problem && <Trouble problem={start.problem} locale={locale}><Button onClick={start.dismiss}>{t('dismiss')}</Button></Trouble>}
  </li>;
}

function CatalogCard({ entry, locale, t }: Shared & { entry: Entry }) {
  const go = (address: string) => ask(host.page(pageOf(address, locale)));
  return <li className="flex items-center gap-3 rounded-lg border border-border bg-card px-3.5 py-3" aria-label={nameOf(entry.app)}>
    <Logo app={entry.app} size={36} />
    <div className="min-w-0 flex-1">
      <p className="flex items-baseline gap-2"><span className="truncate font-medium" title={nameOf(entry.app)}>{nameOf(entry.app)}</span>{code(entry.app)}</p>
      <p className="truncate text-xs text-muted-foreground">{roleOf(entry.app, locale)} · {t(entry.kind)}</p>
    </div>
    {entry.open ? <Button onClick={() => go(entry.open!)}>{t('openWeb')}<ArrowUpRight className="size-3.5" aria-hidden /></Button>
      : <Button kind="quiet" onClick={() => go(entry.page)}>{t('site')}<ArrowUpRight className="size-3.5" aria-hidden /></Button>}
  </li>;
}

export function ToolsPage({ tools, onManage, ...x }: Shared & { tools: Tool[]; onManage(app: string): void }) {
  const { t } = x;
  const rest = entries.filter(entry => !tools.some(tool => tool.app === entry.app));
  return <div className="space-y-8">
    <section aria-label={t('installed')} className="space-y-3">
      <h1 className="font-medium">{t('installed')}</h1>
      {tools.length === 0 ? <Empty title={t('none')} note={t('noneNote')} />
        : <ul className="divide-y divide-border rounded-lg border border-border bg-card">
          {tools.map(tool => <InstalledRow key={tool.app} tool={tool} onManage={() => onManage(tool.app)} {...x} />)}
        </ul>}
    </section>
    {rest.length > 0 && <section aria-label={t('more')} className="space-y-3">
      <h2 className="font-medium">{t('more')}</h2>
      <ul className="grid gap-3 md:grid-cols-2">{rest.map(entry => <CatalogCard key={entry.app} entry={entry} {...x} />)}</ul>
    </section>}
  </div>;
}

/** Checks, downloads and going back. Without an address of signed records only what is on this computer. */
export function UpdatePart({ app, version, page, note, ...x }: Shared & { app: string; version: string; page: string; note: string }) {
  const { t, locale } = x;
  const info = useUpdateInfo(app);
  const updates = updatesOf(app, pageOf(page, locale));
  if (!info) return null;
  if (info.active) return <UpdateSection updates={updates} version={version} locale={locale} />;
  const state = info.state.state;
  return <Section title={t('update')} note={t('version', { version })}>
    <p className="text-muted-foreground">{note}</p>
    <UpdateNotice updates={updates} locale={locale} />
    {info.state.state === 'failed' && <Trouble problem={info.state} locale={locale} />}
    <div className="flex flex-wrap gap-2">
      <Button onClick={() => ask(host.page(pageOf(page, locale)))}>{t('website')}<ArrowUpRight className="size-3.5" aria-hidden /></Button>
      {info.previous && ['idle', 'failed', 'latest'].includes(state) && <Button onClick={() => updates.prepareGoBack()}>{t('goBack', { version: info.previous.version })}</Button>}
    </div>
  </Section>;
}

export function ToolPage({ tool, apps, onBack, ...x }: Shared & { tool: Tool; apps: Record<string, string>; onBack(): void }) {
  const { t, locale } = x;
  const { env, problem, retry } = useEnvironmentOf(tool, true);
  const start = useOpen(tool.app);
  return <div>
    <Button kind="quiet" className="-ml-2.5 mb-3" onClick={onBack}><ArrowLeft className="size-4" aria-hidden />{t('back')}</Button>
    <header className="flex flex-wrap items-center gap-x-4 gap-y-3 pb-6">
      <Logo app={tool.app} size={64} />
      <div className="min-w-60 flex-1">
        <h1 className="flex items-baseline gap-2 text-lg font-medium">{nameOf(tool.app)}{code(tool.app)}</h1>
        <p className="text-sm text-muted-foreground">{roleOf(tool.app, locale)}</p>
        <p className="font-mono text-xs break-all text-muted-foreground select-text">{tool.path}</p>
      </div>
      <div className="flex gap-2">
        <Button disabled={!tool.connected} onClick={() => ask(host.reveal(tool.app))} aria-label={t('reveal')} title={t('reveal')}><FolderOpen className="size-4" aria-hidden /></Button>
        <Button kind="primary" disabled={!tool.connected || start.opening} onClick={start.open}>{t(start.opening ? 'opening' : 'open')}</Button>
      </div>
      {start.problem && <div className="w-full"><Trouble problem={start.problem} locale={locale} /></div>}
    </header>
    <UpdatePart app={tool.app} version={tool.version} page={entryOf(tool.app)?.page ?? ''} note={t('noUpdates')} {...x} />
    <div className="border-t border-border pt-6">
      {problem ? <Trouble problem={problem} locale={locale}><Button onClick={retry}>{t('retry')}</Button></Trouble>
        : env && <EnvironmentPage key={tool.version} env={env} locale={locale} apps={apps} sections={['components', 'bundle', 'checkup']} />}
    </div>
  </div>;
}
