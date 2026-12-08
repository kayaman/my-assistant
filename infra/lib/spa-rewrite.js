// CloudFront Function (viewer-request) on the SPA behaviour only.
// Paths without a file extension are client-side routes: serve index.html.
// /.well-known/* (other than the PRM paths, which have their own API behaviors) is never a
// route: OAuth clients probe it for metadata, so answer a plain 404 instead of the app shell.
// biome-ignore lint/correctness/noUnusedVariables: CloudFront runtime invokes handler by name
function handler(event) {
  var req = event.request;
  if (req.uri.indexOf('/.well-known/') === 0) {
    return {
      statusCode: 404,
      statusDescription: 'Not Found',
      headers: {
        'content-type': { value: 'text/plain' },
        'cache-control': { value: 'no-store' },
      },
    };
  }
  var last = req.uri.split('/').pop();
  if (last.indexOf('.') === -1) req.uri = '/index.html';
  return req;
}
