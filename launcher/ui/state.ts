import { useEffect, useReducer, useRef, useState } from 'react';
import type { Environment, Problem, Usage } from '@slassgear/libkakunouko-react';
import { ask, environmentOf, host, sharedEnvironment, type Tool, type UpdateInfo } from './host';

/** What the lists say about an installed tool. */
export interface View {
  tool: Tool;
  condition?: 'away' | 'damaged' | 'offline' | 'missing' | 'ready';
  /** Features that are not complete. */
  missing: number;
  /** The version that can be had. */
  update?: string;
}

function conditionOf(tool: Tool, env: Environment | undefined): Pick<View, 'condition' | 'missing'> {
  if (!tool.connected) return { condition: 'away', missing: 0 };
  const now = env?.snapshot;
  if (!now?.loaded) return { missing: 0 };
  const features = Object.values(now.features), states = new Set(features.flat().map(s => s.state));
  if (states.has('damaged')) return { condition: 'damaged', missing: 0 };
  if (states.has('offline')) return { condition: 'offline', missing: 0 };
  const missing = features.filter(list => list.some(s => ['missing', 'partial'].includes(s.state))).length;
  return { condition: missing ? 'missing' : 'ready', missing };
}

/** Looks again whenever `visit` changes. */
export function useViews(tools: Tool[], visit: string): View[] {
  const [, draw] = useReducer((n: number) => n + 1, 0);
  const envs = useRef(new Map<string, Environment>());
  const updates = useRef(new Map<string, UpdateInfo>());
  useEffect(() => {
    let gone = false;
    const stops: (() => void)[] = [];
    for (const tool of tools) {
      const key = `${tool.app} ${tool.version}`;
      environmentOf(tool.app, tool.version, false).then(env => {
        if (gone) return;
        envs.current.set(key, env);
        stops.push(env.subscribe(draw));
        draw();
        env.refresh().catch(() => {});
      }, () => {}); // Its own page says why.
    }
    return () => { gone = true; stops.forEach(stop => stop()); };
  }, [tools, visit]);
  useEffect(() => {
    let gone = false;
    const read = (app: string) => { ask(host.updates(app, 'get')).then(info => { if (!gone) { updates.current.set(app, info as UpdateInfo); draw(); } }, () => {}); };
    tools.forEach(tool => read(tool.app));
    const stop = host.onUpdates(app => { if (tools.some(tool => tool.app === app)) read(app); });
    return () => { gone = true; stop(); };
  }, [tools]);
  return tools.map(tool => {
    // Until it is installed. Going back is no news.
    const { state, previous } = updates.current.get(tool.app) ?? {};
    const news = state && ['available', 'queued', 'downloading', 'ready', 'waiting', 'failed'].includes(state.state) && 'version' in state && state.version !== previous?.version ? state.version : undefined;
    return { tool, ...conditionOf(tool, envs.current.get(`${tool.app} ${tool.version}`)), update: news };
  });
}

export function useEnvironmentOf(tool: Tool, extract: boolean) {
  const [env, setEnv] = useState<Environment | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    let gone = false;
    setProblem(null);
    environmentOf(tool.app, tool.version, extract).then(value => { if (!gone) setEnv(value); }, error => { if (!gone) setProblem(error); });
    return () => { gone = true; };
  }, [tool.app, tool.version, extract, turn]);
  return { env, problem, retry: () => setTurn(turn + 1) };
}

export function useUpdateInfo(app: string): UpdateInfo | null {
  const [info, setInfo] = useState<UpdateInfo | null>(null);
  useEffect(() => {
    let gone = false;
    const read = () => { ask(host.updates(app, 'get')).then(value => { if (!gone) setInfo(value as UpdateInfo); }, () => {}); };
    read();
    const stop = host.onUpdates(changed => { if (changed === app) read(); });
    return () => { gone = true; stop(); };
  }, [app]);
  return info;
}

export interface Opener { open(app: string): void; opening: ReadonlySet<string>; problem: Problem | null; dismiss(): void }

export function useOpener(): Opener {
  const [problem, setProblem] = useState<Problem | null>(null);
  const [opening, setOpening] = useState<ReadonlySet<string>>(new Set());
  const busy = useRef(new Set<string>());
  const mark = (app: string, on: boolean) => { if (on) busy.current.add(app); else busy.current.delete(app); setOpening(new Set(busy.current)); };
  async function open(app: string) {
    if (busy.current.has(app)) return;
    setProblem(null);
    mark(app, true);
    try {
      await ask(host.open(app));
      await new Promise(resolve => setTimeout(resolve, 2000)); // It takes a moment to show; a second click would open it twice.
    } catch (error) {
      setProblem(error as Problem);
    }
    mark(app, false);
  }
  return { open, opening, problem, dismiss: () => setProblem(null) };
}

/** What takes space, read again after every task. Null until it is known. */
export function useUsage(own: string, finished: string): Usage[] | null {
  const env = sharedEnvironment(own);
  const [, draw] = useReducer((n: number) => n + 1, 0);
  useEffect(() => env.subscribe(draw), [env]);
  useEffect(() => { env.loadUsage().catch(() => {}); }, [env, finished]);
  return env.snapshot.usage;
}
