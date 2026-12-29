import { bytes } from '@slassgear/libkakunouko-react';
import { ask, featureTitle, host, type Task } from './host';
import { Bar, Button, Empty, Trouble, type Shared } from './parts';
import { isKey, type Key, type T } from './text';
import { nameOf } from './names';

export const isActive = (task: Task) => task.state === 'queued' || task.state === 'running';

const partOf = ({ progress: p }: Task) => (p && p.bytes_total > 0 ? Math.min(1, p.bytes_done / p.bytes_total) : null);

function now(task: Task, t: T): string {
  if (task.stopping && isActive(task)) return t('stopping');
  const p = task.progress;
  if (task.state !== 'running' || !p) return t(task.state);
  if (p.stage === 'closing') return t(p.reason === 'running' ? 'stage.closing.running' : 'stage.closing.task');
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

export function TaskList({ tasks, own, ...x }: Shared & { tasks: Task[]; own: string }) {
  const { t, locale } = x;
  if (!tasks.length) return <Empty title={t('noTasks')} note={t('noTasksNote')} />;
  // The one that runs first, then those that wait in their order, then what is over.
  const order = [...tasks.filter(isActive).reverse(), ...tasks.filter(task => !isActive(task))];
  return <>
    <ul className="divide-y divide-border rounded-lg border border-border bg-card" aria-label={t('tasks')}>
      {order.map(task => <li key={task.id} className="space-y-2 px-4 py-3">
        <div className="flex items-center gap-4">
          <div className="min-w-0 flex-1">
            <p className="truncate font-medium">{what(task, x)}</p>
            <p className="text-xs text-muted-foreground">
              {task.app === own ? t('shared') : nameOf(task.app)}{' · '}
              <span className={task.state === 'failed' ? 'text-destructive' : ''}>{now(task, t)}</span>
            </p>
          </div>
          {isActive(task) && <Button disabled={task.stopping} onClick={() => ask(host.cancelTask(task.id))}>{t('cancel')}</Button>}
        </div>
        {task.state === 'running' && <>
          <Bar part={partOf(task)} />
          <p className="truncate text-xs text-muted-foreground tabular-nums">{facts(task)}&nbsp;</p>
        </>}
        {task.state === 'failed' && task.problem && <Trouble problem={task.problem} locale={locale} />}
      </li>)}
    </ul>
    {tasks.some(task => !isActive(task)) && <Button kind="quiet" onClick={() => ask(host.clearTasks())}>{t('clear')}</Button>}
  </>;
}

/** Below every other page, so that the user sees what goes on. */
export function TaskStrip({ tasks, onOpen, own, ...x }: Shared & { tasks: Task[]; own: string; onOpen(): void }) {
  const active = tasks.filter(isActive);
  const task = active.findLast(row => row.state === 'running') ?? active.at(-1);
  if (!task) return null;
  return <button type="button" onClick={onOpen} data-testid="task-strip"
    className="flex w-full shrink-0 cursor-pointer items-center gap-4 border-t border-border bg-card px-6 py-2.5 text-left text-xs outline-none hover:bg-muted focus-visible:bg-muted">
    <span className="min-w-0 truncate"><span className="font-medium">{task.app === own ? '' : `${nameOf(task.app)} · `}{what(task, x)}</span>
      <span className="text-muted-foreground"> · {now(task, x.t)}</span></span>
    <span className="w-40 shrink-0"><Bar part={partOf(task)} /></span>
    <span className="ml-auto shrink-0 text-muted-foreground tabular-nums">{active.length > 1 && `${x.t('tasks')} ${active.length}`}</span>
  </button>;
}
