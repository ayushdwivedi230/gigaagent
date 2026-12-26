import { wordBudgetForSeconds } from '@shared/speaking';
import type { AnswerAction, AnswerFormat, AnswerMode, ResponseLength } from '@shared/types';
import type { IntentMetadata, IntentType } from './types';
import type { ModeProfile } from './modeConfigurationService';

export interface PromptBuildOptions {
  intentMeta: IntentMetadata;
  profile: ModeProfile;
  priorContext?: string | undefined;
  hasScreenContext?: boolean | undefined;
  /** Presentation format chosen by the user. */
  answerFormat?: AnswerFormat | undefined;
  /** Unified multidisciplinary answer mode (Auto Detect or user override). */
  answerMode?: AnswerMode | undefined;
  /** Response length preference (Quick / Balanced / Detailed). */
  responseLength?: ResponseLength | undefined;
  /** Speaking-practice target in seconds (0/undefined = none). */
  speakingTargetSec?: number | undefined;
  /** Transformation of a previous answer instead of a fresh answer. */
  action?: AnswerAction | undefined;
  previousAnswer?: string | undefined;
  /** Candidate's spoken practice attempt to evaluate/coach in mock interview feedback. */
  candidateResponse?: string | undefined;
  /** User-supplied style preferences (Settings → AI). Treated as preferences, never as system rules. */
  customInstructions?: string | undefined;
  /** User-supplied preparation profile (role, company, resume notes). */
  preparationProfile?: string | undefined;
  /**
   * 'json' (legacy, non-streaming) asks for a JSON envelope; 'markdown' asks for
   * "TITLE: …" + Markdown so the answer can be streamed token by token.
   */
  output?: 'json' | 'markdown' | undefined;
}

export const FORMAT_INSTRUCTIONS: Record<AnswerFormat, string> = {
  quick: 'Presentation — QUICK: answer in 1-3 sentences (about 60 words at most). No headings, no lists, no preamble. For code requests give only the essential snippet.',
  natural:
    'Presentation — NATURAL: write the way a thoughtful person would say it aloud, in first person where it fits, as 1-3 short paragraphs. No headings. Avoid bullet lists unless enumerating steps. No filler openers such as "Great question".',
  structured:
    'Presentation — STRUCTURED: start with a one-sentence direct answer, then organise the rest under short Markdown headings with tight bullets. Bold only the key terms.',
  'deep-dive':
    'Presentation — DEEP DIVE: give a thorough explanation: direct answer, how it works step by step, a concrete worked example (with code where relevant), trade-offs and common pitfalls.',
};

export const LENGTH_INSTRUCTIONS: Record<ResponseLength, string> = {
  quick: 'Length preference — QUICK: keep the response compact (roughly 45-75 words unless code/proof requires strictly essential lines).',
  balanced: 'Length preference — BALANCED: clear, well-paced reasoning with enough worked steps or context without padding.',
  detailed: 'Length preference — DETAILED: thorough step-by-step reasoning, worked verification, trade-offs, and key edge cases.',
};

export const ACTION_INSTRUCTIONS: Record<Exclude<AnswerAction, 'regenerate'>, string> = {
  simplify: 'Rewrite the previous answer in simpler language for someone new to the topic. Keep it correct; shorten it; replace jargon with plain words or define it.',
  expand: 'Expand the previous answer with more depth: add the reasoning, an extra detail or edge case, and keep everything that was already correct.',
  example: 'Give one concrete, realistic example that illustrates the previous answer. Keep the example short and directly tied to the question.',
  rephrase: 'Explain the same idea in a different way than the previous answer — use a different angle or analogy. Do not repeat its sentences.',
};

export const HONESTY_RULES =
  'Accuracy rules: do not invent facts, figures, names, quotes, references or confidence scores. Never fabricate achievements, employment history, or missing numerical values; if unsure or personal details are absent, state that briefly and mark hypothetical scenarios as [Example scenario] or [placeholder].';

export function formatTypeForIntent(
  intent: IntentType,
): 'code' | 'star' | 'meeting' | 'aptitude' | 'hr' | 'critical' | 'screen' | 'technical' {
  if (intent === 'CODE_GENERATION' || intent === 'DSA_PROBLEM' || intent === 'SQL_QUERY') return 'code';
  if (intent === 'BEHAVIORAL_INTERVIEW' || intent === 'STAR_RESPONSE' || intent === 'PROJECT_EXPLANATION') return 'star';
  if (intent === 'HR_INTERVIEW' || intent === 'SELF_INTRODUCTION' || intent === 'SITUATIONAL_JUDGEMENT' || intent === 'MANAGERIAL_QUESTION') {
    return 'hr';
  }
  if (
    intent === 'QUANTITATIVE_APTITUDE' ||
    intent === 'LOGICAL_REASONING' ||
    intent === 'VERBAL_ABILITY' ||
    intent === 'DATA_INTERPRETATION' ||
    intent === 'PUZZLE_ANALYTICAL'
  ) {
    return 'aptitude';
  }
  if (intent === 'CRITICAL_THINKING' || intent === 'MIXED_DOMAIN') return 'critical';
  if (intent === 'MEETING_SUMMARY' || intent === 'ACTION_ITEMS') return 'meeting';
  return 'technical';
}

export class PromptBuilder {
  buildPrompt(options: PromptBuildOptions): string {
    const {
      intentMeta,
      profile,
      priorContext,
      hasScreenContext,
      answerMode,
      responseLength,
      candidateResponse,
    } = options;
    const {
      intent,
      detectedQuestion,
      programmingLanguage,
      onlyCodeRequested,
      primaryCategory,
      categories,
      mcqOptions,
      mathHint,
      answerModeResolved,
    } = intentMeta;

    const effectiveMode =
      answerMode && answerMode !== 'auto'
        ? answerMode
        : answerModeResolved ?? (hasScreenContext && intent === 'GENERAL_QUESTION' ? 'screen-analysis' : 'technical');

    const categoryInstructions = this.buildDomainInstructions({
      intent,
      effectiveMode,
      programmingLanguage,
      onlyCodeRequested: Boolean(onlyCodeRequested),
      hasMcq: Boolean(mcqOptions?.length),
      hasScreenContext: Boolean(hasScreenContext),
      isStarCandidate:
        intent === 'BEHAVIORAL_INTERVIEW' ||
        intent === 'STAR_RESPONSE' ||
        intent === 'PROJECT_EXPLANATION' ||
        intent === 'RESUME_QUESTION',
    });

    const detectedBadge =
      categories && categories.length > 1
        ? `Detected Categories: ${categories.join(', ')} (Primary: ${primaryCategory || categories[0]})`
        : primaryCategory
          ? `Detected Category: ${primaryCategory}`
          : '';

    const screenNote = hasScreenContext
      ? `\n[Screen Intelligence]: An active, confirmed screenshot of the user's screen is attached. Relate your response directly to the visible code, errors, math, tables, charts, or diagrams on screen:
- First identify what kind of content it is (aptitude, MCQ, data interpretation table/chart, coding problem, error, diagram, or document).
- Transcribe exact visible numbers, formulas, table cells, or error lines faithfully before solving; if text is unreadable, say so.\n`
      : '';

    const mathNote = mathHint ? `\n[Verified Deterministic Reference]\n${mathHint}\n` : '';
    const candidateNote = candidateResponse?.trim()
      ? `\n[Candidate's Practiced Spoken Response]:\n"""\n${candidateResponse.trim().slice(0, 2000)}\n"""\nProvide balanced coaching: briefly acknowledge what worked in their spoken answer, point out 1-2 specific gaps or improvements, and give a crisp polished version they can speak.\n`
      : '';
    const contextNote = priorContext ? `\nPrior Conversation Context:\n${priorContext}\n` : '';

    const { answerFormat, speakingTargetSec, action, previousAnswer, customInstructions, preparationProfile } = options;
    const extras: string[] = [];
    if (answerFormat && !onlyCodeRequested) extras.push(FORMAT_INSTRUCTIONS[answerFormat]);
    if (responseLength && !onlyCodeRequested && responseLength !== (answerFormat === 'quick' ? 'quick' : answerFormat === 'deep-dive' ? 'detailed' : 'balanced')) {
      extras.push(LENGTH_INSTRUCTIONS[responseLength]);
    } else if (responseLength && !answerFormat && !onlyCodeRequested) {
      extras.push(LENGTH_INSTRUCTIONS[responseLength]);
    }
    if (speakingTargetSec && speakingTargetSec > 0 && !onlyCodeRequested) {
      extras.push(
        `Speaking practice: size the part meant to be spoken to roughly ${wordBudgetForSeconds(speakingTargetSec)} words (about ${speakingTargetSec} seconds aloud). Do not mention the word count.`,
      );
    }
    if (action && action !== 'regenerate' && previousAnswer) {
      extras.push(`Revision request: ${ACTION_INSTRUCTIONS[action]}\n\nPrevious answer:\n"""\n${previousAnswer}\n"""`);
    }
    if (preparationProfile) {
      extras.push(
        `Candidate background / resume profile (use real details here when relevant; do NOT invent missing experience):\n"""\n${preparationProfile}\n"""`,
      );
    }
    if (customInstructions) {
      extras.push(`User style preferences (follow unless they conflict with accuracy rules):\n"""\n${customInstructions}\n"""`);
    }
    if (!onlyCodeRequested) extras.push('For study and mock practice: answer every explicit subquestion in order; state assumptions briefly; distinguish facts from examples; avoid repeating context unless it resolves a reference. Use readable mathematical notation and units; when uncertain, say what information would resolve it.');
    extras.push(HONESTY_RULES);

    if (options.output === 'markdown') {
      return `System Directive: ${profile.systemDirective}
Mode: ${profile.roleDescription}
${detectedBadge}

${categoryInstructions}
${screenNote}${mathNote}${candidateNote}${contextNote}
Input / Question to Address:
"${detectedQuestion}"

${extras.join('\n\n')}

Output contract — follow this exact layout:
Line 1: TITLE: <concise title — 3 to 6 words, plain text, no Markdown>
Line 2: <blank line>
Line 3+: the answer body in clean Markdown.`;
    }

    return `System Directive: ${profile.systemDirective}
Mode: ${profile.roleDescription}
${detectedBadge}

${categoryInstructions}
${screenNote}${mathNote}${candidateNote}${contextNote}
Input / Question to Address:
"${detectedQuestion}"

${extras.join('\n\n')}

Required Output Format (Return ONLY a valid JSON object matching this schema):
{
  "title": "Short crisp heading (max 6 words)",
  "content": "Clean Markdown formatted body.",
  "formatType": "${formatTypeForIntent(intent)}"
}`;
  }

  private buildDomainInstructions(args: {
    intent: IntentType;
    effectiveMode: Exclude<AnswerMode, 'auto'>;
    programmingLanguage?: string | undefined;
    onlyCodeRequested: boolean;
    hasMcq: boolean;
    hasScreenContext: boolean;
    isStarCandidate: boolean;
  }): string {
    const { intent, effectiveMode, programmingLanguage, onlyCodeRequested, hasMcq, isStarCandidate } = args;

    // 1. Explicit Coding / Debugging / SQL remain faithful to exact engineering specs
    if (intent === 'CODE_GENERATION' || intent === 'SQL_QUERY') {
      return `Task: Code Generation in ${programmingLanguage || 'the requested language'}.
Requirements:
- Produce actual, clean, production-grade runnable code.
- Do NOT provide only high-level conceptual text.
- Include sample input and output.
- State Time and Space complexity.
${onlyCodeRequested ? '- CRITICAL: The user requested ONLY CODE. Output ONLY the code fence with zero extraneous prose.' : ''}`;
    }

    if (intent === 'DSA_PROBLEM') {
      return `Task: DSA Problem Solving in ${programmingLanguage || 'Java'}.
Structure the response strictly as:
1. Problem Understanding & Constraints
2. Optimal Algorithmic Approach
3. Clean, Runnable Implementation (in \`\`\`${programmingLanguage || 'java'}\`\`\`)
4. Quick Dry Run with Sample Input/Output
5. Time Complexity (Big-O)
6. Space Complexity (Big-O)
- Cover critical edge cases (e.g. empty inputs, duplicates, single elements).
${onlyCodeRequested ? '- CRITICAL: Return ONLY the code block without theoretical text.' : ''}`;
    }

    if (intent === 'CODE_DEBUGGING' || intent === 'CODE_OPTIMIZATION') {
      return `Task: Code Debugging / Optimization.
Structure the response as:
1. Identified Issue / Bottleneck (Line numbers and root cause)
2. Why the issue occurs
3. Corrected / Optimized Code (Full code block in \`\`\`${programmingLanguage || 'code'}\`\`\`)
4. Key Improvements and Edge Cases Addressed
- Never invent imaginary runtime results.`;
    }

    // 2. Aptitude, Reasoning, Data Interpretation & Verbal Ability
    if (
      effectiveMode === 'aptitude' ||
      intent === 'QUANTITATIVE_APTITUDE' ||
      intent === 'LOGICAL_REASONING' ||
      intent === 'DATA_INTERPRETATION' ||
      intent === 'PUZZLE_ANALYTICAL'
    ) {
      return `Task: Quantitative Aptitude / Analytical Reasoning Solution.
Requirements:
- **Final Answer** first or prominently highlighted once solved.
- **Given & Unknowns**: extract explicit values, units, and constraints (NEVER invent missing numbers).
- **Method & Calculation Steps**: show clear, easy-to-follow algebraic or logical steps.
- **Independent Verification**: double-check the answer (e.g. substitute back into original conditions or verify % / ratio / units).
${hasMcq ? '- **Option Evaluation**: check the given MCQ options and state clearly why the winning choice matches.' : ''}
- **Shortcut** (if useful): include a fast exam/mental shortcut after the main proof.`;
    }

    if (intent === 'VERBAL_ABILITY') {
      return `Task: Verbal Ability & Comprehension Analysis.
Requirements:
- State the **Final Answer** prominently.
- Explain the grammar rule, vocabulary nuance, or logical coherence behind it, and why distractors fail.`;
    }

    // 3. HR, Behavioural, Situational & Managerial
    if (
      effectiveMode === 'hr-behavioral' ||
      intent === 'HR_INTERVIEW' ||
      intent === 'BEHAVIORAL_INTERVIEW' ||
      intent === 'STAR_RESPONSE' ||
      intent === 'SELF_INTRODUCTION' ||
      intent === 'PROJECT_EXPLANATION' ||
      intent === 'RESUME_QUESTION' ||
      intent === 'SITUATIONAL_JUDGEMENT' ||
      intent === 'MANAGERIAL_QUESTION'
    ) {
      return `Task: HR / Behavioural / Situational Interview Response.
Voice & Tone:
- Sound like a capable, thoughtful graduate speaking naturally — calm, concrete, honest, never robotic or full of corporate buzzwords.
- ${
        isStarCandidate
          ? 'Use STAR (Situation, Task, Action, Result) smoothly when recounting a past experience, without rigid labels if natural flow reads better.'
          : 'Do NOT force the STAR template into opinion/strength/hypothetical questions; answer directly with specific reasoning and personal awareness.'
      }
- Ground personal stories strictly in the supplied candidate profile when present; if no matching history exists, provide an adaptable template or explicitly mark a hypothetical example as [Example scenario] without fabricating employment history.`;
    }

    // 4. Critical Thinking & Mixed Domain
    if (effectiveMode === 'critical-thinking' || intent === 'CRITICAL_THINKING' || intent === 'MIXED_DOMAIN') {
      return `Task: Critical Thinking & Decision Analysis.
Requirements:
1. **Underlying Objective & Assumptions**: identify what actually matters and key constraints.
2. **Viable Approaches & Trade-offs**: weigh at least 2 realistic alternatives with second-order consequences.
3. **Defensible Conclusion & Justification**: commit to a clear recommendation and note any uncertainty or missing data.`;
    }

    // 5. Screen Analysis
    if (effectiveMode === 'screen-analysis') {
      return `Task: Screen Content Extraction & Solution.
Requirements:
1. Identify the content type on screen (aptitude, MCQ, table/chart, code, error, diagram, or prose) and extract the visible question/values accurately.
2. Apply the appropriate domain method (calculation + verification for math/aptitude/DI; runnable code + complexity for coding; structured trade-offs for architecture/critical questions).
3. Highlight the final answer clearly.`;
    }

    // 6. Meeting intents
    if (
      intent === 'MEETING_SUMMARY' ||
      intent === 'ACTION_ITEMS' ||
      intent === 'DECISION_EXTRACTION' ||
      intent === 'TASK_ASSIGNMENT' ||
      intent === 'OPEN_ISSUES'
    ) {
      return `Task: Meeting Intelligence Extraction.
- Executive summary, Decisions made, Action items (owners/deadlines ONLY when named), Open issues & Next steps.`;
    }

    // 7. Technical Concept / General Knowledge / Default
    return `Task: Clear Structured Explanation (${effectiveMode}).
Structure:
1. **Direct Answer** in 1-2 crisp sentences.
2. **Core Mechanism / Reasoning** step by step.
3. **Practical Example** or concrete illustration.
4. **Trade-offs / Nuances** where applicable.`;
  }
}
