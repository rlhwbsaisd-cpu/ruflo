/**
 * Pins scripts/eslint-rules/no-dynamic-shell-command.js, the rule `npm run lint`
 * enforces on src/ (#1558, CRIT-02): exec/execSync, and promisified or aliased
 * copies of them, must get a fixed command string, because they run it through
 * a shell. Fixed text may come from a const, a ternary or a template literal of
 * fixed text; a function that merely happens to be called `exec` is not checked.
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
  ],
});
