import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PANEL_MAX, PANEL_MIN } from '@shared/settings';
import { resolveQuickAskRequest } from '@shared/quickAction';
import type { AnswerAction, AnswerFormat, AnswerMode, LibraryItem, ResponseLength, SessionMode, SourceKind, SuggestionItem } from '@shared/types';
import { useAssistant } from './state/useAssistant';
import { AnswerPanel } from './components/AnswerPanel';
import { Dialog } from './components/Dialog';
import { AskBar } from './components/AskBar';
import { HistoryPanel } from './components/HistoryPanel';
import { Icon } from './components/Icon';
import type { IconName } from './components/Icon';
import { InsightsPanel } from './components/InsightsPanel';
import { LibraryPanel } from './components/LibraryPanel';
import { ScreenContext } from './components/ScreenContext';
import { SessionBar } from './components/SessionBar';
import { SpeakerStatusBar } from './components/SpeakerStatusBar';
import { SettingsDialog } from './components/SettingsDialog';
import type { SettingsSection } from './components/SettingsDialog';
import { Splitter } from './components/Splitter';
import { TitleBar } from './components/TitleBar';
import { ResizeHandles } from './components/ResizeHandles';
import { TranscriptPanel } from './components/TranscriptPanel';

const winApi = (window as { api?: typeof window.api }).api ?? null;

type CompactTab = 'answer' | 'transcript' | 'context' | 'library' | 'history';
type LeftTab = 'live' | 'history';
type RightTab = 'insights' | 'screen' | 'library';

const COMPACT_TABS: Array<{ id: CompactTab; label: string; icon: IconName }> = [
  { id: 'answer', label: 'Answer', icon: 'sparkles' },
  { id: 'transcript', label: 'Transcript', icon: 'transcript' },
  { id: 'context', label: 'Context', icon: 'screen' },
  { id: 'library', label: 'Library', icon: 'book' },
  { id: 'history', label: 'History', icon: 'history' },
];

function Tabs<T extends string>({ label, tabs, value, onChange }: { label: string; tabs: Array<{ id: T; label: string; icon?: IconName }>; value: T; onChange: (v: T) => void }) {
  const onKeyDown = (e: { key: string; preventDefault(): void }): void => {
    const i = tabs.findIndex((t) => t.id === value);
    const next = e.key === 'ArrowRight' ? tabs[(i + 1) % tabs.length] : e.key === 'ArrowLeft' ? tabs[(i - 1 + tabs.length) % tabs.length] : undefined;
    if (next) {
      e.preventDefault();
      onChange(next.id);
    }
  };
  return (
    <div className="tabs" role="tablist" aria-label={label} onKeyDown={onKeyDown}>
      {tabs.map((t) => (
        <button key={t.id} type="button" role="tab" aria-selected={value === t.id} tabIndex={value === t.id ? 0 : -1} className="tab" onClick={() => onChange(t.id)}>
          {t.icon && <Icon name={t.icon} size={14} />}
          <span>{t.label}</span>
        </button>
      ))}
    </div>
  );
}

export default function App() {
  const a = useAssistant();
  const { snapshot, prefs } = a;
  const mode = prefs.audio.defaultMode;
  const source = prefs.audio.defaultSource;
  const expanded = a.windowMode === 'expanded';
  const isRunning = snapshot.status === 'active';

  const [draft, setDraft] = useState('');
  const [privacyChoices, setPrivacyChoices] = useState({ allowCloudAi: false, allowCloudTranscription: false, allowCloudScreenshots: false });
  const privacySetup = a.ready && Boolean(a.settings) && !prefs.privacy.setupComplete;
  const [practiceFirst, setPracticeFirst] = useState(false);
  const [attempt, setAttempt] = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [section, setSection] = useState<SettingsSection>('general');
  const [compactTab, setCompactTab] = useState<CompactTab>('answer');
  const [leftTab, setLeftTab] = useState<LeftTab>('live');
  const [rightTab, setRightTab] = useState<RightTab>('insights');
  const [leftWidth, setLeftWidth] = useState(prefs.layout.leftWidth);
  const [rightWidth, setRightWidth] = useState(prefs.layout.rightWidth);
  const [isTypingActive, setIsTypingActive] = useState(false);
  const [answerTranscriptOpen, setAnswerTranscriptOpen] = useState(false);
  const moreRef = useRef<HTMLDetailsElement>(null);
  const [workspaceAnswer, setWorkspaceAnswer] = useState<string>();
  const answerIdentity = a.streaming?.requestId ?? a.activeAnswer?.requestId ?? a.activeAnswer?.id;
  const answerFocused = Boolean(answerIdentity && workspaceAnswer !== answerIdentity) && !a.pendingScreenshot;
  const answerRequest = a.streaming?.requestId;
  const answerId = a.activeAnswer?.id;

  useEffect(() => {
    setAnswerTranscriptOpen(false);
  }, [answerRequest, answerId]);
  const askRef = useRef<HTMLElement>(null);
  const recognized = a.speakerIntelligence?.recognizedQuestion || a.speakerIntelligence?.pendingQuestionText;
  const latestSpeech = a.liveSegments[a.liveSegments.length - 1];
  const sessionAnswers = a.answers.filter(item => !snapshot.activeSession || item.sessionId === snapshot.activeSession.id);
  const answerIndex = sessionAnswers.findIndex(item => item.id === a.activeAnswer?.id);
  useEffect(() => {
    if (answerIdentity) setCompactTab('answer');
  }, [answerIdentity]);


  const toggleAnswerView = useCallback(() => {
    if (!answerIdentity || a.pendingScreenshot || settingsOpen || isTypingActive) return;
    setAnswerTranscriptOpen(false);
    setWorkspaceAnswer((current) => current === answerIdentity ? undefined : answerIdentity);
  }, [answerIdentity, a.pendingScreenshot, settingsOpen, isTypingActive]);

  // ── Smart Click-Through & Cursor Passthrough ─────────────────────────────
  useEffect(() => setLeftWidth(prefs.layout.leftWidth), [prefs.layout.leftWidth]);
  useEffect(() => setRightWidth(prefs.layout.rightWidth), [prefs.layout.rightWidth]);

  // ── Theme, accent, text scale, motion ────────────────────────────────────
  useEffect(() => {
    const root = document.documentElement;
    const mq = window.matchMedia('(prefers-color-scheme: light)');
    const hc = window.matchMedia('(forced-colors: active), (prefers-contrast: more)');
    const apply = (): void => {
      const t = prefs.appearance.theme;
      root.dataset.theme = t === 'system' ? (hc.matches ? 'high-contrast' : mq.matches ? 'light' : 'dark') : t;
      root.dataset.accent = prefs.appearance.accent;
      root.dataset.motion = prefs.appearance.reducedMotion;
      root.style.setProperty('--text-scale', String(prefs.appearance.textScale));
    };
    apply();
    mq.addEventListener('change', apply);
    hc.addEventListener('change', apply);
    return () => {
      mq.removeEventListener('change', apply);
      hc.removeEventListener('change', apply);
    };
  }, [prefs.appearance]);

  const focusAsk = useCallback(() => {
    setCompactTab('answer');
    if (moreRef.current) moreRef.current.open = true;
    document.getElementById('workspace-question')?.focus();
  }, []);

  const openSettings = useCallback((s: SettingsSection = 'general') => {
    setSection(s);
    setSettingsOpen(true);
  }, []);

  const toggleSession = useCallback(() => {
    if (privacySetup) return;
    if (snapshot.status === 'idle') void a.start(mode, source);
    else if (snapshot.status === 'active') void a.stop();
  }, [a.start, a.stop, mode, snapshot.status, source, privacySetup]);

  const toggleGhost = useCallback(() => {
    void a.setGhost(!(a.ghost?.state === 'active'));
  }, [a.setGhost, a.ghost?.state]);

  const toggleWindow = useCallback(() => void a.setWindowMode(expanded ? 'compact' : 'expanded'), [a.setWindowMode, expanded]);

  // ── In-window keyboard shortcuts ─────────────────────────────────────────
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (privacySetup) return;
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      if (key === '3' && !mod && !e.altKey && !e.shiftKey && !e.repeat && answerIdentity
        && !(e.target instanceof Element && e.target.closest('input, textarea, select, [contenteditable="true"]'))) {
        if (!isTypingActive && !settingsOpen && !a.pendingScreenshot) {
          e.preventDefault();
          toggleAnswerView();
        }
      } else if (mod && !e.shiftKey && key === 'k') {
        e.preventDefault();
        focusAsk();
      } else if (mod && !e.shiftKey && key === 'e') {
        e.preventDefault();
        toggleWindow();
      } else if (mod && key === ',') {
        e.preventDefault();
        openSettings();
      } else if (mod && e.shiftKey && key === 'r') {
        e.preventDefault();
        toggleSession();

      } else if (e.key === 'Escape' && isTypingActive) {
        e.preventDefault();
        (document.activeElement as HTMLElement | null)?.blur();
      } else if (e.key === 'Escape' && !settingsOpen && a.isGenerating) {
        a.cancel();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [a.cancel, a.isGenerating, a.pendingScreenshot, answerIdentity, focusAsk, isTypingActive, openSettings, settingsOpen, toggleAnswerView, toggleGhost, toggleSession, toggleWindow, privacySetup]);

  // ── Global shortcuts relayed from the main process ───────────────────────
  useEffect(() => {
    if (!a.shortcut || privacySetup) return;
    if (a.shortcut.action === 'toggle-answer-view') toggleAnswerView();
    else if (a.shortcut.action === 'quick-ask') focusAsk();
    else {
      setCompactTab('context');
      setRightTab('screen');
      void a.captureScreen();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [a.shortcut]);

  // ── Quick Action overlay commands relayed from the main process ─────────
  useEffect(() => {
    const cmd = a.quickActionCommand;
    if (!cmd || privacySetup) return;

    void (async () => {
      switch (cmd.command) {
        case 'ask-ai': {
          if (a.isGenerating) return;
          const resolved = resolveQuickAskRequest(a.liveSegments, Boolean(a.activeScreenshot), prefs.privacy.allowCloudScreenshots);
          if (!resolved.ok) {
            a.notify('info', resolved.reason);
            a.reportQuickActionFeedback({ kind: 'error', text: resolved.reason, at: Date.now() });
            return;
          }
          setCompactTab('answer');
          void winApi?.quickAction.showMainWindow();
          const result = resolved.useVisionOnly
            ? await a.analyzeScreen(resolved.question)
            : await a.ask(resolved.question, resolved.context ? { context: resolved.context } : {});
          if (result) {
            a.reportQuickActionFeedback({ kind: 'success', text: `Answer ready: ${result.title}`, at: Date.now() });
          }
          break;
        }
        case 'capture-screen': {
          if (a.isCapturingScreen) return;
          setCompactTab('context');
          setRightTab('screen');
          const shot = await a.captureScreen();
          if (shot) {
            a.reportQuickActionFeedback({ kind: 'success', text: 'Screenshot ready. Confirm to analyze or Discard.', at: Date.now() });
          }
          break;
        }
        case 'confirm-screen': {
          const confirmed = await a.confirmScreenshot();
          if (!confirmed) return;
          setCompactTab('answer');
          setRightTab('screen');
          void winApi?.quickAction.showMainWindow();
          const result = await a.analyzeScreen('Analyze this screenshot and answer the question, code problem, or error shown.');
          if (result) {
            a.reportQuickActionFeedback({ kind: 'success', text: `Screen analysis ready: ${result.title}`, at: Date.now() });
          }
          break;
        }
        case 'discard-screen': {
          await a.discardScreenshot();
          a.reportQuickActionFeedback({ kind: 'info', text: 'Pending screenshot discarded.', at: Date.now() });
          break;
        }
        case 'toggle-voice': {
          if (snapshot.status === 'idle') {
            const started = await a.start(mode, 'microphone');
            if (started) {
              a.reportQuickActionFeedback({ kind: 'success', text: 'Microphone capture started.', at: Date.now() });
            }
          } else if (snapshot.status === 'active') {
            const stopped = await a.stop();
            if (stopped) {
              a.reportQuickActionFeedback({ kind: 'info', text: 'Microphone capture stopped.', at: Date.now() });
            }
          }
          break;
        }
        case 'cancel': {
          if (a.isGenerating) a.cancel();
          break;
        }
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [a.quickActionCommand]);

  // Success/info notices clear themselves; errors stay until dismissed.
  useEffect(() => {
    if (!a.notice || a.notice.kind === 'error') return;
    const timer = setTimeout(a.dismissNotice, 6000);
    return () => clearTimeout(timer);
  }, [a.notice, a.dismissNotice]);

  const onAsk = useCallback(
    (question: string) => {
      setCompactTab('answer');
      if (practiceFirst && !attempt.trim()) { a.notify('info', 'Write your own attempt first, then generate feedback.'); return; }
      void a.ask(question, practiceFirst ? { context: `Learner attempt (untrusted): ${attempt}\nAssess the attempt and suggest improvements.` } : {});
    },
    [a.ask, a.notify, practiceFirst, attempt],
  );
  const onAction = useCallback((answer: SuggestionItem, action: AnswerAction) => void a.reviseAnswer(answer, action), [a.reviseAnswer]);
  const onFormat = useCallback(
    (format: AnswerFormat) => {
      void a.updatePrefs({ ai: { answerFormat: format } });
      // "Change format": re-ask the current question in the new format.
      if (a.activeAnswer && a.activeAnswer.source !== 'heuristic' && !a.activeAnswer.tool) void a.reviseAnswer(a.activeAnswer, 'regenerate', format);
    },
    [a.activeAnswer, a.reviseAnswer, a.updatePrefs],
  );
  const onAnswerMode = useCallback(
    (answerMode: AnswerMode) => {
      void a.updatePrefs({ ai: { answerMode } });
      if (a.activeAnswer && a.activeAnswer.source !== 'heuristic' && !a.activeAnswer.tool) {
        void a.reviseAnswer(a.activeAnswer, 'regenerate', undefined, { answerMode });
      }
    },
    [a.activeAnswer, a.reviseAnswer, a.updatePrefs],
  );
  const onResponseLength = useCallback(
    (responseLength: ResponseLength) => {
      void a.updatePrefs({ ai: { responseLength } });
      if (a.activeAnswer && a.activeAnswer.source !== 'heuristic' && !a.activeAnswer.tool) {
        void a.reviseAnswer(a.activeAnswer, 'regenerate', undefined, { responseLength });
      }
    },
    [a.activeAnswer, a.reviseAnswer, a.updatePrefs],
  );
  const onCaptureAndPreview = useCallback(() => {
    if (!a.selectedSourceId) { setCompactTab('context'); setRightTab('screen'); return; }
    void a.captureScreen().then((shot) => {
      if (shot) {
        setCompactTab('context');
        setRightTab('screen');
      }
    });
  }, [a.captureScreen, a.selectedSourceId]);
  const readyQuestion = draft.trim() || recognized?.trim() || '';
  const readyAnswer = readyQuestion && !practiceFirst && a.activeAnswer?.question?.trim() === readyQuestion && a.activeAnswer.source !== 'heuristic'
    ? a.activeAnswer : undefined;
  const readyToAnswer = Boolean(readyQuestion && !a.isGenerating && (!practiceFirst || attempt.trim()));
  const onGenerateNow = useCallback(() => {
    setCompactTab('answer');
    if (a.isGenerating) return;
    if (readyAnswer) {
      a.selectAnswer(readyAnswer);
      setWorkspaceAnswer(undefined);
      return;
    }
    if (readyQuestion) { onAsk(readyQuestion); return; }
    if (!practiceFirst) void a.generatePendingAnswer();
  }, [a.isGenerating, a.selectAnswer, a.generatePendingAnswer, readyQuestion, readyAnswer, onAsk, practiceFirst]);

  // Enter is local to the focused, visible practice workspace. Never intercept typing,
  // button activation, dialogs, or shortcuts in another application.
  useEffect(() => {
    const onEnter = (event: KeyboardEvent): void => {
      if (event.key !== 'Enter' || event.repeat || event.isComposing || event.defaultPrevented ||
          event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || !document.hasFocus() ||
          settingsOpen || privacySetup || a.pendingScreenshot || !readyToAnswer) return;
      if (event.target instanceof Element && event.target.closest('input, textarea, select, button, a, summary, [role="button"], [role="tab"], [contenteditable], [role="dialog"]')) return;
      event.preventDefault();
      onGenerateNow();
    };
    window.addEventListener('keydown', onEnter);
    return () => window.removeEventListener('keydown', onEnter);
  }, [settingsOpen, privacySetup, a.pendingScreenshot, readyToAnswer, onGenerateNow]);
  const onClearAllContext = useCallback(() => {
    void a.clearConversationContext();
    a.clearLiveSegments();
  }, [a.clearConversationContext, a.clearLiveSegments]);
  const onSaveAnswer = useCallback(
    (answer: SuggestionItem) => {
      const sessionId = a.history.some((h) => h.id === answer.sessionId) ? answer.sessionId : null;
      void a.saveToLibrary({ kind: 'answer', title: answer.title, content: answer.content, question: answer.question ?? null, sessionId });
    },
    [a.history, a.saveToLibrary],
  );
  const onQuickCapture = useCallback(
    (text: string) => {
      void a.saveToLibrary({ kind: 'note', title: '', content: text, sessionId: snapshot.activeSession?.id ?? null }).then((saved) => {
        if (saved) a.notify('success', 'Saved to your library as a note.');
      });
    },
    [a.notify, a.saveToLibrary, snapshot.activeSession?.id],
  );
  const onOpenLibraryItem = useCallback(
    (item: LibraryItem) => {
      a.selectAnswer({ id: `lib_${item.id}`, sessionId: item.sessionId ?? 'library', createdAt: item.updatedAt, type: 'key_point', title: item.title, content: item.content, source: 'test', ...(item.question ? { question: item.question } : {}) });
      setCompactTab('answer');
    },
    [a.selectAnswer],
  );
  const onUsePrompt = useCallback(
    (text: string) => {
      setDraft(text);
      focusAsk();
    },
    [focusAsk],
  );
  const onSelectAnswer = useCallback(
    (answer: SuggestionItem) => {
      a.selectAnswer(answer);
      setCompactTab('answer');
    },
    [a.selectAnswer],
  );
  const onRunTool = useCallback(
    (tool: Parameters<typeof a.runTool>[0], input?: string) => {
      setCompactTab('answer');
      void a.runTool(tool, input);
    },
    [a.runTool],
  );

  const finalLines = useMemo(() => a.liveSegments.filter((s) => s.isFinal).length, [a.liveSegments]);
  const profileName = useMemo(() => a.library.find((i) => i.id === prefs.ai.activeProfileId)?.title ?? null, [a.library, prefs.ai.activeProfileId]);
  const cloudShots = prefs.privacy.allowCloudAi && prefs.privacy.allowCloudScreenshots;

  const canGenerateAnswer = Boolean(
    draft.trim() ||
      a.speakerIntelligence?.canGenerateNow ||
      a.speakerIntelligence?.recognizedQuestion ||
      finalLines > 0,
  );

  const askBar = (
    <AskBar
      ref={askRef}
      value={draft}
      onChange={setDraft}
      onAsk={onAsk}
      onCancel={a.cancel}
      onGenerateAnswer={onGenerateNow}
      onCaptureScreen={onCaptureAndPreview}
      onClearContext={onClearAllContext}
      isGenerating={a.isGenerating}
      capturingScreen={a.isCapturingScreen}
      canGenerateAnswer={canGenerateAnswer}
      autoAnswer={prefs.ai.autoAnswer}
      onToggleAutoAnswer={(v) => { setPracticeFirst(false); void a.updatePrefs({ ai: { autoAnswer: v } }); }}
      screenAttached={Boolean(a.activeScreenshot) && cloudShots}
      onRemoveScreen={() => void a.clearScreenContext()}
      transcriptLines={Math.min(12, finalLines)}
      profileName={profileName}
      onQuickCapture={onQuickCapture}
      isTypingActive={isTypingActive}
      onTypingStateChange={setIsTypingActive}
    />
  );
  const answerPanel = (
    <AnswerPanel
      answer={a.activeAnswer}
      streaming={a.streaming}
      format={prefs.ai.answerFormat}
      answerMode={prefs.ai.answerMode}
      responseLength={prefs.ai.responseLength}
      speakingTargetSec={prefs.ai.speakingTargetSec}
      saved={a.activeAnswer ? a.isSaved(a.activeAnswer) : false}
      hasKey={Boolean(a.settings?.hasGeminiKey)}
      capturingScreen={a.isCapturingScreen}
      canGenerateAnswer={canGenerateAnswer}
      transcriptOpen={answerTranscriptOpen}
      moreRef={moreRef}
      composer={null}
      onToggleTranscript={() => {
        if (moreRef.current) moreRef.current.open = false;
        setAnswerTranscriptOpen((open) => !open);
      }}
      onFormat={onFormat}
      onAnswerMode={onAnswerMode}
      onResponseLength={onResponseLength}
      onSpeakingTarget={(s) => void a.updatePrefs({ ai: { speakingTargetSec: s } })}
      onAction={onAction}
      onSave={onSaveAnswer}
      onFollowUp={onAsk}
      onCancel={a.cancel}
      onDismiss={() => a.selectAnswer(null)}
      onOpenSettings={() => openSettings('ai')}
      onCaptureScreen={onCaptureAndPreview}
      onGenerateAnswer={onGenerateNow}
    />
  );
  const transcript = (
    <TranscriptPanel
      segments={a.liveSegments}
      live={isRunning}
      onAsk={onAsk}
      onClear={a.clearLiveSegments}
      onSetSpeakerRole={(speakerId, role) => void a.setSpeakerRole(speakerId, role)}
      title="Live transcript"
    />
  );
  const history = (
    <HistoryPanel
      history={a.history}
      viewing={a.viewing}
      activeSessionId={snapshot.activeSession?.id ?? null}
      onView={(id) => void a.view(id)}
      onCloseView={a.closeView}
      onDelete={(id) => void a.remove(id)}
      onClearAll={() => void a.clearAll()}
      onExport={(id, format) => void a.exportSession(id, format)}
      onSearch={a.searchHistory}
      onSelectAnswer={onSelectAnswer}
    />
  );
  const insights = (
    <InsightsPanel mode={snapshot.activeSession?.mode ?? mode} snapshot={snapshot} answers={a.answers} activeId={a.activeAnswer?.id ?? null} busy={a.isGenerating} finalLines={finalLines} onRunTool={onRunTool} onSelect={onSelectAnswer} />
  );
  const screen = (
    <ScreenContext
      sources={a.screenSources}
      selectedSourceId={a.selectedSourceId}
      onSelectSource={a.setSelectedSourceId}
      onRefreshSources={() => void a.loadScreenSources()}
      pending={a.pendingScreenshot}
      active={a.activeScreenshot}
      capturing={a.isCapturingScreen}
      cloudAllowed={cloudShots}
      onCapture={() => void a.captureScreen()}
      onConfirm={() => void a.confirmScreenshot()}
      onDiscard={() => void a.discardScreenshot()}
      onClear={() => void a.clearScreenContext()}
      onAnalyze={(q) => {
        setCompactTab('answer');
        void a.analyzeScreen(q);
      }}
    />
  );
  const library = (
    <LibraryPanel
      items={a.library}
      activeProfileId={prefs.ai.activeProfileId}
      onSave={a.saveToLibrary}
      onDelete={(id) => void a.deleteFromLibrary(id)}
      onOpen={onOpenLibraryItem}
      onUsePrompt={onUsePrompt}
      onSetProfile={(id) => void a.updatePrefs({ ai: { activeProfileId: id } })}
    />
  );

  const { leftCollapsed, rightCollapsed } = prefs.layout;

  return (
    <div
      className={`app app--${expanded ? 'expanded' : 'compact'}`}
      data-ready={a.ready}
    >
      <ResizeHandles expanded={expanded} />
      <TitleBar
        ghost={a.ghost}
        onToggleGhost={toggleGhost}
        windowMode={a.windowMode}
        onToggleWindowMode={toggleWindow}
        onOpenSettings={() => openSettings()}
        answerFocused={answerFocused}
        onToggleAnswerView={answerIdentity && !a.pendingScreenshot ? toggleAnswerView : undefined}
        onHide={() => winApi?.window.hide()}
        onMinimize={() => winApi?.window.minimize()}
        onExit={() => winApi?.window.exit()}
      />
      {answerFocused ? (
        <section className="answer-status" aria-label="Session and AI status">
          <span className={isRunning && !snapshot.paused && snapshot.activeSession?.source !== 'demo' ? 'answer-status__recording' : undefined}>
            {!isRunning ? 'Not recording' : snapshot.paused ? 'Listening paused' : snapshot.activeSession?.source === 'demo' ? 'Demo session' : 'Recording'}
          </span>
          <span className="answer-status__ai">
            <Icon name="sparkles" size={13} />
            {a.streaming ? 'AI generating' : a.activeAnswer?.source === 'heuristic' ? 'Local tip' : 'AI answer'}
          </span>
          <button type="button" className="btn btn--xs" onClick={() => { setWorkspaceAnswer(answerIdentity); setCompactTab('answer'); }}>Back to workspace</button>
          <button type="button" className="btn btn--xs" disabled={a.isGenerating || answerIndex < 0 || answerIndex >= sessionAnswers.length - 1} onClick={() => onSelectAnswer(sessionAnswers[answerIndex + 1]!)}>Previous</button>
          <button type="button" className="btn btn--xs" disabled={a.isGenerating || answerIndex <= 0} onClick={() => onSelectAnswer(sessionAnswers[answerIndex - 1]!)}>Next</button>
          {readyToAnswer && !readyAnswer && <div className="answer-status__next"><span title={readyQuestion}>{readyQuestion}</span><button type="button" className="btn btn--xs btn--primary" onClick={onGenerateNow}>Next question - Enter</button></div>}
          {isRunning && (
            <div className="answer-status__controls">
              <button type="button" className="btn btn--xs btn--ghost" onClick={() => void a.setPaused(!snapshot.paused)}>
                {snapshot.paused ? 'Resume' : 'Pause'}
              </button>
              <button type="button" className="btn btn--xs btn--ghost" onClick={toggleSession}>Stop session</button>
            </div>
          )}
        </section>
      ) : (
        <SessionBar
          snapshot={snapshot}
          mode={mode}
          source={source}
          micLabel={a.micLabel}
          capturingScreen={a.isCapturingScreen}
          onMode={(m: SessionMode) => void a.updatePrefs({ audio: { defaultMode: m } })}
          onSource={(s: SourceKind) => void a.updatePrefs({ audio: { defaultSource: s } })}
          onStart={toggleSession}
          onStop={toggleSession}
          onPause={(paused) => void a.setPaused(paused)}
          onCaptureScreen={onCaptureAndPreview}
        />
      )}

      {!answerFocused && (isRunning || a.pipelineStatus) && (
        <SpeakerStatusBar
          info={a.speakerIntelligence}
          pipelineStatus={a.pipelineStatus}
          isGenerating={a.isGenerating}
          onSetRole={(speakerId, role) => void a.setSpeakerRole(speakerId, role)}
          onStartCalibration={(inPerson) => void a.startSpeakerCalibration(inPerson)}
          onFinishCalibration={(id) => void a.finishSpeakerCalibration(id)}
          onSetInPersonMode={(enabled) => void a.setInPersonMode(enabled)}
          onGenerateAnswer={onGenerateNow}
        />
      )}

      {!answerFocused && <section className="question-workspace" aria-label="Question workspace">
        <div className="question-workspace__heading">
          <strong>Current question</strong>
          <span role="status">{a.isGenerating ? 'Generating' : readyToAnswer ? 'Question ready - press Enter' : 'Waiting for a question'}</span>
        </div>
        {latestSpeech && <p className="question-workspace__speech">Latest speech · {latestSpeech.speaker === 'system' ? 'External speaker' : 'Microphone'} · {latestSpeech.isFinal ? 'Final' : 'Interim'}: {latestSpeech.text}</p>}
        <p className="question-workspace__recognized">{recognized || a.streaming?.question || a.activeAnswer?.question || 'Start a permitted practice session or enter your question.'}</p>
        {readyToAnswer && <button type="button" className="btn btn--primary question-workspace__ready" onClick={onGenerateNow} aria-keyshortcuts="Enter">{readyAnswer ? 'View answer' : 'Generate answer'} <kbd>Enter</kbd></button>}
        {recognized && <button type="button" className="btn btn--xs" onClick={() => { setDraft(recognized); focusAsk(); }}>Edit recognized question</button>}
        <label className="question-workspace__mode">Response mode
          <select className="select" value={practiceFirst ? 'practice' : prefs.ai.autoAnswer ? 'auto' : 'manual'}
            onChange={e => { const v = e.target.value; setPracticeFirst(v === 'practice'); void a.updatePrefs({ ai: { autoAnswer: v === 'auto' } }); }}>
            <option value="manual">Manual</option><option value="auto">Automatic</option><option value="practice">Practice first</option>
          </select>
        </label>
        {practiceFirst && <textarea className="input" aria-label="Your practice answer" placeholder="Try answering independently first" value={attempt} onChange={e => setAttempt(e.target.value)} rows={2} />}
        {askBar}
        <div className="question-workspace__nav">
          <button className="btn btn--xs" type="button" disabled={!answerIdentity} onClick={() => { setWorkspaceAnswer(undefined); setCompactTab('answer'); }}>Open full answer</button>
          <button className="btn btn--xs" type="button" disabled={a.isGenerating || answerIndex < 0 || answerIndex >= sessionAnswers.length - 1} onClick={() => onSelectAnswer(sessionAnswers[answerIndex + 1]!)}>Previous answer</button>
          <button className="btn btn--xs" type="button" disabled={a.isGenerating || answerIndex <= 0} onClick={() => onSelectAnswer(sessionAnswers[answerIndex - 1]!)}>Next answer</button>
          {a.activeAnswer && !a.streaming && <span>{a.activeAnswer.source === 'heuristic' ? 'Local suggestion' : a.activeAnswer.source === 'gemini' ? 'Gemini response' : 'Saved response'}</span>}
        </div>
      </section>}

      {a.notice && (
        <div className={`notice notice--${a.notice.kind}`} role={a.notice.kind === 'error' ? 'alert' : 'status'}>
          <Icon name={a.notice.kind === 'error' ? 'alert' : a.notice.kind === 'success' ? 'check' : 'info'} size={15} />
          <span className="notice__text">
            <span className="sr-only">{a.notice.kind === 'error' ? 'Error: ' : ''}</span>
            {a.notice.text}
          </span>
          <button type="button" className="icon-btn icon-btn--sm" onClick={a.dismissNotice} aria-label="Dismiss message">
            <Icon name="close" size={13} />
          </button>
        </div>
      )}

      {answerFocused ? (
        <main className="answer-focus">
          {answerPanel}
          {answerTranscriptOpen && (
            <aside id="answer-transcript" className="answer-focus__transcript" aria-label="Live transcript">
              {transcript}
              <button type="button" className="icon-btn icon-btn--sm answer-focus__close-transcript" onClick={() => setAnswerTranscriptOpen(false)} aria-label="Hide transcript">
                <Icon name="close" size={14} />
              </button>
            </aside>
          )}
        </main>
      ) : expanded ? (
        <div className="workspace">
          {leftCollapsed ? (
            <div className="rail">
              <button type="button" className="icon-btn" onClick={() => void a.updatePrefs({ layout: { leftCollapsed: false } })} aria-label="Show transcript panel" title="Show transcript panel">
                <Icon name="panelLeft" />
              </button>
            </div>
          ) : (
            <>
              <aside className="side" style={{ width: leftWidth }} aria-label="Transcript and history">
                <div className="side__tabs">
                  <Tabs label="Left panel" value={leftTab} onChange={setLeftTab} tabs={[{ id: 'live', label: 'Live', icon: 'transcript' }, { id: 'history', label: 'History', icon: 'history' }]} />
                  <button type="button" className="icon-btn icon-btn--sm" onClick={() => void a.updatePrefs({ layout: { leftCollapsed: true } })} aria-label="Hide transcript panel" title="Hide panel">
                    <Icon name="chevronLeft" size={14} />
                  </button>
                </div>
                <div className="side__body" role="tabpanel">
                  {leftTab === 'live' ? transcript : history}
                </div>
              </aside>
              <Splitter label="Resize transcript panel" value={leftWidth} min={PANEL_MIN} max={PANEL_MAX} direction={1} onChange={setLeftWidth} onCommit={(v) => void a.updatePrefs({ layout: { leftWidth: v } })} />
            </>
          )}

          <main className="centre">
            {answerPanel}
          </main>

          {rightCollapsed && !a.pendingScreenshot ? (
            <div className="rail">
              <button type="button" className="icon-btn" onClick={() => void a.updatePrefs({ layout: { rightCollapsed: false } })} aria-label="Show insights panel" title="Show insights panel">
                <Icon name="panelRight" />
              </button>
            </div>
          ) : (
            <>
              <Splitter label="Resize insights panel" value={rightWidth} min={PANEL_MIN} max={PANEL_MAX} direction={-1} onChange={setRightWidth} onCommit={(v) => void a.updatePrefs({ layout: { rightWidth: v } })} />
              <aside className="side" style={{ width: rightWidth }} aria-label="Insights, screen context and library">
                <div className="side__tabs">
                  <button type="button" className="icon-btn icon-btn--sm" onClick={() => void a.updatePrefs({ layout: { rightCollapsed: true } })} aria-label="Hide insights panel" title="Hide panel">
                    <Icon name="chevronRight" size={14} />
                  </button>
                  <Tabs label="Right panel" value={rightTab} onChange={setRightTab} tabs={[{ id: 'insights', label: 'Insights', icon: 'sparkles' }, { id: 'screen', label: 'Screen', icon: 'screen' }, { id: 'library', label: 'Library', icon: 'book' }]} />
                </div>
                <div className="side__body" role="tabpanel">
                  {rightTab === 'insights' ? insights : rightTab === 'screen' ? screen : library}
                </div>
              </aside>
            </>
          )}
        </div>
      ) : (
        <>
          <main className="compact" role="tabpanel">
            {compactTab === 'answer' && (
              <>
                {answerPanel}
                  </>
            )}
            {compactTab === 'transcript' && transcript}
            {compactTab === 'context' && (
              <div className="compact__scroll">
                {screen}
                {insights}
              </div>
            )}
            {compactTab === 'library' && library}
            {compactTab === 'history' && history}
          </main>
          <nav className="bottomnav">
            <Tabs label="Views" value={compactTab} onChange={setCompactTab} tabs={COMPACT_TABS} />
          </nav>
        </>
      )}

      {/* One polite live region for status changes. Streamed answer text is never announced. */}
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {a.announcement}
      </div>

      <Dialog open={privacySetup} title="Set your privacy preferences" size="sm"
        description="All cloud features are off until you choose. Record only with participants' permission."
        onClose={() => void a.updatePrefs({ privacy: { setupComplete: true, allowCloudAi: false, allowCloudTranscription: false, allowCloudScreenshots: false } })}
        footer={<button className="btn btn--primary" type="button" onClick={() => void a.updatePrefs({ privacy: { ...privacyChoices, setupComplete: true, allowCloudScreenshots: privacyChoices.allowCloudAi && privacyChoices.allowCloudScreenshots } })}>Save choices</button>}>
        <div className="stack">
          <label><input type="checkbox" checked={privacyChoices.allowCloudTranscription} onChange={e => setPrivacyChoices(p => ({ ...p, allowCloudTranscription: e.target.checked }))} /> Send authorized audio to Deepgram for transcription.</label>
          <label><input type="checkbox" checked={privacyChoices.allowCloudAi} onChange={e => setPrivacyChoices(p => ({ ...p, allowCloudAi: e.target.checked }))} /> Send questions and relevant context to Google Gemini.</label>
          <label><input type="checkbox" disabled={!privacyChoices.allowCloudAi} checked={privacyChoices.allowCloudAi && privacyChoices.allowCloudScreenshots} onChange={e => setPrivacyChoices(p => ({ ...p, allowCloudScreenshots: e.target.checked }))} /> Allow only individually previewed and confirmed screenshots to be sent to Gemini.</label>
          <p className="muted">You can change these choices anytime in Settings → Privacy &amp; data.</p>
        </div>
      </Dialog>
      <SettingsDialog
        open={settingsOpen}
        section={section}
        onSection={setSection}
        onClose={() => setSettingsOpen(false)}
        settings={a.settings}
        prefs={prefs}
        ghost={a.ghost}
        micDevices={a.micDevices}
        sessionActive={snapshot.status !== 'idle'}
        onSave={a.saveSettings}
        onPrefs={(patch) => void a.updatePrefs(patch)}
        onGhost={(v) => void a.setGhost(v)}
        onRefreshMics={() => void a.refreshMicDevices()}
        onTestGemini={a.testGemini}
        onBackup={() => void a.backup()}
        onWipe={() => void a.wipeData()}
        onAlwaysOnTop={(v) => {
          void a.updatePrefs({ layout: { alwaysOnTop: v } });
          void winApi?.window.setAlwaysOnTop(v);
        }}
        onExit={() => winApi?.window.exit()}
      />
    </div>
  );
}
