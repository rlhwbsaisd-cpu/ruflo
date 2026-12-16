/**
 * src/runtime/cmd-arg.ts builds argv for a `shell: true` spawn on Windows,
 * where cmd.exe parses the joined command line before the program splits it
 * again. escapeCmdArg is a twin of the function in the ruflo-hook.cjs
 * template; the first test keeps the two identical in behaviour. The tests
 * that start a real cmd.exe run on Windows only.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cmdShellInvocation, escapeCmdArg } from '../src/runtime/cmd-arg.js';
import { generateRufloHookCjs } from '../src/init/helpers-generator.js';

const PAYLOADS = [
  'plain',
  'with space',
  'C:\\Program Files (x86)\\tool',
  'a&b|c<d>e',
  '%PATH%',
  '!PATH!',
  'caret^',
  'semi;comma,',
  'trailing\\',
  '',
];
// A `"` survives cmd.exe and an executable's argv splitter, but not the second
// cmd.exe pass inside a .cmd file, which is why cmdShellInvocation refuses it.
const QUOTED = ['quote"inside', 'back\\"slash', '"&echo pwned&"'];

describe('escapeCmdArg', () => {
  it('matches its twin in the ruflo-hook.cjs template', () => {
    const src = generateRufloHookCjs();
    const body = /function escapeCmdArg\(arg\) \{[\s\S]*?\n\}/.exec(src)?.[0];
    expect(body, 'escapeCmdArg not found in the template').toBeTruthy();
    const twin = new Function(`${body}; return escapeCmdArg;`)() as (a: string) => string;
    for (const p of [...PAYLOADS, ...QUOTED]) expect(escapeCmdArg(p)).toBe(twin(p));
  });

  it('quotes, then caret-escapes every cmd.exe metacharacter', () => {
    expect(escapeCmdArg('a b')).toBe('^"a b^"');
    expect(escapeCmdArg('a&b')).toBe('^"a^&b^"');
    expect(escapeCmdArg('x\\')).toBe('^"x\\\\^"');
  });
});

describe('cmdShellInvocation', () => {
  it('wraps the command in plain quotes and escapes each argument', () => {
    expect(cmdShellInvocation('C:\\Program Files\\agy.cmd', ['mcp', 'a b'])).toEqual({
      command: '"C:\\Program Files\\agy.cmd"',
      args: ['^"mcp^"', '^"a b^"'],
    });
  });

  it('refuses a quote anywhere, and a % in the command', () => {
    expect(() => cmdShellInvocation('agy', ['"&echo pwned&"'])).toThrow(/must not contain "/);
    expect(() => cmdShellInvocation('a"b', [])).toThrow(/must not contain/);
    expect(() => cmdShellInvocation('C:\\%TEMP%\\agy.cmd', [])).toThrow(/must not contain/);
  });
});

describe.runIf(process.platform === 'win32')('through a real cmd.exe', () => {
  let dir: string;
  let dump: string;
  let shim: string;
  const out = () => JSON.parse(readFileSync(path.join(dir, 'argv.json'), 'utf8'));
  const run = (command: string, args: string[]) => {
    const r = spawnSync(command, args, { shell: true, encoding: 'utf8', timeout: 30_000 });
    expect(r.status, r.stderr).toBe(0);
    return r;
  };

  beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'cmd arg (escape) &x '));
    dump = path.join(dir, 'dump.js');
    writeFileSync(dump, "require('fs').writeFileSync(require('path').join(__dirname, 'argv.json'), JSON.stringify(process.argv.slice(2)));\n");
    // The shape of npm's .cmd shims: node, the script, then %*.
    shim = path.join(dir, 'tool.cmd');
    writeFileSync(shim, `@"${process.execPath}" "%~dp0dump.js" %*\r\n`);
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('hands every argument to a .cmd file in a path with spaces unchanged', () => {
    const call = cmdShellInvocation(shim, PAYLOADS);
    run(call.command, call.args);
    expect(out()).toEqual(PAYLOADS);
  });

  it('hands every argument, quotes included, to an executable unchanged', () => {
    const args = [dump, ...PAYLOADS, ...QUOTED];
    run(`"${process.execPath}"`, args.map(escapeCmdArg));
    expect(out()).toEqual(args.slice(1));
  });

  it('cannot protect a quote from a .cmd file, which is why it is refused', () => {
    // The batch file's own parse of %* runs the injected `echo`, then fails
    // on what is left of the quotes, so only the output is asserted.
    const r = spawnSync(`"${shim}"`, ['"&echo pwned&"'].map(escapeCmdArg), { shell: true, encoding: 'utf8', timeout: 30_000 });
    expect(r.stdout).toContain('pwned');
  });
});
