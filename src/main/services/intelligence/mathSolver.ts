/**
 * Safe, deterministic mathematical expression parser and aptitude verification utility.
 * Uses a recursive-descent parser (no eval / Function) so arithmetic extracted from
 * aptitude problems or expressions can be computed and verified reliably.
 */

export interface EvaluatedExpression {
  expression: string;
  value: number;
  formatted: string;
}

export interface AptitudeMathAnalysis {
  extractedNumbers: number[];
  verifiedCalculations: EvaluatedExpression[];
  mcqOptions: string[];
  summaryHint: string;
}

type Token =
  | { type: 'num'; value: number }
  | { type: 'op'; value: '+' | '-' | '*' | '/' | '^' | '%' | '!' }
  | { type: 'paren'; value: '(' | ')' }
  | { type: 'func'; value: 'sqrt' }
  | { type: 'comb'; value: 'C' | 'P'; n: number; r: number };

const MAX_FACTORIAL_N = 170;

function factorial(n: number): number {
  if (!Number.isInteger(n) || n < 0 || n > MAX_FACTORIAL_N) {
    throw new Error('Factorial domain error');
  }
  let res = 1;
  for (let i = 2; i <= n; i++) res *= i;
  return res;
}

function nCr(n: number, r: number): number {
  if (!Number.isInteger(n) || !Number.isInteger(r) || n < 0 || r < 0 || r > n || n > 170) {
    throw new Error('Combination domain error');
  }
  const k = Math.min(r, n - r);
  let num = 1;
  let den = 1;
  for (let i = 1; i <= k; i++) {
    num *= n - (k - i);
    den *= i;
  }
  return Math.round(num / den);
}

function nPr(n: number, r: number): number {
  if (!Number.isInteger(n) || !Number.isInteger(r) || n < 0 || r < 0 || r > n || n > 170) {
    throw new Error('Permutation domain error');
  }
  let res = 1;
  for (let i = 0; i < r; i++) res *= n - i;
  return res;
}

function tokenize(raw: string): Token[] {
  const s = raw
    .replace(/×/g, '*')
    .replace(/÷/g, '/')
    .replace(/−/g, '-')
    .replace(/,/g, '')
    .trim();
  const tokens: Token[] = [];
  let i = 0;

  while (i < s.length) {
    const ch = s[i]!;
    if (/\s/.test(ch)) {
      i++;
      continue;
    }

    // Match nCr / nPr (e.g. 6C2, 5P3)
    const cpMatch = /^(\d+)\s*([CPcp])\s*(\d+)/.exec(s.slice(i));
    if (cpMatch) {
      tokens.push({
        type: 'comb',
        value: cpMatch[2]!.toUpperCase() as 'C' | 'P',
        n: Number(cpMatch[1]),
        r: Number(cpMatch[3]),
      });
      i += cpMatch[0].length;
      continue;
    }

    if (/^sqrt\b/i.test(s.slice(i))) {
      tokens.push({ type: 'func', value: 'sqrt' });
      i += 4;
      continue;
    }

    if (/[0-9.]/.test(ch)) {
      const m = /^(?:\d+\.?\d*|\.\d+)/.exec(s.slice(i));
      if (!m) throw new Error('Invalid number');
      const val = Number(m[0]);
      if (!Number.isFinite(val)) throw new Error('Number overflow');
      tokens.push({ type: 'num', value: val });
      i += m[0].length;
      continue;
    }

    if (ch === '(' || ch === ')') {
      tokens.push({ type: 'paren', value: ch });
      i++;
      continue;
    }

    if (ch === '+' || ch === '-' || ch === '*' || ch === '/' || ch === '^' || ch === '%' || ch === '!') {
      tokens.push({ type: 'op', value: ch });
      i++;
      continue;
    }

    throw new Error(`Unexpected token: ${ch}`);
  }

  return tokens;
}

/** Evaluates a safe arithmetic expression containing numbers, (), +-*^/%, sqrt, !, nCr, nPr. */
export function evaluateExpression(rawExpr: string): EvaluatedExpression | null {
  try {
    const tokens = tokenize(rawExpr);
    if (tokens.length === 0) return null;
    let pos = 0;

    const peek = (): Token | undefined => tokens[pos];
    const consume = (): Token | undefined => tokens[pos++];

    function parseExpr(): number {
      let left = parseTerm();
      while (true) {
        const t = peek();
        if (t?.type === 'op' && (t.value === '+' || t.value === '-')) {
          consume();
          const right = parseTerm();
          left = t.value === '+' ? left + right : left - right;
        } else {
          break;
        }
      }
      return left;
    }

    function parseTerm(): number {
      let left = parsePower();
      while (true) {
        const t = peek();
        if (t?.type === 'op' && (t.value === '*' || t.value === '/')) {
          consume();
          const right = parsePower();
          if (t.value === '/') {
            if (right === 0) throw new Error('Division by zero');
            left /= right;
          } else {
            left *= right;
          }
        } else {
          break;
        }
      }
      return left;
    }

    function parsePower(): number {
      const base = parseUnary();
      const t = peek();
      if (t?.type === 'op' && t.value === '^') {
        consume();
        const exp = parsePower();
        return Math.pow(base, exp);
      }
      return base;
    }

    function parseUnary(): number {
      const t = peek();
      if (t?.type === 'op' && (t.value === '+' || t.value === '-')) {
        consume();
        const v = parseUnary();
        return t.value === '-' ? -v : v;
      }
      return parsePostfix();
    }

    function parsePostfix(): number {
      let val = parsePrimary();
      while (true) {
        const t = peek();
        if (t?.type === 'op' && t.value === '!') {
          consume();
          val = factorial(val);
        } else if (t?.type === 'op' && t.value === '%') {
          // Peek next token: if no multiplicative/unary right operand follows cleanly, treat `%` as percentage (`/100`).
          const after = tokens[pos + 1];
          if (!after || (after.type === 'op' && (after.value === '+' || after.value === '-' || after.value === '*' || after.value === '/')) || after.type === 'paren') {
            consume();
            val = val / 100;
          } else {
            consume();
            const rhs = parseUnary();
            if (rhs === 0) throw new Error('Modulo by zero');
            val = val % rhs;
          }
        } else {
          break;
        }
      }
      return val;
    }

    function parsePrimary(): number {
      const t = consume();
      if (!t) throw new Error('Unexpected end of expression');
      if (t.type === 'num') return t.value;
      if (t.type === 'comb') {
        return t.value === 'C' ? nCr(t.n, t.r) : nPr(t.n, t.r);
      }
      if (t.type === 'func' && t.value === 'sqrt') {
        const open = consume();
        if (open?.type !== 'paren' || open.value !== '(') throw new Error('Expected ( after sqrt');
        const inner = parseExpr();
        const close = consume();
        if (close?.type !== 'paren' || close.value !== ')') throw new Error('Expected )');
        if (inner < 0) throw new Error('Negative sqrt');
        return Math.sqrt(inner);
      }
      if (t.type === 'paren' && t.value === '(') {
        const val = parseExpr();
        const close = consume();
        if (close?.type !== 'paren' || close.value !== ')') throw new Error('Missing closing )');
        return val;
      }
      throw new Error('Invalid syntax');
    }

    const value = parseExpr();
    if (pos !== tokens.length || !Number.isFinite(value)) return null;

    const rounded = Math.abs(value - Math.round(value)) < 1e-9 ? Math.round(value) : Number(value.toFixed(6));
    return {
      expression: rawExpr.trim(),
      value: rounded,
      formatted: String(rounded),
    };
  } catch {
    return null;
  }
}

export function extractMcqOptions(text: string): string[] {
  const options: string[] = [];
  const lineRegex = /(?:^|\n|\s)(\([A-Ea-e1-5]\)|[A-Ea-e][).:])\s+([^\n(]+?)(?=(?:\s+\([A-Ea-e1-5]\)|\s+[A-Ea-e][).:]|\n|$))/g;
  let m: RegExpExecArray | null;
  while ((m = lineRegex.exec(text)) !== null) {
    const label = m[1]?.trim() ?? '';
    const body = m[2]?.trim() ?? '';
    if (label && body) {
      options.push(`${label} ${body}`);
    }
  }
  return options.length >= 2 ? options.slice(0, 6) : [];
}

/**
 * Extracts explicit numerical expressions and common aptitude formulas present verbatim
 * in the question (never inventing missing values) for deterministic verification.
 */
export function analyzeAptitudeMath(question: string): AptitudeMathAnalysis | null {
  const clean = question.trim();
  if (!clean) return null;

  const numMatches = clean.match(/\b\d+(?:\.\d+)?\b/g) ?? [];
  const extractedNumbers = numMatches.map(Number).filter(Number.isFinite);
  const mcqOptions = extractMcqOptions(clean);
  const verified: EvaluatedExpression[] = [];
  const seenExprs = new Set<string>();

  const pushVerified = (expr: string): void => {
    const norm = expr.replace(/\s+/g, '');
    if (seenExprs.has(norm)) return;
    const res = evaluateExpression(expr);
    if (res) {
      seenExprs.add(norm);
      verified.push(res);
    }
  };

  // 1. Explicit arithmetic expressions in the text (e.g. "240 / 12", "(15 + 25) * 2", "6C2", "5!")
  const exprRegex = /(?:\bsqrt\([^()]+\)|\(\s*\d+(?:\.\d+)?(?:\s*[+\-*/×÷^]\s*\d+(?:\.\d+)?)+\s*\)(?:\s*[+\-*/×÷^]\s*\d+(?:\.\d+)?)*|\b\d+(?:\.\d+)?(?:\s*[+\-*/×÷^]\s*\d+(?:\.\d+)?)+|\b\d+\s*[CPcp]\s*\d+|\b\d+!)/g;
  let em: RegExpExecArray | null;
  while ((em = exprRegex.exec(clean)) !== null) {
    const raw = em[0].trim();
    // Ignore ratios written as dates or hyphens between words; allow unambiguous operators
    if (/^\d+\s*-\s*\d+$/.test(raw) && !/\b(subtract|minus|difference|calculate|evaluate|simplify|=)\b/i.test(clean)) {
      continue;
    }
    pushVerified(raw);
  }

  // 2. "X% of Y" phrases
  const pctOfRegex = /(\d+(?:\.\d+)?)\s*%\s*of\s*(\d+(?:\.\d+)?)/gi;
  let pm: RegExpExecArray | null;
  while ((pm = pctOfRegex.exec(clean)) !== null) {
    pushVerified(`(${pm[1]} / 100) * ${pm[2]}`);
  }

  // 3. Explicit average of comma/and-separated list (e.g. "average of 12, 18, 24 and 30")
  const avgMatch = /\b(?:average|mean)\s+of\s+([\d.,\s]+(?:\band\b\s*\d+(?:\.\d+)?)+|[\d.,\s]{3,})/i.exec(clean);
  if (avgMatch) {
    const nums = avgMatch[1]?.match(/\d+(?:\.\d+)?/g);
    if (nums && nums.length >= 2) {
      pushVerified(`(${nums.join(' + ')}) / ${nums.length}`);
    }
  }

  if (extractedNumbers.length === 0 && verified.length === 0 && mcqOptions.length === 0) {
    return null;
  }

  const lines: string[] = [];
  if (verified.length > 0) {
    lines.push(
      'Deterministic arithmetic check (computed safely from explicit values in prompt):',
      ...verified.slice(0, 6).map((v) => `- ${v.expression} = ${v.formatted}`),
    );
  }
  if (mcqOptions.length > 0) {
    lines.push(`Detected MCQ options (${mcqOptions.length}): ${mcqOptions.join(' | ')}`);
  }

  return {
    extractedNumbers,
    verifiedCalculations: verified,
    mcqOptions,
    summaryHint: lines.join('\n'),
  };
}
