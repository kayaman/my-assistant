/**
 * M13 interactions for the workspace, behind one hook so the shell wires them in one place:
 * the command registry (palette `>` actions and global shortcuts), the keyboard shortcuts
 * dialog (`?`), and link hover previews / touch peeks in the editor.
 */
import type { Extension } from '@codemirror/state';
import { type ReactNode, useMemo, useState } from 'react';
import {
  buildCommands,
  type CommandContext,
  currentPlatform,
  type ReadyCommand,
} from '../commands';
import { useCommandShortcuts } from '../useCommandShortcuts';
import { ShortcutsDialog } from './ShortcutsDialog';
import { type LinkInteractionOptions, useLinkInteractions } from './useLinkInteractions';

export type WorkspaceInteractions = {
  /** Everything `buildCommands` needs except the platform and "Show keyboard shortcuts". */
  commands: Omit<CommandContext, 'platform' | 'showShortcuts'>;
  links: LinkInteractionOptions;
  /** The editor's other extensions (attachments); the preview extension is added to them. */
  editorExtensions?: Extension[];
  /** Keys another handler already owns (Workspace binds daily note and full-text search). */
  shortcutsHandledElsewhere?: readonly string[];
};

export function useWorkspaceInteractions(o: WorkspaceInteractions): {
  commands: ReadyCommand[];
  editorExtensions: Extension[];
  overlay: ReactNode;
} {
  const [platform] = useState(currentPlatform);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const commands = buildCommands({
    ...o.commands,
    platform,
    showShortcuts: () => setShortcutsOpen(true),
  });
  useCommandShortcuts(commands, platform, o.shortcutsHandledElsewhere ?? ['daily', 'searchText']);

  const links = useLinkInteractions(o.links);
  const base = o.editorExtensions;
  // The editor reads its extensions once, at mount: keep the array stable.
  const editorExtensions = useMemo(
    () => [...(base ?? []), ...links.extensions],
    [base, links.extensions],
  );

  const overlay = (
    <>
      {links.overlay}
      {shortcutsOpen && (
        <ShortcutsDialog platform={platform} onClose={() => setShortcutsOpen(false)} />
      )}
    </>
  );
  return { commands, editorExtensions, overlay };
}
