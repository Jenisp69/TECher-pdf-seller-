/* ==========================================================
   ThinkAhead service worker, Stage 1 (installable app only)

   This worker deliberately caches NOTHING and answers no request itself.
   Every page, script, style, book chunk and database call goes to the
   network exactly as it does today, so:
     - a new deployment is seen immediately (nothing can be stuck on an old version)
     - sign-in, Google sign-in, Supabase, Google Drive and the reader are untouched
     - no private or paid PDF is ever stored by this file

   The empty fetch listener only exists because some browsers want one before
   they offer "Install".

   UPDATES: when you change this file, the browser installs the new copy and
   skipWaiting() + clients.claim() make it take over straight away.

   EMERGENCY OFF SWITCH: if this worker ever causes trouble, replace this whole file with
       self.addEventListener('install', () => self.skipWaiting());
       self.addEventListener('activate', (e) => e.waitUntil(self.registration.unregister()));
   and deploy. Every installed app removes it the next time it opens.

   LATER (offline reading): put the caching rules in this file and bump
   SW_VERSION on every release. Use network-first for HTML, JS and CSS (online
   students always get the newest site, the saved copy is only a fallback),
   delete caches from older versions in "activate", and never put paid PDF
   bytes in Cache Storage unless the student chose "save for offline".
   ========================================================== */
const SW_VERSION = '1.1.0';
const CACHE_PREFIX = 'thinkahead-';
const CURRENT_CACHE = CACHE_PREFIX + SW_VERSION;   // not used yet: this version stores nothing

self.addEventListener('install', () => {
  self.skipWaiting();   // a new copy of this file takes over at once instead of waiting for every tab to close
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    // Clean-up rule for every future version: remove saved copies left by an OLDER version of this
    // worker (names that start with "thinkahead-" but are not the current one). Nothing else is touched,
    // and the site's own saved book pieces live in IndexedDB, not here.
    try {
      const names = await caches.keys();
      await Promise.all(names
        .filter((name) => name.startsWith(CACHE_PREFIX) && name !== CURRENT_CACHE)
        .map((name) => caches.delete(name)));
    } catch (e) { /* cleanup must never stop the worker from starting */ }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', () => {
  // Intentionally empty: no respondWith(), so the browser handles every request normally.
});
