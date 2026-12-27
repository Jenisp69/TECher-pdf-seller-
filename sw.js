/* ==========================================================
   ThinkAhead service worker v2.1 (app opens from the saved copy)

   WHAT IT DOES
   - Keeps a copy of the app itself (index.html, scripts, styles, icons, logos) and of the libraries loaded from
     CDNs (supabase-js, pdf.js + its worker, Font Awesome), so the installed app opens with no internet.
   - The app opens from the saved copy at once. A few seconds later it downloads the newest page AND every
     ?v= file that page uses, and saves them together (all or nothing). A new deployment therefore shows
     from the NEXT time the app is opened. Books, courses and quiz data are not affected: they come from Supabase.
   - Files without ?v= (and other pages) are still asked from the network first.
   - It never touches Supabase, Google Drive, Google sign-in or the Apps Script. Those go straight to the network.
   - It never stores book files. Downloaded books live in the page's own IndexedDB (offline.js), not here.

   HOW THE LIST OF FILES STAYS CURRENT
   Nothing is typed in by hand. On install the worker reads the live index.html and saves every same-site
   script / stylesheet / image it mentions (with the same ?v= numbers), the icons named in manifest.json,
   and the CDN libraries (plus the pdf.js worker and the Font Awesome font files). Change index.html and
   the next install follows.

   UPDATES: skipWaiting() + clients.claim() make a new copy of this file take over straight away.
   Old caches (any name starting "thinkahead-" that is not current) are deleted on activate.

   EMERGENCY OFF SWITCH: replace this whole file with
       self.addEventListener('install', () => self.skipWaiting());
       self.addEventListener('activate', (e) => e.waitUntil(
         caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('thinkahead-')).map((k) => caches.delete(k))))
           .then(() => self.registration.unregister())));
   and deploy. Every installed app removes it the next time it opens.
   ========================================================== */
const SW_VERSION = '2.1.0';
const CACHE_PREFIX = 'thinkahead-';
const SHELL_CACHE = CACHE_PREFIX + 'shell-' + SW_VERSION;   // same-site files of this version
const CDN_CACHE = CACHE_PREFIX + 'cdn-v1';                  // library files (their URLs carry their own version)
const HOME_KEY = new URL('/index.html', self.location.origin).href;
const READY_KEY = new URL('/__thinkahead_shell_ready__', self.location.origin).href;

const REFRESH_DELAY_MS = 5000;    // let the page finish loading before the saved copy is replaced
const NAV_TIMEOUT_MS = 4000;      // page: wait this long for the network before using the saved copy
const ASSET_TIMEOUT_MS = 6000;    // script / style / image

const CDN_HOSTS = ['cdnjs.cloudflare.com', 'cdn.jsdelivr.net'];
const SAME_SITE_EXT = /\.(?:js|css|png|jpe?g|webp|svg|ico|json|webmanifest)$/i;
const NEVER_INTERCEPT_HOSTS = /(^|\.)(supabase\.co|googleapis\.com|script\.google\.com|googleusercontent\.com|accounts\.google\.com|gstatic\.com)$/i;

/* ---------------- install: save the app ---------------- */
self.addEventListener('install', (event) => {
  event.waitUntil(precache().then(() => self.skipWaiting()));
});

async function precache() {
  const shell = await caches.open(SHELL_CACHE);
  const cdn = await caches.open(CDN_CACHE);

  // 1. the home page (the install fails if this fails: there is nothing useful to run without it)
  const homeRes = await fetch('/', { cache: 'reload' });
  if (!homeRes.ok) throw new Error('home page status ' + homeRes.status);
  const html = await homeRes.clone().text();
  await shell.put(HOME_KEY, await cleanResponse(homeRes));

  // 2. everything the home page mentions
  const sameSite = new Set();
  const cdnUrls = new Set();
  const re = /(?:src|href)\s*=\s*["']([^"'#]+)["']/gi;
  let m;
  while ((m = re.exec(html))) {
    let u;
    try { u = new URL(m[1], self.location.origin); } catch (e) { continue; }
    if (u.origin === self.location.origin) {
      if (SAME_SITE_EXT.test(u.pathname) || u.pathname === '/privacy.html') sameSite.add(u.href);
    } else if (CDN_HOSTS.includes(u.hostname)) {
      cdnUrls.add(u.href);
    }
  }

  // 3. the icons named in the web app manifest
  try {
    const manRes = await fetch('/manifest.json', { cache: 'reload' });
    if (manRes.ok) {
      const man = await manRes.clone().json();
      await shell.put(new URL('/manifest.json', self.location.origin).href, manRes);
      (man.icons || []).forEach((i) => { try { sameSite.add(new URL(i.src, self.location.origin).href); } catch (e) { /* skip */ } });
    }
  } catch (e) { /* the manifest is a bonus */ }

  // 4. the pdf.js worker lives next to pdf.min.js (pdf-viewer.js loads it from the same folder)
  cdnUrls.forEach((u) => { if (/\/pdf\.min\.js$/.test(u)) cdnUrls.add(u.replace(/pdf\.min\.js$/, 'pdf.worker.min.js')); });

  await pool([...sameSite], 4, async (url) => {
    const required = new URL(url).searchParams.has('v');    // the app's own scripts and styles
    try {
      const res = await fetch(url, { cache: 'reload' });
      if (res.ok) await shell.put(url, res);
      else if (required) throw new Error(url + ' status ' + res.status);
    } catch (e) {
      if (required) throw e;        // incomplete copy: keep the previous worker and try again later
      /* one missing icon must not stop the install */
    }
  });

  await pool([...cdnUrls], 3, async (url) => {
    try {
      const res = await fetch(url, { mode: 'cors', credentials: 'omit' });
      if (!res.ok) return;
      if (/\.css(\?|$)/i.test(url)) {
        const css = await res.clone().text();
        const base = new URL(url);
        const fonts = new Set();
        const fre = /url\(\s*["']?([^"')]+\.woff2)["']?\s*\)/gi;
        let f;
        while ((f = fre.exec(css))) { try { fonts.add(new URL(f[1], base).href); } catch (e) { /* skip */ } }
        await cdn.put(url, res);
        await pool([...fonts], 3, async (fu) => {
          try {
            const fr = await fetch(fu, { mode: 'cors', credentials: 'omit' });
            if (fr.ok) await cdn.put(fu, fr);
          } catch (e) { /* icons would fall back to boxes, nothing worse */ }
        });
      } else {
        await cdn.put(url, res);
      }
    } catch (e) { /* the library is cached at first use instead */ }
  });

  // 5. a marker the page can read ("is the app ready for offline?")
  await shell.put(READY_KEY, new Response(JSON.stringify({ version: SW_VERSION, at: Date.now() }), { headers: { 'content-type': 'application/json' } }));
}

async function pool(items, size, worker) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (i < items.length) await worker(items[i++]);
  }));
}

// A redirected response cannot be handed to a page navigation, so make a clean copy
async function cleanResponse(res) {
  if (!res.redirected) return res;
  const body = await res.blob();
  return new Response(body, { status: 200, statusText: 'OK', headers: res.headers });
}

/* ---------------- activate: remove old copies ---------------- */
self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    try {
      const names = await caches.keys();
      await Promise.all(names
        .filter((n) => n.startsWith(CACHE_PREFIX) && n !== SHELL_CACHE && n !== CDN_CACHE)
        .map((n) => caches.delete(n)));
    } catch (e) { /* cleanup must never stop the worker from starting */ }
    await self.clients.claim();
  })());
});

/* ---------------- fetch ---------------- */
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  let url;
  try { url = new URL(req.url); } catch (e) { return; }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return;
  if (NEVER_INTERCEPT_HOSTS.test(url.hostname)) return;     // Supabase, Drive, Google sign-in, Apps Script: network only

  // libraries from CDNs
  if (CDN_HOSTS.includes(url.hostname)) {
    // jsDelivr "@2" style addresses move to newer releases: serve the saved copy and refresh it quietly
    event.respondWith(fromCdn(event, /@\d+(\.\d+)?(\/|$)/.test(url.pathname) && !/@\d+\.\d+\.\d+/.test(url.pathname)));
    return;
  }

  if (url.origin !== self.location.origin) return;           // any other site: untouched

  if (url.pathname === '/admin.html' || url.pathname.startsWith('/api/')) return;   // teacher page and any API: network only

  if (req.mode === 'navigate') {
    const isHome = url.pathname === '/' || url.pathname === '/index.html';
    if (isHome) event.respondWith(homeFromCache(event));
    else event.respondWith(networkFirst(event, url.origin + url.pathname, NAV_TIMEOUT_MS, null));
    return;
  }

  if (SAME_SITE_EXT.test(url.pathname) || url.pathname === '/privacy.html') {
    if (url.searchParams.has('v')) event.respondWith(savedFirst(event));
    else event.respondWith(networkFirst(event, req.url, ASSET_TIMEOUT_MS, null));
  }
});

// The home page: saved copy at once, newer version fetched afterwards for next time
async function homeFromCache(event) {
  const hit = await (await caches.open(SHELL_CACHE)).match(HOME_KEY);
  if (!hit) return networkFirst(event, HOME_KEY, NAV_TIMEOUT_MS, HOME_KEY);
  event.waitUntil(new Promise((r) => setTimeout(r, REFRESH_DELAY_MS)).then(refreshApp).catch(() => {}));
  return hit;
}

// A ?v= file: the saved copy if this exact version is saved, otherwise as before
async function savedFirst(event) {
  const hit = await (await caches.open(SHELL_CACHE)).match(event.request.url);
  return hit || networkFirst(event, event.request.url, ASSET_TIMEOUT_MS, null);
}

// Download the newest page and its ?v= files; save them only if ALL of them arrived properly
let refreshing = null;
function refreshApp() {
  if (!refreshing) refreshing = doRefresh().finally(() => { refreshing = null; });
  return refreshing;
}
async function doRefresh() {
  const get = async (url) => {
    const res = await fetch(url, { cache: 'no-cache' });
    if (!res.ok) throw new Error(url + ' status ' + res.status);
    return res;
  };
  const home = await cleanResponse(await get(self.location.origin + '/'));
  const html = await home.clone().text();
  if (!html.includes('session-boot.js')) return;     // not our page (for example a wifi login screen)

  const urls = new Set();
  const re = /(?:src|href)\s*=\s*["']([^"'#]+\?v=[^"'#]*)["']/gi;
  let m;
  while ((m = re.exec(html))) {
    const u = new URL(m[1], self.location.origin);
    if (u.origin === self.location.origin) urls.add(u.href);
  }
  const files = await Promise.all([...urls].map(async (url) => {
    const res = await get(url);
    if ((res.headers.get('content-type') || '').includes('text/html')) throw new Error(url + ' is not a file');
    return [url, res];
  }));

  const shell = await caches.open(SHELL_CACHE);
  for (const [url, res] of files) await shell.put(url, res);
  await shell.put(HOME_KEY, home);                   // last, so the page never points at files that are not saved
}

async function lookup(key, req, fallbackKey) {
  const shell = await caches.open(SHELL_CACHE);
  return (await shell.match(key))
    || (req ? await shell.match(req, { ignoreSearch: true }) : undefined)
    || (fallbackKey ? await shell.match(fallbackKey) : undefined);
}

// Network first. If the network fails, or is slower than the limit, use the saved copy (the network request keeps
// running in the background and refreshes the saved copy when it arrives).
async function networkFirst(event, key, timeoutMs, fallbackKey) {
  const req = event.request;
  const network = fetch(req).then((res) => {
    if (res && res.ok && res.type !== 'opaque') {
      const copy = res.clone();
      event.waitUntil((async () => {
        try { (await caches.open(SHELL_CACHE)).put(key, await cleanResponse(copy)); } catch (e) { /* ignore */ }
      })());
    }
    return res;
  });

  let timer;
  const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve('timeout'), timeoutMs); });
  const first = await Promise.race([network.then((r) => ({ r }), (e) => ({ e })), timeout]);
  clearTimeout(timer);

  if (first !== 'timeout' && first.r) return first.r;
  const hit = await lookup(key, req.mode === 'navigate' ? null : req, fallbackKey);
  if (first !== 'timeout') {                 // the network failed quickly
    if (hit) return hit;
    throw first.e;
  }
  if (hit) return hit;                        // the network is slow and a saved copy exists
  return network;                             // nothing saved: keep waiting for the network
}

async function fromCdn(event, refreshInBackground) {
  const req = event.request;
  const cache = await caches.open(CDN_CACHE);
  const hit = await cache.match(req.url);
  const refresh = () => fetch(req.url, { mode: 'cors', credentials: 'omit' }).then((res) => {
    if (res.ok) cache.put(req.url, res.clone());
    return res;
  });
  if (hit) {
    if (refreshInBackground) event.waitUntil(refresh().catch(() => {}));
    return hit;
  }
  return refresh();
}
