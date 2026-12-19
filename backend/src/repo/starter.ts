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

/** The same starter for someone whose app is in Brazilian Portuguese. */
export const STARTER_PROMPT_PATH_PT = `${PROMPTS_FOLDER}/Explicar de forma simples.md`;

export const STARTER_PROMPT_PT = promptWithDescription(
  `Explique {{tema}} para mim como se eu nunca tivesse ouvido falar disso.

Comece com uma frase sobre o que é e por que importa, depois as três ideias que preciso entender e, por fim, um exemplo concreto. Use menos de 200 palavras.
`,
  'Experimente: preencha um tema ou peça ao Claude para “rodar o prompt explicar de forma simples”.',
);

export type StarterLocale = 'en' | 'pt-BR';

/** `?locale=` from the first GET /api/me; anything else is English. */
export function starterLocale(raw: string | undefined): StarterLocale {
  return raw === 'pt-BR' ? 'pt-BR' : 'en';
}

/** Seeds the starter prompt in the user's own default vault (never in one shared with them). */
export async function seedStarterPrompt(me: Me, locale: StarterLocale = 'en'): Promise<void> {
  const vault = me.vaults.find((v) => v.role === 'owner' && v.name === DEFAULT_VAULT_NAME);
  if (!vault) return;
  try {
    const pt = locale === 'pt-BR';
    await createNote(vault.id, me.user.id, {
      path: pt ? STARTER_PROMPT_PATH_PT : STARTER_PROMPT_PATH,
      body: pt ? STARTER_PROMPT_PT : STARTER_PROMPT,
    });
  } catch (err) {
    if (err instanceof HttpError && err.error === 'path_taken') return; // a concurrent first sign-in
    console.warn('starter prompt not created', err);
  }
}
