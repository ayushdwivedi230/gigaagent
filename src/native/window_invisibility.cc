/**
 * Native Node-API (N-API) Addon for Electron
 * 1. Window Screen-Share Invisibility & Capture Exclusion
 * 2. Focus-Safe Low-Level Keyboard Input Router (Windows WH_KEYBOARD_LL)
 */

#include <node_api.h>
#include <atomic>
#include <cstring>
#include <string>
#include <thread>

#if defined(_WIN32)
  #ifndef WIN32_LEAN_AND_MEAN
    #define WIN32_LEAN_AND_MEAN
  #endif
  #include <windows.h>

  #ifndef WDA_EXCLUDEFROMCAPTURE
    #define WDA_EXCLUDEFROMCAPTURE 0x00000011
  #endif
  #ifndef WDA_NONE
    #define WDA_NONE 0x00000000
  #endif
#elif defined(__APPLE__)
  #import <Cocoa/Cocoa.h>
#endif

// ============================================================================
// 1. Window Invisibility (Existing)
// ============================================================================

napi_value SetWindowInvisibility(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value args[2];
  napi_status status = napi_get_cb_info(env, info, &argc, args, NULL, NULL);
  if (status != napi_ok || argc < 2) {
    napi_throw_type_error(env, NULL, "Expected 2 arguments: (handleBuffer: Buffer, enable: boolean)");
    return NULL;
  }

  bool is_buffer = false;
  napi_is_buffer(env, args[0], &is_buffer);
  if (!is_buffer) {
    napi_throw_type_error(env, NULL, "First argument must be a native window handle Buffer");
    return NULL;
  }

  void* data = NULL;
  size_t length = 0;
  napi_get_buffer_info(env, args[0], &data, &length);
  if (!data || length < sizeof(void*)) {
    napi_throw_range_error(env, NULL, "Invalid handle buffer length");
    return NULL;
  }

  bool enable = true;
  napi_get_value_bool(env, args[1], &enable);

  bool success = false;

#if defined(_WIN32)
  HWND hwnd = *reinterpret_cast<HWND*>(data);
  if (hwnd && IsWindow(hwnd)) {
    DWORD affinity = enable ? WDA_EXCLUDEFROMCAPTURE : WDA_NONE;
    BOOL res = SetWindowDisplayAffinity(hwnd, affinity);
    success = (res != FALSE);
  } else {
    napi_throw_error(env, NULL, "Invalid HWND provided in handle buffer");
    return NULL;
  }

#elif defined(__APPLE__)
  @autoreleasepool {
    void* ptr = *reinterpret_cast<void**>(data);
    if (ptr) {
      NSWindow* window = nil;
      id obj = (__bridge id)ptr;
      if ([obj isKindOfClass:[NSWindow class]]) {
        window = (NSWindow*)obj;
      } else if ([obj isKindOfClass:[NSView class]]) {
        window = [(NSView*)obj window];
      }

      if (window) {
        window.sharingType = enable ? NSWindowSharingNone : NSWindowSharingReadOnly;
        success = true;
      } else {
        napi_throw_error(env, NULL, "Failed to resolve NSWindow from native handle pointer");
        return NULL;
      }
    }
  }

#else
  success = false;
#endif

  napi_value result;
  napi_get_boolean(env, success, &result);
  return result;
}

// ============================================================================
// 2. Focus-Safe Low-Level Keyboard Input Router (Windows WH_KEYBOARD_LL)
// ============================================================================

#if defined(_WIN32)

struct KeyEventPayload {
  std::string key;
  std::string text;
  uint32_t vkCode;
  bool ctrl;
  bool shift;
  bool alt;
};

static std::atomic<bool> g_routingEnabled{false};
static std::atomic<bool> g_hookRunning{false};
static std::atomic<bool> g_stopRequested{false};
static std::atomic<DWORD> g_hookThreadId{0};
static HHOOK g_keyboardHook = NULL;
static HANDLE g_hookReadyEvent = NULL;
static std::thread g_hookThread;
static napi_threadsafe_function g_tsfn = NULL;

static std::string WideToUtf8(const wchar_t* wstr, int len) {
  if (len <= 0) return "";
  int utf8Len = WideCharToMultiByte(CP_UTF8, 0, wstr, len, NULL, 0, NULL, NULL);
  if (utf8Len <= 0) return "";
  std::string out(utf8Len, '\0');
  WideCharToMultiByte(CP_UTF8, 0, wstr, len, &out[0], utf8Len, NULL, NULL);
  return out;
}

static std::string MapSpecialKey(DWORD vkCode) {
  switch (vkCode) {
    case VK_BACK: return "Backspace";
    case VK_TAB: return "Tab";
    case VK_RETURN: return "Enter";
    case VK_ESCAPE: return "Escape";
    case VK_DELETE: return "Delete";
    case VK_LEFT: return "ArrowLeft";
    case VK_RIGHT: return "ArrowRight";
    case VK_UP: return "ArrowUp";
    case VK_DOWN: return "ArrowDown";
    case VK_HOME: return "Home";
    case VK_END: return "End";
    default: return "";
  }
}

static bool IsModifierKey(DWORD vkCode) {
  return vkCode == VK_SHIFT || vkCode == VK_LSHIFT || vkCode == VK_RSHIFT ||
         vkCode == VK_CONTROL || vkCode == VK_LCONTROL || vkCode == VK_RCONTROL ||
         vkCode == VK_MENU || vkCode == VK_LMENU || vkCode == VK_RMENU ||
         vkCode == VK_LWIN || vkCode == VK_RWIN || vkCode == VK_CAPITAL;
}

static void CallJsKeyEvent(napi_env env, napi_value js_cb, void* /*context*/, void* data) {
  KeyEventPayload* payload = static_cast<KeyEventPayload*>(data);
  if (!payload) return;

  if (env != NULL && js_cb != NULL) {
    napi_value obj;
    napi_create_object(env, &obj);

    napi_value vKey, vText, vVk, vCtrl, vShift, vAlt;
    napi_create_string_utf8(env, payload->key.c_str(), payload->key.size(), &vKey);
    napi_create_string_utf8(env, payload->text.c_str(), payload->text.size(), &vText);
    napi_create_uint32(env, payload->vkCode, &vVk);
    napi_get_boolean(env, payload->ctrl, &vCtrl);
    napi_get_boolean(env, payload->shift, &vShift);
    napi_get_boolean(env, payload->alt, &vAlt);

    napi_set_named_property(env, obj, "key", vKey);
    napi_set_named_property(env, obj, "text", vText);
    napi_set_named_property(env, obj, "vkCode", vVk);
    napi_set_named_property(env, obj, "ctrl", vCtrl);
    napi_set_named_property(env, obj, "shift", vShift);
    napi_set_named_property(env, obj, "alt", vAlt);

    napi_value global;
    napi_get_global(env, &global);
    napi_call_function(env, global, js_cb, 1, &obj, NULL);
  }

  delete payload;
}

static LRESULT CALLBACK LowLevelKeyboardProc(int nCode, WPARAM wParam, LPARAM lParam) {
  if (nCode == HC_ACTION && g_routingEnabled.load(std::memory_order_relaxed)) {
    const KBDLLHOOKSTRUCT* kb = reinterpret_cast<const KBDLLHOOKSTRUCT*>(lParam);
    const DWORD vk = kb->vkCode;

    const bool altDown = (GetAsyncKeyState(VK_MENU) & 0x8000) != 0;
    const bool ctrlDown = (GetAsyncKeyState(VK_CONTROL) & 0x8000) != 0;
    const bool shiftDown = (GetAsyncKeyState(VK_SHIFT) & 0x8000) != 0;

    // Never trap OS navigation shortcuts (Alt+Tab, Alt+F4, Win keys)
    if (vk == VK_LWIN || vk == VK_RWIN || (altDown && (vk == VK_TAB || vk == VK_F4))) {
      return CallNextHookEx(g_keyboardHook, nCode, wParam, lParam);
    }

    // Let modifier keys pass through so OS key state stays accurate
    if (IsModifierKey(vk)) {
      return CallNextHookEx(g_keyboardHook, nCode, wParam, lParam);
    }

    const bool isKeyDown = (wParam == WM_KEYDOWN || wParam == WM_SYSKEYDOWN);
    const bool isKeyUp = (wParam == WM_KEYUP || wParam == WM_SYSKEYUP);

    if (isKeyDown && g_tsfn != NULL) {
      KeyEventPayload* payload = new KeyEventPayload();
      payload->vkCode = static_cast<uint32_t>(vk);
      payload->ctrl = ctrlDown;
      payload->shift = shiftDown;
      payload->alt = altDown;

      std::string special = MapSpecialKey(vk);
      if (!special.empty()) {
        payload->key = special;
        payload->text = "";
      } else {
        BYTE keyState[256] = {0};
        if (shiftDown) keyState[VK_SHIFT] = 0x80;
        if (ctrlDown) keyState[VK_CONTROL] = 0x80;
        if (altDown) keyState[VK_MENU] = 0x80;
        if (GetKeyState(VK_CAPITAL) & 0x0001) keyState[VK_CAPITAL] = 0x01;

        wchar_t buf[8] = {0};
        HWND fg = GetForegroundWindow();
        DWORD fgTid = fg ? GetWindowThreadProcessId(fg, NULL) : 0;
        HKL layout = GetKeyboardLayout(fgTid);
        int chars = ToUnicodeEx(vk, kb->scanCode, keyState, buf, 8, 0, layout);

        if (chars > 0 && !ctrlDown && !altDown) {
          payload->text = WideToUtf8(buf, chars);
          payload->key = payload->text;
        } else if (vk >= 'A' && vk <= 'Z') {
          char c = static_cast<char>(vk);
          payload->key = std::string(1, shiftDown ? c : static_cast<char>(c + 32));
          payload->text = "";
        } else if (vk >= '0' && vk <= '9') {
          payload->key = std::string(1, static_cast<char>(vk));
          payload->text = "";
        } else {
          payload->key = "";
          payload->text = "";
        }
      }

      if (napi_call_threadsafe_function(g_tsfn, payload, napi_tsfn_nonblocking) != napi_ok) {
        delete payload;
      }
      return 1; // Swallow keydown so background window never receives it
    }

    if (isKeyUp) {
      return 1; // Swallow matching keyup
    }
  }

  return CallNextHookEx(g_keyboardHook, nCode, wParam, lParam);
}

static void HookThreadMain() {
  MSG dummy;
  // Force Win32 message queue creation before signaling readiness so PostThreadMessageW never races.
  PeekMessageW(&dummy, NULL, WM_USER, WM_USER, PM_NOREMOVE);
  g_hookThreadId.store(GetCurrentThreadId());

  if (!g_stopRequested.load()) {
    g_keyboardHook = SetWindowsHookExW(WH_KEYBOARD_LL, LowLevelKeyboardProc, GetModuleHandleW(NULL), 0);
  }
  if (g_hookReadyEvent != NULL) {
    SetEvent(g_hookReadyEvent);
  }

  if (g_keyboardHook) {
    MSG msg;
    while (!g_stopRequested.load() && GetMessageW(&msg, NULL, 0, 0) > 0) {
      TranslateMessage(&msg);
      DispatchMessageW(&msg);
    }
    UnhookWindowsHookEx(g_keyboardHook);
    g_keyboardHook = NULL;
  }

  g_hookThreadId.store(0);
  g_hookRunning.store(false);
}

#endif // _WIN32

napi_value StartInputRouter(napi_env env, napi_callback_info info) {
  napi_value result;
#if defined(_WIN32)
  size_t argc = 1;
  napi_value args[1];
  napi_get_cb_info(env, info, &argc, args, NULL, NULL);

  if (argc < 1) {
    napi_throw_type_error(env, NULL, "Expected 1 argument: (callback: Function)");
    return NULL;
  }

  napi_valuetype cbType;
  napi_typeof(env, args[0], &cbType);
  if (cbType != napi_function) {
    napi_throw_type_error(env, NULL, "Argument must be a callback function");
    return NULL;
  }

  if (g_hookRunning.load()) {
    napi_get_boolean(env, true, &result);
    return result;
  }

  napi_value resourceName;
  napi_create_string_utf8(env, "GigaAgentInputRouter", NAPI_AUTO_LENGTH, &resourceName);

  napi_status status = napi_create_threadsafe_function(
    env,
    args[0],
    NULL,
    resourceName,
    0,
    1,
    NULL,
    NULL,
    NULL,
    CallJsKeyEvent,
    &g_tsfn
  );

  if (status != napi_ok) {
    napi_get_boolean(env, false, &result);
    return result;
  }

  if (g_hookThread.joinable()) {
    g_hookThread.join();
  }
  if (g_hookReadyEvent != NULL) {
    CloseHandle(g_hookReadyEvent);
    g_hookReadyEvent = NULL;
  }

  g_stopRequested.store(false);
  g_hookReadyEvent = CreateEventW(NULL, TRUE, FALSE, NULL);
  g_hookRunning.store(true);
  g_hookThread = std::thread(HookThreadMain);
  if (g_hookReadyEvent != NULL) {
    WaitForSingleObject(g_hookReadyEvent, 2000);
  }
  const bool started = g_keyboardHook != NULL;
  if (!started) {
    g_stopRequested.store(true);
    if (g_hookThread.joinable()) {
      g_hookThread.join();
    }
    if (g_hookReadyEvent != NULL) {
      CloseHandle(g_hookReadyEvent);
      g_hookReadyEvent = NULL;
    }
    if (g_tsfn != NULL) {
      napi_release_threadsafe_function(g_tsfn, napi_tsfn_abort);
      g_tsfn = NULL;
    }
    g_hookRunning.store(false);
  }
  napi_get_boolean(env, started, &result);
  return result;
#else
  napi_get_boolean(env, false, &result);
  return result;
#endif
}

napi_value StopInputRouter(napi_env env, napi_callback_info /*info*/) {
  napi_value result;
#if defined(_WIN32)
  g_routingEnabled.store(false);
  g_stopRequested.store(true);
  if (g_hookReadyEvent != NULL) {
    WaitForSingleObject(g_hookReadyEvent, 2000);
  }
  DWORD tid = g_hookThreadId.load();
  if (tid != 0) {
    PostThreadMessageW(tid, WM_QUIT, 0, 0);
  }
  if (g_hookThread.joinable()) {
    g_hookThread.join();
  }
  if (g_hookReadyEvent != NULL) {
    CloseHandle(g_hookReadyEvent);
    g_hookReadyEvent = NULL;
  }
  if (g_tsfn != NULL) {
    napi_release_threadsafe_function(g_tsfn, napi_tsfn_abort);
    g_tsfn = NULL;
  }
  napi_get_boolean(env, true, &result);
  return result;
#else
  napi_get_boolean(env, false, &result);
  return result;
#endif
}

napi_value SetInputRoutingEnabled(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value args[1];
  napi_get_cb_info(env, info, &argc, args, NULL, NULL);

  bool enable = false;
  if (argc >= 1) {
    napi_get_value_bool(env, args[0], &enable);
  }

#if defined(_WIN32)
  g_routingEnabled.store(enable, std::memory_order_relaxed);
#endif

  napi_value result;
  napi_get_boolean(env, enable, &result);
  return result;
}

// ============================================================================
// Module Registration
// ============================================================================

napi_value Init(napi_env env, napi_value exports) {
  napi_property_descriptor descs[] = {
    { "setWindowInvisibility", NULL, SetWindowInvisibility, NULL, NULL, NULL, napi_default, NULL },
    { "startInputRouter",      NULL, StartInputRouter,      NULL, NULL, NULL, napi_default, NULL },
    { "stopInputRouter",       NULL, StopInputRouter,       NULL, NULL, NULL, napi_default, NULL },
    { "setInputRoutingEnabled",NULL, SetInputRoutingEnabled,NULL, NULL, NULL, napi_default, NULL }
  };
  napi_define_properties(env, exports, sizeof(descs) / sizeof(descs[0]), descs);
  return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)