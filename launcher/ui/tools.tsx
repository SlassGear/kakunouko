import { ArrowUpRight, FolderOpen } from 'lucide-react';
import { useMemo, useState } from 'react';
import { EnvironmentPage, UpdateNotice, UpdateSection, type Problem, type Updates } from '@slassgear/libkakunouko-react';
import { isWide } from './art';
import { Badge } from './components/badge';
import { Button } from './components/button';
import { ask, entryOf, host, pageOf, updatesOf, type Tool } from './host';
import { nameOf, roleOf } from './names';
import { Code, colourOf, Logo, Machine, Section, Trouble, useHangar, type Shared } from './parts';
import { UninstallPart } from './uninstall';
import { useEnvironmentOf, useUpdateInfo, type Opener } from './state';

/** The updates of `app`, and why a download was refused. What the kit shows does not say that. */
export function useRefusals(app: string, address: string) {
  const [refused, setRefused] = useState<Problem | null>(null);
  const plain = updatesOf(app, address);
  const updates = useMemo<Updates>(() => ({ ...plain, download: async () => { setRefused(null); await plain.download().catch(setRefused); } }), [plain]);
  return { updates, refused };
}

/** Checks, downloads and going back. Without an address of release records only what is on this computer. */
export function UpdatePart({ app, version, page, note, ...x }: Shared & { app: string; version: string; page: string; note: string }) {
  const { t, locale } = x;
  const info = useUpdateInfo(app);
  // The download page has a part with the id of each tool's page.
  const { updates, refused } = useRefusals(app, pageOf(page.replace(/^tools\/(.+)\/$/, 'downloads/#$1'), locale));
  if (!info) return null;
  if (info.active) return <>
    <UpdateSection updates={updates} version={version} locale={locale} layout="cards" />
    {(refused || info.state.state === 'failed' && info.state.key === 'update.inside') && <div className="-mt-4 mb-7"><Trouble problem={refused ?? info.state as Problem} locale={locale}><Button onClick={() => ask(host.reveal(app))}>{t('reveal')}</Button></Trouble></div>}
  </>;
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

export function ToolPage({ tool, apps, opener, uninstall, ...x }: Shared & { tool: Tool; apps: Record<string, string>; opener: Opener; uninstall(): void }) {
  const { t, locale } = x;
  const { env, problem, retry } = useEnvironmentOf(tool, Boolean(tool.lock));
  const entry = entryOf(tool.app), hangar = useHangar(), starting = opener.opening.has(tool.app);
  return <div>
    <header style={colourOf(tool.app)} className={`mb-7 flex flex-wrap items-center gap-x-4 gap-y-3 ${hangar
      ? 'relative min-h-44 overflow-hidden rounded-2xl border border-border bg-[linear-gradient(100deg,#17151ef0_34%,color-mix(in_srgb,var(--unit)_40%,#17151e))] py-5 pr-64 pl-6 max-[900px]:pr-52' : ''}`}>
      {hangar ? <Machine app={tool.app} className={`absolute drop-shadow-[0_14px_20px_#0008] ${!entry ? 'top-1/2 right-8 size-28 -translate-y-1/2' : isWide(tool.app) ? 'top-1/2 right-6 w-54 -translate-y-1/2 max-[900px]:w-46' : 'top-3 right-12 h-58 max-[900px]:right-6'}`} /> : <Logo app={tool.app} size={64} />}
      <div className={hangar ? 'w-full' : 'min-w-60 flex-1'}>
        <h1 className={`flex flex-wrap items-baseline gap-x-2 leading-tight wrap-anywhere font-semibold tracking-tight ${hangar ? 'text-3xl' : 'text-xl'}`}>{nameOf(tool.app)}<Code app={tool.app} />{entry?.paused && <Badge variant="secondary" className="self-center">{t('paused')}</Badge>}</h1>
        <p className="mt-0.5 text-sm text-muted-foreground">{roleOf(tool.app, locale)}</p>
        <p className="mt-0.5 font-mono text-xs break-all text-muted-foreground select-text">{tool.path}</p>
        {!tool.connected && <p className="mt-1.5 text-sm text-destructive">{t('disconnectedNote')}</p>}
      </div>
      <div className="flex gap-2">
        <Button size="icon" disabled={!tool.connected} onClick={() => ask(host.reveal(tool.app))} aria-label={t('reveal')} title={t('reveal')} className={hangar ? 'order-1' : ''}><FolderOpen aria-hidden /></Button>
        <Button variant="default" data-open disabled={!tool.connected || starting} onClick={() => opener.open(tool.app)}>{t(starting ? 'opening' : 'open')}</Button>
      </div>
    </header>
    <UpdatePart app={tool.app} version={tool.version} page={entry?.page ?? ''} note={t(entry?.paused ? 'pausedNote' : 'noUpdates')} {...x} />
    {entry?.offline && tool.lock && <Section title={t('offlineDownload')} note={t('offlineFor', { version: tool.version })}>
      <div><Button onClick={() => ask(host.page(pageOf(entry.offline!, locale)))}>{t('openDownloads')}<ArrowUpRight className="size-3.5" aria-hidden /></Button></div>
    </Section>}
    {!tool.lock ? <Section title={t('content')}><p className="text-muted-foreground">{t('ownContent')}</p></Section> : problem ? <Trouble problem={problem} locale={locale}><Button onClick={retry}>{t('retry')}</Button></Trouble>
      : env && <div className="pb-7"><EnvironmentPage key={tool.version} env={env} locale={locale} apps={apps} sections={['components', 'bundle', 'checkup']} layout="cards" /></div>}
    <UninstallPart tool={tool} onAsk={uninstall} {...x} />
  </div>;
}
