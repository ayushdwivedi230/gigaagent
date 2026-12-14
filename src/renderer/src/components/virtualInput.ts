import type { InputRouterKeyEvent } from '../../../shared/types';

export const MAX_PROMPT_LENGTH = 4000;

export interface VirtualSelection {
  anchor: number;
  focus: number;
}

export interface VirtualKeyResult {
  value: string;
  selection: VirtualSelection;
  action?: 'submit' | 'escape' | 'quickCapture' | 'copy';
  copiedText?: string;
}

export function clampPos(pos: number, len: number): number {
  return Math.max(0, Math.min(len, pos));
}

export function orderedRange(sel: VirtualSelection, len: number): [number, number] {
  const a = clampPos(sel.anchor, len);
  const b = clampPos(sel.focus, len);
  return a <= b ? [a, b] : [b, a];
}

/** Pure state transition for virtual non-activating keyboard input in AskBar. */
export function applyVirtualKeyEvent(
  value: string,
  selection: VirtualSelection,
  ev: InputRouterKeyEvent,
  maxLength = MAX_PROMPT_LENGTH,
): VirtualKeyResult {
  const keyLower = ev.key.toLowerCase();
  const [lo, hi] = orderedRange(selection, value.length);
  const focusPos = clampPos(selection.focus, value.length);
  const anchorPos = clampPos(selection.anchor, value.length);

  if (ev.key === 'Escape') {
    return { value, selection: { anchor: anchorPos, focus: focusPos }, action: 'escape' };
  }

  if (ev.ctrl && !ev.alt && keyLower === 's') {
    if (!value.trim()) {
      return { value, selection: { anchor: anchorPos, focus: focusPos } };
    }
    return { value: '', selection: { anchor: 0, focus: 0 }, action: 'quickCapture' };
  }

  if (ev.ctrl && !ev.alt && keyLower === 'a') {
    return { value, selection: { anchor: 0, focus: value.length } };
  }

  if (ev.ctrl && !ev.alt && keyLower === 'c') {
    const selected = lo !== hi ? value.slice(lo, hi) : '';
    return selected
      ? { value, selection: { anchor: anchorPos, focus: focusPos }, action: 'copy', copiedText: selected }
      : { value, selection: { anchor: anchorPos, focus: focusPos } };
  }

  if (ev.ctrl && !ev.alt && keyLower === 'x') {
    if (lo === hi) {
      return { value, selection: { anchor: anchorPos, focus: focusPos } };
    }
    const copied = value.slice(lo, hi);
    const next = value.slice(0, lo) + value.slice(hi);
    return { value: next, selection: { anchor: lo, focus: lo }, action: 'copy', copiedText: copied };
  }

  if (ev.ctrl && !ev.alt && keyLower === 'v') {
    const rawPaste = (ev.clipboardText ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const available = Math.max(0, maxLength - (value.length - (hi - lo)));
    const inserted = rawPaste.slice(0, available);
    const next = value.slice(0, lo) + inserted + value.slice(hi);
    const caret = lo + inserted.length;
    return { value: next, selection: { anchor: caret, focus: caret } };
  }

  if (ev.key === 'Enter') {
    if (ev.shift) {
      if (value.length - (hi - lo) >= maxLength) {
        return { value, selection: { anchor: anchorPos, focus: focusPos } };
      }
      const next = value.slice(0, lo) + '\n' + value.slice(hi);
      const caret = lo + 1;
      return { value: next, selection: { anchor: caret, focus: caret } };
    }
    if (!ev.ctrl && !ev.alt) {
      return { value, selection: { anchor: anchorPos, focus: focusPos }, action: 'submit' };
    }
    return { value, selection: { anchor: anchorPos, focus: focusPos } };
  }

  if (ev.key === 'Backspace') {
    if (lo !== hi) {
      const next = value.slice(0, lo) + value.slice(hi);
      return { value: next, selection: { anchor: lo, focus: lo } };
    }
    if (lo === 0) {
      return { value, selection: { anchor: 0, focus: 0 } };
    }
    if (ev.ctrl) {
      let cut = lo;
      while (cut > 0 && /\s/.test(value[cut - 1] ?? '')) cut--;
      while (cut > 0 && !/\s/.test(value[cut - 1] ?? '')) cut--;
      const next = value.slice(0, cut) + value.slice(lo);
      return { value: next, selection: { anchor: cut, focus: cut } };
    }
    const next = value.slice(0, lo - 1) + value.slice(lo);
    return { value: next, selection: { anchor: lo - 1, focus: lo - 1 } };
  }

  if (ev.key === 'Delete') {
    if (lo !== hi) {
      const next = value.slice(0, lo) + value.slice(hi);
      return { value: next, selection: { anchor: lo, focus: lo } };
    }
    if (lo >= value.length) {
      return { value, selection: { anchor: lo, focus: lo } };
    }
    const next = value.slice(0, lo) + value.slice(lo + 1);
    return { value: next, selection: { anchor: lo, focus: lo } };
  }

  if (ev.key === 'ArrowLeft') {
    if (ev.shift) {
      return { value, selection: { anchor: anchorPos, focus: Math.max(0, focusPos - 1) } };
    }
    const caret = lo !== hi ? lo : Math.max(0, lo - 1);
    return { value, selection: { anchor: caret, focus: caret } };
  }

  if (ev.key === 'ArrowRight') {
    if (ev.shift) {
      return { value, selection: { anchor: anchorPos, focus: Math.min(value.length, focusPos + 1) } };
    }
    const caret = lo !== hi ? hi : Math.min(value.length, hi + 1);
    return { value, selection: { anchor: caret, focus: caret } };
  }

  if (ev.key === 'Home') {
    const prevNl = ev.ctrl ? -1 : value.lastIndexOf('\n', Math.max(0, focusPos - 1));
    const target = ev.ctrl || prevNl === -1 ? 0 : prevNl + 1;
    return {
      value,
      selection: ev.shift ? { anchor: anchorPos, focus: target } : { anchor: target, focus: target },
    };
  }

  if (ev.key === 'End') {
    const nextNl = ev.ctrl ? -1 : value.indexOf('\n', focusPos);
    const target = ev.ctrl || nextNl === -1 ? value.length : nextNl;
    return {
      value,
      selection: ev.shift ? { anchor: anchorPos, focus: target } : { anchor: target, focus: target },
    };
  }

  if (ev.text && !ev.ctrl && !ev.alt) {
    const clean = ev.text.replace(/\r/g, '');
    const available = Math.max(0, maxLength - (value.length - (hi - lo)));
    const inserted = clean.slice(0, available);
    if (!inserted) {
      return { value, selection: { anchor: anchorPos, focus: focusPos } };
    }
    const next = value.slice(0, lo) + inserted + value.slice(hi);
    const caret = lo + inserted.length;
    return { value: next, selection: { anchor: caret, focus: caret } };
  }

  return { value, selection: { anchor: anchorPos, focus: focusPos } };
}
