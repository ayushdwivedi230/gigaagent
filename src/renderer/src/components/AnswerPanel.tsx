import { memo, useEffect, useRef, useState } from 'react';
import type { ReactNode, RefObject } from 'react';
import { estimateSpeakingSeconds, formatSpeakingTime } from '@shared/speaking';
import {
  ANSWER_FORMAT_LABELS,
  ANSWER_FORMATS,
  ANSWER_MODE_LABELS,
  ANSWER_MODES,
  RESPONSE_LENGTH_LABELS,
  RESPONSE_LENGTHS,
  SPEAKING_TARGETS,
} from '@shared/types';
import type { AnswerAction, AnswerFormat, AnswerMode, ResponseLength, SuggestionItem } from '@shared/types';
import type { StreamingAnswer } from '../state/useAssistant';
import { Icon } from './Icon';
import { Markdown } from './Markdown';

interface AnswerPanelProps {
  answer: SuggestionItem | null;
  streaming: StreamingAnswer | null;
  format: AnswerFormat;
  answerMode: AnswerMode;
  responseLength: ResponseLength;
  speakingTargetSec: number;
  saved: boolean;
  hasKey: boolean;
  capturingScreen?: boolean;
  canGenerateAnswer?: boolean;
  transcriptOpen: boolean;
  moreRef: RefObject<HTMLDetailsElement>;
  composer: ReactNode;
  onToggleTranscript: () => void;
  onFormat: (format: AnswerFormat) => void;
  onAnswerMode: (mode: AnswerMode) => void;
  onResponseLength: (length: ResponseLength) => void;
  onSpeakingTarget: (seconds: number) => void;
  onAction: (answer: SuggestionItem, action: AnswerAction) => void;
  onSave: (answer: SuggestionItem) => void;
  onFollowUp: (question: string) => void;
  onCancel: () => void;
  onDismiss: () => void;
  onOpenSettings: () => void;
  onCaptureScreen: () => void;
  onGenerateAnswer?: () => void;
}

const REFINE = [
  ['simplify', 'Simplify'],
  ['expand', 'Expand'],
  ['example', 'Give an example'],
  ['rephrase', 'Rephrase'],
] as const;

export const AnswerPanel = memo(function AnswerPanel(props: AnswerPanelProps) {
  const { answer, streaming, moreRef, hasKey, saved } = props;
  const [copied, setCopied] = useState(false);
  const viewport = useRef<HTMLElement>(null);
  const copyTimer = useRef<ReturnType<typeof setTimeout>>();
  const requestId = streaming?.requestId;
  const lastRequest = useRef<string>();
  const question = streaming?.question || answer?.question || answer?.title;
  const content = streaming ? streaming.text : answer?.content;
  const completed = streaming ? null : answer;
  const canRevise = completed !== null && completed.source !== 'heuristic';

  useEffect(() => {
    const finishedStreaming = !requestId && lastRequest.current;
    if (!finishedStreaming && viewport.current) viewport.current.scrollTop = 0;
    lastRequest.current = requestId;
    setCopied(false);
    if (moreRef.current) moreRef.current.open = false;
    return () => clearTimeout(copyTimer.current);
  }, [answer?.id, requestId, moreRef]);

  const copy = async (): Promise<void> => {
    if (!content) return;
    try {
      await navigator.clipboard.writeText(content);
      setCopied(true);
      clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  };

  if (!streaming && !answer) {
    return (
      <section className="answer answer--empty" aria-label="AI answer">
        <div className="empty">
          <div className="empty__art" aria-hidden="true"><Icon name="sparkles" size={22} /></div>
          <h2 className="empty__title">{hasKey ? 'Ask anything, or start a session' : 'Connect Gemini to get answers'}</h2>
          <p className="empty__text">
            {hasKey ? 'Ask a question or generate an answer from the transcript.' : 'Add your Gemini API key to generate answers.'}
          </p>
          <div className="row row--wrap" style={{ justifyContent: 'center' }}>
            <button type="button" className="btn btn--primary" onClick={props.onCaptureScreen} disabled={props.capturingScreen}>
              {props.capturingScreen ? <span className="spinner" aria-hidden="true" /> : <Icon name="screen" size={14} />}
              Capture Screen
            </button>
            {props.canGenerateAnswer && <button type="button" className="btn" onClick={props.onGenerateAnswer}>Generate Answer</button>}
            {!hasKey && <button type="button" className="btn" onClick={props.onOpenSettings}>Open AI settings</button>}
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className="answer-reader" aria-label="AI answer" aria-busy={Boolean(streaming)}>
      <article className="answer-reader__viewport" ref={viewport} tabIndex={0} aria-label="Question and answer">
        <header className="answer-reader__question">
          <span>Question</span>
          <h1>{question}</h1>
        </header>
        <div className="answer-reader__response">
          {content ? <Markdown source={content} /> : <div className="skeleton" aria-hidden="true"><span /><span /><span /></div>}
        </div>
      </article>

      <footer className="answer-reader__toolbar" role="group" aria-label="Answer actions">
        <button type="button" className="btn btn--sm btn--ghost" disabled={!content} onClick={() => void copy()}>
          <Icon name={copied ? 'check' : 'copy'} size={14} />{copied ? 'Copied' : 'Copy'}
        </button>
        <button type="button" className="btn btn--sm btn--ghost" disabled={!canRevise} onClick={() => completed && props.onAction(completed, 'regenerate')}>
          <Icon name="refresh" size={14} />Regenerate
        </button>
        <button type="button" className="btn btn--sm btn--ghost" aria-expanded={props.transcriptOpen} aria-controls={props.transcriptOpen ? 'answer-transcript' : undefined} onClick={props.onToggleTranscript}>
          <Icon name="transcript" size={14} />Transcript
        </button>
        <details className="answer-more" ref={moreRef} onKeyDown={(event) => {
          if (event.key === 'Escape' && event.currentTarget.open) {
            event.stopPropagation();
            event.currentTarget.open = false;
            event.currentTarget.querySelector('summary')?.focus();
          }
        }}>
          <summary className="btn btn--sm btn--ghost">More <Icon name="chevronDown" size={13} /></summary>
          <div className="answer-more__content" role="region" aria-label="More answer options">
            {props.composer}
            <div className="answer-more__actions">
              {streaming ? (
                <button type="button" className="btn btn--sm" onClick={props.onCancel}>Stop generating</button>
              ) : completed && (
                <>
                  <button type="button" className="btn btn--sm" onClick={props.onDismiss}>Close answer</button>
                  <button type="button" className="btn btn--sm" onClick={() => props.onSave(completed)} disabled={saved}>{saved ? 'Saved' : 'Save to library'}</button>
                </>
              )}
            </div>
            <fieldset className="answer-more__settings" disabled={Boolean(streaming)}>
              <legend>Response settings</legend>
              <label className="field">
                Answer mode
                <select className="select select--sm" value={props.answerMode} onChange={(event) => props.onAnswerMode(event.target.value as AnswerMode)}>
                  {ANSWER_MODES.map((mode) => <option key={mode} value={mode}>{ANSWER_MODE_LABELS[mode]}</option>)}
                </select>
              </label>
              <label className="field">
                Response length
                <select className="select select--sm" value={props.responseLength} onChange={(event) => props.onResponseLength(event.target.value as ResponseLength)}>
                  {RESPONSE_LENGTHS.map((length) => <option key={length} value={length}>{RESPONSE_LENGTH_LABELS[length]}</option>)}
                </select>
              </label>
              <label className="field">
                Answer format
                <select className="select select--sm" value={props.format} onChange={(event) => props.onFormat(event.target.value as AnswerFormat)}>
                  {ANSWER_FORMATS.map((format) => <option key={format} value={format}>{ANSWER_FORMAT_LABELS[format]}</option>)}
                </select>
              </label>
              <label className="field">
                Speaking duration
                <select className="select select--sm" value={props.speakingTargetSec} onChange={(event) => props.onSpeakingTarget(Number(event.target.value))}>
                  {SPEAKING_TARGETS.map((seconds) => <option key={seconds} value={seconds}>{seconds ? `${seconds} sec` : 'No limit'}</option>)}
                </select>
              </label>
              {canRevise && (
                <label className="field">
                  Refine this answer
                  <select className="select select--sm" value="" onChange={(event) => {
                    const action = REFINE.find(([value]) => value === event.target.value)?.[0];
                    if (action) props.onAction(completed, action);
                  }}>
                    <option value="">Choose a refinement</option>
                    {REFINE.map(([action, label]) => <option key={action} value={action}>{label}</option>)}
                  </select>
                </label>
              )}
            </fieldset>
            {completed && <AnswerDetails answer={completed} onFollowUp={props.onFollowUp} />}
          </div>
        </details>
      </footer>
    </section>
  );
});

function AnswerDetails({ answer, onFollowUp }: { answer: SuggestionItem; onFollowUp: (question: string) => void }) {
  const speakingTime = estimateSpeakingSeconds(answer.content);
  return (
    <>
      <ul className="chips" aria-label="Answer details">
        {answer.category && <li className="chip">{answer.category}</li>}
        {answer.modelUsed && <li className="chip">{answer.modelUsed}</li>}
        {answer.mathVerified && <li className="chip">Calculation verified</li>}
        {answer.responseLength && <li className="chip">{RESPONSE_LENGTH_LABELS[answer.responseLength]}</li>}
        {answer.answerFormat && <li className="chip">{ANSWER_FORMAT_LABELS[answer.answerFormat]}</li>}
        {speakingTime > 0 && <li className="chip">{formatSpeakingTime(speakingTime)} to say</li>}
        {answer.hasVisualContext && <li className="chip">Used screen context</li>}
      </ul>
      {Boolean(answer.followUpSuggestions?.length) && (
        <div className="followups">
          <h3 className="followups__title">Follow up</h3>
          {answer.followUpSuggestions?.map((question) => (
            <button key={question} type="button" className="followup" onClick={() => onFollowUp(question)}>
              <Icon name="chevronRight" size={13} />{question}
            </button>
          ))}
        </div>
      )}
    </>
  );
}
