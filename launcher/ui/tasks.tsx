import { bytes } from '@slassgear/libkakunouko-react';
import { ask, featureTitle, host, type Task } from './host';
import { ListChecks } from 'lucide-react';
import { isWide } from './art';
import { Button } from './components/button';
import { Progress } from './components/progress';
import { colourOf, Logo, Machine, Trouble, useHangar, type Shared } from './parts';
import { isKey, type Key, type T } from './text';
import { nameOf } from './names';

export const isActive = (task: Task) => task.state === 'queued' || task.state === 'running';

const partOf = ({ progress: p }: Task) => (p && p.bytes_total > 0 ? Math.min(100, p.bytes_done / p.bytes_total * 100) : null);

function now(task: Task, t: T): string {
  if (task.stopping && isActive(task)) return t('stopping');
  const p = task.progress;
  if (task.state !== 'running' || !p) return t(task.state);
  if (p.stage === 'closing') return t(p.reason === 'tool-open' ? 'stage.closing.running' : 'stage.closing.task');
  return t(`stage.${p.stage}` as Key);
}

const what = (task: Task, { locale, t }: Shared) => {
  const key = `task.${task.name}`;
  return [isKey(key) ? t(key) : task.name, task.feature && featureTitle(task.app, task.feature, locale)].filter(Boolean).join(' · ');
};

function facts({ progress: p }: Task): string {
  if (!p) return '';
  return [
    p.component,
    p.percent !== undefined ? `${p.percent}%` : p.bytes_total > 0 && `${bytes(p.bytes_done)} / ${bytes(p.bytes_total)}`,
    p.rate > 0 && `${bytes(p.rate)}/s`,
  ].filter(Boolean).join(' · ');
}

/** Whose task it is: the launcher's own are its updates, and work on what all tools share. */
const ownerOf = (task: Task, own: string, t: T) => (task.app !== own ? nameOf(task.app) : t(['update', 'install-update'].includes(task.name) ? 'name' : 'shared'));

export function TaskList({ tasks, own, ...x }: Shared & { tasks: Task[]; own: string }) {
  const { t, locale } = x;
  const hangar = useHangar();
  if (!tasks.length) {
    return <div className="py-24 text-center">
      <span className="mx-auto mb-4 grid size-11 place-items-center rounded-xl bg-secondary text-muted-foreground"><ListChecks className="size-5" aria-hidden /></span>
      <p className="font-medium">{t('noTasks')}</p>
      <p className="mt-1 text-sm text-muted-foreground">{t('noTasksNote')}</p>
    </div>;
  }
  // The one that runs first, then those that wait in their order, then what is over.
  const order = [...tasks.filter(isActive).reverse(), ...tasks.filter(task => !isActive(task))];
  return <>
    <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card" aria-label={t('tasks')}>
      {order.map(task => {
        const scene = hangar && task.state === 'running' && task.app !== own;
        return <li key={task.id} style={colourOf(task.app)} className={`relative flex items-start gap-3.5 px-4 py-3.5 ${scene ? 'min-h-36 items-center overflow-hidden bg-[linear-gradient(100deg,transparent_40%,color-mix(in_srgb,var(--unit)_38%,transparent))] pr-60 max-[900px]:pr-48' : ''}`}>
          {scene ? <Machine app={task.app} className={`absolute ${isWide(task.app) ? 'top-1/2 right-5 w-48 -translate-y-1/2 max-[900px]:w-38' : 'top-2.5 right-12 h-48 max-[900px]:right-8'}`} /> : <Logo app={task.app} size={36} />}
          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex items-center gap-4">
              <div className="min-w-0 flex-1">
                <p className={`truncate font-medium ${scene ? 'text-lg' : ''}`}>{what(task, x)}</p>
                <p className="text-xs text-muted-foreground">
                  {ownerOf(task, own, t)}{' · '}
                  <span className={task.state === 'failed' ? 'text-destructive' : ''}>{now(task, t)}</span>
                </p>
              </div>
              {isActive(task) && !task.fixed && <Button disabled={task.stopping} onClick={() => ask(host.cancelTask(task.id))}>{t('cancel')}</Button>}
            </div>
            {task.state === 'running' && <>
              <Progress value={partOf(task)} aria-label={what(task, x)} />
              <p className="truncate text-xs text-muted-foreground tabular-nums">{facts(task)}&nbsp;</p>
            </>}
            {task.state === 'failed' && task.problem && <Trouble problem={task.problem} locale={locale} />}
          </div>
        </li>;
      })}
    </ul>
    {tasks.some(task => !isActive(task)) && <Button variant="ghost" onClick={() => ask(host.clearTasks())}>{t('clear')}</Button>}
  </>;
}

/** Below every other page, so that the user sees what goes on. */
export function TaskStrip({ tasks, onOpen, own, ...x }: Shared & { tasks: Task[]; own: string; onOpen(): void }) {
  const active = tasks.filter(isActive);
  const task = active.findLast(row => row.state === 'running') ?? active.at(-1);
  if (!task) return null;
  return <button type="button" onClick={onOpen} data-testid="task-strip" style={colourOf(task.app)}
    className="flex w-full shrink-0 cursor-pointer items-center gap-4 border-t border-border bg-card px-6 py-2.5 text-left text-xs outline-none hover:bg-accent focus-visible:bg-accent">
    <span className="min-w-0 truncate"><span className="font-medium">{`${ownerOf(task, own, x.t)} · `}{what(task, x)}</span>
      <span className="text-muted-foreground"> · {now(task, x.t)}</span></span>
    <span className="w-40 shrink-0"><Progress value={partOf(task)} aria-label={what(task, x)} /></span>
    <span className="ml-auto shrink-0 text-muted-foreground tabular-nums">{active.length > 1 && `${x.t('tasks')} ${active.length}`}</span>
  </button>;
}
