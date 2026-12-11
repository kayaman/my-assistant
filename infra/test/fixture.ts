import { App } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { NotesStack, type NotesStackProps } from '../lib/notes-stack';

/** The hostnames the stack tests synthesize with. */
export const DOMAIN = 'dev.notes.magj.dev';
export const AUTH_DOMAIN = `auth.${DOMAIN}`;
export const ZONE = 'magj.dev';

/** A dev stack at the test hostnames (bundling skipped); `over` replaces any prop. */
export function synthStack(over: Partial<NotesStackProps> = {}, id = 'Notes-test'): Template {
  const app = new App({ context: { 'aws:cdk:bundling-stacks': [] } });
  const stack = new NotesStack(app, id, {
    env: { account: '111111111111', region: 'us-east-1' },
    stage: 'dev',
    domain: DOMAIN,
    authDomain: AUTH_DOMAIN,
    zoneName: ZONE,
    ...over,
  });
  return Template.fromStack(stack);
}
