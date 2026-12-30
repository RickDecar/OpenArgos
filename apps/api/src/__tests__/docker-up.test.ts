import { describe, expect, it, vi } from 'vitest';
import {
  ensureDockerDaemon,
  resolveDockerDesktopPath,
  runDockerUp,
} from '../../../../scripts/docker-up.mjs';

describe('docker:up cross-platform helper (scripts/docker-up.mjs)', () => {
  it('detects Docker Desktop path on Windows and macOS, and returns null on Linux', () => {
    const winPath = resolveDockerDesktopPath(
      'win32',
      (p) => p === 'C:\\Program Files\\Docker\\Docker\\Docker Desktop.exe',
      { ProgramFiles: 'C:\\Program Files' },
    );
    expect(winPath).toBe('C:\\Program Files\\Docker\\Docker\\Docker Desktop.exe');

    const macPath = resolveDockerDesktopPath(
      'darwin',
      (p) => p === '/Applications/Docker.app',
      {},
    );
    expect(macPath).toBe('/Applications/Docker.app');

    expect(resolveDockerDesktopPath('linux', () => true, {})).toBeNull();
  });

  it('skips launching Docker Desktop when the daemon is already running and forwards compose args (filtering --)', async () => {
    const runSync = vi.fn(() => ({ status: 0, error: null }));
    const spawnDetached = vi.fn();

    const code = await runDockerUp(['--', '-d'], {
      runSync,
      spawnDetached,
      log: () => {},
      logError: () => {},
    });

    expect(code).toBe(0);
    expect(spawnDetached).not.toHaveBeenCalled();
    expect(runSync).toHaveBeenNthCalledWith(1, 'docker', ['info'], false);
    expect(runSync).toHaveBeenNthCalledWith(
      2,
      'docker',
      ['compose', 'up', '--build', '-d'],
      true,
    );
  });

  it('starts Docker Desktop on Windows when stopped and waits until docker info succeeds', async () => {
    let probes = 0;
    let clock = 0;
    const runSync = vi.fn(() => {
      probes += 1;
      return { status: probes >= 3 ? 0 : 1, error: null };
    });
    const spawnDetached = vi.fn();

    const result = await ensureDockerDaemon({
      platform: 'win32',
      env: { ProgramFiles: 'C:\\Program Files' },
      existsSync: (p) => p.endsWith('Docker Desktop.exe'),
      runSync,
      spawnDetached,
      sleep: async (ms) => {
        clock += ms;
      },
      now: () => clock,
      log: () => {},
      timeoutMs: 10_000,
      pollIntervalMs: 1_000,
    });

    expect(result).toEqual({ ready: true, started: true });
    expect(spawnDetached).toHaveBeenCalledWith(
      'C:\\Program Files\\Docker\\Docker\\Docker Desktop.exe',
      [],
    );
  });

  it('fails cleanly on --no-start, Linux without daemon, or timeout', async () => {
    const logError = vi.fn();
    const failRun = vi.fn(() => ({ status: 1, error: null }));

    const noStartCode = await runDockerUp(['--no-start'], {
      runSync: failRun,
      logError,
    });
    expect(noStartCode).toBe(1);
    expect(logError).toHaveBeenCalledWith(expect.stringContaining('--no-start'));

    const linuxRes = await ensureDockerDaemon({
      platform: 'linux',
      runSync: failRun,
      existsSync: () => false,
    });
    expect(linuxRes.ready).toBe(false);
    expect(linuxRes.reason).toContain('systemctl');

    let clock = 0;
    const timeoutRes = await ensureDockerDaemon({
      platform: 'darwin',
      existsSync: () => true,
      runSync: failRun,
      spawnDetached: vi.fn(),
      sleep: async (ms) => {
        clock += ms;
      },
      now: () => clock,
      log: () => {},
      timeoutMs: 5_000,
      pollIntervalMs: 2_000,
    });
    expect(timeoutRes.ready).toBe(false);
    expect(timeoutRes.started).toBe(true);
    expect(timeoutRes.reason).toContain('Timed out');
  });
});
