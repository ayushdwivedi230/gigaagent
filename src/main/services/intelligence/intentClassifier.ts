import type { AnswerMode } from '@shared/types';
import type { ExpectedResponseFormat, IntentMetadata, IntentType } from './types';
import { QuestionDetector } from './questionDetector';
import { analyzeAptitudeMath } from './mathSolver';

export interface ClassifyOptions {
  answerMode?: AnswerMode | undefined;
  hasScreenContext?: boolean | undefined;
}

interface DomainMatch {
  category: string;
  intent: IntentType;
  score: number;
  expectedFormat: ExpectedResponseFormat;
  answerMode: Exclude<AnswerMode, 'auto'>;
}

const DOMAIN_CATEGORY_MAP: Record<IntentType, string> = {
  CODE_GENERATION: 'Technical & Programming',
  DSA_PROBLEM: 'Technical & Programming',
  CODE_EXPLANATION: 'Technical & Programming',
  CODE_DEBUGGING: 'Technical & Programming',
  CODE_OPTIMIZATION: 'Technical & Programming',
  SQL_QUERY: 'Technical & Programming',
  DATABASE_CONCEPT: 'Technical & Programming',
  SYSTEM_DESIGN: 'Technical & Programming',
  TECHNICAL_CONCEPT: 'Technical & Programming',
  CLOUD_COMPUTING: 'Technical & Programming',
  DEVOPS: 'Technical & Programming',
  COMPARISON: 'Technical & Programming',
  TECHNICAL_INTERVIEW: 'Technical & Programming',
  QUANTITATIVE_APTITUDE: 'Quantitative Aptitude',
  LOGICAL_REASONING: 'Logical Reasoning',
  VERBAL_ABILITY: 'Verbal Ability',
  DATA_INTERPRETATION: 'Data Interpretation',
  PUZZLE_ANALYTICAL: 'Puzzles & Analytical Reasoning',
  HR_INTERVIEW: 'HR & Behavioural',
  BEHAVIORAL_INTERVIEW: 'HR & Behavioural',
  STAR_RESPONSE: 'HR & Behavioural',
  SELF_INTRODUCTION: 'HR & Behavioural',
  SITUATIONAL_JUDGEMENT: 'Situational Judgement',
  MANAGERIAL_QUESTION: 'Managerial',
  PROJECT_EXPLANATION: 'Project & Resume',
  RESUME_QUESTION: 'Project & Resume',
  FOLLOW_UP_INTERVIEW: 'Project & Resume',
  GENERAL_KNOWLEDGE: 'General Knowledge',
  CRITICAL_THINKING: 'Critical Thinking',
  MIXED_DOMAIN: 'Mixed Domain',
  MEETING_SUMMARY: 'Meeting Summary',
  ACTION_ITEMS: 'Meeting Action Items',
  DECISION_EXTRACTION: 'Meeting Decisions',
  FOLLOW_UP_QUESTION: 'Follow-up Question',
  DISCUSSION: 'Discussion',
  TASK_ASSIGNMENT: 'Task Assignment',
  OPEN_ISSUES: 'Open Issues',
  GENERAL_QUESTION: 'General Question',
  EXPLANATION: 'Explanation',
  DEFINITION: 'Definition',
  HOW_TO: 'How-To',
  SUMMARY: 'Summary',
  CONVERSATIONAL: 'Conversational',
  CLARIFICATION: 'Clarification',
  ACKNOWLEDGEMENT: 'Acknowledgement',
  UNKNOWN: 'General',
};

export function categoryLabelForIntent(intent: IntentType): string {
  return DOMAIN_CATEGORY_MAP[intent] ?? 'General';
}

function resolveModeForIntent(
  intent: IntentType,
  requestedMode?: AnswerMode,
  hasScreen?: boolean,
): Exclude<AnswerMode, 'auto'> {
  if (requestedMode && requestedMode !== 'auto') return requestedMode;
  if (hasScreen && (intent === 'GENERAL_QUESTION' || intent === 'UNKNOWN')) return 'screen-analysis';
  switch (intent) {
    case 'QUANTITATIVE_APTITUDE':
    case 'LOGICAL_REASONING':
    case 'VERBAL_ABILITY':
    case 'DATA_INTERPRETATION':
    case 'PUZZLE_ANALYTICAL':
      return 'aptitude';
    case 'HR_INTERVIEW':
    case 'BEHAVIORAL_INTERVIEW':
    case 'STAR_RESPONSE':
    case 'SELF_INTRODUCTION':
    case 'SITUATIONAL_JUDGEMENT':
    case 'MANAGERIAL_QUESTION':
    case 'PROJECT_EXPLANATION':
    case 'RESUME_QUESTION':
      return 'hr-behavioral';
    case 'CRITICAL_THINKING':
    case 'MIXED_DOMAIN':
      return 'critical-thinking';
    default:
      return 'technical';
  }
}

export class IntentClassifier {
  private readonly questionDetector = new QuestionDetector();

  classify(
    rawText: string,
    activeTopic?: string,
    activeLanguage?: string,
    options: ClassifyOptions = {},
  ): IntentMetadata {
    const text = rawText.trim();
    const detection = this.questionDetector.detect(text);

    // 1. Acknowledgements (no AI answer required)
    if (detection.isAcknowledgement) {
      return {
        intent: 'ACKNOWLEDGEMENT',
        confidence: 0.98,
        detectedQuestion: text,
        relevantEntities: [],
        expectedResponseFormat: 'conversational',
        needsAnswer: false,
        requiresPreviousContext: false,
        primaryCategory: 'Acknowledgement',
        categories: ['Acknowledgement'],
      };
    }

    // 2. Greetings (no AI answer required)
    if (detection.isGreeting) {
      return {
        intent: 'CONVERSATIONAL',
        confidence: 0.95,
        detectedQuestion: text,
        relevantEntities: [],
        expectedResponseFormat: 'conversational',
        needsAnswer: false,
        requiresPreviousContext: false,
        primaryCategory: 'Conversational',
        categories: ['Conversational'],
      };
    }

    const lower = text.toLowerCase();
    const detectedLanguage = this.extractLanguage(lower) || activeLanguage;
    const onlyCodeRequested =
      /\b(only code|just code|code only|without explanation|no explanation)\b/i.test(lower);
    const entities = this.extractEntities(text, detectedLanguage);
    const mathAnalysis = analyzeAptitudeMath(text);

    const finalize = (meta: IntentMetadata): IntentMetadata => {
      const answerModeResolved = resolveModeForIntent(meta.intent, options.answerMode, options.hasScreenContext);
      const out: IntentMetadata = {
        ...meta,
        primaryCategory: meta.primaryCategory ?? categoryLabelForIntent(meta.intent),
        categories: meta.categories ?? [meta.primaryCategory ?? categoryLabelForIntent(meta.intent)],
        answerModeResolved,
      };
      if (mathAnalysis?.mcqOptions.length) out.mcqOptions = mathAnalysis.mcqOptions;
      if (mathAnalysis?.summaryHint) out.mathHint = mathAnalysis.summaryHint;
      return out;
    };

    // 3. Explicit Technical Engineering Intents (high-precision fast paths preserved for coding/DSA/SQL/debug)
    if (
      /\b(find the bug|debug|fix the bug|error in this|issue with this|why is this failing|nullpointerexception|syntaxerror|runtime error|infinite loop|incorrect loop)\b/i.test(
        lower,
      )
    ) {
      return finalize({
        intent: 'CODE_DEBUGGING',
        confidence: 0.93,
        detectedQuestion: text,
        relevantEntities: entities,
        expectedResponseFormat: 'code',
        needsAnswer: true,
        requiresPreviousContext: /\b(this|it|the code|the function)\b/i.test(lower),
        programmingLanguage: detectedLanguage,
        onlyCodeRequested,
      });
    }

    if (
      /\b(optimize it|can you optimize|make this faster|improve complexity|reduce time complexity|reduce space|more efficient)\b/i.test(
        lower,
      )
    ) {
      return finalize({
        intent: 'CODE_OPTIMIZATION',
        confidence: 0.93,
        detectedQuestion: text,
        relevantEntities: entities,
        expectedResponseFormat: 'code',
        needsAnswer: true,
        requiresPreviousContext: true,
        programmingLanguage: detectedLanguage,
        isFollowUp: true,
        onlyCodeRequested,
      });
    }

    if (
      /\b(two sum|second-largest|second largest|binary search|reverse an array|reverse array|linked list|palindrome|valid parentheses|merge sorted|subarray|longest substring|dynamic programming|sliding window|tree traversal|graph|quicksort|mergesort)\b/i.test(
        lower,
      ) ||
      (/\b(solve|implement|algorithm)\b/i.test(lower) &&
        /\b(array|string|list|tree|graph|matrix|dp|stack|queue|hashmap)\b/i.test(lower))
    ) {
      return finalize({
        intent: 'DSA_PROBLEM',
        confidence: 0.94,
        detectedQuestion: text,
        relevantEntities: entities,
        expectedResponseFormat: 'dsa',
        needsAnswer: true,
        requiresPreviousContext: false,
        programmingLanguage: detectedLanguage,
        onlyCodeRequested,
      });
    }

    const isComparisonQuery = /\b(difference between|compare|trade-offs? between|vs\b|versus|pros and cons)\b/i.test(lower);
    if (
      !isComparisonQuery &&
      (/\b(sql query|write (a )?query|select\s+.*\s+from|join\b|group by|having\b|second-highest salary|second highest salary|database query)\b/i.test(
        lower,
      ) ||
        (/\bsql\b/i.test(lower) && /\b(query|table|schema|database|select|insert|update|delete)\b/i.test(lower)))
    ) {
      return finalize({
        intent: 'SQL_QUERY',
        confidence: 0.95,
        detectedQuestion: text,
        relevantEntities: entities,
        expectedResponseFormat: 'code',
        needsAnswer: true,
        requiresPreviousContext: false,
        programmingLanguage: 'sql',
        onlyCodeRequested,
      });
    }

    if (
      /\b(write (a )?(program|code|function|script|class|method)|generate code|implement)\b/i.test(lower) ||
      (/\bcode\b/i.test(lower) && /\b(in java|in python|in c\+\+|in javascript|in typescript|in sql)\b/i.test(lower))
    ) {
      return finalize({
        intent: 'CODE_GENERATION',
        confidence: 0.93,
        detectedQuestion: text,
        relevantEntities: entities,
        expectedResponseFormat: 'code',
        needsAnswer: true,
        requiresPreviousContext: false,
        programmingLanguage: detectedLanguage,
        onlyCodeRequested,
      });
    }

    // 4. Meeting-specific Intents
    if (/\b(summarize (this |the )?meeting|meeting summary|recap (the )?meeting|what was discussed in (this |the )?meeting)\b/i.test(lower)) {
      return finalize({
        intent: 'MEETING_SUMMARY',
        confidence: 0.95,
        detectedQuestion: text,
        relevantEntities: entities,
        expectedResponseFormat: 'meeting_summary',
        needsAnswer: true,
        requiresPreviousContext: true,
      });
    }

    if (/\b(action items|next steps|to-do list|tasks assigned|what are the next steps|who is doing what)\b/i.test(lower)) {
      return finalize({
        intent: 'ACTION_ITEMS',
        confidence: 0.94,
        detectedQuestion: text,
        relevantEntities: entities,
        expectedResponseFormat: 'action_items',
        needsAnswer: true,
        requiresPreviousContext: true,
      });
    }

    if (/\b(what did we decide|what was decided|decision on|did we agree on)\b/i.test(lower)) {
      return finalize({
        intent: 'DECISION_EXTRACTION',
        confidence: 0.92,
        detectedQuestion: text,
        relevantEntities: entities,
        expectedResponseFormat: 'technical',
        needsAnswer: true,
        requiresPreviousContext: true,
      });
    }

    if (/\b(what did (he|she|they) say about|what was said about|when is the deadline|who is the owner)\b/i.test(lower)) {
      return finalize({
        intent: 'FOLLOW_UP_QUESTION',
        confidence: 0.91,
        detectedQuestion: text,
        relevantEntities: entities,
        expectedResponseFormat: 'technical',
        needsAnswer: true,
        requiresPreviousContext: true,
        isFollowUp: true,
      });
    }

    // 5. Passive Discussion in Meetings
    if (/\b(we should|let's|i think|maybe we can|moving on to)\b/i.test(lower) && !detection.isExplicitQuestion && !detection.isInstruction) {
      return finalize({
        intent: 'DISCUSSION',
        confidence: 0.78,
        detectedQuestion: text,
        relevantEntities: entities,
        expectedResponseFormat: 'conversational',
        needsAnswer: false,
        requiresPreviousContext: true,
      });
    }

    // 6. Multidisciplinary Semantic Scoring across ALL remaining domains (supports simultaneous multi-domain detection)
    const domainScores = this.scoreDomains(lower, text, detectedLanguage, Boolean(mathAnalysis), Boolean(options.hasScreenContext));
    const strongDomains = domainScores.filter((d) => d.score >= 2);
    const categories = strongDomains.map((d) => d.category);

    // Explicitly respect Comparison / Self-Intro / Project when strong
    if (
      /\b(tell me about yourself|introduce yourself|walk me through your (resume|background|experience)|who are you)\b/i.test(lower)
    ) {
      return finalize({
        intent: 'SELF_INTRODUCTION',
        confidence: 0.96,
        detectedQuestion: text,
        relevantEntities: entities,
        expectedResponseFormat: 'interview_spoken',
        needsAnswer: true,
        requiresPreviousContext: false,
        categories: categories.length > 0 ? categories : ['HR & Behavioural'],
      });
    }

    if (
      /\b(tell me about your\s+(?:\w+\s+){0,3}project|walk me through your\s+(?:\w+\s+){0,3}project|describe a\s+(?:\w+\s+){0,2}project|architecture of your project)\b/i.test(
        lower,
      )
    ) {
      const catList = categories.includes('Project & Resume') ? categories : ['Project & Resume', ...categories];
      return finalize({
        intent: 'PROJECT_EXPLANATION',
        confidence: 0.93,
        detectedQuestion: text,
        relevantEntities: entities,
        expectedResponseFormat: 'interview_star',
        needsAnswer: true,
        requiresPreviousContext: false,
        primaryCategory: 'Project & Resume',
        categories: catList,
      });
    }

    if (/\b(on your resume|in your resume|your cv|your experience at|your previous (role|company|job))\b/i.test(lower)) {
      const catList = categories.includes('Project & Resume') ? categories : ['Project & Resume', ...categories];
      return finalize({
        intent: 'RESUME_QUESTION',
        confidence: 0.92,
        detectedQuestion: text,
        relevantEntities: entities,
        expectedResponseFormat: 'interview_spoken',
        needsAnswer: true,
        requiresPreviousContext: false,
        primaryCategory: 'Project & Resume',
        categories: catList,
      });
    }

    if (isComparisonQuery) {
      const isSqlVsNosql = /\b(sql and nosql|sql vs nosql)\b/i.test(lower);
      return finalize({
        intent: isSqlVsNosql ? 'DATABASE_CONCEPT' : 'COMPARISON',
        confidence: 0.92,
        detectedQuestion: text,
        relevantEntities: entities,
        expectedResponseFormat: 'technical',
        needsAnswer: true,
        requiresPreviousContext: false,
        programmingLanguage: detectedLanguage,
        categories: categories.length > 0 ? categories : ['Technical & Programming'],
      });
    }

    if (strongDomains.length >= 2) {
      const top = strongDomains[0]!;
      const second = strongDomains[1]!;
      // Combine related aptitude sub-domains under the higher-scoring primary unless spanning fundamentally distinct domains
      const isSameCluster = top.answerMode === second.answerMode;
      const useMixed = !isSameCluster && second.score >= top.score - 1 && second.score >= 3;
      return finalize({
        intent: useMixed ? 'MIXED_DOMAIN' : top.intent,
        confidence: Math.min(0.96, 0.72 + top.score * 0.05),
        detectedQuestion: text,
        relevantEntities: entities,
        expectedResponseFormat: useMixed ? 'critical_thinking' : top.expectedFormat,
        needsAnswer: detection.isQuestionOrInstruction || Boolean(mathAnalysis) || options.hasScreenContext === true,
        requiresPreviousContext: detection.isFollowUp,
        isFollowUp: detection.isFollowUp,
        programmingLanguage: detectedLanguage,
        primaryCategory: useMixed ? `Mixed Domain (${top.category} + ${second.category})` : top.category,
        categories,
      });
    }

    if (strongDomains.length === 1) {
      const top = strongDomains[0]!;
      return finalize({
        intent: top.intent,
        confidence: Math.min(0.95, 0.72 + top.score * 0.05),
        detectedQuestion: text,
        relevantEntities: entities,
        expectedResponseFormat: top.expectedFormat,
        needsAnswer: detection.isQuestionOrInstruction || Boolean(mathAnalysis) || options.hasScreenContext === true,
        requiresPreviousContext: detection.isFollowUp,
        isFollowUp: detection.isFollowUp,
        programmingLanguage: detectedLanguage,
        primaryCategory: top.category,
        categories: [top.category],
      });
    }

    // 7. Follow-up inquiry needing prior context
    if (
      detection.isFollowUp ||
      /\b(give me an example of that|give me an example|what happens next|show me an example|what about edge cases)\b/i.test(lower)
    ) {
      return finalize({
        intent: 'EXPLANATION',
        confidence: 0.88,
        detectedQuestion: text,
        relevantEntities: entities,
        expectedResponseFormat: 'technical',
        needsAnswer: true,
        requiresPreviousContext: true,
        isFollowUp: true,
        programmingLanguage: detectedLanguage,
      });
    }

    // 8. General Question
    if (detection.isExplicitQuestion || options.hasScreenContext) {
      return finalize({
        intent: 'GENERAL_QUESTION',
        confidence: 0.82,
        detectedQuestion: text,
        relevantEntities: entities,
        expectedResponseFormat: options.hasScreenContext ? 'screen_analysis' : 'explanation',
        needsAnswer: true,
        requiresPreviousContext: false,
      });
    }

    // 9. Fallback
    return finalize({
      intent: 'UNKNOWN',
      confidence: 0.5,
      detectedQuestion: text,
      relevantEntities: entities,
      expectedResponseFormat: 'explanation',
      needsAnswer: detection.isQuestionOrInstruction,
      requiresPreviousContext: false,
    });
  }

  private scoreDomains(
    lower: string,
    rawText: string,
    detectedLanguage: string | undefined,
    hasNumbersOrMath: boolean,
    hasScreenContext: boolean,
  ): DomainMatch[] {
    const matches: DomainMatch[] = [];

    // 1. Quantitative Aptitude
    let quantScore = 0;
    if (
      /\b(percentage|percent|%|profit|loss|discount|marked price|cost price|selling price|simple interest|compound interest|probability|permutation|combination|factorial|time and work|pipes? and cisterns?|speed|distance|train|boat|stream|average|mean|median|ratio|proportion|mixture|alligation|number system|remainder|lcm|hcf|lcm and hcf|gcd|number series|next number|missing number|arithmetic progression|geometric progression|ages?)\b/i.test(
        lower,
      )
    ) {
      quantScore += 4;
    }
    if (/\b(calculate|compute|find the value|simplify|solve for|in how many ways|how many days|km\/h|m\/s)\b/i.test(lower)) {
      quantScore += 2;
    }
    if (hasNumbersOrMath && /\d/.test(rawText) && !/\b(leetcode|array|matrix|database|port|http|ipv4)\b/i.test(lower)) {
      quantScore += 1;
    }
    if (quantScore > 0) {
      matches.push({
        category: 'Quantitative Aptitude',
        intent: 'QUANTITATIVE_APTITUDE',
        score: quantScore,
        expectedFormat: 'aptitude',
        answerMode: 'aptitude',
      });
    }

    // 2. Data Interpretation
    let diScore = 0;
    if (
      /\b(data interpretation|bar chart|pie chart|line graph|table below|given table|dataset|quarterly sales|revenue table|percentage growth|year-over-year|yoy|cagr|chart shows|graph shows)\b/i.test(
        lower,
      ) ||
      (hasScreenContext && /\b(table|chart|graph|column|row|axis|percentage|total)\b/i.test(lower))
    ) {
      diScore += 7;
    }
    if (diScore > 0) {
      matches.push({
        category: 'Data Interpretation',
        intent: 'DATA_INTERPRETATION',
        score: diScore,
        expectedFormat: 'data_interpretation',
        answerMode: 'aptitude',
      });
    }

    // 3. Logical Reasoning
    let logicScore = 0;
    if (
      /\b(syllogism|all\s+\w+\s+are\s+\w+|some\s+\w+\s+are|conclusion\s+(i|1|follows)|statement and conclusion|statement and assumption|seating arrangement|circular table|facing north|blood relation|brother of|sister of|coding-decoding|coded as|direction sense|walks north|turns right|odd one out|analogy|venn diagram)\b/i.test(
        lower,
      )
    ) {
      logicScore += 4;
    }
    if (/\b(logical reasoning|deduce|infer|must be true|which conclusion follows)\b/i.test(lower)) logicScore += 2;
    if (logicScore > 0) {
      matches.push({
        category: 'Logical Reasoning',
        intent: 'LOGICAL_REASONING',
        score: logicScore,
        expectedFormat: 'aptitude',
        answerMode: 'aptitude',
      });
    }

    // 4. Puzzles & Analytical Reasoning
    let puzzleScore = 0;
    if (
      /\b(puzzle|riddle|brain teaser|truth[- ]teller|liar|coins? weighing|balance scale|two jugs|hour glass|clock angle|calendar|what day of the week|bridge and torch|hats? puzzle|prisoner|grid puzzle)\b/i.test(
        lower,
      )
    ) {
      puzzleScore += 4;
    }
    if (puzzleScore > 0) {
      matches.push({
        category: 'Puzzles & Analytical Reasoning',
        intent: 'PUZZLE_ANALYTICAL',
        score: puzzleScore,
        expectedFormat: 'aptitude',
        answerMode: 'aptitude',
      });
    }

    // 5. Verbal Ability
    let verbalScore = 0;
    if (
      /\b(synonym|antonym|idiom|phrase|para[- ]jumble|sentence correction|grammatically correct|spot the error|fill in the blank|reading comprehension|passage|tone of the author|vocabulary|closest in meaning|opposite in meaning|active voice|passive voice)\b/i.test(
        lower,
      )
    ) {
      verbalScore += 4;
    }
    if (verbalScore > 0) {
      matches.push({
        category: 'Verbal Ability',
        intent: 'VERBAL_ABILITY',
        score: verbalScore,
        expectedFormat: 'verbal',
        answerMode: 'aptitude',
      });
    }

    // 6. HR & Behavioural
    let hrScore = 0;
    if (
      /\b(tell me about a time|describe a situation|conflict resolution|disagreed with|teamwork|leadership|failure|biggest mistake|weakness|strengths?|workplace ethics|difficult manager|tight deadline|adaptability|why this company|why should we hire|career goals?|work under pressure|miss a deadline|constructive criticism|star format|star response)\b/i.test(
        lower,
      )
    ) {
      hrScore += 4;
    }
    if (/\b(salary|compensation|notice period|relocate|strength and weakness|where do you see yourself)\b/i.test(lower)) {
      hrScore += 3;
    }
    if (hrScore > 0) {
      matches.push({
        category: 'HR & Behavioural',
        intent: 'BEHAVIORAL_INTERVIEW',
        score: hrScore,
        expectedFormat: 'interview_star',
        answerMode: 'hr-behavioral',
      });
    }

    // 7. Situational Judgement
    let sjtScore = 0;
    if (
      /\b(what would you do if|how would you react if|your teammate refuses|colleague takes credit|client is angry|discovered a mistake before release|unethical request|conflicting priorities|stakeholder disagrees|missing crucial information)\b/i.test(
        lower,
      )
    ) {
      sjtScore += 4;
    }
    if (sjtScore > 0) {
      matches.push({
        category: 'Situational Judgement',
        intent: 'SITUATIONAL_JUDGEMENT',
        score: sjtScore,
        expectedFormat: 'interview_spoken',
        answerMode: 'hr-behavioral',
      });
    }

    // 8. Managerial Questions
    let mgrScore = 0;
    if (
      /\b(delegate|delegation|manage a team|underperforming (employee|team member)|sprint planning|engineering manager|team lead|prioritize roadmap|cross-team alignment|mentoring junior|incident postmortem|hiring decision|fire|performance review|burnout)\b/i.test(
        lower,
      )
    ) {
      mgrScore += 4;
    }
    if (mgrScore > 0) {
      matches.push({
        category: 'Managerial',
        intent: 'MANAGERIAL_QUESTION',
        score: mgrScore,
        expectedFormat: 'interview_spoken',
        answerMode: 'hr-behavioral',
      });
    }

    // 9. Critical Thinking & Decision-Making
    let critScore = 0;
    if (
      /\b(trade-offs?|pros and cons|second-order|unintended consequences|evaluate assumptions|constraints|strategic decision|build vs buy|ethical dilemma|policy decision|ambiguous|risk analysis|cost-benefit|root cause|how would you decide|what factors would you weigh|should we)\b/i.test(
        lower,
      )
    ) {
      critScore += 4;
    }
    if (critScore > 0) {
      matches.push({
        category: 'Critical Thinking',
        intent: 'CRITICAL_THINKING',
        score: critScore,
        expectedFormat: 'critical_thinking',
        answerMode: 'critical-thinking',
      });
    }

    // 10. Technical & Programming
    let techScore = 0;
    if (
      /\b(polymorphism|inheritance|encapsulation|abstraction|overriding|overloading|raft consensus|acid properties|sharding|indexing|event loop|microservices|rest api|graphql|docker|kubernetes|ci\/cd|spring boot|java|sql|react|typescript|javascript|python|compiler|concurrency|thread|mutex|http|tcp|dns|cache|cap theorem|system design|architecture|big-o|memory leak|explain)\b/i.test(
        lower,
      ) ||
      Boolean(detectedLanguage)
    ) {
      techScore += 3;
      if (/\b(polymorphism|cap theorem|acid|microservices|docker|kubernetes|system design|sharding|indexing)\b/i.test(lower)) {
        techScore += 1;
      }
    }
    if (techScore > 0) {
      matches.push({
        category: 'Technical & Programming',
        intent: 'TECHNICAL_CONCEPT',
        score: techScore,
        expectedFormat: 'technical',
        answerMode: 'technical',
      });
    }

    // 11. General Knowledge
    let gkScore = 0;
    if (
      /\b(who invented|who discovered|capital of|gdp|constitution|united nations|treaty|nobel prize|historical|century|planet|chemical element|physics law|inflation|central bank|monetary policy|climate change|current affairs|geography)\b/i.test(
        lower,
      )
    ) {
      gkScore += 3;
    }
    if (gkScore > 0) {
      matches.push({
        category: 'General Knowledge',
        intent: 'GENERAL_KNOWLEDGE',
        score: gkScore,
        expectedFormat: 'explanation',
        answerMode: 'critical-thinking',
      });
    }

    matches.sort((a, b) => b.score - a.score);
    return matches;
  }

  private extractLanguage(lowerText: string): string | undefined {
    if (/\b(java)\b/i.test(lowerText) && !/\b(javascript)\b/i.test(lowerText)) return 'java';
    if (/\b(python|py)\b/i.test(lowerText)) return 'python';
    if (/\b(cpp|c\+\+)(?!\w)/i.test(lowerText)) return 'cpp';
    if (/\b(c#|csharp)(?!\w)/i.test(lowerText)) return 'csharp';
    if (/\b(javascript|js|node\.js|nodejs)\b/i.test(lowerText)) return 'javascript';
    if (/\b(typescript|ts)\b/i.test(lowerText)) return 'typescript';
    if (/\b(sql|postgres|mysql|sqlite)\b/i.test(lowerText)) return 'sql';
    if (/\b(golang|go)\b/i.test(lowerText)) return 'go';
    if (/\b(rust)\b/i.test(lowerText)) return 'rust';
    return undefined;
  }

  private extractEntities(text: string, language?: string): string[] {
    const entities: string[] = [];
    if (language) entities.push(language);

    const patterns = [
      /\b(polymorphism|inheritance|encapsulation|abstraction|overriding|overloading)\b/gi,
      /\b(binary search|two sum|second-largest|quicksort|mergesort)\b/gi,
      /\b(sql|nosql|postgresql|mongodb|redis|kafka|docker|kubernetes|aws|rest api|graphql|microservices|spring boot|react)\b/gi,
      /\b(probability|percentage|ratio|profit and loss|time and work|speed|syllogism|puzzle|conflict|leadership|failure|deadline|ethics)\b/gi,
      /\b(star format|interview|resume|salary|deadline|deployment|authentication)\b/gi,
    ];

    for (const pattern of patterns) {
      const matches = text.match(pattern);
      if (matches) {
        for (const m of matches) {
          const norm = m.toLowerCase();
          if (!entities.includes(norm)) entities.push(norm);
        }
      }
    }
    return entities;
  }
}
