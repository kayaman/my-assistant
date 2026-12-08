import { describe, expect, it } from 'vitest';
import { AccountDeletedError, ConfirmMismatchError, createApi } from '../src/api';
import { mockFetch } from '../src/mock/server';

// The mock keeps module state; vitest isolates test files, so the deletion stays in here.
const api = createApi(mockFetch);

describe('mock DELETE /api/me', () => {
  it('rejects a confirm that is not the account email', async () => {
    await expect(api.deleteAccount('someone@else.test')).rejects.toBeInstanceOf(
      ConfirmMismatchError,
    );
    expect((await api.me()).vaults.length).toBeGreaterThan(0);
  });

  it('deletes the owned vaults, then answers 401 account_deleted everywhere', async () => {
    const me = await api.me();
    const owned = me.vaults.filter((v) => v.role === 'owner').map((v) => v.id);
    const res = await api.deleteAccount(me.user.email.toUpperCase());
    expect(res.deletedVaults.sort()).toEqual(owned.sort());

    await expect(api.me()).rejects.toBeInstanceOf(AccountDeletedError);
    await expect(api.tree(owned[0] ?? 'x')).rejects.toMatchObject({
      status: 401,
      code: 'account_deleted',
    });
  });
});
