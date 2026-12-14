import path from 'node:path';
import { app, globalShortcut, safeStorage, session as electronSession, systemPreferences } from 'electron';
import type { BrowserWindow } from 'electron';
import { registerIpc } from './ipc';
import {
  APP_ID,
  APP_NAME,
  applyWindowMode,
  createMainWindow,
  createQuickActionWindow,
  isAppUrl,
  positionQuickActionWindow,
  setAlwaysOnTop,
} from './window';
import { DemoTranscriptSource } from './services/demoTranscriptSource';
import { MicrophoneTranscriptSource } from './services/microphoneTranscriptSource';
import { SystemAudioTranscriptSource } from './services/systemAudioTranscriptSource';
import { CompositeTranscriptSource } from './services/compositeTranscriptSource';
import { SystemAudioGate } from './services/systemAudioGate';
import { InMemorySessionRepository } from './services/sessionRepository';
import type { LibraryStore, SessionRepository } from './services/sessionRepository';
import { SqliteSessionRepository } from './services/sqliteSessionRepository';
import { SessionService } from './services/sessionService';
import { SettingsService } from './services/settingsService';
import { SuggestionService } from './services/suggestionService';
import { ScreenCaptureService } from './services/screenCaptureService';
import { ScreenContextManager } from './services/screenContextManager';
import { DiagnosticsService } from './services/diagnosticsService';
import { WindowInvisibilityService } from './services/windowInvisibilityService';
import { DecoyCursorService } from './services/decoyCursorService';
import { QuickActionController } from './services/quickActionController';
import { ShortcutManager } from './services/shortcutManager';
import { StartupService } from './services/startupService';
import { attachBrowserWindowFocusProtection, FocusProtectionService } from './services/focusProtectionService';
import { inputRouterService } from './services/inputRouterService';
import { WindowLifecycleController } from './services/windowLifecycle';
import { initDiagnosticsLogger, logDiag } from './services/diagnosticsLogger';
import type { Preferences, SessionSnapshot, ShortcutAction, WindowMode } from '@shared/types';

let mainWindow: BrowserWindow | null = null;
let quickActionWindow: BrowserWindow | null = null;
let library: LibraryStore;
let settingsService: SettingsService;
let repository: SessionRepository;
let service: SessionService;
let suggestionService: SuggestionService;
let diagnosticsService: DiagnosticsService;
let windowInvisibilityService: WindowInvisibilityService;
let decoyCursorService: DecoyCursorService;
let quickActionController: QuickActionController;
let shortcutManager: ShortcutManager;
let startupService: StartupService;
let focusProtectionService: FocusProtectionService;
let windowLifecycle: WindowLifecycleController;
const systemAudioGate = new SystemAudioGate();
const screenContextManager = new ScreenContextManager();
const screenCaptureService = new ScreenCaptureService();

async function initServices(): Promise<void> {
  const userDataDir = app.getPath('userData');
  initDiagnosticsLogger(userDataDir);
  diagnosticsService = new DiagnosticsService({ userDataDir, appVersion: app.getVersion() });
  logDiag('Lifecycle', 'Initializing services in main process', { userDataDir });

  process.on('uncaughtException', (err) => {
    logDiag('Process:UncaughtException', 'Unhandled exception in main process', {
      error: err instanceof Error ? err.message : String(err),
      stack: err instanceof Error ? err.stack : undefined,
    });
    diagnosticsService?.recordError('LIFECYCLE', 'Internal error occurred in main process', String(err));
  });

  process.on('unhandledRejection', (reason) => {
    logDiag('Process:UnhandledRejection', 'Unhandled promise rejection in main process', {
      reason: reason instanceof Error ? reason.message : String(reason),
      stack: reason instanceof Error ? reason.stack : undefined,
    });
    diagnosticsService?.recordError('LIFECYCLE', 'Unhandled background task error', String(reason));
  });

  const settingsPath = path.join(userDataDir, 'settings.json');
  settingsService = new SettingsService(settingsPath, safeStorage);
  if (settingsService.getEffectiveGeminiKey()) {
    diagnosticsService.setAiStatus('configured');
  }

  const initialInvisibility = settingsService.getSettings().screenShareInvisibility ?? true;
  windowInvisibilityService = new WindowInvisibilityService({
    enabled: initialInvisibility,
    onChange: (status) => service?.emitEvent({ type: 'ghost', status }),
  });

  const dbPath = path.join(userDataDir, 'sessions.db');
  try {
    repository = await SqliteSessionRepository.create({ filePath: dbPath });
    diagnosticsService.setDatabaseHealth(repository.getHealth?.() ?? 'healthy');
  } catch (err) {
    console.error('[Main] Failed to initialize SQLite repository, falling back to in-memory', err);
    repository = new InMemorySessionRepository();
    diagnosticsService.setDatabaseHealth('in_memory');
    diagnosticsService.recordError('DATABASE', 'Failed to load SQLite file, running in-memory', String(err));
  }
  library = repository as SessionRepository & LibraryStore;

  service = new SessionService({
    repository,
    enrichSegment: (segment) => suggestionService?.attributeSegment(segment) ?? segment,
    createSource: (_mode, sourceKind) => {
      const onUtteranceEnd = (info: { speaker: 'user' | 'system'; speakerId: string }): void => {
        suggestionService?.handleUtteranceEnd(info.speakerId);
      };
      if (sourceKind === 'microphone') {
        return new MicrophoneTranscriptSource({ settingsService, onUtteranceEnd });
      }
      if (sourceKind === 'system') {
        return new SystemAudioTranscriptSource({ settingsService, onUtteranceEnd });
      }
      if (sourceKind === 'both') {
        return new CompositeTranscriptSource({ settingsService, onUtteranceEnd });
      }
      return new DemoTranscriptSource();
    },
  });

  suggestionService = new SuggestionService({
    settingsService,
    screenContextManager,
    onSuggestion: (suggestion) => {
      service.emitEvent({ type: 'suggestion', suggestion });
    },
    onDelta: (requestId, text, question) => {
      service.emitEvent(question ? { type: 'answer-delta', requestId, text, question } : { type: 'answer-delta', requestId, text });
    },
    getProfileText: (id) => {
      const item = library.getLibraryItem(id);
      return item && item.kind === 'profile' ? `${item.title}\n${item.content}` : undefined;
    },
    getTranscriptText: (sessionId) => service.getTranscriptText(sessionId),
    onUsage: (usage) => diagnosticsService?.setAiUsage(usage),
    onSpeakerStateChange: (snapshot) => service?.emitEvent({ type: 'speaker-intelligence', snapshot }),
    onPipelineStage: (stage, meta) =>
      service?.emitEvent({
        type: 'pipeline',
        stage,
        ...(meta?.category ? { category: meta.category } : {}),
        ...(meta?.question ? { question: meta.question } : {}),
      }),
  });

  diagnosticsService.setExtrasProvider(() => ({
    ghost: windowInvisibilityService?.getStatus(),
    credentialStorage: settingsService.getCredentialStorage(),
    microphonePermission:
      process.platform === 'win32' || process.platform === 'darwin' ? systemPreferences.getMediaAccessStatus('microphone') : 'unknown',
    processes: app.getAppMetrics().map((m) => ({
      type: m.type,
      memoryMb: Math.round((m.memory?.workingSetSize ?? 0) / 1024),
      cpuPercent: Math.round((m.cpu?.percentCPUUsage ?? 0) * 10) / 10,
    })),
    speakerIntelligence: suggestionService?.getSpeakerState(),
    focusProtection: focusProtectionService?.getStatus(),
  }));

  service.subscribe((event) => {
    if (event.type === 'status') {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.setTitle(titleFor(event.snapshot));
      }
      if (event.snapshot.status === 'active') {
        diagnosticsService?.setAudioStatus('capturing');
      } else if (event.snapshot.status === 'idle') {
        diagnosticsService?.setAudioStatus('idle');
      }
      suggestionService.setSession(
        event.snapshot.activeSession?.id ?? null,
        event.snapshot.activeSession?.mode ?? 'mock-interview',
      );
    } else if (event.type === 'segment') {
      suggestionService.handleSegment(event.segment);
    } else if (event.type === 'error') {
      diagnosticsService?.recordError('AUDIO', event.error.message);
    }
  });
}

/** The window title doubles as a taskbar-visible recording indicator. */
function titleFor(snapshot: SessionSnapshot): string {
  const session = snapshot.activeSession;
  if (snapshot.status === 'idle' || !session) return APP_NAME;
  if (snapshot.status === 'active') {
    if (snapshot.paused) return `❚❚ Paused — ${APP_NAME}`;
    let label = 'Demo session';
    if (session.source === 'microphone') label = 'Recording (Mic)';
    else if (session.source === 'system') label = 'Recording (System)';
    else if (session.source === 'both') label = 'Recording (Mic + System)';
    return `● ${label} — ${APP_NAME}`;
  }
  return `${snapshot.status === 'starting' ? 'Starting' : 'Stopping'}… — ${APP_NAME}`;
}

/** Deny permissions by default, but permit audio microphone access and authenticated display media loopback capture. */
function configurePermissions(win: BrowserWindow): void {
  const ses = electronSession.defaultSession;
  ses.setPermissionRequestHandler((webContents, permission, callback, details) => {
    logDiag('SysAudioDiag:00-PermissionRequest', 'Permission request received', {
      permission,
      details,
      isMainWindow: webContents === win.webContents,
    });

    if (webContents !== win.webContents) {
      return callback(false);
    }

    // Microphone only (never camera), and display-capture only for the gated system-audio flow.
    if (permission === 'media') {
      const types = (details as unknown as { mediaTypes?: string[] }).mediaTypes ?? [];
      return callback(!types.includes('video'));
    }
    if ((permission as string) === 'display-capture') {
      return callback(true); // the display-media handler below enforces the armed gate
    }
    // Copying an answer to the clipboard is a core action.
    if ((permission as string) === 'clipboard-sanitized-write') {
      return callback(true);
    }

    callback(false);
  });

  ses.setPermissionCheckHandler((webContents, permission, origin, details) => {
    logDiag('SysAudioDiag:00-PermissionCheck', 'Permission check received', {
      permission,
      origin,
      details,
      isMainWindow: webContents === win.webContents,
    });

    if (webContents !== win.webContents) {
      return false;
    }

    if ((permission as string) === 'display-capture' || permission === 'media' || (permission as string) === 'clipboard-sanitized-write') {
      return true;
    }

    return false;
  });

  ses.setDisplayMediaRequestHandler(async (request, callback) => {
    logDiag('SysAudioDiag:02-DisplayMedia', 'Main process received setDisplayMedia request', {
      securityOrigin: request.securityOrigin,
      videoRequested: request.videoRequested,
      audioRequested: request.audioRequested,
      userGesture: request.userGesture,
    });

    const validation = systemAudioGate.validateRequest(request, win);
    if (!validation.valid) {
      logDiag('SysAudioDiag:02-DisplayMedia', 'Capture request REJECTED', { reason: validation.reason });
      console.warn('[DisplayMedia] Capture request denied:', validation.reason);
      void Promise.resolve(callback({}) as unknown).catch(() => {});
      return;
    }

    const screenSource = await systemAudioGate.selectDesktopSource();
    if (!screenSource) {
      logDiag('SysAudioDiag:02-DisplayMedia', 'Capture request FAILED: no screen capture source found');
      console.warn('[DisplayMedia] No screen capture source found');
      void Promise.resolve(callback({}) as unknown).catch(() => {});
      return;
    }

    // Pass loopback audio and primary screen source to Chromium WASAPI loopback.
    // In the renderer, video tracks are disabled without stopping to preserve audio session.
    logDiag('SysAudioDiag:04-SourceSelection', 'Returning loopback audio and primary screen source to Chromium', {
      sourceId: screenSource.id,
      sourceName: screenSource.name,
    });
    callback({ video: screenSource, audio: 'loopback' });
  });
}

// ───────────────────────── Global shortcuts & window modes ─────────────────────────

function showWindow(): void {
  if (windowLifecycle) {
    windowLifecycle.show();
    return;
  }
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.setSkipTaskbar(true);
  mainWindow.showInactive();
}

function sendShortcut(action: ShortcutAction): void {
  showWindow();
  if (action === 'quick-ask') {
    inputRouterService.toggle();
  }
  service?.emitEvent({ type: 'shortcut', action });
}

/** (Re)registers the user's global shortcuts. Conflicts are reported, never fatal. */
function registerShortcuts(prefs: Preferences): void {
  if (!shortcutManager) {
    shortcutManager = new ShortcutManager({
      api: globalShortcut,
      onError: (message, detail) => {
        diagnosticsService?.recordError('LIFECYCLE', message, detail);
        service?.emitEvent({ type: 'error', error: { code: 'BUSY', message } });
      },
    });
  }
  shortcutManager.registerAll([
    {
      key: 'quickAction',
      accelerator: prefs.shortcuts.quickAction,
      label: 'Quick Action overlay',
      onTrigger: () => {
        quickActionController?.toggleOverlay();
      },
    },
    {
      key: 'toggleWindow',
      accelerator: prefs.shortcuts.toggleWindow,
      label: 'Show / hide GigaAgent',
      onTrigger: () => {
        windowLifecycle?.toggleVisibility();
      },
    },
    {
      key: 'quickAsk',
      accelerator: prefs.shortcuts.quickAsk,
      label: 'Quick ask',
      onTrigger: () => sendShortcut('quick-ask'),
    },
    {
      key: 'captureScreen',
      accelerator: prefs.shortcuts.captureScreen,
      label: 'Capture screen context',
      onTrigger: () => sendShortcut('capture-screen'),
    },
  ]);
}

function currentMode(): WindowMode {
  return settingsService.getPreferences().layout.expanded ? 'expanded' : 'compact';
}

/** Remembers where the user put the window, separately for compact and expanded modes. */
function trackBounds(win: BrowserWindow): void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const save = (): void => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      if (win.isDestroyed() || win.isMinimized() || win.isFullScreen()) return;
      const key = currentMode() === 'expanded' ? 'expandedBounds' : 'compactBounds';
      settingsService.saveSettings({ preferences: { layout: { [key]: win.getBounds() } } });
    }, 500);
  };
  win.on('resized', save);
  win.on('moved', save);
  win.once('closed', () => {
    if (timer) clearTimeout(timer);
  });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.setName(APP_NAME);
  if (process.platform === 'win32') app.setAppUserModelId(APP_ID);

  app.on('second-instance', () => {
    logDiag('Lifecycle', 'Second instance requested: showing main window non-activating');
    showWindow();
    setTimeout(() => showWindow(), 200);
  });

  // Defence in depth: no web contents in this app may navigate away or open windows.
  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-navigate', (event, url) => {
      if (!isAppUrl(url)) event.preventDefault();
    });
    contents.on('will-attach-webview', (event) => event.preventDefault());
  });

  void app.whenReady().then(async () => {
    await initServices();
    const prefs = settingsService.getPreferences();
    decoyCursorService = new DecoyCursorService({ enabled: prefs.appearance.decoyCursor ?? true });
    decoyCursorService.init();
    const win = createMainWindow({ layout: prefs.layout, contentProtection: windowInvisibilityService.isEnabled() });
    mainWindow = win;
    windowInvisibilityService.attach(win);

    focusProtectionService = new FocusProtectionService();
    attachBrowserWindowFocusProtection(focusProtectionService, win, {
      keepOnTop: prefs.layout.alwaysOnTop,
    });
    inputRouterService.init(win, () => service?.emitEvent({ type: 'shortcut', action: 'toggle-answer-view' }));
    let surfacedInitial = false;
    win.once('ready-to-show', () => {
      surfacedInitial = true;
      showWindow();
    });
    setTimeout(() => {
      if (!surfacedInitial && !win.isDestroyed()) {
        surfacedInitial = true;
        showWindow();
      }
    }, 1600);

    const qaWin = createQuickActionWindow({ contentProtection: windowInvisibilityService.isEnabled() });
    quickActionWindow = qaWin;
    windowInvisibilityService.attachAuxiliary(qaWin);
    attachBrowserWindowFocusProtection(focusProtectionService, qaWin, {
      keepOnTop: true,
    });

    windowLifecycle = new WindowLifecycleController({
      getMainWindow: () => mainWindow,
      getQuickActionWindow: () => quickActionWindow,
      getWindowMode: currentMode,
      getAlwaysOnTopPref: () => settingsService.getPreferences().layout.alwaysOnTop,
      quitApp: () => app.quit(),
      focusProtection: focusProtectionService,
    });

    startupService = new StartupService({
      api: app,
      platform: process.platform,
      isPackaged: app.isPackaged,
      execPath: app.getPath('exe'),
      appPath: app.getAppPath(),
    });
    if (app.isPackaged) {
      const startupRes = startupService.setEnabled(settingsService.getSettings().startWithWindows ?? false);
      if (!startupRes.ok && startupRes.error) {
        logDiag('Lifecycle', 'Failed to sync Windows startup registration', { error: startupRes.error });
      }
    }

    quickActionController = new QuickActionController({
      getOverlayWindow: () =>
        quickActionWindow && !quickActionWindow.isDestroyed()
          ? {
              isDestroyed: () => quickActionWindow!.isDestroyed(),
              isVisible: () => quickActionWindow!.isVisible(),
              show: () => quickActionWindow!.show(),
              showInactive: () => focusProtectionService?.showInactive(quickActionWindow!) ?? quickActionWindow!.showInactive(),
              hide: () => quickActionWindow!.hide(),
              focus: () => quickActionWindow!.focus(),
              setHeight: (h) => {
                if (quickActionWindow && !quickActionWindow.isDestroyed()) {
                  const bounds = quickActionWindow.getBounds();
                  quickActionWindow.setBounds({ ...bounds, height: h }, false);
                }
              },
              positionForOpen: () => {
                if (quickActionWindow && !quickActionWindow.isDestroyed()) {
                  positionQuickActionWindow(quickActionWindow);
                }
              },
            }
          : null,
      getMainWindow: () => mainWindow,
      sendToMain: (event) => service.emitEvent(event),
      sendToOverlay: (event) => service.emitEvent(event),
      getSessionSnapshot: () => service.getSnapshot(),
      hasTranscriptText: () => service.getTranscriptText().trim().length > 0,
      getPendingScreenshot: () => screenContextManager.getPending(),
      getConfirmedScreenshot: () => screenContextManager.getConfirmed(),
      hasGeminiKey: () => Boolean(settingsService.getEffectiveGeminiKey()),
      getPrivacyFlags: () => {
        const p = settingsService.getPreferences().privacy;
        return { allowCloudAi: p.allowCloudAi, allowCloudScreenshots: p.allowCloudScreenshots };
      },
    });

    qaWin.on('show', () => quickActionController.syncVisibility(true));
    qaWin.on('hide', () => quickActionController.syncVisibility(false));
    qaWin.on('close', (event) => {
      if (!windowLifecycle.isQuitting() && mainWindow && !mainWindow.isDestroyed()) {
        event.preventDefault();
        qaWin.hide();
      }
    });
    qaWin.on('closed', () => {
      quickActionWindow = null;
      quickActionController?.syncVisibility(false);
    });

    configurePermissions(win);
    trackBounds(win);
    registerShortcuts(prefs);
    registerIpc(
      win,
      service,
      settingsService,
      systemAudioGate,
      suggestionService,
      screenCaptureService,
      screenContextManager,
      diagnosticsService,
      windowInvisibilityService,
      {
        library,
        decoyCursorService,
        quickActionWindow: qaWin,
        quickAction: quickActionController,
        startupService,
        focusProtection: focusProtectionService,
        inputRouter: inputRouterService,
        windowLifecycle,
        getDatabasePath: () => (repository instanceof SqliteSessionRepository ? repository.getFilePath() : null),
        flushDatabase: () => repository.flush?.(),
        onSettingsChanged: (before) => {
          const after = settingsService.getPreferences();
          if (JSON.stringify(before.shortcuts) !== JSON.stringify(after.shortcuts)) registerShortcuts(after);
          if (before.appearance.decoyCursor !== after.appearance.decoyCursor) {
            decoyCursorService?.setEnabled(after.appearance.decoyCursor ?? true);
          }
          quickActionController?.broadcastState();
        },
        setWindowMode: (mode) => {
          decoyCursorService?.hide();
          applyWindowMode(win, mode, settingsService.getPreferences().layout);
          focusProtectionService?.setKeepOnTop(win, settingsService.getPreferences().layout.alwaysOnTop);
        },
        setAlwaysOnTop: (value) => {
          setAlwaysOnTop(win, value);
          focusProtectionService?.setKeepOnTop(win, value);
        },
      },
    );

    win.webContents.on('render-process-gone', (_e, details) => {
      logDiag('Process:RendererGone', 'Renderer process gone', {
        reason: details.reason,
        exitCode: details.exitCode,
      });
      diagnosticsService?.recordError('RENDERER', `Renderer process terminated: ${details.reason}`);
      systemAudioGate.disarm();
      suggestionService?.cancel();
      void service?.stop();
      screenContextManager.clear();
      // Recover the UI instead of leaving a dead window on screen.
      if (details.reason !== 'clean-exit' && !win.isDestroyed()) win.webContents.reload();
    });

    win.on('closed', () => {
      mainWindow = null;
      if (quickActionWindow && !quickActionWindow.isDestroyed()) {
        quickActionWindow.destroy();
      }
      quickActionWindow = null;
    });
  });

  app.on('child-process-gone', (_e, details) => {
    logDiag('Process:ChildGone', 'Child process gone', {
      type: details.type,
      reason: details.reason,
      exitCode: details.exitCode,
      name: details.name,
    });
  });

  // Always release all audio, WebSocket, database and screen resources cleanly on shutdown.
  let isShuttingDown = false;
  app.on('before-quit', (event) => {
    if (isShuttingDown) return;
    event.preventDefault();
    isShuttingDown = true;
    windowLifecycle?.markQuitting();

    logDiag('Lifecycle', 'Graceful shutdown initiated: releasing all resources...');
    shortcutManager?.unregisterAll();
    globalShortcut.unregisterAll();
    if (quickActionWindow && !quickActionWindow.isDestroyed()) {
      try {
        quickActionWindow.destroy();
      } catch {}
      quickActionWindow = null;
    }
    systemAudioGate.disarm();
    suggestionService?.destroy();
    focusProtectionService?.destroy();
    windowInvisibilityService?.destroy();
    decoyCursorService?.destroy();
    screenContextManager.clear();

    void Promise.resolve(service?.stop())
      .catch((err) => console.warn('[Main] Error stopping session on quit', err))
      .then(() => {
        try {
          repository?.flush?.();
          repository?.close?.();
        } catch (err) {
          console.warn('[Main] Error closing repository on quit', err);
        }
      })
      .finally(() => {
        logDiag('Lifecycle', 'Cleanup finished. Exiting application.');
        app.exit(0);
      });
  });
  app.on('window-all-closed', () => app.quit());
}
