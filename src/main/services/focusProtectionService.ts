import type { BrowserWindow } from 'electron';
import { screen } from 'electron';
import type { FocusProtectionStatus } from '@shared/types';
import { logDiag } from './diagnosticsLogger';

// ── Win32 constants ──────────────────────────────────────────────────────────
export const GWL_EXSTYLE = -20;
export const GWLP_WNDPROC = -4;
export const WS_EX_TOPMOST = 0x00000008;
export const WS_EX_TOOLWINDOW = 0x00000080;
export const WS_EX_NOACTIVATE = 0x08000000;
export const WM_ACTIVATE = 0x0006;
export const WA_INACTIVE = 0;
export const WM_MOUSEACTIVATE = 0x0021;
export const MA_NOACTIVATE = 3;
export const SW_SHOWNOACTIVATE = 4;
export const SWP_NOSIZE = 0x0001;
export const SWP_NOMOVE = 0x0002;
export const SWP_NOACTIVATE = 0x0010;
export const SWP_FRAMECHANGED = 0x0020;

// ── macOS AppKit / Cocoa constants ───────────────────────────────────────────
export const NS_WINDOW_STYLE_MASK_NONACTIVATING_PANEL = 1 << 7; // 0x80
export const NS_WINDOW_COLLECTION_BEHAVIOR_CAN_JOIN_ALL_SPACES = 1 << 0; // 1
export const NS_WINDOW_COLLECTION_BEHAVIOR_STATIONARY = 1 << 4; // 16
export const NS_WINDOW_COLLECTION_BEHAVIOR_FULL_SCREEN_AUXILIARY = 1 << 8; // 256
export const NS_FLOATING_WINDOW_LEVEL = 3;
export const NS_SCREEN_SAVER_WINDOW_LEVEL = 1000;
export const NS_WINDOW_SHARING_NONE = 0;

// ── Linux Wayland wlr-layer-shell / X11 constants ────────────────────────────
export const GTK_LAYER_SHELL_LAYER_OVERLAY = 3;
export const GTK_LAYER_SHELL_KEYBOARD_MODE_NONE = 0;
export const GTK_LAYER_SHELL_KEYBOARD_MODE_ON_DEMAND = 2;

export interface FocusWindowLike {
  isDestroyed(): boolean;
  isVisible(): boolean;
  isFocused(): boolean;
  isMinimized(): boolean;
  show(): void;
  showInactive?: (() => void) | undefined;
  hide(): void;
  focus(): void;
  blur?: (() => void) | undefined;
  setFocusable?: ((focusable: boolean) => void) | undefined;
  setAlwaysOnTop(flag: boolean, level?: 'normal' | 'floating' | 'screen-saver'): void;
  setSkipTaskbar(skip: boolean): void;
  getNativeWindowHandle?: (() => Buffer) | undefined;
  on?(event: string, listener: (...args: any[]) => void): void;
  once?(event: string, listener: (...args: any[]) => void): void;
  removeListener?(event: string, listener: (...args: any[]) => void): void;
}

export interface NativeFocusBackend {
  readonly name: string;
  readonly available: boolean;
  readonly detail: string;
  attachWindow(handle: bigint, options: { passive: boolean; keepOnTop: boolean }): boolean;
  detachWindow(handle: bigint): void;
  setPassive(handle: bigint, passive: boolean, keepOnTop: boolean): boolean;
  showNoActivate(handle: bigint, keepOnTop: boolean): boolean;
  captureForegroundWindow(excludeHandles: ReadonlySet<bigint>): bigint | null;
  restoreForegroundWindow(targetHandle: bigint): boolean;
}

export function readNativeHandle(buf: Buffer | null | undefined): bigint | null {
  if (!buf || buf.length === 0) return null;
  if (buf.length >= 8) return buf.readBigUInt64LE(0);
  if (buf.length >= 4) return BigInt(buf.readUInt32LE(0));
  return null;
}

interface KoffiLike {
  load(lib: string): any;
  proto(sig: string): any;
  pointer(type: any): any;
  register(fn: (...args: any[]) => any, proto: any): any;
  unregister(cb: any): void;
  address(ptr: any): bigint | number;
  struct?(name: string, fields: Record<string, any>): any;
  alloc?(type: any, count?: number): any;
  free?(ptr: any): void;
  decode?(ptr: any, type: any): any;
  encode?(ptr: any, type: any, val: any): void;
}

function loadKoffi(): KoffiLike | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('koffi') as KoffiLike;
  } catch {
    return null;
  }
}

// ───────────────────────── Windows Win32 Backend ─────────────────────────

interface Win32HookEntry {
  origWndProc: bigint;
  callback: any;
  passive: boolean;
}

class Win32FocusBackend implements NativeFocusBackend {
  readonly name = 'win32-user32';
  readonly available: boolean;
  readonly detail: string;

  private readonly koffi: KoffiLike | null;
  private readonly hooks = new Map<bigint, Win32HookEntry>();
  private user32: any;
  private kernel32: any;
  private wndProcProto: any;
  private GetWindowLongPtrW: any;
  private SetWindowLongPtrW: any;
  private CallWindowProcW: any;
  private ShowWindow: any;
  private SetWindowPos: any;
  private GetForegroundWindow: any;
  private SetForegroundWindow: any;
  private GetWindowThreadProcessId: any;
  private AttachThreadInput: any;
  private BringWindowToTop: any;
  private GetCurrentThreadId: any;

  constructor(koffi: KoffiLike | null) {
    this.koffi = koffi;
    if (!koffi) {
      this.available = false;
      this.detail = 'Koffi native FFI unavailable; using Electron focusable:false + showInactive().';
      return;
    }
    try {
      this.user32 = koffi.load('user32.dll');
      this.kernel32 = koffi.load('kernel32.dll');
      const longFn = process.arch === 'x64' || process.arch === 'arm64' ? 'GetWindowLongPtrW' : 'GetWindowLongW';
      const setLongFn = process.arch === 'x64' || process.arch === 'arm64' ? 'SetWindowLongPtrW' : 'SetWindowLongW';

      this.GetWindowLongPtrW = this.user32.func(`intptr_t __stdcall ${longFn}(uintptr_t hwnd, int nIndex)`);
      this.SetWindowLongPtrW = this.user32.func(`intptr_t __stdcall ${setLongFn}(uintptr_t hwnd, int nIndex, intptr_t dwNewLong)`);
      this.CallWindowProcW = this.user32.func('intptr_t __stdcall CallWindowProcW(intptr_t lpPrevWndFunc, uintptr_t hwnd, uint32_t msg, uintptr_t wParam, intptr_t lParam)');
      this.ShowWindow = this.user32.func('bool __stdcall ShowWindow(uintptr_t hwnd, int nCmdShow)');
      this.SetWindowPos = this.user32.func('bool __stdcall SetWindowPos(uintptr_t hwnd, intptr_t hwndInsertAfter, int x, int y, int cx, int cy, uint32_t flags)');
      this.GetForegroundWindow = this.user32.func('uintptr_t __stdcall GetForegroundWindow()');
      this.SetForegroundWindow = this.user32.func('bool __stdcall SetForegroundWindow(uintptr_t hwnd)');
      this.BringWindowToTop = this.user32.func('bool __stdcall BringWindowToTop(uintptr_t hwnd)');
      this.GetWindowThreadProcessId = this.user32.func('uint32_t __stdcall GetWindowThreadProcessId(uintptr_t hwnd, uintptr_t lpdwProcessId)');
      this.AttachThreadInput = this.user32.func('bool __stdcall AttachThreadInput(uint32_t idAttach, uint32_t idAttachTo, bool fAttach)');
      this.GetCurrentThreadId = this.kernel32.func('uint32_t __stdcall GetCurrentThreadId()');
      this.wndProcProto = koffi.pointer(koffi.proto('intptr_t __stdcall GigaWndProc(uintptr_t hwnd, uint32_t msg, uintptr_t wParam, intptr_t lParam)'));

      this.available = true;
      this.detail = 'Win32 WS_EX_NOACTIVATE + WS_EX_TOOLWINDOW + WS_EX_TOPMOST + GWLP_WNDPROC (WM_MOUSEACTIVATE/WM_ACTIVATE) active.';
    } catch (err) {
      this.available = false;
      this.detail = `Win32 backend init failed (${err instanceof Error ? err.message : String(err)}); falling back to Electron APIs.`;
    }
  }

  attachWindow(handle: bigint, options: { passive: boolean; keepOnTop: boolean }): boolean {
    if (!this.available || !this.koffi) return false;
    try {
      this.applyStyles(handle, options.passive, options.keepOnTop);
      if (!this.hooks.has(handle)) {
        const entry: Win32HookEntry = { origWndProc: 0n, callback: null, passive: options.passive };
        const handler = (hwndRaw: number | bigint, msg: number, wParam: number | bigint, lParam: number | bigint): bigint | number => {
          if (entry.passive) {
            if (msg === WM_MOUSEACTIVATE) {
              return MA_NOACTIVATE;
            }
            if (msg === WM_ACTIVATE) {
              const activeFlag = Number(BigInt(wParam) & 0xffffn);
              if (activeFlag !== WA_INACTIVE) {
                return 0;
              }
            }
          }
          if (entry.origWndProc !== 0n) {
            return this.CallWindowProcW(entry.origWndProc, hwndRaw, msg, wParam, lParam);
          }
          return 0;
        };
        const cb = this.koffi.register(handler, this.wndProcProto);
        const cbAddr = BigInt(this.koffi.address(cb));
        const prev = BigInt(this.SetWindowLongPtrW(handle, GWLP_WNDPROC, cbAddr));
        entry.origWndProc = prev;
        entry.callback = cb;
        this.hooks.set(handle, entry);
      }
      return true;
    } catch (err) {
      logDiag('FocusProtection:Win32', 'Failed to attach Win32 focus hooks', { error: String(err) });
      return false;
    }
  }

  detachWindow(handle: bigint): void {
    const entry = this.hooks.get(handle);
    if (!entry) return;
    this.hooks.delete(handle);
    try {
      if (this.available && entry.origWndProc !== 0n) {
        this.SetWindowLongPtrW(handle, GWLP_WNDPROC, entry.origWndProc);
      }
    } catch { }
    try {
      if (entry.callback && this.koffi) {
        this.koffi.unregister(entry.callback);
      }
    } catch { }
  }

  setPassive(handle: bigint, passive: boolean, keepOnTop: boolean): boolean {
    if (!this.available) return false;
    const entry = this.hooks.get(handle);
    if (entry) entry.passive = passive;
    return this.applyStyles(handle, passive, keepOnTop);
  }

  private applyStyles(handle: bigint, passive: boolean, keepOnTop: boolean): boolean {
    try {
      const current = Number(BigInt(this.GetWindowLongPtrW(handle, GWL_EXSTYLE)) & 0xffffffffn);
      let next = (current | WS_EX_TOOLWINDOW) >>> 0;
      if (keepOnTop) next = (next | WS_EX_TOPMOST) >>> 0;
      else next = (next & ~WS_EX_TOPMOST) >>> 0;
      if (passive) next = (next | WS_EX_NOACTIVATE) >>> 0;
      else next = (next & ~WS_EX_NOACTIVATE) >>> 0;

      if (next !== current) {
        this.SetWindowLongPtrW(handle, GWL_EXSTYLE, next);
      }
      const insertAfter = keepOnTop ? -1 : -2; // HWND_TOPMOST : HWND_NOTOPMOST
      this.SetWindowPos(handle, insertAfter, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_FRAMECHANGED);
      return true;
    } catch {
      return false;
    }
  }

  showNoActivate(handle: bigint, keepOnTop: boolean): boolean {
    if (!this.available) return false;
    try {
      this.ShowWindow(handle, SW_SHOWNOACTIVATE);
      const insertAfter = keepOnTop ? -1 : -2;
      this.SetWindowPos(handle, insertAfter, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);
      return true;
    } catch {
      return false;
    }
  }

  captureForegroundWindow(excludeHandles: ReadonlySet<bigint>): bigint | null {
    if (!this.available) return null;
    try {
      const fg = BigInt(this.GetForegroundWindow());
      if (fg === 0n || excludeHandles.has(fg)) return null;
      return fg;
    } catch {
      return null;
    }
  }

  restoreForegroundWindow(targetHandle: bigint): boolean {
    if (!this.available || targetHandle === 0n) return false;
    try {
      if (this.SetForegroundWindow(targetHandle)) return true;
      const targetTid = Number(this.GetWindowThreadProcessId(targetHandle, 0));
      const curTid = Number(this.GetCurrentThreadId());
      if (targetTid && curTid && targetTid !== curTid) {
        this.AttachThreadInput(curTid, targetTid, true);
        const ok = Boolean(this.SetForegroundWindow(targetHandle));
        this.BringWindowToTop(targetHandle);
        this.AttachThreadInput(curTid, targetTid, false);
        return ok;
      }
      return false;
    } catch {
      return false;
    }
  }
}

// ───────────────────────── macOS AppKit / Cocoa Backend ─────────────────────────

class DarwinFocusBackend implements NativeFocusBackend {
  readonly name = 'darwin-appkit';
  readonly available: boolean;
  readonly detail: string;

  private readonly koffi: KoffiLike | null;
  private readonly passiveWindows = new Set<bigint>();
  private swizzledClasses = new Set<bigint>();
  private objc_getClass: any;
  private sel_registerName: any;
  private msgPtr: any;
  private msgPtrPtr: any;
  private msgU64: any;
  private msgVoidU64: any;
  private msgVoidI64: any;
  private msgVoid: any;
  private msgBoolU64: any;
  private object_getClass: any;
  private class_getInstanceMethod: any;
  private method_setImplementation: any;
  private boolImpProto: any;
  private keyImpCb: any;
  private mainImpCb: any;

  constructor(koffi: KoffiLike | null) {
    this.koffi = koffi;
    if (!koffi) {
      this.available = false;
      this.detail = 'Koffi native FFI unavailable; using Electron focusable:false + showInactive().';
      return;
    }
    try {
      const objc = koffi.load('/usr/lib/libobjc.A.dylib');
      this.objc_getClass = objc.func('uintptr_t objc_getClass(const char *name)');
      this.sel_registerName = objc.func('uintptr_t sel_registerName(const char *str)');
      this.object_getClass = objc.func('uintptr_t object_getClass(uintptr_t obj)');
      this.class_getInstanceMethod = objc.func('uintptr_t class_getInstanceMethod(uintptr_t cls, uintptr_t name)');
      this.method_setImplementation = objc.func('uintptr_t method_setImplementation(uintptr_t m, uintptr_t imp)');
      this.msgPtr = objc.func('uintptr_t objc_msgSend(uintptr_t self, uintptr_t op)');
      this.msgPtrPtr = objc.func('uintptr_t objc_msgSend(uintptr_t self, uintptr_t op, uintptr_t arg)');
      this.msgU64 = objc.func('uint64_t objc_msgSend(uintptr_t self, uintptr_t op)');
      this.msgVoidU64 = objc.func('void objc_msgSend(uintptr_t self, uintptr_t op, uint64_t arg)');
      this.msgVoidI64 = objc.func('void objc_msgSend(uintptr_t self, uintptr_t op, int64_t arg)');
      this.msgVoid = objc.func('void objc_msgSend(uintptr_t self, uintptr_t op)');
      this.msgBoolU64 = objc.func('bool objc_msgSend(uintptr_t self, uintptr_t op, uint64_t arg)');
      this.boolImpProto = koffi.pointer(koffi.proto('bool DarwinBoolImp(uintptr_t self, uintptr_t cmd)'));

      this.available = true;
      this.detail = 'macOS AppKit NSWindowStyleMaskNonactivatingPanel + canBecomeKeyWindow/canBecomeMainWindow + orderFrontRegardless active.';
    } catch (err) {
      this.available = false;
      this.detail = `macOS AppKit backend init failed (${err instanceof Error ? err.message : String(err)}); falling back to Electron APIs.`;
    }
  }

  private nsWindowFromView(viewHandle: bigint): bigint {
    const selWindow = this.sel_registerName('window');
    return BigInt(this.msgPtr(viewHandle, selWindow));
  }

  private ensureSwizzled(nsWindow: bigint): void {
    if (!this.koffi) return;
    const cls = BigInt(this.object_getClass(nsWindow));
    if (cls === 0n || this.swizzledClasses.has(cls)) return;
    this.swizzledClasses.add(cls);

    const selCanKey = this.sel_registerName('canBecomeKeyWindow');
    const selCanMain = this.sel_registerName('canBecomeMainWindow');

    this.keyImpCb = this.koffi.register((self: number | bigint) => {
      return !this.passiveWindows.has(BigInt(self));
    }, this.boolImpProto);

    this.mainImpCb = this.koffi.register(() => false, this.boolImpProto);

    const mKey = BigInt(this.class_getInstanceMethod(cls, selCanKey));
    if (mKey !== 0n) {
      this.method_setImplementation(mKey, BigInt(this.koffi.address(this.keyImpCb)));
    }
    const mMain = BigInt(this.class_getInstanceMethod(cls, selCanMain));
    if (mMain !== 0n) {
      this.method_setImplementation(mMain, BigInt(this.koffi.address(this.mainImpCb)));
    }
  }

  attachWindow(handle: bigint, options: { passive: boolean; keepOnTop: boolean }): boolean {
    if (!this.available) return false;
    try {
      const nsWindow = this.nsWindowFromView(handle);
      if (nsWindow === 0n) return false;
      this.ensureSwizzled(nsWindow);
      return this.applyAppKit(nsWindow, options.passive, options.keepOnTop);
    } catch (err) {
      logDiag('FocusProtection:Darwin', 'Failed to configure NSWindow', { error: String(err) });
      return false;
    }
  }

  detachWindow(handle: bigint): void {
    try {
      const nsWindow = this.available ? this.nsWindowFromView(handle) : 0n;
      if (nsWindow !== 0n) this.passiveWindows.delete(nsWindow);
    } catch { }
  }

  setPassive(handle: bigint, passive: boolean, keepOnTop: boolean): boolean {
    if (!this.available) return false;
    try {
      const nsWindow = this.nsWindowFromView(handle);
      if (nsWindow === 0n) return false;
      return this.applyAppKit(nsWindow, passive, keepOnTop);
    } catch {
      return false;
    }
  }

  private applyAppKit(nsWindow: bigint, passive: boolean, keepOnTop: boolean): boolean {
    if (passive) this.passiveWindows.add(nsWindow);
    else this.passiveWindows.delete(nsWindow);

    const selStyleMask = this.sel_registerName('styleMask');
    const selSetStyleMask = this.sel_registerName('setStyleMask:');
    const selColl = this.sel_registerName('collectionBehavior');
    const selSetColl = this.sel_registerName('setCollectionBehavior:');
    const selSetLevel = this.sel_registerName('setLevel:');

    const mask = BigInt(this.msgU64(nsWindow, selStyleMask));
    const nonAct = BigInt(NS_WINDOW_STYLE_MASK_NONACTIVATING_PANEL);
    const nextMask = passive ? mask | nonAct : mask & ~nonAct;
    if (nextMask !== mask) {
      this.msgVoidU64(nsWindow, selSetStyleMask, nextMask);
    }

    const coll = BigInt(this.msgU64(nsWindow, selColl));
    const desiredColl = BigInt(
      NS_WINDOW_COLLECTION_BEHAVIOR_CAN_JOIN_ALL_SPACES |
      NS_WINDOW_COLLECTION_BEHAVIOR_FULL_SCREEN_AUXILIARY |
      NS_WINDOW_COLLECTION_BEHAVIOR_STATIONARY,
    );
    this.msgVoidU64(nsWindow, selSetColl, coll | desiredColl);
    this.msgVoidI64(nsWindow, selSetLevel, keepOnTop ? NS_SCREEN_SAVER_WINDOW_LEVEL : NS_FLOATING_WINDOW_LEVEL);
    return true;
  }

  showNoActivate(handle: bigint, _keepOnTop: boolean): boolean {
    if (!this.available) return false;
    try {
      const nsWindow = this.nsWindowFromView(handle);
      if (nsWindow === 0n) return false;
      const selOrderFront = this.sel_registerName('orderFrontRegardless');
      this.msgVoid(nsWindow, selOrderFront);
      return true;
    } catch {
      return false;
    }
  }

  captureForegroundWindow(): bigint | null {
    if (!this.available) return null;
    try {
      const wsClass = BigInt(this.objc_getClass('NSWorkspace'));
      const ws = BigInt(this.msgPtr(wsClass, this.sel_registerName('sharedWorkspace')));
      if (ws === 0n) return null;
      const app = BigInt(this.msgPtr(ws, this.sel_registerName('frontmostApplication')));
      return app === 0n ? null : app;
    } catch {
      return null;
    }
  }

  restoreForegroundWindow(targetHandle: bigint): boolean {
    if (!this.available || targetHandle === 0n) return false;
    try {
      // NSApplicationActivateIgnoringOtherApps = 1 << 1
      return Boolean(this.msgBoolU64(targetHandle, this.sel_registerName('activateWithOptions:'), 2));
    } catch {
      return false;
    }
  }
}

// ───────────────────────── Linux X11 & Wayland Backend ─────────────────────────

class LinuxFocusBackend implements NativeFocusBackend {
  readonly name: string;
  readonly available: boolean;
  readonly detail: string;

  private readonly isWayland: boolean;
  private display: any = null;
  private x11: any = null;
  private XInternAtom: any;
  private XChangeProperty: any;
  private XGetWMHints: any;
  private XAllocWMHints: any;
  private XSetWMHints: any;
  private XFree: any;
  private XGetInputFocus: any;
  private XSetInputFocus: any;
  private XFlush: any;
  private layerShell: any = null;
  private gtkLayerInit: any;
  private gtkLayerSetLayer: any;
  private gtkLayerSetKeyboardMode: any;
  private readonly x11States = new Map<bigint, boolean>();

  constructor(koffi: KoffiLike | null) {
    this.isWayland = process.env['XDG_SESSION_TYPE'] === 'wayland' || Boolean(process.env['WAYLAND_DISPLAY']);
    this.name = this.isWayland ? 'linux-wayland' : 'linux-x11';

    if (!koffi) {
      this.available = false;
      this.detail = 'Koffi native FFI unavailable; using Electron focusable:false + showInactive().';
      return;
    }

    if (this.isWayland) {
      try {
        this.layerShell = koffi.load('libgtk-layer-shell.so.0');
        this.gtkLayerInit = this.layerShell.func('void gtk_layer_init_for_window(uintptr_t window)');
        this.gtkLayerSetLayer = this.layerShell.func('void gtk_layer_set_layer(uintptr_t window, int layer)');
        this.gtkLayerSetKeyboardMode = this.layerShell.func('void gtk_layer_set_keyboard_mode(uintptr_t window, int mode)');
        this.available = true;
        this.detail = 'Wayland zwlr_layer_surface_v1 (overlay layer, keyboard_interactivity = NONE) via libgtk-layer-shell.';
        return;
      } catch {
        this.available = false;
        this.detail = 'Wayland session without libgtk-layer-shell; using Electron focusable:false + showInactive().';
        return;
      }
    }

    try {
      this.x11 = koffi.load('libX11.so.6');
      const XOpenDisplay = this.x11.func('uintptr_t XOpenDisplay(const char *display_name)');
      this.display = XOpenDisplay(process.env['DISPLAY'] || null);
      if (!this.display) {
        this.available = false;
        this.detail = 'X11 display unavailable; falling back to Electron focusable:false + showInactive().';
        return;
      }
      this.XInternAtom = this.x11.func('uintptr_t XInternAtom(uintptr_t display, const char *atom_name, bool only_if_exists)');
      this.XChangeProperty = this.x11.func('int XChangeProperty(uintptr_t display, uintptr_t w, uintptr_t property, uintptr_t type, int format, int mode, const uintptr_t *data, int nelements)');
      this.XAllocWMHints = this.x11.func('uintptr_t XAllocWMHints()');
      this.XGetWMHints = this.x11.func('uintptr_t XGetWMHints(uintptr_t display, uintptr_t w)');
      this.XSetWMHints = this.x11.func('int XSetWMHints(uintptr_t display, uintptr_t w, uintptr_t wmhints)');
      this.XFree = this.x11.func('int XFree(uintptr_t data)');
      this.XGetInputFocus = this.x11.func('int XGetInputFocus(uintptr_t display, uintptr_t *focus_return, int *revert_to_return)');
      this.XSetInputFocus = this.x11.func('int XSetInputFocus(uintptr_t display, uintptr_t focus, int revert_to, uintptr_t time)');
      this.XFlush = this.x11.func('int XFlush(uintptr_t display)');
      this.available = true;
      this.detail = 'X11 _NET_WM_WINDOW_TYPE_UTILITY + _NET_WM_STATE_ABOVE/SKIP_TASKBAR + WM_HINTS.input=False active.';
    } catch {
      this.available = false;
      this.detail = 'libX11 unavailable; using Electron focusable:false + showInactive().';
    }
  }

  attachWindow(handle: bigint, options: { passive: boolean; keepOnTop: boolean }): boolean {
    if (!this.available) return false;
    try {
      if (this.isWayland && this.layerShell) {
        this.gtkLayerInit(handle);
        this.gtkLayerSetLayer(handle, GTK_LAYER_SHELL_LAYER_OVERLAY);
        this.gtkLayerSetKeyboardMode(handle, options.passive ? GTK_LAYER_SHELL_KEYBOARD_MODE_NONE : GTK_LAYER_SHELL_KEYBOARD_MODE_ON_DEMAND);
        return true;
      }
      return this.applyX11(handle, options.passive, options.keepOnTop);
    } catch {
      return false;
    }
  }

  detachWindow(handle: bigint): void {
    this.x11States.delete(handle);
  }

  setPassive(handle: bigint, passive: boolean, keepOnTop: boolean): boolean {
    if (!this.available) return false;
    try {
      if (this.isWayland && this.layerShell) {
        this.gtkLayerSetKeyboardMode(handle, passive ? GTK_LAYER_SHELL_KEYBOARD_MODE_NONE : GTK_LAYER_SHELL_KEYBOARD_MODE_ON_DEMAND);
        return true;
      }
      return this.applyX11(handle, passive, keepOnTop);
    } catch {
      return false;
    }
  }

  private applyX11(handle: bigint, passive: boolean, keepOnTop: boolean): boolean {
    if (!this.display) return false;
    this.x11States.set(handle, passive);
    const XA_ATOM = 4n;
    const PropModeReplace = 0;

    const wmType = BigInt(this.XInternAtom(this.display, '_NET_WM_WINDOW_TYPE', false));
    const typeUtility = BigInt(this.XInternAtom(this.display, '_NET_WM_WINDOW_TYPE_UTILITY', false));
    this.XChangeProperty(this.display, handle, wmType, XA_ATOM, 32, PropModeReplace, [typeUtility], 1);

    const wmState = BigInt(this.XInternAtom(this.display, '_NET_WM_STATE', false));
    const stateSkip = BigInt(this.XInternAtom(this.display, '_NET_WM_STATE_SKIP_TASKBAR', false));
    const states = [stateSkip];
    if (keepOnTop) {
      states.push(BigInt(this.XInternAtom(this.display, '_NET_WM_STATE_ABOVE', false)));
    }
    this.XChangeProperty(this.display, handle, wmState, XA_ATOM, 32, PropModeReplace, states, states.length);

    // XWMHints: offset 0 = long flags (bit 0 = InputHint), offset sizeof(long) = Bool input
    const koffi = loadKoffi();
    if (koffi?.encode && koffi?.decode) {
      let hintsPtr = BigInt(this.XGetWMHints(this.display, handle));
      const allocated = hintsPtr === 0n;
      if (allocated) hintsPtr = BigInt(this.XAllocWMHints());
      if (hintsPtr !== 0n) {
        const longT = process.arch === 'x64' || process.arch === 'arm64' ? 'int64_t' : 'int32_t';
        const hints = koffi.decode(hintsPtr, { flags: longT, input: 'int32_t' }) as { flags: bigint | number; input: number };
        const nextFlags = BigInt(hints.flags) | 1n; // InputHint
        koffi.encode(hintsPtr, { flags: longT, input: 'int32_t' }, { flags: nextFlags, input: passive ? 0 : 1 });
        this.XSetWMHints(this.display, handle, hintsPtr);
        this.XFree(hintsPtr);
      }
    }

    this.XFlush(this.display);
    return true;
  }

  showNoActivate(_handle: bigint, _keepOnTop: boolean): boolean {
    if (this.display && this.XFlush) {
      try {
        this.XFlush(this.display);
      } catch { }
    }
    return this.available;
  }

  captureForegroundWindow(excludeHandles: ReadonlySet<bigint>): bigint | null {
    if (!this.available || this.isWayland || !this.display) return null;
    try {
      const focusOut = [0n];
      const revertOut = [0];
      this.XGetInputFocus(this.display, focusOut, revertOut);
      const win = BigInt(focusOut[0] ?? 0n);
      if (win <= 1n || excludeHandles.has(win)) return null;
      return win;
    } catch {
      return null;
    }
  }

  restoreForegroundWindow(targetHandle: bigint): boolean {
    if (!this.available || this.isWayland || !this.display || targetHandle === 0n) return false;
    try {
      this.XSetInputFocus(this.display, targetHandle, 1 /* RevertToPointerRoot */, 0n /* CurrentTime */);
      this.XFlush(this.display);
      return true;
    } catch {
      return false;
    }
  }
}

export function createNativeFocusBackend(platform: string = process.platform): NativeFocusBackend {
  const koffi = loadKoffi();
  if (platform === 'win32') return new Win32FocusBackend(koffi);
  if (platform === 'darwin') return new DarwinFocusBackend(koffi);
  if (platform === 'linux') return new LinuxFocusBackend(koffi);
  return {
    name: `${platform}-electron`,
    available: false,
    detail: `Platform ${platform} uses Electron focusable:false + showInactive().`,
    attachWindow: () => false,
    detachWindow: () => { },
    setPassive: () => false,
    showNoActivate: () => false,
    captureForegroundWindow: () => null,
    restoreForegroundWindow: () => false,
  };
}

interface AttachedEntry {
  win: FocusWindowLike;
  handle: bigint;
  keepOnTop: boolean;
  cleanup: () => void;
}

/**
 * Coordinates cross-platform non-focus-stealing overlay behavior across Windows, macOS, and Linux,
 * plus hotkey/modifier-gated On-Demand Typing Mode with full OS foreground restoration on completion.
 */
export class FocusProtectionService {
  private readonly backend: NativeFocusBackend;
  private readonly platform: string;
  private readonly onTypingChange: ((active: boolean) => void) | undefined;
  private readonly windows = new Map<FocusWindowLike, AttachedEntry>();
  private readonly handles = new Set<bigint>();
  private typingMode = false;
  private activeTypingWindow: FocusWindowLike | null = null;
  private savedForegroundHandle: bigint | null = null;

  constructor(options?: {
    platform?: string;
    backend?: NativeFocusBackend;
    onTypingChange?: (active: boolean) => void;
  }) {
    this.platform = options?.platform ?? process.platform;
    this.backend = options?.backend ?? createNativeFocusBackend(this.platform);
    this.onTypingChange = options?.onTypingChange;
  }

  isTypingMode(): boolean {
    return this.typingMode;
  }

  getStatus(): FocusProtectionStatus {
    return {
      active: !this.typingMode,
      typingMode: this.typingMode,
      platform: this.platform,
      backend: this.backend.name,
      nativeHooked: this.backend.available && this.handles.size > 0,
      hasSavedForeground: this.savedForegroundHandle !== null,
      detail: this.backend.detail,
    };
  }

  attach(win: FocusWindowLike, options: { keepOnTop?: boolean } = {}): void {
    if (win.isDestroyed() || this.windows.has(win)) return;
    const keepOnTop = options.keepOnTop ?? true;

    let handle: bigint | null = null;
    try {
      handle = readNativeHandle(win.getNativeWindowHandle?.());
    } catch {
      handle = null;
    }

    const passive = !this.typingMode;
    try {
      win.setFocusable?.(!passive);
      win.setSkipTaskbar(true);
      win.setAlwaysOnTop(keepOnTop, keepOnTop ? 'screen-saver' : 'normal');
    } catch { }

    if (handle !== null && handle !== 0n) {
      this.handles.add(handle);
      this.backend.attachWindow(handle, { passive, keepOnTop });
    }

    const bound: Array<{ target: any; event: string; fn: (...args: any[]) => void }> = [];
    const listen = (target: any, event: string, fn: (...args: any[]) => void): void => {
      if (!target || typeof target.on !== 'function') return;
      target.on(event, fn);
      bound.push({ target, event, fn });
    };

    listen(win, 'show', () => this.reassertWindow(win));
    listen(win, 'restore', () => this.reassertWindow(win));
    listen(win, 'resized', () => this.reassertWindow(win));
    listen(win, 'moved', () => this.reassertWindow(win));
    listen(win, 'blur', () => {
      // If user leaves Typing Mode by clicking another OS window, cleanly re-arm passive hooks
      // without overriding where the user just clicked.
      if (this.typingMode && this.activeTypingWindow === win) {
        this.disarmTypingWithoutStealing();
      }
    });

    if (screen && typeof screen.on === 'function') {
      listen(screen, 'display-metrics-changed', () => this.reassertWindow(win));
    }

    const cleanup = (): void => {
      for (const item of bound) {
        try {
          item.target.removeListener?.(item.event, item.fn);
        } catch { }
      }
      if (handle !== null && handle !== 0n) {
        this.backend.detachWindow(handle);
        this.handles.delete(handle);
      }
      this.windows.delete(win);
      if (this.activeTypingWindow === win) {
        this.typingMode = false;
        this.activeTypingWindow = null;
        this.savedForegroundHandle = null;
      }
    };

    win.once?.('closed', cleanup);
    this.windows.set(win, { win, handle: handle ?? 0n, keepOnTop, cleanup });
  }

  setKeepOnTop(win: FocusWindowLike, keepOnTop: boolean): void {
    const entry = this.windows.get(win);
    if (entry) entry.keepOnTop = keepOnTop;
    if (win.isDestroyed()) return;
    try {
      win.setAlwaysOnTop(keepOnTop, keepOnTop ? 'screen-saver' : 'normal');
    } catch { }
    if (entry && entry.handle !== 0n) {
      this.backend.setPassive(entry.handle, !this.typingMode || this.activeTypingWindow !== win, keepOnTop);
    }
  }

  reassertWindow(win: FocusWindowLike): void {
    const entry = this.windows.get(win);
    if (!entry || win.isDestroyed()) return;
    const isTypingForThisWin = this.typingMode && this.activeTypingWindow === win;
    const passive = !isTypingForThisWin;
    try {
      win.setFocusable?.(!passive);
      win.setSkipTaskbar(true);
      win.setAlwaysOnTop(entry.keepOnTop, entry.keepOnTop ? 'screen-saver' : 'normal');
    } catch { }
    if (entry.handle !== 0n) {
      this.backend.setPassive(entry.handle, passive, entry.keepOnTop);
    }
  }

  showInactive(win: FocusWindowLike): void {
    if (win.isDestroyed()) return;
    const entry = this.windows.get(win);
    const keepOnTop = entry?.keepOnTop ?? true;
    const passive = !(this.typingMode && this.activeTypingWindow === win);

    try {
      win.setFocusable?.(!passive);
      win.setSkipTaskbar(true);
      win.setAlwaysOnTop(keepOnTop, keepOnTop ? 'screen-saver' : 'normal');
      if (typeof win.showInactive === 'function') win.showInactive();
      else win.show();
    } catch { }

    if (entry && entry.handle !== 0n) {
      this.backend.setPassive(entry.handle, passive, keepOnTop);
      if (passive) {
        this.backend.showNoActivate(entry.handle, keepOnTop);
      }
    }
  }

  /**
   * Enters On-Demand Typing Mode:
   * 1. Saves current OS foreground window handle.
   * 2. Temporarily permits focus on target GigaAgent window.
   * 3. Brings GigaAgent to keyboard focus so user can type into input fields.
   */
  enterTypingMode(win: FocusWindowLike): boolean {
    if (win.isDestroyed()) return false;
    const entry = this.windows.get(win);
    const keepOnTop = entry?.keepOnTop ?? true;

    if (!this.typingMode) {
      this.savedForegroundHandle = this.backend.captureForegroundWindow(this.handles);
    }

    this.typingMode = true;
    this.activeTypingWindow = win;

    if (entry && entry.handle !== 0n) {
      this.backend.setPassive(entry.handle, false, keepOnTop);
    }
    try {
      win.setFocusable?.(true);
      win.setSkipTaskbar(true);
      win.setAlwaysOnTop(keepOnTop, keepOnTop ? 'screen-saver' : 'normal');
      if (win.isMinimized()) win.show();
      else win.show();
      win.focus();
    } catch { }

    logDiag('FocusProtection', 'Entered on-demand typing mode', {
      savedForeground: this.savedForegroundHandle ? `0x${this.savedForegroundHandle.toString(16)}` : null,
      platform: this.platform,
    });
    this.onTypingChange?.(true);
    return true;
  }

  /**
   * Exits On-Demand Typing Mode and programmatically restores OS foreground focus
   * back to the previously active application window.
   */
  exitTypingMode(win?: FocusWindowLike | null): boolean {
    const targetWin = win ?? this.activeTypingWindow;
    const saved = this.savedForegroundHandle;

    this.typingMode = false;
    this.activeTypingWindow = null;
    this.savedForegroundHandle = null;

    if (targetWin && !targetWin.isDestroyed()) {
      const entry = this.windows.get(targetWin);
      const keepOnTop = entry?.keepOnTop ?? true;
      try {
        targetWin.blur?.();
        targetWin.setFocusable?.(false);
        targetWin.setSkipTaskbar(true);
        targetWin.setAlwaysOnTop(keepOnTop, keepOnTop ? 'screen-saver' : 'normal');
      } catch { }
      if (entry && entry.handle !== 0n) {
        this.backend.setPassive(entry.handle, true, keepOnTop);
      }
    }

    const restored = saved !== null && saved !== 0n ? this.backend.restoreForegroundWindow(saved) : false;

    if (targetWin && !targetWin.isDestroyed()) {
      const entry = this.windows.get(targetWin);
      const keepOnTop = entry?.keepOnTop ?? true;
      if (entry && entry.handle !== 0n) {
        this.backend.showNoActivate(entry.handle, keepOnTop);
      } else {
        try {
          if (typeof targetWin.showInactive === 'function') targetWin.showInactive();
        } catch { }
      }
    }

    logDiag('FocusProtection', 'Exited typing mode and restored passive overlay', {
      restoredForeground: restored,
      savedForeground: saved ? `0x${saved.toString(16)}` : null,
    });
    this.onTypingChange?.(false);
    return true;
  }

  private disarmTypingWithoutStealing(): void {
    const win = this.activeTypingWindow;
    this.typingMode = false;
    this.activeTypingWindow = null;
    this.savedForegroundHandle = null;
    if (win && !win.isDestroyed()) {
      const entry = this.windows.get(win);
      const keepOnTop = entry?.keepOnTop ?? true;
      try {
        win.setFocusable?.(false);
        win.setSkipTaskbar(true);
        win.setAlwaysOnTop(keepOnTop, keepOnTop ? 'screen-saver' : 'normal');
      } catch { }
      if (entry && entry.handle !== 0n) {
        this.backend.setPassive(entry.handle, true, keepOnTop);
      }
    }
    this.onTypingChange?.(false);
  }

  destroy(): void {
    for (const entry of [...this.windows.values()]) {
      entry.cleanup();
    }
    this.windows.clear();
    this.handles.clear();
    this.typingMode = false;
    this.activeTypingWindow = null;
    this.savedForegroundHandle = null;
  }
}

export function attachBrowserWindowFocusProtection(
  service: FocusProtectionService,
  win: BrowserWindow,
  options?: { keepOnTop?: boolean },
): void {
  service.attach(win as unknown as FocusWindowLike, options);
}
