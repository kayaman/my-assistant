import { App } from 'aws-cdk-lib';
import { NotesStack, type Stage } from '../lib/notes-stack';
import { hostProps } from './hosts';
import { appleEnabled, authCustomDomainEnabled, githubEnabled } from './stage';

const app = new App();
const stage = (app.node.tryGetContext('stage') ?? 'dev') as Stage;
if (stage !== 'dev' && stage !== 'prod') throw new Error(`unknown stage ${stage}`);

new NotesStack(app, `Notes-${stage}`, {
  env: { account: '257394450889', region: 'us-east-1' },
  stage,
  ...hostProps(stage),
  apple: appleEnabled(stage, app.node.tryGetContext('apple')),
  github: githubEnabled(stage, app.node.tryGetContext('github')),
  authCustomDomain: authCustomDomainEnabled(app.node.tryGetContext('authCustomDomain')),
  // -c mcpCallbacks=https://chatgpt.com/connector/oauth/abc,https://...
  mcpCallbacks: String(app.node.tryGetContext('mcpCallbacks') ?? '')
    .split(',')
    .map((u) => u.trim())
    .filter((u) => u.startsWith('https://')),
  tags: { Project: 'notes', Stage: stage },
});
