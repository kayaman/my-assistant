# Notes M1–M2: Bootstrap + Infra + Google Auth Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deploy notes.magj.dev with Google sign-in. A signed-in user calls `GET /api/me` and gets their profile and vaults. The first login creates a default vault and accepts any pending invites.

**Architecture:**
- There is one CDK stack per stage in us-east-1 (`Notes-dev`, `Notes-prod`).
- CloudFront serves the SPA from S3 and proxies `/api/*` to an API Gateway HTTP API. A Cognito JWT authorizer guards the API, and the requests go to Node 22 Lambdas.
- Cognito Hosted UI has Google as its only identity provider, on a custom domain.
- Data goes into one DynamoDB table and one versioned S3 bucket. Note bodies arrive in M3.

**Tech Stack:**
- pnpm 11 workspaces, TypeScript 5, Node 22, vitest, biome
- aws-cdk-lib 2.x (`aws-apigatewayv2`, `aws-apigatewayv2-authorizers`, `aws-apigatewayv2-integrations`, `aws-cognito`, `aws-cloudfront`)
- AWS SDK v3 (`@aws-sdk/lib-dynamodb`, `@aws-sdk/client-cognito-identity-provider`), aws-sdk-client-mock
- Vite + React 19 + `oidc-client-ts`

**Spec:** `docs/superpowers/specs/2026-12-06-notes-design.md`

## Global Constraints
- AWS account `257394450889`, region `us-east-1`, Route53 hosted zone `magj.dev` (looked up with `HostedZone.fromLookup`).
- Prod domains are `notes.magj.dev` and `auth.notes.magj.dev`. Dev domains are `dev.notes.magj.dev` and `auth.dev.notes.magj.dev`.
- The Google OAuth secret lives in Secrets Manager at `notes/<stage>/google-oauth`, as JSON `{"clientId":"…","clientSecret":"…"}`. It is never committed.
- The DynamoDB key schema is exactly as in the spec table: `PK`, `SK`, `GSI1PK`, `GSI1SK`, on-demand billing, PITR on.
- Roles are `owner | editor | viewer`, ordered `viewer < editor < owner`.
- The API is same-origin under `/api/*`, so there is no CORS config.
- Prod data resources use `RemovalPolicy.RETAIN` and dev uses `DESTROY`.
- Commits carry no AI or Co-Authored-By attribution (user preference).

## Review Focus
1. **Two tabs on the first login.** Concurrent `GET /api/me` calls must still produce exactly one user and one default vault. Covered by Task 2 `bootstrapUser race`.
2. **Invite email differs in case or by `+tag`.** An invite for `Marco@Gmail.com` should match the Google login `marco@gmail.com`. Covered by Task 1 `normalizeEmail` tests (written by the user).
3. **Unverified IdP email.** An unverified email must never claim invites. Covered by Task 2 `skips invites when email unverified`.
4. **CloudFront caching `/api/*`.** A cached response could serve one user's `/api/me` to another. The `/api/*` behaviour must use `CACHING_DISABLED` and forward `Authorization`. Covered by a Task 4 assertion.
5. **SPA deep links compared with API 404s.** Refreshing `/callback` must return `index.html`, but an `/api/unknown` 404 must stay a JSON 404. So the rewrite is done by a CloudFront Function on the default behaviour only, never by distribution-wide error responses. Covered by Task 4 assertions and the Task 6 curl checks.

---

## File Structure
```
package.json, pnpm-workspace.yaml, tsconfig.base.json, biome.json, .github/workflows/ci.yml
packages/core/src/{roles.ts,email.ts,index.ts}, packages/core/test/*.test.ts
backend/src/db/{client.ts,keys.ts}, backend/src/repo/users.ts, backend/src/http.ts, backend/src/handlers/me.ts
backend/test/{users.test.ts,me.test.ts}
infra/bin/notes.ts, infra/lib/notes-stack.ts, infra/lib/spa-rewrite.js, infra/test/notes-stack.test.ts
web/{index.html,vite.config.ts,src/main.tsx,src/auth.ts,src/App.tsx}, web/test/auth.test.ts
```

### Task 1: Workspace, CI, and `@notes/core` (roles + email)

**Files:**
- Create: the root `package.json` (scripts `test`, `lint`, `typecheck` running `pnpm -r`), `pnpm-workspace.yaml` (`packages/*`, `backend`, `infra`, `web`), `tsconfig.base.json` (strict, ES2022, `moduleResolution: bundler`), `biome.json`, `.github/workflows/ci.yml` (pnpm install → lint → typecheck → test → `pnpm --filter infra synth`)
- Create: `packages/core/src/roles.ts`, `packages/core/src/email.ts`, `packages/core/src/index.ts`
- Test: `packages/core/test/roles.test.ts`, `packages/core/test/email.test.ts`

**Interfaces:**
- Produces: `type Role = 'owner'|'editor'|'viewer'`; `roleAtLeast(have: Role, need: Role): boolean`; `normalizeEmail(email: string): string`; package name `@notes/core`

- [ ] **Step 1: Write the failing tests.**
  - `roleAtLeast` gets the full 3×3 matrix. For example, `roleAtLeast('editor','viewer') === true` and `roleAtLeast('viewer','editor') === false`.
  - `normalizeEmail` cases:
    - `' Marco@Gmail.com '` → `'marco@gmail.com'`
    - `'a+notes@gmail.com'` → `'a@gmail.com'`
    - `'a+x@magj.dev'` → `'a+x@magj.dev'`, so `+tag` is only stripped for gmail.com and googlemail.com
    - `'a.b@gmail.com'` → `'ab@gmail.com'`
- [ ] **Step 2: Run `pnpm --filter @notes/core test` and check that it fails** because the modules are missing.
- [ ] **Step 3: Implement `roleAtLeast` with a rank map.** Leave `normalizeEmail` as a stub that throws, with a `TODO(user)` comment. **This is the user's learning-mode contribution (c):** they decide the canonicalization rule, and the tests above are the proposal they can edit.
- [ ] **Step 4: After the user implements `normalizeEmail`, run `pnpm test` and check that it passes.**
- [ ] **Step 5: Commit** with the message `feat(core): workspace, CI, roles and email normalization`.

### Task 2: DynamoDB keys + `bootstrapUser`

**Files:**
- Create: `backend/src/db/client.ts` (exports `ddb: DynamoDBDocumentClient`, `TABLE = process.env.TABLE_NAME!`), `backend/src/db/keys.ts`, `backend/src/repo/users.ts`
- Test: `backend/test/users.test.ts` (aws-sdk-client-mock on `DynamoDBDocumentClient`)

**Interfaces:**
- Consumes: `normalizeEmail` and `Role` from `@notes/core`
- Produces:
  - `keys`: `user(sub)`, `vault(id)`, `member(vaultId, sub)`, `invite(email, vaultId)`. Each returns `{PK, SK}`, and `member` also returns `{GSI1PK:'USER#'+sub, GSI1SK:'VAULT#'+vaultId}`.
  - `type VaultSummary = {id:string; name:string; role:Role}`
  - `type Me = {user:{id:string;email:string;name:string}; vaults:VaultSummary[]}`
  - `getProfile(sub:string): Promise<Me['user']|null>`
  - `listVaults(sub:string): Promise<VaultSummary[]>` (GSI1 query)
  - `bootstrapUser(p:{sub:string; email:string; emailVerified:boolean; name:string}): Promise<Me>`

- [ ] **Step 1: Write the failing tests:**
  - **`creates user, default vault "My Notes", owner member on first call`.** Assert one `TransactWriteCommand` with 3 puts. The user put has `ConditionExpression: 'attribute_not_exists(PK)'`.
  - **`is idempotent when profile exists`.** `GetCommand` returns a profile, so assert no transact call, and the vaults come from a GSI1 `QueryCommand`.
  - **`bootstrapUser race`.** The transact rejects with `TransactionCanceledException` whose reason is `ConditionalCheckFailed` on the user put. Assert the function re-reads and returns the existing vaults without throwing.
  - **`accepts pending invites for normalized email`.** A query on `PK = INVITE#<normalized>` returns `{vaultId:'v2', role:'editor', vaultName:'Shared'}`. Assert that a member put and the invite delete happen in one transaction, and that `v2` appears in the result.
  - **`skips invites when email unverified`.** Assert no invite query is made.
- [ ] **Step 2: Run `pnpm --filter backend test users` and check that it fails.**
- [ ] **Step 3: Implement `keys.ts` and `bootstrapUser`.**
  - Vault ids are `crypto.randomUUID()`.
  - Member items denormalize `vaultName` and `role`, so listing vaults takes a single GSI1 query.
  - Users and invites store emails through `normalizeEmail`.
- [ ] **Step 4: Run it again and check that it passes.**
- [ ] **Step 5: Commit** with the message `feat(backend): user bootstrap with default vault and invite acceptance`.

### Task 3: `GET /api/me` handler

**Files:**
- Create: `backend/src/http.ts`, `backend/src/handlers/me.ts`
- Test: `backend/test/me.test.ts`

**Interfaces:**
- Consumes: `bootstrapUser` (Task 2)
- Produces:
  - `json(status:number, body:unknown): APIGatewayProxyResultV2`
  - `claims(event: APIGatewayProxyEventV2WithJWTAuthorizer): {sub:string; username:string}`
  - `handler` export in `handlers/me.ts`. Env vars: `TABLE_NAME`, `USER_POOL_ID`.
  - Response `200 {user:{id,email,name}, vaults:VaultSummary[]}`

- [ ] **Step 1: Write the failing tests.**
  - `returns profile and vaults`: mock `AdminGetUserCommand` to return attributes `email`, `email_verified='true'`, `name`, and mock `bootstrapUser` with `vi.mock`. Assert status 200 and the body shape.
  - `passes emailVerified=false when attribute missing`.
- [ ] **Step 2: Run `pnpm --filter backend test me` and check that it fails.**
- [ ] **Step 3: Implement the handler.**
  - The email comes from `AdminGetUser(USER_POOL_ID, username)`, not the token. Access tokens carry no email, and the client sends access tokens.
  - Flow: `getProfile(sub)`. If a profile is found, return `{user, vaults: await listVaults(sub)}` and skip Cognito. Otherwise call `AdminGetUser`, then `bootstrapUser`.
  - Add the test `skips AdminGetUser when profile exists`.
- [ ] **Step 4: Run it again and check that it passes.**
- [ ] **Step 5: Commit** with the message `feat(backend): GET /api/me`.

### Task 4: CDK stack

**Files:**
- Create: `infra/bin/notes.ts`, `infra/lib/notes-stack.ts`, `infra/lib/spa-rewrite.js`, `infra/cdk.json`, `infra/package.json` (script `synth` = `cdk synth -c stage=dev`)
- Test: `infra/test/notes-stack.test.ts` (`Template.fromStack`)

**Interfaces:**
- Consumes: `backend/src/handlers/me.ts` (bundled by `NodejsFunction`, runtime `NODEJS_22_X`, arch `ARM_64`)
- Produces:
  - `NotesStack(scope, id, props:{stage:'dev'|'prod'; domain:string; authDomain:string; zoneName:'magj.dev'})`
  - CfnOutputs: `UserPoolId`, `UserPoolClientId`, `WebBucket`, `DistributionId`, `AuthDomain`

- [ ] **Step 1: Write the failing assertions:**
  - The table has `PK/SK` plus GSI `GSI1` (`GSI1PK/GSI1SK`), `PAY_PER_REQUEST`, and PITR enabled.
  - The bucket has versioning `Enabled`, `BlockPublicAccess` all true, and an SSL-only policy.
  - The user pool has `SupportedIdentityProviders: ['Google']` only. Self-signup with password is disabled, because there is no `COGNITO` provider on the client.
  - The client uses `AllowedOAuthFlows: ['code']`, has no secret, and has callback URLs `https://<domain>/callback`, `http://localhost:5173/callback`, `notes://callback` and `http://127.0.0.1:8765/callback` (the last for Flutter desktop loopback).
  - Route `GET /api/me` has a JWT authorizer whose issuer is the pool URL and whose audience is `[clientId]`.
  - Distribution behaviour `/api/*` uses the CachePolicy `CACHING_DISABLED` id `4135ea2d-6df8-44a3-9df3-4b5a84be39ad` and the OriginRequestPolicy `ALL_VIEWER_EXCEPT_HOST_HEADER` id `b689b0a8-53d0-40ab-baf2-68738e2966ac`, and has no FunctionAssociations.
  - The default behaviour has a viewer-request CloudFront Function. The distribution has **no** `CustomErrorResponses`.
  - Route53 has A and AAAA aliases for `domain`.
- [ ] **Step 2: Run `pnpm --filter infra test` and check that it fails.**
- [ ] **Step 3: Implement the stack.**
  - Use `acm.Certificate` with DNS validation for `domain` and `authDomain`. The stack is in us-east-1, so one cert serves both CloudFront and Cognito.
  - The Google IdP uses `SecretValue.secretsManager('notes/<stage>/google-oauth', {jsonField:'clientSecret'})`, and `clientId` is read the same way with `.unsafeUnwrap()`. Scopes are `openid email profile`. The attribute mapping is email, `email_verified` (custom mapping `email_verified`) and name.
  - **The Cognito custom domain needs the A record for its parent domain to exist first.** Add `userPoolDomain.node.addDependency(notesARecord)`, then add the alias record for `authDomain`.
  - The API Gateway origin is `HttpOrigin(<apiId>.execute-api.us-east-1.amazonaws.com)` and routes are defined with the `/api` prefix. The Lambda gets the IAM permission `cognito-idp:AdminGetUser` on the pool and read/write on the table.
  - `spa-rewrite.js` rewrites any URI whose last segment has no `.` to `/index.html`.
- [ ] **Step 4: Run the tests and `pnpm --filter infra synth`, and check that both pass.**
- [ ] **Step 5: Commit** with the message `feat(infra): notes stack with cognito google, api, cloudfront`.

### Task 5: Web auth shell

**Files:**
- Create: `web/index.html`, `web/vite.config.ts` (dev proxy `/api` → `https://dev.notes.magj.dev`), `web/src/main.tsx`, `web/src/auth.ts`, `web/src/App.tsx`
- Test: `web/test/auth.test.ts`

**Interfaces:**
- Consumes: the stack outputs, through Vite env vars `VITE_POOL_ID`, `VITE_AUTH_DOMAIN` and `VITE_CLIENT_ID` (`.env.example` committed)
- Produces:
  - `oidcSettings(origin:string): UserManagerSettings`
  - `userManager`
  - `apiFetch(path:string, init?:RequestInit): Promise<Response>`, which adds `Authorization: Bearer <access_token>` and calls `signinRedirect()` on 401

- [ ] **Step 1: Write the failing test.**
  - `oidcSettings('https://notes.magj.dev')` has `authority` set to `https://cognito-idp.us-east-1.amazonaws.com/<poolId>`.
  - `redirect_uri` is `https://notes.magj.dev/callback`, `response_type` is `code`, and `scope` is `openid email profile`.
  - `extraQueryParams` is `{identity_provider:'Google'}`, which skips the Cognito chooser.
- [ ] **Step 2: Run `pnpm --filter web test` and check that it fails.**
- [ ] **Step 3: Implement the shell.**
  - The app shows a "Sign in with Google" button when signed out.
  - `/callback` completes the sign-in.
  - The signed-in view renders the `/api/me` JSON: name and vault list.
  - There is a sign-out button.
- [ ] **Step 4: Run the tests and `pnpm --filter web build`, and check that both pass.**
- [ ] **Step 5: Commit** with the message `feat(web): google sign-in shell calling /api/me`.

### Task 6: Google OAuth client, deploy dev → verify → prod

- [ ] **Step 1 (USER, manual):** In Google Cloud Console, create an OAuth client (Web) with these redirect URIs:
  - `https://auth.dev.notes.magj.dev/oauth2/idpresponse`
  - `https://auth.notes.magj.dev/oauth2/idpresponse`

  Then store the client ID and secret:
  `aws secretsmanager create-secret --name notes/dev/google-oauth --secret-string '{"clientId":"…","clientSecret":"…"}'`

  Repeat the command for `notes/prod/google-oauth`.
- [ ] **Step 2: Deploy dev.**
  - Run `pnpm --filter infra exec cdk deploy Notes-dev -c stage=dev`. Expected: the stack completes; the first deploy takes about 15–40 minutes because of the Cognito custom domain.
  - Then build web with the dev outputs and run `aws s3 sync web/dist s3://<WebBucket> --delete` followed by a CloudFront invalidation of `/*`.
- [ ] **Step 3: Verify with curl.** These checks need no login:
  - `curl -s -o /dev/null -w '%{http_code}' https://dev.notes.magj.dev/callback` returns `200`, served as HTML.
  - `curl -s -w '%{http_code}' https://dev.notes.magj.dev/api/me` returns `401`.
  - `https://dev.notes.magj.dev/api/nope` returns a non-HTML 401 or 404, not `index.html`.
- [ ] **Step 4: Verify in the browser.**
  - Sign in with Google at dev.notes.magj.dev. The page shows your name and the vault "My Notes".
  - Reload twice; DynamoDB still holds exactly one `VAULT#…META` item for you.
  - Use Playwright MCP for the page checks. Google login itself is done by hand.
- [ ] **Step 5: Deploy prod and repeat Steps 3–4 on notes.magj.dev.** Commit any fixes, then tag `v0.1.0`.
