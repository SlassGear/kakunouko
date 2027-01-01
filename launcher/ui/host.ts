import { Environment, type Bridge, type Feature, type Problem, type Progress, type Text, type Updates, type UpdateState, type Notice } from '@slassgear/libkakunouko-react';
import catalog from '../catalog.json';
import type { UnitId } from 'slassgear-vi/sg-01';

export type Locale = 'zh-CN' | 'en';
export type Theme = 'system' | 'light' | 'dark' | 'slassgear';
export interface Settings { theme: Theme; locale: Locale | '' }
export interface Info { version: string; own: string; settings: Settings; locale: Locale; platform: string }
export interface Tool { app: string; version: string; path: string; lock: string; connected: boolean; updates: boolean; opened: string | null }
export interface Task {
  id: number; app: string; name: string; feature?: string; state: 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
  progress: (Omit<Progress, 'stage'> & { stage: Progress['stage'] | 'closing'; reason?: string; percent?: number }) | null;
  stopping: boolean; fixed: boolean; problem?: Problem;
}
export interface UpdateInfo { active: boolean; state: UpdateState; notices: Notice[]; previous: { version: string } | null }

/** How a tool can be uninstalled. `part` is what goes: its folder or its one file. `keeps`: only what came with the program goes, and the rest of the folder stays. `inside` would go with it, and the page of shared content can move some of it if `movable`; `unread` says why nobody knows. */
export interface Removal { way: 'quiet' | 'wizard' | 'trash' | 'manual'; path: string; part: string; keeps: boolean; inside: string[]; movable: boolean; unread: Problem | null; running: boolean }

type Answer<T> = Promise<{ result?: T; problem?: Problem }>;
interface Host {
  info(): Answer<Info>;
  settings(change: Partial<Settings>): Answer<{ settings: Settings; locale: Locale }>;
  tools(): Answer<Tool[]>;
  installable(): Answer<string[]>;
  place(app: string, choose: boolean): Answer<string>;
  features(app: string, extract: boolean): Answer<{ id: string; title?: Text }[]>;
  open(app: string): Answer<void>;
  reveal(app: string): Answer<void>;
  removal(app: string): Answer<Removal>;
  running(app: string): Answer<boolean>;
  uninstall(app: string, agreed: Removal): Answer<{ left: string } | null>;
  systemApps(): Answer<void>;
  page(address: string): Answer<void>;
  choose(kind: 'folder' | 'file' | 'save', name?: string): Answer<string | null>;
  call(id: number, app: string, method: string, params: object): Answer<unknown>;
  cancel(id: number): void;
  tasks(): Answer<Task[]>;
  cancelTask(id: number): Answer<void>;
  clearTasks(): Answer<void>;
  updates(app: string, action: string): Answer<unknown>;
  onTools(listener: () => void): () => void;
  onTasks(listener: (tasks: Task[]) => void): () => void;
  onProgress(listener: (id: number, progress: Progress) => void): () => void;
  onUpdates(listener: (app: string) => void): () => void;
}
export const host = (window as unknown as { launcher: Host }).launcher;

/** The result, or the problem as an exception. */
export async function ask<T>(answer: Answer<T>): Promise<T> {
  const { result, problem } = await answer;
  if (problem) throw problem;
  return result as T;
}

/** `program` is the name of the installed program, `lock` where a package has its list of components, from version `lockSince` on. `offline` is the row with the network drives on the download page. A `paused` tool has no downloads for now. */
export interface Entry { unit: UnitId; app: string; kind: 'desktop' | 'local' | 'web'; page: string; program?: string; lock?: string; lockSince?: string; open?: string; offline?: string; paused?: boolean; about: Text; features?: Record<string, Text> }
export const entries = catalog.tools as Entry[];
export const entryOf = (app: string) => entries.find(e => e.app === app);
const common = catalog.features as Record<string, Text>;

const own = new Map<string, Text>();
/** What the tool itself says comes first, and its id when nobody has a title. */
const titleOf = (app: string, feature: string): Text => own.get(`${app} ${feature}`) ?? entryOf(app)?.features?.[feature] ?? common[feature] ?? { 'zh-CN': feature, en: feature };
export const featureTitle = (app: string, feature: string, locale: Locale) => titleOf(app, feature)[locale];

/** The page in the user's language. */
/** Where the launcher itself is on the site. */
export const OWN_PAGE = 'downloads/#kakunouko';
export const pageOf = (address: string, locale: Locale) => (locale === 'en' ? `en/${address}` : address);

let next = 1;
const progressOf = new Map<number, (p: Progress) => void>();
host.onProgress((id, progress) => progressOf.get(id)?.(progress));

const bridge = (app: string): Bridge => ({
  async call<T>(method: string, params: object = {}, { progress, signal }: { progress?: (p: Progress) => void; signal?: AbortSignal } = {}) {
    const id = next++;
    if (progress) progressOf.set(id, progress);
    const cancel = () => host.cancel(id);
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      return await ask(host.call(id, app, method, params)) as T;
    } finally {
      progressOf.delete(id);
      signal?.removeEventListener('abort', cancel);
    }
  },
  chooseFolder: () => ask(host.choose('folder')),
  chooseFile: () => ask(host.choose('file')),
  saveFile: (name: string) => ask(host.choose('save', name)),
});

const environments = new Map<string, Promise<Environment>>();

/**
 * One per tool and version for the whole life of the window, so that its tasks go on on every page.
 * The list of an AppImage has to be taken out of it once, which only happens with `extract`.
 */
export function environmentOf(app: string, version: string, extract: boolean): Promise<Environment> {
  const key = `${app} ${version}`;
  let env = environments.get(key);
  if (!env) {
    env = ask(host.features(app, extract)).then(rows => {
      for (const { id, title } of rows) if (title) own.set(`${app} ${id}`, title);
      return new Environment(bridge(app), rows.map(({ id }): Feature => ({ id, title: titleOf(app, id) })));
    });
    env.catch(() => environments.delete(key));
    environments.set(key, env);
  }
  return env;
}

let shared: Environment | undefined;
/** For the folders themselves, whichever tools are installed. */
export const sharedEnvironment = (own: string) => shared ??= new Environment(bridge(own), []);

const made = new Map<string, Updates>();
export function updatesOf(app: string, page: string): Updates {
  const key = `${app} ${page}`; // The page changes with the language.
  let updates = made.get(key);
  if (!updates) {
    const act = (action: string) => () => ask(host.updates(app, action));
    updates = {
      get: act('get') as Updates['get'],
      onChange: listener => host.onUpdates(changed => { if (changed === app) listener(); }),
      check: act('check'), download: act('download'), cancel: act('cancel'), installAndRestart: act('installAndRestart'),
      prepareGoBack: act('prepareGoBack'), openDownloadPage: () => ask(host.page(page)),
    };
    made.set(key, updates);
  }
  return updates;
}
