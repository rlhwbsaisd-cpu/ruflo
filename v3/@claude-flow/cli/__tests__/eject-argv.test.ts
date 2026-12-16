/**
 * `ruflo eject --confirm` starts metaharness through npx without a shell, so
 * --name, --target and the working directory reach it as literal argv. It
 * used to pass `shell: true` on Windows, where cmd.exe parsed them (#1558,
 * CRIT-02; flagged by the no-dynamic-shell-command lint rule).
 */
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const spawnSync = vi.fn((..._args: unknown[]) => ({ status: 0, error: undefined }));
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
