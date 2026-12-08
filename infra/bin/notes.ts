import { App } from 'aws-cdk-lib';
import { NotesStack, type Stage } from '../lib/notes-stack';
import { appleEnabled } from './stage';

const app = new App();
const stage = (app.node.tryGetContext('stage') ?? 'dev') as Stage;
if (stage !== 'dev' && stage !== 'prod') throw new Error(`unknown stage ${stage}`);

const domain = stage === 'prod' ? 'notes.magj.dev' : 'dev.notes.magj.dev';

new NotesStack(app, `Notes-${stage}`, {
  env: { account: '257394450889', region: 'us-east-1' },
  stage,
  domain,
  authDomain: `auth.${domain}`,
  zoneName: 'magj.dev',
  apple: appleEnabled(stage, app.node.tryGetContext('apple')),
  tags: { Project: 'notes', Stage: stage },
});
