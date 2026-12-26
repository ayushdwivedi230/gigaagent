import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { applyVirtualKeyEvent } from '../src/renderer/src/components/virtualInput';
import { InputRouterService, type NativeInputAddon, type NativeInputKeyEvent } from '../src/main/services/inputRouterService';

test('applyVirtualKeyEvent handles typing, navigation, selection, copy/cut/paste, and submit', () => {
  let state = { value: '', selection: { anchor: 0, focus: 0 } };

  for (const ch of ['h', 'e', 'l', 'l', 'o']) {
    const res = applyVirtualKeyEvent(state.value, state.selection, {
      key: ch,
      text: ch,
      vkCode: ch.toUpperCase().charCodeAt(0),
      ctrl: false,
      shift: false,
      alt: false,
    });
    state = { value: res.value, selection: res.selection };
  }
  assert.equal(state.value, 'hello');
  assert.deepEqual(state.selection, { anchor: 5, focus: 5 });

  // ArrowLeft x2 + insert '-'
  for (let i = 0; i < 2; i++) {
    const res = applyVirtualKeyEvent(state.value, state.selection, {
      key: 'ArrowLeft',
      text: '',
      vkCode: 0x25,
      ctrl: false,
      shift: false,
      alt: false,
    });
    state = { value: res.value, selection: res.selection };
  }
  const ins = applyVirtualKeyEvent(state.value, state.selection, {
    key: '-',
    text: '-',
    vkCode: 0xbd,
    ctrl: false,
    shift: false,
    alt: false,
  });
  state = { value: ins.value, selection: ins.selection };
  assert.equal(state.value, 'hel-lo');

  // Ctrl+A + Ctrl+C
  const selAll = applyVirtualKeyEvent(state.value, state.selection, {
    key: 'a',
    text: '',
    vkCode: 0x41,
    ctrl: true,
    shift: false,
    alt: false,
  });
  assert.deepEqual(selAll.selection, { anchor: 0, focus: 6 });

  const copyRes = applyVirtualKeyEvent(selAll.value, selAll.selection, {
    key: 'c',
    text: '',
    vkCode: 0x43,
    ctrl: true,
    shift: false,
    alt: false,
  });
  assert.equal(copyRes.action, 'copy');
  assert.equal(copyRes.copiedText, 'hel-lo');

  // Ctrl+X clears selection and returns cut text
  const cutRes = applyVirtualKeyEvent(selAll.value, selAll.selection, {
    key: 'x',
    text: '',
    vkCode: 0x58,
    ctrl: true,
    shift: false,
    alt: false,
  });
  assert.equal(cutRes.action, 'copy');
  assert.equal(cutRes.copiedText, 'hel-lo');
  assert.equal(cutRes.value, '');

  // Ctrl+V pastes normalized text + Shift+Enter adds newline + Enter submits
  const pasteRes = applyVirtualKeyEvent(cutRes.value, cutRes.selection, {
    key: 'v',
    text: '',
    vkCode: 0x56,
    ctrl: true,
    shift: false,
    alt: false,
    clipboardText: 'line1\r\nline2',
  });
  assert.equal(pasteRes.value, 'line1\nline2');

  const nlRes = applyVirtualKeyEvent(pasteRes.value, pasteRes.selection, {
    key: 'Enter',
    text: '',
    vkCode: 0x0d,
    ctrl: false,
    shift: true,
    alt: false,
  });
  assert.equal(nlRes.value, 'line1\nline2\n');

  const enterRes = applyVirtualKeyEvent(nlRes.value, nlRes.selection, {
    key: 'Enter',
    text: '',
    vkCode: 0x0d,
    ctrl: false,
    shift: false,
    alt: false,
  });
  assert.equal(enterRes.action, 'submit');

  // Ctrl+S quick capture and Escape
  const saveRes = applyVirtualKeyEvent(nlRes.value, nlRes.selection, {
    key: 's',
    text: '',
    vkCode: 0x53,
    ctrl: true,
    shift: false,
    alt: false,
  });
  assert.equal(saveRes.action, 'quickCapture');
  assert.equal(saveRes.value, '');

  const escRes = applyVirtualKeyEvent('abc', { anchor: 3, focus: 3 }, {
    key: 'Escape',
    text: '',
    vkCode: 0x1b,
    ctrl: false,
    shift: false,
    alt: false,
  });
  assert.equal(escRes.action, 'escape');
});

test('InputRouterService routes Ctrl+V clipboard, disables on Escape/Ctrl+Shift+K/hide, and stops on quit', () => {
  const nativeCbRef: { fn: ((ev: NativeInputKeyEvent) => void) | null } = { fn: null };
  let routingEnabled = false;
  let stopped = false;

  const mockAddon: NativeInputAddon = {
    startInputRouter: (cb) => {
      nativeCbRef.fn = cb;
      return true;
    },
    stopInputRouter: () => {
      stopped = true;
      return true;
    },
    setInputRoutingEnabled: (enable) => {
      routingEnabled = enable;
      return true;
    },
  };

  const winHandlers: Record<string, () => void> = {};
  const appHandlers: Record<string, () => void> = {};
  const sent: Array<{ channel: string; payload: unknown }> = [];

  const mockWin = {
    isDestroyed: () => false,
    webContents: {
      isDestroyed: () => false,
      send: (channel: string, payload: unknown) => {
        sent.push({ channel, payload });
      },
    },
    on: (event: string, cb: () => void) => {
      winHandlers[event] = cb;
    },
  } as unknown as Electron.BrowserWindow;

  const svc = new InputRouterService(mockAddon, {
    app: {
      on: ((event: string, cb: () => void) => {
        appHandlers[event] = cb;
      }) as unknown as Electron.App['on'],
    },
    clipboard: { readText: () => 'pasted-secret' },
  });

  svc.init(mockWin);
  assert.equal(svc.isAvailable(), true);

  svc.setEnabled(true);
  assert.equal(routingEnabled, true);
  assert.equal(svc.isEnabled(), true);

  // Ctrl+V attaches clipboardText
  nativeCbRef.fn?.({ key: 'v', text: '', vkCode: 0x56, ctrl: true, shift: false, alt: false });
  const lastKeyMsg = sent.at(-1);
  assert.equal(lastKeyMsg?.channel, 'inputRouter:keyEvent');
  assert.equal((lastKeyMsg?.payload as NativeInputKeyEvent).clipboardText, 'pasted-secret');

  // Escape disables routing immediately
  nativeCbRef.fn?.({ key: 'Escape', text: '', vkCode: 0x1b, ctrl: false, shift: false, alt: false });
  assert.equal(svc.isEnabled(), false);
  assert.equal(routingEnabled, false);

  // Ctrl+Shift+K turns off without forwarding key
  svc.setEnabled(true);
  const countBeforeToggle = sent.length;
  nativeCbRef.fn?.({ key: 'K', text: '', vkCode: 0x4b, ctrl: true, shift: true, alt: false });
  assert.equal(svc.isEnabled(), false);
  assert.equal(sent.length, countBeforeToggle + 1); // only stateChanged emitted

  // hide disables routing; before-quit calls stopInputRouter
  svc.setEnabled(true);
  winHandlers.hide?.();
  assert.equal(svc.isEnabled(), false);

  appHandlers['before-quit']?.();
  assert.equal(stopped, true);
});

test('Question input uses a native textarea without system-level key routing', () => {
  const repoRoot = path.resolve(__dirname, '..');
  const askBarSrc = fs.readFileSync(path.join(repoRoot, 'src', 'renderer', 'src', 'components', 'AskBar.tsx'), 'utf8');
  const appSrc = fs.readFileSync(path.join(repoRoot, 'src', 'renderer', 'src', 'App.tsx'), 'utf8');
  assert.doesNotMatch(askBarSrc, /\.focus\(/);
  assert.match(askBarSrc, /<textarea\b/);
  assert.doesNotMatch(askBarSrc, /inputRouter\.setEnabled|onKeyEvent/);
  assert.match(askBarSrc, /e\.nativeEvent\.isComposing/);
  assert.doesNotMatch(appSrc, /enterTypingMode|exitTypingMode|Alt\+Click/);
});


test('Visible practice workspace reserves Enter for reviewed questions and gives answers the full content area', () => {
  const source = fs.readFileSync(path.join(path.resolve(__dirname, '..'), 'src', 'renderer', 'src', 'App.tsx'), 'utf8');
  assert.match(source, /Question ready - press Enter/);
  assert.match(source, /!document\.hasFocus\(\)/);
  assert.match(source, /event\.isComposing/);
  assert.match(source, /!answerFocused && <section className="question-workspace"/);
  assert.match(source, /<main className="answer-focus">/);
  assert.match(source, /Back to workspace/);
});
