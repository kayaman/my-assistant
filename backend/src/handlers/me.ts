/**
 * MeFn: GET /api/me (profile + vaults; creates the account on first sign-in) and
 * DELETE /api/me (account deletion, repo/account.ts).
 */
import {
  AdminGetUserCommand,
  CognitoIdentityProviderClient,
} from '@aws-sdk/client-cognito-identity-provider';
import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyResultV2 } from 'aws-lambda';
import { isDeleted } from '../db/guards';
import { accessTokenClaims, claims, HttpError, json, readJson } from '../http';
import { deleteAccount } from '../repo/account';
import { seedStarterPrompt, starterLocale } from '../repo/starter';
import { bootstrapUser, getProfile, refreshMe } from '../repo/users';

const cognito = new CognitoIdentityProviderClient({});

const accountDeleted = () => new HttpError(401, 'account_deleted');

async function getMe(event: APIGatewayProxyEventV2WithJWTAuthorizer) {
  const { sub, username } = claims(event);

  // PROFILE and the tombstone never coexist (they are swapped in one transaction), so the
  // tombstone is only looked up when there is no profile: no extra read for returning users.
  const profile = await getProfile(sub);
  if (profile) return json(200, await refreshMe(profile));
  if (await isDeleted(sub)) throw accountDeleted();

  // First login: access tokens carry no email, so read the verified one from Cognito.
  const { UserAttributes = [] } = await cognito.send(
    new AdminGetUserCommand({ UserPoolId: process.env.USER_POOL_ID, Username: username }),
  );
  const attr = (name: string) => UserAttributes.find((a) => a.Name === name)?.Value;

  const me = await bootstrapUser({
    sub,
    email: attr('email') ?? '',
    emailVerified: attr('email_verified') === 'true',
    name: attr('name') ?? attr('email') ?? 'Me',
  });
  // Something to try in the new library; never in the way of signing in.
  // The web app sends its interface language, so the starter prompt arrives in it.
  const locale = starterLocale(event.queryStringParameters?.locale);
  await seedStarterPrompt(me, locale).catch((err) =>
    console.warn('starter prompt not created', err),
  );
  return json(200, me);
}

export async function handler(
  event: APIGatewayProxyEventV2WithJWTAuthorizer,
): Promise<APIGatewayProxyResultV2> {
  try {
    if (event.routeKey === 'DELETE /api/me') {
      const { sub, username } = accessTokenClaims(event);
      return json(200, await deleteAccount(sub, username, readJson(event)));
    }
    return await getMe(event);
  } catch (err) {
    if (err instanceof HttpError) return json(err.status, { error: err.error, ...err.extra });
    console.error(err);
    return json(500, { error: 'internal' });
  }
}
