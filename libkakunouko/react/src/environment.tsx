import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { Environment, Snapshot, TaskName } from './model';
import { bytes, explain, known, pick, problemOf, translator, type Key, type Translator } from './text';
import type { BundleReport, Candidate, Feature, Finding, Kind, Locale, Problem, Status, Text } from './types';
import { Button, Choice, LayoutContext, Path, ProblemLine, ProgressLine, Section, type Layout } from './ui';

export const useEnvironment = (env: Environment): Snapshot => useSyncExternalStore(env.subscribe, () => env.snapshot);

export interface EnvironmentProps {
  env: Environment;
  locale: Locale;
  /** Readable names of components. Without one, the id is shown. */
  names?: Record<string, Text>;
  /** Names of the other SG tools by app id. */
  apps?: Record<string, string>;
  /** Log files for the diagnostics. */
  logs?: string[];
  /** Only these parts, for an app that spreads them over several pages. */
  sections?: SectionName[];
  layout?: Layout;
}

const all = ['components', 'locations', 'bundle', 'sources', 'usage', 'checkup'] as const;
export type SectionName = typeof all[number];

interface Shared extends Required<Pick<EnvironmentProps, 'env' | 'locale'>> {
  now: Snapshot; t: Translator; name(id: string): string;
}

const pending = (s: Status) => ['missing', 'partial', 'damaged', 'unverified'].includes(s.state);

/** The progress or the problem of the tasks that belong to one part of the page. */
function Outcome({ of, feature, children, ...x }: Shared & { of: TaskName[]; feature?: string; children?: ReactNode }) {
  const { task, failure } = x.now;
  const mine = (row: { name: TaskName; feature?: string } | null) => row && of.includes(row.name) && row.feature === feature;
  if (mine(task)) return <ProgressLine progress={task!.progress} stopping={task!.stopping} name={x.name} onCancel={() => x.env.cancel()} t={x.t} />;
  if (mine(failure)) return <ProblemLine problem={failure!.problem} locale={x.locale}>{children}</ProblemLine>;
  return null;
}

function FeatureRow({ feature, ...x }: Shared & { feature: Feature }) {
  const { env, now, t, locale } = x;
  const list = now.features[feature.id] ?? [];
  const open = list.filter(pending);
  const states = new Set(list.map(s => s.state));
  const state = (['offline', 'damaged', 'partial', 'missing', 'unverified'] as const).find(s => states.has(s)) ?? 'ready';
  const download = open.reduce((sum, s) => sum + s.download_bytes, 0);
  const running = now.task?.feature === feature.id;
  const problem = now.failure?.feature === feature.id ? now.failure.problem : null;
  // Installing never replaces a damaged file. Repairing replaces ours; one that the user put there needs a second yes.
  const wrong = problem?.key === 'file.wrong' && problem.values?.component;
  const theirs = wrong && problem.values?.installed === false;
  return <div className="space-y-2">
    <div className="flex items-start gap-4">
      <div className="min-w-0 flex-1">
        <p className="font-medium">{pick(feature.title, locale)}</p>
        <p className="text-xs leading-relaxed text-muted-foreground">
          <span className={state === 'damaged' || state === 'offline' ? 'text-destructive' : ''}>{t(state)}</span>
          {' · '}{download > 0 ? t('toDownload', { size: download }) : t('onDisk', { size: list.reduce((sum, s) => sum + s.size, 0) })}
          {feature.note && <> · {pick(feature.note, locale)}</>}
        </p>
      </div>
      {!running && (open.length > 0 && state !== 'damaged'
        ? <Button kind="primary" disabled={!!now.task} onClick={() => env.install(feature.id)}>{t(state === 'partial' ? 'resume' : download > 0 ? 'install' : 'verify')}</Button>
        : (state === 'ready' || state === 'damaged') && <Button kind={state === 'damaged' ? 'primary' : undefined} disabled={!!now.task} onClick={() => env.repair(feature.id)}>{t('repair')}</Button>)}
    </div>
    <Outcome {...x} of={['install', 'repair']} feature={feature.id}>
      {!!theirs && <Button kind="danger" onClick={() => env.repair(feature.id, true)}>{t('replace')}</Button>}
      {!!wrong && !theirs && state !== 'damaged' && <Button onClick={() => env.repair(feature.id)}>{t('repair')}</Button>}
    </Outcome>
    <details className="text-xs">
      <summary className="cursor-pointer text-muted-foreground hover:text-foreground">{t('details', { count: list.length })}</summary>
      <ul className="mt-2 space-y-2">
        {list.map(s => <li key={s.id} className="flex items-baseline gap-3">
          <span className="min-w-0 flex-1 wrap-anywhere">{x.name(s.id)}{s.path && <span className="block text-muted-foreground"><Path>{s.path}</Path></span>}</span>
          {s.kind === 'model' && s.state !== 'ready' && <button type="button" disabled={!!now.task} className="cursor-pointer underline underline-offset-3 disabled:opacity-50"
            onClick={async () => { const file = await env.bridge.chooseFile(); if (file) env.chooseModel(s.id, file, feature.id); }}>{t('useFile')}</button>}
          {s.chosen && <button type="button" disabled={!!now.task} className="cursor-pointer underline underline-offset-3 disabled:opacity-50"
            onClick={() => env.chooseModel(s.id, '', feature.id)}>{t('forgetFile')}</button>}
          <span className="text-muted-foreground tabular-nums">{bytes(s.size)}</span>
          <span className={`w-20 text-right ${s.state === 'damaged' || s.state === 'offline' ? 'text-destructive' : 'text-muted-foreground'}`}>{t(s.state)}</span>
        </li>)}
      </ul>
    </details>
  </div>;
}

function Place({ kind, title, ...x }: Shared & { kind: Kind; title: string }) {
  const { env, now, t, locale } = x;
  const list = now.locations[kind];
  const [chosen, setChosen] = useState<Candidate | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [how, setHow] = useState<'new' | 'move' | 'only'>('new');
  const [own, setOwn] = useState(false);
  const [tried, setTried] = useState('');
  const [mine, setMine] = useState(false); // The task that runs was started here.

  async function choose() {
    const folder = await env.bridge.chooseFolder();
    if (!folder) return;
    env.dismiss();
    setProblem(null);
    setHow('new');
    setOwn(false);
    try {
      setChosen(await env.checkLocation(kind, folder));
    } catch (error) {
      setChosen(null);
      setProblem(problemOf(error));
    }
  }
  async function apply(path: string, keep = how === 'new') {
    setMine(true);
    setTried(path);
    setChosen(null);
    if (how === 'move' && chosen) await env.moveLocation(kind, path, own);
    else await env.setLocation(kind, path, keep);
  }

  const needed = env.needed(kind);
  return <div className="space-y-3" role="group" aria-label={title}>
    <div className="flex items-start gap-4">
      <div className="min-w-0 flex-1 space-y-1">
        <p className="font-medium">{title}</p>
        {list.map((l, i) => <p key={l.path} className="text-xs leading-relaxed text-muted-foreground">
          <Path>{l.path}</Path>
          <span className="block">
            {t(i === 0 ? 'receives' : 'alsoRead')}{' · '}
            {l.connected ? l.free !== null && t('free', { size: l.free }) : <span className="text-destructive">{t('offline')}</span>}
          </span>
        </p>)}
        {list.length > 1 && list[0]!.connected && <button type="button" disabled={!!now.task} onClick={() => apply(list[0]!.path, false)}
          className="cursor-pointer text-xs text-muted-foreground underline underline-offset-3 hover:text-foreground disabled:opacity-50">{t('onlyFirst')}</button>}
      </div>
      <Button disabled={!!now.task} onClick={choose}>{t('change')}</Button>
    </div>
    {problem && <ProblemLine problem={problem} locale={locale}><Button onClick={choose}>{t('chooseOther')}</Button></ProblemLine>}
    {mine && <Outcome {...x} of={['move', 'settings']}>
      {kind === 'models' && now.failure?.problem.key === 'location.notWritable' && now.failure.problem.values?.folder === tried &&
        <Button onClick={() => env.readLocation(tried)}>{t('readOnly')}</Button>}
    </Outcome>}
    {chosen && <div className="space-y-3 rounded-lg bg-muted/60 p-3">
      <div className="space-y-1">
        <p className="text-xs text-muted-foreground">{t('chosen')}</p>
        <Path>{chosen.path}</Path>
        <p className="text-xs text-muted-foreground">
          {chosen.free !== null && t('free', { size: chosen.free })}
          {needed > 0 && <span className={chosen.free !== null && chosen.free < needed ? 'text-destructive' : ''}>{' · '}{t('required', { size: needed })}</span>}
        </p>
      </div>
      <fieldset className="space-y-2.5">
        <Choice name={`how-${kind}`} checked={how === 'new'} onChange={() => setHow('new')} label={t('setNew')} note={t('setNewNote')} />
        {chosen.installed + chosen.own > 0 && <Choice name={`how-${kind}`} checked={how === 'move'} onChange={() => setHow('move')} label={t('move')}
          note={t('moveNote', { size: chosen.installed + (own ? chosen.own : 0) })} />}
        {how === 'move' && chosen.own > 0 && <div className="pl-6.5"><Choice type="checkbox" checked={own} onChange={e => setOwn(e.target.checked)} label={t('moveOwn', { size: chosen.own })} /></div>}
        <Choice name={`how-${kind}`} checked={how === 'only'} onChange={() => setHow('only')} label={t('only')} note={t('onlyNote')} />
      </fieldset>
      <div className="flex gap-2">
        <Button kind="primary" onClick={() => apply(chosen.path)}>{t('apply')}</Button>
        <Button kind="quiet" onClick={() => setChosen(null)}>{t('cancel')}</Button>
      </div>
    </div>}
  </div>;
}

function Sources(x: Shared) {
  const { env, now, t } = x;
  const [draft, setDraft] = useState(now.mirrors);
  useEffect(() => setDraft(now.mirrors), [now.mirrors.models, now.mirrors.packs]);
  const changed = (draft.models ?? '') !== (now.mirrors.models ?? '') || (draft.packs ?? '') !== (now.mirrors.packs ?? '');
  const [touched, setTouched] = useState(false);
  return <form className="space-y-3" onSubmit={event => { event.preventDefault(); setTouched(true); env.setMirrors(draft); }}>
    {(['models', 'packs'] as const).map(kind => <label key={kind} className="block space-y-1">
      <span className="text-xs text-muted-foreground">{t(kind === 'models' ? 'modelMirror' : 'packMirror')}</span>
      <input type="url" placeholder={t('automatic')} value={draft[kind] ?? ''} onChange={e => setDraft({ ...draft, [kind]: e.target.value })}
        className="block h-8 w-full rounded-lg border border-input bg-background px-2.5 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50" />
    </label>)}
    {touched && <Outcome {...x} of={['settings']} />}
    {changed && <Button type="submit" kind="primary" disabled={!!now.task}>{t('save')}</Button>}
  </form>;
}

function Bundles(x: Shared) {
  const { env, now, t, locale } = x;
  const [report, setReport] = useState<BundleReport | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [reference, setReference] = useState(false);
  const [created, setCreated] = useState('');
  async function open() {
    const folder = await env.bridge.chooseFolder();
    if (!folder) return;
    setCreated('');
    setProblem(null);
    setReport(null);
    setReference(false);
    try {
      setReport(await env.inspectBundle(folder));
    } catch (error) {
      setProblem(problemOf(error));
    }
  }
  async function create() {
    const folder = await env.bridge.chooseFolder();
    if (!folder) return;
    setProblem(null);
    setReport(null);
    const result = await env.createBundle(folder, env.features.filter(f => now.features[f.id]?.every(s => s.state === 'ready')).map(f => f.id));
    setCreated(result?.path ?? '');
  }
  const news = report?.items.filter(i => i.included && !i.present && !i.issue) ?? [];
  const bad = report?.items.filter(i => i.issue && !i.present) ?? [];
  const complete = env.features.some(f => now.features[f.id]?.every(s => s.state === 'ready'));
  return <>
    <div className="flex flex-wrap gap-2">
      <Button disabled={!!now.task} onClick={open}>{t('bundleImport')}</Button>
      <Button disabled={!!now.task || !complete} onClick={create}>{t('bundleCreate')}</Button>
    </div>
    <Outcome {...x} of={['import', 'create']} />
    {created && <p><Path>{created}</Path></p>}
    {problem && <ProblemLine problem={problem} locale={locale} />}
    {report && <div className="space-y-3 rounded-lg bg-muted/60 p-3">
      <Path>{report.folder}</Path>
      {bad.map(i => <p key={i.id} className="text-destructive">{explain(i.issue, locale)}</p>)}
      <p>{news.length ? t('bundleWill', { count: news.length }) : !bad.length && t('bundleNothing')}</p>
      {news.length > 0 && <ul className="space-y-1 text-xs text-muted-foreground">{news.map(i => <li key={i.id} className="flex justify-between gap-3"><span>{x.name(i.id)}</span><span className="tabular-nums">{bytes(i.size)}</span></li>)}</ul>}
      {report.missing.length > 0 && <p className="text-xs text-muted-foreground">{t('bundleMissing', { names: report.missing.map(x.name).join(', ') })}</p>}
      {report.copy_bytes > 0 && <fieldset className="space-y-2.5">
        <Choice name="bundle" checked={!reference} onChange={() => setReference(false)} label={t('bundleCopy')} note={t('bundleCopyNote', { size: report.copy_bytes, folder: report.model_folder })} />
        <Choice name="bundle" checked={reference} onChange={() => setReference(true)} label={t('bundleReference')} note={t('bundleReferenceNote')} />
      </fieldset>}
      <div className="flex gap-2">
        {news.length > 0 && report.ready && <Button kind="primary" disabled={!!now.task} onClick={() => { setReport(null); env.importBundle(report, reference); }}>{t('install')}</Button>}
        <Button kind="quiet" onClick={() => setReport(null)}>{t('cancel')}</Button>
      </div>
    </div>}
  </>;
}

function Space({ apps = {}, ...x }: Shared & Pick<EnvironmentProps, 'apps'>) {
  const { env, now, t, locale } = x;
  const [selected, setSelected] = useState<string[]>([]);
  const [freed, setFreed] = useState<number | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const list = [...now.usage ?? []].sort((a, b) => Number(b.removable) - Number(a.removable) || b.size - a.size);
  // A model is known by its file here. Its id is known when this app uses it too.
  const ids = new Map(Object.values(now.features).flat().map(s => [s.path, s.id]));
  const chosen = list.filter(u => u.removable && selected.includes(u.path));
  if (!now.usage) return <>
    <Button onClick={() => env.loadUsage().catch(error => setProblem(problemOf(error)))}>{t('usageShow')}</Button>
    {problem && <ProblemLine problem={problem} locale={locale} />}
  </>;
  return <>
    {list.length === 0 && <p className="text-muted-foreground">{t('empty')}</p>}
    <ul className="space-y-2.5">
      {list.map(u => <li key={u.path}><label className="flex items-start gap-2.5">
        <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-primary disabled:opacity-30" disabled={!u.removable || !!now.task} checked={selected.includes(u.path)}
          onChange={e => setSelected(e.target.checked ? [...selected, u.path] : selected.filter(p => p !== u.path))} />
        <span className="min-w-0 flex-1 wrap-anywhere">{x.name(ids.get(u.path) ?? u.component)}
          <span className="block text-xs text-muted-foreground">{u.apps.length ? t('usedBy', { apps: u.apps.map(a => apps[a] ?? a).join(', ') }) : t(u.removable ? 'unused' : 'theirs')}</span>
          <span className="block text-muted-foreground"><Path>{u.path}</Path></span>
        </span>
        <span className="text-xs text-muted-foreground tabular-nums">{bytes(u.size)}</span>
      </label></li>)}
    </ul>
    <Outcome {...x} of={['clean']} />
    {chosen.length > 0 && !now.task && <Button kind="danger" onClick={async () => { setFreed(null); setSelected([]); setFreed((await env.clean(chosen.map(u => u.path)))?.freed ?? null); }}>
      {t('remove', { size: chosen.reduce((sum, u) => sum + u.size, 0) })}</Button>}
    {freed !== null && <p role="status">{t('freed', { size: freed })}</p>}
  </>;
}

function Checkup({ logs = [], ...x }: Shared & Pick<EnvironmentProps, 'logs'>) {
  const { env, now, t } = x;
  const [exported, setExported] = useState(false);
  const say = (f: Finding) => known(f.key) ? t(f.key as Key, { ...f.values, component: x.name(String(f.values.component ?? '')) }) : explain({ key: f.key, values: f.values }, x.locale);
  const found = now.findings?.toSorted((a, b) => order[a.level] - order[b.level]);
  return <>
    <div className="flex flex-wrap gap-2">
      <Button disabled={!!now.task} onClick={() => { setExported(false); env.checkup(); }}>{t('checkupRun')}</Button>
      <Button disabled={!!now.task} onClick={async () => {
        const target = await env.bridge.saveFile(`diagnostics-${new Date().toISOString().slice(0, 10)}.zip`);
        if (target) setExported(await env.diagnostics(target, logs));
      }}>{t('diagnostics')}</Button>
    </div>
    <Outcome {...x} of={['checkup', 'diagnostics']} />
    {exported && <p role="status">{t('exported')}</p>}
    {found && <div role="status" className="space-y-2">
      {found.every(f => f.level === 'ok') && <p>{t('checkupFine')}</p>}
      <ul className="space-y-1.5">
        {found.map((f, i) => <li key={i} className="flex items-baseline gap-2.5">
          <span aria-hidden className={`w-3 text-center ${f.level === 'error' ? 'text-destructive' : 'text-muted-foreground'}`}>{marks[f.level]}</span>
          <span className={`min-w-0 break-words ${f.level === 'ok' ? 'text-muted-foreground' : ''}`}>{say(f)}{f.fix === 'driver' && <span className="block text-xs text-muted-foreground">{t('driver')}</span>}</span>
        </li>)}
      </ul>
    </div>}
  </>;
}
const order = { error: 0, warning: 1, ok: 2 };
const marks = { error: '×', warning: '!', ok: '✓' };

/** The whole “environment and models” page. Apps may put their own sections around it. */
export function EnvironmentPage({ env, locale, names = {}, apps, logs, sections = [...all], layout = 'columns' }: EnvironmentProps) {
  const now = useEnvironment(env);
  const t = useMemo(() => translator(locale), [locale]);
  const [problem, setProblem] = useState<Problem | null>(null);
  const load = () => { setProblem(null); env.refresh().catch(error => setProblem(problemOf(error))); };
  useEffect(load, [env]);
  const x: Shared = { env, locale, now, t, name: id => names[id] ? pick(names[id], locale) : id };
  if (problem) return <ProblemLine problem={problem} locale={locale}><Button onClick={load}>{t('retry')}</Button></ProblemLine>;
  if (!now.loaded) return <p className="text-sm text-muted-foreground">{t('starting')}</p>;
  const on = (name: SectionName) => sections.includes(name);
  return <LayoutContext value={layout}><div className="text-foreground">
    {on('components') && <Section rows title={t('components')}>{env.features.map(f => <FeatureRow key={f.id} {...x} feature={f} />)}</Section>}
    {on('locations') && <Section rows title={t('locations')} note={t('shared')}>
      <Place {...x} kind="models" title={t('models')} />
      <Place {...x} kind="components" title={t('packs')} />
      <Place {...x} kind="updates" title={t('updates')} />
    </Section>}
    {on('bundle') && <Section title={t('bundle')} note={t('bundleNote')}><Bundles {...x} /></Section>}
    {on('sources') && <Section title={t('sources')} note={t('sourcesNote')}><Sources {...x} /></Section>}
    {on('usage') && <Section title={t('usage')} note={t('usageNote')}><Space {...x} apps={apps} /></Section>}
    {on('checkup') && <Section title={t('checkup')} note={t('checkupNote')}><Checkup {...x} logs={logs} /></Section>}
  </div></LayoutContext>;
}
