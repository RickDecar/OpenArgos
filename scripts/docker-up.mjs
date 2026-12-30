import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';

const DEFAULT_TIMEOUT_MS = 90_000;
const DEFAULT_POLL_INTERVAL_MS = 2_000;

/**
 * Resolves the local Docker Desktop executable (Windows) or application bundle (macOS),
 * returning `null` if Docker Desktop is not installed or the host is Linux.
 */
export function resolveDockerDesktopPath(
  platform = process.platform,
  existsSync = fs.existsSync,
  env = process.env,
) {
  if (platform === 'win32') {
    const candidates = [
      env.ProgramFiles
        ? path.win32.join(env.ProgramFiles, 'Docker', 'Docker', 'Docker Desktop.exe')
        : null,
      env.ProgramW6432
        ? path.win32.join(env.ProgramW6432, 'Docker', 'Docker', 'Docker Desktop.exe')
        : null,
      env.LOCALAPPDATA
        ? path.win32.join(env.LOCALAPPDATA, 'Docker', 'Docker Desktop.exe')
        : null,
      'C:\\Program Files\\Docker\\Docker\\Docker Desktop.exe',
    ].filter(Boolean);

    for (const candidate of candidates) {
      if (existsSync(candidate)) return candidate;
    }
    return null;
  }

  if (platform === 'darwin') {
    return existsSync('/Applications/Docker.app') ? '/Applications/Docker.app' : null;
  }

  return null;
}

function defaultRunSync(cmd, args, inheritStdio = false) {
  const res = spawnSync(cmd, args, {
    stdio: inheritStdio ? 'inherit' : 'ignore',
    windowsHide: !inheritStdio,
  });
  return { status: res.status ?? 1, error: res.error ?? null };
}

function defaultSpawnDetached(cmd, args) {
  const child = spawn(cmd, args, {
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
  });
  child.unref();
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Ensures the Docker daemon is reachable. When stopped on Windows or macOS,
 * launches Docker Desktop and polls `docker info` until ready or timeout expires.
 */
export async function ensureDockerDaemon(options = {}) {
  const {
    platform = process.platform,
    env = process.env,
    existsSync = fs.existsSync,
    runSync = defaultRunSync,
    spawnDetached = defaultSpawnDetached,
    sleep = defaultSleep,
    now = () => Date.now(),
    log = (msg) => console.log(msg),
    noStart = false,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
  } = options;

  const initial = runSync('docker', ['info'], false);
  if (initial.error && initial.error.code === 'ENOENT') {
    return {
      ready: false,
      started: false,
      reason: 'Docker CLI ("docker") was not found on PATH.',
    };
  }
  if (initial.status === 0) {
    return { ready: true, started: false };
  }

  if (noStart) {
    return {
      ready: false,
      started: false,
      reason: 'Docker daemon is not running (--no-start was specified).',
    };
  }

  const desktopPath = resolveDockerDesktopPath(platform, existsSync, env);
  if (!desktopPath) {
    const hint =
      platform === 'linux'
        ? 'Start Docker manually (e.g. "sudo systemctl start docker" or "systemctl --user start docker").'
        : 'Install or open Docker Desktop manually, then re-run this command.';
    return {
      ready: false,
      started: false,
      reason: `Docker daemon is stopped and Docker Desktop could not be located. ${hint}`,
    };
  }

  log(`[OpenArgos] Docker daemon is stopped. Starting Docker Desktop...`);
  if (platform === 'darwin') {
    spawnDetached('open', ['-a', 'Docker']);
  } else {
    spawnDetached(desktopPath, []);
  }

  const deadline = now() + timeoutMs;
  while (now() < deadline) {
    await sleep(pollIntervalMs);
    const probe = runSync('docker', ['info'], false);
    if (probe.status === 0) {
      log('[OpenArgos] Docker daemon is ready.');
      return { ready: true, started: true };
    }
  }

  return {
    ready: false,
    started: true,
    reason: `Timed out after ${Math.round(timeoutMs / 1000)}s waiting for Docker Desktop to become ready.`,
  };
}

/** Parses CLI flags and runs `ensureDockerDaemon` followed by `docker compose up --build`. */
export async function runDockerUp(argv = process.argv.slice(2), deps = {}) {
  let checkOnly = false;
  let noStart = false;
  let timeoutMs = DEFAULT_TIMEOUT_MS;
  const composeArgs = [];

  for (const arg of argv) {
    if (arg === '--') {
      continue;
    } else if (arg === '--check-only') {
      checkOnly = true;
    } else if (arg === '--no-start') {
      noStart = true;
    } else if (arg.startsWith('--timeout=')) {
      const seconds = Number(arg.slice('--timeout='.length));
      if (Number.isFinite(seconds) && seconds >= 5 && seconds <= 600) {
        timeoutMs = Math.round(seconds * 1000);
      }
    } else {
      composeArgs.push(arg);
    }
  }

  const logError = deps.logError ?? ((msg) => console.error(msg));
  const runSync = deps.runSync ?? defaultRunSync;

  const result = await ensureDockerDaemon({ ...deps, noStart, timeoutMs });
  if (!result.ready) {
    logError(`[OpenArgos] ${result.reason}`);
    return 1;
  }

  if (checkOnly) return 0;

  const compose = runSync('docker', ['compose', 'up', '--build', ...composeArgs], true);
  return compose.status;
}

const isMain =
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  runDockerUp()
    .then((code) => process.exit(code))
    .catch((err) => {
      console.error('[OpenArgos] Unexpected error starting Docker:', err);
      process.exit(1);
    });
}
