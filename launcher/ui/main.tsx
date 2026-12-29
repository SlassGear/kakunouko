import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { Settings as Gear } from 'lucide-react';
import { EnvironmentPage, UpdateNotice } from '@slassgear/libkakunouko-react';
import emblem from '../branding/emblem.svg';
import { ask, entries, host, sharedEnvironment, updatesOf, type Info, type Settings, type Task, type Tool } from './host';
import { nameOf } from './names';
import { Button } from './parts';
import { isActive, TaskList, TaskStrip } from './tasks';
import { translator, type T } from './text';
import { ToolPage, ToolsPage, UpdatePart } from './tools';
import './styles.css';

type Page = 'tools' | 'shared' | 'tasks';

function useDark() {
  useEffect(() => {
    const query = matchMedia('(prefers-color-scheme: dark)');
    const apply = () => document.documentElement.classList.toggle('dark', query.matches);
    apply();
    query.addEventListener('change', apply);
    return () => query.removeEventListener('change', apply);
  }, []);
}

function Select<V extends string>({ label, value, options, onChange }: { label: string; value: V; options: [V, string][]; onChange(value: V): void }) {
  return <label className="flex items-center justify-between gap-4 text-sm">{label}
    <select value={value} onChange={event => onChange(event.target.value as V)}
      className="h-8 min-w-40 rounded-lg border border-input bg-background px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50">
      {options.map(([id, text]) => <option key={id} value={id}>{text}</option>)}
    </select>
  </label>;
}

function SettingsDialog({ info, t, onChange, onClose }: { info: Info; t: T; onChange(change: Partial<Settings>): void; onClose(): void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return <dialog ref={ref} aria-label={t('settings')} onClose={onClose} onClick={event => { if (event.target === ref.current) ref.current.close(); }}
    className="m-auto max-h-[85vh] w-[min(34rem,calc(100vw-3rem))] overflow-auto rounded-lg border border-border bg-background p-0 text-foreground">
    <div className="p-6">
      <div className="mb-5 flex items-center justify-between"><h1 className="font-medium">{t('settings')}</h1>
        <Button kind="quiet" onClick={() => ref.current?.close()}>{t('close')}</Button></div>
      <div className="space-y-4 pb-6">
        <Select label={t('theme')} value={info.settings.theme} onChange={theme => onChange({ theme })}
          options={[['system', t('theme.system')], ['light', t('theme.light')], ['dark', t('theme.dark')]]} />
        <Select label={t('language')} value={info.locale} onChange={locale => onChange({ locale })} options={[['zh-CN', '简体中文'], ['en', 'English']]} />
      </div>
      <UpdatePart app={info.own} version={info.version} page="" note={t('noOwnUpdates')} locale={info.locale} t={t} />
      <p className="border-t border-border pt-4 text-xs leading-relaxed text-muted-foreground">{t('aboutNote')}</p>
    </div>
  </dialog>;
}

function App({ start }: { start: Info }) {
  const [info, setInfo] = useState(start);
  const [tools, setTools] = useState<Tool[] | null>(null);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [page, setPage] = useState<Page>('tools');
  const [managed, setManaged] = useState<string | null>(null);
  const [settings, setSettings] = useState(false);
  const { locale } = info;
  const t = useMemo(() => translator(locale), [locale]);
  useDark();
  useEffect(() => { document.documentElement.lang = locale; document.title = t('name'); }, [locale, t]);
  useEffect(() => {
    const read = () => { ask(host.tools()).then(setTools, () => {}); };
    read();
    ask(host.tasks()).then(setTasks, () => {});
    const stops = [host.onTools(read), host.onTasks(setTasks)];
    return () => stops.forEach(stop => stop());
  }, []);
  const main = useRef<HTMLElement>(null);
  useEffect(() => { main.current?.scrollTo(0, 0); }, [page, managed]);

  const apps = Object.fromEntries([...entries.map(e => e.app), ...(tools ?? []).map(tool => tool.app)].map(app => [app, nameOf(app)]));
  const tool = managed ? tools?.find(row => row.app === managed) : undefined;
  const active = tasks.filter(isActive).length;
  const x = { locale, t };
  const go = (next: Page) => { setManaged(null); setPage(next); };
  const tab = (id: Page, label: string, extra?: ReactNode) => <button type="button" onClick={() => go(id)} aria-current={page === id ? 'page' : undefined}
    className="relative flex h-14 cursor-pointer items-center gap-1.5 px-3 text-sm text-muted-foreground outline-none after:absolute after:inset-x-3 after:bottom-0 after:h-0.5 hover:text-foreground focus-visible:text-foreground focus-visible:after:bg-ring aria-[current]:font-medium aria-[current]:text-foreground aria-[current]:after:bg-primary">
    {label}{extra}</button>;

  return <div className="flex h-full flex-col">
    <header className="flex h-14 shrink-0 items-center gap-6 border-b border-border bg-card px-6">
      <div className="flex items-center gap-2.5"><img src={emblem} width={28} height={28} alt="" /><span className="font-medium">{t('name')}</span></div>
      <nav className="flex">
        {tab('tools', t('tools'))}
        {tab('shared', t('shared'))}
        {tab('tasks', t('tasks'), active > 0 && <span className="rounded-full bg-primary px-1.5 text-xs leading-5 text-primary-foreground tabular-nums">{active}</span>)}
      </nav>
      <Button kind="quiet" className="ml-auto" onClick={() => setSettings(true)}><Gear className="size-4" aria-hidden />{t('settings')}</Button>
    </header>
    <main ref={main} className="min-h-0 flex-1 overflow-auto">
      <div className="mx-auto max-w-4xl px-6 py-6">
        <div className="mb-6 empty:hidden"><UpdateNotice updates={updatesOf(info.own, '')} locale={locale} /></div>
        {page === 'tools' && tools && (tool ? <ToolPage key={tool.app} tool={tool} apps={apps} onBack={() => setManaged(null)} {...x} />
          : <ToolsPage tools={tools} onManage={setManaged} {...x} />)}
        {page === 'shared' && <>
          <p className="mb-6 text-sm text-muted-foreground">{t('sharedNote')}</p>
          <EnvironmentPage env={sharedEnvironment(info.own)} locale={locale} apps={apps} sections={['locations', 'usage', 'sources']} />
        </>}
        {page === 'tasks' && <div className="space-y-4"><TaskList tasks={tasks} own={info.own} {...x} /></div>}
      </div>
    </main>
    {page !== 'tasks' && <TaskStrip tasks={tasks} own={info.own} onOpen={() => go('tasks')} {...x} />}
    {settings && <SettingsDialog info={info} t={t} onClose={() => setSettings(false)}
      onChange={change => { ask(host.settings(change)).then(saved => setInfo({ ...info, ...saved })); }} />}
  </div>;
}

ask(host.info()).then(info => createRoot(document.getElementById('root')!).render(<App start={info} />));
