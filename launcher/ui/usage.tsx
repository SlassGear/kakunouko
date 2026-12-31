import { bytes, type Usage } from '@slassgear/libkakunouko-react';
import { nameOf, unitOf } from './names';
import type { T } from './text';

interface Part { id: string; name: string; colour: string; size: number }

/** Who the space belongs to, largest first; what can be deleted comes last. */
function partsOf(usage: Usage[], t: T): Part[] {
  const parts = new Map<string, Part>();
  for (const { apps, removable, size } of usage) {
    const id = apps.length > 1 ? 'several' : apps[0] ?? (removable ? 'unused' : 'own');
    const known: Record<string, [string, string]> = { several: [t('severalTools'), '#94a3b8'], unused: [t('notNeeded'), '#f59e0b'], own: [t('yours'), '#64748b'] };
    const [name, colour] = known[id] ?? [nameOf(id), unitOf(id)?.c ?? '#71717a'];
    const part = parts.get(id) ?? { id, name, colour, size: 0 };
    part.size += size;
    parts.set(id, part);
  }
  return [...parts.values()].filter(part => part.size > 0).sort((a, b) => Number(a.id === 'unused') - Number(b.id === 'unused') || b.size - a.size);
}

const sum = (parts: Part[]) => parts.reduce((all, part) => all + part.size, 0);

function UsageBar({ parts, className }: { parts: Part[]; className: string }) {
  return <span aria-hidden className={`flex gap-0.5 overflow-hidden rounded-full bg-secondary ${className}`}>
    {parts.map(part => <span key={part.id} className="block min-w-1" style={{ background: part.colour, flex: `${part.size} 1 0` }} />)}
  </span>;
}

/** For the side bar. */
export function UsageMeter({ usage, t, onOpen }: { usage: Usage[] | null; t: T; onOpen(): void }) {
  const parts = usage && partsOf(usage, t);
  if (!parts?.length) return null;
  return <button type="button" onClick={onOpen} data-testid="usage-meter" className="block w-full cursor-pointer rounded-lg px-2.5 py-2 text-left outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50 max-[900px]:hidden">
    <span className="mb-1.5 block text-xs text-muted-foreground">{t('taken', { size: bytes(sum(parts)) })}</span>
    <UsageBar parts={parts} className="h-1.5" />
  </button>;
}

/** On top of the page of shared content. */
export function UsageSummary({ usage, t }: { usage: Usage[] | null; t: T }) {
  const parts = usage && partsOf(usage, t);
  if (!parts?.length) return null;
  const unused = parts.find(part => part.id === 'unused');
  return <div className="mb-7 rounded-xl border border-border bg-card p-5">
    <p className="mb-3 flex flex-wrap items-baseline gap-x-3"><span className="text-3xl font-semibold tracking-tight">{bytes(sum(parts))}</span>
      {unused && <span className="text-sm text-muted-foreground">{t('canClean', { size: bytes(unused.size) })}</span>}</p>
    <UsageBar parts={parts} className="h-2.5" />
    <ul className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-xs">
      {parts.map(part => <li key={part.id} className="flex items-center gap-1.5"><span aria-hidden className="size-2 rounded-sm" style={{ background: part.colour }} />
        {part.name}<span className="text-muted-foreground tabular-nums">{bytes(part.size)}</span></li>)}
    </ul>
  </div>;
}
