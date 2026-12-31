export interface Progress {
  stage: 'download' | 'verify' | 'unpack' | 'copy' | 'waiting';
  component?: string; file?: string; source?: string;
  bytes_done: number; bytes_total: number; rate: number; step?: number; steps?: number;
}

export class KitError extends Error {
  /** Stable, e.g. `disk.full`; apps translate it. */
  key: string;
  values: Record<string, unknown>;
}

export class Kit {
  static open(options: { program: string; lock: string; version: string; appPath?: string }): Promise<Kit>;
  readonly info: { app: string; platform: string; version: string; protocol: number };
  call<T = unknown>(method: string, params?: object, options?: { progress?: (p: Progress) => void; signal?: AbortSignal }): Promise<T>;
  close(): Promise<void>;
}

/** `steam` turns updates off; notices still work. */
export type Channel = 'site' | 'steam';
export type Text = { 'zh-CN': string; en: string; [locale: string]: string };

export type UpdateState =
  | { state: 'idle' | 'checking' | 'latest' }
  | { state: 'available'; version: string; notes: Text; size: number; how: 'in-app' | 'download-page' }
  | { state: 'downloading'; version: string; percent: number; rate: number }
  | { state: 'ready' | 'installing'; version: string }
  | { state: 'waiting'; version: string; reason: string }
  /** `check`: only the look for a new version failed. `values` belong to the key. */
  | { state: 'failed'; key: string; detail: string; version?: string; values?: Record<string, unknown>; check?: boolean };

export interface UpdaterOptions {
  kit: Kit;
  channel: Channel;
  /** Addresses of the release record, tried in order. Over https and only from your own server: the record names the hash of what gets installed. */
  releaseUrls: string[];
  /** An address that sends nothing for so long is given up for the next one. 60 by default. */
  stallSeconds?: number;
  /** A reason not to restart now, e.g. a running render, or null. An exception ends the update. */
  busy(): Promise<string | null>;
  /** Ends the worker and its GPU processes: the installer cannot replace files they hold open. */
  shutdown(): Promise<void>;
  /** Updates another tool instead of the running app; only for a launcher. `kit` must have opened that tool's lock. */
  managed?: {
    version(): string;
    /** How that tool is installed, like `installTarget()`. */
    target: string;
    /**
     * Puts the checked installer to work. This app goes on running. `sha512` (base64) is what
     * `file` must be; a copy should be compared with it before it takes the tool's place.
     * Whoever has to wait first asks `still()` afterwards: when it says no, nothing may be
     * installed, and with `false` as the answer the updater waits and looks again.
     */
    install(file: string, sha512: string, still: () => Promise<boolean>): Promise<void | false>;
    /** The program of that tool. Nothing is installed when it changed since the download. */
    path?(): string;
  };
}

export interface Updater {
  readonly state: UpdateState;
  readonly notices: { id: string; level: 'info' | 'warning'; until: string; text: Text }[];
  onChange(listener: (state: UpdateState) => void): () => void;
  check(options?: { maxAgeSeconds?: number }): Promise<UpdateState>;
  /** Only ever call this for a click of the user. */
  download(): Promise<UpdateState>;
  /** Ends the download or the wait for a quiet moment. */
  cancel(): void;
  /** Installs nothing and checks again when the version changed since the download. */
  installAndRestart(): Promise<void>;
  previous(): Promise<{ version: string } | null>;
  /** Gets the previous version ready; installAndRestart() then goes back to it. */
  prepareGoBack(): Promise<UpdateState>;
}

export function createUpdater(options: UpdaterOptions): Updater;
/** `windows-x64-nsis`, `linux-x64-appimage`, or '' when this copy cannot replace itself. */
export function installTarget(): string;
