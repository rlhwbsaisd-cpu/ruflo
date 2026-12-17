/**
 * Legal Contracts Plugin - Access Control and Audit
 *
 * Wraps each MCP tool handler with the RolePermissions check and one audit entry per call.
 * Roles are checked only when the caller supplies them (`userRoles`); an empty list denies
 * every tool. Audit entries carry SHA-256 hashes of the documents, never their text.
 *
 * @module v3/plugins/legal-contracts/access-control
 */

import { createHash } from 'crypto';
import { LegalErrorCodes, RolePermissions } from './types.js';
import type { AuditLogEntry, UserRole } from './types.js';

export type LegalToolName =
  | 'clause-extract'
  | 'risk-assess'
  | 'contract-compare'
  | 'obligation-track'
  | 'playbook-match';

/**
 * Who is calling, supplied by the host on the tool context.
 */
export interface AccessContext {
  userId?: string;
  /** Checked against RolePermissions when present; left out, tools are not role-checked. */
  userRoles?: readonly string[];
  /** Receives one entry per call, including denied ones. */
  auditLogger?: { log(entry: AuditLogEntry): void | Promise<void> };
  /** Matter recorded in audit entries when the input names none. */
  matterContext?: { matterId: string; clientId?: string };
}

interface TextResult {
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
}

function grants(role: string, tool: LegalToolName): role is UserRole {
  return Object.prototype.hasOwnProperty.call(RolePermissions, role) &&
    RolePermissions[role as UserRole].includes(tool);
}

function documentHash(input: unknown, fields: readonly string[]): string {
  const record = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
  return fields
    .map(field => record[field])
    .filter((value): value is string => typeof value === 'string')
    .map(text => createHash('sha256').update(text).digest('hex'))
    .join(':');
}

function matterIdOf(input: unknown, context: AccessContext): string | undefined {
  const named = (typeof input === 'object' && input !== null)
    ? (input as { matterContext?: { matterId?: unknown } }).matterContext?.matterId
    : undefined;
  return typeof named === 'string' ? named : context.matterContext?.matterId;
}

function failure(error: string, code?: string): TextResult {
  return {
    content: [{ type: 'text', text: JSON.stringify({ success: false, error, ...(code ? { code } : {}) }, null, 2) }],
    isError: true,
  };
}

/**
 * Run `handler` only for a caller whose roles permit `tool`, and audit the call either way.
 * A failed audit write withholds the result, so no access goes unrecorded.
 */
export function withAccessControl<TInput, C extends AccessContext, R extends TextResult>(
  tool: LegalToolName,
  operationType: AuditLogEntry['operationType'],
  documentFields: readonly string[],
  handler: (input: TInput, context: C) => Promise<R>,
): (input: TInput, context: C) => Promise<R | TextResult> {
  return async (input, context) => {
    const roles = context.userRoles;
    const grantingRole = roles?.find(role => grants(role, tool));
    const allowed = roles === undefined || grantingRole !== undefined;

    const result = allowed
      ? await handler(input, context)
      : failure(`Access denied: no supplied role may use legal/${tool}`, LegalErrorCodes.ROLE_ACCESS_DENIED);

    if (context.auditLogger) {
      const entry: AuditLogEntry = {
        timestamp: new Date().toISOString(),
        userId: context.userId ?? 'anonymous',
        userRole: grantingRole,
        matterId: matterIdOf(input, context),
        toolName: tool,
        documentHash: documentHash(input, documentFields),
        operationType,
        success: !result.isError,
        resultSummary: !allowed ? 'access denied' : result.isError ? 'failed' : 'completed',
      };
      try {
        await context.auditLogger.log(entry);
      } catch {
        return failure('Audit logging failed; the result was withheld');
      }
    }

    return result;
  };
}
