import type { SpeakerKind, SpeakerRole } from '@shared/types';

export interface BufferedUtterance {
  utteranceId: string;
  speaker: SpeakerKind;
  speakerId: string;
  speakerRole: SpeakerRole;
  speakerConfidence: number;
  text: string;
  segmentIds: string[];
  startedAtMs: number;
  lastEndMs: number;
  lastUpdatedAt: number;
  speechFinalSeen: boolean;
  utteranceEndSeen: boolean;
  avgSttConfidence: number | undefined;
  generation: number;
}

export interface CompletionAssessment {
  isComplete: boolean;
  score: number;
  reason: string;
  /** Suggested adaptive flush delay in ms (null = wait for more speech/endpoint). */
  recommendedWaitMs: number | null;
}

const DANGLING_END_WORDS =
  /\b(a|an|the|and|or|but|so|because|if|when|while|about|between|of|in|on|at|to|for|with|from|into|onto|by|as|than|that|which|who|whom|whose|your|my|their|our|its|is|are|was|were|be|been|being|can|could|would|should|will|do|does|did|have|has|had|explain|describe|implement|write|compare|discuss|clarify|tell|show|give|walk|suppose|imagine|calculate|compute|find|determine|evaluate|plus|minus|times|divided|equals|um|uh|hmm|wait|sorry|actually)\s*$/i;

const SETUP_ONLY_PREFIX = /^(suppose|imagine|assume|given|let's say|let us say|consider|say|if a|a train|a shopkeeper|two pipes|there are)\b/i;

const COMPLETE_CONVERSATIONAL_ASK =
  /^(tell me about|walk me through|describe|explain|compare|write|implement|design|debug|fix|optimize|give me|show me|calculate|compute|determine|evaluate|find|solve|how|what|why|when|where|who|which|can you|could you|would you)\b/i;

const ASK_CLAUSE_WORDS =
  /\b(how|what|why|which|find|return|write|implement|explain|calculate|compute|determine|evaluate|solve|choose|select|prove)\b/i;

const MULTI_PART_TRAILING =
  /\b(for example|e\.g\.|such as|including|secondly|also|and then|furthermore|where|whose|given that)\s*$/i;

function joinFragments(prev: string, next: string): string {
  const a = prev.trim();
  const b = next.trim();
  if (!a) return b;
  if (!b) return a;
  if (a.endsWith('...') || a.endsWith('…')) {
    return `${a.slice(0, a.endsWith('...') ? -3 : -1).trim()} ${b}`.trim();
  }
  if (/^[,.;:!?]/.test(b)) return `${a}${b}`;
  return `${a} ${b}`;
}

function hasUnclosedPair(text: string): boolean {
  const parens = (text.match(/\(/g)?.length ?? 0) - (text.match(/\)/g)?.length ?? 0);
  const brackets = (text.match(/\[/g)?.length ?? 0) - (text.match(/\]/g)?.length ?? 0);
  const quotes = (text.match(/"/g)?.length ?? 0) % 2 !== 0;
  return parens > 0 || brackets > 0 || quotes;
}

/**
 * Assesses whether an accumulated speaker utterance is grammatically and semantically
 * complete enough to classify and answer. Never fires on dangling mid-sentence fragments.
 */
export function assessUtteranceCompletion(
  text: string,
  signals: { speechFinal?: boolean; utteranceEnd?: boolean; pauseToleranceMs?: number } = {},
): CompletionAssessment {
  const clean = text.trim();
  if (!clean) {
    return { isComplete: false, score: 0, reason: 'Empty utterance', recommendedWaitMs: null };
  }

  // Explicit incomplete ellipsis or trailing connector punctuation.
  if (/(\.\.\.|…|[,;:\-—])$/.test(clean)) {
    return { isComplete: false, score: 0.15, reason: 'Trailing ellipsis or mid-clause punctuation', recommendedWaitMs: null };
  }

  if (hasUnclosedPair(clean)) {
    return { isComplete: false, score: 0.25, reason: 'Unclosed parentheses or quotes', recommendedWaitMs: null };
  }

  const stripped = clean.replace(/[.!?]+$/, '').trim();
  const words = stripped.split(/\s+/).filter(Boolean);

  if (DANGLING_END_WORDS.test(stripped) || MULTI_PART_TRAILING.test(stripped)) {
    return { isComplete: false, score: 0.2, reason: 'Sentence ends with dangling word or setup phrase', recommendedWaitMs: null };
  }

  // Numerical / word-problem premise ("A train 120 meters long..." or "Suppose...") without an ask clause yet.
  const hasNumericalSetup = /\d/.test(stripped) && words.length < 18 && !clean.endsWith('?') && !ASK_CLAUSE_WORDS.test(stripped);
  if ((SETUP_ONLY_PREFIX.test(stripped) && !clean.endsWith('?') && !ASK_CLAUSE_WORDS.test(stripped)) || hasNumericalSetup) {
    return { isComplete: false, score: 0.3, reason: 'Premise or numerical condition awaiting final question clause', recommendedWaitMs: null };
  }

  // Trailing bare number or unit mid-dictation ("speed is 60 km") without terminal punctuation.
  if (!clean.endsWith('?') && !clean.endsWith('.') && /\b\d+(?:\.\d+)?(?:\s*(?:%|km|m|hr|hrs|hours?|min|mins|sec|secs|rs|rupees|dollars))?$/i.test(stripped) && !/\bequals?\b/i.test(stripped)) {
    return { isComplete: false, score: 0.35, reason: 'Trailing number or unit awaiting rest of condition', recommendedWaitMs: null };
  }

  // Very short fragments (< 3 words) are incomplete unless they are explicit questions like "Why?"
  if (words.length < 3 && !clean.endsWith('?')) {
    return { isComplete: false, score: 0.25, reason: 'Fragment too short to be complete', recommendedWaitMs: null };
  }

  const hasQuestionMark = clean.endsWith('?');
  const hasPeriod = clean.endsWith('.');
  const isCompleteAskPhrase = COMPLETE_CONVERSATIONAL_ASK.test(stripped) && words.length >= 4;
  // Scale adaptive pause slightly when the user requests longer pause tolerance (e.g. numerical problems)
  const scale = signals.pauseToleranceMs ? Math.max(0.6, Math.min(2.2, signals.pauseToleranceMs / 1400)) : 1;
  const scaled = (ms: number): number => Math.round(ms * scale);

  if (hasQuestionMark) {
    const waitMs = scaled(signals.utteranceEnd ? 60 : signals.speechFinal ? 180 : 380);
    return { isComplete: true, score: 0.96, reason: 'Complete question with terminal question mark', recommendedWaitMs: waitMs };
  }

  if (hasPeriod && (words.length >= 4 || (words.length >= 3 && COMPLETE_CONVERSATIONAL_ASK.test(stripped)))) {
    const waitMs = scaled(signals.utteranceEnd ? 80 : signals.speechFinal ? 220 : 480);
    return { isComplete: true, score: 0.9, reason: 'Complete sentence with terminal period', recommendedWaitMs: waitMs };
  }

  if ((signals.utteranceEnd || signals.speechFinal) && (isCompleteAskPhrase || words.length >= 5)) {
    const waitMs = scaled(signals.utteranceEnd ? 90 : 320);
    return { isComplete: true, score: 0.84, reason: 'Endpoint reached on complete utterance', recommendedWaitMs: waitMs };
  }

  if (words.length >= 6 && isCompleteAskPhrase) {
    return { isComplete: true, score: 0.78, reason: 'Complete conversational instruction without punctuation', recommendedWaitMs: scaled(650) };
  }

  return { isComplete: false, score: 0.45, reason: 'Awaiting end-of-turn signal or rest of sentence', recommendedWaitMs: null };
}

/**
 * Buffers consecutive finalized transcript fragments per speaker ID, suppresses duplicate
 * segment IDs, and merges fragments until semantic completion + end-of-turn signals arrive.
 */
export class UtteranceBuffer {
  private readonly buffers = new Map<string, BufferedUtterance>();
  private readonly seenSegmentIds = new Set<string>();
  private readonly seenSegmentOrder: string[] = [];
  private utteranceCounter = 0;
  private generationCounter = 0;
  private readonly maxSeenIds = 1000;

  pushFinalSegment(input: {
    segmentId: string;
    speaker: SpeakerKind;
    speakerId: string;
    speakerRole: SpeakerRole;
    speakerConfidence: number;
    text: string;
    startMs: number;
    endMs: number | null;
    speechFinal?: boolean | undefined;
    sttConfidence?: number | undefined;
    nowMs?: number | undefined;
    maxJoinGapMs?: number | undefined;
  }): { buffer: BufferedUtterance; duplicate: boolean } {
    const now = input.nowMs ?? Date.now();
    if (this.seenSegmentIds.has(input.segmentId)) {
      const existing = this.buffers.get(input.speakerId);
      if (existing) return { buffer: existing, duplicate: true };
      return {
        buffer: {
          utteranceId: `utt_dup_${input.segmentId}`,
          speaker: input.speaker,
          speakerId: input.speakerId,
          speakerRole: input.speakerRole,
          speakerConfidence: input.speakerConfidence,
          text: input.text.trim(),
          segmentIds: [input.segmentId],
          startedAtMs: input.startMs,
          lastEndMs: input.endMs ?? input.startMs,
          lastUpdatedAt: now,
          speechFinalSeen: Boolean(input.speechFinal),
          utteranceEndSeen: false,
          avgSttConfidence: input.sttConfidence,
          generation: this.generationCounter,
        },
        duplicate: true,
      };
    }

    this.recordSeenSegment(input.segmentId);
    const generation = ++this.generationCounter;

    const existing = this.buffers.get(input.speakerId);
    const joinWindowMs = input.maxJoinGapMs ?? 9000;
    const canAppend =
      existing &&
      now - existing.lastUpdatedAt < joinWindowMs &&
      // Do not glue a new sentence onto an already-punctuated complete question if a long pause passed
      !(existing.utteranceEndSeen && /[.?!]$/.test(existing.text));

    if (canAppend && existing) {
      existing.text = joinFragments(existing.text, input.text);
      existing.speakerRole = input.speakerRole;
      existing.speakerConfidence = Math.max(existing.speakerConfidence, input.speakerConfidence);
      existing.segmentIds.push(input.segmentId);
      existing.lastEndMs = input.endMs ?? existing.lastEndMs;
      existing.lastUpdatedAt = now;
      existing.speechFinalSeen = Boolean(input.speechFinal);
      existing.utteranceEndSeen = false;
      existing.generation = generation;
      if (typeof input.sttConfidence === 'number') {
        existing.avgSttConfidence =
          existing.avgSttConfidence !== undefined ? (existing.avgSttConfidence + input.sttConfidence) / 2 : input.sttConfidence;
      }
      return { buffer: existing, duplicate: false };
    }

    const created: BufferedUtterance = {
      utteranceId: `utt_${++this.utteranceCounter}`,
      speaker: input.speaker,
      speakerId: input.speakerId,
      speakerRole: input.speakerRole,
      speakerConfidence: input.speakerConfidence,
      text: input.text.trim(),
      segmentIds: [input.segmentId],
      startedAtMs: input.startMs,
      lastEndMs: input.endMs ?? input.startMs,
      lastUpdatedAt: now,
      speechFinalSeen: Boolean(input.speechFinal),
      utteranceEndSeen: false,
      avgSttConfidence: input.sttConfidence,
      generation,
    };
    this.buffers.set(input.speakerId, created);
    return { buffer: created, duplicate: false };
  }

  markUtteranceEnd(speakerId: string, nowMs = Date.now()): BufferedUtterance | null {
    const existing = this.buffers.get(speakerId);
    if (!existing) return null;
    existing.utteranceEndSeen = true;
    existing.speechFinalSeen = true;
    existing.lastUpdatedAt = nowMs;
    return existing;
  }

  getBuffer(speakerId: string): BufferedUtterance | null {
    return this.buffers.get(speakerId) ?? null;
  }

  consume(speakerId: string): BufferedUtterance | null {
    const existing = this.buffers.get(speakerId) ?? null;
    if (existing) this.buffers.delete(speakerId);
    return existing;
  }

  clearSpeaker(speakerId: string): void {
    this.buffers.delete(speakerId);
  }

  clear(): void {
    this.buffers.clear();
    this.seenSegmentIds.clear();
    this.seenSegmentOrder.length = 0;
  }

  private recordSeenSegment(id: string): void {
    this.seenSegmentIds.add(id);
    this.seenSegmentOrder.push(id);
    if (this.seenSegmentOrder.length > this.maxSeenIds) {
      const oldest = this.seenSegmentOrder.shift();
      if (oldest) this.seenSegmentIds.delete(oldest);
    }
  }
}
