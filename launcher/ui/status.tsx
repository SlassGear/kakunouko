import type { Shared } from './parts';
import type { View } from './state';
import type { Locale, Tool } from './host';
import type { T } from './text';

/** What to say about a tool, the most important first. `short` is for the tiles. */
export function saysOf({ condition, missing, update }: View, t: T): { text: string; short: string; tone: string }[] {
  const news = update ? [{ text: t('updateTo', { version: update }), short: t('canUpdate'), tone: 'bg-news' }] : [];
  switch (condition) {
    case 'away': return [{ text: t('disconnected'), short: t('noDisk'), tone: 'bg-destructive' }, ...news];
    case 'damaged': return [{ text: t('someDamaged'), short: t('damaged'), tone: 'bg-destructive' }, ...news];
    case 'offline': return [{ text: t('someOffline'), short: t('noDisk'), tone: 'bg-destructive' }, ...news];
    case 'missing': return [...news, { text: t('someMissing', { n: missing }), short: t('someMissing', { n: missing }), tone: 'bg-signal' }];
    case 'ready': return [...news, { text: t('allReady'), short: t('ready'), tone: 'bg-good' }];
    default: return news;
  }
}

export function Status({ view, t, className = '' }: { view: View; t: Shared['t']; className?: string }) {
  return <span className={`text-xs ${className}`}>
    {saysOf(view, t).map(({ text, tone }) => <span key={text} className="flex items-start gap-1.5">
      <span aria-hidden className={`mt-[0.4rem] size-1.5 shrink-0 rounded-full ${tone}`} /><span className={tone === 'bg-destructive' ? 'text-destructive' : 'text-muted-foreground'}>{text}</span>
    </span>)}
  </span>;
}

export function lastOpened({ opened }: Tool, locale: Locale, t: T): string {
  if (!opened) return '';
  const time = new Date(opened), day = (d: Date) => d.toDateString();
  const when = day(time) === day(new Date()) ? t('today', { time: time.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' }) })
    : time.toLocaleDateString(locale, { month: 'long', day: 'numeric' });
  return t('lastOpened', { when });
}

/** The one that was opened last, or the first. */
export const latestOf = (views: View[]): View | undefined => views.toSorted((a, b) => (b.tool.opened ?? '').localeCompare(a.tool.opened ?? ''))[0];
