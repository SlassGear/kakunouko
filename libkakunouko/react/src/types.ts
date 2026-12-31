export type Locale = 'zh-CN' | 'en';
export type Text = { 'zh-CN': string; en: string };
export type Kind = 'models' | 'components' | 'updates';

export interface Progress {
  stage: 'download' | 'verify' | 'unpack' | 'copy' | 'waiting';
  component?: string; file?: string; source?: string;
  bytes_done: number; bytes_total: number; rate: number; step?: number; steps?: number;
}

export interface Status {
  id: string; version: string; kind: 'model' | 'pack'; path?: string;
  state: 'ready' | 'missing' | 'partial' | 'unverified' | 'damaged' | 'offline';
  size: number; download_bytes: number; disk_bytes: number;
  /** The user named a file for it, which may be gone. */
  chosen?: boolean;
}

export interface Location { path: string; connected: boolean; free: number | null; default: boolean }
export interface Candidate { path: string; free: number | null; installed: number; own: number }
export interface Mirrors { models?: string; packs?: string }
export interface Usage { path: string; kind: 'model' | 'pack'; component: string; size: number; apps: string[]; removable: boolean }
export interface Finding { key: string; level: 'ok' | 'warning' | 'error'; values: Record<string, unknown>; fix?: string }
export interface BundleReport {
  folder: string; ready: boolean; missing: string[]; model_folder: string; pack_folder: string; copy_bytes: number; free: number | null;
  items: { id: string; kind: string; size: number; included: boolean; present: boolean; issue?: Problem }[];
}

/** An error of kakunouko. Electron's IPC drops the fields of Error objects, so send them as a plain object. */
export interface Problem { key: string; detail?: string; values?: Record<string, unknown> }

/** What the app connects: calls to kakunouko, normally through its worker, and the system's dialogs. */
export interface Bridge {
  /** Rejects with a Problem. */
  call<T>(method: string, params?: object, options?: { progress?: (p: Progress) => void; signal?: AbortSignal }): Promise<T>;
  chooseFolder(): Promise<string | null>;
  chooseFile(): Promise<string | null>;
  /** Asks where to save a new file. */
  saveFile(name: string): Promise<string | null>;
  /** Ends programs that run from the components, e.g. ComfyUI. Called before repairing, moving and deleting. */
  release?(): Promise<void>;
}

export interface Feature { id: string; title: Text; note?: Text }

export type UpdateState =
  | { state: 'idle' | 'checking' | 'latest' }
  | { state: 'available'; version: string; notes: Text; size: number; how: 'in-app' | 'download-page' }
  /** The app does something else first. */
  | { state: 'queued'; version: string }
  | { state: 'downloading'; version: string; percent: number; rate: number }
  | { state: 'ready' | 'installing'; version: string }
  | { state: 'waiting'; version: string; reason: string }
  /** `check`: only the look for a new version failed, which nobody has to act on. */
  | { state: 'failed'; key: string; detail: string; version?: string; values?: Record<string, unknown>; check?: boolean };

export interface Notice { id: string; level: 'info' | 'warning'; until: string; text: Text }

/** The updater of the main process, as the preload script passes it on. */
export interface Updates {
  get(): Promise<{ state: UpdateState; notices: Notice[]; previous: { version: string } | null }>;
  /** Also after a check, so that notices are read again. */
  onChange(listener: () => void): () => void;
  check(): Promise<unknown>;
  download(): Promise<unknown>;
  cancel(): Promise<unknown>;
  installAndRestart(): Promise<unknown>;
  prepareGoBack(): Promise<unknown>;
  openDownloadPage(): Promise<unknown>;
}
