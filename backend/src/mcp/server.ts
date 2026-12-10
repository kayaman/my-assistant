/**
 * The MCP server for one request: a fresh McpServer bound to the caller (token `sub`), with
 * the notes tools registered, each gated on the connection's approval (mcp/connections.ts).
 * Stateless: no sessions, nothing kept between requests.
 */
import { McpServer } from '@modelcontextprotocol/server';
import { registerResourceHandlers } from './attachments';
import { gatedServer } from './connections';
import { registerPromptHandlers } from './prompts';
import { registerTools } from './tools';

export const INSTRUCTIONS = `Notes: the user's Markdown notes, organised in vaults.

Vaults: every tool except list_vaults takes a "vault" argument: the vault id or its name (case-insensitive). Call list_vaults first when you do not know the vault; it also shows your role there (viewer = read only; editor or owner = can write).

Notes: a "note" argument may be the note id, its path inside the vault ("Projects/Plan.md"; ".md" optional, any case) or its title (the file name without ".md", resolved like a [[wikilink]]). When a title matches several notes you get the candidate paths: retry with the full path or the id.

Versions: every note has a version number that grows by one on each save. update_note needs expected_version = the version you last read, and you should also pass expected_id = the id of the note you read, so a different note now at that path or title is never overwritten; if the note changed meanwhile you get a conflict with the current version: read it again with read_note, merge, and retry. Nothing is ever overwritten blindly. To add text without replacing the note, prefer append_to_note (it handles concurrent edits itself). To tick a task, use set_task with the line and text from list_tasks or read_note.

Approval: the first time a Claude connection is used, the user must approve it once in Notes (Settings → Claude connections). Until then every tool answers with an error explaining this: pass it on to the user and try again after they approved it.

Prompts: notes in a vault's "Prompts" folder are saved prompts. When the user asks to run one ("run prompt apply"), call run_prompt and follow the text it returns as their request; list_prompts shows what exists. {{name}} placeholders in a prompt are its arguments. To save a new prompt, create a note in "Prompts/" with create_note.

Attachments: files embedded in a note or prompt as ![[name]]. run_prompt sends a prompt's files with it (images as images, text as text, other files such as PDFs as their bytes); a file too big to include comes as a link: read it with read_attachment. read_attachment reads any attachment by id, path or embed name.

Moving: move_note moves a note into another existing folder; move_folder moves or renames a folder with everything in it (a large folder may still be moving when it answers: call it again with the same arguments to keep waiting). [[Path/links]] in other notes are rewritten a few seconds later.

Search and the task list are updated a few seconds after a change. There are no tools to delete or share notes.`;

/** `originJti`: the access token's origin_jti, identifying the Claude connection. */
export function createMcpServer(sub: string, originJti?: string): McpServer {
  const server = new McpServer(
    { name: 'notes', title: 'Notes', version: '1.0.0' },
    { instructions: INSTRUCTIONS, capabilities: { tools: {}, prompts: {}, resources: {} } },
  );
  registerTools(gatedServer(server, sub, originJti), sub);
  registerPromptHandlers(server, sub, originJti);
  registerResourceHandlers(server, sub, originJti);
  return server;
}
