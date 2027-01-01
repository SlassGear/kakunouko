// Uninstalling a tool: the part at the end of its page, the dialog that says what goes and what stays, and the word afterwards.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { bytes, type Problem, type Usage } from '@slassgear/libkakunouko-react';
import { Button } from './components/button';
import { Dialog, DialogContent, DialogTitle } from './components/dialog';
import { ask, host, type Removal, type Task, type Tool } from './host';
import { nameOf } from './names';
import { Section, Trouble, type Shared } from './parts';
import { isActive } from './tasks';

/** Tasks of any tool that have to be over first. */
const SHARING = ['repair', 'clean', 'locations.set', 'locations.move'];

/** What only this tool needs. It stays, and can be deleted afterwards. */
const ownSize = (app: string, usage: Usage[] | null) => (usage ?? []).filter(row => row.apps.length === 1 && row.apps[0] === app).reduce((all, row) => all + row.size, 0);

export interface Uninstaller {
  /** Whose dialog is open. */
  asked: string | null; working: string | null; way: Removal['way'] | null; size: number; problem: Problem | null; done: { app: string; size: number; left: string } | null;
  ask(app: string): void; close(): void; /** Files that were left are told until the user has seen it: `all`. */ dismiss(all?: boolean): void; run(agreed: Removal): void;
}

/** `finished` runs when a tool is gone, and hears whether the dialog was still open. The work goes on when the dialog is closed, and opens it again when it fails. */
export function useUninstaller(usage: Usage[] | null, finished: (app: string, waited: boolean) => void): Uninstaller {
  const [asked, setAsked] = useState<string | null>(null), [working, setWorking] = useState<string | null>(null), [way, setWay] = useState<Removal['way'] | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null), [done, setDone] = useState<Uninstaller['done']>(null);
  const size = useRef(0), end = useRef(finished), open = useRef(false);
  end.current = finished;
  open.current = asked !== null;
  if (asked && !working) size.current = ownSize(asked, usage);
  async function run(app: string, agreed: Removal) {
    setProblem(null);
    setWay(agreed.way);
    setWorking(app);
    const kept = size.current;
    try {
      const gone = await ask(host.uninstall(app, agreed));
      if (gone) { end.current(app, open.current); setDone({ app, size: kept, left: gone.left }); }
      setAsked(null);
    } catch (error) {
      setProblem(error as Problem);
      setAsked(app);
    }
    setWorking(null);
  }
  return {
    asked, working, way, size: size.current, problem, done,
    ask: app => { if (!working) { setProblem(null); setDone(null); } setAsked(working ?? app); },
    close: () => setAsked(null), dismiss: all => setDone(now => (now?.left && !all ? now : null)), run: agreed => { if (asked && !working) void run(asked, agreed); },
  };
}

export function UninstallPart({ tool, onAsk, t }: Shared & { tool: Tool; onAsk(): void }) {
  return <Section title={t('uninstall')}>
    <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
      <p className="min-w-60 flex-1 text-muted-foreground">{t(tool.connected ? 'uninstallNote' : 'uninstallAway')}</p>
      <Button disabled={!tool.connected} onClick={onAsk}>{t('uninstallAsk')}</Button>
    </div>
  </Section>;
}

const Row = ({ name, children }: { name: string; children: ReactNode }) => <div className="grid grid-cols-[5.5rem_1fr] gap-3"><dt className="text-muted-foreground">{name}</dt><dd className="min-w-0 space-y-1">{children}</dd></div>;
const Path = ({ children }: { children: string }) => <p className="font-mono text-xs break-all select-text">{children}</p>;

export function UninstallDialog({ app, uninstaller, tasks, here, windows, onTasks, onMove, ...x }: Shared & {
  app: string; uninstaller: Uninstaller; tasks: Task[]; here: boolean; windows: boolean; onTasks(): void; onMove(): void;
}) {
  const { t, locale } = x, { working, size, problem, close } = uninstaller, name = nameOf(app);
  const [look, setLook] = useState<Removal | null>(null), [failed, setFailed] = useState<Problem | null>(null), [turn, setTurn] = useState(0);
  const cancel = useRef<HTMLButtonElement>(null);
  const busy = !working && tasks.some(task => isActive(task) && (task.app === app || SHARING.includes(task.name)));
  // Also after a failure: it may be open again, or gone.
  useEffect(() => {
    if (working) return;
    let gone = false;
    setFailed(null);
    ask(host.removal(app)).then(value => { if (!gone) setLook(value); }, error => { if (!gone) { setLook(null); setFailed(error); } });
    return () => { gone = true; };
  }, [app, working, turn, busy]);
  useEffect(() => { if (working) cancel.current?.focus(); }, [working]); // The button that was pressed is off now.
  // Somebody may have moved things in another window.
  const blocked = look !== null && (look.inside.length > 0 || look.unread !== null || look.way === 'manual');
  useEffect(() => {
    if (!blocked) return;
    const again = () => setTurn(now => now + 1);
    addEventListener('focus', again);
    return () => removeEventListener('focus', again);
  }, [blocked]);
  const watch = look !== null && look.way !== 'manual' && !working;
  useEffect(() => {
    if (!watch) return;
    let gone = false, timer: ReturnType<typeof setTimeout>;
    const next = () => { timer = setTimeout(() => ask(host.running(app)).then(running => { if (!gone) setLook(now => now && { ...now, running }); }, () => {}).then(() => { if (!gone) next(); }), 2000); };
    next();
    return () => { gone = true; clearTimeout(timer); };
  }, [app, watch]);

  const manual = look?.way === 'manual', wizard = (working ? uninstaller.way : look?.way) === 'wizard', folder = look !== null && look.part !== look.path;
  const free = look !== null && !look.unread && !look.inside.length;
  const ready = free && !manual && !look.running && !busy && !working;
  // What the dialog shows by itself needs no second word.
  const told = problem && !['remove.running', 'remove.busy', 'remove.inside'].includes(problem.key) ? problem : null;
  const unfinished = problem?.key === 'remove.unfinished'; // Another one must not be started next to it.
  const reveal = <Button onClick={() => ask(host.reveal(app)).catch(setFailed)}>{t('reveal')}</Button>;
  const apps = windows && <Button onClick={() => ask(host.systemApps()).catch(setFailed)}>{t('systemApps')}</Button>;
  const waiting = <div className="flex flex-wrap items-center gap-3 rounded-lg bg-muted px-3 py-2.5"><p className="min-w-48 flex-1">{t('uninstallBusy')}</p><Button onClick={onTasks}>{t('seeTasks')}</Button></div>;
  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent name="uninstall" data-uninstall className="max-w-[min(34rem,calc(100%-3rem))] space-y-4 p-6 text-sm" onOpenAutoFocus={event => { event.preventDefault(); cancel.current?.focus(); }}>
      <DialogTitle className="leading-snug">{t(working ? 'uninstallingOf' : 'uninstallOf', { name: nameOf(working ?? app) })}</DialogTitle>
      {!here && !working ? <p role="status">{t('uninstallGone', { name })}</p> : <>
      {!look && busy && waiting}
      {!look && !failed && !busy && !working && <p role="status" className="text-muted-foreground">{t('uninstallLooking')}</p>}
      {failed && failed.key !== 'remove.busy' && <Trouble problem={failed} locale={locale}><Button onClick={() => setTurn(turn + 1)}>{t('retry')}</Button></Trouble>}
      {told && <Trouble problem={told} locale={locale}>{look && !manual && reveal}{look && !manual && apps}</Trouble>}
      {look && <>
        {look.inside.length > 0 && <div role="alert" className="space-y-2 rounded-lg bg-destructive/10 px-3 py-2.5">
          <p id="inside" className="text-destructive">{t('uninstallInside')}{look.movable && t('uninstallMovable')}</p>
          <ul tabIndex={0} aria-labelledby="inside" className="max-h-32 space-y-1 overflow-auto rounded outline-none focus-visible:ring-3 focus-visible:ring-ring/50">{look.inside.map(place => <li key={place}><Path>{place}</Path></li>)}</ul>
          <div className="flex flex-wrap gap-2 empty:hidden">{look.movable && <Button onClick={onMove}>{t('uninstallMove')}</Button>}{!manual && reveal}</div>
        </div>}
        {manual ? <><p>{t(folder ? 'uninstallByHand' : 'uninstallFileByHand')}</p><Path>{look.part}</Path></> : <dl className="space-y-3 rounded-xl border border-border p-4 leading-relaxed">
          <Row name={t(look.way === 'trash' ? 'toTrash' : 'goes')}><p>{t('program')}</p><Path>{look.part}</Path>{folder && <p className="font-medium">{t(look.keeps ? 'goesOwn' : 'goesToo')}</p>}</Row>
          {!look.inside.length && <Row name={t('stays')}><p>{t(size > 0 ? 'staysWith' : 'staysAll', { size: bytes(size) })}</p></Row>}
        </dl>}
        {look.unread && <Trouble problem={look.unread} locale={locale}><p className="w-full">{t('uninstallUnread')}</p><Button onClick={() => setTurn(turn + 1)}>{t('retry')}</Button></Trouble>}
        {free && !manual && !working && <div role="status" className="space-y-2 empty:hidden">
          {look.running && <p className="rounded-lg bg-muted px-3 py-2.5">{t('uninstallRunning', { name })}</p>}
          {busy && waiting}
        </div>}
        {wizard && !working && <p className="text-muted-foreground">{t('uninstallWizard')}</p>}
        {!windows && !working && <p className="text-xs leading-relaxed text-muted-foreground">{t('uninstallCommand')}</p>}
      </>}
      {working && <p role="status">{wizard && <>{t('uninstallWizardNow')} </>}{t('uninstallGoesOn')}</p>}
      </>}
      <div className="flex flex-wrap justify-end gap-2 pt-1">
        {here && manual && !working && <>{apps}{reveal}</>}
        <Button ref={cancel} onClick={close}>{t(working || manual || !here ? 'close' : 'cancel')}</Button>
        {!manual && here && <Button variant="default" disabled={!ready} onClick={() => { if (unfinished) { uninstaller.ask(app); setTurn(turn + 1); } else if (look) uninstaller.run(look); }}>{t(working ? wizard ? 'uninstallWaiting' : 'uninstalling' : unfinished ? 'lookAgain' : wizard ? 'uninstallOpen' : told ? 'retry' : 'uninstall')}</Button>}
      </div>
    </DialogContent>
  </Dialog>;
}

export function UninstalledNotice({ uninstaller, onUsage, onDismiss, t }: Pick<Shared, 't'> & { uninstaller: Uninstaller; onUsage(): void; onDismiss(): void }) {
  const { done, dismiss } = uninstaller, button = useRef<HTMLButtonElement>(null);
  // The page of the tool is gone. Not on the button that would install it again.
  useEffect(() => { if (done && document.activeElement === document.body) button.current?.focus(); }, [done]);
  if (!done) return null;
  return <div role="status" className="sticky top-3 z-20 mb-6 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-border bg-card px-3 py-2.5 text-sm shadow-lg">
    <p className="min-w-60 flex-1">{t(done.size > 0 ? 'uninstalledKept' : 'uninstalled', { name: nameOf(done.app), size: bytes(done.size) })}{done.left && <> {t('uninstalledLeft')}<span className="mt-0.5 block font-mono text-xs break-all select-text">{done.left}</span></>}</p>
    <div className="flex gap-2">{done.size > 0 && <Button onClick={onUsage}>{t('seeUsage')}</Button>}
      <Button ref={button} onClick={() => { dismiss(true); onDismiss(); }}>{t('dismiss')}</Button></div>
  </div>;
}
