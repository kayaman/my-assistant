/**
 * Kanban board helpers for MCP tools. Shares board parsing, markers and move rules with the web
 * client via @notes/core, while enforcing MCP role / share-only permissions and conflict retries.
 */
import {
  BOARD_PATH,
  type Board,
  type BoardCard,
  type BoardChecklistItem,
  type BoardColumn,
  boardId,
  boardLabels,
  boardNotesOf,
  checklistProgress,
  displayTaskText,
  dueStatus,
  extractTasks,
  isBoardPath,
  linkedTask,
  markTask,
  moveCard,
  type Note,
  newBoard,
  newBoardPath,
  parseBoard,
  pathKey,
  serializeBoard,
  setLinkedTaskDone,
  type TaskLine,
  visibleColumn,
} from '@notes/core';
import { HttpError } from '../http';
import { getTree } from '../repo/folders';
import { createNote, getNoteItem, type NoteItem, readNote, saveNote } from '../repo/notes';
import { resolveNote, ToolError, type VaultRef } from './resolve';

const quoted = (s: string) => JSON.stringify(s);
const isConflict = (err: unknown) => err instanceof HttpError && err.error === 'version_conflict';

export type BoardHooks = {
  beforeWrite: () => Promise<void>;
  attempts: number;
};

export type LoadedBoard = {
  note: Note;
  board: Board;
};

export async function listLibraryBoards(vr: VaultRef) {
  const tree = await getTree(vr.id, vr.accessibleIds);
  const candidates = boardNotesOf(tree.notes);
  return Promise.all(
    candidates.map(async (meta) => {
      const note = await readNote(vr.id, await getNoteItem(vr.id, meta.id));
      const board = parseBoard(note.body);
      if (!board) {
        return {
          id: note.id,
          path: note.path,
          title: note.title,
          version: note.version,
          updatedAt: note.updatedAt,
          invalid: true as const,
        };
      }
      return {
        id: note.id,
        path: note.path,
        title:
          board.title?.trim() ||
          (pathKey(note.path) === pathKey(BOARD_PATH) ? 'Board' : note.title),
        version: note.version,
        updatedAt: note.updatedAt,
        columns: board.columns.map((c) => ({
          id: c.id,
          title: c.title,
          done: c.done,
          ...(c.limit ? { limit: c.limit } : {}),
          cards: board.cards.filter((card) => card.columnId === c.id).length,
        })),
        totalCards: board.cards.length,
      };
    }),
  );
}

/**
 * Resolves a board note in `vr`. Without `ref`, opens the main board (`Kanban Board.md`) or the
 * sole board when only one exists; otherwise asks the caller to pick one by name, path or id.
 */
export async function resolveBoard(vr: VaultRef, ref?: string): Promise<LoadedBoard> {
  const tree = await getTree(vr.id, vr.accessibleIds);
  const candidates = boardNotesOf(tree.notes);
  if (!candidates.length) {
    throw new ToolError(
      `There are no Kanban boards in library ${quoted(vr.name)}. Create one with create_board.`,
    );
  }

  let pickedId: string | undefined;
  const raw = ref?.trim();
  if (!raw) {
    if (candidates.length === 1) pickedId = candidates[0]?.id;
    else {
      const primary = candidates.find((n) => pathKey(n.path) === pathKey(BOARD_PATH));
      if (primary) pickedId = primary.id;
      else {
        throw new ToolError(
          `Multiple boards exist in ${quoted(vr.name)}: ${candidates
            .map((b) => `${quoted(b.title)} (${b.path}, id ${b.id})`)
            .join(', ')}. Pass "board" to pick one.`,
        );
      }
    }
  } else {
    const byId = candidates.find((b) => b.id === raw);
    if (byId) pickedId = byId.id;
    else {
      const lower = raw.toLowerCase();
      const lowerMd = lower.endsWith('.md') ? lower : `${lower}.md`;
      const byPath = candidates.find(
        (b) => pathKey(b.path) === lower || pathKey(b.path) === lowerMd,
      );
      if (byPath) pickedId = byPath.id;
      else if (lower === 'main' || lower === 'board') {
        const primary = candidates.find((b) => pathKey(b.path) === pathKey(BOARD_PATH));
        if (primary) pickedId = primary.id;
        else if (candidates.length === 1) pickedId = candidates[0]?.id;
      }
      if (!pickedId) {
        const loaded = await Promise.all(
          candidates.map(async (c) => {
            const note = await readNote(vr.id, await getNoteItem(vr.id, c.id));
            return { meta: c, board: parseBoard(note.body) };
          }),
        );
        const matches = loaded.filter(
          (x) =>
            x.meta.title.toLowerCase() === lower ||
            (x.board?.title?.trim().toLowerCase() ?? '') === lower,
        );
        if (matches.length > 1) {
          throw new ToolError(
            `${quoted(raw)} matches ${matches.length} boards: ${matches
              .map((m) => `${quoted(m.meta.path)} (id ${m.meta.id})`)
              .join(', ')}. Pass the path or id instead.`,
          );
        }
        pickedId = matches[0]?.meta.id;
      }
    }
  }

  if (!pickedId) {
    throw new ToolError(
      `No board ${quoted(raw ?? '')} in library ${quoted(vr.name)}. Available boards: ${candidates
        .map((b) => `${quoted(b.title)} (${b.path})`)
        .join(', ')}.`,
    );
  }

  const note = await readNote(vr.id, await getNoteItem(vr.id, pickedId));
  const board = parseBoard(note.body);
  if (!board) {
    throw new ToolError(
      `Board note ${quoted(note.path)} is not valid Kanban JSON; nothing was changed. Read it with read_note to inspect or repair it.`,
    );
  }
  return { note, board };
}

export async function loadSourceNotes(
  vr: VaultRef,
  board: Board,
): Promise<Map<string, Note | null>> {
  const ids = [...new Set(board.cards.flatMap((c) => (c.kind === 'task' ? [c.noteId] : [])))];
  const entries = await Promise.all(
    ids.map(async (id): Promise<[string, Note | null]> => {
      if (vr.accessibleIds && !vr.accessibleIds.has(id)) return [id, null];
      try {
        const note = await readNote(vr.id, await getNoteItem(vr.id, id));
        return [id, note];
      } catch {
        return [id, null];
      }
    }),
  );
  return new Map(entries);
}

export async function renderBoardState(vr: VaultRef, note: Note, board: Board) {
  const sources = await loadSourceNotes(vr, board);
  const labels = boardLabels(board);
  const labelMap = new Map(labels.map((l) => [l.id, l]));
  return {
    board: {
      id: note.id,
      path: note.path,
      version: note.version,
      title:
        board.title?.trim() || (pathKey(note.path) === pathKey(BOARD_PATH) ? 'Board' : note.title),
      updatedAt: note.updatedAt,
    },
    labels,
    columns: board.columns.map((col) => {
      const cards = board.cards
        .filter((card) => {
          const source = card.kind === 'task' ? sources.get(card.noteId) : undefined;
          const task =
            card.kind === 'task' && source ? linkedTask(source.body, card.taskId) : undefined;
          return visibleColumn(board, card, task) === col.id;
        })
        .map((card) => {
          const source = card.kind === 'task' ? sources.get(card.noteId) : undefined;
          const task: TaskLine | undefined =
            card.kind === 'task' && source ? linkedTask(source.body, card.taskId) : undefined;
          const missing = card.kind === 'task' && !task;
          const title = task ? displayTaskText(task.text) : card.title;
          const cardLabels = (card.labels ?? [])
            .map((id) => labelMap.get(id))
            .filter((x): x is NonNullable<typeof x> => !!x)
            .map((l) => ({ id: l.id, name: l.name, color: l.color }));
          const progress = checklistProgress(card.checklist);
          const dueTone = dueStatus(card.dueDate, col.done);
          return {
            id: card.id,
            kind: card.kind,
            title,
            description: card.description,
            ...(cardLabels.length ? { labels: cardLabels } : {}),
            ...(card.dueDate ? { dueDate: card.dueDate, dueStatus: dueTone } : {}),
            ...(card.checklist?.length
              ? { checklist: card.checklist, checklistProgress: progress }
              : {}),
            ...(card.kind === 'task'
              ? {
                  noteId: card.noteId,
                  ...(source ? { notePath: source.path, noteTitle: source.title } : {}),
                  ...(task ? { line: task.line, done: task.done } : {}),
                  ...(missing ? { missing: true } : {}),
                }
              : {}),
          };
        });
      return {
        id: col.id,
        title: col.title,
        done: col.done,
        ...(col.limit ? { limit: col.limit } : {}),
        cardCount: cards.length,
        cards,
      };
    }),
  };
}

export function resolveColumn(board: Board, ref: string): BoardColumn {
  const raw = ref.trim();
  const byId = board.columns.find((c) => c.id === raw);
  if (byId) return byId;
  const lower = raw.toLowerCase();
  const matches = board.columns.filter((c) => c.title.toLowerCase() === lower);
  if (matches.length > 1) {
    throw new ToolError(
      `Multiple columns are named ${quoted(raw)}: ${matches
        .map((c) => `${quoted(c.title)} (id ${c.id})`)
        .join(', ')}. Pass the column id instead.`,
    );
  }
  if (!matches[0]) {
    throw new ToolError(
      `No column ${quoted(raw)} on this board. Columns: ${board.columns
        .map((c) => `${quoted(c.title)} (id ${c.id})`)
        .join(', ')}.`,
    );
  }
  return matches[0];
}

export function resolveLabelIds(board: Board, refs: readonly string[]): string[] {
  const all = boardLabels(board);
  const out: string[] = [];
  for (const r of refs) {
    const raw = r.trim();
    const lower = raw.toLowerCase();
    const hit = all.find((l) => l.id.toLowerCase() === lower || l.name.toLowerCase() === lower);
    if (!hit) {
      throw new ToolError(
        `Unknown label ${quoted(r)}. Available labels: ${all
          .map((l) => `${quoted(l.name)} (id ${l.id})`)
          .join(', ')}.`,
      );
    }
    if (!out.includes(hit.id)) out.push(hit.id);
  }
  return out;
}

export async function resolveCard(vr: VaultRef, board: Board, ref: string): Promise<BoardCard> {
  const raw = ref.trim();
  const byId = board.cards.find((c) => c.id === raw);
  if (byId) return byId;
  const sources = await loadSourceNotes(vr, board);
  const lower = raw.toLowerCase();
  const matches = board.cards.filter((c) => {
    const source = c.kind === 'task' ? sources.get(c.noteId) : undefined;
    const task = c.kind === 'task' && source ? linkedTask(source.body, c.taskId) : undefined;
    const liveTitle = task ? displayTaskText(task.text) : c.title;
    return liveTitle.toLowerCase() === lower || c.title.toLowerCase() === lower;
  });
  if (matches.length > 1) {
    const cols = new Map(board.columns.map((c) => [c.id, c.title]));
    throw new ToolError(
      `Multiple cards match ${quoted(raw)}: ${matches
        .map(
          (m) => `${quoted(m.title)} (id ${m.id} in ${quoted(cols.get(m.columnId) ?? m.columnId)})`,
        )
        .join(', ')}. Pass the card id instead.`,
    );
  }
  if (!matches[0]) {
    throw new ToolError(`No card ${quoted(raw)} on this board. Call read_board to see card ids.`);
  }
  return matches[0];
}

export async function createBoardNote(
  vr: VaultRef,
  sub: string,
  name?: string,
  columnNames?: readonly string[],
): Promise<LoadedBoard> {
  let path = BOARD_PATH;
  let title: string | undefined;
  const cleanName = name?.trim();
  if (
    cleanName &&
    pathKey(cleanName) !== 'kanban board' &&
    pathKey(cleanName) !== pathKey(BOARD_PATH)
  ) {
    const resolved = newBoardPath(cleanName);
    if (!resolved) {
      throw new ToolError(
        `Invalid board name ${quoted(cleanName)}. Use a simple name with no slashes or leading dots.`,
      );
    }
    path = resolved;
    title = cleanName.replace(/\.md$/i, '').trim();
  }
  const board = newBoard(boardId, title);
  if (columnNames?.length) {
    const cleaned = columnNames.map((c) => c.trim()).filter(Boolean);
    if (cleaned.length < 2) {
      throw new ToolError('Provide at least two non-empty column names (e.g. ["To do", "Done"]).');
    }
    board.columns = cleaned.map((c, idx) => ({
      id: boardId(),
      title: c,
      done: idx === cleaned.length - 1,
    }));
  }
  try {
    const note = await createNote(vr.id, sub, { path, body: serializeBoard(board) });
    return { note, board };
  } catch (err) {
    if (err instanceof HttpError && err.error === 'path_taken') {
      throw new ToolError(
        path === BOARD_PATH
          ? `The main board (${quoted(BOARD_PATH)}) already exists. Pass "name" to create another board under ${quoted('Boards/')}, or call read_board.`
          : `A board or note already exists at ${quoted(path)}. Choose another name.`,
      );
    }
    throw err;
  }
}

export async function mutateBoard<T>(
  vr: VaultRef,
  sub: string,
  boardIdNote: string,
  hooks: BoardHooks,
  transform: (board: Board) => Promise<{ next: Board; result: T }> | { next: Board; result: T },
): Promise<{ note: Note; board: Board; result: T }> {
  for (let attempt = 1; attempt <= hooks.attempts; attempt++) {
    const item = await getNoteItem(vr.id, boardIdNote);
    const cur = await readNote(vr.id, item);
    const board = parseBoard(cur.body);
    if (!board) {
      throw new ToolError(
        `Board note ${quoted(cur.path)} is not valid Kanban JSON; nothing was changed.`,
      );
    }
    const { next, result } = await transform(board);
    await hooks.beforeWrite();
    try {
      const nextBody = serializeBoard(next);
      const saved = await saveNote(vr.id, sub, cur.id, cur.version, {
        body: nextBody,
      });
      return { note: { ...saved, body: nextBody }, board: next, result };
    } catch (err) {
      if (!isConflict(err)) throw err;
    }
  }
  throw new ToolError(
    `The board kept changing while saving (${hooks.attempts} attempts); nothing was saved. Try again.`,
  );
}

async function saveSourceTaskState(
  vr: VaultRef,
  sub: string,
  noteItem: NoteItem,
  taskId: string,
  done: boolean,
  hooks: BoardHooks,
): Promise<Note> {
  for (let attempt = 1; attempt <= hooks.attempts; attempt++) {
    const cur = await readNote(
      vr.id,
      attempt === 1 ? noteItem : await getNoteItem(vr.id, noteItem.id),
    );
    const body = setLinkedTaskDone(cur.body, taskId, done);
    if (body === undefined) {
      throw new ToolError(
        `The linked task is missing or its identifier is duplicated in ${quoted(cur.path)}; nothing was moved.`,
      );
    }
    if (body === cur.body) return cur;
    await hooks.beforeWrite();
    try {
      const saved = await saveNote(vr.id, sub, cur.id, cur.version, { body });
      return { ...saved, body };
    } catch (err) {
      if (!isConflict(err)) throw err;
    }
  }
  throw new ToolError(
    `${quoted(noteItem.path)} kept changing (${hooks.attempts} attempts); the linked task was not moved.`,
  );
}

export async function moveBoardCardOp(
  vr: VaultRef,
  sub: string,
  boardRef: string | undefined,
  cardRef: string,
  columnRef: string | undefined,
  beforeRef: string | undefined,
  hooks: BoardHooks,
) {
  if (!columnRef && !beforeRef) {
    throw new ToolError('Pass "column" (destination column) or "before_card" (or both).');
  }
  const initial = await resolveBoard(vr, boardRef);
  const initialCard = await resolveCard(vr, initial.board, cardRef);

  // Resolve and sync the source note first if this is a linked task card.
  let syncedSource: Note | undefined;
  let destinationId = columnRef ? resolveColumn(initial.board, columnRef).id : undefined;
  if (initialCard.kind === 'task') {
    const sourceItem = await resolveNote(vr, initialCard.noteId);
    const sourceNote = await readNote(vr.id, sourceItem);
    const task = linkedTask(sourceNote.body, initialCard.taskId);
    if (!task) {
      throw new ToolError(
        `The linked task in ${quoted(sourceItem.path)} is missing or its identifier is duplicated; nothing was moved.`,
      );
    }
    if (!destinationId) destinationId = visibleColumn(initial.board, initialCard, task);
    const destCol = resolveColumn(initial.board, destinationId);
    syncedSource = await saveSourceTaskState(
      vr,
      sub,
      sourceItem,
      initialCard.taskId,
      destCol.done,
      hooks,
    );
  }

  const { note, result } = await mutateBoard(vr, sub, initial.note.id, hooks, async (b) => {
    const card = await resolveCard(vr, b, initialCard.id);
    const currentTask =
      card.kind === 'task' && syncedSource ? linkedTask(syncedSource.body, card.taskId) : undefined;
    const fromCol = visibleColumn(b, card, currentTask);
    const dest = columnRef ? resolveColumn(b, columnRef) : resolveColumn(b, fromCol);
    const beforeCard = beforeRef ? await resolveCard(vr, b, beforeRef) : undefined;
    if (beforeCard && beforeCard.id === card.id) {
      throw new ToolError('"before_card" cannot be the same card being moved.');
    }
    const next = moveCard(b, card.id, dest.id, beforeCard?.id, fromCol);
    const movedCard = next.cards.find((c) => c.id === card.id);
    if (!movedCard) throw new ToolError('Could not locate the moved card.');
    return {
      next,
      result: {
        card: movedCard,
        column: dest,
      },
    };
  });

  return {
    board: { id: note.id, path: note.path, version: note.version },
    column: { id: result.column.id, title: result.column.title, done: result.column.done },
    card: result.card,
  };
}

export async function linkBoardTaskOp(
  vr: VaultRef,
  sub: string,
  boardRef: string | undefined,
  noteRef: string,
  line: number,
  text: string,
  columnRef: string | undefined,
  hooks: BoardHooks,
) {
  const initial = await resolveBoard(vr, boardRef);
  const noteItem = await resolveNote(vr, noteRef);
  if (isBoardPath(noteItem.path)) {
    throw new ToolError('You cannot link a task inside a Kanban board note itself.');
  }

  let markedNote: Note | undefined;
  let markedTaskId = '';
  let markedDone = false;
  let markedText = '';
  let targetColumn: BoardColumn | undefined;

  for (let attempt = 1; attempt <= hooks.attempts; attempt++) {
    const cur = await readNote(
      vr.id,
      attempt === 1 ? noteItem : await getNoteItem(vr.id, noteItem.id),
    );
    const lineTask = extractTasks(cur.body).find((t) => t.line === line);
    const matchedText =
      lineTask && (lineTask.text === text || displayTaskText(lineTask.text) === text.trim())
        ? lineTask.text
        : text;
    const marked = markTask(cur.body, { line, text: matchedText }, boardId());
    if (!marked) {
      throw new ToolError(
        `Line ${line} of ${quoted(cur.path)} is not the task ${quoted(text)} (the note changed, or that line is not a task); nothing was linked.`,
      );
    }
    if (
      initial.board.cards.some(
        (c) => c.kind === 'task' && c.noteId === cur.id && c.taskId === marked.taskId,
      )
    ) {
      throw new ToolError('This task is already linked on the board.');
    }
    targetColumn = columnRef
      ? resolveColumn(initial.board, columnRef)
      : initial.board.columns.find((c) => c.done === marked.task.done);
    if (!targetColumn) {
      throw new ToolError('No matching column on this board.');
    }
    let nextBody = marked.body;
    if (columnRef && marked.task.done !== targetColumn.done) {
      const toggled = setLinkedTaskDone(nextBody, marked.taskId, targetColumn.done);
      if (toggled === undefined) {
        throw new ToolError('Could not update the task checkbox to match the chosen column.');
      }
      nextBody = toggled;
    }
    markedTaskId = marked.taskId;
    markedDone = columnRef ? targetColumn.done : marked.task.done;
    markedText = displayTaskText(marked.task.text);
    if (nextBody === cur.body) {
      markedNote = cur;
      break;
    }
    await hooks.beforeWrite();
    try {
      const saved = await saveNote(vr.id, sub, cur.id, cur.version, { body: nextBody });
      markedNote = { ...saved, body: nextBody };
      break;
    } catch (err) {
      if (!isConflict(err)) throw err;
    }
  }
  if (!markedNote) {
    throw new ToolError(
      `${quoted(noteItem.path)} kept changing (${hooks.attempts} attempts); the task was not linked.`,
    );
  }

  const { note, result } = await mutateBoard(vr, sub, initial.note.id, hooks, (b) => {
    if (
      b.cards.some(
        (c) => c.kind === 'task' && c.noteId === markedNote.id && c.taskId === markedTaskId,
      )
    ) {
      throw new ToolError('This task is already linked on the board.');
    }
    const dest = columnRef
      ? resolveColumn(b, columnRef)
      : b.columns.find((c) => c.done === markedDone);
    if (!dest) throw new ToolError('No matching column on this board.');
    const card: BoardCard = {
      id: boardId(),
      kind: 'task',
      columnId: dest.id,
      noteId: markedNote.id,
      taskId: markedTaskId,
      title: markedText,
      description: '',
    };
    return {
      next: { ...b, cards: [...b.cards, card] },
      result: { card, column: dest },
    };
  });

  return {
    board: { id: note.id, path: note.path, version: note.version },
    column: { id: result.column.id, title: result.column.title },
    card: result.card,
    sourceNote: { id: markedNote.id, path: markedNote.path, version: markedNote.version },
  };
}

export function applyChecklistPatch(
  items: readonly { text: string; done?: boolean }[],
): BoardChecklistItem[] {
  return items.map((item) => ({
    id: boardId(),
    text: item.text.trim(),
    done: item.done ?? false,
  }));
}
