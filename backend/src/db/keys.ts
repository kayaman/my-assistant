export type Key = { PK: string; SK: string };

export const keys = {
  user: (sub: string): Key => ({ PK: `USER#${sub}`, SK: 'PROFILE' }),
  vault: (id: string): Key => ({ PK: `VAULT#${id}`, SK: 'META' }),
  member: (vaultId: string, sub: string) => ({
    PK: `VAULT#${vaultId}`,
    SK: `MEMBER#${sub}`,
    GSI1PK: `USER#${sub}`,
    GSI1SK: `VAULT#${vaultId}`,
  }),
  invite: (email: string, vaultId: string): Key => ({
    PK: `INVITE#${email}`,
    SK: `VAULT#${vaultId}`,
  }),
};
