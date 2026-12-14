import { contextBridge, ipcRenderer } from 'electron';
import type { IpcRendererEvent } from 'electron';
import { IPC } from '@shared/ipc';
import type { MeetingAssistantApi } from '@shared/ipc';
import type { InputRouterKeyEvent, SessionEvent } from '@shared/types';

// Expose a narrow, typed API. The renderer never sees ipcRenderer, Node, or any secret.
const api: MeetingAssistantApi = {
  session: {
    start: (request) => ipcRenderer.invoke(IPC.sessionStart, request),
    stop: () => ipcRenderer.invoke(IPC.sessionStop),
    snapshot: () => ipcRenderer.invoke(IPC.sessionSnapshot),
    setPaused: (paused) => ipcRenderer.invoke(IPC.sessionPause, paused),
  },
  history: {
    list: () => ipcRenderer.invoke(IPC.historyList),
    get: (id) => ipcRenderer.invoke(IPC.historyGet, id),
    delete: (id) => ipcRenderer.invoke(IPC.historyDelete, id),
    clear: () => ipcRenderer.invoke(IPC.historyClear),
    search: (query) => ipcRenderer.invoke(IPC.historySearch, query),
  },
  settings: {
    get: () => ipcRenderer.invoke(IPC.settingsGet),
    save: (settings) => ipcRenderer.invoke(IPC.settingsSave, settings),
  },
  systemAudio: {
    arm: () => ipcRenderer.invoke(IPC.systemAudioArm),
    disarm: () => ipcRenderer.invoke(IPC.systemAudioDisarm),
  },
  audio: {
    sendChunk: (source, buffer) => {
      ipcRenderer.send(IPC.audioChunk, source, buffer);
    },
  },
  gemini: {
    test: (question) => ipcRenderer.invoke(IPC.geminiTest, question),
  },
  ai: {
    ask: (question, options) => ipcRenderer.invoke(IPC.aiAsk, { question, options }),
    generatePending: (question, options) => ipcRenderer.invoke(IPC.aiGeneratePending, { question, options }),
    clearContext: () => ipcRenderer.invoke(IPC.aiClearContext),
    cancel: (requestId) => ipcRenderer.invoke(IPC.aiCancel, requestId),
    runTool: (request) => ipcRenderer.invoke(IPC.aiRunTool, request),
  },
  library: {
    list: (query) => ipcRenderer.invoke(IPC.libraryList, query),
    save: (item) => ipcRenderer.invoke(IPC.librarySave, item),
    delete: (id) => ipcRenderer.invoke(IPC.libraryDelete, id),
    clear: () => ipcRenderer.invoke(IPC.libraryClear),
  },
  data: {
    exportSession: (request) => ipcRenderer.invoke(IPC.exportSession, request),
    backup: () => ipcRenderer.invoke(IPC.exportBackup),
    wipe: () => ipcRenderer.invoke(IPC.dataWipe),
  },
  screen: {
    getSources: () => ipcRenderer.invoke(IPC.screenGetSources),
    capture: (sourceId) => ipcRenderer.invoke(IPC.screenCapture, sourceId),
    confirm: (screenshotId) => ipcRenderer.invoke(IPC.screenConfirm, screenshotId),
    discard: (screenshotId) => ipcRenderer.invoke(IPC.screenDiscard, screenshotId),
    clearContext: () => ipcRenderer.invoke(IPC.screenClearContext),
    getContext: () => ipcRenderer.invoke(IPC.screenGetContext),
    analyze: (request) => ipcRenderer.invoke(IPC.screenAnalyze, request),
  },
  diagnostics: {
    get: () => ipcRenderer.invoke(IPC.diagnosticsGet),
    export: () => ipcRenderer.invoke(IPC.diagnosticsExport),
  },
  diag: {
    log: (category, message, data) => {
      ipcRenderer.send(IPC.diagLog, category, message, data);
    },
  },
  window: {
    minimize: () => { void ipcRenderer.invoke(IPC.windowMinimize); },
    hide: () => { void ipcRenderer.invoke(IPC.windowHide); },
    close: () => { void ipcRenderer.invoke(IPC.windowClose); },
    exit: () => { void ipcRenderer.invoke(IPC.windowExit); },
    setMode: (mode) => ipcRenderer.invoke(IPC.windowSetMode, mode),
    setAlwaysOnTop: (value) => ipcRenderer.invoke(IPC.windowSetAlwaysOnTop, value),
    getBounds: () => ipcRenderer.invoke(IPC.windowGetBounds),
    setBounds: (bounds) => {
      ipcRenderer.send(IPC.windowSetBounds, bounds);
    },
    setIgnoreMouseEvents: (ignore, options) =>
      ipcRenderer.invoke(IPC.windowSetIgnoreMouseEvents, { ignore, forward: options?.forward ?? true }),
    getFocusProtectionStatus: () => ipcRenderer.invoke(IPC.focusProtectionStatus),
    showDecoyCursor: (point) => ipcRenderer.invoke(IPC.decoyCursorShow, point),
    hideDecoyCursor: () => ipcRenderer.invoke(IPC.decoyCursorHide),
  },
  inputRouter: {
    setEnabled: (enabled) => ipcRenderer.invoke(IPC.inputRouterSetEnabled, enabled),
    copyText: (text) => ipcRenderer.invoke(IPC.inputRouterCopyText, text),
    onStateChanged: (cb) => {
      const handler = (_event: IpcRendererEvent, payload: { enabled: boolean }): void => cb(payload);
      ipcRenderer.on(IPC.inputRouterStateChanged, handler);
      return () => {
        ipcRenderer.removeListener(IPC.inputRouterStateChanged, handler);
      };
    },
    onKeyEvent: (cb) => {
      const handler = (_event: IpcRendererEvent, payload: InputRouterKeyEvent): void => cb(payload);
      ipcRenderer.on(IPC.inputRouterKeyEvent, handler);
      return () => {
        ipcRenderer.removeListener(IPC.inputRouterKeyEvent, handler);
      };
    },
  },
  invisibility: {
    getStatus: () => ipcRenderer.invoke(IPC.invisibilityGet),
    setEnabled: (enabled) => ipcRenderer.invoke(IPC.invisibilitySet, enabled),
  },
  quickAction: {
    trigger: (command) => ipcRenderer.invoke(IPC.quickActionTrigger, command),
    hide: () => ipcRenderer.invoke(IPC.quickActionHide),
    showMainWindow: () => ipcRenderer.invoke(IPC.quickActionShowMain),
    getState: () => ipcRenderer.invoke(IPC.quickActionGetState),
    reportState: (report) => {
      ipcRenderer.send(IPC.quickActionReportState, report);
    },
    setHeight: (height) => ipcRenderer.invoke(IPC.quickActionSetHeight, height),
  },
  speaker: {
    getState: () => ipcRenderer.invoke(IPC.speakerGetState),
    setRole: (speakerId, role) => ipcRenderer.invoke(IPC.speakerSetRole, { speakerId, role }),
    startCalibration: (options) => ipcRenderer.invoke(IPC.speakerStartCalibration, options),
    finishCalibration: (interviewerSpeakerId) => ipcRenderer.invoke(IPC.speakerFinishCalibration, interviewerSpeakerId),
    setInPersonMode: (enabled) => ipcRenderer.invoke(IPC.speakerSetInPersonMode, enabled),
  },
  onEvent: (listener) => {
    const handler = (_event: IpcRendererEvent, payload: SessionEvent): void => listener(payload);
    ipcRenderer.on(IPC.event, handler);
    return () => {
      ipcRenderer.removeListener(IPC.event, handler);
    };
  },
};

contextBridge.exposeInMainWorld('api', api);
