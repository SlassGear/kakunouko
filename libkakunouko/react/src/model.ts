import { problemOf } from './text';
import type { Bridge, BundleReport, Candidate, Feature, Finding, Kind, Location, Mirrors, Problem, Progress, Status, Usage } from './types';

export type TaskName = 'install' | 'repair' | 'move' | 'import' | 'create' | 'clean' | 'checkup' | 'diagnostics' | 'settings';
export interface Task { name: TaskName; feature?: string; progress: Progress | null; stopping: boolean }
export interface Failure { name: TaskName; feature?: string; problem: Problem }

export interface Snapshot {
  loaded: boolean;
  features: Record<string, Status[]>;
  locations: Record<Kind, Location[]>;
  mirrors: Mirrors;
  usage: Usage[] | null;
  findings: Finding[] | null;
  task: Task | null;
  failure: Failure | null;
}

/** One per window. It outlives the page, so a download goes on while the user is elsewhere. */
export class Environment {
  snapshot: Snapshot = {
    loaded: false, features: {}, locations: { models: [], components: [], updates: [] }, mirrors: {},
    usage: null, findings: null, task: null, failure: null,
  };
  #listeners = new Set<() => void>();
  #stop: AbortController | null = null;

  constructor(readonly bridge: Bridge, readonly features: Feature[]) {}

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  };

  #set(change: Partial<Snapshot>) {
    this.snapshot = { ...this.snapshot, ...change };
    for (const listener of this.#listeners) listener();
  }

  /** Throws a Problem when the program does not answer. */
  async refresh() {
    const call = <T>(method: string, params?: object) => this.bridge.call<T>(method, params);
    const [locations, mirrors, usage, ...lists] = await Promise.all([
      call<Snapshot['locations']>('locations.get'), call<Mirrors>('mirrors.get'),
      this.snapshot.usage ? call<Usage[]>('usage') : null,
      ...this.features.map(f => call<Status[]>('status', { feature: f.id })),
    ]);
    this.#set({ loaded: true, locations, mirrors, usage, features: Object.fromEntries(this.features.map((f, i) => [f.id, lists[i]!])) });
  }

  /** What is still to come of one kind, in bytes on disk. */
  needed(kind: Kind): number {
    const wanted = new Map(Object.values(this.snapshot.features).flat().map(s => [s.id, s]));
    return [...wanted.values()]
      .filter(s => (s.kind === 'model' ? 'models' : 'components') === kind && ['missing', 'partial', 'damaged'].includes(s.state))
      .reduce((sum, s) => sum + s.disk_bytes, 0);
  }

  /** One task at a time. Undefined when it failed, was cancelled, or another one is running. */
  async #run<T>(name: TaskName, feature: string | undefined, release: boolean, method: string, params: object = {}): Promise<T | undefined> {
    if (this.snapshot.task) return undefined;
    const stop = this.#stop = new AbortController();
    this.#set({ task: { name, feature, progress: null, stopping: false }, failure: null });
    let result: T | undefined, failure: Failure | null = null;
    try {
      if (release) await this.bridge.release?.();
      const progress = (p: Progress) => this.snapshot.task && this.#set({ task: { ...this.snapshot.task, progress: p } });
      result = await this.bridge.call<T>(method, params, { progress, signal: stop.signal });
    } catch (error) {
      const problem = problemOf(error);
      if (problem.key !== 'cancelled') failure = { name, feature, problem };
    }
    // Even after a failure something may have changed.
    await this.refresh().catch(error => { failure ??= { name, feature, problem: problemOf(error) }; });
    this.#stop = null;
    this.#set({ task: null, failure });
    return failure ? undefined : result;
  }

  cancel() {
    if (!this.#stop || !this.snapshot.task) return;
    this.#stop.abort();
    this.#set({ task: { ...this.snapshot.task, stopping: true } });
  }

  dismiss() { this.#set({ failure: null }); }

  install(feature: string) { return this.#run('install', feature, false, 'install', { feature }); }
  /** `replace` also overwrites damaged models that the user put there. */
  repair(feature: string, replace = false) { return this.#run('repair', feature, true, 'repair', { feature, replace }); }
  /** An empty path takes the choice back. */
  chooseModel(component: string, path: string, feature: string) { return this.#run('install', feature, false, 'model.choose', { component, path }); }
  setMirrors(mirrors: Mirrors) { return this.#run('settings', undefined, false, 'mirrors.set', mirrors); }
  setLocation(kind: Kind, path: string, keep: boolean) { return this.#run('settings', undefined, false, 'locations.set', { kind, path, keep }); }
  /** Also looks for models there; new ones go where they went. */
  readLocation(path: string) { return this.#run('settings', undefined, false, 'locations.set', { kind: 'models', path, read_only: true }); }
  moveLocation(kind: Kind, path: string, own: boolean) { return this.#run('move', undefined, true, 'locations.move', { kind, path, own }); }
  importBundle(report: BundleReport, reference: boolean) {
    return this.#run('import', undefined, false, 'bundle.import', { path: report.folder, model_folder: report.model_folder, reference });
  }
  createBundle(folder: string, features: string[]) { return this.#run<{ path: string }>('create', undefined, false, 'bundle.create', { folder, features }); }
  clean(paths: string[]) { return this.#run<{ freed: number }>('clean', undefined, true, 'clean', { paths }); }
  async diagnostics(target: string, logs: string[]) { return await this.#run('diagnostics', undefined, false, 'diagnostics', { target, logs }) !== undefined; }

  async checkup() {
    this.#set({ findings: null });
    const all: Finding[] = [];
    for (const f of this.features) {
      const found = await this.#run<Finding[]>('checkup', undefined, false, 'checkup', { feature: f.id });
      if (!found) return;
      all.push(...found);
    }
    // Features share components, disks and sources. The answer time differs each time.
    const seen = new Map(all.map(f => [f.key + JSON.stringify({ ...f.values, ms: 0, need: 0 }), f]));
    this.#set({ findings: [...seen.values()] });
  }

  async loadUsage() {
    this.#set({ usage: await this.bridge.call<Usage[]>('usage') });
  }

  // These only look, so they need no task. They throw a Problem.
  checkLocation(kind: Kind, path: string) { return this.bridge.call<Candidate>('locations.check', { kind, path }); }
  inspectBundle(path: string) { return this.bridge.call<BundleReport>('bundle.inspect', { path }); }
}
