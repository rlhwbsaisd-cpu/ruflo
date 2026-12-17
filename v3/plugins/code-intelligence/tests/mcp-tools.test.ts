/**
 * Code Intelligence Plugin - MCP Tools Tests
 *
 * Runs each tool handler on a small fixture project written to a temp directory,
 * with the plugin's own tool context (createToolContext) limited to that project.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  semanticSearchTool,
  architectureAnalyzeTool,
  refactorImpactTool,
  splitSuggestTool,
  learnPatternsTool,
  codeIntelligenceTools,
  toolHandlers,
  createToolContext,
} from '../src/mcp-tools.js';

let root: string;
const file = (rel: string) => path.join(root, rel);
const context = () => createToolContext({ allowedRoots: [root] });
const payload = (result: { content: Array<{ text: string }> }) => JSON.parse(result.content[0].text);

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'code-intel-tools-'));
  const write = (rel: string, body: string) => {
    fs.mkdirSync(path.dirname(file(rel)), { recursive: true });
    fs.writeFileSync(file(rel), body);
  };
  write('src/auth/login.ts', [
    "import { createSession } from './session';",
    'export async function login(username: string, password: string) {',
    '  // user login: check the password, then open a session',
    '  return createSession(username);',
    '}',
  ].join('\n'));
  write('src/auth/session.ts', 'export function createSession(user: string) {\n  return { user, openedAt: Date.now() };\n}\n');
  write('src/api/routes.ts', "import { login } from '../auth/login';\nexport const routes = { login };\n");
  write('src/config.ts', 'export const apiKey = "not-a-real-key-0123456789";\nexport const config = { apiKey, region: "eu" };\n');
  write('src/auth/login.test.ts', "import { login } from './login';\nlogin('user login test', 'pw');\n");
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe('Code Intelligence MCP Tools', () => {
  describe('Tool Registry', () => {
    const names = ['code/semantic-search', 'code/architecture-analyze', 'code/refactor-impact', 'code/split-suggest', 'code/learn-patterns'];

    it('should export all 5 tools', () => {
      expect(codeIntelligenceTools.map(t => t.name)).toEqual(names);
    });

    it('should have category code-intelligence', () => {
      for (const tool of codeIntelligenceTools) {
        expect(tool.category).toBe('code-intelligence');
      }
    });

    it('should map every tool name to its handler', () => {
      for (const tool of codeIntelligenceTools) {
        expect(toolHandlers.get(tool.name)).toBe(tool.handler);
      }
    });
  });

  describe('code/semantic-search', () => {
    it('should require a query', () => {
      expect(semanticSearchTool.inputSchema.safeParse({}).success).toBe(false);
      const parsed = semanticSearchTool.inputSchema.safeParse({ query: 'login' });
      expect(parsed.success).toBe(true);
      expect(parsed.data).toMatchObject({ searchType: 'semantic', topK: 10 });
    });

    it('should return ranked files from the given paths', async () => {
      const result = await semanticSearchTool.handler({ query: 'user login password session', scope: { paths: [root] } }, context());

      expect(result.isError).toBeUndefined();
      const data = payload(result);
      expect(data.success).toBe(true);
      expect(data.results.length).toBeGreaterThan(0);
      expect(data.results[0].filePath).toBe(file('src/auth/login.ts'));
      expect(data.totalMatches).toBe(data.results.length);
      expect(typeof data.durationMs).toBe('number');
    });

    it('should honour topK', async () => {
      const result = await semanticSearchTool.handler({ query: 'user login session', scope: { paths: [root] }, topK: 1 }, context());

      expect(payload(result).results).toHaveLength(1);
    });

    it('should leave out tests when asked', async () => {
      const result = await semanticSearchTool.handler({ query: 'user login test', scope: { paths: [root], excludeTests: true } }, context());

      const files: string[] = payload(result).results.map((r: { filePath: string }) => r.filePath);
      expect(files).not.toContain(file('src/auth/login.test.ts'));
    });

    it('should filter by language', async () => {
      const result = await semanticSearchTool.handler({ query: 'user login', scope: { paths: [root], languages: ['javascript'] } }, context());

      expect(result.isError).toBeUndefined();
      expect(payload(result).results).toEqual([]);
    });

    it('should mask secrets in search results', async () => {
      const result = await semanticSearchTool.handler({ query: 'apiKey config region', scope: { paths: [root] } }, context());

      const hit = payload(result).results.find((r: { filePath: string }) => r.filePath === file('src/config.ts'));
      expect(hit).toBeDefined();
      expect(hit.snippet).toContain('[REDACTED]');
      expect(hit.snippet).not.toContain('not-a-real-key');
      expect(hit.context).not.toContain('not-a-real-key');
    });

    it('should reject missing query', async () => {
      const result = await semanticSearchTool.handler({ topK: 10 } as never, context());

      expect(result.isError).toBe(true);
    });

    it('should reject query exceeding max length', async () => {
      const result = await semanticSearchTool.handler({ query: 'a'.repeat(5001) }, context());

      expect(result.isError).toBe(true);
    });

    it('should reject topK outside valid range', async () => {
      const result = await semanticSearchTool.handler({ query: 'test', topK: 0 }, context());

      expect(result.isError).toBe(true);
    });

    it('should reject a path outside the allowed roots', async () => {
      const result = await semanticSearchTool.handler({ query: 'login', scope: { paths: [path.dirname(root)] } }, context());

      expect(result.isError).toBe(true);
      expect(payload(result).error).toContain('outside allowed roots');
    });

    it('should reject path traversal', async () => {
      const result = await semanticSearchTool.handler({ query: 'login', scope: { paths: ['../outside'] } }, context());

      expect(result.isError).toBe(true);
      expect(payload(result).error).toContain('traversal');
    });
  });

  describe('code/architecture-analyze', () => {
    it('should analyse the dependency graph of a root path', async () => {
      const result = await architectureAnalyzeTool.handler({ rootPath: root }, context());

      expect(result.isError).toBeUndefined();
      const data = payload(result);
      expect(data.success).toBe(true);
      expect(data.analyses).toEqual(['dependency_graph', 'circular_deps', 'component_coupling']);
      expect(data.dependencyGraph.nodes.length).toBeGreaterThanOrEqual(4);
      expect(Array.isArray(data.circularDeps)).toBe(true);
      expect(Array.isArray(data.couplingMetrics)).toBe(true);
      expect(data.summary.totalFiles).toBe(data.dependencyGraph.nodes.length);
      expect(typeof data.durationMs).toBe('number');
    });

    it('should run only the requested analyses', async () => {
      const result = await architectureAnalyzeTool.handler({ rootPath: root, analysis: ['dead_code'] }, context());

      const data = payload(result);
      expect(data.analyses).toEqual(['dead_code']);
      expect(data.dependencyGraph).toBeUndefined();
      expect(Array.isArray(data.deadCode)).toBe(true);
    });

    it('should accept every output format', async () => {
      for (const outputFormat of ['json', 'graphviz', 'mermaid'] as const) {
        const result = await architectureAnalyzeTool.handler({ rootPath: root, outputFormat }, context());
        expect(result.isError).toBeUndefined();
      }
    });

    it('should reject an unknown analysis type', async () => {
      const result = await architectureAnalyzeTool.handler({ rootPath: root, analysis: ['unknown'] } as never, context());

      expect(result.isError).toBe(true);
    });

    it('should reject a root path outside the allowed roots', async () => {
      const result = await architectureAnalyzeTool.handler({ rootPath: path.dirname(root) }, context());

      expect(result.isError).toBe(true);
    });
  });

  describe('code/refactor-impact', () => {
    it('should report the impact of a change', async () => {
      const changed = file('src/auth/session.ts');
      const result = await refactorImpactTool.handler({ changes: [{ file: changed, type: 'rename' }] }, context());

      expect(result.isError).toBeUndefined();
      const data = payload(result);
      expect(data.success).toBe(true);
      expect(data.changes).toEqual([{ file: changed, type: 'rename', details: {} }]);
      expect(Array.isArray(data.impactedFiles)).toBe(true);
      expect(['low', 'medium', 'high']).toContain(data.summary.totalRisk);
      expect(Array.isArray(data.suggestedOrder)).toBe(true);
    });

    it('should reject an empty change list', async () => {
      const result = await refactorImpactTool.handler({ changes: [] }, context());

      expect(result.isError).toBe(true);
    });

    it('should reject an unknown change type', async () => {
      const result = await refactorImpactTool.handler({ changes: [{ file: file('src/config.ts'), type: 'explode' }] } as never, context());

      expect(result.isError).toBe(true);
    });

    it('should reject depth outside valid range', async () => {
      const result = await refactorImpactTool.handler({ changes: [{ file: file('src/config.ts'), type: 'move' }], depth: 11 }, context());

      expect(result.isError).toBe(true);
    });
  });

  describe('code/split-suggest', () => {
    it('should suggest modules for a path', async () => {
      const result = await splitSuggestTool.handler({ targetPath: root, targetModules: 2 }, context());

      expect(result.isError).toBeUndefined();
      const data = payload(result);
      expect(data.success).toBe(true);
      expect(data.strategy).toBe('minimize_coupling');
      expect(Array.isArray(data.modules)).toBe(true);
      expect(data.quality).toEqual(expect.objectContaining({
        totalCutWeight: expect.any(Number),
        avgCohesion: expect.any(Number),
        avgCoupling: expect.any(Number),
      }));
    });

    it('should reject missing targetPath', async () => {
      const result = await splitSuggestTool.handler({} as never, context());

      expect(result.isError).toBe(true);
    });

    it('should reject fewer than two target modules', async () => {
      const result = await splitSuggestTool.handler({ targetPath: root, targetModules: 1 }, context());

      expect(result.isError).toBe(true);
    });
  });

  describe('code/learn-patterns', () => {
    it('should learn patterns with the default scope', async () => {
      const result = await learnPatternsTool.handler({}, context());

      expect(result.isError).toBeUndefined();
      const data = payload(result);
      expect(data.success).toBe(true);
      expect(data.patternTypes).toEqual(['bug_patterns', 'refactor_patterns']);
      expect(data.summary.patternsFound).toBe(data.patterns.length);
      expect(Array.isArray(data.recommendations)).toBe(true);
    });

    it('should reject minOccurrences outside valid range', async () => {
      const result = await learnPatternsTool.handler({ minOccurrences: 0 }, context());

      expect(result.isError).toBe(true);
    });

    it('should reject an unknown pattern type', async () => {
      const result = await learnPatternsTool.handler({ patternTypes: ['style_patterns'] } as never, context());

      expect(result.isError).toBe(true);
    });
  });

  describe('Error Handling', () => {
    it('should mark failures with isError and explain them', async () => {
      const result = await semanticSearchTool.handler({ query: '' }, context());

      expect(result.isError).toBe(true);
      const data = payload(result);
      expect(data.success).toBe(false);
      expect(typeof data.error).toBe('string');
      expect(typeof data.durationMs).toBe('number');
    });
  });
});
