import path from 'node:path';

export interface LoginItemApi {
  getLoginItemSettings(options?: { path?: string; args?: string[] }): { openAtLogin: boolean };
  setLoginItemSettings(settings: { openAtLogin: boolean; path?: string; args?: string[] }): void;
}

export interface StartupServiceOptions {
  api?: LoginItemApi;
  platform?: string;
  isPackaged?: boolean;
  execPath?: string;
  appPath?: string;
}

export const STARTUP_LAUNCH_ARG = '--started-at-login';

/**
 * Manages optional Windows login startup via Electron's native login-item API.
 * Defaults to disabled; single-instance locking prevents duplicate windows,
 * and startup never triggers audio capture automatically.
 */
export class StartupService {
  private readonly api: LoginItemApi | undefined;
  private readonly platform: string;
  private readonly isPackaged: boolean;
  private readonly execPath: string;
  private readonly appPath: string;

  constructor(options: StartupServiceOptions = {}) {
    this.api = options.api;
    this.platform = options.platform ?? process.platform;
    this.isPackaged = options.isPackaged ?? false;
    this.execPath = options.execPath ?? process.execPath;
    this.appPath = options.appPath ?? '';
  }

  isSupported(): boolean {
    return this.platform === 'win32' && Boolean(this.api) && this.isPackaged;
  }

  launchTarget(): { path: string; args: string[] } {
    if (this.isPackaged) {
      return { path: this.execPath, args: [STARTUP_LAUNCH_ARG] };
    }
    return {
      path: this.execPath,
      args: this.appPath ? [path.resolve(this.appPath), STARTUP_LAUNCH_ARG] : [STARTUP_LAUNCH_ARG],
    };
  }

  isEnabled(): boolean {
    if (!this.isSupported() || !this.api) return false;
    try {
      return this.api.getLoginItemSettings(this.launchTarget()).openAtLogin === true;
    } catch {
      return false;
    }
  }

  setEnabled(enabled: boolean): { ok: boolean; enabled: boolean; error?: string } {
    const want = Boolean(enabled);
    if (this.platform !== 'win32') {
      return { ok: false, enabled: false, error: 'Start with Windows is only supported on Windows.' };
    }
    if (!this.api) {
      return { ok: false, enabled: false, error: 'Windows login item API is unavailable.' };
    }
    // Only register Windows Registry startup entries for packaged/installed builds so dev runs never register electron.exe.
    if (!this.isPackaged) {
      return { ok: true, enabled: want };
    }

    const target = this.launchTarget();
    try {
      this.api.setLoginItemSettings({
        openAtLogin: want,
        path: target.path,
        args: target.args,
      });
      return { ok: true, enabled: want };
    } catch (err) {
      return { ok: false, enabled: this.isEnabled(), error: err instanceof Error ? err.message : String(err) };
    }
  }
}
