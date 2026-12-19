/**
 * AuthSyncFn: Cognito PreTokenGeneration trigger. Keeps an existing DynamoDB profile's
 * verified email and display name in step with the federated provider on sign-in, so
 * email-based sharing lookups never keep matching a previous email address.
 */
import type { PreTokenGenerationTriggerEvent } from 'aws-lambda';
import { syncProfile } from '../repo/users';

export async function handler(
  event: PreTokenGenerationTriggerEvent,
): Promise<PreTokenGenerationTriggerEvent> {
  if (event.triggerSource !== 'TokenGeneration_HostedAuth') return event;
  const attrs = event.request.userAttributes ?? {};
  const sub = typeof attrs.sub === 'string' ? attrs.sub : '';
  if (!sub) return event;
  try {
    await syncProfile({
      sub,
      email: typeof attrs.email === 'string' ? attrs.email : '',
      emailVerified: attrs.email_verified === 'true',
      name: typeof attrs.name === 'string' ? attrs.name : '',
    });
  } catch (err) {
    const name = err instanceof Error ? err.name : 'UnknownError';
    console.error('AuthSyncFn failed:', name);
    throw err;
  }
  return event;
}
