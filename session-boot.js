/* ==========================================================
   ThinkAhead persistent login (session-boot.js)

   WHY: the student login lives in sessionStorage, which the browser throws away when the app is closed
   or the phone restarts. Offline reading needs the student to still be signed in the next day, with no
   internet. This file keeps a COPY of the three login values in localStorage and puts them back when the
   app starts. Everything else (auth.js, profile.js, quiz.js ...) keeps reading sessionStorage exactly as before.

   RULES
   - The copy is only the same three values the site already keeps (student_user, studentId, sessionToken).
     No password is ever stored.
   - 30 days without opening the app = the copy is deleted (a real "non-use" timer, not a timer from login).
   - Logout, or the server saying the token is no longer valid, deletes the copy at once (endSession).
   - This is NOT proof of identity. Every server function still checks the token (_student_ok). The copy only
     lets the app open and read files that are already on the phone while there is no internet.
   - A second tab can refresh an existing copy but can never create one again after a logout (see sync()).

   Must be loaded BEFORE the small inline script in index.html that sets the "is-student" class.
   ========================================================== */
(function () {
  'use strict';

  if (window.ThinkSession) return;

  var KEY = 'thinkahead_session';
  var MAX_IDLE_DAYS = 30;
  var DAY_MS = 86400000;
  var TOUCH_EVERY_MS = 10 * 60 * 1000;   // "last used" is refreshed at most every 10 minutes (few writes)
  var SYNC_EVERY_MS = 60 * 1000;         // while the app is open, a rotated token is copied within a minute

  function readCopy() {
    try {
      var raw = localStorage.getItem(KEY);
      if (!raw) return null;
      var c = JSON.parse(raw);
      if (!c || c.v !== 1 || !c.id || !c.token || typeof c.student !== 'string') return null;
      return c;
    } catch (e) {
      return null;
    }
  }

  function writeCopy(c) {
    try { localStorage.setItem(KEY, JSON.stringify(c)); return true; } catch (e) { return false; }
  }

  function removeCopy() {
    try { localStorage.removeItem(KEY); } catch (e) { /* nothing to remove */ }
  }

  function liveValues() {
    try {
      var id = sessionStorage.getItem('studentId');
      var token = sessionStorage.getItem('sessionToken');
      var student = sessionStorage.getItem('student_user');
      if (id && token && student) return { id: id, token: token, student: student };
    } catch (e) { /* storage blocked */ }
    return null;
  }

  var lastTouch = 0;

  // Create the copy (called right after a real sign-in) or refresh it.
  function begin() {
    var live = liveValues();
    if (!live) return false;
    var now = Date.now();
    lastTouch = now;
    return writeCopy({ v: 1, id: live.id, token: live.token, student: live.student, lastActive: now });
  }

  // Refresh an EXISTING copy only. After a logout the copy is gone, so another open tab cannot bring it back.
  function sync(force) {
    var live = liveValues();
    var copy = readCopy();
    if (!live || !copy || copy.id !== live.id) return;
    var now = Date.now();
    var changed = copy.token !== live.token || copy.student !== live.student;
    if (!changed && !force && now - lastTouch < TOUCH_EVERY_MS) return;
    lastTouch = now;
    copy.token = live.token;
    copy.student = live.student;
    copy.lastActive = now;
    writeCopy(copy);
  }

  // App start: bring a saved login back into sessionStorage so the rest of the site sees a normal session.
  function restore() {
    var live = liveValues();
    if (live) { sync(true); return 'live'; }

    var copy = readCopy();
    if (!copy) return 'none';

    var idle = Date.now() - (Number(copy.lastActive) || 0);
    if (idle > MAX_IDLE_DAYS * DAY_MS || idle < -DAY_MS) {   // too old (or the clock is absurd): sign in again
      removeCopy();
      return 'expired';
    }

    // a Google sign-in is in progress in this tab: let it finish and replace the session itself
    try { if (sessionStorage.getItem('google_login_pending')) return 'pending'; } catch (e) { /* ignore */ }

    try {
      sessionStorage.setItem('student_user', copy.student);
      sessionStorage.setItem('studentId', copy.id);
      sessionStorage.setItem('sessionToken', copy.token);
    } catch (e) {
      return 'blocked';
    }
    sync(true);
    return 'restored';
  }

  // Sign out for good: forget the copy AND the live session (used by Logout and by "token no longer valid").
  function endSession() {
    removeCopy();
    try { sessionStorage.clear(); } catch (e) { /* ignore */ }
  }

  // Who is signed in right now (or null). Offline code uses this instead of reading storage itself.
  function current() {
    var live = liveValues();
    if (!live) return null;
    var student = null;
    try { student = JSON.parse(live.student); } catch (e) { student = null; }
    return { id: live.id, token: live.token, student: student };
  }

  var state = restore();

  document.addEventListener('visibilitychange', function () { sync(document.visibilityState === 'visible'); });
  window.addEventListener('pagehide', function () { sync(false); });
  setInterval(function () { if (document.visibilityState === 'visible') sync(false); }, SYNC_EVERY_MS);

  window.ThinkSession = {
    begin: begin,
    endSession: endSession,
    current: current,
    startState: state,           // 'live' | 'restored' | 'expired' | 'none' | 'pending' | 'blocked'
    MAX_IDLE_DAYS: MAX_IDLE_DAYS
  };
})();
