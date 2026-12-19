/**
 * Kanban boards stored as versioned Markdown notes (`<!-- notes-kanban:v1 -->` + JSON fence).
 * Shared by the web client and the MCP server so board parsing, column/card moves and linked-task
 * markers follow one set of rules.
 */
import type { VaultTask } from './api';
import { extractTasks, type TaskLine, toggleTaskLine } from './notetext';
import { normalizePath, pathKey } from './paths';

export const BOARD_PATH = 'Kanban Board.md';
export const BOARDS_FOLDER = 'Boards';
const BOARD_HEADER = '<!-- notes-kanban:v1 -->';
const TASK_MARKER = /\s*<!-- notes-board-task:([a-zA-Z0-9-]+) -->$/;

export const LABEL_COLORS = ['orange', 'blue', 'green', 'red', 'purple', 'teal'] as const;
export type BoardLabelColor = (typeof LABEL_COLORS)[number];
export type BoardLabel = { id: string; name: string; color: BoardLabelColor };

export const DEFAULT_LABELS: readonly BoardLabel[] = [
  { id: 'priority', name: 'Priority', color: 'orange' },
  { id: 'feature', name: 'Feature', color: 'blue' },
  { id: 'ready', name: 'Ready', color: 'green' },
  { id: 'blocked', name: 'Blocked', color: 'red' },
  { id: 'design', name: 'Design', color: 'purple' },
  { id: 'idea', name: 'Idea', color: 'teal' },
];

export type BoardChecklistItem = { id: string; text: string; done: boolean };
export type BoardColumn = { id: string; title: string; done: boolean; limit?: number };
export type BoardCard = {
  id: string;
  columnId: string;
  title: string;
  description: string;
  labels?: string[];
  dueDate?: string;
  checklist?: BoardChecklistItem[];
} & (
  | { kind: 'card' }
  | { kind: 'task'; noteId: string; taskId: string; previousColumnId?: string }
);
export type Board = {
  version: 1;
  title?: string;
  labels?: BoardLabel[];
  columns: BoardColumn[];
  cards: BoardCard[];
};

export const boardId = () => crypto.randomUUID();

export function isBoardPath(path: string): boolean {
  return pathKey(path) === pathKey(BOARD_PATH) || /^boards\/[^/]+\.md$/i.test(path);
}

export function boardNotesOf<T extends { path: string }>(notes: readonly T[]): T[] {
  return notes
    .filter((n) => isBoardPath(n.path))
    .sort((a, b) => {
      const aPrimary = pathKey(a.path) === pathKey(BOARD_PATH);
      const bPrimary = pathKey(b.path) === pathKey(BOARD_PATH);
      if (aPrimary !== bPrimary) return aPrimary ? -1 : 1;
      return a.path.localeCompare(b.path);
    });
}

export function newBoardPath(name: string): string | undefined {
  const trimmed = name.trim().replace(/\.md$/i, '').trim();
  if (!trimmed || /[/\\]/.test(trimmed)) return undefined;
  try {
    return normalizePath(`${BOARDS_FOLDER}/${trimmed}.md`);
  } catch {
    return undefined;
  }
}

export function newBoard(id: () => string = boardId, title?: string): Board {
  return {
    version: 1,
    ...(title?.trim() ? { title: title.trim() } : {}),
    columns: [
      { id: id(), title: 'To do', done: false },
      { id: id(), title: 'In progress', done: false },
      { id: id(), title: 'Done', done: true },
    ],
    cards: [],
  };
}

export function boardLabels(board: Pick<Board, 'labels'>): BoardLabel[] {
  return board.labels?.length ? board.labels : [...DEFAULT_LABELS];
}

export function serializeBoard(board: Board): string {
  return `${BOARD_HEADER}\n\n\`\`\`json\n${JSON.stringify(board, null, 2)}\n\`\`\`\n`;
}

const VALID_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Refuse unknown or damaged data instead of replacing it with an empty board. */
export function parseBoard(body: string): Board | undefined {
  const match = /^<!-- notes-kanban:v1 -->\n\n```json\n([\s\S]*)\n```\n?$/.exec(body);
  if (!match?.[1]) return undefined;
  try {
    const b: unknown = JSON.parse(match[1]);
    if (!b || typeof b !== 'object') return undefined;
    const data = b as Record<string, unknown>;
    if (data.version !== 1 || !Array.isArray(data.columns) || !Array.isArray(data.cards))
      return undefined;
    if (data.title !== undefined && typeof data.title !== 'string') return undefined;
    if (data.labels !== undefined) {
      if (!Array.isArray(data.labels)) return undefined;
      const labelIds = new Set<string>();
      for (const label of data.labels) {
        if (
          !label ||
          typeof label.id !== 'string' ||
          !label.id ||
          labelIds.has(label.id) ||
          typeof label.name !== 'string' ||
          !label.name.trim() ||
          !LABEL_COLORS.includes(label.color)
        )
          return undefined;
        labelIds.add(label.id);
      }
    }
    const ids = new Set<string>();
    for (const column of data.columns) {
      if (
        !column ||
        typeof column.id !== 'string' ||
        !column.id ||
        ids.has(column.id) ||
        typeof column.title !== 'string' ||
        !column.title.trim() ||
        typeof column.done !== 'boolean' ||
        (column.limit !== undefined &&
          (typeof column.limit !== 'number' || !Number.isInteger(column.limit) || column.limit < 1))
      )
        return undefined;
      ids.add(column.id);
    }
    if (data.columns.filter((c) => c.done).length !== 1 || data.columns.length < 2)
      return undefined;
    const cardIds = new Set<string>();
    const linked = new Set<string>();
    for (const card of data.cards) {
      if (
        !card ||
        typeof card.id !== 'string' ||
        !card.id ||
        cardIds.has(card.id) ||
        typeof card.columnId !== 'string' ||
        !ids.has(card.columnId) ||
        typeof card.title !== 'string' ||
        typeof card.description !== 'string'
      )
        return undefined;
      if (
        card.labels !== undefined &&
        (!Array.isArray(card.labels) || card.labels.some((l: unknown) => typeof l !== 'string'))
      )
        return undefined;
      if (
        card.dueDate !== undefined &&
        (typeof card.dueDate !== 'string' || !VALID_DATE.test(card.dueDate))
      )
        return undefined;
      if (card.checklist !== undefined) {
        if (!Array.isArray(card.checklist)) return undefined;
        const itemIds = new Set<string>();
        for (const item of card.checklist) {
          if (
            !item ||
            typeof item.id !== 'string' ||
            !item.id ||
            itemIds.has(item.id) ||
            typeof item.text !== 'string' ||
            typeof item.done !== 'boolean'
          )
            return undefined;
          itemIds.add(item.id);
        }
      }
      cardIds.add(card.id);
      if (card.kind === 'task') {
        if (
          typeof card.noteId !== 'string' ||
          !card.noteId ||
          typeof card.taskId !== 'string' ||
          !/^[a-zA-Z0-9-]+$/.test(card.taskId) ||
          (card.previousColumnId !== undefined && typeof card.previousColumnId !== 'string')
        )
          return undefined;
        const key = `${card.noteId}\n${card.taskId}`;
        if (linked.has(key)) return undefined;
        linked.add(key);
      } else if (card.kind !== 'card') return undefined;
    }
    return b as Board;
  } catch {
    return undefined;
  }
}

/** The marker remains in the task text returned by the existing API and Flutter toggle. */
export const taskIdOf = (text: string): string | undefined => TASK_MARKER.exec(text)?.[1];
export const displayTaskText = (text: string): string => text.replace(TASK_MARKER, '').trimEnd();

/** Resolve only a unique marker on a real task outside a fenced code block. */
export function linkedTask(body: string, id: string): TaskLine | undefined {
  const matches = extractTasks(body).filter((task) => taskIdOf(task.text) === id);
  return matches.length === 1 ? matches[0] : undefined;
}

/** Attach a marker only when the indexed line still contains exactly the selected task. */
export function markTask(
  body: string,
  selected: Pick<VaultTask, 'line' | 'text'>,
  newId: string,
): { body: string; taskId: string; task: TaskLine } | undefined {
  const task = extractTasks(body).find((t) => t.line === selected.line);
  if (!task || task.text !== selected.text) return undefined;
  const existing = taskIdOf(task.text);
  if (existing) {
    return linkedTask(body, existing) ? { body, taskId: existing, task } : undefined;
  }
  if (!/^[a-zA-Z0-9-]+$/.test(newId) || extractTasks(body).some((t) => taskIdOf(t.text) === newId))
    return undefined;
  const lines = body.split('\n');
  const raw = lines[task.line - 1];
  if (raw === undefined) return undefined;
  const cr = raw.endsWith('\r') ? '\r' : '';
  const line = cr ? raw.slice(0, -1) : raw;
  lines[task.line - 1] =
    `${line.trimEnd()} <!-- notes-board-task:${newId} -->${line.slice(line.trimEnd().length)}${cr}`;
  const next = lines.join('\n');
  const marked = linkedTask(next, newId);
  return marked ? { body: next, taskId: newId, task: marked } : undefined;
}

/** Set rather than blindly toggle: another client may already have changed the checkbox. */
export function setLinkedTaskDone(body: string, id: string, done: boolean): string | undefined {
  const task = linkedTask(body, id);
  if (!task) return undefined;
  if (task.done === done) return body;
  return toggleTaskLine(body, task.line, task.text)?.body;
}

export function visibleColumn(board: Board, card: BoardCard, task?: TaskLine): string {
  if (card.kind !== 'task' || !task) return card.columnId;
  const done = board.columns.find((c) => c.done);
  if (task.done) return done?.id ?? card.columnId;
  const stored = board.columns.find((c) => c.id === card.columnId && !c.done);
  const previous = board.columns.find((c) => c.id === card.previousColumnId && !c.done);
  return stored?.id ?? previous?.id ?? board.columns.find((c) => !c.done)?.id ?? card.columnId;
}

/** Insert before a card, or at the end of the destination; other cards keep their order. */
export function moveCard(
  board: Board,
  cardId: string,
  columnId: string,
  beforeId?: string,
  fromColumnId?: string,
): Board {
  const card = board.cards.find((c) => c.id === cardId);
  const destination = board.columns.find((c) => c.id === columnId);
  if (!card || !destination || beforeId === cardId) return board;
  const previous = board.columns.find((c) => c.id === (fromColumnId ?? card.columnId) && !c.done);
  const moved: BoardCard =
    card.kind === 'task'
      ? {
          ...card,
          columnId,
          ...(destination.done && previous ? { previousColumnId: previous.id } : {}),
        }
      : { ...card, columnId };
  const cards = board.cards.filter((c) => c.id !== cardId);
  const index = beforeId ? cards.findIndex((c) => c.id === beforeId) : -1;
  if (index < 0) cards.push(moved);
  else cards.splice(index, 0, moved);
  return { ...board, cards };
}

export function moveColumn(board: Board, columnId: string, beforeColumnId?: string): Board {
  const col = board.columns.find((c) => c.id === columnId);
  if (!col || columnId === beforeColumnId) return board;
  const columns = board.columns.filter((c) => c.id !== columnId);
  const index = beforeColumnId ? columns.findIndex((c) => c.id === beforeColumnId) : -1;
  if (index < 0) columns.push(col);
  else columns.splice(index, 0, col);
  return { ...board, columns };
}

export function localTodayIso(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export type DueTone = 'done' | 'overdue' | 'soon' | 'upcoming';

export function dueStatus(
  dueDate: string | undefined,
  inDoneColumn: boolean,
  today = localTodayIso(),
): DueTone | undefined {
  if (!dueDate || !VALID_DATE.test(dueDate)) return undefined;
  if (inDoneColumn) return 'done';
  if (dueDate < today) return 'overdue';
  const [ty, tm, td] = today.split('-').map(Number);
  const soonDate = new Date(ty ?? 2026, (tm ?? 1) - 1, (td ?? 1) + 2);
  if (dueDate <= localTodayIso(soonDate)) return 'soon';
  return 'upcoming';
}

export function formatDueDate(dueDate: string, now = new Date()): string {
  const [y, m, d] = dueDate.split('-').map(Number);
  if (!y || !m || !d) return dueDate;
  const dt = new Date(y, m - 1, d);
  const opts: Intl.DateTimeFormatOptions =
    y === now.getFullYear()
      ? { month: 'short', day: 'numeric' }
      : { month: 'short', day: 'numeric', year: 'numeric' };
  return new Intl.DateTimeFormat('en-US', opts).format(dt);
}

export function checklistProgress(checklist?: readonly BoardChecklistItem[]) {
  if (!checklist?.length) return undefined;
  const done = checklist.filter((i) => i.done).length;
  return { done, total: checklist.length };
}

export type BoardFilterKind = 'all' | 'card' | 'task' | 'due';

export function matchesCardFilter(opts: {
  card: BoardCard;
  title: string;
  labels: readonly BoardLabel[];
  query: string;
  kind: BoardFilterKind;
  labelId?: string;
  sourceTitle?: string;
  inDoneColumn?: boolean;
  today?: string;
}): boolean {
  if (opts.kind === 'card' && opts.card.kind !== 'card') return false;
  if (opts.kind === 'task' && opts.card.kind !== 'task') return false;
  if (opts.kind === 'due') {
    const tone = dueStatus(opts.card.dueDate, !!opts.inDoneColumn, opts.today);
    if (tone !== 'overdue' && tone !== 'soon') return false;
  }
  if (opts.labelId && !opts.card.labels?.includes(opts.labelId)) return false;
  const q = opts.query.trim().toLowerCase();
  if (!q) return true;
  const labelText = opts.labels
    .filter((l) => opts.card.labels?.includes(l.id))
    .map((l) => l.name)
    .join(' ');
  const haystack =
    `${opts.title} ${opts.card.description} ${opts.sourceTitle ?? ''} ${labelText}`.toLowerCase();
  return haystack.includes(q);
}
