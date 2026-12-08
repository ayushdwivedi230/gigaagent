export interface DeepgramWord {
  word?: string;
  punctuated_word?: string;
  start?: number;
  end?: number;
  confidence?: number;
  speaker?: number;
}

export interface DeepgramParsedChunk {
  text: string;
  diarizedSpeaker: number | null;
  confidence: number | undefined;
  startMs: number;
  endMs: number | null;
  isFinal: boolean;
  speechFinal: boolean;
}

export type DeepgramEvent =
  | { type: 'results'; chunks: DeepgramParsedChunk[] }
  | { type: 'utterance-end'; lastWordEndMs: number }
  | { type: 'ignore' };

export const DEEPGRAM_LISTEN_URL =
  'wss://api.deepgram.com/v1/listen?encoding=linear16&sample_rate=16000&channels=1&interim_results=true&smart_format=true&punctuate=true&diarize=true&model=nova-2&endpointing=400&utterance_end_ms=1100';

/**
 * Parses a Deepgram streaming WebSocket JSON message, extracting diarized speaker turns,
 * word-level timestamps/confidence, speech_final, and UtteranceEnd turn boundaries.
 */
export function parseDeepgramMessage(raw: unknown): DeepgramEvent {
  if (!raw || typeof raw !== 'object') return { type: 'ignore' };
  const data = raw as Record<string, unknown>;

  if (data.type === 'UtteranceEnd') {
    const lastEndSec = typeof data.last_word_end === 'number' && Number.isFinite(data.last_word_end) ? data.last_word_end : 0;
    return { type: 'utterance-end', lastWordEndMs: Math.round(lastEndSec * 1000) };
  }

  if (data.type !== 'Results' || !data.channel || typeof data.channel !== 'object') {
    return { type: 'ignore' };
  }

  const channel = data.channel as {
    alternatives?: Array<{
      transcript?: string;
      confidence?: number;
      words?: DeepgramWord[];
    }>;
  };
  const alt = channel.alternatives?.[0];
  const fullTranscript = typeof alt?.transcript === 'string' ? alt.transcript.trim() : '';
  if (!fullTranscript) return { type: 'ignore' };

  const speechFinal = Boolean(data.speech_final);
  const isFinal = Boolean(data.is_final || speechFinal);
  const startSec = typeof data.start === 'number' && Number.isFinite(data.start) ? data.start : 0;
  const durationSec = typeof data.duration === 'number' && Number.isFinite(data.duration) ? data.duration : 0.5;
  const altConfidence = typeof alt?.confidence === 'number' && Number.isFinite(alt.confidence) ? alt.confidence : undefined;

  const words = Array.isArray(alt?.words) ? alt.words : [];

  // For final results with word-level diarization, split contiguous speaker runs so two
  // speakers inside one response never collapse into one speaker attribution.
  if (isFinal && words.length > 0) {
    const runs = splitWordRunsBySpeaker(words);
    if (runs.length > 1) {
      return {
        type: 'results',
        chunks: runs.map((run, idx) => ({
          text: run.text,
          diarizedSpeaker: run.speaker,
          confidence: run.confidence ?? altConfidence,
          startMs: run.startMs,
          endMs: run.endMs,
          isFinal: true,
          speechFinal: speechFinal && idx === runs.length - 1,
        })),
      };
    }
  }

  const primarySpeaker = detectDominantSpeaker(words);
  return {
    type: 'results',
    chunks: [
      {
        text: fullTranscript,
        diarizedSpeaker: primarySpeaker,
        confidence: altConfidence,
        startMs: Math.round(startSec * 1000),
        endMs: isFinal ? Math.round((startSec + durationSec) * 1000) : null,
        isFinal,
        speechFinal,
      },
    ],
  };
}

function detectDominantSpeaker(words: readonly DeepgramWord[]): number | null {
  if (words.length === 0) return null;
  const counts = new Map<number, number>();
  for (const w of words) {
    if (typeof w.speaker === 'number' && Number.isInteger(w.speaker) && w.speaker >= 0) {
      counts.set(w.speaker, (counts.get(w.speaker) ?? 0) + 1);
    }
  }
  if (counts.size === 0) return null;
  let bestSpeaker: number | null = null;
  let bestCount = -1;
  for (const [spk, count] of counts) {
    if (count > bestCount) {
      bestCount = count;
      bestSpeaker = spk;
    }
  }
  return bestSpeaker;
}

interface SpeakerWordRun {
  speaker: number | null;
  text: string;
  startMs: number;
  endMs: number;
  confidence: number | undefined;
}

function splitWordRunsBySpeaker(words: readonly DeepgramWord[]): SpeakerWordRun[] {
  const groups: Array<{ speaker: number | null; words: DeepgramWord[] }> = [];

  for (const w of words) {
    const spk = typeof w.speaker === 'number' && Number.isInteger(w.speaker) && w.speaker >= 0 ? w.speaker : null;
    const token = (w.punctuated_word || w.word || '').trim();
    if (!token) continue;

    const last = groups[groups.length - 1];
    if (!last || last.speaker !== spk) {
      groups.push({ speaker: spk, words: [w] });
    } else {
      last.words.push(w);
    }
  }

  return groups
    .map((g) => {
      const text = g.words
        .map((w) => (w.punctuated_word || w.word || '').trim())
        .filter(Boolean)
        .join(' ')
        .trim();
      const first = g.words[0];
      const last = g.words[g.words.length - 1];
      const startMs = Math.round((typeof first?.start === 'number' ? first.start : 0) * 1000);
      const endMs = Math.round((typeof last?.end === 'number' ? last.end : typeof last?.start === 'number' ? last.start + 0.3 : 0.5) * 1000);
      const confs = g.words.map((w) => w.confidence).filter((c): c is number => typeof c === 'number' && Number.isFinite(c));
      const confidence = confs.length > 0 ? confs.reduce((a, b) => a + b, 0) / confs.length : undefined;
      return { speaker: g.speaker, text, startMs, endMs, confidence };
    })
    .filter((r) => r.text.length > 0);
}
