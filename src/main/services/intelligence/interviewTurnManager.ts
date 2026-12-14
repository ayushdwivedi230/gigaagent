import type {
  InterviewTurnState,
  SessionMode,
  SpeakerIntelligenceSnapshot,
  SpeakerRole,
  TranscriptSegment,
  TranscriptionSensitivity,
  TurnPhase,
} from '@shared/types';
import { sensitivityConfidenceFloor } from '../deepgramParser';
import { SpeakerAttributionService } from './speakerAttributionService';
import { assessUtteranceCompletion, UtteranceBuffer } from './utteranceBuffer';
import type { BufferedUtterance } from './utteranceBuffer';
import { InterviewQuestionClassifier } from './interviewQuestionClassifier';
import type { InterviewClassificationResult } from './interviewQuestionClassifier';
import { logDiag } from '../diagnosticsLogger';

export interface TriggeredInterviewQuestion {
  utterance: BufferedUtterance;
  classification: InterviewClassificationResult;
  candidateResponse?: string | undefined;
}

export interface InterviewTurnManagerOptions {
  onStateChange?: (snapshot: SpeakerIntelligenceSnapshot) => void;
  onTriggerQuestion: (decision: TriggeredInterviewQuestion) => void;
  onCancelPendingAuto?: () => void;
  minSpeakerConfidence?: number;
  incompleteTimeoutMs?: number;
  selfSilenceRecoveryMs?: number;
  pauseToleranceMs?: number;
  transcriptionSensitivity?: TranscriptionSensitivity;
  waitForCandidateCompletion?: boolean;
}

function mapStateToPhase(state: InterviewTurnState): TurnPhase {
  switch (state) {
    case 'IDLE':
      return 'idle';
    case 'INTERVIEWER_SPEAKING':
      return 'collecting_utterance';
    case 'QUESTION_PENDING':
      return 'evaluating_completeness';
    case 'QUESTION_COMPLETE':
      return 'question_ready';
    case 'SELF_SPEAKING':
      return 'user_speaking';
    case 'GENERATING_ANSWER':
      return 'generating_feedback';
    case 'WAITING_FOR_NEXT_QUESTION':
      return 'completed';
    case 'LISTENING_TO_INTERVIEWER':
    case 'UNKNOWN_SPEAKER':
    default:
      return 'listening';
  }
}

/**
 * Authoritative interview turn-taking state machine and response trigger gate.
 * Ensures automatic answers only fire when a confidently identified INTERVIEWER finishes
 * a complete question directed to the candidate, and never from SELF speech or fragments.
 */
export class InterviewTurnManager {
  readonly attribution = new SpeakerAttributionService();
  readonly buffer = new UtteranceBuffer();
  readonly classifier = new InterviewQuestionClassifier();

  private readonly onStateChange: ((snapshot: SpeakerIntelligenceSnapshot) => void) | undefined;
  private readonly onTriggerQuestion: (decision: TriggeredInterviewQuestion) => void;
  private readonly onCancelPendingAuto: (() => void) | undefined;
  private readonly minSpeakerConfidence: number;
  private incompleteTimeoutMs: number;
  private readonly selfSilenceRecoveryMs: number;
  private pauseToleranceMs: number;
  private minSttConfidence: number;
  private waitForCandidateCompletion: boolean;

  private state: InterviewTurnState = 'IDLE';
  private mode: SessionMode = 'mock-interview';
  private paused = false;
  private activeSpeakerRole: SpeakerRole = 'UNKNOWN';
  private activeSpeakerId: string | null = null;
  private activeSpeakerConfidence = 0;
  private pendingQuestionText: string | null = null;
  private detectedCategory: string | null = null;
  private candidateResponseBuffer = '';
  private readyDecision: TriggeredInterviewQuestion | null = null;
  private lastClassificationReason: string | null = null;
  private activeGenerationToken = 0;
  private readonly processedUtteranceIds = new Set<string>();
  private readonly processedNormalizedTexts = new Map<string, number>();

  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private incompleteTimer: ReturnType<typeof setTimeout> | null = null;
  private recoveryTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingSpeakerId: string | null = null;
  private activeTopic: string | undefined;
  private activeLanguage: string | undefined;

  constructor(options: InterviewTurnManagerOptions) {
    this.onStateChange = options.onStateChange;
    this.onTriggerQuestion = options.onTriggerQuestion;
    this.onCancelPendingAuto = options.onCancelPendingAuto;
    this.minSpeakerConfidence = options.minSpeakerConfidence ?? 0.7;
    this.pauseToleranceMs = options.pauseToleranceMs ?? 1400;
    this.incompleteTimeoutMs = options.incompleteTimeoutMs ?? Math.max(2400, this.pauseToleranceMs + 1000);
    this.selfSilenceRecoveryMs = options.selfSilenceRecoveryMs ?? 2500;
    this.minSttConfidence = sensitivityConfidenceFloor(options.transcriptionSensitivity ?? 'balanced');
    this.waitForCandidateCompletion = options.waitForCandidateCompletion ?? false;
  }

  configure(opts: {
    pauseToleranceMs?: number;
    transcriptionSensitivity?: TranscriptionSensitivity;
    waitForCandidateCompletion?: boolean;
  }): void {
    if (typeof opts.pauseToleranceMs === 'number' && Number.isFinite(opts.pauseToleranceMs)) {
      this.pauseToleranceMs = Math.max(500, Math.min(4000, opts.pauseToleranceMs));
      this.incompleteTimeoutMs = Math.max(2000, this.pauseToleranceMs + 1000);
    }
    if (opts.transcriptionSensitivity) {
      this.minSttConfidence = sensitivityConfidenceFloor(opts.transcriptionSensitivity);
    }
    if (typeof opts.waitForCandidateCompletion === 'boolean') {
      this.waitForCandidateCompletion = opts.waitForCandidateCompletion;
    }
    this.emitState();
  }

  reset(sessionActive: boolean, mode: SessionMode, options?: { inPersonMode?: boolean }): void {
    this.clearTimers();
    this.mode = mode;
    this.paused = false;
    this.attribution.reset(options);
    this.buffer.clear();
    this.processedUtteranceIds.clear();
    this.processedNormalizedTexts.clear();
    this.activeSpeakerRole = 'UNKNOWN';
    this.activeSpeakerId = null;
    this.activeSpeakerConfidence = 0;
    this.pendingQuestionText = null;
    this.detectedCategory = null;
    this.candidateResponseBuffer = '';
    this.readyDecision = null;
    this.lastClassificationReason = null;
    this.pendingSpeakerId = null;
    this.activeGenerationToken = 0;
    this.activeTopic = undefined;
    this.activeLanguage = undefined;
    this.state = sessionActive ? 'LISTENING_TO_INTERVIEWER' : 'IDLE';
    this.emitState();
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    if (paused) {
      this.clearTimers();
    }
    this.emitState();
  }

  setTopicContext(activeTopic?: string, activeLanguage?: string): void {
    this.activeTopic = activeTopic;
    this.activeLanguage = activeLanguage;
  }

  markAnswerCompleted(): void {
    if (this.state === 'GENERATING_ANSWER') {
      this.state = 'WAITING_FOR_NEXT_QUESTION';
      this.emitState();
    }
  }

  setSpeakerRole(speakerId: string, role: SpeakerRole): SpeakerIntelligenceSnapshot {
    this.attribution.setSpeakerRole(speakerId, role);
    if (this.activeSpeakerId === speakerId) {
      this.activeSpeakerRole = role;
      this.activeSpeakerConfidence = role === 'UNKNOWN' ? 0.4 : 0.98;
    }
    this.emitState();
    return this.getSnapshot();
  }

  startCalibration(options?: { inPersonMode?: boolean }): SpeakerIntelligenceSnapshot {
    this.attribution.startCalibration(options);
    this.lastClassificationReason = 'Listening for interviewer speech to calibrate speaker role…';
    this.emitState();
    return this.getSnapshot();
  }

  finishCalibration(interviewerSpeakerId?: string): SpeakerIntelligenceSnapshot {
    this.attribution.finishCalibration(interviewerSpeakerId);
    const id = this.attribution.getInterviewerSpeakerId();
    this.lastClassificationReason = id ? `Interviewer calibrated (${id}).` : 'Calibration finished.';
    this.emitState();
    return this.getSnapshot();
  }

  setInPersonMode(enabled: boolean): SpeakerIntelligenceSnapshot {
    this.attribution.setInPersonMode(enabled);
    this.emitState();
    return this.getSnapshot();
  }

  clearPendingQuestion(): void {
    this.clearFlushTimers();
    this.buffer.clear();
    this.pendingQuestionText = null;
    this.detectedCategory = null;
    this.candidateResponseBuffer = '';
    this.readyDecision = null;
    this.pendingSpeakerId = null;
    if (this.state !== 'IDLE' && this.state !== 'GENERATING_ANSWER') {
      this.state = 'LISTENING_TO_INTERVIEWER';
    }
    this.emitState();
  }

  /**
   * Immediately triggers generation for a ready or currently buffered interviewer question
   * (used by the explicit "Generate Answer" button in practice sessions).
   */
  triggerPendingNow(): TriggeredInterviewQuestion | null {
    if (this.readyDecision) {
      const decision: TriggeredInterviewQuestion = {
        ...this.readyDecision,
        candidateResponse: this.candidateResponseBuffer.trim() || undefined,
      };
      this.readyDecision = null;
      this.candidateResponseBuffer = '';
      this.state = 'GENERATING_ANSWER';
      this.emitState();
      this.onTriggerQuestion(decision);
      return decision;
    }

    const spkId = this.pendingSpeakerId ?? this.attribution.getInterviewerSpeakerId();
    const buf = spkId ? this.buffer.getBuffer(spkId) : null;
    if (!buf || !buf.text.trim()) return null;

    const classification = this.classifier.classify({
      utteranceId: buf.utteranceId,
      text: buf.text,
      speakerRole: 'INTERVIEWER',
      speakerId: buf.speakerId,
      speakerConfidence: Math.max(this.minSpeakerConfidence, buf.speakerConfidence),
      sttConfidence: buf.avgSttConfidence,
      minSttConfidence: this.minSttConfidence,
      pauseToleranceMs: this.pauseToleranceMs,
      speechFinal: true,
      utteranceEnd: true,
      activeTopic: this.activeTopic,
      activeLanguage: this.activeLanguage,
    });

    const sealed = this.buffer.consume(buf.speakerId);
    if (!sealed) return null;
    this.processedUtteranceIds.add(sealed.utteranceId);
    this.pendingQuestionText = sealed.text;
    this.detectedCategory = classification.category ?? classification.intentMeta.primaryCategory ?? null;

    const decision: TriggeredInterviewQuestion = {
      utterance: sealed,
      classification,
      candidateResponse: this.candidateResponseBuffer.trim() || undefined,
    };
    this.candidateResponseBuffer = '';
    this.state = 'GENERATING_ANSWER';
    this.emitState();
    this.onTriggerQuestion(decision);
    return decision;
  }

  getSnapshot(): SpeakerIntelligenceSnapshot {
    const canGenerateNow = Boolean(
      this.readyDecision ||
        this.pendingQuestionText?.trim() ||
        (this.pendingSpeakerId && this.buffer.getBuffer(this.pendingSpeakerId)?.text.trim()),
    );
    return {
      state: this.state,
      phase: mapStateToPhase(this.state),
      mode: this.mode,
      inPersonMode: this.attribution.isInPersonMode(),
      calibrationActive: this.attribution.isCalibrationActive(),
      interviewerSpeakerId: this.attribution.getInterviewerSpeakerId(),
      selfSpeakerId: this.attribution.getSelfSpeakerId(),
      autoAssignFirstExternal: this.attribution.isAutoAssignFirstExternal(),
      activeSpeakerRole: this.activeSpeakerRole,
      activeSpeakerId: this.activeSpeakerId,
      activeSpeakerConfidence: this.activeSpeakerConfidence,
      pendingQuestionText: this.pendingQuestionText,
      recognizedQuestion: this.pendingQuestionText,
      detectedCategory: this.detectedCategory,
      canGenerateNow,
      candidateResponseText: this.candidateResponseBuffer || null,
      lastClassificationReason: this.lastClassificationReason,
      speakers: this.attribution.getSpeakers(),
    };
  }

  /**
   * Processes an incoming transcript segment (interim or final), updates speaker attribution
   * and turn-taking state, and schedules or blocks automatic question triggering.
   */
  handleSegment(segment: TranscriptSegment, nowMs = Date.now()): { role: SpeakerRole; speakerId: string; confidence: number } {
    const attributed = this.attribution.resolve({
      speaker: segment.speaker,
      speakerId: segment.speakerId,
      speakerRole: segment.speakerRole,
      speakerConfidence: segment.speakerConfidence,
      sttConfidence: segment.sttConfidence,
      text: segment.text,
      isFinal: segment.isFinal,
      timestampMs: nowMs,
    });

    // Guard against speaker-to-mic acoustic echo loops.
    if (attributed.isEchoLikely) {
      logDiag('TurnManager:EchoSuppressed', 'Suppressed probable microphone echo of system playback');
      return { role: attributed.role, speakerId: attributed.speakerId, confidence: attributed.confidence };
    }

    this.activeSpeakerRole = attributed.role;
    this.activeSpeakerId = attributed.speakerId;
    this.activeSpeakerConfidence = attributed.confidence;

    if (this.paused) {
      this.emitState();
      return { role: attributed.role, speakerId: attributed.speakerId, confidence: attributed.confidence };
    }

    // 1. SELF speech: transition to SELF_SPEAKING and NEVER interrupt or fire interviewer answers prematurely.
    if (attributed.role === 'SELF') {
      // If interviewer had a buffered fragment pending and user started talking, cancel pending flush.
      this.clearFlushTimers();
      this.state = 'SELF_SPEAKING';
      this.scheduleSelfRecovery();
      if (segment.isFinal && segment.text.trim()) {
        if (this.waitForCandidateCompletion && this.readyDecision) {
          this.candidateResponseBuffer = `${this.candidateResponseBuffer} ${segment.text.trim()}`.trim();
        }
        this.lastClassificationReason = 'SELF speech recorded; auto-generation paused while candidate speaks.';
      }
      this.emitState();
      return { role: attributed.role, speakerId: attributed.speakerId, confidence: attributed.confidence };
    }

    // 2. UNKNOWN / OTHER speaker: conservative handling — never trigger automatic answer.
    if (attributed.role !== 'INTERVIEWER') {
      this.state = attributed.role === 'UNKNOWN' ? 'UNKNOWN_SPEAKER' : 'LISTENING_TO_INTERVIEWER';
      this.lastClassificationReason =
        attributed.role === 'UNKNOWN'
          ? 'Speaker role is UNKNOWN — waiting instead of guessing.'
          : 'Other participant speech ignored.';
      this.emitState();
      return { role: attributed.role, speakerId: attributed.speakerId, confidence: attributed.confidence };
    }

    // 3. INTERVIEWER speech:
    // If we were already generating an answer and interviewer starts speaking NEW substantive speech,
    // cancel the stale in-flight request so the user never gets an answer to an interrupted/superseded prompt.
    if (this.state === 'GENERATING_ANSWER' && segment.text.trim().length >= 6) {
      logDiag('TurnManager:StaleCancel', 'Interviewer continued speaking during generation; cancelling stale auto answer');
      this.onCancelPendingAuto?.();
      this.state = 'INTERVIEWER_SPEAKING';
    }

    if (!segment.isFinal) {
      // Interim interviewer speech invalidates any pending flush timer (speaker is still talking!).
      this.clearFlushTimers();
      this.activeGenerationToken++;
      this.state = 'INTERVIEWER_SPEAKING';
      this.emitState();
      return { role: attributed.role, speakerId: attributed.speakerId, confidence: attributed.confidence };
    }

    // Final interviewer segment: buffer fragments for this speakerId.
    const { buffer, duplicate } = this.buffer.pushFinalSegment({
      segmentId: segment.id,
      speaker: segment.speaker,
      speakerId: attributed.speakerId,
      speakerRole: 'INTERVIEWER',
      speakerConfidence: attributed.confidence,
      text: segment.text,
      startMs: segment.startMs,
      endMs: segment.endMs,
      speechFinal: segment.speechFinal,
      sttConfidence: segment.sttConfidence,
      nowMs,
      maxJoinGapMs: Math.max(9000, this.pauseToleranceMs * 4),
    });

    if (duplicate) {
      return { role: attributed.role, speakerId: attributed.speakerId, confidence: attributed.confidence };
    }

    this.activeGenerationToken = buffer.generation;
    this.pendingSpeakerId = attributed.speakerId;
    this.pendingQuestionText = buffer.text;
    const previewMeta = this.classifier.classifierPreviewCategory?.(buffer.text) ?? null;
    if (previewMeta) this.detectedCategory = previewMeta;
    this.clearRecoveryTimer();

    const completion = assessUtteranceCompletion(buffer.text, {
      speechFinal: buffer.speechFinalSeen,
      utteranceEnd: buffer.utteranceEndSeen,
      pauseToleranceMs: this.pauseToleranceMs,
    });

    if (!completion.isComplete || completion.recommendedWaitMs === null) {
      this.state = 'QUESTION_PENDING';
      this.lastClassificationReason = completion.reason;
      this.clearFlushTimers();
      this.scheduleIncompleteExpiry(attributed.speakerId, buffer.generation);
      this.emitState();
      return { role: attributed.role, speakerId: attributed.speakerId, confidence: attributed.confidence };
    }

    this.state = 'QUESTION_PENDING';
    this.scheduleEvaluate(attributed.speakerId, buffer.generation, completion.recommendedWaitMs);
    this.emitState();
    return { role: attributed.role, speakerId: attributed.speakerId, confidence: attributed.confidence };
  }

  /** Called when Deepgram emits an explicit UtteranceEnd event for an audio stream. */
  handleUtteranceEnd(speakerId: string, nowMs = Date.now()): void {
    if (this.paused) return;
    const buf = this.buffer.markUtteranceEnd(speakerId, nowMs);
    if (!buf || buf.speakerRole !== 'INTERVIEWER') return;

    const completion = assessUtteranceCompletion(buf.text, {
      speechFinal: true,
      utteranceEnd: true,
      pauseToleranceMs: this.pauseToleranceMs,
    });
    if (completion.isComplete && completion.recommendedWaitMs !== null) {
      this.scheduleEvaluate(speakerId, buf.generation, completion.recommendedWaitMs);
    }
  }

  private scheduleEvaluate(speakerId: string, generationToken: number, waitMs: number): void {
    this.clearFlushTimers();
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.evaluateGateAndTrigger(speakerId, generationToken);
    }, waitMs);
  }

  private scheduleIncompleteExpiry(speakerId: string, generationToken: number): void {
    if (this.incompleteTimer) clearTimeout(this.incompleteTimer);
    this.incompleteTimer = setTimeout(() => {
      this.incompleteTimer = null;
      const buf = this.buffer.getBuffer(speakerId);
      if (!buf || buf.generation !== generationToken) return;
      const completion = assessUtteranceCompletion(buf.text, { speechFinal: true, utteranceEnd: true });
      if (completion.isComplete) {
        this.evaluateGateAndTrigger(speakerId, generationToken);
      } else {
        // Incomplete abandoned fragment: clear buffer and recover without firing Gemini.
        this.buffer.clearSpeaker(speakerId);
        this.pendingQuestionText = null;
        this.lastClassificationReason = `Incomplete fragment dropped: ${completion.reason}`;
        this.state = 'LISTENING_TO_INTERVIEWER';
        this.emitState();
      }
    }, this.incompleteTimeoutMs);
  }

  private scheduleSelfRecovery(): void {
    this.clearRecoveryTimer();
    this.recoveryTimer = setTimeout(() => {
      this.recoveryTimer = null;
      if (this.state === 'SELF_SPEAKING') {
        if (this.waitForCandidateCompletion && this.readyDecision && this.candidateResponseBuffer.trim().length > 0) {
          const decision: TriggeredInterviewQuestion = {
            ...this.readyDecision,
            candidateResponse: this.candidateResponseBuffer.trim(),
          };
          this.readyDecision = null;
          this.candidateResponseBuffer = '';
          this.state = 'GENERATING_ANSWER';
          this.emitState();
          this.onTriggerQuestion(decision);
          return;
        }
        this.state = this.readyDecision ? 'QUESTION_COMPLETE' : 'WAITING_FOR_NEXT_QUESTION';
        this.emitState();
      }
    }, this.selfSilenceRecoveryMs);
  }

  /**
   * Single authoritative Response Trigger Gate (Section 7).
   * Automatic interview answers fire ONLY if every condition passes.
   */
  private evaluateGateAndTrigger(speakerId: string, generationToken: number): void {
    if (this.paused || this.state === 'SELF_SPEAKING' || this.state === 'IDLE') return;
    const buf = this.buffer.getBuffer(speakerId);
    if (!buf) return;

    // 5. Newer interviewer speech has invalidated this pending utterance.
    if (buf.generation !== generationToken || this.activeGenerationToken !== generationToken) {
      return;
    }

    // 6. Utterance not already processed.
    if (this.processedUtteranceIds.has(buf.utteranceId)) return;
    const norm = buf.text.trim().toLowerCase().replace(/[?!.,;:'"()]/g, '').replace(/\s+/g, ' ');
    const lastSeenAt = this.processedNormalizedTexts.get(norm);
    if (lastSeenAt && Date.now() - lastSeenAt < 12_000) {
      this.buffer.consume(speakerId);
      this.state = 'LISTENING_TO_INTERVIEWER';
      this.emitState();
      return;
    }

    // 1. Speaker must still be confidently identified as INTERVIEWER.
    const speakerInfo = this.attribution.getSpeakers().find((s) => s.speakerId === speakerId);
    const currentRole = speakerInfo?.role ?? buf.speakerRole;
    const currentConfidence = speakerInfo?.confidence ?? buf.speakerConfidence;

    const classification = this.classifier.classify({
      utteranceId: buf.utteranceId,
      text: buf.text,
      speakerRole: currentRole,
      speakerId,
      speakerConfidence: currentConfidence,
      sttConfidence: buf.avgSttConfidence,
      minSttConfidence: this.minSttConfidence,
      pauseToleranceMs: this.pauseToleranceMs,
      speechFinal: buf.speechFinalSeen,
      utteranceEnd: buf.utteranceEndSeen,
      activeTopic: this.activeTopic,
      activeLanguage: this.activeLanguage,
    });

    this.lastClassificationReason = classification.reason;

    const gatePasses =
      classification.speakerRole === 'INTERVIEWER' &&
      currentConfidence >= this.minSpeakerConfidence &&
      classification.isComplete &&
      classification.isQuestion &&
      classification.isDirectedToCandidate;

    if (!gatePasses) {
      logDiag('TurnManager:GateBlocked', 'Response trigger gate blocked utterance', {
        speakerRole: classification.speakerRole,
        confidence: currentConfidence,
        questionType: classification.questionType,
        reason: classification.reason,
      });
      if (classification.isComplete) {
        this.buffer.consume(speakerId);
        this.pendingQuestionText = null;
        this.state = currentRole === 'UNKNOWN' ? 'UNKNOWN_SPEAKER' : 'LISTENING_TO_INTERVIEWER';
        this.emitState();
      }
      return;
    }

    // Gate passed: seal utterance, transition QUESTION_COMPLETE -> GENERATING_ANSWER (or hold for candidate turn if enabled).
    const sealed = this.buffer.consume(speakerId);
    if (!sealed) return;
    this.processedUtteranceIds.add(sealed.utteranceId);
    this.processedNormalizedTexts.set(norm, Date.now());
    this.pendingQuestionText = sealed.text;
    this.detectedCategory = classification.category ?? classification.intentMeta.primaryCategory ?? null;
    this.state = 'QUESTION_COMPLETE';
    this.emitState();

    if (this.waitForCandidateCompletion) {
      this.readyDecision = { utterance: sealed, classification };
      this.lastClassificationReason = `Question ready (${this.detectedCategory ?? 'General'}) — finish speaking or click Generate Answer.`;
      this.emitState();
      return;
    }

    this.state = 'GENERATING_ANSWER';
    this.emitState();
    this.onTriggerQuestion({ utterance: sealed, classification });
  }

  private clearFlushTimers(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.incompleteTimer) {
      clearTimeout(this.incompleteTimer);
      this.incompleteTimer = null;
    }
  }

  private clearRecoveryTimer(): void {
    if (this.recoveryTimer) {
      clearTimeout(this.recoveryTimer);
      this.recoveryTimer = null;
    }
  }

  private clearTimers(): void {
    this.clearFlushTimers();
    this.clearRecoveryTimer();
  }

  private emitState(): void {
    this.onStateChange?.(this.getSnapshot());
  }

  destroy(): void {
    this.clearTimers();
  }
}
