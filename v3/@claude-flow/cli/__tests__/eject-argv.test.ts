/**
 * `ruflo eject --confirm` starts metaharness through npx without a shell, so
 * --name, --target and the working directory reach it as literal argv. It
 * used to pass `shell: true` on Windows, where cmd.exe parsed them (#1558,
 * CRIT-02; flagged by the no-dynamic-shell-command lint rule). The spawnSync
 * results the mocks return are the ones Node gives for a missing program, a
 * timeout and a signal. It also refuses a --target inside the directory it
 * ejects, whichever separator the platform uses.
 */
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const spawnSync = vi.fn((..._args: unknown[]): Record<string, unknown> => ({ status: 0, signal: null }));
vi.mock('child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('child_process')>()),
  spawnSync,
}));

const resolveNpxLaunch = vi.fn((): { command: string; argsPrefix: string[] } | null => ({
  command: 'NODE',
  argsPrefix: ['NPX-CLI.JS'],
}));
vi.mock('../src/runtime/browser-command.js', () => ({ resolveNpxLaunch }));

const { ejectCommand } = await import('../src/commands/eject.js');

const fresh = (label: string) => path.join(tmpdir(), `ruflo-eject-${label}-${process.pid}-${Date.now()}`);
const errno = (message: string, code: string) => Object.assign(new Error(message), { code });

const run = (name: string, target: string) =>
  ejectCommand.action!({ args: [], flags: { name, target, confirm: true, format: 'json' } } as never);

describe('eject runs metaharness without a shell', () => {
  afterEach(() => {
    spawnSync.mockClear();
    resolveNpxLaunch.mockClear();
  });

  it('passes the name, target and cwd as single argv elements', async () => {
    const name = 'h & calc ^ "x"';
    const target = path.join(tmpdir(), `ruflo eject (argv) ${process.pid}`);
    const r = await run(name, target);

    expect(r).toMatchObject({ success: true, exitCode: 0 });
    expect(spawnSync).toHaveBeenCalledTimes(1);
    const [command, argv, options] = spawnSync.mock.calls[0] as [string, string[], Record<string, unknown>];
    expect(command).toBe('NODE');
    expect(argv).toEqual([
      'NPX-CLI.JS', '-y', 'metaharness@latest', '--from-existing', process.cwd(),
      '--name', name, '--target', path.resolve(target), '--yes',
    ]);
    expect(options).not.toHaveProperty('shell');
  });

  it('degrades, without spawning, when npx cannot be started without a shell', async () => {
    resolveNpxLaunch.mockReturnValueOnce(null);
    const r = await run('h', path.join(tmpdir(), `ruflo-eject-none-${process.pid}`));
    expect(r).toMatchObject({ success: true, exitCode: 0, data: { degraded: true } });
    expect(spawnSync).not.toHaveBeenCalled();
  });
});

describe('eject reports how the metaharness run ended', () => {
  afterEach(() => spawnSync.mockClear());

  it('degrades when npx cannot be started, instead of reporting a timeout', async () => {
    spawnSync.mockReturnValueOnce({ status: null, signal: null, error: errno('spawnSync npx ENOENT', 'ENOENT') });
    const r = await run('h', fresh('enoent'));
    expect(r).toMatchObject({ success: true, exitCode: 0, data: { degraded: true } });
  });

  it('reports a timeout as 124, not as a missing program', async () => {
    spawnSync.mockReturnValueOnce({ status: null, signal: 'SIGTERM', error: errno('spawnSync npx ETIMEDOUT', 'ETIMEDOUT') });
    const r = await run('h', fresh('timeout'));
    expect(r).toMatchObject({ success: false, exitCode: 124 });
  });

  it('reports a stop by signal as a failure, not as a timeout', async () => {
    spawnSync.mockReturnValueOnce({ status: null, signal: 'SIGKILL' });
    const r = await run('h', fresh('signal'));
    expect(r).toMatchObject({ success: false, exitCode: 1 });
  });

  it('passes a non-zero exit status through', async () => {
    spawnSync.mockReturnValueOnce({ status: 3, signal: null });
    const r = await run('h', fresh('exit3'));
    expect(r).toMatchObject({ success: false, exitCode: 3 });
  });
});

describe('eject refuses a --target inside the directory it ejects', () => {
  afterEach(() => spawnSync.mockClear());

  const refused = async (target: string) => {
    const r = await run('h', target);
    expect(r).toMatchObject({ success: false, exitCode: 2, data: { error: 'target-inside-repo' } });
    expect(spawnSync).not.toHaveBeenCalled();
  };

  it('refuses a child, written with the platform separator', () => refused(path.join(process.cwd(), 'out')));
  it('refuses a relative path', () => refused('out'));
  it('refuses a child whose name starts with two dots', () => refused(path.join(process.cwd(), '..out')));
  it('refuses the directory itself', () => refused(process.cwd()));
  it.runIf(process.platform === 'win32')('refuses a child written in other letter case on Windows', () =>
    refused(path.join(process.cwd().toUpperCase(), 'out')));

  it('allows a sibling whose name only starts with the same text', async () => {
    const r = await run('h', `${process.cwd()}-sibling-${process.pid}-${Date.now()}`);
    expect(r).toMatchObject({ success: true, exitCode: 0 });
    expect(spawnSync).toHaveBeenCalledTimes(1);
  });
});
