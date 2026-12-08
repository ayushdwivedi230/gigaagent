import { isValidAccelerator } from '@shared/settings';
import type { ShortcutSettings } from '@shared/types';

export interface GlobalShortcutApi {
  register(accelerator: string, callback: () => void): boolean;
  unregisterAll(): void;
}

export interface ShortcutBinding {
  key: keyof ShortcutSettings;
  accelerator: string;
  label: string;
  onTrigger: () => void;
}

export interface ShortcutRegistrationResult {
  key: keyof ShortcutSettings;
  accelerator: string;
  label: string;
  ok: boolean;
  error?: string;
}

/**
 * Registers configurable global shortcuts safely and tracks registration status.
 * Rejects single-letter or Shift-only shortcuts so ordinary typing is never intercepted.
 */
export class ShortcutManager {
  private readonly api: GlobalShortcutApi;
  private readonly onError: ((message: string, detail?: string) => void) | undefined;
  private statuses: ShortcutRegistrationResult[] = [];

  constructor(options: { api: GlobalShortcutApi; onError?: (message: string, detail?: string) => void }) {
    this.api = options.api;
    this.onError = options.onError;
  }

  registerAll(bindings: readonly ShortcutBinding[]): ShortcutRegistrationResult[] {
    this.api.unregisterAll();
    const results: ShortcutRegistrationResult[] = [];

    for (const binding of bindings) {
      const accel = binding.accelerator.trim();
      if (!accel) {
        results.push({ key: binding.key, accelerator: '', label: binding.label, ok: true });
        continue;
      }

      if (!isValidAccelerator(accel)) {
        const msg = `Invalid shortcut "${accel}" for "${binding.label}". Global shortcuts must include Ctrl, Alt, or Meta.`;
        this.onError?.(msg);
        results.push({ key: binding.key, accelerator: accel, label: binding.label, ok: false, error: msg });
        continue;
      }

      try {
        const registered = this.api.register(accel, binding.onTrigger);
        if (!registered) {
          const msg = `The shortcut ${accel} (${binding.label}) is already used by another app. Choose a different one in Settings → Shortcuts.`;
          this.onError?.(msg);
          results.push({ key: binding.key, accelerator: accel, label: binding.label, ok: false, error: msg });
        } else {
          results.push({ key: binding.key, accelerator: accel, label: binding.label, ok: true });
        }
      } catch (err) {
        const msg = `The shortcut for "${binding.label}" (${accel}) could not be registered.`;
        this.onError?.(msg, String(err));
        results.push({ key: binding.key, accelerator: accel, label: binding.label, ok: false, error: msg });
      }
    }

    this.statuses = results;
    return results;
  }

  getStatuses(): ShortcutRegistrationResult[] {
    return [...this.statuses];
  }

  unregisterAll(): void {
    try {
      this.api.unregisterAll();
    } finally {
      this.statuses = [];
    }
  }
}
