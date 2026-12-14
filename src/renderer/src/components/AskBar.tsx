import { forwardRef, memo, useEffect, useRef, useState } from 'react';
import { Icon } from './Icon';
import { applyVirtualKeyEvent, clampPos, orderedRange, type VirtualSelection } from './virtualInput';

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
    const { value, onChange, isGenerating, isTypingActive = false, onTypingStateChange } = props;
    const [selection, setSelection] = useState<VirtualSelection>({ anchor: value.length, focus: value.length });
    const caretRef = useRef<HTMLSpanElement | null>(null);
    const internalValueChangeRef = useRef(false);

    const valueRef = useRef(value);
    valueRef.current = value;
    const selectionRef = useRef(selection);
    selectionRef.current = selection;
    const callbacksRef = useRef({
      onChange,
      onAsk: props.onAsk,
      onQuickCapture: props.onQuickCapture,
      onTypingStateChange,
    });
    callbacksRef.current = {
      onChange,
      onAsk: props.onAsk,
      onQuickCapture: props.onQuickCapture,
      onTypingStateChange,
    };

    useEffect(() => {
      if (internalValueChangeRef.current) {
        internalValueChangeRef.current = false;
        return;
      }
      setSelection({ anchor: value.length, focus: value.length });
    }, [value]);

    useEffect(() => {
      if (isTypingActive) {
        caretRef.current?.scrollIntoView({ block: 'nearest' });
      }
    }, [selection, value, isTypingActive]);

    const setRoutingEnabled = (enabled: boolean): void => {
      callbacksRef.current.onTypingStateChange?.(enabled);
      void window.api?.inputRouter.setEnabled(enabled);
    };

    const submit = (): void => {
      const q = valueRef.current.trim();
      if (!q) return;
      callbacksRef.current.onAsk(q);
      internalValueChangeRef.current = true;
      callbacksRef.current.onChange('');
      setSelection({ anchor: 0, focus: 0 });
      setRoutingEnabled(false);
    };

    useEffect(() => {
      const api = window.api?.inputRouter;
      if (!api) return;

      const offState = api.onStateChanged(({ enabled }) => {
        callbacksRef.current.onTypingStateChange?.(enabled);
        if (enabled) {
          const len = valueRef.current.length;
          setSelection((prev) => ({
            anchor: clampPos(prev.anchor, len),
            focus: clampPos(prev.focus, len),
          }));
        }
      });

      const offKey = api.onKeyEvent((ev) => {
        const currentValue = valueRef.current;
        const res = applyVirtualKeyEvent(currentValue, selectionRef.current, ev);

        if (res.action === 'escape') {
          setRoutingEnabled(false);
          return;
        }
        if (res.action === 'copy' && res.copiedText !== undefined) {
          void api.copyText(res.copiedText);
        }
        if (res.action === 'quickCapture') {
          const noteText = currentValue.trim();
          if (noteText) {
            callbacksRef.current.onQuickCapture(noteText);
            internalValueChangeRef.current = true;
            callbacksRef.current.onChange('');
            setSelection({ anchor: 0, focus: 0 });
          }
          return;
        }
        if (res.action === 'submit') {
          const q = currentValue.trim();
          if (q) {
            callbacksRef.current.onAsk(q);
            internalValueChangeRef.current = true;
            callbacksRef.current.onChange('');
            setSelection({ anchor: 0, focus: 0 });
            setRoutingEnabled(false);
          }
          return;
        }

        if (res.value !== currentValue) {
          internalValueChangeRef.current = true;
          callbacksRef.current.onChange(res.value);
        }
        setSelection(res.selection);
      });

      return () => {
        offState();
        offKey();
      };
    }, []);

    const activateInput = (): void => {
      if (!isTypingActive) {
        const len = valueRef.current.length;
        setSelection({ anchor: len, focus: len });
      }
      setRoutingEnabled(true);
    };

    const [lo, hi] = orderedRange(selection, value.length);
    const focusPos = clampPos(selection.focus, value.length);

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
        <div className={`ask__row${isTypingActive ? ' ask__row--active' : ''}`}>
          <div
            role="textbox"
            aria-multiline="true"
            aria-label="Question for GigaAgent"
            aria-keyshortcuts="Control+Shift+K"
            className="ask__input ask__virtual"
            onMouseDown={(e) => {
              e.preventDefault();
              activateInput();
            }}
          >
            {value.length === 0 ? (
              <>
                {isTypingActive && <span ref={caretRef} className="ask__caret" aria-hidden="true" />}
                <span className="ask__placeholder">
                  {isTypingActive ? 'Type question (Enter sends, Shift+Enter newline, Esc exits)…' : 'Click input to type…'}
                </span>
              </>
            ) : lo < hi ? (
              <>
                {value.slice(0, lo)}
                {isTypingActive && focusPos === lo && <span ref={caretRef} className="ask__caret" aria-hidden="true" />}
                <mark className="ask__sel">{value.slice(lo, hi)}</mark>
                {isTypingActive && focusPos === hi && <span ref={caretRef} className="ask__caret" aria-hidden="true" />}
                {value.slice(hi)}
                {value.endsWith('\n') ? '\u200b' : ''}
              </>
            ) : (
              <>
                {value.slice(0, focusPos)}
                {isTypingActive && <span ref={caretRef} className="ask__caret" aria-hidden="true" />}
                {value.slice(focusPos)}
                {value.endsWith('\n') ? '\u200b' : ''}
              </>
            )}
          </div>
          <button
            type="button"
            className={`btn btn--icon${isTypingActive ? ' btn--primary' : ''}`}
            onClick={() => setRoutingEnabled(!isTypingActive)}
            aria-pressed={isTypingActive}
            aria-label={isTypingActive ? 'Disable keyboard capture' : 'Enable keyboard capture'}
            title={isTypingActive ? 'Keyboard capture active (Esc or click outside to stop)' : 'Click or press Ctrl+Shift+K to type with 0 focus loss'}
          >
            <Icon name="keyboard" size={15} />
          </button>
          {isGenerating ? (
            <button type="button" className="btn btn--icon" onClick={props.onCancel} aria-label="Stop generating" title="Stop (Esc)">
              <Icon name="stop" size={15} filled />
            </button>
          ) : (
            <button type="button" className="btn btn--icon btn--primary" onClick={submit} disabled={!value.trim()} aria-label="Send question" title="Send (Enter)">
              <Icon name="send" size={16} />
            </button>
          )}
        </div>
        <p className="ask__hint" aria-hidden="true">
          {isTypingActive
            ? 'Keyboard capture active · Enter sends · Esc or click outside stops'
            : 'Click input to type · 0 focus loss · Ctrl+Shift+K toggles · Ctrl+S saves note'}
        </p>
      </section>
    );
  }),
);
