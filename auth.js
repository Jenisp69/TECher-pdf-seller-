// State variables
let currentStudentUser = null;
let allSubjectsCache = [];
let userEnrollmentsSet = new Set();
let activePaymentSubject = null;
let globalSessionGuardInterval = null;
let openingBook = false;

// The course list shows these columns to everyone. Where a book's file is stored is NOT public:
// it is only given (by get_book_path) to students allowed to read that book.
const SUBJECT_COLUMNS = 'id, subject_name, total_pages, class_level, stream_id, semester, price_npr, is_free, last_updated';

/* ==========================================
   GLOBAL SESSION GUARD
   ========================================== */
function startGlobalSessionGuard() {
  if (globalSessionGuardInterval) clearInterval(globalSessionGuardInterval);

  globalSessionGuardInterval = setInterval(async () => {
    const studentId = sessionStorage.getItem('studentId');
    const sessionToken = sessionStorage.getItem('sessionToken');

    if (!studentId || !sessionToken || typeof supabaseClient === 'undefined') return;

    try {
      const { data, error } = await supabaseClient.rpc('student_session_ok', {
        p_id: studentId,
        p_token: sessionToken
      });

      // A bad connection must not log the student out; only a clear "no" from the server does
      if (!error && data === false) {
        clearInterval(globalSessionGuardInterval);
        alert('Your account was logged in from another device or location.');
        if (window.ThinkSession) ThinkSession.endSession(); else sessionStorage.clear();
        window.location.reload();
      }
    } catch (e) {
      console.warn('Session check warning:', e);
    }
  }, 15000);
}

// Password Toggle Helper
function togglePasswordVisibility(inputId, iconElement) {
  const input = document.getElementById(inputId);
  if (!input) return;
  const showPassword = input.type === 'password';
  input.type = showPassword ? 'text' : 'password';

  const icon = iconElement.querySelector('i') || iconElement;
  icon.classList.toggle('fa-eye', !showPassword);
  icon.classList.toggle('fa-eye-slash', showPassword);
  iconElement.setAttribute('aria-label', showPassword ? 'Hide password' : 'Show password');
  updateAuthBuddy();
}

function updateAuthBuddy() {
  const modal = document.getElementById('auth-modal');
  const loginIsActive = !document.getElementById('login-form')?.classList.contains('hidden');
  const activeForm = loginIsActive
    ? document.getElementById('login-form')
    : document.getElementById('phone-otp-form');
  const passwordIsVisible = [...(activeForm?.querySelectorAll('.auth-password') || [])]
    .some(input => input.type !== 'password');

  modal?.classList.toggle('auth-password-visible', passwordIsVisible);
}

let authReturnFocus = null;

function openAuthModal(defaultTab = 'login') {
  const modal = document.getElementById('auth-modal');
  if (!modal) return;
  if (modal.classList.contains('hidden')) authReturnFocus = document.activeElement;
  switchAuthTab(defaultTab);
  modal.classList.remove('hidden');
  modal.setAttribute('aria-hidden', 'false');
  document.body.classList.add('auth-modal-open');
  requestAnimationFrame(() => {
    const dialog = modal.querySelector('.auth-card');
    const firstField = defaultTab === 'signup' ? document.getElementById('signup-name') : document.getElementById('username-input');
    // Touch screens: do not pop the keyboard open straight away, so the whole sheet is visible first
    const touchOnly = window.matchMedia('(pointer: coarse)').matches;
    (touchOnly ? dialog : (firstField || dialog))?.focus();
  });
}

function closeAuthModal() {
  const modal = document.getElementById('auth-modal');
  if (!modal) return;
  modal.classList.add('hidden');
  modal.setAttribute('aria-hidden', 'true');
  document.body.classList.remove('auth-modal-open');
  if (authReturnFocus && authReturnFocus.isConnected && typeof authReturnFocus.focus === 'function') {
    authReturnFocus.focus();
  }
  authReturnFocus = null;
}

function switchAuthTab(tab) {
  const loginForm = document.getElementById('login-form');
  const signupContainer = document.getElementById('signup-form-container');
  const tabLogin = document.getElementById('tab-login');
  const tabSignup = document.getElementById('tab-signup');
  const errorDiv = document.getElementById('login-error');
  const successDiv = document.getElementById('login-success');

  if (errorDiv) errorDiv.classList.add('hidden');
  if (successDiv) successDiv.classList.add('hidden');

  if (tab === 'login') {
    loginForm?.classList.remove('hidden');
    signupContainer?.classList.add('hidden');
    tabLogin?.classList.add('active');
    tabSignup?.classList.remove('active');
    tabLogin?.setAttribute('aria-selected', 'true');
    tabSignup?.setAttribute('aria-selected', 'false');
    tabLogin?.setAttribute('tabindex', '0');
    tabSignup?.setAttribute('tabindex', '-1');
    signupContainer?.setAttribute('aria-hidden', 'true');
    loginForm?.setAttribute('aria-hidden', 'false');
    document.getElementById('auth-kicker').textContent = 'THINKAHEAD STUDENT LIBRARY';
    document.getElementById('auth-title').textContent = 'Sign in';
    document.getElementById('auth-heading-copy').textContent = 'Open your study space and pick up where you left off.';
  } else {
    loginForm?.classList.add('hidden');
    signupContainer?.classList.remove('hidden');
    tabLogin?.classList.remove('active');
    tabSignup?.classList.add('active');
    tabLogin?.setAttribute('aria-selected', 'false');
    tabSignup?.setAttribute('aria-selected', 'true');
    tabLogin?.setAttribute('tabindex', '-1');
    tabSignup?.setAttribute('tabindex', '0');
    signupContainer?.setAttribute('aria-hidden', 'false');
    loginForm?.setAttribute('aria-hidden', 'true');
    document.getElementById('auth-kicker').textContent = 'THINKAHEAD STUDENT LIBRARY';
    document.getElementById('auth-title').textContent = 'Create account';
    document.getElementById('auth-heading-copy').textContent = 'Set up your space for learning and notes.';
  }
  updateAuthBuddy();
}

function setAuthButtonBusy(button, busy, busyLabel) {
  if (!button) return;
  const label = button.querySelector('[data-auth-label]');
  if (label) {
    if (!label.dataset.idleLabel) label.dataset.idleLabel = label.textContent;
    label.textContent = busy ? busyLabel : label.dataset.idleLabel;
  }
  button.disabled = busy;
  button.setAttribute('aria-busy', busy ? 'true' : 'false');
}

// Keep modal keyboard use contained and let Escape/backdrop close it.
document.addEventListener('keydown', (event) => {
  const modal = document.getElementById('auth-modal');
  if (!modal || modal.classList.contains('hidden')) return;

  if (event.key === 'Escape') {
    event.preventDefault();
    closeAuthModal();
    return;
  }

  if (event.key === 'Tab') {
    const focusable = [...modal.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])')]
      .filter(element => element.getClientRects().length > 0);
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }
});

document.getElementById('auth-modal')?.addEventListener('click', (event) => {
  if (event.target === event.currentTarget) closeAuthModal();
});

document.querySelector('.auth-tabs')?.addEventListener('keydown', (event) => {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const target = event.key === 'Home' || event.key === 'ArrowLeft' ? 'login' : 'signup';
  switchAuthTab(target);
  document.getElementById(target === 'login' ? 'tab-login' : 'tab-signup')?.focus();
});

/* ==========================================
   GOOGLE SIGN-IN
   Google -> Supabase checks it -> the database says which student this is
   (student_google_login) -> the same student session the password login gives.
   The temporary Supabase sign-in is then dropped so the rest of the site works as before.
   ========================================== */
async function signInWithGoogle() {
  const errorDiv = document.getElementById('login-error');
  const button = document.getElementById('google-btn');
  if (errorDiv) errorDiv.classList.add('hidden');
  if (button) {
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    button.querySelector('span').textContent = 'Connecting to Google…';
  }
  try {
    sessionStorage.setItem('google_login_pending', '1');
    const { error } = await supabaseClient.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: window.location.origin + window.location.pathname,
        queryParams: { prompt: 'select_account' }
      }
    });
    if (error) throw error;
  } catch (e) {
    sessionStorage.removeItem('google_login_pending');
    if (button) {
      button.disabled = false;
      button.removeAttribute('aria-busy');
      button.querySelector('span').textContent = 'Continue with Google';
    }
    if (errorDiv) {
      errorDiv.textContent = 'Could not start Google sign-in. Please try again.';
      errorDiv.classList.remove('hidden');
    }
  }
}

// Runs when the page loads after coming back from Google. Returns true if a student was signed in.
async function finishGoogleLogin() {
  if (!sessionStorage.getItem('google_login_pending')) return false;
  sessionStorage.removeItem('google_login_pending');

  try {
    const { data: sessionData } = await supabaseClient.auth.getSession();
    if (!sessionData || !sessionData.session) return false;

    const { data, error } = await supabaseClient.rpc('student_google_login');
    await supabaseClient.auth.signOut({ scope: 'local' }); // the temporary sign-in is no longer needed

    if (error || !data || data.ok !== true) {
      openAuthModal('login');
      const errorDiv = document.getElementById('login-error');
      if (errorDiv) {
        errorDiv.textContent = 'Google sign-in did not finish. Please try again.';
        errorDiv.classList.remove('hidden');
      }
      return false;
    }

    startStudentSession(data.student, data.token);
    return true;
  } catch (e) {
    console.warn('Google sign-in error:', e);
    return false;
  }
}

// Remember the logged-in student in this tab and show the dashboard.
// Only harmless details are kept in the browser (never the password).
function startStudentSession(student, token) {
  const safeStudent = {
    id: student.id,
    username: student.username,
    full_name: student.full_name,
    phone_number: student.phone_number,
    active_session_token: token
  };

  sessionStorage.setItem('student_user', JSON.stringify(safeStudent));
  sessionStorage.setItem('studentId', safeStudent.id);
  sessionStorage.setItem('sessionToken', token);
  if (window.ThinkSession) ThinkSession.begin();   // keep the login after the app is closed (session-boot.js)

  currentStudentUser = safeStudent;
  closeAuthModal();
  updateUIForUser(safeStudent);
  startGlobalSessionGuard();
}

// Teacher login from the normal sign-in box (teachers use an email address, students never do)
async function handleTeacherLogin(email, password, errorDiv) {
  const show = (message) => {
    errorDiv.textContent = message;
    errorDiv.classList.remove('hidden');
  };

  try {
    const { error } = await supabaseClient.auth.signInWithPassword({ email, password });
    if (error) {
      show(/invalid login credentials/i.test(error.message || '')
        ? 'Invalid email or password.'
        : 'Sign-in problem: ' + (error.message || 'unknown error'));
      return;
    }

    const { data: isAdmin } = await supabaseClient.rpc('is_admin');
    if (isAdmin !== true) {
      await supabaseClient.auth.signOut();
      show('This account is not allowed to manage the site.');
      return;
    }

    // The dashboard page sees the teacher is already signed in and opens straight away
    window.location.href = 'admin.html';
  } catch (e) {
    show('Could not reach the server. Please check your internet and try again.');
  }
}

// Login Handler
async function handleLogin(event) {
  event.preventDefault();
  const submitButton = event.currentTarget.querySelector('[type="submit"]');
  const errorDiv = document.getElementById('login-error');
  setAuthButtonBusy(submitButton, true, 'Signing in…');

  try {
  const identifier = document.getElementById('username-input').value.trim();
  const password = document.getElementById('password-input').value.trim();

  errorDiv.classList.add('hidden');

  // Teacher shortcut: an email address in this box means "teacher login".
  // The teacher signs in right here and is taken straight to the dashboard.
  if (identifier.includes('@')) {
    await handleTeacherLogin(identifier, document.getElementById('password-input').value, errorDiv);
    return;
  }

  // The server checks the password and starts the session (the database is never read directly)
  const { data, error } = await supabaseClient.rpc('student_login', {
    p_identifier: identifier,
    p_password: password
  });

  if (error || !data) {
    errorDiv.textContent = 'Could not reach the server. Please check your internet and try again.';
    errorDiv.classList.remove('hidden');
    return;
  }

  if (data.ok !== true) {
    errorDiv.textContent = data.error === 'locked'
      ? 'Too many wrong attempts. Please wait 15 minutes and try again.'
      : 'Invalid username/phone or password. Please check your credentials.';
    errorDiv.classList.remove('hidden');
    return;
  }

  startStudentSession(data.student, data.token);
  } catch (error) {
    console.error('Sign-in failed:', error);
    errorDiv.textContent = 'Could not reach the server. Please check your internet and try again.';
    errorDiv.classList.remove('hidden');
  } finally {
    setAuthButtonBusy(submitButton, false);
  }
}

/* ==========================================
   UI DASHBOARD & COURSE RENDERING
   ========================================== */

// Master Load Data & Render Dashboard
//
// Order, so a signed-in student never sees a guest page or a blank page while the network is slow:
//   1. the student's identity is drawn at once (nothing to wait for)
//   2. the library saved on this phone (offline.js snapshot) is drawn next, if there is one
//   3. the server is asked in the background; the screen is redrawn only if something really changed
// With no saved library yet, a "Loading..." message is shown while the server answers.
let uiRunId = 0;               // a newer call makes older, slower ones stop
let catalogSyncing = false;
let lastPaintSignature = '';

// Everything that tells the person WHO is signed in. Synchronous on purpose: no await in here.
function applyIdentityUI(student) {
  document.documentElement.classList.toggle('is-student', !!student);

  const loginBtn = document.getElementById('nav-login-btn');
  const userProfile = document.getElementById('nav-user-profile');
  const userNameEl = document.getElementById('nav-user-name');
  const heroBadge = document.getElementById('hero-badge');
  const heroTitle = document.getElementById('hero-title');
  const heroSubtitle = document.getElementById('hero-subtitle');
  const heroCtaBtn = document.getElementById('hero-cta-btn');
  const enrolledSec = document.getElementById('enrolled-section');
  const missingSec = document.getElementById('missing-section');

  missingSec?.classList.remove('hidden');

  if (student) {
    loginBtn?.classList.add('hidden');
    userProfile?.classList.remove('hidden');
    if (userNameEl) userNameEl.textContent = student.full_name;
    // wired here (not after the network) so the profile button works straight away
    if (window.StudentProfile) window.StudentProfile.attach(student);
    if (window.QuizModule) window.QuizModule.attach(student);

    if (heroBadge) heroBadge.innerHTML = '<i class="fa-solid fa-graduation-cap"></i> Student Dashboard';
    if (heroTitle) heroTitle.textContent = `Welcome back, ${student.full_name}!`;
    // the dashboard shows the courses straight away, so no intro sentence and no "jump to" button for students
    if (heroSubtitle) heroSubtitle.textContent = '';
    if (heroCtaBtn) heroCtaBtn.onclick = null;

    enrolledSec?.classList.remove('hidden');
  } else {
    loginBtn?.classList.remove('hidden');
    userProfile?.classList.add('hidden');

    if (heroBadge) heroBadge.innerHTML = '<i class="fa-solid fa-book"></i> Public Portal';
    if (heroTitle) heroTitle.textContent = 'Master Your Engineering & Academic Studies';
    if (heroSubtitle) heroSubtitle.textContent = 'Access live notes, curated course files, dynamic updates, and high-yield academic resources curated by top faculty.';
    if (heroCtaBtn) {
      heroCtaBtn.innerHTML = '<i class="fa-solid fa-book-open"></i> Browse Free Books';
      heroCtaBtn.onclick = () => scrollToSection('free-books-section');
    }

    enrolledSec?.classList.add('hidden');
    userEnrollmentsSet.clear();
    if (window.StudentProfile) window.StudentProfile.detach();
    if (window.QuizModule) window.QuizModule.detach();
  }
}

// A visible "Loading..." instead of an empty page (only used when there is nothing saved to show yet)
function showCatalogLoading(student) {
  ['enrolled-courses-list', 'free-books-list', 'missing-courses-list'].forEach((id) => {
    const grid = document.getElementById(id);
    if (!grid) return;
    grid.innerHTML = '';
    const box = buildEmptyState('fa-spinner fa-spin', student ? 'Loading your library…' : 'Loading courses…',
      'This can take a few seconds on a slow connection.', []);
    box.setAttribute('role', 'status');
    grid.appendChild(box);
  });
}

function catalogSignature() {
  return JSON.stringify(allSubjectsCache) + '|' + [...userEnrollmentsSet].sort().join(',');
}

// One round of questions to the server. For a student each answer is given up on after 8 s,
// because a phone that is "connected but has no data" can otherwise hang for minutes.
async function fetchCatalogFromServer(student) {
  const off = window.ThinkOffline;
  const wait = (p) => (student && off) ? off.guard(p, 8000, { data: null, error: { message: 'timeout' } }) : p;
  const jobs = [
    wait(supabaseClient.from('subjects').select(SUBJECT_COLUMNS)),
    window.CatalogFilter ? wait(window.CatalogFilter.init()) : Promise.resolve(null)
  ];
  if (student) {
    jobs.push(wait(supabaseClient.rpc('get_my_course_ids', {
      p_id: student.id,
      p_token: sessionStorage.getItem('sessionToken') || ''
    })));
  }
  const results = await Promise.all(jobs);
  return { subjectsRes: results[0], enrollmentsRes: student ? results[2] : null };
}

// Ask the server and update allSubjectsCache / userEnrollmentsSet. Does NOT redraw (the caller decides).
// Returns true when the server answered. If it did not and a saved library is on screen, the
// "could not reach the server" banner is switched on.
async function syncFromServer(student, runId, hasLocal) {
  const net = await fetchCatalogFromServer(student);
  if (runId !== uiRunId) return false;

  const subjectsOk = !net.subjectsRes?.error && Array.isArray(net.subjectsRes?.data);
  if (!subjectsOk) {
    if (hasLocal && window.ThinkOffline) window.ThinkOffline.setOfflineMode(true);
    return false;
  }

  allSubjectsCache = net.subjectsRes.data;
  const ids = net.enrollmentsRes?.data?.ids;
  const idsOk = Array.isArray(ids);
  if (student && idsOk) userEnrollmentsSet = new Set(ids);

  if (window.ThinkOffline) {
    window.ThinkOffline.setOfflineMode(false);
    // remember what the server just told us, for the next time there is no internet
    if (student && idsOk) window.ThinkOffline.saveSnapshot({ subjects: allSubjectsCache, enrolledIds: [...userEnrollmentsSet] });
  }
  return true;
}

async function updateUIForUser(student) {
  const runId = ++uiRunId;
  currentStudentUser = student;

  // 1. identity first
  applyIdentityUI(student);

  const off = window.ThinkOffline;
  let attachPromise = null;
  let snapshot = null;

  if (student && off) {
    attachPromise = off.attach();                       // start reading the downloaded-books list now, in parallel
    const snap = await off.guard(off.loadSnapshot(), 1500, null);
    if (snap && Array.isArray(snap.subjects)) snapshot = snap;
    if (runId !== uiRunId) return;
  } else if (off) {
    off.detach();
  }

  const offlineNow = navigator.onLine === false;        // the phone itself says there is no connection: do not even try the server

  const paint = (isFirst) => {
    applyCatalogFilters();
    lastPaintSignature = catalogSignature();
    if (window.ThinkNav) {
      window.ThinkNav.setCounts(computeNavCounts());    // tell the navigation what the student has (badges)
      if (isFirst) window.ThinkNav.ready(student || null);
    }
  };

  const loadLocalFilter = async () => {
    if (off && window.CatalogFilter && window.CatalogFilter.initLocal) await off.guard(window.CatalogFilter.initLocal(), 1500);
  };

  if (snapshot) {
    // 2. the saved library, instantly
    allSubjectsCache = snapshot.subjects;
    userEnrollmentsSet = new Set(snapshot.enrolledIds || []);
    off.setOfflineMode(offlineNow);
    await loadLocalFilter();
    await off.guard(attachPromise, 3000);
    if (runId !== uiRunId) return;
    paint(true);
    if (offlineNow) return;                             // the 'online' listener below refreshes it when the connection returns

    // 3. the server, in the background
    const ok = await syncFromServer(student, runId, true);
    if (runId !== uiRunId) return;
    if (ok && catalogSignature() !== lastPaintSignature) paint(false);
    return;
  }

  // nothing saved yet: say so instead of showing an empty page
  showCatalogLoading(student);

  if (offlineNow) {
    allSubjectsCache = [];
    userEnrollmentsSet = new Set();
    await loadLocalFilter();
    if (off && student) await off.guard(attachPromise, 3000);
    if (runId !== uiRunId) return;
    paint(true);
    return;
  }

  const ok = await syncFromServer(student, runId, false);
  if (runId !== uiRunId) return;
  if (!ok) {
    allSubjectsCache = [];
    if (student) userEnrollmentsSet = new Set();
  }
  if (off && student) await off.guard(attachPromise, 3000);
  if (runId !== uiRunId) return;
  paint(true);
}

// The connection came back after the app was opened offline: refresh the library quietly (no jump, no view change)
window.addEventListener('online', async () => {
  const student = currentStudentUser;
  if (!student || catalogSyncing) return;
  catalogSyncing = true;
  try {
    const runId = uiRunId;
    const ok = await syncFromServer(student, runId, true);
    if (ok && runId === uiRunId && catalogSignature() !== lastPaintSignature) {
      applyCatalogFilters();
      lastPaintSignature = catalogSignature();
      if (window.ThinkNav) window.ThinkNav.setCounts(computeNavCounts());
    }
  } finally {
    catalogSyncing = false;
  }
});

// How many resources each section holds (unfiltered), used for the badges and the empty-state wording
function computeNavCounts() {
  const counts = { courses: 0, free: 0, premium: 0, freeInCourses: 0 };
  allSubjectsCache.filter(s => Number(s.total_pages || 0) > 0).forEach(s => {
    const isFree = s.is_free === true || Number(s.price_npr) === 0;
    const isEnrolled = !!currentStudentUser && userEnrollmentsSet.has(s.id);
    if (isEnrolled) { counts.courses++; if (isFree) counts.freeInCourses++; }
    else if (isFree) counts.free++;
    else counts.premium++;
  });
  return counts;
}

window.applyCatalogFilters = function() {
  let filtered = allSubjectsCache;
  if (window.CatalogFilter) {
    filtered = window.CatalogFilter.filterSubjects(allSubjectsCache);
  }
  renderCategorizedSections(filtered);
};

function escapeHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, ch => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
  ));
}

// A friendly box for an empty list, with the next useful action
function buildEmptyState(icon, title, text, actions) {
  const box = document.createElement('div');
  box.className = 'empty-state';
  box.innerHTML = `<i class="fa-solid ${icon} es-icon" aria-hidden="true"></i><h3></h3><p></p>`;
  box.querySelector('h3').textContent = title;
  box.querySelector('p').textContent = text;
  if (actions && actions.length) {
    const row = document.createElement('div');
    row.className = 'es-actions';
    actions.forEach(act => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn-pill' + (act.ghost ? ' ghost' : '');
      b.textContent = act.label;
      if (act.nav) b.dataset.nav = act.nav;
      if (act.action) b.dataset.action = act.action;
      row.appendChild(b);
    });
    box.appendChild(row);
  }
  return box;
}

// Where each section lives, so a hint can jump to it (handled by nav.js through data-nav / data-scroll)
const SECTION_LINKS = {
  courses: { label: 'My Courses', title: 'My Courses', scroll: 'enrolled-section' },
  free:    { label: 'Free',       title: 'Free Books', scroll: 'free-books-section' },
  premium: { label: 'Premium',    title: 'Premium Courses', scroll: 'missing-section' }
};

// Other sections that hold at least one book matching the active filters.
// `counts` comes from renderCategorizedSections, i.e. from the same filtered list that draws the cards.
function otherSectionMatches(currentKey, counts) {
  return Object.keys(SECTION_LINKS).filter(k => k !== currentKey && counts[k] > 0);
}

// A small, quiet row: "4 books in Free · [View]".  more=true -> "4 more books in Free · [View]".
// The section name is coloured like its section (Free green, Premium amber, My Courses blue).
function buildCrossSectionHint(currentKey, counts, more) {
  const keys = otherSectionMatches(currentKey, counts);
  if (!keys.length) return null;

  const box = document.createElement('div');
  box.className = 'xs-hint' + (more ? ' xs-hint-more' : '');
  box.setAttribute('role', 'note');

  const list = document.createElement('ul');
  list.className = 'xs-hint-list';
  keys.forEach(k => {
    const n = counts[k];
    const info = SECTION_LINKS[k];
    const phrase = `${n}${more ? ' more' : ''} ${n === 1 ? 'book' : 'books'} in`;
    const li = document.createElement('li');
    li.appendChild(document.createTextNode(phrase + ' '));
    const name = document.createElement('span');
    name.className = 'xs-sec xs-sec-' + k;
    name.textContent = info.label;
    li.appendChild(name);
    li.appendChild(document.createTextNode(' \u00b7 '));
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'xs-link';
    btn.textContent = 'View';
    btn.dataset.nav = k;               // nav.js switches the view; filters live in filter.js and are untouched
    btn.dataset.scroll = info.scroll;  // ...and scrolls to that section
    btn.setAttribute('aria-label', `View ${phrase} ${info.label}`);
    li.appendChild(btn);
    list.appendChild(li);
  });
  box.appendChild(list);
  return box;
}

// Put cards (or the empty state) into one grid, plus the cross-section hint when it applies
function fillGrid(grid, frag, count, key, counts, filtering, makeEmpty) {
  if (!grid) return;
  const elsewhere = filtering && otherSectionMatches(key, counts).length > 0;
  if (count === 0) {
    const box = makeEmpty();
    if (elsewhere) {
      const hint = buildCrossSectionHint(key, counts, false);
      const body = box.querySelector('p');
      // "No ... match these filters": the hint replaces "Try a different selection..." (it says something more useful)
      if (body && box.querySelector('.fa-filter')) body.replaceWith(hint);
      else box.insertBefore(hint, box.querySelector('.es-actions'));
    }
    grid.appendChild(box);
    return;
  }
  grid.appendChild(frag);
  if (elsewhere) grid.appendChild(buildCrossSectionHint(key, counts, true));
}

// Render Categorized Sections using DocumentFragments for high performance.
// A resource appears in exactly ONE section: enrolled > free > premium.
function renderCategorizedSections(subjectsList) {
  const enrolledGrid = document.getElementById('enrolled-courses-list');
  const freeBooksGrid = document.getElementById('free-books-list');
  const missingGrid = document.getElementById('missing-courses-list');

  if (enrolledGrid) enrolledGrid.innerHTML = '';
  if (freeBooksGrid) freeBooksGrid.innerHTML = '';
  if (missingGrid) missingGrid.innerHTML = '';

  const fragEnrolled = document.createDocumentFragment();
  const fragFree = document.createDocumentFragment();
  const fragMissing = document.createDocumentFragment();

  let enrolledCount = 0;
  let freeCount = 0;
  let missingCount = 0;

  const validSubjects = subjectsList.filter(subject => Number(subject.total_pages || 0) > 0);
  const sortedSubjects = [...validSubjects].sort((a, b) => (b.total_pages || 0) - (a.total_pages || 0));

  sortedSubjects.forEach(subject => {
    const isFree = subject.is_free === true || Number(subject.price_npr) === 0;
    const isEnrolled = userEnrollmentsSet.has(subject.id);

    if (currentStudentUser) {
      if (isEnrolled) {
        renderCard(subject, fragEnrolled, 'enrolled');
        enrolledCount++;
      } else if (isFree) {
        renderCard(subject, fragFree, 'free');
        freeCount++;
      } else {
        renderCard(subject, fragMissing, 'missing');
        missingCount++;
      }
    } else {
      if (isFree) {
        renderCard(subject, fragFree, 'guest_free');
        freeCount++;
      } else {
        renderCard(subject, fragMissing, 'guest_premium');
        missingCount++;
      }
    }
  });

  const totals = computeNavCounts();
  const filtering = !!(window.CatalogFilter && window.CatalogFilter.hasActive());
  const clearAction = { label: 'Clear filters', action: 'clear-filters' };

  // Counts of the books that survived the filters, per section. Each book is in exactly one section.
  const counts = { courses: enrolledCount, free: freeCount, premium: missingCount };

  if (enrolledGrid) {
    if (!currentStudentUser) {
      enrolledGrid.appendChild(fragEnrolled);   // guests have no enrolled section
    } else {
      fillGrid(enrolledGrid, fragEnrolled, enrolledCount, 'courses', counts, filtering, () =>
        filtering && totals.courses > 0
          ? buildEmptyState('fa-filter', 'No courses match these filters', 'Try a different selection, or clear the filters to see all your courses.', [clearAction])
          : buildEmptyState('fa-book-open', 'No courses unlocked yet', 'Courses your teacher unlocks for you will appear here. Free books are open to everyone in the meantime.',
              [{ label: 'Browse free books', nav: 'free' }, { label: 'See premium courses', nav: 'premium', ghost: true }]));
    }
  }

  fillGrid(freeBooksGrid, fragFree, freeCount, 'free', counts, filtering, () => {
    if (filtering && totals.free > 0) {
      return buildEmptyState('fa-filter', 'No free books match these filters', 'Try a different selection, or clear the filters.', [clearAction]);
    }
    if (currentStudentUser && totals.freeInCourses > 0) {
      return buildEmptyState('fa-circle-check', 'Your free books are already in My Courses', 'Every free book is already in your courses. New free material will show up here.', [{ label: 'Go to My Courses', nav: 'courses' }]);
    }
    return buildEmptyState('fa-gift', 'No free books yet', 'New free material is added regularly. Please check back soon.', []);
  });

  fillGrid(missingGrid, fragMissing, missingCount, 'premium', counts, filtering, () => {
    if (filtering && totals.premium > 0) {
      return buildEmptyState('fa-filter', 'No premium courses match these filters', 'Try a different selection, or clear the filters.', [clearAction]);
    }
    return buildEmptyState('fa-crown',
      currentStudentUser ? 'Nothing left to unlock' : 'No premium courses yet',
      currentStudentUser ? 'You already have every premium course that is currently available.' : 'Premium courses will appear here when they are published.', []);
  });
}

// Render Course Card Element (buttons use listeners instead of inline JavaScript; names are escaped)
function renderCard(subject, container, cardType) {
  const card = document.createElement('article');
  card.className = 'course-card';

  const tagSem = subject.semester ? ` • ${escapeHtml(subject.semester)} Sem` : '';
  const priceNpr = Number(subject.price_npr || 0);

  let badgeHTML = '';
  let buttonHTML = '';
  let onActivate = null;

  if (cardType === 'enrolled') {
    badgeHTML = '<span class="badge enrolled">Enrolled</span>';
    buttonHTML = '<button type="button" class="btn-card-action"><i class="fa-solid fa-book-open" aria-hidden="true"></i> Read Notes</button>';
    onActivate = () => openCourseViewer(currentStudentUser, subject.id);
  } else if (cardType === 'free') {
    badgeHTML = '<span class="badge free">Free Book</span>';
    buttonHTML = '<button type="button" class="btn-card-action free"><i class="fa-solid fa-eye" aria-hidden="true"></i> View Material</button>';
    onActivate = () => openCourseViewer(currentStudentUser, subject.id);
  } else if (cardType === 'guest_free') {
    badgeHTML = '<span class="badge free">Free Book</span>';
    buttonHTML = '<button type="button" class="btn-card-action free"><i class="fa-solid fa-right-to-bracket" aria-hidden="true"></i> Read sample</button>';
    if (Number(subject.total_pages) <= 10) {
      buttonHTML = buttonHTML.replace('Read sample', 'Read now');   // the whole book fits in the sample
    } else {
      buttonHTML += '<p style="margin:8px 0 0;text-align:center;font-size:0.8rem;color:var(--text-muted)">Full book free after login</p>';
    }
    onActivate = () => openGuestPreview(subject.id);
  } else if (cardType === 'missing') {
    badgeHTML = `<span class="badge price">NPR ${priceNpr}</span>`;
    buttonHTML = '<button type="button" class="btn-card-action pay"><i class="fa-solid fa-qrcode" aria-hidden="true"></i> Buy / Enroll</button>';
    onActivate = () => openPaymentModal(subject.id);
  } else if (cardType === 'guest_premium') {
    badgeHTML = `<span class="badge price">NPR ${priceNpr}</span>`;
    buttonHTML = '<button type="button" class="btn-card-action pay"><i class="fa-solid fa-lock" aria-hidden="true"></i> Login to Unlock</button>';
    onActivate = () => openAuthModal('login');
  }

  card.innerHTML = `
    <div>
      <div class="course-header-row">
        <h3 class="course-title">${escapeHtml(subject.subject_name)}</h3>
        ${badgeHTML}
      </div>
      <div class="course-meta">
        <i class="fa-regular fa-file-pdf" aria-hidden="true"></i>
        <span>${subject.total_pages || 0} Pages${tagSem}</span>
      </div>
    </div>
    <div class="card-footer-action">
      ${buttonHTML}
    </div>
  `;

  if ((cardType === 'missing' || cardType === 'guest_premium') && previewIds.has(subject.id)) {
    const sample = document.createElement('button');
    sample.type = 'button';
    sample.className = 'btn-card-action free';
    sample.style.marginTop = '8px';
    sample.textContent = 'Read 5-page sample';
    sample.addEventListener('click', () => openGuestPreview(subject.id));
    card.querySelector('.card-footer-action').appendChild(sample);
  }

  const btn = card.querySelector('button');
  if (btn && onActivate) btn.addEventListener('click', onActivate);

  if (window.ThinkOfflineUI && currentStudentUser) window.ThinkOfflineUI.decorateCard(card, subject, cardType);   // Download / Saved row (offline-ui.js)

  container.appendChild(card);
}

// Payment QR Modal Handler
function openPaymentModal(subjectId) {
  if (!currentStudentUser) {
    openAuthModal('login');
    return;
  }

  const subject = allSubjectsCache.find(s => s.id === subjectId);
  if (!subject) return;

  activePaymentSubject = subject;
  const priceNpr = Number(subject.price_npr || 0);

  document.getElementById('pay-subject-title').textContent = `Enroll in ${subject.subject_name}`;
  document.getElementById('pay-price-npr').textContent = `NPR ${priceNpr}`;
  document.getElementById('payment-modal').classList.remove('hidden');
}

function closePaymentModal() {
  document.getElementById('payment-modal').classList.add('hidden');
  activePaymentSubject = null;
}

function confirmPaymentRequest() {
  if (!activePaymentSubject) return;
  const priceNpr = Number(activePaymentSubject.price_npr || 0);
  const text = `Hello Teacher, I want to enroll in "${activePaymentSubject.subject_name}" for NPR ${priceNpr}. My username/phone is: ${currentStudentUser?.contact_phone || currentStudentUser?.phone_number || currentStudentUser?.username || ''}. I have attached my payment voucher screenshot.`;
  window.open(`https://wa.me/9779826109280?text=${encodeURIComponent(text)}`, '_blank');
  closePaymentModal();
}

// Visitors who are not logged in may read the first piece (up to 10 pages) of a FREE book.
// The server function get_book_preview hands out only that piece.
let previewRun = 0;   // lets a slow, older preview know that it has been replaced

// paid books that have a 5-page sample
let previewIds = new Set();
(async () => {
  try {
    const { data } = await supabaseClient.rpc('get_preview_ids');
    if (!Array.isArray(data) || !data.length) return;
    previewIds = new Set(data);
    if (allSubjectsCache.length) applyCatalogFilters();
  } catch (e) { /* no samples: cards look as before */ }
})();

async function openGuestPreview(subjectId) {
  const subject = allSubjectsCache.find(s => s.id === subjectId);
  if (!subject || openingBook) return;
  openingBook = true;

  try {
    const { data, error } = await supabaseClient.rpc('get_book_preview', { p_subject_id: subject.id });
    if (error || !data || data.ok !== true) {
      if (currentStudentUser) alert('The sample is not available right now. Please try again later.');
      else openAuthModal('login');
      return;
    }

    document.getElementById('homepage-section')?.classList.add('hidden');
    document.getElementById('reader-section')?.classList.remove('hidden');
    if (typeof window.initReader !== 'function') return;

    const run = ++previewRun;
    const who = currentStudentUser?.id;
    openingBook = false;   // do not block other books while the pages download
    await window.initReader({
      studentName: 'Guest User',
      studentPhone: '',
      username: 'guest',
      subjectId: subject.id,
      subjectName: subject.subject_name,
      pdfPath: data.path,
      studentId: 'guest',
      sessionToken: ''
    });

    if (run !== previewRun || currentStudentUser?.id !== who) return;   // another book is open by now

    const shown = Number(data.path.split(':')[1]) || 0;
    const viewer = document.getElementById('viewer-container');
    if (viewer && document.getElementById('pdf-pages-list') && Number(subject.total_pages) > shown) {
      const paid = !(subject.is_free === true || Number(subject.price_npr) === 0);
      viewer.appendChild(buildPreviewEnd(shown, subject, paid));
    }
  } finally {
    openingBook = false;
  }
}

// The "log in to keep reading" box under the last preview page
function buildPreviewEnd(shown, subject, paid) {
  const total = subject.total_pages;
  const box = document.createElement('div');
  box.id = 'preview-end';
  box.style.cssText = 'width:100%;max-width:520px;margin:0 auto;padding:32px 20px 110px;text-align:center;color:var(--text-main)';

  const title = document.createElement('h3');
  title.textContent = paid ? 'End of sample' : 'Keep reading for free';
  const text = document.createElement('p');
  text.textContent = paid
    ? `That was ${shown} of ${total} pages. The full book costs NPR ${Number(subject.price_npr || 0)}.`
    : `That was ${shown} of ${total} pages. The whole book is free, just log in or create an account.`;
  text.style.cssText = 'margin:8px 0 18px;color:var(--text-muted)';

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'btn-primary-glass';
  button.textContent = !paid ? `Log in to read all ${total} pages` : (currentStudentUser ? 'Buy / Enroll' : 'Log in to unlock');
  button.addEventListener('click', (e) => {
    e.stopPropagation();
    document.getElementById('back-to-dash-btn')?.click();
    if (paid && currentStudentUser) openPaymentModal(subject.id);
    else openAuthModal('login');
  });

  box.append(title, text, button);
  return box;
}

// Course Viewer Launcher
async function openCourseViewer(student, subjectId) {
  const subject = allSubjectsCache.find(s => s.id === subjectId);
  if (!subject || openingBook) return;
  openingBook = true;
  previewRun++;   // a sample still loading must not add its end box to this book

  try {
    const sessionToken = sessionStorage.getItem('sessionToken') || student?.active_session_token || '';

    // The server only answers for free books or books this student is enrolled in.
    // A downloaded copy (offline.js) is used ONLY when the server cannot be reached at all.
    // If the server answers "no" (not enrolled, login ended) the downloaded copy is never used.
    const local = (window.ThinkOffline && student) ? await window.ThinkOffline.localBook(subject.id) : null;
    const askServer = supabaseClient.rpc('get_book_path', {
      p_id: student?.id,
      p_token: sessionToken,
      p_subject_id: subject.id
    });
    // with a copy on the phone, do not make the student wait on a dead connection
    let { data, error } = (local && (local.ok || local.reason === 'damaged'))
      ? await window.ThinkOffline.guard(askServer, 6000, { data: null, error: { message: 'timeout' } })
      : await askServer;
    if ((error || !data) && local && local.ok) {
      data = { ok: true, path: local.pdfPath };   // opened from the phone: no server call needed
      error = null;
    }

    if (error || !data || data.ok !== true) {
      const reason = data && data.error;
      if (reason === 'not_enrolled') {
        alert('You are not enrolled in this course yet. Please contact the teacher to unlock it.');
      } else if (reason === 'bad_token') {
        alert('Your login has ended. Please log in again.');
      } else if (local && local.reason === 'damaged') {
        alert('Part of this downloaded book is missing from your phone (the phone may have cleared it). Connect to the internet and download it again from the Downloads screen.');
      } else if (navigator.onLine === false) {
        alert('This book is not downloaded on this phone, so it needs internet. Download it while you are on wifi.');
      } else {
        alert('Could not open this book. Please check your internet and try again.');
      }
      return;
    }

    document.getElementById('homepage-section')?.classList.add('hidden');
    document.getElementById('reader-section')?.classList.remove('hidden');

    const sessionData = {
      studentName: student?.full_name || 'Guest User',
      studentPhone: student?.phone_number || '',
      username: student?.username || 'guest',
      subjectId: subject.id,
      subjectName: subject.subject_name,
      pdfPath: data.path,
      studentId: student?.id || 'guest',
      sessionToken
    };

    if (typeof window.initReader === 'function') {
      window.initReader(sessionData);
    }
  } finally {
    openingBook = false;
  }
}

function scrollToSection(id) {
  document.getElementById(id)?.scrollIntoView({ behavior: 'smooth' });
}

async function checkSession() {
  if (await finishGoogleLogin()) return;
  const savedUser = sessionStorage.getItem('student_user');
  if (savedUser) {
    currentStudentUser = JSON.parse(savedUser);
    updateUIForUser(currentStudentUser);
    startGlobalSessionGuard();
  } else {
    updateUIForUser(null);
  }
}

/* ==========================================
   EVENT LISTENERS
   ========================================== */
document.getElementById('login-form')?.addEventListener('submit', handleLogin);

// Direct Sign Up Form Listener
document.getElementById('phone-otp-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const submitButton = e.currentTarget.querySelector('[type="submit"]');
  const errorDiv = document.getElementById('login-error');
  setAuthButtonBusy(submitButton, true, 'Creating account…');

  try {
  
  const name = document.getElementById('signup-name').value.trim();
  const phone = document.getElementById('signup-phone').value.trim();
  const password = document.getElementById('signup-password').value.trim();
  const confirmPassword = document.getElementById('signup-confirm-password').value.trim();
  if (errorDiv) errorDiv.classList.add('hidden');

  if (password !== confirmPassword) {
    if (errorDiv) {
      errorDiv.textContent = 'Passwords do not match. Please re-enter carefully.';
      errorDiv.classList.remove('hidden');
    }
    return;
  }

  const { data, error } = await supabaseClient.rpc('student_signup', {
    p_name: name,
    p_phone: phone,
    p_password: password
  });

  if (error || !data) {
    if (errorDiv) {
      errorDiv.textContent = 'Could not reach the server. Please check your internet and try again.';
      errorDiv.classList.remove('hidden');
    }
    return;
  }

  if (data.ok !== true) {
    const messages = {
      exists: 'This phone number already has an account. Please sign in, or ask your teacher to reset your password.',
      invalid_name: 'Please enter your full name.',
      invalid_phone: 'Please enter a valid phone number.',
      weak_password: 'Your password must be at least 6 characters.'
    };
    if (errorDiv) {
      errorDiv.textContent = messages[data.error] || 'Account creation failed. Please try again.';
      errorDiv.classList.remove('hidden');
    }
    return;
  }

  startStudentSession(data.student, data.token);
  } catch (error) {
    console.error('Sign-up failed:', error);
    if (errorDiv) {
      errorDiv.textContent = 'Could not reach the server. Please check your internet and try again.';
      errorDiv.classList.remove('hidden');
    }
  } finally {
    setAuthButtonBusy(submitButton, false);
  }
});

document.getElementById('dash-logout-btn')?.addEventListener('click', () => {
  if (navigator.onLine === false && !confirm('You are offline. If you log out now you cannot log in again until you have internet, and your downloaded books will be locked. Log out anyway?')) return;
  if (window.ThinkSession) ThinkSession.endSession(); else sessionStorage.clear();
  supabaseClient.auth.signOut();
  location.reload();
});

document.getElementById('back-to-dash-btn')?.addEventListener('click', () => {
  document.getElementById('reader-section')?.classList.add('hidden');
  document.getElementById('homepage-section')?.classList.remove('hidden');
});

window.addEventListener('DOMContentLoaded', checkSession);

function toggleMissionDrawer() {
  const drawer = document.getElementById('mission-drawer');
  if (drawer) drawer.classList.toggle('hidden');
}

function switchMissionLang(lang) {
  const enBtn = document.getElementById('tab-btn-en');
  const neBtn = document.getElementById('tab-btn-ne');
  const enContent = document.getElementById('mission-content-en');
  const neContent = document.getElementById('mission-content-ne');

  if (lang === 'en') {
    enBtn.classList.add('active');
    neBtn.classList.remove('active');
    enContent.classList.remove('hidden');
    neContent.classList.add('hidden');
  } else {
    neBtn.classList.add('active');
    enBtn.classList.remove('active');
    neContent.classList.remove('hidden');
    enContent.classList.add('hidden');
  }
}

/* ==========================================================
   PIP THE CAT + auth modal helpers (visual only; no auth logic)
   - eyes follow the mouse (mouse only, never touch)
   - while typing, Pip "reads along" with the caret
   - one small head-shake when an error message appears
   - passwords are hidden again whenever the modal closes
   - mobile: the card shrinks to the visible area above the keyboard
   The paws-over-eyes reaction is pure CSS, driven by
   updateAuthBuddy() above (it reads the real input type).
   ========================================================== */
(function initAuthExtras() {
  const modal = document.getElementById('auth-modal');
  const cat = document.getElementById('auth-cat');
  if (!modal) return;

  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  function look(x, y) {
    if (!cat) return;
    cat.style.setProperty('--lx', x.toFixed(2));
    cat.style.setProperty('--ly', y.toFixed(2));
  }

  /* 1. Eyes follow the mouse, limited to a small range */
  if (cat) {
    let frame = 0, px = 0, py = 0;
    document.addEventListener('pointermove', (e) => {
      if (e.pointerType !== 'mouse' || reduceMotion.matches || modal.classList.contains('hidden')) return;
      px = e.clientX;
      py = e.clientY;
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const r = cat.getBoundingClientRect();
        const dx = px - (r.left + r.width / 2);
        const dy = py - (r.top + r.height * 0.6);
        const dist = Math.hypot(dx, dy) || 1;
        const strength = Math.min(1, dist / 160);   // looks harder the farther the mouse is, capped
        look((dx / dist) * strength, (dy / dist) * strength);
      });
    }, { passive: true });

    /* 2. Typing: look down and slide along with the caret (works on phones too) */
    modal.addEventListener('input', (e) => {
      const el = e.target;
      if (!(el instanceof HTMLInputElement) || reduceMotion.matches) return;
      const pos = el.selectionStart == null ? el.value.length : el.selectionStart;
      look(clamp(-0.85 + (pos / 20) * 1.7, -0.85, 0.85), 0.8);
    });
    modal.addEventListener('focusout', () => look(0, 0));

    /* 3. Error message appears -> one small shake */
    const err = document.getElementById('login-error');
    if (err) {
      new MutationObserver(() => {
        if (err.classList.contains('hidden')) return;
        cat.classList.remove('is-oops');
        void cat.offsetWidth;            // restart the animation
        cat.classList.add('is-oops');
      }).observe(err, { attributes: true, attributeFilter: ['class'] });
      cat.addEventListener('animationend', (e) => {
        if (e.animationName === 'cat-nope') cat.classList.remove('is-oops');
      });
    }
  }

  /* 4. When the modal closes: re-hide any revealed password and re-centre Pip */
  function resetPasswordVisibility() {
    modal.querySelectorAll('.auth-password').forEach((input) => {
      if (input.type === 'password') return;
      input.type = 'password';
      const toggle = input.parentElement && input.parentElement.querySelector('.auth-password-toggle');
      if (!toggle) return;
      const icon = toggle.querySelector('i');
      if (icon) { icon.classList.add('fa-eye'); icon.classList.remove('fa-eye-slash'); }
      toggle.setAttribute('aria-label', 'Show password');
    });
    updateAuthBuddy();
  }
  new MutationObserver(() => {
    if (!modal.classList.contains('hidden')) return;
    look(0, 0);
    resetPasswordVisibility();
  }).observe(modal, { attributes: true, attributeFilter: ['class'] });

  /* 5. Phones: keep the card inside the visible area when the keyboard is open */
  if (window.visualViewport) {
    const vv = window.visualViewport;
    const setHeight = () => {
      if (vv.scale > 1.01) return;   // ignore pinch-zoom
      document.documentElement.style.setProperty('--au-vh', vv.height + 'px');
    };
    vv.addEventListener('resize', setHeight);
    setHeight();
  }
  modal.addEventListener('focusin', (e) => {
    const el = e.target;
    if (!(el instanceof HTMLInputElement) || !window.matchMedia('(max-width: 520px)').matches) return;
    setTimeout(() => el.scrollIntoView({ block: 'center', behavior: reduceMotion.matches ? 'auto' : 'smooth' }), 300);
  });
})();
