import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { bytes, type Problem } from '@slassgear/libkakunouko-react';
import { isWide } from './art';
import { Button } from './components/button';
import { Progress } from './components/progress';
import { ask, entryOf, host, pageOf, updatesOf } from './host';
import { nameOf, roleOf } from './names';
import { Code, colourOf, Logo, Machine, Section, Trouble, useHangar, type Shared } from './parts';
import { useUpdateInfo } from './state';

/** The same trouble, said of installing instead of updating. */
const KEYS: Record<string, string> = { 'update.failed': 'install.incomplete', 'release.unreachable': 'install.unreachable' };

/** The page of a tool that is not on this computer: what it is, how large, where it goes, and one button. */
export function InstallPage({ app, windows, ...x }: Shared & { app: string; windows: boolean }) {
  const { t, locale } = x;
  const entry = entryOf(app)!, hangar = useHangar(), info = useUpdateInfo(app);
  const updates = updatesOf(app, pageOf(entry.page.replace(/^tools\/(.+)\/$/, 'downloads/#$1'), locale));
  const [place, setPlace] = useState(''), [problem, setProblem] = useState<Problem | null>(null);
  const box = useRef<HTMLDivElement>(null), inside = useRef(false);
  const state = info?.state;
  useEffect(() => { ask(host.updates(app, 'check')).catch(setProblem); ask(host.place(app, false)).then(setPlace, setProblem); }, [app]);
  // The button that was used goes away with its step.
  useEffect(() => { if (inside.current && document.activeElement === document.body) box.current?.focus({ preventScroll: true }); }, [state?.state]);

  const [moved, setMoved] = useState(false); // What went wrong in the old place says nothing of the new one.
  const install = () => { setProblem(null); setMoved(false); ask(host.updates(app, 'install')).catch(setProblem); };
  const site = (address: string) => ask(host.page(pageOf(address, locale)));
  const version = state && 'version' in state && state.version ? state.version : '';
  const offered = state?.state === 'available' || state?.state === 'ready' || (state?.state === 'failed' && !state.check);
  const now = state?.state === 'failed' && KEYS[state.key] ? { ...state, key: KEYS[state.key]! } : state;
  const busy = state?.state === 'queued' || state?.state === 'downloading' || state?.state === 'installing';
  const change = () => ask(host.place(app, true)).then(next => { if (next !== place) { setPlace(next); setProblem(null); setMoved(true); } }, setProblem);
  return <div>
    <header style={colourOf(app)} className={`mb-7 flex flex-wrap items-center gap-x-4 gap-y-3 ${hangar
      ? 'relative min-h-44 overflow-hidden rounded-2xl border border-border bg-[linear-gradient(100deg,#17151ef0_34%,color-mix(in_srgb,var(--unit)_40%,#17151e))] py-5 pr-64 pl-6 max-[900px]:pr-52' : ''}`}>
      {hangar ? <Machine app={app} className={`absolute drop-shadow-[0_14px_20px_#0008] ${isWide(app) ? 'top-1/2 right-6 w-54 -translate-y-1/2 max-[900px]:w-46' : 'top-3 right-12 h-58 max-[900px]:right-6'}`} /> : <Logo app={app} size={64} />}
      <div className={hangar ? 'w-full' : 'min-w-60 flex-1'}>
        <h1 className={`flex flex-wrap items-baseline gap-x-2 leading-tight font-semibold tracking-tight ${hangar ? 'text-3xl' : 'text-xl'}`}>{nameOf(app)}<Code app={app} /></h1>
        <p className="mt-0.5 text-sm text-muted-foreground">{roleOf(app, locale)}</p>
        <p className="mt-1.5 max-w-[34rem] text-sm leading-relaxed text-muted-foreground">{entry.about[locale]}</p>
      </div>
      <Button onClick={() => site(entry.page)}>{t('site')}<ArrowUpRight className="size-3.5" aria-hidden /></Button>
    </header>
    <Section title={t('install')} note={version && t('version', { version })}>
      <div ref={box} tabIndex={-1} className="space-y-4 outline-none" onFocus={() => { inside.current = true; }} onBlur={() => { inside.current = false; }}>
        {info?.notices.map(n => <p key={n.id} role={n.level === 'warning' ? 'alert' : 'status'} className="rounded-lg bg-muted px-3 py-2.5 leading-relaxed whitespace-pre-wrap">{n.text[locale]}</p>)}
        {problem && <Trouble problem={problem} locale={locale} />}
        {(!state || state.state === 'idle' || state.state === 'checking') && <p role="status" className="text-muted-foreground">{t('lookingUp')}</p>}
        {now?.state === 'failed' && !(moved && !now.check) && <Trouble problem={now} locale={locale}>{now.check && <Button onClick={() => ask(host.updates(app, 'check'))}>{t('retry')}</Button>}</Trouble>}
        {state?.state === 'latest' && <p>{t('notOffered')}</p>}
        {state?.state === 'available' && state.how !== 'in-app' ? <p>{t('notOffered')}</p> : (offered || busy) && <>
          <div role="group" aria-label={t('installTo')} className="flex items-center gap-3">
            <div className="min-w-0 flex-1"><p className="text-xs text-muted-foreground">{t('installTo')}</p><p className="font-mono text-xs break-all select-text">{place}</p></div>
            {offered && <Button onClick={change}>{t('change')}</Button>}
          </div>
          {offered && <div className="flex flex-wrap items-center gap-3">
            <Button variant="default" disabled={!place} onClick={install}>{t(state?.state === 'failed' ? 'retry' : 'install')}{state?.state === 'available' && ` (${bytes(state.size)})`}</Button>
            <p className="min-w-0 flex-1 text-xs text-muted-foreground">{t('installNote')}</p>
          </div>}
        </>}
        {state?.state === 'available' && state.how === 'in-app' && <details className="text-xs text-muted-foreground"><summary className="cursor-pointer">{t('whatsNew')}</summary><p tabIndex={0} className="mt-1.5 max-h-48 overflow-auto leading-relaxed whitespace-pre-wrap">{state.notes[locale]}</p></details>}
        {(state?.state === 'queued' || state?.state === 'downloading') && <div style={colourOf(app)} className="flex items-center gap-4">
          <div className="min-w-0 flex-1 space-y-1.5"><p>{t(state.state === 'queued' ? 'queued' : 'stage.download')}</p>
            {state.state === 'downloading' && <><Progress value={state.percent} aria-label={t('install')} />
              <p className="text-xs text-muted-foreground tabular-nums">{state.percent}%{state.rate > 0 && ` · ${bytes(state.rate)}/s`}</p></>}</div>
          <Button onClick={() => updates.cancel()}>{t('cancel')}</Button>
        </div>}
        {state?.state === 'installing' && <p role="status">{t('stage.setup')}</p>}
      </div>
    </Section>
    {entry.offline && <Section title={t('offlineDownload')} note={t(windows && entry.lock ? 'offlineNew' : 'offlineNote')}>
      <div><Button onClick={() => site(entry.offline!)}>{t('openDownloads')}<ArrowUpRight className="size-3.5" aria-hidden /></Button></div>
    </Section>}
  </div>;
}
