/**
 * Legal Contracts Plugin - MCP Tools Tests
 *
 * Runs the tool handlers with the plugin's own tool context (createToolContext), including
 * the role checks and audit entries added by access-control.ts.
 */

import { describe, it, expect, vi } from 'vitest';
import { createHash } from 'crypto';
import {
  clauseExtractTool,
  riskAssessTool,
  contractCompareTool,
  obligationTrackTool,
  playbookMatchTool,
  legalContractsTools,
  toolHandlers,
  createToolContext,
} from '../src/mcp-tools.js';
import type { AccessContext } from '../src/access-control.js';
import { ComparisonMode, LegalErrorCodes, ObligationType, PartyRole, PlaybookStrictness, RolePermissions } from '../src/types.js';
import type { AuditLogEntry, UserRole } from '../src/types.js';

const CONTRACT = [
  'MASTER SERVICES AGREEMENT between Acme Corp ("Client") and Vendor Inc. ("Contractor").',
  '1. Indemnification. The Contractor shall indemnify and hold harmless the Client against all claims.',
  '2. Termination. Either party may terminate this Agreement upon thirty (30) days written notice.',
  '3. Payment. The Client shall pay each invoice within thirty (30) days of receipt.',
  '4. Confidentiality. Each party shall keep the other party\'s confidential information secret.',
].join('\n');
const PLAYBOOK = JSON.stringify({ id: 'pb-1', name: 'Standard MSA', version: '1.0.0', positions: [] });

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const payload = (result: { content: Array<{ text: string }> }) => JSON.parse(result.content[0].text);

function auditedContext(access: AccessContext = {}) {
  const entries: AuditLogEntry[] = [];
  const auditLogger = { log: vi.fn(async (entry: AuditLogEntry) => { entries.push(entry); }) };
  return { context: createToolContext({ userId: 'user-1', auditLogger, ...access }), entries, auditLogger };
}

const toolsByName = [
  { name: 'clause-extract', run: (ctx: ReturnType<typeof createToolContext>) => clauseExtractTool.handler({ document: CONTRACT } as never, ctx) },
  { name: 'risk-assess', run: (ctx: ReturnType<typeof createToolContext>) => riskAssessTool.handler({ document: CONTRACT, partyRole: 'buyer' } as never, ctx) },
  { name: 'contract-compare', run: (ctx: ReturnType<typeof createToolContext>) => contractCompareTool.handler({ baseDocument: CONTRACT, compareDocument: CONTRACT.replace('thirty (30)', 'sixty (60)') } as never, ctx) },
  { name: 'obligation-track', run: (ctx: ReturnType<typeof createToolContext>) => obligationTrackTool.handler({ document: CONTRACT } as never, ctx) },
  { name: 'playbook-match', run: (ctx: ReturnType<typeof createToolContext>) => playbookMatchTool.handler({ document: CONTRACT, playbook: PLAYBOOK } as never, ctx) },
] as const;

describe('Legal Contracts MCP Tools', () => {
  describe('Tool Registry', () => {
    it('should export all 5 tools', () => {
      expect(legalContractsTools.map(t => t.name)).toEqual(toolsByName.map(t => `legal/${t.name}`));
    });

    it('should have category legal', () => {
      for (const tool of legalContractsTools) {
        expect(tool.category).toBe('legal');
      }
    });

    it('should map every tool name to its handler', () => {
      for (const tool of legalContractsTools) {
        expect(toolHandlers.get(tool.name)).toBe(tool.handler);
      }
    });
  });

  describe('legal/clause-extract', () => {
    it('should default the jurisdiction to US', () => {
      const parsed = clauseExtractTool.inputSchema.safeParse({ document: CONTRACT });
      expect(parsed.success).toBe(true);
      expect(parsed.data).toMatchObject({ jurisdiction: 'US', includePositions: true });
    });

    it('should extract clauses', async () => {
      const result = await toolsByName[0].run(createToolContext());

      expect(result.isError).toBeUndefined();
      const data = payload(result);
      expect(data.success).toBe(true);
      expect(Array.isArray(data.clauses)).toBe(true);
      expect(data.metadata).toBeDefined();
      expect(typeof data.durationMs).toBe('number');
    });

    it('should accept a matter context', async () => {
      const result = await clauseExtractTool.handler({ document: CONTRACT, matterContext: { matterId: 'matter-123', clientId: 'client-456' } } as never, createToolContext());

      expect(result.isError).toBeUndefined();
    });

    it('should reject a document over the size limit', async () => {
      const result = await clauseExtractTool.handler({ document: 'a'.repeat(10_000_001) } as never, createToolContext());

      expect(result.isError).toBe(true);
      expect(payload(result).error).toContain('10MB');
    });

    it('should reject a missing document', async () => {
      const result = await clauseExtractTool.handler({ jurisdiction: 'US' } as never, createToolContext());

      expect(result.isError).toBe(true);
      expect(payload(result).success).toBe(false);
    });
  });

  describe('legal/risk-assess', () => {
    it('should assess risks for a party', async () => {
      const result = await toolsByName[1].run(createToolContext());

      expect(result.isError).toBeUndefined();
      const data = payload(result);
      expect(data.partyRole).toBe('buyer');
      expect(Array.isArray(data.risks)).toBe(true);
      expect(typeof data.overallScore).toBe('number');
      expect(data.grade).toBeDefined();
    });

    it('should accept industry context and threshold', async () => {
      const result = await riskAssessTool.handler({ document: CONTRACT, partyRole: 'seller', industryContext: 'Healthcare', threshold: 'high' } as never, createToolContext());

      expect(result.isError).toBeUndefined();
    });

    it('should accept every party role', async () => {
      for (const partyRole of PartyRole.options) {
        const result = await riskAssessTool.handler({ document: CONTRACT, partyRole } as never, createToolContext());
        expect(result.isError).toBeUndefined();
      }
    });

    it('should reject a missing or unknown party role', async () => {
      expect((await riskAssessTool.handler({ document: CONTRACT } as never, createToolContext())).isError).toBe(true);
      expect((await riskAssessTool.handler({ document: CONTRACT, partyRole: 'invalid_role' } as never, createToolContext())).isError).toBe(true);
    });
  });

  describe('legal/contract-compare', () => {
    it('should compare two documents in full mode by default', async () => {
      const result = await toolsByName[2].run(createToolContext());

      expect(result.isError).toBeUndefined();
      const data = payload(result);
      expect(data.mode).toBe('full');
      expect(Array.isArray(data.changes)).toBe(true);
      expect(typeof data.similarityScore).toBe('number');
    });

    it('should accept every comparison mode', async () => {
      for (const comparisonMode of ComparisonMode.options) {
        const result = await contractCompareTool.handler({ baseDocument: CONTRACT, compareDocument: CONTRACT, comparisonMode } as never, createToolContext());
        expect(result.isError).toBeUndefined();
        expect(payload(result).mode).toBe(comparisonMode);
      }
    });

    it('should reject a missing base document', async () => {
      const result = await contractCompareTool.handler({ compareDocument: CONTRACT } as never, createToolContext());

      expect(result.isError).toBe(true);
    });

    it('should reject a document over the size limit', async () => {
      const result = await contractCompareTool.handler({ baseDocument: 'a'.repeat(10_000_001), compareDocument: CONTRACT } as never, createToolContext());

      expect(result.isError).toBe(true);
    });
  });

  describe('legal/obligation-track', () => {
    it('should extract obligations with a timeline', async () => {
      const result = await obligationTrackTool.handler({ document: CONTRACT, party: 'Vendor Inc.', obligationTypes: ['payment', 'delivery'] } as never, createToolContext());

      expect(result.isError).toBeUndefined();
      const data = payload(result);
      expect(Array.isArray(data.obligations)).toBe(true);
      expect(data.timeline).toBeDefined();
    });

    it('should accept every obligation type and a timeframe', async () => {
      const result = await obligationTrackTool.handler({ document: CONTRACT, obligationTypes: ObligationType.options, timeframe: 'next 30 days' } as never, createToolContext());

      expect(result.isError).toBeUndefined();
    });

    it('should reject a missing document', async () => {
      const result = await obligationTrackTool.handler({ party: 'Test Party' } as never, createToolContext());

      expect(result.isError).toBe(true);
    });
  });

  describe('legal/playbook-match', () => {
    it('should default the strictness to moderate', () => {
      const parsed = playbookMatchTool.inputSchema.safeParse({ document: CONTRACT, playbook: PLAYBOOK });
      expect(parsed.success).toBe(true);
      expect(parsed.data).toMatchObject({ strictness: 'moderate' });
    });

    it('should match the document against a playbook', async () => {
      const result = await toolsByName[4].run(createToolContext());

      expect(result.isError).toBeUndefined();
      const data = payload(result);
      expect(data.playbook).toMatchObject({ id: 'pb-1', name: 'Standard MSA' });
      expect(Array.isArray(data.matches)).toBe(true);
      expect(Array.isArray(data.redLineViolations)).toBe(true);
    });

    it('should accept every strictness level', async () => {
      for (const strictness of PlaybookStrictness.options) {
        const result = await playbookMatchTool.handler({ document: CONTRACT, playbook: PLAYBOOK, strictness } as never, createToolContext());
        expect(result.isError).toBeUndefined();
      }
    });

    it('should reject a playbook over the size limit', async () => {
      const result = await playbookMatchTool.handler({ document: CONTRACT, playbook: 'a'.repeat(1_000_001) } as never, createToolContext());

      expect(result.isError).toBe(true);
    });
  });

  describe('Authorization & Role Permissions', () => {
    const roles = Object.keys(RolePermissions) as UserRole[];

    it.each(roles)('should let %s use exactly the tools in its permission table', async (role) => {
      for (const tool of toolsByName) {
        const result = await tool.run(createToolContext({ userRoles: [role] }));
        const allowed = RolePermissions[role].includes(tool.name);
        expect({ role, tool: tool.name, denied: result.isError === true }).toEqual({ role, tool: tool.name, denied: !allowed });
      }
    });

    it('should keep playbook-match for partners and contract managers', async () => {
      expect((await toolsByName[4].run(createToolContext({ userRoles: ['partner'] }))).isError).toBeUndefined();
      expect((await toolsByName[4].run(createToolContext({ userRoles: ['contract_manager'] }))).isError).toBeUndefined();
      expect((await toolsByName[4].run(createToolContext({ userRoles: ['associate'] }))).isError).toBe(true);
    });

    it('should restrict a paralegal to clause extraction and obligation tracking', async () => {
      const context = createToolContext({ userRoles: ['paralegal'] });

      expect((await toolsByName[0].run(context)).isError).toBeUndefined();
      expect((await toolsByName[3].run(context)).isError).toBeUndefined();
      expect((await toolsByName[1].run(context)).isError).toBe(true);
    });

    it('should grant a tool when any of several roles allows it', async () => {
      const result = await toolsByName[4].run(createToolContext({ userRoles: ['paralegal', 'contract_manager'] }));

      expect(result.isError).toBeUndefined();
    });

    it('should deny with an error code and without running the tool', async () => {
      const result = await toolsByName[0].run(createToolContext({ userRoles: ['client'] }));

      expect(result.isError).toBe(true);
      const data = payload(result);
      expect(data.code).toBe(LegalErrorCodes.ROLE_ACCESS_DENIED);
      expect(data.clauses).toBeUndefined();
    });

    it('should deny an empty or unknown role list', async () => {
      expect((await toolsByName[0].run(createToolContext({ userRoles: [] }))).isError).toBe(true);
      expect((await toolsByName[0].run(createToolContext({ userRoles: ['admin', 'toString'] }))).isError).toBe(true);
    });

    it('should not check roles when none are supplied', async () => {
      const result = await toolsByName[1].run(createToolContext());

      expect(result.isError).toBeUndefined();
    });
  });

  describe('Audit Logging', () => {
    it('should log a successful call with the granting role', async () => {
      const { context, entries } = auditedContext({ userRoles: ['client', 'partner'] });

      await toolsByName[0].run(context);

      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({
        userId: 'user-1',
        userRole: 'partner',
        toolName: 'clause-extract',
        operationType: 'analyze',
        success: true,
        resultSummary: 'completed',
      });
      expect(Number.isNaN(Date.parse(entries[0].timestamp))).toBe(false);
    });

    it('should record the document hash, never the document text', async () => {
      const { context, entries } = auditedContext();

      await toolsByName[0].run(context);

      expect(entries[0].documentHash).toBe(sha256(CONTRACT));
      expect(JSON.stringify(entries[0])).not.toContain('Indemnification');
    });

    it('should hash both documents of a comparison', async () => {
      const { context, entries } = auditedContext();
      const compareDocument = CONTRACT.replace('thirty (30)', 'sixty (60)');

      await toolsByName[2].run(context);

      expect(entries[0]).toMatchObject({ toolName: 'contract-compare', operationType: 'compare' });
      expect(entries[0].documentHash).toBe(`${sha256(CONTRACT)}:${sha256(compareDocument)}`);
    });

    it('should record the matter named in the input, else the caller\'s matter', async () => {
      const { context, entries } = auditedContext({ matterContext: { matterId: 'matter-001', clientId: 'client-001' } });

      await clauseExtractTool.handler({ document: CONTRACT, matterContext: { matterId: 'matter-123', clientId: 'client-456' } } as never, context);
      await toolsByName[0].run(context);

      expect(entries.map(e => e.matterId)).toEqual(['matter-123', 'matter-001']);
    });

    it('should log denied calls', async () => {
      const { context, entries } = auditedContext({ userRoles: ['client'] });

      await toolsByName[0].run(context);

      expect(entries[0]).toMatchObject({ success: false, resultSummary: 'access denied', userRole: undefined });
    });

    it('should log failed calls', async () => {
      const { context, entries } = auditedContext();

      await riskAssessTool.handler({ document: CONTRACT } as never, context);

      expect(entries[0]).toMatchObject({ toolName: 'risk-assess', success: false, resultSummary: 'failed' });
    });

    it('should withhold the result when the audit write fails', async () => {
      const auditLogger = { log: vi.fn().mockRejectedValue(new Error('disk full')) };

      const result = await toolsByName[0].run(createToolContext({ auditLogger }));

      expect(result.isError).toBe(true);
      expect(payload(result).error).toContain('Audit logging failed');
      expect(result.content[0].text).not.toContain('Indemnification');
    });
  });

  describe('Error Handling', () => {
    it('should mark failures with isError and explain them', async () => {
      const result = await riskAssessTool.handler({ document: CONTRACT, partyRole: 'nobody' } as never, createToolContext());

      expect(result.isError).toBe(true);
      const data = payload(result);
      expect(data.success).toBe(false);
      expect(typeof data.error).toBe('string');
      expect(typeof data.durationMs).toBe('number');
    });
  });
});
