/**
 * M13: what the trail shell offers to other parts of the workspace (the command palette, the
 * link preview): focus and read mode, open beside, close a column, go to a heading. Provided
 * by Workspace; `useTrailCommands()` is null outside it.
 */
import { createContext, useContext } from 'react';
import type { Heading } from '../../outline';

export type TrailCommands = {
  /** Focus mode: only the active column, centred; Ctrl/Cmd-. and the header button; Esc leaves. */
  toggleFocus: () => void;
  focus: boolean;
  /** Read mode for the active note (remembered per note for the session); Ctrl/Cmd-E. */
  toggleRead: () => void;
  reading: boolean;
  /** Open a note as the trail's last column, keeping every column ("Open beside"). */
  openBeside: (noteId: string) => void;
  /** Close a column (default: the active one); Ctrl/Cmd-W. */
  closeColumn: (index?: number) => void;
  /** Headings of the active note, and moving its editor to one (1-based line). */
  headings: Heading[];
  goToHeading: (line: number) => void;
  /** Opens the "Go to heading" list. */
  openOutline: () => void;
};

export const TrailCommandsContext = createContext<TrailCommands | null>(null);

export function useTrailCommands(): TrailCommands | null {
  return useContext(TrailCommandsContext);
}
