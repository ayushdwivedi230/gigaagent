import type { WindowMode } from '@shared/types';
import type { FocusWindowLike } from './focusProtectionService';

export interface ManagedWindowLike extends Partial<Pick<FocusWindowLike, 'setFocusable' | 'blur' | 'getNativeWindowHandle'>> {
  isDestroyed(): boolean;
  isVisible(): boolean;
  isFocused(): boolean;
  isMinimized(): boolean;
  show(): void;
  showInactive?(): void;
  hide(): void;
  minimize(): void;
  restore(): void;
  focus(): void;
  close(): void;
  destroy?(): void;
  setSkipTaskbar(skip: boolean): void;
  setAlwaysOnTop(flag: boolean, level?: 'normal' | 'floating' | 'screen-saver'): void;
}

export interface FocusProtectionAdapter {
  isTypingMode(): boolean;
  showInactive(win: ManagedWindowLike): void;
  setKeepOnTop(win: ManagedWindowLike, keepOnTop: boolean): void;
  exitTypingMode(win?: ManagedWindowLike | null): boolean;
}

export interface WindowLifecycleDeps {
  getMainWindow: () => ManagedWindowLike | null;
  getQuickActionWindow?: () => ManagedWindowLike | null;
  getWindowMode: () => WindowMode;
  getAlwaysOnTopPref: () => boolean;
  quitApp: () => void;
  platform?: string;
  focusProtection?: FocusProtectionAdapter;
}

/**
 * Coordinates floating window visibility (skipTaskbar, alwaysOnTop, showInactive/hide/minimize/restore)
 * and intentional application exit so showing or interacting with the overlay never steals OS foreground focus
 * unless explicit On-Demand Typing Mode is active.
 */
export class WindowLifecycleController {
  private readonly deps: WindowLifecycleDeps;
  private quitting = false;

  constructor(deps: WindowLifecycleDeps) {
    this.deps = deps;
  }

  isQuitting(): boolean {
    return this.quitting;
  }

  markQuitting(): void {
    this.quitting = true;
  }

  show(): void {
    const win = this.deps.getMainWindow();
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.setSkipTaskbar(true);
    this.syncAlwaysOnTop(win);

    if (this.deps.focusProtection?.isTypingMode()) {
      win.show();
      win.focus();
    } else if (this.deps.focusProtection) {
      this.deps.focusProtection.showInactive(win);
    } else if (typeof win.showInactive === 'function') {
      win.setFocusable?.(false);
      win.showInactive();
    } else {
      win.show();
    }
  }

  hide(): void {
    const win = this.deps.getMainWindow();
    if (!win || win.isDestroyed()) return;
    if (this.deps.focusProtection?.isTypingMode()) {
      this.deps.focusProtection.exitTypingMode(win);
    }
    win.setSkipTaskbar(true);
    win.hide();
  }

  minimize(): void {
    const win = this.deps.getMainWindow();
    if (!win || win.isDestroyed()) return;
    if (this.deps.focusProtection?.isTypingMode()) {
      this.deps.focusProtection.exitTypingMode(win);
    }
    win.setSkipTaskbar(true);
    win.minimize();
  }

  restore(): void {
    const win = this.deps.getMainWindow();
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.setSkipTaskbar(true);
    this.syncAlwaysOnTop(win);

    if (this.deps.focusProtection?.isTypingMode()) {
      win.show();
      win.focus();
    } else if (this.deps.focusProtection) {
      this.deps.focusProtection.showInactive(win);
    } else if (typeof win.showInactive === 'function') {
      win.setFocusable?.(false);
      win.showInactive();
    } else {
      win.show();
    }
  }

  toggleVisibility(): boolean {
    const win = this.deps.getMainWindow();
    if (!win || win.isDestroyed()) return false;
    // In non-activating passive mode, the overlay never holds OS focus, so visibility + !minimized determines toggle state.
    if (win.isVisible() && !win.isMinimized()) {
      this.hide();
      return false;
    }
    this.show();
    return true;
  }

  /** Intentionally exits the entire application and tears down auxiliary windows. */
  exitApplication(): void {
    if (this.quitting) return;
    this.quitting = true;
    if (this.deps.focusProtection?.isTypingMode()) {
      this.deps.focusProtection.exitTypingMode(this.deps.getMainWindow());
    }
    const qa = this.deps.getQuickActionWindow?.();
    if (qa && !qa.isDestroyed()) {
      try {
        qa.destroy?.();
      } catch {}
    }
    this.deps.quitApp();
  }

  private syncAlwaysOnTop(win: ManagedWindowLike): void {
    const shouldFloat = this.deps.getWindowMode() === 'compact' && this.deps.getAlwaysOnTopPref();
    if (this.deps.focusProtection) {
      this.deps.focusProtection.setKeepOnTop(win, shouldFloat);
    } else {
      win.setAlwaysOnTop(shouldFloat, shouldFloat ? 'screen-saver' : 'normal');
    }
  }
}
