import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SettingsService } from '../src/main/services/settingsService';
import { StartupService, STARTUP_LAUNCH_ARG } from '../src/main/services/startupService';
import type { LoginItemApi } from '../src/main/services/startupService';

function createFakeLoginApi(): {
  api: LoginItemApi;
  calls: Array<{ openAtLogin: boolean; path?: string; args?: string[] }>;
} {
  let current = false;
  const calls: Array<{ openAtLogin: boolean; path?: string; args?: string[] }> = [];
  return {
    calls,
    api: {
      getLoginItemSettings: () => ({ openAtLogin: current }),
      setLoginItemSettings: (settings) => {
        current = settings.openAtLogin;
        calls.push(settings);
      },
    },
  };
}

test('SettingsService: startWithWindows defaults to false and persists safely across restarts', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gigaagent-startup-test-'));
  try {
    const settingsPath = path.join(tmpDir, 'settings.json');
    const svc1 = new SettingsService(settingsPath, null);
    assert.equal(svc1.getClientSettings().startWithWindows, false);

    svc1.saveSettings({ startWithWindows: true });
    assert.equal(svc1.getClientSettings().startWithWindows, true);

    const svc2 = new SettingsService(settingsPath, null);
    assert.equal(svc2.getClientSettings().startWithWindows, true);

    // Invalid types never corrupt startWithWindows.
    svc2.saveSettings({ startWithWindows: 'yes' as never });
    assert.equal(svc2.getClientSettings().startWithWindows, true);

    svc2.saveSettings({ startWithWindows: false });
    const svc3 = new SettingsService(settingsPath, null);
    assert.equal(svc3.getClientSettings().startWithWindows, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('StartupService: registers packaged Windows executable only on win32 and toggles cleanly', () => {
  const fake = createFakeLoginApi();
  const exe = 'C:\\Users\\test\\AppData\\Local\\Programs\\GigaAgent\\GigaAgent.exe';
  const svc = new StartupService({
    api: fake.api,
    platform: 'win32',
    isPackaged: true,
    execPath: exe,
  });

  assert.equal(svc.isSupported(), true);
  assert.equal(svc.isEnabled(), false);

  const on = svc.setEnabled(true);
  assert.deepEqual(on, { ok: true, enabled: true });
  assert.equal(svc.isEnabled(), true);
  assert.deepEqual(fake.calls[0], {
    openAtLogin: true,
    path: exe,
    args: [STARTUP_LAUNCH_ARG],
  });

  const off = svc.setEnabled(false);
  assert.deepEqual(off, { ok: true, enabled: false });
  assert.equal(svc.isEnabled(), false);
  assert.deepEqual(fake.calls[1], {
    openAtLogin: false,
    path: exe,
    args: [STARTUP_LAUNCH_ARG],
  });
});

test('StartupService: dev mode does not pollute Windows startup registry and non-win32 returns unsupported', () => {
  const devFake = createFakeLoginApi();
  const devSvc = new StartupService({
    api: devFake.api,
    platform: 'win32',
    isPackaged: false,
    execPath: 'C:\\repo\\node_modules\\electron\\dist\\electron.exe',
  });
  assert.equal(devSvc.isSupported(), false);
  assert.deepEqual(devSvc.setEnabled(true), { ok: true, enabled: true });
  assert.equal(devFake.calls.length, 0);

  const macSvc = new StartupService({
    api: devFake.api,
    platform: 'darwin',
    isPackaged: true,
    execPath: '/Applications/GigaAgent.app/Contents/MacOS/GigaAgent',
  });
  assert.equal(macSvc.setEnabled(true).ok, false);
});

test('Windows installer & production build configuration preserves user data and CSP audio worklets', () => {
  const root = path.resolve(__dirname, '..');
  const builderYml = fs.readFileSync(path.join(root, 'electron-builder.yml'), 'utf-8');
  assert.match(builderYml, /target:\s*nsis/);
  assert.match(builderYml, /artifactName:\s*GigaAgent-Setup\.exe/);
  assert.match(builderYml, /deleteAppDataOnUninstall:\s*false/);
  assert.match(builderYml, /createStartMenuShortcut:\s*true/);
  assert.match(builderYml, /createDesktopShortcut:\s*false/);
  assert.match(builderYml, /include:\s*build\/installer\.nsh/);
  assert.match(builderYml, /icon:\s*build\/icon\.ico/);

  const nsh = fs.readFileSync(path.join(root, 'build', 'installer.nsh'), 'utf-8');
  assert.match(nsh, /Create a Desktop shortcut/);
  assert.match(nsh, /customUnInstall/);

  assert.equal(fs.existsSync(path.join(root, 'build', 'icon.ico')), true);
  assert.ok(fs.statSync(path.join(root, 'build', 'icon.ico')).size > 1000);

  const viteCfg = fs.readFileSync(path.join(root, 'electron.vite.config.ts'), 'utf-8');
  assert.match(viteCfg, /script-src 'self' blob:/);
  assert.match(viteCfg, /worker-src 'self' blob:/);
});
