import {
  AdminGetUserCommand,
  CognitoIdentityProviderClient,
} from '@aws-sdk/client-cognito-identity-provider';
import type { APIGatewayProxyEventV2WithJWTAuthorizer } from 'aws-lambda';
import { claims, json } from '../http';
import { bootstrapUser, getProfile, listVaults } from '../repo/users';

const cognito = new CognitoIdentityProviderClient({});

export async function handler(event: APIGatewayProxyEventV2WithJWTAuthorizer) {
  const { sub, username } = claims(event);

  const user = await getProfile(sub);
  if (user) return json(200, { user, vaults: await listVaults(sub) });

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
  return json(200, me);
}
