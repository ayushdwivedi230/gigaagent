import { err, ok } from './types';
import type {
  QuickActionCommand,
  QuickActionUiReport,
  Result,
  TranscriptSegment,
} from './types';

export const QUICK_ACTION_COMMANDS: readonly QuickActionCommand[] = [
  'ask-ai',
  'capture-screen',
  'toggle-voice',
  'confirm-screen',
  'discard-screen',
  'cancel',
];

export type QuickActionKeyIntent =
  | 'ask-ai'
  | 'capture-screen'
  | 'toggle-voice'
  | 'confirm-screen'
  | 'hide'
  | 'close-and-cancel';

export interface EditableTargetLike {
  tagName?: string | undefined;
  isContentEditable?: boolean | undefined;
  getAttribute?: ((name: string) => string | null) | undefined;
}

export interface KeyEventLike {
  key: string;
  repeat?: boolean | undefined;
  ctrlKey?: boolean | undefined;
  metaKey?: boolean | undefined;
  altKey?: boolean | undefined;
  target?: EditableTargetLike | null | undefined;
}

export type QuickAskResolution =
  | { ok: true; question: string; context?: string; useVisionOnly: boolean }
  | { ok: false; reason: string };

const TRIVIAL_UTTERANCES = new Set([
  'ok',
  'okay',
  'k',
  'yes',
  'yeah',
  'yep',
  'no',
  'nope',
  'hi',
  'hello',
  'hey',
  'thanks',
  'thank you',
  'got it',
  'sounds good',
  'alright',
  'all right',
  'sure',
  'uh',
  'um',
  'hmm',
  'hm',
  'cool',
  'nice',
  'right',
]);

export function parseQuickActionCommand(input: unknown): Result<QuickActionCommand> {
  if (typeof input !== 'string' || !(QUICK_ACTION_COMMANDS as readonly string[]).includes(input)) {
    return err('INVALID_REQUEST', 'Unknown Quick Action command.');
  }
  return ok(input as QuickActionCommand);
}

export function parseQuickActionHeight(input: unknown): Result<number> {
  if (typeof input !== 'number' || !Number.isFinite(input)) {
    return err('INVALID_REQUEST', 'Invalid Quick Action overlay height.');
  }
  const clamped = Math.round(Math.min(680, Math.max(180, input)));
  return ok(clamped);
}

export function parseQuickActionUiReport(input: unknown): Result<QuickActionUiReport> {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return err('INVALID_REQUEST', 'Malformed Quick Action status payload.');
  }
  const raw = input as Record<string, unknown>;
  const out: QuickActionUiReport = {
    isGenerating: raw.isGenerating === true,
    isCapturingScreen: raw.isCapturingScreen === true,
    hasTranscriptContext: raw.hasTranscriptContext === true,
  };
  if (raw.feedback === null) {
    out.feedback = null;
  } else if (typeof raw.feedback === 'object' && raw.feedback !== null && !Array.isArray(raw.feedback)) {
    const fb = raw.feedback as Record<string, unknown>;
    const kind = fb.kind === 'error' || fb.kind === 'success' || fb.kind === 'info' ? fb.kind : 'info';
    const text = typeof fb.text === 'string' ? fb.text.trim().slice(0, 400) : '';
    const at = typeof fb.at === 'number' && Number.isFinite(fb.at) ? fb.at : Date.now();
    if (text) out.feedback = { kind, text, at };
  }
  return ok(out);
}

/**
 * Returns true if the event target is a text-editing control where single-letter
 * shortcuts must never hijack normal typing.
 */
export function isEditableElementLike(target: EditableTargetLike | null | undefined): boolean {
  if (!target) return false;
  if (target.isContentEditable) return true;
  const tag = typeof target.tagName === 'string' ? target.tagName.toUpperCase() : '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  const role = target.getAttribute?.('role');
  return role === 'textbox' || role === 'searchbox' || role === 'combobox';
}

/**
 * Maps a keyboard event to a Quick Action intent ONLY when the Quick Action overlay is
 * active/open, never on key-repeat, never with modifier chords, and never inside text inputs.
 */
export function classifyQuickActionKey(
  event: KeyEventLike,
  options: { overlayOpen: boolean; hasPendingScreenshot: boolean },
): QuickActionKeyIntent | null {
  if (!options.overlayOpen) return null;
  if (event.repeat) return null;
  if (event.ctrlKey || event.metaKey || event.altKey) return null;
  if (isEditableElementLike(event.target)) return null;

  const key = event.key.toLowerCase();
  if (key === 'escape') return 'close-and-cancel';
  if (key === 'enter' && options.hasPendingScreenshot) return 'confirm-screen';
  if (key === 'h') return 'hide';
  if (key === 'p') return 'ask-ai';
  if (key === 'c') return 'capture-screen';
  if (key === 'v') return 'toggle-voice';
  return null;
}

function isSubstantiveUtterance(text: string): boolean {
  const normalized = text
    .trim()
    .toLowerCase()
    .replace(/[.!?,;:]+$/g, '')
    .trim();
  if (normalized.length < 6) return false;
  return !TRIVIAL_UTTERANCES.has(normalized);
}

/**
 * Resolves the best prompt + conversation context for `[P] Ask AI` from recent transcript
 * segments and confirmed screen context. Returns an explicit refusal reason when context
 * is insufficient so Gemini is never called to hallucinate an unrelated answer.
 */
export function resolveQuickAskRequest(
  segments: readonly TranscriptSegment[],
  hasConfirmedScreenshot: boolean,
  allowCloudScreenshots: boolean,
): QuickAskResolution {
  const recent = segments.filter((s) => s.isFinal && s.text.trim().length > 0).slice(-12);
  const substantive = recent.filter((s) => isSubstantiveUtterance(s.text));

  if (substantive.length > 0) {
    const context = recent.map((s) => `${s.speaker === 'system' ? '[Other speaker]' : '[You]'}: ${s.text.trim()}`).join('\n');

    // Prefer the latest substantive utterance from the other speaker if it's recent (last 2),
    // otherwise the latest substantive utterance overall.
    const tail = substantive.slice(-2);
    const latestOther = [...tail].reverse().find((s) => s.speaker === 'system');
    const chosen = latestOther ?? substantive[substantive.length - 1]!;

    // If the prior substantive segment has the same speaker and forms a short multi-part prompt, combine them.
    const idx = substantive.lastIndexOf(chosen);
    const prev = idx > 0 ? substantive[idx - 1]! : null;
    let question = chosen.text.trim();
    if (prev && prev.speaker === chosen.speaker && prev.text.trim().length + question.length <= 240) {
      question = `${prev.text.trim()} ${question}`;
    }

    return { ok: true, question, context, useVisionOnly: false };
  }

  if (hasConfirmedScreenshot) {
    if (!allowCloudScreenshots) {
      return {
        ok: false,
        reason: 'Sending screenshots to Gemini is turned off in Settings → Privacy. Turn it on or start Voice capture (V) first.',
      };
    }
    return {
      ok: true,
      question: 'Analyze the captured screenshot and answer the question, code problem, or error shown.',
      useVisionOnly: true,
    };
  }

  return {
    ok: false,
    reason: 'Not enough context yet. Start Voice capture (V), capture a screen (C), or type a question in GigaAgent.',
  };
}
