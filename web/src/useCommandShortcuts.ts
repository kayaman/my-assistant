import { useEffect, useRef } from 'react';
import { matchesShortcut, type Platform, type ReadyCommand } from './commands';

/** Typing here must never trigger a one-key shortcut like `?`. */
export function isTextTarget(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false;
  if (t.isContentEditable || t.closest('[contenteditable="true"], .cm-editor')) return true;
  if (t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement) return true;
  if (t instanceof HTMLInputElement) {
    return !['button', 'checkbox', 'radio', 'submit', 'reset', 'range', 'color', 'file'].includes(
      t.type,
    );
  }
  return false;
}

/**
 * The command for a key event, if any. Shortcuts without a modifier (`?`) don't fire while
 * typing; none fire behind an open dialog (the palette, a confirmation).
 */
export function commandForKey(
  e: KeyboardEvent,
  commands: readonly ReadyCommand[],
  platform: Platform,
  except: readonly string[] = [],
): ReadyCommand | undefined {
  if (e.defaultPrevented || e.isComposing) return undefined;
  if (typeof document !== 'undefined' && document.querySelector('dialog[open]')) return undefined;
  for (const c of commands) {
    if (!c.shortcut || except.includes(c.id)) continue;
    if (!matchesShortcut(e, c.shortcut, platform)) continue;
    const bare = !/^(Mod|Ctrl|Alt)-/.test(c.shortcut);
    if (bare && isTextTarget(e.target)) return undefined;
    return c;
  }
  return undefined;
}

/**
 * M13: run the registry's shortcuts anywhere in the app (the editor included). `except`
 * names commands whose keys another handler already owns (Workspace binds daily note and
 * full-text search itself).
 */
export function useCommandShortcuts(
  commands: readonly ReadyCommand[],
  platform: Platform,
  except: readonly string[] = [],
) {
  const latest = useRef({ commands, platform, except });
  latest.current = { commands, platform, except };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const l = latest.current;
      const c = commandForKey(e, l.commands, l.platform, l.except);
      if (!c) return;
      e.preventDefault();
      e.stopPropagation();
      c.run();
    };
    addEventListener('keydown', onKey, { capture: true });
    return () => removeEventListener('keydown', onKey, { capture: true });
  }, []);
}
