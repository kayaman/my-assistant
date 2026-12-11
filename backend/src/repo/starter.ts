/**
 * The prompt a new account starts with, so the library opens on something to try rather
 * than an empty page. Created once, on the first sign-in (handlers/me.ts), best effort: if it
 * fails the vault simply starts empty. Never re-created later, so deleting it sticks.
 */
import { type Me, PROMPTS_FOLDER, promptWithDescription } from '@notes/core';
import { HttpError } from '../http';
import { createNote } from './notes';
import { DEFAULT_VAULT_NAME } from './users';

export const STARTER_PROMPT_PATH = `${PROMPTS_FOLDER}/Explain simply.md`;

export const STARTER_PROMPT = promptWithDescription(
  `Explain {{topic}} to me as if I were new to it.

Start with one sentence on what it is and why it matters, then the three ideas I need to understand it, then one concrete example. Keep it under 200 words.
`,
  'Try it: fill in a topic here, or ask Claude to “run prompt explain simply”.',
);

/** Seeds the starter prompt in the user's own default vault (never in one shared with them). */
export async function seedStarterPrompt(me: Me): Promise<void> {
  const vault = me.vaults.find((v) => v.role === 'owner' && v.name === DEFAULT_VAULT_NAME);
  if (!vault) return;
  try {
    await createNote(vault.id, me.user.id, { path: STARTER_PROMPT_PATH, body: STARTER_PROMPT });
  } catch (err) {
    if (err instanceof HttpError && err.error === 'path_taken') return; // a concurrent first sign-in
    console.warn('starter prompt not created', err);
  }
}
