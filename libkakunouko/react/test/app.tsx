// A tool in small: the test provides window.host, which calls the real program.
import { createRoot } from 'react-dom/client';
import { Environment, EnvironmentPage, UpdateNotice, UpdateSection, type Bridge, type Locale, type Progress, type SectionName, type Updates } from '../src';
import './app.css';

const host = window as unknown as {
  hostCall(id: number, method: string, params: object): Promise<{ result?: unknown; problem?: object }>;
  hostCancel(id: number): void;
  hostDialog(kind: string): Promise<string | null>;
  hostUpdate(action: string): Promise<unknown>;
  progress: Record<number, ((p: Progress) => void) | undefined>;
  changed(): void;
};
host.progress = {};
let next = 1;
const bridge: Bridge = {
  async call<T>(method: string, params: object = {}, { progress, signal }: { progress?: (p: Progress) => void; signal?: AbortSignal } = {}) {
    const id = next++;
    host.progress[id] = progress;
    signal?.addEventListener('abort', () => host.hostCancel(id));
    const { result, problem } = await host.hostCall(id, method, params);
    delete host.progress[id];
    if (problem) throw problem;
    return result as T;
  },
  chooseFolder: () => host.hostDialog('folder'),
  chooseFile: () => host.hostDialog('file'),
  saveFile: () => host.hostDialog('save'),
  release: async () => { await host.hostDialog('release'); },
};
const listeners = new Set<() => void>();
host.changed = () => listeners.forEach(listener => listener());
const updates = {
  onChange(listener) { listeners.add(listener); return () => listeners.delete(listener); },
  ...Object.fromEntries(['get', 'check', 'download', 'cancel', 'installAndRestart', 'prepareGoBack', 'openDownloadPage'].map(a => [a, () => host.hostUpdate(a)])),
} as Updates;

const query = new URLSearchParams(location.search);
const layout = query.has('cards') ? 'cards' : undefined;
const locale = (query.get('locale') ?? 'zh-CN') as Locale;
document.documentElement.classList.toggle('dark', query.has('dark'));
const env = new Environment(bridge, [{ id: 'all', title: { 'zh-CN': '图像生成', en: 'Image generation' } }]);
createRoot(document.getElementById('root')!).render(<>
  <div className="mb-6"><UpdateNotice updates={updates} locale={locale} /></div>
  <EnvironmentPage env={env} locale={locale} layout={layout} sections={query.get('sections')?.split(',') as SectionName[] | undefined} names={{ pack: { 'zh-CN': '运行环境', en: 'Runtime' }, model: { 'zh-CN': '主模型', en: 'Main model' } }} />
  <UpdateSection updates={updates} version="1.0.0" locale={locale} layout={layout} />
</>);
