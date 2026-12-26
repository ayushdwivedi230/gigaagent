import fs from 'node:fs';
import path from 'node:path';

let logFilePath: string | null = null;
const LOG_MAX_BYTES = 2 * 1024 * 1024;
function rotateIfNeeded(file: string): void {
  if (fs.existsSync(file) && fs.statSync(file).size >= LOG_MAX_BYTES) {
    const previous = file + '.1';
    if (fs.existsSync(previous)) fs.unlinkSync(previous);
    fs.renameSync(file, previous);
  }
}

export function initDiagnosticsLogger(userDataDir: string): void {
  try {
    logFilePath = path.join(userDataDir, 'diagnostics.log');
    rotateIfNeeded(logFilePath);
    fs.appendFileSync(
      logFilePath,
      `\n=== GigaAgent Diagnostics Started [${new Date().toISOString()}] ===\n`,
    );
  } catch (err) {
    console.warn('[DiagnosticsLogger] Failed to initialize log file', err);
  }
}

export function logDiag(category: string, message: string, data?: Record<string, unknown>): void {
  const ts = new Date().toISOString().split('T')[1]?.replace('Z', '') || '';
  const safe = data ? Object.fromEntries(Object.entries(data).filter(([, value]) => typeof value === 'number' || typeof value === 'boolean')) : null;
  const dataStr = safe ? ` | ${JSON.stringify(safe)}` : '';
  const line = `[${ts}][${category}] ${message}${dataStr}`;

  console.log(line);

  if (logFilePath) {
    try {
      rotateIfNeeded(logFilePath);
      fs.appendFileSync(logFilePath, `${line}\n`);
    } catch {
      // Ignore file append errors
    }
  }
}

