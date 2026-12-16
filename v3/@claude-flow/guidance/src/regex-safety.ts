/**
 * Static check for regex patterns whose backtracking is exponential in the
 * length of the input (ReDoS).
 *
 * It looks for the two shapes that cause it: a repeated group whose body can
 * itself vary in length (`(a+)+`, `(\w+\s?)+`, `(a+){1,30}`), and a repeated
 * group that holds an alternation (`(a|aa)+`). Both let the engine split one
 * input in exponentially many ways before it gives up. The check is
 * conservative: it also refuses repeated groups that happen to be safe, such
 * as `(foo|bar)+`.
 *
 * Several unbounded quantifiers in a row (`a.*b.*c`) are polynomial, not
 * exponential, and are not reported: they stay slow only on long input.
 *
 * @module @claude-flow/guidance/regex-safety
 */

export type ReDoSRisk = 'nested quantifiers' | 'repeated alternation';

interface GroupBody {
  /** The body holds a quantifier that lets its length vary, at any depth. */
  varies: boolean;
  /** The body holds `|`, at any depth. */
  alternation: boolean;
}

interface Quantifier {
  length: number;
  min: number;
  max: number;
}

/**
 * Find the ReDoS-prone construct in a pattern, if any.
 *
 * The pattern must already compile as a regex without the `u` or `v` flag:
 * the scan relies on valid syntax and on `{` being a literal when it does not
 * start a quantifier.
 */
export function findReDoSRisk(pattern: string): ReDoSRisk | null {
  const stack: GroupBody[] = [{ varies: false, alternation: false }];
  // The group that ended just before the current position, if the previous
  // atom was a group: a quantifier here repeats that group.
  let closed: GroupBody | null = null;
  let i = 0;

  while (i < pattern.length) {
    const c = pattern[i];
    const top = stack[stack.length - 1];

    if (c === '\\') {
      i += 2;
      closed = null;
      continue;
    }
    if (c === '[') {
      i = skipClass(pattern, i);
      closed = null;
      continue;
    }
    if (c === '(') {
      stack.push({ varies: false, alternation: false });
      i = skipGroupPrefix(pattern, i + 1);
      closed = null;
      continue;
    }
    if (c === ')' && stack.length > 1) {
      const body = stack.pop() as GroupBody;
      const parent = stack[stack.length - 1];
      parent.varies ||= body.varies;
      parent.alternation ||= body.alternation;
      closed = body;
      i += 1;
      continue;
    }
    if (c === '|') {
      top.alternation = true;
      closed = null;
      i += 1;
      continue;
    }

    const q = readQuantifier(pattern, i);
    if (q) {
      if (closed && q.max >= 2) {
        if (closed.varies) return 'nested quantifiers';
        if (closed.alternation) return 'repeated alternation';
      }
      if (q.min !== q.max) top.varies = true;
      i += q.length;
      if (pattern[i] === '?') i += 1; // lazy form: same backtracking
      closed = null;
      continue;
    }

    closed = null;
    i += 1;
  }

  return null;
}

/** Index just past the character class that starts at `start`. */
function skipClass(pattern: string, start: number): number {
  let j = start + 1;
  if (pattern[j] === '^') j += 1;
  // In JavaScript a `]` right after `[` or `[^` closes the class.
  while (j < pattern.length) {
    if (pattern[j] === '\\') {
      j += 2;
    } else if (pattern[j] === ']') {
      return j + 1;
    } else {
      j += 1;
    }
  }
  return j;
}

/** Skip `?:`, `?=`, `?!`, `?<=`, `?<!` or `?<name>` after an opening `(`. */
function skipGroupPrefix(pattern: string, j: number): number {
  if (pattern[j] !== '?') return j;
  if (pattern[j + 1] === '<' && pattern[j + 2] !== '=' && pattern[j + 2] !== '!') {
    const end = pattern.indexOf('>', j);
    return end === -1 ? pattern.length : end + 1;
  }
  return j + (pattern[j + 1] === '<' ? 3 : 2);
}

function readQuantifier(pattern: string, i: number): Quantifier | null {
  switch (pattern[i]) {
    case '*':
      return { length: 1, min: 0, max: Infinity };
    case '+':
      return { length: 1, min: 1, max: Infinity };
    case '?':
      return { length: 1, min: 0, max: 1 };
    case '{': {
      const m = /^\{(\d+)(,(\d*))?\}/.exec(pattern.slice(i));
      if (!m) return null; // a literal `{`
      const min = Number(m[1]);
      const max = m[2] === undefined ? min : m[3] === '' ? Infinity : Number(m[3]);
      return { length: m[0].length, min, max };
    }
    default:
      return null;
  }
}
