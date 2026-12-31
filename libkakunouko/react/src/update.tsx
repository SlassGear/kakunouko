import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { bytes, pick, translator } from './text';
import type { Locale, Updates } from './types';
import { Bar, Button, LayoutContext, ProblemLine, Section, type Layout } from './ui';

type Info = Awaited<ReturnType<Updates['get']>>;

function useUpdates(updates: Updates): Info | null {
  const [info, setInfo] = useState<Info | null>(null);
  useEffect(() => {
    let last = 0;
    const read = () => { const mine = ++last; updates.get().then(value => { if (mine === last) setInfo(value); }, () => {}); };
    read();
    const stop = updates.onChange(read);
    return () => { last = Infinity; stop(); };
  }, [updates]);
  return info;
}

/** `name` says whose update it is, where that is not clear from the place. */
type StepProps = { updates: Updates; info: Info; locale: Locale; name?: string };

/** The button that was used goes away with its step; the focus stays here then. */
function Step(props: StepProps) {
  const box = useRef<HTMLDivElement>(null), inside = useRef(false), { state } = props.info.state;
  useEffect(() => { if (inside.current && document.activeElement === document.body) box.current?.focus({ preventScroll: true }); }, [state]);
  return <div ref={box} tabIndex={-1} className="outline-none empty:hidden" onFocus={() => { inside.current = true; }} onBlur={() => { inside.current = false; }}><Now {...props} /></div>;
}

function Now({ updates, info, locale, name }: StepProps): ReactNode {
  const t = useMemo(() => translator(locale), [locale]);
  const s = info.state, version = 'version' in s && s.version ? [name, s.version].filter(Boolean).join(' ') : '';
  switch (s.state) {
    case 'idle': return null;
    case 'checking': case 'latest': return <p>{t(s.state)}</p>;
    case 'available': return <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="font-medium">{name ? t('availableNamed', { name, version: s.version }) : t('available', { version: s.version })}</p>
        {s.how === 'in-app' ? <Button kind="primary" onClick={() => updates.download()}>{t('download', { size: s.size })}</Button>
          : <Button kind="primary" onClick={() => updates.openDownloadPage()}>{t('downloadPage')}</Button>}
      </div>
      <details className="text-xs text-muted-foreground"><summary className="cursor-pointer">{t('notes')}</summary><p tabIndex={0} className="mt-1.5 max-h-48 overflow-auto leading-relaxed whitespace-pre-wrap">{pick(s.notes, locale)}</p></details>
    </div>;
    case 'queued': return <div className="flex flex-wrap items-center justify-between gap-3"><p>{t('queuedVersion', { version })}</p>
      <Button onClick={() => updates.cancel()}>{t('cancel')}</Button></div>;
    case 'downloading': return <div className="flex items-center gap-4">
      <div className="min-w-0 flex-1 space-y-1.5"><p>{t('downloadingVersion', { version })}</p><Bar part={s.percent / 100} />
        <p className="text-xs text-muted-foreground tabular-nums">{s.percent}%{s.rate > 0 && ` · ${bytes(s.rate)}/s`}</p></div>
      <Button onClick={() => updates.cancel()}>{t('cancel')}</Button>
    </div>;
    case 'ready': return <div className="flex flex-wrap items-center justify-between gap-3"><p>{t('readyVersion', { version })}</p>
      <Button kind="primary" onClick={() => updates.installAndRestart()}>{t('restart')}</Button></div>;
    case 'waiting': return <div className="flex flex-wrap items-center justify-between gap-3"><p>{t(s.reason === 'tool-open' ? 'waitingClose' : 'waitingVersion', { version })}</p>
      <Button onClick={() => updates.cancel()}>{t('cancel')}</Button></div>;
    case 'installing': return <p>{t('installing', { version })}</p>;
    case 'failed': return <>{name && <p className="mb-1.5 font-medium">{version || name}</p>}<ProblemLine problem={s} locale={locale}><Button onClick={() => updates.check()}>{t('retry')}</Button></ProblemLine></>;
  }
}

const Notices = ({ info, locale }: { info: Info; locale: Locale }) => info.notices.map(n =>
  <p key={n.id} role={n.level === 'warning' ? 'alert' : 'status'} className="rounded-lg bg-muted px-3 py-2.5 leading-relaxed whitespace-pre-wrap">{pick(n.text, locale)}</p>);

/** For the main window: notices, and an update from the moment there is one. Otherwise nothing. */
export function UpdateNotice({ updates, locale, name }: { updates: Updates; locale: Locale; name?: string }) {
  const info = useUpdates(updates);
  if (!info) return null;
  const s = info.state, quiet = ['idle', 'checking', 'latest'].includes(s.state) || (s.state === 'failed' && s.check); // A failed check is no news.
  if (quiet && !info.notices.length) return null;
  return <div className="space-y-2 text-sm text-foreground">
    <Notices info={info} locale={locale} />
    {!quiet && <div role="status" className="rounded-lg border border-border bg-card px-3 py-2.5"><Step updates={updates} info={info} locale={locale} name={name} /></div>}
  </div>;
}

/** For the settings page. */
export function UpdateSection({ updates, version, locale, layout = 'columns' }: { updates: Updates; version: string; locale: Locale; layout?: Layout }) {
  const info = useUpdates(updates);
  const t = useMemo(() => translator(locale), [locale]);
  const state = info?.state.state ?? 'idle';
  const still = ['idle', 'latest', 'available', 'failed'].includes(state);
  return <LayoutContext value={layout}><Section title={t('app')} note={t('version', { version })}>
    {info && info.notices.length > 0 && <Notices info={info} locale={locale} />}
    {info && <Step updates={updates} info={info} locale={locale} />}
    {still && <div className="flex flex-wrap gap-2">
      {state !== 'failed' && <Button onClick={() => updates.check()}>{t('check')}</Button>}
      {info?.previous && <Button kind="quiet" onClick={() => updates.prepareGoBack()}>{t('goBack', { version: info.previous.version })}</Button>}
    </div>}
  </Section></LayoutContext>;
}
