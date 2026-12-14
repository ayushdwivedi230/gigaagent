import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { WindowLifecycleController } from '../src/main/services/windowLifecycle';
import type { ManagedWindowLike } from '../src/main/services/windowLifecycle';
import { ShortcutManager } from '../src/main/services/shortcutManager';
import { DEFAULT_PREFERENCES } from '@shared/settings';

function createFakeWindow(): {
  win: ManagedWindowLike;
  calls: string[];
  state: { visible: boolean; focused: boolean; minimized: boolean; skipTaskbar: boolean; alwaysOnTop: boolean; alwaysOnTopLevel?: string; focusable: boolean };
} {
  const state = {
    visible: true,
    focused: false,
    minimized: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    alwaysOnTopLevel: 'screen-saver',
    focusable: false,
  };
  const calls: string[] = [];

  const win: ManagedWindowLike = {
    isDestroyed: () => false,
    isVisible: () => state.visible,
    isFocused: () => state.focused,
    isMinimized: () => state.minimized,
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
    minimize: () => {
      state.minimized = true;
      state.focused = false;
      calls.push('minimize');
    },
    restore: () => {
      state.minimized = false;
      state.visible = true;
      calls.push('restore');
    },
    focus: () => {
      state.focused = true;
      calls.push('focus');
    },
    setFocusable: (focusable: boolean) => {
      state.focusable = focusable;
      calls.push(`setFocusable:${focusable}`);
    },
    close: () => {
      calls.push('close');
    },
    destroy: () => {
      calls.push('destroy');
    },
    setSkipTaskbar: (skip: boolean) => {
      state.skipTaskbar = skip;
      calls.push(`setSkipTaskbar:${skip}`);
    },
    setAlwaysOnTop: (flag: boolean, level?: 'normal' | 'floating' | 'screen-saver') => {
      state.alwaysOnTop = flag;
      state.alwaysOnTopLevel = level ?? 'normal';
      calls.push(`setAlwaysOnTop:${flag}:${state.alwaysOnTopLevel}`);
    },
  };

  return { win, calls, state };
}

test('skipTaskbar, alwaysOnTop (screen-saver), and non-focus-stealing showInactive are preserved across show, hide, minimize, and restore', () => {
  const main = createFakeWindow();
  const qa = createFakeWindow();
  let mode: 'compact' | 'expanded' = 'compact';
  let alwaysOnTopPref = true;
  let quitCalls = 0;

  const lc = new WindowLifecycleController({
    getMainWindow: () => main.win,
    getQuickActionWindow: () => qa.win,
    getWindowMode: () => mode,
    getAlwaysOnTopPref: () => alwaysOnTopPref,
    quitApp: () => {
      quitCalls++;
    },
    platform: 'win32',
  });

  // Hide never quits and keeps skipTaskbar true
  lc.hide();
  assert.equal(main.state.visible, false);
  assert.equal(main.state.skipTaskbar, true);
  assert.equal(quitCalls, 0);

  // Show uses showInactive (never steals OS focus), keeps skipTaskbar true & screen-saver level
  lc.show();
  assert.equal(main.state.visible, true);
  assert.equal(main.state.focused, false);
  assert.equal(main.state.focusable, false);
  assert.equal(main.state.skipTaskbar, true);
  assert.equal(main.state.alwaysOnTop, true);
  assert.equal(main.state.alwaysOnTopLevel, 'screen-saver');
  assert.ok(main.calls.includes('showInactive'));
  assert.ok(!main.calls.includes('focus'));

  // Minimize and restore keep skipTaskbar true without stealing focus
  lc.minimize();
  assert.equal(main.state.minimized, true);
  assert.equal(main.state.skipTaskbar, true);
  assert.equal(quitCalls, 0);

  lc.restore();
  assert.equal(main.state.minimized, false);
  assert.equal(main.state.visible, true);
  assert.equal(main.state.focused, false);
  assert.equal(main.state.skipTaskbar, true);

  // Expanded mode still honors alwaysOnTopPref and keeps skipTaskbar true
  mode = 'expanded';
  lc.show();
  assert.equal(main.state.alwaysOnTop, true);
  assert.equal(main.state.skipTaskbar, true);

  alwaysOnTopPref = false;
  lc.show();
  assert.equal(main.state.alwaysOnTop, false);
  assert.equal(main.state.skipTaskbar, true);
});

test('global shortcut toggles hidden/minimized window without terminating app and rejects single letters', () => {
  const main = createFakeWindow();
  let quitCalls = 0;
  const lc = new WindowLifecycleController({
    getMainWindow: () => main.win,
    getWindowMode: () => 'compact',
    getAlwaysOnTopPref: () => true,
    quitApp: () => {
      quitCalls++;
    },
    platform: 'win32',
  });

  const registered = new Map<string, () => void>();
  const sm = new ShortcutManager({
    api: {
      register: (accel, cb) => {
        registered.set(accel, cb);
        return true;
      },
      unregisterAll: () => {
        registered.clear();
      },
    },
  });

  sm.registerAll([
    {
      key: 'toggleWindow',
      accelerator: DEFAULT_PREFERENCES.shortcuts.toggleWindow,
      label: 'Show / hide GigaAgent',
      onTrigger: () => {
        lc.toggleVisibility();
      },
    },
    {
      key: 'quickAsk',
      accelerator: 'k',
      label: 'Unsafe bare letter',
      onTrigger: () => {},
    },
  ]);

  assert.equal(registered.has(DEFAULT_PREFERENCES.shortcuts.toggleWindow), true);
  assert.equal(registered.has('k'), false);

  // Visible & focused -> toggles hidden without quitting
  registered.get(DEFAULT_PREFERENCES.shortcuts.toggleWindow)!();
  assert.equal(main.state.visible, false);
  assert.equal(quitCalls, 0);

  // Hidden -> shortcut still fires and restores visibility via showInactive without stealing OS focus
  registered.get(DEFAULT_PREFERENCES.shortcuts.toggleWindow)!();
  assert.equal(main.state.visible, true);
  assert.equal(main.state.focused, false);
  assert.equal(main.state.skipTaskbar, true);
  assert.equal(quitCalls, 0);

  // Intentional exit destroys auxiliary overlay and quits cleanly
  sm.unregisterAll();
  assert.equal(registered.size, 0);
});

test('intentional exitApplication destroys auxiliary window and triggers quitApp', () => {
  const main = createFakeWindow();
  const qa = createFakeWindow();
  let quitCalls = 0;

  const lc = new WindowLifecycleController({
    getMainWindow: () => main.win,
    getQuickActionWindow: () => qa.win,
    getWindowMode: () => 'compact',
    getAlwaysOnTopPref: () => true,
    quitApp: () => {
      quitCalls++;
    },
    platform: 'win32',
  });

  assert.equal(lc.isQuitting(), false);
  lc.exitApplication();
  assert.equal(lc.isQuitting(), true);
  assert.equal(quitCalls, 1);
  assert.ok(qa.calls.includes('destroy'));

  // Idempotent if called twice
  lc.exitApplication();
  assert.equal(quitCalls, 1);
});

test('window.ts configures skipTaskbar: true and codebase creates no Tray instance', () => {
  const windowSrc = fs.readFileSync(path.resolve(__dirname, '../src/main/window.ts'), 'utf8');
  assert.match(windowSrc, /skipTaskbar:\s*true/);
  assert.match(windowSrc, /win\.setSkipTaskbar\(true\)/);

  const indexSrc = fs.readFileSync(path.resolve(__dirname, '../src/main/index.ts'), 'utf8');
  assert.doesNotMatch(indexSrc, /\bnew\s+Tray\s*\(/);
});
