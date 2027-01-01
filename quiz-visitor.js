/* ==========================================================
   "Try a quiz" for visitors who are not logged in (works with 10-visitor-quiz.sql)
   Visitors see every question. The database sends the correct answer only for 0-point or closed ones.
   Nothing is sent to the database; the visitor's choices stay in this browser.
   It is its own page, opened from the "Quiz" link in the navigation (hidden until there are questions).
   Students never see it (.guest-only). Logged-in quizzes are handled by quiz.js, which this file does not touch.
   ========================================================== */
(function () {
  'use strict';

  const KEY = 'thinkahead_visitor_quiz';
  const STEP = 3;
  const section = document.getElementById('visitor-quiz-section');
  const list = document.getElementById('vq-list');
  const more = document.getElementById('vq-more');
  const reset = document.getElementById('vq-reset');
  if (!section || !list || !more || !reset) return;

  let questions = [];
  let shown = STEP;
  let tab = 'current';
  const inTab = () => questions.filter((q) => !!q.closed === (tab === 'past'));
  const when = (iso) => new Date(iso).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  const picked = {};            // chosen but not checked yet
  let checked = {};             // checked answers, remembered
  try { checked = JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { checked = {}; }

  function remember() {
    try { localStorage.setItem(KEY, JSON.stringify(checked)); } catch (e) { /* storage blocked */ }
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function card(q) {
    const answer = checked[q.id];
    const known = !!q.correct_option_no;                // 0 points, or closed
    const done = known && (!!answer || q.closed);
    const right = answer === q.correct_option_no;
    const box = el('article', 'qz-card' + (done && answer ? ' is-answered ' + (right ? 'is-right' : 'is-wrong') : ''));
    const meta = el('div', 'qz-meta');
    meta.appendChild(el('span', 'qz-chip qz-chip-points', q.points === 0 ? 'No points' : q.points + (q.points === 1 ? ' point' : ' points')));
    meta.appendChild(el('span', 'qz-chip', q.subject_name || 'General'));
    if (q.closes_at) meta.appendChild(el('span', 'qz-chip', (q.closed ? 'Closed ' : 'Closes ') + when(q.closes_at)));
    box.append(meta, el('p', 'qz-question', q.text));

    const group = el('div', 'qz-options');
    group.setAttribute('role', 'radiogroup');
    group.setAttribute('aria-label', 'Answer options');
    (q.options || []).forEach((o) => {
      const btn = el('button', 'qz-opt');
      btn.type = 'button';
      btn.setAttribute('role', 'radio');
      const mine = (done ? answer : picked[q.id]) === o.option_no;
      btn.setAttribute('aria-checked', mine ? 'true' : 'false');
      btn.append(el('span', 'qz-letter', String.fromCharCode(64 + o.option_no)), el('span', 'qz-opt-text', o.text));
      if (done) {
        btn.disabled = true;
        if (o.option_no === q.correct_option_no) {
          btn.classList.add(mine ? 'is-correct' : 'is-reveal');
          btn.appendChild(el('span', 'qz-reveal-tag', '✓ Correct answer'));
        } else if (mine) {
          btn.classList.add('is-wrong');
          btn.appendChild(el('span', 'qz-opt-mark', '✗'));
        }
      } else {
        if (mine) btn.classList.add('is-picked');
        btn.addEventListener('click', () => { picked[q.id] = o.option_no; redraw(q, box); });
      }
      group.appendChild(btn);
    });
    box.appendChild(group);

    if (done) {
      if (answer) {
        const result = el('div', 'qz-result ' + (right ? 'is-right' : 'is-wrong'), right ? 'Correct!' : 'Not quite. The correct answer is marked.');
        result.setAttribute('role', 'status');
        box.appendChild(result);
      }
    } else if (!known) {
      const foot = el('div', 'qz-foot');
      const note = el('p', 'qz-result-note', q.closes_at ? 'Log in to submit for points. The answer shows on ' + when(q.closes_at) + '.' : 'Log in to submit and see the answer.');
      const login = el('button', 'btn-primary-glass qz-submit', 'Submit');
      login.type = 'button';
      login.addEventListener('click', () => { if (typeof openAuthModal === 'function') openAuthModal('login'); });
      foot.append(note, login);
      box.appendChild(foot);
    } else {
      const foot = el('div', 'qz-foot');
      const submit = el('button', 'btn-primary-glass qz-submit', 'Check answer');
      submit.type = 'button';
      submit.disabled = !picked[q.id];
      submit.addEventListener('click', () => { checked[q.id] = picked[q.id]; remember(); redraw(q, box); });
      foot.appendChild(submit);
      box.appendChild(foot);
    }
    return box;
  }

  function redraw(q, old) {
    old.replaceWith(card(q));
    reset.hidden = !questions.some((x) => checked[x.id]);
  }

  function render() {
    list.textContent = '';
    const items = inTab();
    ['current', 'past'].forEach((name) => {
      const button = document.getElementById('vq-tab-' + name);
      button.classList.toggle('active', tab === name);
      button.setAttribute('aria-selected', tab === name ? 'true' : 'false');
      document.getElementById('vq-count-' + name).textContent = String(questions.filter((q) => !!q.closed === (name === 'past')).length);
    });
    items.slice(0, shown).forEach((q) => list.appendChild(card(q)));
    if (!items.length) list.appendChild(el('div', 'qz-empty', tab === 'past' ? 'No past questions yet.' : 'No current questions. Check back soon.'));
    more.hidden = shown >= items.length;
    reset.hidden = !questions.some((x) => checked[x.id]);
  }

  function showError() {
    list.textContent = '';
    const retry = el('button', 'btn-pill', 'Try again');
    retry.type = 'button';
    retry.addEventListener('click', load);
    list.append(el('p', 'qz-empty', 'Could not load the quiz. Check your internet.'), retry);
    more.hidden = reset.hidden = true;
    showLinks(true);
  }

  async function load() {
    if (document.documentElement.classList.contains('is-student') || navigator.onLine === false) return;
    try {
      const { data, error } = await supabaseClient.rpc('quiz_visitor_list');
      if (error && error.code === 'PGRST202') return;      // database part not installed yet: stay hidden
      if (error || !data || data.ok !== true) return showError();
      questions = data.questions || [];
      showLinks(true);                                   // like students: always there, even with no questions yet
      render();
    } catch (e) {
      showError();
    }
  }

  /* ---------- the quiz page: only the quiz is shown while it is open ---------- */
  const links = document.querySelectorAll('[data-vq]');
  function showLinks(on) {
    links.forEach((a) => { a.hidden = !on; });
    document.getElementById('visitor-quiz-banner')?.classList.toggle('hidden', !on || document.body.classList.contains('vq-open'));
  }

  const style = document.createElement('style');
  style.textContent = '[data-vq][hidden]{display:none!important}' +
    'html:not(.is-student) body.vq-open #homepage-section>:not(#visitor-quiz-section){display:none!important}';
  document.head.appendChild(style);

  function setOpen(open) {
    document.body.classList.toggle('vq-open', open);
    section.classList.toggle('hidden', !open);
    document.getElementById('visitor-quiz-banner')?.classList.toggle('hidden', open);
    links.forEach((a) => { if (open) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
    if (open) { window.scrollTo(0, 0); document.getElementById('vq-heading').focus({ preventScroll: true }); }
  }

  // Leave the quiz page. The phone's Back button does the same.
  function close() {
    if (!document.body.classList.contains('vq-open')) return;
    setOpen(false);
    if (history.state && history.state.vq) history.back();
  }

  links.forEach((a) => a.addEventListener('click', (e) => {
    e.preventDefault();
    if (window.ThinkNav) window.ThinkNav.closeDrawer(false);
    if (document.body.classList.contains('vq-open')) return;
    history.pushState({ vq: 1 }, '');
    setOpen(true);
  }));
  document.getElementById('vq-back').addEventListener('click', () => { close(); window.scrollTo(0, 0); });
  window.addEventListener('popstate', (e) => setOpen(!!(e.state && e.state.vq)));
  // any other navigation link, or the logo, brings the home page back first (capture: before it scrolls)
  document.addEventListener('click', (e) => {
    const other = e.target.closest && e.target.closest('[data-nav], .brand-logo-title');
    if (!other || !document.body.classList.contains('vq-open')) return;
    if (other.classList.contains('brand-logo-title')) e.preventDefault();
    document.body.classList.remove('vq-open');
    setOpen(false);
    history.replaceState(null, '');
  }, true);

  ['current', 'past'].forEach((name) => document.getElementById('vq-tab-' + name)
    .addEventListener('click', () => { tab = name; shown = STEP; render(); }));
  more.addEventListener('click', () => { shown += STEP; render(); });
  reset.addEventListener('click', () => {
    checked = {};
    Object.keys(picked).forEach((k) => delete picked[k]);
    remember();
    render();
  });
  load();
})();
