export interface RunSyncResult {
  status: number;
  error: NodeJS.ErrnoException | null;
}

export interface EnsureDockerOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  existsSync?: (target: string) => boolean;
  runSync?: (cmd: string, args: string[], inheritStdio?: boolean) => RunSyncResult;
  spawnDetached?: (cmd: string, args: string[]) => void;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  log?: (msg: string) => void;
  logError?: (msg: string) => void;
  noStart?: boolean;
  timeoutMs?: number;
  pollIntervalMs?: number;
}

export interface EnsureDockerResult {
  ready: boolean;
  started: boolean;
  reason?: string;
}

export function resolveDockerDesktopPath(
  platform?: NodeJS.Platform,
  existsSync?: (target: string) => boolean,
  env?: NodeJS.ProcessEnv,
): string | null;

export function ensureDockerDaemon(
  options?: EnsureDockerOptions,
): Promise<EnsureDockerResult>;

export function runDockerUp(argv?: string[], deps?: EnsureDockerOptions): Promise<number>;
