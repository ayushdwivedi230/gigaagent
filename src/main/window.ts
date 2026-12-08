import { app, BrowserWindow, shell, screen } from 'electron';
import { join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { LayoutSettings, WindowBounds, WindowMode } from '@shared/types';

export const APP_NAME = 'GigaAgent';
export const APP_ID = 'com.gigaagent.desktop';

export const COMPACT_SIZE = { width: 400, height: 660, minWidth: 340, minHeight: 480 } as const;
export const EXPANDED_SIZE = { width: 1240, height: 780, minWidth: 940, minHeight: 560 } as const;
export const QUICK_ACTION_SIZE = { width: 376, height: 332 } as const;

const devUrl = (): string | undefined =>
  app?.isPackaged ? undefined : process.env['ELECTRON_RENDERER_URL'] || 'http://localhost:5173';

/**
 * Only the app's own renderer may be loaded in the window:
 *  - development: the exact Vite dev-server origin
 *  - production: the bundled index.html (and nothing else on the file system)
 */
export function isAppUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  const dev = devUrl();
  if (dev) {
    try {
      if (parsed.origin === new URL(dev).origin) return true;
    } catch {
      // fall through
    }
    if (parsed.origin === 'http://localhost:5173') return true;
  }
  if (parsed.protocol === 'file:') {
    // Packaged app: restrict to the renderer bundle. (Tests/dev without a packaged app keep the broad rule.)
    if (!app?.isPackaged) return true;
    const base = pathToFileURL(join(__dirname, '../renderer') + sep).href.toLowerCase();
    return parsed.href.toLowerCase().startsWith(base);
  }
  return false;
}

/** External links: https only, never credentials-in-URL, opened in the user's browser. */
export function isSafeExternalUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

interface DisplayLike {
  workArea: { x: number; y: number; width: number; height: number };
}

/** Keeps a remembered window position usable after monitors are unplugged or rearranged. */
export function clampToDisplays(bounds: WindowBounds, displays: DisplayLike[], min: { minWidth: number; minHeight: number }): WindowBounds | null {
  const visible = displays.some((d) => {
    const a = d.workArea;
    const overlapW = Math.min(bounds.x + bounds.width, a.x + a.width) - Math.max(bounds.x, a.x);
    const overlapH = Math.min(bounds.y + bounds.height, a.y + a.height) - Math.max(bounds.y, a.y);
    return overlapW >= 120 && overlapH >= 80;
  });
  if (!visible) return null;
  return { ...bounds, width: Math.max(min.minWidth, bounds.width), height: Math.max(min.minHeight, bounds.height) };
}

export function defaultBounds(mode: WindowMode, workArea: DisplayLike['workArea']): WindowBounds {
  if (mode === 'compact') {
    return {
      x: workArea.x + workArea.width - COMPACT_SIZE.width - 20,
      y: workArea.y + 40,
      width: COMPACT_SIZE.width,
      height: Math.min(COMPACT_SIZE.height, workArea.height - 60),
    };
  }
  const width = Math.min(EXPANDED_SIZE.width, workArea.width - 40);
  const height = Math.min(EXPANDED_SIZE.height, workArea.height - 40);
  return {
    x: Math.round(workArea.x + (workArea.width - width) / 2),
    y: Math.round(workArea.y + (workArea.height - height) / 2),
    width,
    height,
  };
}

export function resolveBounds(mode: WindowMode, layout: LayoutSettings): WindowBounds {
  const primary = screen.getPrimaryDisplay();
  const saved = mode === 'compact' ? layout.compactBounds : layout.expandedBounds;
  const limits = mode === 'compact' ? COMPACT_SIZE : EXPANDED_SIZE;
  const clamped = saved ? clampToDisplays(saved, screen.getAllDisplays(), limits) : null;
  return clamped ?? defaultBounds(mode, primary.workArea);
}

/** Applies compact/expanded geometry. Compact floats above other windows when the user wants it to. */
export function applyWindowMode(win: BrowserWindow, mode: WindowMode, layout: LayoutSettings): void {
  if (win.isDestroyed()) return;
  const limits = mode === 'compact' ? COMPACT_SIZE : EXPANDED_SIZE;
  // Lower the minimum first so shrinking back to compact is never blocked by the larger minimum.
  win.setMinimumSize(COMPACT_SIZE.minWidth, COMPACT_SIZE.minHeight);
  win.setBounds(resolveBounds(mode, layout), false);
  win.setMinimumSize(limits.minWidth, limits.minHeight);
  setAlwaysOnTop(win, mode === 'compact' && layout.alwaysOnTop);
  try {
    if (mode === 'compact' && layout.clickThrough === true) {
      win.setIgnoreMouseEvents(true, { forward: true });
    } else {
      win.setIgnoreMouseEvents(false);
    }
  } catch {}
}

export function setAlwaysOnTop(win: BrowserWindow, value: boolean): void {
  if (win.isDestroyed()) return;
  win.setAlwaysOnTop(value, value ? 'screen-saver' : 'normal');
}

export interface CreateWindowOptions {
  layout: LayoutSettings;
  /** Initial Ghost Mode state. Applied before the window is first shown. */
  contentProtection: boolean;
}

export function createMainWindow(options: CreateWindowOptions): BrowserWindow {
  const mode: WindowMode = options.layout.expanded ? 'expanded' : 'compact';
  const limits = mode === 'compact' ? COMPACT_SIZE : EXPANDED_SIZE;
  const bounds = resolveBounds(mode, options.layout);

  const win = new BrowserWindow({
    ...bounds,
    minWidth: limits.minWidth,
    minHeight: limits.minHeight,
    show: false,
    frame: false,
    transparent: true,
    focusable: false,
    skipTaskbar: true,
    alwaysOnTop: mode === 'compact' && options.layout.alwaysOnTop,
    title: APP_NAME,
    hasShadow: true,
    resizable: true,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      spellcheck: false,
      backgroundThrottling: false,
      devTools: !app?.isPackaged,
    },
  });

  // Ghost Mode & taskbar exclusion apply from the very first frame and stay enforced on show/restore.
  win.setSkipTaskbar(true);
  win.setContentProtection(options.contentProtection);
  setAlwaysOnTop(win, mode === 'compact' && options.layout.alwaysOnTop);
  win.on('show', () => {
    if (!win.isDestroyed()) win.setSkipTaskbar(true);
  });
  win.on('restore', () => {
    if (!win.isDestroyed()) win.setSkipTaskbar(true);
  });
  try {
    if (mode === 'compact' && options.layout.clickThrough === true) {
      win.setIgnoreMouseEvents(true, { forward: true });
    } else {
      win.setIgnoreMouseEvents(false);
    }
  } catch {}

  let shownOnce = false;
  win.once('ready-to-show', () => {
    shownOnce = true;
    win.setSkipTaskbar(true);
    win.showInactive();
    if (!app?.isPackaged && process.env['GIGAAGENT_DEVTOOLS'] === '1') win.webContents.openDevTools({ mode: 'detach' });
  });

  // Fallback: If ready-to-show hasn't fired after 1.5s, force show without stealing focus (never override user hide)
  setTimeout(() => {
    if (!shownOnce && !win.isDestroyed() && !win.isVisible()) {
      shownOnce = true;
      win.setSkipTaskbar(true);
      win.showInactive();
    }
  }, 1500);

  win.webContents.setWindowOpenHandler(({ url, frameName }) => {
    if (url === 'about:blank' && frameName === 'gigaagent-prompt') {
      return { action: 'allow', overrideBrowserWindowOptions: {
        parent: win, focusable: true, frame: true, transparent: false, skipTaskbar: false,
        width: 520, height: 260, minWidth: 320, minHeight: 230, autoHideMenuBar: true,
        title: 'Ask GigaAgent', webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
      } };
    }
    if (isSafeExternalUrl(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('did-create-window', (child) => {
    child.webContents.on('will-navigate', (event) => event.preventDefault());
    child.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    const close = () => { if (!child.isDestroyed()) child.close(); };
    win.on('hide', close);
    win.on('minimize', close);
    child.once('closed', () => {
      win.removeListener('hide', close);
      win.removeListener('minimize', close);
    });
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (!isAppUrl(url)) event.preventDefault();
  });
  // No <webview>, ever.
  win.webContents.on('will-attach-webview', (event) => event.preventDefault());

  const dev = devUrl();
  if (dev) {
    win.loadURL(dev).catch((err) => {
      console.warn('[window] Initial loadURL failed, retrying in 1s...', err);
      setTimeout(() => {
        if (!win.isDestroyed()) void win.loadURL(dev);
      }, 1000);
    });
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'));
  }

  return win;
}

/** Computes a top-center floating position on the active display so the overlay never covers the user's main workspace. */
export function quickActionBounds(workArea: DisplayLike['workArea'], height: number = QUICK_ACTION_SIZE.height): WindowBounds {
  const width = Math.min(QUICK_ACTION_SIZE.width, Math.max(300, workArea.width - 32));
  const clampedH = Math.min(height, Math.max(180, workArea.height - 48));
  return {
    x: Math.round(workArea.x + (workArea.width - width) / 2),
    y: Math.round(workArea.y + 44),
    width,
    height: clampedH,
  };
}

export function positionQuickActionWindow(win: BrowserWindow, height?: number): void {
  if (win.isDestroyed()) return;
  const cursor = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(cursor);
  const current = win.getBounds();
  const target = quickActionBounds(display.workArea, height ?? current.height ?? QUICK_ACTION_SIZE.height);
  win.setBounds(target, false);
}

/**
 * Creates the compact, floating Quick Action overlay window.
 * Starts hidden and stays above active applications when summoned via Ctrl+Space.
 */
export function createQuickActionWindow(options: { contentProtection: boolean }): BrowserWindow {
  const display = screen.getPrimaryDisplay();
  const bounds = quickActionBounds(display.workArea);

  const win = new BrowserWindow({
    ...bounds,
    show: false,
    frame: false,
    transparent: true,
    focusable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    hasShadow: true,
    title: `${APP_NAME} Quick Action`,
    backgroundColor: '#00000000',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      spellcheck: false,
      backgroundThrottling: false,
      devTools: !app?.isPackaged,
    },
  });

  win.setContentProtection(options.contentProtection);
  setAlwaysOnTop(win, true);

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (!isAppUrl(url)) event.preventDefault();
  });
  win.webContents.on('will-attach-webview', (event) => event.preventDefault());

  const dev = devUrl();
  if (dev) {
    const url = new URL(dev);
    url.searchParams.set('view', 'quick-action');
    win.loadURL(url.toString()).catch((err) => {
      console.warn('[quick-action-window] Initial loadURL failed, retrying in 1s...', err);
      setTimeout(() => {
        if (!win.isDestroyed()) void win.loadURL(url.toString());
      }, 1000);
    });
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'), { query: { view: 'quick-action' } });
  }

  return win;
}
