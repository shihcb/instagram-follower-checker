// -------------------------------------------------------------
// Storage: memory + the cloud, nothing on the device
// -------------------------------------------------------------
// Everything the app keeps (accounts, lists, starred/unfollowed, imports,
// history, settings) lives in memory for this page and in the cloud
// (pushToCloud / pullFromCloud): nothing is saved on the device. The one
// exception is the login session Supabase keeps itself (sb-…-auth-token);
// without it every reload would log you out. And the light/dark choice
// keeps a copy here too (THEME_DEVICE_KEY): the page has to know it before
// it's drawn, long before the cloud answers — without it every reload
// came up in the device's own theme.
const memoryStore = new Map();
const THEME_DEVICE_KEY = 'ig_theme';
const THEME_AT_DEVICE_KEY = 'ig_theme_at'; // when it was picked (the newer pick wins, see applyCloudPrefs)
const isSessionKey = (key) => /^sb-/.test(key) || key.indexOf('supabase') !== -1 || key === THEME_DEVICE_KEY || key === THEME_AT_DEVICE_KEY;
// What an older version saved on this device: read in (so anything not yet
// in the cloud still gets there on login), then deleted from the device
// once the cloud has it (dropDeviceCopy, after the first good upload).
const oldDeviceKeys = [];
(function readOldDeviceData() {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && !isSessionKey(key)) oldDeviceKeys.push(key);
    }
    oldDeviceKeys.forEach(key => memoryStore.set(key, localStorage.getItem(key)));
    const theme = localStorage.getItem(THEME_DEVICE_KEY);
    if (theme === 'dark' || theme === 'light') memoryStore.set('theme', theme);
    const themeAt = localStorage.getItem(THEME_AT_DEVICE_KEY);
    if (themeAt) memoryStore.set('theme_at', themeAt);
  } catch (e) { /* no storage: nothing to read */ }
})();
function dropDeviceCopy() {
  try { oldDeviceKeys.splice(0).forEach(key => localStorage.removeItem(key)); } catch (e) {}
}
// (a saved list read back — one that isn't a list, "undefined" from an old device, stopped the whole app before it drew)
function parseListOr(raw) { try { const v = JSON.parse(raw || '[]'); return Array.isArray(v) ? v : []; } catch (e) { return []; } }
function storageGet(key) {
  return memoryStore.has(key) ? memoryStore.get(key) : null;
}
// (each change of this user's data noted, with what it was before — an
// upload finding the cloud changed by another device merges by them)
let noteTouch = null;
function storageSet(key, value) {
  if (noteTouch) noteTouch(key);
  memoryStore.set(key, String(value));
  if (key === 'theme') { try { localStorage.setItem(THEME_DEVICE_KEY, String(value)); } catch (e) {} }
  if (key === 'theme_at') { try { localStorage.setItem(THEME_AT_DEVICE_KEY, String(value)); } catch (e) {} }
}
function storageRemove(key) {
  if (noteTouch) noteTouch(key);
  memoryStore.delete(key);
  if (key === 'theme') { try { localStorage.removeItem(THEME_DEVICE_KEY); } catch (e) {} }
  if (key === 'theme_at') { try { localStorage.removeItem(THEME_AT_DEVICE_KEY); } catch (e) {} }
}
function storageKeys() {
  return [...memoryStore.keys()];
}

// -------------------------------------------------------------
// App State Configuration
// -------------------------------------------------------------
// -------------------------------------------------------------
// Supabase Configuration (Option B Cloud Sync Settings)
// -------------------------------------------------------------
// To enable automatic cloud sync:
// 1. Create a free project at https://supabase.com
// 2. Go to Project Settings -> API and copy your URL and Anon Key.
// 3. Paste them below.
const SUPABASE_URL = 'https://umwgulwrmdlleqzkfumm.supabase.co'; 
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InVtd2d1bHdybWRsbGVxemtmdW1tIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODY0OTI2ODYsImV4cCI6MjEwMjA2ODY4Nn0.qVROwKLelVOW2-Si_nXl0UAK5Fd1x2HHC9W0QKeogJQ'; 

// Opened from a password reset email (read before supabase takes it out of
// the address): only this copy of the app asks for the new password — every
// other one open got the same report from supabase, and asked too
const OPENED_FOR_RESET = /(^|[#&])type=recovery(&|$)/.test(location.hash || '');

// Where the sign-in is kept: this device's storage — and, in a browser that
// refuses to store anything (cookies blocked, an embedded web view, a full
// disk: every write throws), only for this visit. The sign-in went straight
// into that storage, the write threw, and log in said "you couldn't be
// logged in" every time; where reading it threw, there was no cloud at all.
const authStore = (() => {
  const visit = new Map(); // what this device wouldn't keep
  const device = () => { try { return window.localStorage; } catch (e) { return null; } };
  return {
    getItem(key) {
      if (visit.has(key)) return visit.get(key);
      try { const d = device(); return d ? d.getItem(key) : null; } catch (e) { return null; }
    },
    setItem(key, value) {
      try { const d = device(); if (d) { d.setItem(key, value); visit.delete(key); return; } } catch (e) {}
      visit.set(key, String(value));
    },
    removeItem(key) {
      visit.delete(key);
      try { const d = device(); if (d) d.removeItem(key); } catch (e) {}
    }
  };
})();

let supabaseClient = null;
if (SUPABASE_URL && SUPABASE_ANON_KEY) {
  try {
    supabaseClient = supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: {
        // Keep the user signed in indefinitely across reloads/restarts:
        // persist the session to localStorage and silently refresh the
        // access token in the background for as long as the refresh
        // token remains valid (Supabase refresh tokens don't expire from
        // inactivity by default), instead of relying on implicit defaults.
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
        storage: authStore,
      },
      // A save or a load the cloud never answers (the connection stalled —
      // a phone changing networks, going to sleep) gives up after half a
      // minute, longer for a big save, and is tried again like any other
      // failure. It waited for ever: every save after it queued behind it,
      // nothing reached the cloud again until a reload — which lost them
      // all — and "log out" hung with them.
      global: {
        fetch: (input, init = {}) => {
          const url = typeof input === 'string' ? input : String((input && input.url) || '');
          // (the lists' calls and the sign-in ones — log in, sign up, the
          // reset email, log out: the log-in button span for ever on a
          // request never answered; file uploads keep their own time)
          if (!/\/(?:rest|auth)\/v1\//.test(url)) return fetch(input, init);
          const size = typeof init.body === 'string' ? init.body.length : 0;
          // (logging out waits only a moment for the cloud's word: this
          // device is signed out either way, and the page stood faded out,
          // blank, for the whole half minute)
          const limit = /\/auth\/v1\/logout/.test(url) ? 4000 : Math.min(5 * 60 * 1000, 30000 + Math.round(size / 1024) * 40); // (at least ~25 kb a second)
          const stop = new AbortController();
          let timer = setTimeout(() => stop.abort(), limit);
          if (init.signal) { if (init.signal.aborted) stop.abort(); else init.signal.addEventListener('abort', () => stop.abort(), { once: true }); }
          // (the whole answer, not just its first word: one that began and
          // then stalled partway was waited on for ever all the same — the
          // clock stopped once it had started. Its body is read here, piece
          // by piece: half a minute without a piece and it's given up,
          // however big — a big account's lists take as long as they take.)
          return fetch(input, { ...init, signal: stop.signal }).then(async (res) => {
            if ([101, 204, 205, 304].includes(res.status) || !res.body) return res;
            const reader = res.body.getReader();
            const pieces = [];
            for (;;) {
              clearTimeout(timer);
              timer = setTimeout(() => stop.abort(), 30000);
              const { done, value } = await reader.read();
              if (done) break;
              pieces.push(value);
            }
            return new Response(new Blob(pieces), { status: res.status, statusText: res.statusText, headers: res.headers });
          }).finally(() => clearTimeout(timer));
        },
      },
    });
  } catch (err) {
    console.error('Failed to initialize Supabase client:', err);
  }
}

const state = {
  following: [],  // Array of { username, originalUsername, fullName, timestamp, profileUrl }
  followers: [],  // Array of { username, originalUsername, fullName, timestamp, profileUrl }
  unfollowers: [], // Array of { username, originalUsername, fullName, timestamp, profileUrl }
  unfollowed: parseListOr(storageGet('unfollowed_users')),  // Array of { username, originalUsername, fullName, timestamp, profileUrl }
  starred: parseListOr(storageGet('starred_users')), // Array of { username, originalUsername, fullName, timestamp, profileUrl }
  instagramAccounts: parseListOr(storageGet('instagram_accounts')), // Saved account usernames
  selectedAccountUsername: storageGet('last_active_instagram_account') || storageGet('selected_instagram_account') || null, // Currently active Instagram account
  selectedUsername: storageGet('selected_username') || null, // Currently selected username
  editingAccountIndex: -1, // Current index of account being edited (-1 for new)
  selectedIndex: -1, // Current keyboard selection index (0-indexed) in the filtered list
  pendingAutoOpen: false, // Flag to track when a return to the tab should trigger opening the next user
  autoOpenCount: 0 // Counter of profiles opened in the current auto-open sequence
};

function normalizeInstagramAccounts() {
  if (!state.instagramAccounts) {
    state.instagramAccounts = [];
    return;
  }
  state.instagramAccounts = state.instagramAccounts.map(acc => {
    if (typeof acc === 'string') {
      return { username: acc, originalUsername: acc };
    }
    return acc;
  });
}

// Action / Noise keywords to filter out of raw text lists
const EXCLUDE_KEYWORDS = new Set([
  'following', 'follow', 'followers', 'message', 'remove', 'requested', 
  'verified', 'close friends', 'mutual', 'blocked', 'suggested', 'posts',
  'search', 'log in', 'sign up', 'profile picture',
  // The same buttons in the app's other languages (a list copied in Spanish
  // had "Siguiendo" and "Eliminar" read as accounts that don't follow back)
  'siguiendo', 'seguir', 'seguidores', 'eliminar', 'mensaje', 'solicitado', 'verificado',
  'abonné', 'abonné(e)', 'abonnés', 'abonnements', "s'abonner", 'suivre', 'suivi(e)', 'supprimer', 'retirer', 'demandé', 'vérifié',
  'gefolgt', 'folgen', 'follower', 'entfernen', 'nachricht', 'angefragt', 'verifiziert',
  'seguindo', 'remover', 'mensagem', 'solicitado(a)',
  'segui', 'seguiti', 'rimuovi', 'messaggio', 'richiesta inviata', 'verificato',
  'takip', 'takiptesin', 'takip et', 'kaldır', 'mesaj', 'istendi',
  'volgend', 'volgen', 'verwijderen', 'bericht', 'aangevraagd'
]);

// -------------------------------------------------------------
// DOM Elements Selection
// -------------------------------------------------------------
const elements = {
  html: document.documentElement,
  themeToggle: document.getElementById('theme-toggle'),
  sunIcon: document.getElementById('sun-icon'),
  moonIcon: document.getElementById('moon-icon'),
  themeToggleInMenu: document.getElementById('theme-toggle-in-menu'),
  menuSunIcon: document.getElementById('menu-sun-icon'),
  menuMoonIcon: document.getElementById('menu-moon-icon'),
  menuThemeText: document.getElementById('menu-theme-text'),
  landingThemeToggle: document.getElementById('landing-theme-toggle'),
  landingSunIcon: document.getElementById('landing-sun-icon'),
  landingMoonIcon: document.getElementById('landing-moon-icon'),
  landingThemeText: document.getElementById('landing-theme-text'),

  // Following list elements
  inputFollowing: document.getElementById('input-following'),
  clearFollowing: document.getElementById('clear-following'),
  followingCount: document.getElementById('following-count'),

  // Followers list elements
  inputFollowers: document.getElementById('input-followers'),
  clearFollowers: document.getElementById('clear-followers'),
  followersCount: document.getElementById('followers-count'),

  // Unfollowers (Results) elements
  unfollowersCount: document.getElementById('unfollowers-count'),
  searchUnfollowers: document.getElementById('search-unfollowers'),
  listUnfollowers: document.getElementById('list-unfollowers'),
  emptyState: document.getElementById('unfollowers-empty-state'),
  togglePreviewUnfollowed: document.getElementById('toggle-preview-unfollowed'),
  listUnfollowed: document.getElementById('list-unfollowed'),
  togglePreviewStarred: document.getElementById('toggle-preview-starred'),
  listStarred: document.getElementById('list-starred'),

  // Instagram Account Management elements
  accountMgmtRow: document.getElementById('account-mgmt-row'),
  accountChipsList: document.getElementById('account-chips-list'),
  btnAddAccount: document.getElementById('btn-add-account'),
  accountModalOverlay: document.getElementById('account-modal-overlay'),
  accountModalTitle: document.getElementById('account-modal-title'),
  accountUsernameInput: document.getElementById('account-username-input'),
  btnModalDelete: document.getElementById('btn-modal-delete'),
  btnModalSave: document.getElementById('btn-modal-save'),
  btnModalClose: document.getElementById('btn-modal-close'),
  accountModalOriginalCaption: document.getElementById('account-modal-original-caption'),

  // Auth & Cloud Sync DOM elements
  authBtn: document.getElementById('auth-btn'),
  userBadge: document.getElementById('user-badge'),
  authDropdown: document.getElementById('auth-dropdown'),
  authConfigWarning: document.getElementById('auth-config-warning'),
  authProfileView: document.getElementById('auth-profile-view'),
  authFormView: document.getElementById('auth-form-view'),
  tabLogin: document.getElementById('tab-login'),
  tabSignup: document.getElementById('tab-signup'),
  authForm: document.getElementById('auth-form'),
  authEmail: document.getElementById('auth-email'),
  authPassword: document.getElementById('auth-password'),
  authSubmitBtn: document.getElementById('btn-auth-submit'),
  btnForgotPassword: document.getElementById('btn-forgot-password'),
  authErrorMsg: document.getElementById('auth-error-msg'),
  authSuccessMsg: document.getElementById('auth-success-msg'),
  authUserEmail: document.getElementById('auth-user-email'),
  btnLogout: document.getElementById('btn-logout'),
  importFilesInput: document.getElementById('import-files-input'),
  importFolderInput: document.getElementById('import-folder-input'),
  addAccountDropdownMenu: document.getElementById('add-account-dropdown-menu'),
  btnUploadFiles: document.getElementById('btn-upload-files'),
  btnUploadFolder: document.getElementById('btn-upload-folder'),
  btnInstructionsInfo: document.getElementById('btn-instructions-info'),
  btnEmptyInstructions: document.getElementById('btn-empty-instructions'),
  instructionsModalOverlay: document.getElementById('instructions-modal-overlay'),
  btnInstructionsModalClose: document.getElementById('btn-instructions-modal-close'),
  btnInstructionsPrev: document.getElementById('btn-instructions-prev'),
  btnInstructionsNext: document.getElementById('btn-instructions-next'),
  btnInstructionsBack: document.getElementById('btn-instructions-back'),
  instructionsNavIndicator: document.getElementById('instructions-nav-indicator'),

  appGrid: document.querySelector('.app-grid'),
  appContainer: document.querySelector('.app-container')
};

// Original home of the live app grid inside the landing page's preview
// section, so it can be moved back there when the user logs out.
const appGridLandingHome = elements.appGrid ? elements.appGrid.parentElement : null;

// -------------------------------------------------------------
// Theme Management (Light/Dark)
// -------------------------------------------------------------
// Settings kept in the cloud with the rest (see pushToCloud).
// drive_*: the google drive connection (features.js) — on or off, the
// exports already brought in, and when it was last synced.
const CLOUD_PREFS = ['theme', 'theme_at', 'list3_sort', 'list3_view', 'stats_sub', 'results_sub', 'mobile_list', 'drive_on', 'drive_seen', 'drive_checked', 'drive_email', 'auto_open', 'drive_repaired'];
function applyCloudPrefs(prefs) {
  // The light/dark choice: whichever was picked last wins — this device's
  // or the cloud's. The cloud's copy can be behind (a reload right after
  // switching, before the change had been uploaded), and applying it
  // anyway flipped the page back to the old theme on every reload.
  const cloudTheme = prefs.theme === 'dark' || prefs.theme === 'light' ? prefs.theme : null;
  const cloudAt = Number(prefs.theme_at) || 0;
  const localTheme = storageGet('theme');
  const localAt = Number(storageGet('theme_at')) || 0;
  const takeCloudTheme = cloudTheme && (!localTheme || cloudAt > localAt);
  CLOUD_PREFS.forEach(k => {
    if (k === 'theme' || k === 'theme_at') return;
    if (mergingCloud && touched.has(k)) return; // (picked here since the last save: this device's, the merge keeps it)
    if (typeof prefs[k] === 'string') storageSet(k, prefs[k]);
    // (removed on another device — google drive's remove: kept here, the next
    // upload put it back, and a new drive skipped the first sync's limit)
    // (only when it says so — null: a key it doesn't have at all may be one
    // an older copy of the app doesn't know, and it removed it everywhere)
    else if (prefs[k] === null) storageRemove(k);
  });
  if (takeCloudTheme) {
    storageSet('theme', cloudTheme);
    if (cloudAt) storageSet('theme_at', String(cloudAt));
    setTheme(cloudTheme);
  } else if (localTheme && (localTheme !== cloudTheme || localAt !== cloudAt)) {
    setTimeout(() => pushToCloud(), 0); // the cloud catches up with this device's newer pick
  }
  if (window.igFeatures && typeof prefs.list3_view === 'string' && typeof window.igFeatures.showView === 'function') {
    try { window.igFeatures.showView(prefs.list3_view); } catch (e) {}
  }
  if (window.igFeatures && typeof prefs.mobile_list === 'string' && typeof window.igFeatures.showMobileList === 'function') {
    try { window.igFeatures.showMobileList(prefs.mobile_list, false); } catch (e) {}
  }
  if (window.igFeatures && window.igFeatures.applyPrefs) window.igFeatures.applyPrefs(); // (sort, stats / results tabs)
  const autoOpen = document.getElementById('auto-open-toggle');
  if (autoOpen) autoOpen.checked = storageGet('auto_open') === '1';
}

function initTheme() {
  const savedTheme = storageGet('theme');
  const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  const activeTheme = savedTheme || (prefersDark ? 'dark' : 'light');
  
  setTheme(activeTheme);
  
  // Listen to system changes
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', (e) => {
    if (!storageGet('theme')) {
      setTheme(e.matches ? 'dark' : 'light');
    }
  });

  const toggleTheme = () => {
    const currentTheme = elements.html.getAttribute('data-theme');
    const newTheme = currentTheme === 'dark' ? 'light' : 'dark';
    storageSet('theme', newTheme);
    storageSet('theme_at', String(Date.now()));
    // (the setting lives in the cloud — in a moment: this device keeps it too,
    // so a switch and back needn't upload the whole row twice)
    pushToCloud({ slow: true });
    setTheme(newTheme);
  };

  if (elements.themeToggle) {
    elements.themeToggle.addEventListener('click', toggleTheme);
  }
  if (elements.themeToggleInMenu) {
    elements.themeToggleInMenu.addEventListener('click', toggleTheme);
  }
  if (elements.landingThemeToggle) {
    elements.landingThemeToggle.addEventListener('click', toggleTheme);
  }
}

function setTheme(theme) {
  // A switch once the page is up eases every colour across (theme-fade,
  // style.css — the financial dashboard's); the first one, as it opens, doesn't
  const root = elements.html;
  // (never with the phone's Reduce Motion on: straight to the new colours)
  const still = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  if (!still && document.readyState === 'complete' && root.getAttribute('data-theme') && root.getAttribute('data-theme') !== theme) {
    // (rows nobody can see change at once: a long list draws sixty rows, some
    // fifty of them below its box's foot, and every one of their colours
    // eased too — two thousand elements a frame, the switch at six frames a
    // second with a big account)
    document.querySelectorAll('.theme-still').forEach(r => r.classList.remove('theme-still'));
    try {
      const vh = window.innerHeight, vw = window.innerWidth;
      const boxes = new Map();
      document.querySelectorAll('.user-row, .parsed-item').forEach(r => {
        const b = r.getBoundingClientRect();
        let seen = (b.width || b.height) && b.bottom > 0 && b.top < vh && b.right > 0 && b.left < vw;
        if (seen && r.parentElement) {
          let box = boxes.get(r.parentElement);
          if (!box) boxes.set(r.parentElement, box = r.parentElement.getBoundingClientRect());
          seen = b.bottom > box.top && b.top < box.bottom;
        }
        if (!seen) r.classList.add('theme-still');
      });
    } catch (e) {}
    root.classList.add('theme-fade');
    clearTimeout(root._themeTimer);
    root._themeTimer = setTimeout(() => { root.classList.remove('theme-fade'); document.querySelectorAll('.theme-still').forEach(r => r.classList.remove('theme-still')); }, 1600) // (a second: colours handed down from one that's still easing ease after it — a link in a row snapped once it ended at 500ms);
  }
  // The theme buttons' own icon and word cross over too (the colours eased,
  // but "dark" turned to "light" and the moon to the sun in one frame): the
  // old ones fade out where they were, the new ones in.
  const crossing = root.classList.contains('theme-fade') && typeof Element.prototype.animate === 'function';
  const olds = [];
  if (crossing) {
    document.querySelectorAll('#theme-toggle-in-menu, #landing-theme-toggle').forEach(btn => {
      if (!btn.getClientRects().length) return;
      const box = btn.getBoundingClientRect();
      [...btn.children].forEach(c => {
        if (c.classList.contains('theme-ghost') || !c.getClientRects().length) return;
        const r = c.getBoundingClientRect();
        const g = c.cloneNode(true);
        g.setAttribute('class', (c.tagName.toLowerCase() === 'svg' ? 'theme-icon ' : '') + 'theme-ghost');
        g.setAttribute('aria-hidden', 'true');
        Object.assign(g.style, { position: 'absolute', left: `${r.left - box.left - btn.clientLeft}px`, top: `${r.top - box.top - btn.clientTop}px`, width: `${r.width}px`, height: `${r.height}px`, margin: '0', pointerEvents: 'none', display: 'block' });
        olds.push([btn, g]);
      });
    });
  }
  elements.html.setAttribute('data-theme', theme);
  if (crossing) {
    const timing = { duration: 450, easing: 'cubic-bezier(0.4, 0, 0.2, 1)' };
    const done = new Set();
    olds.forEach(([btn, g]) => {
      btn.querySelectorAll('.theme-ghost').forEach(x => { if (!olds.some(o => o[1] === x)) x.remove(); }); // (a quick second tap: the first's leftovers go)
      if (getComputedStyle(btn).position === 'static') btn.style.position = 'relative';
      btn.appendChild(g);
      g.animate([{ opacity: 1 }, { opacity: 0 }], { ...timing, fill: 'forwards' }).finished.then(() => g.remove(), () => g.remove());
      if (done.has(btn)) return;
      done.add(btn);
      [...btn.children].forEach(c => { if (!c.classList.contains('theme-ghost') && c.getClientRects().length) c.animate([{ opacity: 0 }, { opacity: 1 }], timing); });
    });
  }
  document.querySelector('meta[name="color-scheme"]').setAttribute('content', theme);
  
  let themeColorMeta = document.getElementById('theme-color-meta');
  if (!themeColorMeta) {
    themeColorMeta = document.createElement('meta');
    themeColorMeta.name = 'theme-color';
    themeColorMeta.id = 'theme-color-meta';
    document.head.appendChild(themeColorMeta);
  }
  themeColorMeta.setAttribute('content', theme === 'dark' ? '#111513' : '#f4f5f3');
}

// Custom Site Pop-up Confirm & Alert Modal Helpers
// Popups fade out over 450ms (the list 3 slide) and get .hidden (and any
// reset) as that ends, at 450ms (the financial dashboard's timing).
// Reopening one inside that window used to let the old close's timer fire
// afterwards and hide the freshly opened popup (and, for the account
// modal, forget which account was being edited). Opening now cancels any
// pending hide for that popup.
const pendingOverlayHides = new WeakMap();
function scheduleOverlayHide(overlay, fn, delay = ROW_MOTION_MS) {
  cancelOverlayHide(overlay);
  overlay._showToken = null; // closed before it finished opening: stay closed
  // (a closing window keeps no keyboard focus: a second Enter while it faded ran its action again)
  try { if (overlay.contains(document.activeElement)) document.activeElement.blur(); } catch (e) {}
  pendingOverlayHides.set(overlay, setTimeout(() => {
    pendingOverlayHides.delete(overlay);
    fn();
  }, delay));
}
function cancelOverlayHide(overlay) {
  const timer = pendingOverlayHides.get(overlay);
  if (timer) {
    clearTimeout(timer);
    pendingOverlayHides.delete(overlay);
  }
}

// Shows a pop-up (.modal-overlay) with the same enter animation as the
// submenus. Its hidden starting state is committed first: showing it and
// starting the animation in the same frame let Safari skip straight to the
// end, so pop-ups often just appeared.
// Every tab switcher in the app (list 3's views, the changes tabs, the
// instructions steps, log in / sign up) moves its content the same way: a
// sideways slide on the list 3 slide's timing (450ms, the instructions
// window's open/close), with a soft fade on the same timing so they move
// as one.
// A page slide: both pages stay (nearly) solid and move edge to edge on an
// even ease, so the slide itself is what you see. (Fading them out
// and in, on a fast-start curve, read as the new page snapping in.) Only a
// light dim on the way out and back up on the way in.
// (mid-push the two panes keep a gap between them, never touching: the dashboard's, twice its 12px spacing)
const PANE_GAP = 24;
window.PANE_GAP = PANE_GAP;
const TAB_MOTION = {
  in: { duration: 450, easing: 'cubic-bezier(0.4, 0, 0.2, 1)' }
};
TAB_MOTION.out = TAB_MOTION.in;
// What a pane being pushed dims to on its way (the dashboard's 35%). On a
// touch screen it stays as it is: a pane fading while it slides is drawn
// off screen whole on every frame on an iPhone (it holds layers of its own —
// the gliding names, the highlight), and the push ran at a low frame rate
// there while a Mac's was smooth (the owner's, Nov 27, 2026: "it feels low
// fps on mobile but fast on mac"). Transform alone, it's only moved.
const PUSH_DIM = window.matchMedia && window.matchMedia('(hover: none) and (pointer: coarse)').matches ? 1 : 0.35;
window.PUSH_DIM = PUSH_DIM;
TAB_MOTION.slide = TAB_MOTION.in; // (older name, kept for callers)
function tabSlideOut(el, dx) {
  return el.animate([
    { transform: 'translateX(0)', opacity: 1 },
    { transform: `translateX(${dx}px)`, opacity: PUSH_DIM }
  ], { ...TAB_MOTION.in, fill: 'forwards' });
}
function tabSlideIn(el, dx) {
  return el.animate([
    { transform: `translateX(${dx}px)`, opacity: PUSH_DIM },
    { transform: 'translateX(0)', opacity: 1 }
  ], TAB_MOTION.in);
}
// A tab push taking over from one still under way starts at the speed
// things were already moving at, when they keep going the same way — begun
// from a standstill each time, the lists stopped dead at every tap and set
// off again (a hitch going through tabs one after the other; the owner's,
// Nov 11, 2026: "it feels laggy when swiping thru tabs or clicking thru
// tabs"). As a swipe's landing: the list 3 slide, its start raised to that
// speed — still 450ms, still cubic-bezier(0.4, …, 0.2, 1).
// slideSpeed: how fast el's own push is moving it right now (px a ms,
// signed) — read before its animations are cancelled.
function slideSpeed(el) {
  let v = 0;
  if (!el || typeof el.getAnimations !== 'function') return v;
  el.getAnimations().forEach(a => {
    try {
      if (a.playState !== 'running' || !a.effect || !a.effect.getKeyframes) return;
      const kf = a.effect.getKeyframes();
      if (kf.length !== 2 || !kf[0].transform || kf[0].transform === 'none') return;
      const px = (t) => { const m = /translate(?:X|3d)?\(\s*(-?[\d.]+)px/.exec(t || ''); return m ? +m[1] : 0; };
      const timing = a.effect.getTiming(), D = +timing.duration || 0, at = (+a.currentTime || 0) / D;
      const m = /cubic-bezier\(([^)]+)\)/.exec(timing.easing || '');
      if (!D || !(at > 0 && at < 1) || !m) return;
      const [x1, y1, x2, y2] = m[1].split(',').map(Number);
      const ease = cubicBezierEasing(x1, y1, x2, y2), lo = Math.max(0, at - 0.01), hi = Math.min(1, at + 0.01);
      v = (px(kf[1].transform) - px(kf[0].transform)) * (ease(hi) - ease(lo)) / (hi - lo) / D;
    } catch (e) {}
  });
  return v;
}
// slideTiming: the push's timing for a trip of `dist` px begun at `v` px a ms.
function slideTiming(dist, v = 0) {
  const D = TAB_MOTION.in.duration;
  if (!v || !dist || Math.sign(v) !== Math.sign(dist)) return { duration: D, easing: TAB_MOTION.in.easing };
  const y1 = Math.min(1, 0.4 * Math.abs(v) * D / Math.abs(dist));
  return { duration: D, easing: `cubic-bezier(0.4, ${y1.toFixed(3)}, 0.2, 1)` };
}
window.slideSpeed = slideSpeed;
window.slideTiming = slideTiming;
window.TAB_MOTION = TAB_MOTION;
window.tabSlideOut = tabSlideOut;
window.tabSlideIn = tabSlideIn;

// "1 day", "3 days": words spelled out, never "3d".
function plural(n, word) {
  return `${fmtNum(n)} ${word}${n === 1 ? '' : 's'}`;
}
// Numbers as the dashboard writes them: thousands separated ("1,234"), and
// read back the same way.
// (one formatter, made once: toLocaleString built a new one every call, and
// counters call this every frame)
const numFormat = new Intl.NumberFormat('en-US');
function fmtNum(n) {
  return numFormat.format(Number(n));
}
function readNum(text) {
  return parseInt(String(text == null ? '' : text).replace(/,/g, ''), 10);
}

// iPhone Safari colors the strip at the top of the screen (behind the
// clock) from the fixed element at the page's top edge, but only looks
// again when a fixed element is added or removed — not when one fades in.
// A pop-up's backdrop is added while still invisible, so Safari skipped it
// and kept the home page's blur up there until something else made it
// look (about a second later). Adding and removing an empty fixed box makes
// it look again: once the backdrop is visible enough to count, and when
// each fade ends.
// The phone's top bar (theme-color: the page's own colour) dimmed with the
// page while a window on its backdrop is on screen, and back the moment it
// closes — never a bright strip over a dimmed page, never left grey after
// (the dashboard's paintTopBar, Nov 2, 2026).
function paintTopBar() {
  const meta = document.getElementById('theme-color-meta');
  if (!meta) return;
  const dark = document.documentElement.getAttribute('data-theme') === 'dark';
  const dim = [...document.querySelectorAll('.modal-overlay.show, .love-overlay.show')].some(o => !o.classList.contains('hidden'));
  const color = dim ? (dark ? '#090b0a' : '#7a7a79') : (dark ? '#111513' : '#f4f5f3'); // (the backdrop: 50% black over the page)
  if (meta.getAttribute('content') !== color) meta.setAttribute('content', color);
}
(function watchTopBar() {
  if (typeof MutationObserver !== 'function') return;
  const watched = new WeakSet();
  const onClass = new MutationObserver(paintTopBar);
  const watch = () => document.querySelectorAll('.modal-overlay, .love-overlay').forEach(o => {
    if (watched.has(o)) return;
    watched.add(o);
    onClass.observe(o, { attributes: true, attributeFilter: ['class'] });
  });
  const start = () => {
    watch();
    // (windows made later — saved imports, export — are added to the page's body)
    new MutationObserver(() => { watch(); paintTopBar(); }).observe(document.body, { childList: true });
    new MutationObserver(paintTopBar).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    paintTopBar();
  };
  if (document.body) start(); else document.addEventListener('DOMContentLoaded', start);
})();
function resampleTopEdge() {
  const probe = document.createElement('div');
  probe.style.cssText = 'position:fixed;top:0;left:0;width:0;height:0;pointer-events:none';
  document.body.appendChild(probe);
  requestAnimationFrame(() => requestAnimationFrame(() => probe.remove()));
}
document.addEventListener('transitionrun', (e) => {
  if (e.propertyName !== 'opacity' || !e.target.matches('.modal-overlay, .love-overlay')) return;
  [100, 200].forEach(ms => setTimeout(resampleTopEdge, ms));
});
document.addEventListener('transitionend', (e) => {
  if (e.propertyName === 'opacity' && e.target.matches('.modal-overlay, .love-overlay')) resampleTopEdge();
});

function showModalOverlay(overlay) {
  cancelOverlayHide(overlay);
  overlay.classList.remove('hidden');
  void overlay.offsetWidth;
  // Drawn once invisible first, then faded in: a first open (building the
  // window, its pictures, the blur) used to eat the fade's first frames,
  // so it looked like a snap.
  const token = (overlay._showToken = {});
  overlay._shownAt = Date.now();
  // (taps caught from the start: in the two frames before .show, a second
  // tap went through to the page and opened another window over it)
  overlay.style.pointerEvents = 'auto';
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if (overlay._showToken === token) overlay.style.pointerEvents = '';
    if (overlay._showToken === token && !overlay.classList.contains('hidden')) overlay.classList.add('show');
  }));
}

// A double-click's second click, landing on a window's backdrop as it comes
// in, isn't a tap outside: the window (export, saved imports, a reset's
// confirm) closed again at once.
document.addEventListener('click', (e) => {
  const o = e.target;
  if (o && o.classList && o.classList.contains('modal-overlay') && o._shownAt && Date.now() - o._shownAt < 500) {
    e.stopPropagation(); e.preventDefault();
  }
}, true);

// Tab stays inside the window on top (it walked on through the page behind
// it, and Enter there started select mode under an open window).
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Tab') return;
  const open = [...document.querySelectorAll('.modal-overlay.show, .love-overlay.show')]; // (the love note too: Tab walked the page behind it)
  if (!open.length) return;
  const top = open.reduce((a, b) => ((+getComputedStyle(b).zIndex || 0) >= (+getComputedStyle(a).zIndex || 0) ? b : a));
  const items = [...top.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')]
    .filter(el => !el.disabled && !el.closest('[inert]') && el.getClientRects().length);
  if (!items.length) { e.preventDefault(); return; }
  const first = items[0], last = items[items.length - 1];
  const inside = top.contains(document.activeElement);
  if (!inside || (e.shiftKey && document.activeElement === first) || (!e.shiftKey && document.activeElement === last)) {
    e.preventDefault();
    (e.shiftKey ? last : first).focus();
  }
});

// With `field` ({ value, placeholder }), the pop-up also has a text box,
// and resolves to what's typed in it (null when cancelled) — the app's own
// version of the browser's prompt().
// One at a time: a second asked while one is up waits its turn (it took
// over the same window, and one tap answered both — "open the next
// profiles?" also said yes to a "reset starred list?" left open)
let confirmChain = Promise.resolve();
function showSiteConfirm(...args) {
  const run = confirmChain.then(() => showSiteConfirmNow(...args));
  confirmChain = run.catch(() => {});
  return run;
}
function showSiteConfirmNow(title, message, confirmText = 'confirm', cancelText = 'cancel', field = null) {
  return new Promise((resolve) => {
    const overlay = document.getElementById('confirm-modal-overlay');
    const titleEl = document.getElementById('confirm-modal-title');
    const msgEl = document.getElementById('confirm-modal-msg');
    const cancelBtn = document.getElementById('btn-confirm-cancel');
    const okBtn = document.getElementById('btn-confirm-ok');
    const closeBtn = document.getElementById('btn-confirm-close');

    if (!overlay || !titleEl || !msgEl || !okBtn) {
      resolve(field ? window.prompt(message, field.value || '') : window.confirm(message));
      return;
    }
    const inputGroup = document.getElementById('confirm-modal-field');
    const input = document.getElementById('confirm-modal-input');
    if (inputGroup && input) {
      inputGroup.classList.toggle('hidden', !field);
      input.value = field ? field.value || '' : '';
      input.placeholder = field ? field.placeholder || '' : '';
      input.type = field && field.type ? field.type : 'text'; // ('password': a new password, hidden as it's typed)
      // (its name for a screen reader is what it asks for — the new
      // password's field was read out as "instagram username" — and a
      // new password is offered to the device's password keeper)
      const pw = input.type === 'password';
      input.setAttribute('aria-label', ((field && field.placeholder) || '@username').replace(/^@/, 'instagram '));
      input.setAttribute('autocomplete', pw ? 'new-password' : 'off');
      if (pw) { input.removeAttribute('data-lpignore'); input.removeAttribute('data-1p-ignore'); }
      else { input.setAttribute('data-lpignore', 'true'); input.setAttribute('data-1p-ignore', 'true'); }
    }

    titleEl.textContent = title.toLowerCase();
    msgEl.textContent = (message || '').toLowerCase();
    // (a question that says it all in its title has no message under it)
    if (msgEl.parentElement) msgEl.parentElement.classList.toggle('hidden', !message);
    okBtn.textContent = confirmText.toLowerCase();
    okBtn.classList.toggle('confirm-neutral', !/^(reset|delete|remove|clear)/i.test(confirmText));

    if (cancelText) {
      cancelBtn.style.display = 'inline-flex';
      cancelBtn.textContent = cancelText.toLowerCase();
    } else {
      cancelBtn.style.display = 'none';
    }

    overlay.classList.remove('fade-out-bounce');
    showModalOverlay(overlay);
    // The button that opened it kept the focus behind it, so Enter (or
    // space) clicked that button again and stacked a second pop-up.
    if (document.activeElement && !overlay.contains(document.activeElement) && typeof document.activeElement.blur === 'function') {
      document.activeElement.blur();
    }
    if (field && input) setTimeout(() => { input.focus(); input.select(); }, 50);

    // Escape cancels and Enter confirms, like the app's other pop-ups.
    function onKey(e) {
      if (e.key === 'Escape' || e.key === 'Esc') {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (!(field && field.stay)) onCancel(); // (a window that mustn't be lost by accident: its cancel only)
      } else if (e.key === 'Enter' && (field ? e.target === input : !overlay.contains(e.target) || !(e.target.closest && e.target.closest('button, a, input, textarea')))) {
        e.preventDefault();
        e.stopImmediatePropagation();
        onOk();
      }
    }
    document.addEventListener('keydown', onKey, true);

    function cleanup() {
      document.removeEventListener('keydown', onKey, true);
      if (field && input) input.blur();
      overlay.classList.add('fade-out-bounce');
      overlay.classList.remove('show');
      scheduleOverlayHide(overlay, () => {
        overlay.classList.add('hidden');
        overlay.classList.remove('fade-out-bounce');
      });
      okBtn.removeEventListener('click', onOk);
      if (cancelBtn) cancelBtn.removeEventListener('click', onCancel);
      if (closeBtn) closeBtn.removeEventListener('click', onCancel);
      overlay.removeEventListener('click', onOverlayClick);
    }

    // (a typed password doesn't stay behind in the closed window's field)
    const forget = () => { if (field && input && input.type === 'password') input.value = ''; };

    function onOk() {
      const answer = field ? (input ? input.value : '') : true;
      cleanup();
      forget();
      resolve(answer);
    }

    function onCancel() {
      cleanup();
      forget();
      resolve(field ? null : false);
    }

    function onOverlayClick(e) {
      if (e.target === overlay && !(field && field.stay)) {
        onCancel();
      }
    }

    okBtn.addEventListener('click', onOk);
    if (cancelBtn) cancelBtn.addEventListener('click', onCancel);
    if (closeBtn) closeBtn.addEventListener('click', onCancel);
    overlay.addEventListener('click', onOverlayClick);
  });
}

function showSiteAlert(title, message) {
  return showSiteConfirm(title, message, 'ok', null);
}

// -------------------------------------------------------------
// Date Formatting Helpers
// -------------------------------------------------------------
function formatDate(dateVal) {
  if (!dateVal) return '';
  
  let date = dateVal;
  if (typeof dateVal === 'string' || typeof dateVal === 'number') {
    date = new Date(dateVal);
  }
  
  if (isNaN(date.getTime())) {
    return '';
  }

  const formatted = new Intl.DateTimeFormat('en-US', {
    month: 'long',
    day: 'numeric',
    year: 'numeric'
  }).format(date);
  return formatted.toLowerCase();
}

// -------------------------------------------------------------
// Parsing Core Logic
// -------------------------------------------------------------

/**
 * Normalizes a username for accurate set comparisons.
 */
// Usernames, names and profile links come from imported files (and from
// cloud/localStorage copies of them), so they're untrusted: always escape
// them before putting them in HTML, and only ever link/open real Instagram
// profile URLs. A crafted "export" could otherwise inject markup that runs
// as script (e.g. a username like <img onerror=...>) or a javascript: link.
function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const INSTAGRAM_URL_PATTERN = /^https?:\/\/(www\.)?instagram\.com\/[^\s"'<>]*$/i;

function safeProfileUrl(user) {
  const url = user && typeof user.profileUrl === 'string' ? user.profileUrl.trim() : '';
  if (INSTAGRAM_URL_PATTERN.test(url)) return url;
  const name = String((user && (user.originalUsername || user.username)) || '').replace(/^@+/, '');
  return `https://www.instagram.com/${encodeURIComponent(name)}/`;
}

// What's typed in a search box: lowercase, without the "@" the usernames
// are shown with (searching "@name" found nothing).
// (a profile link pasted in is its username: it found nothing)
function searchQuery(input) {
  if (!input) return '';
  const typed = input.value.trim().toLowerCase();
  const link = /^(?:https?:\/\/)?(?:[a-z0-9-]+\.)*instagram\.com\/(?:_u\/)?([a-z0-9._]{1,30})\/?(?:[?#].*)?$/.exec(typed);
  return (link ? link[1] : typed).replace(/^@+/, '');
}

function normalizeUsername(username) {
  if (!username) return '';
  return username.replace(/^@/, '').trim().toLowerCase();
}

/**
 * Validates whether a token matches Instagram's username criteria.
 */
// List 1 or 2's box written with a whole list: its search is emptied first
// (a query left in it said one thing while the box showed everyone).
function setListBox(kind, users) {
  const search = document.getElementById(`search-${kind}`);
  if (search) search.value = '';
  const box = kind === 'following' ? elements.inputFollowing : elements.inputFollowers;
  if (!box) return;
  box.placeholder = 'enter usernames';
  box.value = users.map(u => `@${u.originalUsername || u.username}`).join('\n');
}

function isValidUsername(str) {
  // Instagram usernames: 1-30 chars, letters, numbers, underscores, periods.
  // (never only dots: "." and ".." aren't anyone's, and as an account they made a saved import's path leave its folder)
  return /^[a-zA-Z0-9._]{1,30}$/.test(str) && !/^\.+$/.test(str);
}

/**
 * Attempts to parse text content as JSON and extract user entries recursively.
 */
// "https://www.instagram.com/_u/name/" or "/name" -> "name" (null if none).
// A username as given in a file ("@name" or "name"), or null when it isn't
// one (a JSON file could hold anything there).
function cleanUsername(value) {
  const name = typeof value === 'string' ? value.trim().replace(/^@+/, '') : '';
  return isValidUsername(name) ? name : null;
}

// An account's name as an export file gives it: a real username, lowercased
// as a typed one is — anything else (any text was taken, "__demo__" made a
// real account the app took for the demo) is no name, and the app asks.
function accountNameFromFile(value) {
  const name = cleanUsername(value);
  return name && name.toLowerCase() !== DEMO_ID ? name.toLowerCase() : null;
}

// Instagram pages that aren't profiles (instagram.com/explore, …).
const NON_PROFILE_PATHS = new Set(['accounts', 'explore', 'p', 'reel', 'reels', 'stories', 'direct', 'about', 'legal', 'developer', 'tv', 'web', 'privacy', 'help', 'session', 'challenge', 'emails', 'oauth', 'terms', 'directory', 'download']);
// Whether a link in an HTML export is a profile: instagram.com (not
// help.instagram.com and the like) with just the username (or _u/name).
// Footer links ("help", "privacy") were read as followed accounts.
function isProfileHref(href) {
  if (/^\/[A-Za-z0-9._]+\/?$/.test(href)) return true;
  let url;
  try { url = new URL(href); } catch (e) { return false; }
  if (!/^(www\.)?instagram\.com$/i.test(url.hostname)) return false;
  const parts = url.pathname.split('/').filter(Boolean);
  if (parts[0] === '_u') parts.shift();
  return parts.length === 1 && isValidUsername(parts[0]) && !NON_PROFILE_PATHS.has(parts[0].toLowerCase());
}

function usernameFromProfileHref(href) {
  if (typeof href !== 'string' || !href) return null;
  let path = href;
  try { path = new URL(href, 'https://www.instagram.com').pathname; } catch (e) { /* use as-is */ }
  const parts = path.split('/').filter(Boolean).filter(part => part !== '_u');
  const name = parts[0] || '';
  return /^[A-Za-z0-9._]{1,30}$/.test(name) ? name : null;
}

function parseJSON(text) {
  try {
    const data = JSON.parse(text);
    const results = [];
    
    // Recursive scanner to find objects matching Instagram relationships structure
    function scan(obj) {
      if (!obj || typeof obj !== 'object') return;
      
      // Look for entries containing values like href and value
      if (obj.value && typeof obj.href === 'string' && obj.href && (obj.href.includes('instagram.com') || obj.href.startsWith('/'))) {
        // Not a profile (a hashtag's page, say): not an account.
        const username = isProfileHref(obj.href) ? cleanUsername(obj.value) : null;
        if (!username) return;
        const timestamp = exportDate(obj.timestamp);
        results.push({
          username: normalizeUsername(username),
          originalUsername: username,
          fullName: '',
          timestamp: timestamp,
          profileUrl: obj.href.startsWith('/') ? `https://www.instagram.com${obj.href}` : obj.href
        });
        return;
      }
      
      // Look for relationship lists containing string_list_data. Older
      // exports put the username in each item's `value`; newer ones (e.g.
      // following.json) leave it out and give it as the entry's `title`,
      // or only in the profile link.
      if (Array.isArray(obj.string_list_data)) {
        obj.string_list_data.forEach(item => {
          if (item && typeof item.href === 'string' && item.href && !isProfileHref(item.href)) return; // a hashtag's page, say
          const username = cleanUsername(item && item.value) || cleanUsername(obj.title) || usernameFromProfileHref(item && item.href);
          if (username) {
            const timestamp = exportDate(item && item.timestamp);
            results.push({
              username: normalizeUsername(username),
              originalUsername: username,
              fullName: '',
              timestamp: timestamp,
              profileUrl: (item && item.href) || `https://www.instagram.com/${username}/`
            });
          }
        });
        return;
      }

      // Recurse down arrays or nested objects
      if (Array.isArray(obj)) {
        obj.forEach(item => scan(item));
      } else {
        Object.keys(obj).forEach(key => scan(obj[key]));
      }
    }
    
    scan(data);
    return results.length > 0 ? results : null;
  } catch (e) {
    return null; // Not valid JSON
  }
}

// A follow date in an HTML export: "Jan 05, 2024", "5 Jan 2024", and the
// same in other languages ("ene 05, 2024", "5 janv. 2024", "05. Mär. 2024",
// "5 de jan de 2024"), or "2024-01-05". Read by its month's name, never
// Date.parse (it only knows English: a Spanish export lost every date).
const EXPORT_MONTHS = {
  jan: 0, ene: 0, janv: 0, gen: 0, ocak: 0, januari: 0, january: 0, enero: 0, janvier: 0, januar: 0, janeiro: 0, gennaio: 0,
  feb: 1, févr: 1, fev: 1, fév: 1, şub: 1, february: 1, febrero: 1, février: 1, februar: 1, fevereiro: 1, febbraio: 1, februari: 1,
  mar: 2, mär: 2, mrz: 2, mars: 2, mart: 2, march: 2, marzo: 2, märz: 2, março: 2, maart: 2, mrt: 2,
  apr: 3, abr: 3, avr: 3, nis: 3, april: 3, abril: 3, avril: 3, aprile: 3,
  may: 4, mai: 4, mag: 4, mayo: 4, maggio: 4, maio: 4, mei: 4, mayıs: 4,
  jun: 5, juin: 5, giu: 5, haz: 5, june: 5, junio: 5, juni: 5, junho: 5, giugno: 5,
  jul: 6, juil: 6, lug: 6, tem: 6, july: 6, julio: 6, juillet: 6, juli: 6, julho: 6, luglio: 6,
  aug: 7, ago: 7, août: 7, ağu: 7, august: 7, agosto: 7, augustus: 7,
  sep: 8, sept: 8, set: 8, eyl: 8, september: 8, septiembre: 8, septembre: 8, setembro: 8, settembre: 8,
  oct: 9, okt: 9, out: 9, ott: 9, eki: 9, october: 9, octubre: 9, octobre: 9, oktober: 9, outubro: 9, ottobre: 9,
  nov: 10, kas: 10, november: 10, noviembre: 10, novembre: 10, novembro: 10,
  dec: 11, dic: 11, déc: 11, dez: 11, ara: 11, december: 11, diciembre: 11, décembre: 11, dezember: 11, dezembro: 11, dicembre: 11
};
// An element's text with its pieces kept apart ("Date" "Jan 01, 2020",
// not "DateJan 01, 2020": textContent runs the cells together)
function spacedText(el) {
  const parts = [];
  const walk = (el.ownerDocument || document).createTreeWalker(el, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) parts.push(walk.currentNode.nodeValue);
  return parts.join(' ');
}
// The months' names in the other languages Instagram writes an export in
// (Russian, Polish, Arabic, Hindi, Indonesian …: every date of such an
// export was lost, and "oldest first" did nothing), asked of the browser
// once. A name two languages give to different months ("listopad": October
// in Croatian, November in Czech) is left out — no date rather than a wrong one.
let exportMonthsMore = null;
function moreExportMonths() {
  if (exportMonthsMore) return exportMonthsMore;
  const found = new Map(); // name -> month, or -1 when languages disagree
  const note = (raw, m) => {
    const key = String(raw || '').toLowerCase().replace(/[.\u0964\u0970]+$/, '').trim();
    if (key.length < 3 || /\d/.test(key) || /\s/.test(key)) return;
    if (EXPORT_MONTHS[key] !== undefined) return;
    found.set(key, found.has(key) && found.get(key) !== m ? -1 : m);
  };
  try {
    ['ru', 'uk', 'pl', 'id', 'ms', 'ar', 'hi', 'bn', 'fa', 'he', 'el', 'sv', 'da', 'nb', 'fi', 'cs', 'sk', 'hu', 'ro', 'bg', 'hr', 'sr', 'sl', 'ca', 'tl', 'th', 'ur', 'ta', 'te', 'mr', 'gu', 'pa', 'kn', 'ml', 'en', 'es', 'fr', 'de', 'pt', 'it', 'nl', 'tr'].forEach(loc => {
      for (let m = 0; m < 12; m++) {
        const day = new Date(Date.UTC(2021, m, 15));
        ['short', 'long'].forEach(width => {
          note(new Intl.DateTimeFormat(loc, { month: width, timeZone: 'UTC' }).format(day), m);
          const part = new Intl.DateTimeFormat(loc, { day: 'numeric', month: width, year: 'numeric', timeZone: 'UTC' }).formatToParts(day).find(p => p.type === 'month');
          if (part) note(part.value, m);
        });
      }
    });
  } catch (e) {}
  exportMonthsMore = {};
  found.forEach((m, key) => { if (m >= 0) exportMonthsMore[key] = m; });
  return exportMonthsMore;
}
function findExportDate(text) {
  if (!text) return null;
  // (Arabic, Persian, Hindi and Bengali digits as 0–9)
  text = String(text).replace(/[\u0660-\u0669\u06F0-\u06F9\u0966-\u096F\u09E6-\u09EF]/g, ch => { const c = ch.charCodeAt(0); return String(c - (c >= 0x09E6 ? 0x09E6 : c >= 0x0966 ? 0x0966 : c >= 0x06F0 ? 0x06F0 : 0x0660)); });
  const month = (word) => {
    const key = word.toLowerCase().replace(/[.\u0964\u0970]+$/, '');
    const known = EXPORT_MONTHS[key];
    return known !== undefined ? known : moreExportMonths()[key];
  };
  const at = (y, m, d) => {
    if (y > 2400 && y < 2700) y -= 543; // (a Thai export counts its years from the Buddha's)
    if (m === undefined || d < 1 || d > 31 || y < 2000 || y > 2100) return null;
    return new Date(y, m, d);
  };
  const name = '([\\p{L}\\p{M}]{3,14}[.\\u0964\\u0970]?)';
  let match;
  // ("not right after …": a look-behind where the browser has them — Safari
  // before 16.4 has none and threw here, so no dated export could be read —
  // and otherwise the start of the text or one character that isn't)
  const notAfter = (set, rest) => { try { return new RegExp(`(?<![${set}])${rest}`, 'gu'); } catch (e) { return new RegExp(`(?:^|[^${set}])${rest}`, 'gu'); } };
  const monthFirst = notAfter('\\p{L}', `${name}\\s+(\\d{1,2}),?\\s+(\\d{4})`);
  while ((match = monthFirst.exec(text))) { const d = at(+match[3], month(match[1]), +match[2]); if (d) return d; }
  const dayFirst = notAfter('\\d', `(\\d{1,2})\\.?\\s+(?:de\\s+)?${name}\\s+(?:de\\s+)?(\\d{4})`);
  while ((match = dayFirst.exec(text))) { const d = at(+match[3], month(match[2]), +match[1]); if (d) return d; }
  const iso = /(?:^|\D)(\d{4})-(\d{2})-(\d{2})(?!\d)/.exec(text);
  if (iso) return at(+iso[1], +iso[2] - 1, +iso[3]);
  // The year first, as Japanese, Chinese and Korean exports write it
  // ("2023年2月1日", "2023. 2. 1.", "2023/02/01"): never ambiguous. A date
  // of figures alone with its year last ("01.02.2023") is — day or month
  // first can't be told — and stays undated.
  // (standing by itself — after a space, with "年 月", ". " or "/" between —
  // never figures inside a username or a link: the block's text holds both,
  // and "@anna2023.05.12" with no date of its own was given that one)
  const ymd = /(?:^|\s)(\d{4})(?:\s*\u5E74\s*(\d{1,2})\s*\u6708\s*(\d{1,2})(?!\d)|\s*\uB144\s*(\d{1,2})\s*\uC6D4\s*(\d{1,2})(?!\d)|\.\s+(\d{1,2})\.\s+(\d{1,2})(?![\d\p{L}_/])|\/(\d{1,2})\/(\d{1,2})(?![\d\p{L}_/]))/u.exec(text);
  if (!ymd) return null;
  const mo = +(ymd[2] || ymd[4] || ymd[6] || ymd[8]), da = +(ymd[3] || ymd[5] || ymd[7] || ymd[9]);
  return mo >= 1 && mo <= 12 ? at(+ymd[1], mo - 1, da) : null;
}

/**
 * Parses text content as HTML and extracts user elements.
 */
function parseHTML(text) {
  if (!text || (!text.includes('<a') && !text.includes('<div') && !text.includes('<table'))) return null;
  
  const isPendingDoc = text.toLowerCase().includes('pending follow request') || text.toLowerCase().includes('pending_follow_requests');

  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(text, 'text/html');
    const results = [];
    const seenUsernames = new Set();
    // How many tables / links a block holds, counted once per block (counted
    // again for every entry, a big export took minutes)
    const counts = new Map();
    const countIn = (el, tag) => {
      const key = el;
      let c = counts.get(key);
      if (!c) { c = {}; counts.set(key, c); }
      if (c[tag] === undefined) c[tag] = el.getElementsByTagName(tag).length;
      return c[tag];
    };

    // 1. Try Meta HTML table format (like pending_follow_requests.html where usernames are in <td>)
    const tables = doc.querySelectorAll('table');
    tables.forEach(table => {
      let username = '';
      let fullName = '';
      const rows = table.querySelectorAll('tr');
      rows.forEach(row => {
        const cells = row.querySelectorAll('td');
        if (cells.length >= 2) {
          const labelText = cells[0].textContent.trim().toLowerCase();
          const valText = cells[1].textContent.trim();
          if (labelText === 'username' || labelText.includes('username')) {
            username = valText;
          } else if (labelText === 'name' || labelText.includes('name')) {
            fullName = valText;
          }
        }
      });

      if (username && isValidUsername(username) && !EXCLUDE_KEYWORDS.has(username.toLowerCase())) {
        const norm = normalizeUsername(username);
        if (!seenUsernames.has(norm)) {
          seenUsernames.add(norm);

          // Its own table first, then only blocks holding just this table:
          // one around every entry had their dates too (an entry took
          // another's), and reading it again for each one took minutes on
          // a big export.
          let timestamp = findExportDate(spacedText(table));
          let parent = table.parentElement;
          let searchCount = 0;
          while (!timestamp && parent && searchCount < 4 && countIn(parent, 'table') <= 1) {
            timestamp = findExportDate(spacedText(parent));
            parent = parent.parentElement;
            searchCount++;
          }

          results.push({
            username: norm,
            originalUsername: username,
            fullName: fullName,
            timestamp: timestamp,
            profileUrl: `https://www.instagram.com/${username}`,
            isPendingRequest: isPendingDoc
          });
        }
      }
    });

    // 2. Try anchor-based HTML format (traditional Instagram HTML exports)
    const anchors = doc.querySelectorAll('a');
    anchors.forEach(a => {
      const href = (a.getAttribute('href') || '').trim();
      // A link somewhere else (help pages, privacy, other sites) isn't a
      // username, whatever its text.
      if (href && href !== '#' && !isProfileHref(href)) return;
      if (href.includes('instagram.com/') || href.match(/^\/[a-zA-Z0-9._]+$/) || a.textContent.trim().match(/^[a-zA-Z0-9._]{1,30}$/)) {
        let username = a.textContent.trim();
        
        if (!username || username.includes(' ') || !isValidUsername(username)) {
          // (read from the link's path: "instagram.com/name/?hl=en" ended
          // in "?hl=en", and the account was dropped)
          const possibleUser = usernameFromProfileHref(href);
          if (possibleUser) {
            username = possibleUser;
          } else {
            return;
          }
        }
        
        // (a name with its own profile link is an account, even one called
        // "follower" or "posts": the button words are for pasted text)
        if (!(href && isProfileHref(href)) && EXCLUDE_KEYWORDS.has(username.toLowerCase())) return;
        const norm = normalizeUsername(username);
        if (seenUsernames.has(norm)) return;
        seenUsernames.add(norm);

        let timestamp = null;
        let parent = a.parentElement;
        let searchCount = 0;
        // Only this username's own block: one holding other links has their
        // dates too (a username without one took its neighbour's).
        while (!timestamp && parent && searchCount < 3 && countIn(parent, 'a') <= 1) {
          timestamp = findExportDate(spacedText(parent));
          parent = parent.parentElement;
          searchCount++;
        }

        results.push({
          username: norm,
          originalUsername: username,
          fullName: '',
          timestamp: timestamp,
          profileUrl: href.startsWith('/') ? `https://www.instagram.com${href}` : (href.includes('instagram.com') ? href : `https://www.instagram.com/${username}`),
          isPendingRequest: isPendingDoc
        });
      }
    });

    return results.length > 0 ? results : null;
  } catch (e) {
    return null;
  }
}

/**
 * Parses raw text line-by-line using a state-machine looking for username structures.
 */
function parseRawText(text) {
  // (a profile link is its username — "instagram.com/erin",
  // "https://www.instagram.com/dave/" — and a line of names with commas
  // between, or "@alice @bob", is each of them, when every one is a
  // username. Both were dropped.)
  // (a list's own marks aren't part of a name — "1. alice", "2) bob",
  // "- carol", "• dave", from a notes app — nor are characters no one can
  // see (a zero-width space copied along): each of those lines was dropped,
  // and taken out of the box. A semicolon between names is a comma.)
  const lines = text.split('\n')
    .map(line => line.replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '').trim() // (and the marks for text direction, copied along from a right-to-left page: "\u202ahal\u202c" was dropped)
     .replace(/^(?:[-*•‣◦]|\d{1,5}[.)])\s+(?=\S)/, '').replace(/\s*;\s*/g, ', ').replace(/,\s*$/, '')
      // (a name alone on its line with a full stop after it — the end of a
      // sentence it was copied from: no username ends in one. "bob." was
      // kept as its own account, and never matched "bob" in the other list)
      .replace(/^(@?[A-Za-z0-9._]*[A-Za-z0-9_])\.+$/, '$1'))
    .filter(line => line.length > 0)
    .flatMap(line => {
      // (the app's own links too: instagram.com/_u/name)
      const link = /^(https?:\/\/)?([a-z0-9-]+\.)*instagram\.com\/(?:_u\/)?([a-z0-9._]{1,30})\/?(\?.*)?$/i.exec(line);
      // (a page that isn't a profile — instagram.com/explore — is no one)
      if (link) return EXCLUDE_KEYWORDS.has(link[3].toLowerCase()) || NON_PROFILE_PATHS.has(link[3].toLowerCase()) ? [] : [link[3]];
      // (commas always; spaces only between names written with "@" — a
      // lowercase full name, "dan smith", is never two accounts)
      const bySpace = /^@\S+(\s+@\S+)+$/.test(line);
      if (line.includes(',') || bySpace) {
        const parts = line.split(line.includes(',') ? /\s*,\s*/ : /\s+/).map(p => p.replace(/^@+/, '')).filter(Boolean);
        // (a comma line with capitals only when it can't be a full name —
        // three names or more, or each one username-shaped (a dot, _ or a
        // digit): "Smith, John" and "Smith, J." are names, they became accounts)
        const usernameLike = bySpace || line === line.toLowerCase() || parts.length > 2 || parts.every(p => /[._\d]/.test(p));
        if (parts.length > 1 && usernameLike && parts.every(p => isValidUsername(p))) return parts;
      }
      return [line];
    });

  const results = [];
  let i = 0;
  
  while (i < lines.length) {
    let line = lines[i];

    // Clean lines like "@username" or "username's profile picture"
    // (a name written with its @ is an account, never a button's word — the
    // boxes hold "@posts" after an import, and the next edit dropped it)
    const hadAt = line.startsWith('@');
    if (hadAt) {
      line = line.substring(1);
    }
    const fromPicture = line.toLowerCase().endsWith("'s profile picture");
    if (fromPicture) {
      line = line.substring(0, line.length - 18).trim();
    }

    const cleanLower = line.toLowerCase();
    
    // Check if line looks like a valid username
    if (isValidUsername(line) && (hadAt || !EXCLUDE_KEYWORDS.has(cleanLower))) {
      let fullName = '';
      let timestamp = null;
      let advance = 1;

      // A copied list gives "name's profile picture" and then the name
      // again: the repeat is the same account, not another one.
      let j = i + 1;
      // (only after its picture's line: a name spelled like the username —
      // "marie", "Marie" — is the name)
      if (fromPicture && j < lines.length && lines[j].replace(/^@/, '').toLowerCase() === cleanLower) j++;
      // instagram.com's "·" between a name and its Follow button, and a
      // "Verified" line, come before the full name: never the name itself
      // (only the dot itself: a full name of just emoji — "💖" — was taken
      // for it, and the next account was read as that one's name)
      const isDot = (l) => /^[·•∙⋅]+$/.test(l); // (not a dash: a full name of just "—" took the next account's username as its name)
      const filler = (l) => isDot(l) || /^(verified|verificado|vérifié|verifiziert|verificato)$/i.test(l);
      let dotted = false;
      while (j < lines.length && filler(lines[j])) { if (isDot(lines[j])) dotted = true; j++; }
      // instagram.com's layout: "·", its Follow button, then the full name
      // and its Remove button
      if (dotted && j + 2 < lines.length + 1 && EXCLUDE_KEYWORDS.has((lines[j] || '').toLowerCase())
          && lines[j + 1] && !EXCLUDE_KEYWORDS.has(lines[j + 1].toLowerCase()) && !lines[j + 1].includes('@')
          && (!isValidUsername(lines[j + 1]) || EXCLUDE_KEYWORDS.has((lines[j + 2] || '').toLowerCase()))) {
        j++;
      }
      advance = j - i;

      // Lookahead at next 1-2 lines for names, dates, or buttons
      if (j < lines.length) {
        const nextLine = lines[j];
        const nextLower = nextLine.toLowerCase();
        const thirdLower = j + 1 < lines.length ? lines[j + 1].toLowerCase() : '';

        // If next line is not a standard button action, it's likely a Full Name:
        // one that isn't username-shaped, or a one-word one ("John") with a
        // button after it (it used to be read as an account of its own)
        if (!EXCLUDE_KEYWORDS.has(nextLower) && !nextLine.includes('/') && !nextLine.includes('@') &&
            (!isValidUsername(nextLine) || EXCLUDE_KEYWORDS.has(thirdLower))) {
          fullName = nextLine;
          advance = j - i + 1;

          // Look at second next line for action/dates
          if (EXCLUDE_KEYWORDS.has(thirdLower)) {
            advance = j - i + 2;
          }
        } else if (EXCLUDE_KEYWORDS.has(nextLower)) {
          advance = j - i + 1; // Skip buttons like "Following"
        }
      }

      results.push({
        username: normalizeUsername(line),
        originalUsername: line,
        fullName: fullName,
        timestamp: null, // Text copies rarely contain dates
        profileUrl: `https://www.instagram.com/${line}/`
      });

      i += advance;
    } else {
      i++;
    }
  }

  return results;
}

/**
 * Universal Entry Parser - automatically routes text to JSON, HTML, or raw text parser.
 */
function parseInput(text) {
  if (!text || text.trim() === '') return [];

  // 1. Try parsing JSON
  const jsonResults = parseJSON(text);
  if (jsonResults) return jsonResults;

  // 2. Try parsing HTML
  const htmlResults = parseHTML(text);
  if (htmlResults) return htmlResults;

  // 3. Fallback to smart line-by-line raw text parsing
  return parseRawText(text);
}

// -------------------------------------------------------------
// Comparison Mathematics & State Updates
// -------------------------------------------------------------

/**
 * Performs the core set difference math: NotFollowingBack = Following - Followers.
 */
let isSyncingFromCloud = false;

// Usernames taken off list 3 with its X (neither unfollowed nor starred):
// they stay off for good (kept with the account's data, in the cloud too) —
// they used to come straight back with the next sort, undo or edit. Only
// undo brings one back.
const dismissedKey = () => `hidden_users_${state.selectedAccountUsername ? state.selectedAccountUsername.toLowerCase() : '_global_'}`;
function dismissedUsernames() {
  try { return new Set(JSON.parse(storageGet(dismissedKey()) || '[]')); } catch (e) { return new Set(); }
}
function dismissUsername(username) {
  const set = dismissedUsernames();
  set.add(username);
  storageSet(dismissedKey(), JSON.stringify([...set]));
  pushToCloud(); // (kept only in memory before: every ✕ came back on the next reload)
}

// { animate: true } when list 1/2 were just edited or cleared by the user,
// so list 3's rows slide out/in/along instead of snapping (see
// updateResultsUI). Loads, imports and cloud syncs stay instant.
function calculateUnfollowers({ animate = false, matchRenames = false } = {}) {
  const followersSet = new Set(state.followers.map(user => user.username));
  const unfollowedSet = new Set(state.unfollowed.map(user => user.username));
  const starredSet = new Set(state.starred.map(user => user.username));
  
  // Math difference: filter out any 'following' users that are in the 'followers' set, unfollowed list, or starred list
  const dismissedSet = dismissedUsernames();
  state.unfollowers = state.following.filter(user => 
    !followersSet.has(user.username) && 
    !unfollowedSet.has(user.username) &&
    !starredSet.has(user.username) &&
    !dismissedSet.has(user.username)
  );
  
  updateResultsUI({ animate, matchRenames });
  updateUnfollowedUI();
  updateStarredUI();

  // Sync state changes with the cloud automatically
  if (!isSyncingFromCloud) {
    pushToCloud();
  } else cloudChangeGen++; // (a change all the same: a cloud reload on its way down is dropped for it)
}

// Every empty text ("no …") leaves the same way: a copy of it fades out
// right where it was (0.32s), laid over its box, while whatever replaces
// it comes in — instead of vanishing. (One fade for all of them; they
// come in with the same fade.)
const EMPTY_FADE = { duration: 450, easing: 'cubic-bezier(0.4, 0, 0.2, 1)' };
function fadeGhostOut(el) {
  const play = captureGhost(el);
  if (play) play();
}
// The copy, measured now (before anything around it changes); the
// returned function lays it over its old spot and fades it out — for a
// caller that redraws the host first (which would wipe a copy added now).
function captureGhost(el) {
  if (!el || !el.getClientRects().length || typeof el.animate !== 'function') return null;
  const host = el.closest('.results-container, .dropdown-menu, .saved-imports-list') || document.body;
  const hr = host.getBoundingClientRect(), r = el.getBoundingClientRect();
  const k = host.offsetWidth ? hr.width / host.offsetWidth : 1;
  const ghost = el.cloneNode(true);
  ghost.classList.remove('empty-enter');
  Object.assign(ghost.style, {
    position: 'absolute', inset: 'auto', margin: '0', transform: 'none', animation: 'none',
    top: `${(r.top - hr.top) / k - host.clientTop + host.scrollTop}px`, left: `${(r.left - hr.left) / k - host.clientLeft}px`,
    width: `${r.width / k}px`, height: `${r.height / k}px`, boxSizing: 'border-box',
    display: 'flex', alignItems: 'center', justifyContent: 'center', textAlign: 'center', pointerEvents: 'none', zIndex: '3'
  });
  ghost.style.setProperty('padding', getComputedStyle(el).padding, 'important');
  // (a copy still fading, redrawn over: carries on from where it's drawn — restarted, it came back whole)
  const left = el._fadeEnds ? Math.max(0, el._fadeEnds - performance.now()) : EMPTY_FADE.duration;
  const from = el._fadeEnds ? +getComputedStyle(el).opacity : 1;
  const play = () => {
    if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
    host.appendChild(ghost);
    ghost._fadeEnds = performance.now() + left;
    const drop = () => ghost.remove();
    ghost.animate([{ opacity: from }, { opacity: 0 }], { ...EMPTY_FADE, duration: left, fill: 'forwards' }).finished.then(drop, drop);
    setTimeout(drop, left + 350);
  };
  play.left = left;
  return play;
}
function fadeEmptyIn(el, delay = 0) {
  if (el && typeof el.animate === 'function') el.animate([{ opacity: 0 }, { opacity: 1 }], { ...EMPTY_FADE, delay, fill: 'backwards' });
}

// The unfollowed/starred panels' rows on screen (before a redraw), and the
// ones gone after it slid out like a removed row — pinned where they were
// drawn, over the redrawn list (an undo taking usernames away, say).
function capturePanelRows(listEl) {
  const rows = new Map();
  listEl.querySelectorAll('.parsed-item:not(.username-exit)').forEach(row => {
    if (!row.dataset.username) return;
    rows.set(row.dataset.username, { row, rect: row.getBoundingClientRect(), pitch: row.offsetHeight + (parseFloat(getComputedStyle(row).marginBottom) || 0) });
  });
  return rows;
}
function slidePanelRowsOut(container, before, stillThere) {
  if (!container || !before.size) return;
  const cr = container.getBoundingClientRect();
  const k = container.offsetWidth ? cr.width / container.offsetWidth : 1;
  if (getComputedStyle(container).position === 'static') container.style.position = 'relative';
  let any = false;
  before.forEach(({ row, rect, pitch }, name) => {
    if (stillThere.has(name) || rect.bottom <= cr.top || rect.top >= cr.bottom + pitch) return;
    stopRowMotion(row);
    row.classList.add('username-exit');
    Object.assign(row.style, {
      position: 'absolute', top: `${(rect.top - cr.top) / k - container.clientTop + container.scrollTop}px`,
      left: `${(rect.left - cr.left) / k - container.clientLeft}px`, width: `${rect.width / k}px`, margin: '0', zIndex: '1'
    });
    container.appendChild(row);
    slideRowOut(row, row.offsetHeight, ROW_MOTION_MS, () => row.remove()); // its own height (the dashboard's row slide)
    any = true;
  });
  if (any) stepRowMotion();
}

// The panel's empty text, when its first username comes in: it fades out
// where it was (captureGhost, measured before the redraw) instead of
// vanishing — the same fade it came in with.
// The first username back in an open, empty panel (an undo, say): the
// reverse of removing the last one — there the row slides out and then
// the empty text fades in; here the empty text fades out first (the
// panel holding its size), and only then does the row slide in, the
// panel easing to its new height with it.
const pendingPanelEntries = new WeakMap();
function cancelPanelEntry(listEl) {
  const cancel = pendingPanelEntries.get(listEl);
  if (cancel) cancel();
}
function enterAfterEmptyFades(listEl, scrollItems, startHeight, wait = EMPTY_FADE.duration) {
  listEl.style.height = `${startHeight}px`;
  scrollItems.style.visibility = 'hidden';
  const reveal = () => {
    pendingPanelEntries.delete(listEl);
    clearTimeout(timer);
    listEl.style.height = '';
    scrollItems.style.visibility = '';
  };
  const timer = setTimeout(() => {
    reveal();
    if (!scrollItems.isConnected) return;
    animatePanelHeightChange(listEl, listEl.classList.contains('show'), startHeight);
    animateResultsReentry(scrollItems, new Map(), new Map(), { rowSelector: '.parsed-item' });
  }, wait);
  pendingPanelEntries.set(listEl, reveal);
}

// `animate` adds the slow bouncy fade-in (.empty-enter, see style.css) —
// used when the panel is open and the user just removed its last row, so
// the message eases into the space that row left behind.
function getUnfollowedEmptyHtml(animate) {
  return `
      <div class="dropdown-header-bar">0 unfollowed accounts</div>
      <div class="dropdown-empty-message${animate ? ' empty-enter' : ''}">no accounts unfollowed yet</div>
    `;
}

// The unfollowed/starred toggle's empty / not-empty status: enabled with
// the green dot, or dimmed. Both change with an animation (style.css:
// .preview-toggle's opacity transition, .occupied-dot.on) — the label used
// to be rebuilt on every change, so the dot just appeared or vanished.
function setToggleOccupied(toggleBtn, occupied) {
  // Dimmed via .is-empty rather than `disabled`: a disabled button ignores
  // taps, so an open empty panel couldn't be closed from its own button.
  toggleBtn.classList.toggle('is-empty', !occupied);
  toggleBtn.setAttribute('aria-disabled', occupied ? 'false' : 'true');
  const labelEl = toggleBtn.querySelector('.btn-label-content');
  if (!labelEl) return;
  let dot = labelEl.querySelector('.occupied-dot');
  if (!dot) {
    dot = document.createElement('span');
    dot.className = 'occupied-dot';
    labelEl.appendChild(dot);
  }
  dot.classList.toggle('on', occupied);
}

function updateUnfollowedUI(enteringUsername) {
  // Nothing is saved from here (every change saves with
  // saveCurrentAccountData): drawn at log-out, or with the demo's left in
  // state, it wrote those over the no-account list kept for the next log-in.
  const listData = state.unfollowed;
  const listEl = elements.listUnfollowed;
  const toggleBtn = elements.togglePreviewUnfollowed;

  const wasShown = listEl.classList.contains('show');
  const startHeight = wasShown ? listEl.offsetHeight : null;
  // A first username still waiting for the empty text to fade: show it now.
  cancelPanelEntry(listEl);
  // Measured while the panel still holds its size (unpinning below changes
  // the text's padding — measured after, its fade-out copy sat a few px off).
  const oldEmpty = wasShown ? listEl.querySelector('.dropdown-empty-message') : null;
  const fadeOldEmpty = listData.length > 0 ? captureGhost(oldEmpty) : null;
  // Items are back after the panel was held at its old size for the empty
  // state (see pinPanelHeight) — let it size to its content again;
  // animatePanelHeightChange below eases it there from startHeight.
  if (listData.length > 0) unpinPanelHeight(listEl);

  // A username added while the panel is open slides in (the same clipped
  // slide as list 3) and the rows below slide down to make room — capture
  // where they are now. Added while closed, nothing animates: it's just
  // there when the panel opens.
  // Open: every change animates (an undo can bring usernames back or take
  // them away) — rows remembered here to slide from.
  const previousRowTops = new Map();
  const previousRows = wasShown ? capturePanelRows(listEl) : new Map();
  previousRows.forEach((r, name) => previousRowTops.set(name, r.rect.top));
  // The empty state's bounce is for the moment the last username leaves,
  // not for every later redraw while the panel stays open and empty.
  const wasAlreadyEmpty = !!listEl.querySelector('.dropdown-empty-message');

  if (listData.length > 0) {
    setToggleOccupied(toggleBtn, true);

    // Render elements with a scroll container below
    const headWas = wasShown ? ((listEl.querySelector('.dropdown-header-bar') || {}).textContent || '').trim() : '';
    listEl.innerHTML = `
      <div class="dropdown-header-bar">
        ${fmtNum(listData.length)} ${listData.length === 1 ? 'unfollowed account' : 'unfollowed accounts'}
      </div>
      <div class="dropdown-scroll-items" style="display: flex; flex-direction: column; max-height: 440px; overflow-y: auto; width: 100%;">
        ${listData.map(user => `
          <div class="parsed-item" data-username="${escapeHtml(user.username)}" style="display: flex; justify-content: space-between; align-items: center; width: 100%;">
            <a href="${escapeHtml(safeProfileUrl(user))}" target="_blank" rel="noopener" class="parsed-username"><span class="glide-inner">@${escapeHtml(user.originalUsername)}</span></a>
            <div style="display: flex; align-items: center; gap: 6px;">
              <div class="dropdown-actions-group">
                <button class="star-unfollowed-btn" data-username="${escapeHtml(user.username)}" aria-label="star" style="border: none; background: transparent; cursor: pointer; display: flex; align-items: center; justify-content: center; color: var(--text-main); padding: 2px;" title="move to the starred list">
                  <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon>
                  </svg>
                </button>
                <button class="remove-unfollowed-btn" data-username="${escapeHtml(user.username)}" aria-label="move back to list 3" style="border: none; background: transparent; cursor: pointer; display: flex; align-items: center; justify-content: center; padding: 2px;" title="remove and put back in list 3">
                  <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <line x1="18" y1="6" x2="6" y2="18"></line>
                    <line x1="6" y1="6" x2="18" y2="18"></line>
                  </svg>
                </button>
              </div>
            </div>
          </div>
        `).join('')}
      </div>
    `;
    // (its count changed with the menu open — the first one back after it
    // was empty: counted, its "s" sliding, as every other change)
    { const was = headWas ? parseInt(headWas.replace(/[^0-9]/g, ''), 10) : NaN; const head = Number.isFinite(was) && was !== listData.length && listEl.querySelector('.dropdown-header-bar');
      if (head) { head.textContent = `${fmtNum(was)} unfollowed account${was === 1 ? '' : 's'}`; swapCount(head, listData.length, 'unfollowed account'); } }
    if (fadeOldEmpty) fadeOldEmpty();
    const scrollItems = listEl.querySelector('.dropdown-scroll-items');
    if (fadeOldEmpty && scrollItems) {
      enterAfterEmptyFades(listEl, scrollItems, startHeight, fadeOldEmpty.left);
    } else {
      animatePanelHeightChange(listEl, wasShown, startHeight);
      if (wasShown && scrollItems) {
        animateResultsReentry(scrollItems, previousRowTops, new Map(), { rowSelector: '.parsed-item' });
        slidePanelRowsOut(scrollItems, previousRows, new Set(listData.map(u => u.username)));
      }
    }
  } else {
    setToggleOccupied(toggleBtn, false);
    // Used to force-close the panel here the instant the list emptied
    // out, even if the user still had it open and was looking at it —
    // surprising and unwanted. Now it just shows an empty state and
    // leaves .show/.active exactly as they already were: still open if
    // it was open (closable by clicking outside, same as any other
    // dropdown), still closed if it was closed.
    const oldHead = wasShown && !wasAlreadyEmpty ? listEl.querySelector('.dropdown-header-bar') : null;
    const oldHeadText = oldHead ? oldHead.textContent.trim() : null;
    listEl.innerHTML = getUnfollowedEmptyHtml(wasShown && !wasAlreadyEmpty);
    // (its last one gone with the menu open: the count counts to 0 and its
    // "s" slides in, as every other change — rebuilt, it jumped)
    const newHead = oldHeadText ? listEl.querySelector('.dropdown-header-bar') : null;
    if (newHead) { newHead.textContent = oldHeadText; swapCount(newHead, 0, 'unfollowed account'); }
    animatePanelHeightChange(listEl, wasShown, startHeight);
    slidePanelRowsOut(listEl, previousRows, new Set());
  }

  const resetUnfollowedBtn = document.getElementById('settings-reset-unfollowed-btn');
  if (resetUnfollowedBtn) {
    if (state.unfollowed.length > 0) {
      resetUnfollowedBtn.removeAttribute('disabled');
    } else {
      resetUnfollowedBtn.setAttribute('disabled', 'true');
    }
    updateResetReminderUI();
  }

  // After the label update above, since the occupied-dot indicator it can
  // add/remove changes the button's own rendered width.
  syncDropdownWidthToButton(listEl, toggleBtn);
}

// See getUnfollowedEmptyHtml's comment — same, for the starred submenu.
function getStarredEmptyHtml(animate) {
  return `
      <div class="dropdown-header-bar">0 starred accounts</div>
      <div class="dropdown-empty-message${animate ? ' empty-enter' : ''}">no accounts starred yet</div>
    `;
}

function updateStarredUI(enteringUsername) {
  const listData = state.starred;
  const listEl = elements.listStarred;
  const toggleBtn = elements.togglePreviewStarred;

  const wasShown = listEl.classList.contains('show');
  const startHeight = wasShown ? listEl.offsetHeight : null;
  // A first username still waiting for the empty text to fade: show it now.
  cancelPanelEntry(listEl);
  // Measured while the panel still holds its size (unpinning below changes
  // the text's padding — measured after, its fade-out copy sat a few px off).
  const oldEmpty = wasShown ? listEl.querySelector('.dropdown-empty-message') : null;
  const fadeOldEmpty = listData.length > 0 ? captureGhost(oldEmpty) : null;
  // Items are back after the panel was held at its old size for the empty
  // state (see pinPanelHeight) — let it size to its content again;
  // animatePanelHeightChange below eases it there from startHeight.
  if (listData.length > 0) unpinPanelHeight(listEl);

  // A username added while the panel is open slides in (the same clipped
  // slide as list 3) and the rows below slide down to make room — capture
  // where they are now. Added while closed, nothing animates: it's just
  // there when the panel opens.
  // Open: every change animates (an undo can bring usernames back or take
  // them away) — rows remembered here to slide from.
  const previousRowTops = new Map();
  const previousRows = wasShown ? capturePanelRows(listEl) : new Map();
  previousRows.forEach((r, name) => previousRowTops.set(name, r.rect.top));
  // The empty state's bounce is for the moment the last username leaves,
  // not for every later redraw while the panel stays open and empty.
  const wasAlreadyEmpty = !!listEl.querySelector('.dropdown-empty-message');

  if (listData.length > 0) {
    setToggleOccupied(toggleBtn, true);

    // Render elements (same layout as parsed-list)
    const headWas = wasShown ? ((listEl.querySelector('.dropdown-header-bar') || {}).textContent || '').trim() : '';
    listEl.innerHTML = `
      <div class="dropdown-header-bar">
        ${fmtNum(listData.length)} ${listData.length === 1 ? 'starred account' : 'starred accounts'}
      </div>
      <div class="dropdown-scroll-items" style="display: flex; flex-direction: column; max-height: 440px; overflow-y: auto; width: 100%;">
        ${listData.map(user => `
          <div class="parsed-item" data-username="${escapeHtml(user.username)}" style="display: flex; justify-content: space-between; align-items: center; width: 100%;">
            <a href="${escapeHtml(safeProfileUrl(user))}" target="_blank" rel="noopener" class="parsed-username"><span class="glide-inner">@${escapeHtml(user.originalUsername)}</span></a>
            <div style="display: flex; align-items: center; gap: 6px;">
              <div class="dropdown-actions-group">
                <button class="unstar-btn" data-username="${escapeHtml(user.username)}" aria-label="unstar" style="border: none; background: transparent; cursor: pointer; display: flex; align-items: center; justify-content: center; padding: 2px;" title="unstar this account">
                  <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon>
                  </svg>
                </button>
                <button class="unfollow-starred-btn" data-username="${escapeHtml(user.username)}" aria-label="unfollow" style="border: none; background: transparent; cursor: pointer; display: flex; align-items: center; justify-content: center; padding: 2px;" title="move to the unfollowed list">
                  <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <polyline points="3 6 5 6 21 6"></polyline>
                    <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
                  </svg>
                </button>
                <button class="remove-unfollowed-btn" data-username="${escapeHtml(user.username)}" aria-label="move back to list 3" style="border: none; background: transparent; cursor: pointer; display: flex; align-items: center; justify-content: center; padding: 2px;" title="remove and put back in list 3">
                  <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <line x1="18" y1="6" x2="6" y2="18"></line>
                    <line x1="6" y1="6" x2="18" y2="18"></line>
                  </svg>
                </button>
              </div>
            </div>
          </div>
        `).join('')}
      </div>
    `;
    // (its count changed with the menu open — the first one back after it
    // was empty: counted, its "s" sliding, as every other change)
    { const was = headWas ? parseInt(headWas.replace(/[^0-9]/g, ''), 10) : NaN; const head = Number.isFinite(was) && was !== listData.length && listEl.querySelector('.dropdown-header-bar');
      if (head) { head.textContent = `${fmtNum(was)} starred account${was === 1 ? '' : 's'}`; swapCount(head, listData.length, 'starred account'); } }
    if (fadeOldEmpty) fadeOldEmpty();
    const scrollItems = listEl.querySelector('.dropdown-scroll-items');
    if (fadeOldEmpty && scrollItems) {
      enterAfterEmptyFades(listEl, scrollItems, startHeight, fadeOldEmpty.left);
    } else {
      animatePanelHeightChange(listEl, wasShown, startHeight);
      if (wasShown && scrollItems) {
        animateResultsReentry(scrollItems, previousRowTops, new Map(), { rowSelector: '.parsed-item' });
        slidePanelRowsOut(scrollItems, previousRows, new Set(listData.map(u => u.username)));
      }
    }
  } else {
    setToggleOccupied(toggleBtn, false);
    // Used to force-close the panel here the instant the list emptied
    // out, even if the user still had it open and was looking at it —
    // surprising and unwanted. Now it just shows an empty state and
    // leaves .show/.active exactly as they already were: still open if
    // it was open (closable by clicking outside, same as any other
    // dropdown), still closed if it was closed.
    const oldHead = wasShown && !wasAlreadyEmpty ? listEl.querySelector('.dropdown-header-bar') : null;
    const oldHeadText = oldHead ? oldHead.textContent.trim() : null;
    listEl.innerHTML = getStarredEmptyHtml(wasShown && !wasAlreadyEmpty);
    // (its last one gone with the menu open: the count counts to 0 and its
    // "s" slides in, as every other change — rebuilt, it jumped)
    const newHead = oldHeadText ? listEl.querySelector('.dropdown-header-bar') : null;
    if (newHead) { newHead.textContent = oldHeadText; swapCount(newHead, 0, 'starred account'); }
    animatePanelHeightChange(listEl, wasShown, startHeight);
    slidePanelRowsOut(listEl, previousRows, new Set());
  }

  const resetStarredBtn = document.getElementById('settings-reset-starred-btn');
  if (resetStarredBtn) {
    if (state.starred.length > 0) {
      resetStarredBtn.removeAttribute('disabled');
    } else {
      resetStarredBtn.setAttribute('disabled', 'true');
    }
    updateResetReminderUI();
  }

  // After the label update above, since the occupied-dot indicator it can
  // add/remove changes the button's own rendered width.
  syncDropdownWidthToButton(listEl, toggleBtn);
}

/**
 * Deduplicates parsed user entries (prioritizing entries with timestamps/names).
 */
function deduplicateEntries(entries) {
  const seen = new Map();
  entries.forEach(entry => {
    const existing = seen.get(entry.username);
    if (!existing) {
      seen.set(entry.username, { ...entry });
    } else {
      seen.set(entry.username, {
        ...existing,
        ...entry,
        timestamp: entry.timestamp || existing.timestamp,
        fullName: entry.fullName || existing.fullName,
        isPendingRequest: Boolean(existing.isPendingRequest || entry.isPendingRequest)
      });
    }
  });
  return Array.from(seen.values());
}

// -------------------------------------------------------------
// UI Renderers & State Syncing
// -------------------------------------------------------------

// The lists' count badges ("N loaded" / "N found"): the number counts from
// the old to the new exactly like the timeline legend and the stat boxes
// (the list 3 slide, every number in between shows), and the pill eases
// to its new width on the same curve instead of snapping.
const COUNT_MS = 450;
// A number counting to a new value — the financial dashboard's countTo,
// exactly: every number in between shows on the list 3 slide's curve, and
// the number's own box eases from the width it's drawn at to the new
// number's on the same curve (never narrower than the figures on show:
// min-width max-content, the figures at its left), so whatever is beside
// it glides over rather than jumping as a digit or a comma comes or goes.
// Picked up mid-count, it carries on from the number on show.
function countTo(num, from, to, format = fmtNum) {
  if (!num) return;
  const running = num._count;
  // (set again to where it's already counting — list 3's badge is, as its
  // rows finish sliding: carried on as it is; cut short, its width snapped)
  if (running && running.to === to && num.isConnected) return;
  if (running) { cancelAnimationFrame(running.raf); from = running.shown; }
  num.classList.add('count-num');
  // Measured in layout pixels, not as drawn: a count starting while its
  // card is still easing in from 95% (unselecting an account) measured
  // every width 5% small, and the figures pushed the box open — the words
  // after it shifting — then it shrank under them as it ended.
  let k = 1;
  for (let e = num; e && e !== document.documentElement; e = e.parentElement) {
    const cs = getComputedStyle(e);
    if (cs.transform && cs.transform !== 'none') { const m = new DOMMatrixReadOnly(cs.transform); k *= Math.hypot(m.a, m.b) || 1; }
    if (cs.scale && cs.scale !== 'none') k *= parseFloat(cs.scale) || 1;
  }
  const wOf = () => num.getBoundingClientRect().width / k;
  // (measured at the number it counts from: one redrawn already showing
  // its new number would otherwise ease from the new width to itself)
  if (!running) { num.style.width = ''; num.textContent = format(from); }
  const startW = wOf();
  num.style.width = '';
  num.textContent = format(to);
  const endW = wOf();
  num._count = null;
  const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (from === to || reduced || !num.isConnected || !num.offsetParent) return;
  const c = num._count = { shown: from, raf: 0, to };
  // The figures change before the eased width does, both ways (0 to 1,245
  // has four figures a quarter of the way in; counting down, 129 is still
  // three at nine tenths), and a box squeezed to its figures stepped a whole
  // digit as one came or went — or dropped the last one as the count ended.
  // So the width is planned over the whole count: at each moment a digit or
  // comma comes or goes the box is as wide as the wider of the two numbers,
  // and between those moments it glides (a smooth curve through them,
  // monotone cubic) — never narrower than the figures on show, never a step.
  // (each length of number measured as it's drawn — "10", "1,245", "50%" —
  // once: worked out from a run of ten figures it came out a shade narrow,
  // and "10" pushed its box open for a moment, the words after it shifting)
  const widths = new Map();
  const drawn = (x) => {
    const t = format(Math.round(x)).replace(/\d/g, '0');
    if (!widths.has(t)) {
      const text = num.textContent, w = num.style.width;
      num.style.width = '';
      num.textContent = t;
      widths.set(t, wOf());
      num.textContent = text;
      num.style.width = w;
    }
    return widths.get(t);
  };
  drawn(from); drawn(to);
  const xAt = (t) => from + (to - from) * rowEase(t);
  const pts = [[0, startW]];
  const N = 240;
  let level = drawn(from);
  for (let i = 1; i < N; i++) {
    const w = drawn(xAt(i / N));
    if (Math.abs(w - level) > 0.01) { pts.push([i / N, Math.max(w, level)]); level = w; }
  }
  // (the last digit can go just before the count lands — 9 to 0 is its
  // last few frames — and its width dropped in two frames, a little snap as
  // it ended: the width takes at least ~200ms more after the last change,
  // easing to rest, while the number has already landed)
  const T = Math.max(1, pts[pts.length - 1][0] + 0.45);
  pts.push([T, endW]);
  // (monotone cubic through the points: Fritsch–Carlson)
  const n = pts.length;
  const dx = [], sl = [], m = new Array(n).fill(0);
  for (let i = 0; i < n - 1; i++) { dx[i] = pts[i + 1][0] - pts[i][0] || 1e-6; sl[i] = (pts[i + 1][1] - pts[i][1]) / dx[i]; }
  for (let i = 1; i < n - 1; i++) m[i] = sl[i - 1] * sl[i] <= 0 ? 0 : (3 * (dx[i - 1] + dx[i])) / ((2 * dx[i] + dx[i - 1]) / sl[i - 1] + (dx[i] + 2 * dx[i - 1]) / sl[i]);
  const widthAt = (t) => {
    let i = 0;
    while (i < n - 2 && t > pts[i + 1][0]) i++;
    const h = dx[i], u = Math.min(1, Math.max(0, (t - pts[i][0]) / h));
    const u2 = u * u, u3 = u2 * u;
    return (2 * u3 - 3 * u2 + 1) * pts[i][1] + (u3 - 2 * u2 + u) * h * m[i] + (-2 * u3 + 3 * u2) * pts[i + 1][1] + (u3 - u2) * h * m[i + 1];
  };
  const t0 = performance.now();
  const step = (now) => {
    const tw = Math.min(T, (now - t0) / ROW_MOTION_MS);
    if (tw >= T || !num.isConnected) { num._count = null; num.textContent = format(to); num.style.width = ''; return; }
    const t = Math.min(1, tw);
    const e = rowEase(t);
    c.shown = Math.round(from + (to - from) * e);
    num.textContent = format(c.shown);
    num.style.width = `${Math.max(widthAt(tw), drawn(c.shown))}px`;
    c.raf = requestAnimationFrame(step);
  };
  num.textContent = format(from);
  num.style.width = `${startW}px`;
  c.raf = requestAnimationFrame(step);
}
// A count pill ("12 found"): its number counts (countTo) and the word
// after it, and the pill's edge, glide with the number's width.
function setCountBadge(el, n, word) {
  if (!el) return;
  let num = el.querySelector(':scope > .count-num');
  let label = el.querySelector(':scope > .count-word');
  if (!num || !label) {
    const shown = readNum(el.textContent);
    num = document.createElement('span');
    num.className = 'count-num';
    num.textContent = fmtNum(Number.isFinite(shown) ? shown : 0);
    label = document.createElement('span');
    label.className = 'count-word';
    el.replaceChildren(num, label);
  }
  const words = `\u00a0${word}`;
  if (label.textContent !== words) label.textContent = words;
  countTo(num, readNum(num.textContent) || 0, n);
}

// Words with a count in them (the dashboard's swapEnding with countTo, one
// helper for every count's words): "3 days left" → "1 day left", "12
// unfollowed accounts" → "1 unfollowed account" — the number counts, the
// word after it gains or loses just its "s", sliding in and out (its width
// easing open or shut as it fades), the words around it never moving. Any
// other change fades across whole (swapText).
function parsePhrase(t) {
  const m = String(t).match(/^([^\d]*)(\d[\d,]*)([\s\S]*)$/);
  return m ? { pre: m[1], n: readNum(m[2]), rest: m[3] } : null;
}
// (where the "s" sits: the rests the same but for one "s")
function sSplit(a, b) {
  if (a === b) return null;
  const long = a.length > b.length ? a : b, short = long === a ? b : a;
  if (long.length !== short.length + 1) return null;
  let i = 0;
  while (i < short.length && short[i] === long[i]) i++;
  if (long[i] !== 's' || long.slice(i + 1) !== short.slice(i)) return null;
  return { mid: short.slice(0, i), post: short.slice(i) };
}
function phraseOf(el) { return el._phrase || null; }
function swapPhrase(el, text) {
  if (!el) return;
  // (its words as said — the "s" slid away left out — while what it built is
  // still there; set some other way since, read as shown)
  if (el._phrase && !(el.querySelector(':scope > .count-num') && el.querySelector(':scope > .end-tail'))) { el._phrase = null; el._said = null; }
  // (read as words: the spaces and line breaks of the markup around them left out)
  const said = (el._said != null ? el._said : el.textContent).replace(/\s+/g, ' ').trim();
  text = String(text).replace(/\s+/g, ' ').trim();
  if (said === text) return;
  const a = parsePhrase(said), b = parsePhrase(text);
  const p = phraseOf(el);
  let mid = null, post = '', showNow = false, showNext = false;
  if (a && b && a.pre === b.pre) {
    if (a.rest === b.rest) {
      // (only the number: the words kept as they're built, ending and all)
      if (p && p.pre === a.pre && (p.mid + 's' + p.post === a.rest || p.mid + p.post === a.rest)) { mid = p.mid; post = p.post; showNow = showNext = p.mid + 's' + p.post === a.rest; }
      else { mid = a.rest; post = ''; }
    } else {
      const sp = sSplit(a.rest, b.rest);
      if (sp) { mid = sp.mid; post = sp.post; showNow = a.rest.length > b.rest.length; showNext = !showNow; }
    }
  }
  const visible = el.isConnected && el.getClientRects().length && canAnimate(el);
  if (mid === null || !visible) {
    // (another change altogether, or not on screen: faded across / set)
    el._phrase = null; el._said = null;
    const num = el.querySelector(':scope > .count-num');
    if (num && num._count) { cancelAnimationFrame(num._count.raf); num._count = null; }
    swapText(el, text);
    return;
  }
  let num = el.querySelector(':scope > .count-num'), tail = el.querySelector(':scope > .end-tail');
  const same = p && p.pre === a.pre && p.mid === mid && p.post === post && num && tail;
  if (!same) {
    // (built from the words on show — nothing moves yet)
    if (!num) { num = document.createElement('span'); num.className = 'count-num'; num.textContent = fmtNum(a.n); }
    if (!tail) { tail = document.createElement('span'); tail.className = 'end-tail'; tail.textContent = 's'; }
    if (tail._slide) { tail._slide.cancel(); tail._slide = null; }
    tail._shown = showNow; tail.inert = !showNow;
    tail.style.width = showNow ? '' : '0px'; tail.style.opacity = showNow ? '' : '0';
    el.replaceChildren(document.createTextNode(a.pre), num, document.createTextNode(mid), tail, document.createTextNode(post));
    el._phrase = { pre: a.pre, mid, post };
  }
  el._said = text;
  tail.setAttribute('aria-hidden', String(!showNext));
  countTo(num, readNum(num.textContent) || 0, b.n);
  slideSlot(tail, showNext);
}
// A count and its word: "12 unfollowed accounts" (swapPhrase)
function swapCount(el, n, word) {
  swapPhrase(el, `${fmtNum(n)} ${word}${n === 1 ? '' : 's'}`);
}

// A username longer than its row glides sideways to show the rest, then
// back, again and again — the financial dashboard's glide (its marquee):
// it never wraps and never ends in "…". Only one that doesn't fit moves,
// measured whenever a row comes in or its room changes (a narrower
// screen, select mode). Its style is .glides in style.css.
// (a row's name glides in a box of its own inside its link: the faded edge
// on the link itself clipped the link's cover over the whole row too, and a
// tap beside a long name missed it)
const GLIDE_NAMES = '.user-link > .glide-box, .compare-pick-label.glide-box, .parsed-username, .user-fullname'; // (full names too: never "…")
const glideQueue = new Set();
let glideFrame = 0;
// Only a name on screen glides: its faded edges are drawn by the page itself
// every frame (not by the graphics chip), so every glide in a list — rows
// scrolled away, a list off to the side — was redrawn on every frame, and
// with sixty of them a tab's push dropped frames on a phone. Off screen it
// waits where it is (paused), and carries on once it's back in view.
const glideSeen = typeof IntersectionObserver === 'function'
  ? new IntersectionObserver((entries) => entries.forEach(e => e.target.classList.toggle('glide-off', !e.isIntersecting)))
  : null;
function watchGlide(box, on) {
  if (!glideSeen) return;
  if (on && !box._glideWatched) { box._glideWatched = true; glideSeen.observe(box); }
  else if (!on && box._glideWatched) { box._glideWatched = false; glideSeen.unobserve(box); box.classList.remove('glide-off'); }
}
function measureGlide(box) {
  const inner = box.firstElementChild;
  if (!inner || !inner.classList.contains('glide-inner') || !box.clientWidth) return;
  const over = inner.scrollWidth - box.clientWidth;
  box.classList.toggle('overflows', over > 1); // (its faded edge, every frame)
  if (box._glideSettling) return; // (measured once its room has stopped changing)
  const was = box.style.getPropertyValue('--glide');
  const glide = `${-Math.ceil(over)}px`;
  // Its room changed while it glides (select mode easing the row's buttons
  // away): it eases back to its start on the list 3 slide, and only once
  // the room has settled is it measured again — changing how far it glides
  // mid-glide threw the name sideways, then snapped it back.
  if (box.classList.contains('glides') && was && was !== glide) {
    const at = getComputedStyle(inner).transform;
    const fade = getComputedStyle(box);
    const fl = fade.getPropertyValue('--glide-fl'), fr = fade.getPropertyValue('--glide-fr');
    box._glideSettling = true;
    box.classList.remove('glides');
    inner.style.transform = at === 'none' ? '' : at;
    // (its faded edges ease back from where they were too)
    if (fl) box.style.setProperty('--glide-fl', fl.trim());
    if (fr) box.style.setProperty('--glide-fr', fr.trim());
    void inner.offsetWidth;
    inner.style.transition = `transform ${ROW_MOTION_MS}ms cubic-bezier(0.4, 0, 0.2, 1)`; // the list 3 slide
    inner.style.transform = 'translateX(0)';
    box.style.setProperty('--glide-fl', '0px');
    box.style.setProperty('--glide-fr', '14px');
    setTimeout(() => {
      inner.style.transition = '';
      inner.style.transform = '';
      box.style.removeProperty('--glide-fl');
      box.style.removeProperty('--glide-fr');
      box._glideSettling = false;
      measureGlide(box);
    }, ROW_MOTION_MS + 50);
    return;
  }
  box.classList.toggle('glides', over > 1);
  watchGlide(box, over > 1);
  box.style.setProperty('--glide', glide);
  box.style.setProperty('--glide-time', `${Math.max(3, over / 20).toFixed(1)}s`);
}
function queueGlide(box) {
  glideQueue.add(box);
  if (!glideFrame) glideFrame = requestAnimationFrame(() => {
    glideFrame = 0;
    glideQueue.forEach(measureGlide);
    glideQueue.clear();
  });
}
const glideSizes = typeof ResizeObserver === 'function'
  ? new ResizeObserver(entries => entries.forEach(entry => queueGlide(entry.target)))
  : null;
function watchGlides(root) {
  if (!root || root.nodeType !== 1) return;
  const boxes = root.matches(GLIDE_NAMES) ? [root] : root.querySelectorAll(GLIDE_NAMES);
  boxes.forEach(box => { if (glideSizes) glideSizes.observe(box); queueGlide(box); });
}
if (typeof MutationObserver === 'function') {
  new MutationObserver(records => records.forEach(record => record.addedNodes.forEach(watchGlides)))
    .observe(document.documentElement, { childList: true, subtree: true });
}
// (the app's font arriving changes how long every name is)
if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => document.querySelectorAll(GLIDE_NAMES).forEach(queueGlide));
document.addEventListener('DOMContentLoaded', () => watchGlides(document.body));

function updateListUI(type) {
  const listData = state[type];
  const countBadge = elements[`${type}Count`];
  setCountBadge(countBadge, listData.length, 'loaded');

  // Dynamically show or hide the actions container (Clear button)
  const textarea = type === 'following' ? elements.inputFollowing : elements.inputFollowers;
  const actionsContainer = document.getElementById(`actions-${type}`);
  if (actionsContainer) {
    if (textarea.value.trim() === '') {
      actionsContainer.classList.remove('show');
    } else {
      actionsContainer.classList.add('show');
    }
  }
}

function renderUnfollowerRowHtml(user, index) {
  // Get display initials for profile avatar fallback
  const initials = escapeHtml(user.originalUsername.substring(0, 2));
  const profileHref = escapeHtml(safeProfileUrl(user));
  const isSelected = index === state.selectedIndex;
  
  return `
    <div class="user-row${isSelected ? ' selected' : ''}" data-username="${escapeHtml(user.username)}" data-index="${index}">
      <div class="user-info">
        <a href="${profileHref}" target="_blank" rel="noopener" class="user-avatar-link" title="open instagram profile">
          <div class="user-avatar">${initials}</div>
        </a>
        <div class="user-details">
          <a href="${profileHref}" target="_blank" rel="noopener" class="user-link"><span class="glide-box"><span class="glide-inner">@${escapeHtml(user.originalUsername)}</span></span></a>
          ${user.fullName ? `<span class="user-fullname"><span class="glide-inner" dir="auto">${escapeHtml(user.fullName)}</span></span>` : ''}
        </div>
      </div>
      <div class="user-meta">
        <div class="user-row-actions">
          <button class="action-star" aria-label="star" title="star">
            <svg viewBox="0 0 24 24" width="14" height="14" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round">
              <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon>
            </svg>
          </button>
          <button class="action-delete" aria-label="unfollow" title="unfollow">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="3 6 5 6 21 6"></polyline>
              <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
            </svg>
          </button>
          <a href="${profileHref}" target="_blank" rel="noopener" class="action-arrow" aria-label="open instagram profile" title="open instagram profile">
            <svg viewBox="0 0 24 24" width="14" height="14" stroke="currentColor" stroke-width="2.5" fill="none" stroke-linecap="round" stroke-linejoin="round">
              <line x1="5" y1="12" x2="19" y2="12"></line>
              <polyline points="12 5 19 12 12 19"></polyline>
            </svg>
          </a>
          <button class="action-dismiss" aria-label="remove from list 3" title="remove from list 3">
            <svg viewBox="0 0 24 24" width="14" height="14" stroke="currentColor" stroke-width="2.5" fill="none" stroke-linecap="round" stroke-linejoin="round">
              <line x1="18" y1="6" x2="6" y2="18"></line>
              <line x1="6" y1="6" x2="18" y2="18"></line>
            </svg>
          </button>
        </div>
      </div>
    </div>
  `;
}

// Pass { animate: true } when list 3's contents change because of something
// the user just did elsewhere (a username removed from the unfollowed/
// starred submenus, list 1/2 edited or cleared): rows that weren't there
// before slide into existence, rows that are gone slide out exactly like
// a deleted row does (slideRowOut), and rows in both slide to their new
// positions instead of jumping. Plain re-renders (search, loads) stay
// instant.
// `matchRenames`: list 1/2 are being typed in, so a username that just
// extends or shortens one already shown (@co -> @coo) is the same row
// being edited — it updates in place instead of sliding out and back in
// after every pause in typing.
// List 3 with nothing in it says so ("no unfollowers", or "no matches"
// while searching), centered in the box; `fade`: it fades in, once the last
// rows have slid out.
function showResultsEmpty(fade) {
  const el = elements.emptyState;
  const text = searchQuery(elements.searchUnfollowers) ? 'no matches' : 'no unfollowers';
  if (el.textContent.trim() !== text) el.innerHTML = `<div class="dropdown-empty-message">${text}</div>`;
  const was = !el.classList.contains('hidden');
  el.classList.remove('hidden');
  if (window.igFeatures && window.igFeatures.centerEmpties) window.igFeatures.centerEmpties();
  if (fade && !was) fadeEmptyIn(el);
}

// An export's "timestamp" as a date: seconds since 1970, as Instagram
// writes them — or milliseconds (13 digits: read as seconds they made the
// year 55,840, in the csv's "followed" column and first in "newest first");
// nothing readable, or before 1970, is no date.
function exportDate(ts) {
  const n = typeof ts === 'string' && ts.trim() !== '' ? Number(ts) : ts;
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) return null;
  const d = new Date(Math.abs(n) >= 1e11 ? n : n * 1000);
  return Number.isNaN(d.getTime()) ? null : d;
}

// Opens someone's Instagram profile: on a phone straight in the Instagram
// app (a profile opened from code, rather than a tapped link, went through
// the website in the browser first); on a computer the website, in a new
// tab. No app on the phone: the website after a moment.
const IS_PHONE = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
let openingInstagramApp = false;
function openInstagramProfile(username, webUrl) {
  const url = webUrl || `https://www.instagram.com/${encodeURIComponent(username || '')}/`;
  const native = window.Capacitor && typeof window.Capacitor.isNativePlatform === 'function' && window.Capacitor.isNativePlatform();
  if (!IS_PHONE || native || !username) { window.open(url, '_blank'); return; }
  let left = false;
  const onHide = () => { if (document.hidden) left = true; };
  document.addEventListener('visibilitychange', onHide);
  // (handing over to the Instagram app doesn't leave this page: the browser
  // isn't to ask "leave site?" for it while a save is waiting — see
  // beforeunload; the website a moment later, in this tab, does leave)
  openingInstagramApp = true;
  setTimeout(() => { openingInstagramApp = false; }, 1000);
  window.location.href = `instagram://user?username=${encodeURIComponent(username)}`;
  setTimeout(() => {
    document.removeEventListener('visibilitychange', onHide);
    if (!left && !document.hidden) window.location.href = url;
  }, 1600);
}

// The version at the bottom of the settings panel: the sum of the app's
// three files' version tags (index.html), which goes up with every update
// — so it shows whether this device has the latest.
// (Worked out once the page has loaded: features.js comes after this file,
// and counting before it was there left its number out.)
function showAppVersion() {
  const el = document.getElementById('app-version');
  if (!el) return;
  const total = ['style.css', 'script.js', 'features.js'].reduce((sum, file) => {
    const tag = document.querySelector(`link[href*="${file}"], script[src*="${file}"]`);
    const v = tag && /[?&]v=(\d+)/.exec(tag.getAttribute('href') || tag.getAttribute('src'));
    return sum + (v ? +v[1] : 0);
  }, 0);
  if (total) swapText(el, `version ${fmtNum(total)}`);
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', showAppVersion);
else showAppVersion();

// Tapping the version reloads the whole page from scratch — in the browser,
// the installed web app and the phone app alike: the offline copies (the
// service worker and its cache) are dropped first, so nothing stale can
// answer the reload.
async function forceReload() {
  // A change still waiting to go up goes up first (the reload lost it), the
  // upload already under way too — never more than 3s
  try {
    await Promise.race([
      Promise.all([flushCloudPush(), cloudPushChain]),
      new Promise(resolve => setTimeout(resolve, 3000))
    ]);
  } catch (e) {}
  // (only when the new copy can be fetched: offline, the reload landed on
  // the browser's error page and the installed app wouldn't open)
  let reachable = false;
  try { reachable = (await fetch(`index.html?reach=${Date.now()}`, { cache: 'no-store' })).ok; } catch (e) {}
  if (!reachable) { window.location.reload(); return; }
  try {
    if ('serviceWorker' in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map(r => r.unregister()));
    }
    if (window.caches) {
      const keys = await caches.keys();
      await Promise.all(keys.map(k => caches.delete(k)));
    }
  } catch (_) { /* reload anyway */ }
  window.location.reload();
}
(() => {
  const el = document.getElementById('app-version');
  if (!el) return;
  el.setAttribute('role', 'button');
  el.tabIndex = 0;
  el.title = 'reload the app';
  el.addEventListener('click', forceReload);
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); forceReload(); }
  });
})();

function updateResultsUI({ animate = false, matchRenames = false } = {}) {
  const listEl = elements.listUnfollowers;
  // Another account's list (a chip picked): the old usernames slide all
  // the way out first, and only then do the new ones slide in.
  const freshSwap = !!state.freshRows && animate;
  // A new list is still waiting for the old one to finish leaving: it's
  // built from whatever the lists are when it comes in, so anything that
  // redraws list 3 meanwhile (a cloud sync, another chip) just waits too.
  // (Redrawing here used to drop the new usernames straight in, mid-exit.)
  if (listEl._swapToken) {
    state.freshRows = false;
    setCountBadge(elements.unfollowersCount, state.unfollowers.length, 'found');
    return;
  }
  listEl._rowTailToken = null; // this render decides the rows now

  // A chip picked or files imported: a new list, so every username slides
  // in together. A username that was already on screen (in both accounts,
  // say) used to just stay put, the one row not animating while the rest
  // came in. The rows on screen are set apart so they leave like the rest.
  if (state.freshRows) {
    state.freshRows = false;
    if (animate) listEl.querySelectorAll('.user-row:not(.username-exit)').forEach(row => { row.dataset.username = `\u0000${row.dataset.username}`; });
  }

  // Rows still sliding out from an earlier change survive this re-render
  // instead of being wiped mid-slide:
  //  - ones the user removed (exitListRow: star/delete/dismiss/click) are
  //    only dropped from state once their slide ends, so until then they're
  //    also kept out of the new render — otherwise the username was drawn
  //    again as a normal row and stuck around after state dropped it.
  //  - ones leaving because the list changed (animateResultsExits,
  //    data-render-exit) keep sliding out, unless their username is back
  //    in the new render, in which case it reverses from where it is.
  const exitingRows = Array.from(listEl.querySelectorAll('.user-row.username-exit'));
  const pendingRemoval = new Set(exitingRows.filter(r => !r.dataset.renderExit).map(r => r.dataset.username));
  const resumeTops = new Map();
  exitingRows.filter(r => r.dataset.renderExit).forEach(r => {
    resumeTops.set(r.dataset.username, r.getBoundingClientRect().top);
  });
  // With a removal mid-slide, the rows around it are mid-slide too, so
  // carry them over smoothly even on an otherwise instant re-render.
  const flip = animate || exitingRows.length > 0;

  const previousTops = new Map();
  const previousRows = new Map(); // row element -> its on-screen box before the re-render
  const renamedFrom = new Map(); // new username -> row element it's an edit of
  const listWasHidden = listEl.classList.contains('hidden');
  // Screen boxes are only needed if the list is about to empty out (its
  // rows then slide out from exactly where they are — see
  // animateResultsExits); measuring every row otherwise cost a noticeable
  // chunk of each update with a few hundred rows.
  // true/false when it's cheap to tell; null (so: measure) with a search
  // filter active, where it depends on what matches.
  const willEmpty = searchQuery(elements.searchUnfollowers)
    ? null
    : state.unfollowers.every(u => pendingRemoval.has(u.username));
  if (flip && !listWasHidden) {
    const liveRows = listEl.querySelectorAll('.user-row:not(.username-exit)');
    const firstRow = liveRows[0];
    const rowGap = firstRow ? (parseFloat(getComputedStyle(firstRow).marginBottom) || 0) : 0;
    liveRows.forEach(row => {
      previousTops.set(row.dataset.username, null);
      previousRows.set(row, null);
    });
    if (willEmpty !== false || freshSwap) {
      liveRows.forEach(row => {
        const rect = row.getBoundingClientRect();
        previousTops.set(row.dataset.username, rect.top);
        previousRows.set(row, {
          top: rect.top, bottom: rect.bottom, left: rect.left, width: rect.width,
          pitch: row.offsetHeight + rowGap
        });
      });
    }
  }

  const count = state.unfollowers.length;
  setCountBadge(elements.unfollowersCount, count, 'found');

  const query = searchQuery(elements.searchUnfollowers);
  const filtered = state.unfollowers.filter(user => 
    !pendingRemoval.has(user.username) && (
    String(user.originalUsername || user.username || '').toLowerCase().includes(query) || 
    (user.fullName && user.fullName.toLowerCase().includes(query)))
  );

  if (matchRenames && animate) {
    const newNames = new Set(filtered.map(u => u.username));
    const gone = [...previousRows.keys()].filter(row => !newNames.has(row.dataset.username));
    filtered.forEach(user => {
      const name = user.username;
      if (previousTops.has(name)) return;
      const match = gone.find(row => {
        const old = row.dataset.username;
        return name.startsWith(old) || old.startsWith(name);
      });
      if (!match) return;
      previousTops.set(name, previousTops.get(match.dataset.username));
      renamedFrom.set(name, match);
      previousRows.delete(match); // edited, not leaving
      gone.splice(gone.indexOf(match), 1);
    });
  }
  const keptExits = exitingRows.filter(r => !r.dataset.renderExit || !filtered.some(u => u.username === r.dataset.username));

  // Restore saved selected username state on page reload / filter update
  const savedSelectedUsername = state.selectedUsername || storageGet('selected_username');
  if (savedSelectedUsername && filtered.length > 0) {
    // Not in the list (removed, filtered out, another account's list):
    // nothing is selected — the old index used to stay and outline
    // whichever unrelated row now sat at that position.
    state.selectedIndex = filtered.findIndex(u => u.username === savedSelectedUsername);
  } else if (!savedSelectedUsername) {
    state.selectedIndex = -1;
  }

  if (filtered.length > 0) {
    unpinResultsList(listEl);
    if (!elements.emptyState.classList.contains('hidden')) fadeGhostOut(elements.emptyState.querySelector('.dropdown-empty-message'));
    elements.emptyState.classList.add('hidden');
    elements.listUnfollowers.classList.remove('hidden');
    
    // Only the rows that can be on screen are built now; the rest are
    // added in small batches once the slide has played (appendRowTail).
    // Building every row of a big account at once (hundreds) stalled the
    // page before the first frame of the slide could paint, so the list
    // appeared already in place instead of sliding in.
    if (freshSwap && !listWasHidden && previousRows.size > 0) {
      listEl.innerHTML = '';
      keptExits.forEach(row => listEl.appendChild(row));
      // (the token first: a row's slide finished inside animateResultsExits
      // redrew list 3 straight away, and the swap then put every row in again — each twice)
      const token = (listEl._swapToken = {});
      animateResultsExits(listEl, previousRows);
      setTimeout(() => {
        if (listEl._swapToken !== token) return;
        listEl._swapToken = null;
        listEl.querySelectorAll('.user-row.username-exit[data-render-exit]').forEach(row => { stopRowMotion(row); row.remove(); });
        listEl.scrollTop = 0;
        setCountBadge(elements.unfollowersCount, state.unfollowers.length, 'found');
        const q = searchQuery(elements.searchUnfollowers);
        const now = state.unfollowers.filter(user => (user.originalUsername || user.username || "").toLowerCase().includes(q) || (user.fullName && user.fullName.toLowerCase().includes(q)));
        if (!now.length) {
          listEl.innerHTML = '';
          listEl.classList.add('hidden');
          unpinResultsList(listEl);
          showResultsEmpty(true);
          return;
        }
        const cut = Math.min(now.length, initialRowBudget(listEl));
        listEl.insertAdjacentHTML('afterbegin', now.slice(0, cut).map(renderUnfollowerRowHtml).join(''));
        if (window.igFeatures && window.igFeatures.markSelected) window.igFeatures.markSelected(listEl); // (picks still marked, as appendRowTail's rows are)
        animateResultsReentry(listEl, new Map(), new Map(), { enter: true });
        appendRowTail(listEl, now, cut, ROW_TAIL_DELAY);
      }, reducedMotion() ? 0 : ROW_MOTION_MS + 30); // (reduce motion: the old rows are gone at once — list 3 stood empty for the half second they'd have taken to leave)
    } else if (flip && !listWasHidden) {
      const tail = reconcileUnfollowerRows(listEl, filtered, { animate, resumeTops, renamedFrom, keptExits });
      appendRowTail(listEl, filtered, tail, ROW_TAIL_DELAY);
    } else {
      const cut = Math.min(filtered.length, initialRowBudget(listEl));
      listEl.innerHTML = filtered.slice(0, cut).map(renderUnfollowerRowHtml).join('');
      keptExits.forEach(row => listEl.appendChild(row));
      if (flip) animateResultsReentry(listEl, previousTops, resumeTops, { enter: animate });
      appendRowTail(listEl, filtered, cut, flip ? ROW_TAIL_DELAY : 0);
    }
  } else if ((animate && previousRows.size > 0) || keptExits.length > 0) {
    // Emptied out: keep the list visible just long enough for its rows to
    // slide out, then hide it as usual (unless something refilled it).
    // A search's: the list laid over where it is while its rows pop out,
    // "no matches" fading in under them at once (the dashboard's).
    const crossing = rowPop && animate && !listWasHidden;
    if (crossing) pinResultsList(listEl);
    listEl.innerHTML = '';
    elements.emptyState.classList.add('hidden');
    keptExits.forEach(row => listEl.appendChild(row));
    if (animate) animateResultsExits(listEl, previousRows);
    if (crossing) showResultsEmpty(true);
    const hideWhenDone = () => {
      // Rows still sliding out (their slides start on the next frame, so
      // they can finish a little after 800ms): check again shortly.
      if (listEl.querySelector('.user-row.username-exit')) {
        setTimeout(hideWhenDone, 100);
        return;
      }
      // Nothing was put back in the meantime (by any render, including a
      // search that simply matches nothing).
      if (!listEl.querySelector('.user-row:not(.username-exit)')) {
        listEl.classList.add('hidden');
        unpinResultsList(listEl);
        showResultsEmpty(true);
      }
    };
    setTimeout(hideWhenDone, reducedMotion() ? 0 : ROW_MOTION_MS); // (reduce motion: nothing is leaving — the empty words come at once)
  } else {
    // Empty the hidden list too: rows left in it still counted for the
    // keyboard shortcuts (pressing 1 opened and unfollowed an invisible,
    // stale username — e.g. the guest demo's after logging in).
    listEl.querySelectorAll('.user-row').forEach(stopRowMotion);
    listEl.innerHTML = '';
    elements.listUnfollowers.classList.add('hidden');
    unpinResultsList(listEl);
    // Its last username just left (the list was showing): the text fades
    // in, the way it fades out — it used to snap into place.
    showResultsEmpty(!listWasHidden);
  }
}

// List 3 laid over its own place (its rows popping out) while the empty
// text takes that place under it — and back in the flow.
function pinResultsList(listEl) {
  if (listEl._pin) return;
  const was = {};
  ['position', 'top', 'left', 'width', 'height', 'zIndex'].forEach(k => { was[k] = listEl.style[k]; });
  // (measured exactly: offsetTop rounds to whole pixels; layout px, the
  // guest preview being scaled down)
  const parent = listEl.offsetParent || listEl.parentElement;
  const r = listEl.getBoundingClientRect(), pr = parent.getBoundingClientRect();
  const k = (r.height / listEl.offsetHeight) || 1;
  const cs = getComputedStyle(listEl);
  const box = {
    top: (r.top - pr.top) / k - parent.clientTop + parent.scrollTop - (parseFloat(cs.marginTop) || 0),
    left: (r.left - pr.left) / k - parent.clientLeft + parent.scrollLeft - (parseFloat(cs.marginLeft) || 0),
    width: listEl.offsetWidth, height: listEl.offsetHeight
  };
  listEl._pin = was;
  Object.assign(listEl.style, { position: 'absolute', top: `${box.top}px`, left: `${box.left}px`, width: `${box.width}px`, height: `${box.height}px`, zIndex: '1' });
}
function unpinResultsList(listEl) {
  if (!listEl._pin) return;
  Object.assign(listEl.style, listEl._pin);
  listEl._pin = null;
}

// How many of list 3's rows to build straight away: enough to fill what
// can be on screen (the list's own scrolled view, or the window when the
// list grows with the page), plus a margin. Rows are ~62px apart; 44 is
// a safe underestimate.
const ROW_TAIL_DELAY = 600; // after list 3's slide (ROW_MOTION_MS)
function initialRowBudget(listEl) {
  const view = Math.min(listEl.clientHeight || Infinity, window.innerHeight);
  return Math.ceil((listEl.scrollTop + view) / 44) + 20;
}

// Builds list 3's rows from `from` onwards in batches, one per frame,
// after `delay` — so they never compete with the slide. A newer render
// cancels it (it builds its own).
// Long lists load in pages: LIST_PAGE usernames at first, and scrolling
// to the end shows a small loading sign, then the next LIST_PAGE come in.
// (Every row of a big account at once slowed the whole page down.)
const LIST_PAGE = 60;
const ROWS_MORE_MS = 350; // how long the loading sign shows
let rowsMoreObserver = null;
// A loading sign at the end of a list; loadNext runs once it has been
// scrolled into view (and shown for a moment). It removes itself first.
function makeRowsMore(loadNext) {
  const el = document.createElement('div');
  el.className = 'rows-more';
  el.innerHTML = '<span class="rows-more-spinner" aria-hidden="true"></span>';
  el.setAttribute('role', 'status');
  el.setAttribute('aria-label', 'loading more');
  el._loadMore = loadNext;
  watchRowsMore(el);
  return el;
}
function watchRowsMore(el) {
  if (typeof IntersectionObserver !== 'function') { requestAnimationFrame(() => fireRowsMore(el)); return; }
  if (!rowsMoreObserver) {
    rowsMoreObserver = new IntersectionObserver(entries => entries.forEach(e => { if (e.isIntersecting) fireRowsMore(e.target); }), { rootMargin: '0px 0px 80px 0px' });
  }
  rowsMoreObserver.observe(el);
}
function fireRowsMore(el) {
  if (el._firing || !el.isConnected) return;
  el._firing = true;
  if (rowsMoreObserver) rowsMoreObserver.unobserve(el);
  el.classList.add('loading');
  setTimeout(() => {
    if (!el.isConnected) return;
    const load = el._loadMore;
    // (the sign fades out where it was while the next rows fade in — it
    // vanished and they popped in)
    const play = el.getClientRects().length ? captureGhost(el) : null;
    el.remove();
    if (load) load();
    if (play) play();
  }, ROWS_MORE_MS);
}

function appendRowTail(listEl, filtered, from, delay) {
  listEl.querySelectorAll(':scope > .rows-more').forEach(el => el.remove());
  if (from >= filtered.length) return;
  const token = (listEl._rowTailToken = {});
  let index = from;
  // This page: up to LIST_PAGE rows in the list (at least one batch).
  let pageEnd = Math.min(filtered.length, Math.max(LIST_PAGE, from));
  let later = false; // (a page after the first, scrolled to: its rows fade in)
  const run = () => {
    if (listEl._rowTailToken !== token) return;
    const end = Math.min(pageEnd, index + 150);
    dropExitSpacers(listEl);
    listEl.insertAdjacentHTML('beforeend', filtered.slice(index, end)
      .map((user, i) => renderUnfollowerRowHtml(user, index + i).replace('class="user-row', 'class="user-row row-tail'))
      .join(''));
    if (later) { let r = listEl.lastElementChild; for (let k = end - index; k > 0 && r; k--, r = r.previousElementSibling) fadeIn(r); }
    // (selected rows drawn later than the rest keep their outline)
    if (window.igFeatures && window.igFeatures.markSelected) window.igFeatures.markSelected(listEl);
    index = end;
    if (index < pageEnd) { requestAnimationFrame(run); return; }
    reindexUnfollowerRows();
    if (index >= filtered.length) { listEl._rowTailToken = null; return; }
    listEl.appendChild(makeRowsMore(() => {
      if (listEl._rowTailToken !== token) return;
      pageEnd = Math.min(filtered.length, index + LIST_PAGE);
      later = true;
      requestAnimationFrame(run);
    }));
  };
  setTimeout(() => requestAnimationFrame(run), delay);
}

// Updates list 3 in place for an animated change, keeping each row that
// stays as the SAME element. A full innerHTML re-render replaced every row,
// throwing away the motion each was in the middle of (including the clip
// that tucks a row sliding in behind the one above it) — rows restarted
// from wherever they were, unclipped, so rapid changes (e.g. usernames
// coming back from the submenus one after another) looked choppy, with
// rows overlapping. Kept rows are just moved into their new order and get
// an extra shift (see the row motion engine) for how far that moved them,
// on top of whatever they were already doing.
function reconcileUnfollowerRows(listEl, filtered, { animate, resumeTops, renamedFrom, keptExits }) {
  // Reads and writes are kept in separate passes: interleaving them (read a
  // row's position, change its style, read the next…) forces a full layout
  // per row — ~100ms for a few hundred rows, all of it before the first
  // frame of the animation can paint.
  const DURATION = ROW_MOTION_MS;
  const live = new Map();
  listEl.querySelectorAll('.user-row:not(.username-exit)').forEach(row => live.set(row.dataset.username, row));
  // Rows' offsetTop is measured against the list, so it must be their
  // offset parent before the first read (not only before the writes, which
  // measured the first-ever update against a different parent).
  if (getComputedStyle(listEl).position === 'static') listEl.style.position = 'relative';

  // Build only up to what can be on screen (+ margin) now: past that, the
  // first username without a row yet is where the rest is left to
  // appendRowTail. Rows already there before it are kept as usual.
  const viewBottomEstimate = listEl.scrollTop + Math.min(listEl.clientHeight || Infinity, window.innerHeight);
  let onScreenRows = 0;
  live.forEach(row => { if (row.offsetTop < viewBottomEstimate) onScreenRows++; });
  const budget = Math.max(initialRowBudget(listEl), onScreenRows + 20);
  let cut = filtered.length;
  for (let i = budget; i < filtered.length; i++) {
    if (!live.has(filtered[i].username)) { cut = i; break; }
  }
  filtered = filtered.slice(0, cut);

  const wanted = new Set(filtered.map(u => u.username));
  const renamedEls = new Set(renamedFrom.values());

  // --- READ: where everything is before the change. Layout numbers only
  // (offsetTop/offsetHeight — cheap once laid out); per-row
  // getBoundingClientRect / getComputedStyle calls cost most of this
  // function with a few hundred rows. Visibility is judged in the list's
  // own scrolled viewport, in the same layout px.
  const listRect = listEl.getBoundingClientRect();
  const visualScale = (listRect.height / listEl.offsetHeight) || 1;
  // "On screen" is generous — a screen's height either side of the list's
  // view: the page's layout can still move right after this (a pill above
  // the list hiding, the phone's toolbar), and a row judged just out of
  // sight then showed up in place while the rest slid in.
  const margin = window.innerHeight || 800;
  const viewTop = listEl.scrollTop - margin;
  const viewBottom = listEl.scrollTop + listEl.clientHeight + margin;
  const offScreen = (top, height) => top + height <= viewTop || top >= viewBottom;
  const anyRow = live.values().next().value || listEl.querySelector('.user-row');
  const rowGap = anyRow ? (parseFloat(getComputedStyle(anyRow).marginBottom) || 0) : 0;
  const before = new Map(); // row -> { top, height, left, width }
  live.forEach(row => {
    before.set(row, { top: row.offsetTop, height: row.offsetHeight, left: row.offsetLeft, width: row.offsetWidth });
  });

  // --- WRITE: remove / pin / reorder / create.
  // A row still sliding out because of an earlier change whose username is
  // back: drop it — a fresh row reverses in from where it was (resumeTops).
  const resumePop = new Map(); // (a search's row popping out and back: how far out it was)
  listEl.querySelectorAll('.user-row.username-exit').forEach(row => {
    if (row.dataset.renderExit && wanted.has(row.dataset.username)) {
      const shown = popShown(row);
      if (shown !== null) resumePop.set(row.dataset.username, shown);
      stopRowMotion(row);
      row.remove();
    }
  });
  // Rows leaving: pinned out of flow at their layout slot (their motion
  // keeps going), then slid out like a deleted row. Rows edited into a new
  // username (typing), or off screen, just go.
  const leaving = [];
  live.forEach((row, name) => {
    if (wanted.has(name)) return;
    const b = before.get(row);
    if (!animate || renamedEls.has(row) || offScreen(b.top, b.height)) {
      stopRowMotion(row);
      row.remove();
      return;
    }
    row.classList.remove('selected');
    row.classList.add('username-exit');
    row.dataset.renderExit = '1';
    row.style.position = 'absolute';
    row.style.top = `${b.top}px`;
    row.style.left = `${b.left}px`;
    row.style.width = `${b.width}px`;
    row.style.margin = '0';
    // (searching: under the rows, which glide over it as it pops out — the
    // dashboard's; see below)
    row.style.zIndex = rowPop ? '0' : '1';
    leaving.push(row);
  });
  const template = document.createElement('template');
  const ordered = filtered.map((user, index) => {
    const existing = live.get(user.username);
    if (existing) {
      existing.classList.toggle('selected', index === state.selectedIndex);
      return existing;
    }
    template.innerHTML = renderUnfollowerRowHtml(user, index).trim();
    return template.content.firstElementChild;
  });
  const fragment = document.createDocumentFragment();
  ordered.forEach(row => fragment.appendChild(row));
  // (After a blank a bottom removal left at the top, which stays first;
  // rows popping out, laid over their old places, don't count.)
  let first = listEl.firstChild;
  while (first && first.classList && first.classList.contains('username-exit')) first = first.nextSibling;
  listEl.insertBefore(fragment, first && first.classList && first.classList.contains('row-top-spacer') ? first.nextSibling : first);
  // Searching: rows popping out go first, so the rows that stay are drawn
  // over them as they glide to their new places (the dashboard's).
  if (rowPop) leaving.forEach(row => listEl.insertBefore(row, listEl.firstChild));
  // Still-sliding-out rows stay (out of flow, so order doesn't matter).
  keptExits.forEach(row => { if (row.parentElement !== listEl) listEl.appendChild(row); });
  takeExitSpacers(listEl, ordered.length - live.size);
  reindexUnfollowerRows();

  // --- READ: where everything is after it.
  const after = ordered.map(row => ({ row, top: row.offsetTop, height: row.offsetHeight }));

  // --- MOTION (queued; written on the next motion step, not here).
  after.forEach(({ row, top, height }) => {
    const name = row.dataset.username;
    const was = live.has(name) ? before.get(live.get(name))
      : (renamedFrom.has(name) ? before.get(renamedFrom.get(name)) : null);
    if (was) {
      // Kept (or edited) row: shift by how far it moved — unless it's off
      // screen both before and after, where nobody would see it.
      if (offScreen(was.top, was.height) && offScreen(top, height)) return;
      addRowShift(row, was.top - top, DURATION);
      return;
    }
    const resumeTop = resumeTops.get(name);
    if (resumeTop !== undefined) {
      // Was mid-slide out and is back: reverse from exactly where it is.
      const dy = (resumeTop - row.getBoundingClientRect().top) / visualScale;
      if (rowPop || resumePop.has(name)) {
        // (from where it's drawn: the pop's own drop counted out of the glide)
        const was = resumePop.has(name) ? resumePop.get(name) : 0;
        addRowShift(row, dy - 14 * (1 - was), DURATION);
        popRowIn(row, was);
        return;
      }
      if (dy < 0) slideRowIn(row, -dy, DURATION);
      else addRowShift(row, dy, DURATION);
      return;
    }
    if (!animate || offScreen(top, height)) return;
    if (rowPop) popRowIn(row);
    else slideRowIn(row, height, DURATION); // its own height (the dashboard's row slide)
  });
  leaving.forEach(row => {
    if (rowPop) popRowOut(row, () => row.remove());
    else slideRowOut(row, before.get(row).height, DURATION, () => row.remove());
  });
  stepRowMotion();
  return cut; // where the rest of the rows start (appendRowTail)
}

// Rows the re-render above just replaced: any whose username is no longer
// in the list (and that was on screen) is put back, pinned out of flow at
// exactly where it was, and slides out with the same slide a deleted row
// gets. Off-screen ones are just dropped — nobody would see them move,
// and a cleared list can hold hundreds.
function animateResultsExits(listEl, previousRows) {
  if (previousRows.size === 0) return;
  const DURATION = ROW_MOTION_MS;
  const stillHere = new Set(Array.from(listEl.querySelectorAll('.user-row:not(.username-exit)')).map(r => r.dataset.username));
  const leaving = Array.from(previousRows.keys()).filter(row => !stillHere.has(row.dataset.username));
  if (leaving.length === 0) return;

  const listRect = listEl.getBoundingClientRect();
  const visualScale = (listRect.height / listEl.offsetHeight) || 1;
  if (getComputedStyle(listEl).position === 'static') listEl.style.position = 'relative';

  leaving.forEach(row => {
    const rect = previousRows.get(row);
    if (!rect || rect.bottom <= listRect.top || rect.top >= listRect.bottom) return;
    // (one mid-pop goes on from how far in it was, from its own spot)
    const shown = rowPop ? popShown(row) : null;
    const drop = shown === null ? 0 : 14 * (1 - shown) * visualScale;
    stopRowMotion(row);
    row.classList.remove('selected');
    row.classList.add('username-exit');
    row.dataset.renderExit = '1';
    row.style.position = 'absolute';
    row.style.top = `${(rect.top - drop - listRect.top) / visualScale + listEl.scrollTop}px`;
    row.style.left = `${(rect.left - listRect.left) / visualScale + listEl.scrollLeft}px`;
    row.style.width = `${rect.width / visualScale}px`;
    row.style.margin = '0';
    row.style.zIndex = '1';
    listEl.appendChild(row);
    if (rowPop) popRowOut(row, () => row.remove(), shown);
    else slideRowOut(row, row.offsetHeight, DURATION, () => row.remove());
  });
  stepRowMotion();
}

function animateResultsReentry(listEl, previousTops, resumeTops = new Map(), { enter = true, rowSelector = '.user-row' } = {}) {
  const DURATION = ROW_MOTION_MS;
  const rows = Array.from(listEl.querySelectorAll(`${rowSelector}:not(.username-exit)`));
  if (rows.length === 0) return;

  // getBoundingClientRect is in visual px, inline translateY in layout px —
  // they differ inside the guest preview's scaled-down grid, so convert
  // (same reasoning as exitListRow's visualScale).
  const visualScale = (listEl.getBoundingClientRect().height / listEl.offsetHeight) || 1;

  const listRect = listEl.getBoundingClientRect();
  // Generous (see reconcileUnfollowerRows): a row just past the list's
  // edge right now can be in view a moment later.
  const margin = window.innerHeight || 800;
  const offScreen = (top, height) => top + height <= listRect.top - margin || top >= listRect.bottom + margin;
  rows.forEach(row => {
    const previousTop = previousTops.get(row.dataset.username);
    const resumeTop = resumeTops.get(row.dataset.username);
    if (previousTop === undefined && resumeTop !== undefined && !rowPop) {
      // Was mid-slide out and is back: reverse from exactly where it is.
      // (searching: it pops in afresh, as any row the search brings)
      const dy = (resumeTop - row.getBoundingClientRect().top) / visualScale;
      if (rowPop) { addRowShift(row, dy, DURATION); popRowIn(row); return; }
      if (dy < 0) {
        slideRowIn(row, -dy, DURATION);
      } else if (dy > 0) {
        addRowShift(row, dy, DURATION);
      }
      return;
    }
    if (previousTop === undefined) {
      if (!enter) return;
      // Only rows actually on screen — pasting a whole list can add hundreds.
      const rect = row.getBoundingClientRect();
      if (offScreen(rect.top, rect.height)) return;
      // New to the list: slide down into place from its own height above,
      // emerging from its own slot's top edge from the first frame (the
      // dashboard's row slide; see slideRowIn).
      if (rowPop) popRowIn(row);
      else slideRowIn(row, row.offsetHeight, DURATION);
      return;
    }
    // Already here: FLIP from where it was to where it is now (skipping
    // rows that are off screen both before and after — nobody sees them).
    const rect = row.getBoundingClientRect();
    if (offScreen(previousTop, rect.height) && offScreen(rect.top, rect.height)) return;
    addRowShift(row, (previousTop - rect.top) / visualScale, DURATION);
  });
  stepRowMotion();
}

// -------------------------------------------------------------
// Input Handlers & File Reading
// -------------------------------------------------------------

// Debounce helper to prevent lags on massive lists
function debounce(fn, delay) {
  let timeout, pending = null;
  const run = function(...args) {
    clearTimeout(timeout);
    pending = { self: this, args };
    timeout = setTimeout(() => { pending = null; fn.apply(this, args); }, delay);
  };
  // (now, if one is waiting: a list left, or another account picked, before
  // its wait ran out lost what was typed)
  run.flush = () => { if (!pending) return; clearTimeout(timeout); const p = pending; pending = null; fn.apply(p.self, p.args); };
  return run;
}

// Where list 1 ('following') / list 2 ('followers') are saved for whatever
// is selected — the account's own key, or '_global_' with no account. Edits
// used to go to one shared 'following_users' key whichever account was
// selected, and logging in loaded that key over the selected account's own
// list — showing (and then saving) another account's usernames in it.
function listStorageKey(type) {
  const acc = state.selectedAccountUsername ? state.selectedAccountUsername.toLowerCase() : '_global_';
  return `${type}_users_${acc}`;
}

// The box shows only "@name"s, so reading it back after an edit lost every
// account's follow date and profile link (sorting by date and the export's
// dates then had nothing). Names already in the list keep what was saved;
// pasted export text that has its own details keeps those.
function keepSavedDetails(parsed, previous) {
  const saved = new Map(previous.map(user => [user.username, user]));
  return parsed.map(user => {
    const before = saved.get(user.username);
    return before && !user.timestamp ? before : user;
  });
}

const handleFollowingInput = debounce(function() {
  const searchFollowingInput = document.getElementById('search-following');
  if (searchFollowingInput && searchFollowingInput.value.trim() !== '') {
    return;
  }
  const rawText = elements.inputFollowing.value;
  const existingPendingMap = new Map();
  state.following.forEach(user => {
    if (user.isPendingRequest) existingPendingMap.set(user.username, true);
  });
  const parsed = keepSavedDetails(parseInput(rawText), state.following).map(user => {
    if (existingPendingMap.has(user.username)) {
      return { ...user, isPendingRequest: true };
    }
    return user;
  });
  state.following = deduplicateEntries(parsed);
  storageSet(listStorageKey('following'), JSON.stringify(state.following));
  updateListUI('following');
  calculateUnfollowers({ animate: true, matchRenames: true });
}, 250);

// Text typed into list 1 or 2 still waiting out its 250ms counts now, into
// the account it was typed for: a cloud copy landing in that wait wrote over
// it, and picking another account straight after typing lost it
function flushListInputs() {
  try { handleFollowingInput.flush(); handleFollowersInput.flush(); } catch (e) {}
}

const handleFollowersInput = debounce(function() {
  const searchFollowersInput = document.getElementById('search-followers');
  if (searchFollowersInput && searchFollowersInput.value.trim() !== '') {
    return;
  }
  const rawText = elements.inputFollowers.value;
  const parsed = keepSavedDetails(parseInput(rawText), state.followers);
  state.followers = deduplicateEntries(parsed);
  storageSet(listStorageKey('followers'), JSON.stringify(state.followers));
  updateListUI('followers');
  calculateUnfollowers({ animate: true, matchRenames: true });
}, 250);

// `render: false` (imports): list 3 isn't redrawn per file — the import
// redraws it once, animated, when every file is in (processImportFiles).
function readAndProcessFile(file, type, append = false, isPending = false, { render = true, parsed: given = null } = {}) {
  return new Promise((resolve) => {
    if (!file) {
      resolve();
      return;
    }
    const apply = (content) => {
      let parsed = given || parseInput(content); // (already parsed when the import checked it first)
      if (isPending) {
        parsed = parsed.map(user => ({ ...user, isPendingRequest: true }));
      }
      const combined = append ? [...state[type], ...parsed] : parsed;
      const deduplicated = deduplicateEntries(combined);
      
      // Store complete parsed data directly in state to preserve dates & full names
      state[type] = deduplicated;

      // Save to the correct localStorage key (account-scoped if an account is selected)
      storageSet(listStorageKey(type), JSON.stringify(deduplicated));
      
      // Format clean list of usernames for visual display inside the textarea
      setListBox(type, deduplicated);
      
      updateListUI(type);
      if (!render) {
        resolve();
        return;
      }
      calculateUnfollowers();
      // Debounce delay buffer to ensure recalculation finishes before next file
      setTimeout(resolve, 300);
    };
    if (given) { apply(''); return; }
    const reader = new FileReader();
    reader.onload = (e) => apply(e.target.result);
    reader.onerror = () => resolve(); // (an unreadable file left the import waiting forever)
    reader.readAsText(file);
  });
}

function smoothClearTextarea(textareaEl, callback) {
  if (!textareaEl) {
    if (callback) callback();
    return;
  }

  if (textareaEl.value.trim() !== '') {
    textareaEl.classList.add('textarea-fade-out');
    setTimeout(() => {
      textareaEl.value = '';
      textareaEl.classList.remove('textarea-fade-out');
      if (callback) callback();
    }, reducedMotion() ? 0 : ROW_MOTION_MS); // the text's fade (style.css, .textarea-fade-out) — reduce motion: nothing fades, the box and its list emptied half a second late
  } else {
    textareaEl.value = '';
    if (callback) callback();
  }
}

async function clearAllLists(animate = true, { render = true } = {}) {
  if (animate) {
    const promises = [];
    if (elements.inputFollowing && elements.inputFollowing.value.trim() !== '') {
      promises.push(new Promise(res => smoothClearTextarea(elements.inputFollowing, res)));
    } else if (elements.inputFollowing) {
      elements.inputFollowing.value = '';
    }

    if (elements.inputFollowers && elements.inputFollowers.value.trim() !== '') {
      promises.push(new Promise(res => smoothClearTextarea(elements.inputFollowers, res)));
    } else if (elements.inputFollowers) {
      elements.inputFollowers.value = '';
    }

    if (promises.length > 0) {
      await Promise.all(promises);
    }
  } else {
    if (elements.inputFollowing) elements.inputFollowing.value = '';
    if (elements.inputFollowers) elements.inputFollowers.value = '';
  }

  state.following = [];
  storageSet(listStorageKey('following'), '[]');
  state.followers = [];
  storageSet(listStorageKey('followers'), '[]');

  state.selectedIndex = -1;
  updateListUI('following');
  updateListUI('followers');
  if (render) calculateUnfollowers();
}

/**
 * Reads a file's text content and looks for "Generated by <username> on ..." to extract the Instagram username.
 * Returns a Promise that resolves with the username string or null if not found.
 */
function extractUsernameFromFile(file) {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = function(e) {
      const content = e.target.result;
      // Match "Generated by <username> on" (case-insensitive)
      const match = content.match(/Generated\s+by\s+(\S+)\s+on\s/i);
      resolve(match ? accountNameFromFile(match[1]) : null);
    };
    reader.onerror = function() {
      resolve(null);
    };
    reader.readAsText(file);
  });
}

// At most this many account chips (the demo counts as one). Accounts saved
// before the limit stay; only adding a new one past it is refused.
const MAX_ACCOUNTS = 3;
function isNewAccountOverLimit(username) {
  normalizeInstagramAccounts();
  const lower = String(username || '').toLowerCase();
  const accounts = state.instagramAccounts || [];
  const exists = accounts.some(acc => acc.originalUsername.toLowerCase() === lower
    || acc.username.toLowerCase() === lower); // (a renamed chip, the demo too, by the name it shows)
  return !exists && accounts.length >= MAX_ACCOUNTS;
}
function showAccountLimitAlert() {
  return showSiteAlert('account couldn’t be added', `up to ${MAX_ACCOUNTS} accounts — delete one first`);
}

/**
 * Ensures an Instagram account exists and is selected. If the account doesn't exist,
 * it creates it. Then selects it and loads its data so imports go to the right account.
 */
function ensureAccountSelected(username, { renderResults = true } = {}) {
  if (!username) return;
  flushListInputs();

  const usernameLower = username.toLowerCase();

  normalizeInstagramAccounts();

  // Real files for the demo chip's name turn the demo into that real
  // account (same spot in the chips), unless a real one already exists.
  const demoIndex = state.instagramAccounts.findIndex(acc => isDemoAccount(acc) && acc.username.toLowerCase() === usernameLower);
  // (a chip renamed to that name is the real one too: the export went into the demo instead)
  const realExists = state.instagramAccounts.some(acc => !isDemoAccount(acc) && (acc.originalUsername.toLowerCase() === usernameLower || String(acc.username || '').toLowerCase() === usernameLower));
  if (demoIndex >= 0 && !realExists) {
    const demoSelected = state.selectedAccountUsername && state.selectedAccountUsername.toLowerCase() === DEMO_ID;
    state.instagramAccounts[demoIndex] = { username, originalUsername: username };
    if (demoSelected) state.selectedAccountUsername = null; // nothing of the demo is saved over
    clearDemoData();
    saveAccountsList();
  }

  // Check if account already exists by matching originalUsername (case-insensitive),
  // else a chip renamed to this name (its files made a second chip)
  let existingIndex = state.instagramAccounts.findIndex(
    acc => acc.originalUsername.toLowerCase() === usernameLower
  );
  if (existingIndex < 0) existingIndex = state.instagramAccounts.findIndex(acc => !isDemoAccount(acc) && acc.username.toLowerCase() === usernameLower);

  if (existingIndex >= 0) {
    // Account exists — select it if it's not already selected
    const originalName = state.instagramAccounts[existingIndex].originalUsername;
    if (!state.selectedAccountUsername || state.selectedAccountUsername.toLowerCase() !== originalName.toLowerCase()) {
      if (state.selectedAccountUsername) {
        saveCurrentAccountData();
      }
      state.selectedAccountUsername = originalName;
      storageSet('selected_instagram_account', state.selectedAccountUsername);
      loadAccountData(state.selectedAccountUsername, true, true, { renderResults }); // like selecting its chip
    }
  } else {
    // Account doesn't exist — create it and select it
    if (state.selectedAccountUsername) {
      saveCurrentAccountData();
    }
    const newAcc = { username: username, originalUsername: username };
    state.instagramAccounts.push(newAcc);
    saveAccountsList();
    state.selectedAccountUsername = username;
    storageSet('selected_instagram_account', username);
    loadAccountData(username, true, true, { renderResults }); // its chip fades in, like adding one by hand
  }

  renderAccountChips();
}

// The export's other relationship lists (requests you sent that are still
// pending, close friends, blocked, restricted) are kept per account, apart
// from lists 1 and 2: shown in list 3's results tab (features.js). A list
// that's null was never imported; [] was imported and is empty.
// A list file no username could be found in: does it hold people all the
// same (a changed export, a file cut short), or is it a list with no one in
// it? The first is left alone ("couldn’t be read", the old list kept); the
// second is an empty list. People show as a link to a profile (not the
// page's own help / privacy footer, nor a bare link home: those made an
// HTML list with no one left in it "unreadable" — whoever was unblocked
// stayed listed, and an account following no one couldn't be imported as
// HTML), as an export's entries, as any filled list in JSON, or as dates in
// a page; plain text that isn't a list of usernames is unread too. Nothing
// at all in the file is not a list.
function holdsUnreadPeople(text) {
  const t = String(text || '').replace(/^\uFEFF/, '').trim();
  if (!t) return true;
  if (/string_list_data|instagr\.am\/[\w.]/i.test(t)) return true;
  // (a link to one of Instagram's own pages — log in, legal, download — is not a person)
  const links = /(?:^|[^\w.-])(?:(?!help\.|privacycenter\.|about\.)[\w-]+\.)*instagram\.com\/(?:_u\/)?([\w.?%][\w.]*)/gi;
  for (let m; (m = links.exec(t));) if (!NON_PROFILE_PATHS.has(m[1].toLowerCase())) return true;
  if (t[0] === '{' || t[0] === '[') {
    try {
      const filled = (v, depth) => depth < 6 && v && typeof v === 'object' && (Array.isArray(v) ? v.length > 0 : Object.values(v).some(x => filled(x, depth + 1)));
      return !!filled(JSON.parse(t), 0);
    } catch (e) { return true; } // (cut short)
  }
  // (the "requested from … to …" line of an export for a date range is the page's own date, not a person's)
  if (/<\w/.test(t)) return !!findExportDate(t.replace(/<(script|style|time)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]*>/g, ' '));
  return true; // (plain text that says something, none of it a username: names with spaces, a table)
}
const EXTRA_LIST_KINDS = ['pending', 'closeFriends', 'blocked', 'restricted'];
function extraListKind(nameLower) {
  if (!/\.(html|json|txt)$/.test(nameLower)) return null;
  if (nameLower.startsWith('pending_follow_requests')) return 'pending';
  if (nameLower.startsWith('close_friends')) return 'closeFriends';
  if (/^blocked_(profiles|accounts|users)/.test(nameLower)) return 'blocked';
  if (/^restricted_(profiles|accounts|users)/.test(nameLower)) return 'restricted';
  return null;
}
function extraListsKey(acc) {
  return `extra_lists_${acc ? String(acc).toLowerCase() : '_global_'}`;
}
function readExtraLists(acc) {
  try {
    const v = JSON.parse(storageGet(extraListsKey(acc)) || 'null');
    return v && typeof v === 'object' ? v : {};
  } catch (e) {
    return {};
  }
}
function writeExtraLists(acc, lists) {
  storageSet(extraListsKey(acc), JSON.stringify(lists));
}
// Replaced by features.js: redraws what shows these lists.
function extraListsChanged() {}
// Just the account fields (a pending request was marked as one when it used
// to be merged into list 1).
function cleanExtraEntry(user) {
  const { isPendingRequest, ...rest } = user;
  return rest;
}
function readFileText(file) {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = (e) => resolve(e.target.result || '');
    reader.onerror = () => resolve('');
    reader.readAsText(file);
  });
}

// Instagram sends the export as a .zip. It's opened right here: only the
// files the app reads are taken out of it, each read on its own from the
// zip (an export with photos can be huge — it's never loaded whole).
// (the names a list is taken under on its own too — "following (1).json",
// "followers.txt": a saved import keeps the names it was picked under, and
// its zip, uploaded again, dropped them and said its lists couldn't be found)
const LIST_NAME = /^follow(ing|ers)(_\d+)?( ?\(\d+\))?\.(html|txt|json)$/;
// (an export downloaded as html has its profile file as html too)
const isInfoFile = (name) => /^personal_information\.(json|html)$/.test(String(name).toLowerCase());
const ZIP_WANTED = (name) => LIST_NAME.test(name) || isInfoFile(name) || UNFOLLOWED_FILE.test(name) || !!extraListKind(name);
const ZIP_ENTRY_MAX = 100 * 1024 * 1024;
// (a zip inside the zip — the export zipped again, or with others — is
// looked into, one deep, when there are no lists beside it: it said its
// lists couldn't be found)
const ZIP_INNER_MAX = 512 * 1024 * 1024;
async function unzipImportFiles(zip, deep = false) {
  const size = zip.size;
  const read = async (start, len) => new DataView(await zip.slice(start, start + len).arrayBuffer());
  // End of the central directory (the zip's table of contents), from the tail.
  const tailLen = Math.min(size, 65557 + 20);
  const tail = await read(size - tailLen, tailLen);
  let eocd = -1;
  for (let i = tailLen - 22; i >= 0; i--) { if (tail.getUint32(i, true) === 0x06054b50) { eocd = i; break; } }
  // (no table of contents: not a zip, or one whose download stopped short —
  // said so, rather than "lists couldn't be found")
  if (eocd < 0) { const none = []; none.broken = true; return none; }
  let count = tail.getUint16(eocd + 10, true);
  let cdSize = tail.getUint32(eocd + 12, true);
  let cdOff = tail.getUint32(eocd + 16, true);
  // Big zips (zip64) keep the real numbers in another record.
  if ((count === 0xffff || cdSize === 0xffffffff || cdOff === 0xffffffff) && eocd >= 20 && tail.getUint32(eocd - 20, true) === 0x07064b50) {
    const z64 = await read(Number(tail.getBigUint64(eocd - 12, true)), 56);
    count = Number(z64.getBigUint64(32, true));
    cdSize = Number(z64.getBigUint64(40, true));
    cdOff = Number(z64.getBigUint64(48, true));
  }
  const cd = await read(cdOff, cdSize);
  const utf8 = new TextDecoder();
  const out = [];
  const innerZips = [];
  let p = 0;
  for (let n = 0; n < count && p + 46 <= cd.byteLength; n++) {
    if (cd.getUint32(p, true) !== 0x02014b50) break;
    const method = cd.getUint16(p + 10, true);
    let csize = cd.getUint32(p + 20, true);
    let usize = cd.getUint32(p + 24, true);
    const nameLen = cd.getUint16(p + 28, true), extraLen = cd.getUint16(p + 30, true), commentLen = cd.getUint16(p + 32, true);
    let local = cd.getUint32(p + 42, true);
    // (a zip made by an old Windows tool writes its folders with "\": every
    // file then read as one long name, and no list was found in it)
    const name = utf8.decode(new Uint8Array(cd.buffer, cd.byteOffset + p + 46, nameLen)).replace(/\\/g, '/');
    if (csize === 0xffffffff || usize === 0xffffffff || local === 0xffffffff) {
      for (let e = p + 46 + nameLen, end = e + extraLen; e + 4 <= end;) {
        const id = cd.getUint16(e, true), len = cd.getUint16(e + 2, true);
        if (id === 1) {
          let q = e + 4;
          if (usize === 0xffffffff) { usize = Number(cd.getBigUint64(q, true)); q += 8; }
          if (csize === 0xffffffff) { csize = Number(cd.getBigUint64(q, true)); q += 8; }
          if (local === 0xffffffff) local = Number(cd.getBigUint64(q, true));
        }
        e += 4 + len;
      }
    }
    p += 46 + nameLen + extraLen + commentLen;
    const base = name.split('/').pop();
    if (!deep && base && !name.startsWith('__MACOSX/') && !base.startsWith('._') && /\.zip$/i.test(base) && usize <= ZIP_INNER_MAX && innerZips.length < 5 && (method === 0 || method === 8)) innerZips.push({ method, local, csize, usize, base });
    if (!base || name.startsWith('__MACOSX/') || !ZIP_WANTED(base.toLowerCase())) continue;
    if (name.includes('/')) out.nested = true; // (instagram's own: its files in folders)
    // (a list file is a few megabytes: one saying more — or more of them than any export has — is never opened: a small
    // crafted zip, inflated whole, held the import up for good)
    if (usize > ZIP_ENTRY_MAX || out.length >= 400) continue;
    const head = await read(local, 30);
    const start = local + 30 + head.getUint16(26, true) + head.getUint16(28, true);
    const raw = zip.slice(start, start + csize);
    let data;
    if (method === 0) data = raw;
    else if (method === 8) {
      // (stopped once it's grown past what it said, or past the most a list file is: its stated size can lie)
      let grown = 0;
      const cap = new TransformStream({ transform(chunk, ctl) { grown += chunk.byteLength; if (grown > Math.min(ZIP_ENTRY_MAX, usize + 1024)) ctl.error(new Error('zip entry larger than it says')); else ctl.enqueue(chunk); } });
      try { data = await new Response(raw.stream().pipeThrough(new DecompressionStream('deflate-raw')).pipeThrough(cap)).blob(); } catch (err) { console.error('Zip entry skipped:', base, err); continue; }
    }
    else continue;
    out.push(new File([data], base, { type: /\.html$/i.test(base) ? 'text/html' : 'application/json' }));
  }
  if (!out.length) {
    for (const z of innerZips) {
      try {
        const head = await read(z.local, 30);
        const start = z.local + 30 + head.getUint16(26, true) + head.getUint16(28, true);
        const raw = zip.slice(start, start + z.csize);
        let data = raw;
        if (z.method === 8) {
          let grown = 0;
          const cap = new TransformStream({ transform(chunk, ctl) { grown += chunk.byteLength; if (grown > Math.min(ZIP_INNER_MAX, z.usize + 1024)) ctl.error(new Error('zip entry larger than it says')); else ctl.enqueue(chunk); } });
          data = await new Response(raw.stream().pipeThrough(new DecompressionStream('deflate-raw')).pipeThrough(cap)).blob();
        }
        const got = await unzipImportFiles(new File([data], z.base), true);
        if (got.nested) out.nested = true;
        got.forEach(f => out.push(f));
      } catch (err) { console.error('Zip inside the zip skipped:', z.base, err); }
    }
  }
  return out;
}
// The account's username, from the export's own profile file (JSON exports
// have no "Generated by" line to read it from).
async function usernameFromPersonalInfo(file) {
  try {
    let found = null;
    const scan = (o) => {
      if (found || !o || typeof o !== 'object') return;
      if (o.Username && typeof o.Username.value === 'string' && o.Username.value.trim()) { found = o.Username.value.trim(); return; }
      Object.values(o).forEach(scan);
    };
    const text = await readFileText(file);
    if (/\.html$/i.test(file.name)) {
      // (its "Username" cell: the name after it in the same cell, else the next one)
      const doc = new DOMParser().parseFromString(text, 'text/html');
      for (const el of doc.body ? doc.body.querySelectorAll('*') : []) {
        const first = el.firstChild;
        if (!first || first.nodeType !== 3 || first.textContent.trim().toLowerCase() !== 'username') continue;
        const rest = el.textContent.trim().slice(first.textContent.trim().length).trim()
          || (el.nextElementSibling ? el.nextElementSibling.textContent.trim() : '');
        if (rest) { found = rest.split(/\s+/)[0]; break; }
      }
    } else scan(JSON.parse(text));
    return accountNameFromFile(found);
  } catch (e) {
    return null;
  }
}

// The files of the import that just finished (features.js saves them).
let lastImportFiles = [];
let lastImportWhole = false;
// (which lists this import had: a list that really dropped to 0 told apart from one not in it)
let lastImportSides = null;

// The accounts you unfollowed lately (sent with an export that covers a
// date range: they come off list 1 when it isn't sent whole).
const UNFOLLOWED_FILE = /^recently_unfollowed_profiles\.(html|json)$/;
// When an export covers a date range — Instagram's scheduled exports
// (google drive, daily) send only what's new in it: "Contains data you
// requested from <start> to <end>" — its start; null for a whole export.
function exportRangeStart(text) {
  const m = /requested from\s*<time[^>]*datetime="([^"]+)"/i.exec(text || '');
  const t = m ? Date.parse(m[1]) : NaN;
  return Number.isFinite(t) ? t : null;
}
// Which of the two lists a file is, by what's in it — never only by its
// name: a file renamed, saved twice ("followers (2).json"), or one list's
// file named as the other's was taken for whatever its name said (the
// owner's, Dec 23, 2026: "read the file the way a person would"). JSON by
// instagram's own keys (following.json is { relationships_following: … },
// followers_1.json a bare list); HTML by its title or first heading. null:
// it can't tell (a text copy, another of the export's files).
function listKindOf(text) {
  const t = String(text || '').trim();
  if (!t) return null;
  if (t[0] === '{' || t[0] === '[') {
    let data;
    try { data = JSON.parse(t); } catch (e) { return null; }
    if (Array.isArray(data)) return data.some(x => x && Array.isArray(x.string_list_data)) ? 'followers' : null;
    if (!data || typeof data !== 'object') return null;
    const keys = Object.keys(data);
    if (keys.includes('relationships_following')) return 'following';
    if (keys.includes('relationships_followers')) return 'followers';
    return null;
  }
  const head = (/<title[^>]*>([\s\S]*?)<\/title>/i.exec(t) || /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(t) || [])[1];
  const word = String(head || '').replace(/<[^>]*>/g, '').trim().toLowerCase();
  if (/^following$/.test(word)) return 'following';
  if (/^followers$/.test(word)) return 'followers';
  return null;
}

// A list from such an export is only what's new since its start (some come
// whole all the same — following does: then it has accounts from before).
// `have`: how many the list here holds now. A list from such an export far
// shorter than it is only what's new; one about as long is whole — an
// "all time" export says it was requested from a start too (the account's
// first day), and every follower came after it: its whole list was added to
// list 2, never replacing it, so no one ever left and "unfollowed you" and
// its history stood still for weeks (the owner's, Dec 23, 2026).
function isPartialList(text, parsed, have = 0) {
  const start = exportRangeStart(text);
  if (start === null) return false;
  if (have > 0 && parsed.length >= have / 2) return false;
  return !parsed.some(u => u.timestamp && new Date(u.timestamp).getTime() < start - 24 * 60 * 60 * 1000);
}

// `username`: whose export it is, when that's already known (google drive:
// from the export's folder name).
// While an import runs (files, a folder, a google drive sync), the account
// it's for stays the one on screen: another chip picked meanwhile had the
// import written into that account's lists instead (see selectAccount).
let importsRunning = 0;
function accountsBusy() {
  return importsRunning > 0 || !!(window.igFeatures && window.igFeatures.driveBusy && window.igFeatures.driveBusy());
}
// (said in a window: with no bar at the bottom — NO_TOAST — a chip tapped, a
// zip picked or "sync now" pressed during an import or a google drive sync
// did nothing, and nothing said why. One at a time, and never queued behind
// a window the import itself has up.)
let busySaid = false;
function sayAccountsBusy() {
  const overlay = document.getElementById('confirm-modal-overlay');
  if (busySaid || (overlay && !overlay.classList.contains('hidden'))) return;
  busySaid = true;
  const drive = !!(window.igFeatures && window.igFeatures.driveBusy && window.igFeatures.driveBusy());
  showSiteAlert(drive ? 'google drive is still syncing' : 'an import is still running', 'try again once it’s done').catch(() => {}).then(() => { busySaid = false; });
}
async function processImportFiles(files, isFolderUpload = false, opts = {}) {
  // Logged out (the guest preview): nothing is imported — a file dropped on
  // the page or a list header double-clicked made a real account, saved
  // into the next log-in. (Only the import button was locked.)
  if (elements.btnAddAccount && elements.btnAddAccount.disabled) return false;
  // One import at a time: a second one switched the selected account under
  // the first, whose lists then went into the other account. (Google
  // drive's own imports run one after another, while its sync counts as busy.)
  if (!opts.fromDrive && accountsBusy()) { sayAccountsBusy(); return false; }
  importsRunning++;
  // (the two boxes can't be typed in meanwhile: names typed or pasted while an
  // import ran were read a moment later as the new account's whole list 2 —
  // its own, just imported, gone, and nothing said. As when logged out.)
  const lockBoxes = (on) => { [elements.inputFollowing, elements.inputFollowers].forEach(box => { if (box) box.readOnly = on; }); };
  flushListInputs(); // (what was typed just before it began is the account on screen's, taken now — still waiting out its pause, it was read mid-import)
  lockBoxes(true);
  try { return await processImportFilesNow(files, isFolderUpload, opts); } finally {
    importsRunning--;
    if (importsRunning === 0) lockBoxes(!!document.body.classList.contains('auth-logged-out'));
  }
}
async function processImportFilesNow(files, isFolderUpload = false, { username = null, fromDrive = false } = {}) {
  if (!files || files.length === 0) return false;
  // Logged in, this user's data still on its way down (a reload with a
  // saved log-in): the import waits for it — made now, the download wrote
  // over it and it was gone. (Failed — offline — it goes ahead: kept and
  // merged in when the data comes; see retryCloudLoadWhenOnline.)
  for (let waited = 0; currentUser && (!cloudReady || cloudPulling) && !pendingCloudRetry && waited < 20000; waited += 200) {
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  // (still coming after 20s: not made now — the download wrote over it, and
  // its files went up in place of the cloud's own import of that number)
  if (currentUser && cloudPulling && !pendingCloudRetry) { // (a retry after a failed load lets it go ahead: it's merged in)
    await showSiteAlert('import couldn’t be started', 'your data is still loading — try again in a moment');
    return false;
  }

  // A .zip (what Instagram sends): its files are used as if the folder
  // inside it was picked.
  let knownUsername = username;
  let zipNamed = null; // (the account in instagram's own name for its zip — see "which account is this?")
  let followersSince = null; // (a date-range export's followers: from when — below)
  let fromZip = false;
  let infoFile = null; // (kept with the saved import's files: its zip, uploaded again, knows its account)
  const zips = Array.from(files).filter(f => /\.zip$/i.test(f.name));
  if (zips.length) {
    if (typeof DecompressionStream === 'undefined') {
      await showSiteAlert('zip couldn’t be opened', 'unzip it first, then upload the folder or its files');
      return false;
    }
    // (instagram names its zip "instagram-<account>-<date>-<code>.zip" — a
    // second download "… (1).zip": google drive's sync reads the account
    // there; by hand it was asked for with the one on screen filled in)
    if (zips.length === 1) { const m = /^instagram-([a-z0-9._]+)-\d{4}-\d{2}-\d{2}-[a-z0-9]+(?:\s*\(\d+\))?\.zip$/i.exec(zips[0].name); if (m) zipNamed = accountNameFromFile(m[1]); }
    let inner = [];
    let nested = false;
    let broken = 0;
    for (const zip of zips) {
      try { const got = await unzipImportFiles(zip); if (got.nested) nested = true; if (got.broken) broken++; inner = inner.concat(got); } catch (err) { broken++; console.error('Could not read zip:', err); }
    }
    // (every zip picked unreadable — cut short as it came down, or not a
    // zip: said as that, never "lists couldn't be found")
    if (broken === zips.length && !inner.length && Array.from(files).length === zips.length) {
      await showSiteAlert('zip couldn’t be opened', 'it isn’t whole — download it again from instagram');
      return false;
    }
    const infos = inner.filter(f => isInfoFile(f.name));
    const info = infos[0];
    // (exports of different accounts picked together: their lists were
    // put together into the first one's)
    const names = [...new Set((await Promise.all(infos.map(f => usernameFromPersonalInfo(f)))).filter(Boolean))];
    if (names.length > 1) {
      await showSiteAlert('exports couldn’t be imported together', `${names.map(n => `@${n}`).join(' and ')} — import one at a time`);
      return false;
    }
    if (names.length) knownUsername = names[0];
    infoFile = info || null;
    files = Array.from(files).filter(f => !zips.includes(f)).concat(inner.filter(f => !infos.includes(f)));
    // The whole export — instagram's zip, its files in folders. A saved
    // import's zip of single files (following and followers only) isn't:
    // taken as one, it emptied close friends, pending and the rest.
    if (nested) isFolderUpload = true;
    fromZip = true; // (one with nothing usable says so, rather than nothing happening)
  }
  // (a JSON export picked as a folder or as files: its username is in its
  // profile file too — only a zip's was read, and "which account is this?"
  // came up with the one on screen filled in)
  if (!knownUsername) {
    const info = Array.from(files).find(f => isInfoFile(f.name));
    if (info) { knownUsername = (await usernameFromPersonalInfo(info)) || null; infoFile = info; }
  }

  let importedFollowing = false;
  let importedFollowers = false;
  let invalidFiles = [];
  let validFilesToProcess = [];
  const unnamed = [];
  let checkedOld = false; // (asked about already: one question, never two in a row)

  for (const file of files) {
    const nameLower = file.name.toLowerCase();
    if (UNFOLLOWED_FILE.test(nameLower)) {
      validFilesToProcess.push({ file, type: 'unfollowedLately' });
      continue;
    }
    const extraKind = extraListKind(nameLower);
    if (extraKind) {
      validFilesToProcess.push({ file, type: 'extra', kind: extraKind });
      continue;
    }

    if (isFolderUpload) {
      // Folder upload: only the export's own relationship files, in either
      // of Instagram's export formats (HTML or JSON). Followers are split
      // across followers_1, followers_2, … for large accounts — take them
      // all (only followers_1.html used to be read, and .json never was).
      if (/^following\.(html|json)$/.test(nameLower)) {
        validFilesToProcess.push({ file, type: 'following', isPending: false });
      } else if (/^followers(_\d+)?\.(html|json)$/.test(nameLower)) {
        validFilesToProcess.push({ file, type: 'followers', isPending: false });
      }
    } else {
      // Individual upload (following.json used to be rejected, so a JSON
      // export only ever loaded its followers).
      // following.json, following_2.json, "following (1).json" — not
      // following_hashtags.json, which sits next to it in the export (its
      // hashtags were listed as accounts that don't follow back).
      if (/^following(_\d+)?( ?\(\d+\))?\.(html|txt|json)$/.test(nameLower)) {
        validFilesToProcess.push({ file, type: 'following', isPending: false });
      } else if (nameLower === 'followers_1.html' || nameLower === 'followers.html' || nameLower === 'followers_1.txt' || nameLower === 'followers.txt' || nameLower.startsWith('followers_') || nameLower.startsWith('followers')) {
        validFilesToProcess.push({ file, type: 'followers', isPending: false });
      } else if (/\.(html?|json)$/i.test(nameLower) && file.size < 50 * 1024 * 1024) {
        unnamed.push(file); // (named otherwise: looked at for what's in it, below)
      } else {
        invalidFiles.push(file.name);
      }
    }
  }
  // A file whose name doesn't say which list it is: what's in it does.
  for (const file of unnamed) {
    let kind = null;
    try { kind = listKindOf(await readFileText(file)); } catch (e) {}
    if (kind) validFilesToProcess.push({ file, type: kind, isPending: false });
    else invalidFiles.push(file.name);
  }

  if (validFilesToProcess.length > 0) {
    // Lists 1 and 2 first, then the extra lists.
    const mainFiles = validFilesToProcess.filter(item => item.type === 'following' || item.type === 'followers');
    const extraFiles = validFilesToProcess.filter(item => item.type === 'extra');
    const unfollowedFiles = validFilesToProcess.filter(item => item.type === 'unfollowedLately');
    // The username from a file's "Generated by X on ..." header (JSON
    // files don't have one, so look through them all).
    let extractedUsername = knownUsername;
    let switchedAccount = false;
    for (const item of extractedUsername ? [] : [...mainFiles, ...extraFiles]) {
      extractedUsername = await extractUsernameFromFile(item.file);
      if (extractedUsername) break;
    }
    if (!extractedUsername) {
      // Asked again when what's typed can't be a username (it imported
      // nothing without a word); a profile link is read for its username.
      // Cancelled, or left empty: nothing is imported (it carried on before,
      // replacing the lists of whatever account was on screen).
      // (the name its chip shows: a renamed one suggested its old name)
      const onScreen = state.selectedAccountUsername && state.selectedAccountUsername.toLowerCase() !== DEMO_ID
        ? (state.instagramAccounts || []).find(acc => acc.originalUsername.toLowerCase() === state.selectedAccountUsername.toLowerCase()) : null;
      let value = zipNamed || (onScreen ? (onScreen.username || onScreen.originalUsername) : ''); // (the zip's own name for it first: the one on screen may be another account)
      let note = 'the files don’t name their instagram account — enter its username';
      for (;;) {
        const answer = await showSiteConfirm("which account is this?", note, 'import', 'cancel', { value, placeholder: '@username' });
        if (answer == null) return false;
        const raw = String(answer).trim();
        // (a profile link — any of instagram's addresses — read for its name;
        // a link with no name in it, or instagram's own address, asked again)
        const linked = /instagram\.com/i.test(raw);
        const typed = raw
          .replace(/^(https?:\/\/)?([a-z0-9-]+\.)*instagram\.com\/?(?:_u\/)?/i, '').split(/[/?#]/)[0]
          .replace(/^@+/, '').toLowerCase(); // instagram usernames are lowercase
        if (!typed && !linked) return false;
        // (with the demo on, this was filled in as "__demo__": the real lists
        // went into the demo, and were gone with it)
        if (typed && typed !== DEMO_ID && !/instagram\.com/.test(typed) && /^[a-z0-9._]{1,30}$/.test(typed) && isValidUsername(typed)) { extractedUsername = typed; break; }
        value = String(answer);
        note = 'username couldn’t be read — enter it as instagram shows it';
      }
    }
    if (extractedUsername && isNewAccountOverLimit(extractedUsername)) {
      await showAccountLimitAlert();
      return false;
    }
    // (read before the account is made or picked: files that couldn't be
    // read left a new, empty account chip, selected)
    for (const item of mainFiles) {
      const text = await readFileText(item.file);
      item.text = text;
      item.parsed = parseInput(text) || [];
      // (the list its contents say it is, over what its name says)
      const kind = listKindOf(text);
      if (kind && kind !== item.type) item.type = kind;
    }
    const unreadable = mainFiles.filter(item => !item.parsed.length && holdsUnreadPeople(item.text));
    if (unreadable.length) {
      await showSiteAlert('lists couldn’t be read', unreadable.map(item => item.file.name).join(', '));
      return false;
    }
    if (extractedUsername) {
      // List 3 isn't redrawn with the account's old data first: it goes
      // straight to the imported result below, with each username's
      // unfollowed/starred choice already applied.
      const was = state.selectedAccountUsername;
      ensureAccountSelected(extractedUsername, { renderResults: false });
      switchedAccount = state.selectedAccountUsername !== was;
    }

    // Clear List 1 and List 2 smoothly, read every file, then update list 3
    // once, with list 3's slide: usernames that stay stay put, new ones
    // slide in, gone ones slide out. It used to redraw list 3 without
    // animation after the clear and after every file (with a 0.3s pause
    // each), so it snapped from one state to the next.
    // Only the extra lists (say, just close_friends.json): lists 1 and 2
    // are left as they are.
    // A list that's only what's new (an export covering a date range — see
    // isPartialList) is added to the one already here instead of
    // replacing it. Lists 1 and 2 are cleared only when both come whole.
    // Every list file is read and parsed once, before anything is cleared:
    // one that couldn't be read (or whose usernames couldn't be found — a
    // changed export) used to leave its list emptied, list 3 then showing
    // everyone, and that saved to the cloud.
    const partial = { following: false, followers: false };
    for (const type of ['following', 'followers']) {
      const ofType = mainFiles.filter(item => item.type === type);
      if (!ofType.length) continue;
      const have = (type === 'following' ? state.following : state.followers).length;
      // (a list split in files — followers_1, followers_2 … — counted together)
      const total = ofType.reduce((sum, item) => sum + ((item.parsed && item.parsed.length) || 0), 0);
      partial[type] = ofType.every(item => exportRangeStart(item.text) !== null && isPartialList(item.text, item.parsed, have)) && have > 0 && total < have / 2; // (nothing here yet: nothing to add to — taken whole, never said to be partial)
    }
    // (the start of a date-range export's followers — only who followed you since then is in it: no one who left can be
    // found from it. Said after the import: it was added to list 2 quietly, and "unfollowed you" and its history stayed
    // empty for weeks — the owner's, Dec 23, 2026)
    followersSince = partial.followers ? Math.min(...mainFiles.filter(item => item.type === 'followers').map(item => exportRangeStart(item.text))) : null;
    mainFiles.forEach(item => { item.text = null; }); // (not kept: an export's lists can be big)
    // A list far from the one here — a third gone, or 40% more — is asked
    // about before it replaces it: another account's files, an export cut
    // short, or one instagram was still making (Dec 7, 2026: 1,052 followers
    // came in from the wrong files and went out again a minute later — the
    // owner's, Dec 23, 2026: "notice when something looks off and say so").
    // Not on a google drive sync: no one there to answer.
    if (!fromDrive) {
      // An export older than the lists here (an old zip picked again) is
      // asked about before it puts them back to then: it's missing the
      // follows dated after it that the lists here have — 3 or more, so one
      // who followed and left since never asks (google drive already skips
      // an export older than the latest import; one picked by hand didn't —
      // the owner's, Dec 23, 2026).
      const ms = (u) => (u && u.timestamp ? new Date(u.timestamp).getTime() : NaN);
      const sides = ['followers', 'following'].filter(type => mainFiles.some(item => item.type === type) && !partial[type]);
      // (found one by one: every date handed to Math.max at once was more
      // than a browser takes — some 65,000 on an iphone, 125,000 on a
      // computer — and a big account's export stopped here, its lists left empty)
      let newest = -Infinity;
      sides.forEach(type => mainFiles.filter(item => item.type === type).forEach(item => item.parsed.forEach(u => { const t = ms(u); if (t > newest) newest = t; })));
      if (Number.isFinite(newest)) {
        const inFile = new Set(mainFiles.flatMap(item => item.parsed.map(u => `${item.type}:${u.username}`)));
        const after = sides.flatMap(type => (type === 'following' ? state.following : state.followers)
          .filter(u => ms(u) > newest + 24 * 60 * 60 * 1000 && !inFile.has(`${type}:${u.username}`)));
        if (after.length >= 3 && !(await showSiteConfirm('import an older export?', `it’s missing ${fmtNum(after.length)} follows from after ${formatDate(newest)} — your lists would go back to then`, 'import', 'cancel'))) return false;
        if (after.length >= 3) checkedOld = true;
      }
      const odd = [];
      for (const type of ['followers', 'following']) {
        const ofType = mainFiles.filter(item => item.type === type);
        if (!ofType.length || partial[type]) continue;
        const have = (type === 'following' ? state.following : state.followers).length;
        const got = new Set(ofType.flatMap(item => item.parsed.map(u => u.username))).size;
        // (an empty list where there were people is asked about whatever the
        // size: a small account's followers were emptied without a word)
        if ((have >= 50 && (got < have * 0.67 || got > have * 1.4)) || (have > 0 && got === 0)) odd.push(`${type} ${fmtNum(got)} — you had ${fmtNum(have)}`);
      }
      if (odd.length && !checkedOld && !(await showSiteConfirm('import these lists?', `${odd.join(' · ')} — they may be another account’s or cut short`, 'import', 'cancel'))) return false;
    }
    // (a whole export has its recently-unfollowed file too: it's still whole)
    const anyPartial = partial.following || partial.followers || (unfollowedFiles.length > 0 && !mainFiles.length);
    // Just one of the two lists (only following.json, say): the other is left
    // as it is — it used to be emptied too, list 3 then showing every account.
    const bothLists = ['following', 'followers'].every(type => mainFiles.some(item => item.type === type));
    if (bothLists && !anyPartial) await clearAllLists(true, { render: false });
    const wholeFollowing = mainFiles.some(item => item.type === 'following') && !partial.following;
    for (const item of mainFiles) {
      if (item.type === 'following') {
        await readAndProcessFile(item.file, 'following', importedFollowing || partial.following, item.isPending, { render: false, parsed: item.parsed });
        importedFollowing = true;
      } else if (item.type === 'followers') {
        await readAndProcessFile(item.file, 'followers', importedFollowers || partial.followers, item.isPending, { render: false, parsed: item.parsed });
        importedFollowers = true;
      }
    }
    // Accounts unfollowed in that range come off list 1 (unless it came
    // whole: it's already without them) — not one followed again since.
    let unfollowedLately = false;
    if (unfollowedFiles.length && !wholeFollowing) {
      const gone = new Map();
      for (const item of unfollowedFiles) {
        // (the latest unfollow, when one's listed more than once)
        (parseInput(await readFileText(item.file)) || []).forEach(u => { const t = u.timestamp ? new Date(u.timestamp).getTime() : Infinity; gone.set(u.username, Math.max(gone.has(u.username) ? gone.get(u.username) : -Infinity, t)); });
      }
      const kept = state.following.filter(u => {
        if (!gone.has(u.username)) return true;
        const followedAt = u.timestamp ? new Date(u.timestamp).getTime() : 0;
        return followedAt > gone.get(u.username);
      });
      if (kept.length !== state.following.length) {
        state.following = kept;
        storageSet(listStorageKey('following'), JSON.stringify(kept));
        setListBox('following', kept);
        updateListUI('following');
      }
      unfollowedLately = true;
    }
    const listsChanged = mainFiles.length > 0 || unfollowedLately;

    const found = {};
    const unreadableKinds = new Set(); // (a file whose usernames couldn't be found leaves its list as it was — it was emptied)
    for (const item of extraFiles) {
      const text = await readFileText(item.file);
      const parsed = parseInput(text) || [];
      if (!parsed.length && holdsUnreadPeople(text)) { unreadableKinds.add(item.kind); continue; }
      found[item.kind] = (found[item.kind] || []).concat(parsed);
    }
    const lists = readExtraLists(state.selectedAccountUsername);
    const savedExtras = { ...lists };
    // A whole export folder is the full picture: a list it doesn't have is
    // empty now. Single files only replace their own list. An export of
    // just what's new adds to them.
    const wholeExport = isFolderUpload && mainFiles.length > 0 && !anyPartial;
    if (wholeExport) EXTRA_LIST_KINDS.forEach(kind => { lists[kind] = unreadableKinds.has(kind) && !found[kind] ? savedExtras[kind] || [] : []; });
    Object.keys(found).forEach(kind => { lists[kind] = deduplicateEntries([...(anyPartial ? lists[kind] || [] : []), ...found[kind]]).map(cleanExtraEntry); });
    // (a request starred or unfollowed from pending that the new pending list no longer has — accepted or withdrawn: it
    // goes back to list 3 as any, never into pending again)
    if (!anyPartial && (found.pending || wholeExport)) {
      const still = new Set((lists.pending || []).map(u => u.username));
      [state.starred, state.unfollowed].forEach(list => (list || []).forEach(u => { if (u && u.fromPending && !still.has(u.username)) delete u.fromPending; }));
    }
    const extrasChanged = extraFiles.length > 0 || wholeExport;
    // Pending requests already starred or unfollowed stay out (they came back on every import)
    if (lists.pending) {
      const moved = new Set([...state.starred, ...state.unfollowed].map(u => u.username));
      lists.pending = lists.pending.filter(u => !moved.has(u.username));
    }
    if (extrasChanged) writeExtraLists(state.selectedAccountUsername, lists);

    if (listsChanged) {
      state.freshRows = true; // imported files: the list comes in whole
      calculateUnfollowers({ animate: true });
      // Restart the weekly reset reminder from this fresh import.
      lastImportFiles = validFilesToProcess.map(item => item.file).concat(infoFile ? [infoFile] : []); // kept by features.js (saved imports)
      lastImportSides = { following: importedFollowing || unfollowedLately, followers: importedFollowers }; // (an unfollowed-only import changed list 1: its changes are recorded too)
      lastImportWhole = wholeExport; // (its saved zip is a whole export again when uploaded)
      recordImportDate(state.selectedAccountUsername);
      saveCurrentAccountData();
    } else {
      // Only extra lists, for another account than the one shown (their
      // "generated by"): list 3 is that account's now — it kept the one
      // before's, and a star or unfollow there went into the wrong account.
      if (switchedAccount) calculateUnfollowers({ animate: true });
      pushToCloud();
    }
    if (extrasChanged) {
      if (!listsChanged && window.igFeatures && window.igFeatures.dropUndo) window.igFeatures.dropUndo(state.selectedAccountUsername); // (with the lists: recordImportDate)
      extraListsChanged();
    }
  }

  // (not awaited: the import is done — its window open kept the next import waiting. Google drive's daily exports: not
  // one window per export)
  if (followersSince !== null && importedFollowers && !fromDrive) showSiteAlert('unfollowers couldn’t be found', `this export only has followers since ${formatDate(followersSince)} — export again with all time`);

  // Also when a whole folder had nothing usable (that used to fail silently).
  if (validFilesToProcess.length === 0 && (invalidFiles.length > 0 || isFolderUpload || fromZip)) {
    await showSiteAlert('lists couldn’t be found', 'no followers or following files (html, json or txt) in what you uploaded');
  }

  return importedFollowing || importedFollowers || validFilesToProcess.some(item => item.type === 'extra' || item.type === 'unfollowedLately');
}


// -------------------------------------------------------------
// Instagram Accounts Management & Modal Logic
// -------------------------------------------------------------

function saveCurrentAccountData() {
  const currentAcc = state.selectedAccountUsername ? state.selectedAccountUsername.toLowerCase() : '_global_';

  // Tag entries with current account context
  state.starred = (state.starred || []).map(u => ({ ...u, account: u.account || currentAcc }));
  state.unfollowed = (state.unfollowed || []).map(u => ({ ...u, account: u.account || currentAcc }));

  if (state.selectedAccountUsername) {
    storageSet(`following_users_${currentAcc}`, JSON.stringify(state.following));
    storageSet(`followers_users_${currentAcc}`, JSON.stringify(state.followers));
    storageSet(`unfollowed_users_${currentAcc}`, JSON.stringify(state.unfollowed));
    storageSet(`starred_users_${currentAcc}`, JSON.stringify(state.starred));
  } else {
    storageSet('following_users__global_', JSON.stringify(state.following));
    storageSet('followers_users__global_', JSON.stringify(state.followers));
    // No account selected: its unfollowed/starred go under their own
    // '_global_' keys, like an account's. Writing them into the merged
    // all-accounts lists instead meant cloud sync — which rebuilds those
    // lists from the per-account keys — dropped them the next time it ran
    // with an account selected.
    storageSet('unfollowed_users__global_', JSON.stringify(state.unfollowed));
    storageSet('starred_users__global_', JSON.stringify(state.starred));
  }

  pushToCloud();
}

// `animateResults`: the user just switched accounts by selecting/unselecting
// a chip, so list 3's usernames slide out/in/along as they change (see
// updateResultsUI) instead of the whole list snapping to the new account.
// `renderResults: false` (imports): lists and submenus load, but list 3 is
// left as it is — the import redraws it once, animated, with the new files
// (processImportFiles), instead of first showing the account's old list 3.
function loadAccountData(username, animate = false, animateResults = false, { renderResults = true } = {}) {
  // (another account's lists: list 1 and 2's searches are cleared — kept,
  // they said one thing while the box showed the whole new list)
  ['search-following', 'search-followers'].forEach(id => { const el = document.getElementById(id); if (el && el.value) el.value = ''; });
  if (elements.inputFollowing) elements.inputFollowing.placeholder = 'enter usernames';
  if (elements.inputFollowers) elements.inputFollowers.placeholder = 'enter usernames';
  if (username) {
    state.selectedAccountUsername = username;
    storageSet('selected_instagram_account', username);
    storageSet('last_active_instagram_account', username);
    // (the account to come back to after the demo: the last real one picked — not only the one before it started)
    if (username.toLowerCase() !== DEMO_ID) storageSet('demo_was_selected', username);
    const acc = username.toLowerCase();

    // Load account-specific following and followers lists
    state.following = JSON.parse(storageGet(`following_users_${acc}`) || '[]');
    state.followers = JSON.parse(storageGet(`followers_users_${acc}`) || '[]');

    // The account's own saved lists are authoritative — they're written on
    // every change. The merged all-accounts lists ('unfollowed_users' /
    // 'starred_users') are only rebuilt by cloud sync, which is batched, so
    // they can briefly still hold a username just removed here; merging them
    // in would bring it back. They're only a fallback for older data that
    // has no per-account list yet.
    const accUnfollowedRaw = storageGet(`unfollowed_users_${acc}`);
    const accStarredRaw = storageGet(`starred_users_${acc}`);
    const accUnfollowed = JSON.parse(accUnfollowedRaw || '[]');
    const accStarred = JSON.parse(accStarredRaw || '[]');
    const mainUnfollowed = accUnfollowedRaw === null ? JSON.parse(storageGet('unfollowed_users') || '[]') : [];
    const mainStarred = accStarredRaw === null ? JSON.parse(storageGet('starred_users') || '[]') : [];

    // Combine account-scoped and main lists, filtering strictly for items matching this account
    const combinedUnfollowed = [...accUnfollowed, ...mainUnfollowed];
    const combinedStarred = [...accStarred, ...mainStarred];

    const unfollowedMap = new Map();
    combinedUnfollowed.forEach(u => {
      if (u.account && u.account.toLowerCase() === acc) {
        unfollowedMap.set(u.username, u);
      }
    });

    const starredMap = new Map();
    combinedStarred.forEach(u => {
      if (u.account && u.account.toLowerCase() === acc) {
        starredMap.set(u.username, u);
      }
    });

    state.unfollowed = Array.from(unfollowedMap.values());
    state.starred = Array.from(starredMap.values());

    // Restore List 1 and List 2 input textareas for this active account
    if (elements.inputFollowing) {
      elements.inputFollowing.value = state.following.map(u => `@${u.originalUsername || u.username}`).join('\n');
    }
    if (elements.inputFollowers) {
      elements.inputFollowers.value = state.followers.map(u => `@${u.originalUsername || u.username}`).join('\n');
    }
  } else {
    // Lists 1/2 as last left with no account selected (they used to be
    // saved but never read back, so they vanished on reload).
    // Data saved before these keys existed is in the old shared keys.
    const ownFollowing = storageGet('following_users__global_');
    const ownFollowers = storageGet('followers_users__global_');
    state.following = JSON.parse((ownFollowing !== null ? ownFollowing : storageGet('following_users')) || '[]')
      .filter(u => u && u.username !== GUEST_PREVIEW_USERNAME);
    state.followers = JSON.parse((ownFollowers !== null ? ownFollowers : storageGet('followers_users')) || '[]');
    state.unfollowers = [];

    // Own '_global_' keys first (see saveCurrentAccountData); the merged
    // lists only for data saved before those existed.
    const ownUnfollowed = storageGet('unfollowed_users__global_');
    const ownStarred = storageGet('starred_users__global_');
    const mainUnfollowed = JSON.parse((ownUnfollowed !== null ? ownUnfollowed : storageGet('unfollowed_users')) || '[]');
    const mainStarred = JSON.parse((ownStarred !== null ? ownStarred : storageGet('starred_users')) || '[]');

    state.unfollowed = mainUnfollowed.filter(u => !u.account || u.account === '_global_');
    state.starred = mainStarred.filter(u => !u.account || u.account === '_global_');

    if (elements.inputFollowing) elements.inputFollowing.value = state.following.map(u => `@${u.originalUsername || u.username}`).join('\n');
    if (elements.inputFollowers) elements.inputFollowers.value = state.followers.map(u => `@${u.originalUsername || u.username}`).join('\n');
  }

  updateListUI('following');
  updateListUI('followers');
  if (renderResults) {
    if (animateResults) state.freshRows = true; // another account: its list comes in whole
    calculateUnfollowers({ animate: animateResults });
  }
  renderAccountChips(animate);
  updateStorageProgressBar();
  updateResetReminderUI();
}

// 'last_active_instagram_account' remembers the selection across reloads
// and logins. It used to keep naming an account after it was unselected —
// or deleted — so the next reload selected it again. '' records "none on
// purpose", as opposed to a missing key ("nothing known on this device").
function rememberNoAccountSelected() {
  storageSet('last_active_instagram_account', '');
  storageRemove('demo_was_selected');
}

function selectAccount(username) {
  if (accountsBusy()) { sayAccountsBusy(); return; }
  flushListInputs();
  // Only an account that still exists — a tap on a chip just before it was
  // deleted fires after (single taps wait for a possible double tap), and
  // would select an account with no chip.
  if (!username || !(state.instagramAccounts || []).some(acc => acc.originalUsername.toLowerCase() === username.toLowerCase())) return;
  if (state.selectedAccountUsername && state.selectedAccountUsername.toLowerCase() === username.toLowerCase()) {
    // Clicked the currently active username chip -> UNSELECT IT!
    saveCurrentAccountData();
    state.selectedAccountUsername = null;
    storageRemove('selected_instagram_account');
    rememberNoAccountSelected();
    loadAccountData(null, false, true);
  } else {
    // Select the clicked username chip!
    if (state.selectedAccountUsername) {
      saveCurrentAccountData();
    }
    state.selectedAccountUsername = username;
    storageSet('selected_instagram_account', username);
    loadAccountData(username, false, true);
  }
}

let chipClickTimer = null;
let chipClickRun = null, chipClickFor = null;

// FLIP for account chips after a full re-render: each chip that existed
// before starts at its old position and slides to its new one.
function slideChipsFromPreviousRects(previousRects) {
  if (previousRects.size === 0) return;
  const chips = Array.from(elements.accountChipsList.querySelectorAll('.account-chip'));
  const moved = [];
  // (how much the chips eased before this one have already moved it: counted
  // in its slide too, it started on top of the renamed chip or off the edge)
  let shift = 0;
  chips.forEach(chip => {
    const before = previousRects.get(chip.getAttribute('data-account-name'));
    const after = chip.getBoundingClientRect();
    if (!before) {
      // (a new one, fading in: held where it lands while the ones before it
      // ease to their widths, not pushed along by them)
      const w = after.width / ((after.width / chip.offsetWidth) || 1);
      if (Math.abs(shift) >= 0.5) moved.push([chip, 0, 0, 0, w]); // (its room opens as the others give theirs: never laid over them)
      return;
    }
    // Visual -> layout px (the guest preview's grid is scaled down).
    const scale = (after.width / chip.offsetWidth) || 1;
    const sameRow = Math.abs(before.top - after.top) < 1;
    const dx = (before.left - after.left) / scale - (sameRow ? shift : 0);
    const dy = (before.top - after.top) / scale;
    // (its width too: chips that don't all fit share the room, and one
    // renamed or deleted changed the others' widths in one frame)
    const w0 = before.width / scale, w1 = after.width / scale;
    if (Math.abs(w0 - w1) >= 0.5) shift += w0 - w1;
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5 && Math.abs(w0 - w1) < 0.5) return;
    moved.push([chip, dx, dy, w0, w1]);
  });
  if (moved.length === 0 || typeof moved[0][0].animate !== 'function') return;
  moved.forEach(([chip, dx, dy, w0, w1]) => {
    if (!previousRects.has(chip.getAttribute('data-account-name'))) {
      // (a new one: its room — gap, padding, border and all — opens from
      // nothing as the others give theirs, so it's never laid over them)
      const cs = getComputedStyle(chip);
      const gap = parseFloat(getComputedStyle(chip.parentNode).columnGap) || 0;
      chip.classList.add('chip-resizing'); // (its words clipped while its room opens, never "@t…")
      const grow = chip.animate([
        { width: '0px', minWidth: '0px', paddingLeft: '0px', paddingRight: '0px', borderLeftWidth: '0px', borderRightWidth: '0px', marginLeft: `${-gap}px`, flexShrink: 0, flexGrow: 0 },
        { width: `${w1}px`, minWidth: '0px', paddingLeft: cs.paddingLeft, paddingRight: cs.paddingRight, borderLeftWidth: cs.borderLeftWidth, borderRightWidth: cs.borderRightWidth, marginLeft: '0px', flexShrink: 0, flexGrow: 0 }
      ], { duration: CHIP_EXIT_MS, easing: 'cubic-bezier(0.4, 0, 0.2, 1)' });
      const done = () => chip.classList.remove('chip-resizing');
      grow.finished.then(done, done);
      return;
    }
    const sized = Math.abs(w0 - w1) >= 0.5 || !previousRects.has(chip.getAttribute('data-account-name'));
    chip.animate([
      { transform: `translate(${dx}px, ${dy}px)`, ...(sized ? { width: `${w0}px`, flexShrink: 0, flexGrow: 0 } : {}) },
      { transform: 'translate(0, 0)', ...(sized ? { width: `${w1}px`, flexShrink: 0, flexGrow: 0 } : {}) }
    ], { duration: CHIP_EXIT_MS, easing: 'cubic-bezier(0.4, 0, 0.2, 1)' }); // as when a chip is deleted
  });
}

// One account chip. Its handlers look the account up when tapped (by the
// chip's data-account-name), not from when the chip was made — chips are
// kept across renders while accounts are added, removed or renamed.
function createAccountChip(name) {
  const chip = document.createElement('div');
  chip.className = 'account-chip';
  chip.tabIndex = 0; // (reachable from the keyboard: Enter picks it, "e" opens its window)
  chip.setAttribute('role', 'button');
  chip.setAttribute('data-account-name', name);
  const textSpan = document.createElement('span');
  textSpan.className = 'chip-text';
  chip.appendChild(textSpan);

  const current = () => {
    const index = (state.instagramAccounts || []).findIndex(a => a.originalUsername.toLowerCase() === name);
    return index >= 0 ? { acc: state.instagramAccounts[index], index } : null;
  };
  const isSelected = () => !!state.selectedAccountUsername && state.selectedAccountUsername.toLowerCase() === name;
  const openEditor = () => {
    const found = current();
    if (!found) return;
    if (!isSelected()) selectAccount(found.acc.originalUsername);
    openAccountModal(found.index);
  };

  let lastChipTapTime = 0;
  function handleChipInteraction(e) {
    e.stopPropagation();
    const now = Date.now();
    const timeDiff = now - lastChipTapTime;

    if (timeDiff > 0 && timeDiff < 350) {
      chip.classList.add('no-active');
      if (chipClickTimer) {
        clearTimeout(chipClickTimer);
        chipClickTimer = null;
      }
      openEditor();
      lastChipTapTime = 0;
      return;
    }

    lastChipTapTime = now;

    if (chipClickTimer) {
      clearTimeout(chipClickTimer);
      chipClickTimer = null;
      // (another chip's tap still waiting: it happens now — dropped, the tap
      // after it unselected the account already picked, leaving none)
      const run = chipClickRun;
      chipClickRun = null;
      if (run && chipClickFor !== name) run();
    }

    const run = () => {
      const found = current();
      if (found) selectAccount(found.acc.originalUsername);
      lastChipTapTime = 0;
    };
    chipClickRun = run;
    chipClickFor = name;
    chipClickTimer = setTimeout(() => { chipClickTimer = null; chipClickRun = null; run(); }, 240);
  }

  // The entrance only ever plays once (moving a chip would replay it).
  chip.addEventListener('animationend', (e) => {
    if (e.animationName === 'chip-fade-in') chip.classList.remove('fade-in', 'after-row');
  });
  // A touch handles its own taps; the click and double-click the browser
  // makes from it afterwards are ignored (they opened the editor a second
  // time, and selected the chip after it)
  let lastChipTouch = 0;
  // (a finger that scrolled or swiped from a chip isn't a tap on it: it
  // picked that account, swapping the lists out from under you)
  let chipTouchAt = null;
  chip.addEventListener('touchstart', (e) => { const t = e.touches[0]; chipTouchAt = t ? [t.clientX, t.clientY] : null; }, { passive: true });
  chip.addEventListener('touchend', (e) => {
    lastChipTouch = Date.now();
    const t = e.changedTouches && e.changedTouches[0];
    const moved = chipTouchAt && t && Math.hypot(t.clientX - chipTouchAt[0], t.clientY - chipTouchAt[1]) > 10;
    chipTouchAt = null;
    if (moved) return;
    // (a tap with a menu open only closes it, as on a computer: it switched the account too)
    if ([elements.listUnfollowed, elements.listStarred, elements.addAccountDropdownMenu].some(m => m && m.classList.contains('show'))) return;
    handleChipInteraction(e);
  });
  chip.addEventListener('click', (e) => {
    if (Date.now() - lastChipTouch < 700) { e.stopPropagation(); return; }
    handleChipInteraction(e);
  });
  chip.addEventListener('dblclick', (e) => {
    if (Date.now() - lastChipTouch < 700) { e.stopPropagation(); e.preventDefault(); return; }
    chip.classList.add('no-active');
    e.stopPropagation();
    e.preventDefault();
    if (chipClickTimer) {
      clearTimeout(chipClickTimer);
      chipClickTimer = null;
    }
    openEditor();
  });
  return chip;
}

// Once the chip row has finished opening, it goes back to sizing itself
// (the measured --chip-row-height is only for the open/close animation).
(() => {
  const row = document.getElementById('account-mgmt-row');
  if (!row) return;
  row.addEventListener('transitionend', (e) => {
    if (e.target === row && e.propertyName === 'max-height' && !row.classList.contains('empty-chips')) {
      row.style.removeProperty('--chip-row-height');
    }
  });
})();

function renderAccountChips(animate = false, { force = false } = {}) {
  if (!elements.accountChipsList || !elements.btnAddAccount) return;
  if (chipRenderHolds > 0 && !force) return; // a chip is animating out (deleteAccountFromModal)

  normalizeInstagramAccounts();
  // The editor open on an account that has gone (deleted on another device):
  // it closes — it stayed up over nothing, its save and delete doing nothing.
  if (state.editingAccountKey && editingAccountNow() === null && elements.accountModalOverlay && elements.accountModalOverlay.classList.contains('show')) closeAccountModal();

  // An account deleted on another device, arriving while the app is up:
  // its chip leaves as it does for a delete made here (it vanished in one
  // frame, the others jumping into its place) — the row is rebuilt once
  // it has gone, as after a delete here.
  const fromAfar = isSyncingFromCloud && cloudReady && !force;
  if (fromAfar) {
    const still = new Set((state.instagramAccounts || []).map(acc => acc.originalUsername.toLowerCase()));
    const gone = Array.from(elements.accountChipsList.querySelectorAll('.account-chip')).filter(c => !still.has(c.getAttribute('data-account-name')));
    if (gone.length && typeof gone[0].animate === 'function') {
      gone.forEach(c => {
        chipRenderHolds++;
        animateChipExit(c);
        setTimeout(() => {
          chipRenderHolds = Math.max(0, chipRenderHolds - 1);
          c.remove();
          if (chipRenderHolds > 0) return;
          renderAccountChips(true, { force: true }); // (one added in the same refresh fades in)
          setTimeout(() => { elements.accountChipsList.style.minHeight = ''; }, 500);
        }, CHIP_EXIT_MS);
      });
      return;
    }
  }

  const accounts = state.instagramAccounts || [];
  const accountMgmtRow = document.getElementById('account-mgmt-row');
  if (accountMgmtRow) {
    // Closing: it animates down from the height it has now (style.css,
    // --chip-row-height). Opening: from 0 to its height with the new chips,
    // set further down once they're rendered.
    if (accounts.length === 0 && !accountMgmtRow.classList.contains('empty-chips') && accountMgmtRow.offsetHeight > 0) {
      accountMgmtRow.style.setProperty('--chip-row-height', `${accountMgmtRow.offsetHeight}px`);
    }
  }
  // (before the toggle below: it takes empty-chips off, so this was never true)
  const rowOpening = !!accountMgmtRow && accountMgmtRow.classList.contains('empty-chips') && accounts.length > 0;
  if (accountMgmtRow) accountMgmtRow.classList.toggle('empty-chips', accounts.length === 0);

  // Updated in place: chips that stay keep their element — only the chips
  // that are new are created (and fade in), gone ones are removed, and a
  // change of selection just moves the .active highlight, which fades.
  // Rebuilding every chip whenever the list changed (e.g. the first "try a
  // demo") made the previously selected chip lose its highlight instantly.
  const list = elements.accountChipsList;
  const existing = new Map();
  Array.from(list.querySelectorAll('.account-chip')).forEach(c => existing.set(c.getAttribute('data-account-name'), c));
  const previousChipRects = new Map();
  existing.forEach((c, name) => previousChipRects.set(name, c.getBoundingClientRect()));

  const wanted = new Set(accounts.map(acc => acc.originalUsername.toLowerCase()));
  existing.forEach((c, name) => { if (!wanted.has(name)) c.remove(); });

  const selected = state.selectedAccountUsername ? state.selectedAccountUsername.toLowerCase() : null;
  accounts.forEach((acc, index) => {
    const name = acc.originalUsername.toLowerCase();
    let chip = existing.get(name);
    if (!chip) {
      chip = createAccountChip(name);
      // (one added on another device fades in too, beside the chips already here)
      if (animate || (fromAfar && existing.size > 0)) {
        chip.classList.add('fade-in');
        if (rowOpening) chip.classList.add('after-row');
      }
    }
    chip.setAttribute('data-index', index);
    const text = chip.querySelector('.chip-text');
    if (text.textContent !== `@${acc.username}`) {
      // Renamed: the old name fades out where it was while the new one
      // fades in, and the chip eases from the old name's width to the new
      // one's (swapText's resize; the other chips slide along with it).
      swapText(text, `@${acc.username}`); // (the chip's width eases with the others': slideChipsFromPreviousRects)
    }
    chip.title = `@${acc.username}`; // the full name when it's cut off with "…"
    chip.classList.toggle('active', name === selected);
    // In order; only moved when it isn't already in place (moving an
    // element restarts its animations and transitions).
    if (list.children[index] !== chip) {
      list.insertBefore(chip, list.children[index] || null);
    }
  });

  // Chips that ended up somewhere else (a rename changed a width, one was
  // removed or reordered) slide there instead of jumping. (Only ones that
  // actually moved are animated.)
  slideChipsFromPreviousRects(previousChipRects);

  if (accountMgmtRow && accounts.length > 0) {
    // Opening: animate to the height of the row with these chips. Only
    // while it opens — the measured cap is dropped once it's open (see the
    // transitionend handler below), and never set from a measurement taken
    // while the app isn't laid out (0 — e.g. still inside the hidden login
    // page while a reload logs back in), which left the row clamped to its
    // padding with the chips cut off.
    const chipsHeight = elements.accountChipsList.offsetHeight;
    if (rowOpening && chipsHeight > 0) {
      accountMgmtRow.style.setProperty('--chip-row-height', `${chipsHeight + 8}px`); // + its 4px top/bottom padding
    } else if (!rowOpening) {
      accountMgmtRow.style.removeProperty('--chip-row-height');
    }
  }

  if (accounts.length > 0) {
    elements.btnAddAccount.classList.add('compact');
  } else {
    elements.btnAddAccount.classList.remove('compact');
  }
}

function openAccountModal(index = -1) {
  if (!elements.accountModalOverlay) return;
  if (!currentUser) return; // (the guest preview: its demo chip was renamed or deleted, the preview left empty)
  if (accountsBusy()) { sayAccountsBusy(); return; }

  state.editingAccountIndex = index;
  const accounts = state.instagramAccounts || [];
  // Which account, by name: its place in the row can change while the
  // window is open (one deleted just before shifted the rest, and the
  // rename or delete hit the account after it)
  state.editingAccountKey = index >= 0 && accounts[index] ? accounts[index].originalUsername.toLowerCase() : null;

  disarmModalDelete(false);
  if (index >= 0 && index < accounts.length) {
    const acc = accounts[index];
    if (elements.accountModalTitle) elements.accountModalTitle.textContent = 'edit account';
    if (elements.accountUsernameInput) elements.accountUsernameInput.value = acc.username;
    if (elements.btnModalDelete) elements.btnModalDelete.style.display = 'inline-block';

    // Show original username caption if it has been edited
    if (elements.accountModalOriginalCaption) {
      if (!isDemoAccount(acc) && acc.username.toLowerCase() !== acc.originalUsername.toLowerCase()) {
        elements.accountModalOriginalCaption.textContent = `original: @${acc.originalUsername.toLowerCase()}`;
        elements.accountModalOriginalCaption.classList.remove('hidden');
      } else {
        elements.accountModalOriginalCaption.classList.add('hidden');
        elements.accountModalOriginalCaption.textContent = '';
      }
    }
  } else {
    if (elements.accountModalTitle) elements.accountModalTitle.textContent = 'add account';
    if (elements.accountUsernameInput) elements.accountUsernameInput.value = '';
    if (elements.btnModalDelete) elements.btnModalDelete.style.display = 'none';
    if (elements.accountModalOriginalCaption) {
      elements.accountModalOriginalCaption.classList.add('hidden');
      elements.accountModalOriginalCaption.textContent = '';
    }
  }

  showModalOverlay(elements.accountModalOverlay);
  requestAnimationFrame(() => {
    if (elements.accountUsernameInput) elements.accountUsernameInput.focus();
  });
}

function closeAccountModal() {
  if (!elements.accountModalOverlay) return;

  elements.accountModalOverlay.classList.remove('show');
  // 600ms: after .modal-overlay/.account-modal-card's own 0.45s CSS
  // transition (style.css) has finished — this used to fire at 350ms, cutting .hidden's
  // display:none in partway through the fade/scale-out and snapping the
  // rest of it away instead of letting it finish closing smoothly.
  scheduleOverlayHide(elements.accountModalOverlay, () => {
    elements.accountModalOverlay.classList.add('hidden');
    if (elements.accountModalOriginalCaption) {
      elements.accountModalOriginalCaption.classList.add('hidden');
      elements.accountModalOriginalCaption.textContent = '';
    }
    // Clean up double-click active suppression state
    document.querySelectorAll('.account-chip').forEach(c => c.classList.remove('no-active'));
    state.editingAccountIndex = -1;
    state.editingAccountKey = null;
  });
}
// The account the window is editing, where it is now (-1: adding; null: gone)
function editingAccountNow() {
  if (!state.editingAccountKey) return state.editingAccountIndex >= 0 ? null : -1;
  const i = (state.instagramAccounts || []).findIndex(acc => acc.originalUsername.toLowerCase() === state.editingAccountKey);
  return i >= 0 ? i : null;
}

function saveAccountFromModal() {
  if (!elements.accountUsernameInput) return;

  // Instagram usernames are lowercase
  // (a profile link pasted in is read for its name, as "which account is
  // this?" reads one: it was refused as not a username)
  let username = elements.accountUsernameInput.value.trim()
    .replace(/^(https?:\/\/)?([a-z0-9-]+\.)*instagram\.com\/(?:_u\/)?(?=[^/?#])/i, '').split(/[/?#]/)[0]
    .replace(/^@+/, '').toLowerCase();
  if (!username) return;

  normalizeInstagramAccounts();
  const index = editingAccountNow();
  if (index === null) { closeAccountModal(); return; } // (deleted meanwhile)

  // Only a name that can be an instagram username ("Carol Smith" was kept,
  // and no export could ever be matched to it), and not another chip's
  // (two "@bob" chips)
  const refuse = (title, message) => { closeAccountModal(); setTimeout(() => showSiteAlert(title, message), reducedMotion() ? 0 : OVERLAY_CLEAR_MS); };
  if (!/^[a-z0-9._]{1,30}$/.test(username) || !isValidUsername(username)) { // (never only dots)
    refuse('not an instagram username', 'usernames are up to 30 letters, numbers, dots and underscores');
    return;
  }
  // (a rename to the demo's name too: two "@name" chips)
  const clash = (state.instagramAccounts || []).some((acc, i) => i !== index && (index >= 0 || !isDemoAccount(acc))
    && (acc.username.toLowerCase() === username || acc.originalUsername.toLowerCase() === username));
  if (clash) {
    refuse('account already added', `@${username} is already one of your accounts`);
    return;
  }

  if (index < 0 && isNewAccountOverLimit(username)) {
    closeAccountModal();
    setTimeout(showAccountLimitAlert, reducedMotion() ? 0 : OVERLAY_CLEAR_MS);
    return;
  }

  // The window closes first; the chip changes once it has cleared (it
  // covers the chip row while fading), so a new chip's entrance is seen.
  closeAccountModal();
  const key = state.editingAccountKey;
  setTimeout(() => applyAccountFromModal(username, index, key), reducedMotion() ? 0 : OVERLAY_CLEAR_MS); // (reduce motion: nothing fades — it waited half a second for a window already gone)
}

function applyAccountFromModal(username, index, key = null) {
  if (accountsBusy()) { sayAccountsBusy(); return; } // (an import began during the window's fade)
  // (by name again: the row may have changed during the window's fade)
  if (key) index = state.instagramAccounts.findIndex(acc => acc.originalUsername.toLowerCase() === key);
  if (key && index < 0) return;
  if (index >= 0 && index < state.instagramAccounts.length) {
    // Only update the display username, leaving the originalUsername untouched!
    state.instagramAccounts[index].username = username;
  } else {
    // Adding the demo chip's name by hand turns the demo into that real
    // account, as importing its files does (it used to be added beside the
    // demo: two of the same chip, one over the account limit).
    const lower = username.toLowerCase();
    const demoIndex = state.instagramAccounts.findIndex(acc => isDemoAccount(acc) && acc.username.toLowerCase() === lower);
    if (demoIndex >= 0 && !state.instagramAccounts.some(acc => !isDemoAccount(acc) && acc.originalUsername.toLowerCase() === lower)) {
      state.instagramAccounts[demoIndex] = { username, originalUsername: username };
      clearDemoData();
    }
    // Adding manually: create an object with identical username and originalUsername
    const newAcc = { username: username, originalUsername: username };
    if (!state.instagramAccounts.some(acc => acc.originalUsername.toLowerCase() === username.toLowerCase())) {
      state.instagramAccounts.push(newAcc);
    }
    // Auto-select newly added account!
    flushListInputs(); // (typed text still waiting out its 250ms is the old account's, saved under its name first)
    state.selectedAccountUsername = username;
    storageSet('selected_instagram_account', username);
    loadAccountData(username, true, true); // its new chip fades in; switching to it animates list 3, like selecting its chip
  }

  saveAccountsList();
  renderAccountChips(true);
  pushToCloud();
}

// Deleting a chip, in three calm steps rather than all at once: the edit
// window closes right away; as it clears, the chip fades and shrinks away
// while the chips after it glide over (transform/opacity only, so they
// stay smooth even while the data work runs); the chip row is only
// rebuilt once they've settled, where nothing moves any more. It used to
// bounce the chip out behind the still-open window, then switch list 3,
// rebuild and re-slide every chip and close the window in one go.
// A menu or window fading out over the chip row has mostly cleared by now.
const OVERLAY_CLEAR_MS = 450; // a pop-up's 450ms close has finished (the financial dashboard waits for it too)
const CHIP_EXIT_DELAY = OVERLAY_CLEAR_MS;
const CHIP_EXIT_MS = 450;
let chipRenderHolds = 0; // chips still animating out (the row waits for all of them)

function animateChipExit(chip) {
  const list = elements.accountChipsList;
  if (!chip || !list || typeof chip.animate !== 'function') return;
  const others = Array.from(list.querySelectorAll('.account-chip')).filter(c => c !== chip);
  const before = others.map(c => c.getBoundingClientRect());
  if (getComputedStyle(list).position === 'static') list.style.position = 'relative';
  const listRect = list.getBoundingClientRect();
  const scale = (listRect.width / list.offsetWidth) || 1; // the guest preview is scaled down
  // Keep the row its height while the chip leaves: with no other chip
  // holding it open, taking this one out of the row collapsed it at once
  // and everything below jumped up. It closes smoothly afterwards.
  list.style.minHeight = `${list.offsetHeight}px`;
  // Out of the row, pinned where it is, so the others can close the gap.
  const { offsetLeft: left, offsetTop: top, offsetWidth: width } = chip;
  // (important: chips are `position: relative !important` in style.css)
  chip.style.setProperty('position', 'absolute', 'important');
  chip.style.setProperty('transition', 'none', 'important');
  Object.assign(chip.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, margin: '0', pointerEvents: 'none' });
  // (first in the row: the chip left last is the row's last at once — the
  // one that gives way — not only once this one's gone, when it jumped)
  if (list.firstChild !== chip) list.insertBefore(chip, list.firstChild);
  const ease = 'cubic-bezier(0.4, 0, 0.2, 1)'; // list 3's row easing
  const nows = others.map(c => c.getBoundingClientRect()); // (all measured before any is animated)
  let shift = 0; // (earlier chips' widths still easing move this one's place too)
  others.forEach((c, i) => {
    const now = nows[i];
    const dx = (before[i].left - now.left) / scale - shift;
    // (its width too: chips that don't all fit share the room, and the
    // ones left grew to their full names in one frame)
    const w0 = before[i].width / scale, w1 = now.width / scale;
    const sized = true; // (every one held at its width: one left free took up what the others hadn't yet)
    shift += w0 - w1;
    if (Math.abs(dx) > 0.5 || sized) {
      c.animate([
        { transform: `translateX(${dx}px)`, ...(sized ? { width: `${w0}px`, flexShrink: 0, flexGrow: 0 } : {}) },
        { transform: 'translateX(0)', ...(sized ? { width: `${w1}px`, flexShrink: 0, flexGrow: 0 } : {}) }
      ], { duration: CHIP_EXIT_MS, easing: ease });
    }
  });
  // `translate` / `scale`, not `transform` (forced by the hover/pressed
  // styles): the financial dashboard's pop out, to 14px down at 95%.
  chip.animate([
    { opacity: 1, translate: '0 0', scale: 1 },
    { opacity: 0, translate: '0 14px', scale: 0.95 }
  ], { duration: CHIP_EXIT_MS, easing: ease, fill: 'forwards' });
}

// Delete asks first, in a window of its own over the account window —
// "delete @name?", its ✕, "cancel" and the red "delete" — as "remove google
// drive?" does; never the button's words turning to "delete?" (the
// dashboard's, Nov 1, 2026: everything that removes or deletes asks first in
// a window of its own). ✕, a tap outside or Escape is "cancel", closing only it.
function disarmModalDelete() {
  const btn = elements.btnModalDelete;
  if (!btn) return;
  btn._asking = false;
  btn.classList.remove('armed');
  if (btn.textContent !== 'delete') btn.textContent = 'delete';
}
async function tapModalDelete() {
  const btn = elements.btnModalDelete;
  if (!btn || btn._asking) return;
  const index = editingAccountNow();
  const acc = index !== null && index >= 0 ? (state.instagramAccounts || [])[index] : null;
  if (!acc) return;
  // (not mid-import or mid-sync: the rest of it went into no account's lists)
  if (accountsBusy()) { sayAccountsBusy(); return; }
  const key = acc.originalUsername.toLowerCase();
  const shown = acc.username;
  btn._asking = true;
  let ok = false;
  try {
    ok = await showSiteConfirm(`delete @${(acc.username || acc.originalUsername || '').toLowerCase()}?`, '', 'delete', 'cancel');
  } finally {
    btn._asking = false;
  }
  // (still the account the window is open for: one renamed or gone meanwhile is left as it is)
  // (by its name, not the object: a cloud reload while asking made new ones, and the delete did nothing)
  const now = (state.instagramAccounts || [])[index];
  if (!ok || editingAccountNow() !== index || !now || now.originalUsername.toLowerCase() !== key || now.username !== shown) return;
  if (accountsBusy()) { sayAccountsBusy(); return; }
  deleteAccountFromModal();
}

function deleteAccountFromModal() {
  const index = editingAccountNow();
  if (!(index !== null && index >= 0 && index < (state.instagramAccounts || []).length)) return;
  // One delete per opening: a second tap while the window closes finds
  // nothing to delete (it could otherwise have hit the next account).
  state.editingAccountIndex = -1;
  state.editingAccountKey = null;
  const deletedAccount = state.instagramAccounts[index];
  const acc = deletedAccount.originalUsername.toLowerCase();
  // (never the account to come back to after the demo once it's gone)
  if (String(storageGet('demo_was_selected') || '').toLowerCase() === acc) storageRemove('demo_was_selected');
  const chipEl = elements.accountChipsList
    ? elements.accountChipsList.querySelector(`.account-chip[data-account-name="${CSS.escape(acc)}"]`)
    : null;

  const performDelete = () => {
    flushListInputs(); // (typed text still waiting out its 250ms saved where it belongs before the selection changes)
    if (isDemoAccount(deletedAccount)) clearDemoData(); // nothing of the demo is kept
    // Its undo steps go with it (undo put its deleted lists back)
    if (window.igFeatures && window.igFeatures.dropUndo) window.igFeatures.dropUndo(acc);
    // Its latest unfollowed/starred first, if it's the one on screen.
    if (!isDemoAccount(deletedAccount) && state.selectedAccountUsername && state.selectedAccountUsername.toLowerCase() === acc) {
      saveCurrentAccountData();
    }
    // 1. Drop the account's imported lists (they come back with the next
    //    import). Its unfollowed/starred history is KEPT — on this device
    //    and in the cloud (pushToCloudNow saves every account that has
    //    one) — and loads back in when the same username returns, by
    //    importing its files again or adding it by hand (loadAccountData
    //    reads it). Deleting a chip used to erase that history for good.
    storageRemove(`following_users_${acc}`);
    storageRemove(`followers_users_${acc}`);
    storageRemove(`import_date_${acc}`);
    storageRemove(`extra_lists_${acc}`); // (pending, close friends, blocked… — imported lists too: they came back with the next import's single files)
    // (and the copies of them kept with its imports: its last import's full
    // lists, in its history, went up to the cloud on every upload after)
    storageRemove(`import_at_${acc}`);
    storageRemove(`import_diff_${acc}`);
    try {
      const history = JSON.parse(storageGet(`import_history_${acc}`) || '[]');
      if (Array.isArray(history) && history.some(h => h && (h.followingList || h.followersList))) {
        history.forEach(h => { if (h) { delete h.followingList; delete h.followersList; } });
        storageSet(`import_history_${acc}`, JSON.stringify(history));
      }
    } catch (e) {}

    // 2. Remove from current state arrays
    state.starred = (state.starred || []).filter(u => !u.account || u.account.toLowerCase() !== acc);
    state.unfollowed = (state.unfollowed || []).filter(u => !u.account || u.account.toLowerCase() !== acc);

    // 3. Remove account from accounts registry
    // (found by its name: a cloud refresh landing in the moment before this
    // ran put new account objects in the list, and the old one wasn't found —
    // its chip stayed while everything under it was wiped)
    const at = state.instagramAccounts.findIndex(a => a === deletedAccount || (a.originalUsername || '').toLowerCase() === acc);
    if (at >= 0) state.instagramAccounts.splice(at, 1);
    saveAccountsList();

    // 4. Reset selection if the deleted account was selected
    if (state.selectedAccountUsername && state.selectedAccountUsername.toLowerCase() === acc) {
      // (the demo deleted: the account picked before it comes back, as it does when the demo is
      // left any other way — clearDemoData put it back in storage and this step took it out again:
      // nothing was picked, with a real account right there)
      const before = isDemoAccount(deletedAccount) ? String(storageGet('demo_was_selected') || '').toLowerCase() : '';
      const back = before ? state.instagramAccounts.find(a => !isDemoAccount(a) && (a.originalUsername || '').toLowerCase() === before) : null;
      if (back) {
        loadAccountData(back.originalUsername, false, true);
      } else {
        state.selectedAccountUsername = null;
        storageRemove('selected_instagram_account');
        rememberNoAccountSelected();
        loadAccountData(null, false, true); // its usernames slide out of list 3, like unselecting its chip
      }
    }

    pushToCloud();
  };

  closeAccountModal();
  setTimeout(() => {
    if (chipEl && chipEl.isConnected) {
      // The chip row waits until the exit has played out — every exit, if
      // a second chip is deleted while the first is still leaving.
      chipRenderHolds++;
      animateChipExit(chipEl);
      requestAnimationFrame(() => {
        try { performDelete(); } catch (err) { console.error('Error deleting account:', err); }
        setTimeout(() => {
          chipRenderHolds = Math.max(0, chipRenderHolds - 1);
          chipEl.remove();
          if (chipRenderHolds > 0) return; // the last exit to finish rebuilds the row
          // Rebuilt (renumbered: each chip's shortcut badge and the account
          // its double-tap opens), with every chip already in place. If it
          // was the last chip, the row now closes — still held at its
          // height (minHeight) so it eases shut instead of snapping.
          renderAccountChips(false, { force: true });
          setTimeout(() => { elements.accountChipsList.style.minHeight = ''; }, 500); // the row's 0.45s close
        }, reducedMotion() ? 0 : CHIP_EXIT_MS);
      });
    } else {
      performDelete();
      renderAccountChips(true);
    }
  // (reduce motion: the window is gone at once and the chip doesn't glide out — the deleted
  // account's rows stayed up for the window's 450ms, and its chip for 450ms more)
  }, reducedMotion() ? 0 : CHIP_EXIT_DELAY);
}

function closeAllSubMenusAndPopups() {
  let closedSomething = false;

  // 1. Close Auth Dropdown (Account Menu) — only while actually logged in.
  // While logged out, #auth-dropdown IS the fullscreen landing page/login
  // form (see body.auth-logged-out .auth-dropdown in style.css), not a
  // dismissible menu — removing its .show class there doesn't close
  // anything, it blanks the entire page (visibility: hidden kicks in
  // after the 0.6s close transition, per .auth-dropdown's base rule).
  if (document.documentElement.classList.contains('is-logged-in') &&
      elements.authDropdown && elements.authDropdown.classList.contains('show')) {
    elements.authDropdown.classList.remove('show');
    closedSomething = true;
  }

  // 2. Close Add Account Submenu Dropdown
  if (elements.addAccountDropdownMenu && elements.addAccountDropdownMenu.classList.contains('show')) {
    elements.addAccountDropdownMenu.classList.remove('show');
    if (elements.btnAddAccount) elements.btnAddAccount.classList.remove('active');
    closedSomething = true;
  }

  // 3. Close List 3 Unfollowed Preview Dropdown
  if (elements.listUnfollowed && elements.listUnfollowed.classList.contains('show')) {
    elements.listUnfollowed.classList.remove('show');
    if (elements.togglePreviewUnfollowed) elements.togglePreviewUnfollowed.classList.remove('active');
    closedSomething = true;
  }

  // 4. Close List 3 Starred Preview Dropdown
  if (elements.listStarred && elements.listStarred.classList.contains('show')) {
    elements.listStarred.classList.remove('show');
    if (elements.togglePreviewStarred) elements.togglePreviewStarred.classList.remove('active');
    closedSomething = true;
  }

  // 5. Close the add/edit account modal (this used to look for an
  // #account-select-modal that doesn't exist, so Escape only closed it
  // while its text input had focus).
  if (elements.accountModalOverlay && !elements.accountModalOverlay.classList.contains('hidden')) {
    closeAccountModal();
    closedSomething = true;
  }

  // 6. Close Instructions / Guide Modal (defined inside setupEventListeners,
  // hence reached through window — calling it directly threw a
  // ReferenceError that aborted the rest of this cleanup).
  if (elements.instructionsModalOverlay && !elements.instructionsModalOverlay.classList.contains('hidden')) {
    if (typeof window.closeInstructionsModal === 'function') window.closeInstructionsModal();
    closedSomething = true;
  }

  // 7. Blur active focused element (button or input)
  if (document.activeElement && document.activeElement !== document.body) {
    document.activeElement.blur();
    closedSomething = true;
  }

  return closedSomething;
}

// Slide-up exit for a username row leaving a list — shared by every
// action that removes one, in list 3 itself (clicking the row, starring,
// dismissing, deleting) and in the unfollowed/starred preview submenus
// (unstarring, removing, moving between them), so they all animate
// identically no matter which control triggered it or which list it's in.
//
// Uses a FLIP (First-Last-Invert-Play) animation rather than animating
// max-height/margin/padding directly. Those box-model properties force a
// full synchronous layout recalculation on *every animation frame*, for
// the exiting row and every sibling below it — cheap enough with a
// handful of rows, but with real lists (unfollowed histories routinely
// have 50+ entries) that per-frame reflow cost is what actually caused
// the visible "chops up then snaps" jank on real phones, even though it
// looked perfectly smooth here with a handful of test rows. Removing the
// row from flow (position: absolute, pinned to its current visual spot)
// forces exactly one reflow up front instead of one per frame, then the
// siblings that need to shift up are animated purely with `transform`
// (GPU-composited, no further layout cost) from where they used to be
// back to their natural position. The exiting row itself just slides via
// .username-exit (transform only — already out of flow, so no collapse
// animation is needed on it at all) — a fixed 44px in the submenus, where
// every row is that same height, or the row's own just-measured height
// for list 3's rows, which vary (see exitDistance below).
// The unfollowed/starred submenus are auto-height popup panels
// (.dropdown-menu) that hug their content up to a 10-item cap, and their
// inner .dropdown-scroll-items (rowEl's own parent) does too, one level
// in. Pass the panel as `shrinkBox` and both it and that inner container
// get their new (shorter) natural height animated to over the same
// DURATION as the row's own fade — instead of snapping to the smaller
// size the instant the row leaves flow, well before the row itself has
// visibly finished fading, which for the inner container specifically
// also used to clip the bottom-most row (translated back to its old,
// now out-of-bounds position by the FLIP inversion below) until the
// animation caught back up, reading as that row flickering. Past the
// 10-item cap both are no-ops (heights don't change either way, already
// pinned at their caps).
//
// When removing a submenu's very last row, its caller pins the panel at
// its current height first (pinPanelHeight) and passes that as
// `finalBoxHeight`, so the panel holds exactly the same size through the
// row's exit and the re-render to its empty state — no shrink at all —
// with the "no … accounts yet" message fading into the space instead.
// Returns the height to hold: what the panel measures with just this last
// row in it (rows already sliding out are out of flow), not its current
// height. After deleting several quickly, the current height is still
// mid-shrink — much taller — and holding that left an empty panel sized
// as if usernames were still inside. exitListRow animates to this height.
function pinPanelHeight(panelEl) {
  const container = panelEl.querySelector('.dropdown-scroll-items');
  let height = panelEl.offsetHeight;
  if (container) {
    if (getComputedStyle(container).position === 'static') container.style.position = 'relative';
    // Panel chrome (header, padding) + the list hugging just this row.
    height = panelEl.offsetHeight - container.offsetHeight + naturalContentHeight(container);
  }
  panelEl.dataset.heightPinned = '1';
  return height;
}

function unpinPanelHeight(panelEl) {
  if (!panelEl.dataset.heightPinned) return;
  delete panelEl.dataset.heightPinned;
  panelEl.style.height = '';
}

// Hold that size only while the panel stays open — once its close
// transition finishes, drop back to natural sizing so the next open fits
// its (empty-state) content.
[elements.listUnfollowed, elements.listStarred].forEach(panelEl => {
  if (!panelEl) return;
  panelEl.addEventListener('transitionend', (e) => {
    if (e.target === panelEl && e.propertyName === 'opacity' && !panelEl.classList.contains('show')) {
      unpinPanelHeight(panelEl);
    }
  });
});

// iOS/WebKit's momentum scrolling (-webkit-overflow-scrolling: touch, set
// on .dropdown-scroll-items for mobile — see the max-width:1024px rule)
// has a long-documented bug where a scrollable region can get "stuck"
// showing its content clipped to roughly its pre-transition size — here,
// the panel's own opening transform/opacity transition — until something
// forces the browser to recomposite it. Any later star/delete already
// does that incidentally (exitListRow/animatePanelHeightChange both read
// offsetHeight and touch inline styles, forcing a reflow), which is
// exactly why the panel only ever "snapped" to its correct, full size
// after the first edit — nothing forced that same fix on open itself.
// Nudging scrollTop is the standard fix for this class of bug: it forces
// WebKit to recompute the scrollable area's real content bounds
// immediately, rather than leaving it to chance.
function forceDropdownScrollRepaint(listEl) {
  const scrollItems = listEl.querySelector('.dropdown-scroll-items');
  if (!scrollItems) return;
  requestAnimationFrame(() => {
    scrollItems.scrollTop += 1;
    scrollItems.scrollTop -= 1;
  });
}

// Whether rowEl is the only row left on screen in its list. Rows already
// sliding out don't count: state (state.unfollowed/state.starred) isn't
// updated until a row's exit animation finishes, so checking its length
// instead made a quick second delete right after the first miss that it
// was actually removing the last row.
function isLastVisibleRow(rowEl) {
  const container = rowEl.parentElement;
  if (!container) return false;
  return Array.from(container.children)
    .filter(el => el !== rowEl && !el.classList.contains('username-exit') && !el.classList.contains('row-exit-spacer')).length === 0;
}

// How many exitListRow animations are currently using each shrinkBox /
// scroll container. Overlapping removals (a second click before the
// first row's exit finishes) each lock and animate the same elements'
// heights, so only the last one to finish may clear those locks — the
// first one clearing them mid-way snapped the panel to its intermediate
// natural height while the second was still animating.
const exitLockCounts = new WeakMap();
function acquireExitLock(el) {
  exitLockCounts.set(el, (exitLockCounts.get(el) || 0) + 1);
}
function releaseExitLock(el) {
  const remaining = (exitLockCounts.get(el) || 1) - 1;
  if (remaining > 0) {
    exitLockCounts.set(el, remaining);
  } else {
    exitLockCounts.delete(el);
  }
  return remaining === 0;
}

// List 3's rows that are actually in the list — excluding ones sliding
// out, which stay in the DOM for their exit animation (and would
// otherwise shift every index-based lookup, e.g. keyboard shortcuts).
function getLiveUnfollowerRows() {
  return Array.from(elements.listUnfollowers.querySelectorAll('.user-row:not(.username-exit)'));
}

function reindexUnfollowerRows() {
  getLiveUnfollowerRows().forEach((row, i) => {
    row.setAttribute('data-index', i);
  });
}


// The row slide used for list 3 and the unfollowed/starred submenus, in
// both directions. Driven by the Web Animations API rather than CSS
// @keyframes: list 3's rows vary in height, so the distance has to come
// from JS, and a CSS variable inside @keyframes (what this used to do)
// doesn't animate in WebKit — on iOS the deleted row just sat still while
// the row below slid up through it.
// The row is also clipped at its own slot's top edge as it moves, so it
// disappears into / emerges from that line instead of sliding over the
// row above it. Row backgrounds are translucent (fully transparent in
// dark mode), so any overlap showed both usernames' text on top of each
// other.
const ROW_SLIDE_EASING = 'cubic-bezier(0.4, 0, 0.2, 1)';

// Row motion engine. Every row slide (out, in, and the shifts rows get when
// a row above them leaves or arrives) and every list-height change is a
// "piece" of motion with its own start time; one requestAnimationFrame loop
// sums the active pieces for each element and writes the result as inline
// transform / clip-path / height. Rapid deletes and stars therefore layer
// cleanly: each click adds a piece, nothing in flight is cancelled or
// restarted, and a leaving row keeps moving with its neighbours.
// Done in JS rather than with layered Web Animations (composite: 'add'),
// whose support/behaviour isn't reliable across Safari versions — on iOS
// leaving rows lost their motion and lingered as fragments between the
// rows sliding past them.
function cubicBezierEasing(x1, y1, x2, y2) {
  const sample = (a1, a2, t) => ((1 - 3 * a2 + 3 * a1) * t + (3 * a2 - 6 * a1)) * t * t + 3 * a1 * t;
  const slope = (a1, a2, t) => 3 * (1 - 3 * a2 + 3 * a1) * t * t + 2 * (3 * a2 - 6 * a1) * t + 3 * a1;
  return (x) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let t = x;
    for (let i = 0; i < 8; i++) {
      const err = sample(x1, x2, t) - x;
      const d = slope(x1, x2, t);
      if (Math.abs(err) < 1e-5 || Math.abs(d) < 1e-6) break;
      t -= err / d;
    }
    t = Math.min(1, Math.max(0, t));
    return sample(y1, y2, t);
  };
}
const rowEase = cubicBezierEasing(0.4, 0, 0.2, 1);
// How long every row slide takes — list 3 and the submenus, in and out,
// and the shifts around them. (Was 800ms; shorter feels snappier.)
const ROW_MOTION_MS = 450;

// ---- The financial dashboard's motions (its public/index.html), on the
// list 3 slide: the text swap, the word slide, the box ease, the glide to
// top, and Reduce Motion.
const MOTION = { duration: ROW_MOTION_MS, easing: 'cubic-bezier(0.4, 0, 0.2, 1)' };
const reduceMotionQuery = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
const reducedMotion = () => !!(reduceMotionQuery && reduceMotionQuery.matches);
const canAnimate = (node) => !!node && typeof node.animate === 'function' && !reducedMotion();
// Reduce Motion: every animation the app starts in script goes straight to
// its end (a looping one, a spinner, keeps going), and the row engine's
// slides and shifts land at once (motionProgress).
if (typeof Element !== 'undefined' && Element.prototype.animate) {
  const nativeAnimate = Element.prototype.animate;
  Element.prototype.animate = function (keyframes, options) {
    if (reducedMotion()) {
      if (typeof options === 'number') options = 0;
      else if (options && options.iterations !== Infinity) options = { ...options, duration: 0, delay: 0, endDelay: 0 };
    }
    return nativeAnimate.call(this, keyframes, options);
  };
}
// Texts just fade.
function fadeIn(node) {
  if (canAnimate(node)) node.animate([{ opacity: 0 }, { opacity: 1 }], { ...MOTION, fill: 'backwards' });
}
// The crossfade's two halves (swapText, and anything swapped in place) —
// exactly the financial dashboard's: the old fades out where it was and the
// new fades in, both on the list 3 slide (450ms, MOTION's curve), at once.
// Plain words fade by their colour, never by opacity: Safari draws whatever
// fades by opacity on a layer of its own snapped to whole pixels, and puts it
// back where it belongs when the fade ends — a date between two pixels
// ("october" in the stats timeline) faded in a fraction of a pixel off and
// snapped into place after it changed from "november" (the owner's, Nov 30,
// 2026). Anything with more than words in it (a badge, a check, a gradient's
// clipped text) still fades as it did.
const seen = (c) => { if (!c || c === 'transparent') return false; const a = /rgba?\(([^)]+)\)/.exec(c); if (!a) return true; const parts = a[1].split(/[\s,/]+/).filter(Boolean); return !(parts.length > 3 && parseFloat(parts[3]) === 0); };
function inkOf(node) {
  if (!node || node.firstElementChild) return null;
  const cs = getComputedStyle(node);
  // (only bare words: a button's or a pill's copy faded by its colour kept
  // its whole box — its background, border, shadow — solid on top of the
  // button for the fade, then gone in a frame. Anything with a box of its
  // own fades as a whole, by opacity)
  if (seen(cs.backgroundColor) || (cs.backgroundImage && cs.backgroundImage !== 'none') || (cs.boxShadow && cs.boxShadow !== 'none')) return null;
  if (['Top', 'Right', 'Bottom', 'Left'].some(e => parseFloat(cs[`border${e}Width`]) > 0 && seen(cs[`border${e}Color`]) && cs[`border${e}Style`] !== 'none')) return null;
  const c = cs.color, fill = cs.webkitTextFillColor;
  if (fill && fill !== c && fill !== 'currentcolor') return null;
  const a = /rgba?\(([^)]+)\)/.exec(c);
  if (a) { const parts = a[1].split(/[\s,/]+/).filter(Boolean); if (parts.length > 3 && parseFloat(parts[3]) === 0) return null; }
  if (c === 'transparent') return null;
  return c;
}
// (the colour fade runs to the words' own colour as it is each frame — a
// colour changing meanwhile, light / dark, a button dimming at work, is
// followed, never landed on stale then snapped; where a browser won't take a
// fade given only its start, both its ends; on any error, opacity — a fade
// never stops the rest of a swap. Safari's engine, 26, takes it: tested
// Dec 2, 2026)
function safeAnimate(node, frames, opts, fallback) {
  try { return node.animate(frames, opts); } catch (e) { try { return node.animate(fallback, opts); } catch (e2) { return null; } }
}
function crossOut(node, from = 1) {
  const ink = inkOf(node);
  const fade = [{ opacity: from }, { opacity: 0 }];
  const an = ink && from >= 0.99 ? safeAnimate(node, [{ color: ink }, { color: 'transparent' }], { ...MOTION, fill: 'forwards' }, fade) : safeAnimate(node, fade, { ...MOTION, fill: 'forwards' }, fade);
  return an || { finished: Promise.resolve() };
}
function crossIn(node) {
  if (!canAnimate(node)) return null;
  // (a fade still under way from the last swap: let go first, so the colour
  // read is its own — never the half-faded one, which it would land on and
  // then jump from)
  if (node._inkFade) { try { node._inkFade.cancel(); } catch (e) {} node._inkFade = null; }
  const ink = inkOf(node);
  const fade = [{ opacity: 0 }, { opacity: 1 }];
  if (ink) {
    let an = null;
    try { an = node.animate([{ color: 'transparent', offset: 0 }], { ...MOTION, fill: 'backwards' }); } catch (e) { an = safeAnimate(node, [{ color: 'transparent' }, { color: ink }], { ...MOTION, fill: 'backwards' }, fade); }
    if (an) { node._inkFade = an; an.finished.then(() => { if (node._inkFade === an) node._inkFade = null; }, () => {}); }
    return an;
  }
  return safeAnimate(node, fade, { ...MOTION, fill: 'backwards' }, fade);
}
// The text swap: text that changes fades out exactly where it was (a copy
// pinned there) while the new text fades in. `resize` (buttons, pills —
// anything as wide as its words): the word slide too — its width eases from
// the old words' to the new ones', so what's beside it slides over.
// Screen size to layout size for a box drawn scaled (the guest preview
// shows the app at a fraction of its size). Measured against offsetWidth /
// offsetHeight, which are whole pixels: unscaled, that read 24.47px words as
// a 0.98 scale, eased their box to a whole 24px and snapped it the last
// half pixel when the ease ended — the stats dates' day jumped as the month
// landed (Dec 1, 2026). Within that rounding it's 1; beyond it — a window
// opening from 95% — the true scale.
const layoutScale = (drawn, laid) => (!laid || Math.abs(drawn - laid) < 0.51 ? 1 : drawn / laid); // (within offsetWidth's own rounding: unscaled; a window coming in from 95% is scaled)
function swapText(el, text, { resize = false } = {}) {
  if (!el) return;
  // (asked while it's out of the page for a moment — a list putting its rows
  // back as it redraws: the fade done once it's back, a frame on — never the
  // words just swapped with nothing seen: the dashboard's, Oct 31, 2026)
  if (!el.isConnected && el._swapWait === undefined && canAnimate(el) && el.textContent.trim()) {
    el._swapWait = { text, resize };
    // (still out of the page a frame on — a row that was redrawn away: its
    // words are just set; asking again here went on every frame for good)
    requestAnimationFrame(() => {
      const w = el._swapWait; el._swapWait = undefined;
      if (!w) return;
      if (el.isConnected) swapText(el, w.text, { resize: w.resize }); else el.textContent = w.text;
    });
    return;
  }
  if (el._swapWait !== undefined) { el._swapWait = { text, resize }; return; } // (the newest words, once it's back)
  if (el.textContent === text) return;
  const shown = el.isConnected && el.getClientRects().length && el.textContent.trim() && canAnimate(el) ? +getComputedStyle(el).opacity : 0;
  // (only for something as wide as its words: a button stretched across a
  // row keeps its width)
  const contentWide = () => { const w = el.style.width; el.style.width = 'max-content'; const v = el.getBoundingClientRect().width; el.style.width = w; return v; };
  const fromW = resize && shown > 0.05 && Math.abs(contentWide() - el.getBoundingClientRect().width) < 1 ? el.getBoundingClientRect().width : 0;
  if (shown > 0.05) {
    const host = el.offsetParent || document.body;
    const hr = host.getBoundingClientRect(), r = el.getBoundingClientRect(), cs = getComputedStyle(el);
    // Screen size to layout size (the guest preview draws the app scaled).
    const k = host.offsetWidth ? hr.width / host.offsetWidth : 1;
    const ghost = el.cloneNode(true);
    ghost.querySelectorAll(':scope > .done-check, :scope > .work-spin, :scope > .work-fill').forEach(c => c.remove()); // (they stay on the button itself)
    ghost.removeAttribute('id');
    ghost.setAttribute('aria-hidden', 'true');
    ghost.inert = true;
    Object.assign(ghost.style, {
      position: 'absolute', margin: '0', transform: 'none', transition: 'none', animation: 'none',
      top: `${(r.top - hr.top) / k - host.clientTop + host.scrollTop}px`, left: `${(r.left - hr.left) / k - host.clientLeft + host.scrollLeft}px`,
      width: `${Math.ceil(r.width / k) + 1}px`, height: `${r.height / k}px`, boxSizing: 'border-box',
      display: cs.display === 'inline' ? 'inline-block' : cs.display,
      whiteSpace: cs.display === 'inline' || r.height / k < parseFloat(cs.lineHeight || '0') * 1.5 ? 'nowrap' : cs.whiteSpace,
      pointerEvents: 'none', zIndex: '3',
      // (the copy sits outside where the text was: it keeps the text's own look)
      fontFamily: cs.fontFamily, fontSize: cs.fontSize, fontWeight: cs.fontWeight, fontStyle: cs.fontStyle, fontVariantNumeric: cs.fontVariantNumeric, fontFeatureSettings: cs.fontFeatureSettings, letterSpacing: cs.letterSpacing, lineHeight: cs.lineHeight, color: cs.color, textTransform: cs.textTransform, textAlign: cs.textAlign,
      // (how its words sit inside it too — set by its id, which the copy
      // doesn't have: words in a centred pill dropped to its top as they
      // faded, a few pixels up — the dashboard's, Oct 30, 2026)
      alignItems: cs.alignItems, justifyContent: cs.justifyContent, paddingTop: cs.paddingTop, paddingBottom: cs.paddingBottom, paddingLeft: cs.paddingLeft, paddingRight: cs.paddingRight
    });
    host.appendChild(ghost);
    // (its words exactly where they were: the copy is a pixel wider than
    // them so they can't wrap, and centred words sat up to a pixel right in
    // it — the old words stepped right as they faded)
    const inkLeft = (node) => { const rg = document.createRange(); rg.selectNodeContents(node); return rg.getBoundingClientRect().left; };
    const dx = (inkLeft(ghost) - inkLeft(el)) / k;
    if (Math.abs(dx) > 0.01) ghost.style.left = `${parseFloat(ghost.style.left) - dx}px`;
    // (and its height to the fraction of a pixel: a word sitting between two
    // pixels dropped .3px as it began to fade)
    const inkTop = (node) => { const rg = document.createRange(); rg.selectNodeContents(node); return rg.getBoundingClientRect().top; };
    const dy = (inkTop(ghost) - inkTop(el)) / k;
    if (Math.abs(dy) > 0.01) ghost.style.top = `${parseFloat(ghost.style.top) - dy}px`;
    const drop = () => ghost.remove();
    crossOut(ghost, shown).finished.then(drop, drop);
    setTimeout(drop, ROW_MOTION_MS + 350);
    // (the old words go where their line goes as they fade — a heading sliding
    // up as the box above it shuts takes them with it, never left standing
    // where it was; words on one line in a left-aligned line follow where they
    // start, what's before them sliding open or shut: the dashboard's, Oct 31, 2026)
    const oneLine = /^inline/.test(cs.display) && r.height < (parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.3) * 1.5 && el.parentElement && /^(start|left)$/.test(getComputedStyle(el.parentElement).textAlign);
    const line = oneLine ? el : el.parentElement, at = line && line.getBoundingClientRect();
    const left0 = parseFloat(ghost.style.left), top0 = parseFloat(ghost.style.top);
    // (measured against its host, which the copy sits in: a page scrolled
    // meanwhile moves both alike)
    const follow = () => {
      if (!ghost.isConnected || !line.isConnected) return;
      const n = line.getBoundingClientRect(), h = host.getBoundingClientRect();
      ghost.style.transform = `translate(${(n.left - h.left - (at.left - hr.left)) / k}px, ${(n.top - h.top - (at.top - hr.top)) / k}px)`;
      requestAnimationFrame(follow);
    };
    if (at && Number.isFinite(left0) && Number.isFinite(top0)) requestAnimationFrame(follow);
  }
  if (el._swapWidth) { el._swapWidth.cancel(); el._swapWidth = null; }
  // (its height eased too when the new words take another number of lines:
  // the box grows or shrinks with them and everything under it glides —
  // never the words running over what's below and the page snapping after:
  // the dashboard's, Oct 31, 2026)
  const block = shown > 0.05 && !/^inline/.test(getComputedStyle(el).display);
  if (block && el._swapHeight) { el._swapHeight.cancel(); el._swapHeight = null; }
  const h0 = block ? el.getBoundingClientRect().height : 0;
  // (a button's spinner or check stays: only its words change)
  const kept = [...el.children].filter(c => c.matches('.done-check, .work-spin, .work-fill'));
  el.textContent = text;
  kept.forEach(c => el.append(c));
  if (!(shown > 0.05) || !text.trim()) return;
  crossIn(el);
  if (block) {
    const [h1, laid] = atEnds(el, () => [el.getBoundingClientRect().height, el.offsetHeight]);
    if (Math.abs(h1 - h0) > 0.5) {
      const kh = layoutScale(h1, laid);
      const an = el.animate([{ height: `${h0 / kh}px`, overflow: 'hidden' }, { height: `${h1 / kh}px`, overflow: 'hidden' }], MOTION);
      el._swapHeight = an;
      an.finished.then(() => { if (el._swapHeight === an) el._swapHeight = null; }, () => {});
    }
  }
  if (!fromW) return;
  const toW = el.getBoundingClientRect().width;
  if (Math.abs(toW - fromW) < 0.5) return;
  const k = layoutScale(toW, el.offsetWidth);
  el._swapWidth = el.animate([{ width: `${fromW / k}px`, boxSizing: 'border-box', overflow: 'hidden', whiteSpace: 'nowrap' },
    { width: `${toW / k}px`, boxSizing: 'border-box', overflow: 'hidden', whiteSpace: 'nowrap' }], MOTION);
  el._swapWidth.finished.then(() => { el._swapWidth = null; }, () => {});
}
// The button at work (the dashboard's workButton): its words stay, dimmed a
// little — never other words ("syncing") — and the button glides wider as a
// spinner swoops in after them (from 20% size, blurred); done, the spinner
// swoops away and the button glides back to its size. (swapText keeps the
// spinner: only the words change.)
const SPIN_ROOM = (sp) => { const v = sp && getComputedStyle(sp).getPropertyValue('--spin-size').trim(); return (!v || v.endsWith('px') ? parseFloat(v) || 12 : Math.round(parseFloat(getComputedStyle(sp).fontSize))) + 6; }; // (the spinner — the size of its words, the dashboard's — and its gap)
const SPIN_SWOOP = [{ opacity: 0, transform: 'scale(0.2)', filter: 'blur(1.5px)' }, { opacity: 1, transform: 'scale(1)', filter: 'blur(0)' }];
// (`glide`: the button glides as a whole — glideWidth around this — so the
// spinner's room isn't eased on its own: it's there at once and the glide
// opens it; leaving, it's out of the way at once, the spinner swooping out
// where it was as the glide shuts its room)
// The fill (the dashboard's, Oct 29, 2026: "instead of spinner make the boxes be the loading bar like the sync now
// button"): a button at work fills from the left — quickly at first, then slower, never reaching the end on its own —
// and goes to the end the moment it's done, then fades; failed: faded from where it is
const fills = new WeakMap();
const setFill = (host, w, o) => { if (w != null) host.style.setProperty('--fill-w', `${(w * 100).toFixed(2)}%`); if (o != null) host.style.setProperty('--fill-o', String(o)); };
const tweenFill = (host, f, key, from, to, ms, ease) => new Promise((done) => {
  const t0 = performance.now();
  const step = (now) => { if (fills.get(host) !== f) return done(); const k = Math.max(0, Math.min(1, (now - t0) / ms)); /* (a frame's time can be a moment before the tween began: never drawn below its start) */ const v = from + (to - from) * ease(k); setFill(host, key === 'w' ? v : null, key === 'o' ? v : null); if (k < 1) f.raf = requestAnimationFrame(step); else done(); };
  f.raf = requestAnimationFrame(step);
});
// (painted as the box's own background — nothing put inside it, so its contents and size never move: the dashboard's)
function fillStart(host, { expect = 1400 } = {}) {
  if (!host) return null;
  let f = fills.get(host);
  if (f && !f.ending) return f;
  if (f) cancelAnimationFrame(f.raf);
  f = { t0: performance.now(), shown: 0, expect, ending: false, full: null, raf: 0 };
  fills.set(host, f);
  setFill(host, 0, 1);
  host.classList.add('filling');
  const tick = () => {
    if (fills.get(host) !== f || f.ending) return;
    f.shown = Math.max(f.shown, 0.9 * (1 - Math.exp(-(performance.now() - f.t0) / f.expect)));
    setFill(host, f.shown, null);
    f.raf = requestAnimationFrame(tick);
  };
  tick();
  return f;
}
function fillDone(host, { ok = true } = {}) {
  const f = host && fills.get(host);
  if (!f) return Promise.resolve();
  if (f.ending) return f.full || Promise.resolve();
  f.ending = true;
  cancelAnimationFrame(f.raf);
  const gone = () => { if (fills.get(host) === f) { fills.delete(host); host.classList.remove('filling'); host.style.removeProperty('--fill-w'); host.style.removeProperty('--fill-o'); } };
  if (!canAnimate(host)) { gone(); return (f.full = Promise.resolve()); }
  const fade = () => tweenFill(host, f, 'o', 1, 0, ROW_MOTION_MS * 0.6, (k) => 1 - (1 - k) * (1 - k)).then(gone);
  if (!ok) { fade(); return (f.full = Promise.resolve()); }
  f.full = tweenFill(host, f, 'w', f.shown, 1, ROW_MOTION_MS * 0.55, (k) => 1 - Math.pow(1 - k, 3)).then(() => { fade(); });
  return f.full;
}
// (a window's buttons and every black one: a spinner after its words, never the
// fill's tint — it doesn't sit on their black: the dashboard's, Nov 1, 2026)
const spinsAtWork = (btn) => btn.matches('.btn-primary') || !!btn.closest('.modal-overlay');
function spinIn(btn) {
  let sp = btn.querySelector(':scope > .work-spin');
  if (sp && !sp._leaving) return;
  if (sp) sp.remove();
  sp = document.createElement('span');
  sp.className = 'work-spin';
  sp.setAttribute('aria-hidden', 'true');
  sp.innerHTML = '<span class="work-spin-swoop"><span class="work-spinner"></span></span>';
  btn.append(sp);
  const room = sp.getBoundingClientRect().width;
  if (sp.animate && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    sp.animate([{ width: '0px' }, { width: `${room}px` }], MOTION);
    sp.firstChild.animate([{ opacity: 0, transform: 'scale(0.2)' }, { opacity: 1, transform: 'scale(1)' }], MOTION);
  }
}
function spinOut(btn) {
  const sp = btn.querySelector(':scope > .work-spin');
  if (!sp || sp._leaving) return;
  sp._leaving = true;
  if (!sp.animate || matchMedia('(prefers-reduced-motion: reduce)').matches) { sp.remove(); return; }
  const room = sp.getBoundingClientRect().width;
  sp.firstChild.animate([{ opacity: 1, transform: 'scale(1)' }, { opacity: 0, transform: 'scale(0.2)' }], { duration: MOTION.duration * 0.6, easing: MOTION.easing, fill: 'forwards' });
  sp.animate([{ width: `${room}px` }, { width: '0px' }], { ...MOTION, delay: MOTION.duration * 0.35, fill: 'forwards' }).finished.then(() => { if (sp._leaving) sp.remove(); }, () => {});
}
// (its words dimmed by colour, never by opacity — and the button itself never
// faded while it works: Safari lifts whatever fades by opacity onto a layer of
// its own, snapped to whole pixels, so the button and its words jumped up a
// hair as the tap began and back down as it ended — the dashboard's, Nov 3, 2026)
function dimAtWork(btn, busy) {
  if (busy) {
    if (btn._workDim) return;
    btn._workDim = { was: btn.style.color };
    // (its own colour as it lands — words still fading in read half
    // transparent, and the dim kept that for as long as it worked)
    const fading = btn._inkFade, at = fading ? fading.currentTime : null;
    if (fading) { try { fading.currentTime = fading.effect.getComputedTiming().endTime; } catch (e) {} }
    const ink = getComputedStyle(btn).color;
    if (fading) { try { fading.currentTime = at; } catch (e) {} }
    btn.style.color = `color-mix(in srgb, ${ink} 80%, transparent)`;
  } else if (btn._workDim) {
    btn.style.color = btn._workDim.was;
    btn._workDim = null;
  }
}
function workButton(btn, busy) {
  if (!btn) return;
  if (busy && btn._doneT) { clearTimeout(btn._doneT); btn._doneT = null; } // (started again before the last one's check: spinner and check together)
  btn.classList.toggle('at-work', busy);
  dimAtWork(btn, busy);
  if (spinsAtWork(btn)) { if (busy) spinIn(btn); else spinOut(btn); return; }
  if (busy) fillStart(btn); else fillDone(btn);
}
// A button done (the dashboard's doneCheck): a check after its words for a
// moment — its words never change — easing in, then away.
const CHECK_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
// A button's mark after its words (the dashboard's doneMark, Nov 3, 2026): a
// check — done — or an X, the close buttons' own — nothing found, or it
// failed. Its words never change ("failed" never shown); the mark widens the
// button as it comes and narrows it as it goes.
const X_MARK_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="M6 6l12 12"/></svg>';
function doneMark(btn, kind = 'ok', ms = 1600) {
  if (!btn || !btn.isConnected) return;
  let c = btn.querySelector(':scope > .done-check');
  if (!c) {
    c = document.createElement('span');
    c.className = 'done-check';
    c.setAttribute('aria-hidden', 'true');
    btn.append(c);
  }
  const swap = () => { c.innerHTML = kind === 'x' ? X_MARK_SVG : CHECK_SVG; c.classList.toggle('x', kind === 'x'); c._kind = kind; };
  clearTimeout(c._t); clearTimeout(c._swap); c._swap = null; // (a later mark held 450ms longer for an old swap)
  // (the other mark showing: it goes first, then this one comes — never one
  // icon swapped for the other in place)
  if (c.classList.contains('show') && c._kind && c._kind !== kind) {
    c.classList.remove('show');
    c._swap = setTimeout(() => { c._swap = null; swap(); void c.offsetWidth; c.classList.add('show'); }, ROW_MOTION_MS);
  } else {
    if (c._kind !== kind) swap();
    void c.offsetWidth;
    c.classList.add('show');
  }
  if (ms) {
    c._t = setTimeout(() => {
      c.classList.remove('show');
      // (gone once it has eased away)
      setTimeout(() => { if (!c.classList.contains('show')) c.remove(); }, ROW_MOTION_MS + 50);
    }, ms + (c._swap ? ROW_MOTION_MS : 0));
  }
}
function doneCheck(btn, ms = 1600) { doneMark(btn, 'ok', ms); }
// A button's work done with a check (the dashboard's): the spinner swoops
// away first, its room kept, then the check comes into that same room —
// never the two in the line at once; were the check's room a shade
// different, what's beside it glides there instead of stepping.
function workDone(btn, ok = true) {
  if (!btn) return;
  btn.classList.remove('at-work');
  dimAtWork(btn, false);
  // (its fill to the end, then its check; failed, its fill fades from where it
  // is and an X comes after its words — the dashboard's)
  if (spinsAtWork(btn)) { spinOut(btn); clearTimeout(btn._doneT); btn._doneT = setTimeout(() => { btn._doneT = null; doneMark(btn, ok ? 'ok' : 'x', ok ? 1600 : 2600); }, canAnimate(btn) ? ROW_MOTION_MS : 0); return; }
  fillDone(btn, { ok }).then(() => doneMark(btn, ok ? 'ok' : 'x', ok ? 1600 : 2600));
}
// Every tap switches at once (the owner's, Nov 27, 2026: "still laggy" —
// quick taps got stuck): a tap mid-push takes over from where things are
// drawn, at the speed they're going (slideSpeed / slideTiming), so it's one
// continuous glide, never a cut-short slide. It used to wait until the push
// was 40% through (the dashboard's 70%); nothing moved for that moment.
const SWITCH_WAIT = 0;
const SWITCH_SETTLE = Math.round(ROW_MOTION_MS * SWITCH_WAIT);
const switchGates = {};
function gated(name, run) {
  const g = switchGates[name] || (switchGates[name] = { at: -Infinity, timer: 0 });
  clearTimeout(g.timer);
  const go = () => { g.at = performance.now(); run(); };
  const wait = g.at + SWITCH_SETTLE - performance.now();
  if (wait > 0 && !reducedMotion()) g.timer = setTimeout(go, wait); else go();
}
// `measure` run with everything easing inside `box` (and the box itself) put
// at its end for that moment, then drawn as it was again — the dashboard's
// atEnds: a box easing to a new size measures where what's moving inside it
// lands (a word fading to two lines, a check easing in, rows sliding open),
// never the size they're drawn at this frame — measured mid-way, it eased
// short and then jumped the rest as they landed.
function atEnds(box, measure) {
  if (!box) return measure();
  const anims = typeof box.getAnimations === 'function'
    ? box.getAnimations({ subtree: true }).filter(a => a.effect && Number.isFinite(a.effect.getComputedTiming().endTime))
    : [];
  const was = anims.map(a => a.currentTime || 0);
  anims.forEach(a => { a.currentTime = a.effect.getComputedTiming().endTime; });
  // (the row engine's heights too — driven frame by frame, not by the browser)
  const held = [];
  rowMotion.forEach((m, el) => {
    if (m.heightTarget === null || !(el === box || box.contains(el))) return;
    held.push([el, el.style.height]);
    el.style.height = `${Math.max(0, m.heightTarget - m.heightExtra)}px`;
  });
  try { return measure(); } finally {
    held.forEach(([el, h]) => { el.style.height = h; });
    anims.forEach((a, i) => { a.currentTime = was[i]; });
  }
}
// A button's width glides from where it's drawn to where it's headed after
// `change` (its words, a spinner): one motion for all of it, so pieces easing
// on their own never fight. Mid-glide it turns around from where it's drawn.
function glideWidth(el, change) {
  if (!el) { change(); return; }
  const from = el.getBoundingClientRect().width;
  if (el._glide) { el._glide.cancel(); el._glide = null; }
  change();
  // Measured where everything inside lands (a done check easing in, a word
  // fading): measured mid-way, the button glided to too narrow a width and
  // then snapped wider as it ended
  const to = atEnds(el, () => el.getBoundingClientRect().width);
  if (!canAnimate(el) || !el.offsetParent || Math.abs(to - from) < 0.5) return;
  // (the guest preview draws the app scaled: screen to layout size, from a
  // box wide enough that rounding its width doesn't show — the button's own
  // whole-pixel width left the glide 0.4px off, snapping as it ended)
  const host = el.offsetParent || document.body;
  const k = host.offsetWidth ? host.getBoundingClientRect().width / host.offsetWidth : 1;
  const at = (w) => ({ width: `${w / k}px`, boxSizing: 'border-box', overflow: 'hidden', whiteSpace: 'nowrap' });
  el._glide = el.animate([at(from), at(to)], MOTION);
  el._glide.finished.then(() => { el._glide = null; }, () => {});
}
// The word slide for a button that comes and goes beside others: its slot
// (overflow hidden, the button's gap inside it) eases its width open or shut
// while it fades, so the buttons beside it slide over; gone, it's inert.
function slideSlot(slot, show) {
  if (!slot || slot._shown === show) return;
  slot._shown = show;
  slot.inert = !show;
  const cs = getComputedStyle(slot);
  const from = slot.getBoundingClientRect().width, fromO = +cs.opacity;
  if (slot._slide) { slot._slide.cancel(); slot._slide = null; }
  slot.style.width = show ? '' : '0px';
  slot.style.opacity = show ? '' : '0';
  const to = slot.getBoundingClientRect().width;
  if (!canAnimate(slot) || !slot.offsetParent) return;
  slot._slide = slot.animate([{ width: `${from}px`, opacity: fromO }, { width: `${to}px`, opacity: show ? 1 : 0 }], MOTION);
  slot._slide.finished.then(() => { slot._slide = null; }, () => {});
}
// A list scrolled to a place on the app's curve — a search's results back at
// the top: gliding there, never a jump; a finger or wheel on it meanwhile
// takes over (the dashboard's scrollGlide, Oct 31, 2026).
function scrollGlide(box, target) {
  if (!box) return;
  const start = box.scrollTop, end = Math.max(0, Math.min(box.scrollHeight - box.clientHeight, target));
  const token = (box._glideToken = {});
  if (Math.abs(end - start) < 1) return;
  if (!canAnimate(box)) { box.scrollTop = end; return; }
  // (one pair of listeners at a time, taken off when the glide ends: each
  // search used to leave two more behind)
  if (box._glideStop) box._glideStop();
  const onTouch = () => { if (box._glideToken === token) box._glideToken = null; unhook(); };
  const unhook = () => {
    box.removeEventListener('touchstart', onTouch);
    box.removeEventListener('wheel', onTouch);
    if (box._glideStop === unhook) box._glideStop = null;
  };
  box._glideStop = unhook;
  box.addEventListener('touchstart', onTouch, { passive: true });
  box.addEventListener('wheel', onTouch, { passive: true });
  const t0 = performance.now();
  const step = (now) => {
    if (box._glideToken !== token) { unhook(); return; }
    const k = Math.max(0, Math.min(1, (now - t0) / ROW_MOTION_MS));
    box.scrollTop = start + (end - start) * rowEase(k);
    if (k < 1) requestAnimationFrame(step); else unhook();
  };
  requestAnimationFrame(step);
}
// The glide to top: when the page gets shorter, it keeps the room it needs
// to stay put (a floor under the page, never shorter than the bottom of
// what you're looking at, so nothing jumps), then glides up on the curve
// until the content's bottom meets the view's bottom; your own scroll or
// touch takes over at once. While a text box has focus the page keeps its
// length (the keyboard coming and going isn't the page getting shorter).
// A scroll to something goes on the app's own motion (450ms on the curve)
// — the browser's "smooth" has its own speed and curve, different in each
// browser, and doesn't stop for Reduce Motion. The nearest thing that
// scrolls and needs to is moved; a wheel, a finger or a key takes over.
function glideIntoView(el, block = 'nearest', last = false) {
  if (!el || !el.getClientRects().length) return;
  const r = el.getBoundingClientRect();
  const plan = (sc) => {
    const page = !sc;
    const viewTop = page ? 0 : sc.getBoundingClientRect().top, viewH = page ? window.innerHeight : sc.clientHeight;
    const from = page ? window.scrollY : sc.scrollTop;
    const max = (page ? document.documentElement.scrollHeight : sc.scrollHeight) - viewH;
    const top = r.top - viewTop, bottom = r.bottom - viewTop;
    let delta = 0;
    if (block === 'center') delta = top + r.height / 2 - viewH / 2;
    else if (top < 0 || r.height > viewH) delta = top;
    else if (bottom > viewH) delta = bottom - viewH;
    const to = Math.max(0, Math.min(max, from + delta));
    return Math.abs(to - from) < (last ? 2 : 1) ? null : { from, to, set: y => { if (page) window.scrollTo(0, y); else sc.scrollTop = y; } };
  };
  let move = null;
  for (let sc = el.parentElement; sc && sc !== document.body && sc !== document.documentElement && !move; sc = sc.parentElement) {
    if (sc.scrollHeight > sc.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(sc).overflowY)) move = plan(sc);
  }
  if (!move) move = plan(null);
  if (!move) return;
  if (reducedMotion()) { move.set(move.to); return; }
  if (glideIntoView._stop) glideIntoView._stop();
  let frame = 0;
  const stop = () => { cancelAnimationFrame(frame); glideIntoView._stop = null; ['wheel', 'touchstart', 'keydown', 'mousedown'].forEach(t => window.removeEventListener(t, stop, true)); };
  glideIntoView._stop = stop;
  ['wheel', 'touchstart', 'keydown', 'mousedown'].forEach(t => window.addEventListener(t, stop, { capture: true, passive: true }));
  const t0 = performance.now();
  const step = (now) => {
    const k = Math.min(1, (now - t0) / ROW_MOTION_MS);
    move.set(move.from + (move.to - move.from) * rowEase(k));
    if (k < 1) { frame = requestAnimationFrame(step); return; }
    stop();
    // (what it was heading for moved meanwhile — a card changing height
    // under it: once more, to where it is now)
    if (!last) glideIntoView(el, block, true);
  };
  frame = requestAnimationFrame(step);
}
window.glideIntoView = glideIntoView;

function setupPageGlide() {
  const app = document.querySelector('.app-container');
  if (!app || !window.ResizeObserver) return;
  const body = document.body;
  let natural = 0, floor = 0, glide = null, ownScroll = 0;
  const locked = () => body.style.position === 'fixed'; // a window is open (lockPageScroll)
  const measure = () => app.offsetTop + app.offsetHeight + (parseFloat(getComputedStyle(app).marginBottom) || 0) + (parseFloat(getComputedStyle(body).paddingBottom) || 0);
  // (!important: the phone layout's own `min-height: 100% !important` would win)
  const applyFloor = () => {
    const h = floor ? `${Math.floor(floor)}px` : '';
    if (body.style.minHeight === h) return;
    if (h) body.style.setProperty('min-height', h, 'important'); else body.style.removeProperty('min-height');
  };
  const target = () => Math.max(0, natural - window.innerHeight);
  const typing = () => { const a = document.activeElement; return !!a && (a.tagName === 'TEXTAREA' || (a.tagName === 'INPUT' && /^(search|text|email|password|url)$/.test(a.type))); };
  function onScroll() {
    if (locked()) return;
    floor = Math.min(window.scrollY + window.innerHeight, Math.max(natural, floor));
    applyFloor();
  }
  function stopGlide() { ownScroll = performance.now(); if (glide) { cancelAnimationFrame(glide); glide = null; } }
  function glideUp() {
    if (glide || locked() || window.scrollY <= target() + 1) return;
    if (reducedMotion()) { window.scrollTo(0, target()); onScroll(); return; }
    const extra = window.scrollY - target();
    const t0 = performance.now();
    const step = (now) => {
      if (locked()) { glide = null; return; }
      const t = Math.min(1, (now - t0) / ROW_MOTION_MS);
      const to = target();
      window.scrollTo(0, Math.min(window.scrollY, to + extra * (1 - rowEase(t))));
      if (t < 1 && window.scrollY > to + 0.5) glide = requestAnimationFrame(step);
      else { glide = null; onScroll(); }
    };
    glide = requestAnimationFrame(step);
  }
  function onResize() {
    if (locked()) return;
    natural = measure();
    if (typing()) { floor = Math.max(floor, window.scrollY + window.innerHeight); applyFloor(); return; }
    if (floor > natural) floor = Math.min(floor, window.scrollY + window.innerHeight); // hold what's in view, no more
    applyFloor();
    if (window.scrollY > target() + 1 && performance.now() - ownScroll > 500) glideUp();
  }
  natural = measure();
  onScroll();
  new ResizeObserver(onResize).observe(app);
  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', onResize);
  window.addEventListener('wheel', stopGlide, { passive: true });
  window.addEventListener('touchstart', stopGlide, { passive: true });
  document.addEventListener('focusout', () => setTimeout(onResize, 0));
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', setupPageGlide);
else setupPageGlide();
// The box ease: a box whose content changed size eases from the height it
// was drawn at (`from`, read before the change) to its new one — one ease
// from where it's drawn, so taps in quick succession never overshoot.
function easeBoxHeight(box, from, { quick = false } = {}) {
  if (!box || !Number.isFinite(from)) return;
  if (box._boxEase) { box._boxEase.cancel(); box._boxEase = null; }
  // (quick — a tab's push, its new pane just shown: measured as drawn first,
  // and only when that's another size is everything easing inside looked at.
  // Looking at every animation in the box — the names gliding in all its
  // rows — on every tap held each push's first frames up on a phone, where
  // the lists' box keeps one size anyway)
  if (quick && Math.abs(box.getBoundingClientRect().height - from) < 0.5) return;
  const [to, laid] = atEnds(box, () => [box.getBoundingClientRect().height, box.offsetHeight]); // (where what's easing inside lands)
  if (!canAnimate(box) || Math.abs(to - from) < 0.5 || rowMotion.has(box)) return;
  const k = layoutScale(to, laid);
  const an = box.animate([{ height: `${from / k}px`, overflow: 'hidden' }, { height: `${to / k}px`, overflow: 'hidden' }], MOTION);
  box._boxEase = an;
  an.finished.then(() => { if (box._boxEase === an) box._boxEase = null; }, () => {});
}

const rowMotion = new Map(); // element -> its active motion pieces
let rowMotionFrame = null;
let rowMotionFlushQueued = false;

// Applies newly added motion before the next paint (so nothing shows a
// frame at its unshifted spot), batched: a re-render that shifts hundreds
// of rows applies them all once, not once per row.
function queueRowMotionFlush() {
  if (rowMotionFlushQueued) return;
  rowMotionFlushQueued = true;
  queueMicrotask(() => {
    rowMotionFlushQueued = false;
    stepRowMotion();
  });
}

// `kind`: what the engine will drive on el — 'transform' (row position +
// clip) or 'height'. A stylesheet transition on that property (list 3's
// rows have `transition: all`) would lag every frame's value behind, so
// it's turned off while moving and restored after. Only for the driven
// property: the submenu panel's own opacity/transform open-close fade must
// keep working while the engine animates its height.
function motionOf(el, kind = 'transform') {
  let m = rowMotion.get(el);
  if (!m) {
    m = { shifts: [], heightShifts: [], heightTarget: null, heightExtra: 0, slide: null, pop: null, savedTransition: null };
    rowMotion.set(el, m);
  }
  if (!m.suppressTransition) {
    // Only read here; the write happens in stepRowMotion. Callers add
    // motion to many rows in a row between layout reads, and a style write
    // per row would force a fresh layout for each of them.
    const tp = getComputedStyle(el).transitionProperty || '';
    const driven = kind === 'height' ? /\b(all|height)\b/ : /\b(all|transform|clip-path)\b/;
    if (driven.test(tp)) m.suppressTransition = true;
  }
  return m;
}

// A piece's clock starts on the first frame after it's added, not when it's
// added: the code adding motion can be followed by a lot of other work
// (switching accounts loads lists, redraws chips, …) before anything can be
// painted, and counting that time skipped the start of every slide — the
// motion looked faster and jumpier than the same slide elsewhere.
function motionProgress(piece, now) {
  if (reducedMotion()) return 1; // Reduce Motion: it's just there
  if (piece.start === null) return 0;
  return Math.min(1, Math.max(0, (now - piece.start) / piece.duration));
}

function stepRowMotion(fromFrame = false) {
  if (fromFrame) rowMotionFrame = null;
  const now = performance.now();
  const finished = [];
  rowMotion.forEach((m, el) => {
    if (fromFrame) {
      m.shifts.forEach(p => { if (p.start === null) p.start = now; });
      m.heightShifts.forEach(p => { if (p.start === null) p.start = now; });
      if (m.slide && m.slide.start === null) m.slide.start = now;
      if (m.pop && m.pop.start === null) m.pop.start = now;
    }
    if (m.suppressTransition && m.savedTransition === null) {
      m.savedTransition = el.style.transition;
      el.style.transition = 'none';
    }
    m.shifts = m.shifts.filter(p => motionProgress(p, now) < 1);
    m.heightShifts = m.heightShifts.filter(p => motionProgress(p, now) < 1);

    let ty = 0;
    m.shifts.forEach(p => { ty += p.offset * (1 - rowEase(motionProgress(p, now))); });
    let clip = 0;
    let slideActive = false;
    if (m.slide) {
      const raw = motionProgress(m.slide, now);
      const e = rowEase(raw);
      if (m.slide.dir === 'out') {
        ty -= m.slide.distance * e;
        clip = m.slide.distance * e;
        if (raw >= 1 && m.slide.onDone) {
          finished.push(m.slide.onDone);
          m.slide.onDone = null;
        }
        // Stays applied (fully slid out) until the row is removed.
        slideActive = el.isConnected || raw < 1;
      } else {
        ty -= m.slide.distance * (1 - e);
        clip = m.slide.distance * (1 - e);
        slideActive = raw < 1;
        if (!slideActive) m.slide = null;
      }
    }

    // A search's pop (popRowIn/popRowOut): from 14px down at 95%, fading —
    // added on top of any glide, so a row popping in still moves with the rest
    let scale = 1;
    let popActive = false;
    if (m.pop) {
      const raw = motionProgress(m.pop, now);
      const e = rowEase(raw);
      const shown = m.pop.dir === 'in' ? m.pop.from + (1 - m.pop.from) * e : m.pop.from * (1 - e);
      ty += 14 * (1 - shown);
      scale = 0.95 + 0.05 * shown;
      el.style.opacity = shown < 0.999 ? String(shown) : '';
      if (m.pop.dir === 'out') {
        if (raw >= 1 && m.pop.onDone) { finished.push(m.pop.onDone); m.pop.onDone = null; }
        popActive = el.isConnected || raw < 1; // (stays gone until removed)
      } else {
        popActive = raw < 1;
        if (!popActive) m.pop = null;
      }
    }

    el.style.transform = Math.abs(ty) > 0.01 || scale < 0.9999 ? `translateY(${ty}px)${scale < 0.9999 ? ` scale(${scale})` : ''}` : '';
    const clipValue = clip > 0.01 ? `inset(${clip}px 0px 0px 0px)` : '';
    el.style.clipPath = clipValue;
    el.style.webkitClipPath = clipValue;

    if (m.heightTarget !== null) {
      let dh = 0;
      m.heightShifts.forEach(p => { dh += p.offset * (1 - rowEase(motionProgress(p, now))); });
      el.style.height = `${m.heightTarget + dh - m.heightExtra}px`;
    }

    if (!m.shifts.length && !m.heightShifts.length && !slideActive && !popActive) {
      if (m.savedTransition !== null) el.style.transition = m.savedTransition;
      rowMotion.delete(el);
    }
  });
  // Run slide-out completions (removing the row, updating state) after the
  // loop, since they may add or remove motion themselves.
  finished.forEach(fn => fn());
  // One frame callback at a time; an immediate apply (queueRowMotionFlush)
  // leaves an already-scheduled one in place.
  if (rowMotion.size > 0 && rowMotionFrame === null) {
    rowMotionFrame = requestAnimationFrame(() => stepRowMotion(true));
  }
}

// `onDone` runs once the slide has actually played out (see motionProgress).
// A row that leaves while the keyboard's focus is on one of its buttons
// (Enter on its ✕, star, unfollow …) hands the focus to the same button of
// the next row — the one before it when it was the last, else its list's
// picked tab or its menu's button: it went to nothing with the row, and Tab
// started again from the top of the page. Never after a tap or a click
// (no outline is to appear), never when the focus is somewhere else.
function keepFocusNearRow(rowEl) {
  const at = document.activeElement;
  if (!at || at === document.body || !rowEl.contains(at)) return;
  let seen = false;
  try { seen = at.matches(':focus-visible'); } catch (e) { /* an old browser: left alone */ }
  if (!seen) return;
  const kind = rowEl.classList.contains('parsed-item') ? 'parsed-item' : 'user-row';
  const stays = (el) => el && el.classList.contains(kind) && !el.classList.contains('username-exit') && !((rowMotion.get(el) || {}).slide && rowMotion.get(el).slide.dir === 'out') && el.getClientRects().length > 0;
  const walk = (step) => { let n = rowEl[step]; while (n && !stays(n)) n = n[step]; return n; };
  const row = walk('nextElementSibling') || walk('previousElementSibling');
  const same = [...at.classList].find(c => /^(action-|user-link$|user-avatar-link$|parsed-username$)|-btn$/.test(c));
  let to = row && ((same && row.querySelector('.' + same)) || row.querySelector('button, a[href]'));
  if (!to) {
    const wrap = rowEl.closest('.dropdown-wrapper');
    const card = rowEl.closest('.card, [id^="card-"]');
    to = (kind === 'parsed-item' && wrap && wrap.querySelector('.preview-toggle')) || (card && ([...card.querySelectorAll('.instructions-steps-nav button.active')].filter(el => el.getClientRects().length > 0).pop() || [...card.querySelectorAll('input[type="search"], input[type="text"]')].find(el => el.getClientRects().length > 0))) || null;
  }
  if (to) to.focus({ preventScroll: true });
}
function slideRowOut(rowEl, distance, duration, onDone = null) {
  keepFocusNearRow(rowEl);
  const slide = { dir: 'out', distance, start: null, duration, onDone };
  motionOf(rowEl).slide = slide;
  // Frames don't run in a background tab — make sure the completion (which
  // saves state) still happens if the page never paints again. But not the
  // moment you come back: tapping a row opens instagram, the page sleeps,
  // and this timer used to fire the instant it woke, before the slide got
  // a single frame — the row just vanished. While the page is hidden it
  // waits for it to show again (and lets the slide play); it only steps in
  // if the page is closed, or frames really aren't coming.
  if (onDone) {
    const finish = () => {
      if (slide.onDone) {
        const fn = slide.onDone;
        slide.onDone = null;
        fn();
      }
    };
    const check = () => {
      if (!slide.onDone) return;
      if (document.visibilityState === 'hidden') {
        // (its page-closing listener goes when the page shows again: one per
        // hidden slide piled up, each holding its row)
        window.addEventListener('pagehide', finish, { once: true });
        document.addEventListener('visibilitychange', () => { window.removeEventListener('pagehide', finish); setTimeout(check, duration + 1000); }, { once: true });
        return;
      }
      if (slide.start !== null && performance.now() - slide.start < duration + 500) {
        setTimeout(check, duration + 1000); // it's playing: let it finish
        return;
      }
      finish();
    };
    setTimeout(check, duration + 1000);
  }
  queueRowMotionFlush();
}

function slideRowIn(rowEl, distance, duration) {
  motionOf(rowEl).slide = { dir: 'in', distance, start: null, duration };
  queueRowMotionFlush();
}

// A search's rows (the financial dashboard's search): the matches that stay
// glide to their new places, a row the search brings pops in from 14px down
// at 95% as it fades in, one it hides pops out the same way. rowPop is on
// only while a search redraws list 3.
// The pop runs on this same engine, added to the row's glide, so a row
// that has just popped in and is moved again by the next letter typed
// glides at once; one popping out, or coming back, carries on from exactly
// how it's drawn (mid-glide, mid-pop).
let rowPop = false;
// (how far in it is now: a row mid-pop carries on from what's drawn)
function popShown(rowEl) {
  const m = rowMotion.get(rowEl);
  if (!m || !m.pop) return null;
  const e = rowEase(motionProgress(m.pop, performance.now()));
  return m.pop.dir === 'in' ? m.pop.from + (1 - m.pop.from) * e : m.pop.from * (1 - e);
}
function popRowIn(rowEl, start = null) {
  const from = start !== null ? start : popShown(rowEl);
  motionOf(rowEl).pop = { dir: 'in', from: from === null ? 0 : from, start: null, duration: ROW_MOTION_MS };
  queueRowMotionFlush();
}
function popRowOut(rowEl, onDone, start = null) {
  const from = start !== null ? start : popShown(rowEl);
  onRowExitStarted(rowEl);
  const pop = { dir: 'out', from: from === null ? 1 : from, start: null, duration: ROW_MOTION_MS, onDone };
  motionOf(rowEl).pop = pop;
  queueRowMotionFlush();
  // (frames not coming — a hidden tab: it still goes)
  setTimeout(() => { if (pop.onDone) { const fn = pop.onDone; pop.onDone = null; fn(); } }, ROW_MOTION_MS + 1000);
}

// Drops all motion from el and clears what it wrote.
function stopRowMotion(el) {
  const m = rowMotion.get(el);
  if (!m) return;
  if (m.savedTransition !== null) el.style.transition = m.savedTransition;
  // (taken off before it runs: the fallback timers ran it again later, which
  // hid a banner or pill shown again in the meantime)
  if (m.slide && m.slide.onDone) { const fn = m.slide.onDone; m.slide.onDone = null; fn(); }
  if (m.pop) { if (m.pop.onDone) { const fn = m.pop.onDone; m.pop.onDone = null; fn(); } el.style.opacity = ''; }
  el.style.transform = '';
  el.style.clipPath = '';
  el.style.webkitClipPath = '';
  rowMotion.delete(el);
}

// A list 3 row that starts leaving stops counting straight away: the
// remaining rows' 1-9/0 badges renumber now (not once its slide ends, which
// left a row showing "2" while key 1 opened it), and it drops its
// selection ring so it can't look selected next to the newly selected row.
function onRowExitStarted(rowEl) {
  if (!rowEl.classList.contains('user-row')) return;
  rowEl.classList.remove('selected');
  reindexUnfollowerRows();
}

// Slides el from `offset` px back to where it is, on top of anything it's
// already doing (see the row motion engine above).
function addRowShift(el, offset, duration) {
  if (Math.abs(offset) < 0.5) return;
  // A row that's out of sight for the whole slide just takes its new spot:
  // animating hundreds of off-screen rows meant restyling every one of them
  // on every frame, and the visible slide stuttered on long lists.
  const box = el.parentElement && el.parentElement.getBoundingClientRect();
  if (box && !rowMotion.has(el)) {
    const r = el.getBoundingClientRect();
    const reach = Math.abs(offset) + 80;
    const top = Math.max(box.top, 0), bottom = Math.min(box.bottom, window.innerHeight);
    if (r.bottom + reach < top || r.top - reach > bottom) return;
  }
  motionOf(el).shifts.push({ offset, start: null, duration });
  queueRowMotionFlush();
}

// Sets el's height to `targetPx` (border-box) and animates the change from
// `targetPx + offset`, likewise on top of any height change in flight.
function setHeightWithShift(el, targetPx, offset, duration) {
  const cs = getComputedStyle(el);
  const extra = cs.boxSizing === 'border-box' ? 0
    : parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom) + parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth);
  const m = motionOf(el, 'height');
  m.heightTarget = targetPx;
  m.heightExtra = extra;
  if (Math.abs(offset) >= 0.5) {
    m.heightShifts.push({ offset, start: null, duration });
  }
  queueRowMotionFlush();
}

// The height (border-box) a row container takes when it just hugs the rows
// still in its flow, up to its own max-height — computed from layout
// positions, so height/transform animations running on it or its rows
// don't affect the answer. The container must be positioned (offsetTop is
// relative to it).
function naturalContentHeight(container) {
  const cs = getComputedStyle(container);
  const borders = parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth);
  const rows = Array.from(container.children).filter(el => getComputedStyle(el).position !== 'absolute');
  let height;
  if (rows.length === 0) {
    height = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom) + borders;
  } else {
    const last = rows[rows.length - 1];
    height = last.offsetTop + last.offsetHeight + (parseFloat(getComputedStyle(last).marginBottom) || 0)
      + parseFloat(cs.paddingBottom) + borders;
  }
  const cap = parseFloat(cs.maxHeight);
  return Number.isFinite(cap) ? Math.min(height, cap) : height;
}

// A removed row's space at the end of a list (see exitListRow): gone as
// soon as it's out of sight — straight away if it already is — so taking
// it away never moves anything on screen.
function dropExitSpacerWhenHidden(spacer) {
  if (!spacer.isConnected) return;
  let scroller = spacer.parentElement;
  while (scroller && scroller !== document.body && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
  const view = scroller && scroller !== document.body ? scroller.getBoundingClientRect() : { top: 0, bottom: window.innerHeight };
  const hidden = () => {
    const r = spacer.getBoundingClientRect();
    return !spacer.getClientRects().length || r.top >= view.bottom - 1 || r.bottom <= view.top + 1;
  };
  if (hidden()) { spacer.remove(); return; }
  const target = scroller && scroller !== document.body ? scroller : window;
  const onScroll = () => {
    if (!spacer.isConnected) { target.removeEventListener('scroll', onScroll); return; }
    const v = scroller && scroller !== document.body ? scroller.getBoundingClientRect() : { top: 0, bottom: window.innerHeight };
    const r = spacer.getBoundingClientRect();
    if (r.top >= v.bottom - 1 || r.bottom <= v.top + 1) { spacer.remove(); target.removeEventListener('scroll', onScroll); }
  };
  target.addEventListener('scroll', onScroll, { passive: true });
}
// Step two of removing a list's last row (after it has slid up out of
// sight): the usernames above slide down into its space, with the list 3
// slide — without the list's scroll length or scroll position changing at
// all. iPhone Safari runs a list's scrolling on its own layer and snaps the
// scroll by itself the moment a scrolled-to-the-end list gets shorter
// (whatever the page animates), so instead the blank at the bottom shrinks
// while a blank at the top grows by exactly as much, frame by frame: the
// length stays the same, nothing scrolls, and everything above slides down
// as the space above it opens. That top blank is taken away later, only
// while it's out of sight and the list isn't moving (dropTopSpacer).
// The box that actually scrolls a list (null: the page does, or nothing).
function rowScrollerOf(el) {
  let scroller = el;
  while (scroller && scroller !== document.body && !(/(auto|scroll)/.test(getComputedStyle(scroller).overflowY) && scroller.scrollHeight > scroller.clientHeight + 1)) {
    scroller = scroller.parentElement;
  }
  return scroller && scroller !== document.body ? scroller : null;
}
function closeExitSpace(spacer, distance, duration, exitDone = () => {}) {
  if (!spacer.isConnected) { exitDone(); return; }
  const list = spacer.parentElement;
  const scroller = rowScrollerOf(list);
  // Not scrolled to the end (or not scrolling at all): nothing above has
  // to move — the blank just goes (below the fold) or eases shut.
  const atEnd = scroller && scroller.scrollTop > 0 && scroller.scrollTop >= scroller.scrollHeight - scroller.clientHeight - distance - 1;
  if (!atEnd) {
    const r = spacer.getBoundingClientRect();
    const view = scroller ? scroller.getBoundingClientRect() : { top: 0, bottom: window.innerHeight };
    if (r.top >= view.bottom - 1 || r.bottom <= view.top + 1) { spacer.remove(); exitDone(); return; }
    const drop = () => { spacer.remove(); exitDone(); };
    if (typeof spacer.animate === 'function') {
      spacer.animate([{ height: `${distance}px` }, { height: '0px' }], { duration, easing: 'cubic-bezier(0.4, 0, 0.2, 1)', fill: 'forwards' }).finished.then(drop, drop);
    } else drop();
    return;
  }
  // The top blank (one per list, reused by later removals).
  let top = list.querySelector(':scope > .row-top-spacer');
  if (!top) {
    top = document.createElement('div');
    top.className = 'row-exit-spacer row-top-spacer';
    top.setAttribute('aria-hidden', 'true');
    top.style.height = '0px';
    list.insertBefore(top, list.firstChild);
  }
  const topStart = parseFloat(top.style.height) || 0;
  // Reduce Motion: straight to where it's headed (it slid all the same)
  if (reducedMotion()) {
    const keepNow = scroller.scrollTop;
    top.style.height = `${topStart + distance}px`;
    spacer.remove();
    void scroller.offsetHeight;
    if (Math.abs(scroller.scrollTop - keepNow) > 0.5) scroller.scrollTop = keepNow;
    exitDone();
    dropTopSpacer(top, scroller);
    return;
  }
  // The scroll position stays put the whole way (the length never changes,
  // so it can). Safari sometimes moves it by itself when the space around
  // the rows changes — scroll anchoring, a row's length off by a line — so
  // after every change it's checked straight away, before anything is
  // drawn, and put back. A touch or scroll of yours hands it back to you.
  const keep = scroller.scrollTop;
  let released = false;
  const release = () => { released = true; };
  scroller.addEventListener('touchstart', release, { passive: true, once: true });
  scroller.addEventListener('wheel', release, { passive: true, once: true });
  const holdScroll = () => {
    if (released) return;
    void scroller.offsetHeight;
    if (Math.abs(scroller.scrollTop - keep) > 0.5) scroller.scrollTop = keep;
  };
  holdScroll();
  let t0 = null;
  const step = (now) => {
    if (!spacer.isConnected || !top.isConnected) {
      // (the next page's rows took the bottom space away mid-close: the top
      // blank went on standing, a row's height above the list for good)
      scroller.removeEventListener('touchstart', release);
      scroller.removeEventListener('wheel', release);
      exitDone();
      if (top.isConnected) dropTopSpacer(top, scroller);
      return;
    }
    if (t0 === null) t0 = now;
    const raw = Math.min(1, (now - t0) / duration);
    const moved = distance * rowEase(raw);
    // Grow the top first, then shrink the bottom: the length never dips.
    top.style.height = `${topStart + moved}px`;
    spacer.style.height = `${distance - moved}px`;
    holdScroll();
    if (raw < 1) { requestAnimationFrame(step); return; }
    spacer.remove();
    holdScroll();
    scroller.removeEventListener('touchstart', release);
    scroller.removeEventListener('wheel', release);
    exitDone();
    dropTopSpacer(top, scroller);
  };
  requestAnimationFrame(step);
}
// The top blank a bottom removal left goes as soon as the rows above have
// slid down into place: it's far above, out of sight, so it's taken away
// together with the matching scroll correction in one step and nothing on
// screen moves. Only if you're touching or scrolling the list right then,
// or another removal is still animating, does it wait for the list to
// settle first. If you've scrolled up to where it shows, it eases shut
// with the list 3 slide instead.
// Removals still animating (their slides, scroll holds and space closing):
// the top blank never goes while one is, since it moves the scroll.
let rowExitsInFlight = 0;
function markRowExit(ms) {
  rowExitsInFlight++;
  let done = false;
  const end = () => { if (done) return; done = true; rowExitsInFlight = Math.max(0, rowExitsInFlight - 1); };
  setTimeout(end, ms);
  return end;
}
let rowTouching = 0;
let rowLastScrollAt = 0;
window.addEventListener('touchstart', () => { rowTouching++; }, { passive: true, capture: true });
['touchend', 'touchcancel'].forEach(type => window.addEventListener(type, (e) => { rowTouching = e.touches ? e.touches.length : 0; rowLastScrollAt = performance.now(); }, { passive: true, capture: true }));
document.addEventListener('scroll', () => { rowLastScrollAt = performance.now(); }, { passive: true, capture: true });
function dropTopSpacer(top, scroller) {
  if (!scroller) return;
  let idle = null;
  const tryDrop = () => {
    clearTimeout(idle);
    if (!top.isConnected) return;
    if (rowTouching > 0 || rowExitsInFlight > 0 || performance.now() - rowLastScrollAt < 300) {
      idle = setTimeout(tryDrop, 120);
      return;
    }
    const h = top.offsetHeight;
    if (h < 0.5) { top.remove(); return; }
    const st = scroller.scrollTop;
    if (st >= h + 2) {
      // Out of sight above: out it goes, and the scroll moves up by the
      // same amount (set outright, so a browser that already corrected it
      // itself can't make it twice).
      top.remove();
      void scroller.offsetHeight;
      scroller.scrollTop = st - h;
      return;
    }
    // In sight: ease it shut.
    const drop = () => top.remove();
    if (typeof top.animate === 'function') {
      top.animate([{ height: `${h}px` }, { height: '0px' }], { duration: ROW_MOTION_MS, easing: 'cubic-bezier(0.4, 0, 0.2, 1)', fill: 'forwards' }).finished.then(drop, drop);
    } else drop();
  };
  tryDrop();
}

// Rows about to be added at the end: a removed row's leftover space there
// makes way for them (they fill it, so nothing on screen moves).
function dropExitSpacers(listEl) {
  listEl.querySelectorAll(':scope > .row-exit-spacer:not(.row-top-spacer)').forEach(el => el.remove());
}

// Rows that came back into a list (an undo, a search cleared): each takes
// one removed row's leftover space at the end, so the list is as long as it
// was — left there, every star-then-undo added a row of blank to scroll into.
function takeExitSpacers(listEl, count) {
  if (count <= 0) return;
  const spacers = listEl.querySelectorAll(':scope > .row-exit-spacer[data-at-end]');
  for (let i = 0; i < spacers.length && i < count; i++) spacers[i].remove();
}

function exitListRow(rowEl, onComplete, { shrinkBox, finalBoxHeight } = {}) {
  // A row already sliding out ignores any further attempt to remove it
  // again (rapid repeat clicks on the same button used to stack a second
  // exit and a second onComplete on top of the first).
  if (rowEl.classList.contains('username-exit')) {
    return;
  }

  // Stop a slide-in still running on it (a username removed again right
  // after sliding back in). Shifts it's doing because of *other* rows'
  // removals are layered animations and keep running, so it stays exactly
  // in step with its neighbours while it leaves.
  const motion = rowMotion.get(rowEl);
  if (motion && motion.slide && motion.slide.dir === 'in') {
    const now = performance.now();
    const left = motion.slide.distance * (1 - rowEase(motionProgress(motion.slide, now)));
    motion.slide = null;
    if (left > 0.5) motion.shifts.push({ offset: -left, start: null, duration: ROW_MOTION_MS });
  }

  // Exit distance: one full row pitch (its height plus the gap below it),
  // exactly how far the rows below it move up to close the gap. Works for
  // both list 3 rows (which vary in height) and the submenus' fixed rows.
  const exitDistance = rowEl.offsetHeight + (parseFloat(getComputedStyle(rowEl).marginBottom) || 0);
  // The row itself slides up by its own height (the dashboard's row slide):
  // it starts going from the first frame instead of sitting still for the
  // gap's few px; the pitch above is still the space the list closes.
  const slideDistance = rowEl.offsetHeight;
  const exitDone = markRowExit(ROW_MOTION_MS * 2 + 300); // its slide, then any space closing after it

  // The button tapped to remove it lets go of focus first: iPhone Safari
  // scrolled to keep a focused button in view as its row slid away.
  // (pressed from the keyboard, the focus goes on to the next row instead: keepFocusNearRow)
  keepFocusNearRow(rowEl);
  if (rowEl.contains(document.activeElement) && typeof document.activeElement.blur === 'function') {
    document.activeElement.blur();
  }

  const DURATION = ROW_MOTION_MS;
  const container = rowEl.parentElement;

  if (!container) {
    rowEl.classList.add('username-exit');
    slideRowOut(rowEl, slideDistance, DURATION, () => {
      rowEl.remove();
      onComplete();
    });
    onRowExitStarted(rowEl);
    return;
  }

  if (getComputedStyle(container).position === 'static') {
    container.style.position = 'relative';
  }

  // The last row in a list (nothing below it has to move up), or any row
  // of a list scrolled to its end: see below.
  const isRow = (el) => el !== rowEl && !el.classList.contains('username-exit') && !el.classList.contains('row-exit-spacer') && !el.classList.contains('rows-more');
  let below = rowEl.nextElementSibling;
  while (below && !isRow(below)) below = below.nextElementSibling;
  // Any row of a list that's scrolled to (or within a row of) its end goes
  // the same way: the rows below can't move up into its space there — the
  // list can't scroll any further — so, just like the last row, it slides
  // out where it is and then everything above it slides down to fill it.
  const endScroller = rowScrollerOf(container);
  const atListEnd = !!endScroller && endScroller.scrollTop > 0
    && endScroller.scrollTop >= endScroller.scrollHeight - endScroller.clientHeight - exitDistance - 1;
  if ((!below || atListEnd) && !shrinkBox) {
    // In two steps, so the two never overlap (done at once, the rows above
    // slid down over the one still leaving and showed bits of it): first
    // the row slides out right where it is, never leaving the layout; once
    // it's fully gone a blank of exactly its size takes its place, and the
    // rows above slide down into it (closeExitSpace) — the list's length
    // never changes.
    rowEl.classList.add('username-exit');
    slideRowOut(rowEl, slideDistance, DURATION, () => {
      const spacer = document.createElement('div');
      spacer.className = 'row-exit-spacer';
      spacer.setAttribute('aria-hidden', 'true');
      spacer.style.height = `${exitDistance}px`;
      const scroller = rowScrollerOf(container);
      const kept = scroller ? scroller.scrollTop : 0;
      if (rowEl.parentElement) rowEl.replaceWith(spacer); else rowEl.remove();
      // Same length as before, so the scroll can't have to move: if Safari
      // moved it anyway (it did, now and then), it goes straight back.
      if (scroller) { void scroller.offsetHeight; if (Math.abs(scroller.scrollTop - kept) > 0.5) scroller.scrollTop = kept; }
      onComplete();
      closeExitSpace(spacer, exitDistance, DURATION, exitDone);
    });
    onRowExitStarted(rowEl);
    stepRowMotion();
    return;
  }

  // Rows still in the list (ones already sliding out are out of flow).
  const siblings = Array.from(container.children)
    .filter(el => el !== rowEl && !el.classList.contains('username-exit') && !el.classList.contains('row-exit-spacer'));

  // BEFORE: layout positions/heights (unaffected by the transforms and
  // height animations earlier removals may still be running).
  const topsBefore = siblings.map(el => el.offsetTop);
  const containerBefore = shrinkBox ? naturalContentHeight(container) : null;
  const boxNow = shrinkBox ? shrinkBox.offsetHeight : null;

  // Every box that can scroll around the list (which one actually scrolls
  // differs between phone and desktop layouts), and the page — and where
  // each is scrolled, read BEFORE anything changes. (Reading it after the
  // row came out of flow was too late: the list was already a row shorter
  // there, and scrolled to the end it had already snapped down a row.)
  const scrollers = [];
  for (let el = container; el && el !== document.body && el !== document.documentElement; el = el.parentElement) {
    if (/(auto|scroll)/.test(getComputedStyle(el).overflowY)) scrollers.push(el);
  }
  const page = document.scrollingElement || document.documentElement;
  scrollers.push(page);
  const kept = scrollers.map(el => el.scrollTop);

  // Take the row out of flow, pinned at its layout slot — the layered
  // shifts it's still doing keep it visually where it was.
  const rowTop = rowEl.offsetTop;
  const rowLeft = rowEl.offsetLeft;
  const rowWidth = rowEl.offsetWidth;
  rowEl.style.position = 'absolute';
  rowEl.style.top = `${rowTop}px`;
  rowEl.style.left = `${rowLeft}px`;
  rowEl.style.width = `${rowWidth}px`;
  rowEl.style.margin = '0';
  rowEl.style.zIndex = '1';

  // The list keeps its length: only the row itself moves (it slides out,
  // like any other removal), and its space goes to the end of the list —
  // in the same step as the row leaves the flow, so there's never a moment
  // the list is shorter. Closing it at the bottom of a scrolled list meant
  // the whole list sliding down (or, on iPhone Safari, the scroll
  // snapping). The space is taken away later, unseen: once it's scrolled
  // out of view (dropExitSpacerWhenHidden), or when more usernames load
  // into it.
  let spacer = null;
  if (!shrinkBox) {
    spacer = document.createElement('div');
    spacer.className = 'row-exit-spacer';
    spacer.setAttribute('aria-hidden', 'true');
    spacer.style.height = `${exitDistance}px`;
    spacer.dataset.atEnd = '1'; // (the kind a row coming back takes: takeExitSpacers)
    container.appendChild(spacer);
  }

  // AFTER: every row below moved up in layout by this removal alone; add
  // exactly that as a new slide on top of whatever each is already doing.
  siblings.forEach((el, i) => addRowShift(el, topsBefore[i] - el.offsetTop, DURATION));

  if (spacer) {
    // And the scroll stays exactly where it is while the row leaves: put
    // back straight away (before anything is drawn) if Safari moved it,
    // then every frame — and if the scroll length did come up short, the
    // space grows by just that much first. Touching or scrolling the list
    // hands it back to you.
    let spacerHeight = exitDistance;
    let released = false;
    const release = () => { released = true; };
    ['touchstart', 'wheel'].forEach(type => window.addEventListener(type, release, { passive: true, once: true, capture: true }));
    const until = performance.now() + DURATION + 160;
    const hold = () => {
      if (released || !spacer.isConnected) return;
      scrollers.forEach((el, i) => {
        const max = el.scrollHeight - el.clientHeight;
        if (el !== page && max < kept[i] - 0.5) {
          spacerHeight += kept[i] - max;
          spacer.style.height = `${spacerHeight}px`;
        }
        if (Math.abs(el.scrollTop - kept[i]) > 0.5) el.scrollTop = kept[i];
      });
      if (performance.now() < until) requestAnimationFrame(hold);
    };
    hold();
    requestAnimationFrame(hold);
    setTimeout(() => {
      // (its listeners go with it: never touched, they piled up on window)
      ['touchstart', 'wheel'].forEach(type => window.removeEventListener(type, release, { capture: true }));
      dropExitSpacerWhenHidden(spacer);
    }, DURATION + 160);
  }

  if (shrinkBox) {
    // The list's own height (it hugs its rows below its 10-row cap) shrinks
    // by the same amount, layered the same way; the panel's height follows
    // it. Without this the list's clipping edge would jump up at once and
    // cut off the bottom row while it's still sliding up.
    const containerAfter = naturalContentHeight(container);
    setHeightWithShift(container, containerAfter, containerBefore - containerAfter, DURATION);
    // Last row: the panel instead holds the one-row size (pinPanelHeight),
    // easing there from wherever it is now — after rapid deletes that can
    // still be well above it, mid-shrink.
    if (finalBoxHeight != null) {
      setHeightWithShift(shrinkBox, finalBoxHeight, boxNow - finalBoxHeight, DURATION);
    }
    acquireExitLock(container);
  }

  rowEl.classList.add('username-exit');
  slideRowOut(rowEl, slideDistance, DURATION, () => {
    rowEl.remove();
    // Only the last overlapping removal to finish hands the list its
    // natural height back — by then every layered shrink has played out.
    if (shrinkBox && releaseExitLock(container)) {
      // Stop driving its height first, so the next frame doesn't write a
      // fixed height back over 'auto'.
      const containerMotion = rowMotion.get(container);
      if (containerMotion) {
        containerMotion.heightShifts = [];
        containerMotion.heightTarget = null;
      }
      container.style.height = '';
    }
    onComplete();
    // (over once its slide and its scroll hold are: it stayed "in flight"
    // for its timer's full 1.2s — twice the slide and more, for a space
    // that this kind of removal never has to close — and an undo tapped in
    // that time, its button already lit, waited up to 0.7s before it did
    // anything)
    setTimeout(exitDone, 200);
  });
  onRowExitStarted(rowEl);
  stepRowMotion(); // apply now, so anything measuring right after sees it
}

// Animates the unfollowed/starred panel's own height settling to match a
// fresh render of its content, so it visibly grows/shrinks to fit 1-10
// items (and down to the small empty-state message once the list runs
// out entirely — the panel no longer force-closes itself at 0, see
// updateUnfollowedUI/updateStarredUI) instead of snapping to its new
// size. Below 10 items .dropdown-scroll-items hugs its actual content
// (see its own max-height cap in updateUnfollowedUI/updateStarredUI); at
// 10 or more it's already pinned at the cap, so startHeight === endHeight
// there and this is a harmless no-op. Call with the panel's shown/height
// state read *before* re-rendering it.
const panelResizeTimers = new WeakMap();
function animatePanelHeightChange(listEl, startedShown, startHeight) {
  if (!startedShown || startHeight === null) return;
  // One still playing: its locked height off first — measured with it on,
  // this one eased to the last one's size, then snapped to its own.
  if (panelResizeTimers.has(listEl)) {
    clearTimeout(panelResizeTimers.get(listEl));
    panelResizeTimers.delete(listEl);
    listEl.style.transition = 'none';
    listEl.style.height = '';
  }
  const endHeight = listEl.offsetHeight;
  if (endHeight === startHeight) { listEl.style.transition = ''; return; }

  const DURATION = 450;
  listEl.style.height = `${startHeight}px`;
  void listEl.offsetHeight; // commit the locked starting height before animating away from it
  // Combined with (not replacing) the panel's own opacity/transform
  // .show-class transition from CSS — an inline `transition` overrides
  // the stylesheet's outright, and losing that mid-resize would make the
  // panel snap instantly if the user closes it before this finishes.
  listEl.style.transition = `height ${DURATION}ms cubic-bezier(0.4, 0, 0.2, 1), opacity 0.45s cubic-bezier(0.4, 0, 0.2, 1), transform 0.45s cubic-bezier(0.4, 0, 0.2, 1)`;
  listEl.style.height = `${endHeight}px`;

  // A newer resize takes over: an older one's cleanup used to fire in the
  // middle of it and snap the panel to its final size.
  clearTimeout(panelResizeTimers.get(listEl));
  panelResizeTimers.set(listEl, setTimeout(() => {
    panelResizeTimers.delete(listEl);
    listEl.style.transition = '';
    listEl.style.height = '';
  }, DURATION));
}

// Matches the unfollowed/starred panel's width to its own toggle button's
// rendered width, not the wrapper around it — the button is
// width: fit-content (hugs its label) inside a flex: 1 1 0 wrapper that's
// usually noticeably wider, so a plain CSS width: 100% on the panel (which
// resolves against the wrapper) leaves the dropdown visibly wider than the
// control that opened it. Only JS can read the button's actual box, so
// this sets it as an inline style; style.css leaves width unset for this
// case specifically so it doesn't fight the JS value.
function syncDropdownWidthToButton(listEl, toggleBtn) {
  if (!listEl || !toggleBtn) return;
  const width = toggleBtn.offsetWidth;
  if (width > 0) {
    listEl.style.width = `${width}px`;
  }
}

// The toggle buttons' own width can change across the app's responsive
// breakpoints (font-size/padding/label-abbreviation all shift with
// viewport width) without state.unfollowed/state.starred ever changing,
// so updateUnfollowedUI/updateStarredUI's own sync call never re-runs on
// its own — re-sync on resize too, so the panel doesn't end up stuck at
// whatever width its button happened to be the last time its list changed.
let dropdownWidthResizeTimer = null;
window.addEventListener('resize', () => {
  clearTimeout(dropdownWidthResizeTimer);
  dropdownWidthResizeTimer = setTimeout(() => {
    syncDropdownWidthToButton(elements.listUnfollowed, elements.togglePreviewUnfollowed);
    syncDropdownWidthToButton(elements.listStarred, elements.togglePreviewStarred);
  }, 150);
});

// Freezes the page behind a modal. overflow: hidden alone doesn't stop
// iOS Safari from scrolling the page underneath, so the body is pinned in
// place (position: fixed at the current scroll offset) and put back where
// it was afterwards. Logged out, the scrolling page is the login overlay.
let pageScrollLock = null;
function lockPageScroll() {
  if (pageScrollLock) return;
  const body = document.body;
  const overlay = body.classList.contains('auth-logged-out') ? elements.authDropdown : null;
  pageScrollLock = {
    y: window.scrollY,
    overlay,
    saved: { position: body.style.position, top: body.style.top, left: body.style.left, right: body.style.right, width: body.style.width, overflow: body.style.overflow },
    overlayOverflow: overlay ? overlay.style.overflow : null
  };
  body.style.position = 'fixed';
  body.style.top = `-${pageScrollLock.y}px`;
  body.style.left = '0';
  body.style.right = '0';
  body.style.width = '100%';
  body.style.overflow = 'hidden';
  if (overlay) overlay.style.setProperty('overflow', 'hidden', 'important');
}
function unlockPageScroll() {
  if (!pageScrollLock) return;
  // (another window still open: the page stays held for it — the first to
  // close let the page scroll behind the other)
  if (document.querySelector('#instructions-modal-overlay.show, .export-overlay.show')) return; // (the windows that hold it)
  const { y, saved, overlay, overlayOverflow } = pageScrollLock;
  pageScrollLock = null;
  Object.assign(document.body.style, saved);
  if (overlay) {
    overlay.style.removeProperty('overflow');
    if (overlayOverflow) overlay.style.overflow = overlayOverflow;
  }
  window.scrollTo(0, y);
}

// "try a demo" (import files menu): a demo account chip shown as @shihcb,
// with two test usernames in list 3 to try unfollowing, starring and so on.
// It's a different account from any real @shihcb: its internal id
// (originalUsername, which every account's saved data is keyed by) is
// DEMO_ID and it's marked `demo: true`. Nothing about it is kept — it's
// left out of the saved account list and the cloud (saveAccountsList,
// pushToCloudNow), its data is wiped on every "try a demo" and on reload,
// and importing real files for @shihcb turns it into that real account
// (ensureAccountSelected).
const DEMO_ID = '__demo__';
const DEMO_NAME = 'shihcb';
// The demo's made-up accounts, enough to fill every tab: mutuals (follow
// each other), ones who don't follow back (list 3), fans (follow you, you
// don't follow them), and some for the other lists.
const DEMO_MUTUALS = ['maya.sunsets', 'jake_runs', 'lena.draws', 'theo.films', 'nora_bakes', 'sam.climbs',
  'ivy.reads', 'leo.surfs', 'zoe.sketches', 'max_lifts', 'ruby.travels', 'finn.codes', 'ella.sings',
  'omar.cooks', 'tara.knits', 'eli.shoots', 'mia.dances', 'ben.builds'];
// List 3 (the unfollowers tab) shows just these two; the made-up accounts
// are only in the other tabs.
const DEMO_NO_FOLLOW_BACK = ['shihcb', 'cloudyandhazel'];
// Followed, not following back, and already in the submenus.
const DEMO_UNFOLLOWED = ['night.owl.photos', 'street.eats'];
const DEMO_STARRED = ['bookish.vibes', 'travel.diaries'];
const DEMO_FANS = ['hannah.k', 'josh.m', 'priya.writes', 'carlos.v', 'amelia.rose', 'dev.notes',
  'grace.l', 'noah.paints', 'lily.hikes', 'aaron.j'];
const DEMO_COMPARE_ID = '__demo_compare__'; // a made-up second account for the compare tab
const DEMO_COMPARE_NAME = 'demo_friend';
const demoUser = (name, daysAgo = null) => ({
  username: name, originalUsername: name, fullName: '',
  timestamp: daysAgo === null ? null : new Date(Date.now() - daysAgo * 86400000).toISOString(),
  profileUrl: `https://www.instagram.com/${name}/`
});

function isDemoAccount(acc) {
  return !!acc && (acc.demo === true || String(acc.originalUsername).toLowerCase() === DEMO_ID);
}

// The saved account list: everything except the demo chip.
function saveAccountsList() {
  storageSet('instagram_accounts', JSON.stringify((state.instagramAccounts || []).filter(acc => !isDemoAccount(acc))));
}

// Removes every trace of the demo's data from this device.
function clearDemoData() {
  [DEMO_ID, DEMO_COMPARE_ID].forEach(id => {
    ['following', 'followers', 'unfollowed', 'starred', 'hidden'].forEach(type => storageRemove(`${type}_users_${id}`));
    ['import_date_', 'import_at_', 'import_history_', 'import_diff_', 'import_log_', 'extra_lists_', 'list_reset_unfollowed_', 'list_reset_starred_'].forEach(prefix => storageRemove(`${prefix}${id}`));
  });
  // (the account picked before the demo comes back — removed, nothing was picked after a reload)
  const was = storageGet('demo_was_selected');
  ['last_active_instagram_account', 'selected_instagram_account'].forEach(key => {
    if (storageGet(key) === DEMO_ID) { if (was) storageSet(key, was); else storageRemove(key); }
  });
}

// The demo's made-up data (the "try a demo" chip and the guest preview
// share it), under DEMO_ID only — never under a real account's keys.
function seedDemoData() {
  // A fresh demo every time, with made-up accounts in every tab (nothing
  // from an earlier try). None of it is kept: it's gone on reload and when
  // the demo chip is deleted (clearDemoData), and never goes to the cloud.
  clearDemoData();
  const all = [...DEMO_MUTUALS, ...DEMO_NO_FOLLOW_BACK, ...DEMO_UNFOLLOWED, ...DEMO_STARRED];
  const following = all.map((name, i) => demoUser(name, 20 + ((i * 37) % 700)));
  const followers = [...DEMO_MUTUALS, ...DEMO_FANS].map(name => demoUser(name));
  const tag = (u) => ({ ...u, account: DEMO_ID });
  storageSet(`following_users_${DEMO_ID}`, JSON.stringify(following));
  storageSet(`followers_users_${DEMO_ID}`, JSON.stringify(followers));
  // Two already unfollowed and two starred (so the submenus have some).
  storageSet(`unfollowed_users_${DEMO_ID}`, JSON.stringify(DEMO_UNFOLLOWED.map(n => tag(following.find(u => u.username === n)))));
  storageSet(`starred_users_${DEMO_ID}`, JSON.stringify(DEMO_STARRED.map(n => tag(following.find(u => u.username === n)))));
  storageSet(`import_date_${DEMO_ID}`, String(Date.now() - 2 * 86400000));
  // The results tab's other lists, as if the whole export was imported.
  writeExtraLists(DEMO_ID, {
    pending: ['wanderlust.jo', 'kai.music', 'studio.nine', 'bella.vlogs'].map(n => demoUser(n, 5)),
    closeFriends: ['maya.sunsets', 'jake_runs', 'cloudyandhazel'].map(n => demoUser(n)),
    blocked: ['spam.account.123', 'fake.giveaways'].map(n => demoUser(n)),
    restricted: ['loud.commenter', 'old.classmate'].map(n => demoUser(n))
  });
  // The changes tab: what changed since a made-up import before this one.
  const week = 7 * 86400000;
  storageSet(`import_diff_${DEMO_ID}`, JSON.stringify({
    date: Date.now() - 2 * 86400000, since: Date.now() - 2 * 86400000 - week,
    lostFollowers: ['old.friend.22', 'brand.deals', 'gone.quiet'],
    newFollowers: ['priya.writes', 'carlos.v', 'lily.hikes', 'aaron.j'],
    stoppedFollowing: ['news.daily', 'meme.factory'],
    startedFollowing: ['cloudyandhazel', 'ben.builds', 'mia.dances']
  }));
  // Stats' timeline: a few made-up imports, a week apart.
  const hist = [[20, 22], [21, 24], [22, 25], [23, 26], [24, 28]];
  storageSet(`import_history_${DEMO_ID}`, JSON.stringify(hist.map(([a, b], i) => ({
    date: Date.now() - (hist.length - i) * week, following: a, followers: b, unfollowers: 2
  }))));
  // The compare tab: a made-up second account's followers (some the same).
  storageSet(`followers_users_${DEMO_COMPARE_ID}`, JSON.stringify(
    [...DEMO_MUTUALS.slice(0, 8), ...DEMO_FANS.slice(0, 3), 'tom.bikes', 'sara.paints', 'jules.cooks', 'river.dog'].map(n => demoUser(n))));
}

function startDemo() {
  // (not mid-import: the rest of it went into the demo, and was wiped with it)
  if (accountsBusy()) { sayAccountsBusy(); return; }
  normalizeInstagramAccounts();
  // (not under a name a chip already shows: two of the same chip)
  if ((state.instagramAccounts || []).some(acc => !isDemoAccount(acc) && (String(acc.username || '').toLowerCase() === DEMO_NAME.toLowerCase() || acc.originalUsername.toLowerCase() === DEMO_NAME.toLowerCase()))) {
    showSiteAlert('demo couldn’t be started', `@${DEMO_NAME.toLowerCase()} is already one of your accounts`);
    return;
  }
  if (!(state.instagramAccounts || []).some(isDemoAccount) && state.instagramAccounts.length >= MAX_ACCOUNTS) {
    showAccountLimitAlert();
    return;
  }
  normalizeInstagramAccounts();
  if (state.selectedAccountUsername && state.selectedAccountUsername.toLowerCase() !== DEMO_ID) {
    saveCurrentAccountData();
    storageSet('demo_was_selected', state.selectedAccountUsername);
  }
  seedDemoData();
  // (the earlier try's undo steps put its lists back over the fresh demo)
  if (window.igFeatures && window.igFeatures.dropUndo) window.igFeatures.dropUndo(DEMO_ID);
  if (!state.instagramAccounts.some(isDemoAccount)) {
    state.instagramAccounts.push({ username: DEMO_NAME, originalUsername: DEMO_ID, demo: true });
  }
  state.selectedAccountUsername = DEMO_ID;
  // Its chip fades in and list 3's usernames slide in, like adding an account.
  loadAccountData(DEMO_ID, true, true);
}

// A pending request starred or marked unfollowed (features.js) that's taken
// back out of those submenus returns to the pending requests list — it was
// never in list 1, so "back to list 3" would lose it.
function returnToPending(userObj) {
  if (!userObj || !userObj.fromPending) return;
  const acc = state.selectedAccountUsername;
  const lists = readExtraLists(acc);
  const pending = Array.isArray(lists.pending) ? lists.pending : [];
  if (pending.some(u => u.username === userObj.username)) return;
  // (one you follow now — the request accepted: never a pending request again)
  if ((state.following || []).some(u => u.username === userObj.username)) return;
  const { fromPending, account, ...entry } = userObj;
  lists.pending = [entry, ...pending];
  writeExtraLists(acc, lists);
  if (typeof extraListsChanged === 'function') extraListsChanged(); // it slides back in
}

function setupEventListeners() {
  // Account chips and the stat boxes from the keyboard: Enter / space taps
  // them; on a chip, "e" (or the menu key) opens its window — as a double tap.
  document.addEventListener('keydown', (e) => {
    const t = e.target;
    if (!t || !t.classList || !(t.classList.contains('account-chip') || t.classList.contains('insights-stat'))) return;
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); t.click(); }
    else if (t.classList.contains('account-chip') && (e.key === 'e' || e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey))) {
      e.preventDefault();
      t.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
    }
  });
  // A closed menu is out of reach (inert): it's only see-through and
  // untappable, and Tab still walked into its buttons — Enter on the hidden
  // "try the demo" started the demo.
  document.querySelectorAll('.dropdown-menu').forEach(menu => {
    const sync = () => { menu.inert = !menu.classList.contains('show'); };
    sync();
    new MutationObserver(sync).observe(menu, { attributes: true, attributeFilter: ['class'] });
  });
  // Instagram Account Management Event Listeners
  if (elements.btnAddAccount) {
    elements.btnAddAccount.addEventListener('click', (e) => {
      e.stopPropagation();
      const isShown = elements.addAccountDropdownMenu.classList.toggle('show');
      elements.btnAddAccount.classList.toggle('active', isShown);

      // Close other dropdowns
      elements.listUnfollowed.classList.remove('show');
      elements.togglePreviewUnfollowed.classList.remove('active');
      elements.listStarred.classList.remove('show');
      elements.togglePreviewStarred.classList.remove('active');
    });
  }

  // The import files menu drops down over the chip row (nearly full width
  // on phones): anything it starts closes the menu first, and a new chip
  // comes in once the menu has cleared — it used to play its whole
  // entrance hidden under the menu, so it seemed to just snap in.
  const closeImportMenu = () => {
    if (elements.addAccountDropdownMenu) elements.addAccountDropdownMenu.classList.remove('show');
    if (elements.btnAddAccount) elements.btnAddAccount.classList.remove('active');
  };
  const btnTryDemo = document.getElementById('btn-try-demo');
  if (btnTryDemo) {
    btnTryDemo.addEventListener('click', () => {
      closeImportMenu();
      setTimeout(startDemo, reducedMotion() ? 0 : OVERLAY_CLEAR_MS);
    });
  }

  // Upload zip: the same file picker and import as "upload files", showing
  // only .zip files (Instagram's export as it arrives).
  const btnUploadZip = document.getElementById('btn-upload-zip');
  if (btnUploadZip && elements.importFilesInput) {
    const input = elements.importFilesInput;
    const allFiles = input.getAttribute('accept');
    const restore = () => input.setAttribute('accept', allFiles);
    input.addEventListener('change', restore);
    window.addEventListener('focus', () => setTimeout(restore, 500)); // picker closed without a choice
    btnUploadZip.addEventListener('click', () => {
      closeImportMenu();
      input.setAttribute('accept', '.zip,application/zip');
      input.click();
    });
  }

  if (elements.btnUploadFiles) {
    elements.btnUploadFiles.addEventListener('click', () => {
      closeImportMenu(); // gone by the time the files come back
      if (elements.importFilesInput) {
        elements.importFilesInput.click();
      }
    });
  }

  if (elements.btnUploadFolder) {
    elements.btnUploadFolder.addEventListener('click', () => {
      closeImportMenu();
      if (elements.importFolderInput) {
        elements.importFolderInput.click();
      }
    });
  }
  if (elements.btnModalSave) {
    elements.btnModalSave.addEventListener('click', saveAccountFromModal);
  }
  if (elements.btnModalDelete) {
    elements.btnModalDelete.addEventListener('click', tapModalDelete);
  }
  if (elements.btnModalClose) {
    elements.btnModalClose.addEventListener('click', closeAccountModal);
  }
  if (elements.accountModalOverlay) {
    elements.accountModalOverlay.addEventListener('click', (e) => {
      if (e.target === elements.accountModalOverlay) closeAccountModal();
    });
  }
  if (elements.accountUsernameInput) {
    elements.accountUsernameInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') saveAccountFromModal();
      else if (e.key === 'Escape') closeAccountModal();
    });
  }

  // Instructions Modal Event Listeners
  if (elements.btnInstructionsInfo) {
    elements.btnInstructionsInfo.addEventListener('click', (e) => {
      e.stopPropagation();
      openInstructionsModal(1);
    });
  }
  if (elements.btnEmptyInstructions) {
    elements.btnEmptyInstructions.addEventListener('click', (e) => {
      e.stopPropagation();
      openInstructionsModal(1);
    });
  }
  if (elements.btnInstructionsModalClose) {
    elements.btnInstructionsModalClose.addEventListener('click', closeInstructionsModal);
  }
  if (elements.instructionsModalOverlay) {
    elements.instructionsModalOverlay.addEventListener('click', (e) => {
      if (e.target === elements.instructionsModalOverlay) closeInstructionsModal();
    });
  }
  if (elements.btnInstructionsPrev) {
    elements.btnInstructionsPrev.addEventListener('click', () => {
      if (currentInstructionStep > 1) {
        currentInstructionStep--;
        showInstructionStep();
      }
    });
  }
  if (elements.btnInstructionsNext) {
    elements.btnInstructionsNext.addEventListener('click', () => {
      // (next is dimmed on the last step; quick taps, the dimming still on
      // its way, closed the window)
      if (currentInstructionStep < 5) {
        currentInstructionStep++;
        showInstructionStep();
      }
    });
  }
  if (elements.btnInstructionsBack) {
    elements.btnInstructionsBack.addEventListener('click', () => {
      if (currentInstructionStep > 1) {
        currentInstructionStep--;
        showInstructionStep();
      }
    });
  }

  // Instructions step tabs & dots click handlers
  document.querySelectorAll('.instructions-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      const s = parseInt(tab.getAttribute('data-step'), 10);
      if (s) {
        currentInstructionStep = s;
        showInstructionStep();
      }
    });
  });
  document.querySelectorAll('.instructions-step-dots .dot').forEach((dot) => {
    dot.addEventListener('click', () => {
      const s = parseInt(dot.getAttribute('data-step'), 10);
      if (s) {
        currentInstructionStep = s;
        showInstructionStep();
      }
    });
  });

  // Instructions Modal Keyboard Shortcuts (Esc, Left/Right Arrows, Enter)
  window.addEventListener('keydown', (e) => {
    // Not while it's closing either (arrows kept flipping steps as it faded).
    if (!elements.instructionsModalOverlay || !elements.instructionsModalOverlay.classList.contains('show')) {
      return;
    }

    if (e.key === 'Escape' || e.key === 'Esc') {
      e.preventDefault();
      closeInstructionsModal();
    } else if (e.key === 'ArrowLeft' || e.key === 'Left') {
      e.preventDefault();
      if (currentInstructionStep > 1) {
        currentInstructionStep--;
        showInstructionStep();
      }
    } else if (e.key === 'ArrowRight' || e.key === 'Right') {
      e.preventDefault();
      if (currentInstructionStep < 5) {
        currentInstructionStep++;
        showInstructionStep();
      }
    } else if (e.key === 'Enter') {
      // (a focused button or link does what it says — the ✕ closes, back
      // goes back, a step's tab goes there: Enter used to go forward on all)
      if (e.target && e.target.closest && e.target.closest('button, a') && e.target.closest('#instructions-modal-overlay, .instructions-modal-card')) return;
      e.preventDefault();
      if (currentInstructionStep < 5) {
        currentInstructionStep++;
        showInstructionStep();
      } else if (!e.repeat) {
        closeInstructionsModal(); // (not Enter held down from an earlier step)
      }
    }
  });

// -------------------------------------------------------------
// Instructions / How-To-Use Modal Logic
// -------------------------------------------------------------
let currentInstructionStep = 1;
// A step picked (tab, dot, arrow, key): the step is taken at once — so keys
// pressed quickly still count every step — and the slide to it is gated:
// a quick second pick waits until the running one is ~70% done, and only
// the last one is shown.
function showInstructionStep() {
  gated('instructions', updateInstructionsStepUI);
}

function openInstructionsModal(step = 1) {
  // (the button that opened it let go of: Space pressed it again — back to step 1)
  if (document.activeElement && typeof document.activeElement.blur === 'function') document.activeElement.blur();
  if (!elements.instructionsModalOverlay) return;
  const overlay = elements.instructionsModalOverlay;
  currentInstructionStep = step;

  const indicator = elements.instructionsNavIndicator || document.getElementById('instructions-nav-indicator');
  // Everything inside is put in place before the window starts to fade in
  // (it used to be done a frame into the animation: the step, the tab
  // highlight and the tab bar's scroll all jumped while the window was
  // appearing, which read as a snap). Laid out but still invisible here.
  cancelOverlayHide(overlay);
  overlay.classList.remove('hidden');
  overlay.classList.add('opening');
  if (indicator) {
    indicator.classList.add('no-transition');
    indicator._pos = null;
  }
  instructionsInstant = true;
  updateInstructionsStepUI();
  instructionsInstant = false;
  if (indicator) indicator.classList.remove('no-transition');
  showModalOverlay(overlay);
  lockPageScroll();
  setTimeout(() => overlay.classList.remove('opening'), ROW_MOTION_MS);
}

function closeInstructionsModal() {
  if (!elements.instructionsModalOverlay) return;
  elements.instructionsModalOverlay.classList.remove('show');
  unlockPageScroll();
  // 600ms: after .modal-overlay/.account-modal-card's own 0.45s CSS
  // transition (style.css) — see closeAccountModal for why this can't be 350.
  scheduleOverlayHide(elements.instructionsModalOverlay, () => {
    elements.instructionsModalOverlay.classList.add('hidden');
  });
}
window.closeInstructionsModal = closeInstructionsModal;
// Decode the step pictures ahead of time, while nothing's happening, so the
// first open doesn't stall on them mid-animation.
(window.requestIdleCallback || ((fn) => setTimeout(fn, 1500)))(() => {
  document.querySelectorAll('#instructions-modal-overlay img').forEach(img => {
    if (typeof img.decode === 'function') img.decode().catch(() => {});
  });
});
// Shared with the insights window (features.js): same tab highlight/scroll.
window.moveInstructionsIndicator = moveInstructionsIndicator;
window.scrollInstructionsNav = scrollInstructionsNav;
window.indicatorBetween = (...a) => indicatorBetween(...a); // (the swipe in features.js: the highlight following the finger)

// Slides the highlight to `tab` like the log in / sign up switch does:
// same duration and easing, transform only (FLIP: it takes its new size at
// once, then is scaled back from its old spot and size), so the whole move
// stays on the GPU and in one piece. A switch mid-slide starts from where
// the highlight actually is.
// Scrolls the tab bar in step with the highlight: same duration and
// easing. The browser's own smooth scroll starts much faster than the
// highlight's ease-in, so the highlight was first dragged back with the
// tabs and then swung forward — the choppy part of the switch.
const instructionsEase = cubicBezierEasing(0.3, 0.15, 0.1, 1); // the highlight's (IND_EASE)
let instructionsInstant = false; // opening: jump straight there
// A tab reached with the keyboard (Tab) that's partly off its bar glides
// into view on the bar's own scroll — the browser left a half-hidden one
// under the bar's faded edge, its outline cut
document.addEventListener('focusin', (e) => {
  const t = e.target, bar = t && t.closest && t.closest('.instructions-steps-nav');
  if (!bar) return;
  requestAnimationFrame(() => {
    if (!t.matches(':focus-visible')) return;
    const q = t.getBoundingClientRect(), w = bar.getBoundingClientRect(), pad = 32;
    const d = q.left < w.left + pad ? q.left - w.left - pad : q.right > w.right - pad ? q.right - w.right + pad : 0;
    if (Math.abs(d) > 0.5) scrollInstructionsNav(bar, bar.scrollLeft + d);
  });
});
// The window resized, or a phone turned on its side and back: a bar that had
// room for every tab went back to its start, and narrowing again left the
// tab that's picked — and its highlight — scrolled out of sight. Its tab is
// brought back into view (at once: the bar itself just changed size).
(() => {
  let queued = false;
  const keep = () => {
    queued = false;
    document.querySelectorAll('.instructions-steps-nav').forEach(bar => {
      if (!bar.offsetWidth || bar.scrollWidth <= bar.clientWidth + 1) return;
      const tab = bar.querySelector('.active');
      if (!tab || !tab.offsetWidth) return;
      const q = tab.getBoundingClientRect(), w = bar.getBoundingClientRect(), pad = 32;
      const d = q.left < w.left ? q.left - w.left - pad : q.right > w.right ? q.right - w.right + pad : 0;
      if (Math.abs(d) > 0.5) bar.scrollLeft = Math.max(0, Math.min(bar.scrollWidth - bar.clientWidth, bar.scrollLeft + d));
    });
  };
  // (only when the width changed: a phone's address bar sliding away as the
  // page scrolls is a resize too, and pulled back a bar scrolled by hand)
  let width = window.innerWidth;
  window.addEventListener('resize', () => {
    if (window.innerWidth === width || queued) return;
    width = window.innerWidth;
    queued = true;
    requestAnimationFrame(() => requestAnimationFrame(keep));
  });
})();
function scrollInstructionsNav(nav, target) {
  const max = nav.scrollWidth - nav.clientWidth;
  const end = Math.max(0, Math.min(max, target));
  nav._scrollToken = {};
  // Where the tabs are drawn right now: the scroll position plus whatever
  // is left of a scroll still gliding.
  let residual = 0;
  if (nav._scrollAnims) {
    const first = nav._scrollAnims[0] && nav._scrollAnims[0].effect && nav._scrollAnims[0].effect.target;
    if (first) residual = new DOMMatrixReadOnly(getComputedStyle(first).transform).m41 || 0;
    nav._scrollAnims.forEach(an => an.cancel());
    nav._scrollAnims = null;
  }
  const visual = nav.scrollLeft - residual;
  if (instructionsInstant) { nav.scrollLeft = end; return; }
  if (Math.abs(end - visual) < 0.5) { nav.scrollLeft = end; return; }
  // The scroll jumps to where it ends, and the tabs and highlight glide
  // there from where they were drawn — by transform only, on the GPU.
  // Animating scrollLeft frame by frame ran on the main thread and was
  // choppy on phones.
  nav.scrollLeft = end;
  const delta = nav.scrollLeft - visual;
  if (typeof nav.animate !== 'function') return;
  nav._scrollAnims = [...nav.children].map(el => el.animate(
    [{ transform: `translateX(${delta}px)` }, { transform: 'translateX(0)' }],
    { duration: IND_MS, easing: IND_EASE }));
}

// The highlight (the financial dashboard's): three pieces moved by transform
// alone — never a width, so it glides and resizes on the screen's own pixels,
// smooth at any speed (a width laid out again each frame stepped and
// shimmered on a slow swipe). The two rounded ends slide; the straight middle
// between them stretches sideways only (its lines keep their weight). Their
// edges meet on whole screen pixels: no seam.
// The tab highlight's own timing (the owner's, Nov 27, 2026: "the select box
// just feels slow to move when i click a tab", of a quick 350ms one "it feels
// too quick. i want it to slide and glide"; Nov 29, 2026, of a 450ms one that
// leapt 60% of the way in its first 90ms: "the liquid glass sliding feels like
// it jumps too quick instead of smoothly and slowly gliding"): 700ms, setting
// off at once but softly — a third of the way at 140ms — and gliding the rest
// of the way in. The edge behind follows close (IND_TRAIL): a gentle stretch.
const IND_MS = 700;
const IND_EASE = 'cubic-bezier(0.3, 0.15, 0.1, 1)';
const IND_TRAIL = cubicBezierEasing(0.45, 0.05, 0.12, 1); // (the edge behind: a beat later, landing with the lead)
const IND_STEPS = 40;
const IND_CAP = 10, IND_BASE = 100;
function indicatorPill(indicator) {
  if (indicator._parts) return indicator._parts;
  indicator.classList.add('ind-split');
  indicator.innerHTML = '<span class="ind-l"></span><span class="ind-m"></span><span class="ind-r"></span>';
  const [l, m, r] = indicator.children;
  indicator._parts = { l, m, r };
  return indicator._parts;
}
const snapPx = (v) => { const r = window.devicePixelRatio || 1; return Math.round(v * r) / r; };
function indicatorFrames(x, w) {
  const left = snapPx(x), right = Math.max(left + 2 * IND_CAP, snapPx(x + w));
  return {
    l: { transform: `translateX(${left}px)` },
    m: { transform: `translateX(${left + IND_CAP}px) scaleX(${(right - left - 2 * IND_CAP) / IND_BASE})` },
    r: { transform: `translateX(${right - IND_CAP}px)` },
  };
}
function putIndicator(indicator, fr) {
  const parts = indicatorPill(indicator);
  for (const k in parts) parts[k].style.transform = fr[k].transform;
  indicator.classList.add('placed');
}
// (where it's drawn right now — mid-glide too: its ends')
function indicatorDrawn(indicator) {
  const parts = indicatorPill(indicator);
  const lx = new DOMMatrixReadOnly(getComputedStyle(parts.l).transform).m41, rx = new DOMMatrixReadOnly(getComputedStyle(parts.r).transform).m41;
  return { x: lx, w: rx + IND_CAP - lx };
}
function stopIndicator(indicator) { (indicator._anims || []).forEach(a => a.cancel()); indicator._anims = null; indicator._glide = null; }
// held part of the way from one tab to another (a swipe under way: it follows
// the finger; moveInstructionsIndicator carries on from it)
function indicatorBetween(indicator, a, b, f) {
  indicatorAt(indicator, a.offsetLeft + (b.offsetLeft - a.offsetLeft) * f, a.offsetWidth + (b.offsetWidth - a.offsetWidth) * f);
}
// (put where it's told — a drag measures its two tabs once, never each
// frame: the dashboard's, Oct 30, 2026)
function indicatorAt(indicator, x, w) {
  if (indicator._anims && indicator._anims.length) stopIndicator(indicator);
  putIndicator(indicator, indicatorFrames(x, w));
  indicator._pos = { x, w };
}
// `timing`: a swipe's landing hands over its lists' own (the finger's speed),
// so the highlight lands with them. Otherwise, taken over mid-glide, it
// carries on at the speed it already had (slideTiming, as the lists' push
// does) — started from a standstill at every tap it stopped dead and set off
// again, out of step with the lists still moving: choppy going through tabs.
function moveInstructionsIndicator(indicator, tab, timing) {
  const x = tab.offsetLeft;
  const w = tab.offsetWidth;
  // A tab with no size yet (not laid out, fonts still loading): drawing the
  // outline from it left only its left end. Whoever placed it retries.
  if (!w) return;
  const parts = indicatorPill(indicator);
  let from = indicator._pos || null;
  // Mid-slide: start from where it is right now, at the speed it's going —
  // each edge's own, read from the glide it's on (a second tap stopped it
  // dead for a frame and it set off again from a standstill)
  let v = 0, edgeV = null;
  if ((indicator._anims || []).some(a => a.playState === 'running') && from) {
    from = indicatorDrawn(indicator);
    v = (slideSpeed(parts.l) + slideSpeed(parts.r)) / 2; // (its middle's)
    edgeV = glideSpeeds(indicator._glide);
  }
  stopIndicator(indicator);
  const to = indicatorFrames(x, w);
  putIndicator(indicator, to);
  indicator._pos = { x, w };
  const moved = from && (Math.abs(from.x - x) > 0.5 || Math.abs(from.w - w) > 0.5);
  if (!moved || indicator.classList.contains('no-transition') || typeof parts.m.animate !== 'function') return;
  const fr = indicatorFrames(from.x, from.w);
  // (its own quick start — already moving fast, a tap mid-glide carries on
  // without a hitch; v is kept for a timing given by the caller)
  void v;
  if (timing) {
    indicator._anims = Object.keys(parts).map(k => parts[k].animate([fr[k], to[k]], { duration: timing.duration || IND_MS, easing: timing.easing || IND_EASE }));
    return;
  }
  // Liquid: the edge it's heading for leaves at once and the one behind
  // follows a beat later, so the glass stretches out toward its new tab and
  // draws itself in as it lands (the owner's, Nov 28, 2026: "liquid glass and
  // have it glide smoothly to its new tab"). Both ends land together, IND_MS.
  // Drawn as frames of all three pieces from the same two curves, so they
  // stay joined the whole way.
  const right = (x + w / 2) >= (from.x + from.w / 2);
  // (each edge set off at the speed it already had: the lead's and the
  // trail's own curves, their start as steep as that speed)
  const start = (base, x1, dist, speed) => {
    if (!speed || !dist || Math.sign(speed) !== Math.sign(dist)) return base.f;
    const y1 = Math.min(1, Math.max(base.y1, (speed * IND_MS / dist) * x1));
    return y1 === base.y1 ? base.f : cubicBezierEasing(x1, y1, base.x2, 1);
  };
  const LEAD = { f: instructionsEase, y1: 0.15, x2: 0.1 }, TRAIL = { f: IND_TRAIL, y1: 0.05, x2: 0.12 };
  const dl = x - from.x, dr = (x + w) - (from.x + from.w);
  const easeL = right ? start(TRAIL, 0.45, dl, edgeV && edgeV.l) : start(LEAD, 0.3, dl, edgeV && edgeV.l);
  const easeR = right ? start(LEAD, 0.3, dr, edgeV && edgeV.r) : start(TRAIL, 0.45, dr, edgeV && edgeV.r);
  const kf = glassFrames(from, { x, w }, easeL, easeR);
  indicator._glide = { a: { x: from.x, w: from.w }, b: { x, w }, t0: performance.now(), fl: easeL, fr: easeR };
  indicator._anims = Object.keys(parts).map(k => parts[k].animate(kf[k], { duration: IND_MS, easing: 'linear' }));
  // (taken over mid-glide: a frame along already — its first frame drawn where
  // the last one was, it stood still a frame before going on)
  if (edgeV) { indicator._anims.forEach(a => { a.currentTime = 16; }); indicator._glide.t0 -= 16; }
}
// How fast each edge of a glide is going right now (px per ms)
function glideSpeeds(g) {
  if (!g) return null;
  const p = (performance.now() - g.t0) / IND_MS;
  if (!(p > 0 && p < 1)) return null;
  const h = 0.01, d = (f) => (f(Math.min(1, p + h)) - f(Math.max(0, p - h))) / (Math.min(1, p + h) - Math.max(0, p - h));
  return {
    l: (g.b.x - g.a.x) * d(g.fl) / IND_MS,
    r: ((g.b.x + g.b.w) - (g.a.x + g.a.w)) * d(g.fr) / IND_MS,
  };
}
function glassFrames(a, b, easeL, easeR) {
  const right = (b.x + b.w / 2) >= (a.x + a.w / 2);
  const lead = instructionsEase, trail = IND_TRAIL;
  const out = { l: [], m: [], r: [] };
  for (let i = 0; i <= IND_STEPS; i++) {
    const p = i / IND_STEPS;
    const fl = easeL ? easeL(p) : (right ? trail(p) : lead(p)), fr = easeR ? easeR(p) : (right ? lead(p) : trail(p));
    const left = a.x + (b.x - a.x) * fl, end = (a.x + a.w) + ((b.x + b.w) - (a.x + a.w)) * fr;
    const f = indicatorFrames(left, end - left);
    out.l.push(f.l); out.m.push(f.m); out.r.push(f.r);
  }
  return out;
}

// The log-in card's tab highlight: put on its tab whenever the bar is laid
// out or resized (it glides only when a tab is picked: switchTab)
(() => {
  const bar = elements.tabLogin && elements.tabLogin.parentElement;
  const ind = bar && bar.querySelector('.auth-tab-indicator.instructions-nav-indicator');
  if (!bar || !ind) return;
  const place = () => {
    const tab = bar.querySelector('.auth-tab.active') || elements.tabLogin;
    if (!tab.offsetWidth) return;
    // (mid-glide: it heads for the tab's new place — skipped, it landed short)
    if ((ind._anims || []).some(a => a.playState === 'running')) moveInstructionsIndicator(ind, tab);
    else indicatorAt(ind, tab.offsetLeft, tab.offsetWidth);
  };
  if (typeof ResizeObserver === 'function') new ResizeObserver(place).observe(bar);
  place();
})();

function settleStepOut(pane) {
  pane.getAnimations && pane.getAnimations().forEach(an => an.cancel());
  pane.classList.remove('pane-out');
}

function updateInstructionsStepUI() {
  const tabs = document.querySelectorAll('.instructions-tab');
  const panes = document.querySelectorAll('.instructions-step-pane');
  const dots = document.querySelectorAll('.instructions-step-dots .dot');

  let activeTab = null;
  tabs.forEach((tab) => {
    const s = parseInt(tab.getAttribute('data-step'), 10);
    const isActive = (s === currentInstructionStep);
    tab.classList.toggle('active', isActive);
    if (isActive) {
      activeTab = tab;
    }
  });

  if (activeTab) {
    // Its own bar (list 3's switcher shares the class and comes first).
    const nav = activeTab.closest('.instructions-steps-nav');
    if (nav) {
      const nextTab = document.querySelector(`.instructions-tab[data-step="${currentInstructionStep + 1}"]`);
      const peekOffset = nextTab ? 38 : 12;

      const tabLeft = activeTab.offsetLeft - 12;
      const tabRight = activeTab.offsetLeft + activeTab.offsetWidth + peekOffset;
      const navScrollLeft = nav.scrollLeft;
      const navWidth = nav.clientWidth;

      if (tabLeft < navScrollLeft) {
        scrollInstructionsNav(nav, Math.max(0, tabLeft));
      } else if (tabRight > navScrollLeft + navWidth) {
        scrollInstructionsNav(nav, tabRight - navWidth);
      }
    }
  }

  const indicator = elements.instructionsNavIndicator || document.getElementById('instructions-nav-indicator');
  if (indicator && activeTab) moveInstructionsIndicator(indicator, activeTab);

  // Changing steps: every step sits in the same spot (stacked), always laid
  // out, and only the current one shows — so switching never changes the
  // layout. The step you leave slides away while the new one slides in; a
  // tap mid-slide carries on from where each step is drawn.
  const newPane = [...panes].find(p => parseInt(p.id.replace('instructions-step-', ''), 10) === currentInstructionStep);
  const shown = [...panes].filter(p => p.classList.contains('active') || p.classList.contains('pane-out'));
  const prevActive = [...panes].find(p => p.classList.contains('active'));
  const at = new Map(shown.map(p => { const cs = getComputedStyle(p); return [p, { x: new DOMMatrixReadOnly(cs.transform).m41 || 0, o: +cs.opacity, v: slideSpeed(p) }]; }));
  shown.forEach(p => p.getAnimations().forEach(an => an.cancel()));
  clearTimeout(updateInstructionsStepUI._timer);
  panes.forEach(p => { p.classList.toggle('active', p === newPane); p.classList.toggle('pane-out', p !== newPane && shown.includes(p)); });
  if (prevActive && newPane && prevActive !== newPane && !instructionsInstant && typeof newPane.animate === 'function') {
    const oldStep = parseInt(prevActive.id.replace('instructions-step-', ''), 10);
    const dir = currentInstructionStep > oldStep ? 1 : -1;
    const w = newPane.parentElement.clientWidth + PANE_GAP; // (mid-push a gap between the two — the dashboard's)
    const D = TAB_MOTION.in.duration;
    const timing = slideTiming; // every trip, an interrupted one too, takes the full 450ms (the dashboard's push) — begun at the speed it had
    let longest = 0;
    const from = at.get(newPane) || { x: dir * w, o: PUSH_DIM };
    const tIn = timing(-from.x, from.v); longest = tIn.duration;
    newPane.animate([{ transform: `translateX(${from.x}px)`, opacity: from.o }, { transform: 'translateX(0)', opacity: 1 }], tIn);
    const stepOf = (p) => parseInt(p.id.replace('instructions-step-', ''), 10);
    shown.filter(p => p !== newPane).forEach(p => {
      const f = at.get(p) || { x: 0, o: 1 };
      const to = stepOf(p) < currentInstructionStep ? -w : w; // carousel order
      const t = timing(to - f.x, f.v); longest = Math.max(longest, t.duration);
      p.animate([{ transform: `translateX(${f.x}px)`, opacity: f.o }, { transform: `translateX(${to}px)`, opacity: PUSH_DIM }], { ...t, fill: 'forwards' });
    });
    updateInstructionsStepUI._timer = setTimeout(() => panes.forEach(p => { if (p !== [...panes].find(q => q.classList.contains('active'))) settleStepOut(p); }), longest + 30);
  } else {
    panes.forEach(p => { if (p !== newPane) settleStepOut(p); });
  }

  dots.forEach((dot) => {
    const s = parseInt(dot.getAttribute('data-step'), 10);
    dot.classList.toggle('active', s === currentInstructionStep);
  });

  // The arrows: back is dimmed on the first step, next on the last (a
  // window's ✕ closes it — no "close" button, the dashboard's rule).
  if (elements.btnInstructionsBack) elements.btnInstructionsBack.disabled = currentInstructionStep <= 1;
  if (elements.btnInstructionsNext) elements.btnInstructionsNext.disabled = currentInstructionStep >= 5;
}

  // Realtime search filtering
  // (the financial dashboard's: a moment after typing stops, the rows glide
  // and pop — see popRowIn)
  const searchResults = debounce(() => {
    rowPop = true;
    try { updateResultsUI({ animate: true }); } finally { rowPop = false; }
    scrollGlide(elements.listUnfollowers, 0); // (the dashboard's: the results from the top, gliding there — never a jump)
  }, 140);
  elements.searchUnfollowers.addEventListener('input', () => {
    state.selectedIndex = -1; // Reset keyboard selection on search query change
    searchResults();
  });


  // Action buttons: Clear
  elements.clearFollowing.addEventListener('click', () => {
    const searchFollowingInput = document.getElementById('search-following');
    if (searchFollowingInput) searchFollowingInput.value = '';
    elements.inputFollowing.placeholder = 'enter usernames'; // (a search with no matches left "no matches" on the empty list)
    // The account it was cleared on: another chip picked during the fade
    // had its own list emptied instead
    const acc = state.selectedAccountUsername;
    smoothClearTextarea(elements.inputFollowing, () => {
      if (state.selectedAccountUsername !== acc) { // (its words back: the fade emptied the box)
        elements.inputFollowing.value = state.following.map(u => `@${u.originalUsername || u.username}`).join('\n');
        return;
      }
      state.following = [];
      storageSet(listStorageKey('following'), '[]');
      state.selectedIndex = -1; // Reset selection index
      updateListUI('following');
      calculateUnfollowers({ animate: true });
    });
  });

  elements.clearFollowers.addEventListener('click', () => {
    const searchFollowersInput = document.getElementById('search-followers');
    if (searchFollowersInput) searchFollowersInput.value = '';
    elements.inputFollowers.placeholder = 'enter usernames'; // (a search with no matches left "no matches" on the empty list)
    // The account it was cleared on: another chip picked during the fade
    // had its own list emptied instead
    const acc = state.selectedAccountUsername;
    smoothClearTextarea(elements.inputFollowers, () => {
      if (state.selectedAccountUsername !== acc) { // (its words back: the fade emptied the box)
        elements.inputFollowers.value = state.followers.map(u => `@${u.originalUsername || u.username}`).join('\n');
        return;
      }
      state.followers = [];
      storageSet(listStorageKey('followers'), '[]');
      state.selectedIndex = -1; // Reset selection index
      updateListUI('followers');
      calculateUnfollowers({ animate: true });
    });
  });

  // Accordion toggles for source previews


  // Handle click on username, action arrow, star or delete button
  elements.listUnfollowers.addEventListener('click', (e) => {
    const userRow = e.target.closest('.user-row');
    if (!userRow) return;

    // A row already sliding out is on its way out — ignore further clicks.
    if (userRow.classList.contains('username-exit')) return;

    const username = userRow.getAttribute('data-username');
    const rowIndex = getLiveUnfollowerRows().indexOf(userRow);
    const userObj = state.unfollowers.find(u => u.username === username);
    if (!userObj) return;

    const actionArrow = e.target.closest('.action-arrow');
    if (actionArrow) {
      // Bypasses the unfollow/move logic entirely; let the browser naturally open the profileUrl anchor link.
      return;
    }

    // From the star icon rightwards is the buttons' area: a click there that
    // doesn't land exactly on a button (the gaps between/around them, the
    // row's right padding) does nothing, instead of counting as a click on
    // the row — which opened the profile on Instagram, easy to trigger by
    // just missing the star / delete / X button.
    const onButton = e.target.closest('.action-star, .action-delete, .action-dismiss');
    const starBtn = userRow.querySelector('.action-star');
    if (!onButton && starBtn && e.clientX >= starBtn.getBoundingClientRect().left) {
      e.preventDefault(); // the profile link laid over the box doesn't open from there either
      return;
    }

    const actionStar = e.target.closest('.action-star');
    const currentAcc = (state.selectedAccountUsername || '_global_').toLowerCase();
    const taggedObj = { ...userObj, account: currentAcc };

    if (actionStar) {
      // Move user to Starred (favorite) list
      if (!state.starred.some(u => u.username === username)) {
        state.starred.unshift(taggedObj);
        saveCurrentAccountData();
      }

      const tappedOn = state.selectedAccountUsername;
      exitListRow(userRow, () => {
        if (state.selectedAccountUsername !== tappedOn) return; // (another chip since: its list 3 isn't this one's)
        state.unfollowers = state.unfollowers.filter(u => u.username !== username);
        state.selectedIndex = -1;
        setCountBadge(elements.unfollowersCount, state.unfollowers.length, 'found');
        updateStarredUI(username);

        if (getLiveUnfollowerRows().length === 0) {
          updateResultsUI();
        } else {
          reindexUnfollowerRows();
        }
      });
      return;
    }

    const actionDismiss = e.target.closest('.action-dismiss');
    if (actionDismiss) {
      dismissUsername(username);
      const tappedOn = state.selectedAccountUsername;
      exitListRow(userRow, () => {
        if (state.selectedAccountUsername !== tappedOn) return; // (another chip since: its list 3 isn't this one's)
        state.unfollowers = state.unfollowers.filter(u => u.username !== username);
        state.selectedIndex = -1;
        setCountBadge(elements.unfollowersCount, state.unfollowers.length, 'found');

        if (getLiveUnfollowerRows().length === 0) {
          updateResultsUI();
        } else {
          reindexUnfollowerRows();
        }
      });
      return;
    }

    const actionDelete = e.target.closest('.action-delete');
    if (!actionStar && !actionDismiss && !actionDelete) {
      if (state.selectedIndex === rowIndex) {
        state.selectedIndex = -1;
        highlightRow(-1, { scroll: false });
      } else {
        state.selectedIndex = rowIndex;
        highlightRow(rowIndex, { scroll: false });
      }
    }

    // Clicking anywhere on the row (username, avatar, link, or delete button) automatically moves user to Unfollowed list!
    // Open Instagram link in new tab if the user clicked the row background or action arrow (not a direct link anchor or trash/delete button)
    const clickedLink = e.target.closest('a');
    const clickedDelete = e.target.closest('.action-delete');
    unfollowAndExitRow(userRow, { openProfile: !clickedLink && !clickedDelete, profileOpened: !clickedDelete });
  });

  // Toggle preview unfollowed list dropdown
  elements.togglePreviewUnfollowed.addEventListener('click', (e) => {
    // Empty list: nothing to open — a tap only closes its panel if open.
    if (elements.togglePreviewUnfollowed.classList.contains('is-empty') &&
        !elements.listUnfollowed.classList.contains('show')) return;
    e.stopPropagation();
    const isShown = elements.listUnfollowed.classList.toggle('show');
    elements.togglePreviewUnfollowed.classList.toggle('active', isShown);
    if (isShown) forceDropdownScrollRepaint(elements.listUnfollowed);

    // Close starred dropdown if open
    elements.listStarred.classList.remove('show');
    elements.togglePreviewStarred.classList.remove('active');

    // Close import files dropdown if open
    if (elements.addAccountDropdownMenu) elements.addAccountDropdownMenu.classList.remove('show');
    if (elements.btnAddAccount) elements.btnAddAccount.classList.remove('active');
  });

  // Toggle preview starred list dropdown
  elements.togglePreviewStarred.addEventListener('click', (e) => {
    if (elements.togglePreviewStarred.classList.contains('is-empty') &&
        !elements.listStarred.classList.contains('show')) return;
    e.stopPropagation();
    const isShown = elements.listStarred.classList.toggle('show');
    elements.togglePreviewStarred.classList.toggle('active', isShown);
    if (isShown) forceDropdownScrollRepaint(elements.listStarred);

    // Close unfollowed dropdown if open
    elements.listUnfollowed.classList.remove('show');
    elements.togglePreviewUnfollowed.classList.remove('active');

    // Close import files dropdown if open
    if (elements.addAccountDropdownMenu) elements.addAccountDropdownMenu.classList.remove('show');
    if (elements.btnAddAccount) elements.btnAddAccount.classList.remove('active');
  });

  // Close dropdowns on outside clicks. Caught first (capture): a tap
  // outside an open menu only closes it — it used to go on to what was
  // under it too (a row unfollowed, its profile opened). A tap on another
  // menu's button still opens that menu; a pop-up or the bottom bar works.
  document.addEventListener('click', (e) => {
    const open = [elements.listUnfollowed, elements.listStarred, elements.addAccountDropdownMenu].some(m => m && m.classList.contains('show'));
    const passThrough = e.target.closest('#toggle-preview-unfollowed, #list-unfollowed, #toggle-preview-starred, #list-starred, #btn-add-account, #add-account-dropdown-menu, .modal-overlay, .feature-toast, .row-select-bar, #btn-undo'); // (undo closes the menu and plays out — afterSubmenusClose — not just closing it)
    if (open && !passThrough) { e.preventDefault(); e.stopPropagation(); e.menuCloseOnly = true; } // (features.js: no undo step for it)
    // (undo closes the two menus itself, then plays out: closed here, it ran at once, the open menu jumping)
    const viaUndo = !!e.target.closest('#btn-undo');
    if (!viaUndo && !e.target.closest('#toggle-preview-unfollowed') && !e.target.closest('#list-unfollowed')) {
      elements.listUnfollowed.classList.remove('show');
      elements.togglePreviewUnfollowed.classList.remove('active');
    }
    if (!viaUndo && !e.target.closest('#toggle-preview-starred') && !e.target.closest('#list-starred')) {
      elements.listStarred.classList.remove('show');
      elements.togglePreviewStarred.classList.remove('active');
    }
    if (!e.target.closest('#btn-add-account') && !e.target.closest('#add-account-dropdown-menu')) {
      if (elements.addAccountDropdownMenu) {
        elements.addAccountDropdownMenu.classList.remove('show');
      }
      if (elements.btnAddAccount) {
        elements.btnAddAccount.classList.remove('active');
      }
    }
  }, true);

  // Handle click on unstar or remove inside starred list
  elements.listStarred.addEventListener('click', (e) => {
    e.stopPropagation();

    // Trash: move the username from starred to the unfollowed list (the ✕
    // just drops it from starred, putting it back in list 3). It's in
    // neither list 3 before nor after, so only the two submenus change.
    const unfollowBtn = e.target.closest('.unfollow-starred-btn');
    if (unfollowBtn) {
      const username = unfollowBtn.getAttribute('data-username');
      const userObj = state.starred.find(u => u.username === username);
      const itemEl = unfollowBtn.closest('.parsed-item');
      if (!itemEl) return;

      const menuEl = itemEl.closest('.dropdown-menu');
      const finalBoxHeight = (menuEl && isLastVisibleRow(itemEl))
        ? pinPanelHeight(menuEl)
        : null;

      // Moved now, on the tap, not once the row has gone: another chip picked
      // during its slide had the move saved into that account's lists.
      state.starred = state.starred.filter(u => u.username !== username);
      if (userObj && !state.unfollowed.some(u => u.username === username)) {
        const currentAcc = (state.selectedAccountUsername || '_global_').toLowerCase();
        state.unfollowed.unshift({ ...userObj, account: userObj.account || currentAcc });
      }
      saveCurrentAccountData();

      exitListRow(itemEl, async () => {
        const headerBar = elements.listStarred.querySelector('.dropdown-header-bar');
        const resetStarredBtn = document.getElementById('settings-reset-starred-btn');
        if (state.starred.length === 0) {
          updateStarredUI();
        } else {
          if (headerBar) {
            swapCount(headerBar, state.starred.length, 'starred account'); // (the number counts, only its "s" slides)
          }
          if (resetStarredBtn) resetStarredBtn.removeAttribute('disabled');
        }
        updateUnfollowedUI(username);
        // (the stats' starred / unfollowed boxes, and any view listing them)
        if (window.igFeatures && window.igFeatures.refreshView) window.igFeatures.refreshView();
        await pushToCloud();
      }, { shrinkBox: menuEl, finalBoxHeight });
      return;
    }

    const unstarBtn = e.target.closest('.unstar-btn');
    const removeBtn = e.target.closest('.remove-unfollowed-btn');
    
    if (unstarBtn || removeBtn) {
      const targetBtn = unstarBtn || removeBtn;
      const username = targetBtn.getAttribute('data-username');
      const itemEl = targetBtn.closest('.parsed-item');
      if (!itemEl) return;
      returnToPending(state.starred.find(u => u.username === username));

      const menuEl = itemEl.closest('.dropdown-menu');
      const finalBoxHeight = (menuEl && isLastVisibleRow(itemEl))
        ? pinPanelHeight(menuEl)
        : null;

      // The username goes back into list 3 right away — the same moment a
      // chip switch updates it — sliding in there while its row slides out
      // of this submenu, rather than only once that slide has finished.
      state.starred = state.starred.filter(u => u.username !== username);
      const followersSet = new Set(state.followers.map(user => user.username));
      const unfollowedSet = new Set(state.unfollowed.map(user => user.username));
      const starredSet = new Set(state.starred.map(user => user.username));
      const dismissedSet = dismissedUsernames();
      state.unfollowers = state.following.filter(user => 
        !followersSet.has(user.username) && 
        !unfollowedSet.has(user.username) &&
        !starredSet.has(user.username) &&
        !dismissedSet.has(user.username)
      );
      updateResultsUI({ animate: true });
      saveCurrentAccountData();

      exitListRow(itemEl, async () => {
        const listEl = elements.listStarred;
        const headerBar = listEl.querySelector('.dropdown-header-bar');
        const resetStarredBtn = document.getElementById('settings-reset-starred-btn');

        if (state.starred.length === 0) {
          updateStarredUI();
        } else {
          if (headerBar) {
            swapCount(headerBar, state.starred.length, 'starred account'); // (the number counts, only its "s" slides)
          }
          if (resetStarredBtn) {
            resetStarredBtn.removeAttribute('disabled');
          }
        }
        await pushToCloud();
      }, { shrinkBox: menuEl, finalBoxHeight });
    }
  });

  // Handle click on elements inside unfollowed list (remove or star)
  elements.listUnfollowed.addEventListener('click', (e) => {
    e.stopPropagation();

    const starBtn = e.target.closest('.star-unfollowed-btn');
    if (starBtn) {
      const username = starBtn.getAttribute('data-username');
      const userObj = state.unfollowed.find(u => u.username === username);
      const itemEl = starBtn.closest('.parsed-item');
      if (!itemEl) return;

      const menuEl = itemEl.closest('.dropdown-menu');
      const finalBoxHeight = (menuEl && isLastVisibleRow(itemEl))
        ? pinPanelHeight(menuEl)
        : null;

      // (moved on the tap, as above)
      if (userObj) {
        state.unfollowed = state.unfollowed.filter(u => u.username !== username);
        if (!state.starred.some(u => u.username === username)) {
          state.starred.unshift(userObj);
        }
        saveCurrentAccountData();
      }

      exitListRow(itemEl, async () => {
        if (userObj) {
          const followersSet = new Set(state.followers.map(user => user.username));
          const unfollowedSet = new Set(state.unfollowed.map(user => user.username));
          const starredSet = new Set(state.starred.map(user => user.username));
          const dismissedSet = dismissedUsernames();
          state.unfollowers = state.following.filter(user => 
            !followersSet.has(user.username) && 
            !unfollowedSet.has(user.username) &&
            !starredSet.has(user.username) &&
            !dismissedSet.has(user.username)
          );
          updateResultsUI();

          saveCurrentAccountData();

          const listEl = elements.listUnfollowed;
          const headerBar = listEl.querySelector('.dropdown-header-bar');
          const resetUnfollowedBtn = document.getElementById('settings-reset-unfollowed-btn');

          if (state.unfollowed.length === 0) {
            updateUnfollowedUI();
          } else {
            if (headerBar) {
              swapCount(headerBar, state.unfollowed.length, 'unfollowed account'); // (the number counts, only its "s" slides)
            }
            if (resetUnfollowedBtn) {
              resetUnfollowedBtn.removeAttribute('disabled');
            }
          }

          updateStarredUI(username);
          await pushToCloud();
        }
      }, { shrinkBox: menuEl, finalBoxHeight });
      return;
    }

    const removeBtn = e.target.closest('.remove-unfollowed-btn');
    if (removeBtn) {
      const username = removeBtn.getAttribute('data-username');
      const itemEl = removeBtn.closest('.parsed-item');
      if (!itemEl) return;

      const menuEl = itemEl.closest('.dropdown-menu');
      const finalBoxHeight = (menuEl && isLastVisibleRow(itemEl))
        ? pinPanelHeight(menuEl)
        : null;

      // The username goes back into list 3 right away — the same moment a
      // chip switch updates it — sliding in there while its row slides out
      // of this submenu, rather than only once that slide has finished.
      returnToPending(state.unfollowed.find(u => u.username === username));
      state.unfollowed = state.unfollowed.filter(u => u.username !== username);

      const followersSet = new Set(state.followers.map(user => user.username));
      const unfollowedSet = new Set(state.unfollowed.map(user => user.username));
      const starredSet = new Set(state.starred.map(user => user.username));
      const dismissedSet = dismissedUsernames();
      state.unfollowers = state.following.filter(user => 
        !followersSet.has(user.username) && 
        !unfollowedSet.has(user.username) &&
        !starredSet.has(user.username) &&
        !dismissedSet.has(user.username)
      );
      updateResultsUI({ animate: true });

      saveCurrentAccountData();

      exitListRow(itemEl, async () => {
        const listEl = elements.listUnfollowed;
        const headerBar = listEl.querySelector('.dropdown-header-bar');
        const resetUnfollowedBtn = document.getElementById('settings-reset-unfollowed-btn');

        if (state.unfollowed.length === 0) {
          updateUnfollowedUI();
        } else {
          if (headerBar) {
            swapCount(headerBar, state.unfollowed.length, 'unfollowed account'); // (the number counts, only its "s" slides)
          }
          if (resetUnfollowedBtn) {
            resetUnfollowedBtn.removeAttribute('disabled');
          }
        }

        await pushToCloud();
      }, { shrinkBox: menuEl, finalBoxHeight });
    }
  });

  // Secret Romantic Easter Egg (shihab logo double click)
  const headerLogo = document.querySelector('.header-logo');
  const loveOverlay = document.getElementById('love-overlay');
  const loveCloseBtn = document.getElementById('love-close-btn');
  const loveHeartsContainer = document.querySelector('.love-hearts-container');
  let heartInterval = null;

  function spawnFloatHeart() {
    if (!loveHeartsContainer || !loveOverlay.classList.contains('show')) return; // (the first few, queued, came after it closed)
    const heart = document.createElement('div');
    heart.className = 'love-heart-float';
    heart.innerHTML = `
      <svg viewBox="0 0 24 24" width="${Math.random() * 16 + 10}" height="${Math.random() * 16 + 10}" fill="currentColor">
        <path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"></path>
      </svg>
    `;
    heart.style.left = `${Math.random() * 100}%`;
    heart.style.animationDuration = `${Math.random() * 2 + 3}s`;
    loveHeartsContainer.appendChild(heart);

    setTimeout(() => {
      heart.remove();
    }, 5000);
  }

  function showLoveOverlay() {
    // Already open: don't start a second spawner — its interval handle
    // would be overwritten and never cleared, so hearts kept spawning
    // forever after closing.
    if (loveOverlay.classList.contains('show')) return;
    loveOverlay.classList.add('show');
    // (Reduce Motion: no floating hearts — cut to an instant, they sat in a flickering row over the ✕)
    if (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    // Periodically spawn floating hearts
    heartInterval = setInterval(spawnFloatHeart, 300);
    // Spawn initial bunch of hearts immediately
    for (let i = 0; i < 8; i++) {
      setTimeout(spawnFloatHeart, i * 150);
    }
  }

  function hideLoveOverlay() {
    loveOverlay.classList.remove('show');
    if (heartInterval) {
      clearInterval(heartInterval);
      heartInterval = null;
    }
    setTimeout(() => {
      if (!loveOverlay.classList.contains('show')) {
        loveHeartsContainer.innerHTML = '';
      }
    }, 450);
  }

  let lastLogoTap = 0;
  let lastLogoTouch = 0;
  if (headerLogo && loveOverlay) {
    const detectDoubleTap = (e) => {
      const now = Date.now();
      // A touch fires touchstart and then a synthetic click for the same
      // tap — counted as two taps, a single tap opened the overlay on
      // phones. Ignore clicks that follow a touch.
      if (e.type === 'touchstart') {
        lastLogoTouch = now;
      } else if (now - lastLogoTouch < 800) {
        return;
      }
      const DOUBLE_PRESS_DELAY = 300; // ms
      if (now - lastLogoTap < DOUBLE_PRESS_DELAY) {
        e.preventDefault();
        showLoveOverlay();
        lastLogoTap = 0; // Reset
      } else {
        lastLogoTap = now;
      }
    };

    // (taps only: a click never comes from a drag — counting touchstart,
    // two pulls that began on the logo opened it)
    headerLogo.addEventListener('click', detectDoubleTap);
    
    loveCloseBtn.addEventListener('click', hideLoveOverlay);
    loveOverlay.addEventListener('click', (e) => {
      if (e.target === loveOverlay) {
        hideLoveOverlay();
      }
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && loveOverlay.classList.contains('show')) {
        hideLoveOverlay();
      }
    });
  }

  // Sync Folder Feature using File System Access API
  async function scanLocalDirectory(e) {
    if (elements.btnAddAccount && elements.btnAddAccount.disabled) return; // (logged out: no folder picker for an import that can't happen)
    // (done: a check after the list's title for a moment — the dashboard's
    // doneCheck — instead of a "folder imported" pop-up)
    const title = e && e.currentTarget && e.currentTarget.querySelector ? e.currentTarget.querySelector('h2') : null;
    if (typeof window.showDirectoryPicker !== 'function') {
      await showSiteAlert('folder couldn’t be opened', 'this browser can’t pick folders — upload the zip or its files, or use chrome, edge or opera on a computer');
      return;
    }

    try {
      const dirHandle = await window.showDirectoryPicker();
      // Same import as the upload buttons (account detection, JSON and
      // HTML, every followers_N file, one file at a time). This used to
      // start clearing the lists without waiting, so a file read in the
      // meantime could be wiped, and read the files in parallel, so the
      // pending-requests file could overwrite the following list.
      // (its subfolders too: an export keeps its lists in connections/… —
      // only the top level was read, so a whole export imported nothing)
      const files = [];
      const collect = async (dir) => {
        for await (const entry of dir.values()) {
          if (entry.kind === 'file') files.push(await entry.getFile());
          else if (entry.kind === 'directory') await collect(entry);
        }
      };
      await collect(dirHandle);
      const importedAny = await processImportFiles(files, true);
      if (importedAny) doneCheck(title);
    } catch (err) {
      if (err.name !== 'AbortError') {
        console.error(err);
        await showSiteAlert('folder couldn’t be read', '');
      }
    }
  }

  // Bind double-click handler to Card 1 & Card 2 headers
  const cardHeaders = document.querySelectorAll('.card-header');
  cardHeaders.forEach(header => {
    const card = header.closest('.card');
    if (card && card.id !== 'card-unfollowers') {
      header.style.cursor = 'pointer';
      header.title = 'double-click to import a folder';
      header.addEventListener('dblclick', scanLocalDirectory);
    }
  });

  // Setup inputs
  elements.inputFollowing.addEventListener('input', handleFollowingInput);
  elements.inputFollowers.addEventListener('input', handleFollowersInput);

  // Bind double-click username helper on Following and Followers textareas
  const bindDblClickInstagram = (textareaEl) => {
    textareaEl.addEventListener('dblclick', (e) => {
      const text = textareaEl.value;
      const caretPos = textareaEl.selectionStart;
      // (only a word double-clicked: below the last line, or on blank space,
      // nothing is picked — it opened the last username's profile)
      if (!text.substring(textareaEl.selectionStart, textareaEl.selectionEnd).trim()) return;
      // …and only on the word itself: the browser picks the nearest word
      // for a double-click past the end of a line or under the last one.
      // Where the picked word is drawn is measured on a copy of the box.
      {
        const cs = getComputedStyle(textareaEl);
        const copy = document.createElement('div');
        ['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth', 'boxSizing', 'textTransform', 'tabSize'].forEach(k => { copy.style[k] = cs[k]; });
        Object.assign(copy.style, { position: 'absolute', visibility: 'hidden', whiteSpace: 'pre-wrap', overflowWrap: 'break-word', width: `${textareaEl.offsetWidth}px`, borderStyle: 'solid', borderColor: 'transparent', left: '-9999px', top: '0' });
        const word = document.createElement('span');
        word.textContent = text.substring(textareaEl.selectionStart, textareaEl.selectionEnd);
        copy.append(document.createTextNode(text.substring(0, textareaEl.selectionStart)), word, document.createTextNode(text.substring(textareaEl.selectionEnd) || ' '));
        document.body.appendChild(copy);
        const cr = copy.getBoundingClientRect(), wr = word.getBoundingClientRect();
        copy.remove();
        const x = e.offsetX + textareaEl.scrollLeft, y = e.offsetY + textareaEl.scrollTop;
        const left = wr.left - cr.left, top = wr.top - cr.top;
        if (x < left - 4 || x > left + wr.width + 4 || y < top - 2 || y > top + wr.height + 2) return;
      }
      
      // Find word boundaries around the caret position
      let start = caretPos;
      while (start > 0 && !/\s/.test(text[start - 1])) {
        start--;
      }
      let end = caretPos;
      while (end < text.length && !/\s/.test(text[end])) {
        end++;
      }
      
      let clickedWord = text.substring(start, end).trim();
      if (clickedWord.startsWith('@')) {
        clickedWord = clickedWord.substring(1);
      }
      
      // Trim surrounding punctuation only — '.' and '_' are valid inside
      // Instagram usernames (stripping them everywhere opened the wrong
      // profile for e.g. @danielle.lefleur), but a username can't end
      // with '.', so a trailing sentence period is still dropped.
      clickedWord = clickedWord.replace(/^[^a-zA-Z0-9._]+/, '').replace(/[^a-zA-Z0-9_]+$/, '');
      
      if (clickedWord && /^[a-zA-Z0-9._]+$/.test(clickedWord)) {
        openInstagramProfile(clickedWord, `https://instagram.com/${clickedWord}`);
      }
    });
  };
  
  bindDblClickInstagram(elements.inputFollowing);
  bindDblClickInstagram(elements.inputFollowers);

  // Global Escape key shortcut to close sub-menus, dropdowns, popups, modals, and button focus
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' || e.key === 'Esc') {
      const closed = closeAllSubMenusAndPopups();
      if (closed) {
        e.preventDefault();
        e.stopPropagation();
      }
    }
  });

  // Settings: Reset Unfollowed and Reset Starred Lists
  const settingsResetUnfollowedBtn = document.getElementById('settings-reset-unfollowed-btn');
  if (settingsResetUnfollowedBtn) {
    settingsResetUnfollowedBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (settingsResetUnfollowedBtn.disabled || state.unfollowed.length === 0) return;
      // (not mid-import or mid-sync, and only the account it was asked for:
      // one picked meanwhile had its list emptied, two lists lost)
      if (accountsBusy()) { sayAccountsBusy(); return; }
      const currentAcc = state.selectedAccountUsername ? state.selectedAccountUsername.toLowerCase() : '';
      const confirmed = await showSiteConfirm('reset unfollowed list?', '', 'reset', 'cancel')
        && !accountsBusy() && (state.selectedAccountUsername ? state.selectedAccountUsername.toLowerCase() : '') === currentAcc;
      if (confirmed) {
        const wasDue = settingsResetUnfollowedBtn.classList.contains('reset-due'); // (before the lists empty: their redraw already eases it to "reset")
        // (ones that came from pending requests go back there, as when
        // taken out one at a time — reset, they were gone from every list)
        state.unfollowed.filter(u => u.fromPending).forEach(returnToPending);
        state.unfollowed = [];
        storageSet(listResetKey('unfollowed'), String(Date.now()));
        // (the other list, empty, counts as reset too: the first name put in
        // it after made the reminder "overdue" again)
        if (!(state.starred || []).length) storageSet(listResetKey('starred'), String(Date.now()));
        // (its undo steps go: they'd put back nothing — the button lit, its taps doing nothing)
        if (window.igFeatures && window.igFeatures.dropUndo) window.igFeatures.dropUndo(state.selectedAccountUsername, { listsOnly: true });
        if (currentAcc) {
          storageSet(`unfollowed_users_${currentAcc}`, JSON.stringify([]));
          // Clean global shared list matching this account
          const globalList = JSON.parse(storageGet('unfollowed_users') || '[]');
          const filtered = globalList.filter(u => !u.account || u.account.toLowerCase() !== currentAcc);
          storageSet('unfollowed_users', JSON.stringify(filtered));
        } else {
          // Only the no-account entries (this used to wipe every account's).
          const globalList = JSON.parse(storageGet('unfollowed_users') || '[]');
          storageSet('unfollowed_users', JSON.stringify(globalList.filter(u => u.account && u.account !== '_global_')));
        }
        saveCurrentAccountData();
        calculateUnfollowers({ animate: true }); // usernames return to list 3 — slide them in
        updateUnfollowedUI();
        // ("reset due" eases to "reset" first: a check put in meanwhile
        // wasn't in its width, which snapped wider at the end)
        updateResetReminderUI();
        setTimeout(() => doneCheck(settingsResetUnfollowedBtn), wasDue ? ROW_MOTION_MS : 0); // (a check after "reset" for a moment)
        await pushToCloud();
      }
    });
  }

  const settingsResetStarredBtn = document.getElementById('settings-reset-starred-btn');
  if (settingsResetStarredBtn) {
    settingsResetStarredBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (settingsResetStarredBtn.disabled || state.starred.length === 0) return;
      // (not mid-import or mid-sync, and only the account it was asked for:
      // one picked meanwhile had its list emptied, two lists lost)
      if (accountsBusy()) { sayAccountsBusy(); return; }
      const currentAcc = state.selectedAccountUsername ? state.selectedAccountUsername.toLowerCase() : '';
      const confirmed = await showSiteConfirm('reset starred list?', '', 'reset', 'cancel')
        && !accountsBusy() && (state.selectedAccountUsername ? state.selectedAccountUsername.toLowerCase() : '') === currentAcc;
      if (confirmed) {
        const wasDue = settingsResetStarredBtn.classList.contains('reset-due'); // (before the lists empty: their redraw already eases it to "reset")
        state.starred.filter(u => u.fromPending).forEach(returnToPending); // (back to pending requests, as when taken out one at a time)
        state.starred = [];
        storageSet(listResetKey('starred'), String(Date.now()));
        // (the other list, empty, counts as reset too: the first name put in
        // it after made the reminder "overdue" again)
        if (!(state.unfollowed || []).length) storageSet(listResetKey('unfollowed'), String(Date.now()));
        // (its undo steps go: they'd put back nothing — the button lit, its taps doing nothing)
        if (window.igFeatures && window.igFeatures.dropUndo) window.igFeatures.dropUndo(state.selectedAccountUsername, { listsOnly: true });
        if (currentAcc) {
          storageSet(`starred_users_${currentAcc}`, JSON.stringify([]));
          // Clean global shared list matching this account
          const globalList = JSON.parse(storageGet('starred_users') || '[]');
          const filtered = globalList.filter(u => !u.account || u.account.toLowerCase() !== currentAcc);
          storageSet('starred_users', JSON.stringify(filtered));
        } else {
          const globalList = JSON.parse(storageGet('starred_users') || '[]');
          storageSet('starred_users', JSON.stringify(globalList.filter(u => u.account && u.account !== '_global_')));
        }
        saveCurrentAccountData();
        calculateUnfollowers({ animate: true }); // usernames return to list 3 — slide them in
        updateStarredUI();
        // ("reset due" eases to "reset" first: a check put in meanwhile
        // wasn't in its width, which snapped wider at the end)
        updateResetReminderUI();
        setTimeout(() => doneCheck(settingsResetStarredBtn), wasDue ? ROW_MOTION_MS : 0); // (a check after "reset" for a moment)
        await pushToCloud();
      }
    });
  }

  // Realtime search filtering for List 1 (Following)
  const searchFollowingInput = document.getElementById('search-following');
  if (searchFollowingInput) {
    searchFollowingInput.addEventListener('input', () => {
      const searchTerm = searchQuery(searchFollowingInput);
      if (!searchTerm) {
        elements.inputFollowing.placeholder = 'enter usernames';
        elements.inputFollowing.value = state.following.map(u => `@${u.originalUsername || u.username}`).join('\n');
      } else {
        const filtered = state.following.filter(u => 
          u.originalUsername.toLowerCase().includes(searchTerm) ||
          (u.fullName && u.fullName.toLowerCase().includes(searchTerm))
        );
        if (filtered.length === 0) {
          elements.inputFollowing.value = '';
          elements.inputFollowing.placeholder = state.following.length > 0 ? 'no matches' : 'enter usernames';
        } else {
          elements.inputFollowing.placeholder = 'enter usernames';
          elements.inputFollowing.value = filtered.map(u => `@${u.originalUsername || u.username}`).join('\n');
        }
      }
    });
  }

  // Realtime search filtering for List 2 (Followers)
  const searchFollowersInput = document.getElementById('search-followers');
  if (searchFollowersInput) {
    searchFollowersInput.addEventListener('input', () => {
      const searchTerm = searchQuery(searchFollowersInput);
      if (!searchTerm) {
        elements.inputFollowers.placeholder = 'enter usernames';
        elements.inputFollowers.value = state.followers.map(u => `@${u.originalUsername || u.username}`).join('\n');
      } else {
        const filtered = state.followers.filter(u => 
          u.originalUsername.toLowerCase().includes(searchTerm) ||
          (u.fullName && u.fullName.toLowerCase().includes(searchTerm))
        );
        if (filtered.length === 0) {
          elements.inputFollowers.value = '';
          elements.inputFollowers.placeholder = state.followers.length > 0 ? 'no matches' : 'enter usernames';
        } else {
          elements.inputFollowers.placeholder = 'enter usernames';
          elements.inputFollowers.value = filtered.map(u => `@${u.originalUsername || u.username}`).join('\n');
        }
      }
    });
  }

  // Restore full lists on textarea focus to prevent data loss when editing
  if (elements.inputFollowing) {
    elements.inputFollowing.addEventListener('focus', () => {
      if (searchFollowingInput && searchFollowingInput.value) {
        searchFollowingInput.value = '';
        elements.inputFollowing.placeholder = 'enter usernames';
        elements.inputFollowing.value = state.following.map(u => `@${u.originalUsername || u.username}`).join('\n');
      }
    });

    elements.inputFollowing.addEventListener('blur', () => {
      if (searchFollowingInput && searchFollowingInput.value.trim() !== '') {
        return;
      }
      // What's in the box is read first (now, not after its wait), then the
      // box is written back as the usernames that were read — "@" put in
      // front of every raw line before reading wiped a pasted export, and
      // made accounts of one-word full names.
      handleFollowingInput.flush();
      const tidy = state.following.map(u => `@${u.originalUsername || u.username}`).join('\n');
      if (elements.inputFollowing.value !== tidy) elements.inputFollowing.value = tidy;
    });
  }

  if (elements.inputFollowers) {
    elements.inputFollowers.addEventListener('focus', () => {
      if (searchFollowersInput && searchFollowersInput.value) {
        searchFollowersInput.value = '';
        elements.inputFollowers.placeholder = 'enter usernames';
        elements.inputFollowers.value = state.followers.map(u => `@${u.originalUsername || u.username}`).join('\n');
      }
    });

    elements.inputFollowers.addEventListener('blur', () => {
      if (searchFollowersInput && searchFollowersInput.value.trim() !== '') {
        return;
      }
      // What's in the box is read first (now, not after its wait), then the
      // box is written back as the usernames that were read — "@" put in
      // front of every raw line before reading wiped a pasted export, and
      // made accounts of one-word full names.
      handleFollowersInput.flush();
      const tidy = state.followers.map(u => `@${u.originalUsername || u.username}`).join('\n');
      if (elements.inputFollowers.value !== tidy) elements.inputFollowers.value = tidy;
    });
  }

  // A row leaving list 3 via exitListRow is removed as a single surgical
  // DOM node (no full re-render), so every row after it keeps its old
  // data-index attribute instead of shifting down to match its new visual
  // position. The next click on one of those rows then reads that stale
  // index, and highlightRow ends up outlining the wrong row (or none at
  // all, if the stale index no longer exists). Call this right after
  // filtering a removed user out of state.unfollowers to keep data-index in
  // sync with what's actually still in the DOM.
  // Opens a list 3 username's profile (optionally) and moves it to the
  // unfollowed list, sliding its row out — shared by clicking a row and by
  // the keyboard shortcuts (1-9/0, Enter/o), which used to drop the row
  // instantly with no animation.
  // profileOpened: the profile opens (here or through the tapped link) —
  // only then does coming back open the next one (the trash button armed it
  // too, so a later tab switch opened a profile out of nowhere).
  function unfollowAndExitRow(userRow, { openProfile = true, profileOpened = openProfile, keepSelection = false, fromAutoOpen = false } = {}) {
    if (!userRow || userRow.classList.contains('username-exit')) return;
    const username = userRow.getAttribute('data-username');
    const userObj = state.unfollowers.find(u => u.username === username);
    if (!userObj) return;

    const autoOpenToggle = document.getElementById('auto-open-toggle');
    if (!fromAutoOpen && profileOpened && autoOpenToggle && autoOpenToggle.checked) {
      state.pendingAutoOpen = true;
      state.autoOpenCount = 1;
      state.autoOpenFor = state.selectedAccountUsername; // (only for this account)
    }

    if (openProfile) {
      openInstagramProfile(userObj.originalUsername || userObj.username, safeProfileUrl(userObj));
    }

    const currentAcc = (state.selectedAccountUsername || '_global_').toLowerCase();
    if (userObj.isPendingRequest) {
      state.following = state.following.filter(u => u.username !== username);
      setListBox('following', state.following); // (its search cleared with it: a search's matches showed the whole list under it)
      updateListUI('following');
    } else if (!state.unfollowed.some(u => u.username === username)) {
      state.unfollowed.unshift({ ...userObj, account: currentAcc });
    }

    saveCurrentAccountData();

    const tappedOn = state.selectedAccountUsername;
    exitListRow(userRow, () => {
      if (state.selectedAccountUsername !== tappedOn) return; // (another chip since: its list 3 isn't this one's)
      state.unfollowers = state.unfollowers.filter(u => u.username !== username);
      if (!keepSelection) state.selectedIndex = -1;
      setCountBadge(elements.unfollowersCount, state.unfollowers.length, 'found');
      updateUnfollowedUI(username);

      if (getLiveUnfollowerRows().length === 0) {
        updateResultsUI();
      } else {
        reindexUnfollowerRows();
      }
    });
  }

  // scrollIntoView is only needed when selection moves via keyboard (the
  // target row can be off-screen). A direct click already means the row is
  // visible — scrolling it "into view" there was a smooth (i.e. slow,
  // animated) scroll still in flight a moment after the click, so a fast
  // next tap could land on whatever row had scrolled underneath it in the
  // meantime instead of the one actually intended. Callers driven by a
  // click pass { scroll: false } to skip that.
  function highlightRow(index, { scroll = true } = {}) {
    const rows = getLiveUnfollowerRows();
    let selectedFound = false;
    rows.forEach((row, i) => {
      if (i === index) {
        row.classList.add('selected');
        if (scroll) {
          row.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        }
        const username = row.getAttribute('data-username');
        if (username) {
          state.selectedUsername = username;
          storageSet('selected_username', username);
          selectedFound = true;
        }
      } else {
        row.classList.remove('selected');
      }
    });

    if (!selectedFound || index === -1) {
      state.selectedUsername = null;
      storageSet('selected_username', '');
    }
  }

  // Coming back to the page opens the next username. iPhone Safari often
  // doesn't send 'focus' when you come back from the Instagram app (where
  // profiles open), only 'visibilitychange', so both count — once per
  // return (desktop browsers send both).
  let lastAutoOpenReturn = 0;
  const onReturnToPage = async () => {
    if (document.hidden) return;
    const autoOpenToggle = document.getElementById('auto-open-toggle');
    // Armed for another account (switched, or logged out and in): disarmed —
    // it opened that account's first profile with no tap
    if (state.pendingAutoOpen && (state.autoOpenFor || null) !== (state.selectedAccountUsername || null)) {
      state.pendingAutoOpen = false;
      state.autoOpenCount = 0;
    }
    // (not in select mode: it unfollowed a picked row, the picks left counting it — kept armed for after)
    const selecting = !!document.querySelector('#list-unfollowers.select-mode, .results-extra.select-mode');
    // (nor while list 3 isn't what's on screen — a view, another tab, a
    // window over it: its next row was unfollowed and its profile opened
    // unseen — kept armed for after, as above)
    // (the settings panel and an open menu too: on a phone they lie over the list)
    const away = !!document.querySelector('.modal-overlay.show, #auth-dropdown.show, .dropdown-menu.show') || !elements.listUnfollowers || !elements.listUnfollowers.getClientRects().length;
    if (autoOpenToggle && autoOpenToggle.checked && state.pendingAutoOpen && !selecting && !away) {
      if (Date.now() - lastAutoOpenReturn < 1500) return;
      lastAutoOpenReturn = Date.now();
      state.pendingAutoOpen = false; // Reset to avoid double execution

      // Check if we've already automatically opened 5 profiles
      const batch = 5;
      if (state.autoOpenCount >= batch) {
        const proceed = await showSiteConfirm(`open the next ${fmtNum(batch)} profiles?`, '', 'open', 'stop');
        if (!proceed) {
          autoOpenToggle.checked = false;
          autoOpenToggle.dispatchEvent(new Event('change')); // (saved, as the other "stop" is)
          state.pendingAutoOpen = false;
          state.autoOpenCount = 0;
          return;
        }
        state.autoOpenCount = 0; // Reset counter for the next batch
      }

      // Wait a tiny bit for the page focus layout to stabilise
      setTimeout(async () => {
        // The first row actually showing (and not already sliding out) —
        // not state.unfollowers[0], which differs whenever a search filter
        // is active and would open one profile while removing another row.
        const firstRow = getLiveUnfollowerRows()[0];
        if (!firstRow) return;
        // On a computer the browser opens a new tab only straight after a
        // tap — coming back to the page isn't one, so the profile was
        // blocked while its row still went to "unfollowed": asked, and the
        // "open" tap opens it.
        const mustAsk = !IS_PHONE && navigator.userActivation && !navigator.userActivation.isActive;
        if (mustAsk) {
          const name = firstRow.dataset.username || '';
          const yes = await showSiteConfirm('open the next profile?', name ? `@${name}` : '', 'open', 'stop');
          if (!yes) { autoOpenToggle.checked = false; autoOpenToggle.dispatchEvent(new Event('change')); return; }
          if (!firstRow.isConnected) return;
        }

        unfollowAndExitRow(firstRow, { fromAutoOpen: true });
        // Re-arm for the next return to this tab, and count towards the
        // batch-of-5 confirmation above.
        state.pendingAutoOpen = true;
        state.autoOpenCount++;
        pushToCloud();
      }, 100);
    }
  };
  window.addEventListener('focus', onReturnToPage);
  document.addEventListener('visibilitychange', onReturnToPage);

  // Enable toggling the switch via its text label click
  const autoOpenLabel = document.getElementById('auto-open-label');
  const autoOpenToggle = document.getElementById('auto-open-toggle');
  // Off: what was armed goes too (turned off and on again later, a return
  // to the page opened the next profile with no tap)
  if (autoOpenToggle) {
    autoOpenToggle.addEventListener('change', () => {
      if (!autoOpenToggle.checked) { state.pendingAutoOpen = false; state.autoOpenCount = 0; }
      // (kept, with the other settings in the cloud: it switched itself off
      // on every reload — the iPhone app often reloads after instagram)
      storageSet('auto_open', autoOpenToggle.checked ? '1' : '0');
      pushToCloud();
    });
  }
  if (autoOpenLabel && autoOpenToggle) {
    autoOpenLabel.addEventListener('click', () => {
      autoOpenToggle.checked = !autoOpenToggle.checked;
      autoOpenToggle.dispatchEvent(new Event('change'));
    });
  }
}

// -------------------------------------------------------------
// Supabase Cloud Authentication & Data Sync (Option B)
// -------------------------------------------------------------
let currentUser = null;
let holdAuthButtonRelease = null; // (lets go of the log-in button's spinner once the app is in: holdAuthButton)
// Set while the user's own "log out" is in progress — any other report of
// no session is treated as temporary (see handleAuthChange).
let userRequestedLogout = false;

// Opened offline with a kept sign-in (initAuth): its first log-in skips the
// download. Either way, a log-in that carried on with this device's copy
// (`loadedOffline`) loads the cloud's at the next sign of the session.
let openedOffline = false;
let loadedOffline = false;
async function reloadAfterOfflineStart() {
  const uid = currentUser && currentUser.id;
  if (!uid || cloudPulling || accountsBusy()) return;
  // Anything done here while it comes down (a star, an unfollow, a log-out)
  // wins: the cloud copy is dropped rather than written over it — it put
  // the old lists back, or a logged-out user's data in after the clear
  const gen = cloudChangeGen;
  const stillWanted = () => { flushListInputs(); return currentUser && currentUser.id === uid && cloudChangeGen === gen && !hasPendingCloudPush(); };
  let loaded;
  try {
    loaded = await pullFromCloud(true, stillWanted);
    if (loaded !== false) loadedOffline = false;
  } catch (err) {
    console.error('Error loading cloud data:', err);
  } finally {
    // (this user's own copy either way: changes keep going up)
    if (currentUser && currentUser.id === uid) cloudReady = true;
  }
  // (dropped for a change made here meanwhile: that change goes up; the
  // cloud's copy comes down at the next sign of the session)
  if (loaded === false) { if (currentUser && currentUser.id === uid) pushToCloud(); return; }
  if (!loadedOffline && currentUser && currentUser.id === uid) {
    try { renderAccountChips(false); } catch (e) {}
    const f = window.igFeatures;
    if (f && f.resetUndo) f.resetUndo();
    if (f && f.refreshView) f.refreshView();
    if (f && f.refreshToolbar) f.refreshToolbar();
  }
}

// The sign-in Supabase keeps on the device (persistSession), if any.
function storedAuthSession() {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key || !/^sb-.+-auth-token$/.test(key)) continue;
      const value = JSON.parse(localStorage.getItem(key) || 'null');
      const session = value && (value.currentSession || value);
      if (session && session.refresh_token && session.user && session.user.id) return session;
    }
  } catch (e) { /* unreadable: treat as none */ }
  return null;
}

// Keeps retrying the token refresh (with backoff, and whenever the phone
// comes back online or the app is reopened) until it works — Supabase then
// reports the session again — or Supabase discards the sign-in for good
// (it then reports a sign-out, with nothing left on the device).
let sessionRetryActive = false;
function keepSessionThroughOutage() {
  if (sessionRetryActive || !supabaseClient) return;
  sessionRetryActive = true;
  let delay = 3000;
  let timer = null;
  const stop = () => {
    sessionRetryActive = false;
    clearTimeout(timer);
    window.removeEventListener('online', attempt);
    document.removeEventListener('visibilitychange', onVisible);
  };
  async function attempt() {
    clearTimeout(timer);
    if (!storedAuthSession() || userRequestedLogout) return stop();
    try {
      const { data } = await supabaseClient.auth.refreshSession();
      if (data && data.session) return stop();
    } catch (err) { /* network — try again */ }
    if (!storedAuthSession()) return stop();
    timer = setTimeout(attempt, delay);
    delay = Math.min(delay * 2, 60000);
  }
  const onVisible = () => { if (document.visibilityState === 'visible') attempt(); };
  window.addEventListener('online', attempt);
  document.addEventListener('visibilitychange', onVisible);
  timer = setTimeout(attempt, 1000);
}
let isSigningUp = false;
let isInitialAuthCheck = true;

// Username shown in the logged-out preview so visitors can see the checker
// working without being able to test it with their own account.
const GUEST_PREVIEW_USERNAME = 'shihcb';

// Lock List 1 (followers) & List 2 (following) to a fixed demo username
// while logged out, so guests can only preview the checker and must log in
// to test it with their own account. List 3 (the results card) is left
// fully interactive — same markup, same exitListRow/CSS animations as the
// logged-in app, nothing here special-cases it — so starring, deleting,
// dismissing, and the unfollowed/starred submenus all behave and animate
// identically whether or not the visitor is logged in.
function applyGuestPreviewLock(isLoggedIn) {
  if (!elements.inputFollowing || !elements.inputFollowers) return;

  elements.inputFollowing.readOnly = !isLoggedIn;
  elements.inputFollowers.readOnly = !isLoggedIn;
  if (elements.clearFollowing) elements.clearFollowing.disabled = !isLoggedIn;
  if (elements.clearFollowers) elements.clearFollowers.disabled = !isLoggedIn;
  if (elements.btnAddAccount) elements.btnAddAccount.disabled = !isLoggedIn;

  if (isLoggedIn) {
    // Always drop the guest demo on login — not only when this device has
    // saved accounts to replace it with. A brand-new user has none, so the
    // demo @account (its chip, selected, and @username in list 2 / list 3)
    // used to carry over into their real session and get saved to their
    // cloud data. Their real accounts/lists load right after from the cloud.
    let accounts = [];
    try {
      // (Old saves stored plain strings — normalize them.) The guest demo's
      // chip only ever lives in memory, never in saved accounts, so a saved
      // @shihcb is a real one (e.g. from "try a demo") and stays.
      accounts = JSON.parse(storageGet('instagram_accounts') || '[]')
        .map(acc => typeof acc === 'string' ? { username: acc, originalUsername: acc } : acc)
        .filter(acc => acc && acc.originalUsername);
    } catch (e) {}
    state.instagramAccounts = accounts;
    const demoSelected = state.selectedAccountUsername
      && [GUEST_PREVIEW_USERNAME.toLowerCase(), DEMO_ID].includes(state.selectedAccountUsername.toLowerCase());
    if (demoSelected) {
      state.selectedAccountUsername = null;
      clearDemoData();
      state.following = [];
      state.followers = [];
      state.unfollowed = []; // (the demo's, not this person's)
      state.starred = [];
      elements.inputFollowing.value = '';
      elements.inputFollowers.value = '';
      updateListUI('following');
      updateListUI('followers');
      calculateUnfollowers();
    }
    renderAccountChips(false);
    return;
  }

  // The guest preview is the demo: the same made-up accounts in every tab
  // (list 3 just @shihcb and @cloudyandhazel), kept under the demo's own
  // id, so nothing of it can end up in a real @shihcb's data.
  seedDemoData();
  state.instagramAccounts = [{ username: DEMO_NAME, originalUsername: DEMO_ID, demo: true }];
  state.selectedAccountUsername = DEMO_ID;
  loadAccountData(DEMO_ID);

  // Hide the clear button entirely while logged out (updateListUI shows it
  // whenever the textarea has content, which the demo username always does)
  const actionsFollowing = document.getElementById('actions-following');
  const actionsFollowers = document.getElementById('actions-followers');
  if (actionsFollowing) actionsFollowing.classList.remove('show');
  if (actionsFollowers) actionsFollowers.classList.remove('show');
}

// The app coming in right after logging in, built from animations it
// already uses so it feels like the same app: the header title/badge fade
// in (style.css, .login-entering), the grid rises into place
// with the logout's motion in reverse (minus its blur, which is costly on
// phones for a layer this big), the account chips
// get the fade a newly added chip gets, and list 3's usernames slide in
// with list 3's own slide (the one switching accounts uses).
function playAppEntrance() {
  const ease = 'cubic-bezier(0.4, 0, 0.2, 1)';
  const grid = elements.appGrid;
  document.body.classList.add('login-entering');
  setTimeout(() => document.body.classList.remove('login-entering'), ROW_MOTION_MS);
  if (grid && typeof grid.animate === 'function') {
    grid.animate([
      { opacity: 0, transform: 'translateY(16px) scale(0.97)' }, // (the financial dashboard's app entrance)
      { opacity: 1, transform: 'none' }
    ], { duration: 450, easing: ease });
  }
  if (elements.accountChipsList) {
    elements.accountChipsList.querySelectorAll('.account-chip').forEach(chip => {
      chip.classList.remove('fade-in');
      void chip.offsetWidth; // restart the animation if it already ran
      chip.classList.add('fade-in');
    });
  }
  if (elements.listUnfollowers && !elements.listUnfollowers.classList.contains('hidden')) {
    animateResultsReentry(elements.listUnfollowers, new Map(), new Map(), { enter: true });
  }
}

// Logging out: playAppEntrance in reverse, over the same time the login
// page takes to fade out when logging in.
const APP_EXIT_MS = 450;
let appExitAnimations = [];
function playAppExit() {
  const grid = elements.appGrid;
  const easing = 'cubic-bezier(0.4, 0, 0.2, 1)';
  document.body.classList.add('logout-leaving');
  if (grid && typeof grid.animate === 'function') {
    appExitAnimations.push(grid.animate([
      { opacity: 1, transform: 'none' },
      { opacity: 0, transform: 'translateY(16px) scale(0.97)' }
    ], { duration: APP_EXIT_MS, easing, fill: 'forwards' }));
  }
  // The profile menu (where "log out" was tapped) fades out quickly ahead
  // of the app instead of closing at its own slower pace on top of it — it's
  // see-through, and the two half-faded layers' text showed through each
  // other.
  const menu = elements.authDropdown;
  if (menu && menu.classList.contains('show') && typeof menu.animate === 'function') {
    appExitAnimations.push(menu.animate([{ opacity: 1 }, { opacity: 0 }],
      { duration: 450, easing, fill: 'forwards' }));
  } else if (menu) {
    menu.classList.remove('show');
  }
}
// Drops the exit's end state (hidden grid, hidden header) — once the
// login page is up, or if signing out failed. `headerDelay`: keep the
// app's header title/profile button hidden until the login page has faded
// back in over them, so the two headers never show on top of each other.
function cancelAppExit(headerDelay = 0) {
  clearTimeout(cancelAppExit.timer);
  const showHeader = () => document.body.classList.remove('logout-leaving');
  if (headerDelay > 0) cancelAppExit.timer = setTimeout(showHeader, headerDelay);
  else showHeader();
  appExitAnimations.forEach(animation => animation.cancel());
  appExitAnimations = [];
}

// Physically relocate the live app grid so it isn't trapped inside
// #landing-page-container (which is display:none once logged in).
// switchPage (optional) flips the page between logged in and out.
function relocateAppGridForAuthState(isLoggedIn, switchPage) {
  const appGrid = document.querySelector('.app-grid');
  const appContainer = document.querySelector('.app-container');
  const landingHome = document.getElementById('app-grid-landing-home');
  if (!appGrid) { if (switchPage) switchPage(); return; }

  // Hiding the page it's on and moving it reset the scroll of everything in
  // it: list 3's view bar opened on a saved tab far to the right (stats)
  // came back scrolled to the start, the tab out of sight. Note each scroll
  // before the page switches, and put it back after the move.
  const scrolled = [...appGrid.querySelectorAll('*')]
    .filter(el => el.scrollLeft || el.scrollTop)
    .map(el => [el, el.scrollLeft, el.scrollTop]);
  const restoreScroll = () => scrolled.forEach(([el, left, top]) => { el.scrollLeft = left; el.scrollTop = top; });
  if (switchPage) switchPage();

  if (isLoggedIn) {
    if (appContainer && appGrid.parentElement !== appContainer) {
      appContainer.appendChild(appGrid);
    }
  } else {
    if (landingHome && appGrid.parentElement !== landingHome) {
      landingHome.appendChild(appGrid);
    }
  }
  restoreScroll();
  fitGuestPreviewGrid();
}

// The guest preview is the logged-in app's own grid, so to look identical
// it has to be laid out at the logged-in app's own size — the landing
// section is narrower (and, on desktop, has no viewport-height app shell
// for the cards' height:100% to fill), which used to squeeze the preview
// into abbreviated button labels, truncated usernames and a shorter card.
// Size it exactly as .app-container would (content width; on desktop, the
// height left after the header), then scale the whole grid down to fit.
// transform: scale() rather than CSS zoom: a transform never touches
// layout, so #card-unfollowers' @container label queries, flex sizing and
// text measurement all see the real app-sized card in every browser
// (Safari evaluates container queries against the zoomed size, which
// brought back "unflwd" and the shrink-wrapped buttons). A transform
// doesn't shrink the grid's layout box, so the landing wrapper is given
// the scaled height explicitly instead.
function fitGuestPreviewGrid() {
  const appGrid = document.querySelector('.app-grid');
  const appContainer = document.querySelector('.app-container');
  const landingHome = document.getElementById('app-grid-landing-home');
  if (!appGrid || !appContainer || !landingHome) return;

  if (appGrid.parentElement !== landingHome) {
    appGrid.style.width = '';
    appGrid.style.height = '';
    appGrid.style.transform = '';
    appGrid.style.transformOrigin = '';
    landingHome.style.height = '';
    return;
  }

  const cs = getComputedStyle(appContainer);
  const width = appContainer.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  const available = landingHome.clientWidth;
  if (!(width > 0) || !(available > 0)) return;

  // Desktop (min-width:1025px) stretches the grid to fill the fixed-height
  // app shell below the header; narrower layouts size each card on its own.
  let height = null;
  if (window.matchMedia('(min-width: 1025px)').matches) {
    const gap = parseFloat(cs.rowGap) || 0;
    const siblingsHeight = Array.from(appContainer.children)
      .filter(el => el !== appGrid && getComputedStyle(el).display !== 'none')
      .reduce((sum, el) => sum + el.offsetHeight + gap, 0);
    height = appContainer.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom) - siblingsHeight;
  }

  const scale = Math.min(1, available / width);
  appGrid.style.width = `${width}px`;
  appGrid.style.height = height > 0 ? `${height}px` : '';
  appGrid.style.transformOrigin = 'top left';
  appGrid.style.transform = scale < 1 ? `scale(${scale})` : '';
  landingHome.style.height = `${appGrid.offsetHeight * scale}px`;
}

window.addEventListener('resize', () => requestAnimationFrame(fitGuestPreviewGrid));

// Refit whenever the landing section or the app shell changes size — this
// also covers the landing page first becoming visible (0 width → real
// width), fonts loading, and the grid's own height changing, none of
// which fire a window resize.
if (typeof ResizeObserver !== 'undefined') {
  const guestPreviewObserver = new ResizeObserver(() => requestAnimationFrame(fitGuestPreviewGrid));
  ['app-grid-landing-home'].forEach(id => {
    const el = document.getElementById(id);
    if (el) guestPreviewObserver.observe(el);
  });
  document.querySelectorAll('.app-container, .app-grid').forEach(el => guestPreviewObserver.observe(el));
}

function initAuth() {
  // Show the locked guest preview immediately, before the async session
  // check resolves, so visitors never see blank/editable lists flash by.
  applyGuestPreviewLock(false);

  if (!supabaseClient) {
    if (window.bootDone) window.bootDone();
    // Show configuration warning if URL/Anon key are empty
    if (elements.authConfigWarning) elements.authConfigWarning.classList.remove('hidden');
    document.body.classList.add('auth-logged-out');
    if (elements.authDropdown) elements.authDropdown.classList.add('show');
    relocateAppGridForAuthState(false);
    return;
  }

  // Subscribe to auth state updates
  // Handled outside Supabase's callback, one event at a time: the callback
  // can run while Supabase holds its auth lock, and cloud calls made from
  // inside it (downloading the user's data) wait for that same lock —
  // Supabase's docs warn this can deadlock, stalling token refreshes.
  let authQueue = Promise.resolve();
  let authHeard = false;
  supabaseClient.auth.onAuthStateChange((event, session) => {
    authHeard = true;
    setTimeout(() => {
      authQueue = authQueue.then(() => handleAuthChange(event, session));
      // Opened from a password reset email: logged in, then asked for the
      // new password (the link only ever logged in — the password was never
      // changed, and still unknown)
      let askAgain = false;
      try { askAgain = event === 'INITIAL_SESSION' && !!session && sessionStorage.getItem('ig_new_password') === session.user.id; } catch (e) {}
      if ((event === 'PASSWORD_RECOVERY' && OPENED_FOR_RESET) || askAgain) authQueue = authQueue.then(askNewPassword);
    }, 0);
  });
  // Opened offline with a sign-in kept on this device: in at once, from
  // this device's copy — Supabase only reports it once its token refresh
  // has given up (about 25s of a blank app). Its own report, when it comes,
  // is the same person's: taken as a token refresh.
  if (navigator.onLine === false) {
    const stored = storedAuthSession();
    if (stored) { openedOffline = true; authQueue = authQueue.then(() => handleAuthChange('INITIAL_SESSION', stored)); }
  } else {
    // (online but Supabase silent — its token refresh stalled, a Mac just woken: in from this device's copy after 6s, as
    // offline, never a blank page till it gives up)
    setTimeout(() => {
      if (authHeard) return;
      const stored = storedAuthSession();
      if (stored) { openedOffline = true; authQueue = authQueue.then(() => handleAuthChange('INITIAL_SESSION', stored)); }
      // (no sign-in kept here: the log-in card, never a blank page — Supabase's own word, when it comes, still counts)
      else authQueue = authQueue.then(() => handleAuthChange('INITIAL_SESSION', null));
    }, 6000);
  }
  async function askNewPassword() {
    // (kept till it's saved or cancelled: a refresh, the link already used,
    // never asked again — logged in with a password no one knows)
    try { if (currentUser) sessionStorage.setItem('ig_new_password', currentUser.id); } catch (e) {} // (whose: a later log-in, anyone's, was asked for one)
    const done = () => { try { sessionStorage.removeItem('ig_new_password'); } catch (e) {} };
    let note = '';
    for (;;) {
      const answer = await showSiteConfirm('new password', note, 'save', 'cancel', { value: '', placeholder: 'new password', type: 'password', stay: true });
      if (!currentUser) return;
      if (answer == null || answer === '') { done(); return; }
      if (answer.length < 6) { note = 'password couldn’t be saved — it needs at least 6 characters'; continue; }
      let error = null;
      try { ({ error } = await supabaseClient.auth.updateUser({ password: answer })); } catch (err) { error = {}; }
      if (!error) { done(); if (window.igFeatures && window.igFeatures.showToast) window.igFeatures.showToast('password changed'); return; }
      note = authMessage(error, 'password couldn’t be saved').toLowerCase();
    }
  }
  // A reset link that's expired or already used: Supabase sends it back with
  // the reason in the address — said on the log-in card, and taken out of
  // the address (it stayed there, and nothing was said).
  {
    const params = new URLSearchParams((location.hash || '').replace(/^#/, ''));
    if (params.get('error') || params.get('error_code')) {
      const reason = params.get('error_code') === 'otp_expired' ? 'link couldn’t be used — it has expired' : 'link couldn’t be used'; // (a sign-up's confirm link comes back the same way)
      try { history.replaceState(null, '', location.pathname + location.search); } catch (e) {}
      setTimeout(() => { try { if (!currentUser) showAuthError(reason); } catch (e) {} }, 600); // (logged in: said on a hidden card, it showed at the next log-out)
    }
  }

  async function handleAuthChange(event, session) {
    const firstCheck = isInitialAuthCheck;
    try {
      const isSameUser = session && currentUser && session.user.id === currentUser.id;
      // (who's in changed — logged out or in from another tab, a sign-in
      // that ran out: a window left open stayed up over the new page with
      // the last person's lists in it, the export window's counts, the
      // account editor's name. Closed by their own ✕: a question is answered "cancel")
      if ((session ? session.user.id : null) !== (currentUser ? currentUser.id : null) && !isInitialAuthCheck) {
        document.querySelectorAll('.modal-overlay.show .modal-close-btn, .love-overlay.show #love-close-btn').forEach(x => { try { x.click(); } catch (e) {} });
        // (and the menus: the import files menu stayed open over the logged-out
        // page, compare's picker with the last person's account names in it)
        [[elements.addAccountDropdownMenu, elements.btnAddAccount], [elements.listUnfollowed, elements.togglePreviewUnfollowed], [elements.listStarred, elements.togglePreviewStarred]].forEach(([menu, btn]) => {
          if (menu && menu.classList.contains('show')) { menu.classList.remove('show'); if (btn) btn.classList.remove('active'); }
        });
        document.querySelectorAll('.compare-pick .dropdown-menu.show').forEach(menu => {
          menu.classList.remove('show'); menu.inert = true;
          const btn = menu.parentElement && menu.parentElement.querySelector('.compare-pick-btn');
          if (btn) btn.classList.remove('active');
        });
      }
      // (another person in with no log-out first — another tab, a reset
      // link: the last one's account, lists and undo steps went on, and
      // undo wrote their account into this one's cloud)
      if (session && currentUser && !isSameUser) {
        Object.assign(state, { following: [], followers: [], unfollowers: [], unfollowed: [], starred: [], instagramAccounts: [], selectedAccountUsername: null, selectedIndex: -1, pendingAutoOpen: false, autoOpenCount: 0 });
        const f = window.igFeatures;
        if (f && f.resetUndo) f.resetUndo();
        if (f && f.resetDrive) f.resetDrive();
        if (f && f.hideToast) f.hideToast();
        if (elements.searchUnfollowers) elements.searchUnfollowers.value = ''; // (the last person's search too)
      }
      // (someone in: the card's old warnings go — they stayed by the spinning
      // log-in button, and on the card at the next log-out)
      if (session && !isSameUser) { try { clearAuthAlerts(); } catch (e) {} }
      // (only when who's in changes: supabase reports the same person again
      // every time the app comes back to the front, and every hour — the
      // box being typed in lost its cursor, the phone's keyboard dropped)
      if (!isSameUser && document.activeElement && typeof document.activeElement.blur === 'function') {
        document.activeElement.blur();
      }

      if (session) {
        currentUser = session.user;
        elements.userBadge.classList.remove('hidden');
        elements.authUserEmail.textContent = currentUser.email;

        const importAccountWarning = document.getElementById('import-account-warning');
        if (importAccountWarning) importAccountWarning.classList.add('hidden-warning');
        
        const showProfileView = () => {
          elements.authProfileView.classList.remove('hidden');
          elements.authFormView.classList.add('hidden');
        };

        if (isInitialAuthCheck) {
          showProfileView();
        }

        // Avoid list and layout flickering on focus/token refresh by skipping re-renders for the same user
        if (isSameUser && !isInitialAuthCheck) {
          // A token refresh after a failed start (see keepSessionThroughOutage):
          // finish loading the cloud data / upload what was saved meanwhile.
          if (!cloudReady && pendingCloudRetry) pendingCloudRetry();
          // Started on this device's copy (offline, or the download failed):
          // the cloud's is loaded now — this device's unsent changes going
          // up first. Only uploading kept this device's old copy, and its
          // next change went up over what another device had saved.
          else if (cloudReady && loadedOffline) await reloadAfterOfflineStart();
          else if (cloudReady && storageGet(CLOUD_DIRTY_KEY) === currentUser.id) pushToCloud();
          return;
        }

        // No uploads until this user's cloud data is loaded (see cloudReady).
        cloudReady = false;
        clearTimeout(cloudPushTimer);
        cloudPushTimer = null;
        cloudPushWaiters.splice(0).forEach(resolve => resolve());

        // Another user's data left on this device (e.g. their upload failed
        // at logout, so it was kept): never show or upload it as this user's.
        // Only data this device already held for this same user (a reload
        // while logged in, or kept after an offline logout) may be uploaded
        // before the download.
        const owner = storageGet(LOCAL_DATA_OWNER_KEY);
        const localIsThisUsers = owner === currentUser.id;
        if (owner && owner !== currentUser.id) clearLocalAccountData();
        storageSet(LOCAL_DATA_OWNER_KEY, currentUser.id);

        // Unlock List 1 & 2 from the guest demo now that a real account is
        // active (after the clear above: it loads this device's accounts,
        // and another user's were shown and saved as this one's)
        applyGuestPreviewLock(true);

        // Fetch cloud data and merge/sync. pullFromCloud loads the selected
        // account's lists itself. (A shared 'following_users' copy used to
        // be loaded over them here — another account's list.) If the cloud
        // can't be reached (offline), carry on with this device's copy —
        // this used to abort the login, leaving the landing page up.
        try {
          // (offline: straight to this device's copy — waiting out the
          // download's retries left the app blank for seconds)
          if (openedOffline) { openedOffline = false; throw new Error('offline'); }
          // (never waited on for ever: a download stalled — a Mac just woken, its connection not back yet — left the app a
          // blank page under its header; past 12s this device's copy is shown and the cloud tried again later)
          // (and the download given up on drops what it brings when it does come — an import made meanwhile was put back
          // to the old cloud copy, and the cloud with it; nor does it hold imports up while it hangs)
          let gaveUp = false;
          await Promise.race([pullFromCloud(localIsThisUsers, () => !gaveUp), new Promise((_, no) => setTimeout(() => { gaveUp = true; cloudPulling = false; isSyncingFromCloud = false; no(new Error('cloud download timed out')); }, 12000))]);
          cloudReady = true;
          loadedOffline = false;
        } catch (err) {
          console.error('Error loading cloud data:', err);
          // The account last chosen on this device ('' = none on purpose).
          const lastRaw = storageGet('last_active_instagram_account');
          const acc = (lastRaw !== null ? lastRaw : storageGet('selected_instagram_account')) || null;
          const exists = acc && state.instagramAccounts.some(a => a.originalUsername.toLowerCase() === acc.toLowerCase());
          try { loadAccountData(exists ? acc : null); } catch (loadErr) { console.error('Error loading account data:', loadErr); }
          if (localIsThisUsers) {
            // This device's copy is this user's latest: keep saving it
            // (and try its unsent changes again soon) — the cloud's loaded
            // once it can be (the same-user path above)
            cloudReady = true;
            loadedOffline = true;
            retryCloudPushLater();
          } else {
            // Nothing of this user's here — uploading now would replace
            // their saved data with an empty copy. Load it once back online.
            retryCloudLoadWhenOnline();
          }
        }

        // Always render chips instantly under the login screen before it fades out.
        // Nothing here may stop the app from being revealed below: a failure
        // used to leave the page blank (logged-in header, nothing under it).
        try { renderAccountChips(false); } catch (chipErr) { console.error('Error rendering account chips:', chipErr); }

        // Smoothly fade out login page if there are accounts, otherwise hide instantly
        const finalizeLogin = () => {
          if (!isInitialAuthCheck) {
            // 1. The whole login page fades out while the card sinks away
            //    (.login-leaving, style.css). This used to blur only the
            //    card, then cut straight to the app at 750ms.
            document.body.classList.add('login-leaving');
            if (elements.authFormView) {
              elements.authFormView.classList.add('smooth-exit');
            }
            // 2. Once it's gone, switch to the app and bring it in.
            setTimeout(() => {
              relocateAppGridForAuthState(true, () => {
                document.documentElement.classList.add('is-logged-in');
                document.body.classList.remove('auth-logged-out');
                document.body.classList.remove('login-leaving');
              });
              if (elements.authDropdown) {
                elements.authDropdown.classList.remove('show');
              }
              if (elements.authFormView) {
                elements.authFormView.classList.remove('smooth-exit');
              }
              showProfileView();
              playAppEntrance();
              if (holdAuthButtonRelease) holdAuthButtonRelease(); // (the log-in button's spinner, kept till now)
            }, reducedMotion() ? 0 : 450); // (reduce motion: the log-in page is gone at once — the page stood empty for the 450ms its fade would have taken)
          } else {
            relocateAppGridForAuthState(true, () => {
              document.documentElement.classList.add('is-logged-in');
              document.body.classList.remove('auth-logged-out');
            });
            if (elements.authDropdown) {
              elements.authDropdown.classList.remove('show');
            }
            showProfileView();
          }
        };

        // (List 3 used to get its own opacity fade-in here, but that ran
        // while the list was still hidden inside the login page, so it was
        // never seen — playAppEntrance brings its rows in instead.)
        finalizeLogin();
      } else {
        // No session reported, but the user didn't log out and their saved
        // sign-in is still on the device: Supabase couldn't refresh it just
        // now (offline, or the phone just woke up), and says so this way at
        // startup. That used to log the user out — and clear their data on
        // the device. Stay logged in with it and keep retrying; only a
        // sign-in Supabase itself has discarded (really expired or revoked)
        // ends the session.
        const stored = userRequestedLogout ? null : storedAuthSession();
        if (stored) {
          keepSessionThroughOutage();
          if (!currentUser) await handleAuthChange(event, stored);
          return;
        }
        // (a log-out that came from somewhere else — another tab, a sign-in
        // that ran out: the app was still on screen and the logged-out page
        // just faded in over it. It leaves first, as it does when "log out"
        // is pressed here.)
        if (!isInitialAuthCheck && document.documentElement.classList.contains('is-logged-in') && !document.body.classList.contains('logout-leaving')) {
          playAppExit();
          await new Promise(done => setTimeout(done, reducedMotion() ? 0 : APP_EXIT_MS));
        }
        // (a window raised while the app was leaving — an answer that came
        // in just then — goes too: it stood over the logged-out page)
        if (!isInitialAuthCheck) document.querySelectorAll('.modal-overlay.show .modal-close-btn').forEach(x => { try { x.click(); } catch (e) {} });
        userRequestedLogout = false;
        currentUser = null;
        cloudReady = false;
        relocateAppGridForAuthState(false, () => {
          document.documentElement.classList.remove('is-logged-in');
          document.body.classList.add('auth-logged-out');
        });
        elements.authDropdown.classList.add('show');
        elements.userBadge.classList.add('hidden');

        const importAccountWarning = document.getElementById('import-account-warning');
        if (importAccountWarning) importAccountWarning.classList.remove('hidden-warning');
        
        // Update UI panels in modal
        elements.authProfileView.classList.add('hidden');
        elements.authFormView.classList.remove('hidden');

        const clearData = () => {
          // Clear all loaded information, Instagram accounts, and input textareas
          state.pendingAutoOpen = false; // (nothing armed carries over)
          state.autoOpenCount = 0;
          state.following = [];
          state.followers = [];
          state.unfollowers = [];
          state.unfollowed = [];
          state.starred = [];
          state.instagramAccounts = [];
          state.selectedAccountUsername = null;
          state.selectedIndex = -1;
          
          // Unless the last upload never made it (offline at logout): then
          // keep it for that user's next login here, which uploads it first
          // (see pullFromCloud). Anyone else logging in clears it first.
          if (!storageGet(CLOUD_DIRTY_KEY)) clearLocalAccountData();
          if (window.igFeatures && window.igFeatures.applyPrefs) window.igFeatures.applyPrefs(); // (the last person's sort and tabs don't carry over)
          { const t = document.getElementById('auto-open-toggle'); if (t) t.checked = storageGet('auto_open') === '1'; } // (the last person's auto-open was left switched on)
          // Their google sign-in, held in memory, goes either way — and their
          // undo steps (undone after the next log-in, they put this person's
          // lists into that one's)
          if (window.igFeatures && window.igFeatures.resetDrive) window.igFeatures.resetDrive();
          if (window.igFeatures && window.igFeatures.resetUndo) window.igFeatures.resetUndo();
          if (window.igFeatures && window.igFeatures.hideToast) window.igFeatures.hideToast(); // (its "sync" or "retry" acted for the next person in)
          // (the card comes back clean, on its log-in tab: the last warnings and the sign-up tab stayed)
          try { clearAuthAlerts({ instant: true }); switchTab(false); } catch (e) {}
          try { sessionStorage.removeItem('ig_new_password'); } catch (e) {} // (logged out: no new password still to ask for)

          elements.inputFollowing.value = '';
          elements.inputFollowers.value = '';
          elements.searchUnfollowers.value = '';
          
          updateListUI('following');
          updateListUI('followers');
          calculateUnfollowers();
          renderAccountChips(false);
        };

        if (!isInitialAuthCheck) {
          // The app has already faded out (playAppExit). Swap in the guest
          // demo right away — the preview used to show the user's own
          // chips and usernames on the login page for a moment, then
          // swap — and fade the login page in (the reverse of the login's
          // fade-out); its card rises in with its usual entrance.
          clearData();
          applyGuestPreviewLock(false);
          cancelAppExit(500);
          if (elements.authPassword) elements.authPassword.value = '';
          // The login's fade-out played backwards: same length, same even
          // ease. (This used the login page's own opacity transition, whose
          // very fast ease-out is ~80% done in the first tenth of a second —
          // it read as the page snapping back in.) Animated on the page's
          // content: the overlay itself has a forced opacity that would
          // override an animation.
          const landing = document.getElementById('landing-page-container');
          if (landing && typeof landing.animate === 'function') {
            landing.animate([{ opacity: 0 }, { opacity: 1 }],
              { duration: 450, easing: 'cubic-bezier(0.4, 0, 0.2, 1)' });
          }
        } else {
          clearData();
          applyGuestPreviewLock(false);
        }
      }
    } catch (err) {
      console.error('Error in onAuthStateChange handler:', err);
    } finally {
      isInitialAuthCheck = false;
      // The page has its first look (signed in: the cloud data loaded):
      // the opening spinner can go (index.html).
      if (firstCheck && window.bootDone) window.bootDone();
    }
  }

  // Wire up auth layout UI tab triggers with a smooth cross-fade transition
  // The tab a click asked for most recently — isSigningUp itself only
  // flips once the form has slid out, so comparing against it let a quick second click
  // (sign up, then straight back to log in) get ignored and leave the
  // wrong tab showing.
  let requestedSigningUp = null;

  // The auth card's natural height with the given tab's content in it
  // (forgot-password link only on log in, alerts cleared as the switch
  // does), measured by applying that state for a moment and undoing it.
  function measureAuthCardHeightFor(signup) {
    const card = elements.authFormView;
    const forgot = elements.btnForgotPassword;
    const alerts = [elements.authErrorMsg, elements.authSuccessMsg].filter(Boolean);
    const saved = {
      forgotHidden: forgot ? forgot.classList.contains('hidden') : null,
      text: elements.authSubmitBtn.textContent,
      alertsHidden: alerts.map(el => el.classList.contains('hidden')),
      height: card.style.height,
    };
    if (forgot) forgot.classList.toggle('hidden', signup);
    elements.authSubmitBtn.textContent = signup ? 'sign up' : 'log in';
    alerts.forEach(el => el.classList.add('hidden'));
    card.style.height = 'auto';
    const height = card.offsetHeight;
    if (forgot) forgot.classList.toggle('hidden', saved.forgotHidden);
    elements.authSubmitBtn.textContent = saved.text;
    alerts.forEach((el, i) => el.classList.toggle('hidden', saved.alertsHidden[i]));
    card.style.height = saved.height;
    return height;
  }

  // Slides the auth card from one height to another, then hands it back to
  // its natural (auto) height. A newer resize takes over from an older one.
  function resizeAuthCard(fromHeight, toHeight, transition = 'height 0.45s cubic-bezier(0.4, 0, 0.2, 1)') {
    const card = elements.authFormView;
    const token = (card._resizeToken = {});
    const unlock = () => {
      if (card._resizeToken !== token) return; // a newer switch owns it now
      card.style.height = '';
      card.style.overflow = '';
      card.style.transition = '';
    };
    // Same height: nothing to animate, and no transitionend would ever fire
    // — which once left the card pinned with overflow hidden, clipping
    // anything that appeared later (e.g. an error message).
    if (Math.abs(toHeight - fromHeight) < 0.5) {
      unlock();
      return;
    }
    card.style.transition = 'none';
    card.style.height = fromHeight + 'px';
    card.style.overflow = 'hidden';
    void card.offsetHeight; // commit the start height before animating from it
    card.style.transition = transition;
    card.style.height = toHeight + 'px';
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      card.removeEventListener('transitionend', onCardResized);
      unlock();
    };
    function onCardResized(e) {
      if (e.target === card && e.propertyName === 'height') finish();
    }
    card.addEventListener('transitionend', onCardResized);
    setTimeout(finish, ROW_MOTION_MS + 150); // in case the transition gets interrupted
  }

  function switchTab(signup) {
    if (isSigningUp === signup) return;
    // (not while it's logging in or signing up: the button's words were set
    // over its spinner, and the answer showed on the other tab)
    if (authBusy) return;
    requestedSigningUp = null;

    // Switching is list 3's tab push, with the list 3 slide's timing
    // (TAB_MOTION, 450ms): the form you leave slides fully out one side
    // while the other slides in from the other side, at the same time, in
    // the direction the tab highlight moves — and the card eases to the
    // new form's height over the same 450ms. (It used to fade the form out,
    // swap it partway through, slide it back in over 600ms on another
    // curve, and resize on its own schedule.)
    const card = elements.authFormView;
    const form = elements.authForm;
    const fromHeight = card ? card.offsetHeight : null; // mid-resize if a switch is still playing
    const endHeight = card ? measureAuthCardHeightFor(signup) : null;
    if (card) {
      // Only the card resizes: its container keeps the taller tab's height,
      // so the page below doesn't slide up and down with it.
      const holder = card.parentElement;
      if (holder) holder.style.minHeight = `${Math.max(endHeight, measureAuthCardHeightFor(!signup))}px`;
    }

    // The tab highlight glides across (.auth-tab-indicator, 0.45s).
    elements.tabLogin.classList.toggle('active', !signup);
    elements.tabSignup.classList.toggle('active', signup);
    const tabsBar = elements.tabLogin.parentElement;
    if (tabsBar) tabsBar.classList.toggle('signup-active', signup);
    const authInd = tabsBar && tabsBar.querySelector('.auth-tab-indicator');
    if (authInd) moveInstructionsIndicator(authInd, signup ? elements.tabSignup : elements.tabLogin);

    // What's on screen now leaves as a copy, so the real form can come in
    // at the same time (its fields keep what's typed in them).
    const dir = signup ? 1 : -1; // sign up is the right-hand tab
    const width = (card && card.clientWidth) || form.offsetWidth || 320;
    let ghost = null;
    let turnFrom = null;
    if (card && typeof form.animate === 'function') {
      // (tapped back within the push: the form coming back is the one whose
      // copy is still on its way out — it turns round from where that copy
      // is drawn. The copy was dropped where it was and the form set off
      // again from the far side: it vanished mid-slide and came in afresh)
      const old = card.querySelector(':scope > .auth-form-ghost');
      if (old && old.getClientRects().length) {
        const cs = getComputedStyle(old);
        turnFrom = { x: new DOMMatrixReadOnly(cs.transform).m41 || 0, o: +cs.opacity };
      }
      card.querySelectorAll(':scope > .auth-form-ghost').forEach(el => el.remove());
      const at = new DOMMatrixReadOnly(getComputedStyle(form).transform).m41 || 0;
      const atO = +getComputedStyle(form).opacity; // (still dimmed if it was on its way in)
      form.getAnimations().forEach(an => an.cancel());
      if (getComputedStyle(card).position === 'static') card.style.position = 'relative';
      ghost = form.cloneNode(true);
      ghost.classList.add('auth-form-ghost');
      ghost.removeAttribute('id');
      ghost.querySelectorAll('[id]').forEach(el => el.removeAttribute('id'));
      ghost.querySelectorAll('input').forEach((el, i) => { el.value = form.querySelectorAll('input')[i].value; });
      ghost.setAttribute('aria-hidden', 'true');
      ghost.inert = true;
      Object.assign(ghost.style, { position: 'absolute', top: `${form.offsetTop}px`, left: `${form.offsetLeft}px`, width: `${form.offsetWidth}px`, margin: '0', pointerEvents: 'none' });
      card.appendChild(ghost);
      ghost.animate([{ transform: `translateX(${at}px)`, opacity: atO }, { transform: `translateX(${-dir * width}px)`, opacity: PUSH_DIM }],
        { ...TAB_MOTION.in, fill: 'forwards' }).finished.then(() => ghost.remove(), () => ghost.remove());
      setTimeout(() => ghost.remove(), TAB_MOTION.in.duration + 300);
    }

    isSigningUp = signup;
    // (the button's words ride the tab push: the old form's copy carries
    // "log in" out while the form slides in with "sign up" — a swapText
    // copy here would stay pinned in the middle while both forms slide)
    if (signup) {
      elements.authSubmitBtn.textContent = 'sign up';
      if (elements.btnForgotPassword) elements.btnForgotPassword.classList.add('hidden');
    } else {
      elements.authSubmitBtn.textContent = 'log in';
      if (elements.btnForgotPassword) elements.btnForgotPassword.classList.remove('hidden');
    }
    clearAuthAlerts({ instant: true });
    if (typeof form.animate === 'function') {
      const from = turnFrom || { x: dir * width, o: PUSH_DIM };
      form.animate([{ transform: `translateX(${from.x}px)`, opacity: from.o }, { transform: 'translateX(0)', opacity: 1 }], TAB_MOTION.in);
    }

    // The card: clipped while the two slide across it, easing to the new
    // height alongside them.
    if (card) {
      const token = (card._slideToken = {});
      resizeAuthCard(fromHeight, endHeight, `height ${TAB_MOTION.in.duration}ms cubic-bezier(0.4, 0, 0.2, 1)`);
      card.style.overflow = 'hidden';
      setTimeout(() => {
        if (card._slideToken === token && !card.style.height) card.style.overflow = '';
      }, TAB_MOTION.in.duration + 40);
    }
  }

  // Heights change with the width, so re-measure on the next switch.
  window.addEventListener('resize', () => {
    const holder = elements.authFormView && elements.authFormView.parentElement;
    if (holder) holder.style.minHeight = '';
  });

  // (gated: a quick second tap waits until the running switch is ~70% done;
  // only the last tap counts)
  elements.tabLogin.addEventListener('click', (e) => {
    e.preventDefault();
    gated('auth-tabs', () => switchTab(false));
  });
  elements.tabSignup.addEventListener('click', (e) => {
    e.preventDefault();
    gated('auth-tabs', () => switchTab(true));
  });

  const landingCtaBtn = document.getElementById('landing-cta-btn');
  if (landingCtaBtn) {
    landingCtaBtn.addEventListener('click', (e) => {
      e.preventDefault();
      const authFormCard = document.getElementById('auth-form-card');
      if (authFormCard) {
        glideIntoView(authFormCard, 'center');
      }
      if (elements.authEmail) {
        elements.authEmail.focus({ preventScroll: true });
      }
    });
  }

  // Toggle drop down menu on button click
  elements.authBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!currentUser) return; // Disable drop down toggle if logged out (always full-screen)
    if (document.activeElement && typeof document.activeElement.blur === 'function') {
      document.activeElement.blur();
    }
    // Opening: drawn once (still invisible) before it fades in, like the
    // pop-ups, so a first open can't eat the start of the animation.
    const dd = elements.authDropdown;
    if (dd.classList.contains('show') || dd._opening) {
      dd._opening = null;
      dd.classList.remove('show');
    } else {
      updateResetReminderUI();
      const token = (dd._opening = {});
      dd.style.visibility = 'visible';
      void dd.offsetWidth;
      requestAnimationFrame(() => requestAnimationFrame(() => {
        dd.style.visibility = '';
        if (dd._opening === token) { dd._opening = null; dd.classList.add('show'); }
      }));
    }
  });

  // Close drop down on clicking outside — caught first, so the tap only
  // closes it (it went on to the row under it too); a pop-up opened from
  // settings (a reset's confirm) still gets its tap
  document.addEventListener('click', (e) => {
    if (currentUser && elements.authDropdown.classList.contains('show')) {
      // (a tap in a pop-up opened from settings — "disconnect google drive?",
      // a reset's confirm — or on the bar at the bottom is that pop-up's or
      // bar's own: its cancel closed settings with it)
      if (e.target.closest('.modal-overlay')) return;
      // (a saved import's download — the app's own click on a link it made:
      // taken as a tap outside, it was cancelled, the check showing all the same)
      if (!e.isTrusted && e.target.matches && e.target.matches('a[download]')) return;
      if (!e.target.closest('#auth-dropdown') && !e.target.closest('#auth-btn')) {
        elements.authDropdown.classList.remove('show');
        clearAuthAlerts();
        // (the bar at the bottom's button still does its thing — "view" opens
        // the changes, settings out of the way; any other tap only closes)
        if (!e.target.closest('.feature-toast')) { e.preventDefault(); e.stopPropagation(); }
      }
    }
  }, true);

  let authBusy = false;
  let forgotBusy = false;
  // Handle Form Submission (Sign In or Sign Up)
  elements.authForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    // A banner already showing stays put: the result decides — the same
    // message leaves it as it is, another one changes its text, success
    // swaps it for the success banner. (Clearing it first made every tap
    // slide it out and straight back in.)
    
    const email = elements.authEmail.value.trim();
    const password = elements.authPassword.value;

    // The button keeps its words (no greying out, no "signing up..."): a
    // spinner swoops in after them while it's checked (workButton), whatever
    // the answer: a wrong password or an email that's taken just brings up
    // the warning. A second tap while one is still being checked waits for
    // that one.
    if (authBusy) return;
    authBusy = true;
    workButton(elements.authSubmitBtn, true);
    let loggedIn = false;

    if (isSigningUp) {
      // Supabase Sign Up
      let error = null, data = null;
      // (a thrown error — offline — is never shown as it is: just what failed)
      try { ({ data, error } = await supabaseClient.auth.signUp({ email, password })); } catch (err) { console.error(err); error = {}; }
      
      if (error) {
        showAuthError(authMessage(error, 'account couldn’t be created'));
      } else if (data && data.session) {
        // Signed in at once (no email to confirm): the same way into the
        // app as logging in — the button keeps its spinner till the card goes.
        holdAuthButton();
        return;
      } else if (data && data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
        // (an email that already has an account: supabase answers as if it
        // worked, with no one behind it — "check your email" for one never sent)
        showAuthError('account couldn’t be created — that email already has an account');
      } else if (data && data.user) {
        showAuthSuccess('account created — check your email to confirm it');
      } else {
        // (an answer with no one in it: nothing was made)
        showAuthError('account couldn’t be created');
      }
    } else {
      // Supabase Log In
      let error = null;
      try { ({ error } = await supabaseClient.auth.signInWithPassword({ email, password })); } catch (err) { console.error(err); error = {}; }
      
      if (error) {
        showAuthError(authMessage(error, 'you couldn’t be logged in'));
      } else {
        loggedIn = true;
        if (document.activeElement && typeof document.activeElement.blur === 'function') {
          document.activeElement.blur();
        }
        // (only once the app is in: on a slow connection the cloud data is
        // still loading, and taking the log-in page away left a blank page)
        // (and only if it's still the log-in page: once that has been taken
        // away, the same panel showing again is the settings the user just
        // opened — tapped within a second of logging in, it shut by itself)
        let takenAway = false;
        const watch = typeof MutationObserver === 'function' ? new MutationObserver(() => { if (!elements.authDropdown.classList.contains('show')) takenAway = true; }) : null;
        if (watch) watch.observe(elements.authDropdown, { attributes: true, attributeFilter: ['class'] });
        setTimeout(() => {
          if (watch) watch.disconnect();
          if (!document.documentElement.classList.contains('is-logged-in')) return;
          if (!takenAway) elements.authDropdown.classList.remove('show');
          clearAuthAlerts();
        }, 1200);
      }
    }
    if (loggedIn) { holdAuthButton(); return; }

    authBusy = false;
    workButton(elements.authSubmitBtn, false);
  });

  // Logged in (the financial dashboard's way): the button keeps its words and
  // its spinner while this user's lists come down, until the log-in card has
  // gone and the app comes in (finalizeLogin lets go of it). It stopped as
  // soon as the password was accepted, the card still up and waiting.
  function holdAuthButton() {
    const release = () => {
      holdAuthButtonRelease = null;
      clearTimeout(holdAuthButton._timer);
      if (!authBusy) return;
      authBusy = false;
      workButton(elements.authSubmitBtn, false);
    };
    holdAuthButtonRelease = () => { holdAuthButtonRelease = null; release(); };
    holdAuthButton._timer = setTimeout(release, 20000); // (never stuck)
  }
  // Handle "forgot password?" click
  if (elements.btnForgotPassword) {
    elements.btnForgotPassword.addEventListener('click', async () => {
      // (No clearing first: see the form's submit.)

      // No highlight or dimming on the link itself: it lets go of focus
      // (iPhone kept it looking pressed), and isn't disabled while the
      // email goes out — a second tap meanwhile just waits for that one.
      // (pressed from the keyboard it keeps the focus — it was left on
      // nothing — and with no email given the focus goes to that field)
      const viaKeys = elements.btnForgotPassword.matches(':focus-visible');
      if (!viaKeys) elements.btnForgotPassword.blur();
      const email = elements.authEmail.value.trim();
      if (!email) {
        showAuthError('enter your email first');
        if (viaKeys) { try { elements.authEmail.focus({ preventScroll: true }); } catch (e) {} }
        return;
      }
      if (forgotBusy) return;
      forgotBusy = true;
      // (its own "enter your email first" goes once there is one: on a slow
      // line it stayed up, wrong, for as long as the email took to go out)
      if (elements.authErrorMsg && elements.authErrorMsg.textContent.trim() === 'enter your email first') setAuthAlert(elements.authErrorMsg, null);
      let error = null;
      try { ({ error } = await supabaseClient.auth.resetPasswordForEmail(email)); } catch (err) { console.error(err); error = {}; }
      forgotBusy = false;

      if (error) {
        showAuthError(authMessage(error, 'password reset email couldn’t be sent'));
      } else {
        showAuthSuccess('password reset link sent — check your email');
      }
    });
  }

  // Handle Log Out with smooth slow fade-out of the main app grid
  elements.btnLogout.addEventListener('click', async (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (document.activeElement && typeof document.activeElement.blur === 'function') {
      document.activeElement.blur();
    }
    
    // The login transition in reverse (see playAppEntrance): the app sinks
    // and fades out, and the header title/profile button fade with it;
    // then the login page fades in (the SIGNED_OUT branch of
    // onAuthStateChange). This used to blur the app away while the header
    // stayed, then cut to the login page.
    // Imports' files still going up are waited for first (logged out
    // mid-upload, the cloud kept saying they weren't saved) — with the app
    // still on screen, the button at work (its words, a spinner after them),
    // not the page faded out and blank while they went.
    const btn = elements.btnLogout;
    if (btn._leaving) return;
    // (not mid-import: the rest of it went on after the log-out, and into
    // the next person's lists and cloud. A google drive sync between its
    // imports is stopped by the log-out itself — waited for, a sign-in
    // window left open held the log-out up for good)
    if (importsRunning > 0) { sayAccountsBusy(); return; }
    // (a sync between its imports stops now: left till the log-out was done,
    // its next import started meanwhile and went on after it)
    if (window.igFeatures && window.igFeatures.resetDrive) window.igFeatures.resetDrive();
    btn._leaving = true;
    if (window.igFeatures && window.igFeatures.savesPending && window.igFeatures.savesPending()) {
      workButton(btn, true);
      try { await window.igFeatures.savesSettled(); } catch (err) {}
      workButton(btn, false);
    }
    // Changes an earlier save couldn't get to the cloud (it's down, or
    // there's no connection) are tried once more, and asked about before
    // they're lost with the log-out — nothing is kept on this device, and
    // only closing the tab asked.
    const unsent = () => !!currentUser && !hasPendingCloudPush() && storageGet(CLOUD_DIRTY_KEY) === currentUser.id;
    let unsaved = false; // ("log out" answered to the question below)
    if (unsent()) {
      workButton(btn, true);
      try { await flushCloudPush(); } catch (err) {}
      workButton(btn, false);
      if (unsent()) {
        if (!(await showSiteConfirm('log out without saving?', 'your latest changes couldn’t be saved to the cloud', 'log out', 'cancel'))) {
          btn._leaving = false;
          return;
        }
        unsaved = true;
      }
    }
    // (kept till the sign-out is done: the button, faded out but still
    // under the finger, took a second tap — two sign-outs, the landing
    // page fading in twice)
    playAppExit();
    // Upload any batched changes while still signed in — alongside the
    // animation rather than after it.
    // (asked about just now and let go: one more try, but not waited on
    // past the exit — with no connection the page stood faded out, blank,
    // for seven seconds more while it failed again)
    const sending = flushCloudPush().catch(err => console.error('Error syncing before sign out:', err));
    const upload = unsaved ? Promise.race([sending, new Promise(resolve => setTimeout(resolve, 1500))]) : sending;

    setTimeout(async () => {
      try {
      await upload;
      if (supabaseClient) {
        try {
          userRequestedLogout = true;
          // Only this device: the default ('global') also signed the user
          // out everywhere else they were logged in.
          // (an expired sign-in with no connection: it says so instead of
          // throwing — the page stayed faded out, blank, until a reload)
          const { error } = (await supabaseClient.auth.signOut({ scope: 'local' })) || {};
          if (error) throw error;
        } catch (err) {
          console.error('Error signing out:', err);
          userRequestedLogout = false;
          cancelAppExit(); // still signed in: bring the app back
          if (elements.authDropdown) elements.authDropdown.classList.remove('show');
        }
      }
      } finally { btn._leaving = false; }
    }, reducedMotion() ? 0 : APP_EXIT_MS); // (reduce motion: the app is gone at once — the page stood empty for the 450ms it would have taken to leave)
  });

  // Handle Import Files Selection
  if (elements.importFilesInput) {
    elements.importFilesInput.addEventListener('change', async (e) => {
      const files = Array.from(e.target.files);
      const isFolder = files.some(f => f.webkitRelativePath && f.webkitRelativePath.includes('/'));
      const importedAny = await processImportFiles(files, isFolder);

      if (importedAny) {
        // Close dropdown after successful import
        if (elements.addAccountDropdownMenu) {
          elements.addAccountDropdownMenu.classList.remove('show');
        }
        if (elements.btnAddAccount) {
          elements.btnAddAccount.classList.remove('active');
        }
        elements.authDropdown.classList.remove('show');
        clearAuthAlerts();
      }

      // Reset input value
      elements.importFilesInput.value = '';
    });
  }

  // Handle Import Folder Selection
  if (elements.importFolderInput) {
    elements.importFolderInput.addEventListener('change', async (e) => {
      const files = Array.from(e.target.files);
      const importedAny = await processImportFiles(files, true);

      if (importedAny) {
        // Close dropdown after successful import
        if (elements.addAccountDropdownMenu) {
          elements.addAccountDropdownMenu.classList.remove('show');
        }
        if (elements.btnAddAccount) {
          elements.btnAddAccount.classList.remove('active');
        }
        elements.authDropdown.classList.remove('show');
        clearAuthAlerts();
      }

      // Reset input value
      elements.importFolderInput.value = '';
    });
  }

  // Helper to recursively traverse entries and extract files
  // (inside a dropped folder — a whole export — only the files an import
  // reads are opened: every photo and message was read first, a big export
  // sitting there for minutes with nothing to show)
  async function getFilesFromEntry(entry, inside = false) {
    const files = [];
    if (entry.isFile) {
      const name = String(entry.name || '').toLowerCase();
      if (inside && !(ZIP_WANTED(name) || /\.zip$/.test(name))) return files;
      // (an unreadable file is skipped: with no error callback the import hung)
      const file = await new Promise((resolve) => entry.file(resolve, () => resolve(null)));
      if (file) files.push(file);
    } else if (entry.isDirectory) {
      const dirReader = entry.createReader();
      // (read until it gives nothing more: it hands them over 100 at a time,
      // and a folder's files after its first 100 were lost)
      const entries = [];
      for (;;) {
        const batch = await new Promise((resolve) => dirReader.readEntries(resolve, () => resolve([])));
        if (!batch.length) break;
        batch.forEach(en => entries.push(en));
      }
      for (const subEntry of entries) {
        const subFiles = await getFilesFromEntry(subEntry, true);
        subFiles.forEach(f => files.push(f));
      }
    }
    return files;
  }

  // Handle Drag & Drop files anywhere on document
  // (files only: dragged text — a username into list 1 or 2, a search box — drops as it should)
  const dragsFiles = (e) => !!(e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files'));
  document.addEventListener('dragover', (e) => {
    if (dragsFiles(e)) e.preventDefault();
  });
  document.addEventListener('drop', async (e) => {
    if (!dragsFiles(e)) return;
    e.preventDefault();
    if (e.dataTransfer && e.dataTransfer.items && e.dataTransfer.items.length > 0) {
      // (every entry taken before the first wait: the browser empties the
      // drop's data then, and only the first of several files was imported)
      const entries = Array.from(e.dataTransfer.items).map(item => item.webkitGetAsEntry && item.webkitGetAsEntry()).filter(Boolean);
      // (a dropped folder is a whole export, as when it's picked: it was taken as loose files)
      const isFolder = entries.some(en => en.isDirectory);
      let files = [];
      for (const entry of entries) {
        const entryFiles = await getFilesFromEntry(entry);
        files = files.concat(entryFiles);
      }
      await processImportFiles(files, isFolder);
    } else if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      const files = Array.from(e.dataTransfer.files);
      await processImportFiles(files);
    }
  });

  // Sit button back down automatically after clicking on mobile by removing focus
  document.addEventListener('click', (e) => {
    const btn = e.target.closest('button, .account-chip, .btn, [role="button"]');
    if (e.detail === 0) return; // (from the keyboard — Enter or space: the focus stays, so Tab carries on from there)
    if (btn && window.innerWidth <= 1024) {
      btn.blur();
    }
  });
}

// The log-in window's warnings come and go like a list 3 username box
// (list 3's row engine, the list 3 slide): one slides down out of its own
// top edge while everything under it moves down to make room, and leaves
// the same way backwards — slides up into its top edge while the rest
// moves up into its space. The card eases to its new height alongside.
// (They used to drop in from above with a fade, and just vanish.)
// `text` null: hide it. `instant`: no motion (switching tabs, where the
// whole form slides anyway).
function setAuthAlert(el, text, { instant = false } = {}) {
  if (!el) return;
  const show = text != null;
  const card = elements.authFormView;
  const form = el.parentElement;
  const leaving = !!el._alertLeaving;
  const shown = !el.classList.contains('hidden') && !leaving;
  const restore = () => {
    el._alertLeaving = false;
    stopRowMotion(el);
    ['position', 'top', 'left', 'width', 'margin', 'zIndex'].forEach(k => { el.style[k] = ''; });
  };
  const canMove = !instant && card && form && card.getClientRects().length && typeof card.animate === 'function';
  if (instant) {
    // At once (switching tabs): any banner motion still playing stops
    // where it should end, so it can't carry on under the tab slide.
    if (card) card.getAnimations().filter(an => an._alertResize).forEach(an => an.cancel());
    if (form) [...form.children].forEach(n => stopRowMotion(n));
  }
  if (show && shown) {
    // Already there: it stays put. Only a different message changes its
    // text (and if that takes another line, what's under it and the card
    // ease to the new size).
    if (el.textContent === text) return;
    const below = [];
    for (let n = el.nextElementSibling; n; n = n.nextElementSibling) if (n.getClientRects().length) below.push(n);
    const topsBefore = below.map(n => n.offsetTop);
    const heightBefore = card ? card.offsetHeight : 0;
    if (card) card.getAnimations().filter(an => an._alertResize).forEach(an => an.cancel());
    swapText(el, text); // the old message fades out where it was, the new one in
    if (!canMove) return;
    below.forEach((n, i) => addRowShift(n, topsBefore[i] - n.offsetTop, ROW_MOTION_MS));
    const heightAfter = atEnds(card, () => card.offsetHeight); // (where what's easing in it lands)
    if (Math.abs(heightAfter - heightBefore) > 0.5) {
      const an = card.animate([{ height: `${heightBefore}px`, overflow: 'hidden' }, { height: `${heightAfter}px`, overflow: 'hidden' }],
        { duration: ROW_MOTION_MS, easing: 'cubic-bezier(0.4, 0, 0.2, 1)' });
      an._alertResize = true;
    }
    stepRowMotion();
    return;
  }
  if (!show && !shown) {
    if (instant && leaving) { restore(); el.classList.add('hidden'); el.textContent = ''; }
    return;
  }
  if (!canMove) {
    if (leaving) restore();
    el.classList.toggle('hidden', !show);
    el.textContent = show ? text : '';
    return;
  }
  if (getComputedStyle(form).position === 'static') form.style.position = 'relative';
  // What's under it, and where it all is now (layout positions: anything
  // already moving keeps moving, and this change is added on top).
  const below = [];
  for (let n = el.nextElementSibling; n; n = n.nextElementSibling) if (n.getClientRects().length) below.push(n);
  const topsBefore = below.map(n => n.offsetTop);
  const heightBefore = card.offsetHeight; // mid-resize if one is playing
  card.getAnimations().filter(an => an._alertResize).forEach(an => an.cancel());
  if (show) {
    if (leaving) restore(); // on its way out: it comes back in
    el.textContent = text;
    el.style.animation = 'none'; // not the old drop-in fade
    el.classList.remove('hidden');
  } else {
    // Out of the flow, pinned where it is, while it slides away.
    const top = el.offsetTop, left = el.offsetLeft, width = el.offsetWidth;
    el._alertLeaving = true;
    Object.assign(el.style, { position: 'absolute', top: `${top}px`, left: `${left}px`, width: `${width}px`, margin: '0', zIndex: '1' });
  }
  const heightAfter = atEnds(card, () => card.offsetHeight); // (where what's easing in it lands)
  // One row pitch: how far everything under it moves.
  const pitch = below.length ? Math.abs(below[0].offsetTop - topsBefore[0]) : el.offsetHeight;
  below.forEach((n, i) => addRowShift(n, topsBefore[i] - n.offsetTop, ROW_MOTION_MS));
  if (show) slideRowIn(el, pitch, ROW_MOTION_MS);
  else {
    slideRowOut(el, pitch, ROW_MOTION_MS, () => {
      if (!el._alertLeaving) return; // shown again meanwhile
      restore();
      el.classList.add('hidden');
      el.textContent = '';
    });
  }
  if (Math.abs(heightAfter - heightBefore) > 0.5) {
    const an = card.animate([{ height: `${heightBefore}px`, overflow: 'hidden' }, { height: `${heightAfter}px`, overflow: 'hidden' }],
      { duration: ROW_MOTION_MS, easing: 'cubic-bezier(0.4, 0, 0.2, 1)' });
    an._alertResize = true;
  }
  stepRowMotion();
}

function clearAuthAlerts({ instant = false } = {}) {
  setAuthAlert(elements.authErrorMsg, null, { instant });
  setAuthAlert(elements.authSuccessMsg, null, { instant });
}

function restartAlertAnimation(el) {
  el.style.animation = 'none';
  void el.offsetWidth; // force a reflow so the browser forgets the old run
  el.style.animation = '';
}

// What an auth failure says: Supabase's own words, but never the browser's
// "failed to fetch" (offline it answers with that rather than throwing) —
// the app's own "… couldn’t …" line then.
function authMessage(error, fallback) {
  const msg = error && error.message;
  if (!msg || error.name === 'AuthRetryableFetchError' || error.status === 0 || /failed to fetch|load failed|network|fetch/i.test(msg)) return fallback;
  // Supabase's own words, said the app's way (what couldn't be done — why)
  const why = [
    [/invalid login credentials/i, 'wrong email or password'],
    [/email not confirmed/i, 'email not confirmed yet'],
    [/already (been )?registered|already exists/i, 'that email already has an account'],
    [/at least (\d+) characters/i, m => `it needs at least ${m[1]} characters`],
    [/different from the old/i, 'it’s the same as before'],
    [/invalid format|valid email|email address .* is invalid/i, 'that email isn’t valid'],
    [/rate limit|security purposes|too many/i, 'try again in a minute'],
  ].find(([re]) => re.test(msg));
  if (!why) return fallback;
  return `${fallback} — ${typeof why[1] === 'function' ? why[1](msg.match(why[0])) : why[1]}`;
}
function showAuthError(msg) {
  setAuthAlert(elements.authSuccessMsg, null);
  // (Supabase's messages end in a full stop: short messages here don't)
  setAuthAlert(elements.authErrorMsg, String(msg).trim().replace(/\.+$/, '').toLowerCase());
}

function showAuthSuccess(msg) {
  setAuthAlert(elements.authErrorMsg, null);
  setAuthAlert(elements.authSuccessMsg, msg.toLowerCase());
}

// Sync helpers
// Loading the cloud data failed at login (offline) with nothing of this
// user's on the device: try again when the connection is back or the app
// is reopened.
let pendingCloudRetry = null;
// Anything done while waiting (an import, a star) is kept and put back over
// the downloaded data, then uploaded: the download used to replace it all.
let offlineWork = false;
const OFFLINE_WORK_KEY = /^(following_users_|followers_users_|unfollowed_users|starred_users|import_|extra_lists_|list_reset_|hidden_users_)/;
const OFFLINE_CHOICE_KEYS = ['selected_instagram_account', 'last_active_instagram_account'];
function captureOfflineWork() {
  return [...memoryStore.entries()].filter(([key]) => key === 'instagram_accounts' || OFFLINE_CHOICE_KEYS.includes(key) || OFFLINE_WORK_KEY.test(key));
}
function mergeOfflineWork(entries) {
  const parse = (v, fallback) => { try { const x = JSON.parse(v); return x == null ? fallback : x; } catch (e) { return fallback; } };
  const byName = (list, keyOf) => { const seen = new Set(); return list.filter(item => { const k = keyOf(item); if (!k || seen.has(k)) return false; seen.add(k); return true; }); };
  // (the cloud's and this device's import histories, before they're merged:
  // an import made here before the cloud's came down was taken as a first
  // one, no changes — "c unfollowed you" never said anywhere)
  const hist = new Map(entries.filter(([k]) => /^import_history_/.test(k)).map(([k, v]) => { const c = storageGet(k); return [k.slice('import_history_'.length), { mine: parse(v, []), cloud: c === v ? [] : parse(c, []) }]; }));
  entries.forEach(([key, value]) => {
    // (the download only writes what the cloud has: a key it left alone is
    // still this device's own value — merged with itself, an account added
    // offline had its imports and timeline doubled)
    const stored = storageGet(key);
    const cloud = stored === value ? null : stored;
    if (key === 'instagram_accounts') {
      // Both sets of chips: the cloud's, then any added here
      const merged = byName([...parse(cloud, []), ...parse(value, [])], acc => String((acc && (acc.originalUsername || acc)) || '').toLowerCase());
      storageSet(key, JSON.stringify(merged));
    } else if (/^(unfollowed|starred)_users/.test(key) && cloud !== null) {
      // Both: the ones from here first (they're the newest)
      storageSet(key, JSON.stringify(byName([...parse(value, []), ...parse(cloud, [])], u => u && u.username)));
    } else if (/^hidden_users_/.test(key) && cloud !== null) {
      // (both: the ✕s made on either side stay off — this device's alone
      // brought the cloud's back on every device)
      storageSet(key, JSON.stringify([...new Set([...parse(value, []), ...parse(cloud, [])])]));
    } else if (/^import_history_/.test(key) && cloud !== null) {
      storageSet(key, JSON.stringify([...parse(cloud, []), ...parse(value, [])].sort((a, b) => (a.date || 0) - (b.date || 0))));
    } else if (/^import_log_/.test(key) && cloud !== null) {
      // The imports made here are numbered after the cloud's (numbered from
      // nothing, they all clashed with the cloud's first ones and were
      // dropped), their files kept here moving with them
      const have = parse(cloud, []);
      let next = have.reduce((max, x) => Math.max(max, x.n || 0), 0);
      const moves = [];
      const mine = parse(value, []).map(x => { const n = ++next; if (n !== x.n) moves.push([x.n, n]); return { ...x, n, full: n === 1 || n % 5 === 0 }; }); // (a full save by its new number)
      storageSet(key, JSON.stringify([...have, ...mine]));
      // (the cloud's "changes since your last import" were its last import's:
      // an import made here since is the last now, so they go — they showed
      // old changes. One made here with changes of its own puts them back.)
      if (mine.length && !entries.some(([k]) => k === `import_diff_${key.slice('import_log_'.length)}`)) storageRemove(`import_diff_${key.slice('import_log_'.length)}`);
      // The first import made here, compared with the cloud's last one
      const h = hist.get(key.slice('import_log_'.length));
      const prev = h && h.cloud[h.cloud.length - 1], first = h && h.mine.length === 1 && h.mine[0];
      if (mine.length && have.length && mine[0].changes == null && prev && prev.followingList && first && first.followingList) {
        const side = (x, k, list) => (x[`has${k}`] !== undefined ? !!x[`has${k}`] : (list || []).length > 0);
        const hadF = side(prev, 'F', prev.followingList) && side(first, 'F', first.followingList);
        const hadR = side(prev, 'R', prev.followersList) && side(first, 'R', first.followersList);
        const pf = new Set(prev.followingList), pr = new Set(prev.followersList || []), nf = new Set(first.followingList), nr = new Set(first.followersList || []);
        const d = {
          date: mine[0].date, since: prev.date,
          lostFollowers: hadR ? (prev.followersList || []).filter(n => !nr.has(n)) : [],
          newFollowers: hadR ? (first.followersList || []).filter(n => !pr.has(n)) : [],
          stoppedFollowing: hadF ? prev.followingList.filter(n => !nf.has(n)) : [],
          startedFollowing: hadF ? first.followingList.filter(n => !pf.has(n)) : []
        };
        mine[0].changes = { lost: d.lostFollowers, gained: d.newFollowers, stopped: d.stoppedFollowing, started: d.startedFollowing };
        storageSet(key, JSON.stringify([...have, ...mine]));
        if (mine.length === 1) storageSet(`import_diff_${key.slice('import_log_'.length)}`, JSON.stringify(d));
      }
      if (moves.length && window.igFeatures && window.igFeatures.renumberKept) window.igFeatures.renumberKept(key.slice('import_log_'.length), moves);
    } else {
      storageSet(key, value); // the lists imported here, this device's choice of account: newer
    }
  });
  state.instagramAccounts = parse(storageGet('instagram_accounts'), []);
  normalizeInstagramAccounts();
  const choice = storageGet('last_active_instagram_account') || storageGet('selected_instagram_account');
  const acc = choice && state.instagramAccounts.find(a => a.originalUsername.toLowerCase() === choice.toLowerCase());
  state.selectedAccountUsername = acc ? acc.originalUsername : state.selectedAccountUsername;
  loadAccountData(state.selectedAccountUsername || null);
}
function retryCloudLoadWhenOnline() {
  offlineWork = false;
  // (and every so often, longer each time: a failed download while the device
  // was online — a timeout, the server down a moment — waited for an
  // "online" that never came, and nothing done meanwhile went up)
  let retryTimer = null;
  let retryDelay = 15000;
  const later = () => { clearTimeout(retryTimer); retryTimer = setTimeout(retry, retryDelay); retryDelay = Math.min(retryDelay * 2, 5 * 60 * 1000); };
  const retry = async () => {
    if (!currentUser || cloudReady) return cleanup();
    clearTimeout(retryTimer);
    try {
      const work = offlineWork ? captureOfflineWork() : null;
      // (a change made while it comes down wasn't in `work`: the download is
      // dropped and tried again with it; a log-out drops it for good)
      const uid = currentUser.id, gen = cloudChangeGen;
      const loaded = await pullFromCloud(false, () => { flushListInputs(); return currentUser && currentUser.id === uid && cloudChangeGen === gen; });
      // (dropped for a change made meanwhile — typed into list 1 or 2, say,
      // which doesn't go through pushToCloud while it comes down: that change
      // is kept and merged in, not written over by the next try)
      if (loaded === false) { if (cloudChangeGen !== gen) offlineWork = true; if (currentUser && currentUser.id === uid) setTimeout(retry, 500); return; }
      if (!currentUser || currentUser.id !== uid) return cleanup();
      if (work) mergeOfflineWork(work);
      cloudReady = true;
      offlineWork = false;
      try { renderAccountChips(false); } catch (chipErr) { console.error('Error rendering account chips:', chipErr); }
      if (work) pushToCloud();
      // (files of imports made meanwhile, kept here: up now, under their new numbers)
      if (window.igFeatures && window.igFeatures.moveLocalFilesToCloud) window.igFeatures.moveLocalFilesToCloud();
      cleanup();
    } catch (err) {
      console.error('Error loading cloud data:', err);
      if (pendingCloudRetry === retry) later();
    }
  };
  const onVisible = () => { if (document.visibilityState === 'visible') retry(); };
  const cleanup = () => {
    clearTimeout(retryTimer);
    if (pendingCloudRetry === retry) pendingCloudRetry = null;
    window.removeEventListener('online', retry);
    document.removeEventListener('visibilitychange', onVisible);
  };
  pendingCloudRetry = retry;
  later();
  window.addEventListener('online', retry);
  document.addEventListener('visibilitychange', onVisible);
}

// `uploadLocalFirst`: this device's data is this user's own (see the login
// handler) — changes of theirs that never made it to the cloud (tab closed
// or offline before the batched upload) go up first, or the download would
// overwrite them with the older cloud copy.
// `stillWanted` (optional): checked once the cloud copy has come down — when
// it says no (something changed here meanwhile, someone else logged in),
// nothing of it is written and this returns false.
async function pullFromCloud(uploadLocalFirst = false, stillWanted = null) {
  if (!supabaseClient || !currentUser) return;
  cloudPulling = true;
  try { return await pullFromCloudNow(uploadLocalFirst, stillWanted); } finally { cloudPulling = false; }
}
async function pullFromCloudNow(uploadLocalFirst, stillWanted) {
  if (uploadLocalFirst && storageGet(CLOUD_DIRTY_KEY) === currentUser.id) {
    cloudReady = true;
    let sent = false;
    try { sent = await pushToCloudNow(); } finally { if (!stillWanted || stillWanted()) cloudReady = false; } // (given up on meanwhile: the app's own cloudReady kept)
    // Not up: the download would put the older cloud copy over them (the
    // caller carries on with this device's copy instead)
    if (!sent) throw new Error("this device's unsaved changes couldn't be uploaded");
    if (stillWanted && !stillWanted()) return false;
  }

  const shownBeforePull = cloudReady ? (state.selectedAccountUsername || null) : null; // (a refresh, not the first load)
  isSyncingFromCloud = true;
  try {
    const { data, error } = await supabaseClient
      .from('checker_data')
      .select('starred, unfollowed, updated_at')
      .eq('user_id', currentUser.id)
      .maybeSingle();

    if (error) throw error;
    if (stillWanted && !stillWanted()) return false;
    if (data) noteCloudBytes(data.starred, data.unfollowed);
    cloudSeenAt = data ? cloudStamp(data.updated_at) : null;
    if (!mergingCloud) touched.clear();

    if (data) {
      // A row in an older or odd shape still loads: a list that came as
      // text is read, usernames kept as plain strings become rows, a row
      // missing one of its two names gets it from the other, and an empty
      // entry is skipped — any of these stopped the load halfway, the lists
      // blank (a row is never thrown away for being odd, only what isn't one).
      const cloudList = (v) => {
        if (typeof v === 'string') { try { v = JSON.parse(v); } catch (e) { return []; } }
        return Array.isArray(v) ? v : [];
      };
      const cloudUsers = (v) => cloudList(v).map(u => {
        if (typeof u === 'string') u = { username: u, originalUsername: u };
        if (!u || typeof u !== 'object' || u.__meta) return u && u.__meta ? u : null;
        const name = typeof u.username === 'string' && u.username ? u.username : (typeof u.originalUsername === 'string' ? u.originalUsername : '');
        if (!name) return null;
        if (typeof u.username === 'string' && u.username && typeof u.originalUsername === 'string' && u.originalUsername) return u;
        return { ...u, username: (typeof u.username === 'string' && u.username ? u.username : name).toLowerCase(), originalUsername: typeof u.originalUsername === 'string' && u.originalUsername ? u.originalUsername : name };
      }).filter(Boolean);
      let rawStarred = cloudUsers(data.starred);
      const metaItem = rawStarred.find(item => item && item.__meta);

      if (metaItem) {
        // (a reload while the app is open keeps the demo chip — never saved,
        // it went whenever another account was on screen)
        const demoChip = cloudReady && (metaItem.instagram_accounts || []).length < MAX_ACCOUNTS ? (state.instagramAccounts || []).find(isDemoAccount) : null; // (only with room: 4 chips, over the limit)
        state.instagramAccounts = metaItem.instagram_accounts || [];
        if (demoChip && !state.instagramAccounts.some(acc => isDemoAccount(acc) || String(acc.username || '').toLowerCase() === String(demoChip.username).toLowerCase())) state.instagramAccounts.push(demoChip);
        normalizeInstagramAccounts();
        // This device's last choice first ('' = no account, on purpose),
        // then the one saved with the cloud data (null = no account). Only
        // an account that still exists; the first account only when
        // nothing says otherwise. This used to pick the first account
        // whenever none was selected, so "no account" never survived a
        // reload, and an unselected/deleted account came back.
        const findAccount = (name) => name && typeof name === 'string'
          ? state.instagramAccounts.find(acc => acc.originalUsername.toLowerCase() === name.toLowerCase())
          : null;
        const localRaw = storageGet('last_active_instagram_account');
        const localChoice = localRaw !== null ? localRaw : storageGet('selected_instagram_account');
        if (localChoice !== null && (localChoice === '' || findAccount(localChoice))) {
          state.selectedAccountUsername = localChoice === '' ? null : findAccount(localChoice).originalUsername;
        } else if ('selected_account' in metaItem && (metaItem.selected_account === null || findAccount(metaItem.selected_account))) {
          state.selectedAccountUsername = metaItem.selected_account ? findAccount(metaItem.selected_account).originalUsername : null;
        } else {
          state.selectedAccountUsername = state.instagramAccounts.length > 0 ? state.instagramAccounts[0].originalUsername : null;
        }

        saveAccountsList();
        if (state.selectedAccountUsername) {
          storageSet('selected_instagram_account', state.selectedAccountUsername);
        } else {
          storageRemove('selected_instagram_account');
        }

        if (metaItem.prefs && typeof metaItem.prefs === 'object') applyCloudPrefs(metaItem.prefs);

        if (metaItem.accounts_data) {
          Object.keys(metaItem.accounts_data).forEach(key => {
            const itemData = metaItem.accounts_data[key];
            if (!itemData || typeof itemData !== 'object') return;
            if (itemData.following) storageSet(`following_users_${key}`, JSON.stringify(cloudUsers(itemData.following)));
            if (itemData.followers) storageSet(`followers_users_${key}`, JSON.stringify(cloudUsers(itemData.followers)));
            if (itemData.unfollowed) storageSet(`unfollowed_users_${key}`, JSON.stringify(cloudUsers(itemData.unfollowed)));
            if (itemData.starred) storageSet(`starred_users_${key}`, JSON.stringify(cloudUsers(itemData.starred)));
            // Restore the weekly reset reminder's anchor date so it reflects real elapsed time on login.
            if (itemData.importDate) storageSet(`import_date_${key}`, itemData.importDate);
            else if (itemData.importDate === null) storageRemove(`import_date_${key}`); // (cleared on another device: an old one here came back)
            if (itemData.importAt) storageSet(`import_at_${key}`, itemData.importAt);
            else if (itemData.importAt === null) storageRemove(`import_at_${key}`); // (cleared on another device — an account deleted there: an old one kept here came back on this device's next upload, and google drive's sync then passed over a real export)
            if (itemData.history) storageSet(`import_history_${key}`, JSON.stringify(itemData.history));
            if (itemData.diff) storageSet(`import_diff_${key}`, JSON.stringify(itemData.diff));
            else if (itemData.diff === null) storageRemove(`import_diff_${key}`);
            // The saved imports list (features.js). Only the list and each
            // import's changes travel; the uploaded files stay on the device
            // that imported them.
            // (each by a whole number: one coming down otherwise — a crafted row — never drawn or used as a file's path)
            if (Array.isArray(itemData.imports)) storageSet(`import_log_${key}`, JSON.stringify(itemData.imports.filter(x => x && Number.isInteger(x.n) && x.n > 0)));
            if (itemData.extras) writeExtraLists(key, itemData.extras);
            if (itemData.resets) Object.entries(itemData.resets).forEach(([type, at]) => { if (at) storageSet(`list_reset_${type}_${key}`, at); else if (at === null) storageRemove(`list_reset_${type}_${key}`); }); // (cleared elsewhere: cleared here too, never brought back)
            if (Array.isArray(itemData.hidden)) storageSet(`hidden_users_${key}`, JSON.stringify(itemData.hidden)); // (removed from list 3 with ✕)
          });
        }

        // Clean meta header from raw starred list
        rawStarred = rawStarred.filter(item => !item.__meta);
      }

      // Save stripped starred list and unfollowed list to localStorage
      storageSet('starred_users', JSON.stringify(rawStarred));
      storageSet('unfollowed_users', JSON.stringify(cloudUsers(data.unfollowed)));

      // Restore account dataset if an account is selected, or default view if none
      if (state.selectedAccountUsername && !state.instagramAccounts.some(acc =>
        acc.originalUsername.toLowerCase() === state.selectedAccountUsername.toLowerCase())) {
        state.selectedAccountUsername = null;
      }
      if (state.selectedAccountUsername) {
        // A refresh of the account on screen (another device starred,
        // unfollowed, imported): list 3's rows slide to the new list, as
        // they do for the same change made here — it was redrawn whole,
        // rows vanishing and appearing with no motion.
        const live = !!shownBeforePull && shownBeforePull.toLowerCase() === state.selectedAccountUsername.toLowerCase()
          && !!(elements.listUnfollowers && elements.listUnfollowers.querySelector('.user-row'));
        // (the account on screen deleted elsewhere, another one picked: its
        // list comes in as it does for a tap on that chip, not in one frame)
        const moved = !!shownBeforePull && !live && shownBeforePull.toLowerCase() !== state.selectedAccountUsername.toLowerCase();
        loadAccountData(state.selectedAccountUsername, false, moved, { renderResults: !live });
        if (live) calculateUnfollowers({ animate: true });
      } else {
        loadAccountData(null, false, !!shownBeforePull); // (the last account deleted elsewhere: its rows slide out)
      }
    } else {
      const initialStarred = JSON.parse(storageGet('starred_users') || '[]');
      const initialAccounts = JSON.parse(storageGet('instagram_accounts') || '[]');

      const metaHeader = {
        __meta: true,
        instagram_accounts: initialAccounts,
        selected_account: state.selectedAccountUsername || null,
        accounts_data: {}
      };

      const { error: insertError } = await supabaseClient
        .from('checker_data')
        .insert({
          user_id: currentUser.id,
          starred: [metaHeader, ...initialStarred],
          unfollowed: []
        });

      if (insertError) throw insertError;

      const acc = state.selectedAccountUsername;
      const exists = acc && state.instagramAccounts.some(a => a.originalUsername.toLowerCase() === acc.toLowerCase());
      loadAccountData(exists ? acc : null);
    }
  } finally {
    isSyncingFromCloud = false;
    updateStorageProgressBar();
  }
}

// Cloud sync is batched: pushToCloud() schedules one upload for when
// activity settles (CLOUD_PUSH_DELAY after the last change) instead of
// running the whole sync — re-reading every account's lists, rebuilding the
// merged lists, uploading — on every single delete/star/switch. Rapid
// changes then cost one sync, after their animations, instead of one each,
// mid-slide. Anything pending is sent right away when the page is hidden or
// closed, before logging out, and before pulling from the cloud.
const CLOUD_PUSH_DELAY = 1500;
let cloudPushTimer = null;
let cloudPushWaiters = [];

// Marks this device as holding changes the cloud doesn't have yet (for this
// user), until an upload succeeds. If the tab closes before the batched
// upload goes out, the next login uploads these first instead of pulling
// the older cloud copy over them.
const CLOUD_DIRTY_KEY = 'cloud_unsynced_user';

// Which user the account data on this device belongs to.
const LOCAL_DATA_OWNER_KEY = 'local_data_owner';

// Removes every saved account's lists, the no-account lists, the merged
// lists and the selection from this device. Logging out used to leave the
// per-account unfollowed/starred lists, the no-account lists and the
// remembered selection behind, so the next person to log in on the device
// could see (and upload into their own cloud data) the previous user's.
function clearLocalAccountData() {
  const prefixes = ['following_users', 'followers_users', 'unfollowed_users', 'starred_users', 'import_date_', 'import_at_',
    'hidden_users_', 'import_history_', 'import_diff_', 'import_log_', 'list_reset_', 'extra_lists_', 'user_notes', 'unfollow_count_', 'unfollow_tally'];
  dropDeviceCopy(); // another user's old device copy: never theirs to upload
  storageKeys().forEach(key => {
    if (prefixes.some(prefix => key.startsWith(prefix))) storageRemove(key);
  });
  ['instagram_accounts', 'selected_instagram_account', 'last_active_instagram_account',
   'selected_username', 'demo_was_selected', CLOUD_DIRTY_KEY, LOCAL_DATA_OWNER_KEY].forEach(storageRemove);
  touched.clear(); cloudSeenAt = null; // (the next person's cloud copy is their own)
  // Their settings too (google drive's sync among them: the next person
  // here was "synced today", with their drive) — all but the theme
  CLOUD_PREFS.filter(k => k !== 'theme' && k !== 'theme_at').forEach(storageRemove);
  // (the theme stays as it is, but no longer counts as a pick newer than the
  // cloud's: the next person in had it written into their own settings)
  storageRemove('theme_at');
}

// Nothing is uploaded until this login's data has been downloaded. Logging
// in resets the page to an empty state first (dropping the guest demo),
// and that redraw asked for an upload — which the download then sent
// before reading, overwriting the user's saved accounts and lists with
// nothing.
let cloudReady = false;
// (this user's data on its way down — set for the whole of pullFromCloud,
// which marks cloudReady for a moment while it first sends this device's
// unsent changes: an import then didn't wait, and the download wiped it)
let cloudPulling = false;

// `slow`: for a change that only says where you are (which view, which tab,
// which of the phone's lists) — every save sends the whole row, and each
// tab tap sent it again (six taps around the views: six uploads, 584 KB
// each for a big account). Those wait longer for the next one, so a walk
// through the tabs is one save; a change to the data still goes at its own
// pace, taking them with it, and hiding the app or logging out sends at once.
const CLOUD_PUSH_SLOW_DELAY = 6000;
let cloudPushDue = 0;
function pushToCloud({ slow = false } = {}) {
  // (logged in offline, the cloud data not loaded yet: what's done meanwhile
  // is kept for when it is — see retryCloudLoadWhenOnline)
  // (a change all the same: a download on its way is dropped for it)
  if (supabaseClient && currentUser && !cloudReady) { cloudChangeGen++; if (pendingCloudRetry) offlineWork = true; }
  if (!supabaseClient || !currentUser || !cloudReady) return Promise.resolve();
  storageSet(CLOUD_DIRTY_KEY, currentUser.id);
  cloudChangeGen++;
  return new Promise((resolve) => {
    cloudPushWaiters.push(resolve);
    const now = Date.now();
    // (a slow one never puts off a save already due sooner)
    if (slow && cloudPushTimer !== null && cloudPushDue <= now + CLOUD_PUSH_SLOW_DELAY) return;
    clearTimeout(cloudPushTimer);
    const delay = slow ? CLOUD_PUSH_SLOW_DELAY : CLOUD_PUSH_DELAY;
    cloudPushDue = now + delay;
    cloudPushTimer = setTimeout(flushCloudPush, delay);
  });
}

function hasPendingCloudPush() {
  return cloudPushTimer !== null;
}

// Uploads go one at a time (an older one landing after a newer one put the
// older lists back), and each knows which changes it carries: one that
// finishes with newer changes waiting leaves them marked as unsent.
let cloudChangeGen = 0;
let cloudPushChain = Promise.resolve(true);
let cloudPushBegan = 0; // (when the save now on its way set off — one long on its way is one in trouble: see beforeunload)
let cloudPushQueued = 0; // (saves asked for and not yet finished — one may not have set off yet)
function queueCloudPush() {
  const run = async () => { cloudPushBegan = Date.now(); try { return await pushToCloudNow(); } finally { cloudPushBegan = 0; cloudPushQueued--; } };
  cloudPushQueued++;
  cloudPushChain = cloudPushChain.then(run, run);
  return cloudPushChain;
}

async function flushCloudPush() {
  if (cloudPushTimer === null) {
    // A save already on its way with nothing newer waiting: waited for, not
    // sent again — hiding the app flushes twice (visibilitychange, then
    // pagehide) and the whole row went up twice, 580 KB each for a big
    // account. Only if that one fails is another tried, as before.
    if (cloudPushQueued > 0) { let sent = false; try { sent = await cloudPushChain; } catch (e) {} if (sent) return; }
    // Nothing batched, but an upload that failed is waiting to be tried
    // again (every 15s and longer): sent now — logging out or closing the
    // app meanwhile lost those changes.
    if (currentUser && cloudReady && storageGet(CLOUD_DIRTY_KEY) === currentUser.id) {
      clearTimeout(cloudRetryTimer);
      await queueCloudPush();
    }
    return;
  }
  clearTimeout(cloudPushTimer);
  cloudPushTimer = null;
  const waiters = cloudPushWaiters;
  cloudPushWaiters = [];
  try {
    await queueCloudPush();
  } finally {
    waiters.forEach(resolve => resolve());
  }
}

// A failed upload tries again (it used to wait for the next change, or the
// hourly sign-in refresh: closing the app first lost the changes): when the
// connection comes back, and every so often meanwhile, longer each time.
let cloudRetryTimer = null;
let cloudRetryDelay = 15000;
let cloudPassRenewed = false; // (a save refused for an expired pass: renewed once before the usual retries)
function retryCloudPushLater() {
  clearTimeout(cloudRetryTimer);
  cloudRetryTimer = setTimeout(retryCloudPush, cloudRetryDelay);
  cloudRetryDelay = Math.min(cloudRetryDelay * 2, 5 * 60 * 1000);
}
function retryCloudPush() {
  clearTimeout(cloudRetryTimer);
  cloudRetryTimer = null;
  if (cloudReady && currentUser && storageGet(CLOUD_DIRTY_KEY) === currentUser.id && !hasPendingCloudPush()) queueCloudPush();
}
window.addEventListener('online', retryCloudPush);
// A reload or a closed tab while a save is waiting to be sent again (no
// connection, the cloud refusing): nothing is kept on the device, so those
// changes went with the page, unasked — only "log out" asked first. The
// browser now asks before leaving; with nothing waiting it doesn't.
window.addEventListener('beforeunload', (e) => {
  if (openingInstagramApp) return;
  if (!currentUser || storageGet(CLOUD_DIRTY_KEY) !== currentUser.id) return;
  // (waiting to be sent again, or on its way for seconds already — the
  // cloud's library tries a few times before it gives up)
  if (cloudRetryTimer === null && !(cloudPushBegan && Date.now() - cloudPushBegan > 2500)) return;
  e.preventDefault();
  e.returnValue = '';
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') flushCloudPush();
});

// Back to the front after 5 minutes or more (the financial dashboard's
// rule): the cloud copy is loaded again first. Left open in the background,
// the next change here uploaded this device's old copy over what another
// device had done meanwhile — an import gone, a deleted account back.
let hiddenSince = 0;
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') { hiddenSince = Date.now(); return; }
  const away = hiddenSince ? Date.now() - hiddenSince : 0;
  hiddenSince = 0;
  if (away >= 5 * 60 * 1000 || cloudNewerElsewhere) refreshFromCloud();
});
// Another copy of the app open on this device (another tab or window) has
// just saved to the cloud: this one loads it again — when it's on screen,
// at once; otherwise when it comes back. Its next change uploaded its old
// copy over the other's (an import there, a deleted account, gone).
let cloudNewerElsewhere = false;
const cloudChannel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('ig-cloud') : null;
function tellOtherCopies() {
  try { if (cloudChannel && currentUser) cloudChannel.postMessage({ uid: currentUser.id }); } catch (e) {}
}
if (cloudChannel) cloudChannel.onmessage = (e) => {
  if (!e.data || !currentUser || e.data.uid !== currentUser.id) return;
  cloudNewerElsewhere = true;
  if (document.visibilityState === 'visible') refreshFromCloud();
};
async function refreshFromCloud() {
  // (not while anything of this device's is still on its way up — that
  // goes first, its own retry — nor mid-import, nor in the demo)
  const canPull = () => supabaseClient && currentUser && cloudReady && !cloudPulling && !hasPendingCloudPush()
    && storageGet(CLOUD_DIRTY_KEY) !== currentUser.id && !accountsBusy()
    && String(state.selectedAccountUsername || '').toLowerCase() !== DEMO_ID;
  if (!canPull()) return;
  await cloudPushChain.catch(() => {});
  if (!canPull()) return;
  flushListInputs(); // (what's being typed in list 1 or 2 counts as a change)
  if (!canPull()) return;
  const uid = currentUser.id;
  const gen = cloudChangeGen;
  // Anything done here while it came down (a star, an unfollow, a log-out)
  // wins: the cloud copy is dropped rather than written over it
  const stillWanted = () => { flushListInputs(); return currentUser && currentUser.id === uid && cloudChangeGen === gen && !hasPendingCloudPush() && !accountsBusy(); };
  let loaded;
  cloudNewerElsewhere = false;
  try { loaded = await pullFromCloud(false, stillWanted); } catch (err) { console.error('Error refreshing cloud data:', err); return; }
  if (loaded === false) {
    // (dropped for a change made here meanwhile: that change goes up)
    if (currentUser && currentUser.id === uid && cloudChangeGen !== gen) pushToCloud();
    return;
  }
  if (!currentUser || currentUser.id !== uid) return;
  try { renderAccountChips(false); } catch (e) {}
  const f = window.igFeatures;
  // (undo steps from before would put this device's old lists back over
  // what came down; the views drawn from the old imports redrawn)
  if (f && f.resetUndo) f.resetUndo();
  if (f && f.refreshView) f.refreshView();
  if (f && f.refreshToolbar) f.refreshToolbar();
}
window.addEventListener('pagehide', () => { flushCloudPush(); });

// Another device's upload since this one last loaded or saved: this one's
// copy was put over it whole (an import made there, a whole account, gone).
// Now its changes are merged into the cloud's first, key by key, by what
// each was before this device changed it (touched): lists both changed keep
// what each side added and drop what each removed, imports made on both are
// all kept, a list both re-imported the newer import's.
let cloudSeenAt = null; // (when the cloud copy this device has was saved, ms)
let mergingCloud = false;
const touched = new Map(); // key → its value before this device changed it (null: none)
const cloudStamp = (at) => { const t = at ? Date.parse(at) : NaN; return Number.isFinite(t) ? t : null; };
const TOUCH_KEY = /^(following_users_|followers_users_|unfollowed_users|starred_users|import_|extra_lists_|list_reset_|hidden_users_|instagram_accounts$|(list3_sort|list3_view|stats_sub|results_sub|mobile_list|drive_on|drive_seen|drive_checked|drive_email|auto_open|drive_repaired)$)/;
noteTouch = (key) => {
  if (isSyncingFromCloud || touched.has(key) || !TOUCH_KEY.test(key)) return;
  const was = memoryStore.get(key);
  touched.set(key, was === undefined ? null : was);
};
async function cloudChangedElsewhere() {
  // (asked even when this device found no saved copy as it loaded: a
  // second tab or device, open since before the first save, sent its own
  // empty lists over the first import another one had just saved — the
  // account gone from every device)
  const { data, error } = await supabaseClient.from('checker_data').select('updated_at').eq('user_id', currentUser.id).maybeSingle();
  if (error) throw error;
  const at = data ? cloudStamp(data.updated_at) : null;
  return at !== null && at !== cloudSeenAt;
}
async function mergeCloudFirst() {
  const parse = (v, fallback) => { if (v == null) return fallback; try { const x = JSON.parse(v); return x == null ? fallback : x; } catch (e) { return fallback; } };
  const sel = state.selectedAccountUsername;
  const demoChip = (state.instagramAccounts || []).find(isDemoAccount);
  if (sel && sel.toLowerCase() !== DEMO_ID) {
    // (what's on screen counts: written out as the upload would)
    const k = sel.toLowerCase();
    storageSet(`following_users_${k}`, JSON.stringify(state.following));
    storageSet(`followers_users_${k}`, JSON.stringify(state.followers));
    storageSet(`unfollowed_users_${k}`, JSON.stringify(state.unfollowed));
    storageSet(`starred_users_${k}`, JSON.stringify(state.starred));
  }
  const mine = new Map([...touched.keys()].map(k => [k, memoryStore.has(k) ? memoryStore.get(k) : null]));
  const base = new Map(touched);
  const preLog = new Map([...memoryStore.keys()].filter(k => k.startsWith('import_log_')).map(k => [k, memoryStore.get(k)]));
  mergingCloud = true;
  let loaded;
  // (anything done here while it comes down — a star, an import — and the
  // merge waits: that change was neither noted nor kept)
  const uid = currentUser.id, gen = cloudChangeGen;
  const stillWanted = () => { flushListInputs(); return currentUser && currentUser.id === uid && cloudChangeGen === gen && !accountsBusy(); };
  try { loaded = await pullFromCloudNow(false, stillWanted); } finally { mergingCloud = false; }
  if (loaded === false) return false;
  // (the cloud's copy is what this device's changes are measured from now)
  mine.forEach((_, key) => touched.set(key, memoryStore.has(key) ? memoryStore.get(key) : null));
  isSyncingFromCloud = true; // (the merge's own writes are the cloud's + this device's: not new changes)
  try {
    const lastDate = (log) => (log || []).reduce((m, e) => Math.max(m, (e && e.date) || 0), 0);
    // An item kept: on both sides, or added on one (not in what this device had before)
    const setMerge = (m, c, b, keyOf) => {
      const bk = new Set(b.map(keyOf)), ck = new Set(c.map(keyOf)), mk = new Set(m.map(keyOf));
      const out = [], seen = new Set();
      const add = (x) => { const k = keyOf(x); if (!k || seen.has(k)) return; seen.add(k); out.push(x); };
      m.forEach(x => { const k = keyOf(x); if (ck.has(k) || !bk.has(k)) add(x); });
      c.forEach(x => { const k = keyOf(x); if (!bk.has(k) && !mk.has(k)) add(x); });
      return out;
    };
    const nameOf = (u) => String((u && (u.username || u.originalUsername || u)) || '').toLowerCase();
    mine.forEach((value, key) => {
      const was = base.get(key);
      const cloud = memoryStore.has(key) ? memoryStore.get(key) : null;
      if (cloud === was) { if (value === null) memoryStore.delete(key); else memoryStore.set(key, value); return; } // (only changed here)
      if (value === null) return; // (removed here, changed there: the cloud's)
      if (value === was) return; // (not really changed here: the cloud's)
      if (key === 'instagram_accounts') {
        memoryStore.set(key, JSON.stringify(setMerge(parse(value, []), parse(cloud, []), parse(was, []), nameOf)));
      } else if (/^(unfollowed|starred)_users|^hidden_users_/.test(key)) {
        memoryStore.set(key, JSON.stringify(setMerge(parse(value, []), parse(cloud, []), parse(was, []), nameOf)));
      } else if (/^import_log_/.test(key)) {
        const acct = key.slice('import_log_'.length);
        const have = parse(cloud, []), b = parse(was, []);
        const same = (x, y) => x && y && x.n === y.n && x.date === y.date;
        // (an import both had that this device changed since — its files
        // gone up, or an older one's dropped — keeps this device's word on them)
        const baseByDate = new Map(b.map(y => [y && y.date, JSON.stringify(y)]));
        parse(value, []).forEach(x => {
          if (!x || !baseByDate.has(x.date) || baseByDate.get(x.date) === JSON.stringify(x)) return;
          const c = have.find(y => y && y.date === x.date);
          if (c) { c.files = x.files; if (x.zip) c.zip = x.zip; else delete c.zip; }
        });
        const fresh = parse(value, []).filter(x => !b.some(y => same(x, y)) && !have.some(y => same(x, y)));
        let next = have.reduce((max, x) => Math.max(max, x.n || 0), 0);
        const moves = [];
        const added = fresh.map(x => { const n = ++next; if (n !== x.n) moves.push([x.n, n]); return { ...x, n, full: n === 1 || n % 5 === 0 }; });
        memoryStore.set(key, JSON.stringify([...have, ...added].sort((x, y) => (x.n || 0) - (y.n || 0))));
        if (moves.length && window.igFeatures && window.igFeatures.renumberKept) window.igFeatures.renumberKept(acct, moves);
      } else if (/^import_history_/.test(key)) {
        const have = parse(cloud, []), b = new Set(parse(was, []).map(h => h && h.date));
        const dates = new Set(have.map(h => h && h.date));
        const merged = [...have, ...parse(value, []).filter(h => h && !b.has(h.date) && !dates.has(h.date))].sort((x, y) => (x.date || 0) - (y.date || 0));
        merged.slice(0, -1).forEach(h => { delete h.followingList; delete h.followersList; });
        memoryStore.set(key, JSON.stringify(merged.slice(-24)));
      } else {
        // The lists and their import's own details: the newer import's
        const acct = (/^(?:following_users_|followers_users_|import_diff_|import_date_|import_at_)(.+)$/.exec(key) || [])[1];
        if (acct) {
          const logKey = `import_log_${acct}`;
          const pre = parse(preLog.get(logKey), []);
          const b = base.has(logKey) ? parse(base.get(logKey), []) : pre;
          const inList = (list) => (x) => list.some(y => y && x && y.n === x.n && y.date === x.date);
          const myNew = pre.filter(x => !inList(b)(x));
          const cloudNew = parse(memoryStore.get(logKey), []).filter(x => !inList(pre)(x));
          if (lastDate(cloudNew) > lastDate(myNew)) return; // (imported there since, after any here: the cloud's)
        }
        memoryStore.set(key, value); // (anything else: this device's, the newer change)
      }
    });
    state.instagramAccounts = parse(memoryStore.get('instagram_accounts'), []);
    if (demoChip && !state.instagramAccounts.some(isDemoAccount)) state.instagramAccounts.push(demoChip);
    normalizeInstagramAccounts();
    const still = sel && state.instagramAccounts.find(a => a.originalUsername.toLowerCase() === sel.toLowerCase());
    loadAccountData(still ? still.originalUsername : (state.selectedAccountUsername || null));
  } finally { isSyncingFromCloud = false; }
  try { renderAccountChips(false); } catch (e) {}
  const f = window.igFeatures;
  if (f && f.resetUndo) f.resetUndo();
  if (f && f.refreshView) f.refreshView();
  if (f && f.refreshToolbar) f.refreshToolbar();
  return true;
}

async function pushToCloudNow() {
  if (!supabaseClient || !currentUser || !cloudReady) return false;
  try {
    if (await cloudChangedElsewhere() && (accountsBusy() || !(await mergeCloudFirst()))) { retryCloudPushLater(); return false; }
  } catch (err) { console.error('Error checking the cloud copy:', err); retryCloudPushLater(); return false; }
  if (!supabaseClient || !currentUser || !cloudReady) return false;
  const gen = cloudChangeGen; // the changes this upload carries

  try {
    const accountDataMap = {};
    const allStarredMap = new Map();
    const allUnfollowedMap = new Map();

    // Every account with saved data — including deleted chips, whose
    // unfollowed/starred history is kept for when they're added back.
    const accountSet = new Set([...(state.instagramAccounts || []).map(a => a.originalUsername.toLowerCase()), '_global_']);
    storageKeys().forEach(key => {
      const match = /^(?:unfollowed|starred)_users_(.+)$/.exec(key);
      if (match) accountSet.add(match[1]);
    });
    accountSet.delete(DEMO_ID); // the demo chip is never saved
    const accounts = [...accountSet];

    // Include current active state in accountDataMap
    if (state.selectedAccountUsername && state.selectedAccountUsername.toLowerCase() !== DEMO_ID) {
      const currentKey = state.selectedAccountUsername.toLowerCase();
      storageSet(`following_users_${currentKey}`, JSON.stringify(state.following));
      storageSet(`followers_users_${currentKey}`, JSON.stringify(state.followers));
      storageSet(`unfollowed_users_${currentKey}`, JSON.stringify(state.unfollowed));
      storageSet(`starred_users_${currentKey}`, JSON.stringify(state.starred));
    }

    accounts.forEach(key => {
      const following = JSON.parse(storageGet(`following_users_${key}`) || '[]');
      const followers = JSON.parse(storageGet(`followers_users_${key}`) || '[]');
      const unfollowed = JSON.parse(storageGet(`unfollowed_users_${key}`) || '[]');
      const starred = JSON.parse(storageGet(`starred_users_${key}`) || '[]');
      const importDate = storageGet(`import_date_${key}`) || null;
      // Extras (features.js): import history and the changes since the
      // last import.
      const history = JSON.parse(storageGet(`import_history_${key}`) || '[]');
      const diff = JSON.parse(storageGet(`import_diff_${key}`) || 'null');
      const extras = readExtraLists(key);
      // every import is kept (unfollower history and saved imports go back to
      // the first one); only the oldest entries' "started following" is dropped
      const imports = JSON.parse(storageGet(`import_log_${key}`) || '[]').map((e, i, all) => {
        if (i >= all.length - 100 || !e || !e.changes) return e;
        const { started, ...keep } = e.changes; // (stopped kept: "both ways")
        return { ...e, changes: keep };
      });

      // When unfollowed / starred were last reset (it was lost on reload: "reset due" again)
      const resets = { unfollowed: storageGet(`list_reset_unfollowed_${key}`), starred: storageGet(`list_reset_starred_${key}`) };

      const hidden = JSON.parse(storageGet(`hidden_users_${key}`) || '[]');
      // (when the export itself was made — google drive's sync goes by it: lost on every reload, a newer export was skipped)
      const importAt = storageGet(`import_at_${key}`) || null;
      accountDataMap[key] = { following, followers, unfollowed, starred, importDate, importAt, history, diff, extras, imports, resets, hidden };

      unfollowed.forEach(u => {
        const itemAcc = u.account || key;
        allUnfollowedMap.set(`${itemAcc}_${u.username}`, { ...u, account: itemAcc });
      });

      starred.forEach(u => {
        const itemAcc = u.account || key;
        allStarredMap.set(`${itemAcc}_${u.username}`, { ...u, account: itemAcc });
      });
    });

    const activeAcc = state.selectedAccountUsername ? state.selectedAccountUsername.toLowerCase() : '_global_';
    (state.starred || []).forEach(u => {
      if (!u.__meta) {
        const itemAcc = u.account || activeAcc;
        if (itemAcc !== DEMO_ID) allStarredMap.set(`${itemAcc}_${u.username}`, { ...u, account: itemAcc });
      }
    });
    (state.unfollowed || []).forEach(u => {
      const itemAcc = u.account || activeAcc;
      if (itemAcc !== DEMO_ID) allUnfollowedMap.set(`${itemAcc}_${u.username}`, { ...u, account: itemAcc });
    });

    const allStarredArray = Array.from(allStarredMap.values());
    const allUnfollowedArray = Array.from(allUnfollowedMap.values());

    storageSet('starred_users', JSON.stringify(allStarredArray));
    storageSet('unfollowed_users', JSON.stringify(allUnfollowedArray));

    const metaHeader = {
      __meta: true,
      instagram_accounts: (state.instagramAccounts || []).filter(acc => !isDemoAccount(acc)),
      // (the demo on screen: the account picked before it — null left every device with none picked)
      selected_account: !state.selectedAccountUsername ? null : (state.selectedAccountUsername.toLowerCase() !== DEMO_ID ? state.selectedAccountUsername : (storageGet('demo_was_selected') || null)), // (no account picked on purpose stays none)
      accounts_data: accountDataMap,
      // This user's settings travel too (nothing is kept on the device).
      prefs: Object.fromEntries(CLOUD_PREFS.map(k => [k, storageGet(k)])) // (a removed one as null, so other devices remove it too)
    };

    const cloudStarred = [metaHeader, ...allStarredArray];

    const savedAt = new Date().toISOString();
    // (what each changed key held as it went up: one changed again while it
    // went is still this device's change, measured from what went)
    const sent = new Map([...touched.keys()].map(k => [k, memoryStore.has(k) ? memoryStore.get(k) : null]));
    const up = supabaseClient
      .from('checker_data')
      .upsert({
        user_id: currentUser.id,
        starred: cloudStarred,
        unfollowed: allUnfollowedArray,
        updated_at: savedAt
      });
    // (the time as the cloud keeps it — one set there on its own is never
    // taken for another device's save)
    const { data: saved, error } = await (up && typeof up.select === 'function' ? up.select('updated_at').maybeSingle() : up);

    if (error) throw error;
    cloudSeenAt = cloudStamp((saved && saved.updated_at) || savedAt);
    sent.forEach((v, k) => { const now = memoryStore.has(k) ? memoryStore.get(k) : null; if (now === v) touched.delete(k); else touched.set(k, v); }); // (what changed since goes up next)
    noteCloudBytes(cloudStarred, allUnfollowedArray);
    dropDeviceCopy(); // the cloud has it all now
    if (storageGet(CLOUD_DIRTY_KEY) === currentUser.id && !hasPendingCloudPush() && gen === cloudChangeGen) {
      storageRemove(CLOUD_DIRTY_KEY);
    }
    cloudRetryDelay = 15000;
    cloudPassRenewed = false;
    tellOtherCopies();
    return true;
  } catch (err) {
    console.error('Error syncing data to Supabase:', err);
    // Its sign-in's pass ran out (the phone asleep past its hour): renewed,
    // and the save sent again at once — as an import's files are. It waited
    // for the next retry and went with the same old pass, again and again.
    const why = String((err && (err.message || err.code)) || err);
    if (!cloudPassRenewed && (/jwt|token|expired|PGRST301/i.test(why) || Number(err && (err.status || err.statusCode)) === 401)) {
      cloudPassRenewed = true; // (once: a pass that can't be renewed goes on to the usual retries)
      try { await supabaseClient.auth.refreshSession(); } catch (e) {}
      clearTimeout(cloudRetryTimer);
      cloudRetryTimer = setTimeout(retryCloudPush, 1000);
      return false;
    }
    retryCloudPushLater();
    return false;
  } finally {
    updateStorageProgressBar();
  }
}

// What the cloud row really holds (every account's lists, history, imports'
// changes, extra lists…): measured from what last went up or came down.
// (only some of the device's lists were counted, the merged ones twice)
let cloudBytes = null; // { uid, n }
function noteCloudBytes(starred, unfollowed) {
  // (measured when it's shown, not here: writing out every list again took
  // ~60ms right after each upload of a big account)
  if (currentUser) cloudBytes = { uid: currentUser.id, starred, unfollowed, n: null };
}
function cloudBytesNow() {
  if (cloudBytes.n === null) {
    cloudBytes.n = JSON.stringify(cloudBytes.starred || []).length + JSON.stringify(cloudBytes.unfollowed || []).length;
    cloudBytes.starred = cloudBytes.unfollowed = null;
  }
  return cloudBytes.n;
}
// Updated once the page is idle (several calls in a row are one update):
// it measures every list, and ran in the middle of each upload and import.
let storageBarQueued = false;
function updateStorageProgressBar() {
  if (storageBarQueued) return;
  storageBarQueued = true;
  const run = () => { storageBarQueued = false; updateStorageProgressBarNow(); };
  if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: 1500 });
  else setTimeout(run, 200);
}
function updateStorageProgressBarNow() {
  const keysToMeasure = [
    'instagram_accounts',
    'selected_instagram_account',
    'unfollowed_users',
    'starred_users',
    'following_users__global_',
    'followers_users__global_',
    'unfollowed_users__global_',
    'starred_users__global_'
  ];
  
  const accounts = JSON.parse(storageGet('instagram_accounts') || '[]');
  accounts.forEach(acc => {
    // If acc is an object (new schema), get originalUsername. Otherwise fallback to acc as string.
    const username = typeof acc === 'object' && acc !== null ? acc.originalUsername : acc;
    if (username) {
      const key = username.toLowerCase();
      keysToMeasure.push(`following_users_${key}`);
      keysToMeasure.push(`followers_users_${key}`);
      keysToMeasure.push(`unfollowed_users_${key}`);
      keysToMeasure.push(`starred_users_${key}`);
    }
  });

  let totalBytes = 0;
  if (cloudBytes && currentUser && cloudBytes.uid === currentUser.id) totalBytes = cloudBytesNow();
  else keysToMeasure.forEach(key => {
    const val = storageGet(key);
    if (val) {
      totalBytes += key.length + val.length;
    }
  });

  const quotaBytes = 5 * 1024 * 1024; // 5 MB LocalStorage / DB safe limit
  const percentage = (totalBytes / quotaBytes) * 100;
  
  const percentageText = `${percentage.toFixed(2)}%`;
  const usedText = totalBytes > 1024 ? `${(totalBytes / 1024).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} kb` : `${fmtNum(totalBytes)} bytes`; // (thousands separated: "1,536.0 kb")

  const percentageEl = document.getElementById('storage-percentage');
  const fillEl = document.getElementById('storage-progress-fill');
  const usedEl = document.getElementById('storage-used-bytes');

  // (counted, as the dashboard's storage figures are: countTo)
  if (percentageEl) { const to = Math.round(percentage * 100); const from = percentageEl._v != null ? percentageEl._v : to; percentageEl._v = to; countTo(percentageEl, from, to, (v) => `${(v / 100).toFixed(2)}%`); }
  if (fillEl) { fillEl.style.width = `${Math.min(percentage, 100)}%`; fillEl.classList.toggle('full', percentage >= 100); } // (full: red, the dashboard's)
  if (usedEl) {
    // (its kb counted too: the figure in a span of its own, built from the words on show)
    let n = usedEl.querySelector(':scope > .used-n');
    const was = !n && /^([\d,]+\.\d) kb used$/.exec(usedEl.textContent);
    if (was) { n = document.createElement('span'); n.className = 'used-n'; n.textContent = was[1]; n._v = Math.round(parseFloat(was[1].replace(/,/g, '')) * 10); usedEl.replaceChildren(n, ' kb used'); }
    const kb = (v) => (v / 10).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
    if (totalBytes > 1024 && n) { const to = Math.round(totalBytes / 102.4), from = n._v; n._v = to; countTo(n, from, to, kb); }
    else swapText(usedEl, `${usedText} used`);
  }
}

// -------------------------------------------------------------
// Settings Management (Inline in Auth Dropdown)
// -------------------------------------------------------------
function initSettings() {
  storageRemove('show_keyboard'); // the keyboard shortcuts setting was removed
  applySettings();
  updateResetReminderUI();
}

function applySettings() {
  // Clean up temporary early settings styles block
  const earlyStyle = document.getElementById('early-settings-style');
  if (earlyStyle) earlyStyle.remove();
}

// -------------------------------------------------------------
// Weekly List Reset Reminder
//
// Anchored to wall-clock time (not a running session timer), so it keeps
// counting down while the user is logged out and reflects the true elapsed
// time whenever they next open the app. The import timestamp is stored per
// Instagram account in localStorage and round-trips through Supabase's
// `accounts_data` meta block (see pushToCloud/pullFromCloud), so it survives
// logout and is restored exactly on the next login.
// -------------------------------------------------------------
const RESET_REMINDER_DAYS = 7;
const RESET_REMINDER_MS = RESET_REMINDER_DAYS * 24 * 60 * 60 * 1000;

function getImportDateKey(accountUsername) {
  const acc = accountUsername ? accountUsername.toLowerCase() : '_global_';
  return `import_date_${acc}`;
}

function recordImportDate(accountUsername) {
  storageSet(getImportDateKey(accountUsername), String(Date.now()));
  updateResetReminderUI();
}

// When the weekly reset is due, each reset button in settings says so (and
// its row turns red) until that list has been reset — or is empty.
const RESET_LISTS = [['unfollowed', 'settings-reset-unfollowed-btn'], ['starred', 'settings-reset-starred-btn']];
const listResetKey = (type) => `list_reset_${type}_${state.selectedAccountUsername ? state.selectedAccountUsername.toLowerCase() : '_global_'}`;
function listNeedsReset(type, dueAt) {
  if (!dueAt || Date.now() < dueAt || !(state[type] || []).length) return false;
  return (parseInt(storageGet(listResetKey(type)) || '0', 10) || 0) < dueAt;
}
function resetStillDue(dueAt) {
  return RESET_LISTS.some(([type]) => listNeedsReset(type, dueAt));
}
function applyResetDue(dueAt) {
  RESET_LISTS.forEach(([type, id]) => {
    const btn = document.getElementById(id);
    if (!btn) return;
    const due = listNeedsReset(type, dueAt);
    btn.classList.toggle('reset-due', due);
    const text = due ? 'reset due' : 'reset';
    swapText(btn, text, { resize: true });
    const row = btn.closest('.setting-item-row');
    if (row) row.classList.toggle('reset-due', due);
  });
}

function updateResetReminderUI() {
  const box = document.getElementById('reset-reminder-box');
  const valueEl = document.getElementById('reset-reminder-value');
  const detailEl = document.getElementById('reset-reminder-detail');
  const fillEl = document.getElementById('reset-reminder-progress-fill');
  if (!box || !valueEl || !detailEl || !fillEl) return;

  const importedAtRaw = storageGet(getImportDateKey(state.selectedAccountUsername));

  // (a date that isn't a number — an odd cloud row — counts as none: it read "NaN days left")
  const importedAtOk = !!importedAtRaw && Number.isFinite(parseInt(importedAtRaw, 10));
  applyResetDue(importedAtOk ? parseInt(importedAtRaw, 10) + RESET_REMINDER_MS : null);

  if (!importedAtOk) {
    box.classList.remove('overdue');
    swapText(valueEl, 'not started');
    swapText(detailEl, ''); // (labels and buttons only: "not started" says it)
    fillEl.style.width = '0%';
    return;
  }

  const importedAt = parseInt(importedAtRaw, 10);
  const now = Date.now();
  // (never more than the week itself: an import made while the device's
  // clock was ahead read "372 days left" once the clock was right)
  const remainingMs = Math.min(RESET_REMINDER_MS, (importedAt + RESET_REMINDER_MS) - now);
  // (with its year when it isn't this one's: "imported september 18" for one
  // over a year old read as this september)
  const importedDate = new Date(importedAt);
  const importedDateText = importedDate.toLocaleDateString('en-US', importedDate.getFullYear() === new Date().getFullYear()
    ? { month: 'long', day: 'numeric' } : { month: 'long', day: 'numeric', year: 'numeric' }).toLowerCase();
  const dayMs = 24 * 60 * 60 * 1000;

  if (remainingMs <= 0 && !resetStillDue(importedAt + RESET_REMINDER_MS)) {
    // Both lists have been reset since it came due: done until the next import.
    box.classList.remove('overdue');
    swapPhrase(valueEl, 'lists reset');
    swapText(detailEl, `imported ${importedDateText}`);
    fillEl.style.width = '100%';
  } else if (remainingMs <= 0) {
    const overdueDays = Math.floor(-remainingMs / dayMs);
    box.classList.add('overdue');
    swapPhrase(valueEl, overdueDays > 0 ? `overdue by ${plural(overdueDays, 'day')}` : 'overdue');
    swapText(detailEl, `imported ${importedDateText}`);
    fillEl.style.width = '100%';
  } else {
    box.classList.remove('overdue');
    // Counted up, as a countdown is (just imported, it said "6 days left"
    // of 7); its last day in hours, its last hour in minutes
    const hourMs = 60 * 60 * 1000;
    // ("1 day" for its last hour of being a day, "1 hour" for its last minute)
    const remainingText = remainingMs > dayMs - hourMs ? plural(Math.ceil(remainingMs / dayMs), 'day')
      : remainingMs > hourMs - 60000 ? plural(Math.ceil(remainingMs / hourMs), 'hour')
      : plural(Math.max(1, Math.ceil(remainingMs / 60000)), 'minute');
    swapPhrase(valueEl, `${remainingText} left`);
    swapText(detailEl, `imported ${importedDateText}`);
    fillEl.style.width = `${Math.min(100, Math.max(0, ((now - importedAt) / RESET_REMINDER_MS) * 100))}%`;
  }
}

// The reminder keeps time while the app stays open (on the home screen it
// can for days): every few minutes, and when the app comes back to the
// front — it used to stay at "3 days left", and its "reset due" buttons
// never came, until something else changed
const keepReminderTime = () => {
  if (document.hidden) return;
  try { updateResetReminderUI(); } catch (e) {}
  try { if (window.igFeatures && window.igFeatures.refreshToolbar) window.igFeatures.refreshToolbar(); } catch (e) {} // (its "import again" pill)
};
setInterval(keepReminderTime, 5 * 60 * 1000);
document.addEventListener('visibilitychange', keepReminderTime);

// -------------------------------------------------------------
// App Initialization
// -------------------------------------------------------------
// The demo chip never outlives the page (see startDemo).
clearDemoData();
if (state.selectedAccountUsername && state.selectedAccountUsername.toLowerCase() === DEMO_ID) state.selectedAccountUsername = null;

document.addEventListener('DOMContentLoaded', () => {
  if ((window.Capacitor && typeof window.Capacitor.isNativePlatform === 'function' && window.Capacitor.isNativePlatform()) || window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true) {
    document.body.classList.add('is-capacitor');
  }
  // (the iPhone app itself — is-capacitor is any installed copy, a computer's too)
  if (window.Capacitor && typeof window.Capacitor.isNativePlatform === 'function' && window.Capacitor.isNativePlatform()) document.body.classList.add('is-native');
  normalizeInstagramAccounts();
  initTheme();
  initSettings();
  setupEventListeners();
  initAuth();
  updateStarredUI();
  // initAuth() -> applyGuestPreviewLock() already set up the guest demo
  // account (and rendered it) when logged out; loadAccountData would
  // immediately overwrite that with the (empty) localStorage data for
  // that username, wiping out the demo unfollower before it's ever seen.
  if (state.selectedAccountUsername === GUEST_PREVIEW_USERNAME || state.selectedAccountUsername === DEMO_ID) {
    // already loaded by applyGuestPreviewLock; nothing to do
  } else if (state.selectedAccountUsername) {
    loadAccountData(state.selectedAccountUsername);
  } else {
    renderAccountChips();
  }
  updateStorageProgressBar();
});

// Prevent wheel pinch-to-zoom and keyboard zoom scaling — except on a Mac,
// where trackpad pinch and Cmd +/-/0 zoom the page as usual. (An iPad also
// reports "Mac" but has touch points; its zoom is the viewport tag's call.)
const IS_MAC = /Mac/i.test(navigator.platform || navigator.userAgent) && !(navigator.maxTouchPoints > 1);
if (!IS_MAC) {
  window.addEventListener('wheel', (e) => {
    if (e.ctrlKey) {
      e.preventDefault();
    }
  }, { passive: false });

  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && (e.key === '+' || e.key === '-' || e.key === '=' || e.key === '0')) {
      e.preventDefault();
    }
  });
}

// -------------------------------------------------------------
// Haptic Feedback (mobile only)
// -------------------------------------------------------------
// navigator.vibrate() only exists on touch-capable browsers (Android Chrome
// and friends) — iOS Safari has no web API for haptics/vibration at all,
// that's an Apple platform restriction with no workaround from a website,
// so this silently no-ops there instead of erroring.
(function initHapticFeedback() {
  const isTouchDevice = ('ontouchstart' in window) || navigator.maxTouchPoints > 0;
  if (!isTouchDevice || typeof navigator.vibrate !== 'function') return;

  const BUTTON_SELECTOR = 'button, [class*="btn"], .account-chip, .switch, .user-row';

  document.addEventListener('click', (e) => {
    const target = e.target.closest(BUTTON_SELECTOR);
    if (!target || target.disabled) return;
    navigator.vibrate(10);
  }, { passive: true });
})();

// A window or menu closed from the keyboard (Escape, Enter on one of its
// buttons) hands the focus back to what opened it: it was dropped to the top
// of the page, and the next Tab started over from the header. Never after a
// tap or click (no outline appears there, and nothing should take focus).
(function returnFocusToOpener() {
  const KINDS = '.modal-overlay, .dropdown-menu, .auth-dropdown';
  let byKey = false;
  let keyAt = 0; // (when the last key was pressed: a window that closes by itself later was not closed by it)
  document.addEventListener('keydown', () => { byKey = true; keyAt = Date.now(); }, true);
  ['pointerdown', 'touchstart'].forEach(type => document.addEventListener(type, () => { byKey = false; }, { capture: true, passive: true }));
  // What had the focus before the one that has it now (a window takes the
  // focus as it opens: its opener is the one before).
  let current = null, before = null;
  document.addEventListener('focusin', (e) => { if (e.target !== current) { before = current; current = e.target; } }, true);
  // (when the focus last went nowhere: what had it long ago didn't open
  // the window that opens now)
  let lostAt = 0;
  document.addEventListener('focusout', (e) => { if (!e.relatedTarget) lostAt = Date.now(); }, true);
  const openers = new WeakMap();
  const has = (value, name) => (` ${value || ''} `).includes(` ${name} `);
  new MutationObserver((records) => {
    records.forEach(({ target: el, oldValue }) => {
      if (!el.matches || !el.matches(KINDS)) return;
      const overlay = el.classList.contains('modal-overlay');
      const opened = overlay ? has(oldValue, 'hidden') && !el.classList.contains('hidden') : !has(oldValue, 'show') && el.classList.contains('show');
      const closed = has(oldValue, 'show') && !el.classList.contains('show');
      if (opened) {
        const active = document.activeElement;
        // (the focused thing, or the one that had the focus until a moment
        // ago — a window's opener blurs itself as it opens. One that lost it
        // earlier is not the opener: a window opened by a click that moves no
        // focus — a script's, or any button's in Safari — and closed with
        // Escape put the focus, ring and all, on whatever was focused last,
        // however long ago)
        const recent = Date.now() - lostAt < 1000;
        const from = [active, recent || (active && active !== document.body) ? current : null, recent || (active && active !== document.body) ? before : null].find(x => x && x !== document.body && x.isConnected && !el.contains(x));
        if (from) openers.set(el, from); else openers.delete(el);
      } else if (closed) {
        const from = openers.get(el);
        openers.delete(el);
        if (!byKey) return;
        // (what opened a window is gone, or goes a moment later — an account deleted from its editor takes its chip
        // with it — or nothing opened it (an import's question): the focus, if it is left on nothing, goes to the
        // import files button beside the chips)
        if (overlay && Date.now() - keyAt < 600) [250, 900].forEach(ms => setTimeout(() => {
          const at = document.activeElement;
          if (at && at !== document.body && at.isConnected && at.getClientRects().length) return;
          if (!byKey || document.querySelector('.modal-overlay.show')) return;
          const next = document.getElementById('btn-add-account');
          if (next && next.getClientRects().length) { try { next.focus({ preventScroll: true }); } catch (e) { /* nothing to focus */ } }
        }, ms));
        if (!from || !from.isConnected || !from.getClientRects().length) return;
        // (the focus already somewhere else on the page: it stays there)
        const active = document.activeElement;
        if (active && active !== document.body && !el.contains(active)) return;
        try { from.focus({ preventScroll: true }); } catch (e) { /* nothing to focus */ }
      }
    });
  }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['class'], attributeOldValue: true });
})();

// Logged out, the settings button is under the landing page's header —
// there but unseen — and took the page's first Tab: out of reach until
// the app is on screen.
(function settingsButtonOnlyInTheApp() {
  const btn = document.getElementById('auth-btn');
  if (!btn) return;
  const sync = () => {
    const out = document.body.classList.contains('auth-logged-out');
    if (out) { if (btn.getAttribute('tabindex') !== '-1') btn.setAttribute('tabindex', '-1'); }
    else if (btn.hasAttribute('tabindex')) btn.removeAttribute('tabindex');
  };
  new MutationObserver(sync).observe(document.body, { attributes: true, attributeFilter: ['class'] });
  sync();
})();

// What a screen reader is told (nothing here changes how the app looks):
// a field's name (its placeholder was all it had), which tab of a bar is
// picked, whether a menu's button has its menu open, a window being a
// window with its title for a name, and the log-in card's messages read out
// as they come. Kept in step as the page changes — a moment after, never
// during a frame of something moving.
(function sayForScreenReaders() {
  const set = (el, name, value) => { if (el.getAttribute(name) !== value) el.setAttribute(name, value); };
  const sync = () => {
    document.querySelectorAll('input[placeholder], textarea[placeholder]').forEach(el => {
      if (el.type === 'hidden' || el.type === 'file' || el.hasAttribute('aria-label') || el.hasAttribute('aria-labelledby')) return;
      if (el.id && document.querySelector(`label[for="${el.id}"]`)) return;
      const words = (el.getAttribute('placeholder') || '').trim();
      if (words) el.setAttribute('aria-label', words);
    });
    // (a switch is named by the words on its row: "auto-open next profile"
    // was read as a bare "checkbox")
    document.querySelectorAll('.setting-item-row .switch input[type="checkbox"]').forEach(el => {
      if (el.hasAttribute('aria-label') || el.hasAttribute('aria-labelledby')) return;
      const label = el.closest('.setting-item-row').querySelector('.setting-label');
      if (label && label.id) el.setAttribute('aria-labelledby', label.id);
      else if (label && label.textContent.trim()) el.setAttribute('aria-label', label.textContent.trim());
    });
    document.querySelectorAll('.instructions-steps-nav').forEach(bar => {
      const tabs = bar.querySelectorAll(':scope > button');
      if (!tabs.length) return;
      set(bar, 'role', 'tablist');
      tabs.forEach(tab => { set(tab, 'role', 'tab'); set(tab, 'aria-selected', tab.classList.contains('active') ? 'true' : 'false'); });
    });
    document.querySelectorAll('.dropdown-menu, .auth-dropdown').forEach(menu => {
      const btn = menu.parentElement && menu.parentElement.querySelector(':scope > button');
      if (!btn) return;
      set(btn, 'aria-haspopup', 'true');
      set(btn, 'aria-expanded', menu.classList.contains('show') ? 'true' : 'false');
    });
    // (which account is on screen: its chip is a button that stays pressed)
    document.querySelectorAll('.account-chip').forEach(chip => set(chip, 'aria-pressed', chip.classList.contains('active') ? 'true' : 'false'));
    // (the love note too: the one window read out as loose words)
    document.querySelectorAll('.modal-overlay, .love-overlay').forEach(overlay => {
      const box = overlay.firstElementChild;
      if (!box) return;
      set(box, 'role', 'dialog');
      set(box, 'aria-modal', 'true');
      const title = box.querySelector('h1, h2, h3, h4, [id$="-title"]');
      const words = title && title.textContent.trim();
      if (words) set(box, 'aria-label', words);
    });
  };
  [['auth-error-msg', 'alert'], ['auth-success-msg', 'status']].forEach(([id, role]) => { const el = document.getElementById(id); if (el) el.setAttribute('role', role); });
  // (only for a change that touches a bar, a menu, a window or a field —
  // a row sliding out or a name gliding changes classes on every frame, and
  // each was answered with a walk of the page — and then only once the
  // browser has a moment to spare, never in a frame of something moving)
  const OURS = '.instructions-steps-nav, .dropdown-menu, .auth-dropdown, .modal-overlay';
  const touches = (r) => {
    const t = r.target;
    if (r.type === 'attributes') {
      // (a class set again as it was — the menus' are, on every action — is no change)
      if (!(t.matches(OURS + ', .account-chip') || (t.parentElement && t.parentElement.matches('.instructions-steps-nav')))) return false;
      const was = ` ${r.oldValue || ''} `, is = t.classList;
      return ['show', 'hidden', 'active'].some(name => was.includes(` ${name} `) !== is.contains(name));
    }
    // (a bar's tabs rebuilt, a window's title set; a menu's own contents — a
    // count ticking in the settings panel — say nothing new)
    if (t.closest && t.closest('.instructions-steps-nav, .modal-overlay')) return true;
    for (const n of r.addedNodes) {
      if (n.nodeType !== 1 || n.classList.contains('user-row') || n.classList.contains('row-exit-spacer')) continue;
      if (n.matches(OURS + ', .account-chip, input, textarea') || n.querySelector(OURS + ', .account-chip, input[placeholder], textarea[placeholder]')) return true;
    }
    return false;
  };
  const idle = typeof requestIdleCallback === 'function' ? (fn) => requestIdleCallback(fn, { timeout: 1000 }) : (fn) => setTimeout(fn, 150);
  let waiting = false;
  const later = (records) => {
    if (waiting || !records.some(touches)) return;
    waiting = true;
    idle(() => { waiting = false; sync(); });
  };
  sync();
  new MutationObserver(later).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'], attributeOldValue: true });
})();
