/**
 * Pins scripts/eslint-rules/no-dynamic-shell-command.js, the rule `npm run lint`
 * enforces on src/ (#1558, CRIT-02): exec/execSync, and promisified or aliased
 * copies of them, must get a fixed command string, because they run it through
 * a shell. spawn/spawnSync/execFile/execFileSync must too, together with every
 * argv element, when their options set `shell`, which joins it all into one
 * command line. Fixed text may come from a const, a ternary or a template
 * literal of fixed text; a function that merely happens to be called `exec` is
 * not checked.
 */
import { createRequire } from 'node:module';
import { describe, it } from 'vitest';

const require = createRequire(import.meta.url);
const { RuleTester } = require('eslint');
const rule = require('../scripts/eslint-rules/no-dynamic-shell-command.js');

RuleTester.describe = describe;
RuleTester.it = it;

const tester = new RuleTester({
  parser: require.resolve('@typescript-eslint/parser'),
  parserOptions: { ecmaVersion: 'latest', sourceType: 'module' },
});

const CP = "import { exec, execSync } from 'child_process';\n";
const err = [{ messageId: 'dynamic' }];
const SP = "import { spawn, spawnSync, execFile, execFileSync } from 'child_process';\n";
const shellErr = [{ messageId: 'shellOption' }];
const WIN = "const win = process.platform === 'win32';\n";

tester.run('no-dynamic-shell-command', rule, {
  valid: [
    CP + "execSync('git status');",
    CP + 'execSync(`git status`, { encoding: "utf-8" });',
    CP + "exec('docker info', () => {});",
    CP + "const isWin = process.platform === 'win32';\nconst cmd = isWin ? 'ver' : 'uname -a';\nexecSync(cmd);",
    CP + "const GIT = 'git';\nconst LOG = `${GIT} log -1`;\nexecSync(`${LOG} --oneline`);",
    CP + "execSync('git ' + 'status' as string);",
    CP + 'function f(execSync: (c: string) => string, c: string) { return execSync(c); }',
    "import { execFileSync } from 'child_process';\nexport const f = (ref: string) => execFileSync('git', ['log', ref]);",
    // plugin-repair.ts: an injected runner that takes an argv array.
    'export const f = (exec: (file: string, argv: string[]) => void, file: string, argv: string[]) => exec(file, argv);',
    "import { execSync } from 'some-other-module';\nexport const f = (c: string) => execSync(c);",
    // shell option: off, absent, or on with nothing but fixed text.
    SP + 'export const f = (ref: string) => execFileSync("git", ["log", ref], { shell: false });',
    SP + 'export const f = (ref: string) => spawnSync("git", ["log", ref], { stdio: "pipe" });',
    SP + 'export const f = (ref: string) => spawn("git", ["log", ref]);',
    SP + WIN + 'execFileSync("npx", ["-y", "pkg@1.0.0", "--version"], { shell: win });',
    SP + WIN + 'const DEPTH = "0";\nconst FLAGS = ["--json", `--depth=${DEPTH}`] as const;\nspawnSync("npm", ["ls", ...FLAGS], { shell: win });',
    SP + WIN + 'const opts = { shell: false };\nexport const f = (x: string) => execFile("git", [x], opts, () => {});',
    SP + 'export const f = (x: string) => spawnSync("git", [x], { shell: undefined });',
  ],
  invalid: [
    { code: CP + 'export const f = (cmd: string) => execSync(cmd);', errors: err },
    { code: "import { execSync } from 'node:child_process';\nexport const f = (ref: string) => execSync(`git log ${ref}`);", errors: err },
    { code: "import { exec as run } from 'child_process';\nexport const f = (x: string) => run('ls ' + x);", errors: err },
    { code: "import * as cp from 'child_process';\nexport const f = (x: string) => cp.execSync(x);", errors: err },
    { code: "import cp from 'child_process';\nexport const f = (x: string) => cp.exec(x);", errors: err },
    { code: "export async function f(x: string) { const { execSync } = await import('child_process'); return execSync(x); }", errors: err },
    { code: "const { execSync: es } = require('child_process');\nexport const f = (x: string) => es(x);", errors: err },
    { code: "const cp = require('node:child_process');\nconst { exec } = cp;\nexport const f = (x: string) => exec(x);", errors: err },
    { code: "export async function f(x: string) { return (await import('child_process')).execSync(x); }", errors: err },
    { code: CP + 'const run = execSync;\nexport const f = (x: string) => run(x);', errors: err },
    { code: CP + 'let cmd = "git status";\nexecSync(cmd);', errors: err },
    // container-worker-pool.ts before the fix: a promisified exec, called from
    // a method above the line that declares it.
    {
      code:
        CP +
        "import { promisify } from 'util';\n" +
        'export async function pull(image: string) { await execAsync(`docker pull ${image}`); }\n' +
        'const execAsync = promisify(exec);',
      errors: err,
    },
    { code: "import util from 'node:util';\nimport * as cp from 'child_process';\nconst run = util.promisify(cp.exec);\nexport const f = (x: string) => run(x);", errors: err },
    { code: CP + 'export const f = (...a: [string]) => execSync(...a);', errors: err },
    // eject.ts before the fix: user input in the argv of a win32 shell spawn.
    { code: SP + 'export const f = (name: string) => spawnSync("npx", ["-y", "tool", "--name", name], { shell: process.platform === "win32" });', errors: shellErr },
    { code: SP + 'export const f = (bin: string) => execFileSync(bin, ["--version"], { shell: true });', errors: shellErr },
    { code: SP + 'export const f = (args: string[]) => spawn("npx", args, { shell: true });', errors: shellErr },
    { code: SP + 'export const f = (args: string[]) => spawn("npx", ["-y", ...args], { shell: true });', errors: shellErr },
    { code: SP + WIN + 'const opts = { shell: win };\nexport const f = (x: string) => execFile("git", [x], opts, () => {});', errors: shellErr },
    { code: SP + "import { promisify } from 'node:util';\nconst run = promisify(execFile);\nexport const f = (x: string) => run('git', [x], { shell: true });", errors: shellErr },
    { code: "import * as cp from 'node:child_process';\nexport const f = (x: string) => cp.spawnSync('git', [x], { shell: '/bin/sh' });", errors: shellErr },
    { code: "export async function f(x: string) { const { execFileSync: run } = await import('child_process'); return run('npx', [x], { shell: true }); }", errors: shellErr },
    // One report per call, at the call, so a directive above it covers a
    // multi-line argv.
    {
      code: SP + 'export const f = (a: string, b: string) =>\n  spawnSync(\n    "npx",\n    [a, b],\n    { shell: true },\n  );',
      errors: [{ messageId: 'shellOption', line: 3 }],
    },
  ],
});
