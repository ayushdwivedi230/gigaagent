import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PANEL_MAX, PANEL_MIN } from '@shared/settings';
import { resolveQuickAskRequest } from '@shared/quickAction';
import type { AnswerAction, AnswerFormat, AnswerMode, LibraryItem, ResponseLength, SessionMode, SourceKind, SuggestionItem } from '@shared/types';
import { useAssistant } from './state/useAssistant';
import { AnswerPanel } from './components/AnswerPanel';
import { FullAnswerReader } from './components/FullAnswerReader';
import { readyAnswerForQuestion, readerShortcut } from './state/answerReader';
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
import { StealthCursor } from './components/StealthCursor';
import { TitleBar } from './components/TitleBar';
import { ResizeHandles } from './components/ResizeHandles';
import { TranscriptPanel } from './components/TranscriptPanel';
import { useMousePassthrough } from './state/useMousePassthrough';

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
  const [readerAnswer, setReaderAnswer] = useState<SuggestionItem | null>(null);
  const [questionEdit, setQuestionEdit] = useState<string | null>(null);
  const [manualQuestion, setManualQuestion] = useState<string | null>(null);
  const scrollPositions = useRef(new Map<string, number>());
  const sessionId = snapshot.activeSession?.id;
  const recognizedQuestion = a.speakerIntelligence?.recognizedQuestion?.trim() || '';
  const pendingQuestion = a.speakerIntelligence?.pendingQuestionText?.trim() || '';
  const collecting = a.speakerIntelligence?.phase === 'collecting_utterance' || a.speakerIntelligence?.phase === 'evaluating_completeness';
  const questionAtTop = questionEdit ?? (a.streaming?.question || (collecting ? pendingQuestion : manualQuestion || recognizedQuestion) || a.pipelineStatus?.question || a.activeAnswer?.question || '');
  const readyAnswer = readyAnswerForQuestion(a.activeAnswer, questionAtTop, sessionId, a.isGenerating || collecting || a.pipelineStatus?.stage === 'generating' || a.pipelineStatus?.stage === 'analysing_question' || a.pipelineStatus?.stage === 'verifying_calculation');
  const answerIdentity = readyAnswer?.id;
  const answerFocused = Boolean(readerAnswer && !a.pendingScreenshot);
  const readerHistory = useMemo(() => { const entries = [...a.answers, ...(a.viewing?.suggestions ?? [])]; return entries.filter((item, index) => item.content.trim() && (!readerAnswer || item.sessionId === readerAnswer.sessionId) && entries.findIndex(other => other.id === item.id) === index); }, [a.answers, a.viewing, readerAnswer?.sessionId]);
  const readerIndex = readerHistory.findIndex(item => item.id === readerAnswer?.id);
  useEffect(() => { setReaderAnswer(null); setQuestionEdit(null); setManualQuestion(null); scrollPositions.current.clear(); }, [sessionId]);
  useEffect(() => { setQuestionEdit(null); setManualQuestion(null); }, [recognizedQuestion]);
  const answerRequest = a.streaming?.requestId;
  const answerId = a.activeAnswer?.id;

  useEffect(() => {
    setAnswerTranscriptOpen(false);
  }, [answerRequest, answerId]);
  const askRef = useRef<HTMLElement>(null);

  const openReadyAnswer = useCallback(() => {
    if (!readyAnswer || settingsOpen || isTypingActive || a.pendingScreenshot) return;
    setReaderAnswer(readyAnswer);
  }, [readyAnswer, settingsOpen, isTypingActive, a.pendingScreenshot]);
  const backToWorkspace = useCallback(() => setReaderAnswer(null), []);
  const toggleAnswerView = useCallback(() => {
    if (answerFocused) backToWorkspace(); else openReadyAnswer();
  }, [answerFocused, backToWorkspace, openReadyAnswer]);
  useEffect(() => {
    const onReaderKey = (e: KeyboardEvent) => {
      const editable = e.target instanceof Element && Boolean(e.target.closest('input, textarea, select, [contenteditable], [role="textbox"], [role="dialog"]') || (e.key === 'Enter' && e.target.closest('button, a, summary, [role="button"], [role="tab"]')));
      const action = readerShortcut({ key: e.key, repeat: e.repeat, isComposing: e.isComposing, defaultPrevented: e.defaultPrevented,
        ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey, shiftKey: e.shiftKey, focused: document.hasFocus(), editable,
        blocked: settingsOpen || isTypingActive || Boolean(a.pendingScreenshot), viewing: answerFocused, ready: Boolean(readyAnswer) });
      if (!action) return;
      e.preventDefault();
      if (action === 'open') openReadyAnswer(); else backToWorkspace();
    };
    window.addEventListener('keydown', onReaderKey);
    return () => window.removeEventListener('keydown', onReaderKey);
  }, [settingsOpen, isTypingActive, a.pendingScreenshot, answerFocused, readyAnswer, openReadyAnswer, backToWorkspace]);

  // ── Smart Click-Through & Cursor Passthrough ─────────────────────────────
  useMousePassthrough({
    enabled: prefs.layout.clickThrough ?? true,
    windowMode: a.windowMode,
    modalOpen: settingsOpen,
  });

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
    setReaderAnswer(null);
    setCompactTab('answer');
    if (moreRef.current) moreRef.current.open = true;
    void winApi?.inputRouter?.setEnabled(true);
  }, []);

  const openSettings = useCallback((s: SettingsSection = 'general') => {
    setSection(s);
    setSettingsOpen(true);
  }, []);

  const toggleSession = useCallback(() => {
    if (snapshot.status === 'idle') void a.start(mode, source);
    else if (snapshot.status === 'active') void a.stop();
  }, [a.start, a.stop, mode, snapshot.status, source]);

  const toggleGhost = useCallback(() => {
    void a.setGhost(!(a.ghost?.state === 'active'));
  }, [a.setGhost, a.ghost?.state]);

  const toggleWindow = useCallback(() => void a.setWindowMode(expanded ? 'compact' : 'expanded'), [a.setWindowMode, expanded]);

  // ── In-window keyboard shortcuts ─────────────────────────────────────────
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      if (key === '3' && !mod && !e.altKey && !e.shiftKey && !e.repeat && (answerIdentity || answerFocused)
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
      } else if (mod && e.shiftKey && key === 'h') {
        e.preventDefault();
        toggleGhost();
      } else if (e.key === 'Escape' && isTypingActive) {
        e.preventDefault();
        void winApi?.inputRouter?.setEnabled(false);
      } else if (e.key === 'Escape' && !settingsOpen && a.isGenerating) {
        a.cancel();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [a.cancel, a.isGenerating, a.pendingScreenshot, answerIdentity, answerFocused, focusAsk, isTypingActive, openSettings, settingsOpen, toggleAnswerView, toggleGhost, toggleSession, toggleWindow]);

  // Clicking anywhere outside AskBar disables non-activating keyboard routing immediately.
  useEffect(() => {
    const onDocMouseDown = (e: MouseEvent): void => {
      const target = e.target as Node | null;
      if (askRef.current && target && askRef.current.contains(target)) {
        return;
      }
      void winApi?.inputRouter?.setEnabled(false);
    };
    document.addEventListener('mousedown', onDocMouseDown);
    return () => document.removeEventListener('mousedown', onDocMouseDown);
  }, []);

  // ── Global shortcuts relayed from the main process ───────────────────────
  useEffect(() => {
    if (!a.shortcut) return;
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
    if (!cmd) return;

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
      setManualQuestion(question.trim());
      setQuestionEdit(null);
      setCompactTab('answer');
      void a.ask(question);
    },
    [a.ask],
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
    void a.captureScreen().then((shot) => {
      if (shot) {
        setCompactTab('context');
        setRightTab('screen');
      }
    });
  }, [a.captureScreen]);
  const onGenerateNow = useCallback(() => {
    setCompactTab('answer');
    if (a.isGenerating) return;
    if (readyAnswer && !draft.trim() && questionEdit === null) { openReadyAnswer(); return; }
    const typed = (questionEdit ?? draft).trim();
    if (typed) {
      setManualQuestion(typed);
      setQuestionEdit(null);
      void a.ask(typed);
      setDraft('');
      return;
    }
    void a.generatePendingAnswer();
  }, [a.ask, a.generatePendingAnswer, a.isGenerating, draft, questionEdit, readyAnswer, openReadyAnswer]);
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
      const saved: SuggestionItem = { id: `lib_${item.id}`, sessionId: item.sessionId ?? 'library', createdAt: item.updatedAt, type: 'key_point', title: item.title, content: item.content, source: 'test', ...(item.question ? { question: item.question } : {}) };
      a.selectAnswer(saved);
      if (saved.content.trim()) setReaderAnswer(saved);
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
      if (answer.content.trim()) setReaderAnswer(answer);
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
      onToggleAutoAnswer={(v) => void a.updatePrefs({ ai: { autoAnswer: v } })}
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
        onToggleAnswerView={(answerFocused || answerIdentity) && !a.pendingScreenshot ? toggleAnswerView : undefined}
        onHide={() => winApi?.window.hide()}
        onMinimize={() => winApi?.window.minimize()}
        onExit={() => winApi?.window.exit()}
      />
      {readerAnswer && answerFocused && <FullAnswerReader answer={readerAnswer} saved={a.isSaved(readerAnswer)} recording={isRunning && snapshot.activeSession?.source !== 'demo'} paused={Boolean(snapshot.paused)} previous={readerIndex >= 0 ? readerHistory[readerIndex + 1] : undefined} next={readerIndex > 0 ? readerHistory[readerIndex - 1] : undefined} onBack={backToWorkspace} onSelect={setReaderAnswer} onSave={onSaveAnswer} scrollPositions={scrollPositions.current} />}
      <div className="reader-workspace" hidden={answerFocused}>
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

      {(isRunning || a.pipelineStatus) && (
        <SpeakerStatusBar
          info={a.speakerIntelligence}
          pipelineStatus={a.pipelineStatus}
          isGenerating={a.isGenerating}
          answerReady={Boolean(readyAnswer)}
          onSetRole={(speakerId, role) => void a.setSpeakerRole(speakerId, role)}
          onStartCalibration={(inPerson) => void a.startSpeakerCalibration(inPerson)}
          onFinishCalibration={(id) => void a.finishSpeakerCalibration(id)}
          onSetInPersonMode={(enabled) => void a.setInPersonMode(enabled)}
          onGenerateAnswer={onGenerateNow}
        />
      )}

      <section className="question-review" aria-label="Latest recognized question">
        <div className="question-review__header"><strong>{collecting ? 'Transcribing question' : 'Current question'}</strong><span role="status">{collecting ? 'Incomplete transcript' : a.isGenerating || a.pipelineStatus?.stage === 'generating' ? 'Generating answer' : readyAnswer ? 'Answer ready' : questionAtTop ? 'Review question' : 'Listening'}</span></div>
        <p className="question-review__text">{questionAtTop || 'The latest recognized question will appear here.'}</p>
        <div className="question-review__controls">
          {questionAtTop && !collecting && <button type="button" className="btn btn--xs" onClick={() => setQuestionEdit(questionEdit === null ? questionAtTop : null)}>{questionEdit === null ? 'Edit question' : 'Cancel edit'}</button>}
          {readyAnswer && <button type="button" className="btn btn--primary question-review__ready" onClick={openReadyAnswer} aria-keyshortcuts="Enter"><Icon name="check" size={15} /> ANSWER READY — PRESS <kbd>Enter</kbd> TO VIEW</button>}
        </div>
        {questionEdit !== null && <div className="row"><textarea className="input" rows={2} aria-label="Edit recognized question" value={questionEdit} onChange={e => setQuestionEdit(e.target.value)} maxLength={4000} /><button type="button" className="btn btn--primary" disabled={!questionEdit.trim() || a.isGenerating} onClick={onGenerateNow}>Generate</button></div>}
      </section>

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

      {expanded ? (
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
            {answerTranscriptOpen && <aside id="answer-transcript" className="answer-focus__transcript" aria-label="Live transcript">{transcript}<button type="button" className="icon-btn icon-btn--sm answer-focus__close-transcript" onClick={() => setAnswerTranscriptOpen(false)} aria-label="Hide transcript"><Icon name="close" size={14} /></button></aside>}
            {askBar}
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
                {answerTranscriptOpen && <aside id="answer-transcript" className="answer-focus__transcript" aria-label="Live transcript">{transcript}<button type="button" className="icon-btn icon-btn--sm answer-focus__close-transcript" onClick={() => setAnswerTranscriptOpen(false)} aria-label="Hide transcript"><Icon name="close" size={14} /></button></aside>}
                {askBar}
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

      </div>

      {/* One polite live region for status changes. Streamed answer text is never announced. */}
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {a.announcement}
      </div>

      <StealthCursor
        enabled={prefs.appearance.stealthCursor ?? true}
        decoyEnabled={prefs.appearance.decoyCursor ?? true}
      />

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
