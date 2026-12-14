import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildDeepgramListenUrl,
  isLikelyNoiseFragment,
} from '../src/main/services/deepgramParser';
import { analyzeAptitudeMath, evaluateExpression } from '../src/main/services/intelligence/mathSolver';
import { IntentClassifier } from '../src/main/services/intelligence/intentClassifier';
import { PromptBuilder } from '../src/main/services/intelligence/promptBuilder';
import { ModeConfigurationService } from '../src/main/services/intelligence/modeConfigurationService';
import { InterviewTurnManager } from '../src/main/services/intelligence/interviewTurnManager';
import { assessUtteranceCompletion } from '../src/main/services/intelligence/utteranceBuffer';
import { SuggestionService } from '../src/main/services/suggestionService';
import { SettingsService } from '../src/main/services/settingsService';
import { ScreenContextManager } from '../src/main/services/screenContextManager';
import type { AnswerPipelineStage, SuggestionItem, TranscriptSegment } from '@shared/types';

const jsonResp = (title: string, content: string): Response =>
  new Response(
    JSON.stringify({
      candidates: [{ content: { parts: [{ text: JSON.stringify({ title, content }) }] } }],
    }),
    { status: 200 },
  );

function seg(
  id: string,
  speaker: 'user' | 'system',
  text: string,
  opts: Partial<TranscriptSegment> = {},
): TranscriptSegment {
  return {
    id,
    sessionId: 's_multi',
    speaker,
    startMs: 0,
    endMs: opts.isFinal === false ? null : 1000,
    text,
    isFinal: true,
    ...opts,
  };
}

function createHarness(options?: {
  waitForCandidateCompletion?: boolean;
  pauseToleranceMs?: number;
  fetchImpl?: (url: string, init: { body?: string; signal?: AbortSignal }) => Promise<Response>;
}) {
  const settings = new SettingsService(null, null);
  settings.saveSettings({
    geminiApiKey: 'test-key',
    preferences: {
      ai: { autoAnswer: true, answerMode: 'auto', responseLength: 'balanced' },
      privacy: { allowCloudAi: true, allowCloudScreenshots: true, allowCloudTranscription: true },
      audio: {
        pauseToleranceMs: options?.pauseToleranceMs ?? 1200,
        transcriptionSensitivity: 'balanced',
        waitForCandidateCompletion: options?.waitForCandidateCompletion ?? false,
      },
    },
  });

  const screenContext = new ScreenContextManager();
  const emitted: SuggestionItem[] = [];
  const prompts: string[] = [];
  const stages: Array<{ stage: AnswerPipelineStage; category?: string }> = [];

  const service = new SuggestionService({
    settingsService: settings,
    screenContextManager: screenContext,
    onSuggestion: (item) => emitted.push(item),
    onPipelineStage: (stage, meta) => stages.push({ stage, ...(meta?.category ? { category: meta.category } : {}) }),
    debounceMs: 20,
    minIntervalMs: 0,
    gemini: {
      models: ['m1'],
      sleep: async () => {},
      fetchImpl: async (url, init) => {
        if (init?.body) {
          try {
            const parsed = JSON.parse(init.body) as { contents?: Array<{ parts?: Array<{ text?: string }> }> };
            prompts.push(parsed.contents?.[0]?.parts?.[0]?.text ?? '');
          } catch {}
        }
        if (options?.fetchImpl) return options.fetchImpl(url, init);
        return jsonResp('Verified Solution', 'Final Answer: 42.\n\nStep 1: Verified calculation and explanation.');
      },
    },
  });

  service.setSession('s_multi', 'mock-interview');
  return { settings, screenContext, service, emitted, prompts, stages };
}

test('1. Deterministic math utility safely evaluates expressions and aptitude formulas without eval', () => {
  assert.equal(evaluateExpression('25% of 840')?.formatted ?? null, null);
  assert.equal(evaluateExpression('(120 * 18) / 5')?.value, 432);
  assert.equal(evaluateExpression('6C2')?.value, 15);
  assert.equal(evaluateExpression('5!')?.value, 120);
  assert.equal(evaluateExpression('sqrt(144) + 2^3')?.value, 20);
  assert.equal(evaluateExpression('10 / 0'), null);

  const analysis = analyzeAptitudeMath(
    'Find 25% of 840 and compare with (A) 200 (B) 210 (C) 220 (D) 240.',
  );
  assert.ok(analysis);
  assert.ok(analysis.verifiedCalculations.some((c) => c.value === 210));
  assert.equal(analysis.mcqOptions.length, 4);
});

test('2. Classifier detects complete technical, aptitude, logical reasoning, HR/SJT, critical thinking, and mixed-domain questions', () => {
  const classifier = new IntentClassifier();
  const builder = new PromptBuilder();
  const modeProfile = new ModeConfigurationService().getProfile('mock-interview');

  const tech = classifier.classify('Explain how indexing works in PostgreSQL and compare B-Tree vs Hash indexes.');
  assert.equal(tech.primaryCategory, 'Technical & Programming');
  assert.equal(tech.needsAnswer, true);

  const quant = classifier.classify(
    'A shopkeeper marks an article 40% above cost price of 500 and gives a 20% discount. Find the profit percentage.',
  );
  assert.equal(quant.intent, 'QUANTITATIVE_APTITUDE');
  assert.equal(quant.primaryCategory, 'Quantitative Aptitude');

  const quantPrompt = builder.buildPrompt({ intentMeta: quant, profile: modeProfile, output: 'json' });
  assert.match(quantPrompt, /Independent Verification/i);
  assert.match(quantPrompt, /NEVER invent/i);

  const logic = classifier.classify('All managers are leaders. Some leaders are mentors. Which conclusion follows?');
  assert.equal(logic.intent, 'LOGICAL_REASONING');
  assert.equal(logic.primaryCategory, 'Logical Reasoning');

  const hr = classifier.classify('What would you do if a teammate disagreed with your architecture right before a deadline?');
  assert.ok(['Situational Judgement', 'HR & Behavioural'].includes(hr.primaryCategory ?? ''));
  const hrPrompt = builder.buildPrompt({
    intentMeta: hr,
    profile: modeProfile,
    preparationProfile: 'B.Tech CS graduate; built campus placement portal in React and Node.',
    output: 'json',
  });
  assert.match(hrPrompt, /thoughtful graduate/i);
  assert.match(hrPrompt, /built campus placement portal/i);

  const critical = classifier.classify(
    'Evaluate the trade-offs and second-order consequences of migrating a monolith to microservices with a small team under ambiguous requirements.',
  );
  assert.ok(['Critical Thinking', 'Mixed Domain'].some((k) => (critical.primaryCategory ?? '').includes(k)));

  const di = classifier.classify('The bar chart shows quarterly sales revenue growth from 2022 to 2025. Find percentage growth.');
  assert.equal(di.primaryCategory, 'Data Interpretation');

  const verbal = classifier.classify('Choose the correct synonym closest in meaning to ephemeral and fix the sentence correction.');
  assert.equal(verbal.primaryCategory, 'Verbal Ability');

  const puzzle = classifier.classify('Solve the balance scale coins weighing puzzle to find the heavier coin.');
  assert.equal(puzzle.primaryCategory, 'Puzzles & Analytical Reasoning');

  const managerial = classifier.classify('How do you handle an underperforming team member while keeping sprint delivery on track?');
  assert.equal(managerial.primaryCategory, 'Managerial');

  const gk = classifier.classify('What is the role of the central bank monetary policy in controlling inflation?');
  assert.equal(gk.primaryCategory, 'General Knowledge');
});

test('3. Multi-part numerical questions containing long pauses stay buffered until the question clause completes', async () => {
  let calls = 0;
  const { service, emitted, prompts, stages } = createHarness({
    pauseToleranceMs: 800,
    fetchImpl: async () => {
      calls++;
      return jsonResp('Train Speed', 'Final Answer: 72 km/h.\n\nStep 1: Speed = 240 / 12 = 20 m/s = 72 km/h.');
    },
  });

  // Pause 1: numerical setup
  service.handleSegment(seg('n1', 'system', 'A train is 240 meters long', { speakerId: 'sys:0', speechFinal: false, sttConfidence: 0.96 }));
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(calls, 0);

  // Pause 2: another numerical fragment
  service.handleSegment(seg('n2', 'system', 'and crosses a pole in 12 seconds', { speakerId: 'sys:0', speechFinal: false, sttConfidence: 0.96 }));
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(calls, 0);

  // Final question clause completes
  service.handleSegment(seg('n3', 'system', 'find its speed in km/h?', { speakerId: 'sys:0', speechFinal: true, sttConfidence: 0.97 }));
  service.handleUtteranceEnd('sys:0');

  await new Promise((r) => setTimeout(r, 250));
  assert.equal(calls, 1);
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0]?.category, 'Quantitative Aptitude');
  assert.match(prompts[0] ?? '', /240 meters long/i);
  assert.ok(stages.some((s) => s.stage === 'verifying_calculation'));
  service.destroy();
});

test('4. Interim fragments NEVER independently trigger generation; incomplete questions drop cleanly', async () => {
  let calls = 0;
  const { service } = createHarness({
    fetchImpl: async () => {
      calls++;
      return jsonResp('Unexpected', 'Should not fire');
    },
  });

  service.handleSegment(seg('i1', 'system', 'What is the probability of getting two heads?', { speakerId: 'sys:0', isFinal: false, sttConfidence: 0.96 }));
  await new Promise((r) => setTimeout(r, 220));
  assert.equal(calls, 0, 'Interim results must NEVER fire generation independently');

  // Incomplete fragment alone
  const incomplete = assessUtteranceCompletion('Suppose a bag contains 5 red balls and', { speechFinal: true, utteranceEnd: true });
  assert.equal(incomplete.isComplete, false);
  service.destroy();
});

test('5. Candidate speaking without asking a question is ignored and active speech never gets interrupted in mock interview wait mode', async () => {
  let calls = 0;
  const triggeredRef: { value: { question: string; candidateResponse?: string | undefined } | null } = { value: null };

  const tm = new InterviewTurnManager({
    pauseToleranceMs: 600,
    selfSilenceRecoveryMs: 120,
    waitForCandidateCompletion: true,
    onTriggerQuestion: (d) => {
      calls++;
      triggeredRef.value = { question: d.utterance.text, candidateResponse: d.candidateResponse };
    },
  });
  tm.reset(true, 'mock-interview');

  // Interviewer asks behavioral question -> moves to question_ready without auto-displaying feedback
  tm.handleSegment(seg('q1', 'system', 'Tell me about a time you resolved a team conflict.', { speakerId: 'sys:0', speechFinal: true, sttConfidence: 0.95 }));
  tm.handleUtteranceEnd('sys:0');
  await new Promise((r) => setTimeout(r, 220));
  assert.equal(calls, 0, 'Must hold feedback while waiting for candidate response');
  assert.equal(tm.getSnapshot().phase, 'question_ready');
  assert.equal(tm.getSnapshot().canGenerateNow, true);

  // User starts speaking their answer -> user_speaking, zero interruption
  tm.handleSegment(seg('u1', 'user', 'In my capstone project two teammates disagreed on schema design.', { speakerId: 'mic:self', speechFinal: true }));
  assert.equal(calls, 0, 'Must never interrupt while user is actively speaking');
  assert.equal(tm.getSnapshot().phase, 'user_speaking');

  // After candidate finishes (selfSilenceRecoveryMs elapses), feedback generates with both Q and candidate answer
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(calls, 1);
  assert.match(triggeredRef.value?.candidateResponse ?? '', /capstone project/i);

  // Pure SELF statement without interviewer question never triggers anything
  tm.handleSegment(seg('u2', 'user', 'I also worked with SQL databases last semester.', { speakerId: 'mic:self', speechFinal: true }));
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(calls, 1);
  tm.destroy();
});

test('6. Duplicate transcription events, background noise, and microphone echo loops are suppressed', async () => {
  assert.equal(isLikelyNoiseFragment('um...', 0.9, 'balanced'), true);
  assert.equal(isLikelyNoiseFragment('[inaudible]', 0.8, 'balanced'), true);
  assert.equal(isLikelyNoiseFragment('short noise', 0.3, 'low'), true);
  assert.match(buildDeepgramListenUrl({ sensitivity: 'high', pauseToleranceMs: 2200 }), /utterance_end_ms=2200/);

  let calls = 0;
  const { service } = createHarness({
    pauseToleranceMs: 500,
    fetchImpl: async () => {
      calls++;
      return jsonResp('CAP Theorem', 'CAP states consistency, availability, and partition tolerance trade-offs.');
    },
  });

  // Repeat same segment ID and repeated normalized question
  service.handleSegment(seg('dup1', 'system', 'Explain CAP theorem?', { speakerId: 'sys:0', speechFinal: true, sttConfidence: 0.96 }));
  service.handleSegment(seg('dup1', 'system', 'Explain CAP theorem?', { speakerId: 'sys:0', speechFinal: true, sttConfidence: 0.96 }));
  service.handleUtteranceEnd('sys:0');
  await new Promise((r) => setTimeout(r, 220));
  assert.equal(calls, 1);

  service.handleSegment(seg('dup2', 'system', 'Explain CAP theorem?', { speakerId: 'sys:0', speechFinal: true, sttConfidence: 0.96 }));
  service.handleUtteranceEnd('sys:0');
  await new Promise((r) => setTimeout(r, 220));
  assert.equal(calls, 1, 'Duplicate normalized utterance within cooldown must not regenerate');

  // Independent mic speech does not trigger echo suppression; mic repeating recent system speech does
  const echoCheck = service.turnManager.attribution.resolve({
    speaker: 'user',
    speakerId: 'mic:self',
    text: 'Sure, let me explain my reasoning step by step.',
    isFinal: true,
    timestampMs: Date.now(),
  });
  service.turnManager.attribution.resolve({
    speaker: 'system',
    speakerId: 'sys:0',
    text: 'What is distributed consensus in Raft and Paxos?',
    isFinal: true,
    timestampMs: 1000,
  });
  const echoSecond = service.turnManager.attribution.resolve({
    speaker: 'user',
    speakerId: 'mic:self',
    text: 'What is distributed consensus in Raft and Paxos?',
    isFinal: true,
    timestampMs: 1500,
  });
  assert.equal(echoCheck.isEchoLikely, false);
  assert.equal(echoSecond.isEchoLikely, true);
  service.destroy();
});

test('7. Follow-up context preservation, explicit Generate Answer button, screenshot analysis dedupe, and AI error recovery', async () => {
  let requests = 0;
  const { service, screenContext, prompts } = createHarness({
    fetchImpl: async () => {
      requests++;
      if (requests === 99) {
        return new Response('Unauthorized', { status: 401 });
      }
      await new Promise((r) => setTimeout(r, 30));
      return jsonResp('Analysis Result', 'Final Answer: Option B (25%).\n\nCalculated from visible table.');
    },
  });

  // Turn 1 & Follow-up preserve prior context cleanly
  const r1 = await service.askQuestion('Explain binary search time complexity.');
  assert.equal(r1.ok, true);
  const r2 = await service.askQuestion('Can you give me an example of that in Python?');
  assert.equal(r2.ok, true);
  assert.match(prompts[1] ?? '', /binary search/i);

  // Explicit Generate Answer button triggers from pending question
  service.turnManager.attribution.setSpeakerRole('sys:0', 'INTERVIEWER');
  service.turnManager.handleSegment(
    seg('p1', 'system', 'Compare quick sort and merge sort', { speakerId: 'sys:0', speechFinal: false, sttConfidence: 0.95 }),
  );
  const genRes = await service.generatePendingAnswer();
  assert.equal(genRes.ok, true);

  // Screenshot confirmation + duplicate concurrent request dedupe
  screenContext.setPending({
    id: 'scr_test_1',
    sourceId: 'screen:0',
    sourceName: 'Entire screen',
    dataUrl: 'data:image/jpeg;base64,dGVzdA==',
    base64: 'dGVzdA==',
    width: 1280,
    height: 720,
    capturedAt: new Date().toISOString(),
  });
  assert.equal(screenContext.confirm('scr_test_1'), true);

  const reqBefore = requests;
  const [a1, a2] = await Promise.all([
    service.analyzeScreenshot({ question: 'Solve the data interpretation question on screen', screenshotId: 'scr_test_1' }),
    service.analyzeScreenshot({ question: 'Solve the data interpretation question on screen', screenshotId: 'scr_test_1' }),
  ]);
  assert.equal(a1.ok, true);
  assert.equal(a2.ok, true);
  assert.equal(requests, reqBefore + 1, 'Identical concurrent screen analyses must deduplicate into one API call');

  // Clear context resets memory & visual state
  service.clearConversationContext();
  assert.equal(screenContext.getConfirmed(), null);
  assert.equal(service.getOrchestrator().contextManager.getRecentQuestions().length, 0);

  // Failed AI request returns clean error without crashing
  const failHarness = createHarness({
    fetchImpl: async () => new Response('Server Error', { status: 500 }),
  });
  const failRes = await failHarness.service.askQuestion('Explain CAP theorem');
  assert.equal(failRes.ok, false);
  assert.equal(failRes.ok ? '' : failRes.error.code, 'SOURCE_FAILED');
  failHarness.service.destroy();
  service.destroy();
});
