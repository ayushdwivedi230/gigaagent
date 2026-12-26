import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDeepgramMessage } from '../src/main/services/deepgramParser';
import { SpeakerAttributionService } from '../src/main/services/intelligence/speakerAttributionService';
import { assessUtteranceCompletion, UtteranceBuffer } from '../src/main/services/intelligence/utteranceBuffer';
import { InterviewQuestionClassifier } from '../src/main/services/intelligence/interviewQuestionClassifier';
import { InterviewTurnManager } from '../src/main/services/intelligence/interviewTurnManager';
import { SuggestionService } from '../src/main/services/suggestionService';
import { SettingsService } from '../src/main/services/settingsService';
import { SessionService } from '../src/main/services/sessionService';
import { InMemorySessionRepository } from '../src/main/services/sessionRepository';
import { SqliteSessionRepository } from '../src/main/services/sqliteSessionRepository';
import type { RawSegment, SuggestionItem, TranscriptSegment } from '@shared/types';

const sse = (chunks: string[]): Response =>
  new Response(
    new ReadableStream({
      start(controller) {
        for (const c of chunks) controller.enqueue(new TextEncoder().encode(c));
        controller.close();
      },
    }),
    { status: 200 },
  );

const frame = (text: string): string =>
  `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] })}\n\n`;

const jsonResp = (title: string, content: string): Response =>
  new Response(
    JSON.stringify({
      candidates: [{ content: { parts: [{ text: JSON.stringify({ title, content }) }] } }],
    }),
    { status: 200 },
  );

function createInterviewHarness(
  fetchImpl?: (url: string, init: { body?: string; signal?: AbortSignal }) => Promise<Response>,
) {
  const settings = new SettingsService(null, null);
  settings.saveSettings({ geminiApiKey: 'test-key', preferences: { privacy: { setupComplete: true, allowCloudAi: true } } });
  const emitted: SuggestionItem[] = [];
  const prompts: string[] = [];

  const service = new SuggestionService({
    settingsService: settings,
    onSuggestion: (item) => emitted.push(item),
    onDelta: () => {},
    debounceMs: 25,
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
        if (fetchImpl) return fetchImpl(url, init);
        if (url.includes('streamGenerateContent')) {
          return sse([frame('TITLE: Answer\n\nPolymorphism allows objects of different types to share a common interface.')]);
        }
        return jsonResp('Answer', 'Polymorphism allows objects of different types to share a common interface.');
      },
    },
  });

  service.setSession('int_sess', 'mock-interview');
  return { settings, service, emitted, prompts };
}

const seg = (
  id: string,
  speaker: 'user' | 'system',
  text: string,
  opts: Partial<TranscriptSegment> = {},
): TranscriptSegment => ({
  id,
  sessionId: 'int_sess',
  speaker,
  startMs: 0,
  endMs: opts.isFinal === false ? null : 1000,
  text,
  isFinal: true,
  ...opts,
});

// ───────────────────────── 1-3. Complete question & fragment buffering ─────────────────────────

test('1 & 2 & 3. Interviewer fragments and mid-sentence pauses wait; complete question generates one answer', async () => {
  let calls = 0;
  const { service, emitted, prompts } = createInterviewHarness(async () => {
    calls++;
    return jsonResp('Processes vs Threads', 'A process has isolated memory while threads share the same process address space.');
  });

  // Fragment 1: incomplete ("Can you explain...")
  service.handleSegment(
    seg('s1', 'system', 'Can you explain...', {
      speakerId: 'sys:0',
      speechFinal: false,
      sttConfidence: 0.96,
    }),
  );
  await new Promise((r) => setTimeout(r, 260));
  assert.equal(calls, 0, 'Must NOT answer first incomplete fragment');

  // Fragment 2: incomplete ("the difference between...")
  service.handleSegment(
    seg('s2', 'system', 'the difference between...', {
      speakerId: 'sys:0',
      speechFinal: false,
      sttConfidence: 0.96,
    }),
  );
  await new Promise((r) => setTimeout(r, 260));
  assert.equal(calls, 0, 'Must NOT answer second incomplete fragment');

  // Fragment 3: completes the question
  service.handleSegment(
    seg('s3', 'system', 'processes and threads in Java?', {
      speakerId: 'sys:0',
      speechFinal: true,
      sttConfidence: 0.97,
    }),
  );
  service.handleUtteranceEnd('sys:0');

  await new Promise((r) => setTimeout(r, 180));
  assert.equal(calls, 1, 'Should generate exactly ONE answer after full question completes');
  assert.equal(emitted.length, 1);
  assert.match(prompts[0] ?? '', /Can you explain the difference between processes and threads in Java\?/i);

  service.destroy();
});

test('Conversational questions without question marks are detected when complete', () => {
  const c = assessUtteranceCompletion('Tell me about your final-year project.', { speechFinal: true });
  assert.equal(c.isComplete, true);

  const c2 = assessUtteranceCompletion('Explain how your authentication system works.', { utteranceEnd: true });
  assert.equal(c2.isComplete, true);

  const c3 = assessUtteranceCompletion('Suppose you have a sorted array...', { speechFinal: true });
  assert.equal(c3.isComplete, false);
});

// ───────────────────────── 4 & 5. NEVER answer candidate SELF speech ─────────────────────────

test('4 & 5. Candidate SELF speech and technical keywords (Java, SQL, React, polymorphism) never trigger answers', async () => {
  let calls = 0;
  const { service, emitted } = createInterviewHarness(async () => {
    calls++;
    return jsonResp('Polymorphism', 'Polymorphism allows objects to take different forms.');
  });

  // 1. Interviewer asks a complete question
  service.handleSegment(
    seg('i1', 'system', 'What is polymorphism in Java?', {
      speakerId: 'sys:0',
      speechFinal: true,
      sttConfidence: 0.96,
    }),
  );
  service.handleUtteranceEnd('sys:0');
  await new Promise((r) => setTimeout(r, 180));
  assert.equal(calls, 1);

  // 2. Candidate begins answering and mentions technical keywords + question-like phrasing
  service.handleSegment(
    seg('u1', 'user', 'Polymorphism allows objects to take different forms in Java.', {
      speakerId: 'mic:self',
      speechFinal: true,
    }),
  );
  service.handleSegment(
    seg('u2', 'user', 'It can be achieved through method overloading and overriding, or with SQL and React in full-stack work.', {
      speakerId: 'mic:self',
      speechFinal: true,
    }),
  );
  service.handleSegment(
    seg('u3', 'user', 'Wait, what is polymorphism? Let me explain how I used it.', {
      speakerId: 'mic:self',
      speechFinal: true,
    }),
  );
  service.handleUtteranceEnd('mic:self');

  await new Promise((r) => setTimeout(r, 250));
  assert.equal(calls, 1, 'Candidate speech must NEVER trigger additional Gemini answers');
  assert.equal(emitted.length, 1);
  assert.equal(service.getSpeakerState().state, 'SELF_SPEAKING');

  // 3. Interviewer asks follow-up -> triggers next answer
  service.handleSegment(
    seg('i2', 'system', 'Can you give me a practical example?', {
      speakerId: 'sys:0',
      speechFinal: true,
      sttConfidence: 0.96,
    }),
  );
  service.handleUtteranceEnd('sys:0');
  await new Promise((r) => setTimeout(r, 180));
  assert.equal(calls, 2);

  service.destroy();
});

// ───────────────────────── 6 & 7. Follow-up & topic switching ─────────────────────────

test('6 & 7. Multi-turn follow-up uses prior context; topic switch clears old context', async () => {
  const { service, prompts } = createInterviewHarness();

  service.handleSegment(
    seg('t1', 'system', 'What is REST API?', { speakerId: 'sys:0', speechFinal: true, sttConfidence: 0.96 }),
  );
  service.handleUtteranceEnd('sys:0');
  await new Promise((r) => setTimeout(r, 180));

  service.handleSegment(
    seg('t2', 'system', 'What are its advantages?', { speakerId: 'sys:0', speechFinal: true, sttConfidence: 0.96 }),
  );
  service.handleUtteranceEnd('sys:0');
  await new Promise((r) => setTimeout(r, 180));

  service.handleSegment(
    seg('t3', 'system', 'Can you give an example using Spring Boot?', { speakerId: 'sys:0', speechFinal: true, sttConfidence: 0.96 }),
  );
  service.handleUtteranceEnd('sys:0');
  await new Promise((r) => setTimeout(r, 180));

  assert.equal(prompts.length, 3);
  assert.match(prompts[1] ?? '', /What is REST API\?/i);
  assert.match(prompts[2] ?? '', /REST API/i);

  // New unrelated topic: Docker -> should not force REST API into prompt context via contextManager
  const metaNew = service.getOrchestrator().classifier.classify('Explain Docker containerization architecture');
  assert.equal(service.getOrchestrator().contextManager.getContextForPrompt(metaNew), '');

  service.destroy();
});

// ───────────────────────── 8, 9, 10. Diarization, multi-speaker, unknown, overlapping ─────────────────────────

test('8. Two speakers in system audio keep distinct roles; only INTERVIEWER triggers answers', async () => {
  let calls = 0;
  const { service } = createInterviewHarness(async () => {
    calls++;
    return jsonResp('System Design', 'Use caching and partitioning.');
  });

  // Calibrate sys:0 as INTERVIEWER (or auto-assign first external speaker)
  service.handleSegment(
    seg('m1', 'system', 'Welcome, tell me about your distributed cache project.', {
      speakerId: 'sys:0',
      speechFinal: true,
      sttConfidence: 0.95,
    }),
  );
  service.handleUtteranceEnd('sys:0');
  await new Promise((r) => setTimeout(r, 180));
  assert.equal(calls, 1);

  // Second participant on system audio (sys:1) speaks -> classified as OTHER, must NOT trigger answer
  service.handleSegment(
    seg('m2', 'system', 'Can you explain how you tested Redis failover?', {
      speakerId: 'sys:1',
      speechFinal: true,
      sttConfidence: 0.95,
    }),
  );
  service.handleUtteranceEnd('sys:1');
  await new Promise((r) => setTimeout(r, 180));
  assert.equal(calls, 1, 'Secondary system speaker (OTHER) must not trigger automatic interviewer answers');

  const speakers = service.getSpeakerState().speakers;
  assert.equal(speakers.find((s) => s.speakerId === 'sys:0')?.role, 'INTERVIEWER');
  assert.equal(speakers.find((s) => s.speakerId === 'sys:1')?.role, 'OTHER');

  // Manual correction: promote sys:1 to INTERVIEWER -> sys:0 becomes OTHER
  service.setSpeakerRole('sys:1', 'INTERVIEWER');
  assert.equal(service.getSpeakerState().speakers.find((s) => s.speakerId === 'sys:1')?.role, 'INTERVIEWER');
  assert.equal(service.getSpeakerState().speakers.find((s) => s.speakerId === 'sys:0')?.role, 'OTHER');

  service.destroy();
});

test('9. Unknown speaker speaks -> no automatic answer (state UNKNOWN_SPEAKER)', async () => {
  let calls = 0;
  const { service } = createInterviewHarness(async () => {
    calls++;
    return sse([frame('TITLE: Should Not Fire\n\nNo.')]);
  });

  // Missing diarization label ('sys:unknown') without manual calibration -> UNKNOWN
  service.handleSegment(
    seg('unk1', 'system', 'What is the time complexity of quicksort?', {
      speakerId: 'sys:unknown',
      speechFinal: true,
      sttConfidence: 0.9,
    }),
  );
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(calls, 0);
  assert.equal(service.getSpeakerState().state, 'UNKNOWN_SPEAKER');

  // In-person shared mic mode before calibration -> mic speakers also stay UNKNOWN
  service.setInPersonMode(true);
  service.handleSegment(
    seg('unk2', 'user', 'How does garbage collection work in Java?', {
      speakerId: 'mic:0',
      speechFinal: true,
    }),
  );
  await new Promise((r) => setTimeout(r, 180));
  assert.equal(calls, 0);

  service.destroy();
});

test('10. Overlapping speakers lower attribution confidence and handle conservatively', () => {
  const attr = new SpeakerAttributionService();
  attr.setSpeakerRole('sys:0', 'INTERVIEWER');

  // Candidate speaks via mic at t=1000
  const selfRes = attr.resolve({
    speaker: 'user',
    speakerId: 'mic:self',
    text: 'I think we used Kafka',
    isFinal: true,
    timestampMs: 1000,
  });
  assert.equal(selfRes.role, 'SELF');

  // System speaker overlaps within 1200ms -> marked overlapping with capped confidence
  const overlapRes = attr.resolve({
    speaker: 'system',
    speakerId: 'sys:0',
    text: 'Wait, what about latency?',
    isFinal: true,
    timestampMs: 1300,
  });
  assert.equal(overlapRes.overlapping, true);
  assert.ok(overlapRes.confidence <= 0.72);
});

// ───────────────────────── 11, 12, 13. Duplicates, Deepgram diarization & UtteranceEnd, stale cancel ─────────────────────────

test('11. Duplicate final transcript segment ID or text produces no duplicate answer', async () => {
  let calls = 0;
  const { service } = createInterviewHarness(async () => {
    calls++;
    return jsonResp('ACID', 'Atomicity, Consistency, Isolation, Durability.');
  });

  const s = seg('dup_1', 'system', 'Explain ACID properties in relational databases.', {
    speakerId: 'sys:0',
    speechFinal: true,
    sttConfidence: 0.96,
  });
  service.handleSegment(s);
  service.handleSegment(s); // exact duplicate segment
  service.handleUtteranceEnd('sys:0');

  await new Promise((r) => setTimeout(r, 180));
  assert.equal(calls, 1);

  service.destroy();
});

test('12. Deepgram parser splits multi-speaker diarized words, preserves confidence, and parses UtteranceEnd', () => {
  const msg = parseDeepgramMessage({
    type: 'Results',
    is_final: true,
    speech_final: true,
    start: 1.0,
    duration: 2.5,
    channel: {
      alternatives: [
        {
          transcript: 'Okay thanks. What is CAP theorem?',
          confidence: 0.94,
          words: [
            { punctuated_word: 'Okay', start: 1.0, end: 1.2, confidence: 0.95, speaker: 1 },
            { punctuated_word: 'thanks.', start: 1.2, end: 1.5, confidence: 0.95, speaker: 1 },
            { punctuated_word: 'What', start: 1.7, end: 1.9, confidence: 0.93, speaker: 0 },
            { punctuated_word: 'is', start: 1.9, end: 2.0, confidence: 0.94, speaker: 0 },
            { punctuated_word: 'CAP', start: 2.0, end: 2.3, confidence: 0.92, speaker: 0 },
            { punctuated_word: 'theorem?', start: 2.3, end: 2.8, confidence: 0.94, speaker: 0 },
          ],
        },
      ],
    },
  });

  assert.equal(msg.type, 'results');
  if (msg.type === 'results') {
    assert.equal(msg.chunks.length, 2);
    assert.equal(msg.chunks[0]?.diarizedSpeaker, 1);
    assert.equal(msg.chunks[0]?.text, 'Okay thanks.');
    assert.equal(msg.chunks[1]?.diarizedSpeaker, 0);
    assert.equal(msg.chunks[1]?.text, 'What is CAP theorem?');
    assert.equal(msg.chunks[1]?.speechFinal, true);
  }

  const end = parseDeepgramMessage({ type: 'UtteranceEnd', last_word_end: 3.25 });
  assert.deepEqual(end, { type: 'utterance-end', lastWordEndMs: 3250 });
});

test('13. Interviewer continues speaking while Gemini is processing -> stale request is cancelled', async () => {
  let abortedCount = 0;
  let calls = 0;
  const { service, emitted } = createInterviewHarness((_url, init) => {
    calls++;
    const currentCall = calls;
    return new Promise((resolve, reject) => {
      if (currentCall === 1) {
        init.signal?.addEventListener('abort', () => {
          abortedCount++;
          reject(new DOMException('Aborted', 'AbortError'));
        });
      } else {
        resolve(jsonResp('Raft vs Paxos', 'Raft separates leader election from log replication.'));
      }
    });
  });

  // Interviewer asks initial question -> Gemini call #1 starts and hangs
  service.handleSegment(
    seg('c1', 'system', 'Explain Raft consensus.', {
      speakerId: 'sys:0',
      speechFinal: true,
      sttConfidence: 0.96,
    }),
  );
  service.handleUtteranceEnd('sys:0');
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(calls, 1);
  assert.equal(service.getSpeakerState().state, 'GENERATING_ANSWER');

  // Interviewer continues speaking before call #1 finishes -> cancels stale call #1!
  service.handleSegment(
    seg('c2', 'system', 'Specifically compare Raft with Paxos for leader election.', {
      speakerId: 'sys:0',
      speechFinal: true,
      sttConfidence: 0.96,
    }),
  );
  service.handleUtteranceEnd('sys:0');

  await new Promise((r) => setTimeout(r, 180));
  assert.equal(abortedCount, 1, 'Stale in-flight Gemini request must be cancelled when interviewer keeps speaking');
  assert.equal(calls, 2);
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0]?.title, 'Raft vs Paxos');

  service.destroy();
});

// ───────────────────────── 14 & 15. Manual Ask AI & Meeting/General modes ─────────────────────────

test('14 & 15. Manual Ask AI works independently and Meeting/General modes stay functional', async () => {
  const { service, emitted } = createInterviewHarness();

  // Manual Ask AI works even while state is SELF_SPEAKING
  service.handleSegment(seg('u_speaking', 'user', 'I am explaining my architecture', { speakerId: 'mic:self' }));
  assert.equal(service.getSpeakerState().state, 'SELF_SPEAKING');

  const manual = await service.askQuestion('What is eventual consistency?', { requestId: 'manual_1' });
  assert.equal(manual.ok, true);

  // Meeting mode still auto-answers direct meeting queries
  service.setSession('meet_1', 'meeting');
  service.handleSegment({
    id: 'm_q',
    sessionId: 'meet_1',
    speaker: 'user',
    startMs: 0,
    endMs: 1000,
    text: 'What are the action items from this sprint?',
    isFinal: true,
  });
  await new Promise((r) => setTimeout(r, 120));
  assert.ok(emitted.length >= 2);

  service.destroy();
});

// ───────────────────────── 16 & 17. Calibration, classifier, SQLite persistence & full simulated interview ─────────────────────────

test('InterviewQuestionClassifier rejects logistical checks and candidate speech while classifying all interview types', () => {
  const cls = new InterviewQuestionClassifier();

  const micCheck = cls.classify({
    utteranceId: 'u1',
    text: 'Can you hear me?',
    speakerRole: 'INTERVIEWER',
    speakerId: 'sys:0',
    speakerConfidence: 0.95,
    speechFinal: true,
  });
  assert.equal(micCheck.isQuestion, false);

  const selfMention = cls.classify({
    utteranceId: 'u2',
    text: 'In my last job I wrote React, Java, and SQL queries.',
    speakerRole: 'SELF',
    speakerId: 'mic:self',
    speakerConfidence: 0.96,
    speechFinal: true,
  });
  assert.equal(selfMention.isQuestion, false);
  assert.equal(selfMention.isDirectedToCandidate, false);

  const scenario = cls.classify({
    utteranceId: 'u3',
    text: 'What would happen if the database failed during checkout?',
    speakerRole: 'INTERVIEWER',
    speakerId: 'sys:0',
    speakerConfidence: 0.95,
    speechFinal: true,
  });
  assert.equal(scenario.isQuestion, true);
  assert.equal(scenario.questionType, 'SCENARIO');

  const resume = cls.classify({
    utteranceId: 'u4',
    text: 'On your resume you mentioned Kafka — how did you handle consumer lag?',
    speakerRole: 'INTERVIEWER',
    speakerId: 'sys:0',
    speakerConfidence: 0.95,
    speechFinal: true,
  });
  assert.equal(resume.isQuestion, true);
  assert.equal(resume.questionType, 'RESUME');
});

test('Simulated multi-speaker interview persists speaker roles in SQLite and supports calibration', async () => {
  const repo = await SqliteSessionRepository.create({ filePath: null });
  let pushRaw: ((s: RawSegment) => void) | null = null;
  let suggestionSvc: SuggestionService;

  const sessionSvc = new SessionService({
    repository: repo,
    enrichSegment: (s) => suggestionSvc.attributeSegment(s),
    createSource: () => ({
      kind: 'both',
      start: async (onSeg) => {
        pushRaw = onSeg;
      },
      stop: async () => {},
    }),
  });

  const settings = new SettingsService(null, null);
  settings.saveSettings({ geminiApiKey: 'test-key', preferences: { privacy: { setupComplete: true, allowCloudAi: true } } });
  const answers: SuggestionItem[] = [];
  let geminiCalls = 0;

  suggestionSvc = new SuggestionService({
    settingsService: settings,
    onSuggestion: (item) => {
      answers.push(item);
      sessionSvc.emitEvent({ type: 'suggestion', suggestion: item });
    },
    gemini: {
      models: ['m1'],
      sleep: async () => {},
      fetchImpl: async () => {
        geminiCalls++;
        return jsonResp(
          `Response ${geminiCalls}`,
          '```java\nint binarySearch(int[] a, int target) { int l = 0, r = a.length - 1; while (l <= r) { int m = l + (r - l) / 2; if (a[m] == target) return m; if (a[m] < target) l = m + 1; else r = m - 1; } return -1; }\n```',
        );
      },
    },
  });

  sessionSvc.subscribe((event) => {
    if (event.type === 'status') {
      suggestionSvc.setSession(event.snapshot.activeSession?.id ?? null, event.snapshot.activeSession?.mode ?? 'mock-interview');
    } else if (event.type === 'segment') {
      suggestionSvc.handleSegment(event.segment);
    }
  });

  const started = await sessionSvc.start({ mode: 'mock-interview', source: 'both', title: 'Backend Interview' });
  assert.equal(started.ok, true);
  const sessionId = started.ok ? started.value.activeSession!.id : '';

  // Start calibration: interviewer introduces themselves
  suggestionSvc.startSpeakerCalibration();
  pushRaw!({
    id: 'cal_1',
    speaker: 'system',
    speakerId: 'sys:0',
    sttConfidence: 0.96,
    speechFinal: true,
    startMs: 100,
    endMs: 1200,
    text: 'Hi, I am Alex and I will be interviewing you today.',
    isFinal: true,
  });
  assert.equal(suggestionSvc.getSpeakerState().interviewerSpeakerId, 'sys:0');
  assert.equal(suggestionSvc.getSpeakerState().calibrationActive, false);

  // Greeting shouldn't trigger Gemini
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(geminiCalls, 0);

  // Interviewer asks two-fragment DSA question
  pushRaw!({ id: 'q1a', speaker: 'system', speakerId: 'sys:0', sttConfidence: 0.95, speechFinal: false, startMs: 2000, endMs: 2800, text: 'Write Java code to...', isFinal: true });
  pushRaw!({ id: 'q1b', speaker: 'system', speakerId: 'sys:0', sttConfidence: 0.96, speechFinal: true, startMs: 2800, endMs: 4200, text: 'implement binary search on a sorted array.', isFinal: true });
  suggestionSvc.handleUtteranceEnd('sys:0');
  await new Promise((r) => setTimeout(r, 160));
  assert.equal(geminiCalls, 1);

  // Candidate answers while mentioning Java & algorithms -> must stay silent
  pushRaw!({ id: 'a1', speaker: 'user', speakerId: 'mic:self', speechFinal: true, startMs: 5000, endMs: 9000, text: 'In Java I will initialize left and right pointers and check the middle element.', isFinal: true });
  await new Promise((r) => setTimeout(r, 160));
  assert.equal(geminiCalls, 1);

  // Second observer on call speaks -> OTHER -> must stay silent
  pushRaw!({ id: 'o1', speaker: 'system', speakerId: 'sys:1', speechFinal: true, startMs: 9500, endMs: 10500, text: 'Do you want me to share the coderpad link?', isFinal: true });
  await new Promise((r) => setTimeout(r, 160));
  assert.equal(geminiCalls, 1);

  await sessionSvc.stop();

  const detail = repo.get(sessionId);
  assert.ok(detail);
  assert.equal(detail.segments.find((s) => s.id === 'q1b')?.speakerRole, 'INTERVIEWER');
  assert.equal(detail.segments.find((s) => s.id === 'a1')?.speakerRole, 'SELF');
  assert.equal(detail.segments.find((s) => s.id === 'o1')?.speakerRole, 'OTHER');
  assert.equal(answers.length, 1);
  assert.equal(answers[0]?.source, 'gemini');

  suggestionSvc.destroy();
  repo.close();
});
