import { memo } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import type { GhostState, InvisibilityStatus, WindowBounds, WindowMode } from '@shared/types';
import { BrandMark, Icon } from './Icon';

const GHOST_LABEL: Record<GhostState, string> = { off: 'Off', applying: 'Applying…', active: 'On', unsupported: 'Unavailable', error: 'Error' };
const winApi = (window as { api?: typeof window.api }).api ?? null;

interface TitleBarProps {
  ghost: InvisibilityStatus | null;
  onToggleGhost: () => void;
  windowMode: WindowMode;
  onToggleWindowMode: () => void;
  onOpenSettings: () => void;
  answerFocused: boolean;
  onToggleAnswerView?: () => void;
  onHide: () => void;
  onMinimize: () => void;
  onExit: () => void;
}

export const TitleBar = memo(function TitleBar({ ghost, onToggleGhost, windowMode, onToggleWindowMode, onOpenSettings, answerFocused, onToggleAnswerView, onHide, onMinimize, onExit }: TitleBarProps) {
  const state: GhostState = ghost?.state ?? (ghost?.enabled ? 'active' : 'off');
  const unavailable = state === 'unsupported' || !ghost;
  const expanded = windowMode === 'expanded';

  const onDragStart = (e: ReactPointerEvent<HTMLElement>): void => {
    if (e.button !== 0 || !winApi?.window?.getBounds || !winApi?.window?.setBounds) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, a, input, select, textarea, .titlebar__actions')) return;

    const startX = e.screenX;
    const startY = e.screenY;
    let active = true;
    let startBounds: WindowBounds | null = null;

    const onMove = (ev: PointerEvent): void => {
      if (!active || !startBounds) return;
      winApi.window.setBounds({
        x: Math.round(startBounds.x + (ev.screenX - startX)),
        y: Math.round(startBounds.y + (ev.screenY - startY)),
        width: startBounds.width,
        height: startBounds.height,
      });
    };

    const cleanup = (): void => {
      active = false;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', cleanup);
      window.removeEventListener('pointercancel', cleanup);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', cleanup);
    window.addEventListener('pointercancel', cleanup);

    void winApi.window.getBounds().then((res) => {
      if (active && res.ok) {
        startBounds = res.value;
      }
    });
  };

  return (
    <header className="titlebar" onPointerDown={onDragStart}>
      <div className="titlebar__brand">
        <BrandMark />
        <h1 className="titlebar__name">GigaAgent</h1>
      </div>
      <div className="titlebar__actions">
        {onToggleAnswerView && (
          <button
            type="button"
            className="icon-btn"
            onClick={onToggleAnswerView}
            aria-label={answerFocused ? 'Show workspace' : 'Focus answer'}
            aria-keyshortcuts="3"
            title={answerFocused ? 'Show workspace (3)' : 'Focus answer (3)'}
          >
            <Icon name={answerFocused ? 'panelLeft' : 'sparkles'} size={15} />
          </button>
        )}
        <button
          type="button"
          className={`ghost-pill ghost-pill--${state}`}
          onClick={onToggleGhost}
          disabled={unavailable || state === 'applying'}
          aria-pressed={state === 'active'}
          aria-label={`Ghost Mode: ${GHOST_LABEL[state]}. Leaves this window out of screen captures on this computer.`}
          title={
            unavailable
              ? (ghost?.detail ?? 'Ghost Mode is unavailable.')
              : state === 'error'
                ? `Ghost Mode failed: ${ghost?.error ?? 'unknown error'}. Click to retry.`
                : 'Ghost Mode & Cursor Passthrough — leaves this window out of screen captures and passes through cursor interaction to background windows (Ctrl+Shift+H)'
          }
        >
          <Icon name="ghost" size={14} filled={state === 'active'} />
          <span className="ghost-pill__label">Ghost</span>
          <span className="ghost-pill__state">{GHOST_LABEL[state]}</span>
        </button>
        <button
          type="button"
          className="icon-btn"
          onClick={onToggleWindowMode}
          aria-label={expanded ? 'Return to compact window (Ctrl+E)' : 'Expand to workspace (Ctrl+E)'}
          title={expanded ? 'Compact window (Ctrl+E)' : 'Expand workspace (Ctrl+E)'}
        >
          <Icon name={expanded ? 'collapse' : 'expand'} />
        </button>
        <button type="button" className="icon-btn" onClick={onOpenSettings} aria-label="Settings (Ctrl+,)" title="Settings (Ctrl+,)">
          <Icon name="settings" />
        </button>
        <span className="titlebar__sep" aria-hidden="true" />
        <button type="button" className="icon-btn" onClick={onHide} aria-label="Hide window (Ctrl+Shift+G)" title="Hide window (keeps GigaAgent running — Ctrl+Shift+G)">
          <Icon name="eyeOff" size={15} />
        </button>
        <button type="button" className="icon-btn" onClick={onMinimize} aria-label="Minimise window" title="Minimise">
          <Icon name="minimize" />
        </button>
        <button type="button" className="exit-pill" onClick={onExit} aria-label="Exit GigaAgent" title="Exit GigaAgent completely">
          <Icon name="power" size={13} />
          <span>Exit</span>
        </button>
      </div>
    </header>
  );
});
