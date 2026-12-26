export type CodeToken = { kind: 'plain' | 'keyword' | 'string' | 'comment' | 'number'; text: string };
const supported = /^(cpp|c\+\+|c|java|python|py|javascript|js|typescript|ts|sql|jsx|tsx)$/i;
const keywords = new Set('if else return for while do switch case break continue class public private protected static void new const let var function async await import export from try catch finally throw throws interface type extends implements int float double char boolean bool string long short struct enum namespace using include template typename null nullptr true false def self print elif pass yield lambda with as in is not and or None True False select where join on group by order having limit offset distinct union all insert update delete into values set create table alter drop inner left right outer asc desc count sum avg min max begin end'.toLowerCase().split(' '));
/** Small text-only lexical highlighter. Never interprets HTML or runs code. */
export function highlightCode(code: string, language: string): CodeToken[] {
  if (!supported.test(language.trim()) || code.length > 16000) return [{ kind: 'plain', text: code }];
  const regex = /\/\*[\s\S]*?\*\/|\/\/[^\n]*|--[^\n]*|#[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_$][\w$]*\b/g;
  const out: CodeToken[] = [];
  let offset = 0;
  for (const match of code.matchAll(regex)) {
    if (out.length > 1800) break;
    const text = match[0]!, start = match.index!;
    if (start > offset) out.push({ kind: 'plain', text: code.slice(offset, start) });
    const kind = /^(\/\/|\/\*|--|#)/.test(text) ? 'comment' : /^["'`]/.test(text) ? 'string' : /^\d/.test(text) ? 'number' : keywords.has(text.toLowerCase()) ? 'keyword' : 'plain';
    out.push({ kind, text }); offset = start + text.length;
  }
  if (offset < code.length) out.push({ kind: 'plain', text: code.slice(offset) });
  return out;
}
