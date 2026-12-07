// CloudFront Function (viewer-request) on the SPA behaviour only.
// Paths without a file extension are client-side routes: serve index.html.
// biome-ignore lint/correctness/noUnusedVariables: CloudFront runtime invokes handler by name
function handler(event) {
  var req = event.request;
  var last = req.uri.split('/').pop();
  if (last.indexOf('.') === -1) req.uri = '/index.html';
  return req;
}
