/* ==========================================================
   ThinkAhead offline books (offline.js)  ->  window.ThinkOffline

   WHAT THIS FILE IS
   The engine that lets a student download a book once (on wifi) and read it later with no internet.
   It has NO screens. offline-ui.js draws the buttons / storage screen and only calls the functions below.

   WHERE BOOKS ARE KEPT
   In this browser's private IndexedDB database "thinkahead_offline". This is NOT the reader's own cache
   ("thinkahead_chunk_cache", which deletes old pieces above 300 MB). No .pdf file is ever created on the phone.
     books   : one small record per (student, book): name, pdfPath, pages, which pieces, complete / partial ...
     pieces  : the 10-page PDF pieces themselves (about 6 MB each), key = studentId|driveFileId
     meta    : catalog snapshot for the offline dashboard, "not available offline" marks
   Every key starts with the student's id, so another student on the same phone never sees these books.

   RULES THIS FILE FOLLOWS
   - A download ONLY starts after the server function get_book_path says yes (free or enrolled). The server decides.
   - Only Google-Drive "chunked" books are supported (pdfPath like  id:10,id:10,id:7 ). A book whose pdfPath has no ':'
     is reported as "not_available" (shown as "Not available offline").
   - Each piece is checked (starts with %PDF-, ends with %%EOF, size matches when the server tells it) before it is saved.
   - Resume = pieces already saved are skipped. A book is COMPLETE only when every piece is saved.
   - A failed or cancelled download never deletes anything that was already good. A teacher's update is fetched into
     NEW pieces and swapped in only when all of them are saved.
   - Pieces come the same way the reader gets them: Google Drive direct first, the Apps Script proxy as backup.
   - Having a copy here is NOT proof of identity: reading offline only needs the app's saved login (session-boot.js);
     the server is still asked whenever there is internet.
   ========================================================== */
(function () {
  'use strict';

  if (window.ThinkOffline) return;

  var DB_NAME = 'thinkahead_offline';
  var DB_VERSION = 1;
  var PARALLEL = 3;             // pieces downloaded at the same time
  var ATTEMPTS = 3;             // tries per piece before the download stops (it can be resumed later)
  var DEFAULT_PIECE_MB = 6;     // used for the space check until a real piece has been measured
  var MIN_FREE_MB = 50;         // always leave this much room
  var supported = typeof indexedDB !== 'undefined';

  /* ---------------- small helpers ---------------- */
  function me() {
    var s = window.ThinkSession && window.ThinkSession.current();
    return s ? { id: s.id, token: s.token } : null;
  }
  function sleep(ms, signal) {
    return new Promise(function (resolve, reject) {
      var t = setTimeout(resolve, ms);
      if (signal) signal.addEventListener('abort', function () { clearTimeout(t); reject(abortError()); }, { once: true });
    });
  }
  function abortError() { var e = new Error('aborted'); e.name = 'AbortError'; return e; }
  function emit(subjectId) {
    try { window.dispatchEvent(new CustomEvent('thinkoffline:change', { detail: { subjectId: subjectId || null } })); } catch (e) { /* ignore */ }
  }
  // Wait for a promise, but give up after `ms` (a phone that is "connected but has no data" can hang for minutes)
  function guard(promise, ms, fallback) {
    return new Promise(function (resolve) {
      var t = setTimeout(function () { resolve(fallback); }, ms);
      Promise.resolve(promise).then(function (v) { clearTimeout(t); resolve(v); }, function () { clearTimeout(t); resolve(fallback); });
    });
  }

  /* ---------------- IndexedDB ---------------- */
  var dbPromise = null;
  function openDb() {
    if (!supported) return Promise.reject(new Error('unsupported'));
    if (!dbPromise) {
      dbPromise = new Promise(function (resolve, reject) {
        var req;
        try { req = indexedDB.open(DB_NAME, DB_VERSION); } catch (e) { dbPromise = null; reject(e); return; }
        req.onupgradeneeded = function () {
          var db = req.result;
          if (!db.objectStoreNames.contains('books')) db.createObjectStore('books', { keyPath: 'key' });
          if (!db.objectStoreNames.contains('pieces')) db.createObjectStore('pieces');
          if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta');
        };
        req.onsuccess = function () {
          var db = req.result;
          db.onversionchange = function () { db.close(); dbPromise = null; };
          resolve(db);
        };
        req.onerror = function () { dbPromise = null; reject(req.error); };
      });
    }
    return dbPromise;
  }
  function reqP(r) { return new Promise(function (res, rej) { r.onsuccess = function () { res(r.result); }; r.onerror = function () { rej(r.error); }; }); }
  function txDone(tx) {
    return new Promise(function (res, rej) {
      tx.oncomplete = function () { res(); };
      tx.onerror = function () { rej(tx.error); };
      tx.onabort = function () { rej(tx.error || new DOMException('aborted', 'AbortError')); };
    });
  }
  function range(prefix) { return IDBKeyRange.bound(prefix, prefix + '\uffff'); }

  async function putPiece(sid, fileId, buffer) {
    var db = await openDb();
    var tx = db.transaction('pieces', 'readwrite');
    tx.objectStore('pieces').put(buffer, sid + '|' + fileId);
    await txDone(tx);
  }
  async function getPieceRaw(sid, fileId) {
    var db = await openDb();
    return reqP(db.transaction('pieces').objectStore('pieces').get(sid + '|' + fileId));
  }
  async function pieceIds(sid) {
    var db = await openDb();
    var keys = await reqP(db.transaction('pieces').objectStore('pieces').getAllKeys(range(sid + '|')));
    var set = new Set();
    keys.forEach(function (k) { set.add(String(k).slice(sid.length + 1)); });
    return set;
  }
  async function deletePieces(sid, ids) {
    if (!ids.length) return;
    var db = await openDb();
    var tx = db.transaction('pieces', 'readwrite');
    var st = tx.objectStore('pieces');
    ids.forEach(function (id) { st.delete(sid + '|' + id); });
    await txDone(tx);
  }
  async function getBook(sid, subjectId) {
    var db = await openDb();
    return reqP(db.transaction('books').objectStore('books').get(sid + '|' + subjectId));
  }
  async function putBook(rec) {
    var db = await openDb();
    var tx = db.transaction('books', 'readwrite');
    var copy = Object.assign({}, rec);
    delete copy._have; delete copy._total;                 // computed values, never saved
    tx.objectStore('books').put(copy);
    await txDone(tx);
  }
  async function deleteBook(sid, subjectId) {
    var db = await openDb();
    var tx = db.transaction('books', 'readwrite');
    tx.objectStore('books').delete(sid + '|' + subjectId);
    await txDone(tx);
  }
  async function allBooks(sid) {
    var db = await openDb();
    return reqP(db.transaction('books').objectStore('books').getAll(range(sid + '|')));
  }
  async function metaGet(key) {
    var db = await openDb();
    return reqP(db.transaction('meta').objectStore('meta').get(key));
  }
  async function metaPut(key, value) {
    var db = await openDb();
    var tx = db.transaction('meta', 'readwrite');
    tx.objectStore('meta').put(value, key);
    await txDone(tx);
  }
  async function metaKeys(prefix) {
    var db = await openDb();
    return reqP(db.transaction('meta').objectStore('meta').getAllKeys(range(prefix)));
  }

  /* ---------------- in-memory view (so screens can draw without waiting) ---------------- */
  var state = { sid: null, index: new Map(), unsupported: new Set(), jobs: new Map(), offlineMode: false };

  async function refreshIndex() {
    var m = me();
    var index = new Map();
    var unsupportedSet = new Set();
    state.sid = m ? m.id : null;
    if (m && supported) {
      try {
        var recs = await allBooks(m.id);
        var have = await pieceIds(m.id);
        recs.forEach(function (r) {
          var list = (r.target ? r.target.pieces : r.pieces) || [];
          r._total = list.length;
          r._have = list.filter(function (p) { return have.has(p.id); }).length;
          if (r.status === 'complete') {            // the phone may have cleared pieces: notice it now, not when the student opens the book
            var missingNow = (r.pieces || []).filter(function (p) { return !have.has(p.id); }).length;
            if (missingNow && !r.damaged) { r.damaged = true; putBook(r).catch(function () {}); }
            else if (!missingNow && r.damaged) { r.damaged = false; putBook(r).catch(function () {}); }
          }
          index.set(r.subjectId, r);
        });
        (await metaKeys('unsupported|')).forEach(function (k) { unsupportedSet.add(String(k).slice('unsupported|'.length)); });
      } catch (e) {
        console.warn('Offline library could not be read:', e);
      }
    }
    state.index = index;
    state.unsupported = unsupportedSet;
    emit(null);
  }

  /* ---------------- checking a piece ---------------- */
  function latin1(u8, from, to) {
    var s = '';
    for (var i = from; i < to; i++) s += String.fromCharCode(u8[i]);
    return s;
  }
  // Throws if the bytes are clearly not a complete PDF piece
  function verifyPiece(u8, expectedLength) {
    if (!u8 || u8.length < 64) throw verifyError('too small');
    if (expectedLength && expectedLength !== u8.length) throw verifyError('size ' + u8.length + ' is not ' + expectedLength);
    if (latin1(u8, 0, Math.min(1024, u8.length)).indexOf('%PDF-') === -1) throw verifyError('not a PDF');
    if (latin1(u8, Math.max(0, u8.length - 2048), u8.length).indexOf('%%EOF') === -1) throw verifyError('cut short');
  }
  function verifyError(why) { var e = new Error('piece check failed: ' + why); e.code = 'verify'; return e; }

  /* ---------------- getting a piece (same two routes as the reader) ---------------- */
  var directRetryAt = 0;
  async function fetchOnce(fileId, signal) {
    var expected = 0;
    var bytes = null;
    var haveKey = typeof GOOGLE_DRIVE_API_KEY !== 'undefined' && GOOGLE_DRIVE_API_KEY;
    if (haveKey && Date.now() >= directRetryAt) {
      try {
        var res = await fetch('https://www.googleapis.com/drive/v3/files/' + fileId + '?alt=media&key=' + GOOGLE_DRIVE_API_KEY, { signal: signal });
        if (!res.ok) throw new Error('Direct Drive status ' + res.status);
        expected = Number(res.headers.get('content-length')) || 0;
        bytes = new Uint8Array(await res.arrayBuffer());
      } catch (e) {
        if (e && e.name === 'AbortError') throw e;
        directRetryAt = Date.now() + 60000;
        bytes = null;
      }
    }
    if (!bytes) {
      var proxy = await fetch(GOOGLE_APPS_SCRIPT_URL + '?fileId=' + fileId, { signal: signal });
      if (!proxy.ok) throw new Error('Proxy connection failed');
      var json = await proxy.json();
      if (json.status !== 'success') throw new Error('Proxy file fetch failed');
      var bin = atob(json.base64Data);
      bytes = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      expected = 0;
    }
    return { bytes: bytes, expected: expected };
  }

  async function fetchVerifiedPiece(fileId, signal) {
    var lastErr;
    for (var attempt = 0; attempt < ATTEMPTS; attempt++) {
      if (signal.aborted) throw abortError();
      try {
        var got = await fetchOnce(fileId, signal);
        verifyPiece(got.bytes, got.expected);
        return got.bytes;
      } catch (e) {
        if (e && e.name === 'AbortError') throw e;
        lastErr = e;
        if (attempt < ATTEMPTS - 1) await sleep(Math.min(800 * Math.pow(2, attempt), 4000), signal);
      }
    }
    throw lastErr || new Error('download failed');
  }

  /* ---------------- the server decides who may download ---------------- */
  async function askServer(sid, token, subjectId) {
    try {
      var r = await supabaseClient.rpc('get_book_path', { p_id: sid, p_token: token, p_subject_id: subjectId });
      if (r.error || !r.data) return { ok: false, error: 'network' };
      if (r.data.ok !== true) return { ok: false, error: r.data.error || 'denied' };
      return { ok: true, path: r.data.path };
    } catch (e) {
      return { ok: false, error: 'network' };
    }
  }

  function parsePath(path) {
    if (typeof path !== 'string' || path.indexOf(':') === -1) return null;
    var out = [];
    var parts = path.split(',');
    for (var i = 0; i < parts.length; i++) {
      var bits = parts[i].split(':');
      var id = bits[0];
      var pages = parseInt(bits[1], 10);
      if (!/^[A-Za-z0-9_-]{10,}$/.test(id) || !(pages > 0)) return null;
      out.push({ id: id, pages: pages });
    }
    return out.length ? out : null;
  }

  /* ---------------- storage space ---------------- */
  async function storageInfo() {
    var info = { quota: 0, usage: 0, free: Infinity, known: false, persisted: null };
    try {
      if (navigator.storage && navigator.storage.estimate) {
        var e = await navigator.storage.estimate();
        if (e && e.quota) { info.quota = e.quota; info.usage = e.usage || 0; info.free = Math.max(0, e.quota - (e.usage || 0)); info.known = true; }
      }
      if (navigator.storage && navigator.storage.persisted) info.persisted = await navigator.storage.persisted();
    } catch (e) { /* unknown is fine */ }
    return info;
  }
  var persistAsked = false;
  async function askPersistent() {
    if (persistAsked) return;
    persistAsked = true;
    try { if (navigator.storage && navigator.storage.persist) await navigator.storage.persist(); } catch (e) { /* the browser may refuse; downloads still work */ }
  }

  /* ---------------- keep the screen awake while downloading ---------------- */
  var wake = null;
  async function wakeOn() {
    try { if (!wake && navigator.wakeLock) { wake = await navigator.wakeLock.request('screen'); wake.addEventListener('release', function () { wake = null; }); } } catch (e) { /* optional */ }
  }
  function wakeOff() { try { if (wake) wake.release(); } catch (e) { /* ignore */ } wake = null; }
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && active) wakeOn();
  });

  /* ---------------- downloads (one book at a time, pieces side by side) ---------------- */
  var active = null;          // the running job
  var queue = [];             // jobs waiting

  function makeJob(subject, sid, token) {
    var job = {
      subjectId: subject.id, subject: subject, sid: sid, token: token,
      state: 'queued', done: 0, total: 0, bytes: 0, error: null, detail: null,
      controller: new AbortController(), promise: null
    };
    job.promise = new Promise(function (resolve) { job.resolve = resolve; });
    return job;
  }
  function finish(job, result) {
    job.state = result.ok ? 'done' : (result.error === 'aborted' ? 'paused' : 'failed');
    job.error = result.ok ? null : result.error;
    job.detail = result.detail || null;
    if (active === job) active = null;
    emit(job.subjectId);
    // refresh the in-memory list FIRST, so a screen that reacts to the finished download already sees the saved book
    var after = function () { job.resolve(result); pump(); };
    refreshIndex().then(after, after);
  }
  function pump() {
    if (active || !queue.length) { if (!active && !queue.length) wakeOff(); return; }
    active = queue.shift();
    active.state = 'running';
    emit(active.subjectId);
    wakeOn();
    run(active).catch(function (e) {
      console.warn('Download crashed:', e);
      finish(active || { resolve: function () {}, subjectId: null }, { ok: false, error: 'network' });
    });
  }

  async function run(job) {
    var sid = job.sid;
    var signal = job.controller.signal;

    // 1. the server decides
    var gate = await askServer(sid, job.token, job.subjectId);
    if (signal.aborted) return finish(job, { ok: false, error: 'aborted' });
    if (!gate.ok) return finish(job, { ok: false, error: gate.error });
    var list = parsePath(gate.path);
    if (!list) {
      if (typeof gate.path === 'string' && gate.path.indexOf(':') === -1) {
        await metaPut('unsupported|' + job.subjectId, { at: Date.now() });
        return finish(job, { ok: false, error: 'not_available' });
      }
      return finish(job, { ok: false, error: 'bad_path' });
    }
    await deleteMeta('unsupported|' + job.subjectId);      // it IS downloadable now (harmless if there was no mark)

    // 2. the book record (created or updated BEFORE any piece is saved, so a closed app can resume)
    var rec = await getBook(sid, job.subjectId);
    var have = await pieceIds(sid);
    var sameAsStored = rec && rec.status === 'complete' && rec.pdfPath === gate.path && !rec.target;
    if (!rec) {
      rec = { key: sid + '|' + job.subjectId, studentId: sid, subjectId: job.subjectId, status: 'partial', pdfPath: null, pieces: [], bytes: 0, damaged: false, access: 'ok' };
    }
    rec.name = job.subject.subject_name || rec.name || '';
    rec.totalPages = Number(job.subject.total_pages) || list.reduce(function (n, p) { return n + p.pages; }, 0);
    if (!sameAsStored) {
      rec.target = {
        pdfPath: gate.path, lastUpdated: job.subject.last_updated || null,
        pieces: list.map(function (p) {
          var old = (rec.pieces || []).concat((rec.target && rec.target.pdfPath === gate.path ? rec.target.pieces : [])).filter(function (o) { return o.id === p.id; })[0];
          return { id: p.id, pages: p.pages, size: old && old.size ? old.size : 0 };
        })
      };
    } else {
      rec.target = { pdfPath: gate.path, lastUpdated: rec.lastUpdated || job.subject.last_updated || null, pieces: rec.pieces.map(function (p) { return Object.assign({}, p); }) };
    }
    await putBook(rec);

    var target = rec.target.pieces;
    var missing = target.filter(function (p) { return !have.has(p.id); });
    job.total = target.length;
    job.done = target.length - missing.length;
    job.bytes = target.reduce(function (n, p) { return n + (have.has(p.id) ? (p.size || 0) : 0); }, 0);
    emit(job.subjectId);

    // 3. room on the phone? (a rough check now, a real one after the first piece)
    await askPersistent();
    if (missing.length) {
      var info = await storageInfo();
      var needGuess = missing.length * DEFAULT_PIECE_MB * 1048576 + MIN_FREE_MB * 1048576;
      if (info.known && info.free < needGuess) {
        return finish(job, { ok: false, error: 'no_space', detail: { needMB: Math.ceil(needGuess / 1048576), freeMB: Math.floor(info.free / 1048576) } });
      }
    }

    // 4. download the missing pieces
    var cursor = 0;
    var failure = null;
    var checkedSpace = false;
    async function worker() {
      while (!failure && !signal.aborted) {
        var p = missing[cursor++];
        if (!p) return;
        var bytes;
        try {
          bytes = await fetchVerifiedPiece(p.id, signal);
        } catch (e) {
          if (e && e.name === 'AbortError') return;
          failure = failure || { ok: false, error: e && e.code === 'verify' ? 'verify' : 'network' };
          return;
        }
        try {
          await putPiece(sid, p.id, bytes.buffer);
        } catch (e) {
          failure = failure || (e && e.name === 'QuotaExceededError'
            ? { ok: false, error: 'no_space', detail: { needMB: null, freeMB: null } }
            : { ok: false, error: 'storage' });
          return;
        }
        p.size = bytes.length;
        job.done++;
        job.bytes += bytes.length;
        await putBook(rec);
        emit(job.subjectId);
        if (!checkedSpace) {                                    // now we know a real piece size
          checkedSpace = true;
          var left = missing.length - cursor;
          var now = await storageInfo();
          if (now.known && left > 0 && now.free < left * bytes.length * 1.1 + MIN_FREE_MB * 1048576) {
            failure = failure || { ok: false, error: 'no_space', detail: { needMB: Math.ceil((left * bytes.length * 1.1) / 1048576), freeMB: Math.floor(now.free / 1048576) } };
            return;
          }
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(PARALLEL, missing.length) }, worker));

    if (signal.aborted) return finish(job, { ok: false, error: 'aborted' });
    if (failure) return finish(job, failure);

    // 5. COMPLETE only if every piece is really there
    var haveNow = await pieceIds(sid);
    var stillMissing = target.filter(function (p) { return !haveNow.has(p.id); });
    if (stillMissing.length) return finish(job, { ok: false, error: 'storage', detail: { missing: stillMissing.length } });

    var oldIds = (rec.pieces || []).map(function (p) { return p.id; });
    rec.pdfPath = rec.target.pdfPath;
    rec.lastUpdated = rec.target.lastUpdated;
    rec.pieces = target.map(function (p) { return { id: p.id, pages: p.pages, size: p.size || 0 }; });
    rec.bytes = rec.pieces.reduce(function (n, p) { return n + p.size; }, 0);
    rec.target = null;
    rec.status = 'complete';
    rec.damaged = false;
    rec.downloadedAt = Date.now();
    rec.verifiedAt = Date.now();
    await putBook(rec);

    // pieces of an older version of this book that the new version no longer uses
    var keep = new Set(rec.pieces.map(function (p) { return p.id; }));
    var drop = oldIds.filter(function (id) { return !keep.has(id); });
    await deletePieces(sid, drop);
    finish(job, { ok: true });
  }

  async function deleteMeta(key) {
    var db = await openDb();
    var tx = db.transaction('meta', 'readwrite');
    tx.objectStore('meta').delete(key);
    await txDone(tx);
  }

  /* ---------------- public: downloads ---------------- */
  function download(subject) {
    if (!supported) return Promise.resolve({ ok: false, error: 'unsupported_browser' });
    var m = me();
    if (!m) return Promise.resolve({ ok: false, error: 'not_signed_in' });
    var existing = state.jobs.get(subject.id);
    if (existing && (existing.state === 'queued' || existing.state === 'running')) return existing.promise;
    var job = makeJob(subject, m.id, m.token);
    state.jobs.set(subject.id, job);
    queue.push(job);
    emit(subject.id);
    pump();
    return job.promise;
  }
  function pause(subjectId) {
    var job = state.jobs.get(subjectId);
    if (!job) return;
    if (job.state === 'queued') {
      queue = queue.filter(function (j) { return j !== job; });
      job.state = 'paused';
      job.resolve({ ok: false, error: 'aborted' });
      emit(subjectId);
      return;
    }
    job.controller.abort();
  }
  function dismissJob(subjectId) {
    var job = state.jobs.get(subjectId);
    if (job && (job.state === 'failed' || job.state === 'paused' || job.state === 'done')) { state.jobs.delete(subjectId); emit(subjectId); }
  }

  /* ---------------- public: removing ---------------- */
  async function remove(subjectId) {
    var m = me();
    if (!m || !supported) return { ok: false };
    pause(subjectId);
    var job = state.jobs.get(subjectId);
    if (job && job.state === 'running') { await job.promise; }
    state.jobs.delete(subjectId);
    var rec = await getBook(m.id, subjectId);
    var freed = 0;
    if (rec) {
      var ids = (rec.pieces || []).concat(rec.target ? rec.target.pieces : []).map(function (p) { return p.id; });
      freed = rec.bytes || 0;
      await deletePieces(m.id, ids);
      await deleteBook(m.id, subjectId);
    }
    await refreshIndex();
    return { ok: true, freed: freed };
  }

  /* ---------------- public: opening a downloaded book ---------------- */
  // Used by openCourseViewer when the server cannot be asked. Checks that every piece is really still there.
  async function localBook(subjectId) {
    var m = me();
    if (!m || !supported) return { ok: false, reason: 'no_session' };
    var rec;
    try { rec = await getBook(m.id, subjectId); } catch (e) { return { ok: false, reason: 'not_downloaded' }; }
    if (!rec || rec.status !== 'complete' || !rec.pdfPath) return { ok: false, reason: 'not_downloaded' };
    var have = await pieceIds(m.id);
    var missing = rec.pieces.filter(function (p) { return !have.has(p.id); });
    if (missing.length) {
      if (!rec.damaged) { rec.damaged = true; await putBook(rec); await refreshIndex(); }
      return { ok: false, reason: 'damaged', missing: missing.length };
    }
    if (rec.damaged) { rec.damaged = false; await putBook(rec); await refreshIndex(); }
    return { ok: true, pdfPath: rec.pdfPath, pages: rec.totalPages, name: rec.name };
  }

  // Used by the reader (pdf-viewer.js, one line in fetchAndLoadChunk): the bytes of one piece, or null
  async function getPiece(fileId) {
    var m = me();
    if (!m || !supported) return null;
    try { return (await getPieceRaw(m.id, fileId)) || null; } catch (e) { return null; }
  }

  /* ---------------- public: offline dashboard snapshot ---------------- */
  async function saveSnapshot(snapshot) {
    var m = me();
    if (!m || !supported) return;
    try { await metaPut('snapshot|' + m.id, Object.assign({ savedAt: Date.now() }, snapshot)); } catch (e) { /* a bonus */ }
  }
  async function loadSnapshot() {
    var m = me();
    if (!m || !supported) return null;
    try { return (await metaGet('snapshot|' + m.id)) || null; } catch (e) { return null; }
  }
  async function saveCatalogPart(name, rows) {
    if (!supported) return;
    try { await metaPut('catalog|' + name, { savedAt: Date.now(), rows: rows }); } catch (e) { /* a bonus */ }
  }
  async function loadCatalogPart(name) {
    if (!supported) return null;
    try { var v = await metaGet('catalog|' + name); return v ? v.rows : null; } catch (e) { return null; }
  }

  /* ---------------- public: lifecycle + info for screens ---------------- */
  async function usage() {
    var info = await storageInfo();
    var used = 0;
    state.index.forEach(function (r) { used += r.bytes || 0; });
    info.downloads = used;
    return info;
  }

  window.ThinkOffline = {
    supported: supported,
    attach: function () { return refreshIndex(); },          // called when a student is signed in
    detach: function () { state.index = new Map(); state.unsupported = new Set(); state.sid = null; emit(null); },
    refresh: refreshIndex,
    download: download,
    pause: pause,
    dismissJob: dismissJob,
    remove: remove,
    localBook: localBook,
    getPiece: getPiece,
    get: function (subjectId) { return { rec: state.index.get(subjectId) || null, job: state.jobs.get(subjectId) || null, unsupported: state.unsupported.has(subjectId) }; },
    list: function () { return Array.from(state.index.values()); },
    hasDownloads: function () { return Array.from(state.index.values()).some(function (r) { return r.status === 'complete'; }); },
    usage: usage,
    saveSnapshot: saveSnapshot,
    loadSnapshot: loadSnapshot,
    saveCatalogPart: saveCatalogPart,
    loadCatalogPart: loadCatalogPart,
    guard: guard,
    setOfflineMode: function (v) { state.offlineMode = !!v; emit(null); },
    isOfflineMode: function () { return state.offlineMode; }
  };
})();
