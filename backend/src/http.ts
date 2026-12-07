import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyResultV2 } from 'aws-lambda';

export function json(status: number, body: unknown): APIGatewayProxyResultV2 {
  return {
    statusCode: status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    body: JSON.stringify(body),
  };
}

/** Claims from the Cognito access token, already validated by the API Gateway JWT authorizer. */
export function claims(event: APIGatewayProxyEventV2WithJWTAuthorizer): {
  sub: string;
  username: string;
} {
  const c = event.requestContext.authorizer.jwt.claims;
  return { sub: String(c.sub), username: String(c.username) };
}
