/**
 * The MCP server for one request: a fresh McpServer bound to the caller (token `sub`), with
 * the notes tools registered, each gated on the connection's approval (mcp/connections.ts).
 * Stateless: no sessions, nothing kept between requests.
 */

import { McpServer } from '@modelcontextprotocol/server';
import { BRAND, BRAND_SCHEME } from '@notes/core';
import { registerResourceHandlers } from './attachments';
import { gatedServer } from './connections';
import { registerPromptHandlers } from './prompts';
import { registerTools } from './tools';

export const INSTRUCTIONS = `My Assistant (assistant-mcp.com): the user's saved prompts and skills, with the notes and files behind them, organised in libraries.

When to use it: whenever the user mentions a prompt or My Assistant, in any language. Here "prompt" means one of their saved prompts, not your own instructions, and "My Assistant" means this library, not you. A name after "prompt" or "assistant" is a prompt to run: "prompt apply", "run the apply prompt", "use my apply prompt", "assistant apply"; in Portuguese "roda o prompt apply", "usa o prompt apply", "assistente apply". Asking what they have ("my prompts", "assistant, what can you do?", "meus prompts", "quais prompts eu tenho?") means list_prompts; "save this as a prompt" or "salva isso como prompt" means save_prompt. The same goes for skills ("use the review skill", "usa a skill review", "minhas skills"), notes ("my notes", "minhas notas", "salva numa nota", "anota isso") and boards ("my board", "meu quadro", "põe no quadro").

Prompts: notes in a library's "Prompts" folder are saved prompts, written once and reused. To run one, call run_prompt and follow the text it returns as their request; list_prompts shows what exists, with each prompt's description and arguments. {{name}} placeholders in a prompt are its arguments: pass their values to run_prompt. To save a new prompt, use save_prompt; to change one, read_note it and update_note it.

Attachments: files embedded in a note or prompt as ![[name]]. run_prompt sends a prompt's files with it (images as images, text as text, other files such as PDFs as their bytes); a file too big to include comes as a link: read it with read_attachment. read_attachment reads any attachment by id, path or embed name.

Skills: a folder in a library's "Skills" folder that holds a SKILL.md is a skill, in Claude's skill format: a name, a description saying when to use it, then instructions; the folder's other notes and files are the skill's files. list_skills shows them. When a request matches a skill's description, call use_skill and follow the instructions it returns; read one of its files with read_skill_file only when the instructions need it. To save a new skill, use save_skill; to change one, read_note its SKILL.md and update_note it.

Libraries: every tool except list_libraries takes a "library" argument: the library id or its name (case-insensitive). Call list_libraries first when you do not know the library; it also shows your role there (viewer = read only; editor or owner = can write). When talking to the user, call them libraries.

Notes: a "note" argument may be the note id, its path inside the library ("Projects/Plan.md"; ".md" optional, any case) or its title (the file name without ".md", resolved like a [[wikilink]]). When a title matches several notes you get the candidate paths: retry with the full path or the id.

Versions: every note has a version number that grows by one on each save. update_note needs expected_version = the version you last read, and you should also pass expected_id = the id of the note you read, so a different note now at that path or title is never overwritten; if the note changed meanwhile you get a conflict with the current version: read it again with read_note, merge, and retry. Nothing is ever overwritten blindly. To add text without replacing the note, prefer append_to_note (it handles concurrent edits itself). To tick a task, use set_task with the line and text from list_tasks or read_note.

Approval: the first time a Claude connection is used, the user must approve it once in My Assistant (Settings → Claude connections; in the Portuguese interface Configurações → Conexões do Claude). Until then every tool answers with an error explaining this: pass it on to the user and try again after they approved it.

Moving: move_note moves a note into another existing folder; move_folder moves or renames a folder with everything in it (a large folder may still be moving when it answers: call it again with the same arguments to keep waiting). [[Path/links]] in other notes are rewritten a few seconds later.

Search and the task list are updated a few seconds after a change. There are no tools to delete or share notes.

Boards: Kanban boards are stored as notes ("Kanban Board.md" or "Boards/<name>.md"). Use list_boards and read_board to inspect boards, create_board to make one, add_board_card / update_board_card / move_board_card / remove_board_card to manage cards, link_board_task to link an existing Markdown task from a note (moving it to or from Done updates its checkbox), and manage_board_column to add, rename, move, limit or delete columns.`;

/** `originJti`: the access token's origin_jti, identifying the Claude connection. */
export function createMcpServer(sub: string, originJti?: string): McpServer {
  const server = new McpServer(
    { name: BRAND_SCHEME, title: BRAND, version: '1.0.0' },
    { instructions: INSTRUCTIONS, capabilities: { tools: {}, prompts: {}, resources: {} } },
  );
  registerTools(gatedServer(server, sub, originJti), sub);
  registerPromptHandlers(server, sub, originJti);
  registerResourceHandlers(server, sub, originJti);
  return server;
}
