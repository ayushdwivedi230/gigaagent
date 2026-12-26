import test from 'node:test';
import assert from 'node:assert/strict';
import type { SuggestionItem } from '../src/shared/types';
import { readyAnswerForQuestion, readerShortcut } from '../src/renderer/src/state/answerReader';

const answer: SuggestionItem = { id: 'a1', sessionId: 's1', createdAt: '2026-12-26T00:00:00Z', type: 'answer_tip', title: 'Indexes', question: 'What is an index?', source: 'gemini', content: 'A database index speeds lookups.' };

test('ready requires matching completed answer and active session, never a local tip or empty result', () => {
  assert.equal(readyAnswerForQuestion(answer, ' what is an INDEX? ', 's1', false), answer);
  assert.equal(readyAnswerForQuestion(answer, 'Explain a different topic', 's1', false), null);
  assert.equal(readyAnswerForQuestion(answer, answer.question!, 's2', false), null);
  assert.equal(readyAnswerForQuestion(answer, answer.question!, 's1', true), null);
  assert.equal(readyAnswerForQuestion({ ...answer, content: ' ' }, answer.question!, 's1', false), null);
  assert.equal(readyAnswerForQuestion({ ...answer, source: 'heuristic' }, answer.question!, 's1', false), null);
});
const event = { key: 'Enter', repeat: false, isComposing: false, defaultPrevented: false, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, focused: true, editable: false, blocked: false, viewing: false, ready: true };
test('Enter opens only a completed answer in a focused non-editable visible app; 9 returns only from reader', () => {
  assert.equal(readerShortcut(event), 'open');
  assert.equal(readerShortcut({ ...event, key: '9', viewing: true }), 'back');
  assert.equal(readerShortcut({ ...event, key: '9' }), null);
  assert.equal(readerShortcut({ ...event, ready: false }), null);
  for (const patch of [{ focused: false }, { editable: true }, { blocked: true }, { repeat: true }, { isComposing: true }, { ctrlKey: true }, { defaultPrevented: true }, { viewing: true }]) assert.equal(readerShortcut({ ...event, ...patch }), null);
});

import { highlightCode } from '../src/renderer/src/state/codeHighlight';
test('code highlighting is text-only, bounded and preserves exact original code', () => {
  const code = `const value = 42; // example
const html = "<script>";`;
  const tokens = highlightCode(code, 'typescript');
  assert.equal(tokens.map(t => t.text).join(''), code);
  assert.ok(tokens.some(t => t.kind === 'keyword'));
  assert.ok(tokens.some(t => t.kind === 'number'));
  assert.ok(tokens.some(t => t.kind === 'comment'));
  assert.equal(highlightCode(code, 'unknown')[0]?.text, code);
  assert.equal(highlightCode('x'.repeat(17000), 'js').length, 1);
});
