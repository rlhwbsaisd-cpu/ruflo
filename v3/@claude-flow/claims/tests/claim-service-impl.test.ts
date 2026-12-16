/**
 * ClaimService (src/application/claim-service.ts) — implementation tests.
 *
 * tests/claim-service.test.ts exercises a copy of ClaimService defined inside
 * that test file, so it never runs the shipped code. These tests import the
 * real class and drive it through in-memory repositories.
 *
 * The "registry, not caller" cases guard the rule that a claimant's
 * capabilities, limits and stored identity come from IClaimantRepository,
 * never from the object the caller passes in.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { ClaimService } from '../src/application/claim-service.js';
import {
  ClaimOperationError,
  type Claimant,
  type ClaimStatus,
  type Issue,
  type IssueClaim,
} from '../src/domain/types.js';
import type {
  IClaimRepository,
  IClaimantRepository,
  IClaimEventStore,
  IIssueRepository,
} from '../src/domain/repositories.js';
import type { ClaimDomainEvent } from '../src/domain/events.js';

// =============================================================================
// In-memory fakes
// =============================================================================

class FakeClaims {
  byIssue = new Map<string, IssueClaim>();
  saves = 0;
  async save(c: IssueClaim) { this.saves++; this.byIssue.set(c.issueId, c); }
  async findByIssueId(id: string) { return this.byIssue.get(id) ?? null; }
  async findByClaimant(cl: Claimant) {
    return [...this.byIssue.values()].filter((c) => c.claimant.id === cl.id);
  }
  async countByClaimant(id: string) {
    return [...this.byIssue.values()].filter(
      (c) => c.claimant.id === id && c.status === 'active',
    ).length;
  }
  async findStaleClaims(since: Date) {
    return [...this.byIssue.values()].filter((c) => c.lastActivityAt < since);
  }
}

class FakeIssues {
  byId = new Map<string, Issue>();
  async findById(id: string) { return this.byId.get(id) ?? null; }
  async findAvailable() { return [...this.byId.values()]; }
}

class FakeClaimants {
  byId = new Map<string, Claimant>();
  async findById(id: string) { return this.byId.get(id) ?? null; }
  async exists(id: string) { return this.byId.has(id); }
  async findAvailable() { return [...this.byId.values()]; }
}

class FakeEvents {
  events: ClaimDomainEvent[] = [];
  async append(e: ClaimDomainEvent) { this.events.push(e); }
  types() { return this.events.map((e) => e.type); }
}

const issue = (id: string, extra: Partial<Issue> = {}): Issue => ({
  id, title: id, description: '', labels: [], priority: 'medium',
  complexity: 'simple', createdAt: new Date(), updatedAt: new Date(), ...extra,
});

const who = (id: string, extra: Partial<Claimant> = {}): Claimant => ({
  id, type: 'agent', name: id, ...extra,
});

async function expectCode(p: Promise<unknown>, code: string) {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err).toBeInstanceOf(ClaimOperationError);
  expect((err as ClaimOperationError).code).toBe(code);
}

// =============================================================================

describe('ClaimService (real implementation)', () => {
  let claims: FakeClaims;
  let issues: FakeIssues;
  let claimants: FakeClaimants;
  let events: FakeEvents;
  let svc: ClaimService;
  const alice = who('alice');
  const bob = who('bob');
  const mallory = who('mallory');

  beforeEach(() => {
    claims = new FakeClaims();
    issues = new FakeIssues();
    claimants = new FakeClaimants();
    events = new FakeEvents();
    for (const c of [alice, bob, mallory]) claimants.byId.set(c.id, c);
    issues.byId.set('i1', issue('i1'));
    svc = new ClaimService(
      claims as unknown as IClaimRepository,
      issues as unknown as IIssueRepository,
      claimants as unknown as IClaimantRepository,
      events as unknown as IClaimEventStore,
    );
  });

  const setStatus = (status: ClaimStatus) => {
    claims.byIssue.get('i1')!.status = status;
  };

  // ---------------------------------------------------------------------------
  describe('claim()', () => {
    it('creates an active claim and emits claim:created', async () => {
      const r = await svc.claim('i1', alice);
      expect(r.success).toBe(true);
      expect(r.claim?.status).toBe('active');
      expect(r.claim?.claimant.id).toBe('alice');
      expect(r.claim?.id).toMatch(/^claim-/);
      expect(events.types()).toEqual(['claim:created']);
    });

    it('returns ISSUE_NOT_FOUND and writes nothing for an unknown issue', async () => {
      const r = await svc.claim('nope', alice);
      expect(r).toMatchObject({ success: false, error: { code: 'ISSUE_NOT_FOUND' } });
      expect(claims.saves).toBe(0);
      expect(events.events).toHaveLength(0);
    });

    it('refuses a second claim on an actively claimed issue', async () => {
      await svc.claim('i1', alice);
      const r = await svc.claim('i1', bob);
      expect(r).toMatchObject({ success: false, error: { code: 'ALREADY_CLAIMED' } });
      expect(claims.byIssue.get('i1')!.claimant.id).toBe('alice');
    });

    it('allows a new claim once the previous one was released', async () => {
      await svc.claim('i1', alice);
      await svc.release('i1', alice);
      const r = await svc.claim('i1', bob);
      expect(r.success).toBe(true);
    });

    it('enforces maxConcurrentClaims (default 5)', async () => {
      for (let i = 0; i < 5; i++) {
        issues.byId.set(`x${i}`, issue(`x${i}`));
        expect((await svc.claim(`x${i}`, alice)).success).toBe(true);
      }
      const r = await svc.claim('i1', alice);
      expect(r).toMatchObject({ success: false, error: { code: 'MAX_CLAIMS_EXCEEDED' } });
    });

    it('rejects a claimant missing a required capability', async () => {
      claimants.byId.set('alice', who('alice', { capabilities: ['rust'] }));
      issues.byId.set('cap', issue('cap', { requiredCapabilities: ['rust', 'wasm'] }));
      const r = await svc.claim('cap', alice);
      expect(r).toMatchObject({
        success: false,
        error: { code: 'CAPABILITY_MISMATCH', details: { missingCapabilities: ['wasm'] } },
      });
    });

    it('returns CLAIMANT_NOT_FOUND and writes nothing for an unregistered claimant', async () => {
      const r = await svc.claim('i1', who('ghost'));
      expect(r).toMatchObject({ success: false, error: { code: 'CLAIMANT_NOT_FOUND' } });
      expect(claims.saves).toBe(0);
      expect(events.events).toHaveLength(0);
    });

    it.each<ClaimStatus>(['pending_handoff', 'in_review', 'paused', 'blocked'])(
      'refuses a takeover while the claim is %s',
      async (status) => {
        await svc.claim('i1', alice);
        setStatus(status);
        const r = await svc.claim('i1', mallory);
        expect(r).toMatchObject({ success: false, error: { code: 'ALREADY_CLAIMED' } });
        expect(claims.byIssue.get('i1')!.claimant.id).toBe('alice');
        expect(claims.byIssue.get('i1')!.status).toBe(status);
      },
    );

    it.each<ClaimStatus>(['completed', 'released', 'expired'])(
      'allows a new claim once the previous one is %s',
      async (terminal) => {
        await svc.claim('i1', alice);
        setStatus(terminal);
        const r = await svc.claim('i1', bob);
        expect(r.success).toBe(true);
        expect(claims.byIssue.get('i1')!.claimant.id).toBe('bob');
      },
    );

    it('takes capabilities from the claimant registry, not the caller', async () => {
      issues.byId.set('cap', issue('cap', { requiredCapabilities: ['admin'] }));
      // mallory is registered without capabilities but asserts one in the call.
      const r = await svc.claim('cap', who('mallory', { capabilities: ['admin'] }));
      expect(r).toMatchObject({ success: false, error: { code: 'CAPABILITY_MISMATCH' } });
    });

    it('honours registered capabilities the caller left out', async () => {
      claimants.byId.set('alice', who('alice', { capabilities: ['admin'] }));
      issues.byId.set('cap', issue('cap', { requiredCapabilities: ['admin'] }));
      const r = await svc.claim('cap', who('alice'));
      expect(r.success).toBe(true);
    });

    it('takes maxConcurrentClaims from the registry, not the caller', async () => {
      claimants.byId.set('alice', who('alice', { maxConcurrentClaims: 1 }));
      issues.byId.set('x', issue('x'));
      await svc.claim('x', alice);
      const r = await svc.claim('i1', who('alice', { maxConcurrentClaims: 99 }));
      expect(r).toMatchObject({
        success: false,
        error: { code: 'MAX_CLAIMS_EXCEEDED', details: { maxClaims: 1 } },
      });
    });

    it('stores the registered claimant record on the claim', async () => {
      claimants.byId.set('alice', who('alice', { name: 'Alice (registered)' }));
      const r = await svc.claim('i1', who('alice', { name: 'spoofed', capabilities: ['admin'] }));
      expect(r.claim?.claimant).toEqual(who('alice', { name: 'Alice (registered)' }));
    });
  });

  // ---------------------------------------------------------------------------
  describe('release()', () => {
    it('releases an owned claim and emits released + status-changed', async () => {
      await svc.claim('i1', alice);
      await svc.release('i1', alice);
      expect(claims.byIssue.get('i1')!.status).toBe('released');
      expect(events.types()).toEqual([
        'claim:created', 'claim:released', 'claim:status-changed',
      ]);
    });

    it('throws NOT_CLAIMED for an unclaimed issue', async () => {
      await expectCode(svc.release('i1', alice), 'NOT_CLAIMED');
    });

    it('throws UNAUTHORIZED when a non-owner releases, leaving the claim intact', async () => {
      await svc.claim('i1', alice);
      await expectCode(svc.release('i1', mallory), 'UNAUTHORIZED');
      expect(claims.byIssue.get('i1')!.status).toBe('active');
    });

    it('throws HANDOFF_PENDING while a handoff is pending', async () => {
      await svc.claim('i1', alice);
      await svc.requestHandoff('i1', alice, bob, 'pto');
      await expectCode(svc.release('i1', alice), 'HANDOFF_PENDING');
    });
  });

  // ---------------------------------------------------------------------------
  describe('handoffs', () => {
    beforeEach(async () => {
      await svc.claim('i1', alice);
    });

    it('request → accept transfers ownership and resolves the record', async () => {
      await svc.requestHandoff('i1', alice, bob, 'pto');
      expect(claims.byIssue.get('i1')!.status).toBe('pending_handoff');
      await svc.acceptHandoff('i1', bob);
      const c = claims.byIssue.get('i1')!;
      expect(c.claimant.id).toBe('bob');
      expect(c.status).toBe('active');
      expect(c.handoffChain![0].status).toBe('accepted');
      expect(c.handoffChain![0].resolvedAt).toBeInstanceOf(Date);
      expect(events.types()).toContain('handoff:accepted');
    });

    it('request → reject keeps the owner and records the reason', async () => {
      await svc.requestHandoff('i1', alice, bob, 'pto');
      await svc.rejectHandoff('i1', bob, 'too busy');
      const c = claims.byIssue.get('i1')!;
      expect(c.claimant.id).toBe('alice');
      expect(c.status).toBe('active');
      expect(c.handoffChain![0]).toMatchObject({ status: 'rejected', rejectionReason: 'too busy' });
    });

    it('only the owner can request a handoff', async () => {
      await expectCode(svc.requestHandoff('i1', mallory, bob, 'x'), 'UNAUTHORIZED');
    });

    it('refuses a second pending handoff', async () => {
      await svc.requestHandoff('i1', alice, bob, 'a');
      await expectCode(svc.requestHandoff('i1', alice, mallory, 'b'), 'HANDOFF_PENDING');
    });

    it('refuses a handoff to an unregistered claimant', async () => {
      await expectCode(
        svc.requestHandoff('i1', alice, who('ghost'), 'x'),
        'CLAIMANT_NOT_FOUND',
      );
      expect(claims.byIssue.get('i1')!.status).toBe('active');
    });

    it('a claimant who is not the target cannot accept or reject', async () => {
      await svc.requestHandoff('i1', alice, bob, 'pto');
      await expectCode(svc.acceptHandoff('i1', mallory), 'HANDOFF_NOT_FOUND');
      await expectCode(svc.rejectHandoff('i1', mallory, 'no'), 'HANDOFF_NOT_FOUND');
      expect(claims.byIssue.get('i1')!.claimant.id).toBe('alice');
    });

    it('accept respects the registered capacity of the target claimant', async () => {
      await svc.requestHandoff('i1', alice, bob, 'pto');
      claimants.byId.set('bob', who('bob', { maxConcurrentClaims: 0 }));
      await expectCode(svc.acceptHandoff('i1', bob), 'MAX_CLAIMS_EXCEEDED');
      expect(claims.byIssue.get('i1')!.claimant.id).toBe('alice');
    });

    it('accept ignores a capacity the caller raises', async () => {
      await svc.requestHandoff('i1', alice, bob, 'pto');
      claimants.byId.set('bob', who('bob', { maxConcurrentClaims: 0 }));
      await expectCode(
        svc.acceptHandoff('i1', who('bob', { maxConcurrentClaims: 99 })),
        'MAX_CLAIMS_EXCEEDED',
      );
    });

    it('accept stores the registered claimant, not caller-supplied fields', async () => {
      await svc.requestHandoff('i1', alice, bob, 'pto');
      await svc.acceptHandoff('i1', who('bob', { capabilities: ['admin'] }));
      const owner = claims.byIssue.get('i1')!.claimant;
      expect(owner).toEqual(bob);
      expect(events.events.at(-2)).toMatchObject({
        type: 'handoff:accepted',
        payload: { to: bob },
      });
    });

    it('accept fails with CLAIMANT_NOT_FOUND once the target is no longer registered', async () => {
      await svc.requestHandoff('i1', alice, bob, 'pto');
      claimants.byId.delete('bob');
      await expectCode(svc.acceptHandoff('i1', bob), 'CLAIMANT_NOT_FOUND');
      const c = claims.byIssue.get('i1')!;
      expect(c.claimant.id).toBe('alice');
      expect(c.handoffChain![0].status).toBe('pending');
    });
  });

  // ---------------------------------------------------------------------------
  describe('updateStatus()', () => {
    beforeEach(async () => {
      await svc.claim('i1', alice);
    });

    it('applies a valid transition, appends a note and emits status-changed', async () => {
      await svc.updateStatus('i1', 'blocked', 'waiting on CI');
      const c = claims.byIssue.get('i1')!;
      expect(c.status).toBe('blocked');
      expect(c.notes!.at(-1)).toMatch(/Status changed to blocked: waiting on CI$/);
      expect(events.events.at(-1)).toMatchObject({ type: 'claim:status-changed' });
    });

    it.each<ClaimStatus>(['completed', 'released', 'expired'])(
      'treats %s as terminal',
      async (terminal) => {
        setStatus(terminal);
        await expectCode(svc.updateStatus('i1', 'active'), 'INVALID_STATUS_TRANSITION');
      },
    );

    it('rejects pending_handoff → completed', async () => {
      setStatus('pending_handoff');
      await expectCode(svc.updateStatus('i1', 'completed'), 'INVALID_STATUS_TRANSITION');
    });

    it('throws NOT_CLAIMED for an unclaimed issue', async () => {
      await expectCode(svc.updateStatus('none', 'active'), 'NOT_CLAIMED');
    });
  });

  // ---------------------------------------------------------------------------
  describe('requestReview()', () => {
    beforeEach(async () => {
      await svc.claim('i1', alice);
    });

    it('moves the claim to in_review with the given reviewers', async () => {
      await svc.requestReview('i1', [bob]);
      const c = claims.byIssue.get('i1')!;
      expect(c.status).toBe('in_review');
      expect(c.reviewers!.map((r) => r.id)).toEqual(['bob']);
      expect(events.types()).toContain('review:requested');
    });

    it('requires at least one registered reviewer', async () => {
      await expectCode(svc.requestReview('i1', []), 'VALIDATION_ERROR');
      await expectCode(svc.requestReview('i1', [who('ghost')]), 'CLAIMANT_NOT_FOUND');
      expect(claims.byIssue.get('i1')!.status).toBe('active');
    });

    it.each<ClaimStatus>(['completed', 'released', 'expired', 'pending_handoff'])(
      'refuses to move a %s claim into in_review',
      async (status) => {
        setStatus(status);
        await expectCode(svc.requestReview('i1', [bob]), 'INVALID_STATUS_TRANSITION');
        const c = claims.byIssue.get('i1')!;
        expect(c.status).toBe(status);
        expect(c.reviewers).toEqual([]);
        expect(events.types()).not.toContain('review:requested');
      },
    );

    it('allows re-requesting review on a claim already in review', async () => {
      await svc.requestReview('i1', [bob]);
      await svc.requestReview('i1', [mallory]);
      const c = claims.byIssue.get('i1')!;
      expect(c.status).toBe('in_review');
      expect(c.reviewers!.map((r) => r.id)).toEqual(['mallory']);
    });
  });

  // ---------------------------------------------------------------------------
  describe('expireStale()', () => {
    it('expires only stale active claims', async () => {
      issues.byId.set('i2', issue('i2'));
      await svc.claim('i1', alice);
      await svc.claim('i2', bob);
      const old = new Date(Date.now() - 3 * 3600_000);
      claims.byIssue.get('i1')!.lastActivityAt = old;
      claims.byIssue.get('i2')!.lastActivityAt = old;
      claims.byIssue.get('i2')!.status = 'blocked';

      const expired = await svc.expireStale({ value: 1, unit: 'hours' });
      expect(expired.map((c) => c.issueId)).toEqual(['i1']);
      expect(claims.byIssue.get('i1')!.status).toBe('expired');
      expect(claims.byIssue.get('i2')!.status).toBe('blocked');
      expect(events.types()).toContain('claim:expired');
    });
  });

  // ---------------------------------------------------------------------------
  describe('autoAssign()', () => {
    it('returns null when nobody is available', async () => {
      claimants.byId.clear();
      expect(await svc.autoAssign(issue('a'))).toBeNull();
    });

    it('prefers the claimant holding all required capabilities', async () => {
      claimants.byId.clear();
      claimants.byId.set('p', who('p', { capabilities: ['ts'] }));
      claimants.byId.set('f', who('f', { capabilities: ['ts', 'sql'] }));
      const best = await svc.autoAssign(issue('a', { requiredCapabilities: ['ts', 'sql'] }));
      expect(best?.id).toBe('f');
    });

    it('returns null when no claimant has every required capability', async () => {
      claimants.byId.clear();
      claimants.byId.set('p', who('p', { capabilities: ['ts'] }));
      expect(await svc.autoAssign(issue('a', { requiredCapabilities: ['ts', 'sql'] }))).toBeNull();
    });

    it('penalises higher workload', async () => {
      claimants.byId.clear();
      claimants.byId.set('busy', who('busy', { currentWorkload: 4 }));
      claimants.byId.set('idle', who('idle', { currentWorkload: 0 }));
      expect((await svc.autoAssign(issue('a')))?.id).toBe('idle');
    });
  });

  // ---------------------------------------------------------------------------
  describe('getIssueStatus()', () => {
    it('throws ISSUE_NOT_FOUND for an unknown issue', async () => {
      await expectCode(svc.getIssueStatus('nope'), 'ISSUE_NOT_FOUND');
    });

    it('lists only pending handoffs', async () => {
      await svc.claim('i1', alice);
      await svc.requestHandoff('i1', alice, bob, 'a');
      await svc.rejectHandoff('i1', bob, 'no');
      await svc.requestHandoff('i1', alice, mallory, 'b');
      const s = await svc.getIssueStatus('i1');
      expect(s.pendingHandoffs.map((h) => h.to.id)).toEqual(['mallory']);
    });
  });
});
