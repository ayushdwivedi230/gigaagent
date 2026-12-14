import type { AppError, RawSegment } from '@shared/types';
import type { TranscriptSource } from './transcriptSource';
import type { SettingsService } from './settingsService';
import { createDeepgramSocket, type ISocket } from './deepgramSocket';
import { buildDeepgramListenUrl, isLikelyNoiseFragment, parseDeepgramMessage } from './deepgramParser';

export interface MicrophoneSourceOptions {
  settingsService: SettingsService;
  clock?: () => number;
  onUtteranceEnd?: (info: { speaker: 'user'; speakerId: string; lastWordEndMs: number }) => void;
}

export class MicrophoneTranscriptSource implements TranscriptSource {
  readonly kind = 'microphone' as const;

  private running = false;
  private emitSegment: ((segment: RawSegment) => void) | undefined;
  private emitError: ((error: AppError) => void) | undefined;
  private ws: ISocket | null = null;
  private readonly settingsService: SettingsService;
  private readonly clock: () => number;
  private readonly onUtteranceEnd: ((info: { speaker: 'user'; speakerId: string; lastWordEndMs: number }) => void) | undefined;
  private lastSpeakerId = 'mic:default';

  private startedAt = 0;
  private currentSegmentId = '';
  private segmentCount = 0;

  // Bounded exponential backoff reconnection
  private reconnectAttempts = 0;
  private readonly MAX_RECONNECT_ATTEMPTS = 3;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private isReconnecting = false;

  // Bounded buffer for chunks waiting for WebSocket connection (max 5 seconds @ 32KB/s = ~160KB)
  private readonly MAX_BUFFER_BYTES = 160 * 1024;
  private pendingBytes = 0;
  private pendingChunks: ArrayBuffer[] = [];

  // Mock recognition state for offline / key-less mode
  private mockVoiceActive = false;
  private mockWordIndex = 0;
  private mockTimer: ReturnType<typeof setInterval> | null = null;
  private keepAliveTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: MicrophoneSourceOptions) {
    this.settingsService = options.settingsService;
    this.clock = options.clock ?? Date.now;
    this.onUtteranceEnd = options.onUtteranceEnd;
  }

  async start(
    onSegment: (segment: RawSegment) => void,
    onError: (error: AppError) => void,
  ): Promise<void> {
    this.running = true;
    this.emitSegment = onSegment;
    this.emitError = onError;
    this.startedAt = this.clock();
    this.segmentCount = 0;
    this.currentSegmentId = `mic_${this.startedAt}_${++this.segmentCount}`;

    const settings = this.settingsService.getSettings();
    const apiKey = this.settingsService.getEffectiveSttKey();

    if (settings.sttProvider === 'mock' || !apiKey) {
      if (!apiKey && settings.sttProvider !== 'mock') {
        onError({
          code: 'SOURCE_FAILED',
          message:
            'No STT API key configured. Running in live audio detection mode. Enter your Deepgram API Key in Settings for cloud transcription.',
        });
      }
      this.initMockRecognizer();
      return;
    }

    this.connectDeepgram(apiKey);
  }

  pushAudioChunk(arg1: ArrayBuffer | 'mic' | 'system', arg2?: ArrayBuffer): void {
    if (!this.running) return;

    let chunk: ArrayBuffer;
    if (arg1 instanceof ArrayBuffer) {
      chunk = arg1;
    } else if (arg2 instanceof ArrayBuffer) {
      chunk = arg2;
    } else {
      return;
    }

    // If using real WebSocket connection
    if (this.ws) {
      if (this.ws.readyState === 1) { // 1 = OPEN
        try {
          this.ws.send(chunk);
        } catch (err) {
          console.warn('[MicrophoneTranscriptSource] Failed to send audio chunk', err);
        }
      } else if (this.ws.readyState === 0) { // 0 = CONNECTING
        // Enforce bounded buffer while connecting
        if (this.pendingBytes + chunk.byteLength <= this.MAX_BUFFER_BYTES) {
          this.pendingChunks.push(chunk);
          this.pendingBytes += chunk.byteLength;
        } else {
          // Drop oldest chunk to prevent unbounded memory growth
          const oldest = this.pendingChunks.shift();
          if (oldest) this.pendingBytes -= oldest.byteLength;
          this.pendingChunks.push(chunk);
          this.pendingBytes += chunk.byteLength;
        }
      }
      return;
    }

    // If running in local voice activity detection / mock mode:
    this.processAudioEnergy(chunk);
  }

  private connectDeepgram(apiKey: string): void {
    if (!this.running) return;

    // Clean up any stale or previous socket cleanly before creating new connection
    if (this.ws) {
      try {
        this.ws.onopen = null;
        this.ws.onmessage = null;
        this.ws.onerror = null;
        this.ws.onclose = null;
        this.ws.close();
      } catch {}
      this.ws = null;
    }

    try {
      const cleanKey = apiKey.trim();
      const audioPrefs = this.settingsService.getPreferences().audio;
      const url = buildDeepgramListenUrl({
        sensitivity: audioPrefs.transcriptionSensitivity,
        pauseToleranceMs: audioPrefs.pauseToleranceMs,
      });

      const ws = createDeepgramSocket(url, cleanKey);
      this.ws = ws;

      // Start Deepgram keep-alive ping to prevent idle connection timeout
      if (this.keepAliveTimer) clearInterval(this.keepAliveTimer);
      this.keepAliveTimer = setInterval(() => {
        if (this.ws && this.ws.readyState === 1) {
          try {
            this.ws.send(JSON.stringify({ type: 'KeepAlive' }));
          } catch {}
        }
      }, 8000);

      ws.onopen = () => {
        if (!this.running || this.ws !== ws) return;
        this.reconnectAttempts = 0;
        this.isReconnecting = false;

        // Flush pending queued chunks
        while (this.pendingChunks.length > 0) {
          const chunk = this.pendingChunks.shift();
          if (chunk) {
            ws.send(chunk);
          }
        }
        this.pendingBytes = 0;
      };

      ws.onmessage = (event: { data: string }) => {
        if (!this.running || this.ws !== ws) return;
        try {
          const data = JSON.parse(event.data) as Record<string, unknown>;
          this.handleDeepgramMessage(data);
        } catch (err) {
          console.warn('[MicrophoneTranscriptSource] Failed to parse STT message', err);
        }
      };

      ws.onerror = (err) => {
        console.warn('[MicrophoneTranscriptSource] WebSocket error encountered', err);
      };

      ws.onclose = (event) => {
        if (!this.running || this.ws !== ws) return;

        if (event.code !== 1000 && event.code !== 1005) {
          if (this.reconnectAttempts < this.MAX_RECONNECT_ATTEMPTS && !this.isReconnecting) {
            this.reconnectAttempts++;
            this.isReconnecting = true;
            const delay = Math.min(4000, 1000 * Math.pow(2, this.reconnectAttempts - 1));
            console.warn(`[MicrophoneTranscriptSource] Connection lost (${event.code}). Retrying reconnect (${this.reconnectAttempts}/${this.MAX_RECONNECT_ATTEMPTS}) in ${delay}ms...`);
            this.reconnectTimer = setTimeout(() => {
              this.reconnectTimer = null;
              this.isReconnecting = false;
              if (this.running) {
                this.connectDeepgram(apiKey);
              }
            }, delay);
            return;
          }

          this.emitError?.({
            code: 'SOURCE_FAILED',
            message: `STT connection closed (${event.code}): ${event.reason || 'Network error'}. Switching to audio detection.`,
          });
          // Fallback to local audio detection so the session remains alive
          this.initMockRecognizer();
        }
      };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      console.error('[MicrophoneTranscriptSource] Failed to create WebSocket', err);
      this.emitError?.({
        code: 'SOURCE_FAILED',
        message: `Could not connect to Speech-to-Text service: ${errMsg}`,
      });
      this.initMockRecognizer();
    }
  }

  private handleDeepgramMessage(data: Record<string, unknown>): void {
    const parsed = parseDeepgramMessage(data);
    if (parsed.type === 'utterance-end') {
      this.onUtteranceEnd?.({
        speaker: 'user',
        speakerId: this.lastSpeakerId,
        lastWordEndMs: parsed.lastWordEndMs,
      });
      return;
    }
    if (parsed.type !== 'results') return;

    const sensitivity = this.settingsService.getPreferences().audio.transcriptionSensitivity;
    for (const chunk of parsed.chunks) {
      if (chunk.isFinal && isLikelyNoiseFragment(chunk.text, chunk.confidence, sensitivity)) {
        continue;
      }
      const speakerId = chunk.diarizedSpeaker !== null ? `mic:${chunk.diarizedSpeaker}` : 'mic:default';
      this.lastSpeakerId = speakerId;

      this.emitSegment?.({
        id: this.currentSegmentId,
        speaker: 'user',
        speakerId,
        sttConfidence: chunk.confidence,
        speechFinal: chunk.speechFinal,
        text: chunk.text,
        isFinal: chunk.isFinal,
        startMs: chunk.startMs,
        endMs: chunk.endMs,
      });

      if (chunk.isFinal) {
        this.currentSegmentId = `mic_${this.startedAt}_${++this.segmentCount}`;
      }
    }
  }

  /**
   * Energy-based detection for testing microphone input without requiring external API keys.
   * Calculates RMS volume of incoming 16-bit PCM chunks and generates live text.
   */
  private processAudioEnergy(chunk: ArrayBuffer): void {
    const samples = new Int16Array(chunk);
    if (samples.length === 0) return;

    let sumSquares = 0;
    for (let i = 0; i < samples.length; i++) {
      const val = samples[i] ?? 0;
      const s = val / 32768.0;
      sumSquares += s * s;
    }
    const rms = Math.sqrt(sumSquares / samples.length);

    // RMS threshold for speech presence
    const SPEECH_THRESHOLD = 0.015;
    if (rms > SPEECH_THRESHOLD) {
      this.mockVoiceActive = true;
    }
  }

  private initMockRecognizer(): void {
    const samplePhrases = [
      'Speaking into live microphone, capturing real audio stream',
      'The AudioWorklet pipeline is converting 16kHz PCM chunks correctly',
      'Context-aware copilot is actively monitoring meeting conversation',
      'Action item noted: finalize the project roadmap and documentation',
      'Ready to assist with real-time technical suggestions and interview guidance',
    ];

    let currentPhrase = samplePhrases[this.mockWordIndex % samplePhrases.length] ?? '';
    let words = currentPhrase.split(' ');
    let wordIdx = 0;

    this.mockTimer = setInterval(() => {
      if (!this.running) return;

      if (this.mockVoiceActive) {
        wordIdx += 2;
        const partial = words.slice(0, Math.min(wordIdx, words.length)).join(' ');
        const isFinal = wordIdx >= words.length;

        const now = this.clock();
        const startMs = Math.max(0, now - this.startedAt - 1000);

        this.emitSegment?.({
          id: this.currentSegmentId,
          speaker: 'user',
          text: `[Mic Capture] ${partial}`,
          isFinal,
          startMs,
          endMs: isFinal ? Math.max(0, now - this.startedAt) : null,
        });

        if (isFinal) {
          this.mockVoiceActive = false;
          this.mockWordIndex++;
          currentPhrase = samplePhrases[this.mockWordIndex % samplePhrases.length] ?? '';
          words = currentPhrase.split(' ');
          wordIdx = 0;
          this.currentSegmentId = `mic_${this.startedAt}_${++this.segmentCount}`;
        }
      }
    }, 450);
  }

  async stop(): Promise<void> {
    this.running = false;
    this.emitSegment = undefined;
    this.emitError = undefined;

    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.isReconnecting = false;
    this.reconnectAttempts = 0;

    if (this.keepAliveTimer) {
      clearInterval(this.keepAliveTimer);
      this.keepAliveTimer = null;
    }

    if (this.mockTimer) {
      clearInterval(this.mockTimer);
      this.mockTimer = null;
    }

    if (this.ws) {
      try {
        if (this.ws.readyState === 1 || this.ws.readyState === 0) {
          this.ws.close(1000, 'Session stopped');
        }
      } catch {}
      this.ws = null;
    }

    this.pendingChunks = [];
    this.pendingBytes = 0;
  }
}
