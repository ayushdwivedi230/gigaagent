import { forwardRef, memo } from 'react';
import { Icon } from './Icon';

export { applyVirtualKeyEvent, orderedRange, type VirtualKeyResult, type VirtualSelection } from './virtualInput';

interface AskBarProps {
  value: string;
  onChange: (value: string) => void;
  onAsk: (question: string) => void;
  onCancel: () => void;
  onGenerateAnswer?: () => void;
  onCaptureScreen?: () => void;
  onClearContext?: () => void;
  isGenerating: boolean;
  capturingScreen?: boolean;
  canGenerateAnswer?: boolean;
  autoAnswer: boolean;
  onToggleAutoAnswer: (value: boolean) => void;
  screenAttached: boolean;
  onRemoveScreen: () => void;
  transcriptLines: number;
  profileName: string | null;
  onQuickCapture: (text: string) => void;
  isTypingActive?: boolean;
  onTypingStateChange?: (active: boolean) => void;
}

/** Non-activating virtual question input driven by the main-process WH_KEYBOARD_LL router. */
export const AskBar = memo(
  forwardRef<HTMLElement, AskBarProps>(function AskBar(props, ref) {
    const { value, onChange, isGenerating } = props;
    const submit = (): void => {
      if (!isGenerating && value.trim()) props.onAsk(value.trim());
    };

    return (
      <section ref={ref} className="ask" aria-label="Ask GigaAgent">
        <div className="ask__meta">
          <ul className="chips ask__context" aria-label="Context that will be sent with your question">
            {props.screenAttached && (
              <li className="chip chip--accent">
                <Icon name="screen" size={12} />
                Screenshot
                <button type="button" className="chip__x" onClick={props.onRemoveScreen} aria-label="Remove screenshot context">
                  <Icon name="close" size={11} />
                </button>
              </li>
            )}
            {props.transcriptLines > 0 && (
              <li className="chip" title="The most recent transcript lines are sent as context">
                <Icon name="transcript" size={12} />
                Last {props.transcriptLines} line{props.transcriptLines === 1 ? '' : 's'}
              </li>
            )}
            {props.profileName && (
              <li className="chip chip--truncate" title={`Active preparation profile: ${props.profileName}`}>
                <Icon name="user" size={12} />
                <span>{props.profileName}</span>
              </li>
            )}
          </ul>
          <div className="ask__quicktools">
            {props.onCaptureScreen && (
              <button
                type="button"
                className="btn btn--xs"
                onClick={props.onCaptureScreen}
                disabled={props.capturingScreen}
                title="Capture screen (Ctrl+Shift+J)"
              >
                <Icon name="screen" size={12} />
                Capture
              </button>
            )}
            {props.onGenerateAnswer && (
              <button
                type="button"
                className="btn btn--xs"
                onClick={props.onGenerateAnswer}
                disabled={isGenerating || (!props.canGenerateAnswer && !value.trim())}
                title="Generate answer immediately from recognized question or input"
              >
                <Icon name="sparkles" size={12} />
                Generate Answer
              </button>
            )}
            {props.onClearContext && (
              <button
                type="button"
                className="btn btn--xs btn--ghost"
                onClick={props.onClearContext}
                title="Clear conversation context and screenshot"
              >
                Clear Context
              </button>
            )}
            <label className="switch" title="Draft answers automatically when a question is heard during a session">
              <input type="checkbox" role="switch" checked={props.autoAnswer} onChange={(e) => props.onToggleAutoAnswer(e.target.checked)} />
              <span className="switch__track" aria-hidden="true" />
              <span className="switch__label">Auto-answer</span>
            </label>
          </div>
        </div>
        <div className="ask__row">
          <textarea id="workspace-question" className="ask__input" aria-label="Question for GigaAgent"
            value={value} rows={2} maxLength={4000} placeholder="Edit or enter a question"
            onChange={(e) => onChange(e.target.value)}
            onFocus={() => props.onTypingStateChange?.(true)}
            onBlur={() => props.onTypingStateChange?.(false)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                if (value.trim()) submit();
                else if (!isGenerating && props.canGenerateAnswer) props.onGenerateAnswer?.();
              }
            }}
          />
          {isGenerating ? (
            <button type="button" className="btn btn--icon" onClick={props.onCancel} aria-label="Stop generating"><Icon name="stop" size={15} filled /></button>
          ) : (
            <button type="button" className="btn btn--icon btn--primary" onClick={submit} disabled={!value.trim()} aria-label="Send question"><Icon name="send" size={16} /></button>
          )}
        </div>
        <p className="ask__hint">Enter generates a response · Shift+Enter inserts a new line</p>
      </section>
    );
  }),
);
