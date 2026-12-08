import type { Stage } from '../lib/notes-stack';

/**
 * Sign in with Apple is opt-in. Each stage has a default here (off everywhere until the Apple
 * Developer setup and the notes/{stage}/apple-oauth secret exist); `-c apple=true|false` on the
 * cdk command line overrides it for one synth/deploy.
 */
const APPLE_DEFAULT: Record<Stage, boolean> = { dev: false, prod: false };

export function appleEnabled(stage: Stage, ctx: unknown): boolean {
  if (ctx === undefined || ctx === null) return APPLE_DEFAULT[stage];
  if (ctx === true || ctx === 'true') return true;
  if (ctx === false || ctx === 'false') return false;
  throw new Error(`context apple must be true or false, got ${JSON.stringify(ctx)}`);
}
