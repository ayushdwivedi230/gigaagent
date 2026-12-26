import { memo, useState } from 'react';
import type { InterviewTurnState, SpeakerIntelligenceSnapshot, SpeakerRole, TurnPhase } from '@shared/types';
import type { PipelineStatus } from '../state/useAssistant';
import { Icon } from './Icon';

interface SpeakerStatusBarProps {
  info: SpeakerIntelligenceSnapshot | null;
  pipelineStatus?: PipelineStatus | null;
  isGenerating?: boolean;
  answerReady?: boolean;
  onSetRole: (speakerId: string, role: SpeakerRole) => void;
  onStartCalibration: (inPersonMode?: boolean) => void;
  onFinishCalibration: (interviewerSpeakerId?: string) => void;
  onSetInPersonMode: (enabled: boolean) => void;
  onGenerateAnswer?: () => void;
}

const PHASE_UI: Record<TurnPhase, { label: string; tone: 'ok' | 'accent' | 'warn' | 'quiet' }> = {
  idle: { label: 'Listening', tone: 'quiet' },
  listening: { label: 'Listening', tone: 'quiet' },
  collecting_utterance: { label: 'Collecting complete question', tone: 'accent' },
  evaluating_completeness: { label: 'Collecting complete question', tone: 'accent' },
  question_ready: { label: 'Ready for review', tone: 'ok' },
  user_speaking: { label: 'User speaking', tone: 'warn' },
  generating_feedback: { label: 'Analysing question', tone: 'ok' },
  completed: { label: 'Answer ready', tone: 'ok' },
};

const STATE_UI: Record<InterviewTurnState, { label: string; tone: 'ok' | 'accent' | 'warn' | 'quiet' }> = {
  IDLE: { label: 'Listening', tone: 'quiet' },
  LISTENING_TO_INTERVIEWER: { label: 'Listening', tone: 'quiet' },
  INTERVIEWER_SPEAKING: { label: 'Collecting complete question', tone: 'accent' },
  QUESTION_PENDING: { label: 'Collecting complete question', tone: 'accent' },
  QUESTION_COMPLETE: { label: 'Ready for review', tone: 'ok' },
  GENERATING_ANSWER: { label: 'Analysing question', tone: 'ok' },
  SELF_SPEAKING: { label: 'User speaking', tone: 'warn' },
  WAITING_FOR_NEXT_QUESTION: { label: 'Answer ready', tone: 'ok' },
  UNKNOWN_SPEAKER: { label: 'Speaker unknown', tone: 'warn' },
};

function speakerLabel(id: string, role: SpeakerRole): string {
  const source = id.startsWith('mic:') ? 'Mic' : 'System';
  const suffix = id.split(':')[1] ?? '';
  return `${source} #${suffix} (${role})`;
}

export const SpeakerStatusBar = memo(function SpeakerStatusBar({
  info,
  pipelineStatus,
  isGenerating,
  answerReady,
  onSetRole,
  onStartCalibration,
  onFinishCalibration,
  onSetInPersonMode,
  onGenerateAnswer,
}: SpeakerStatusBarProps) {
  const [manageOpen, setManageOpen] = useState(false);

  if (!info && !pipelineStatus) return null;

  let badge = info?.phase ? PHASE_UI[info.phase] : info ? STATE_UI[info.state] : { label: 'Listening', tone: 'quiet' as const };
  if (pipelineStatus?.stage === 'analysing_question') {
    badge = { label: 'Analysing question', tone: 'accent' };
  } else if (pipelineStatus?.stage === 'verifying_calculation') {
    badge = { label: 'Verifying calculation', tone: 'accent' };
  } else if (pipelineStatus?.stage === 'generating' || isGenerating) {
    badge = { label: 'Analysing question', tone: 'ok' };
  } else if (pipelineStatus?.stage === 'ready' && (!info || info.phase === 'completed' || info.phase === 'listening')) {
    badge = { label: 'Answer ready', tone: 'ok' };
  }

  if (badge.label === 'Answer ready' && !answerReady) badge = { label: 'Awaiting answer', tone: 'quiet' };
  const showConfidence = info && info.activeSpeakerConfidence > 0 && (info.activeSpeakerRole === 'INTERVIEWER' || info.activeSpeakerRole === 'UNKNOWN');
  const confidencePct = info ? Math.round(info.activeSpeakerConfidence * 100) : 0;
  const selectableSpeakers = info ? info.speakers.filter((s) => s.speakerId !== 'mic:self') : [];
  const activeCategory = pipelineStatus?.category || info?.detectedCategory;
  const recognizedQ = info?.recognizedQuestion || info?.pendingQuestionText;

  return (
    <section className="speakerbar" aria-label="Session status and turn state">
      <div className="speakerbar__main">
        <span className={`chip chip--${badge.tone} speakerbar__state`} role="status">
          {badge.label}
        </span>

        {activeCategory && (
          <span className="chip chip--quiet speakerbar__cat" title="Detected question domain">
            {activeCategory}
          </span>
        )}

        {showConfidence && (
          <span className="muted speakerbar__conf" title="Speaker attribution confidence">
            {info!.activeSpeakerRole === 'INTERVIEWER' ? 'Interviewer' : 'Speaker'} · {confidencePct}%
          </span>
        )}

        <div className="speakerbar__actions">
          {recognizedQ && onGenerateAnswer && !isGenerating && !answerReady && (
            <button
              type="button"
              className="btn btn--xs btn--primary"
              onClick={onGenerateAnswer}
              title="Generate answer for recognized question immediately"
            >
              <Icon name="sparkles" size={12} />
              Generate Answer
            </button>
          )}
          {info && info.mode === 'mock-interview' && (
            info.calibrationActive ? (
              <button
                type="button"
                className="btn btn--xs btn--primary"
                onClick={() => onFinishCalibration(info.interviewerSpeakerId ?? undefined)}
                title="Stop interviewer voice calibration"
              >
                Done calibrating
              </button>
            ) : (
              <button
                type="button"
                className="btn btn--xs"
                onClick={() => {
                  onStartCalibration(info.inPersonMode);
                  setManageOpen(true);
                }}
                title="Ask the interviewer to speak briefly or select them manually"
              >
                <Icon name="user" size={12} />
                Calibrate
              </button>
            )
          )}
          {info && (
            <button
              type="button"
              className="btn btn--xs btn--ghost"
              onClick={() => setManageOpen((v) => !v)}
              aria-expanded={manageOpen}
              title="Inspect or correct detected speaker roles"
            >
              Speakers{info.speakers.length > 0 ? ` (${info.speakers.length})` : ''}
            </button>
          )}
        </div>
      </div>

      {recognizedQ && (
        <p className="speakerbar__hint" title={recognizedQ}>
          <strong>Recognized:</strong> {recognizedQ.length > 140 ? `${recognizedQ.slice(0, 140)}…` : recognizedQ}
        </p>
      )}

      {info?.calibrationActive && (
        <p className="speakerbar__hint" role="status">
          Ask the interviewer to say a short sentence — GigaAgent will lock onto their diarized speaker ID for this session.
        </p>
      )}

      {info && manageOpen && (
        <div className="speakerbar__panel">
          <label className="switch" title="Turn on for in-person interviews where multiple people share one microphone">
            <input
              type="checkbox"
              role="switch"
              checked={info.inPersonMode}
              onChange={(e) => onSetInPersonMode(e.target.checked)}
            />
            <span className="switch__track" aria-hidden="true" />
            <span className="switch__label">In-person shared mic mode</span>
          </label>

          {selectableSpeakers.length === 0 ? (
            <p className="muted">No external speakers detected yet.</p>
          ) : (
            <ul className="speakerbar__list">
              {selectableSpeakers.map((s) => (
                <li key={s.speakerId} className="speakerbar__item">
                  <div className="speakerbar__item-info">
                    <span className="speakerbar__item-name">{speakerLabel(s.speakerId, s.role)}</span>
                    {s.sampleText && <span className="muted speakerbar__item-sample">“{s.sampleText.slice(0, 48)}”</span>}
                  </div>
                  <select
                    className="select select--sm"
                    aria-label={`Role for ${s.speakerId}`}
                    value={s.role}
                    onChange={(e) => onSetRole(s.speakerId, e.target.value as SpeakerRole)}
                  >
                    <option value="INTERVIEWER">Interviewer</option>
                    <option value="SELF">You (Self)</option>
                    <option value="OTHER">Other</option>
                    <option value="UNKNOWN">Unknown</option>
                  </select>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
});
