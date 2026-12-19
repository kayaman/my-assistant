import {
  AdminGetUserCommand,
  CognitoIdentityProviderClient,
} from '@aws-sdk/client-cognito-identity-provider';
import { DEFAULT_VAULT_SETTINGS } from '@notes/core';
import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
import { mockClient } from 'aws-sdk-client-mock';
import { beforeEach, describe, expect, it, vi } from 'vitest';

process.env.TABLE_NAME = 'T';
process.env.USER_POOL_ID = 'us-east-1_pool';

vi.mock('../src/repo/users', () => ({
  getProfile: vi.fn(),
  listVaults: vi.fn(),
  refreshMe: vi.fn(),
  bootstrapUser: vi.fn(),
}));
vi.mock('../src/db/guards', () => ({ isDeleted: vi.fn() }));
vi.mock('../src/repo/starter', async (orig) => ({
  starterLocale: (await orig<typeof import('../src/repo/starter')>()).starterLocale,
  seedStarterPrompt: vi.fn(),
}));
const users = await import('../src/repo/users');
const guards = await import('../src/db/guards');
const starter = await import('../src/repo/starter');
const { handler } = await import('../src/handlers/me');

const cognito = mockClient(CognitoIdentityProviderClient);

const event = {
  requestContext: {
    authorizer: { jwt: { claims: { sub: 'u1', username: 'google_123' }, scopes: [] } },
  },
} as unknown as APIGatewayProxyEventV2WithJWTAuthorizer;

const me = {
  user: { id: 'u1', email: 'marco@gmail.com', name: 'Marco' },
  vaults: [
    {
      id: 'v1',
      name: 'My Notes',
      role: 'owner' as const,
      settings: { ...DEFAULT_VAULT_SETTINGS },
      pins: [],
    },
  ],
};

beforeEach(() => {
  cognito.reset();
  vi.mocked(users.getProfile).mockReset();
  vi.mocked(users.listVaults).mockReset();
  vi.mocked(users.bootstrapUser).mockReset();
  vi.mocked(users.refreshMe).mockReset();
  vi.mocked(guards.isDeleted).mockReset().mockResolvedValue(false);
  vi.mocked(starter.seedStarterPrompt).mockReset().mockResolvedValue();
});

describe('GET /api/me', () => {
  it('returns profile and vaults', async () => {
    vi.mocked(users.getProfile).mockResolvedValue(null);
    vi.mocked(users.bootstrapUser).mockResolvedValue(me);
    cognito.on(AdminGetUserCommand).resolves({
      Username: 'google_123',
      UserAttributes: [
        { Name: 'email', Value: 'marco@gmail.com' },
        { Name: 'email_verified', Value: 'true' },
        { Name: 'name', Value: 'Marco' },
      ],
    });

    const res = await handler(event);

    expect(res).toMatchObject({ statusCode: 200 });
    expect(JSON.parse((res as { body: string }).body)).toEqual(me);
    expect(cognito.commandCalls(AdminGetUserCommand)[0]!.args[0].input).toEqual({
      UserPoolId: 'us-east-1_pool',
      Username: 'google_123',
    });
    expect(users.bootstrapUser).toHaveBeenCalledWith({
      sub: 'u1',
      email: 'marco@gmail.com',
      emailVerified: true,
      name: 'Marco',
    });
    expect(starter.seedStarterPrompt).toHaveBeenCalledWith(me, 'en');
  });

  it('seeds the starter prompt in the language the web app asks for', async () => {
    vi.mocked(users.getProfile).mockResolvedValue(null);
    vi.mocked(users.bootstrapUser).mockResolvedValue(me);
    cognito.on(AdminGetUserCommand).resolves({ UserAttributes: [] });
    await handler({ ...event, queryStringParameters: { locale: 'pt-BR' } } as typeof event);
    expect(starter.seedStarterPrompt).toHaveBeenCalledWith(me, 'pt-BR');
    await handler({ ...event, queryStringParameters: { locale: 'fr' } } as typeof event);
    expect(starter.seedStarterPrompt).toHaveBeenLastCalledWith(me, 'en');
  });

  it('a starter prompt that fails does not fail the first sign-in', async () => {
    vi.mocked(users.getProfile).mockResolvedValue(null);
    vi.mocked(users.bootstrapUser).mockResolvedValue(me);
    vi.mocked(starter.seedStarterPrompt).mockRejectedValue(new Error('S3 down'));
    cognito.on(AdminGetUserCommand).resolves({ UserAttributes: [] });
    const res = await handler(event);
    expect(res).toMatchObject({ statusCode: 200 });
    expect(JSON.parse((res as { body: string }).body)).toEqual(me);
  });

  it('passes emailVerified=false when attribute missing', async () => {
    vi.mocked(users.getProfile).mockResolvedValue(null);
    vi.mocked(users.bootstrapUser).mockResolvedValue(me);
    cognito.on(AdminGetUserCommand).resolves({
      UserAttributes: [{ Name: 'email', Value: 'marco@gmail.com' }],
    });

    await handler(event);

    expect(vi.mocked(users.bootstrapUser).mock.calls[0]![0]).toMatchObject({
      emailVerified: false,
    });
  });

  it('skips AdminGetUser when profile exists and refreshes via refreshMe', async () => {
    const profile = { ...me.user, emailVerified: true };
    vi.mocked(users.getProfile).mockResolvedValue(profile);
    vi.mocked(users.refreshMe).mockResolvedValue(me);

    const res = await handler(event);

    expect(cognito.commandCalls(AdminGetUserCommand)).toHaveLength(0);
    expect(users.bootstrapUser).not.toHaveBeenCalled();
    expect(users.refreshMe).toHaveBeenCalledWith(profile);
    expect(JSON.parse((res as { body: string }).body)).toEqual(me);
    expect(starter.seedStarterPrompt).not.toHaveBeenCalled(); // only on the first sign-in
  });

  it('401 account_deleted, without touching Cognito or bootstrapping, for a tombstoned sub', async () => {
    vi.mocked(users.getProfile).mockResolvedValue(null);
    vi.mocked(guards.isDeleted).mockResolvedValue(true);

    const res = await handler(event);

    expect(res).toMatchObject({ statusCode: 401 });
    expect(JSON.parse((res as { body: string }).body)).toEqual({ error: 'account_deleted' });
    expect(guards.isDeleted).toHaveBeenCalledWith('u1');
    expect(cognito.calls()).toHaveLength(0);
    expect(users.bootstrapUser).not.toHaveBeenCalled();
  });

  it('a returning user costs no tombstone read', async () => {
    vi.mocked(users.getProfile).mockResolvedValue({ ...me.user, emailVerified: true });
    vi.mocked(users.refreshMe).mockResolvedValue(me);
    await handler(event);
    expect(guards.isDeleted).not.toHaveBeenCalled();
  });
});
