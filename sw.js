const CACHE_NAME = 'yutori-alpha-v1.5.24';
const PREFIX = 'yutori-alpha-';
const files = [
  './','./index.html','./alpha.css','./alpha-import.css','./alpha-return.css','./alpha-app.mjs','./alpha-media.mjs',
  './alpha-store.mjs','./alpha-roster.mjs','./alpha-csv.mjs','./alpha-grading.mjs','./alpha-annotations.mjs','./alpha-palette-settings.mjs','./alpha-stamp-settings.mjs','./alpha-score-settings.mjs','./alpha-criteria-sync.mjs','./alpha-import.mjs','./alpha-return.mjs','./manifest.webmanifest',
  './assets/pdfjs/pdf.min.js','./assets/pdfjs/pdf.worker.min.js','./assets/yutori-app-icon.svg','./assets/settings.svg','./assets/backup.svg',
  './assets/yutori-alpha-logo.svg','./assets/yutori-alpha-symbol.svg',
  './assets/yutori-alpha-symbol-192.png','./assets/yutori-alpha-symbol-512.png',
  './assets/grading-palette.svg','./assets/grading-palette-ok.svg','./assets/grading-palette-ng.svg','./assets/grading-palette-partial.svg',
  './assets/grade-circle-hand.svg','./assets/grade-cross-hand.svg',
  './assets/grade-triangle-hand.svg','./assets/yutori-academic-years.js','./assets/yutori-class-identity.js',
  './assets/yutori-assessment-context.js','./assets/yutori-results-export.js'
];
self.addEventListener('install',event => {
  event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(files)).then(() => self.skipWaiting()));
});
self.addEventListener('activate',event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key=>key.startsWith(PREFIX) && key!==CACHE_NAME)
    .map(key=>caches.delete(key)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch',event => {
  const request=event.request;
  if (request.method!=='GET' || !request.url.startsWith(self.registration.scope)) return;
  event.respondWith(fetch(request).catch(async () => {
    const cache=await caches.open(CACHE_NAME);
    return (await cache.match(request)) || (request.mode==='navigate' ? await cache.match('./index.html') : null) || Response.error();
  }));
});
