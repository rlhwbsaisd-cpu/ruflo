/**
 * V3 Claude-Flow Vitest Configuration
 *
 * London School TDD Configuration
 * - Mock-first testing approach
 * - Behavior verification over state testing
 * - Clear isolation between units
 */
import { defineConfig } from 'vitest/config';
import path from 'path';

// Quarantine: files that fail on main once the whole suite actually runs. Until
// the collection and pool fixes below, CI never reached them (it stopped after
// 7-9 files), so these are not new regressions; they were invisible. Each is
// excluded by name so the rest of the suite gates again. Remove an entry when it
// passes.
//
// Triaged per file 2026-12-17: 16 of the 20 entries pass under this config in
// a full run and were removed (12 needed a fix; the rest had been fixed since),
// and mods-guidance-e2e moved to the permanent excludes below. The three left
// fail only on a CI runner, under conditions not reproduced locally: each
// passes under this config run alone (Windows, Node 24).
const KNOWN_FAILING = [
  // Tests time out (30 s) on a cold CI runner: 2 of 47 and 10 of 31 failed.
  // Every bank in them uses mock embeddings, and both files finish in about
  // 1 s locally; what is slow on the runner has not been identified.
  '@claude-flow/hooks/src/__tests__/guidance-provider.test.ts',
  '@claude-flow/hooks/src/__tests__/reasoningbank.test.ts',
  // Spawns the real CLI from the worker; `spawnSync node ENOMEM` on every attempt in the
  // full parallel suite on a CI runner (runs 38290339354, 38291176206), passes alone.
  // ci.yml's ratchet (two workers) runs it as well.
  '@claude-flow/cli/__tests__/hive-mind-real-cli-auth.test.ts',
];

// The quarantine above is a debt, not a permanent exclusion. After this date the
// config refuses to load, so the list has to be triaged (fix a file and delete
// its entry, or renew the date with a reason) instead of quietly hiding failures.
//
// Renewed 2026-12-17, after the per-file triage above: the three remaining
// entries need a CI run to reproduce. Do not add entries. Remove each one as it
// is fixed, and re-evaluate this date before 2027-02-15.
const KNOWN_FAILING_EXPIRES = '2027-02-15';
if (new Date().toISOString().slice(0, 10) > KNOWN_FAILING_EXPIRES) {
  throw new Error(
    `v3/vitest.config.ts: the KNOWN_FAILING quarantine expired on ${KNOWN_FAILING_EXPIRES}. Triage the listed files (fix and remove, or renew the date with a reason).`,
  );
}

export default defineConfig({
  test: {
    // Test environment
    environment: 'node',

    // Global test setup
    setupFiles: ['./__tests__/setup.ts'],

    // Include patterns
    include: [
      '__tests__/**/*.test.ts',
      '__tests__/**/*.spec.ts',
      '@claude-flow/**/__tests__/**/*.test.ts',
      '@claude-flow/**/__tests__/**/*.spec.ts',
      'mcp/__tests__/**/*.test.ts',
      'mcp/__tests__/**/*.spec.ts',
      // @claude-flow/shared keeps its specs beside the source (the EventStore
      // snapshot regression for #3865 among them); no other config collects them.
      '@claude-flow/shared/src/**/*.test.ts',
    ],

    // Exclude patterns. These must match at any depth: pnpm links every workspace
    // package into its dependents' node_modules, so a bare 'node_modules' let the
    // '@claude-flow/**' globs collect the same files again through those links
    // (3,228 files collected, 608 distinct).
    exclude: [
      '**/node_modules/**',
      '**/dist/**',
      '**/.git/**',
      // node:test files (run with `npx tsx --test`), not vitest suites: vitest
      // executes their top level and then reports "No test suite found".
      '__tests__/appliance/**',
      // The real-binary tier (ADR-504) needs the `claude` binary; its own CI job runs it.
      '@claude-flow/cli/__tests__/real-binary/**',
      // ADR-447 needs the CLI config's compiler and source aliases;
      // .github/workflows/mod-guidance.yml runs it with that config.
      '@claude-flow/cli/__tests__/mods/mods-guidance-e2e.test.ts',
      ...KNOWN_FAILING,
    ],

    // Coverage configuration - London School targets
    coverage: {
      enabled: true,
      provider: 'v8',
      reporter: ['text', 'json', 'html', 'lcov'],
      reportsDirectory: './__tests__/coverage',

      // Coverage thresholds disabled for alpha (London School TDD uses mocks)
      // TODO: Re-enable for stable release with proper coverage instrumentation
      // thresholds: {
      //   lines: 60,
      //   functions: 60,
      //   branches: 50,
      //   statements: 60,
      // },

      // Files to include in coverage
      include: [
        'src/**/*.ts',
        'modules/**/*.ts',
      ],

      // Files to exclude from coverage
      exclude: [
        '**/*.d.ts',
        '**/*.test.ts',
        '**/*.spec.ts',
        '**/index.ts',
        '**/__tests__/**',
        '**/fixtures/**',
        '**/mocks/**',
      ],
    },

    // Mock configuration for London School approach
    mockReset: true,
    clearMocks: true,
    restoreMocks: true,

    // Timeout for async operations.
    // Bumped from 10s → 30s because CI runners cold-load HuggingFace models
    // and ONNX runtimes that take 5-20s on first call, causing timeout
    // failures in guidance-provider and reasoningbank tests. Local runs
    // with cached models still finish in <1s; the headroom only matters
    // on cold environments.
    testTimeout: 30000,
    hookTimeout: 30000,

    // Reporter configuration
    reporters: ['default'],

    // Parallel execution: 'forks', one child process per test file.
    // Four files pass and then segfault (exit 139) when run alone under
    // 'threads': bug-cluster-2219-2226, mcp-tools-deep, neural-package-bridge
    // and sona-embeddings-validation. Each loads native bindings (onnxruntime /
    // ruvector / agentic-flow); the crash comes after their results, consistent
    // with a native finalizer at teardown. Under 'threads' that teardown happens
    // mid-suite and kills the whole vitest process: in CI the suite stopped
    // after 7-9 files with no summary. Under 'forks' it runs to its summary.
    // The earlier concern that forks turn module-load rejections into 'No test
    // suite found' no longer reproduces on vitest 4. Forks also allow
    // process.chdir(), which the old router-bandit poolMatchGlobs entry (an
    // option vitest 4 removed, along with poolOptions) existed for.
    pool: 'forks',

    // Globals for easier testing
    globals: true,

    // Type checking disabled - it.each syntax not supported in type testing
    // Use separate `npm run typecheck` for type validation
    typecheck: {
      enabled: false,
    },
  },

  // Path aliases for clean imports
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      '@tests': path.resolve(__dirname, './__tests__'),
      '@fixtures': path.resolve(__dirname, './__tests__/fixtures'),
      '@helpers': path.resolve(__dirname, './__tests__/helpers'),
      '@mocks': path.resolve(__dirname, './__tests__/mocks'),
      '@security': path.resolve(__dirname, './modules/security'),
      '@memory': path.resolve(__dirname, './modules/memory'),
      '@swarm': path.resolve(__dirname, './modules/swarm'),
      '@core': path.resolve(__dirname, './modules/core'),
    },
  },
});
