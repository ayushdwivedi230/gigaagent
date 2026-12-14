import type { PointerEvent as ReactPointerEvent } from 'react';
import type { WindowBounds } from '@shared/types';

type ResizeDir = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

const DIRS: readonly ResizeDir[] = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];
const winApi = (window as { api?: typeof window.api }).api ?? null;

/** Invisible edge/corner resize strips so frameless transparent windows resize reliably on Windows. */
export function ResizeHandles({ expanded }: { expanded: boolean }) {
  const minW = expanded ? 520 : 300;
  const minH = expanded ? 380 : 340;

  const onPointerDown = (dir: ResizeDir) => (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0 || !winApi?.window?.getBounds || !winApi?.window?.setBounds) return;
    e.preventDefault();
    e.stopPropagation();

    const startX = e.screenX;
    const startY = e.screenY;
    let active = true;
    let startBounds: WindowBounds | null = null;

    const applyMove = (ev: PointerEvent): void => {
      if (!active || !startBounds) return;
      const dx = ev.screenX - startX;
      const dy = ev.screenY - startY;

      let { x, y, width, height } = startBounds;
      if (dir.includes('e')) {
        width = Math.max(minW, startBounds.width + dx);
      }
      if (dir.includes('s')) {
        height = Math.max(minH, startBounds.height + dy);
      }
      if (dir.includes('w')) {
        const nextW = Math.max(minW, startBounds.width - dx);
        x = startBounds.x + (startBounds.width - nextW);
        width = nextW;
      }
      if (dir.includes('n')) {
        const nextH = Math.max(minH, startBounds.height - dy);
        y = startBounds.y + (startBounds.height - nextH);
        height = nextH;
      }

      winApi.window.setBounds({ x, y, width, height });
    };

    const cleanup = (): void => {
      active = false;
      window.removeEventListener('pointermove', applyMove);
      window.removeEventListener('pointerup', cleanup);
      window.removeEventListener('pointercancel', cleanup);
    };

    window.addEventListener('pointermove', applyMove);
    window.addEventListener('pointerup', cleanup);
    window.addEventListener('pointercancel', cleanup);

    void winApi.window.getBounds().then((res) => {
      if (active && res.ok) {
        startBounds = res.value;
      }
    });
  };

  return (
    <>
      {DIRS.map((dir) => (
        <div
          key={dir}
          aria-hidden="true"
          data-interactive="true"
          className={`resize-handle resize-handle--${dir}`}
          onPointerDown={onPointerDown(dir)}
        />
      ))}
    </>
  );
}
