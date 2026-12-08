import type { DetectedSpeakerInfo, SpeakerKind, SpeakerRole } from '@shared/types';

export interface SpeakerAttributionInput {
  speaker: SpeakerKind;
  speakerId?: string | undefined;
  speakerRole?: SpeakerRole | undefined;
  speakerConfidence?: number | undefined;
  sttConfidence?: number | undefined;
  text: string;
  isFinal: boolean;
  timestampMs?: number | undefined;
}

export interface AttributedSpeakerResult {
  speakerId: string;
  audioSource: 'mic' | 'system';
  diarizedIndex: number | null;
  role: SpeakerRole;
  confidence: number;
  overlapping: boolean;
  calibrationCaptured: boolean;
}

const OVERLAP_WINDOW_MS = 1200;

function parseDiarizedIndex(speakerId: string): number | null {
  const m = /^(?:mic|sys):(\d+)$/.exec(speakerId);
  return m ? Number(m[1]) : null;
}

/**
 * Session-scoped speaker attribution and optional interviewer voice calibration.
 * Separates audio origin ('mic' | 'system') from human speaker identity and role
 * ('SELF' | 'INTERVIEWER' | 'OTHER' | 'UNKNOWN'). Never stores permanent biometrics.
 */
export class SpeakerAttributionService {
  private inPersonMode = false;
  private calibrationActive = false;
  private autoAssignFirstExternal = true;
  private interviewerSpeakerId: string | null = null;
  private selfSpeakerId: string | null = null;
  private readonly roleOverrides = new Map<string, SpeakerRole>();
  private readonly speakers = new Map<string, DetectedSpeakerInfo>();
  private lastMicSpeechAt = 0;
  private lastSysSpeechAt = 0;

  reset(options?: { inPersonMode?: boolean; autoAssignFirstExternal?: boolean }): void {
    this.inPersonMode = options?.inPersonMode ?? false;
    this.autoAssignFirstExternal = options?.autoAssignFirstExternal ?? true;
    this.calibrationActive = false;
    this.interviewerSpeakerId = null;
    this.selfSpeakerId = null;
    this.roleOverrides.clear();
    this.speakers.clear();
    this.lastMicSpeechAt = 0;
    this.lastSysSpeechAt = 0;
  }

  setInPersonMode(enabled: boolean): void {
    if (this.inPersonMode === enabled) return;
    this.inPersonMode = enabled;
    // Re-evaluate non-manually-overridden speakers when switching capture topology.
    for (const [id, info] of this.speakers) {
      if (this.roleOverrides.has(id)) continue;
      if (enabled) {
        info.role = id === this.interviewerSpeakerId ? 'INTERVIEWER' : id === this.selfSpeakerId ? 'SELF' : 'UNKNOWN';
        info.confidence = info.role === 'UNKNOWN' ? 0.4 : 0.9;
      } else if (info.audioSource === 'mic') {
        info.role = 'SELF';
        info.confidence = 0.96;
      }
    }
  }

  isInPersonMode(): boolean {
    return this.inPersonMode;
  }

  setAutoAssignFirstExternal(enabled: boolean): void {
    this.autoAssignFirstExternal = enabled;
  }

  isAutoAssignFirstExternal(): boolean {
    return this.autoAssignFirstExternal;
  }

  startCalibration(options?: { inPersonMode?: boolean }): void {
    if (typeof options?.inPersonMode === 'boolean') {
      this.setInPersonMode(options.inPersonMode);
    }
    this.calibrationActive = true;
  }

  finishCalibration(interviewerSpeakerId?: string): void {
    if (interviewerSpeakerId) {
      this.setSpeakerRole(interviewerSpeakerId, 'INTERVIEWER');
    }
    this.calibrationActive = false;
  }

  isCalibrationActive(): boolean {
    return this.calibrationActive;
  }

  getInterviewerSpeakerId(): string | null {
    return this.interviewerSpeakerId;
  }

  getSelfSpeakerId(): string | null {
    return this.selfSpeakerId;
  }

  /**
   * Manually assigns or corrects a detected speaker's role for the current session.
   * Promoting a speaker to INTERVIEWER demotes any previous INTERVIEWER to OTHER.
   */
  setSpeakerRole(speakerId: string, role: SpeakerRole): void {
    if (role === 'INTERVIEWER') {
      if (this.interviewerSpeakerId && this.interviewerSpeakerId !== speakerId) {
        this.roleOverrides.set(this.interviewerSpeakerId, 'OTHER');
        const prev = this.speakers.get(this.interviewerSpeakerId);
        if (prev) {
          prev.role = 'OTHER';
          prev.confidence = 0.9;
        }
      }
      this.interviewerSpeakerId = speakerId;
      this.calibrationActive = false;
    } else if (role === 'SELF') {
      this.selfSpeakerId = speakerId;
      if (this.interviewerSpeakerId === speakerId) this.interviewerSpeakerId = null;
    } else if (this.interviewerSpeakerId === speakerId) {
      this.interviewerSpeakerId = null;
    }

    this.roleOverrides.set(speakerId, role);
    const existing = this.speakers.get(speakerId);
    if (existing) {
      existing.role = role;
      existing.confidence = role === 'UNKNOWN' ? 0.4 : 0.98;
    }
  }

  getSpeakers(): DetectedSpeakerInfo[] {
    return [...this.speakers.values()].map((s) => ({ ...s }));
  }

  resolve(input: SpeakerAttributionInput): AttributedSpeakerResult {
    const now = input.timestampMs ?? Date.now();
    const audioSource: 'mic' | 'system' = input.speaker === 'system' ? 'system' : 'mic';
    const rawId = input.speakerId?.trim();
    const speakerId =
      rawId ||
      (audioSource === 'mic'
        ? this.inPersonMode
          ? 'mic:unknown'
          : 'mic:self'
        : 'sys:unknown');
    const diarizedIndex = parseDiarizedIndex(speakerId);

    const overlapping =
      audioSource === 'mic'
        ? now - this.lastSysSpeechAt < OVERLAP_WINDOW_MS && this.lastSysSpeechAt > 0
        : now - this.lastMicSpeechAt < OVERLAP_WINDOW_MS && this.lastMicSpeechAt > 0;

    if (audioSource === 'mic') this.lastMicSpeechAt = now;
    else this.lastSysSpeechAt = now;

    let role: SpeakerRole = 'UNKNOWN';
    let confidence = 0.45;
    let calibrationCaptured = false;

    const override = this.roleOverrides.get(speakerId);

    if (override) {
      role = override;
      confidence = role === 'UNKNOWN' ? 0.4 : 0.98;
    } else if (input.speakerRole) {
      role = input.speakerRole;
      confidence = input.speakerConfidence ?? (role === 'UNKNOWN' ? 0.45 : 0.92);
      if (role === 'INTERVIEWER' && !this.interviewerSpeakerId) {
        this.interviewerSpeakerId = speakerId;
      }
    } else if (!this.inPersonMode && audioSource === 'mic') {
      // Remote interview: microphone channel is exclusively the user (SELF).
      role = 'SELF';
      confidence = 0.96;
      if (!this.selfSpeakerId) this.selfSpeakerId = speakerId;
    } else {
      // External meeting audio (or in-person shared mic): distinguish individual diarized speakers.
      const isSubstantive = input.text.trim().length >= 8;
      const goodStt = input.sttConfidence === undefined || input.sttConfidence >= 0.45;

      if (this.interviewerSpeakerId) {
        if (speakerId === this.interviewerSpeakerId) {
          role = 'INTERVIEWER';
          confidence = 0.95;
        } else if (speakerId === 'sys:unknown') {
          // Missing diarization on an interim or fallback chunk: inherit only if there is a single external speaker.
          const externalCount = [...this.speakers.values()].filter((s) => s.audioSource === 'system' && s.speakerId !== 'sys:unknown').length;
          if (!input.isFinal && externalCount <= 1) {
            role = 'INTERVIEWER';
            confidence = 0.72;
          } else {
            role = 'UNKNOWN';
            confidence = 0.45;
          }
        } else {
          role = 'OTHER';
          confidence = 0.86;
        }
      } else if (this.calibrationActive) {
        // Explicit calibration: first substantive non-unknown speaker (not SELF) becomes interviewer.
        if (input.isFinal && isSubstantive && goodStt && speakerId !== 'mic:unknown' && speakerId !== 'sys:unknown' && speakerId !== this.selfSpeakerId) {
          this.interviewerSpeakerId = speakerId;
          this.roleOverrides.set(speakerId, 'INTERVIEWER');
          this.calibrationActive = false;
          role = 'INTERVIEWER';
          confidence = 0.94;
          calibrationCaptured = true;
        } else {
          role = 'UNKNOWN';
          confidence = 0.45;
        }
      } else if (!this.inPersonMode && audioSource === 'system' && this.autoAssignFirstExternal) {
        // Remote 1-on-1 convenience: promote the first concrete diarized external speaker with clear speech,
        // while keeping unattributed 'sys:unknown' conservative.
        if (speakerId !== 'sys:unknown' && input.isFinal && isSubstantive && goodStt) {
          this.interviewerSpeakerId = speakerId;
          role = 'INTERVIEWER';
          confidence = 0.84;
        } else if (speakerId !== 'sys:unknown' && !input.isFinal && [...this.speakers.values()].filter((s) => s.audioSource === 'system').length === 0) {
          role = 'UNKNOWN';
          confidence = 0.55;
        } else {
          role = 'UNKNOWN';
          confidence = 0.45;
        }
      } else {
        role = 'UNKNOWN';
        confidence = 0.42;
      }
    }

    if (overlapping && role !== 'SELF') {
      confidence = Math.round(Math.min(confidence, 0.72) * 100) / 100;
    }
    if (typeof input.sttConfidence === 'number' && input.sttConfidence < 0.45 && role === 'INTERVIEWER') {
      confidence = Math.round(Math.min(confidence, 0.62) * 100) / 100;
    }

    const prev = this.speakers.get(speakerId);
    const sampleText = input.text.trim().slice(0, 120);
    if (prev) {
      prev.role = role;
      prev.confidence = confidence;
      prev.lastSpokenAt = now;
      if (input.isFinal) prev.utteranceCount += 1;
      if (sampleText) prev.sampleText = sampleText;
    } else {
      this.speakers.set(speakerId, {
        speakerId,
        audioSource,
        diarizedIndex,
        role,
        confidence,
        utteranceCount: input.isFinal ? 1 : 0,
        lastSpokenAt: now,
        sampleText,
      });
    }

    return {
      speakerId,
      audioSource,
      diarizedIndex,
      role,
      confidence,
      overlapping,
      calibrationCaptured,
    };
  }
}
