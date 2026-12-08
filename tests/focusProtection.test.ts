import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import {
  FocusProtectionService,
  GTK_LAYER_SHELL_KEYBOARD_MODE_NONE,
  GTK_LAYER_SHELL_LAYER_OVERLAY,
  MA_NOACTIVATE,
  NS_WINDOW_STYLE_MASK_NONACTIVATING_PANEL,
  WS_EX_NOACTIVATE,
  WS_EX_TOOLWINDOW,
  WS_EX_TOPMOST,
} from '../src/main/services/focusProtectionService';
import type { FocusWindowLike, NativeFocusBackend } from '../src/main/services/focusProtectionService';
import { DEFAULT_PREFERENCES } from '@shared/settings';

function makeMockFocusWindow(handleNum: bigint): {
  win: FocusWindowLike;
  emitter: EventEmitter;
  calls: string[];
  state: { visible: boolean; focused: boolean; focusable: boolean; skipTaskbar: boolean; alwaysOnTop: boolean; level: string };
} {
  const emitter = new EventEmitter();
  const calls: string[] = [];
  const state = {
    visible: false,
    focused: false,
    focusable: true,
    skipTaskbar: false,
    alwaysOnTop: false,
    level: 'normal',
  };
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64LE(handleNum, 0);

  const win: FocusWindowLike = {
    isDestroyed: () => false,
    isVisible: () => state.visible,
    isFocused: () => state.focused,
    isMinimized: () => false,
    show: () => {
      state.visible = true;
      calls.push('show');
    },
    showInactive: () => {
      state.visible = true;
      calls.push('showInactive');
    },
    hide: () => {
      state.visible = false;
      state.focused = false;
      calls.push('hide');
    },
    focus: () => {
      state.focused = true;
      calls.push('focus');
    },
    blur: () => {
      state.focused = false;
      calls.push('blur');
    },
    setFocusable: (f: boolean) => {
      state.focusable = f;
      calls.push(`setFocusable:${f}`);
    },
    setAlwaysOnTop: (flag: boolean, level = 'normal') => {
      state.alwaysOnTop = flag;
      state.level = level;
      calls.push(`setAlwaysOnTop:${flag}:${level}`);
    },
    setSkipTaskbar: (skip: boolean) => {
      state.skipTaskbar = skip;
      calls.push(`setSkipTaskbar:${skip}`);
    },
    getNativeWindowHandle: () => buf,
    on: (evt, fn) => emitter.on(evt, fn),
    once: (evt, fn) => emitter.once(evt, fn),
    removeListener: (evt, fn) => emitter.removeListener(evt, fn),
  };

  return { win, emitter, calls, state };
}

function makeMockBackend(foregroundHwnd: bigint): {
  backend: NativeFocusBackend;
  log: string[];
  restoredHandles: bigint[];
  passiveByHandle: Map<bigint, boolean>;
} {
  const log: string[] = [];
  const restoredHandles: bigint[] = [];
  const passiveByHandle = new Map<bigint, boolean>();

  const backend: NativeFocusBackend = {
    name: 'mock-native',
    available: true,
    detail: 'mock native backend',
    attachWindow: (handle, opts) => {
      passiveByHandle.set(handle, opts.passive);
      log.push(`attach:${handle}:${opts.passive}:${opts.keepOnTop}`);
      return true;
    },
    detachWindow: (handle) => {
      passiveByHandle.delete(handle);
      log.push(`detach:${handle}`);
    },
    setPassive: (handle, passive, keepOnTop) => {
      passiveByHandle.set(handle, passive);
      log.push(`setPassive:${handle}:${passive}:${keepOnTop}`);
      return true;
    },
    showNoActivate: (handle, keepOnTop) => {
      log.push(`showNoActivate:${handle}:${keepOnTop}`);
      return true;
    },
    captureForegroundWindow: (exclude) => {
      log.push('captureForeground');
      return exclude.has(foregroundHwnd) ? null : foregroundHwnd;
    },
    restoreForegroundWindow: (target) => {
      restoredHandles.push(target);
      log.push(`restoreForeground:${target}`);
      return true;
    },
  };

  return { backend, log, restoredHandles, passiveByHandle };
}

test('FocusProtectionService starts in non-activating passive mode and preserves background focus', () => {
  const chromeHandle = 0xfeedbeefn;
  const gigaHandle = 0x11223344n;
  const { win, state, calls, emitter } = makeMockFocusWindow(gigaHandle);
  const { backend, passiveByHandle, log } = makeMockBackend(chromeHandle);

  const svc = new FocusProtectionService({ platform: 'win32', backend });
  svc.attach(win, { keepOnTop: true });

  assert.equal(svc.isTypingMode(), false);
  assert.equal(state.focusable, false);
  assert.equal(state.skipTaskbar, true);
  assert.equal(state.alwaysOnTop, true);
  assert.equal(state.level, 'screen-saver');
  assert.equal(passiveByHandle.get(gigaHandle), true);

  svc.showInactive(win);
  assert.equal(state.visible, true);
  assert.equal(state.focused, false);
  assert.ok(calls.includes('showInactive'));
  assert.ok(!calls.includes('focus'));
  assert.ok(log.some((entry) => entry.startsWith(`showNoActivate:${gigaHandle}`)));

  // Closed cleans up native hook
  emitter.emit('closed');
  assert.ok(log.includes(`detach:${gigaHandle}`));
});

test('FocusProtectionService two-mode typing flow captures and restores OS foreground window on exit', () => {
  const chromeHandle = 0xabcdef01n;
  const gigaHandle = 0x99887766n;
  const { win, state, emitter } = makeMockFocusWindow(gigaHandle);
  const { backend, restoredHandles, passiveByHandle } = makeMockBackend(chromeHandle);
  const events: boolean[] = [];

  const svc = new FocusProtectionService({
    platform: 'win32',
    backend,
    onTypingChange: (active) => events.push(active),
  });
  svc.attach(win, { keepOnTop: true });

  // Enter On-Demand Typing Mode
  assert.equal(svc.enterTypingMode(win), true);
  assert.equal(svc.isTypingMode(), true);
  assert.equal(state.focusable, true);
  assert.equal(state.focused, true);
  assert.equal(passiveByHandle.get(gigaHandle), false);
  assert.equal(svc.getStatus().hasSavedForeground, true);

  // Exit Typing Mode -> restores passive flags + restores Chrome foreground handle
  assert.equal(svc.exitTypingMode(win), true);
  assert.equal(svc.isTypingMode(), false);
  assert.equal(state.focusable, false);
  assert.equal(state.focused, false);
  assert.equal(passiveByHandle.get(gigaHandle), true);
  assert.deepEqual(restoredHandles, [chromeHandle]);
  assert.deepEqual(events, [true, false]);

  // If user clicks outside while in typing mode, blur disarms passive flags without overriding clicked app
  svc.enterTypingMode(win);
  assert.equal(svc.isTypingMode(), true);
  emitter.emit('blur');
  assert.equal(svc.isTypingMode(), false);
  assert.equal(state.focusable, false);
  assert.equal(passiveByHandle.get(gigaHandle), true);
  // Still only 1 programmatic restore (from explicit exitTypingMode, NOT from external blur)
  assert.equal(restoredHandles.length, 1);
});

test('Window focus undetection invariants: Electron config, Win32/macOS/Linux constants, and Focus Input shortcut', () => {
  const windowSrc = fs.readFileSync(path.resolve(__dirname, '../src/main/window.ts'), 'utf8');
  assert.match(windowSrc, /focusable:\s*false/);
  assert.match(windowSrc, /showInactive\(\)/);
  assert.match(windowSrc, /screen-saver/);
  assert.doesNotMatch(windowSrc, /win\.show\(\)/);
  assert.doesNotMatch(windowSrc, /win\.focus\(\)/);

  assert.equal(WS_EX_NOACTIVATE, 0x08000000);
  assert.equal(WS_EX_TOOLWINDOW, 0x00000080);
  assert.equal(WS_EX_TOPMOST, 0x00000008);
  assert.equal(MA_NOACTIVATE, 3);
  assert.equal(NS_WINDOW_STYLE_MASK_NONACTIVATING_PANEL, 128);
  assert.equal(GTK_LAYER_SHELL_LAYER_OVERLAY, 3);
  assert.equal(GTK_LAYER_SHELL_KEYBOARD_MODE_NONE, 0);

  assert.equal(DEFAULT_PREFERENCES.shortcuts.focusInput, 'CommandOrControl+Shift+I');
});
