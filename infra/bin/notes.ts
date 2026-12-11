import { App } from 'aws-cdk-lib';
import { NotesStack, type Stage } from '../lib/notes-stack';
import { hostProps } from './hosts';
import { appleEnabled, authCustomDomainEnabled } from './stage';

const app = new App();
const stage = (app.node.tryGetContext('stage') ?? 'dev') as Stage;
if (stage !== 'dev' && stage !== 'prod') throw new Error(`unknown stage ${stage}`);

new NotesStack(app, `Notes-${stage}`, {
  env: { account: '257394450889', region: 'us-east-1' },
  stage,
  ...hostProps(stage),
  apple: appleEnabled(stage, app.node.tryGetContext('apple')),
  authCustomDomain: authCustomDomainEnabled(app.node.tryGetContext('authCustomDomain')),
  tags: { Project: 'notes', Stage: stage },
});
