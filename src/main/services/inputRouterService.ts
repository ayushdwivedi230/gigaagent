import fs from 'node:fs';
import path from 'node:path';
import type { BrowserWindow } from 'electron';
import { logDiag } from './diagnosticsLogger';

function getElectronRuntime(): { app?: Electron.App; clipboard?: Electron.Clipboard; screen?: Electron.Screen } {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const electron = require('electron') as { app?: Electron.App; clipboard?: Electron.Clipboard };
    return electron && typeof electron === 'object' ? electron : {};
  } catch {
    return {};
  }
}

export interface NativeInputKeyEvent {
  key: string;
  text: string;
  vkCode: number;
  ctrl: boolean;
  shift: boolean;
  alt: boolean;
  clipboardText?: string;
}

export interface NativeInputAddon {
  setWindowInvisibility?(handle: Buffer, enable: boolean): boolean;
  startInputRouter(callback: (event: NativeInputKeyEvent) => void): boolean;
  stopInputRouter(): boolean;
  setInputRoutingEnabled(enable: boolean): boolean;
}

export const INPUT_ROUTER_CHANNELS = {
  setEnabled: 'inputRouter:setEnabled',
  copyText: 'inputRouter:copyText',
  stateChanged: 'inputRouter:stateChanged',
  keyEvent: 'inputRouter:keyEvent',
} as const;

function resolveAddonPath(): string | null {
  const candidates = [
    path.join(process.resourcesPath ?? '', 'app.asar.unpacked', 'out', 'native', 'window_invisibility.node'),
    path.join(process.resourcesPath ?? '', 'app.asar.unpacked', 'build', 'Release', 'window_invisibility.node'),
    path.join(process.resourcesPath ?? '', 'app.asar.unpacked', 'src', 'native', 'build', 'Release', 'window_invisibility.node'),
    path.join(__dirname, '../native/window_invisibility.node'),
    path.join(__dirname, '../../out/native/window_invisibility.node'),
    path.join(__dirname, '../../build/Release/window_invisibility.node'),
    path.join(__dirname, '../../src/native/build/Release/window_invisibility.node'),
    path.resolve(process.cwd(), 'out/native/window_invisibility.node'),
    path.resolve(process.cwd(), 'build/Release/window_invisibility.node'),
    path.resolve(process.cwd(), 'src/native/build/Release/window_invisibility.node'),
  ];

  for (const candidate of candidates) {
    const unpacked = candidate.replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);
    if (fs.existsSync(unpacked)) return unpacked;
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function loadNativeAddon(): NativeInputAddon | null {
  const addonPath = resolveAddonPath();
  if (!addonPath) {
    logDiag('InputRouter:Warn', 'Native window_invisibility.node binary not found');
    return null;
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require(addonPath) as NativeInputAddon;
  } catch (err) {
    logDiag('InputRouter:Error', 'Failed to load window_invisibility.node', {
      path: addonPath,
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

/**
 * Routes keyboard input from a non-activating Windows WH_KEYBOARD_LL hook to the renderer
 * so AskBar can accept typing, selection, copy, cut, and paste with zero OS focus changes.
 */
export class InputRouterService {
  private addon: NativeInputAddon | null;
  private win: BrowserWindow | null = null;
  private enabled = false;
  private started = false;
  private initialized = false;
  private answerShortcutTimer: ReturnType<typeof setInterval> | undefined;
  private readonly stateListeners = new Set<(enabled: boolean) => void>();
  private readonly runtime: { app?: Pick<Electron.App, 'on'>; clipboard?: Pick<Electron.Clipboard, 'readText'>; screen?: Pick<Electron.Screen, 'getCursorScreenPoint'> };

  constructor(
    addon?: NativeInputAddon | null,
    runtime?: { app?: Pick<Electron.App, 'on'>; clipboard?: Pick<Electron.Clipboard, 'readText'> },
  ) {
    this.addon = addon === undefined ? loadNativeAddon() : addon;
    this.runtime = runtime ?? getElectronRuntime();
  }

  init(win: BrowserWindow, onAnswerViewShortcut?: () => void): void {
    this.win = win;
    if (!this.addon) {
      this.addon = loadNativeAddon();
    }

    if (!this.started && this.addon) {
      try {
        this.started = Boolean(this.addon.startInputRouter((raw) => this.handleNativeKey(raw)));
        logDiag('InputRouter', 'Native WH_KEYBOARD_LL input router started', { started: this.started });
      } catch (err) {
        logDiag('InputRouter:Error', 'Failed to start native input router', {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    if (!this.initialized) {
      this.initialized = true;
      if (onAnswerViewShortcut) this.watchAnswerShortcut(win, onAnswerViewShortcut);
      win.on('hide', () => this.setEnabled(false));
      win.on('minimize', () => this.setEnabled(false));
      win.on('closed', () => {
        this.setEnabled(false);
        this.win = null;
      });
      this.runtime.app?.on('before-quit', () => this.stop());
      this.runtime.app?.on('will-quit', () => this.stop());
    }
  }

  isAvailable(): boolean {
    return Boolean(this.addon && this.started);
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  onStateChanged(listener: (enabled: boolean) => void): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  setEnabled(enabled: boolean): boolean {
    const next = Boolean(enabled);
    if (this.addon) {
      try {
        this.addon.setInputRoutingEnabled(next);
      } catch (err) {
        logDiag('InputRouter:Error', 'Failed to toggle native input routing', {
          enabled: next,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    if (this.enabled !== next) {
      this.enabled = next;
      this.emitStateChanged(next);
    }
    return this.enabled;
  }

  toggle(): boolean {
    return this.setEnabled(!this.enabled);
  }

  stop(): void {
    clearInterval(this.answerShortcutTimer);
    this.setEnabled(false);
    if (this.started && this.addon) {
      try {
        this.addon.stopInputRouter();
      } catch {}
      this.started = false;
    }
  }

  private watchAnswerShortcut(win: BrowserWindow, onPress: () => void): void {
    const screen = this.runtime.screen;
    if (process.platform !== 'win32' || !screen) return;

    try {
      const user32 = require('koffi').load('user32.dll');
      const keyState = user32.func('short __stdcall GetAsyncKeyState(int vKey)') as (key: number) => number;
      const down = (key: number): boolean => (keyState(key) & 0x8000) !== 0;
      let wasDown: boolean | undefined;

      // The overlay never takes OS keyboard focus. Observe only the two 3 keys
      // while the pointer is over GigaAgent, without intercepting system typing.
      this.answerShortcutTimer = setInterval(() => {
        if (win.isDestroyed()) {
          clearInterval(this.answerShortcutTimer);
          return;
        }
        if (this.enabled || !win.isVisible() || win.isMinimized()) {
          wasDown = undefined;
          return;
        }
        const { x, y } = screen.getCursorScreenPoint();
        const bounds = win.getBounds();
        if (x < bounds.x || y < bounds.y || x >= bounds.x + bounds.width || y >= bounds.y + bounds.height) {
          wasDown = undefined;
          return;
        }
        const held = down(0x33) || down(0x63);
        if (held && wasDown === false && ![0x10, 0x11, 0x12, 0x5b, 0x5c].some(down)) onPress();
        wasDown = held;
      }, 20);
    } catch {
      // The on-screen view toggle still works without the optional Windows shortcut.
    }
  }

  private emitStateChanged(enabled: boolean): void {
    if (this.win && !this.win.isDestroyed() && !this.win.webContents.isDestroyed()) {
      this.win.webContents.send(INPUT_ROUTER_CHANNELS.stateChanged, { enabled });
    }
    for (const listener of this.stateListeners) {
      try {
        listener(enabled);
      } catch {}
    }
  }

  private handleNativeKey(raw: NativeInputKeyEvent): void {
    const ev: NativeInputKeyEvent = { ...raw };

    if (ev.key === 'Escape') {
      this.setEnabled(false);
    } else if (ev.ctrl && ev.shift && ev.key.toLowerCase() === 'k') {
      this.setEnabled(false);
      return;
    } else if (ev.ctrl && !ev.alt && ev.key.toLowerCase() === 'v') {
      try {
        ev.clipboardText = this.runtime.clipboard?.readText() ?? '';
      } catch {
        ev.clipboardText = '';
      }
    }

    if (this.win && !this.win.isDestroyed() && !this.win.webContents.isDestroyed()) {
      this.win.webContents.send(INPUT_ROUTER_CHANNELS.keyEvent, ev);
    }
  }
}

export const inputRouterService = new InputRouterService();
