import type { SuggestionItem } from '@shared/types';

/** A ready result is completed content, never a pipeline label or a stale session's result. */
export function readyAnswerForQuestion(answer: SuggestionItem | null, question: string, sessionId: string | undefined, generating: boolean): SuggestionItem | null {
  if (!answer || generating || answer.source === 'heuristic' || !answer.content.trim()) return null;
  if (sessionId && answer.sessionId !== sessionId) return null;
  const normalize = (value: string) => value.trim().replace(/[.!?]+$/, '').replace(/\s+/g, ' ').toLocaleLowerCase();
  if (question.trim() && normalize(answer.question || answer.title) !== normalize(question)) return null;
  return answer;
}

/** Only normal unmodified keyboard events targeting the focused app's non-editable surface. */
export function readerShortcut(input: { key: string; repeat: boolean; isComposing: boolean; defaultPrevented: boolean; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean; focused: boolean; editable: boolean; blocked: boolean; viewing: boolean; ready: boolean }): 'open' | 'back' | null {
  if (!input.focused || input.editable || input.blocked || input.repeat || input.isComposing || input.defaultPrevented || input.ctrlKey || input.metaKey || input.altKey || input.shiftKey) return null;
  if (input.key === 'Enter' && !input.viewing && input.ready) return 'open';
  if (input.key === '9' && input.viewing) return 'back';
  return null;
}
