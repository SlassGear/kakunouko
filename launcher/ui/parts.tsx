import type { ComponentProps, ReactNode } from 'react';
import type { Problem } from '@slassgear/libkakunouko-react';
import type { Locale } from './host';
import { explain, type T } from './text';

const look = {
  primary: 'border-transparent bg-primary text-primary-foreground hover:bg-primary/85',
  plain: 'border-border bg-background hover:bg-muted',
  quiet: 'border-transparent text-muted-foreground hover:bg-muted hover:text-foreground',
};

/** The same button as on the kit's page. */
export function Button({ kind = 'plain', className = '', ...props }: ComponentProps<'button'> & { kind?: keyof typeof look }) {
  return <button type="button" {...props} className={`inline-flex h-8 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-lg border px-2.5 text-sm font-medium whitespace-nowrap outline-none transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 ${look[kind]} ${className}`} />;
}

export function Section({ title, note, children }: { title: string; note?: ReactNode; children: ReactNode }) {
  return <section aria-label={title} className="grid gap-x-8 gap-y-3 border-t border-border py-6 md:grid-cols-[11rem_minmax(0,1fr)]">
    <div>
      <h2 className="text-sm font-medium">{title}</h2>
      {note && <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{note}</p>}
    </div>
    <div className="min-w-0 space-y-4 text-sm">{children}</div>
  </section>;
}

export function Trouble({ problem, locale, children }: { problem: Problem; locale: Locale; children?: ReactNode }) {
  return <div role="alert" className="space-y-2 rounded-lg bg-destructive/10 px-3 py-2.5 text-sm">
    <p className="break-words text-destructive">{explain(problem, locale)}</p>
    {problem.detail && <details className="text-xs text-muted-foreground">
      <summary className="cursor-pointer">{problem.key}</summary>
      <p className="mt-1 break-all whitespace-pre-wrap select-text">{problem.detail}</p>
    </details>}
    {children && <div className="flex flex-wrap gap-2">{children}</div>}
  </div>;
}

export function Bar({ part }: { part: number | null }) {
  return <div role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={part === null ? undefined : Math.floor(part * 100)}
    className="h-1.5 overflow-hidden rounded-full bg-muted">
    <div className={`h-full rounded-full bg-primary ${part === null ? 'w-1/4 motion-safe:animate-pulse' : 'transition-[width] duration-300'}`}
      style={part === null ? undefined : { width: `${part * 100}%` }} />
  </div>;
}

export function Empty({ title, note }: { title: string; note: string }) {
  return <div className="rounded-lg border border-dashed border-border px-6 py-10 text-center">
    <p className="font-medium">{title}</p>
    <p className="mt-1 text-sm text-muted-foreground">{note}</p>
  </div>;
}

export interface Shared { locale: Locale; t: T }
