import type {
  QuickActionCommand,
  QuickActionFeedback,
  QuickActionOverlayState,
  QuickActionUiReport,
  ScreenshotData,
  SessionEvent,
  SessionSnapshot,
} from '@shared/types';

export interface OverlayWindowAdapter {
  isDestroyed(): boolean;
  isVisible(): boolean;
  show(): void;
  showInactive?(): void;
  hide(): void;
  focus(): void;
  setHeight?(height: number): void;
  positionForOpen?(): void;
}

export interface MainWindowAdapter {
  isDestroyed(): boolean;
  isVisible(): boolean;
  isMinimized(): boolean;
  restore(): void;
  showInactive(): void;
  show(): void;
  focus(): void;
}

export interface QuickActionControllerDeps {
  getOverlayWindow: () => OverlayWindowAdapter | null;
  getMainWindow: () => MainWindowAdapter | null;
  sendToMain: (event: SessionEvent) => void;
  sendToOverlay: (event: SessionEvent) => void;
  getSessionSnapshot: () => SessionSnapshot;
  hasTranscriptText: () => boolean;
  getPendingScreenshot: () => ScreenshotData | null;
  getConfirmedScreenshot: () => ScreenshotData | null;
  hasGeminiKey: () => boolean;
  getPrivacyFlags: () => { allowCloudAi: boolean; allowCloudScreenshots: boolean };
}

/**
 * Coordinates the Quick Action floating overlay window and relays commands to the
 * main GigaAgent pipeline without duplicating AI, audio, or screen capture services.
 */
export class QuickActionController {
  private readonly deps: QuickActionControllerDeps;
  private isGenerating = false;
  private isCapturingScreen = false;
  private hasRendererTranscript = false;
  private feedback: QuickActionFeedback | null = null;
  private open = false;

  constructor(deps: QuickActionControllerDeps) {
    this.deps = deps;
  }

  getState(): QuickActionOverlayState {
    const snap = this.deps.getSessionSnapshot();
    const privacy = this.deps.getPrivacyFlags();
    return {
      open: this.open,
      isGenerating: this.isGenerating,
      isCapturingScreen: this.isCapturingScreen,
      voiceStatus: snap.status,
      voiceSource: snap.activeSession?.source ?? null,
      voicePaused: Boolean(snap.paused),
      pendingScreenshot: this.deps.getPendingScreenshot(),
      hasConfirmedScreenshot: Boolean(this.deps.getConfirmedScreenshot()),
      hasTranscriptContext: this.hasRendererTranscript || this.deps.hasTranscriptText(),
      hasGeminiKey: this.deps.hasGeminiKey(),
      allowCloudAi: privacy.allowCloudAi,
      allowCloudScreenshots: privacy.allowCloudScreenshots,
      feedback: this.feedback,
    };
  }

  broadcastState(): void {
    this.deps.sendToOverlay({ type: 'quick-action-overlay', state: this.getState() });
  }

  toggleOverlay(): boolean {
    const win = this.deps.getOverlayWindow();
    if (!win || win.isDestroyed()) return false;
    if (this.open || win.isVisible()) {
      this.hideOverlay();
      return false;
    }
    this.openOverlay();
    return true;
  }

  openOverlay(): void {
    const win = this.deps.getOverlayWindow();
    if (!win || win.isDestroyed()) return;
    this.open = true;
    win.positionForOpen?.();
    if (typeof win.showInactive === 'function') {
      win.showInactive();
    } else {
      win.show();
    }
    this.deps.sendToOverlay({ type: 'quick-action-opened' });
    this.broadcastState();
  }

  hideOverlay(): void {
    const win = this.deps.getOverlayWindow();
    this.open = false;
    if (win && !win.isDestroyed() && win.isVisible()) {
      win.hide();
    }
    this.broadcastState();
  }

  syncVisibility(visible: boolean): void {
    if (this.open === visible) return;
    this.open = visible;
    this.broadcastState();
  }

  setHeight(height: number): void {
    const win = this.deps.getOverlayWindow();
    if (win && !win.isDestroyed()) {
      win.setHeight?.(height);
    }
  }

  showMainWindow(_keepOverlayFocus = false): void {
    const main = this.deps.getMainWindow();
    if (!main || main.isDestroyed()) return;
    if (main.isMinimized()) main.restore();
    main.showInactive();
  }

  trigger(command: QuickActionCommand): { accepted: boolean } {
    if (command === 'ask-ai' && this.isGenerating) {
      this.feedback = { kind: 'info', text: 'Answer generation is already in progress. Press Esc to cancel.', at: Date.now() };
      this.broadcastState();
      return { accepted: false };
    }
    if (command === 'capture-screen' && this.isCapturingScreen) {
      return { accepted: false };
    }

    if (command === 'ask-ai') {
      this.feedback = { kind: 'info', text: 'Preparing AI response…', at: Date.now() };
      this.broadcastState();
    } else if (command === 'capture-screen') {
      this.feedback = { kind: 'info', text: 'Capturing screen…', at: Date.now() };
      this.broadcastState();
    } else if (command === 'toggle-voice') {
      const status = this.deps.getSessionSnapshot().status;
      if (status === 'starting' || status === 'stopping') {
        return { accepted: false };
      }
      this.feedback = {
        kind: 'info',
        text: status === 'active' ? 'Stopping voice capture…' : 'Starting microphone capture…',
        at: Date.now(),
      };
      this.broadcastState();
    } else if (command === 'confirm-screen') {
      this.feedback = { kind: 'info', text: 'Analyzing screenshot with Gemini Vision…', at: Date.now() };
      this.broadcastState();
    } else if (command === 'discard-screen') {
      this.feedback = { kind: 'info', text: 'Pending screenshot discarded.', at: Date.now() };
      this.broadcastState();
    } else if (command === 'cancel') {
      if (this.isGenerating) {
        this.feedback = { kind: 'info', text: 'Cancelled pending AI request.', at: Date.now() };
      }
      this.broadcastState();
    }

    this.deps.sendToMain({ type: 'quick-action', command });
    return { accepted: true };
  }

  reportUiState(report: QuickActionUiReport): void {
    this.isGenerating = report.isGenerating;
    this.isCapturingScreen = report.isCapturingScreen;
    this.hasRendererTranscript = report.hasTranscriptContext;
    if (report.feedback !== undefined) {
      this.feedback = report.feedback;
    }
    this.broadcastState();
  }
}
