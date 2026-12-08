import { useCallback, useEffect, useRef, useState } from 'react';
import { classifyQuickActionKey } from '@shared/quickAction';
import type { EditableTargetLike } from '@shared/quickAction';
import type { QuickActionCommand, QuickActionOverlayState } from '@shared/types';
import { BrandMark, Icon } from './Icon';

const winApi = (window as { api?: typeof window.api }).api ?? null;

const DEFAULT_STATE: QuickActionOverlayState = {
  open: true,
  isGenerating: false,
  isCapturingScreen: false,
  voiceStatus: 'idle',
  voiceSource: null,
  voicePaused: false,
  pendingScreenshot: null,
  hasConfirmedScreenshot: false,
  hasTranscriptContext: false,
  hasGeminiKey: false,
  allowCloudAi: true,
  allowCloudScreenshots: true,
  feedback: null,
};

export function QuickActionOverlay() {
  const [state, setState] = useState<QuickActionOverlayState>(DEFAULT_STATE);
  const [localFeedback, setLocalFeedback] = useState<{ kind: 'info' | 'success' | 'error'; text: string } | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const firstActionRef = useRef<HTMLButtonElement>(null);
  const confirmBtnRef = useRef<HTMLButtonElement>(null);
  const lastActionAtRef = useRef<Record<string, number>>({});

  // Match user appearance theme/accent/text scale.
  useEffect(() => {
    if (!winApi) return;
    let active = true;
    void Promise.all([winApi.settings.get(), winApi.quickAction.getState()]).then(([settingsRes, qaRes]) => {
      if (!active) return;
      if (settingsRes.ok) {
        const { appearance } = settingsRes.value.preferences;
        const root = document.documentElement;
        root.dataset.theme = appearance.theme === 'system' ? 'dark' : appearance.theme;
        root.dataset.accent = appearance.accent;
        root.dataset.motion = appearance.reducedMotion;
        root.style.setProperty('--text-scale', String(appearance.textScale));
      }
      if (qaRes.ok) setState(qaRes.value);
    });

    const unsub = winApi.onEvent((event) => {
      if (event.type === 'quick-action-overlay') {
        setState(event.state);
        if (event.state.feedback) setLocalFeedback(null);
      } else if (event.type === 'quick-action-opened') {
        setLocalFeedback(null);
        requestAnimationFrame(() => {
          (confirmBtnRef.current ?? firstActionRef.current ?? cardRef.current)?.focus();
        });
      } else if (event.type === 'status') {
        setState((prev) => ({
          ...prev,
          voiceStatus: event.snapshot.status,
          voiceSource: event.snapshot.activeSession?.source ?? null,
          voicePaused: Boolean(event.snapshot.paused),
        }));
      } else if (event.type === 'error') {
        setLocalFeedback({ kind: 'error', text: event.error.message });
      }
    });

    return () => {
      active = false;
      unsub();
    };
  }, []);

  // Keep transparent BrowserWindow height tightly fitted to the visible card.
  useEffect(() => {
    const el = cardRef.current;
    if (!el || !winApi?.quickAction?.setHeight || typeof ResizeObserver === 'undefined') return;
    const syncHeight = (): void => {
      const h = Math.ceil(el.getBoundingClientRect().height) + 16;
      if (h > 100) void winApi.quickAction.setHeight(h);
    };
    syncHeight();
    const ro = new ResizeObserver(syncHeight);
    ro.observe(el);
    return () => ro.disconnect();
  }, [state.pendingScreenshot, state.feedback, localFeedback]);

  useEffect(() => {
    if (state.pendingScreenshot) {
      requestAnimationFrame(() => confirmBtnRef.current?.focus());
    } else if (state.open) {
      requestAnimationFrame(() => firstActionRef.current?.focus());
    }
  }, [state.pendingScreenshot, state.open]);

  const invokeCommand = useCallback(
    async (command: QuickActionCommand): Promise<void> => {
      const now = Date.now();
      const prev = lastActionAtRef.current[command] ?? 0;
      if (command !== 'cancel' && now - prev < 350) return;
      lastActionAtRef.current[command] = now;

      if (!winApi?.quickAction) {
        setLocalFeedback({ kind: 'info', text: 'Desktop bridge unavailable in browser preview.' });
        return;
      }
      const res = await winApi.quickAction.trigger(command);
      if (!res.ok) {
        setLocalFeedback({ kind: 'error', text: res.error.message });
      }
    },
    [],
  );

  const hideOverlay = useCallback((): void => {
    setLocalFeedback(null);
    void winApi?.quickAction?.hide();
  }, []);

  const closeAndCancel = useCallback((): void => {
    if (state.isGenerating) {
      void invokeCommand('cancel');
    } else if (state.pendingScreenshot) {
      void invokeCommand('discard-screen');
    }
    hideOverlay();
  }, [hideOverlay, invokeCommand, state.isGenerating, state.pendingScreenshot]);

  const handleIntent = useCallback(
    (intent: NonNullable<ReturnType<typeof classifyQuickActionKey>>): void => {
      switch (intent) {
        case 'ask-ai':
          void invokeCommand('ask-ai');
          break;
        case 'capture-screen':
          void invokeCommand('capture-screen');
          break;
        case 'toggle-voice':
          void invokeCommand('toggle-voice');
          break;
        case 'confirm-screen':
          void invokeCommand('confirm-screen');
          break;
        case 'hide':
          hideOverlay();
          break;
        case 'close-and-cancel':
          closeAndCancel();
          break;
      }
    },
    [closeAndCancel, hideOverlay, invokeCommand],
  );

  // Scoped single-key listener: ONLY active while the Quick Action overlay is open & focused.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const items = [...(cardRef.current?.querySelectorAll<HTMLButtonElement>('.qa-item:not(:disabled)') ?? [])];
        if (items.length === 0) return;
        e.preventDefault();
        const idx = items.indexOf(document.activeElement as HTMLButtonElement);
        const delta = e.key === 'ArrowDown' ? 1 : -1;
        const next = items[(idx + delta + items.length) % items.length];
        next?.focus();
        return;
      }

      const intent = classifyQuickActionKey(
        {
          key: e.key,
          repeat: e.repeat,
          ctrlKey: e.ctrlKey,
          metaKey: e.metaKey,
          altKey: e.altKey,
          target: e.target as EditableTargetLike | null,
        },
        {
          overlayOpen: state.open,
          hasPendingScreenshot: Boolean(state.pendingScreenshot),
        },
      );
      if (!intent) return;
      e.preventDefault();
      e.stopPropagation();
      handleIntent(intent);
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleIntent, state.open, state.pendingScreenshot]);

  const voiceRunning = state.voiceStatus === 'active';
  const voiceBusy = state.voiceStatus === 'starting' || state.voiceStatus === 'stopping';
  const activeFeedback = localFeedback ?? state.feedback;

  const askHint = state.isGenerating
    ? 'Generating response in Answer Panel…'
    : state.hasTranscriptContext && state.hasConfirmedScreenshot
      ? 'Using recent transcript + screen context'
      : state.hasTranscriptContext
        ? 'Using recent conversation context'
        : state.hasConfirmedScreenshot
          ? 'Using confirmed screen context'
          : 'Needs voice or screen context';

  const voiceBadge = voiceBusy
    ? state.voiceStatus === 'starting'
      ? 'Starting…'
      : 'Stopping…'
    : voiceRunning
      ? state.voicePaused
        ? 'Paused'
        : 'Live'
      : 'Off';

  return (
    <div className="qa-shell">
      <div
        ref={cardRef}
        className="qa-card"
        role="dialog"
        aria-label="GigaAgent Quick Action"
        tabIndex={-1}
      >
        <header className="qa-head">
          <div className="qa-brand">
            <BrandMark size={18} />
            <span className="qa-title">GIGAAGENT — QUICK ACTION</span>
          </div>
          <div className="qa-head__right">
            {voiceRunning && (
              <span className="qa-pill qa-pill--live" title="Voice capture is active">
                <span className="rec__dot" aria-hidden="true" />
                Live
              </span>
            )}
            <button
              type="button"
              className="icon-btn icon-btn--sm"
              onClick={hideOverlay}
              aria-label="Hide Quick Action overlay"
              title="Hide (H)"
            >
              <Icon name="close" size={14} />
            </button>
          </div>
        </header>

        {state.pendingScreenshot ? (
          <div className="qa-preview">
            <div className="qa-preview__meta">
              <span className="qa-preview__label">Review screenshot before sending</span>
              <span className="muted">
                {state.pendingScreenshot.sourceName} · {state.pendingScreenshot.width}×{state.pendingScreenshot.height}
              </span>
            </div>
            <img
              className="qa-preview__img"
              src={state.pendingScreenshot.dataUrl}
              alt={`Captured preview of ${state.pendingScreenshot.sourceName}`}
            />
            {(!state.allowCloudAi || !state.allowCloudScreenshots) && (
              <p className="callout callout--warn" role="note">
                <Icon name="shield" size={14} />
                Sending screenshots to Gemini is disabled in Settings → Privacy.
              </p>
            )}
            <div className="qa-preview__actions">
              <button
                ref={confirmBtnRef}
                type="button"
                className="btn btn--primary qa-item"
                disabled={!state.allowCloudAi || !state.allowCloudScreenshots}
                onClick={() => void invokeCommand('confirm-screen')}
              >
                <Icon name="check" size={14} />
                Confirm &amp; Analyze
                <kbd className="qa-kbd qa-kbd--on-accent">Enter</kbd>
              </button>
              <button
                type="button"
                className="btn qa-item"
                onClick={() => void invokeCommand('discard-screen')}
              >
                <Icon name="trash" size={14} />
                Discard
                <kbd className="qa-kbd">Esc</kbd>
              </button>
            </div>
          </div>
        ) : (
          <div className="qa-list" role="menu" aria-label="Quick actions">
            <button
              ref={firstActionRef}
              type="button"
              role="menuitem"
              className="qa-item qa-action"
              disabled={state.isGenerating}
              onClick={() => void invokeCommand('ask-ai')}
            >
              <kbd className="qa-key">P</kbd>
              <span className="qa-action__body">
                <span className="qa-action__label">Ask AI</span>
                <span className="qa-action__hint">{askHint}</span>
              </span>
              {state.isGenerating ? (
                <span className="spinner" aria-hidden="true" />
              ) : (
                <Icon name="sparkles" size={15} />
              )}
            </button>

            <button
              type="button"
              role="menuitem"
              className="qa-item qa-action"
              disabled={state.isCapturingScreen}
              onClick={() => void invokeCommand('capture-screen')}
            >
              <kbd className="qa-key">C</kbd>
              <span className="qa-action__body">
                <span className="qa-action__label">Capture Screen</span>
                <span className="qa-action__hint">
                  {state.isCapturingScreen
                    ? 'Capturing selected screen…'
                    : state.hasConfirmedScreenshot
                      ? 'Screen context attached · Recapture'
                      : 'Preview before sending to Gemini'}
                </span>
              </span>
              {state.isCapturingScreen ? (
                <span className="spinner" aria-hidden="true" />
              ) : (
                <Icon name="screen" size={15} />
              )}
            </button>

            <button
              type="button"
              role="menuitem"
              className="qa-item qa-action"
              disabled={voiceBusy}
              onClick={() => void invokeCommand('toggle-voice')}
            >
              <kbd className="qa-key">V</kbd>
              <span className="qa-action__body">
                <span className="qa-action__label">Voice On/Off</span>
                <span className="qa-action__hint">
                  {voiceRunning ? 'Stop microphone capture' : 'Start microphone capture'}
                </span>
              </span>
              <span className={`qa-pill ${voiceRunning ? 'qa-pill--live' : ''}`}>{voiceBadge}</span>
            </button>

            <div className="qa-footer-actions">
              <button
                type="button"
                role="menuitem"
                className="qa-item qa-action qa-action--compact"
                onClick={hideOverlay}
              >
                <kbd className="qa-key">H</kbd>
                <span className="qa-action__label">Hide</span>
              </button>

              <button
                type="button"
                role="menuitem"
                className="qa-item qa-action qa-action--compact"
                onClick={closeAndCancel}
              >
                <kbd className="qa-key qa-key--wide">Esc</kbd>
                <span className="qa-action__label">{state.isGenerating ? 'Cancel & Close' : 'Close'}</span>
              </button>
            </div>
          </div>
        )}

        {activeFeedback && (
          <div
            className={`qa-feedback qa-feedback--${activeFeedback.kind}`}
            role={activeFeedback.kind === 'error' ? 'alert' : 'status'}
          >
            <Icon
              name={activeFeedback.kind === 'error' ? 'alert' : activeFeedback.kind === 'success' ? 'check' : 'info'}
              size={13}
            />
            <span>{activeFeedback.text}</span>
          </div>
        )}
      </div>
    </div>
  );
}
