/* ==========================================================
   ThinkAhead app install (PWA), Stage 1

   Does two things and nothing else:
     1. registers /sw.js (a worker that caches nothing, see sw.js)
     2. shows a small, dismissible "Get the ThinkAhead App" banner

   It never touches sign-in, sessionStorage, Supabase, Google, the reader or the quiz.
   It only READS the page (is a modal open?) to stay out of the way, and its own
   styles are all scoped to .tapwa so nothing else on the site is affected.

   Banner rules
     - never shown when the site is already running as an installed app
     - Chrome / Edge / Brave / Samsung Internet: the Install button opens the real install prompt
     - iPhone / iPad: no install prompt exists, so the button shows 3 short steps instead
     - Firefox on Android: same, with Firefox's menu steps
     - any other browser (for example desktop Firefox or Safari): nothing is shown
     - appears a few seconds after the page loads, hides while a modal, drawer, the reader
       or the quiz is open, and stays away for DISMISS_DAYS after it is closed

   Menu entry: "Install ThinkAhead app" is always offered in the left menu of the website (never inside the
   installed app), so a student who closed the banner can still find it. If the browser cannot open the install
   dialog, the tap explains whether the app looks installed and offers "Install anyway" with the steps.

   Testing on your own computer: open the site from a local server and add ?pwa-banner=test to the
   address (for example http://127.0.0.1:5500/index.html?pwa-banner=test). The banner then shows after
   a moment even if it was dismissed before. This only works on localhost / 127.0.0.1, never on the live site.
   ========================================================== */
(function () {
  'use strict';

  if (window.__thinkaheadPwaLoaded) return;
  window.__thinkaheadPwaLoaded = true;

  var DISMISS_KEY = 'thinkahead_pwa_dismissed';
  var INSTALLED_KEY = 'thinkahead_pwa_installed_seen';   // '1' once the app has been seen installed on this phone
  var DISMISS_DAYS = 30;      // how long the banner stays away after it is closed or the install prompt is answered
  var SHOW_DELAY_MS = 6000;   // wait this long after the page opens before showing it
  var ICON_URL = '/icons/icon-192.png';

  var ua = navigator.userAgent || '';
  var isIOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  var isFirefoxAndroid = /Android/.test(ua) && /Firefox\//.test(ua);
  var chromiumLike = 'onbeforeinstallprompt' in window;   // Chrome, Edge, Brave, Samsung Internet and friends

  var isLocal = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
  var forceBanner = isLocal && /[?&]pwa-banner=test(&|$)/.test(location.search);   // local preview only

  var deferredPrompt = null;
  var delayPassed = false;
  var finished = false;   // closed or installed during this visit
  var banner = null;
  var pollTimer = 0;

  /* ---------- storage (never allowed to throw) ---------- */
  function readStore(key) {
    try { return localStorage.getItem(key); } catch (e) { return null; }
  }
  function writeStore(key, value) {
    try { localStorage.setItem(key, value); } catch (e) { /* private mode: the banner just stays closed for this visit */ }
  }
  function recentlyDismissed() {
    var t = parseInt(readStore(DISMISS_KEY), 10);
    return !!t && Date.now() - t < DISMISS_DAYS * 86400000;
  }

  /* ---------- already installed? ---------- */
  function isStandalone() {
    try {
      return window.matchMedia('(display-mode: standalone)').matches ||
        window.matchMedia('(display-mode: minimal-ui)').matches ||
        window.matchMedia('(display-mode: window-controls-overlay)').matches ||
        window.navigator.standalone === true;
    } catch (e) {
      return false;
    }
  }

  /* ---------- 1. service worker ---------- */
  function registerWorker() {
    if (!('serviceWorker' in navigator)) return;
    var secure = location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1';
    if (!secure) return;

    function go() {
      navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' })
        .then(function (reg) {
          // an app that stays open for days should still notice a new worker
          document.addEventListener('visibilitychange', function () {
            if (document.visibilityState === 'visible') { try { reg.update(); } catch (e) { /* ignore */ } }
          });
        })
        .catch(function (err) { console.warn('ThinkAhead: service worker not registered', err); });
    }
    if (document.readyState === 'complete') go();
    else window.addEventListener('load', go);
  }

  registerWorker();
  if (isStandalone()) { writeStore(INSTALLED_KEY, '1'); return; }   // running as the installed app: no banner, no menu entry

  /* ---------- 2. the banner ---------- */
  function currentMode() {
    if (deferredPrompt) return 'prompt';
    if (isIOS) return 'ios';
    if (isFirefoxAndroid) return 'manual';
    return null;
  }

  // true while something else owns the screen (sign-in, profile, payment, menu, reader, quiz)
  function mustStepAside() {
    return !!document.querySelector(
      '#auth-modal:not(.hidden), #payment-modal:not(.hidden), #pf-drawer:not([hidden]), ' +
      '#reader-section:not(.hidden), #quiz-section:not(.hidden), #nav-drawer:not([hidden]), body.nav-open, ' +
      'body[data-screen="reader"], body[data-screen="quiz"]'
    );
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function injectStyles() {
    if (document.getElementById('tapwa-style')) return;
    var style = document.createElement('style');
    style.id = 'tapwa-style';
    style.textContent = [
      '.tapwa{--tp-bg:#0b2438;--tp-text:#eaf1f8;--tp-muted:#a3b6c9;--tp-line:rgba(255,255,255,.16);--tp-amber:#f5a524;--tp-amber-hover:#ffb938;--tp-ink:#0b2240;--tp-focus:#7dbbeb;--tp-hover:rgba(255,255,255,.09);--tp-shadow:0 12px 32px rgba(0,0,0,.4);',
      'position:fixed;z-index:470;left:12px;right:12px;bottom:calc(12px + env(safe-area-inset-bottom,0px));max-width:440px;margin:0 auto;',
      'display:flex;align-items:flex-start;gap:12px;padding:12px 6px 12px 12px;',
      'background:var(--tp-bg);color:var(--tp-text);border:1px solid var(--tp-line);border-left:4px solid var(--tp-amber);border-radius:14px;box-shadow:var(--tp-shadow);',
      'font-family:inherit;animation:tapwa-in .35s cubic-bezier(.22,1,.36,1) both}',
      ':root[data-theme="light"] .tapwa{--tp-bg:#ffffff;--tp-text:#0b2240;--tp-muted:#4f5e78;--tp-line:rgba(11,34,64,.16);--tp-focus:#0a4b7c;--tp-hover:rgba(11,34,64,.07);--tp-shadow:0 10px 28px rgba(11,34,64,.18)}',
      '.tapwa[hidden]{display:none}',
      '.tapwa,.tapwa *{box-sizing:border-box}',
      '.tapwa-icon{flex:none;width:40px;height:40px;margin-top:2px;border-radius:10px;border:1px solid var(--tp-line);background:#f8f7f3;object-fit:cover}',
      '.tapwa-main{flex:1;min-width:0}',
      '.tapwa-title{margin:0;font-size:.98rem;font-weight:700;line-height:1.25}',
      '.tapwa-text{margin:3px 0 0;font-size:.85rem;line-height:1.45;color:var(--tp-muted)}',
      '.tapwa-actions{margin-top:10px}',
      '.tapwa-btn{display:inline-flex;align-items:center;justify-content:center;width:auto;height:auto;min-height:44px;padding:0 22px;border:0;border-radius:999px;background:var(--tp-amber);color:var(--tp-ink);font:inherit;font-size:.9rem;font-weight:700;cursor:pointer}',
      '.tapwa-btn:hover{background:var(--tp-amber-hover)}',
      '.tapwa-btn:disabled{opacity:.6;cursor:default}',
      '.tapwa-close{flex:none;display:grid;place-items:center;width:44px;height:44px;margin:-4px 0 0;padding:0;border:0;border-radius:50%;background:transparent;color:var(--tp-muted);cursor:pointer}',
      '.tapwa-close:hover{background:var(--tp-hover);color:var(--tp-text)}',
      '.tapwa button:focus-visible{outline:2px solid var(--tp-focus);outline-offset:2px}',
      '.tapwa-steps{margin:10px 0 0;padding:0 0 0 20px;font-size:.84rem;line-height:1.5;color:var(--tp-text)}',
      '.tapwa-steps[hidden]{display:none}',
      '.tapwa-steps li{margin:0 0 5px}',
      '.tapwa-steps svg{display:inline-block;vertical-align:-3px;margin:0 2px}',
      '@media (min-width:769px){.tapwa{left:auto;right:20px;bottom:20px;width:380px;margin:0}}',
      /* phones with the student tab bar: sit just above it (the site defines --tabbar-h in shell.css) */
      '@media (max-width:768px){html.is-student body[data-screen="home"] .tapwa{bottom:calc(var(--tabbar-h,60px) + 12px + env(safe-area-inset-bottom,0px))}}',
      /* the permanent entry in the left menu (uses the site's own colours, with fallbacks) */
      '.tapwa-menu-item{display:flex;align-items:center;gap:14px;width:100%;min-height:52px;padding:0 20px;border:0;background:none;color:var(--text-main,#eaf1f8);font:inherit;font-size:.98rem;font-weight:600;text-align:left;cursor:pointer}',
      '.tapwa-menu-item i{width:22px;text-align:center;color:var(--secondary-text,#f7b84b)}',
      '.tapwa-menu-item:hover{background:var(--ctrl-bg,rgba(255,255,255,.06))}',
      '.tapwa-menu-item:focus-visible{outline:2px solid var(--accent-text,#7dbbeb);outline-offset:-2px}',
      '.tapwa-menu-panel{padding:0 20px 14px 56px;color:var(--text-main,#eaf1f8)}',
      '.tapwa-menu-note{margin:0 0 10px;font-size:.86rem;line-height:1.5;color:var(--text-muted,#a3b6c9)}',
      '.tapwa-menu-note[hidden]{display:none}',
      '.tapwa-menu-anyway{display:inline-flex;align-items:center;width:auto;height:auto;min-height:40px;padding:0 16px;margin:0 0 10px;border:1px solid var(--border-glass-light,rgba(255,255,255,.28));border-radius:999px;background:transparent;color:var(--text-main,#eaf1f8);font:inherit;font-size:.86rem;font-weight:700;cursor:pointer}',
      '.tapwa-menu-anyway:hover{background:var(--ctrl-bg,rgba(255,255,255,.08))}',
      '.tapwa-menu-anyway:focus-visible{outline:2px solid var(--accent-text,#7dbbeb);outline-offset:2px}',
      '.tapwa-menu-steps{margin:0 0 4px;padding:0 0 0 18px;font-size:.86rem;line-height:1.55;color:var(--text-main,#eaf1f8)}',
      '.tapwa-menu-steps[hidden]{display:none}',
      '.tapwa-menu-steps li{margin:0 0 5px}',
      '.tapwa-menu-steps svg{display:inline-block;vertical-align:-3px;margin:0 2px}',
      '@keyframes tapwa-in{from{opacity:0;transform:translateY(16px)}}',
      '@media (prefers-reduced-motion:reduce){.tapwa{animation:none}}'
    ].join('');
    document.head.appendChild(style);
  }

  var SHARE_ICON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 15V3M8 7l4-4 4 4M7 11H6a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-8a1 1 0 0 0-1-1h-1"/></svg>';

  function removeBanner() {
    clearInterval(pollTimer);
    pollTimer = 0;
    if (banner && banner.parentNode) banner.parentNode.removeChild(banner);
    banner = null;
  }

  function closeForGood() {
    if (!forceBanner) writeStore(DISMISS_KEY, String(Date.now()));
    finished = true;
    removeBanner();
  }

  function buildBanner(mode) {
    injectStyles();

    var root = el('section', 'tapwa');
    root.setAttribute('role', 'region');
    root.setAttribute('aria-label', 'Install the ThinkAhead app');
    root.hidden = true;

    var icon = el('img', 'tapwa-icon');
    icon.src = ICON_URL;
    icon.alt = '';
    icon.width = 40;
    icon.height = 40;

    var main = el('div', 'tapwa-main');
    main.appendChild(el('p', 'tapwa-title', 'Get the ThinkAhead App'));
    main.appendChild(el('p', 'tapwa-text', 'Install ThinkAhead on your device for quick access from your home screen.'));

    var actions = el('div', 'tapwa-actions');
    var button = el('button', 'tapwa-btn', mode === 'prompt' ? 'Install App' : 'Show me how');
    button.type = 'button';
    actions.appendChild(button);
    main.appendChild(actions);

    if (mode === 'prompt') {
      button.addEventListener('click', function () {
        var prompt = deferredPrompt;
        deferredPrompt = null;
        if (!prompt) { closeForGood(); return; }
        button.disabled = true;
        // the browser shows its own install dialog; whatever the student answers, the banner is done
        runPrompt(prompt).then(closeForGood);
      });
    } else {
      var steps = el('ol', 'tapwa-steps');
      steps.id = 'tapwa-steps';
      steps.hidden = true;
      steps.innerHTML = stepsHtml(mode);
      main.appendChild(steps);
      button.setAttribute('aria-expanded', 'false');
      button.setAttribute('aria-controls', 'tapwa-steps');
      button.addEventListener('click', function () {
        var open = steps.hidden;
        steps.hidden = !open;
        button.textContent = open ? 'Hide steps' : 'Show me how';
        button.setAttribute('aria-expanded', open ? 'true' : 'false');
      });
    }

    var close = el('button', 'tapwa-close');
    close.type = 'button';
    close.setAttribute('aria-label', 'Dismiss install banner');
    close.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
    close.addEventListener('click', closeForGood);

    root.appendChild(icon);
    root.appendChild(main);
    root.appendChild(close);
    return root;
  }

  function sync() {
    if (banner) banner.hidden = mustStepAside();
  }

  function tryShow() {
    if (finished || banner || !delayPassed) return;
    if (!forceBanner && (isStandalone() || recentlyDismissed())) return;
    var mode = currentMode() || (forceBanner ? 'manual' : null);
    if (!mode) return;

    banner = buildBanner(mode);
    document.body.appendChild(banner);
    sync();
    pollTimer = setInterval(sync, 800);   // only runs while the banner exists
  }


  /* ---------- shared: the manual steps (banner and menu use the same words) ---------- */
  function stepsHtml(mode) {
    if (mode === 'ios') {
      return '<li>Tap the <b>Share</b> button ' + SHARE_ICON + ' in your browser\'s toolbar.</li>' +
        '<li>Scroll down and choose <b>Add to Home Screen</b>.</li>' +
        '<li>Tap <b>Add</b>.</li>';
    }
    return '<li>Tap the <b>menu</b> button (the three dots) in your browser.</li>' +
      '<li>Choose <b>Install</b> or <b>Add to Home screen</b>.</li>' +
      '<li>Confirm when asked.</li>';
  }

  /* ---------- shared: open the browser's real install dialog (always resolves) ---------- */
  var installedNow = false;      // installed during this visit
  var promptDeclined = false;    // the install dialog was shown and answered "no"

  function runPrompt(prompt) {
    var started;
    try { started = prompt.prompt(); } catch (e) { started = null; }   // called straight from the tap, as browsers require
    return Promise.resolve(started)
      .then(function () { return prompt.userChoice; })
      .then(function (choice) {
        if (choice && choice.outcome === 'accepted') { installedNow = true; writeStore(INSTALLED_KEY, '1'); }
        else { promptDeclined = true; }
      }, function () { promptDeclined = true; })
      .then(syncMenuItem);
  }

  /* ---------- the permanent menu entry ----------
     Always offered in the browser, never inside the installed app. What a tap does is decided at tap time:
       a real install dialog is available -> open it
       otherwise -> say whether the app looks installed, with an "Install anyway" button that shows the steps */
  var menuItem = null;
  var menuPanel = null;
  var menuReady = false;   // set shortly after the page loads, so the menu script has finished first

  function menuEligible() {
    return !!(deferredPrompt || isIOS || isFirefoxAndroid || chromiumLike || forceBanner);
  }

  function likelyInstalled() {
    return installedNow || readStore(INSTALLED_KEY) === '1';
  }

  // which panel to show when there is no install dialog to open
  function panelKind() {
    if (promptDeclined || isIOS || isFirefoxAndroid || !chromiumLike) return 'steps';
    return likelyInstalled() ? 'installed' : 'maybe';
  }

  function removeMenuPanel() {
    if (menuPanel && menuPanel.parentNode) menuPanel.parentNode.removeChild(menuPanel);
    menuPanel = null;
    if (menuItem) menuItem.setAttribute('aria-expanded', 'false');
  }

  function removeMenuItem() {
    removeMenuPanel();
    if (menuItem && menuItem.parentNode) menuItem.parentNode.removeChild(menuItem);
    menuItem = null;
  }

  function closeLeftMenu() {
    var close = document.querySelector('#nav-drawer .nav-close');
    if (close) { try { close.click(); } catch (e) { /* the menu simply stays open */ } }
  }

  function buildMenuPanel(kind) {
    var panel = el('div', 'tapwa-menu-panel');
    panel.id = 'tapwa-menu-panel';
    var steps = el('ol', 'tapwa-menu-steps');
    steps.innerHTML = stepsHtml(isIOS ? 'ios' : 'manual');

    if (kind === 'steps') {
      panel.appendChild(steps);
      return panel;
    }

    panel.appendChild(el('p', 'tapwa-menu-note', kind === 'installed'
      ? 'ThinkAhead is already installed on this phone. Open it from your home screen or app list.'
      : 'ThinkAhead may already be installed on this phone. Look for its icon on your home screen or app list.'));

    var anyway = el('button', 'tapwa-menu-anyway', 'Install anyway');
    anyway.type = 'button';
    anyway.setAttribute('aria-expanded', 'false');
    var hint = el('p', 'tapwa-menu-note', 'If you do not see Install in that menu, the app is already on this phone.');
    steps.hidden = true;
    hint.hidden = true;
    anyway.addEventListener('click', function () {
      var open = steps.hidden;
      steps.hidden = !open;
      hint.hidden = !open;
      anyway.textContent = open ? 'Hide steps' : 'Install anyway';
      anyway.setAttribute('aria-expanded', open ? 'true' : 'false');
    });

    panel.appendChild(anyway);
    panel.appendChild(steps);
    panel.appendChild(hint);
    return panel;
  }

  function onMenuItemClick() {
    if (deferredPrompt) {
      removeMenuPanel();
      var prompt = deferredPrompt;
      deferredPrompt = null;
      var done = runPrompt(prompt);   // starts the install dialog first, inside this tap
      closeLeftMenu();
      done.then(function () { if (!installedNow) closeForGood(); });
      return;
    }
    if (menuPanel) { removeMenuPanel(); return; }   // a second tap closes the panel

    menuPanel = buildMenuPanel(panelKind());
    menuItem.parentNode.insertBefore(menuPanel, menuItem.nextSibling);
    menuItem.setAttribute('aria-controls', 'tapwa-menu-panel');
    menuItem.setAttribute('aria-expanded', 'true');
  }

  function syncMenuItem() {
    if (!menuReady) return;
    var host = document.querySelector('#nav-drawer .nav-scroll');
    if (!menuEligible() || !host || isStandalone()) { removeMenuItem(); return; }
    if (menuItem && menuItem.isConnected) return;

    injectStyles();
    menuItem = el('button', 'tapwa-menu-item');
    menuItem.type = 'button';
    menuItem.innerHTML = '<i class="fa-solid fa-download" aria-hidden="true"></i><span>Install ThinkAhead app</span>';
    menuItem.addEventListener('click', onMenuItemClick);

    // right under the "More" heading; if that heading is ever renamed, at the end of the list
    var labels = host.querySelectorAll('.nav-group-label');
    var more = null;
    for (var i = 0; i < labels.length; i++) { if (/^more$/i.test(labels[i].textContent.trim())) more = labels[i]; }
    if (more) more.parentNode.insertBefore(menuItem, more.nextSibling);
    else host.appendChild(menuItem);
  }

  // Chrome, Edge, Brave and Samsung Internet send this when the app can be installed
  window.addEventListener('beforeinstallprompt', function (event) {
    event.preventDefault();   // we show our own banner instead of the browser's small bar
    deferredPrompt = event;
    writeStore(INSTALLED_KEY, '');   // the browser only offers installation when the app is not installed
    tryShow();
    syncMenuItem();
  });

  // installed from the browser menu or from our button
  window.addEventListener('appinstalled', function () {
    deferredPrompt = null;
    installedNow = true;
    writeStore(INSTALLED_KEY, '1');
    closeForGood();
  });

  setTimeout(function () {
    delayPassed = true;
    tryShow();
  }, forceBanner ? 800 : SHOW_DELAY_MS);

  // the menu entry waits until the page (and the menu script) have finished loading
  function startMenu() {
    setTimeout(function () { menuReady = true; syncMenuItem(); }, 400);
  }
  if (document.readyState === 'complete') startMenu();
  else window.addEventListener('load', startMenu);
})();
