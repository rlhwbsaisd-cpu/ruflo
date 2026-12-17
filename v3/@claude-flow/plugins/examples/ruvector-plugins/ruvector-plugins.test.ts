/**
 * RuVector Plugins Test Suite
 *
 * Tests for all RuVector-powered plugins.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { HookEvent } from '../../src/index.js';
import type {
  ReasoningTrajectory,
  ReasoningStep,
  CodeChunk,
  CodeSearchResult,
  LearningPattern,
  AdaptationResult,
  Intent,
  IntentHandler,
  RouteResult,
  ToolUsagePattern,
  ToolSequence,
  OptimizationSuggestion,
  HookPattern,
  PatternMatch,
  HookRecommendation,
} from './index.js';

// Type tests for ReasoningBank
describe('ReasoningBank Types', () => {
  it('should have correct ReasoningStep structure', () => {
    const step: ReasoningStep = {
      thought: 'Analyzing the problem',
      action: 'Search for patterns',
      observation: 'Found matching patterns',
      reward: 0.8,
    };

    expect(step.thought).toBeDefined();
    expect(step.action).toBeDefined();
    expect(step.observation).toBeDefined();
    expect(typeof step.reward).toBe('number');
  });

  it('should have correct ReasoningTrajectory structure', () => {
    const trajectory: ReasoningTrajectory = {
      id: 'traj-001',
      task: 'Debug authentication flow',
      steps: [
        {
          thought: 'Check auth middleware',
          action: 'Read auth.ts',
          observation: 'Found token validation issue',
          reward: 0.9,
        },
      ],
      outcome: 'success',
      totalReward: 0.9,
      timestamp: Date.now(),
      metadata: { category: 'debugging' },
    };

    expect(trajectory.id).toBe('traj-001');
    expect(trajectory.outcome).toBe('success');
    expect(trajectory.steps.length).toBe(1);
  });

  it('should allow optional metadata', () => {
    const trajectory: ReasoningTrajectory = {
      id: 'traj-002',
      task: 'Simple task',
      steps: [],
      outcome: 'success',
      totalReward: 1.0,
      timestamp: Date.now(),
    };

    expect(trajectory.metadata).toBeUndefined();
  });
});

// Type tests for SemanticCodeSearch
describe('SemanticCodeSearch Types', () => {
  it('should have correct CodeChunk structure', () => {
    const chunk: CodeChunk = {
      id: 'chunk-001',
      content: 'function hello() { return "world"; }',
      filePath: '/src/utils.ts',
      startLine: 10,
      endLine: 12,
      language: 'typescript',
      symbols: ['hello'],
    };

    expect(chunk.id).toBe('chunk-001');
    expect(chunk.language).toBe('typescript');
    expect(chunk.symbols).toContain('hello');
  });

  it('should have correct CodeSearchResult structure', () => {
    const result: CodeSearchResult = {
      chunk: {
        id: 'chunk-002',
        content: 'class UserService {}',
        filePath: '/src/services/user.ts',
        startLine: 1,
        endLine: 50,
        language: 'typescript',
        symbols: ['UserService'],
      },
      score: 0.95,
      highlights: ['UserService'],
    };

    expect(result.score).toBeGreaterThan(0);
    expect(result.chunk.symbols).toContain('UserService');
  });

  it('should allow optional symbols and metadata', () => {
    const chunk: CodeChunk = {
      id: 'chunk-003',
      content: '# Comment only',
      filePath: '/src/config.py',
      startLine: 1,
      endLine: 1,
      language: 'python',
    };

    expect(chunk.symbols).toBeUndefined();
  });
});

// Type tests for SONA Learning
describe('SONALearning Types', () => {
  it('should have correct LearningPattern structure', () => {
    const pattern: LearningPattern = {
      id: 'pattern-001',
      category: 'code-review',
      input: 'Review this function for bugs',
      output: 'Found null pointer dereference',
      embedding: new Float32Array([0.1, 0.2, 0.3]),
      adapterId: 'adapter-001',
      quality: 0.92,
      usageCount: 15,
      lastUsed: Date.now(),
    };

    expect(pattern.category).toBe('code-review');
    expect(pattern.quality).toBeGreaterThan(0.9);
    expect(pattern.embedding).toBeInstanceOf(Float32Array);
  });

  it('should have correct AdaptationResult structure', () => {
    const result: AdaptationResult = {
      patternId: 'pattern-002',
      adapterId: 'adapter-002',
      improvement: 0.15,
      newQuality: 0.87,
      latencyMs: 0.05,
    };

    expect(result.improvement).toBeGreaterThan(0);
    expect(result.latencyMs).toBeLessThan(1);
  });
});

// Type tests for Intent Router
describe('IntentRouter Types', () => {
  it('should have correct Intent structure', () => {
    const intent: Intent = {
      id: 'intent-coding',
      name: 'coding',
      description: 'Code writing and implementation',
      examples: [
        'Write a function to sort an array',
        'Implement the login feature',
        'Create a new component',
      ],
      priority: 1,
    };

    expect(intent.examples.length).toBeGreaterThan(0);
    expect(intent.priority).toBe(1);
  });

  it('should have correct IntentHandler structure', () => {
    const handler: IntentHandler = {
      intentId: 'intent-coding',
      agentType: 'coder',
      tools: ['Edit', 'Write', 'Read'],
      confidence: 0.95,
    };

    expect(handler.tools).toContain('Edit');
    expect(handler.confidence).toBeGreaterThan(0.9);
  });

  it('should have correct RouteResult structure', () => {
    const result: RouteResult = {
      intent: {
        id: 'intent-testing',
        name: 'testing',
        description: 'Testing and validation',
        examples: ['Write tests', 'Run test suite'],
        priority: 2,
      },
      handler: {
        intentId: 'intent-testing',
        agentType: 'tester',
        tools: ['Bash', 'Read'],
        confidence: 0.88,
      },
      confidence: 0.88,
      alternatives: [],
    };

    expect(result.handler.agentType).toBe('tester');
  });
});

// Type tests for MCP Tool Optimizer
describe('MCPToolOptimizer Types', () => {
  it('should have correct ToolUsagePattern structure', () => {
    const pattern: ToolUsagePattern = {
      id: 'usage-001',
      toolSequence: ['Read', 'Edit', 'Bash'],
      context: 'fixing-bug',
      successRate: 0.92,
      avgDuration: 5000,
      usageCount: 50,
    };

    expect(pattern.toolSequence).toHaveLength(3);
    expect(pattern.successRate).toBeGreaterThan(0.9);
  });

  it('should have correct ToolSequence structure', () => {
    const sequence: ToolSequence = {
      tools: ['Glob', 'Grep', 'Read'],
      confidence: 0.85,
      reasoning: 'Search, then filter, then read details',
    };

    expect(sequence.tools[0]).toBe('Glob');
    expect(sequence.reasoning).toBeDefined();
  });

  it('should have correct OptimizationSuggestion structure', () => {
    const suggestion: OptimizationSuggestion = {
      currentSequence: ['Read', 'Read', 'Read'],
      suggestedSequence: ['Glob', 'Read'],
      expectedImprovement: 0.3,
      reasoning: 'Use Glob to find files first, then Read targeted files',
    };

    expect(suggestion.expectedImprovement).toBeGreaterThan(0);
    expect(suggestion.suggestedSequence.length).toBeLessThan(
      suggestion.currentSequence.length
    );
  });
});

// Type tests for Hook Pattern Library
describe('HookPatternLibrary Types', () => {
  it('should have correct HookPattern structure', () => {
    const pattern: HookPattern = {
      id: 'hook-format-ts',
      filePattern: '*.ts',
      operation: 'save',
      hookType: 'pre',
      command: 'prettier --write',
      successRate: 0.98,
      usageCount: 200,
    };

    expect(pattern.hookType).toBe('pre');
    expect(pattern.successRate).toBeGreaterThan(0.95);
  });

  it('should have correct PatternMatch structure', () => {
    const match: PatternMatch = {
      pattern: {
        id: 'hook-lint',
        filePattern: '*.js',
        operation: 'commit',
        hookType: 'pre',
        command: 'eslint --fix',
        successRate: 0.95,
        usageCount: 100,
      },
      score: 0.92,
      reasoning: 'High success rate for JavaScript linting',
    };

    expect(match.score).toBeGreaterThan(0.9);
    expect(match.reasoning).toBeDefined();
  });

  it('should have correct HookRecommendation structure', () => {
    const recommendation: HookRecommendation = {
      filePath: '/src/app.tsx',
      operation: 'save',
      recommendations: [
        {
          pattern: {
            id: 'hook-format-tsx',
            filePattern: '*.tsx',
            operation: 'save',
            hookType: 'pre',
            command: 'prettier --write',
            successRate: 0.97,
            usageCount: 150,
          },
          score: 0.95,
          reasoning: 'TSX files benefit from auto-formatting',
        },
      ],
      confidence: 0.95,
    };

    expect(recommendation.recommendations.length).toBeGreaterThan(0);
    expect(recommendation.confidence).toBeGreaterThan(0.9);
  });
});

// Integration type tests
describe('Plugin Integration Types', () => {
  it('should export all plugin types', async () => {
    // Dynamic import to verify exports work
    const exports = await import('./index.js');

    expect(exports.reasoningBankPlugin).toBeDefined();
    expect(exports.semanticCodeSearchPlugin).toBeDefined();
    expect(exports.sonaLearningPlugin).toBeDefined();
    expect(exports.intentRouterPlugin).toBeDefined();
    expect(exports.mcpToolOptimizerPlugin).toBeDefined();
    expect(exports.hookPatternLibraryPlugin).toBeDefined();
    expect(exports.registerAllRuVectorPlugins).toBeDefined();
  });

  it('should export all class instances', async () => {
    const exports = await import('./index.js');

    expect(exports.ReasoningBank).toBeDefined();
    expect(exports.SemanticCodeSearch).toBeDefined();
    expect(exports.SONALearning).toBeDefined();
    expect(exports.IntentRouter).toBeDefined();
    expect(exports.MCPToolOptimizer).toBeDefined();
    expect(exports.HookPatternLibrary).toBeDefined();
  });
});

// The plugins as the PluginBuilder SDK builds them: metadata (name, version, tags),
// registerMCPTools() and registerHooks().
type PluginName =
  | 'reasoningBankPlugin'
  | 'semanticCodeSearchPlugin'
  | 'sonaLearningPlugin'
  | 'intentRouterPlugin'
  | 'mcpToolOptimizerPlugin'
  | 'hookPatternLibraryPlugin';

interface PluginExpectations {
  plugin: PluginName;
  name: string;
  tags: string[];
  tools: string[];
  hooks: HookEvent[];
}

const plugins: PluginExpectations[] = [
  {
    plugin: 'reasoningBankPlugin',
    name: 'reasoning-bank',
    tags: ['reasoning', 'learning'],
    tools: ['reasoning-store', 'reasoning-retrieve', 'reasoning-judge', 'reasoning-distill', 'reasoning-stats'],
    hooks: [HookEvent.PostTaskComplete],
  },
  {
    plugin: 'semanticCodeSearchPlugin',
    name: 'semantic-code-search',
    tags: ['search', 'code'],
    tools: ['code-index', 'code-search', 'code-similar', 'code-stats'],
    hooks: [HookEvent.PostFileWrite],
  },
  {
    plugin: 'sonaLearningPlugin',
    name: 'sona-learning',
    tags: ['learning', 'adaptation'],
    tools: ['sona-learn', 'sona-retrieve', 'sona-feedback', 'sona-stats'],
    hooks: [HookEvent.PostTaskComplete],
  },
  {
    plugin: 'intentRouterPlugin',
    name: 'intent-router',
    tags: ['routing'],
    tools: ['intent-route', 'intent-register', 'intent-stats'],
    hooks: [HookEvent.PreTaskExecute],
  },
  {
    plugin: 'mcpToolOptimizerPlugin',
    name: 'mcp-tool-optimizer',
    tags: ['optimization'],
    tools: ['tool-optimize', 'tool-suggest-next', 'tool-stats'],
    hooks: [HookEvent.PostToolUse, HookEvent.PostTaskComplete],
  },
  {
    plugin: 'hookPatternLibraryPlugin',
    name: 'hook-pattern-library',
    tags: ['hooks', 'patterns'],
    tools: ['hook-recommend', 'hook-record', 'hook-stats'],
    hooks: [HookEvent.PostToolUse],
  },
];

async function load(plugin: PluginName) {
  const exports = await import('./index.js');
  return exports[plugin];
}

describe.each(plugins)('$plugin', ({ plugin, name, tags, tools, hooks }) => {
  it('should have its metadata', async () => {
    const { metadata } = await load(plugin);

    expect(metadata.name).toBe(name);
    expect(metadata.version).toMatch(/^\d+\.\d+\.\d+/);
    expect(metadata.description).toBeTruthy();
    expect(metadata.tags).toEqual(expect.arrayContaining(['ruvector', ...tags]));
  });

  it('should define its MCP tools, each with a schema and a handler', async () => {
    const definitions = (await load(plugin)).registerMCPTools?.() ?? [];

    expect(definitions.map((tool) => tool.name)).toEqual(tools);
    for (const tool of definitions) {
      expect(tool.inputSchema.type).toBe('object');
      expect(typeof tool.handler).toBe('function');
    }
  });

  it('should define its hooks, each on an event HookEvent defines', async () => {
    const definitions = (await load(plugin)).registerHooks?.() ?? [];
    const known = new Set<string>(Object.values(HookEvent));

    expect(definitions.map((hook) => hook.event)).toEqual(hooks);
    for (const hook of definitions) {
      expect(known.has(hook.event)).toBe(true);
      expect(typeof hook.handler).toBe('function');
    }
  });
});
