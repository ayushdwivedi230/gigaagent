import type {
  AskOptions,
  ClientSettings,
  ExportSessionRequest,
  FocusProtectionStatus,
  InputRouterKeyEvent,
  LibraryItem,
  LibraryQuery,
  QuickActionCommand,
  QuickActionOverlayState,
  QuickActionUiReport,
  RunToolRequest,
  SaveLibraryItemRequest,
  TranscriptSearchHit,
  WindowMode,
  DesktopSourceInfo,
  InvisibilityStatus,
  Result,
  ScreenAnalysisRequest,
  ScreenshotData,
  SessionDetail,
  SessionEvent,
  SessionSnapshot,
  SessionSummary,
  SpeakerIntelligenceSnapshot,
  SpeakerRole,
  StartSessionRequest,
  SuggestionItem,
  UpdateSettingsRequest,
  WindowBounds,
} from './types';

/** Channel names. Only runtime export of this module so the sandboxed preload stays tiny. */
export const IPC = {
  sessionStart: 'session:start',
  sessionStop: 'session:stop',
  sessionSnapshot: 'session:snapshot',
  historyList: 'history:list',
  historyGet: 'history:get',
  historyDelete: 'history:delete',
  historyClear: 'history:clear',
  settingsGet: 'settings:get',
  settingsSave: 'settings:save',
  systemAudioArm: 'system-audio:arm',
  systemAudioDisarm: 'system-audio:disarm',
  audioChunk: 'audio:chunk',
  geminiTest: 'gemini:test',
  aiAsk: 'ai:ask',
  aiGeneratePending: 'ai:generate-pending',
  aiClearContext: 'ai:clear-context',
  screenGetSources: 'screen:get-sources',
  screenCapture: 'screen:capture',
  screenConfirm: 'screen:confirm',
  screenDiscard: 'screen:discard',
  screenClearContext: 'screen:clear-context',
  screenGetContext: 'screen:get-context',
  screenAnalyze: 'screen:analyze',
  diagnosticsGet: 'diagnostics:get',
  diagnosticsExport: 'diagnostics:export',
  diagLog: 'diag:log',
  event: 'session:event',
  windowMinimize: 'window:minimize',
  windowHide: 'window:hide',
  windowClose: 'window:close',
  windowExit: 'window:exit',
  invisibilityGet: 'invisibility:get',
  invisibilitySet: 'invisibility:set',
  aiCancel: 'ai:cancel',
  aiRunTool: 'ai:run-tool',
  libraryList: 'library:list',
  librarySave: 'library:save',
  libraryDelete: 'library:delete',
  libraryClear: 'library:clear',
  historySearch: 'history:search',
  exportSession: 'export:session',
  exportBackup: 'export:backup',
  dataWipe: 'data:wipe',
  windowSetMode: 'window:set-mode',
  windowSetAlwaysOnTop: 'window:set-always-on-top',
  windowGetBounds: 'window:get-bounds',
  windowSetBounds: 'window:set-bounds',
  windowSetIgnoreMouseEvents: 'window:set-ignore-mouse-events',
  inputRouterSetEnabled: 'inputRouter:setEnabled',
  inputRouterCopyText: 'inputRouter:copyText',
  inputRouterStateChanged: 'inputRouter:stateChanged',
  inputRouterKeyEvent: 'inputRouter:keyEvent',
  focusProtectionStatus: 'window:focus-protection-status',
  decoyCursorShow: 'decoy-cursor:show',
  decoyCursorHide: 'decoy-cursor:hide',
  sessionPause: 'session:pause',
  quickActionTrigger: 'quick-action:trigger',
  quickActionHide: 'quick-action:hide',
  quickActionShowMain: 'quick-action:show-main',
  quickActionGetState: 'quick-action:get-state',
  quickActionReportState: 'quick-action:report-state',
  quickActionSetHeight: 'quick-action:set-height',
  speakerGetState: 'speaker:get-state',
  speakerSetRole: 'speaker:set-role',
  speakerStartCalibration: 'speaker:start-calibration',
  speakerFinishCalibration: 'speaker:finish-calibration',
  speakerSetInPersonMode: 'speaker:set-in-person-mode',
} as const;

/** The only surface the renderer can use to reach the main process (exposed as window.api). */
export interface MeetingAssistantApi {
  session: {
    start(request: StartSessionRequest): Promise<Result<SessionSnapshot>>;
    stop(): Promise<Result<SessionSummary>>;
    snapshot(): Promise<Result<SessionSnapshot>>;
    /** Pauses/resumes automatic answers and transcript intake for the running session. */
    setPaused(paused: boolean): Promise<Result<{ paused: boolean }>>;
  };
  history: {
    list(): Promise<Result<SessionSummary[]>>;
    get(id: string): Promise<Result<SessionDetail>>;
    delete(id: string): Promise<Result<{ deleted: number }>>;
    clear(): Promise<Result<{ deleted: number }>>;
    search(query: string): Promise<Result<TranscriptSearchHit[]>>;
  };
  settings: {
    get(): Promise<Result<ClientSettings>>;
    save(settings: UpdateSettingsRequest): Promise<Result<ClientSettings>>;
  };
  systemAudio: {
    arm(): Promise<Result<{ armed: boolean }>>;
    disarm(): Promise<Result<{ armed: boolean }>>;
  };
  audio: {
    sendChunk(source: 'mic' | 'system', buffer: ArrayBuffer): void;
  };
  gemini: {
    test(question?: string): Promise<Result<SuggestionItem>>;
  };
  ai: {
    ask(question: string, options?: AskOptions): Promise<Result<SuggestionItem>>;
    /** Generates an answer immediately for a pending/recognized question or current context. */
    generatePending(question?: string, options?: AskOptions): Promise<Result<SuggestionItem>>;
    /** Clears short-term conversation context and pending turn buffer. */
    clearContext(): Promise<Result<{ cleared: boolean }>>;
    /** Cancels an in-flight answer. Without an id, cancels everything in flight. */
    cancel(requestId?: string): Promise<Result<{ cancelled: number }>>;
    /** Runs a mode tool (summary, flashcards, answer evaluation…) over text or the session transcript. */
    runTool(request: RunToolRequest): Promise<Result<SuggestionItem>>;
  };
  library: {
    list(query?: LibraryQuery): Promise<Result<LibraryItem[]>>;
    save(item: SaveLibraryItemRequest): Promise<Result<LibraryItem>>;
    delete(id: string): Promise<Result<{ deleted: number }>>;
    clear(): Promise<Result<{ deleted: number }>>;
  };
  data: {
    /** Asks where to save, then writes the export. `saved: false` means the user cancelled. */
    exportSession(request: ExportSessionRequest): Promise<Result<{ saved: boolean; path?: string }>>;
    /** Copies the local database to a user-chosen file. */
    backup(): Promise<Result<{ saved: boolean; path?: string }>>;
    /** Deletes every session, saved item and screenshot context. API keys and preferences are kept. */
    wipe(): Promise<Result<{ sessions: number; libraryItems: number }>>;
  };
  screen: {
    getSources(): Promise<Result<DesktopSourceInfo[]>>;
    capture(sourceId?: string): Promise<Result<ScreenshotData>>;
    confirm(screenshotId: string): Promise<Result<{ confirmed: boolean }>>;
    discard(screenshotId?: string): Promise<Result<{ discarded: boolean }>>;
    clearContext(): Promise<Result<{ cleared: boolean }>>;
    getContext(): Promise<Result<ScreenshotData | null>>;
    analyze(request: ScreenAnalysisRequest & { requestId?: string }): Promise<Result<SuggestionItem>>;
  };
  diagnostics: {
    get(): Promise<Result<import('./errorTypes').DiagnosticsSnapshot>>;
    export(): Promise<Result<{ exportedPath: string; content: string }>>;
  };
  diag: {
    log(category: string, message: string, data?: Record<string, unknown>): void;
  };
  /** Frameless window controls. */
  window: {
    minimize(): void;
    hide(): void;
    close(): void;
    exit(): void;
    setMode(mode: WindowMode): Promise<Result<{ mode: WindowMode }>>;
    setAlwaysOnTop(value: boolean): Promise<Result<{ alwaysOnTop: boolean }>>;
    getBounds(): Promise<Result<WindowBounds>>;
    setBounds(bounds: Partial<WindowBounds>): void;
    setIgnoreMouseEvents(ignore: boolean, options?: { forward?: boolean }): Promise<Result<{ ignore: boolean; forward?: boolean }>>;
    getFocusProtectionStatus(): Promise<Result<FocusProtectionStatus>>;
    showDecoyCursor(point: { x: number; y: number }): Promise<Result<{ shown: boolean }>>;
    hideDecoyCursor(): Promise<Result<{ hidden: boolean }>>;
  };
  /** Non-activating low-level keyboard router for AskBar virtual input. */
  inputRouter: {
    setEnabled(enabled: boolean): Promise<Result<{ enabled: boolean }>>;
    copyText(text: string): Promise<Result<{ copied: boolean }>>;
    onStateChanged(cb: (state: { enabled: boolean }) => void): () => void;
    onKeyEvent(cb: (ev: InputRouterKeyEvent) => void): () => void;
  };
  /** Screen-share invisibility & window capture exclusion controls. */
  invisibility: {
    getStatus(): Promise<Result<InvisibilityStatus>>;
    setEnabled(enabled: boolean): Promise<Result<InvisibilityStatus>>;
  };
  /** Keyboard-first Quick Action floating overlay controls. */
  quickAction: {
    trigger(command: QuickActionCommand): Promise<Result<{ accepted: boolean }>>;
    hide(): Promise<Result<{ hidden: boolean }>>;
    showMainWindow(): Promise<Result<{ shown: boolean }>>;
    getState(): Promise<Result<QuickActionOverlayState>>;
    reportState(report: QuickActionUiReport): void;
    setHeight(height: number): Promise<Result<{ height: number }>>;
  };
  /** Interview speaker identification, calibration, and turn-state controls. */
  speaker: {
    getState(): Promise<Result<SpeakerIntelligenceSnapshot>>;
    setRole(speakerId: string, role: SpeakerRole): Promise<Result<SpeakerIntelligenceSnapshot>>;
    startCalibration(options?: { inPersonMode?: boolean }): Promise<Result<SpeakerIntelligenceSnapshot>>;
    finishCalibration(interviewerSpeakerId?: string): Promise<Result<SpeakerIntelligenceSnapshot>>;
    setInPersonMode(enabled: boolean): Promise<Result<SpeakerIntelligenceSnapshot>>;
  };
  /** Subscribe to main-process events. Returns an unsubscribe function. */
  onEvent(listener: (event: SessionEvent) => void): () => void;
}
