import { describe, it, expect } from 'vitest';
import { IrreversibilityClassifier } from '../src/authority.ts';

// addPattern() takes a regex from its caller and runs it on every classify().
// A pattern whose backtracking is exponential freezes the process on a short
// action string: `(\w+\s?)+$` takes seconds on 27 characters.

const REJECTED: Array<[string, string]> = [
  ['(a+)+', 'nested repetition'],
  ['(\\w+\\s?)+$', 'repetition before an optional token'],
  ['(a+){1,30}', 'bounded outer repetition'],
  ['(a+){2,}', 'open-ended outer repetition'],
  ['(a+){10}', 'fixed outer repetition'],
  ['(a*)*', 'nested star'],
  ['(a+)+?', 'lazy outer repetition'],
  ['(a?a)+', 'optional token inside repetition'],
  ['(?:a+)+', 'non-capturing group'],
  ['(?<word>a+)+', 'named group'],
  ['((ab)*c)+', 'repetition two groups deep'],
  ['((a+)c)+', 'repetition inside an unrepeated inner group'],
  ['([a-z]+\\d?)*', 'class repetition inside repetition'],
  ['(a|aa)+$', 'repeated alternation'],
  ['(\\w|\\d)+', 'repeated alternation of overlapping classes'],
  ['((a|b)c)+', 'alternation inside a repeated group'],
];

const ACCEPTED: string[] = [
  'send.*email',
  'drop.*database',
  '\\d{3}',
  'a{2,5}',
  'x{',
  'a{,3}',
  '(delete|drop).*table',
  '(abc)+',
  '(?:ab)+',
  '(a+)?',
  '(a+){1}',
  '[(+)]+',
  '[\\]a+]+',
  '[(a+)+]',
  '([|]x)+',
  '\\(a+\\)+',
  '(?=a+)b',
  'deploy.*(production|prod)',
];

describe('IrreversibilityClassifier.addPattern ReDoS check', () => {
  it.each(REJECTED)('rejects %s (%s)', (pattern) => {
    const cls = new IrreversibilityClassifier();
    const before = cls.getPatterns('irreversible');
    expect(() => cls.addPattern('irreversible', pattern)).toThrow(/potential ReDoS/);
    expect(cls.getPatterns('irreversible')).toEqual(before);
  });

  it.each(ACCEPTED)('accepts %s', (pattern) => {
    const cls = new IrreversibilityClassifier();
    cls.addPattern('costly-reversible', pattern);
    expect(cls.getPatterns('costly-reversible')).toContain(new RegExp(pattern, 'i').source);
  });

  it('accepted patterns stay fast on hostile action strings', () => {
    const cls = new IrreversibilityClassifier({
      irreversiblePatterns: [],
      costlyReversiblePatterns: [],
      reversiblePatterns: [],
    });
    for (const p of ACCEPTED) cls.addPattern('reversible', p);
    const probes = ['a', 'ab', 'abc', ' ', '(', 'deploy '].map((s) => s.repeat(2000) + '!');
    const start = performance.now();
    for (const probe of probes) cls.classify(probe);
    expect(performance.now() - start).toBeLessThan(500);
  });

  it('uses the pattern case-insensitively once accepted', () => {
    const cls = new IrreversibilityClassifier();
    cls.addPattern('irreversible', 'wipe.*backups?');
    expect(cls.classify('WIPE all backups').classification).toBe('irreversible');
  });

  it('rejects invalid regex syntax', () => {
    const cls = new IrreversibilityClassifier();
    expect(() => cls.addPattern('reversible', '(')).toThrow();
  });

  it('rejects a pattern over 500 characters before compiling it', () => {
    const cls = new IrreversibilityClassifier();
    expect(() => cls.addPattern('reversible', 'a'.repeat(501))).toThrow(/500/);
  });
});
