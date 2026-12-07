/* ==========================================================
   ThinkAhead offline screens (offline-ui.js)  ->  window.ThinkOfflineUI

   Draws everything the student sees about offline books. All the real work (downloading, storing, checking)
   is in offline.js; this file only reads its state and calls its functions.

     - a small row on every course card: Download / progress / Saved / Resume / Download again / Update
     - a banner when the app is offline (or could not reach the server and shows the saved library)
     - the Downloads view: what is saved on this phone, its size, free space, Open and Remove buttons

   Names of books are only ever put on the page with textContent (never innerHTML).
   ========================================================== */
(function () {
  'use strict';

  if (window.ThinkOfflineUI) return;

  var OFF = function () { return window.ThinkOffline; };
  var PIECE_MB = 6;                                  // a 10-page piece is about 6 MB (used only for the "about N MB" hint)

  var MESSAGES = {
    network: 'Could not download. Check your internet and press Resume.',
    not_enrolled: 'You are not enrolled in this course, so it cannot be downloaded.',
    bad_token: 'Your login has ended. Please log in again.',
    not_available: 'Not available offline.',
    bad_path: 'This book cannot be downloaded right now. Please tell your teacher.',
    verify: 'A piece of the book arrived damaged. Press Resume to try again.',
    storage: 'The phone could not save the book. Press Resume to try again.',
    not_signed_in: 'Please log in first.',
    unsupported_browser: 'This browser cannot save books for offline use.'
  };

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function fmtBytes(n) {
    n = Number(n) || 0;
    if (n >= 1073741824) return (n / 1073741824).toFixed(1) + ' GB';
    if (n >= 1048576) return Math.round(n / 1048576) + ' MB';
    if (n >= 1024) return Math.round(n / 1024) + ' KB';
    return n + ' B';
  }
  function approxSize(pages) {
    var mb = Math.max(1, Math.ceil((Number(pages) || 0) / 10) * PIECE_MB);
    return mb >= 1024 ? (mb / 1024).toFixed(1) + ' GB' : mb + ' MB';
  }
  var isOffline = function () { return navigator.onLine === false; };

  function errorText(job) {
    if (!job || job.state !== 'failed') return '';
    if (job.error === 'no_space') {
      var d = job.detail || {};
      return 'Not enough space on this phone' + (d.needMB ? ' (needs about ' + d.needMB + ' MB, ' + d.freeMB + ' MB free)' : '') + '. Remove a book or free some space, then press Resume.';
    }
    return MESSAGES[job.error] || 'Download stopped. Press Resume to try again.';
  }

  // What is the situation of this book on this phone?
  function stateOf(subject) {
    var g = OFF().get(subject.id);
    var rec = g.rec;
    var job = g.job;
    if (job && (job.state === 'running' || job.state === 'queued')) return { k: 'downloading', rec: rec, job: job };
    if (g.unsupported) return { k: 'unsupported', rec: rec, job: job };
    if (!rec) return { k: 'none', rec: null, job: job };
    if (rec.status !== 'complete') return { k: 'partial', rec: rec, job: job };
    if (rec.damaged) return { k: 'damaged', rec: rec, job: job };
    if (rec.target) return { k: 'update', rec: rec, job: job };
    if (!isOffline() && subject.last_updated && rec.lastUpdated && String(subject.last_updated) !== String(rec.lastUpdated)) return { k: 'update', rec: rec, job: job };
    return { k: 'complete', rec: rec, job: job };
  }

  function button(label, cls, onClick, aria) {
    var b = el('button', 'off-btn ' + (cls || ''), label);
    b.type = 'button';
    if (aria) b.setAttribute('aria-label', aria);
    b.addEventListener('click', function (e) { e.stopPropagation(); onClick(); });
    return b;
  }

  function startDownload(subject) {
    OFF().dismissJob(subject.id);
    OFF().download(subject).then(function (res) {
      if (res && res.error === 'bad_token') alert('Your login has ended. Please log in again.');
    });
  }
  function confirmRemove(subject, rec) {
    var name = (rec && rec.name) || subject.subject_name || 'this book';
    if (!confirm('Remove "' + name + '" from this phone?\n\nYou can download it again later when you have internet.')) return;
    OFF().remove(subject.id);
  }

  /* ---------------- the row on a course card ---------------- */
  function fillActions(box, subject, st, forScreen) {
    var name = subject.subject_name || 'book';
    var offline = isOffline();
    if (st.k === 'none') {
      if (offline) box.appendChild(el('span', 'off-note', 'Not downloaded. Needs internet.'));
      else {
        box.appendChild(button('Download for offline', 'off-btn-main', function () { startDownload(subject); }, 'Download ' + name + ' for offline reading'));
        box.appendChild(el('span', 'off-note', 'about ' + approxSize(subject.total_pages)));
      }
    } else if (st.k === 'downloading') {
      box.appendChild(button(st.job.state === 'queued' ? 'Waiting... Cancel' : 'Pause', '', function () { OFF().pause(subject.id); }, 'Pause download of ' + name));
    } else if (st.k === 'partial') {
      if (!offline) box.appendChild(button('Resume', 'off-btn-main', function () { startDownload(subject); }, 'Resume download of ' + name));
      else box.appendChild(el('span', 'off-note', 'Needs internet to continue.'));
      box.appendChild(button('Remove', 'off-btn-danger', function () { confirmRemove(subject, st.rec); }, 'Remove ' + name + ' from this phone'));
    } else if (st.k === 'damaged') {
      if (!offline) box.appendChild(button('Download again', 'off-btn-main', function () { startDownload(subject); }, 'Download ' + name + ' again'));
      else box.appendChild(el('span', 'off-note', 'Needs internet to download again.'));
      box.appendChild(button('Remove', 'off-btn-danger', function () { confirmRemove(subject, st.rec); }, 'Remove ' + name + ' from this phone'));
    } else if (st.k === 'update') {
      if (!offline) box.appendChild(button('Update', 'off-btn-main', function () { startDownload(subject); }, 'Download the newer version of ' + name));
      box.appendChild(button('Remove', 'off-btn-danger', function () { confirmRemove(subject, st.rec); }, 'Remove ' + name + ' from this phone'));
    } else if (st.k === 'complete') {
      box.appendChild(button('Remove', 'off-btn-danger', function () { confirmRemove(subject, st.rec); }, 'Remove ' + name + ' from this phone'));
    }
  }

  function statusLine(st, subject) {
    var rec = st.rec;
    var total = rec ? (rec._total || 0) : 0;
    if (st.k === 'downloading') return 'Downloading ' + st.job.done + ' of ' + st.job.total + ' pieces' + (st.job.bytes ? ' · ' + fmtBytes(st.job.bytes) : '');
    if (st.k === 'partial') return 'Paused: ' + (rec._have || 0) + ' of ' + total + ' pieces saved';
    if (st.k === 'damaged') return 'Some saved pages are missing from this phone';
    if (st.k === 'update') return 'Saved. A newer version is available' + (rec && rec.bytes ? ' · ' + fmtBytes(rec.bytes) : '');
    if (st.k === 'complete') return 'Saved on this phone · ' + fmtBytes(rec.bytes);
    if (st.k === 'unsupported') return 'Not available offline';
    return '';
  }

  function refreshRow(row) {
    var subject = row._subject;
    if (!subject || !OFF()) return;
    var st = stateOf(subject);
    row.textContent = '';
    row.dataset.state = st.k;

    var line = statusLine(st, subject);
    if (line) {
      var l = el('div', 'off-line');
      if (st.k === 'complete') { var ic = el('i', 'fa-solid fa-circle-check'); ic.setAttribute('aria-hidden', 'true'); l.appendChild(ic); l.appendChild(document.createTextNode(' ')); }
      l.appendChild(document.createTextNode(line));
      row.appendChild(l);
    }
    if (st.k === 'downloading' && st.job.total) {
      var bar = el('div', 'off-bar');
      bar.setAttribute('role', 'progressbar');
      bar.setAttribute('aria-valuemin', '0');
      bar.setAttribute('aria-valuemax', String(st.job.total));
      bar.setAttribute('aria-valuenow', String(st.job.done));
      var fill = el('span');
      fill.style.width = Math.round(100 * st.job.done / st.job.total) + '%';
      bar.appendChild(fill);
      row.appendChild(bar);
    }
    var msg = errorText(st.job);
    if (msg) { var m = el('div', 'off-msg', msg); m.setAttribute('role', 'status'); row.appendChild(m); }

    var actions = el('div', 'off-actions');
    fillActions(actions, subject, st, false);
    if (actions.childNodes.length) row.appendChild(actions);

    // the main button of the card: offline, only a saved book can be opened
    var card = row.closest ? row.closest('.course-card') : null;
    var primary = card && card.querySelector('.btn-card-action');
    if (primary) gatePrimary(primary, st.k === 'complete' || st.k === 'update');
  }

  function gatePrimary(primary, canOpen) {
    if (!primary.dataset.label) primary.dataset.label = primary.innerHTML;
    var block = isOffline() && !canOpen;
    primary.disabled = block;
    if (block) { primary.textContent = 'Internet required'; primary.setAttribute('aria-disabled', 'true'); }
    else { primary.innerHTML = primary.dataset.label; primary.removeAttribute('aria-disabled'); }
  }

  /* ---------------- called by auth.js for every card ---------------- */
  function decorateCard(card, subject, cardType) {
    if (!OFF() || !OFF().supported) return;
    card.dataset.subjectId = subject.id;
    var footer = card.querySelector('.card-footer-action');
    if (!footer) return;
    if (cardType === 'enrolled' || cardType === 'free') {
      var row = el('div', 'off-row');
      row.dataset.offSubject = subject.id;
      row._subject = subject;
      footer.appendChild(row);
      refreshRow(row);
    } else if (cardType === 'missing') {
      var primary = card.querySelector('.btn-card-action');
      if (primary) { primary.dataset.offGate = '1'; gatePrimary(primary, false); }
    }
  }

  /* ---------------- banner ---------------- */
  function updateBanner() {
    var main = document.getElementById('homepage-section');
    if (!main || !OFF()) return;
    var banner = document.getElementById('offline-banner');
    var student = document.documentElement.classList.contains('is-student');
    var show = student && (isOffline() || OFF().isOfflineMode());
    if (!show) { if (banner) banner.hidden = true; return; }
    if (!banner) {
      banner = el('div', 'off-banner');
      banner.id = 'offline-banner';
      banner.setAttribute('role', 'status');
      main.insertBefore(banner, main.firstChild);
    }
    banner.hidden = false;
    banner.textContent = '';
    var icon = el('i', isOffline() ? 'fa-solid fa-wifi' : 'fa-solid fa-triangle-exclamation');
    icon.setAttribute('aria-hidden', 'true');
    var text = el('span', 'off-banner-text', isOffline()
      ? "You're offline. You can open the books you downloaded."
      : 'Could not reach the server, so your saved library is shown.');
    banner.appendChild(icon);
    banner.appendChild(text);
    if (!isOffline()) {
      var retry = el('button', 'off-btn off-btn-main', 'Refresh');
      retry.type = 'button';
      retry.addEventListener('click', function () { location.reload(); });
      banner.appendChild(retry);
    }
  }

  /* ---------------- Downloads view ---------------- */
  var renderToken = 0;
  async function renderDownloads() {
    var list = document.getElementById('downloads-list');
    var summary = document.getElementById('downloads-summary');
    if (!list || !summary || !OFF()) return;
    var token = ++renderToken;
    var subjects = (typeof allSubjectsCache !== 'undefined' && Array.isArray(allSubjectsCache)) ? allSubjectsCache : [];
    var recs = OFF().list().slice().sort(function (a, b) { return String(a.name || '').localeCompare(String(b.name || ''), undefined, { numeric: true }); });

    list.textContent = '';
    if (!OFF().supported) {
      list.appendChild(el('div', 'off-empty', 'This browser cannot save books for offline use. Try Chrome on Android, or install the app.'));
    } else if (!recs.length) {
      var empty = el('div', 'off-empty');
      empty.appendChild(el('strong', '', 'No books saved on this phone yet'));
      empty.appendChild(el('p', '', isOffline()
        ? 'Connect to the internet (wifi is best), open My Courses or Free Books and press "Download for offline".'
        : 'Open My Courses or Free Books and press "Download for offline" on a book. Use wifi, books are large.'));
      list.appendChild(empty);
    } else {
      recs.forEach(function (rec) {
        var subject = subjects.filter(function (s) { return s.id === rec.subjectId; })[0]
          || { id: rec.subjectId, subject_name: rec.name, total_pages: rec.totalPages, last_updated: rec.lastUpdated };
        var st = stateOf(subject);
        var item = el('article', 'off-item');
        item.dataset.state = st.k;
        var head = el('div', 'off-item-head');
        head.appendChild(el('h3', 'off-item-name', rec.name || subject.subject_name || 'Book'));
        var meta = [];
        if (rec.totalPages) meta.push(rec.totalPages + ' pages');
        if (rec.bytes) meta.push(fmtBytes(rec.bytes));
        if (rec.downloadedAt) meta.push('saved ' + new Date(rec.downloadedAt).toLocaleDateString());
        if (meta.length) head.appendChild(el('span', 'off-item-meta', meta.join(' · ')));
        item.appendChild(head);

        var line = statusLine(st, subject);
        if (line) item.appendChild(el('div', 'off-line', line));
        if (st.k === 'downloading' && st.job.total) {
          var bar = el('div', 'off-bar');
          bar.setAttribute('role', 'progressbar');
          bar.setAttribute('aria-valuemin', '0');
          bar.setAttribute('aria-valuemax', String(st.job.total));
          bar.setAttribute('aria-valuenow', String(st.job.done));
          var fill = el('span');
          fill.style.width = Math.round(100 * st.job.done / st.job.total) + '%';
          bar.appendChild(fill);
          item.appendChild(bar);
        }
        var msg = errorText(st.job);
        if (msg) { var m = el('div', 'off-msg', msg); m.setAttribute('role', 'status'); item.appendChild(m); }

        var actions = el('div', 'off-actions');
        var canOpen = (st.k === 'complete' || st.k === 'update') && subjects.some(function (s) { return s.id === rec.subjectId; });
        if (canOpen) {
          actions.appendChild(button('Open', 'off-btn-main', function () {
            if (typeof openCourseViewer === 'function') openCourseViewer(currentStudentUser, rec.subjectId);
          }, 'Open ' + (rec.name || 'book')));
        }
        fillActions(actions, subject, st, true);
        if (actions.childNodes.length) item.appendChild(actions);
        list.appendChild(item);
      });
    }

    // storage summary
    summary.textContent = '';
    var info = await OFF().usage();
    if (token !== renderToken) return;       // a newer draw replaced this one
    var done = recs.filter(function (r) { return r.status === 'complete'; });
    var line1 = el('div', 'off-sum-line');
    line1.appendChild(el('strong', '', fmtBytes(info.downloads)));
    line1.appendChild(document.createTextNode(' used by ' + done.length + (done.length === 1 ? ' downloaded book' : ' downloaded books')));
    summary.appendChild(line1);
    if (info.known) summary.appendChild(el('div', 'off-sum-line', fmtBytes(info.free) + ' free for this app on this phone'));
    summary.appendChild(el('div', 'off-sum-line off-sum-small', info.persisted === true
      ? 'Your phone will not clear these books on its own.'
      : (info.persisted === false ? 'If the phone runs very low on space it may clear saved books. You can download them again.' : '')));
    summary.appendChild(el('div', 'off-sum-line off-sum-small', 'Downloaded books can only be read inside this app.'));
  }

  /* ---------------- keeping everything in step ---------------- */
  var pending = 0;
  function refreshAll(detail) {
    if (pending) return;
    pending = requestAnimationFrame(function () {
      pending = 0;
      document.querySelectorAll('.off-row').forEach(refreshRow);   // always all rows: cheap, and no change is ever skipped
      document.querySelectorAll('.btn-card-action[data-off-gate]').forEach(function (p) { gatePrimary(p, false); });
      updateBanner();
      renderDownloads();
    });
  }

  var wired = false;
  function attach() {
    if (wired) { refreshAll(); return; }
    wired = true;
    window.addEventListener('thinkoffline:change', function (e) { refreshAll(e && e.detail); });
    window.addEventListener('online', function () { refreshAll(); });
    window.addEventListener('offline', function () { refreshAll(); });
    refreshAll();
  }

  window.ThinkOfflineUI = { attach: attach, decorateCard: decorateCard, refresh: refreshAll };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', attach); else attach();
})();
