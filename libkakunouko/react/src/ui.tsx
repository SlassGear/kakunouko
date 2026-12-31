import { createContext, useContext, type ComponentProps, type ReactNode } from 'react';
import { bytes, duration, explain, translator, type Translator } from './text';
import type { Locale, Problem, Progress } from './types';

const look = {
  primary: 'border-transparent bg-primary text-primary-foreground hover:bg-primary/80',
  plain: 'border-border bg-background hover:bg-muted',
  quiet: 'border-transparent text-muted-foreground hover:bg-muted hover:text-foreground',
  danger: 'border-transparent bg-destructive/10 text-destructive hover:bg-destructive/20',
};

export function Button({ kind = 'plain', className = '', ...props }: ComponentProps<'button'> & { kind?: keyof typeof look }) {
  return <button type="button" {...props} className={`inline-flex h-8 shrink-0 items-center justify-center rounded-lg border px-2.5 text-sm font-medium whitespace-nowrap outline-none transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 ${look[kind]} ${className}`} />;
}

/** `columns`: what a part is about on the left, its controls on the right. `cards`: the title above a card. */
export type Layout = 'columns' | 'cards';
export const LayoutContext = createContext<Layout>('columns');

/** One part of the page. With `rows`, a card divides its children. */
export function Section({ title, note, rows, children }: { title: string; note?: ReactNode; rows?: boolean; children: ReactNode }) {
  if (useContext(LayoutContext) === 'cards') {
    return <section aria-label={title} className="pb-7 last:pb-0">
      <h2 className="text-sm font-semibold">{title}</h2>
      {note && <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{note}</p>}
      <div className={`mt-2.5 rounded-xl border border-border bg-card px-4 text-sm ${rows ? 'divide-y divide-border *:py-3.5' : 'space-y-4 py-4'}`}>{children}</div>
    </section>;
  }
  return <section aria-label={title} className="grid gap-x-8 gap-y-3 border-t border-border py-6 first:border-t-0 first:pt-0 md:grid-cols-[11rem_minmax(0,1fr)]">
    <div>
      <h2 className="text-sm font-medium">{title}</h2>
      {note && <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{note}</p>}
    </div>
    <div className="min-w-0 space-y-4 text-sm">{children}</div>
  </section>;
}

export function Choice({ label, note, ...props }: ComponentProps<'input'> & { label: ReactNode; note?: ReactNode }) {
  return <label className="flex items-start gap-2.5">
    <input type="radio" {...props} className="mt-0.5 size-4 shrink-0 accent-primary" />
    <span className="min-w-0">{label}{note && <span className="block text-xs leading-relaxed text-muted-foreground">{note}</span>}</span>
  </label>;
}

export const Path = ({ children }: { children: string }) =>
  <span className="font-mono text-xs break-all select-text" title={children}>{children}</span>;

export function Bar({ part }: { part: number | null }) {
  return <div role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={part === null ? undefined : Math.floor(part * 100)}
    className="h-1.5 overflow-hidden rounded-full bg-muted">
    <div className={`h-full rounded-full bg-primary ${part === null ? 'w-1/4 motion-safe:animate-pulse' : 'transition-[width] duration-300'}`}
      style={part === null ? undefined : { width: `${part * 100}%` }} />
  </div>;
}

export function ProgressLine({ progress, stopping, name, onCancel, t }: {
  progress: Progress | null; stopping: boolean; name(id: string): string; onCancel(): void; t: Translator;
}) {
  const p = progress;
  const part = p && p.bytes_total > 0 ? Math.min(1, p.bytes_done / p.bytes_total) : null;
  const what = p?.component ? name(p.component) : p?.file;
  const facts = [
    what,
    p && part !== null && `${bytes(p.bytes_done)} / ${bytes(p.bytes_total)}`,
    p && p.rate > 0 && `${bytes(p.rate)}/s`,
    p && p.rate > 0 && part !== null && t('left', { time: duration((p.bytes_total - p.bytes_done) / p.rate, t) }),
  ].filter(Boolean);
  return <div className="flex items-center gap-4">
    <div className="min-w-0 flex-1 space-y-1.5">
      <p aria-live="polite">{stopping ? t('stopping') : p ? t(`stage.${p.stage}`) : t('starting')}</p>
      <Bar part={part} />
      <p className="truncate text-xs text-muted-foreground tabular-nums">{facts.join(' · ')}&nbsp;</p>
    </div>
    <Button onClick={onCancel} disabled={stopping}>{t('cancel')}</Button>
  </div>;
}

export function ProblemLine({ problem, locale, children }: { problem: Problem; locale: Locale; children?: ReactNode }) {
  return <div role="alert" className="space-y-2 rounded-lg bg-destructive/10 px-3 py-2.5 text-sm">
    <p className="break-words text-destructive">{explain(problem, locale)}</p>
    {problem.detail && <details className="text-xs text-muted-foreground"><summary className="cursor-pointer">{translator(locale)('problemDetails')}</summary><p className="mt-1 max-h-40 overflow-auto break-all whitespace-pre-wrap select-text">{problem.key}{'\n'}{problem.detail}</p></details>}
    {children && <div className="flex flex-wrap gap-2">{children}</div>}
  </div>;
}
