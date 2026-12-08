import { memo, useState } from 'react';
import type { InterviewTurnState, SpeakerIntelligenceSnapshot, SpeakerRole } from '@shared/types';
import { Icon } from './Icon';

interface SpeakerStatusBarProps {
  info: SpeakerIntelligenceSnapshot | null;
  onSetRole: (speakerId: string, role: SpeakerRole) => void;
  onStartCalibration: (inPersonMode?: boolean) => void;
  onFinishCalibration: (interviewerSpeakerId?: string) => void;
  onSetInPersonMode: (enabled: boolean) => void;
}

const STATE_UI: Record<InterviewTurnState, { label: string; tone: 'ok' | 'accent' | 'warn' | 'quiet' }> = {
  IDLE: { label: 'LISTENING', tone: 'quiet' },
  LISTENING_TO_INTERVIEWER: { label: 'LISTENING', tone: 'quiet' },
  INTERVIEWER_SPEAKING: { label: 'INTERVIEWER SPEAKING', tone: 'accent' },
  QUESTION_PENDING: { label: 'QUESTION DETECTED', tone: 'accent' },
  QUESTION_COMPLETE: { label: 'QUESTION DETECTED', tone: 'ok' },
  GENERATING_ANSWER: { label: 'GENERATING ANSWER', tone: 'ok' },
  SELF_SPEAKING: { label: 'YOUR TURN', tone: 'quiet' },
  WAITING_FOR_NEXT_QUESTION: { label: 'YOUR TURN', tone: 'quiet' },
  UNKNOWN_SPEAKER: { label: 'SPEAKER UNKNOWN', tone: 'warn' },
};

function speakerLabel(id: string, role: SpeakerRole): string {
  const source = id.startsWith('mic:') ? 'Mic' : 'System';
  const suffix = id.split(':')[1] ?? '';
  return `${source} #${suffix} (${role})`;
}

export const SpeakerStatusBar = memo(function SpeakerStatusBar({
  info,
  onSetRole,
  onStartCalibration,
  onFinishCalibration,
  onSetInPersonMode,
}: SpeakerStatusBarProps) {
  const [manageOpen, setManageOpen] = useState(false);

  if (!info || info.mode !== 'mock-interview') return null;

  const badge = STATE_UI[info.state] ?? STATE_UI.LISTENING_TO_INTERVIEWER;
  const showConfidence = info.activeSpeakerConfidence > 0 && (info.activeSpeakerRole === 'INTERVIEWER' || info.activeSpeakerRole === 'UNKNOWN');
  const confidencePct = Math.round(info.activeSpeakerConfidence * 100);
  const selectableSpeakers = info.speakers.filter((s) => s.speakerId !== 'mic:self');

  return (
    <section className="speakerbar" aria-label="Interview speaker status">
      <div className="speakerbar__main">
        <span className={`chip chip--${badge.tone} speakerbar__state`} role="status">
          {badge.label}
        </span>

        {showConfidence && (
          <span className="muted speakerbar__conf" title="Speaker attribution confidence">
            {info.activeSpeakerRole === 'INTERVIEWER' ? 'Interviewer' : 'Speaker'} · {confidencePct}%
          </span>
        )}

        <div className="speakerbar__actions">
          {info.calibrationActive ? (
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
          )}
          <button
            type="button"
            className="btn btn--xs btn--ghost"
            onClick={() => setManageOpen((v) => !v)}
            aria-expanded={manageOpen}
            title="Inspect or correct detected speaker roles"
          >
            Speakers{info.speakers.length > 0 ? ` (${info.speakers.length})` : ''}
          </button>
        </div>
      </div>

      {info.calibrationActive && (
        <p className="speakerbar__hint" role="status">
          Ask the interviewer to say a short sentence — GigaAgent will lock onto their diarized speaker ID for this session.
        </p>
      )}

      {manageOpen && (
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
