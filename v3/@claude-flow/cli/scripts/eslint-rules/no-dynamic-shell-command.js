'use strict';
// ESLint 8 rule, loaded by `npm run lint` through --rulesdir (ESLint loads
// only .js files from there with require(), hence the package.json beside it
// that makes this directory CommonJS inside an ESM package).
//
// child_process.exec and execSync hand their command string to a shell, so a
// runtime value in that string can inject commands (#1558, CRIT-02). This rule
// fails any call to them, or to a promisified or aliased copy, whose command is
// not fixed text. Fixed text is a string literal, a template literal or `+`
// join of fixed text, a ternary whose two branches are fixed text, or a const
// initialised with fixed text. Anything else needs an argv array instead.

const CHILD_PROCESS = new Set(['child_process', 'node:child_process']);
const SHELL_FNS = new Set(['exec', 'execSync']);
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

module.exports = {
  meta: {
    type: 'problem',
    docs: { description: 'Require a fixed command string for child_process.exec and execSync, which run it through a shell' },
    schema: [],
    messages: {
      dynamic:
        '{{name}} runs its command through a shell, so the command must be fixed text. ' +
        'Pass runtime values as an argv array to execFile, execFileSync or spawn (no shell), ' +
        'or use SafeExecutor from @claude-flow/security (#1558, CRIT-02).',
    },
  },

  create(context) {
    const sourceCode = context.sourceCode ?? context.getSourceCode();
    const shellFns = new Set(); // variables bound to exec/execSync or a copy of one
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

    /** Does `node` evaluate to exec/execSync (or a tracked copy)? */
    function isShellFn(node) {
      node = unwrapTs(node);
      if (!node) return false;
      if (node.type === 'Identifier') return shellFns.has(resolve(node));
      if (node.type === 'MemberExpression' && !node.computed && SHELL_FNS.has(node.property.name)) {
        let object = unwrapTs(node.object);
        if (object.type === 'Identifier') return modules.has(resolve(object));
        return isChildProcessModule(object);
      }
      return false;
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
          const variable = resolve(node);
          if (!variable || seen.has(variable) || variable.defs.length !== 1) return false;
          const def = variable.defs[0];
          if (def.type !== 'Variable' || def.parent.kind !== 'const') return false;
          if (def.node.id.type !== 'Identifier' || !def.node.init) return false;
          seen.add(variable);
          return isFixedText(def.node.init, seen);
        }
        default:
          return false;
      }
    }

    const addByName = (node, name, set) => {
      const variable = declared(node).find((v) => v.name === name);
      if (variable) set.add(variable);
    };

    return {
      ImportDeclaration(node) {
        if (!CHILD_PROCESS.has(node.source.value) || node.importKind === 'type') return;
        for (const spec of node.specifiers) {
          if (spec.type === 'ImportSpecifier') {
            if (spec.importKind !== 'type' && SHELL_FNS.has(keyName(spec.imported))) {
              declared(spec).forEach((v) => shellFns.add(v));
            }
          } else {
            declared(spec).forEach((v) => modules.add(v)); // * as cp, or the default import
          }
        }
      },

      VariableDeclarator(node) {
        const init = unwrapTs(node.init);
        if (!init) return;
        const fromModule =
          isChildProcessModule(init) || (init.type === 'Identifier' && modules.has(resolve(init)));
        if (fromModule) {
          if (node.id.type === 'Identifier') {
            addByName(node, node.id.name, modules);
          } else if (node.id.type === 'ObjectPattern') {
            for (const prop of node.id.properties) {
              if (prop.type !== 'Property' || prop.computed || !SHELL_FNS.has(keyName(prop.key))) continue;
              const target = prop.value.type === 'AssignmentPattern' ? prop.value.left : prop.value;
              if (target.type === 'Identifier') addByName(node, target.name, shellFns);
            }
          }
          return;
        }
        if (node.id.type !== 'Identifier') return;
        // `const run = execSync`, or `const execAsync = promisify(exec)`
        // (the promisified form takes the same command string first).
        const promisified =
          init.type === 'CallExpression' &&
          ((init.callee.type === 'Identifier' && init.callee.name === 'promisify') ||
            (init.callee.type === 'MemberExpression' && !init.callee.computed && init.callee.property.name === 'promisify')) &&
          isShellFn(init.arguments[0]);
        if (promisified || isShellFn(init)) addByName(node, node.id.name, shellFns);
      },

      CallExpression(node) {
        calls.push(node);
      },

      // Calls are judged once every binding is known: a function body may
      // call a promisified copy that is declared further down the file.
      'Program:exit'() {
        for (const call of calls) {
          if (!isShellFn(call.callee)) continue;
          const command = call.arguments[0];
          if (command && command.type !== 'SpreadElement' && isFixedText(command)) continue;
          context.report({ node: command ?? call, messageId: 'dynamic', data: { name: sourceCode.getText(call.callee) } });
        }
      },
    };
  },
};
