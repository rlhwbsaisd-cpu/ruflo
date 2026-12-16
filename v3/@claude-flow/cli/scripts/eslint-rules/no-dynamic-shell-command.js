'use strict';
// ESLint 8 rule, loaded by `npm run lint` through --rulesdir (ESLint loads
// only .js files from there with require(), hence the package.json beside it
// that makes this directory CommonJS inside an ESM package).
//
// A runtime value that reaches a shell command line can inject commands
// (#1558, CRIT-02). Two child_process paths build such a line:
//   - exec and execSync always hand their command string to a shell;
//   - spawn, spawnSync, execFile and execFileSync do when given a `shell`
//     option (often `process.platform === 'win32'`, to reach a .cmd shim),
//     joining the command and its arguments with spaces.
// This rule fails a call on either path, also through a promisified or aliased
// copy, unless every part of that command line is fixed text: a string
// literal, a template literal or `+` join of fixed text, a ternary whose two
// branches are fixed text, or a const initialised with fixed text (for an
// argv array, a const array of fixed text). Anything else needs an argv array
// and no shell. The `shell` option is seen when the options object is written
// inline or held in a const; one that arrives through a spread is not.

const CHILD_PROCESS = new Set(['child_process', 'node:child_process']);
const KINDS = new Map([
  ['exec', 'shell'], ['execSync', 'shell'],
  ['spawn', 'argv'], ['spawnSync', 'argv'], ['execFile', 'argv'], ['execFileSync', 'argv'],
]);
const TS_WRAPPERS = new Set(['TSAsExpression', 'TSNonNullExpression', 'TSSatisfiesExpression', 'TSTypeAssertion']);

const unwrapTs = (node) => {
  while (node && TS_WRAPPERS.has(node.type)) node = node.expression;
  return node;
};

const keyName = (key) => (key.type === 'Identifier' ? key.name : key.type === 'Literal' ? String(key.value) : null);

/** `import('child_process')`, `await import(...)` or `require('child_process')`. */
function isChildProcessModule(node) {
  node = unwrapTs(node);
  if (node && node.type === 'AwaitExpression') node = unwrapTs(node.argument);
  if (!node) return false;
  if (node.type === 'ImportExpression') return node.source.type === 'Literal' && CHILD_PROCESS.has(node.source.value);
  return (
    node.type === 'CallExpression' &&
    node.callee.type === 'Identifier' &&
    node.callee.name === 'require' &&
    node.arguments.length === 1 &&
    node.arguments[0].type === 'Literal' &&
    CHILD_PROCESS.has(node.arguments[0].value)
  );
}

const isPromisify = (callee) =>
  (callee.type === 'Identifier' && callee.name === 'promisify') ||
  (callee.type === 'MemberExpression' && !callee.computed && callee.property.name === 'promisify');

const FIX = '(#1558, CRIT-02).';

module.exports = {
  meta: {
    type: 'problem',
    docs: { description: 'Require fixed text in every child_process command line that a shell parses' },
    schema: [],
    messages: {
      dynamic:
        '{{name}} runs its command through a shell, so the command must be fixed text. ' +
        'Pass runtime values as an argv array to execFile, execFileSync or spawn (no shell), ' +
        'or use SafeExecutor from @claude-flow/security ' + FIX,
      shellOption:
        '{{name}} with the shell option joins its command and arguments into one shell command line, ' +
        'so each must be fixed text, and `{{part}}` is not. Leave the shell off; for a Windows .cmd shim, spawn the program ' +
        'behind it (resolveNpxLaunch in src/runtime/browser-command.ts does this for npx) ' + FIX,
    },
  },

  create(context) {
    const sourceCode = context.sourceCode ?? context.getSourceCode();
    const fnKinds = new Map(); // variable -> 'shell' | 'argv', for child_process functions and copies
    const modules = new Set(); // variables bound to the child_process module itself
    const calls = [];

    const declared = (node) => sourceCode.getDeclaredVariables(node);
    const resolve = (id) => {
      for (let scope = sourceCode.getScope(id); scope; scope = scope.upper) {
        const variable = scope.set.get(id.name);
        if (variable) return variable;
      }
      return null;
    };
    /** The initialiser of a `const x = ...` that `id` refers to, or null. */
    const constInit = (id, seen) => {
      const variable = resolve(id);
      if (!variable || seen.has(variable) || variable.defs.length !== 1) return null;
      const def = variable.defs[0];
      if (def.type !== 'Variable' || def.parent.kind !== 'const') return null;
      if (def.node.id.type !== 'Identifier' || !def.node.init) return null;
      seen.add(variable);
      return def.node.init;
    };

    /** 'shell' for exec/execSync, 'argv' for spawn/execFile and kin, else null. */
    function kindOf(node) {
      node = unwrapTs(node);
      if (!node) return null;
      if (node.type === 'Identifier') return fnKinds.get(resolve(node)) ?? null;
      if (node.type === 'MemberExpression' && !node.computed && KINDS.has(node.property.name)) {
        const object = unwrapTs(node.object);
        const fromModule = object.type === 'Identifier' ? modules.has(resolve(object)) : isChildProcessModule(object);
        return fromModule ? KINDS.get(node.property.name) : null;
      }
      return null;
    }

    function isFixedText(node, seen = new Set()) {
      node = unwrapTs(node);
      if (!node) return false;
      switch (node.type) {
        case 'Literal':
          return typeof node.value === 'string';
        case 'TemplateLiteral':
          return node.expressions.every((e) => isFixedText(e, seen));
        case 'BinaryExpression':
          return node.operator === '+' && isFixedText(node.left, seen) && isFixedText(node.right, seen);
        case 'ConditionalExpression':
          return isFixedText(node.consequent, seen) && isFixedText(node.alternate, seen);
        case 'Identifier': {
          const init = constInit(node, seen);
          return init !== null && isFixedText(init, seen);
        }
        default:
          return false;
      }
    }

    /** The first part of an argv array that is not fixed text, or null if all are. */
    function dynamicArgv(node, seen = new Set()) {
      const array = unwrapTs(node);
      if (array && array.type === 'Identifier') {
        const init = constInit(array, seen);
        return init === null ? node : dynamicArgv(init, seen);
      }
      if (!array || array.type !== 'ArrayExpression') return node;
      for (const el of array.elements) {
        if (!el) continue;
        const bad = el.type === 'SpreadElement' ? dynamicArgv(el.argument, seen) : isFixedText(el, seen) ? null : el;
        if (bad) return bad;
      }
      return null;
    }

    const asObject = (node) => {
      node = unwrapTs(node);
      if (node && node.type === 'Identifier') node = unwrapTs(constInit(node, new Set()));
      return node && node.type === 'ObjectExpression' ? node : null;
    };

    /** True when the options object sets `shell` to anything but false/undefined. */
    function usesShell(call) {
      const options = call.arguments.slice(1).map(asObject).find(Boolean);
      const prop = options?.properties.find((p) => p.type === 'Property' && !p.computed && keyName(p.key) === 'shell');
      if (!prop) return false;
      const value = unwrapTs(prop.value);
      if (value.type === 'Literal' && value.value === false) return false;
      return !(value.type === 'Identifier' && value.name === 'undefined');
    }

    const track = (node, name, kind) => {
      const variable = declared(node).find((v) => v.name === name);
      if (!variable) return;
      if (kind === 'module') modules.add(variable);
      else fnKinds.set(variable, kind);
    };

    return {
      ImportDeclaration(node) {
        if (!CHILD_PROCESS.has(node.source.value) || node.importKind === 'type') return;
        for (const spec of node.specifiers) {
          if (spec.type === 'ImportSpecifier') {
            const kind = KINDS.get(keyName(spec.imported));
            if (kind && spec.importKind !== 'type') track(spec, spec.local.name, kind);
          } else {
            track(spec, spec.local.name, 'module'); // * as cp, or the default import
          }
        }
      },

      VariableDeclarator(node) {
        const init = unwrapTs(node.init);
        if (!init) return;
        if (isChildProcessModule(init) || (init.type === 'Identifier' && modules.has(resolve(init)))) {
          if (node.id.type === 'Identifier') {
            track(node, node.id.name, 'module');
          } else if (node.id.type === 'ObjectPattern') {
            for (const prop of node.id.properties) {
              const kind = prop.type === 'Property' && !prop.computed ? KINDS.get(keyName(prop.key)) : undefined;
              if (!kind) continue;
              const target = prop.value.type === 'AssignmentPattern' ? prop.value.left : prop.value;
              if (target.type === 'Identifier') track(node, target.name, kind);
            }
          }
          return;
        }
        if (node.id.type !== 'Identifier') return;
        // `const run = execSync`, or `const execAsync = promisify(exec)`: the
        // promisified form takes the same arguments, minus the callback.
        const source = init.type === 'CallExpression' && isPromisify(init.callee) ? init.arguments[0] : init;
        const kind = kindOf(source);
        if (kind) track(node, node.id.name, kind);
      },

      CallExpression(node) {
        calls.push(node);
      },

      // Calls are judged once every binding is known: a function body may
      // call a promisified copy that is declared further down the file.
      'Program:exit'() {
        for (const call of calls) {
          const kind = kindOf(call.callee);
          if (!kind || (kind === 'argv' && !usesShell(call))) continue;
          const [command, argv] = call.arguments;
          let bad = command && command.type !== 'SpreadElement' && isFixedText(command) ? null : command ?? call;
          if (!bad && kind === 'argv' && argv && !asObject(argv)) bad = dynamicArgv(argv);
          if (!bad) continue;
          // Reported at the call, so one eslint-disable-next-line above it
          // covers the call however its arguments are laid out.
          const part = sourceCode.getText(bad).replace(/\s+/g, ' ');
          context.report({
            node: call,
            loc: call.callee.loc,
            messageId: kind === 'shell' ? 'dynamic' : 'shellOption',
            data: { name: sourceCode.getText(call.callee), part: part.length > 60 ? `${part.slice(0, 57)}...` : part },
          });
        }
      },
    };
  },
};
