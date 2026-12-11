// CloudFront Function (viewer-request) on the SPA behaviour only.
// Paths without a file extension are client-side routes: serve index.html.
// /.well-known/* (other than the PRM paths, which have their own API behaviors) is never a
// route: OAuth clients probe it for metadata, so answer a plain 404 instead of the app shell.
// An old address of the app (LEGACY) redirects every page to the same path and query on HOME.
// API paths have their own behaviors and keep answering on every address.

// Filled in by lib/edge.ts when the stack is built.
var HOME = '';
var LEGACY = [];

// Served at /sw.js on an old address. An app installed there runs from its service worker's
// cache and never asks the server for a page, so it would never see the redirect; the browser
// does fetch /sw.js to look for an update, gets this one, and it removes itself: it activates at
// once, drops the cached app, unregisters and reloads the open pages, which then meet the 301.
// It leaves IndexedDB alone.
var SW_GONE = [
  "self.addEventListener('install', function (e) { e.waitUntil(self.skipWaiting()); });",
  "self.addEventListener('activate', function (e) {",
  '  e.waitUntil(self.clients.claim()',
  '    .then(function () { return caches.keys(); })',
  '    .then(function (ks) { return Promise.all(ks.map(function (k) { return caches.delete(k); })); })',
  '    .then(function () { return self.registration.unregister(); })',
  "    .then(function () { return self.clients.matchAll({ type: 'window' }); })",
  '    .then(function (cs) { cs.forEach(function (c) { c.navigate(c.url); }); }));',
  '});',
].join('\n');

function query(qs) {
  var parts = [];
  var key;
  var values;
  var i;
  for (key in qs) {
    values = qs[key].multiValue ? qs[key].multiValue : [qs[key]];
    for (i = 0; i < values.length; i++) parts.push(key + '=' + values[i].value);
  }
  return parts.length ? '?' + parts.join('&') : '';
}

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
  var host = req.headers.host ? req.headers.host.value.toLowerCase() : '';
  if (LEGACY.indexOf(host) !== -1) {
    if (req.uri === '/sw.js') {
      return {
        statusCode: 200,
        statusDescription: 'OK',
        headers: {
          'content-type': { value: 'text/javascript; charset=utf-8' },
          'cache-control': { value: 'no-store' },
        },
        body: { encoding: 'text', data: SW_GONE },
      };
    }
    return {
      statusCode: 301,
      statusDescription: 'Moved Permanently',
      headers: {
        location: { value: 'https://' + HOME + req.uri + query(req.querystring || {}) },
        'cache-control': { value: 'max-age=86400' },
      },
    };
  }
  var last = req.uri.split('/').pop();
  if (last.indexOf('.') === -1) req.uri = '/index.html';
  return req;
}
