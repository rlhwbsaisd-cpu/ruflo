/**
 * ContainerWorkerPool runs docker through execFile with an argv array, not
 * through exec with a joined command string (#1558, CRIT-02; flagged by the
 * no-dynamic-shell-command lint rule). Each value must reach docker as one
 * argument, unparsed: a space in the project path, shell characters in the
 * image name or an env value, and the health check's Go template, which a
 * shell would have needed quoted.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const calls: Array<{ file: string; args: string[] }> = [];

vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>();
  return {
    ...actual,
    exec: vi.fn(() => {
      throw new Error('exec (shell) must not be used');
    }),
    execFile: vi.fn((file: string, args: string[], _opts: unknown, cb: (e: Error | null, r: unknown) => void) => {
      calls.push({ file, args: [...args] });
      // promisify(execFile) resolves to this object, as the real one does.
      cb(null, { stdout: args[0] === 'inspect' ? 'true\n' : 'container-id\n', stderr: '' });
    }),
  };
});

const { ContainerWorkerPool } = await import('../src/services/container-worker-pool.js');

describe('ContainerWorkerPool docker argv', () => {
  let root: string | undefined;
  afterEach(() => {
    calls.length = 0;
    if (root) rmSync(root, { recursive: true, force: true });
  });

  it('passes every value as one argument, with no shell', async () => {
    root = mkdtempSync(join(tmpdir(), 'pool argv '));
    const image = 'img:1; touch pwned';
    const pool = new ContainerWorkerPool(root, { image, env: { NOTE: 'a b && c' } });

    expect(await pool.initialize()).toBe(true);
    await (pool as unknown as { runHealthChecks(): Promise<void> }).runHealthChecks();
    expect(pool.getStatus().containers.every((c) => c.state === 'ready')).toBe(true);
    await pool.shutdown();

    expect(calls.every((c) => c.file === 'docker')).toBe(true);
    const verbs = calls.map((c) => c.args[0]);
    expect(verbs).toEqual(['--version', 'info', 'image', 'run', 'inspect', 'rm']);

    expect(calls[2].args).toEqual(['image', 'inspect', image]);
    const run = calls[3].args;
    expect(run).toContain(`${root}:/workspace:ro`);
    expect(run).toContain('NOTE=a b && c');
    expect(run.slice(-4)).toEqual([image, 'tail', '-f', '/dev/null']);
    const name = run[run.indexOf('--name') + 1];
    expect(calls[4].args).toEqual(['inspect', '-f', '{{.State.Running}}', name]);
    expect(calls[5].args).toEqual(['rm', '-f', name]);
  });
});
