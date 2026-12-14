import type { SpeakerRole } from '@shared/types';
import { IntentClassifier } from './intentClassifier';
import { QuestionDetector } from './questionDetector';
import { assessUtteranceCompletion } from './utteranceBuffer';
import type { IntentMetadata } from './types';

export type InterviewQuestionType =
  | 'TECHNICAL'
  | 'DSA'
  | 'CODING'
  | 'QUANTITATIVE_APTITUDE'
  | 'LOGICAL_REASONING'
  | 'VERBAL_ABILITY'
  | 'DATA_INTERPRETATION'
  | 'PUZZLE'
  | 'SJT'
  | 'MANAGERIAL'
  | 'CRITICAL_THINKING'
  | 'GENERAL_KNOWLEDGE'
  | 'MIXED_DOMAIN'
  | 'PROJECT'
  | 'RESUME'
  | 'HR'
  | 'BEHAVIORAL'
  | 'FOLLOW_UP'
  | 'SCENARIO'
  | 'NON_QUESTION'
  | 'INCOMPLETE';

export interface InterviewClassificationResult {
  speakerRole: SpeakerRole;
  speakerId: string;
  questionType: InterviewQuestionType;
  category?: string;
  isQuestion: boolean;
  isComplete: boolean;
  isDirectedToCandidate: boolean;
  confidence: number;
  utteranceId: string;
  reason: string;
  intentMeta: IntentMetadata;
}

export interface ClassifyInterviewInput {
  utteranceId: string;
  text: string;
  speakerRole: SpeakerRole;
  speakerId: string;
  speakerConfidence: number;
  sttConfidence?: number | undefined;
  minSttConfidence?: number | undefined;
  pauseToleranceMs?: number | undefined;
  speechFinal?: boolean | undefined;
  utteranceEnd?: boolean | undefined;
  activeTopic?: string | undefined;
  activeLanguage?: string | undefined;
}

const LOGISTICAL_QUESTIONS = [
  /^(can you hear me|am i audible|can you see my screen|is my screen visible|are you ready|shall we start|shall we begin|how are you( doing)?( today)?|did you get the link)\b/i,
  /\b(let me know if you can hear|one second|hold on|give me a moment|let me share|i'll share my screen|can you mute|you're on mute)\b/i,
];

const DECLARATIVE_COMMENTARY = [
  /^(we use|our team uses|our stack is|we built|i worked on|nice|great|awesome|cool|interesting|that makes sense|good point|fair enough|let me check|let's move on to|moving on)\b/i,
];

const SCENARIO_PATTERNS = [
  /\b(suppose|imagine|assume|what would happen if|how would you handle|what if the|if the database failed|if traffic spiked|in production if)\b/i,
];

const RESUME_PATTERNS = [
  /\b(on your resume|in your resume|your cv|your experience at|your previous (role|company|job)|why are you leaving|why do you want to join)\b/i,
];

const HR_PATTERNS = [
  /\b(salary|compensation|notice period|relocate|work authorization|why this company|why us|strengths and weaknesses|where do you see yourself)\b/i,
];

/**
 * Deterministic-first interview question classifier.
 * Separates interviewer questions (technical, DSA, coding, project, resume, HR, behavioral,
 * follow-up, scenario) from candidate answers, acknowledgements, logistical checks, and incomplete fragments.
 */
export class InterviewQuestionClassifier {
  private readonly detector = new QuestionDetector();
  private readonly intentClassifier = new IntentClassifier();

  classifierPreviewCategory(text: string): string | null {
    const clean = text.trim();
    if (!clean) return null;
    const meta = this.intentClassifier.classify(clean);
    return meta.primaryCategory ?? null;
  }

  classify(input: ClassifyInterviewInput): InterviewClassificationResult {
    const clean = input.text.trim();
    const baseMeta = this.intentClassifier.classify(clean, input.activeTopic, input.activeLanguage);

    // 1. SELF speech is NEVER treated as an interviewer question.
    if (input.speakerRole === 'SELF') {
      return {
        speakerRole: 'SELF',
        speakerId: input.speakerId,
        questionType: 'NON_QUESTION',
        isQuestion: false,
        isComplete: true,
        isDirectedToCandidate: false,
        confidence: input.speakerConfidence,
        utteranceId: input.utteranceId,
        reason: 'Candidate speech (SELF) is excluded from question triggering.',
        intentMeta: { ...baseMeta, needsAnswer: false },
      };
    }

    // 2. Non-interviewer or uncertain speakers are never auto-answered.
    if (input.speakerRole !== 'INTERVIEWER') {
      return {
        speakerRole: input.speakerRole,
        speakerId: input.speakerId,
        questionType: 'NON_QUESTION',
        isQuestion: false,
        isComplete: true,
        isDirectedToCandidate: false,
        confidence: input.speakerConfidence,
        utteranceId: input.utteranceId,
        reason: input.speakerRole === 'OTHER' ? 'Other participant speech is not directed as interviewer question.' : 'Speaker identity is UNKNOWN.',
        intentMeta: { ...baseMeta, needsAnswer: false },
      };
    }

    // 3. Completion check: incomplete fragments wait instead of firing early.
    const completion = assessUtteranceCompletion(clean, {
      speechFinal: input.speechFinal,
      utteranceEnd: input.utteranceEnd,
      pauseToleranceMs: input.pauseToleranceMs,
    });
    if (!completion.isComplete) {
      return {
        speakerRole: input.speakerRole,
        speakerId: input.speakerId,
        questionType: 'INCOMPLETE',
        isQuestion: false,
        isComplete: false,
        isDirectedToCandidate: false,
        confidence: completion.score,
        utteranceId: input.utteranceId,
        reason: completion.reason,
        intentMeta: { ...baseMeta, needsAnswer: false },
      };
    }

    // 4. Low transcription confidence gate.
    const minStt = input.minSttConfidence ?? 0.42;
    if (typeof input.sttConfidence === 'number' && input.sttConfidence < minStt) {
      return {
        speakerRole: input.speakerRole,
        speakerId: input.speakerId,
        questionType: 'NON_QUESTION',
        isQuestion: false,
        isComplete: true,
        isDirectedToCandidate: false,
        confidence: input.sttConfidence,
        utteranceId: input.utteranceId,
        reason: 'Transcription confidence is too low.',
        intentMeta: { ...baseMeta, needsAnswer: false },
      };
    }

    // 5. Reject acknowledgements, greetings, logistics, and passive commentary.
    const detection = this.detector.detect(clean);
    if (detection.isAcknowledgement || detection.isGreeting) {
      return {
        speakerRole: input.speakerRole,
        speakerId: input.speakerId,
        questionType: 'NON_QUESTION',
        isQuestion: false,
        isComplete: true,
        isDirectedToCandidate: false,
        confidence: 0.92,
        utteranceId: input.utteranceId,
        reason: detection.isGreeting ? 'Greeting is not an interview question.' : 'Acknowledgement is not an interview question.',
        intentMeta: { ...baseMeta, needsAnswer: false },
      };
    }

    if (LOGISTICAL_QUESTIONS.some((p) => p.test(clean))) {
      return {
        speakerRole: input.speakerRole,
        speakerId: input.speakerId,
        questionType: 'NON_QUESTION',
        isQuestion: false,
        isComplete: true,
        isDirectedToCandidate: false,
        confidence: 0.9,
        utteranceId: input.utteranceId,
        reason: 'Logistical or audio/screen check is not directed as an interview question.',
        intentMeta: { ...baseMeta, needsAnswer: false },
      };
    }

    if (DECLARATIVE_COMMENTARY.some((p) => p.test(clean)) && !clean.endsWith('?') && !detection.isQuestionOrInstruction) {
      return {
        speakerRole: input.speakerRole,
        speakerId: input.speakerId,
        questionType: 'NON_QUESTION',
        isQuestion: false,
        isComplete: true,
        isDirectedToCandidate: false,
        confidence: 0.85,
        utteranceId: input.utteranceId,
        reason: 'Interviewer commentary is not an active question.',
        intentMeta: { ...baseMeta, needsAnswer: false },
      };
    }

    // 6. Determine whether this is an actionable question / interview prompt directed at candidate.
    const isScenario = SCENARIO_PATTERNS.some((p) => p.test(clean));
    const isResume = RESUME_PATTERNS.some((p) => p.test(clean));
    const isHr = HR_PATTERNS.some((p) => p.test(clean));

    const actionableIntent =
      baseMeta.needsAnswer ||
      detection.isQuestionOrInstruction ||
      isScenario ||
      (isResume && (clean.endsWith('?') || /\b(tell|explain|walk|what|how|why)\b/i.test(clean))) ||
      (isHr && (clean.endsWith('?') || /\b(what|why|where|are you|tell)\b/i.test(clean)));

    if (!actionableIntent) {
      return {
        speakerRole: input.speakerRole,
        speakerId: input.speakerId,
        questionType: 'NON_QUESTION',
        isQuestion: false,
        isComplete: true,
        isDirectedToCandidate: false,
        confidence: 0.78,
        utteranceId: input.utteranceId,
        reason: 'Statement does not contain a question or interview prompt for the candidate.',
        intentMeta: { ...baseMeta, needsAnswer: false },
      };
    }

    const questionType = this.mapQuestionType(baseMeta.intent, { isScenario, isResume, isHr, isFollowUp: Boolean(baseMeta.isFollowUp) });
    const confidence = Math.round(Math.min(0.98, (input.speakerConfidence * 0.45 + completion.score * 0.35 + baseMeta.confidence * 0.2)) * 100) / 100;

    return {
      speakerRole: 'INTERVIEWER',
      speakerId: input.speakerId,
      questionType,
      category: baseMeta.primaryCategory,
      isQuestion: true,
      isComplete: true,
      isDirectedToCandidate: true,
      confidence,
      utteranceId: input.utteranceId,
      reason: `Complete ${questionType.toLowerCase()} interview question from interviewer.`,
      intentMeta: { ...baseMeta, needsAnswer: true },
    };
  }

  private mapQuestionType(
    intent: IntentMetadata['intent'],
    flags: { isScenario: boolean; isResume: boolean; isHr: boolean; isFollowUp: boolean },
  ): InterviewQuestionType {
    if (intent === 'DSA_PROBLEM') return 'DSA';
    if (intent === 'CODE_GENERATION' || intent === 'CODE_DEBUGGING' || intent === 'CODE_OPTIMIZATION' || intent === 'SQL_QUERY') return 'CODING';
    if (intent === 'QUANTITATIVE_APTITUDE') return 'QUANTITATIVE_APTITUDE';
    if (intent === 'LOGICAL_REASONING') return 'LOGICAL_REASONING';
    if (intent === 'VERBAL_ABILITY') return 'VERBAL_ABILITY';
    if (intent === 'DATA_INTERPRETATION') return 'DATA_INTERPRETATION';
    if (intent === 'PUZZLE_ANALYTICAL') return 'PUZZLE';
    if (intent === 'SITUATIONAL_JUDGEMENT') return 'SJT';
    if (intent === 'MANAGERIAL_QUESTION') return 'MANAGERIAL';
    if (intent === 'CRITICAL_THINKING') return 'CRITICAL_THINKING';
    if (intent === 'GENERAL_KNOWLEDGE') return 'GENERAL_KNOWLEDGE';
    if (intent === 'MIXED_DOMAIN') return 'MIXED_DOMAIN';
    if (intent === 'PROJECT_EXPLANATION') return 'PROJECT';
    if (flags.isResume || intent === 'SELF_INTRODUCTION' || intent === 'RESUME_QUESTION') return 'RESUME';
    if (intent === 'BEHAVIORAL_INTERVIEW' || intent === 'STAR_RESPONSE') return 'BEHAVIORAL';
    if (flags.isHr || intent === 'HR_INTERVIEW') return 'HR';
    if (flags.isScenario) return 'SCENARIO';
    if (flags.isFollowUp || intent === 'FOLLOW_UP_INTERVIEW' || intent === 'FOLLOW_UP_QUESTION') return 'FOLLOW_UP';
    return 'TECHNICAL';
  }
}
