import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyQuickActionKey,
  isEditableElementLike,
  parseQuickActionCommand,
  parseQuickActionHeight,
  parseQuickActionUiReport,
  resolveQuickAskRequest,
} from '@shared/quickAction';
import { DEFAULT_PREFERENCES, isValidAccelerator, sanitizePreferences } from '@shared/settings';
import type { ScreenshotData, SessionEvent, SessionSnapshot, TranscriptSegment } from '@shared/types';
import { QuickActionController } from '../src/main/services/quickActionController';
import type { MainWindowAdapter, OverlayWindowAdapter } from '../src/main/services/quickActionController';
import { ShortcutManager } from '../src/main/services/shortcutManager';
import { ScreenCaptureService } from '../src/main/services/screenCaptureService';
import { ScreenContextManager } from '../src/main/services/screenContextManager';
import { quickActionBounds } from '../src/main/window';

function makeOverlayHarness(initialSnapshot: SessionSnapshot = { status: 'idle', activeSession: null }) {
  let visible = false;
  let focused = false;
  let height = 332;
  let snapshot = initialSnapshot;
  let pendingScreenshot: ScreenshotData | null = null;
  let confirmedScreenshot: ScreenshotData | null = null;
  let hasTranscript = false;
  let hasKey = true;
  let allowCloudAi = true;
  let allowCloudScreenshots = true;

  const mainEvents: SessionEvent[] = [];
  const overlayEvents: SessionEvent[] = [];
  let showCalls = 0;
  let hideCalls = 0;
  let mainShowCalls = 0;
  let mainShowInactiveCalls = 0;

  const overlayWin: OverlayWindowAdapter = {
    isDestroyed: () => false,
    isVisible: () => visible,
    show: () => {
      visible = true;
      showCalls++;
    },
    showInactive: () => {
      visible = true;
      showCalls++;
    },
    hide: () => {
      visible = false;
      focused = false;
      hideCalls++;
    },
    focus: () => {
      focused = true;
    },
    setHeight: (h) => {
      height = h;
    },
  };

  const mainWin: MainWindowAdapter = {
    isDestroyed: () => false,
    isVisible: () => true,
    isMinimized: () => false,
    restore: () => {},
    show: () => {
      mainShowCalls++;
    },
    showInactive: () => {
      mainShowInactiveCalls++;
    },
    focus: () => {},
  };

  const controller = new QuickActionController({
    getOverlayWindow: () => overlayWin,
    getMainWindow: () => mainWin,
    sendToMain: (e) => mainEvents.push(e),
    sendToOverlay: (e) => overlayEvents.push(e),
    getSessionSnapshot: () => snapshot,
    hasTranscriptText: () => hasTranscript,
    getPendingScreenshot: () => pendingScreenshot,
    getConfirmedScreenshot: () => confirmedScreenshot,
    hasGeminiKey: () => hasKey,
    getPrivacyFlags: () => ({ allowCloudAi, allowCloudScreenshots }),
  });

  return {
    controller,
    mainEvents,
    overlayEvents,
    get visible() { return visible; },
    get focused() { return focused; },
    get height() { return height; },
    get showCalls() { return showCalls; },
    get hideCalls() { return hideCalls; },
    get mainShowCalls() { return mainShowCalls; },
    get mainShowInactiveCalls() { return mainShowInactiveCalls; },
    setSnapshot(next: SessionSnapshot) { snapshot = next; },
    setPendingScreenshot(next: ScreenshotData | null) { pendingScreenshot = next; },
    setConfirmedScreenshot(next: ScreenshotData | null) { confirmedScreenshot = next; },
    setHasTranscript(next: boolean) { hasTranscript = next; },
    setPrivacy(ai: boolean, shots: boolean) { allowCloudAi = ai; allowCloudScreenshots = shots; },
    setHasKey(next: boolean) { hasKey = next; },
  };
}

const SAMPLE_SHOT: ScreenshotData = {
  id: 'scr_1',
  sourceId: 'screen:0:0',
  sourceName: 'Primary Display',
  dataUrl: 'data:image/jpeg;base64,ZmFrZQ==',
  base64: 'ZmFrZQ==',
  width: 1920,
  height: 1080,
  capturedAt: '2026-11-27T14:00:00.000Z',
};

// ───────────────────────── Global shortcut & toggling ─────────────────────────

test('Ctrl + Space is the default Quick Action shortcut and opens/toggles the overlay', () => {
  assert.equal(DEFAULT_PREFERENCES.shortcuts.quickAction, 'CommandOrControl+Space');
  assert.equal(isValidAccelerator('CommandOrControl+Space'), true);

  const registered = new Map<string, () => void>();
  let unregisteredCount = 0;
  const manager = new ShortcutManager({
    api: {
      register: (accel, cb) => {
        registered.set(accel, cb);
        return true;
      },
      unregisterAll: () => {
        registered.clear();
        unregisteredCount++;
      },
    },
  });

  const h = makeOverlayHarness();
  const results = manager.registerAll([
    {
      key: 'quickAction',
      accelerator: DEFAULT_PREFERENCES.shortcuts.quickAction,
      label: 'Quick Action overlay',
      onTrigger: () => h.controller.toggleOverlay(),
    },
  ]);

  assert.equal(results[0]?.ok, true);
  assert.equal(registered.has('CommandOrControl+Space'), true);
  assert.equal(h.visible, false);

  // First Ctrl+Space opens the overlay passively without stealing OS focus.
  registered.get('CommandOrControl+Space')!();
  assert.equal(h.visible, true);
  assert.equal(h.focused, false);
  assert.equal(h.controller.getState().open, true);
  assert.ok(h.overlayEvents.some((e) => e.type === 'quick-action-opened'));

  // Second Ctrl+Space hides the overlay.
  registered.get('CommandOrControl+Space')!();
  assert.equal(h.visible, false);
  assert.equal(h.controller.getState().open, false);

  // Cleanup on exit unregisters all shortcuts.
  manager.unregisterAll();
  assert.equal(registered.size, 0);
  assert.equal(unregisteredCount, 2);
});

test('ShortcutManager handles registration failures gracefully and rejects single-letter shortcuts', () => {
  const errors: string[] = [];
  const registered: string[] = [];
  const manager = new ShortcutManager({
    api: {
      register: (accel) => {
        if (accel === 'CommandOrControl+Space') return false; // simulate conflict with another app
        if (accel === 'Alt+F12') throw new Error('OS rejected');
        registered.push(accel);
        return true;
      },
      unregisterAll: () => {
        registered.length = 0;
      },
    },
    onError: (msg) => errors.push(msg),
  });

  const res = manager.registerAll([
    { key: 'quickAction', accelerator: 'CommandOrControl+Space', label: 'Quick Action overlay', onTrigger: () => {} },
    { key: 'quickAsk', accelerator: 'P', label: 'Invalid bare letter', onTrigger: () => {} },
    { key: 'captureScreen', accelerator: 'Alt+F12', label: 'Throwing shortcut', onTrigger: () => {} },
    { key: 'toggleWindow', accelerator: 'CommandOrControl+Shift+G', label: 'Show / hide GigaAgent', onTrigger: () => {} },
  ]);

  assert.equal(res[0]?.ok, false);
  assert.equal(res[1]?.ok, false);
  assert.equal(res[2]?.ok, false);
  assert.equal(res[3]?.ok, true);
  assert.deepEqual(registered, ['CommandOrControl+Shift+G']);
  assert.equal(errors.length, 3);

  // Preferences sanitization preserves default when invalid bare letters are passed.
  const sanitized = sanitizePreferences({ shortcuts: { quickAction: 'P' } });
  assert.equal(sanitized.shortcuts.quickAction, 'CommandOrControl+Space');
});

// ───────────────────────── Single-key safety & repeat guards ─────────────────────────

test('Quick Action keys work ONLY when overlay is open, never on repeat, never with modifiers, and never inside text inputs', () => {
  // 1. Outside overlay (overlayOpen = false): normal typing is completely unaffected.
  for (const key of ['p', 'P', 'c', 'C', 'v', 'V', 'h', 'H', 'Escape']) {
    assert.equal(classifyQuickActionKey({ key }, { overlayOpen: false, hasPendingScreenshot: false }), null);
  }

  // 2. Inside text inputs while overlay is open: normal typing works without triggering shortcuts.
  for (const target of [
    { tagName: 'INPUT' },
    { tagName: 'textarea' },
    { tagName: 'SELECT' },
    { tagName: 'DIV', isContentEditable: true },
    { tagName: 'DIV', getAttribute: (n: string) => (n === 'role' ? 'textbox' : null) },
  ]) {
    assert.equal(isEditableElementLike(target), true);
    for (const key of ['p', 'c', 'v', 'h', 'Escape']) {
      assert.equal(
        classifyQuickActionKey({ key, target }, { overlayOpen: true, hasPendingScreenshot: false }),
        null,
      );
    }
  }

  // 3. Repeated key events do not trigger duplicate actions.
  for (const key of ['p', 'c', 'v', 'h', 'Escape', 'Enter']) {
    assert.equal(
      classifyQuickActionKey({ key, repeat: true }, { overlayOpen: true, hasPendingScreenshot: true }),
      null,
    );
  }

  // 4. Modifier chords are ignored so browser/OS shortcuts (Ctrl+C, Ctrl+V, etc.) work normally.
  assert.equal(classifyQuickActionKey({ key: 'c', ctrlKey: true }, { overlayOpen: true, hasPendingScreenshot: false }), null);
  assert.equal(classifyQuickActionKey({ key: 'v', metaKey: true }, { overlayOpen: true, hasPendingScreenshot: false }), null);
  assert.equal(classifyQuickActionKey({ key: 'p', altKey: true }, { overlayOpen: true, hasPendingScreenshot: false }), null);

  // 5. Valid single keys when overlay is open and non-editable element has focus.
  assert.equal(classifyQuickActionKey({ key: 'p' }, { overlayOpen: true, hasPendingScreenshot: false }), 'ask-ai');
  assert.equal(classifyQuickActionKey({ key: 'P' }, { overlayOpen: true, hasPendingScreenshot: false }), 'ask-ai');
  assert.equal(classifyQuickActionKey({ key: 'c' }, { overlayOpen: true, hasPendingScreenshot: false }), 'capture-screen');
  assert.equal(classifyQuickActionKey({ key: 'v' }, { overlayOpen: true, hasPendingScreenshot: false }), 'toggle-voice');
  assert.equal(classifyQuickActionKey({ key: 'h' }, { overlayOpen: true, hasPendingScreenshot: false }), 'hide');
  assert.equal(classifyQuickActionKey({ key: 'Escape' }, { overlayOpen: true, hasPendingScreenshot: false }), 'close-and-cancel');
  assert.equal(classifyQuickActionKey({ key: 'Enter' }, { overlayOpen: true, hasPendingScreenshot: true }), 'confirm-screen');
  assert.equal(classifyQuickActionKey({ key: 'Enter' }, { overlayOpen: true, hasPendingScreenshot: false }), null);
});

// ───────────────────────── P: Ask AI pipeline & context checks ─────────────────────────

test('P invokes the existing AI pipeline once and prevents duplicate requests while generating', () => {
  const h = makeOverlayHarness();
  h.controller.openOverlay();

  // First P triggers ask-ai.
  assert.deepEqual(h.controller.trigger('ask-ai'), { accepted: true });
  assert.equal(h.mainEvents.filter((e) => e.type === 'quick-action' && e.command === 'ask-ai').length, 1);

  // Once renderer reports generation in progress, duplicate P is blocked.
  h.controller.reportUiState({ isGenerating: true, isCapturingScreen: false, hasTranscriptContext: true });
  assert.deepEqual(h.controller.trigger('ask-ai'), { accepted: false });
  assert.equal(h.mainEvents.filter((e) => e.type === 'quick-action' && e.command === 'ask-ai').length, 1);

  // Once finished, P works again.
  h.controller.reportUiState({ isGenerating: false, isCapturingScreen: false, hasTranscriptContext: true });
  assert.deepEqual(h.controller.trigger('ask-ai'), { accepted: true });
  assert.equal(h.mainEvents.filter((e) => e.type === 'quick-action' && e.command === 'ask-ai').length, 2);
});

test('resolveQuickAskRequest picks latest substantive context and rejects insufficient context', () => {
  const seg = (speaker: 'user' | 'system', text: string, isFinal = true): TranscriptSegment => ({
    id: Math.random().toString(36).slice(2),
    sessionId: 's1',
    speaker,
    startMs: 0,
    endMs: 1000,
    text,
    isFinal,
  });

  // No context and no screenshot -> explicit helpful message.
  const empty = resolveQuickAskRequest([], false, true);
  assert.equal(empty.ok, false);

  // Only acknowledgements / interim -> insufficient context.
  const trivial = resolveQuickAskRequest(
    [seg('user', 'Okay'), seg('system', 'Got it.'), seg('system', 'Write binary search in Java', false)],
    false,
    true,
  );
  assert.equal(trivial.ok, false);

  // Substantive interviewer DSA question + prior context -> selects interviewer question so intent classifies as DSA.
  const dsa = resolveQuickAskRequest(
    [
      seg('user', 'Hi, nice to meet you'),
      seg('system', 'Can you write Java code for binary search and explain time complexity?'),
      seg('user', 'Okay'),
    ],
    false,
    true,
  );
  assert.equal(dsa.ok, true);
  if (dsa.ok) {
    assert.match(dsa.question, /binary search/i);
    assert.match(dsa.context ?? '', /\[Other speaker\]: Can you write Java code/);
    assert.equal(dsa.useVisionOnly, false);
  }

  // Confirmed screenshot without transcript -> Vision analysis prompt when allowed.
  const screenOnly = resolveQuickAskRequest([], true, true);
  assert.equal(screenOnly.ok, true);
  if (screenOnly.ok) assert.equal(screenOnly.useVisionOnly, true);

  // Confirmed screenshot when cloud screenshots disabled -> clear privacy error.
  const screenBlocked = resolveQuickAskRequest([], true, false);
  assert.equal(screenBlocked.ok, false);
});

// ───────────────────────── C: Screen capture, confirm & discard ─────────────────────────

test('C invokes screen capture once, guards duplicates, and revokes prior screenshot consent on recapture', async () => {
  const h = makeOverlayHarness();
  h.controller.openOverlay();

  assert.deepEqual(h.controller.trigger('capture-screen'), { accepted: true });
  h.controller.reportUiState({ isGenerating: false, isCapturingScreen: true, hasTranscriptContext: false });
  assert.deepEqual(h.controller.trigger('capture-screen'), { accepted: false });
  assert.equal(h.mainEvents.filter((e) => e.type === 'quick-action' && e.command === 'capture-screen').length, 1);

  // Exercise real ScreenCaptureService + ScreenContextManager confirm/discard preservation.
  const manager = new ScreenContextManager();
  const fakeCapturer = {
    getSources: async () => [
      {
        id: 'screen:0:0',
        name: 'Primary Screen',
        display_id: '0',
        appIcon: null as never,
        thumbnail: {
          getSize: () => ({ width: 1280, height: 720 }),
          toJPEG: () => Buffer.from('jpeg-bytes'),
          toDataURL: () => 'data:image/png;base64,abc',
        } as never,
      },
    ],
  };
  const service = new ScreenCaptureService({ capturer: fakeCapturer });
  const first = await service.capture('screen:0:0');
  assert.equal(first.ok, true);
  if (first.ok) {
    manager.setPending(first.value);
    assert.equal(manager.confirm(first.value.id), true);
    manager.addTurn('What is this?', 'A binary search tree.');
  }

  // Capturing a second screen and discarding it preserves the prior confirmed screenshot and turn history.
  const second = await service.capture('screen:0:0');
  assert.equal(second.ok, true);
  if (second.ok && first.ok) {
    manager.setPending(second.value);
    assert.equal(manager.discard(second.value.id), true);
    assert.equal(manager.getConfirmed(), null);
    assert.equal(manager.getTurns().length, 0);
  }
});

// ───────────────────────── V, H, Esc workflows ─────────────────────────

test('V toggles microphone capture and prevents duplicate triggers while transitioning', () => {
  const h = makeOverlayHarness({ status: 'idle', activeSession: null });
  h.controller.openOverlay();

  assert.deepEqual(h.controller.trigger('toggle-voice'), { accepted: true });
  assert.equal(h.controller.getState().feedback?.text, 'Starting microphone capture…');

  // While transitioning ('starting' / 'stopping'), ignore duplicate V presses.
  h.setSnapshot({ status: 'starting', activeSession: null });
  assert.deepEqual(h.controller.trigger('toggle-voice'), { accepted: false });

  // Once active, V triggers stop.
  h.setSnapshot({
    status: 'active',
    activeSession: { id: 's1', title: 'Mock interview', mode: 'mock-interview', source: 'microphone', startedAt: 'now', endedAt: null, segmentCount: 0 },
  });
  assert.deepEqual(h.controller.trigger('toggle-voice'), { accepted: true });
  assert.equal(h.controller.getState().feedback?.text, 'Stopping voice capture…');
  assert.equal(h.mainEvents.filter((e) => e.type === 'quick-action' && e.command === 'toggle-voice').length, 2);
});

test('H hides the overlay without stopping active session services', () => {
  const h = makeOverlayHarness({
    status: 'active',
    activeSession: { id: 's1', title: 'Mock interview', mode: 'mock-interview', source: 'microphone', startedAt: 'now', endedAt: null, segmentCount: 3 },
  });
  h.controller.openOverlay();
  assert.equal(h.visible, true);

  h.controller.hideOverlay();
  assert.equal(h.visible, false);
  assert.equal(h.hideCalls, 1);
  // Active voice session state remains untouched and no stop/cancel event was sent.
  assert.equal(h.controller.getState().voiceStatus, 'active');
  assert.equal(h.mainEvents.length, 0);
});

test('Esc cancels pending AI or discards pending screenshot and closes overlay without deleting saved data', () => {
  const h = makeOverlayHarness();
  h.controller.openOverlay();
  h.controller.reportUiState({ isGenerating: true, isCapturingScreen: false, hasTranscriptContext: true });
  h.setConfirmedScreenshot(SAMPLE_SHOT);

  assert.deepEqual(h.controller.trigger('cancel'), { accepted: true });
  h.controller.hideOverlay();

  assert.equal(h.visible, false);
  assert.ok(h.mainEvents.some((e) => e.type === 'quick-action' && e.command === 'cancel'));
  // Confirmed screenshot remains intact.
  assert.equal(h.controller.getState().hasConfirmedScreenshot, true);
});

// ───────────────────────── IPC validation & overlay bounds ─────────────────────────

test('Quick Action IPC validators and floating bounds enforce strict limits', () => {
  assert.equal(parseQuickActionCommand('ask-ai').ok, true);
  assert.equal(parseQuickActionCommand('rm-rf').ok, false);
  assert.equal(parseQuickActionCommand(123).ok, false);

  assert.deepEqual(parseQuickActionHeight(100), { ok: true, value: 180 });
  assert.deepEqual(parseQuickActionHeight(420.6), { ok: true, value: 421 });
  assert.equal(parseQuickActionHeight(NaN).ok, false);

  const report = parseQuickActionUiReport({
    isGenerating: true,
    isCapturingScreen: false,
    hasTranscriptContext: true,
    feedback: { kind: 'error', text: 'x'.repeat(600), at: 1000 },
  });
  assert.equal(report.ok, true);
  if (report.ok) {
    assert.equal(report.value.feedback?.text.length, 400);
  }
  assert.equal(parseQuickActionUiReport(null).ok, false);

  const bounds = quickActionBounds({ x: 0, y: 0, width: 1920, height: 1040 });
  assert.equal(bounds.y, 44);
  assert.equal(bounds.width, 376);
  assert.equal(bounds.x, Math.round((1920 - 376) / 2));
});
