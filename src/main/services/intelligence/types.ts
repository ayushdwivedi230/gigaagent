import type {
  AnswerAction,
  AnswerFormat,
  AnswerMode,
  AnswerPipelineStage,
  ResponseLength,
  SessionMode,
  SpeakerRole,
} from '@shared/types';

export const TECHNICAL_INTENTS = [
  'CODE_GENERATION',
  'DSA_PROBLEM',
  'CODE_EXPLANATION',
  'CODE_DEBUGGING',
  'CODE_OPTIMIZATION',
  'SQL_QUERY',
  'DATABASE_CONCEPT',
  'SYSTEM_DESIGN',
  'TECHNICAL_CONCEPT',
  'CLOUD_COMPUTING',
  'DEVOPS',
  'COMPARISON',
] as const;

export const INTERVIEW_INTENTS = [
  'TECHNICAL_INTERVIEW',
  'HR_INTERVIEW',
  'BEHAVIORAL_INTERVIEW',
  'STAR_RESPONSE',
  'SELF_INTRODUCTION',
  'PROJECT_EXPLANATION',
  'FOLLOW_UP_INTERVIEW',
  'RESUME_QUESTION',
] as const;

export const MEETING_INTENTS = [
  'MEETING_SUMMARY',
  'ACTION_ITEMS',
  'DECISION_EXTRACTION',
  'FOLLOW_UP_QUESTION',
  'DISCUSSION',
  'TASK_ASSIGNMENT',
  'OPEN_ISSUES',
] as const;

export const GENERAL_INTENTS = [
  'GENERAL_QUESTION',
  'EXPLANATION',
  'DEFINITION',
  'HOW_TO',
  'SUMMARY',
  'COMPARISON',
  'CONVERSATIONAL',
  'CLARIFICATION',
  'ACKNOWLEDGEMENT',
  'UNKNOWN',
] as const;

export const MULTIDISCIPLINARY_INTENTS = [
  'QUANTITATIVE_APTITUDE',
  'LOGICAL_REASONING',
  'VERBAL_ABILITY',
  'DATA_INTERPRETATION',
  'PUZZLE_ANALYTICAL',
  'SITUATIONAL_JUDGEMENT',
  'MANAGERIAL_QUESTION',
  'GENERAL_KNOWLEDGE',
  'CRITICAL_THINKING',
  'MIXED_DOMAIN',
] as const;

export type IntentType =
  | (typeof TECHNICAL_INTENTS)[number]
  | (typeof INTERVIEW_INTENTS)[number]
  | (typeof MEETING_INTENTS)[number]
  | (typeof MULTIDISCIPLINARY_INTENTS)[number]
  | (typeof GENERAL_INTENTS)[number];

export type ExpectedResponseFormat =
  | 'code'
  | 'dsa'
  | 'technical'
  | 'aptitude'
  | 'data_interpretation'
  | 'verbal'
  | 'critical_thinking'
  | 'screen_analysis'
  | 'interview_star'
  | 'interview_spoken'
  | 'meeting_summary'
  | 'action_items'
  | 'explanation'
  | 'conversational';

export interface IntentMetadata {
  intent: IntentType;
  confidence: number;
  detectedQuestion: string;
  relevantEntities: string[];
  expectedResponseFormat: ExpectedResponseFormat;
  needsAnswer: boolean;
  requiresPreviousContext: boolean;
  programmingLanguage?: string;
  isFollowUp?: boolean;
  onlyCodeRequested?: boolean;
  /** Primary user-facing multidisciplinary category label (e.g. "Quantitative Aptitude"). */
  primaryCategory?: string;
  /** All matching categories when a question spans multiple domains simultaneously. */
  categories?: string[];
  /** Unified answer mode selected automatically or forced by user. */
  answerModeResolved?: Exclude<AnswerMode, 'auto'>;
  /** Extracted MCQ choices when present in text. */
  mcqOptions?: string[];
  /** Verified arithmetic calculations computed from explicit values in the prompt. */
  mathHint?: string;
}

export interface QuestionDetectionResult {
  isQuestionOrInstruction: boolean;
  isExplicitQuestion: boolean;
  isInstruction: boolean;
  isFollowUp: boolean;
  isAcknowledgement: boolean;
  isGreeting: boolean;
  cleanText: string;
}

export interface ConversationTurn {
  id: string;
  speaker: 'user' | 'system';
  text: string;
  intent?: IntentType;
  detectedQuestion?: string;
  timestamp: string;
  aiResponse?: string;
  programmingLanguage?: string;
}

export interface ContextSnapshot {
  activeTopic?: string;
  primaryLanguage?: string;
  recentTurns: ConversationTurn[];
  recentQuestions: string[];
  importantEntities: Record<string, string>;
  unresolvedQuestions: string[];
  hasScreenContext: boolean;
}

export interface QualityValidationResult {
  valid: boolean;
  reason?: string;
  missingCode?: boolean;
  wrongLanguage?: boolean;
  retryInstruction?: string;
}

export interface OrchestrationRequest {
  text: string;
  speaker?: 'user' | 'system' | undefined;
  speakerRole?: SpeakerRole | undefined;
  mode?: SessionMode | undefined;
  context?: string | undefined;
  isManual?: boolean | undefined;
  sessionId?: string | undefined;
  screenshotBase64?: string | undefined;
  answerFormat?: AnswerFormat | undefined;
  answerMode?: AnswerMode | undefined;
  responseLength?: ResponseLength | undefined;
  speakingTargetSec?: number | undefined;
  action?: AnswerAction | undefined;
  previousAnswer?: string | undefined;
  candidateResponse?: string | undefined;
  customInstructions?: string | undefined;
  preparationProfile?: string | undefined;
  /** Caller-supplied id used for streaming deltas and cancellation. */
  requestId?: string | undefined;
  /** Receives the answer body so far (title line stripped) while streaming. */
  onDelta?: ((content: string) => void) | undefined;
  onPipelineStage?: ((stage: AnswerPipelineStage, meta?: { category?: string; question?: string }) => void) | undefined;
  preferredModel?: string | undefined;
}
