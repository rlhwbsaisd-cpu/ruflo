// ESLint 8 config for the root's own JavaScript: bin/ (published with the
// `claude-flow` package), scripts/ (CI gates and release tooling) and tests/.
// `npm run lint` loads it with --no-eslintrc, so it reaches nothing else; a
// root .eslintrc would cascade into v3/, where espree cannot parse the .ts
// sources. Package TypeScript is checked by tsc in v3-ci.yml instead.
//
// Every finding blocks CI. A pattern that is deliberate (an ANSI regex, say)
// gets an eslint-disable-next-line comment that says why, not a weaker rule.
module.exports = {
  root: true,
  extends: 'eslint:recommended',
  env: { node: true, es2022: true },
  parserOptions: { ecmaVersion: 'latest', sourceType: 'module' },
  rules: {
    'no-empty': ['error', { allowEmptyCatch: true }],
    // `const { drop: _, ...rest } = obj` is how a key is left out.
    'no-unused-vars': ['error', { ignoreRestSiblings: true }],
  },
  overrides: [{ files: ['*.cjs'], parserOptions: { sourceType: 'script' } }],
};
