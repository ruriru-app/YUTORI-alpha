importScripts('./alpha-version.js');

const CACHE_NAME = 'yutori-alpha-' + globalThis.YUTORI_ALPHA_VERSION;
const PREFIX = 'yutori-alpha-';
const files = [
  './','./index.html','./alpha-version.js','./alpha.css','./alpha-import.css','./alpha-return.css','./alpha-app.mjs','./alpha-media.mjs',
  './alpha-store.mjs','./alpha-roster.mjs','./alpha-csv.mjs','./alpha-grading.mjs','./alpha-annotations.mjs','./alpha-palette-settings.mjs','./alpha-stamp-settings.mjs','./alpha-score-settings.mjs','./alpha-criteria-sync.mjs','./alpha-import.mjs','./alpha-return.mjs','./alpha-score-distribution.mjs','./manifest.webmanifest',
  './assets/pdfjs/pdf.min.js','./assets/pdfjs/pdf.worker.min.js','./assets/yutori-app-icon.svg','./assets/settings.svg','./assets/backup.svg',
  './assets/yutori-alpha-logo.svg','./assets/yutori-alpha-symbol.svg',
  './assets/yutori-alpha-symbol-192.png','./assets/yutori-alpha-symbol-512.png',
  './assets/grading-palette.svg','./assets/grading-palette-ok.svg','./assets/grading-palette-ng.svg','./assets/grading-palette-partial.svg',
  './assets/grade-circle-hand.svg','./assets/grade-cross-hand.svg',
  './assets/grade-triangle-hand.svg','./assets/yutori-academic-years.js','./assets/yutori-class-identity.js',
  './assets/yutori-assessment-context.js','./assets/yutori-results-export.js','./assets/fonts/ruriru/RuRiRuFontv2.ttf','./assets/yutori-score-distribution.js'
];
self.addEventListener('install',event => {
  const fresh = files.map(file => new Request(new URL(file, self.registration.scope), {cache:'reload'}));
  event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(fresh)).then(() => self.skipWaiting()));
});
self.addEventListener('activate',event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key=>key.startsWith(PREFIX) && key!==CACHE_NAME)
    .map(key=>caches.delete(key)))).then(() => self.clients.claim()));
});
async function fetchAppFile(request) {
  const navigate = request.mode === 'navigate';
  const source = /\.(?:html|css|m?js|webmanifest)$/i.test(new URL(request.url).pathname);
  let response;
  try {
    response = await (navigate || source ? fetch(request, {cache:'no-cache'}) : fetch(request));
    if (response.ok || response.type === 'opaqueredirect') return response;
  } catch {
    // Use the installed release when the network is unavailable.
  }
  const cache = await caches.open(CACHE_NAME);
  return (await cache.match(request)) || (navigate ? await cache.match('./index.html') : null) || response || Response.error();
}

self.addEventListener('fetch',event => {
  const request=event.request;
  if (request.method!=='GET' || !request.url.startsWith(self.registration.scope)) return;
  event.respondWith(fetchAppFile(request));
});
