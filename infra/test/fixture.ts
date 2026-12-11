import { App } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { NotesStack, type NotesStackProps } from '../lib/notes-stack';

/** The hostnames the stack tests synthesize with. */
export const DOMAIN = 'dev.notes.magj.dev';
export const AUTH_DOMAIN = `auth.${DOMAIN}`;
export const ZONE = 'magj.dev';

/** A second zone, for a stage that moved: its new address lives here, the old one stays above. */
export const NEW_ZONE = 'example.test';
export const NEW_DOMAIN = `dev.${NEW_ZONE}`;

/** The Route 53 zone ids the lookups return in tests (real lookups would need an account). */
export const ZONE_ID = 'ZOLDZONE';
export const NEW_ZONE_ID = 'ZNEWZONE';

const ACCOUNT = '111111111111';
const zoneContext = (name: string, id: string) => ({
  [`hosted-zone:account=${ACCOUNT}:domainName=${name}:region=us-east-1`]: {
    Id: `/hostedzone/${id}`,
    Name: `${name}.`,
  },
});

/** A dev stack at the test hostnames (bundling skipped); `over` replaces any prop. */
export function synthStack(over: Partial<NotesStackProps> = {}, id = 'Notes-test'): Template {
  const app = new App({
    context: {
      'aws:cdk:bundling-stacks': [],
      ...zoneContext(ZONE, ZONE_ID),
      ...zoneContext(NEW_ZONE, NEW_ZONE_ID),
    },
  });
  const stack = new NotesStack(app, id, {
    env: { account: ACCOUNT, region: 'us-east-1' },
    stage: 'dev',
    domain: DOMAIN,
    authDomain: AUTH_DOMAIN,
    zoneName: ZONE,
    ...over,
  });
  return Template.fromStack(stack);
}

/** The props of the test stage after it moved to NEW_DOMAIN, the old address kept as a redirect. */
export const MOVED: Partial<NotesStackProps> = {
  domain: NEW_DOMAIN,
  authDomain: `auth.${NEW_DOMAIN}`,
  zoneName: NEW_ZONE,
  legacy: { domain: DOMAIN, zoneName: ZONE },
};
