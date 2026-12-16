// ESLint 8 config for the root's own JavaScript: bin/ (published with the
// `claude-flow` package), scripts/ (CI gates and release tooling) and tests/.
// `npm run lint` loads it with --no-eslintrc, so it reaches nothing else; a
// root .eslintrc would cascade into v3/, where espree cannot parse the .ts
// sources. Package TypeScript is checked by tsc in v3-ci.yml instead.
//
// Errors block CI. The rules set to "warn" flagged only existing debt or
// deliberate patterns when this was added: unused bindings, the
// `(m || [, ''])[1]` regex fallback, ANSI and invisible-character regexes,
// and one async promise executor in an e2e harness. They stay visible in the
// verification pipeline's eslint-report.json without failing the build.
module.exports = {
  root: true,
  extends: 'eslint:recommended',
  env: { node: true, es2022: true },
  parserOptions: { ecmaVersion: 'latest', sourceType: 'module' },
  rules: {
    'no-empty': ['error', { allowEmptyCatch: true }],
    'no-unused-vars': 'warn',
    'no-sparse-arrays': 'warn',
    'no-useless-escape': 'warn',
    'no-control-regex': 'warn',
    'no-misleading-character-class': 'warn',
    'no-async-promise-executor': 'warn',
  },
  overrides: [{ files: ['*.cjs'], parserOptions: { sourceType: 'script' } }],
};
