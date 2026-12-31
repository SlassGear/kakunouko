import { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ArrowLeft } from 'lucide-react';
import { EnvironmentPage, UpdateNotice, type Problem } from '@slassgear/libkakunouko-react';
import { Button } from './components/button';
import { focusQuietly, TooltipProvider } from './components/tooltip';
import { Backdrop, HangarHome, Rail } from './hangar';
import { ask, entries, host, OWN_PAGE, pageOf, sharedEnvironment, type Info, type Settings, type Task, type Tool } from './host';
import { InstallPage } from './install';
import { nameOf } from './names';
import { Hangar, Trouble } from './parts';
import { SearchDialog } from './search';
import { SettingsDialog } from './settings';
import { useOpener, useUsage, useViews } from './state';
import { latestOf } from './status';
import { isActive, TaskList, TaskStrip } from './tasks';
import { translator } from './text';
import { ToolPage, useRefusals } from './tools';
import { UninstallDialog, UninstalledNotice, useUninstaller } from './uninstall';
import { UsageSummary } from './usage';
import { Sidebar, Workbench } from './workbench';
import './styles.css';

export type Page = 'tools' | 'shared' | 'tasks';

/** The window's own colours follow the main process, also when the system changes. */
function useLook(hangar: boolean) {
  useEffect(() => {
    const query = matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      document.documentElement.classList.toggle('dark', hangar || query.matches);
      document.documentElement.classList.toggle('slassgear', hangar);
    };
    apply();
    query.addEventListener('change', apply);
    return () => query.removeEventListener('change', apply);
  }, [hangar]);
}

const none: Tool[] = [];

function App({ start }: { start: Info }) {
  const [info, setInfo] = useState(start);
  const [tools, setTools] = useState<Tool[] | null>(null);
  const [installable, setInstallable] = useState<string[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [page, setPage] = useState<Page>('tools');
  const [managed, setManaged] = useState<string | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [dialog, setDialog] = useState<'settings' | 'search' | null>(null);
  const { locale } = info, hangar = info.settings.theme === 'slassgear';
  const t = useMemo(() => translator(locale), [locale]);
  useLook(hangar);
  useEffect(() => { document.documentElement.lang = locale; document.title = t('name'); }, [locale, t]);
  useEffect(() => {
    const read = () => { Promise.all([ask(host.tools()), ask(host.installable())]).then(([all, others]) => { setTools(all); setInstallable(others); }, () => {}); }; // Together, or a tool that was just installed would be neither for a moment.
    read();
    ask(host.tasks()).then(setTasks, () => {});
    const stops = [host.onTools(read), host.onTasks(setTasks)];
    return () => stops.forEach(stop => stop());
  }, []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'k' || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
      event.preventDefault();
      if (document.querySelector('[data-uninstall]')) return; // One question at a time.
      setDialog(open => (open === 'settings' ? open : open === 'search' ? null : 'search'));
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, []);
  const [unsaved, setUnsaved] = useState<Problem | null>(null);
  const main = useRef<HTMLElement>(null), was = useRef(hangar);
  useEffect(() => { main.current?.scrollTo(0, 0); }, [page, managed]);
  // The buttons of the other layout are gone, and the focus with them.
  useEffect(() => { if (was.current !== hangar && document.activeElement === document.body) focusQuietly(document.querySelector('aside [aria-current]')); was.current = hangar; }, [hangar]);
  // The button that led to a tool's page is gone there, and so is the one that led back.
  const last = useRef<string | null>(null);
  useEffect(() => {
    if (document.activeElement === document.body) document.querySelector<HTMLElement>(managed ? '[data-back]' : `[data-manage="${CSS.escape(last.current ?? '')}"]`)?.focus();
    last.current = managed;
  }, [managed]);

  const tool = managed ? tools?.find(row => row.app === managed) : undefined;
  const fresh = managed && !tool && installable.includes(managed) ? managed : undefined, inside = tool?.app ?? fresh;
  // A tool was just installed: its page takes the place of the one that installed it.
  const wasFresh = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (wasFresh.current && wasFresh.current === tool?.app && document.activeElement === document.body) document.querySelector<HTMLElement>('[data-open]')?.focus();
    wasFresh.current = fresh;
  }, [fresh, tool?.app]);
  const setups = tasks.filter(task => isActive(task) && task.name === 'setup').map(task => task.app);
  const home = page === 'tools' && !inside;
  const over = tasks.filter(task => !isActive(task)).map(task => task.id).join(), active = tasks.filter(isActive).length;
  const views = useViews(tools ?? none, `${home} ${over}`);
  const usage = useUsage(info.own, over);
  const own = useRefusals(info.own, pageOf(OWN_PAGE, locale));
  const opener = useOpener(), trouble = opener.problem ?? (dialog === 'settings' ? null : unsaved);
  const apps = Object.fromEntries([...entries.map(e => e.app), ...(tools ?? []).map(row => row.app)].map(app => [app, nameOf(app)]));

  const x = { locale, t };
  // Whoever closed the dialog and went on is not called back.
  const uninstaller = useUninstaller(usage, (app, waited) => { if (waited || managed === app) go('tools'); });
  // It may open by itself, when something went wrong.
  const wasAsked = useRef(false);
  useEffect(() => { if (uninstaller.asked) setDialog(null); else if (wasAsked.current) settle(); wasAsked.current = uninstaller.asked !== null; }, [uninstaller.asked]);
  // The word about what stays is not true any more.
  const cleaning = tasks.some(task => isActive(task) && task.name === 'clean');
  useEffect(() => { if (cleaning) uninstaller.dismiss(); }, [cleaning]);
  const go = (next: Page) => { uninstaller.dismiss(); setManaged(null); setPage(next); };
  const manage = (app: string) => { uninstaller.dismiss(); setPage('tools'); setManaged(app); setChosen(app); };
  /** What had the keyboard is gone, and the page may be another one. */
  const settle = () => setTimeout(() => { if (document.activeElement === document.body) focusQuietly(document.querySelector('aside [aria-current]')); });
  const change = (part: Partial<Settings>) => { setUnsaved(null); ask(host.settings(part)).then(saved => setInfo(now => ({ ...now, ...saved })), setUnsaved); };
  const shown = chosen && (entries.some(e => e.app === chosen) || views.some(v => v.tool.app === chosen)) ? chosen : latestOf(views)?.tool.app ?? entries[0]!.app;
  const navigation = { page, managed: inside ? managed : null, views, active, usage, go, manage, search: () => setDialog('search'), settings: () => setDialog('settings'), ...x };
  const stage = hangar && home; // Fills the window instead of scrolling.

  return <Hangar value={hangar}><TooltipProvider delayDuration={300}>
    <div className="relative flex h-full overflow-hidden">
      {hangar && <Backdrop app={stage ? shown : null} />}
      {hangar ? <Rail {...navigation} /> : <Sidebar {...navigation} />}
      <div key="page" className={`relative z-10 flex min-w-0 flex-1 flex-col ${hangar ? '' : 'mt-2 overflow-hidden rounded-tl-xl border-t border-l border-border bg-card'}`}>
        <header className={`drag bar flex shrink-0 items-center gap-1.5 px-6 text-sm font-medium ${hangar ? 'h-12' : 'h-11.5 border-b border-border'}`}>
          {inside && <Button variant="ghost" size="icon" className="-ml-2" data-back onClick={() => setManaged(null)} aria-label={t('back')} title={t('back')}><ArrowLeft aria-hidden /></Button>}
          {!stage && <span className="truncate">{inside ? nameOf(inside) : t(page)}</span>}
        </header>
        {trouble && <div className={`w-full shrink-0 ${stage ? 'absolute top-12 z-20 px-10 max-[900px]:px-6' : 'mx-auto max-w-4xl px-7 pt-4 max-[900px]:px-5'}`}>
          <div className={`max-h-60 overflow-auto rounded-lg ${stage ? 'border border-border bg-popover shadow-2xl' : 'bg-card'}`}><Trouble problem={trouble} locale={locale}><Button onClick={() => { opener.dismiss(); setUnsaved(null); }}>{t('dismiss')}</Button></Trouble></div>
        </div>}
        <main ref={main} className="min-h-0 flex-1 overflow-auto">
          <div className={stage ? 'flex min-h-full flex-col' : 'mx-auto max-w-4xl px-7 pt-6 pb-8 max-[900px]:px-5'}>
            {uninstaller.done && <div className={stage ? 'shrink-0 px-10 max-[900px]:px-6' : 'contents'}><UninstalledNotice uninstaller={uninstaller} onUsage={() => { go('shared'); settle(); }} onDismiss={settle} t={t} /></div>}
            <div className={`space-y-3 empty:hidden ${stage ? 'shrink-0 px-10 pb-2 max-[900px]:px-6' : 'mb-6'}`}>
              <UpdateNotice updates={own.updates} locale={locale} name={t('name')} />
              {own.refused && <Trouble problem={own.refused} locale={locale}><Button onClick={() => ask(host.reveal(info.own))}>{t('reveal')}</Button></Trouble>}
            </div>
            {page === 'tools' && tools && (tool ? <ToolPage key={tool.app} tool={tool} apps={apps} opener={opener} uninstall={() => uninstaller.ask(tool.app)} {...x} />
              : fresh ? <InstallPage key={fresh} app={fresh} windows={info.platform === 'win32'} {...x} />
              : hangar ? <div className="flex min-h-[26rem] flex-1 shrink-0 flex-col"><HangarHome views={views} installable={installable} setups={setups} chosen={shown} onChoose={setChosen} opener={opener} manage={manage} {...x} /></div>
                : <Workbench views={views} installable={installable} setups={setups} opener={opener} manage={manage} {...x} />)}
            {page === 'shared' && <>
              <p className="mb-5 text-sm text-muted-foreground">{t('sharedNote')}</p>
              <UsageSummary usage={usage} t={t} />
              <EnvironmentPage env={sharedEnvironment(info.own)} locale={locale} apps={apps} sections={['locations', 'usage', 'sources']} layout="cards" />
            </>}
            {page === 'tasks' && <div className="space-y-4"><TaskList tasks={tasks} own={info.own} {...x} /></div>}
          </div>
        </main>
        {page !== 'tasks' && <TaskStrip tasks={tasks} own={info.own} onOpen={() => go('tasks')} {...x} />}
      </div>
    </div>
    {dialog === 'settings' && <SettingsDialog info={info} problem={unsaved} t={t} onChange={change} onClose={() => setDialog(null)} />}
    {dialog === 'search' && <SearchDialog views={views} installable={installable} opener={opener} go={go} manage={manage} uninstall={uninstaller.ask} settings={() => setDialog('settings')} setTheme={theme => change({ theme })} onClose={() => setDialog(null)} {...x} />}
    {uninstaller.asked && <UninstallDialog key={uninstaller.asked} app={uninstaller.asked} uninstaller={uninstaller} tasks={tasks} here={tools?.some(row => row.app === uninstaller.asked) !== false} windows={info.platform === 'win32'}
      onTasks={() => { uninstaller.close(); go('tasks'); settle(); }} onMove={() => { uninstaller.close(); go('shared'); settle(); }} {...x} />}
  </TooltipProvider></Hangar>;
}

ask(host.info()).then(info => createRoot(document.getElementById('root')!).render(<App start={info} />));
