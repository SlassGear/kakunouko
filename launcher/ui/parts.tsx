import { createContext, useContext, type ReactNode } from 'react';
import type { Problem } from '@slassgear/libkakunouko-react';
import emblem from '../branding/emblem.svg';
import { machineOf } from './art';
import type { Locale } from './host';
import { unitOf } from './names';
import { UnitLogo } from 'slassgear-vi/sg-01';
import { explain, type T } from './text';

export interface Shared { locale: Locale; t: T }

/** Whether the third look is on. */
export const Hangar = createContext(false);
export const useHangar = () => useContext(Hangar);

/** Sets the signal colour of a tool for everything inside. */
export const colourOf = (app: string) => ({ '--unit': unitOf(app)?.c ?? '#94a3b8' }) as Record<string, string>;

export function Logo({ app, size }: { app: string; size: number }) {
  const unit = unitOf(app);
  return unit ? <UnitLogo id={unit.id} size={size} still /> : <img src={emblem} width={size} height={size} alt="" className="shrink-0" />;
}

/** The machine of a tool, or the emblem for a tool that is not in our list. */
export function Machine({ app, className = '' }: { app: string; className?: string }) {
  return <img src={machineOf(app) ?? emblem} alt="" draggable={false} className={`pointer-events-none object-contain ${className}`} />;
}

export const Code = ({ app }: { app: string }) => { const unit = unitOf(app); return unit && <span className="shrink-0 font-mono text-xs text-muted-foreground">SG-{unit.id}</span>; };

export function Section({ title, note, children }: { title: string; note?: ReactNode; children: ReactNode }) {
  return <section aria-label={title} className="pb-7">
    <h2 className="text-sm font-semibold">{title}</h2>
    {note && <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{note}</p>}
    <div className="mt-2.5 space-y-4 rounded-xl border border-border bg-card p-4 text-sm">{children}</div>
  </section>;
}

export function Trouble({ problem, locale, children }: { problem: Problem; locale: Locale; children?: ReactNode }) {
  return <div role="alert" className="space-y-2 rounded-lg bg-destructive/10 px-3 py-2.5 text-sm">
    <p className="break-words text-destructive">{explain(problem, locale)}</p>
    {problem.detail && <details className="text-xs text-muted-foreground">
      <summary className="cursor-pointer">{locale === 'zh-CN' ? '详细信息' : 'Details'}</summary>
      <p className="mt-1 break-all whitespace-pre-wrap select-text">{problem.detail} ({problem.key})</p>
    </details>}
    {children && <div className="flex flex-wrap gap-2">{children}</div>}
  </div>;
}
