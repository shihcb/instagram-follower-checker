// -------------------------------------------------------------
// Extra features, layered on top of script.js (loaded after it):
//  - changes since your last import (+ a toast after importing)
//  - how long ago you followed each account, and sort by it
//  - list 3 views: changes, stats with a trend, mutuals, fans, compare,
//  - export (CSV)
//  - undo after unfollowing / starring / removing
//  - select several rows and act on them at once
//  - daily unfollow counter with a warning
//  - re-import reminder, installable app (manifest + service worker)
// Everything reuses the app's own styles and motion: list 3's row slides,
// the popup window style, the instructions tab highlight, list 3 easing.
// -------------------------------------------------------------
(() => {
  const EASE = 'cubic-bezier(0.4, 0, 0.2, 1)';
  // One motion for everything inside list 3's tabs, matched to the tab
  // highlight's glide: the list 3 slide, 450ms (the instructions window's timing).
  const GLIDE = 'cubic-bezier(0.4, 0, 0.2, 1)';
  // Content changing inside a view (an account picked, files imported):
  // the instructions window's own motion — out like it closes, in like it
  // opens: an even 0.45s, fading while sinking 14px and easing to 95%.
  const MODAL_EASE = 'cubic-bezier(0.4, 0, 0.2, 1)';
  const MODAL_OUT = [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(14px) scale(0.95)' }];
  const MODAL_IN = [{ opacity: 0, transform: 'translateY(14px) scale(0.95)' }, { opacity: 1, transform: 'none' }];
  const LEAVE = { duration: 450, easing: MODAL_EASE, fill: 'forwards' };
  const ARRIVE = { duration: 450, easing: GLIDE };
  const SLIDE_X = 24; // tab switches slide sideways
  // Switching tabs: a push, like iOS navigation — the view you leave slides
  // fully out one side while the new one slides in from the other, edge to
  // edge, with a soft fade. The same motion as every tab switcher in the
  // app (script.js: TAB_MOTION, tabSlideOut/In).
  const SWITCH_OUT = { ...TAB_MOTION.in, fill: 'forwards' };
  const slideOut = (el, dx) => tabSlideOut(el, dx);
  const slideIn = (el, dx) => tabSlideIn(el, dx);
  const boxWidth = () => (altView && altView.parentNode ? altView.parentNode.clientWidth : 320);
  const SLIDE_Y = 12; // data changes lift away and settle
  const DAY = 24 * 60 * 60 * 1000;

  // Everything here hooks into the app's own updates (loading your data at
  // log in among them). A mistake in one of these extras must never stop
  // that: it's caught and logged, and the app carries on without it.
  function safe(fn, what) {
    try { return fn(); } catch (err) { console.error(`[features] ${what || 'extra'} failed:`, err); return undefined; }
  }

  const accKey = () => (state.selectedAccountUsername ? state.selectedAccountUsername.toLowerCase() : '_global_');
  const readJSON = (key, fallback) => { try { const v = JSON.parse(storageGet(key) || 'null'); return v == null ? fallback : v; } catch (e) { return fallback; } };
  const writeJSON = (key, value) => storageSet(key, JSON.stringify(value));
  const esc = (v) => escapeHtml(v);
  const byName = (list) => new Map((list || []).map(u => [u.username, u]));

  let sortMode = 'default'; // 'default' | 'oldest' | 'newest'
  sortMode = storageGet('list3_sort') || 'default';

  const timeOf = (u) => {
    if (!u || !u.timestamp) return null;
    const t = new Date(u.timestamp).getTime();
    return Number.isFinite(t) ? t : null;
  };

  // ---------- list 3: sorting ----------
  // Every path that changes list 3 ends in updateResultsUI, so the sort is
  // applied right there.
  const baseUpdateResultsUI = updateResultsUI;
  updateResultsUI = function (opts) {
    safe(() => {
    let list = state.unfollowers;
    if (sortMode !== 'default') {
      const dir = sortMode === 'oldest' ? 1 : -1;
      // (each row's time worked out once, not twice per comparison)
      list = list.map((u, i) => [u, i, timeOf(u)]).sort((a, b) => {
        const ta = a[2], tb = b[2];
        if (ta === null && tb === null) return a[1] - b[1];
        if (ta === null) return 1;
        if (tb === null) return -1;
        return (ta - tb) * dir || a[1] - b[1];
      }).map(x => x[0]);
    }
    state.unfollowers = list;
    }, 'sort');
    safe(refreshUndo, 'undo'); // the steps belong to the account on screen
    safe(refreshSavedImports, 'saved imports');
    safe(refreshDrive, 'google drive');
    // The toolbar first: its reminder pill showing or hiding moves list 3's
    // box, and doing that after the rows were placed left one unanimated.
    safe(refreshToolbar, 'toolbar');
    const result = baseUpdateResultsUI.call(this, opts);
    safe(keepSelection, 'selection');
    safe(refreshToolbar, 'toolbar');
    safe(refreshView, 'view');
    safe(refreshExportCounts, 'export counts');
    safe(() => renderExtras(true), 'extra lists'); // an account picked: its lists
    centerSoon();
    return result;
  };

  // ---------- toast (undo, messages) ----------
  let toastEl = null;
  let toastTimer = null;
  const NO_TOAST = true;
  // A toast already up keeps its place: its words fade across to the new
  // ones (swapText — the bar easing to their width) and its button slides
  // in or out beside them (slideSlot), instead of the bar being rewritten.
  let toastAction = null;
  let toastWork = false; // (its action works where it is: spins, then a check or the X)
  function showToast(message, action, onAction, { tone = '', duration = 6000, work = false } = {}) {
    // (no bar at the bottom in this app — the owner's, Dec 5, 2026: "remove the notification toast on the bottom for igr
    // only"; the dashboard keeps its. Undo stays on the undo button)
    if (NO_TOAST) return;
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.className = 'feature-toast';
      // (its words in a bar of their own, its button in another beside it — a gap between; "undo" as the undo arrow: the
      // dashboard's, Oct 28, 2026)
      toastEl.innerHTML = '<span class="feature-toast-box"><span class="feature-toast-text"><span class="glide-box"><span class="glide-inner"></span></span></span></span><span class="feature-toast-slot" style="width: 0px; opacity: 0" inert><span class="feature-toast-box feature-toast-act"><button class="feature-toast-btn"></button></span></span>';
      toastEl._slot = toastEl.querySelector('.feature-toast-slot');
      toastEl._slot._shown = false;
      toastEl.querySelector('.feature-toast-btn').addEventListener('click', (e) => {
        e.stopPropagation();
        const run = toastAction;
        // (a retry that works where it is — the dashboard's bar: its button
        // spins after its words, then a check and the bar goes, or the X and
        // the bar stays to try again — never another bar saying it's done)
        if (run && toastWork) {
          const b = e.currentTarget;
          if (b.classList.contains('at-work')) return;
          clearTimeout(toastTimer);
          const gen = toastEl._gen;
          b.classList.add('at-work'); spinIn(b);
          Promise.resolve().then(run).then(ok => ok !== false, () => false).then(ok => {
            // (another toast up meanwhile: it's left as it is)
            if (toastEl._gen !== gen) return;
            b.classList.remove('at-work'); spinOut(b);
            setTimeout(() => {
              if (toastEl._gen !== gen) return;
              doneMark(b, ok ? 'ok' : 'x', ok ? 1200 : 2600);
              clearTimeout(toastTimer);
              toastTimer = setTimeout(hideToast, ok ? 1600 + ROW_MOTION_MS : 10000);
            }, canAnimate(b) ? ROW_MOTION_MS : 0);
          });
          return;
        }
        toastAction = null;
        hideToast();
        if (run) run();
      });
      document.body.appendChild(toastEl);
    }
    clearTimeout(toastTimer);
    toastEl._gen = (toastEl._gen || 0) + 1;
    const up = toastEl.classList.contains('show');
    // (one line, never wrapped nor cut short with "…": words too long for it glide — the dashboard's, Oct 28, 2026)
    const text = toastEl.querySelector('.feature-toast-text .glide-inner');
    const btn = toastEl.querySelector('.feature-toast-btn');
    if (btn.classList.contains('at-work')) { btn.classList.remove('at-work'); spinOut(btn); } // (a retry still going: this toast's button works)
    toastEl.classList.toggle('warn', tone === 'warn');
    toastEl.classList.toggle('no-action', !action);
    toastAction = action ? onAction : null;
    toastWork = !!(action && work);
    if (up) {
      swapText(text, message, { resize: true });
      if (action === 'undo') toastIcon(btn); else if (action) { btn.classList.remove('icon'); btn.removeAttribute('aria-label'); swapText(btn, action, { resize: true }); }
      toastSlot(toastEl._slot, !!action);
    } else {
      text.textContent = message;
      if (action === 'undo') toastIcon(btn); else if (action) { btn.classList.remove('icon'); btn.removeAttribute('aria-label'); btn.textContent = action; }
      // (a toast coming up: its button just there, the bar coming in with it)
      const slot = toastEl._slot;
      if (slot._slide) { slot._slide.cancel(); slot._slide = null; }
      slot._shown = !!action;
      slot.inert = !action;
      slot.style.width = action ? '' : '0px';
      slot.style.opacity = action ? '' : '0';
      slot.style.overflow = action ? 'visible' : '';
      void toastEl.offsetWidth;
      toastEl.inert = false;
      toastEl.classList.add('show');
    }
    toastTimer = setTimeout(hideToast, duration);
    const glide = toastEl.querySelector('.feature-toast-text .glide-box');
    requestAnimationFrame(() => measureGlide(glide));
    if (up) setTimeout(() => measureGlide(glide), ROW_MOTION_MS + 20); // (once new words have faded across)
  }
  // the undo arrow (list 3's undo button's) in place of the word "undo"
  function toastIcon(btn) {
    btn.classList.add('icon');
    btn.setAttribute('aria-label', 'undo');
    btn.innerHTML = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 14L4 9l5-5"></path><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"></path></svg>';
  }
  // (its button's bar: cut to its room only while it slides in or out — open, its shadow shown whole)
  function toastSlot(slot, show) {
    slot.style.overflow = '';
    slideSlot(slot, show);
    clearTimeout(slot._open);
    if (show) slot._open = setTimeout(() => { if (slot._shown) slot.style.overflow = 'visible'; }, canAnimate(slot) ? ROW_MOTION_MS : 0);
  }
  function hideToast() {
    clearTimeout(toastTimer);
    toastAction = null; // (its button, hidden, still ran it from the keyboard)
    toastWork = false;
    if (toastEl) { toastEl.classList.remove('show'); toastEl.inert = true; }
  }

  // ---------- undo ----------
  // A snapshot of the lists from just before an action; undo puts them
  // back and list 3 / the submenus animate the change back like any other.
  function snapshot() {
    return {
      acc: accKey(),
      following: state.following.slice(),
      unfollowed: state.unfollowed.slice(),
      starred: state.starred.slice(),
      dismissed: storageGet(dismissedKey())
    };
  }
  function restore(snap) {
    if (snap.acc !== accKey()) return;
    if (snap.cleared) { restoreClearedList(snap); return; }
    if (snap.extraRemoved) {
      // (a ✕ in pending requests, close friends, blocked or restricted: that one back where it was)
      const { kind, user, at } = snap.extraRemoved;
      const lists = readExtraLists(state.selectedAccountUsername);
      const list = Array.isArray(lists[kind]) ? lists[kind].slice() : [];
      if (!list.some(u => u.username === user.username)) list.splice(Math.min(at, list.length), 0, user);
      lists[kind] = list;
      writeExtraLists(state.selectedAccountUsername, lists);
      pushToCloud();
      safe(() => renderExtras(true), 'extra lists');
      return;
    }
    if (snap.pending) {
      // Only what the action changed: a request it took out comes back, one
      // it put back (starred / unfollowed again) goes — put back whole, it
      // undid requests taken off since (✕) too
      const lists = readExtraLists(state.selectedAccountUsername);
      const moved = new Set([...snap.starred, ...snap.unfollowed].map(u => u.username)); // (starred / unfollowed again by the undo)
      const movedNow = new Set([...state.starred, ...state.unfollowed].map(u => u.username)); // (where the action put them)
      const kept = (lists.pending || []).filter(u => !moved.has(u.username));
      const have = new Set(kept.map(u => u.username));
      const back = snap.pending.filter(u => !have.has(u.username) && !moved.has(u.username) && movedNow.has(u.username));
      // (each back where it was — as list 3's undo puts a row back, and a ✕'s
      // undo here: a starred or unfollowed request came back at the end)
      const backNames = new Set(back.map(u => u.username)), wasThere = new Set(snap.pending.map(u => u.username));
      const keptBy = new Map(kept.map(u => [u.username, u]));
      lists.pending = [...kept.filter(u => !wasThere.has(u.username)),
        ...snap.pending.filter(u => keptBy.has(u.username) || backNames.has(u.username)).map(u => keptBy.get(u.username) || u)];
      writeExtraLists(state.selectedAccountUsername, lists);
      safe(() => renderExtras(true), 'extra lists');
    }
    // List 2 is only given back what the action took out of it (an old
    // pending request unfollowed): put back whole, it undid every edit made
    // to list 2 since — names added there were lost.
    const now = new Set(state.following.map(u => u.username));
    const back = snap.following.filter(u => u.isPendingRequest && !now.has(u.username));
    if (back.length) {
      state.following = [...state.following, ...back];
      setListBox('following', state.following);
      updateListUI('following');
    }
    if (snap.after) {
      // Only what this step changed: the lists as they were (whole) put
      // back what was done since without a step of its own too — auto-open's
      // unfollows, a reset in settings
      const keyOf = (u) => `${u.account || ''}|${u.username}`;
      const revert = (before, after, now, keyFn) => {
        const b = new Set(before.map(keyFn)), a = new Set(after.map(keyFn));
        const kept = now.filter(u => !(a.has(keyFn(u)) && !b.has(keyFn(u))));
        const have = new Set(kept.map(keyFn));
        // (each one that comes back goes where it was — after the one it
        // followed then, else before the one it came before: put at the end,
        // an unstar or a remove undone moved it to the bottom of its menu)
        const out = kept.slice();
        before.forEach((u, i) => {
          const k = keyFn(u);
          if (a.has(k) || have.has(k)) return;
          let at = -1;
          for (let j = i - 1; j >= 0 && at < 0; j--) { const x = out.findIndex(v => keyFn(v) === keyFn(before[j])); if (x >= 0) at = x + 1; }
          for (let j = i + 1; j < before.length && at < 0; j++) { const x = out.findIndex(v => keyFn(v) === keyFn(before[j])); if (x >= 0) at = x; }
          out.splice(at < 0 ? out.length : at, 0, u);
          have.add(k);
        });
        return out;
      };
      state.unfollowed = revert(snap.unfollowed, snap.after.unfollowed, state.unfollowed, keyOf);
      state.starred = revert(snap.starred, snap.after.starred, state.starred, keyOf);
      const list = (v) => { try { const x = JSON.parse(v || '[]'); return Array.isArray(x) ? x : []; } catch (e) { return []; } };
      const hidden = revert(list(snap.dismissed), list(snap.after.dismissed), list(storageGet(dismissedKey())), x => String(x));
      if (hidden.length) storageSet(dismissedKey(), JSON.stringify(hidden)); else storageRemove(dismissedKey());
    } else {
      state.unfollowed = snap.unfollowed;
      state.starred = snap.starred;
      if (snap.dismissed == null) storageRemove(dismissedKey()); else storageSet(dismissedKey(), snap.dismissed);
    }
    saveCurrentAccountData();
    calculateUnfollowers({ animate: true });
    updateUnfollowedUI();
    updateStarredUI();
  }
  // The undo button (right of list 3's info button) lights up once the
  // action's slide has finished (its completion updates the lists) and
  // undoes the latest action.
  // A stack: each tap undoes one more action, back until there's none left
  // (up to 50, for the account on screen).
  const undoStack = [];
  let undoBtn = null;
  const undoable = () => undoStack.filter(x => x.snap.acc === accKey());
  function refreshUndo() {
    const list = undoable();
    setUndoReady(list.length > 0);
    if (undoBtn && list.length) undoBtn.title = `undo ${list[list.length - 1].message}${list.length > 1 ? ` · ${list.length} steps` : ''}`;
  }
  let offersPending = 0; // (steps not on the stack yet: an undo waits for them)
  function offerUndo(snap, message) {
    offersPending++;
    setTimeout(() => {
      offersPending--;
      // (what it changed, for the undo: the lists once its slide is done)
      if (snap.unfollowed && !snap.cleared && !snap.extraRemoved) {
        if (snap.acc === accKey()) snap.after = { unfollowed: state.unfollowed.slice(), starred: state.starred.slice(), dismissed: storageGet(dismissedKey()) };
        else {
          // (another account picked meanwhile: its saved lists — without
          // them the undo put whole old lists back)
          const read = (k) => { try { const x = JSON.parse(storageGet(k) || '[]'); return Array.isArray(x) ? x : []; } catch (e) { return []; } };
          snap.after = { unfollowed: read(`unfollowed_users_${snap.acc}`), starred: read(`starred_users_${snap.acc}`), dismissed: storageGet(`hidden_users_${snap.acc}`) };
        }
      }
      undoStack.push({ snap, message });
      if (undoStack.length > 50) undoStack.shift();
      refreshUndo();
      // (Reduce Motion: no slide to wait for — the row was gone at once and
      // the undo button stayed dim for half a second more)
    }, (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : ROW_MOTION_MS) + 60);
  }
  function setUndoReady(ready) {
    if (!undoBtn) return;
    undoBtn.classList.toggle('ready', ready);
    undoBtn.setAttribute('aria-disabled', ready ? 'false' : 'true');
    if (!ready) undoBtn.title = 'nothing to undo';
    // (no pop: the financial dashboard's ready states only change colour)
  }
  // An open unfollowed/starred submenu closes first (its usual close
  // animation), and the undo plays out once it's gone. Undos tapped while
  // it's closing wait their turn, in order.
  let undoQueue = null;
  function afterSubmenusClose(fn) {
    if (undoQueue) { undoQueue.push(fn); return; }
    const open = [['list-unfollowed', 'toggle-preview-unfollowed'], ['list-starred', 'toggle-preview-starred']]
      .map(([list, toggle]) => [document.getElementById(list), document.getElementById(toggle)])
      .filter(([list]) => list && list.classList.contains('show'));
    if (!open.length) { fn(); return; }
    undoQueue = [fn];
    let done = false;
    const run = () => {
      if (done) return;
      done = true;
      const queued = undoQueue;
      undoQueue = null;
      queued.forEach(f => f());
    };
    open.forEach(([list, toggle]) => {
      list.addEventListener('transitionend', function onEnd(ev) {
        if (ev.target !== list || ev.propertyName !== 'opacity') return;
        list.removeEventListener('transitionend', onEnd);
        run();
      });
      list.classList.remove('show');
      if (toggle) toggle.classList.remove('active');
    });
    setTimeout(run, 700); // no transitionend (reduced motion, hidden tab)
  }

  function buildUndoButton() {
    const info = document.getElementById('btn-instructions-info');
    if (!info || document.getElementById('btn-undo')) return;
    undoBtn = info.cloneNode(false);
    undoBtn.id = 'btn-undo';
    undoBtn.classList.add('undo-btn');
    undoBtn.setAttribute('aria-label', 'undo');
    undoBtn.innerHTML = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 14L4 9l5-5"></path><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"></path></svg>';
    info.parentNode.insertBefore(undoBtn, info.nextSibling);
    undoBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      // A row still sliding out: the undo waits for it (its slide finishing
      // took it out of the restored list 3), then runs — the tap is kept
      // (and a step just taken, not on the stack yet — a select bar's rows
      // don't count as sliding out: the step before it was undone instead)
      // (every tap kept, in turn: only the first of several quick ones was)
      const busy = () => offersPending > 0 || (typeof rowExitsInFlight !== 'undefined' && rowExitsInFlight > 0);
      if (busy() || undoBtn._queued) {
        afterSubmenusClose(() => {}); // (an open menu starts closing at the tap: it stayed up a second while the undo waited)
        undoBtn._queued = (undoBtn._queued || 0) + 1;
        if (!undoBtn._waiting) {
          undoBtn._waiting = true;
          const wait = () => {
            if (busy()) { setTimeout(wait, 50); return; }
            undoBtn._queued--;
            undoOnce();
            if (undoBtn._queued > 0) setTimeout(wait, 50); else undoBtn._waiting = false;
          };
          setTimeout(wait, 50);
        }
        return;
      }
      undoOnce();
    });
    function undoOnce() {
      for (let i = undoStack.length - 1; i >= 0; i--) {
        if (undoStack[i].snap.acc !== accKey()) continue;
        const [{ snap }] = undoStack.splice(i, 1);
        afterSubmenusClose(() => restore(snap));
        refreshUndo();
        return;
      }
      afterSubmenusClose(() => {}); // (nothing to undo: a menu still closes)
      refreshUndo();
    }
    setUndoReady(false);
  }

  const ACTIONS = [
    ['#list-unfollowers .action-star', 'starred'],
    ['#list-unfollowers .action-delete', 'unfollowed'],
    ['#list-unfollowers .action-dismiss', 'removed from list 3'],
    ['#list-unfollowed .star-unfollowed-btn', 'starred'],
    ['#list-unfollowed .remove-unfollowed-btn', 'moved back to list 3'],
    ['#list-starred .unstar-btn', 'unstarred'],
    ['#list-starred .unfollow-starred-btn', 'unfollowed'],
    ['#list-starred .remove-unfollowed-btn', 'moved back to list 3'],
  ];
  // (while an import runs, list 3 still shows the account before it for a moment: a star or unfollow tapped there went
  // to the account being imported — none until its own rows are in)
  document.addEventListener('click', (e) => {
    if (typeof importsRunning !== 'undefined' && importsRunning > 0 && e.target.closest('#list-unfollowers .user-row') && !e.target.closest('a[href]')) { e.stopPropagation(); e.preventDefault(); }
  }, true);
  document.addEventListener('click', (e) => {
    if (e.target.closest('.row-select-bar')) return;
    // A tap that only closes an open menu does nothing to the row under it
    // (script.js stops it): no step either. (Its listener runs first and has
    // closed the menu already: it marks the tap.)
    const MENUS = '#list-unfollowed, #list-starred, #add-account-dropdown-menu';
    if (e.menuCloseOnly || (document.querySelector(`:is(${MENUS}).show`) && !e.target.closest(MENUS))) return;
    for (const [sel, verb] of ACTIONS) {
      // (select mode: list 3's taps pick rows — the menus' buttons still act, and get their step)
      if (selectMode && sel.startsWith('#list-unfollowers')) continue;
      const btn = e.target.closest(sel);
      if (btn) {
        // The row, not the button (submenu buttons carry the username too).
        const row = btn.closest('.user-row, .parsed-item') || btn.closest('[data-username]');
        if (row && row.classList.contains('username-exit')) return;
        const name = row ? row.querySelector('.user-link, .parsed-username') : null;
        // (the pending list too: taken out of starred / unfollowed, a former
        // pending request goes back to it — undone, it was in both)
        offerUndo({ ...snapshot(), pending: (readExtraLists(state.selectedAccountUsername).pending || []).slice() }, `${name ? name.textContent.trim() : 'account'} ${verb}`);
        return;
      }
    }
    // A plain tap on a list 3 row opens the profile and unfollows it.
    const row = e.target.closest('#list-unfollowers .user-row');
    // (not from the star rightwards, off the buttons: script.js ignores those taps)
    const star = row ? row.querySelector('.action-star') : null;
    const offButtons = star && e.clientX >= star.getBoundingClientRect().left;
    if (!selectMode && row && !offButtons && !row.classList.contains('username-exit') && !e.target.closest('.action-arrow, .user-row-actions')) {
      const name = row.querySelector('.user-link');
      offerUndo(snapshot(), `${name ? name.textContent.trim() : 'account'} unfollowed`);
    }
  }, true);

  // Clearing list 1 or 2 can be undone too: the list's text comes back
  // exactly as it was (the undo button, or the toast's undo).
  function restoreClearedList(snap) {
    const kind = snap.cleared;
    const ta = kind === 'following' ? elements.inputFollowing : elements.inputFollowers;
    flushListInputs();
    // (with what's been typed since: the old list put back alone lost it)
    const had = new Set(snap.list.map(u => u.username));
    const list = [...snap.list, ...(state[kind] || []).filter(u => !had.has(u.username))];
    state[kind] = list;
    // (from the list, not the box's text then: cleared mid-search, that was
    // only the matches, and the next edit kept just those)
    setListBox(kind, list);
    updateListUI(kind);
    saveCurrentAccountData();
    calculateUnfollowers({ animate: true });
  }
  [['following', 'clear-following', 'list 2'], ['followers', 'clear-followers', 'list 1']].forEach(([kind, id, label]) => {
    const btn = document.getElementById(id);
    if (!btn) return;
    btn.addEventListener('click', () => {
      const ta = kind === 'following' ? elements.inputFollowing : elements.inputFollowers;
      // (by the list as well as the box: a search with no matches empties the box, and the clear went with no undo)
      if (!ta) return;
      flushListInputs(); // (first: a box just emptied by hand still had its names in the list, and "cleared · undo" came for nothing)
      if (ta.value.trim() === '' && !(state[kind] || []).length) return;
      const entry = { snap: { acc: accKey(), cleared: kind, list: state[kind].slice() }, message: `${label} cleared` };
      // After the text has faded out (smoothClearTextarea, ROW_MOTION_MS).
      // (an undo tapped meanwhile waits for this step — it undid the one before: offersPending)
      offersPending++;
      setTimeout(() => {
        offersPending--;
        // (only once it really was cleared: another account picked while it
        // faded stops the clear, and "list cleared · undo" showed all the same)
        if (accKey() !== entry.snap.acc || state[kind].length) return;
        undoStack.push(entry);
        if (undoStack.length > 50) undoStack.shift();
        refreshUndo();
        showToast(`${label} cleared`, 'undo', () => {
          const i = undoStack.indexOf(entry);
          if (i < 0) return; // already undone with the undo button
          if (entry.snap.acc !== accKey()) return; // (another account on: kept for its own undo button)
          undoStack.splice(i, 1);
          refreshUndo();
          afterSubmenusClose(() => restore(entry.snap));
        });
      }, ROW_MOTION_MS + 40);
    }, true);
  });

  // An account's undo steps gone (new lists imported: they'd put back the
  // ones from before — pending requests too, from an import of just those)
  function dropUndo(accountUsername, { listsOnly = false } = {}) {
    const k = accountUsername ? String(accountUsername).toLowerCase() : '_global_';
    // (listsOnly, a reset: a cleared list 1 or 2, a ✕ in pending requests — their
    // steps hold the only copy — stay)
    for (let i = undoStack.length - 1; i >= 0; i--) if (undoStack[i].snap.acc === k && !(listsOnly && (undoStack[i].snap.cleared || undoStack[i].snap.extraRemoved))) undoStack.splice(i, 1);
    safe(refreshUndo, 'undo');
  }

  // ---------- import history & changes ----------
  // At the end of every import (recordImportDate), compare the new lists
  // with the previous import's and keep the result.
  const baseRecordImportDate = recordImportDate;
  recordImportDate = function (accountUsername) {
    const result = baseRecordImportDate.call(this, accountUsername);
    // How new the account's lists are: an export from google drive is as
    // new as the day it was made (the reset reminder still counts from now).
    storageSet(dataDateKey(accountUsername), String(now()));
    safe(() => recordChanges(accountUsername), 'import history');
    // New lists in: the account's undo steps would put back lists from
    // before them (the old following beside the new followers), so they go.
    dropUndo(accountUsername);
    // (the lists were drawn before this import's changes and date were kept:
    // an open changes view and "import again" stayed as they were)
    if (!driveSync) { safe(refreshView, 'view'); safe(refreshToolbar, 'toolbar'); } // (a google drive sync: once, at its end)
    return result;
  };
  // The account chips redrawn (an account renamed, deleted or added): compare
  // lists the accounts, so it's drawn again — it kept offering, and
  // comparing, an account that had just been deleted or renamed.
  const baseRenderAccountChips = renderAccountChips;
  renderAccountChips = function () {
    const result = baseRenderAccountChips.apply(this, arguments);
    if (currentView === 'compare') safe(refreshView, 'view');
    return result;
  };
  // While a google drive sync runs, the reset reminder and its buttons stay
  // as they are (they flickered as it went from import to import, and from
  // account to account); they're brought up to date once, when it's done.
  const baseUpdateResetReminderUI = updateResetReminderUI;
  updateResetReminderUI = function () {
    if (driveSync) return undefined;
    return baseUpdateResetReminderUI.apply(this, arguments);
  };
  // An import's date: now, or (google drive) the export's own.
  let importAt = null;
  const dataDateKey = (accountUsername) => `import_at_${accountUsername ? accountUsername.toLowerCase() : '_global_'}`;
  const now = () => importAt || Date.now();
  let driveSync = null; // a google drive sync running: { diffs, unsaved, why }
  const savesRunning = new Set(); // imports' files on their way to the cloud
  const diffTotal = (d) => d ? d.lostFollowers.length + d.newFollowers.length + d.stoppedFollowing.length + d.startedFollowing.length : 0;
  function openChanges(diff, key) {
    // (the account the changes are of: another picked since the toast came
    // up, "view" opened that one's changes on this one's tab)
    if (key && key !== accKey()) {
      // (not mid-import: the rest of it went into the account picked)
      if (accountsBusy()) { sayAccountsBusy(); return; }
      const acc = state.instagramAccounts.find(a => a.originalUsername.toLowerCase() === key);
      if (!acc) return;
      ensureAccountSelected(acc.originalUsername);
    }
    // (opened on a tab that has something: it opened on "unfollowed
    // you" whatever came, "no one unfollowed you" for new followers)
    const keys = { lost: 'lostFollowers', new: 'newFollowers', stopped: 'stoppedFollowing', started: 'startedFollowing' };
    const first = Object.keys(keys).find(k => (diff[keys[k]] || []).length);
    // (on a phone, list 3 — the changes are there — comes up first; straight
    // away, not through the switchers' gate: there only the last waiting
    // switch counts, and the list's or the tab's was dropped for the view's)
    if (phoneLayout.matches) showMobileListNow('unfollowers');
    if (first && currentView === 'changes') showAltSub(first);
    else { if (first) subTab.changes = first; showView('changes'); }
    viewNav && window.glideIntoView(viewNav);
  }
  function recordChanges(accountUsername) {
    const key = accountUsername ? accountUsername.toLowerCase() : '_global_';
    if (key === DEMO_ID) return;
    const history = readJSON(`import_history_${key}`, []);
    const prev = history[history.length - 1];
    const following = state.following.map(u => u.username);
    const followers = state.followers.map(u => u.username);
    const unfollowers = state.unfollowers.length;
    // (a list this import had, or one kept from an earlier one; one never in any import is empty and not a 0)
    const lastSides = typeof lastImportSides !== 'undefined' ? lastImportSides : null;
    const has = (h, k, list) => (h[`has${k}`] !== undefined ? !!h[`has${k}`] : (list || []).length > 0);
    // (a list this import had, or one kept from before that still has names; a list not in it and empty — cleared by
    // hand — is no list, never a drop to 0)
    const sides = {
      F: !!((lastSides && lastSides.following) || following.length),
      R: !!((lastSides && lastSides.followers) || followers.length),
    };
    // (compared only when this very import had it: list 1 cleared, then only following.json imported, called every
    // follower "unfollowed you")
    const inThis = { F: lastSides ? !!lastSides.following : following.length > 0, R: lastSides ? !!lastSides.followers : followers.length > 0 };
    let diff = null;
    if (prev && prev.followingList) {
      const pf = new Set(prev.followingList), pr = new Set(prev.followersList);
      const nf = new Set(following), nr = new Set(followers);
      // A side is only compared when both imports had it (only following.json,
      // then only followers.json: every follower was "new") — by what was in
      // them, not by a count above 0: a list that really dropped to 0 (every
      // follower gone) said "no changes since your last import"
      const hadF = has(prev, 'F', prev.followingList) && inThis.F;
      const hadR = has(prev, 'R', prev.followersList) && inThis.R;
      diff = {
        date: now(),
        since: prev.date,
        lostFollowers: hadR ? prev.followersList.filter(n => !nr.has(n)) : [],
        newFollowers: hadR ? followers.filter(n => !pr.has(n)) : [],
        stoppedFollowing: hadF ? prev.followingList.filter(n => !nf.has(n)) : [],
        startedFollowing: hadF ? following.filter(n => !pf.has(n)) : []
      };
      writeJSON(`import_diff_${key}`, diff);
      const total = diffTotal(diff);
      // A google drive sync keeps each account's latest for its own toast at
      // the end (it added up every import's, while the view shows only the
      // last one — and only the account on screen's)
      if (driveSync) driveSync.diffs[key] = diff;
      else setTimeout(() => showToast(total ? `${fmtNum(total)} change${total === 1 ? '' : 's'} since your last import` : 'no changes since your last import',
        total ? 'view' : null, () => openChanges(diff, key)), 900);
    }
    // Full lists only for the latest import (for the next comparison);
    // counts for the trend.
    history.forEach(h => { delete h.followingList; delete h.followersList; });
    history.push({ date: now(), following: following.length, followers: followers.length, unfollowers, followingList: following, followersList: followers, hasF: sides.F, hasR: sides.R });
    writeJSON(`import_history_${key}`, history.slice(-24));
    safe(() => {
      const saving = saveImport(key, diff).catch(err => console.error('[features] saved imports failed:', err))
        .finally(() => savesRunning.delete(saving));
      savesRunning.add(saving);
    }, 'saved imports');
  }

  // ---------- saved imports ----------
  // Every import is logged with what changed since the one before. The
  // uploaded files themselves are kept (on this device, in IndexedDB — far
  // too big for the 5 mb cloud) for the first import, every 5th import and
  // the latest one; an import in between keeps only its changes once a
  // newer one comes in. Settings shows how close the next full save is,
  // and tapping it lists every import to download: the files as a zip, or
  // just the changes as a spreadsheet.
  const FULL_EVERY = 5;
  const logKey = (key) => `import_log_${key}`;
  // The uploaded files live in the cloud (Supabase Storage, bucket
  // "imports", one zip per import under the user's own folder) — never kept
  // on the device, so every device and the home-screen app see the same.
  const BUCKET = 'imports';
  const canCloud = () => !!(supabaseClient && supabaseClient.storage && currentUser);
  // (and this user's log down from the cloud: numbered before it came, an
  // import went up as import-1.zip over the cloud's own first one)
  const cloudLoaded = () => canCloud() && cloudReady && !cloudPulling;
  // The user's folder is the one logged in when the upload began: read on
  // each try, it threw once logged out — and went into another person's
  // folder if they logged in meanwhile.
  // (a zip is named by its import's date — numbers change when two devices'
// imports are merged, and two imports at once both went up as the same
// number, the second over the first; older zips keep their number's name)
const zipName = (ref) => (ref && typeof ref === 'object') ? (ref.zip === 't' && ref.date ? `import-t${ref.date}.zip` : `import-${ref.n}.zip`) : `import-${ref}.zip`;
  const cloudPath = (key, ref, uid = currentUser && currentUser.id) => `${uid}/${key}/${zipName(ref)}`;
  // One upload at a time (a google drive sync imports several in a row,
  // and they all went up at once), each tried again up to 3 times when the
  // connection dropped or the log-in's pass ran out (it's renewed first).
  // A file request that hasn't answered in time counts as failed ("timed
  // out": tried again as a dropped connection is) — at most ten minutes.
  const timeLimit = (request, ms) => { let timer; return Promise.race([request, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timed out')), Math.min(ms, 10 * 60 * 1000)); })]).finally(() => clearTimeout(timer)); };
  let uploadChain = Promise.resolve();
  function cloudPut(key, ref, blob, uid = currentUser && currentUser.id) {
    const run = uploadChain.then(() => cloudPutNow(key, ref, blob, uid));
    uploadChain = run.catch(() => {});
    return run;
  }
  async function cloudPutNow(key, ref, blob, uid) {
    for (let attempt = 1; ; attempt++) {
      if (!uid || !currentUser || currentUser.id !== uid) throw new Error('logged out');
      let error;
      // (one the cloud never answers — the connection stalled — gives up
      // and is tried again: it waited for ever, every upload after it queued
      // behind it, and none of those imports' files were ever saved)
      try { ({ error } = await timeLimit(supabaseClient.storage.from(BUCKET).upload(cloudPath(key, ref, uid), blob, { upsert: true, contentType: 'application/zip' }), 60000 + Math.round(((blob && blob.size) || 0) / 1024) * 50)); } catch (err) { error = err; }
      if (!error) return;
      const msg = String(error.message || error.error || error);
      const expired = /jwt|token|expired|exp"? claim/i.test(msg);
      const dropped = /failed to fetch|network|load failed|timed? ?out/i.test(msg) || Number(error.status || error.statusCode) >= 500;
      if (attempt >= 3 || !(expired || dropped)) throw error;
      if (expired) { try { await supabaseClient.auth.refreshSession(); } catch (e) {} }
      await new Promise(resolve => setTimeout(resolve, attempt * 2000));
    }
  }
  async function cloudGet(key, ref) {
    const { data, error } = await timeLimit(supabaseClient.storage.from(BUCKET).download(cloudPath(key, ref)), 5 * 60 * 1000); // (a big zip on a slow line takes minutes: two were too few)
    if (error) throw error;
    return data;
  }
  async function cloudDel(key, ref) {
    const { error } = await timeLimit(supabaseClient.storage.from(BUCKET).remove([cloudPath(key, ref)]), 30000);
    if (error) throw error;
  }
  const isFullSave = (n) => n === 1 || n % FULL_EVERY === 0;
  async function saveImport(key, diff) {
    const log = readJSON(logKey(key), []);
    const prev = log[log.length - 1];
    const n = (prev ? prev.n : 0) + 1;
    const entry = {
      n, date: now(), full: isFullSave(n), files: false,
      following: state.following.length, followers: state.followers.length,
      changes: diff ? { lost: diff.lostFollowers, gained: diff.newFollowers, stopped: diff.stoppedFollowing, started: diff.startedFollowing } : null
    };
    log.push(entry);
    writeJSON(logKey(key), log);
    refreshSavedImports();
    pushToCloud();
    const files = (typeof lastImportFiles !== 'undefined' ? lastImportFiles : []) || [];
    if (!files.length) return;
    // (a whole export's files in a folder in the zip: uploaded again, it's
    // taken as whole; single files' flat, so it isn't)
    const whole = typeof lastImportWhole !== 'undefined' && lastImportWhole;
    const stored = await Promise.all(files.map(async file => { const rel = file.webkitRelativePath || file.name; return { name: whole && !rel.includes('/') ? `export/${rel}` : rel, data: await file.arrayBuffer() }; }));
    // (its account named in it, as instagram's own profile file does: single
    // files' zip uploaded again asked "which account is this?" with the one
    // on screen filled in, and went into it)
    if (key !== '_global_' && !files.some(f => isInfoFile(f.name))) {
      const info = JSON.stringify({ profile_user: [{ string_map_data: { Username: { value: key } } }] });
      stored.push({ name: whole ? 'export/personal_information.json' : 'personal_information.json', data: new TextEncoder().encode(info).buffer });
    }
    if (!cloudLoaded()) {
      // Kept here until you log in, or this user's log has come down from
      // the cloud (moveLocalFilesToCloud uploads them then, under the number
      // the log gives them).
      await keepOnDevice(key, n, stored, undefined, entry.date).catch(err => console.error('[features] keeping the import files failed:', err));
      if (!canCloud()) showToast('log in to save this import’s files');
      return;
    }
    await uploadImport(key, n, stored, entry.date);
  }
  // Uploads an import's zip. If it fails, the files are kept on this device
  // (the same IndexedDB store older versions used) until they're up: "retry"
  // tries again now, and the next time the app opens they go up on their own
  // (moveLocalFilesToCloud) — the latest import's files are never lost.
  async function uploadImport(key, n, stored, date) {
    const uid = currentUser && currentUser.id;
    // Kept here first, until they're up (dropFromDevice below): the app
    // closed or reloaded while they were on their way left the import
    // listed with no files, for good — they were kept only after a failure.
    // (waited for 3s at most: a device whose storage never answers held the upload back for good)
    await Promise.race([
      keepOnDevice(key, n, stored, uid, date).catch(e => console.error('[features] keeping the import files failed:', e)),
      new Promise(resolve => setTimeout(resolve, 3000)),
    ]);
    try {
      await cloudPut(key, { zip: 't', date }, makeZip(stored, date), uid);
    } catch (err) {
      console.error('[features] saving the import files to the cloud failed:', err);
      await keepOnDevice(key, n, stored, uid, date).catch(e => console.error('[features] keeping the import files failed:', e));
      if (!currentUser || currentUser.id !== uid) return false; // (logged out meanwhile: kept for them, no "retry" on the logged-out screen)
      keptRetryLater(); // (tried again by itself: retryKeptFiles)
      const why = cloudReason(err);
      // A google drive sync says it once, at the end.
      if (driveSync) { driveSync.unsaved++; driveSync.why = why; (driveSync.unsavedAt = driveSync.unsavedAt || []).push([key, date]); return false; }
      // (the retry finds the import again by its date: renumbered meanwhile —
      // the log merged with the cloud's — the old number overwrote another)
      showToast(`import’s files couldn’t be saved to the cloud${why ? ` (${why})` : ''}`, 'retry',
        () => {
          const mine = readJSON(logKey(key), []).find(x => x.date === date);
          return cloudLoaded() && mine && !mine.files ? uploadImport(key, mine.n, stored, date) : !!(mine && mine.files);
        }, { duration: 10000, work: true });
      return false;
    }
    // (logged out meanwhile: the log here isn't theirs any more — its files kept here for them, so their next log-in puts
    // them up again and marks the import as having them: dropped first, the zip sat in the cloud with its import saying
    // it had none, for good)
    if (!currentUser || currentUser.id !== uid) { await keepOnDevice(key, n, stored, uid, date).catch(() => {}); return true; }
    await Promise.race([dropFromDevice(key, n, date).catch(() => {}), new Promise(resolve => setTimeout(resolve, 3000))]); // (as above: it never came back, the import never marked as saved)
    // The import before this one is no longer the latest: unless it was a
    // full save, it keeps just its changes.
    // (this import found by its date: renumbered meanwhile, its old number was another's)
    const log0 = readJSON(logKey(key), []);
    const me0 = log0.find(x => x.date === date);
    const at = me0 ? me0.n : n;
    const before0 = log0.filter(x => x.n < at).sort((a, b) => b.n - a.n)[0];
    let dropped = false;
    if (before0 && before0.files && !isFullSave(before0.n)) { // (by its number: a renumbered one's stored flag was its old number's)
      // (only once it's really gone: a failed remove left the zip in the cloud, marked as gone)
      try { await cloudDel(key, before0); dropped = true; } catch (err) { console.error('[features] removing old import files failed:', err); }
    }
    // Read only now, after the waits (a google drive sync goes on meanwhile:
    // the copy from before them wrote over the imports it added)
    const fresh = readJSON(logKey(key), []);
    const mine = fresh.find(x => x.date === date);
    if (mine) { mine.files = true; mine.zip = 't'; }
    const before = dropped && fresh.find(x => x.n === before0.n && x.date === before0.date);
    if (before) before.files = false;
    writeJSON(logKey(key), fresh);
    refreshSavedImports();
    pushToCloud();
    return true;
  }
  // What went wrong, in a few words (Supabase's own message otherwise).
  function cloudReason(err) {
    const msg = String((err && (err.message || err.error)) || '');
    if (/bucket not found/i.test(msg)) return 'the imports folder isn’t set up';
    if (/jwt|token|expired|exp"? claim/i.test(msg)) return 'log out and in again';
    if (/row-level security|unauthorized|403/i.test(msg)) return 'not allowed';
    if (/payload too large|exceeded the maximum|413/i.test(msg)) return 'files too big';
    if (/failed to fetch|network|load failed/i.test(msg)) return 'no connection';
    return ''; // (anything else: just what failed, never the raw error)
  }
  const openFilesDb = () => new Promise(resolve => {
    if (!window.indexedDB) { resolve(null); return; }
    const req = indexedDB.open('ig-checker-files', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('imports');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  });
  async function filesDbWrite(run) {
    const db = await openFilesDb();
    if (!db) return;
    await new Promise((resolve, reject) => {
      const tx = db.transaction('imports', 'readwrite');
      run(tx.objectStore('imports'));
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
      // (a full device: only "abort" comes — it waited for ever, the import's
      // files neither kept nor said to be lost, a sync stuck behind it)
      tx.onabort = () => reject(tx.error || new Error('the device is full'));
    }).finally(() => db.close());
  }
  // (with whose they are: logged out, another person logging in here with
  // an account of the same name had them put up into their own imports;
  // made before logging in, they're the next one's)
  // (its import's date kept with it: found again by it, renumbered meanwhile by
  // another device's import merged in — by its old number it went up as another's)
  const keepOnDevice = (key, n, files, uid = currentUser ? currentUser.id : null, date = null) => {
    // (and kept by that date: an import made after an offline start was
    // numbered from 1 again, and its files replaced an earlier one's kept here)
    const cur = date ? null : readJSON(logKey(key), []).find(x => x.n === n);
    return filesDbWrite(store => store.put({ files, uid, date: date || (cur && cur.date) || null }, date ? `${key}|t${date}` : `${key}|${n}`));
  };
  // An import made offline numbered again after the cloud's (see
  // mergeOfflineWork): its files kept here move to its new number with it
  async function renumberKept(key, moves) {
    const db = await openFilesDb();
    if (!db) return;
    const recs = await Promise.all(moves.map(([from]) => new Promise(resolve => {
      const req = db.transaction('imports', 'readonly').objectStore('imports').get(`${key}|${from}`);
      req.onsuccess = () => resolve(req.result); req.onerror = () => resolve(null);
    })));
    db.close();
    // (every delete before any put: one move's new number is often the
    // next one's old number, and deleting that wiped what was just put there)
    await filesDbWrite(store => {
      moves.forEach(([from], i) => { if (recs[i]) store.delete(`${key}|${from}`); });
      moves.forEach(([, to], i) => { if (recs[i]) store.put(recs[i], `${key}|${to}`); });
    });
  }
  const dropFromDevice = (key, n, date = null) => filesDbWrite(store => { store.delete(`${key}|${n}`); if (date) store.delete(`${key}|t${date}`); });
  // (kept files being moved to their new numbers: read before that was done,
  // an offline import's files went up under its old number — the cloud's
  // own first import, replaced)
  let renumbering = Promise.resolve();
  // Files kept on this device (an upload that failed, or an earlier version
  // that saved them here) move up to the cloud, and the local copy is deleted.
  // Files kept on this device after a failed upload, tried again: one run
  // at a time, and a minute after a failure (keptRetryLater) — a few times,
  // further apart — so they go up without the app being reopened.
  let keptRetryRunning = false, keptRetryTimer = null, keptRetryTries = 0;
  function retryKeptFiles() {
    if (keptRetryRunning || !currentUser || !cloudLoaded() || driveSync) return;
    keptRetryRunning = true;
    moveLocalFilesToCloud().then(ok => { if (ok === false) keptRetryLater(); else keptRetryTries = 0; }, err => console.error('[features] moving import files failed:', err))
      .finally(() => { keptRetryRunning = false; });
  }
  function keptRetryLater() {
    if (keptRetryTimer || keptRetryTries >= 5) return;
    keptRetryTimer = setTimeout(() => { keptRetryTimer = null; keptRetryTries++; retryKeptFiles(); }, 60000 * (keptRetryTries + 1));
  }
  async function moveLocalFilesToCloud() {
    if (!window.indexedDB || !cloudLoaded()) return false;
    await renumbering;
    const db = await openFilesDb();
    if (!db) return true;
    const all = await new Promise(resolve => {
      const out = [];
      const tx = db.transaction('imports', 'readonly');
      const cur = tx.objectStore('imports').openCursor();
      cur.onsuccess = () => { const c = cur.result; if (c) { out.push([c.key, c.value]); c.continue(); } };
      tx.oncomplete = () => resolve(out);
      tx.onerror = () => resolve(out);
    });
    let ok = true;
    const moved = [];
    for (const [id, rec] of all) {
      const [key, n] = String(id).split('|');
      const entry = readJSON(logKey(key), []).find(x => (rec && rec.date ? x.date === rec.date : String(x.n) === n));
      // (an import's files kept here whose import never reached the log — made
      // offline, closed before the connection came back: gone after a week,
      // never kept on every start for good)
      if (!entry && rec && rec.date && (!rec.uid || (currentUser && rec.uid === currentUser.id)) && Date.now() - rec.date > 7 * 864e5) { moved.push(id); continue; }
      if (!entry || !rec || !rec.files || !rec.files.length) continue;
      if (rec.uid && (!currentUser || rec.uid !== currentUser.id)) continue; // (another person's, logged in here before)
      // An in-between import (not a full save, and no longer the latest)
      // keeps just its changes, as it would have had its upload worked: put
      // up now, its zip stayed in the cloud for good
      if (!isFullSave(entry.n) && readJSON(logKey(key), []).some(x => x.n > entry.n)) { moved.push(id); continue; }
      try {
        await cloudPut(key, { zip: 't', date: entry.date }, makeZip(rec.files, entry.date));
        const log = readJSON(logKey(key), []); // (fresh, after the upload)
        const now = log.find(x => x.date === entry.date);
        if (now) { now.files = true; now.zip = 't'; }
        // (as any upload: the import before it, no longer the latest, keeps
        // just its changes unless it's a full save — its zip stayed for good)
        const before = log.find(x => x.n === entry.n - 1);
        if (before && before.files && !isFullSave(before.n) && before.n === Math.max(...log.filter(x => x.files && x.n < entry.n).map(x => x.n))) {
          try { await cloudDel(key, before); before.files = false; } catch (err) { console.error('[features] removing old import files failed:', err); }
        }
        writeJSON(logKey(key), log);
        moved.push(id);
      } catch (err) { ok = false; console.error('[features] moving import files to the cloud failed:', err); }
    }
    db.close();
    // Only what went up leaves the device: files this log doesn't know
    // (another person's, logged in here before) used to be deleted too.
    for (const id of moved) await filesDbWrite(store => store.delete(id)).catch(() => {}); // (by the very key it was kept under)
    if (all.length) { pushToCloud(); refreshSavedImports(); }
    return ok;
  }
  function refreshSavedImports() {
    // (the window open: drawn again — a merge renumbered what it showed)
    if (savedOverlay && savedOverlay.classList.contains('show') && !savedOverlay.querySelector('.at-work')) {
      // (an import made on another device while the window is open: its row
      // slides in, the ones under it moving down — it was cut in, the
      // window a row taller in one frame)
      const had = new Set([...savedOverlay.querySelectorAll('.saved-import')].map(r => r.dataset.rowKey));
      const panes = savedOverlay.querySelector('.saved-imports-panes');
      const heightBefore = panes ? panes.getBoundingClientRect().height : 0;
      safe(renderSavedImports, 'saved imports');
      if (had.size) safe(() => {
        const rows = [...savedOverlay.querySelectorAll('.saved-pane.active .saved-import')];
        const pitch = (rows.length > 1 ? rows[1].getBoundingClientRect().top - rows[0].getBoundingClientRect().top : 0) || (rows[0] ? rows[0].offsetHeight : 0);
        let above = 0;
        rows.forEach(r => {
          if (!had.has(r.dataset.rowKey)) { above++; slideRowIn(r, pitch, ROW_MOTION_MS); }
          else if (above) addRowShift(r, -pitch * above, ROW_MOTION_MS);
        });
        if (above && panes && heightBefore) easeBoxHeight(panes, heightBefore);
      }, 'saved imports row');
    }
    const box = document.getElementById('saved-imports-box');
    if (!box) return;
    const key = accKey();
    const log = key === DEMO_ID ? [] : readJSON(logKey(key), []);
    const set = (id, text) => swapPhrase(document.getElementById(id), text); // (a count in it counts, its "s" sliding)
    const fill = document.getElementById('saved-imports-fill');
    if (!log.length) {
      set('saved-imports-value', 'not started');
      set('saved-imports-detail', ''); // (labels and buttons only: "not started" says it)
      set('saved-imports-count', '');
      if (fill) fill.style.width = '0%';
      box.classList.add('empty');
      return;
    }
    box.classList.remove('empty');
    const n = log[log.length - 1].n;
    const step = n % FULL_EVERY || FULL_EVERY; // 1..5 into this round
    const left = FULL_EVERY - step;
    set('saved-imports-value', `${step}/${FULL_EVERY}`);
    set('saved-imports-detail', left ? `full save in ${plural(left, 'import')}` : 'full save done');
    set('saved-imports-count', `${plural(log.length, 'import')} saved`);
    if (fill) fill.style.width = `${(step / FULL_EVERY) * 100}%`;
  }

  // A plain zip (stored, not compressed) of the saved files.
  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let i = 0; i < 256; i++) { let c = i; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[i] = c >>> 0; }
    return t;
  })();
  const crc32 = (bytes) => { let c = 0xffffffff; for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  function makeZip(files, when) {
    const enc = new TextEncoder();
    const d = new Date(when);
    const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
    const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    const parts = [], central = [];
    let offset = 0;
    const used = new Set();
    files.forEach(file => {
      let name = file.name;
      for (let i = 2; used.has(name); i++) name = file.name.replace(/(\.[^.]*)?$/, `_${i}$1`);
      used.add(name);
      const nameBytes = enc.encode(name);
      const data = new Uint8Array(file.data);
      const crc = crc32(data);
      const local = new DataView(new ArrayBuffer(30));
      local.setUint32(0, 0x04034b50, true); local.setUint16(4, 20, true); local.setUint16(6, 0x0800, true);
      local.setUint16(8, 0, true); local.setUint16(10, time, true); local.setUint16(12, date, true);
      local.setUint32(14, crc, true); local.setUint32(18, data.length, true); local.setUint32(22, data.length, true);
      local.setUint16(26, nameBytes.length, true); local.setUint16(28, 0, true);
      parts.push(local.buffer, nameBytes, data);
      const cen = new DataView(new ArrayBuffer(46));
      cen.setUint32(0, 0x02014b50, true); cen.setUint16(4, 20, true); cen.setUint16(6, 20, true); cen.setUint16(8, 0x0800, true);
      cen.setUint16(10, 0, true); cen.setUint16(12, time, true); cen.setUint16(14, date, true);
      cen.setUint32(16, crc, true); cen.setUint32(20, data.length, true); cen.setUint32(24, data.length, true);
      cen.setUint16(28, nameBytes.length, true); cen.setUint32(42, offset, true);
      central.push(cen.buffer, nameBytes);
      offset += 30 + nameBytes.length + data.length;
    });
    const size = central.reduce((s, p) => s + p.byteLength, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
    end.setUint32(12, size, true); end.setUint32(16, offset, true);
    return new Blob([...parts, ...central, end.buffer], { type: 'application/zip' });
  }
  // The day where you are (toISOString's is UTC's: east of it, a day early)
  // A CSV cell. One starting = + - @ is kept as text (a name is anyone's
  // choice: "=HYPERLINK(…)" ran as a formula in a spreadsheet). The files
  // start with a BOM, so Excel reads names in any script.
  const csvCell = (v) => { let s = String(v ?? ''); if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; return `"${s.replace(/"/g, '""')}"`; };
  // The account on screen for a file's name, as its chip shows it ("alpha-"), or nothing
  const fileAcc = () => {
    const sel = state.selectedAccountUsername ? state.selectedAccountUsername.toLowerCase() : '';
    const acc = sel && (state.instagramAccounts || []).find(a => a.originalUsername.toLowerCase() === sel);
    return acc && !acc.demo ? `${String(acc.username || acc.originalUsername).toLowerCase()}-` : '';
  };
  const fileDate = (t) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  // (the year only when it isn't this one, as settings' "imported december 30" and the timeline say theirs)
  const longDate = (t) => { const d = new Date(t); return d.toLocaleDateString('en-US', d.getFullYear() === new Date().getFullYear() ? { month: 'long', day: 'numeric' } : { month: 'long', day: 'numeric', year: 'numeric' }).toLowerCase(); };
  async function downloadSaved(key, entry) {
    const who = key === '_global_' ? 'lists' : key;
    if (entry.files) {
      let blob = null, failed = !canCloud();
      // (whose download this is: logged out — or someone else in — before
      // it came down, its file was still saved to the device, and its
      // failure said so in a window over the logged-out page)
      const whose = currentUser && currentUser.id;
      const gone = () => (currentUser && currentUser.id) !== whose || document.body.classList.contains('logout-leaving');
      try { blob = canCloud() ? await cloudGet(key, entry) : null; } catch (err) {
        if (gone()) return false;
        console.error('[features] downloading import files failed:', err);
        // (only a file that isn't there is "not in the cloud yet": offline or
        // logged out it is, and it said to open the app on another device)
        failed = !(/not.?found/i.test(String(err && err.message)) || String(err && err.statusCode) === '404' || (err && err.status) === 404);
      }
      if (gone()) return false;
      if (blob) {
        return saveFile(`instagram-by-s-${who}-import-${entry.n}-${fileDate(entry.date)}.zip`, blob);
      }
      // (said, not waited for: the row went on spinning behind the window until "ok" was pressed)
      if (failed) { showSiteAlert('import couldn’t be downloaded', ''); return false; }
      // Not in the cloud yet (saved by an older version on another device
      // that hasn't been opened since): its changes download instead.
      if (!entry.changes) {
        showSiteAlert('import couldn’t be downloaded', 'its files aren’t in the cloud yet — open the app once on the device that imported it');
        return false;
      }
    }
    // Just the changes: one row per username, with what happened.
    const c = entry.changes || {};
    const cell = csvCell;
    const rows = [['change', 'username']];
    [['lost', 'unfollowed you'], ['gained', 'new follower'], ['stopped', 'you stopped following'], ['started', 'you started following']]
      .forEach(([k, label]) => (c[k] || []).forEach(name => rows.push([label, name])));
    return saveFile(`instagram-by-s-${who}-import-${entry.n}-changes-${fileDate(entry.date)}.csv`, new Blob(['\ufeff' + rows.map(r => r.map(cell).join(',')).join('\n')], { type: 'text/csv' }));
  }
  let savedOverlay = null;
  let savedKey = null; // whose imports the window is showing (its tab)
  const savedAccounts = () => (state.instagramAccounts || []).filter(a => !isDemoAccount(a))
    .map(a => [a.originalUsername.toLowerCase(), `@${a.username}`]);
  function openSavedImports() {
    if (document.activeElement && typeof document.activeElement.blur === 'function') document.activeElement.blur(); // (the button that opened it let go of)
    if (!savedOverlay) buildSavedOverlay();
    const tabs = savedAccounts();
    savedKey = tabs.some(([k]) => k === accKey()) ? accKey() : (tabs[0] ? tabs[0][0] : null);
    renderSavedImports();
    showModalOverlay(savedOverlay);
    lockPageScroll();
  }
  function buildSavedOverlay() {
    savedOverlay = document.createElement('div');
    savedOverlay.className = 'modal-overlay hidden export-overlay saved-imports-overlay';
    savedOverlay.innerHTML = `
      <div class="account-modal-card glass export-card">
        <div class="account-modal-header"><h3>saved imports</h3><button class="modal-close-btn" type="button" aria-label="close" data-saved="close"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="M6 6l12 12"/></svg></button></div>
        <div class="saved-imports-nav"></div>
        <div class="saved-imports-panes"></div>
      </div>`;
    document.body.appendChild(savedOverlay);
    // Its clicks stay inside it: the settings panel under it closes on any
    // click outside itself, and closing this window shouldn't close that.
    ['pointerdown', 'mousedown', 'touchstart'].forEach(type => savedOverlay.addEventListener(type, (e) => e.stopPropagation()));
    savedOverlay.addEventListener('click', (e) => {
      e.stopPropagation();
      if (e.target === savedOverlay || e.target.closest('[data-saved="close"]')) { closeSavedImports(); return; }
      const chip = e.target.closest('.saved-imports-nav .account-chip');
      if (chip) { const id = chip.dataset.acc; gated('saved-tabs', () => switchSavedTab(id)); return; }
      const row = e.target.closest('[data-import]');
      if (!row) return;
      const pane = row.closest('.saved-pane');
      const key = pane && pane.dataset.acc;
      if (!key) return;
      const entry = readJSON(logKey(key), []).find(x => String(x.date) === row.dataset.date) || null; // (by its date: renumbered by another device's import merged in, its number was another's)
      if (!entry || row.classList.contains('at-work')) return;
      // (its spinner after the words while the files come down)
      workButton(row, true);
      // (the download starts once the spinner has glided in: saving the file
      // at once — a changes-only import, a quick zip — froze the page as it
      // came, the words snapping over and the spinner popping in)
      new Promise(resolve => setTimeout(resolve, canAnimate(row) ? ROW_MOTION_MS : 0)).then(() => downloadSaved(key, entry)).then((saved) => { if (saved === null) workButton(row, false); else workDone(row, !!saved); },
        err => { workDone(row, false); console.error('[features] download failed:', err); showSiteAlert('import couldn’t be downloaded', ''); });
    });
    // (a chip picked from the keyboard too, as the main view's: Enter)
    savedOverlay.addEventListener('keydown', (e) => {
      const chip = e.target.closest && e.target.closest('.saved-imports-nav .account-chip');
      if (chip && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); chip.click(); }
    });
    // Escape closes just this window (not the settings panel as well).
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || !savedOverlay || !savedOverlay.classList.contains('show')) return;
      const confirmUp = document.getElementById('confirm-modal-overlay');
      if (confirmUp && !confirmUp.classList.contains('hidden')) return; // (a pop-up opened over it: Escape is that one's)
      e.stopImmediatePropagation();
      e.preventDefault();
      closeSavedImports();
    }, true);
  }
  function savedRowsHtml(key) {
    if (!key) return '<div class="dropdown-empty-message">no imports saved yet</div>';
    const log = key === DEMO_ID ? [] : readJSON(logKey(key), []);
    if (!log.length) return '<div class="dropdown-empty-message">no imports saved yet</div>';
    return log.slice().reverse().map(entry => {
      const c = entry.changes;
      const count = c ? (c.lost || []).length + (c.gained || []).length + (c.stopped || []).length + (c.started || []).length : 0;
      // (no changes at all: nothing to download — it saved a file of just its heading)
      const kind = entry.files ? 'full folder · zip' : (c && count ? `${plural(count, 'change')} · csv` : c ? 'no changes' : 'no changes saved');
      return `<button class="export-option saved-import" data-import="${esc(String(entry.n))}" data-date="${esc(String(entry.date))}" data-row-key="${esc(key)}|${esc(String(entry.n))}"${!entry.files && !count ? ' disabled' : ''}>
          <span class="export-label">import ${esc(fmtNum(entry.n))}<span class="saved-import-date">${esc(longDate(entry.date))}</span></span>
          <span class="export-count">${esc(kind)}</span>
        </button>`;
    }).join('');
  }
  // One tab per account (list 3's own tab bar and sliding highlight), each
  // with its own list of imports; switching slides the lists sideways with
  // list 3's tab push (slideSub — the same code list 3's tabs run).
  let savedDrawnYear = 0; // (the year its rows' dates were written in: see the wake-up below)
  function renderSavedImports() {
    savedDrawnYear = new Date().getFullYear();
    const tabs = savedAccounts();
    const navHost = savedOverlay.querySelector('.saved-imports-nav');
    const host = savedOverlay.querySelector('.saved-imports-panes');
    settleSub(host);
    // The accounts as the main view's own chips (its .account-chip, "@name",
    // the one showing picked) — not a tab switcher
    navHost.innerHTML = tabs.length
      ? `<div class="account-chips-list saved-chips">${tabs.map(([k, label]) => `<div class="account-chip${k === savedKey ? ' active' : ''}" role="button" tabindex="0" data-acc="${esc(k)}"><span class="chip-text">${esc(label)}</span></div>`).join('')}</div>`
      : '';
    navHost.hidden = !tabs.length;
    host._subAll = null;
    host.innerHTML = tabs.length
      ? tabs.map(([k]) => `<div class="saved-pane export-options saved-imports-list${k === savedKey ? ' active' : ''}" data-acc="${esc(k)}">${savedRowsHtml(k)}</div>`).join('')
      : `<div class="saved-pane export-options saved-imports-list active">${savedRowsHtml(null)}</div>`;
  }
  function switchSavedTab(id) {
    if (!id || id === savedKey) return;
    const order = savedAccounts().map(([k]) => k);
    const host = savedOverlay.querySelector('.saved-imports-panes');
    const panes = [...host.querySelectorAll(':scope > .saved-pane')];
    const target = panes.find(p => p.dataset.acc === id);
    if (!target) return;
    const dir = order.indexOf(id) > order.indexOf(savedKey) ? 1 : -1;
    savedKey = id;
    savedOverlay.querySelectorAll('.saved-imports-nav .account-chip').forEach(c => c.classList.toggle('active', c.dataset.acc === id)); // (its highlight fades over, as the main view's)
    slideSub(host, panes, [target], 'active', p => order.indexOf(p.dataset.acc), dir);
  }
  function closeSavedImports() {
    savedOverlay.classList.remove('show');
    unlockPageScroll();
    scheduleOverlayHide(savedOverlay, () => savedOverlay.classList.add('hidden'));
  }
  function setupSavedImports() {
    const box = document.getElementById('saved-imports-box');
    if (!box) return;
    box.addEventListener('click', (e) => { e.stopPropagation(); openSavedImports(); });
    refreshSavedImports();
    // Once logged in (the session loads after this), move any files an
    // older version left on this device up to the cloud.
    // (every log-in: it gave up after 2 minutes, and ran for the first person only)
    // And again whenever the connection comes back or the app returns to
    // the front (retryKeptFiles): files whose upload failed went up only the
    // next time the app was opened — left open for days, never; and with no
    // message bar, "retry" was nowhere to tap.
    window.addEventListener('online', retryKeptFiles);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible') return;
      retryKeptFiles();
      // (the window left open over new year: its rows' dates gain last year — they read "december 30" on, as if this year's)
      if (savedOverlay && savedOverlay.classList.contains('show') && savedDrawnYear && savedDrawnYear !== new Date().getFullYear()) refreshSavedImports();
    });
    let doneFor = null;
    setInterval(() => {
      if (!currentUser) { doneFor = null; return; }
      if (doneFor === currentUser.id || !cloudLoaded()) return; // (the log down from the cloud first: read before it came, every kept file was skipped)
      doneFor = currentUser.id;
      moveLocalFilesToCloud().catch(err => console.error('[features] moving import files failed:', err));
    }, 2000);
  }

  // ---------- google drive: instagram's daily exports ----------
  // Instagram can send your information to Google Drive on a schedule
  // (accounts center → your information and permissions → transfer a copy
  // of your information → google drive, daily). Once Drive is connected
  // here, every export in it that hasn't been imported yet goes through
  // the same import as an uploaded zip, oldest first, each dated by when it
  // landed in Drive — so the import history and changes read day by day.
  // An export older than the account's latest import is skipped. Google's
  // pass lasts an hour and is kept only in memory: syncing asks for it
  // (a popup, so it needs a tap; no questions after the first time), and
  // the app offers that tap once a day when it opens.
  const GOOGLE_CLIENT_ID = '964089641633-m61i0uhlttq70g7sa0u4d3c09v9i1o8b.apps.googleusercontent.com';
  const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.readonly';
  const DRIVE_API = 'https://www.googleapis.com/drive/v3/files';
  const DRIVE_FIRST_MAX = 30; // the first sync goes back this many exports at most
  // Zips that are Instagram's: by their own name or their folder's.
  // (not "takeout", "facebook" or "information": a google takeout archive,
  // gigabytes, was downloaded whole and gone through for lists it hasn't)
  const EXPORT_NAME = /instagram|meta/i;
  let driveToken = null; // { value, until }
  let tokenGen = 0, askedGen = 0; // (a log-out bumps tokenGen: google's answer to an earlier ask is dropped)
  let tokenClient = null;
  let tokenWaiters = [];
  const isNative = () => !!(window.Capacitor && typeof window.Capacitor.isNativePlatform === 'function' && window.Capacitor.isNativePlatform());
  const driveReady = () => !!GOOGLE_CLIENT_ID && !isNative();
  const driveOn = () => storageGet('drive_on') === '1';
  const driveSeen = () => readJSON('drive_seen', []);
  const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();
  const markSeen = (id) => { const seen = driveSeen(); if (!seen.includes(id)) writeJSON('drive_seen', [...seen, id].slice(-300)); };

  // Google's sign-in script, loaded ahead: the popup has to open straight
  // from the tap, with nothing to wait for first.
  // (once the page has settled: fetched straight away, it took the network
  // and the main thread from the app's own start, for a tap that may never come)
  let googleQueued = false;
  function loadGoogle(now = false) {
    if (window.google && google.accounts && google.accounts.oauth2) return;
    if (document.getElementById('google-gsi')) return;
    if (!now) {
      if (googleQueued) return;
      googleQueued = true;
      const go = () => loadGoogle(true);
      const idle = () => (typeof requestIdleCallback === 'function' ? requestIdleCallback(go, { timeout: 3000 }) : setTimeout(go, 1000));
      if (document.readyState === 'complete') idle(); else window.addEventListener('load', idle, { once: true });
      return;
    }
    const s = document.createElement('script');
    s.id = 'google-gsi';
    s.src = 'https://accounts.google.com/gsi/client';
    s.async = true;
    s.onerror = () => { s.remove(); googleQueued = false; }; // tried again next time settings refresh
    document.head.appendChild(s);
  }
  function getTokenClient() {
    if (tokenClient || !(window.google && google.accounts && google.accounts.oauth2)) return tokenClient;
    const settle = (fn) => tokenWaiters.splice(0).forEach(fn);
    tokenClient = google.accounts.oauth2.initTokenClient({
      client_id: GOOGLE_CLIENT_ID,
      scope: DRIVE_SCOPE,
      callback: (resp) => {
        if (tokenGen !== askedGen) { settle(w => w.reject(new Error('stopped'))); return; } // (logged out since it was asked for)
        if (resp && resp.access_token) {
          driveToken = { value: resp.access_token, until: Date.now() + ((Number(resp.expires_in) || 3600) - 60) * 1000 };
          settle(w => w.resolve(driveToken.value));
        } else {
          settle(w => w.reject(new Error((resp && (resp.error_description || resp.error)) || 'google said no')));
        }
      },
      error_callback: (err) => settle(w => w.reject(new Error(err && err.type === 'popup_closed' ? 'the google window was closed' : "google's window didn't open")))
    });
    return tokenClient;
  }
  // Runs straight from a tap.
  function driveSignIn() {
    if (driveToken && Date.now() < driveToken.until) return Promise.resolve(driveToken.value);
    const client = getTokenClient();
    if (!client) { loadGoogle(true); return Promise.reject(new Error("google's sign-in is still loading, try again")); }
    return new Promise((resolve, reject) => {
      // (google's window never answering — left open, its close not seen:
      // given up after 2 minutes, so a tap can ask again; it read
      // "connecting" for ever and imports were refused)
      const waiter = {
        resolve: (v) => { clearTimeout(waiter.timer); resolve(v); },
        reject: (e) => { clearTimeout(waiter.timer); reject(e); }
      };
      waiter.timer = setTimeout(() => {
        const i = tokenWaiters.indexOf(waiter);
        if (i >= 0) { tokenWaiters.splice(i, 1); reject(new Error('google’s window didn’t answer')); }
      }, 120000);
      tokenWaiters.push(waiter);
      askedGen = tokenGen;
      client.requestAccessToken({ prompt: driveOn() ? '' : 'consent' });
    });
  }
  async function driveGet(path, params, asBlob = false) {
    // (logged out mid-sync: the token is gone — stopped, never "couldn't be synced")
    if (!driveToken) throw Object.assign(new Error('stopped'), { cancelled: true });
    // (a request google never answers — the connection stalled — gives up:
    // 30s for a list, 5 minutes for a file; the button read "finding
    // exports" for ever, and "sync now" couldn't be pressed again)
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), asBlob ? 5 * 60 * 1000 : 30000);
    try {
      const res = await fetch(`${DRIVE_API}${path}?${new URLSearchParams(params)}`, { headers: { Authorization: `Bearer ${driveToken.value}` }, signal: stop.signal });
      if (res.status === 401) { driveToken = null; throw new Error('the google sign-in ran out, sync again'); }
      if (!res.ok) throw Object.assign(new Error(`google drive said ${res.status}`), { status: res.status });
      return await (asBlob ? res.blob() : res.json());
    } finally { clearTimeout(timer); }
  }
  const driveList = (q, fields = 'id,name,createdTime,parents') =>
    driveGet('', { q: `${q} and trashed=false`, fields: `files(${fields})`, orderBy: 'createdTime desc', pageSize: '100' }).then(r => r.files || []);
  const driveFile = (id) => driveGet(`/${id}`, { alt: 'media' }, true);

  // Instagram's exports in the drive. It sends them unzipped, each in its
  // own folder: instagram-<account>-<date>-<code> (inside a meta-<date>
  // folder), the lists in connections/followers_and_following. Zips too
  // (by their own name or their folder's), in case.
  const EXPORT_FOLDER = /^instagram-([a-z0-9._]+)-\d{4}-\d{2}-\d{2}-[a-z0-9]+$/i;
  const FOLDER = "mimeType='application/vnd.google-apps.folder'";
  async function findDriveExports() {
    const found = [];
    const names = new Set();
    // (only your own: a folder or zip someone else shared with you is never imported as yours)
    (await driveList(`${FOLDER} and name contains 'instagram' and 'me' in owners`)).forEach(f => {
      const m = EXPORT_FOLDER.exec(f.name);
      // The same export is sometimes there twice.
      if (!m || names.has(f.name)) return;
      names.add(f.name);
      found.push({ id: f.id, name: f.name, who: m[1].toLowerCase(), at: Date.parse(f.createdTime), zip: false });
    });
    const zips = await driveList("(mimeType='application/zip' or mimeType='application/x-zip-compressed') and 'me' in owners");
    const folders = new Map();
    for (const id of [...new Set(zips.flatMap(z => z.parents || []))].slice(0, 25)) {
      try { folders.set(id, (await driveGet(`/${id}`, { fields: 'name' })).name || ''); } catch (e) { if (e.cancelled || !driveToken) throw e; folders.set(id, ''); } // (a sign-in run out: said, not "no new exports")
    }
    // (an export there both ways — its folder and its zip: once, by its folder; it came in twice)
    zips.filter(z => !/^instagram-by-s-/i.test(z.name) && !names.has(z.name.replace(/\.zip$/i, ''))).filter(z => EXPORT_NAME.test(z.name) || (z.parents || []).some(p => EXPORT_NAME.test(folders.get(p) || '')))
      .forEach(z => { const m = /^instagram-([a-z0-9._]+)-\d{4}-/i.exec(z.name); found.push({ id: z.id, name: z.name, who: m ? m[1].toLowerCase() : null, at: Date.parse(z.createdTime), zip: true }); });
    return found;
  }
  const childNamed = async (parent, name) => (await driveList(`'${parent}' in parents and name='${name}'`))[0] || null;
  // An export's files: a zip's own (opened like an uploaded one), or the
  // lists in an export folder.
  async function driveExportFiles(exp) {
    if (exp.zip) return [new File([await driveFile(exp.id)], exp.name, { type: 'application/zip' })];
    const connections = await childNamed(exp.id, 'connections');
    const lists = connections && await childNamed(connections.id, 'followers_and_following');
    if (!lists) return [];
    const wanted = (await driveList(`'${lists.id}' in parents`)).filter(f => ZIP_WANTED(f.name.toLowerCase()));
    return Promise.all(wanted.map(async f => new File([await driveFile(f.id)], f.name, { type: /\.html$/i.test(f.name) ? 'text/html' : 'application/json' })));
  }

  // Whose a zip is, from its profile file.
  async function peekExport(zip) {
    try {
      const info = (await unzipImportFiles(zip)).find(f => isInfoFile(f.name));
      return { who: info ? await usernameFromPersonalInfo(info) : null };
    } catch (e) {
      return { who: null };
    }
  }

  async function syncDrive() {
    if (driveSync) return;
    // (not beside an import of your own: its accounts switched under it)
    if (importsRunning > 0) { sayAccountsBusy(); return; }
    if (!GOOGLE_CLIENT_ID) {
      await showSiteAlert('google drive isn’t set up yet', 'google sign-in isn’t set up for this app');
      return;
    }
    const signIn = driveSignIn(); // first, while it's still the tap
    driveSync = { diffs: {}, unsaved: 0, why: '' };
    const bar = startDriveBar();
    let said = null, failed = false;
    // Logged out meanwhile (or someone else in): it stops at once — what it
    // was bringing in used to land after the log-out, in the next person's
    const sync = driveSync;
    const uid = currentUser && currentUser.id;
    const stillHere = () => { if (sync.cancelled || !currentUser || currentUser.id !== uid) throw Object.assign(new Error('stopped'), { cancelled: true }); };
    refreshDrive();
    let imported = 0;
    let unread = 0; // (exports google wouldn't hand over this time)
    let shown;
    try {
      await signIn;
      stillHere(); // (logged out while google's window was up: nothing of it is kept for the next person)
      storageSet('drive_on', '1');
      // (the account's address, for its badge — the dashboard's icloud mail)
      fetchDriveEmail().then(email => {
        if (sync.cancelled || !currentUser || currentUser.id !== uid) return;
        if (email && email !== storageGet('drive_email')) { storageSet('drive_email', email); pushToCloud(); refreshDrive(); }
      });
      bar.stage('finding exports', 0.1);
      const firstSync = !storageGet('drive_checked');
      const seen = new Set(driveSeen());
      const all = (await findDriveExports()).filter(e => Number.isFinite(e.at));
      let fresh = all.filter(e => !seen.has(e.id)).sort((a, b) => b.at - a.at);
      if (firstSync) { fresh.slice(DRIVE_FIRST_MAX).forEach(e => markSeen(e.id)); fresh = fresh.slice(0, DRIVE_FIRST_MAX); }
      // An account's newest export brought in before its followers had
      // come into drive (list 2 full, list 1 empty): brought in again, once,
      // now that they're there.
      // (an export's name is the account's on instagram now: a chip renamed
      // since keeps its data under its first name — looked up there, the
      // newer lists were read as none)
      const keyOf = (name) => {
        if (!name) return name;
        const n = String(name).toLowerCase();
        const acc = (state.instagramAccounts || []).find(a => a.originalUsername.toLowerCase() === n)
          || (state.instagramAccounts || []).find(a => !a.demo && String(a.username || '').toLowerCase() === n);
        return acc ? acc.originalUsername.toLowerCase() : n;
      };
      let overLimit = false;
      const repaired = new Set(readJSON('drive_repaired', []));
      const newest = new Map();
      all.filter(e => e.who && !e.zip).forEach(e => { if (!newest.has(e.who) || newest.get(e.who).at < e.at) newest.set(e.who, e); });
      newest.forEach((e, who) => {
        if (!seen.has(e.id) || repaired.has(e.id) || fresh.includes(e)) return;
        const k = keyOf(who);
        if (readJSON(`following_users_${k}`, []).length && !readJSON(`followers_users_${k}`, []).length) { e.repair = true; fresh.push(e); }
      });
      fresh.sort((a, b) => a.at - b.at); // oldest first
      shown = state.selectedAccountUsername;
      stillHere();
      for (let i = 0; i < fresh.length; i++) {
        const exp = fresh[i];
        bar.stage(`importing ${fmtNum(i + 1)} of ${fmtNum(fresh.length)}`, 0.15 + 0.75 * (i / fresh.length));
        // One export google won't hand over (a file in it removed or
        // unreadable — it answers 404, 403, 500): skipped, said at the end
        // and looked at again next time. It stopped the whole sync there,
        // every time — oldest first, so no newer export ever came in.
        // (a sign-in run out, a stall or no connection still stops it all)
        let files;
        try { files = await driveExportFiles(exp); } catch (e) {
          if (e.cancelled || !driveToken || !e.status || e.status === 401 || e.status === 429) throw e;
          console.error('[features] a google drive export couldn’t be read:', exp.name, e);
          unread++;
          continue;
        }
        stillHere();
        // Instagram makes an export's folder first and puts its files in one
        // by one: one with only following.json so far was brought in alone —
        // list 1 left empty, everyone not following back — and never looked
        // at again. It waits (looked at next time) until both lists are
        // there, for a day; then what's there comes in.
        const sides = (type) => files.some(f => (type === 'following' ? /^following\.(html|json)$/i : /^followers(_\d+)?\.(html|json)$/i).test(f.name));
        const whole = exp.zip || (sides('following') && sides('followers'));
        if (!whole && Date.now() - exp.at < 24 * 3600 * 1000) continue;
        const markRepaired = () => writeJSON('drive_repaired', [...readJSON('drive_repaired', []), exp.id].slice(-50));
        if (exp.repair && !whole) { markRepaired(); continue; } // (a day old and still without both lists: it won't get them — downloaded on every sync otherwise)
        let who = exp.who;
        if (exp.zip && !who) who = (await peekExport(files[0])).who;
        stillHere();
        // Lists already newer than this export (an import since) stay.
        // (an account that can't be added — 3 already: skipped, not marked
        // seen, said once at the end — it was an alert per export, and the
        // exports were never brought in once there was room)
        if (who && isNewAccountOverLimit(who)) { overLimit = true; continue; }
        const latest = who ? Number(storageGet(dataDateKey(keyOf(who))) || storageGet(getImportDateKey(keyOf(who)))) || 0 : 0;
        // (a repair — that export brought in with its followers missing: the
        // date it was imported on is later than the export's, and it was
        // never repaired; only an export newer than it, imported since, wins)
        const newerSince = who ? Number(storageGet(dataDateKey(keyOf(who)))) || 0 : 0;
        if (files.length && (exp.repair ? newerSince <= exp.at : latest < exp.at)) {
          importAt = exp.at;
          let ok = false;
          // (a zip is whole by what's in it: one of single files emptied close friends, pending and the rest)
          try { ok = await processImportFiles(files, !exp.zip, { username: who, fromDrive: true }); if (ok) imported++; } finally { importAt = null; }
          if (exp.repair && ok) markRepaired();
          await new Promise(resolve => setTimeout(resolve, ROW_MOTION_MS));
        } else if (exp.repair) markRepaired(); // (newer lists in since: nothing to repair)
        // An export with no lists yet is still being put in drive (instagram
        // makes its folder first): it's looked at again next time, for a
        // few hours — it was marked done, and that day's lists never came in
        if (files.length || !(Date.now() - exp.at < 6 * 3600 * 1000)) markSeen(exp.id);
      }
      storageSet('drive_checked', String(Date.now()));
      pushToCloud();
      if (overLimit) showAccountLimitAlert(); // (once, for every export of an account that couldn't be added)
      bar.stage('saving imports', 0.92);
      await Promise.race([Promise.allSettled([...savesRunning]), new Promise(r => setTimeout(r, 15000))]); // (not for ever: one stuck held the sync — and every import — up till a reload)
      stillHere(); // (logged out while they went up: no toast on the logged-out page)
      const { diffs, unsaved, why } = sync;
      // (the account on screen once it's done: the one you were on, put back below)
      const onScreen = shown || state.selectedAccountUsername;
      const diff = diffs[onScreen ? onScreen.toLowerCase() : '_global_'];
      const changes = diffTotal(diff);
      if (driveSync === sync) driveSync = null;
      if (unsaved) {
        // Kept on this device; they go up the next time the app opens.
        // (said on the button too: with no bar at the bottom — NO_TOAST — the files not saved were said nowhere)
        said = 'files couldn’t be saved';
        showToast(`${plural(imported, 'export')} from google drive · ${unsaved === 1 ? 'one import’s files' : `${fmtNum(unsaved)} imports’ files`} couldn’t be saved to the cloud${why ? ` (${why})` : ''}`,
          'retry', async () => {
            // (a check only once each of them is up — files never kept here, the device full or its storage closed, can't
            // go up: the check said they were saved when they were nowhere; an in-between one keeps just its changes)
            const ok = await moveLocalFilesToCloud();
            return ok !== false && (sync.unsavedAt || []).every(([key, date]) => {
              const log = readJSON(logKey(key), []); const e = log.find(x => x.date === date);
              return !e || e.files || (!isFullSave(e.n) && log.some(x => x.n > e.n));
            });
          }, { duration: 10000, work: true }); // (a check after "retry", or the X — never "files saved")
      } else {
        // (what it did, on the button for a few seconds — the dashboard's
        // "3 pages updated"; the changes, when there are some, with "view")
        said = imported ? `${plural(imported, 'export')} imported` : 'no new exports';
        // (short: "2 exports imported, 1 couldn’t be read" was wider than the button on a phone)
        if (unread) { said = imported ? `${fmtNum(imported)} imported, ${fmtNum(unread)} couldn’t be read` : `${plural(unread, 'export')} couldn’t be read`; failed = !imported; }
        if (imported && changes) showToast(`${plural(changes, 'change')} since your last import`, 'view', () => openChanges(diff, onScreen ? onScreen.toLowerCase() : '_global_'));
      }
    } catch (err) {
      if (driveSync === sync) driveSync = null;
      if ((err && err.cancelled) || !currentUser || currentUser.id !== uid) return; // (logged out: nothing more, nothing said)
      console.error('[features] google drive sync failed:', err);
      if (imported) pushToCloud();
      showToast('google drive couldn’t be synced', 'retry', syncDrive, { duration: 10000 });
      failed = true; // (its fill fades from where it is — never to the end as if it had worked: the dashboard's stop(said, ok))
      // (on its button: a failed sync looked done — the bar filled and went back to "sync now";
      // a first "connect" that fails — google's window closed, blocked — never got as far as a sync)
      said = driveOn() ? 'couldn’t be synced' : 'couldn’t be connected';
    } finally {
      if (driveSync === sync) driveSync = null; // (logged out: already let go, and maybe the next person's own since)
      bar.stop(said, !failed);
      // Back to the account you were on (a sync that failed partway too)
      if (imported && shown && currentUser && currentUser.id === uid && state.selectedAccountUsername !== shown) {
        try { ensureAccountSelected(shown); } catch (e) {}
      }
      refreshDrive();
      updateResetReminderUI();
      if (imported) { safe(refreshView, 'view'); safe(refreshToolbar, 'toolbar'); }
    }
  }
  async function disconnectDrive() {
    const ok = await showSiteConfirm('remove google drive?', '', 'remove', 'cancel');
    if (!ok) return;
    // (google's own call failing — its script half-loaded, a pass it won't take —
    // never stops the removal: it threw, and "remove" did nothing, silently)
    try { if (driveToken && window.google && google.accounts && google.accounts.oauth2) google.accounts.oauth2.revoke(driveToken.value, () => {}); } catch (e) { console.error('[features] google revoke failed:', e); }
    driveToken = null;
    storageSet('drive_on', '0');
    storageRemove('drive_email');
    storageRemove('drive_checked'); // (another drive connected next: its first sync goes back only so far, as any first one)
    pushToCloud();
    refreshDrive();
  }
  // The account's address (drive's own "about": the sign-in's pass reads it).
  async function fetchDriveEmail() {
    try {
      const stop = new AbortController();
      setTimeout(() => stop.abort(), 30000); // (never answered: no address, not a wait for ever)
      const res = await fetch('https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)', { headers: { Authorization: `Bearer ${driveToken.value}` }, signal: stop.signal });
      if (!res.ok) return null;
      const body = await res.json();
      return (body && body.user && body.user.emailAddress || '').toLowerCase() || null;
    } catch (e) { return null; }
  }
  // Sync now's progress — the financial dashboard's bar: a tint filling the
  // button from the left (no line under it), eased up by the clock
  // and by each step reached; its words the step it's on (fading across).
  // Done: it eases the rest of the way, says what it did for a few seconds,
  // and fades away.
  const ARROW_SVG = '<svg viewBox="0 0 24 24" width="10" height="10" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 17 17 7"/><path d="M8 7h9v9"/></svg>';
  function startDriveBar() {
    const btn = document.getElementById('drive-sync-btn');
    const fill = document.getElementById('drive-sync-fill');
    const label = document.getElementById('drive-sync-label');
    if (!btn || !fill || !label) return { stage() {}, stop() {} };
    btn.disabled = true;
    btn.classList.add('busy');
    if (btn._said) { clearTimeout(btn._said); btn._said = null; }
    // (whose bar it is: the last sync's end, still easing out, put "sync now"
    // back and faded this one's fill away)
    const gen = (btn._barGen = (btn._barGen || 0) + 1);
    const mine = () => btn._barGen === gen;
    const t0 = Date.now();
    let reached = 0, shown = 0, words = 'connecting';
    const paint = () => {
      if (btn._barGen !== gen) return;
      const byClock = Math.min(0.97, (Date.now() - t0) / 60000);
      shown = Math.max(shown, Math.min(0.99, reached), byClock);
      fill.style.width = `${(shown * 100).toFixed(1)}%`;
      swapText(label, words);
    };
    fill.getAnimations().forEach(a => a.cancel());
    fill.style.transition = '';
    fill.style.opacity = '1';
    if (canAnimate(fill)) fill.animate([{ opacity: 0 }, { opacity: 1 }], MOTION);
    paint();
    const tick = setInterval(paint, 500);
    // (the last bar's ticking stops: still painting its old words after this one ended, "sync now" never came back)
    clearInterval(btn._barTick);
    btn._barTick = tick;
    return {
      stage(text, frac) { words = text; reached = Math.max(reached, frac || 0); paint(); },
      async stop(said = null, ok = true) {
        clearInterval(tick);
        if (ok) {
          fill.style.transition = `width ${MOTION.duration}ms ${MOTION.easing}`;
          fill.style.width = '100%';
          await new Promise(r => setTimeout(r, MOTION.duration));
        } else { const w = getComputedStyle(fill).width; fill.style.transition = 'none'; fill.style.width = w; }
        if (!mine()) return;
        swapText(label, said || 'sync now');
        if (said) btn._said = setTimeout(() => { btn._said = null; if (label.textContent === said) swapText(label, 'sync now'); }, 3500);
        btn.classList.remove('busy');
        refreshDrive();
        if (canAnimate(fill)) await fill.animate([{ opacity: 1 }, { opacity: 0 }], MOTION).finished.catch(() => {});
        if (!mine()) return;
        fill.style.opacity = '0';
        fill.style.transition = 'none';
        fill.style.width = '0';
        fill.getBoundingClientRect();
        fill.style.transition = '';
      }
    };
  }
  // The google drive row (the dashboard's icloud mail row): connected, the
  // account's address as a badge where its state goes (tapped, it opens the
  // exports in drive; "remove" beside it asks "remove google drive?"); not,
  // a "connect" button.
  // Sync now sits above log out, and can be tapped once it's connected.
  function refreshDrive() {
    const row = document.getElementById('drive-row');
    if (!row) return;
    row.hidden = isNative(); // google's sign-in doesn't open inside the iphone app
    paintDrive();
  }
  function paintDrive() {
    if (driveReady()) loadGoogle();
    const on = driveOn();
    const holder = document.getElementById('drive-state');
    const btn = document.getElementById('drive-sync-btn');
    if (btn) {
      btn.hidden = isNative();
      btn.disabled = !on || !!driveSync || btn.classList.contains('busy'); // (never looking tappable while it runs)
    }
    if (!holder) return;
    holder.querySelectorAll('.drive-remove').forEach(b => { b.disabled = !!driveSync; }); // (during a sync: it did nothing, looking as if it would)
    const email = storageGet('drive_email') || '';
    const want = on ? `on:${email}` : 'off';
    if (holder.dataset.state === want) return;
    const first = !holder.dataset.state;
    holder.dataset.state = want;
    let node;
    if (on) {
      // The dashboard's icloud mail badge: the address with its arrow — a
      // tap opens the exports in google drive; disconnecting is its own
      // "remove" (asked first), as the dashboard removes a bank.
      node = document.createElement('span');
      node.className = 'drive-on';
      const badge = document.createElement('button');
      badge.type = 'button';
      badge.className = 'drive-badge';
      badge.title = 'open google drive';
      badge.innerHTML = `<span class="drive-addr">${esc(email || 'connected')}</span><span class="drive-open">${ARROW_SVG}</span>`;
      badge.addEventListener('click', (e) => { e.stopPropagation(); window.open('https://drive.google.com/drive/search?q=instagram', '_blank', 'noopener'); });
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'btn btn-sm btn-danger-soft drive-remove';
      remove.textContent = 'remove';
      remove.addEventListener('click', (e) => { e.stopPropagation(); if (!driveSync) disconnectDrive(); });
      remove.disabled = !!driveSync; // (during a sync: it did nothing, looking as if it would)
      node.append(badge, remove);
    } else {
      node = document.createElement('button');
      node.type = 'button';
      node.className = 'btn btn-sm btn-secondary drive-btn';
      node.textContent = 'connect';
      node.addEventListener('click', (e) => { e.stopPropagation(); syncDrive(); });
    }
    // (the old one fades out where it was as the new one fades in, the
    // holder's width easing between them — the app's text swap)
    glideWidth(holder, () => {
      // (one still fading out is gone at once: two changes close together
      // left the one before both of them, two badges for good)
      holder.querySelectorAll(':scope > [data-leaving]').forEach(el => el.remove());
      const old = holder.firstElementChild;
      if (old && !first && canAnimate(holder) && holder.offsetParent) {
        const r = old.getBoundingClientRect(), hr = holder.getBoundingClientRect();
        Object.assign(old.style, { position: 'absolute', right: `${hr.right - r.right}px`, width: `${r.width}px`, boxSizing: 'border-box', top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none' }); // (its own width: fading out where it was, never squeezed as the room eases)
        old.inert = true;
        old.dataset.leaving = '1';
        holder.appendChild(node);
        const drop = () => old.remove();
        crossOut(old).finished.then(drop, drop);
        crossIn(node);
      } else {
        holder.replaceChildren(node);
      }
    });
  }
  function setupDrive() {
    const btn = document.getElementById('drive-sync-btn');
    if (!btn) return;
    btn.addEventListener('click', (e) => { e.stopPropagation(); if (!btn.disabled) syncDrive(); });
    refreshDrive();
    // Once logged in with the cloud data in: connected and not synced
    // today, offer the tap that syncs.
    // (every log-in: it gave up after 2 minutes, and asked the first person only)
    let doneFor = null;
    setInterval(() => {
      if (!currentUser) { doneFor = null; return; }
      if (doneFor === currentUser.id || !canCloud() || !cloudReady) return;
      doneFor = currentUser.id;
      refreshDrive();
      const at = Number(storageGet('drive_checked')) || 0;
      if (driveReady() && driveOn() && !sameDay(at, Date.now())) {
        setTimeout(() => { if (!driveSync) showToast('check google drive for today’s export?', 'sync', syncDrive, { duration: 12000 }); }, 2500);
      }
    }, 2000);
  }

  // ---------- list 3 toolbar: sort, select, today's count, reminder ----------
  let toolbar = null;
  let reminderEl = null; // ("imported N days ago · import again": under the account chips, over sort and select)
  function buildToolbar() {
    const wrapper = document.querySelector('#card-unfollowers .results-layout-wrapper');
    if (!wrapper || toolbar) return;
    toolbar = document.createElement('div');
    toolbar.className = 'list-toolbar';
    // Sort and select share one row. The re-import reminder, when it shows,
    // sits right under the account chips, sliding in and gliding everything
    // under it down (the owner's, Nov 23, 2026: "the imported banner should
    // slide and glide under the chip buttons").
    toolbar.innerHTML = `
      <div class="toolbar-row">
      <button class="toolbar-pill" data-act="sort" title="sort list 3">
        <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M7 4v16M3 16l4 4 4-4M17 20V4M13 8l4-4 4 4"/></svg>
        <span class="sort-window"><span class="toolbar-pill-text sort-current"></span><span class="toolbar-pill-text sort-probe" aria-hidden="true"></span></span>
      </button>
      <button class="toolbar-pill" data-act="select" title="select accounts">
        <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>
        <span class="toolbar-pill-text">select</span>
      </button>
      </div>`;
    wrapper.parentNode.insertBefore(toolbar, wrapper);
    reminderEl = document.createElement('button');
    reminderEl.className = 'toolbar-pill toolbar-reminder pill-hidden';
    reminderEl.type = 'button';
    reminderEl.dataset.act = 'reminder';
    reminderEl.title = 'import again';
    wrapper.parentNode.insertBefore(reminderEl, toolbar);
    reminderEl.addEventListener('click', (e) => {
      e.stopPropagation();
      if (elements.btnAddAccount && !elements.btnAddAccount.disabled) elements.btnAddAccount.click();
    });
    // Opening the app: sort and select take their state as the data comes
    // in, with no motion (their colours eased in, the sort's label slid, on
    // every open) — only once it's all in do they move with your taps.
    toolbar.classList.add('settling');
    const settle = setInterval(() => {
      if ((currentUser && (!cloudReady || cloudPulling)) || pageLoading) return;
      clearInterval(settle);
      setTimeout(() => toolbar.classList.remove('settling'), 700);
    }, 200);
    toolbar.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-act]');
      if (!btn) return;
      e.stopPropagation();
      const act = btn.dataset.act;
      if (act === 'sort') {
        sortMode = sortMode === 'default' ? 'oldest' : sortMode === 'oldest' ? 'newest' : 'default';
        storageSet('list3_sort', sortMode); pushToCloud();
        // List 3 first (its rows slide to the new order), then the label —
        // on the next frame, once that work is done, so neither stutters.
        calculateUnfollowers({ animate: true });
        requestAnimationFrame(() => slideSortLabel(btn));
      } else if (act === 'select') {
        setSelectMode(!selectMode);
      }
    });
    refreshToolbar();
  }

  const SORT_LABELS = { default: 'sort', oldest: 'oldest first', newest: 'newest first' };
  // The pill resizes to its label smoothly (the label window's width
  // transitions, style.css) while the old label slides out left and the
  // new one slides in from the right. The window only ever holds one label
  // in flow (the old one is laid over it), and the label text is only ever
  // changed here — refreshToolbar used to rewrite it too, which could swap
  // it a frame early and flicker.
  function textWidth(win, label) {
    const probe = win.querySelector('.sort-probe');
    probe.textContent = label;
    return Math.ceil(probe.offsetWidth);
  }
  function slideSortLabel(btn) {
    const win = btn.querySelector('.sort-window');
    const text = win.querySelector('.sort-current');
    const label = SORT_LABELS[sortMode];
    if (text.textContent === label) return;
    win.querySelectorAll('.toolbar-pill-text-old').forEach(el => el.remove());
    win.style.width = `${win.offsetWidth}px`; // from exactly where it is now
    void win.offsetWidth;
    const old = text.cloneNode(true);
    old.classList.remove('sort-current');
    old.classList.add('toolbar-pill-text-old');
    win.appendChild(old);
    text.textContent = label;
    const target = textWidth(win, label);
    win.style.width = `${target}px`;
    // Back to its natural width once the resize has played (a width fixed
    // from a measurement taken before layout was 0 — just the icon showed).
    clearTimeout(win._widthTimer);
    win._widthTimer = setTimeout(() => { win.style.width = ''; }, ROW_MOTION_MS + 40);
    if (typeof text.animate !== 'function') { old.remove(); return; }
    const timing = { duration: 450, easing: EASE };
    // Text that changes fades across, the old out where it was, the new in
    // (swapText's way, the financial dashboard's) — it slid sideways
    old.animate([{ opacity: 1 }, { opacity: 0 }], { ...timing, fill: 'forwards' })
      .finished.then(() => old.remove(), () => old.remove());
    text.animate([{ opacity: 0 }, { opacity: 1 }], timing);
  }

  function refreshToolbar() {
    if (!toolbar) return;
    const win = toolbar.querySelector('.sort-window');
    const sortText = win.querySelector('.sort-current');
    if (!sortText.textContent) sortText.textContent = SORT_LABELS[sortMode]; // first time only; changes slide (slideSortLabel)
    toolbar.querySelector('[data-act="sort"]').classList.toggle('on', sortMode !== 'default');
    // Sort and select only work on the results view.
    const hasRows = state.unfollowers.length > 0 && currentView === 'results' && subTab.results === 'unfollowers';
    const pendingNow = extraListsNow().pending;
    const hasPending = currentView === 'results' && subTab.results === 'pending' && Array.isArray(pendingNow) && pendingNow.length > 0;
    toolbar.querySelector('[data-act="sort"]').disabled = !hasRows;
    toolbar.querySelector('[data-act="select"]').disabled = !hasRows && !hasPending && !selectMode;
    toolbar.querySelector('[data-act="select"]').classList.toggle('on', selectMode);

    const importedAt = +(storageGet(`import_date_${accKey()}`) || 0);
    const due = importedAt && Date.now() - importedAt > 7 * DAY && accKey() !== DEMO_ID;
    setPill(reminderEl, !!due, due ? `imported ${plural(Math.floor((Date.now() - importedAt) / DAY), 'day')} ago · import again` : '');
  }
  // The reminder banner comes and goes like a list 3 username box (list 3's
  // row engine, the list 3 slide): it slides down out of its own top edge
  // while everything under it moves down to make room, and leaves the same
  // way backwards — up into its top edge while the rest moves up into its
  // space. The card eases to its new height alongside.
  function setPill(el, show, text) {
    const leaving = !!el._pillLeaving;
    const shown = !el.classList.contains('pill-hidden') && !leaving;
    const restore = () => {
      el._pillLeaving = false;
      stopRowMotion(el);
      ['position', 'top', 'left', 'width', 'margin', 'zIndex'].forEach(k => { el.style[k] = ''; });
    };
    if (show) { if (toolbar.classList.contains('settling')) { el._phrase = el._said = null; el.textContent = text; } else swapPhrase(el, text); } // ("imported 3 days ago": its number counts, its "s" slides)
    const card = document.getElementById('card-unfollowers');
    const wrapper = card && card.querySelector('.results-layout-wrapper');
    if (show === shown) { if (!leaving && wrapper && !wrapper.getAnimations().some(an => an._bannerTop)) setBannerShift(wrapper, el, show); return; }
    const canMove = el.parentElement && el.parentElement.getClientRects().length && card && typeof card.animate === 'function' && !toolbar.classList.contains('settling'); // (opening the app: the reminder just there)
    if (!canMove) {
      if (leaving) restore();
      el.classList.toggle('pill-hidden', !show);
      if (wrapper) { wrapper.getAnimations().filter(an => an._bannerTop).forEach(an => an.cancel()); setBannerShift(wrapper, el, show); }
      return;
    }
    // What's under it, and where it all is now (layout positions: anything
    // already moving keeps moving, and this change is added on top).
    const below = [];
    for (let n = el.nextElementSibling; n; n = n.nextElementSibling) if (n.getClientRects().length) below.push(n); // (nothing, at the card's bottom: only the card grows)
    const topsBefore = below.map(n => n.offsetTop);
    const heightBefore = card.offsetHeight; // mid-resize if one is playing
    card.getAnimations().filter(an => an._pillResize).forEach(an => an.cancel());
    if (show) {
      if (leaving) restore(); // on its way out: it comes back in
      el.classList.remove('pill-hidden');
    } else {
      // Out of the flow, pinned where it is, while it slides away.
      const top = el.offsetTop, left = el.offsetLeft, width = el.offsetWidth;
      el._pillLeaving = true;
      Object.assign(el.style, { position: 'absolute', top: `${top}px`, left: `${left}px`, width: `${width}px`, margin: '0', zIndex: '1' });
    }
    const heightAfter = window.atEnds ? window.atEnds(card, () => card.offsetHeight) : card.offsetHeight; // (where what's easing in it lands)
    // One row pitch: how far everything under it moves.
    const pitch = below.length ? Math.abs(below[0].offsetTop - topsBefore[0]) : el.offsetHeight;
    // The box under it (the card's height staying put): its top edge glides
    // down to make room, or back up, its bottom where it is, and the texts
    // in it (no unfollowers, …) stay just where they are — they're moved up
    // by as much as the box's middle moves down (--banner-shift).
    const fixed = Math.abs(heightAfter - heightBefore) <= 0.5;
    below.forEach((n, i) => {
      if (n !== wrapper || !fixed || typeof n.animate !== 'function') { addRowShift(n, topsBefore[i] - n.offsetTop, ROW_MOTION_MS); return; }
      const cs = getComputedStyle(n);
      const marginNow = parseFloat(cs.marginTop) || 0; // (one still playing: carried on from where it is)
      const shiftNow = parseFloat(cs.getPropertyValue('--banner-shift')) || 0;
      const moved = topsBefore[i] - n.offsetTop; // (both with the old margin in)
      n.getAnimations().filter(an => an._bannerTop).forEach(an => an.cancel());
      const shiftTo = show ? Math.abs(moved) / 2 : 0;
      const from = marginNow + moved; // (where its top is drawn now, the old margin gone)
      n.style.setProperty('--banner-shift', `${shiftTo}px`);
      const an = n.animate([{ marginTop: `${from}px`, '--banner-shift': `${shiftNow}px` }, { marginTop: '0px', '--banner-shift': `${shiftTo}px` }],
        { duration: ROW_MOTION_MS, easing: EASE });
      an._bannerTop = true;
    });
    if (show) slideRowIn(el, pitch || el.offsetHeight, ROW_MOTION_MS);
    else {
      slideRowOut(el, pitch || el.offsetHeight, ROW_MOTION_MS, () => {
        if (!el._pillLeaving) return; // shown again meanwhile
        restore();
        el.classList.add('pill-hidden');
      });
    }
    if (Math.abs(heightAfter - heightBefore) > 0.5) {
      const an = card.animate([{ height: `${heightBefore}px`, overflow: 'hidden' }, { height: `${heightAfter}px`, overflow: 'hidden' }],
        { duration: ROW_MOTION_MS, easing: EASE });
      an._pillResize = true;
    }
    stepRowMotion();
  }

  // How far list 3's empty texts are moved up while the reminder shows: half
  // the room it takes (the box under it gives that much off its top), so
  // they sit where they were without it.
  function setBannerShift(wrapper, el, show) {
    let px = 0;
    if (show) {
      if (!el.getClientRects().length) return; // (not on screen: kept until it can be measured)
      const gap = parseFloat(getComputedStyle(el.parentElement).rowGap) || 0;
      px = (el.offsetHeight + gap) / 2;
    }
    wrapper.style.setProperty('--banner-shift', `${px}px`);
  }

  // ---------- select several rows ----------
  let selectMode = false;
  let selectBar = null;
  const selected = new Set();
  // What select works on: list 3, or the pending requests tab.
  const selectOnPending = () => subTab.results === 'pending';
  const selectHosts = () => [elements.listUnfollowers, extraPanes.pending].filter(Boolean);
  let selectAcc = null; // the account the picks are in
  function setSelectMode(on) {
    selectMode = on;
    selectAcc = on ? accKey() : null;
    selected.clear();
    selectHosts().forEach(h => {
      h.classList.toggle('select-mode', on && (h === elements.listUnfollowers ? !selectOnPending() : selectOnPending()));
      h.querySelectorAll('.multi-selected').forEach(r => r.classList.remove('multi-selected'));
    });
    if (!selectBar) {
      selectBar = document.createElement('div');
      selectBar.className = 'row-select-bar';
      selectBar.innerHTML = `
        <span class="row-select-count"><span class="count-num">0</span>\u00a0selected</span>
        <button data-bulk="star">star</button>
        <button data-bulk="unfollow">unfollow</button>
        <button data-bulk="cancel" class="muted">cancel</button>`;
      document.body.appendChild(selectBar);
      selectBar.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-bulk]');
        if (!btn) return;
        e.stopPropagation();
        bulkAction(btn.dataset.bulk);
      });
    }
    // On desktop the bar floats over lists 1 and 2, which blur out behind
    // it while selecting (on phones they're further down: it stays at the
    // bottom of the screen).
    // (its very first time: put where it belongs with no motion — placed
    // as it was made, it eased in from the bottom bar's start, 16px at
    // 96%, and left by the pop-up's, 14px at 95%)
    const fresh = !selectBar._placed;
    if (fresh) selectBar.style.transition = 'none';
    placeSelectBar();
    if (fresh) { void selectBar.offsetWidth; selectBar.style.transition = ''; selectBar._placed = true; }
    document.body.classList.toggle('select-active', on);
    // Commit its hidden starting state first — on the very first use the bar
    // was created and shown in the same frame, so it just appeared.
    // (leaving, it keeps what was picked: set to 0 as it went, it read
    // "0 selected" the whole fade)
    if (on) updateSelectCount();
    void selectBar.offsetWidth;
    selectBar.classList.toggle('show', on);
    tuckSelectBar();
    refreshToolbar();
  }
  function placeSelectBar() {
    if (!selectBar) return;
    const a = document.getElementById('card-following'), b = document.getElementById('card-followers');
    const wide = window.matchMedia('(min-width: 1025px)').matches && a && b && a.getClientRects().length;
    selectBar.classList.toggle('over-lists', !!wide);
    if (!wide) { selectBar.style.left = ''; selectBar.style.top = ''; return; }
    const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
    const left = Math.min(ra.left, rb.left), right = Math.max(ra.right, rb.right);
    const top = Math.min(ra.top, rb.top), bottom = Math.max(ra.bottom, rb.bottom);
    selectBar.style.left = `${(left + right) / 2}px`;
    selectBar.style.top = `${(top + bottom) / 2}px`;
  }
  window.addEventListener('resize', () => { if (selectMode) { placeSelectBar(); tuckSelectBar(); } });
  // (and as the page scrolls under it — the logged-out page's preview
  // scrolls inside its own panel: the bar stays over lists 1 and 2)
  // On the logged-out page the bar steps aside while the preview's list 3
  // is out of view (at the foot of a phone's screen it sat over the
  // headline and the log-in card); the picks are kept, and it's back with
  // the preview. Once a frame at most.
  const tuckSelectBar = () => {
    if (!selectBar) return;
    const card = document.getElementById('card-unfollowers');
    let away = false;
    if (selectMode && card && document.body.classList.contains('auth-logged-out')) {
      const r = card.getBoundingClientRect();
      away = r.bottom < 120 || r.top > window.innerHeight - 80;
    }
    selectBar.classList.toggle('aside', away);
  };
  let barFrame = 0;
  document.addEventListener('scroll', () => {
    if (!selectMode || !selectBar || barFrame) return;
    barFrame = requestAnimationFrame(() => {
      barFrame = 0;
      if (!selectMode || !selectBar) return;
      if (selectBar.classList.contains('over-lists')) placeSelectBar();
      tuckSelectBar();
    });
  }, { capture: true, passive: true });
  // (and as lists 1 and 2 change size: widened past 1024px, it was placed
  // while they were still coming in, 2px wide, and left half off the screen)
  if (window.ResizeObserver) {
    const ro = new ResizeObserver(() => { if (selectMode) placeSelectBar(); });
    ['card-following', 'card-followers'].forEach(id => { const el = document.getElementById(id); if (el) ro.observe(el); });
  }
  // Escape cancels select, like the bar's cancel (unless a pop-up is open,
  // which Escape closes instead).
  // (caught first, before the page's own Escape closes what's open: one
  // Escape closed settings or a menu and ended select too — the picks lost)
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !selectMode) return;
    // (logged out, that panel is the page itself — Escape never ended the preview's select)
    if (document.querySelector('.modal-overlay:not(.hidden), body:not(.auth-logged-out) #auth-dropdown.show, .dropdown-menu.show, .love-overlay.show')) return;
    setSelectMode(false);
  }, true);
  // List 3 re-renders (a search, a row leaving, switching accounts) rebuilt
  // the rows without their selected outline, and the count kept usernames
  // that were no longer there.
  function keepSelection() {
    if (!selectMode) return;
    // Another account picked: select ends (a username both accounts have
    // stayed picked, unmarked, and was starred in the other account)
    if (selectAcc !== accKey()) { setSelectMode(false); return; }
    if (selectOnPending()) {
      // (another account's pending requests: the selection was kept over them)
      const here = new Set((extraListsNow().pending || []).map(u => u.username));
      [...selected].forEach(n => { if (!here.has(n)) selected.delete(n); });
      if (!here.size) setSelectMode(false); else updateSelectCount();
      return;
    }
    // Nothing left to select (the account was deselected, the last row
    // left): select ends, instead of its bar staying up over an empty list.
    if (!state.unfollowers.length) { setSelectMode(false); return; }
    // (only rows on show stay picked: ones the search hides were still
    // counted, and starred or unfollowed with the rest)
    const q = searchQuery(elements.searchUnfollowers);
    const here = new Set(state.unfollowers.filter(u => !q || String(u.originalUsername || u.username || '').toLowerCase().includes(q) || (u.fullName && u.fullName.toLowerCase().includes(q))).map(u => u.username));
    [...selected].forEach(n => { if (!here.has(n)) selected.delete(n); });
    elements.listUnfollowers.classList.add('select-mode');
    elements.listUnfollowers.querySelectorAll('.user-row').forEach(r => r.classList.toggle('multi-selected', selected.has(r.dataset.username)));
    updateSelectCount();
  }
  function updateSelectCount() {
    if (!selectBar) return;
    // The number counts to its new value on the list 3 slide while the
    // pill eases to its new width (the bar, sized to its content, follows
    // along); the word "selected" is written once and never changes.
    const count = selectBar.querySelector('.row-select-count');
    countSelected(count, selected.size, selectBar.classList.contains('show'));
    selectBar.querySelectorAll('[data-bulk]:not([data-bulk="cancel"])').forEach(b => { b.disabled = selected.size === 0; });
  }
  function countSelected(count, n, animate) {
    let num = count.querySelector(':scope > .count-num');
    if (!num) {
      num = document.createElement('span');
      num.className = 'count-num';
      num.textContent = fmtNum(readNum(count.textContent) || 0);
      count.replaceChildren(num, document.createTextNode('\u00a0selected'));
    }
    if (!animate) { if (num._count) cancelAnimationFrame(num._count.raf); num._count = null; num.style.width = ''; num.textContent = fmtNum(n); return; }
    countTo(num, readNum(num.textContent) || 0, n);
  }
  // Pending requests' rows, in select mode.
  document.addEventListener('click', (e) => {
    if (!selectMode || !selectOnPending()) return;
    const row = e.target.closest('.results-extra[data-sub="pending"] .user-row');
    if (!row || row.classList.contains('username-exit')) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const name = row.dataset.username;
    if (selected.has(name)) selected.delete(name); else selected.add(name);
    row.classList.toggle('multi-selected', selected.has(name));
    updateSelectCount();
  }, true);
  elements.listUnfollowers.addEventListener('click', (e) => {
    if (!selectMode) return;
    const row = e.target.closest('.user-row');
    if (!row || row.classList.contains('username-exit')) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const name = row.dataset.username;
    if (selected.has(name)) selected.delete(name); else selected.add(name);
    row.classList.toggle('multi-selected', selected.has(name));
    updateSelectCount();
  }, true);
  function bulkAction(kind) {
    if (kind === 'cancel' || selected.size === 0) { setSelectMode(false); return; }
    if (typeof importsRunning !== 'undefined' && importsRunning > 0) { sayAccountsBusy(); return; }
    if (selectOnPending()) {
      const names = [...selected];
      setSelectMode(false);
      movePending(names, kind === 'star' ? 'star' : 'unfollow', null);
      return;
    }
    const snap = snapshot();
    const acc = accKey();
    const users = state.unfollowers.filter(u => selected.has(u.username));
    if (kind === 'star') {
      const have = new Set(state.starred.map(u => u.username));
      users.forEach(u => { if (!have.has(u.username)) state.starred.unshift({ ...u, account: acc }); });
    } else if (kind === 'unfollow') {
      const have = new Set(state.unfollowed.map(u => u.username));
      users.forEach(u => { if (!have.has(u.username)) state.unfollowed.unshift({ ...u, account: acc }); });
    }
    const n = users.length;
    setSelectMode(false);
    saveCurrentAccountData();
    calculateUnfollowers({ animate: true }); // they slide out of list 3
    offerUndo(snap, `${plural(n, 'account')} ${kind === 'star' ? 'starred' : 'unfollowed'}`);
  }

  // ---------- list 3 views: a tab switcher above list 3's box ----------
  // Same bar and sliding highlight as the instructions window. Switching
  // only swaps what's inside list 3's box: the old view slides out, the new
  // one slides in, in the direction of the tab — together 450ms on the
  // highlight's easing, so the content lands as the highlight does.
  const VIEWS = [
    ['results', 'results'], ['changes', 'changes'], ['mutuals', 'mutuals'], ['fans', 'fans'],
    ['compare', 'compare'], ['stats', 'stats']
  ];
  // The switchers inside views, and the tab each one is on (results and
  // stats remember theirs on this device).
  const SUB_TABS = {
    changes: [['lost', 'unfollowed you'], ['history', 'unfollower history'], ['new', 'new followers'], ['stopped', 'you stopped following'], ['started', 'you started following']],
    stats: [['overview', 'overview'], ['timeline', 'timeline']],
    results: [['unfollowers', 'unfollowers'], ['pending', 'pending requests'], ['closeFriends', 'close friends'], ['blocked', 'blocked'], ['restricted', 'restricted']]
  };
  const savedSub = (key, view) => {
    const v = storageGet(key); if (SUB_TABS[view].some(t => t[0] === v)) return v;
    return SUB_TABS[view][0][0];
  };
  const subTab = { changes: 'lost', stats: savedSub('stats_sub', 'stats'), results: savedSub('results_sub', 'results') };
  let viewNav = null;
  let altView = null;
  let currentView = 'results';
  let viewToken = 0;
  function buildViewSwitcher() {
    const box = document.querySelector('#card-unfollowers .results-container');
    if (!box || viewNav) return;
    // Open on the view you were last on (saved on this device), without a
    // slide — not always back on results after a reload.
    let saved = 'results';
    saved = storageGet('list3_view') || 'results';
    if (!VIEWS.some(v => v[0] === saved)) saved = 'results';
    currentView = saved;
    viewNav = document.createElement('div');
    viewNav.className = 'instructions-steps-nav list3-views';
    viewNav.innerHTML = `<div class="instructions-nav-indicator list3-views-indicator"></div>
      ${VIEWS.map(([id, label]) => `<button class="insights-tab${id === saved ? ' active' : ''}" data-view="${id}">${label}</button>`).join('')}`;
    box.parentNode.insertBefore(viewNav, box);
    altView = document.createElement('div');
    altView.className = `list3-alt-view${saved === 'results' ? ' hidden' : ''}`;
    box.appendChild(altView);
    if (saved !== 'results') {
      box.classList.add('showing-alt');
      settleRender(); // drawn once the data has loaded (see below)
    }
    viewNav.addEventListener('click', (e) => {
      const tab = e.target.closest('[data-view]');
      if (!tab) return;
      e.stopPropagation();
      showView(tab.dataset.view);
    });
    // Compare's account pickers: the import files menu's open and close.
    const closeCompareMenus = (except) => altView.querySelectorAll('.compare-pick').forEach(p => {
      if (p === except) return;
      const menu = p.querySelector('.compare-menu');
      menu.classList.remove('show');
      menu.inert = true;
      p.querySelector('.compare-pick-btn').classList.remove('active');
    });
    // (a tap outside an open one only closes it, like the other menus)
    document.addEventListener('click', (e) => {
      if (!altView.querySelector('.compare-menu.show') || e.target.closest('.compare-pick')) return;
      closeCompareMenus();
      e.preventDefault();
      e.stopPropagation();
    }, true);
    // (and Escape, as the other menus)
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || !altView.querySelector('.compare-menu.show')) return;
      closeCompareMenus();
      e.preventDefault();
    });
    altView.addEventListener('click', (e) => {
      const pickBtn = e.target.closest('.compare-pick-btn');
      if (pickBtn) {
        e.stopPropagation();
        const pick = pickBtn.closest('.compare-pick');
        const menu = pick.querySelector('.compare-menu');
        closeCompareMenus(pick);
        const on = menu.classList.toggle('show');
        menu.inert = !on;
        pickBtn.classList.toggle('active', on);
        return;
      }
      const item = e.target.closest('.compare-menu .dropdown-item-btn');
      if (item) {
        e.stopPropagation();
        const pick = item.closest('.compare-pick');
        // (closed after the redraw: the pickers are taken out of the page and put back by it, which ended the menu's
        // closing at once — it vanished in one frame where every other menu eases shut)
        if (pick.dataset.v !== item.dataset.v) { pick.dataset.v = item.dataset.v; renderView(); void altView.offsetWidth; }
        closeCompareMenus();
        return;
      }
      const box = e.target.closest('.insights-stat');
      if (box) {
        // (pressed from the keyboard and its view goes: the focus moves to the view's tab — it went to nothing with the box)
        let viaKeys = false;
        try { viaKeys = box.matches(':focus-visible'); } catch (err) { /* an old browser: left alone */ }
        safe(() => goToStat([...box.parentNode.children].indexOf(box)), 'stat box');
        // (looked at a few times: the view changes a moment later, its old pane goes after its push)
        if (viaKeys) [0, 120, 700].forEach(ms => setTimeout(() => {
          const at = document.activeElement;
          if (at && at !== document.body && at !== box) return; // (the focus is somewhere by now)
          if (at === box && box.isConnected && !box.closest('.pane-leaving')) return; // (its view stayed)
          const tab = viewNav && viewNav.querySelector('button.active');
          if (tab) tab.focus({ preventScroll: true });
        }, ms));
        return;
      }
      const tab = e.target.closest('[data-sub]');
      if (tab) { e.stopPropagation(); showAltSub(tab.dataset.sub); }
    });
    // Park the highlight under "results" once the bar has a size.
    // Re-places the highlight after a real change in the tabs' size or
    // position. iPhone Safari fires "resize" constantly (its toolbars grow
    // and shrink); re-placing then cut the slide short and it snapped onto
    // the tab. A slide that's playing, or a highlight already on its tab,
    // is left alone.
    const place = () => {
      const active = viewNav.querySelector('.insights-tab.active');
      if (!active || !active.offsetWidth) return;
      const indicator = viewNav.querySelector('.list3-views-indicator');
      const running = (indicator._anims || []).some(a => a.playState === 'running');
      const pos = indicator._pos;
      if (running || (pos && Math.abs(pos.x - active.offsetLeft) < 0.5 && Math.abs(pos.w - active.offsetWidth) < 0.5)) return;
      indicator._pos = null;
      moveInstructionsIndicator(indicator, active);
      // A restored tab near the end (stats) scrolled into view.
      const right = active.offsetLeft + active.offsetWidth + 12;
      if (right > viewNav.scrollLeft + viewNav.clientWidth) viewNav.scrollLeft = right - viewNav.clientWidth;
      else if (active.offsetLeft - 12 < viewNav.scrollLeft) viewNav.scrollLeft = Math.max(0, active.offsetLeft - 12);
    };
    requestAnimationFrame(place);
    // Once the font has loaded the tabs have their real widths.
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { place(); placeChangesIndicator(); });
    window.addEventListener('resize', place);
    // Searching or jumping to list 3 by keyboard brings the results back.
    // Only once something is typed (just tapping the search box leaves you
    // where you are); one step (two queued separately, the second
    // replaced the first).
    elements.searchUnfollowers && elements.searchUnfollowers.addEventListener('input', () => elements.searchUnfollowers.value.trim() && (currentView !== 'results' || subTab.results !== 'unfollowers') && queueSwitch(viewGate, () => {
      if (currentView === 'results') { switchResultsSub('unfollowers'); return; }
      jumpResultsSub('unfollowers'); // not on screen: no slide needed
      switchView('results');
    }));
    if (window.ResizeObserver) new ResizeObserver(place).observe(viewNav);
  }
  // What's showing in the box for a view.
  const viewEls = (view) => view === 'results'
    ? [elements.listUnfollowers, document.getElementById('unfollowers-empty-state')].filter(el => el && !el.classList.contains('hidden'))
    : [altView];
  // One tab switch at a time: a tap early in a slide waits until the slide
  // is well on its way (script.js's SWITCH_WAIT of its time), then goes (only
  // the latest such tap) and carries on smoothly from there. Waiting longer
  // felt laggy going through tabs; not waiting at all cut slides short and
  // looked broken. One gate for every switcher here (list 3's views, the
  // tabs inside them, the phone's lists).
  function queueSwitch(gate, run) { gated('view', run); }
  // A tab switches the moment the mouse comes down on it, not when it lifts
  // (the owner's, Nov 27, 2026: "still laggy", "nothing moves at first"). A
  // finger: at once on a tap too — as it lifts, or 90ms after it came down if
  // it's still holding still — but never a finger that came down on the bar
  // to scroll the page (or the bar) on: one that moves past 8px, or that the
  // browser takes for a scroll, switches nothing (switched at its touch, a
  // scroll started over a tab bar changed tabs). The click that follows a
  // switch is dropped; keys click as before.
  let downTab = null, downAt = 0, held = null;
  const commit = (tab) => { held = null; downTab = tab; downAt = performance.now(); tab.click(); downTab = tab; downAt = performance.now(); };
  const letGo = () => { if (held) { clearTimeout(held.timer); held = null; } };
  document.addEventListener('pointerdown', (e) => {
    letGo();
    if (!e.isPrimary || e.button !== 0) return;
    const tab = e.target.closest && e.target.closest('.insights-tab');
    if (!tab || tab.disabled) return;
    if (e.pointerType === 'mouse') { commit(tab); return; }
    held = { tab, x: e.clientX, y: e.clientY, id: e.pointerId, timer: setTimeout(() => { if (held && held.tab === tab && tab.isConnected) commit(tab); }, 90) };
  }, true);
  document.addEventListener('pointermove', (e) => {
    if (held && e.pointerId === held.id && Math.hypot(e.clientX - held.x, e.clientY - held.y) > 8) letGo();
  }, true);
  document.addEventListener('pointerup', (e) => { if (held && e.pointerId === held.id && held.tab.isConnected) commit(held.tab); }, true);
  document.addEventListener('pointercancel', letGo, true);
  document.addEventListener('click', (e) => {
    if (!downTab || !e.isTrusted) return;
    const tab = e.target.closest && e.target.closest('.insights-tab');
    const ours = tab === downTab && performance.now() - downAt < 1500;
    downTab = null;
    if (ours) { e.stopPropagation(); e.preventDefault(); }
  }, true);
  // Shared by every switcher (list 3's views and the tabs inside them): a
  // view tapped right after a tab inside it waits too, or the bar slid away
  // while its own tabs were still gliding back across it.
  const viewGate = {};
  function showView(view) {
    queueSwitch(viewGate, () => switchView(view));
  }
  function switchView(view) {
    if (!viewNav || view === currentView) return;
    if (!VIEWS.some(v => v[0] === view)) return; // (a name an older version saved: no tab of it)
    clearTimeout(settleTimer); // a switch takes over from the load-time draw
    if (altView) altView.style.opacity = '';
    const ids = VIEWS.map(v => v[0]);
    const dir = ids.indexOf(view) > ids.indexOf(currentView) ? 1 : -1;
    const tabs = [...viewNav.querySelectorAll('[data-view]')];
    const active = tabs.find(t => t.dataset.view === view);
    tabs.forEach(t => t.classList.toggle('active', t === active));
    moveInstructionsIndicator(viewNav.querySelector('.list3-views-indicator'), active);
    // Same scroll rule as the instructions bar: peek at the next tab.
    const left = active.offsetLeft - 12, right = active.offsetLeft + active.offsetWidth + (active.nextElementSibling ? 38 : 12);
    if (left < viewNav.scrollLeft) scrollInstructionsNav(viewNav, Math.max(0, left));
    else if (right > viewNav.scrollLeft + viewNav.clientWidth) scrollInstructionsNav(viewNav, right - viewNav.clientWidth);

    if (view !== 'results' && selectMode) setSelectMode(false);
    // (a view that came from another device is already the saved one: not
    // sent back — every device following it uploaded the whole row again)
    if (storageGet('list3_view') !== view) { storageSet('list3_view', view); pushToCloud({ slow: true }); }
    currentView = view;
    const box = altView.parentNode;
    const w = boxWidth() + PANE_GAP; // (mid-push a gap between the two — the dashboard's)
    const listEls = resultsEls;
    const panes = () => [...altView.querySelectorAll(':scope > .insights-pane')];
    // Tapping again mid-slide: everything carries on from where it's drawn
    // right now (no snapping back). Record it, then stop the old slide.
    const at = new Map();
    const track = (el) => {
      if (!el || at.has(el) || !el.getClientRects().length) return;
      const cs = getComputedStyle(el);
      at.set(el, { x: new DOMMatrixReadOnly(cs.transform).m41 || 0, o: +cs.opacity, v: slideSpeed(el) });
    };
    [...listEls(), altView, ...panes()].forEach(track);
    at.forEach((_, el) => el.getAnimations().forEach(an => an.cancel()));
    panes().forEach(p => { p.style.transform = ''; p.style.opacity = ''; });
    clearTimeout(switchTimer);
    // When the whole box moves (to or from the results), the pages inside
    // it keep the offset they were drawn at, so nothing jumps inside it.
    const freezePanes = () => panes().forEach(p => {
      const a = at.get(p);
      if (a && (Math.abs(a.x) > 0.5 || a.o < 0.99)) { p.style.transform = `translateX(${a.x}px)`; p.style.opacity = a.o; }
    });

    let incoming = [];
    const leaving = [];
    const altShowing = !altView.classList.contains('hidden') && !altView.classList.contains('view-leaving');
    if (view === 'results') {
      box.classList.remove('showing-alt');
      // Back in the flow (a list still sliding between results tabs stays
      // pinned until it has gone).
      listEls().forEach(el => { el.classList.remove('view-leaving'); if (!el.classList.contains('pane-out')) clearPin(el); });
      incoming = listEls();
      if (at.has(altView)) { freezePanes(); altView.classList.add('view-leaving'); leaving.push(altView); }
      else altView.classList.add('hidden');
    } else if (!altShowing) {
      // From the results (or on its way there): the list goes, the view box
      // comes — the same box turning round if it was the one leaving.
      // Pinned where they are (the switcher on top, the list under it) while
      // they slide away over the box.
      const going = listEls().filter(el => at.has(el) || el.getClientRects().length);
      pinAll(box, going.filter(el => !el.classList.contains('pane-out') && !el.classList.contains('view-leaving')));
      going.forEach(el => { el.classList.add('view-leaving'); leaving.push(el); });
      const live = altView.querySelector(':scope > .insights-pane:not(.pane-leaving)');
      altView.classList.remove('view-leaving', 'hidden');
      box.classList.add('showing-alt');
      // Its page is only reused while it's still sliding (turning round);
      // one put away earlier is drawn again — the data may have changed
      // since (an import on the results, say).
      let turned = null;
      if (live && live.dataset.view !== view && at.has(altView)) {
        // The box turning round for ANOTHER view (a view, the results, a
        // different view, all within one push): its page leaves inside it
        // and the new one comes in, as between two views — the page was
        // redrawn in place, one view's words swapped for another's in a
        // box still half-way across.
        let target = panes().find(p => p.dataset.view === view);
        const others = panes().filter(p => p !== target);
        const scroll = altView.scrollTop;
        others.forEach(p => { if (!p.classList.contains('pane-leaving')) { p.classList.add('pane-leaving'); p.style.top = `${12 - scroll}px`; } });
        if (target) {
          target.classList.remove('pane-leaving');
          target.style.top = '';
          altView._html = renderView(true);
        } else {
          const scrolled = others.flatMap(p => [...p.querySelectorAll('.changes-nav')].filter(el => el.scrollLeft).map(el => [el, el.scrollLeft]));
          others.forEach(p => p.remove());
          renderView(false, true);
          target = altView.querySelector(':scope > .insights-pane');
          others.forEach(p => altView.appendChild(p));
          scrolled.forEach(([el, x]) => { el.scrollLeft = x; });
          // (in from the side its tab is on, seen from the page it replaces)
          at.set(target, { x: (ids.indexOf(view) > ids.indexOf(live.dataset.view) ? 1 : -1) * w, o: PUSH_DIM, v: 0 });
        }
        altView.scrollTop = 0;
        leaving.push(...others);
        turned = target;
      }
      else if (!live || live.dataset.view !== view || !at.has(altView)) { panes().filter(p => p !== live).forEach(p => p.remove()); renderView(false, true); altView.scrollTop = 0; }
      else {
        altView._html = renderView(true);
        // The page that's coming back was drawn off-centre inside the box:
        // the box takes over that offset, the page sits centred in it.
        const a = at.get(live), b = at.get(altView);
        if (a && b) at.set(altView, { x: b.x + a.x, o: Math.min(b.o, a.o) });
        // Pages still on their way out inside the box finish leaving from
        // where they're drawn (relative to the box's new place).
        altView.querySelectorAll(':scope > .insights-pane.pane-leaving').forEach(p => {
          const f = at.get(p) || { x: 0, o: PUSH_DIM };
          const rel = f.x - (a ? a.x : 0);
          // (the whole width at .35, the financial dashboard's push)
          const to = rel < 0 ? rel - w : rel + w;
          if (typeof p.animate === 'function') p.animate([{ transform: `translateX(${rel}px)`, opacity: f.o }, { transform: `translateX(${to}px)`, opacity: PUSH_DIM }], { duration: 450, easing: TAB_MOTION.in.easing, fill: 'forwards' });
          else p.remove();
        });
      }
      incoming = turned ? [turned, altView] : [altView];
    } else {
      // View to view inside the box: the page you go to may still be on its
      // way out — it turns round; otherwise it's drawn.
      let target = panes().find(p => p.dataset.view === view);
      const others = panes().filter(p => p !== target);
      const scroll = altView.scrollTop;
      others.forEach(p => { if (!p.classList.contains('pane-leaving')) { p.classList.add('pane-leaving'); p.style.top = `${12 - scroll}px`; } });
      if (target) {
        target.classList.remove('pane-leaving');
        target.style.top = '';
        altView._html = renderView(true);
      } else {
        // (taken out and put back, a pane forgets how far its bars were scrolled: kept, or its tab bar leapt back to its start)
        const scrolled = others.flatMap(p => [...p.querySelectorAll('.changes-nav')].filter(el => el.scrollLeft).map(el => [el, el.scrollLeft]));
        others.forEach(p => p.remove());
        renderView(false, true);
        target = altView.querySelector(':scope > .insights-pane');
        others.forEach(p => altView.appendChild(p));
        scrolled.forEach(([el, x]) => { el.scrollLeft = x; });
      }
      altView.scrollTop = 0;
      incoming = [target];
      // (the box itself still arriving from the results — a second tab
      // tapped within the push: it carries on in from where it's drawn.
      // Its slide was stopped with the rest and never begun again, so the
      // box leapt the rest of the way, at full strength, in one frame)
      const boxAt = at.get(altView);
      if (boxAt && (Math.abs(boxAt.x) > 0.5 || boxAt.o < 0.99)) incoming.push(altView);
      leaving.push(...others);
      listEls().filter(el => el.classList.contains('view-leaving')).forEach(el => leaving.push(el));
    }
    refreshToolbar();
    centerSoon();
    if (typeof altView.animate !== 'function') { finishSwitch(); return; }
    const D = TAB_MOTION.in.duration;
    const timing = slideTiming; // every trip, an interrupted one too, takes the full 450ms (the dashboard's push) — begun at the speed it had
    {
    let longest = 0;
    incoming.forEach(el => {
      const from = at.has(el) ? at.get(el) : { x: dir * w, o: PUSH_DIM };
      const t = timing(-from.x, from.v);
      longest = Math.max(longest, t.duration);
      el.animate([{ transform: `translateX(${from.x}px)`, opacity: from.o }, { transform: 'translateX(0)', opacity: 1 }], t);
    });
    // Like a carousel in tab order: a page for a tab left of the one you
    // chose leaves to the left, one to its right leaves to the right — so
    // however fast you tap, the pages keep their order on screen.
    const order = (v) => VIEWS.findIndex(x => x[0] === v);
    const viewOf = (el) => el === altView
      ? ((altView.querySelector(':scope > .insights-pane:not(.pane-leaving)') || {}).dataset || {}).view
      : el.classList.contains('insights-pane') ? el.dataset.view : 'results';
    const targetOrder = order(view);
    leaving.forEach(el => {
      const from = at.has(el) ? at.get(el) : { x: 0, o: 1 };
      const o = order(viewOf(el));
      const to = (o >= 0 ? o < targetOrder : dir > 0) ? -w : w;
      const t = timing(to - from.x, from.v);
      longest = Math.max(longest, t.duration);
      el.animate([{ transform: `translateX(${from.x}px)`, opacity: from.o }, { transform: `translateX(${to}px)`, opacity: PUSH_DIM }], { ...t, fill: 'forwards' });
    });
    const token = ++viewToken;
    viewPushUntil = performance.now() + longest + 30;
    switchTimer = setTimeout(() => { if (token === viewToken) finishSwitch(); }, longest + 30);
    }
  }
  let switchTimer = null;
  // (until when a view push is playing: a redraw for changed data waits for it — see refreshView)
  let viewPushUntil = 0;
  let refreshLater = null;
  // Once a switch has played out: what slid away is put away.
  function finishSwitch() {
    if (!altView) return;
    altView.querySelectorAll(':scope > .insights-pane.pane-leaving').forEach(p => p.remove());
    const box = altView.parentNode;
    // The results slid away: a results tab switch it cut short is put away
    // too. (Back on the results, one that's playing carries on.)
    if (currentView !== 'results') settleSub(box);
    [resultsSubnav, ...resultsPanes()].forEach(el => {
      if (!el || !el.classList.contains('view-leaving')) return;
      el.getAnimations().forEach(an => an.cancel());
      el.classList.remove('view-leaving');
      if (!el.classList.contains('pane-out')) clearPin(el);
    });
    if (currentView === 'results') {
      altView.getAnimations().forEach(an => an.cancel());
      altView.classList.remove('view-leaving');
      altView.classList.add('hidden');
      altView.querySelectorAll(':scope > .insights-pane').forEach(p => { p.style.transform = ''; p.style.opacity = ''; });
    }
  }
  // Keep the open view current as the data changes (imports, account
  // switches, unfollows).
  // The data behind a view changed (an account picked or dropped, files
  // imported): the old content fades up and away while the new comes in
  // piece by piece. Stats animates its own numbers and graph instead.
  // While the page loads, the data arrives in steps (nothing, this device's
  // copy, the cloud's), and drawing each one made the view's text flicker.
  // So for the first few seconds (or until you touch the page) the view
  // waits for the data to settle, then draws once and fades in.
  let pageLoading = true;
  setTimeout(() => { pageLoading = false; }, 4000);
  // A tap or a key ends it (not a scroll: touching to scroll ended it early).
  ['click', 'keydown'].forEach(ev => window.addEventListener(ev, () => { pageLoading = false; }, { once: true, capture: true }));
  let settleTimer = null;
  // A reload shows the tab's content straight away, already in place like
  // the rest of the page (it used to wait for the data to settle, hidden,
  // then fade in): each step of data just redraws it where it is, with no
  // motion, and only when it actually changed.
  function settleRender() {
    if (!altView) return;
    clearTimeout(settleTimer);
    altView.style.opacity = '';
    if (currentView === 'results') return;
    if (altView._html !== undefined && renderView(true) === altView._html) return;
    renderView();
  }
  function refreshView() {
    if (currentView === 'results' || !altView) return;
    // Mid account switch (the last account's usernames still sliding out,
    // the new ones waiting): any redraw waits for it to finish — redrawing
    // now put the new usernames on screen over the leaving ones.
    if (holdRedraw(altView, refreshView)) return;
    if (pageLoading) { settleRender(); return; }
    // Mid merge (the cloud's copy down, this device's newer changes not yet
    // put back over it): the redraw waits for the merged data — drawn now,
    // a view showed the older copy for a frame and its rows slid twice (an
    // import made here with another device open: the changes view played
    // its rows out and in again two seconds later).
    if (typeof mergingCloud !== 'undefined' && mergingCloud) { clearTimeout(refreshLater); refreshLater = setTimeout(refreshView, 60); return; }
    // Mid view push (an undo, a star or an import landing while one view
    // slides out and another in): the redraw waits for the push to end —
    // drawn now, it replaced both pages where they were: the one leaving
    // vanished half-way out and the one arriving sat in place at once.
    clearTimeout(refreshLater);
    const wait = viewPushUntil - performance.now();
    if (wait > 0) { refreshLater = setTimeout(refreshView, wait + 20); return; }
    if (currentView === 'stats') { renderView(); return; }
    if (renderView(true) === altView._html) return; // nothing changed
    const oldPane = altView.querySelector('.insights-pane:not(.pane-leaving)');
    const scroll = altView.scrollTop;
    // (another account's: from the top, as list 3 — it opened where the
    // last account's list had been scrolled to)
    // (the account its last real draw was for: kept by renderView itself)
    const swapped = altView._acc !== undefined && altView._acc !== accKey();
    renderView();
    // Its usernames already slid in and out like list 3's rows: done.
    // (to the top on the list 3 slide, the bar and the leaving rows with it — set at once, they jumped)
    if (altView._rowsSlid) { if (swapped) glideScrollTop(altView, 0); else altView.scrollTop = scroll; return; }
    if (swapped) glideScrollTop(altView, 0); else altView.scrollTop = 0;
    if (!oldPane || typeof oldPane.animate !== 'function') return;
    oldPane.classList.add('pane-leaving');
    // The changes view's switcher stays put (the new one sits exactly where
    // the old one was); only what's under it swaps.
    // So do the views' explanation lines ("they follow you, but you don't
    // follow them back"): they don't animate at all.
    oldPane.querySelectorAll(':scope > .changes-nav, :scope > .insights-sub').forEach(el => { el.style.visibility = 'hidden'; });
    oldPane.style.top = `${12 - scroll}px`;
    altView.appendChild(oldPane);
    // Empty texts leave with the one empty-text fade, not the window motion.
    oldPane.querySelectorAll('.dropdown-empty-message').forEach(m => { fadeGhostOut(m); m.style.visibility = 'hidden'; });
    // Gone once it has faded — and also if the fade gets interrupted (a
    // phone can while the page is still loading), with a backup timer: a
    // leftover used to sit on top of the new content after a reload.
    const drop = () => oldPane.remove();
    oldPane.animate(MODAL_OUT, LEAVE).finished.then(drop, drop);
    setTimeout(drop, LEAVE.duration + 400);
    // The new content comes in as the old goes, crossing (the financial
    // dashboard's text and pane changes cross; this waited for the old first)
    contentIn(altView.querySelector('.insights-pane:not(.pane-leaving)'));
  }
  // The new content comes in as one block, the exit played backwards
  // (the changes view's switcher stays put, only what's under it moves).
  function contentIn(pane, delay = 0) {
    if (!pane || typeof pane.animate !== 'function') return;
    [...pane.children]
      .filter(ch => !ch.matches('.changes-nav, .insights-sub') && !(ch.matches('.changes-pane') && !ch.classList.contains('active')))
      .forEach(el => {
        // An empty text (alone, or all its list holds) comes in with the
        // one empty-text fade.
        const onlyEmpty = el.matches('.dropdown-empty-message') || (el.children.length === 1 && el.firstElementChild.matches('.dropdown-empty-message'));
        if (onlyEmpty) fadeEmptyIn(el, delay);
        else el.animate(MODAL_IN, { duration: 450, easing: MODAL_EASE, delay, fill: 'backwards' });
      });
  }


  const followingSet = () => new Set(state.following.map(u => u.username));
  const followersSet = () => new Set(state.followers.map(u => u.username));
  // Every username list (changes, mutuals, fans, compare, the results
  // tabs) uses list 3's own row box: avatar, @name, a note under it, and
  // the profile arrow (plus the X where a row can be removed).
  const STAR_ICON = '<svg viewBox="0 0 24 24" width="14" height="14" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg>';
  const TRASH_ICON = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>';
  // dismiss: true (the X) or 'pending' (star, unfollow and the X, like
  // list 3's own rows: starred/unfollowed ones move to those submenus).
  const boxRowHtml = (u, noteOf, dismiss) => {
    const href = esc(safeProfileUrl(u));
    const name = u.originalUsername || u.username;
    const note = noteOf && noteOf(u);
    return `<div class="user-row" data-username="${esc(u.username)}">
          <div class="user-info">
            <a href="${href}" target="_blank" rel="noopener" class="user-avatar-link" title="open instagram profile"><div class="user-avatar">${esc(name.substring(0, 2))}</div></a>
            <div class="user-details"><a href="${href}" target="_blank" rel="noopener" class="user-link"><span class="glide-box"><span class="glide-inner">@${esc(name)}</span></span></a>${note ? `<span class="user-fullname"><span class="glide-inner" dir="auto">${esc(note)}</span></span>` : ''}</div>
          </div>
          <div class="user-meta"><div class="user-row-actions">
            ${dismiss === 'pending' ? `<button class="action-star" aria-label="star" title="star">${STAR_ICON}</button><button class="action-delete" aria-label="unfollow" title="unfollow">${TRASH_ICON}</button>` : ''}
            <a href="${href}" target="_blank" rel="noopener" class="action-arrow" aria-label="open instagram profile" title="open instagram profile">${ARROW_ICON}</a>
            ${dismiss ? `<button class="action-dismiss" aria-label="remove from this list" title="remove from this list">${X_ICON}</button>` : ''}
          </div></div>
        </div>`;
  };
  // Long lists: the first LIST_PAGE (script.js) now, the rest a page at a
  // time behind a loading sign at the end (wireRowsMore). The rest waits
  // here under a key made from the list itself, so the same list gives the
  // same HTML (the views compare HTML to skip needless redraws).
  const moreRows = new Map();
  const boxRowsHtml = (users, empty, noteOf, dismiss) => {
    if (!users.length) return empty ? `<div class="dropdown-empty-message">${empty}</div>` : '';
    let more = '';
    if (users.length > LIST_PAGE) {
      // (every username and note in it: the first and last alone, a list
      // that changed in its middle drew the same — never redrawn, its later
      // pages the old list's)
      let h = 2166136261;
      for (const u of users) { const t = `${u.username}\u0001${noteOf ? noteOf(u) || '' : ''}\u0002`; for (let i = 0; i < t.length; i++) h = Math.imul(h ^ t.charCodeAt(i), 16777619); }
      const key = `${users.length}|${(h >>> 0).toString(36)}|${dismiss || 0}`;
      moreRows.delete(key); if (moreRows.size >= 40) moreRows.delete(moreRows.keys().next().value); // (the oldest only: clearing them all could drop one just drawn, not yet wired)
      moreRows.set(key, { users, noteOf, dismiss });
      more = `<div class="rows-more" data-more-key="${esc(key)}" role="status" aria-label="loading more"><span class="rows-more-spinner" aria-hidden="true"></span></div>`;
    }
    return `<div class="pending-list">${users.slice(0, LIST_PAGE).map(u => boxRowHtml(u, noteOf, dismiss)).join('')}${more}</div>`;
  };
  // Hooks up each new loading sign: once scrolled to, the next page comes
  // in (and a new sign after it, if there's still more).
  function wireRowsMore(root) {
    root.querySelectorAll('.rows-more[data-more-key]').forEach(el => {
      if (el._loadMore || !el.parentNode.classList.contains('pending-list')) return; // (a sign's fading copy — captureGhost — is no list's: wired, it loaded rows into list 3's box)
      const entry = moreRows.get(el.dataset.moreKey);
      if (!entry) { el.remove(); return; }
      const list = el.parentNode;
      el._loadMore = () => {
        // From just after the last one shown (counted by how many rows there
        // are, rows that had left made the next page repeat usernames)
        const rows = [...list.querySelectorAll(':scope > .user-row')];
        const shownNames = new Set(rows.map(r => r.dataset.username));
        let start = 0;
        entry.users.forEach((u, i) => { if (shownNames.has(u.username)) start = i + 1; });
        const next = entry.users.slice(start, start + LIST_PAGE).filter(u => !shownNames.has(u.username));
        dropExitSpacers(list);
        list.insertAdjacentHTML('beforeend', next.map(u => boxRowHtml(u, entry.noteOf, entry.dismiss)).join(''));
        { let r = list.lastElementChild; for (let k = next.length; k > 0 && r; k--, r = r.previousElementSibling) fadeIn(r); } // (the next page fades in, never popping)
        if (start + LIST_PAGE < entry.users.length) {
          const sign = makeRowsMore(el._loadMore);
          list.appendChild(sign);
        }
      };
      watchRowsMore(el);
    });
  }
  // A list drawn again keeps as many rows as it had loaded: drawn with its
  // first page only, every row past it slid out as if gone (and the list
  // shrank back to a loading sign).
  const shownCounts = (root) => [...root.querySelectorAll('.pending-list')].map(l => l.querySelectorAll(':scope > .user-row:not(.username-exit)').length);
  function fillTo(root, counts) {
    [...root.querySelectorAll('.pending-list')].forEach((list, i) => {
      const want = counts[i] || 0;
      for (let guard = 0; guard < 500 && list.querySelectorAll(':scope > .user-row').length < want; guard++) {
        const sign = list.querySelector(':scope > .rows-more');
        if (!sign) break;
        if (!sign._loadMore) wireRowsMore(list);
        const load = sign._loadMore;
        sign.remove();
        if (!load) break;
        load();
      }
    });
  }
  let wireQueued = false;
  new MutationObserver(() => {
    if (wireQueued) return;
    wireQueued = true;
    requestAnimationFrame(() => { wireQueued = false; safe(() => wireRowsMore(document.getElementById('card-unfollowers') || document), 'more rows'); });
  }).observe(document.body, { childList: true, subtree: true });
  const userRowsHtml = (users, empty, action, flagOf) => boxRowsHtml(users, empty, flagOf, false);
  // Stats: six boxes, each with its own color, and a bar per box in the
  // graph below in the same color. No data yet: a greyed-out example graph.
  // A calm, professional palette; a box and its bar share one.
  const STAT_COLORS = ['#4f7fe8', 'var(--accent)', '#7b6ee6', '#d6588f', '#e0604f', '#dd9a2b'];
  let poppedStat = -1; // the box tapped: its bar stays popped out
  const MOCK_HEIGHTS = [60, 85, 70, 40, 55, 30];
  const chartHtml = (heights, mock) => `<div class="trend-chart${mock ? ' trend-mock' : ''}"${mock ? ' aria-hidden="true"' : ''}>${heights.map((h, i) =>
    `<div class="trend-bar" style="height:${h}%;--bar:${STAT_COLORS[i]}"></div>`).join('')}</div>`;
  const asUsers = (names) => names.map(n => ({ username: n, originalUsername: n }));
  // Everyone the saved imports saw leave your followers and not come back — [name, { at, both }], the newest first
  function unfollowerHistory(key) {
    const log = readJSON(logKey(key), []).filter(e => e && e.changes).slice().sort((a, b) => (a.n || 0) - (b.n || 0) || (a.date || 0) - (b.date || 0));
    const gone = new Map();
    log.forEach((e, i) => {
      const c = e.changes;
      for (const n of c.gained || []) gone.delete(n);
      const stopped = new Set(c.stopped || []);
      // (followers an import put in by mistake — another account's files, a wrong export — and the very next import took
      // back out: never "unfollowed you". Dec 7, 2026: 1,052 in and 1,047 out a minute apart, every one listed)
      const before = i > 0 ? new Set(log[i - 1].changes.gained || []) : new Set();
      const back = (c.lost || []).filter(n => before.has(n));
      const bounced = back.length >= 20 && back.length >= 0.5 * before.size ? new Set(back) : null;
      for (const n of c.lost || []) if (!(bounced && bounced.has(n))) gone.set(n, { at: e.date, both: stopped.has(n) });
    });
    const now = followersSet();
    return [...gone.entries()].filter(([n]) => !now.has(n)).sort((a, b) => (b[1].at || 0) - (a[1].at || 0));
  }
  // (a colour as drawn: the accent's own value, light or dark, for the export's picture)
  const solidColor = (c) => (String(c).startsWith('var(') ? getComputedStyle(document.documentElement).getPropertyValue(c.slice(4, -1)).trim() || '#23634a' : c);
  const stat = (value, label, i) => `<div class="insights-stat" tabindex="0" role="button" style="--stat:${STAT_COLORS[i]}"><div class="insights-stat-value">${typeof value === 'number' ? fmtNum(value) : value}</div><div class="insights-stat-label">${label}</div></div>`;

  // ---------- stats: timeline ----------
  // Following and followers at each import (the last 24), as two lines in
  // their stat boxes' colors. Before a second import: a greyed-out example,
  // like the overview's graph.
  const MOCK_TIMELINE = [[40, 52], [46, 55], [44, 61], [52, 64], [55, 72], [58, 77]]; // [following, followers]
  const shortDate = (t) => new Date(t).toLocaleDateString('en-US', { month: 'long', day: 'numeric' }).toLowerCase(); // (months in full, as everywhere)
  // Each date keeps its time, so a change can roll it to the new one.
  // (its month and its day apart: the day counts as a date rolls, the month
  // fades across only when it changes — rollDate)
  const monthOf = (t) => new Date(t).toLocaleDateString('en-US', { month: 'long' }).toLowerCase();
  const dayOf = (t) => String(new Date(t).getDate());
  // (with its year when it isn't this one's: two imports a year apart both read "september 30")
  const yearOf = (t) => { const y = new Date(t).getFullYear(); return y === new Date().getFullYear() ? '' : `, ${y}`; };
  const dateSpans = (times) => times.map(t => `<span data-t="${Math.round(t)}"><span class="tl-mon">${monthOf(t)}</span> <span class="tl-day">${dayOf(t)}</span><span class="tl-yr">${yearOf(t)}</span></span>`).join('');
  // A date rolls from one to another like the numbers count (the list 3
  // slide): its month, if it changes, fades across once — straight to the
  // new one — as its day counts from the old figure to the new. (Walking the
  // calendar between them faded the month at every month it passed —
  // october, september, august … — dozens of crossings stacked: glitchy.)
  function rollDate(span, a, z) {
    const mon = span.querySelector('.tl-mon'), day = span.querySelector('.tl-day');
    if (!mon || !day || !Number.isFinite(a) || !Number.isFinite(z)) return;
    const m = monthOf(z), d0 = new Date(a).getDate(), d1 = new Date(z).getDate();
    const yr = span.querySelector('.tl-yr');
    if (yr && yr.textContent !== yearOf(z)) {
      // (a year coming in fades in — swapText has nothing to cross from, it snapped)
      if (!canAnimate(span)) yr.textContent = yearOf(z);
      else if (!yr.textContent) { yr.textContent = yearOf(z); fadeEmptyIn(yr); }
      else swapText(yr, yearOf(z), { resize: true });
    }
    // (a roll still under way — the timeline drawn again within its 450ms,
    // accounts switched quickly — is taken over, never left running: its
    // count carried on and ended on the day it was heading for, the wrong
    // one, and its month stayed clipped to the width it was easing through)
    if (!canAnimate(span) || (shortDate(a) === shortDate(z) && yearOf(a) === yearOf(z))) {
      if (mon.textContent !== m) { if (mon._swapWidth) { mon._swapWidth.cancel(); mon._swapWidth = null; } mon.textContent = m; }
      countTo(day, readNum(day.textContent) || d1, d1, String); // (one counting carries on from where it is to this day; else it's set)
      return;
    }
    mon.textContent = monthOf(a);
    if (!day._count) day.textContent = String(d0);
    // (both dates alike — the month's box easing to the new word's width as
    // it fades across, the day moving with it — the last one, against the
    // right edge, mirrored: put straight in place, its new month ran over
    // the old one still fading, "novembetober": the owner's, Nov 30, 2026)
    swapText(mon, m, { resize: true });
    if (d0 === d1) { countTo(day, d0, d1, String); return; }
    // (counted as every number is — countTo — its box easing as it gains or
    // loses a figure: counting by hand, "10" turning to "9" dropped a figure
    // in one frame, and the last date, pinned to the right edge, jumped its
    // month across with it — "october" snapped where "november 25" came down
    // to "october 9": the owner's, Dec 1, 2026)
    countTo(day, d0, d1, String);
  }
  function timelineHtml(key) {
    const hist = readJSON(`import_history_${key}`, [])
      .filter(h => h && Number.isFinite(h.date) && Number.isFinite(h.following) && Number.isFinite(h.followers));
    // Real as soon as there's data: each import, and now (if the lists have
    // changed since). With one point only, it's drawn as a flat line.
    const nowA = state.following.length, nowB = state.followers.length;
    // (cleared lists keep their real history — the made-up example drew over it)
    const real = hist.length > 0 || nowA > 0 || nowB > 0;
    let pts;
    let single = false;
    if (real) {
      // In date order, once per date: the cloud's and this device's
      // histories are put together end to end (and could both hold the
      // same import), which drew the line doubling back and off the left
      // edge.
      const byDate = new Map();
      // (a side an import didn't have: null, filled from its neighbours below — a 0 it had is a real 0)
      hist.forEach(h => byDate.set(h.date, { t: h.date, a: h.hasF === false ? null : h.following, b: h.hasR === false ? null : h.followers, known: h.hasF !== undefined }));
      pts = [...byDate.values()].sort((p, q) => p.t - q.t);
      // Now, as a point of its own — only with both lists in (one list
      // cleared, or only one imported, dropped its line to 0 and back).
      const lastH = pts[pts.length - 1];
      const nowPt = { t: Date.now(), a: nowA || (lastH && lastH.a === null ? null : nowA), b: nowB || (lastH && lastH.b === null ? null : nowB), now: true };
      const nowOk = nowA > 0 || nowB > 0 ? (!lastH || (lastH.known ? true : nowA > 0 && nowB > 0)) : !lastH;
      if (nowOk && (!lastH || lastH.a !== nowPt.a || lastH.b !== nowPt.b)) pts.push(nowPt);
      // An import of one list only saved 0 for the other: that side wasn't
      // imported, it didn't drop to 0 — it keeps the count from the import
      // before (or after, for the first ones).
      // (older imports didn't say which lists they had: there a 0 is taken as not imported, as before)
      const gap = (p, k) => p[k] === null || (!p.known && !p.now && p[k] === 0);
      ['a', 'b'].forEach(k => {
        if (pts.every(p => gap(p, k))) { pts.forEach(p => { p[k] = p[k] || 0; }); return; }
        let last = null;
        pts.forEach(p => { if (!gap(p, k)) last = p[k]; else if (last !== null) p[k] = last; });
        let next = null;
        for (let i = pts.length - 1; i >= 0; i--) { if (!gap(pts[i], k)) next = pts[i][k]; else if (next !== null) pts[i][k] = next; }
      });
      if (pts.length === 1) { single = true; pts = [{ ...pts[0], t: pts[0].t - DAY }, pts[0]]; }
    } else {
      pts = MOCK_TIMELINE.map(([a, b], i) => ({ t: i, a, b }));
    }
    const W = 320, H = 150, PX = 6, PY = 14;
    const vals = pts.flatMap(p => [p.a, p.b]);
    let lo = Math.min(...vals), hi = Math.max(...vals);
    if (hi - lo < 4) { lo -= 2; hi += 2; }
    const pad = (hi - lo) * 0.12;
    lo = Math.max(0, lo - pad); hi += pad;
    const t0 = pts[0].t, t1 = pts[pts.length - 1].t;
    const fx = (p, i) => (t1 > t0 ? (p.t - t0) / (t1 - t0) : i / Math.max(1, pts.length - 1));
    const x = (p, i) => PX + (W - 2 * PX) * fx(p, i);
    const y = (v) => PY + (H - 2 * PY) * (1 - (v - lo) / (hi - lo));
    const series = [['a', 'following', STAT_COLORS[0]], ['b', 'followers', STAT_COLORS[1]]];
    const path = (k) => pts.map((p, i) => `${i ? 'L' : 'M'}${x(p, i).toFixed(1)} ${y(p[k]).toFixed(1)}`).join(' ');
    const grid = [0.25, 0.5, 0.75].map(g => `<line class="tl-grid" x1="0" x2="${W}" y1="${(H * g).toFixed(1)}" y2="${(H * g).toFixed(1)}"/>`).join('');
    // (one import: its line starts a day before it to be drawn at all — that
    // made-up start gets no point)
    const dots = series.map(([k, , c]) => pts.map((p, i) => single && i === 0 ? '' : `<span class="tl-dot" style="--c:${c};--x:${fx(p, i).toFixed(3)};left:${(x(p, i) / W * 100).toFixed(2)}%;top:${(y(p[k]) / H * 100).toFixed(2)}%"></span>`).join('')).join('');
    const last = pts[pts.length - 1];
    // (every point on one day — two imports, or an import and a change, the
    // same day: the date once, as one import's — both ends read "december 25")
    const sameDay = real && !single && shortDate(t0) === shortDate(t1) && yearOf(t0) === yearOf(t1);
    // ("now" by name, not its time: the time changed on every redraw, so
    // the graph re-ran its morph each time, its points fading out and back)
    const sig = `${real ? 'r' : 'm'}:${pts.map(p => `${p.now ? 'now' : p.t}.${p.a}.${p.b}`).join(',')}`;
    // Where each point is drawn (graph units), so a change can move the
    // lines from one set of points to the next (morphTimeline).
    const shape = pts.map((p, i) => `${x(p, i).toFixed(1)},${y(p.a).toFixed(1)},${y(p.b).toFixed(1)}`).join(';');
    return `<div class="timeline${real ? '' : ' timeline-mock'}" data-sig="${sig}" data-pts="${shape}">
        <div class="timeline-legend">${series.map(([k, label, c]) => `<span class="timeline-key" style="--c:${c}"><i></i>${label}<b>${fmtNum(real ? last[k] : 0)}</b></span>`).join('')}</div>
        <div class="timeline-chart"${real ? '' : ' aria-hidden="true"'}>
          <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${grid}${series.map(([k, , c]) => `<path class="tl-line" d="${path(k)}" style="--c:${c}"/>`).join('')}</svg>
          ${dots}
        </div>
        <div class="timeline-dates">${dateSpans(!real ? [new Date(new Date().getFullYear(), 4, 9).getTime(), new Date(new Date().getFullYear(), 9, 9).getTime()] : single || sameDay ? [t1] : [t0, t1])}</div>
      </div>`;
  }
  // New numbers: the lines bend from where they are into their new shape
  // (points travelling with them), the example's grey warms into the real
  // colors, and the legend's numbers count to the new ones — like the stat
  // boxes. `tl` stays on screen and takes on `fresh`.
  const TL_W = 320, TL_H = 150, TL_MS = 450;
  const tlEase = rowEase; // the list 3 slide's curve
  function morphTimeline(tl, fresh) {
    const parse = (el) => (el.dataset.pts || '').split(';').filter(Boolean).map(p => p.split(',').map(Number));
    const from = tl._shape || parse(tl), to = parse(fresh);
    if (!from.length || !to.length) { tl.replaceWith(fresh); return; }
    // Height of the old line at x (straight between its points).
    const yAt = (pts, x, k) => {
      if (x <= pts[0][0]) return pts[0][k];
      for (let i = 1; i < pts.length; i++) {
        if (x <= pts[i][0]) { const [x0] = pts[i - 1], [x1] = pts[i]; const f = x1 > x0 ? (x - x0) / (x1 - x0) : 1; return pts[i - 1][k] + (pts[i][k] - pts[i - 1][k]) * f; }
      }
      return pts[pts.length - 1][k];
    };
    tl.dataset.sig = fresh.dataset.sig;
    tl.dataset.pts = fresh.dataset.pts;
    // Legend: the numbers count from the old to the new.
    const oldNums = [...tl.querySelectorAll('.timeline-key b')].map(b => readNum(b.textContent) || 0);
    tl.querySelector('.timeline-legend').replaceWith(fresh.querySelector('.timeline-legend'));
    // (counted exactly like the stat boxes' numbers — countNum — their
    // width easing with them, so the key beside each glides, never jumps)
    tl.querySelectorAll('.timeline-key b').forEach((b, i) => countNum(b, oldNums[i] ?? 0, b.textContent));
    // Dates: each rolls to its new one where it stands (rollDate).
    const oldDates = tl.querySelector('.timeline-dates'), newDates = fresh.querySelector('.timeline-dates');
    const os = [...oldDates.children], ns = [...newDates.children];
    if (os.length === ns.length) ns.forEach((n, i) => {
      const a = +os[i].dataset.t, z = +n.dataset.t;
      os[i].dataset.t = n.dataset.t;
      if (!os[i].querySelector('.tl-day')) os[i].innerHTML = n.innerHTML; // (an older page's plain date)
      rollDate(os[i], a, z);
    });
    else {
      // One date ↔ two (a first import, or the example): the row crosses —
      // the old dates fade out where they stood as the new fade in.
      const r = oldDates.getBoundingClientRect(), tr = tl.getBoundingClientRect();
      const k = tl.offsetWidth ? tr.width / tl.offsetWidth : 1;
      oldDates.replaceWith(newDates);
      if (canAnimate(tl)) {
        if (getComputedStyle(tl).position === 'static') tl.style.position = 'relative';
        Object.assign(oldDates.style, { position: 'absolute', margin: '0', left: `${(r.left - tr.left) / k}px`, top: `${(r.top - tr.top) / k}px`, width: `${r.width / k}px`, pointerEvents: 'none' });
        oldDates.setAttribute('aria-hidden', 'true');
        tl.appendChild(oldDates);
        const drop = () => oldDates.remove();
        oldDates.animate([{ opacity: 1 }, { opacity: 0 }], { ...MOTION, fill: 'forwards' }).finished.then(drop, drop);
        setTimeout(drop, ROW_MOTION_MS + 350);
        newDates.animate([{ opacity: 0 }, { opacity: 1 }], MOTION);
      }
    }
    // The line is drawn through every old and new point while it moves
    // (so the example's bends flatten out gradually rather than vanishing
    // when there are fewer points); the old points fade out and the new
    // ones fade in, each riding the moving line.
    const chart = tl.querySelector('.timeline-chart');
    const xs = [...new Set([...from.map(p => p[0]), ...to.map(p => p[0])])].sort((a, b) => a - b);
    const oldDots = [...chart.querySelectorAll('.tl-dot')].map(d => {
      d.getAnimations().forEach(an => an.cancel());
      const x = parseFloat(d.style.left) / 100 * TL_W;
      return { d, x, k: parseFloat(d.style.top) / 100 * TL_H === yAt(from, x, 1) ? 1 : (Math.abs(parseFloat(d.style.top) / 100 * TL_H - yAt(from, x, 1)) < Math.abs(parseFloat(d.style.top) / 100 * TL_H - yAt(from, x, 2)) ? 1 : 2) };
    });
    const dots = [...fresh.querySelectorAll('.tl-dot')];
    dots.forEach(d => chart.appendChild(d));
    if (typeof chart.animate === 'function') {
      oldDots.forEach(({ d }) => { d.classList.add('tl-dot-old'); d.animate([{ opacity: 1 }, { opacity: 0 }], { duration: TL_MS, easing: MODAL_EASE, fill: 'forwards' }); });
      dots.forEach(d => d.animate([{ opacity: 0 }, { opacity: 1 }], { duration: TL_MS, easing: MODAL_EASE, fill: 'backwards' }));
    }
    setTimeout(() => oldDots.forEach(({ d }) => d.remove()), TL_MS + 50);
    const paths = [...chart.querySelectorAll('.tl-line')];
    [...fresh.querySelectorAll('.tl-line')].forEach((p, i) => { if (paths[i]) paths[i].setAttribute('style', p.getAttribute('style')); });
    // The colors change last, once the pieces above have their current
    // (grey or old) color on screen, so it eases across instead of jumping.
    tl.querySelectorAll('.tl-line, .tl-dot, .timeline-key i, .timeline-key b').forEach(el => { const cs = getComputedStyle(el); void (cs.stroke + cs.borderColor + cs.backgroundColor + cs.color); });
    tl.className = fresh.className;
    const token = (tl._morph = {});
    const t0 = performance.now();
    const draw = (e, done) => {
      const at = (x, k) => yAt(from, x, k) + (yAt(to, x, k) - yAt(from, x, k)) * e;
      const line = (done ? to.map(p => p[0]) : xs).map(x => [x, at(x, 1), at(x, 2)]);
      tl._shape = line; // a change mid-way carries on from here
      [1, 2].forEach((k, s) => {
        if (paths[s]) paths[s].setAttribute('d', line.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)} ${p[k].toFixed(1)}`).join(' '));
        // (a one-import timeline draws no dot for its made-up first point: the
        // dots are fewer than the points, and the followers dot took the
        // following line's height)
        const per = dots.length / 2, skip = to.length - per;
        to.forEach((p, i) => { const d = i < skip ? null : dots[s * per + i - skip]; if (d) d.style.top = `${(at(p[0], k) / TL_H * 100).toFixed(2)}%`; });
      });
      oldDots.forEach(({ d, x, k }) => { d.style.top = `${(at(x, k) / TL_H * 100).toFixed(2)}%`; });
    };
    draw(0);
    const step = (now) => {
      if (tl._morph !== token) return;
      const t = Math.min(1, (now - t0) / TL_MS);
      draw(tlEase(t), t >= 1);
      if (t < 1) requestAnimationFrame(step); else tl._shape = null;
    };
    requestAnimationFrame(step);
  }

  // The lines draw in from the left as the points pop in, all at once on
  // the list 3 slide (the financial dashboard staggers nothing).
  function drawTimeline(scope) {
    const tl = scope && scope.querySelector('.timeline:not(.timeline-leaving)');
    const svg = tl && tl.querySelector('svg');
    if (!svg || typeof svg.animate !== 'function') return;
    const D = 450, DELAY = 0;
    svg.animate([{ clipPath: 'inset(0 100% 0 0)' }, { clipPath: 'inset(0 0% 0 0)' }], { duration: D, delay: DELAY, easing: GLIDE, fill: 'backwards' });
    tl.querySelectorAll('.tl-dot').forEach(d => {
      d.animate([{ opacity: 0, transform: 'translate(-50%, -50%) scale(0.3)' }, { opacity: 1, transform: 'translate(-50%, -50%) scale(1)' }],
        { duration: 450, delay: DELAY, easing: EASE, fill: 'backwards' });
    });
  }

  // dry: just return what the view would show (to tell if it changed).
  // enter: the view has just come on screen (switched to) — its graph grows,
  // its lines draw in and its numbers count up from 0, rather than carrying
  // on from the copy that was put away.
  const compareCache = new Map(); // account -> { raw, list } (read only)
  function renderView(dry = false, enter = false) {
    const body = altView;
    const key = accKey();
    let html = '';
    if (currentView === 'changes') {
      const d = readJSON(`import_diff_${key}`, null);
      {
        // Its own switcher, same design as the one above list 3 — always
        // there, each tab with its own empty text.
        const lists = d ? { lost: d.lostFollowers, new: d.newFollowers, stopped: d.stoppedFollowing, started: d.startedFollowing } : { lost: [], new: [], stopped: [], started: [] };
        // (unfollower history: everyone who left your followers since your first import and never came back — a block,
        // or one you'd unfollowed too, gone from both lists and so never in list 3 — the newest first, each with the day
        // it was seen gone; "both ways" when you lost each other in the same import)
        const ever = unfollowerHistory(key);
        lists.history = ever.map(([n]) => n);
        const notes = new Map(ever.map(([n, g]) => [n, `${shortDate(g.at)}${yearOf(g.at)}${g.both ? ' · both ways' : ''}`]));
        html = `${subNavHtml(SUB_TABS.changes, subTab.changes)}
          ${SUB_TABS.changes.map(([id]) => `<div class="changes-pane${id === subTab.changes ? ' active' : ''}" data-pane="${id}">${userRowsHtml(asUsers(lists[id]), CHANGE_EMPTY[id], null, id === 'history' ? (u) => notes.get(u.username) : undefined)}</div>`).join('')}`;
      }
    } else if (currentView === 'stats') {
      const following = state.following.length, followers = state.followers.length;
      const fset = followersSet();
      const mutual = state.following.filter(u => fset.has(u.username)).length;
      const ratio = following ? (mutual === following ? 100 : Math.min(99, Math.max(mutual ? 1 : 0, Math.round((mutual / following) * 100)))) : 0; // (never 100% with someone not following back, nor 0% with one who does)
      const notBack = following - mutual; // (everyone not following back — list 3 alone left out the unfollowed and starred, and contradicted the %)
      const counts = [following, followers, null, notBack, state.unfollowed.length, state.starred.length];
      const hasData = following > 0 || followers > 0;
      const maxCount = Math.max(1, ...counts.filter(c => c !== null));
      // Log scale: next to 1,574 followers a count of 1, 12 or 50 was a
      // sliver on a straight scale; this keeps the order and shows them.
      const logScale = (c) => Math.round((Math.log1p(c) / Math.log1p(maxCount)) * 100);
      const heights = counts.map(c => c === null ? Math.max(4, ratio) : Math.max(4, logScale(c)));
      const pane = (id, inner) => `<div class="changes-pane${id === subTab.stats ? ' active' : ''}" data-pane="${id}">${inner}</div>`;
      html = `${subNavHtml(SUB_TABS.stats, subTab.stats)}
        ${pane('overview', `<div class="insights-stats">
          ${stat(following, 'following', 0)}${stat(followers, 'followers', 1)}${stat(`${ratio}%`, 'follow you back', 2)}
          ${stat(notBack, 'don’t follow you back', 3)}${stat(state.unfollowed.length, 'unfollowed', 4)}${stat(state.starred.length, 'starred', 5)}
        </div>
        <div class="trend-wrap">${hasData ? chartHtml(heights, false) : chartHtml(MOCK_HEIGHTS, true)}</div>`)}
        ${pane('timeline', timelineHtml(key))}`;
    } else if (currentView === 'mutuals') {
      const fset = followersSet();
      html = userRowsHtml(state.following.filter(u => fset.has(u.username)), 'no mutuals yet');
    } else if (currentView === 'fans') {
      const fset = followingSet();
      html = `${userRowsHtml(state.followers.filter(u => !fset.has(u.username)), 'no fans yet')}`;
    } else if (currentView === 'compare') {
      let accounts = state.instagramAccounts.filter(a => !isDemoAccount(a));
      // The demo compares itself with a made-up second account.
      if (key === DEMO_ID) accounts = [{ username: DEMO_NAME, originalUsername: DEMO_ID }, { username: DEMO_COMPARE_NAME, originalUsername: DEMO_COMPARE_ID }];
      if (accounts.length < 2) html = `<div class="dropdown-empty-message">add a second account to compare</div>`;
      else {
        // (only picks still on offer: after the demo, or an account deleted,
        // the old picks compared accounts the menus no longer listed)
        const offered = new Set(accounts.map(x => x.originalUsername.toLowerCase()));
        const sel = [...altView.querySelectorAll('.compare-pick')].map(s => (offered.has(s.dataset.v) ? s.dataset.v : ''));
        let a = sel[0] || accounts[0].originalUsername.toLowerCase();
        let b = sel[1] || (a === accounts[1].originalUsername.toLowerCase() ? accounts[0] : accounts[1]).originalUsername.toLowerCase();
        // One picked to the account the other shows: they trade places (an
        // account against itself showed nothing at all)
        if (a === b) {
          const [pa, pb] = body._cmp || [];
          if (pa && pa !== a && offered.has(pa)) b = pa; // (the first was changed: the second takes its old one)
          else if (pb && pb !== b && offered.has(pb)) a = pb;
          else b = accounts.map(x => x.originalUsername.toLowerCase()).find(v => v !== a) || b;
        }
        if (!dry) body._cmp = [a, b];
        // (the app's own drop-down — the import files menu's — not the
        // phone's picker)
        const opts = (v) => accounts.map(x => `<button type="button" class="dropdown-item-btn${x.originalUsername.toLowerCase() === v ? ' on' : ''}" data-v="${esc(x.originalUsername.toLowerCase())}"><span>@${esc(x.username)}</span></button>`).join('');
        // (read once per stored text: the view is drawn twice per update — to
        // see if anything changed, then for real — and each read parsed both
        // accounts' whole follower lists again)
        const fol = (k) => {
          const raw = storageGet(`followers_users_${k}`);
          const hit = compareCache.get(k);
          if (hit && hit.raw === raw) return hit.list;
          let list = [];
          try { const v = JSON.parse(raw || '[]'); if (Array.isArray(v)) list = v; } catch (e) {}
          compareCache.set(k, { raw, list });
          return list;
        };
        const fa = fol(a), fb = fol(b);
        const sa = new Set(fa.map(u => u.username)), sb = new Set(fb.map(u => u.username));
        const nameOf = (v) => `@${esc((accounts.find(x => x.originalUsername.toLowerCase() === v) || {}).username || v)}`;
        const chevron = '<svg class="chevron-icon" viewBox="0 0 24 24" width="14" height="14" stroke="currentColor" stroke-width="2.5" fill="none" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"></polyline></svg>';
        const pick = (v) => `<div class="compare-pick dropdown-wrapper" data-v="${esc(v)}"><button type="button" class="dd-btn compare-pick-btn" aria-label="account ${nameOf(v)}" aria-haspopup="true"><span class="compare-pick-label glide-box"><span class="glide-inner">${nameOf(v)}</span></span>${chevron}</button><div class="dropdown-menu compare-menu" inert>${opts(v)}</div></div>`;
        // A side with nobody in it isn't shown at all (its heading on its
        // own read as the other side's heading repeated).
        // (a side with no followers imported isn't compared: everyone on the other side read as following only that one)
        const oneEmpty = !fa.length !== !fb.length;
        const onlyA = oneEmpty ? [] : fa.filter(u => !sb.has(u.username)), onlyB = oneEmpty ? [] : fb.filter(u => !sa.has(u.username));
        // (each kept by its place, not its heading: another account picked, its
        // heading's words fade across and its rows stay or slide)
        const section = (title, users, side) => (users.length ? `<div class="insights-section" data-side="${side}"><div class="insights-section-title">${title}</div>${userRowsHtml(users, '')}</div>` : '');
        html = `<div class="compare-pickers">${pick(a)}<span>vs</span>${pick(b)}</div>
          ${section(`follow ${nameOf(a)}, not ${nameOf(b)}`, onlyA, 'a')}
          ${section(`follow ${nameOf(b)}, not ${nameOf(a)}`, onlyB, 'b')}
          ${onlyA.length || onlyB.length ? '' : `<div class="dropdown-empty-message">${oneEmpty ? `no followers imported for ${nameOf(fa.length ? b : a)}` : fa.length || fb.length ? 'same followers' : 'no followers to compare'}</div>`}`;
      }
    }
    if (dry) return html;
    body._html = html;
    // The graph's frame survives the redraw (see updateChart), so a slide
    // that's playing carries on through quick back-to-back redraws.
    // (Not while the page loads: the data arrives in steps, and it's drawn
    // straight at its numbers rather than counting up to each step's.)
    const reuse = !pageLoading && !enter;
    // (the rows measured where they're drawn, before anything above them is
    // lifted out: taken after, compare's rows were pinned a picker's height
    // too high and jumped up as they left)
    body.querySelectorAll('.pane-leaving').forEach(el => el.remove());
    const rowsBefore = captureViewRows(body);
    const oldWrap = !reuse ? null : body.querySelector('.insights-pane:not(.pane-leaving) .trend-wrap');
    if (oldWrap) oldWrap.remove();
    // Same for the stat boxes: kept, and their numbers count to the new
    // values (rebuilding them re-ran their fade-in: a flicker).
    const oldStats = !reuse ? null : body.querySelector('.insights-pane:not(.pane-leaving) .insights-stats');
    if (oldStats) oldStats.remove();
    // And the timeline: kept while its numbers are the same.
    const oldTl = !reuse ? null : body.querySelector('.insights-pane:not(.pane-leaving) .timeline:not(.timeline-leaving)');
    if (oldTl) oldTl.remove();
    // And compare's account pickers: kept, so a menu just picked from
    // closes on its own animation and the names fade across (swapText).
    const oldPicks = !reuse ? null : body.querySelector('.insights-pane:not(.pane-leaving) .compare-pickers');
    if (oldPicks) oldPicks.remove();
    // Another account picked: its usernames only come in once the last
    // account's have all slid out (compare doesn't depend on the account).
    const accSwap = body._acc !== undefined && body._acc !== key && currentView !== 'compare';
    body._acc = key;
    const oldPane = body.querySelector(':scope > .insights-pane');
    const shown = !accSwap && oldPane && oldPane.dataset.view === currentView ? shownCounts(oldPane) : [];
    body.innerHTML = `<div class="insights-pane" data-view="${currentView}">${html}</div>`;
    fillTo(body, shown);
    body._rowsSlid = !!safe(() => slideViewRows(body, rowsBefore, accSwap), 'view rows');
    placeChangesIndicator();
    const newStats = body.querySelector('.insights-stats');
    if (newStats && oldStats) { newStats.replaceWith(oldStats); updateStats(oldStats, newStats); }
    else if (newStats && !pageLoading) { // a reload: already in place, no entrance
      newStats.classList.add('stats-enter');
      if (enter) countUpStats(newStats);
      setTimeout(() => newStats.classList.remove('stats-enter'), 500); // so moving it later can't replay it
    }
    const newWrap = body.querySelector('.trend-wrap');
    if (newWrap && oldWrap) { newWrap.replaceWith(oldWrap); updateChart(oldWrap, newWrap); }
    else if (newWrap && !pageLoading) growChart(newWrap.querySelector('.trend-chart'));
    const newPicks = body.querySelector('.compare-pickers');
    const pickSig = (row) => [...row.querySelectorAll('.compare-menu .dropdown-item-btn')].map(b => b.dataset.v + b.textContent).join('|');
    if (newPicks && oldPicks && pickSig(newPicks) === pickSig(oldPicks)) {
      const fresh = [...newPicks.querySelectorAll('.compare-pick')];
      newPicks.replaceWith(oldPicks);
      oldPicks.querySelectorAll('.compare-pick').forEach((p, i) => {
        const f = fresh[i];
        if (!f) return;
        p.dataset.v = f.dataset.v;
        const label = p.querySelector('.compare-pick-label');
        swapText(label.querySelector('.glide-inner'), f.querySelector('.compare-pick-label').textContent);
        queueGlide(label); // (a longer or shorter name: measured again — it glides only when it doesn't fit)
        p.querySelector('.compare-pick-btn').setAttribute('aria-label', f.querySelector('.compare-pick-btn').getAttribute('aria-label')); // (which account, not just "account")
        p.querySelectorAll('.compare-menu .dropdown-item-btn').forEach(b => b.classList.toggle('on', b.dataset.v === f.dataset.v));
      });
    }
    const newTl = body.querySelector('.timeline');
    if (newTl) {
      const tlPane = newTl.parentNode;
      const showing = tlPane.classList.contains('active');
      if (oldTl && oldTl.dataset.sig === newTl.dataset.sig) newTl.replaceWith(oldTl);
      else if (oldTl && showing && !pageLoading) {
        // New numbers: the lines move to them (from the example's, or the
        // last account's), like the stat boxes' numbers do.
        newTl.replaceWith(oldTl);
        morphTimeline(oldTl, newTl);
      } else if (showing && !pageLoading) { drawTimeline(tlPane); if (enter) countUpTimeline(newTl); }
    }
    applyPopped();
    centerSoon();
  }

  // A view's lists change like list 3 (an account picked, files imported,
  // the compare picks): usernames that stay stay put (or glide to their
  // new spot), gone ones slide out, new ones slide in — list 3's own row
  // engine (animateResultsExits / animateResultsReentry in script.js).
  // Only for the same view already on screen; switching views keeps its
  // sideways push.
  const listKey = (list) => {
    const section = list.closest('.insights-section');
    if (section && section.dataset.side) return `side:${[...section.parentElement.querySelectorAll(':scope > .insights-section[data-side]')].indexOf(section)}`; // (by place: the first heading crosses to the new first)
    const title = section && section.querySelector('.insights-section-title');
    if (title) return `section:${title.textContent}`;
    const pane = list.closest('.changes-pane');
    const lists = [...(pane || list.closest('.insights-pane')).querySelectorAll('.pending-list')];
    return `${pane ? pane.dataset.pane : ''}#${lists.indexOf(list)}`;
  };
  function captureViewRows(body) {
    const pane = body.querySelector(':scope > .insights-pane:not(.pane-leaving)');
    if (!pane || pageLoading || !pane.getClientRects().length) return null;
    const out = { view: pane.dataset.view, lists: new Map(), ghosts: [], scroll: null };
    // (the box it scrolls in, and how far: a shorter list coming in snapped
    // it back to the top, the bar above and the leaving rows jumping)
    for (let el = body; el && el !== document.body && el !== document.documentElement; el = el.parentElement) {
      const oy = getComputedStyle(el).overflowY;
      if ((oy === 'auto' || oy === 'scroll') && el.scrollTop > 0) { out.scroll = { el, top: el.scrollTop }; break; }
    }
    // Its empty texts, to fade out if they're not there any more.
    pane.querySelectorAll('.dropdown-empty-message').forEach(m => {
      const play = m.getClientRects().length ? captureGhost(m) : null;
      if (play) out.ghosts.push({ text: m.textContent, play });
    });
    pane.querySelectorAll('.pending-list').forEach(list => {
      if (!list.getClientRects().length || list.classList.contains('rows-waiting')) return;
      const tops = new Map(), rows = new Map();
      list.querySelectorAll(':scope > .user-row:not(.username-exit)').forEach(r => {
        stopRowMotion(r);
        const rect = r.getBoundingClientRect();
        tops.set(r.dataset.username, rect.top);
        rows.set(r, { top: rect.top, bottom: rect.bottom, left: rect.left, width: rect.width, pitch: r.offsetHeight + (parseFloat(getComputedStyle(r).marginBottom) || 0) });
      });
      const sec = list.closest('.insights-section[data-side]'), head = sec && sec.querySelector('.insights-section-title');
      out.lists.set(listKey(list), { tops, rows, title: head ? head.textContent : null });
    });
    return out;
  }
  // Played whenever the same view is on screen and either side has rows:
  // kept usernames glide to their spot, gone ones slide out (pinned where
  // they were drawn), new ones slide in, and an empty text that's now
  // showing fades in once the rows have gone — like list 3 itself.
  // A box scrolled down whose list got shorter: kept where it was, then glides
  // up on the list 3 slide as the room the old rows had closes (the page's
  // own glide, setupPageGlide, for a box that scrolls on its own)
  function glideScrollTop(el, to) {
    const from = el.scrollTop;
    if (Math.abs(from - to) < 0.5 || reducedMotion()) { el.scrollTop = to; return; }
    const t0 = performance.now();
    const step = (now) => {
      const t = Math.min(1, (now - t0) / ROW_MOTION_MS);
      el.scrollTop = from + (to - from) * rowEase(t);
      if (t < 1 && el.isConnected) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }
  function holdScroll(pane, was) {
    if (!was || !was.el.isConnected) return;
    const sc = was.el;
    if (was.top - sc.scrollTop <= 0.5 || reducedMotion()) return;
    // (a spacer at its end, closing on the slide: the scroll follows it —
    // measured against what's in the box, never its scrollHeight, which
    // stops at the box's own height)
    const gap = document.createElement('div');
    gap.className = 'scroll-hold';
    gap.setAttribute('aria-hidden', 'true');
    gap.style.cssText = `height:${was.top + sc.clientHeight}px;flex:none;pointer-events:none;`;
    sc.appendChild(gap);
    const content = sc.scrollHeight - gap.offsetHeight;
    const lost = Math.max(0, was.top + sc.clientHeight - content);
    if (!lost) { gap.remove(); sc.scrollTop = was.top; return; }
    gap.style.height = `${lost}px`;
    sc.scrollTop = was.top;
    const t0 = performance.now();
    const step = (now) => {
      const t = Math.min(1, (now - t0) / ROW_MOTION_MS);
      gap.style.height = `${lost * (1 - rowEase(t))}px`;
      if (t < 1 && gap.isConnected) requestAnimationFrame(step);
      else gap.remove();
    };
    requestAnimationFrame(step);
  }
  function slideViewRows(body, before, accSwap = false) {
    if (!before) return false;
    const pane = body.querySelector(':scope > .insights-pane');
    if (!pane || pane.dataset.view !== before.view) return false;
    const lists = [...pane.querySelectorAll('.pending-list')].filter(l => l.getClientRects().length);
    if (!lists.length && !before.lists.size) return false;
    const shownTexts = new Set([...pane.querySelectorAll('.dropdown-empty-message')].filter(m => m.getClientRects().length).map(m => m.textContent));
    before.ghosts.forEach(g => { if (!shownTexts.has(g.text)) g.play(); });
    holdScroll(pane, before.scroll);
    const margin = window.innerHeight || 800;
    const onScreen = (rect) => rect.bottom > -margin && rect.top < window.innerHeight + margin;
    const pinOut = (host, rect, r) => {
      const hr = host.getBoundingClientRect();
      const k = host.offsetWidth ? hr.width / host.offsetWidth : 1;
      Object.assign(r.style, { position: 'absolute', top: `${(rect.top - hr.top) / k - host.clientTop}px`, left: `${(rect.left - hr.left) / k - host.clientLeft}px`, width: `${rect.width / k}px`, margin: '0', zIndex: '1' });
      r.classList.add('username-exit');
      host.appendChild(r);
      slideRowOut(r, r.offsetHeight, ROW_MOTION_MS, () => r.remove()); // its own height (the dashboard's row slide)
    };
    let left = 0;
    const used = new Set();
    const holdNewRows = [];
    lists.forEach(list => {
      const key = listKey(list);
      const was = before.lists.get(key);
      if (!was) { if (accSwap) holdNewRows.push(list); else animateResultsReentry(list, new Map()); return; }
      used.add(key);
      // (its heading's words changed — another account picked: they fade across)
      const head = was.title != null && list.closest('.insights-section[data-side]') && list.closest('.insights-section').querySelector('.insights-section-title');
      if (head && head.textContent !== was.title) { const now = head.textContent; head.textContent = was.title; swapText(head, now); }
      const stay = accSwap ? new Set() : new Set([...list.querySelectorAll(':scope > .user-row')].map(r => r.dataset.username));
      was.rows.forEach((rect, r) => {
        if (stay.has(r.dataset.username) || !onScreen(rect)) return;
        pinOut(list, rect, r);
        left++;
      });
      if (accSwap) holdNewRows.push(list); else animateResultsReentry(list, was.tops);
    });
    // Lists that are gone altogether (now empty): their rows slide out over
    // where they were, laid over the view's own box (never by making the
    // view's content a positioned box: the sub-tabs' slide pins its panes
    // against the view's box, and a positioned parent in between put the
    // leaving pane lower by the switcher's height).
    before.lists.forEach((was, key) => {
      if (used.has(key)) return;
      left += pinRowsOut(body, was.rows, null);
    });
    // Its empty text only once those rows have left.
    if (left) pane.querySelectorAll('.dropdown-empty-message').forEach(m => { if (m.getClientRects().length) fadeEmptyIn(m, ROW_MOTION_MS); });
    if (accSwap && left > 0) body._swapUntil = performance.now() + ROW_MOTION_MS + 30;
    holdNewRows.forEach(list => enterAfterExits(list, left > 0));
    stepRowMotion();
    return true;
  }
  // Another account's usernames: they wait (unseen) until the last
  // account's have finished sliding out, then slide in like list 3's.
  // While a host (a view, a results tab) is mid account switch, redraws
  // wait: `redo` runs once the switch has played out.
  function holdRedraw(host, redo) {
    const left = (host._swapUntil || 0) - performance.now();
    if (left <= 0) return false;
    if (!host._redrawQueued) {
      host._redrawQueued = true;
      setTimeout(() => { host._redrawQueued = false; redo(); }, left + 20);
    }
    return true;
  }
  function enterAfterExits(list, wait) {
    if (!wait) { animateResultsReentry(list, new Map()); return; }
    list.classList.add('rows-waiting');
    const token = (list._enterToken = {});
    setTimeout(() => {
      if (list._enterToken !== token || !list.isConnected) return;
      list.classList.remove('rows-waiting');
      animateResultsReentry(list, new Map());
    }, ROW_MOTION_MS + 30);
  }

  // The stats graph. First time in: the bars grow up. Switching between
  // the example and real data: the one showing slides down out of sight,
  // then the new one slides up into place (slowly). New numbers, same kind:
  // each bar eases to its new height.
  // A stat box's number counts from its old value to the new one.
  function updateStats(stats, fresh) {
    const newVals = [...fresh.querySelectorAll('.insights-stat-value')].map(e => e.textContent);
    stats.querySelectorAll('.insights-stat-value').forEach((el, i) => {
      const to = newVals[i];
      if (to === undefined) return;
      // (still counting up: to its new number from where it is — compared
      // with the number on show, another account's 0 matched the count's
      // first 0, and it ran on to the last account's figure)
      if (el._count) { countNum(el, 0, to); return; }
      if (el.textContent === to) return;
      countNum(el, readNum(el.textContent) || 0, to);
    });
  }
  // A number counts from `a` to the text `to` on the list 3 slide (every
  // number in between shows; "%" kept). Reduce Motion: straight there.
  function countNum(el, a, to) {
    const pct = to.endsWith('%');
    countTo(el, a, readNum(to) || 0, (n) => `${fmtNum(n)}${pct ? '%' : ''}`);
  }
  // The view just came on screen: its numbers count up from 0 (the
  // financial dashboard's numbers do as they appear).
  const countUpStats = (stats) => stats.querySelectorAll('.insights-stat-value').forEach(el => countNum(el, 0, el.textContent));
  const countUpTimeline = (tl) => { if (!tl.classList.contains('timeline-mock')) tl.querySelectorAll('.timeline-key b').forEach(b => { if (!b._count) countNum(b, 0, b.textContent); }); }; // (one still counting carries on: its text then is a number on the way)
  // Tapping a stat box takes you to its list: following / followers →
  // list 1 / list 2 (brought into view with a brief outline), follow you
  // back → mutuals, don't follow you back → list 3's results, unfollowed /
  // starred → their submenus open.
  function goToStat(i) {
    // On a phone, its list comes into view first (lists 2 and 1 sit
    // behind the switcher there).
    // On a phone it's the switcher's own slide, nothing more (scrolling to
    // the card and flashing it as it slid in jerked the page about).
    if (phoneLayout.matches) showMobileListNow(i === 0 ? 'following' : i === 1 ? 'followers' : 'unfollowers');
    if ((i === 0 || i === 1) && phoneLayout.matches) return;
    if (i === 0 || i === 1) {
      const card = document.getElementById(i === 0 ? 'card-following' : 'card-followers');
      if (!card) return;
      window.glideIntoView(card);
      card.classList.remove('card-flash');
      void card.offsetWidth;
      card.classList.add('card-flash');
      setTimeout(() => card.classList.remove('card-flash'), 950);
    } else if (i === 2) {
      showView('mutuals');
    } else if (i === 3) {
      jumpResultsSub('unfollowers');
      showView('results');
    } else if (i === 4 || i === 5) {
      const toggle = document.getElementById(i === 4 ? 'toggle-preview-unfollowed' : 'toggle-preview-starred');
      const menu = document.getElementById(i === 4 ? 'list-unfollowed' : 'list-starred');
      if (!toggle || !menu || toggle.getAttribute('aria-disabled') === 'true') return;
      window.glideIntoView(toggle);
      // After this tap has finished (the page's "tap outside closes menus"
      // would shut it straight away otherwise).
      if (!menu.classList.contains('show')) setTimeout(() => toggle.click(), 0);
    }
  }
  // Tapping a stat box pops its bar out and keeps it there (tap it again,
  // or another box, to change that); the box gets a matching outline.
  function setPopped(index) {
    poppedStat = poppedStat === index ? -1 : index;
    applyPopped();
  }
  function applyPopped() {
    if (!altView) return;
    altView.querySelectorAll('.insights-stat').forEach((box, i) => box.classList.toggle('stat-on', i === poppedStat));
    altView.querySelectorAll('.trend-wrap .trend-chart:not(.trend-leaving) .trend-bar').forEach((bar, i) => bar.classList.toggle('bar-on', i === poppedStat));
  }
  const kindOf = (chart) => chart.classList.contains('trend-mock') ? 'mock' : 'real';
  function growChart(chart) {
    if (!chart || typeof chart.animate !== 'function') return;
    chart.querySelectorAll('.trend-bar').forEach((bar, i) => bar.animate(
      [{ transform: 'scaleY(0)' }, { transform: 'scaleY(1)' }],
      { duration: 450, easing: GLIDE, fill: 'backwards' })); // (all together, as the financial dashboard's bars)
  }
  function updateChart(wrap, fresh) {
    const cur = wrap.querySelector('.trend-chart:not(.trend-leaving)');
    const next = fresh.querySelector('.trend-chart');
    if (!next) return;
    if (!cur) { wrap.appendChild(next); growChart(next); return; }
    // Example <-> real: the same bars morph in one go — each grows or
    // shrinks to its new height while its grey warms into its box's color
    // (or back). Swapping one graph for the other looked like a jump.
    let morph = false;
    if (kindOf(cur) !== kindOf(next)) {
      wrap.querySelectorAll('.trend-leaving').forEach(el => el.remove());
      cur.getAnimations().forEach(a => a.cancel());
      cur.querySelectorAll('.trend-bar').forEach(bar => { bar.getAnimations().forEach(a => a.cancel()); const cs = getComputedStyle(bar); void (cs.backgroundColor + cs.borderColor); });
      const mock = kindOf(next) === 'mock';
      cur.classList.toggle('trend-mock', mock);
      if (mock) cur.setAttribute('aria-hidden', 'true'); else cur.removeAttribute('aria-hidden');
      morph = true;
    }
    {
      const newBars = [...next.querySelectorAll('.trend-bar')];
      cur.querySelectorAll('.trend-bar').forEach((bar, i) => {
        const to = newBars[i] && newBars[i].style.height;
        if (!to || to === bar.style.height) return;
        const from = `${bar.getBoundingClientRect().height}px`;
        bar.style.height = to;
        if (typeof bar.animate === 'function') bar.animate([{ height: from }, { height: to }], { duration: 450, easing: MODAL_EASE });
      });
      applyPopped();
      return;
    }
    // Swap: an earlier one still leaving goes now; this one leaves from
    // wherever it is (even mid-slide), the new one follows it in.
    wrap.querySelectorAll('.trend-leaving').forEach(el => el.remove());
    const fromY = cur.getBoundingClientRect().top - wrap.getBoundingClientRect().top;
    cur.getAnimations().forEach(a => a.cancel());
    cur.classList.add('trend-leaving');
    wrap.appendChild(next);
    if (typeof cur.animate !== 'function') { cur.remove(); return; }
    const h = wrap.clientHeight || 1;
    cur.animate([{ transform: `translateY(${fromY}px)`, opacity: 1 - Math.min(1, fromY / h) }, { transform: 'translateY(105%)', opacity: 0 }],
      { duration: 450, easing: 'cubic-bezier(0.4, 0, 0.2, 1)', fill: 'forwards' })
      .finished.then(() => cur.remove(), () => cur.remove());
    setTimeout(() => cur.remove(), ROW_MOTION_MS + 400); // never left behind
    // (in as the old goes out, crossing — the financial dashboard's way)
    next.animate([{ transform: 'translateY(105%)', opacity: 0 }, { transform: 'translateY(0)', opacity: 1 }],
      { duration: 450, easing: GLIDE, fill: 'backwards' });
  }

  // ---------- tab switchers inside the views (changes, stats, results) ----------
  // Worded like the unfollowed / starred submenus' empty lines.
  const CHANGE_EMPTY = {
    lost: 'no one unfollowed you', history: 'no one unfollowed you yet', new: 'no new followers',
    stopped: 'no accounts you stopped following', started: 'no accounts you started following'
  };
  // Every switcher is the same bar, highlight and slide as list 3's own.
  const subNavHtml = (tabs, current) => `<div class="instructions-steps-nav changes-nav">
      <div class="instructions-nav-indicator changes-indicator"></div>
      ${tabs.map(([id, label]) => `<button class="insights-tab${id === current ? ' active' : ''}" data-sub="${id}">${label}</button>`).join('')}
    </div>`;
  // Places the outline on the active tab. On a reload the view is drawn
  // before its tabs have their real size (the font, the layout), which
  // left only the outline's left end showing — so it waits for a measured
  // tab, and re-places itself whenever the tabs change size (also when a
  // hidden switcher shows again).
  const watchedNavs = new Set();
  function placeSubIndicator(nav, tries = 0) {
    if (!nav || !nav.isConnected) return;
    const active = nav.querySelector('.insights-tab.active');
    if (!active) return;
    const indicator = nav.querySelector('.changes-indicator');
    if (!nav._sizeWatch && window.ResizeObserver) {
      // (bars taken out of the page — their view redrawn — stop watching:
      // one watcher was left behind for every redraw of stats or changes)
      watchedNavs.forEach(old => { if (!old.isConnected) { if (old._sizeWatch) old._sizeWatch.disconnect(); old._sizeWatch = null; watchedNavs.delete(old); } });
      watchedNavs.add(nav);
      nav._sizeWatch = new ResizeObserver(() => {
        const cur = nav.querySelector('.insights-tab.active');
        if (!cur || !cur.offsetWidth || !nav.isConnected) return;
        const running = (indicator._anims || []).some(a => a.playState === 'running');
        const pos = indicator._pos;
        if (running || (pos && Math.abs(pos.x - cur.offsetLeft) < 0.5 && Math.abs(pos.w - cur.offsetWidth) < 0.5)) return;
        indicator._pos = null;
        moveInstructionsIndicator(indicator, cur);
      });
      nav.querySelectorAll('.insights-tab').forEach(t => nav._sizeWatch.observe(t));
    }
    if (!active.offsetWidth) {
      if (tries < 30) requestAnimationFrame(() => placeSubIndicator(nav, tries + 1));
      return;
    }
    indicator._pos = null;
    moveInstructionsIndicator(indicator, active);
    const left = active.offsetLeft - 12;
    if (left > 0) nav.scrollLeft = left;
  }
  // Every switcher in the open view.
  function placeChangesIndicator() {
    if (!altView) return;
    altView.querySelectorAll(':scope > .insights-pane:not(.pane-leaving) .changes-nav').forEach(nav => placeSubIndicator(nav));
  }
  // The highlight glides to the tab; a tab near an edge scrolls into view,
  // peeking at the next one (the instructions bar's rule).
  function selectSubTab(nav, id, timing) {
    const tabs = [...nav.querySelectorAll('[data-sub]')];
    const active = tabs.find(t => t.dataset.sub === id);
    if (!active) return;
    tabs.forEach(t => t.classList.toggle('active', t === active));
    moveInstructionsIndicator(nav.querySelector('.changes-indicator'), active, timing);
    const left = active.offsetLeft - 12, right = active.offsetLeft + active.offsetWidth + (active.nextElementSibling ? 38 : 12);
    if (left < nav.scrollLeft) scrollInstructionsNav(nav, Math.max(0, left));
    else if (right > nav.scrollLeft + nav.clientWidth) scrollInstructionsNav(nav, right - nav.clientWidth);
  }
  // Switching: the list you leave slides fully out one side while the new
  // one slides in from the other, like a carousel in tab order (the same
  // push as list 3's views). Tapping again mid-slide carries on from where
  // each list is drawn. `on` is the class that shows a list; a list on its
  // way out is pinned where it was (out of the flow) until it has gone.
  const clearPin = (el) => { el.style.position = el.style.top = el.style.left = el.style.width = el.style.height = el.style.clipPath = ''; };
  // A pane changing size mid-push (a graph drawn into it, words rewrapping,
  // rows coming in) is followed: the height measured at the tap went stale
  // and the area snapped to the real one as the push ended (the dashboard's
  // followPane).
  function followSub(host, pane) {
    if (!window.ResizeObserver || !pane) return;
    if (!host._paneRO) host._paneRO = new ResizeObserver(() => {
      if (!host._boxEase || host._boxEase.playState !== 'running') return;
      easeBoxHeight(host, host.getBoundingClientRect().height); // (on from where it's drawn to the size it is now)
    });
    if (host._paneWatched && host._paneWatched !== pane) host._paneRO.unobserve(host._paneWatched);
    host._paneWatched = pane;
    host._paneRO.observe(pane);
  }
  function pinAll(host, els) {
    const hr = host.getBoundingClientRect();
    // Screen size to layout size (the guest preview draws the app scaled).
    const k = host.offsetWidth ? hr.width / host.offsetWidth : 1;
    // Measured first, then pinned: pinning one moves the next up.
    const spots = els.map(el => {
      const r = el.getBoundingClientRect();
      return { el, top: (r.top - hr.top) / k - host.clientTop + host.scrollTop, left: (r.left - hr.left) / k - host.clientLeft, width: el.offsetWidth, height: el.offsetHeight };
    });
    spots.forEach(({ el, top, left, width, height }) => Object.assign(el.style, { position: 'absolute', top: `${top}px`, left: `${left}px`, width: `${width}px`, height: `${height}px` }));
  }
  function settleSub(host) {
    clearTimeout(host._subTimer);
    host.classList.remove('switching');
    (host._subAll || []).forEach(p => {
      if (!p.classList.contains('pane-out')) return;
      p.getAnimations().forEach(an => an.cancel());
      p.classList.remove('pane-out');
      if (!(host._subTargets || []).includes(p)) p.classList.remove(host._subOn);
      clearPin(p);
    });
  }
  function slideSub(host, all, targets, on, orderOf, dir) {
    const startH = host.getBoundingClientRect().height; // drawn now, mid-ease too
    const shown = all.filter(p => (p.classList.contains(on) || p.classList.contains('pane-out')) && p.getClientRects().length);
    const at = new Map(shown.map(p => { const cs = getComputedStyle(p); return [p, { x: new DOMMatrixReadOnly(cs.transform).m41 || 0, o: +cs.opacity, v: slideSpeed(p) }]; }));
    shown.forEach(p => p.getAnimations().forEach(an => an.cancel()));
    clearTimeout(host._subTimer);
    host._subAll = all;
    host._subTargets = targets;
    host._subOn = on;
    // Lists for other tabs that aren't on screen right now (list 3 empty,
    // say) are put away too: one left marked as showing came back later,
    // under another tab's list, once it had rows again.
    all.filter(p => !targets.includes(p) && !shown.includes(p) && !p.classList.contains('pane-out')).forEach(p => { p.classList.remove(on); clearPin(p); });
    if (typeof host.animate !== 'function') {
      shown.forEach(p => p.classList.add('pane-out'));
      targets.forEach(t => t.classList.add(on));
      settleSub(host);
      return;
    }
    pinAll(host, shown.filter(p => !targets.includes(p) && !p.classList.contains('pane-out')));
    shown.filter(p => !targets.includes(p)).forEach(p => p.classList.add('pane-out'));
    targets.forEach(t => { t.classList.remove('pane-out'); clearPin(t); t.classList.add(on); });
    // The area eases from the height it's drawn at to the new pane's (the
    // dashboard's tab push); a box that keeps one size doesn't move.
    easeBoxHeight(host, startH, { quick: true });
    followSub(host, targets[0]);
    const w = (host.clientWidth || 320) + PANE_GAP; // (mid-push the two keep a gap, never touching — the dashboard's)
    const D = TAB_MOTION.in.duration;
    const timing = slideTiming; // every trip, an interrupted one too, takes the full 450ms (the dashboard's push) — begun at the speed it had
    host.classList.add('switching'); // (the panes' own transitions off while they're moved: .card's glide lagged every frame)
    {
    let longest = 0;
    targets.filter(t => t.getClientRects().length).forEach(t => {
      const from = at.get(t) || { x: dir * w, o: PUSH_DIM };
      const tIn = timing(-from.x, from.v);
      longest = Math.max(longest, tIn.duration);
      t.animate([{ transform: `translateX(${from.x}px)`, opacity: from.o }, { transform: 'translateX(0)', opacity: 1 }], tIn);
    });
    const targetOrder = orderOf(targets[0]);
    shown.filter(p => !targets.includes(p)).forEach(p => {
      const f = at.get(p) || { x: 0, o: 1 };
      const to = orderOf(p) < targetOrder ? -w : w; // carousel order
      const t = timing(to - f.x, f.v);
      longest = Math.max(longest, t.duration);
      p.animate([{ transform: `translateX(${f.x}px)`, opacity: f.o }, { transform: `translateX(${to}px)`, opacity: PUSH_DIM }], { ...t, fill: 'forwards' });
    });
    host._subTimer = setTimeout(() => settleSub(host), longest + 30);
    }
  }

  // ---------- phones: lists 3, 2 and 1 behind one switcher ----------
  // On a phone the three lists sit one under the other, so lists 2 and 1
  // were a long scroll away. There, a switcher under the header shows one
  // list at a time, and switching pushes them sideways like list 3's own
  // tabs (slideSub, the list 3 slide's timing). Bigger screens: unchanged.
  const MOBILE_LISTS = [['unfollowers', 'unfollowers'], ['following', 'following'], ['followers', 'followers']];
  const phoneLayout = window.matchMedia('(max-width: 640px)');
  let mobileList = 'unfollowers';
  let mobileNav = null;
  const mobileCards = () => MOBILE_LISTS.map(([id]) => document.getElementById(`card-${id}`)).filter(Boolean);
  function setupMobileLists() {
    const grid = elements.appGrid;
    if (!grid || mobileNav) return;
    const saved = storageGet('mobile_list');
    if (MOBILE_LISTS.some(t => t[0] === saved)) mobileList = saved;
    const bar = document.createElement('div');
    bar.className = 'mobile-list-nav';
    bar.innerHTML = subNavHtml(MOBILE_LISTS, mobileList);
    grid.insertBefore(bar, grid.firstChild);
    mobileNav = bar.querySelector('.changes-nav');
    mobileCards().forEach(c => c.classList.toggle('mobile-on', c.id === `card-${mobileList}`));
    bar.addEventListener('click', (e) => {
      const tab = e.target.closest('[data-sub]');
      if (!tab) return;
      e.stopPropagation();
      showMobileList(tab.dataset.sub);
    });
    requestAnimationFrame(() => placeSubIndicator(mobileNav));
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => placeSubIndicator(mobileNav));
    // Turned to a phone's width (or back): the highlight finds its tab.
    // (selecting, it goes to list 3: lists 1 and 2 are blurred then, and one
    // of them alone on the phone's screen couldn't be tapped)
    const onChange = () => {
      if (phoneLayout.matches && selectMode && mobileList !== 'unfollowers') switchMobileList('unfollowers', false);
      requestAnimationFrame(() => placeSubIndicator(mobileNav));
    };
    if (phoneLayout.addEventListener) phoneLayout.addEventListener('change', onChange);
  }
  function showMobileList(id, animate = true) {
    if (!mobileNav || !MOBILE_LISTS.some(t => t[0] === id)) return;
    if (!animate || !phoneLayout.matches) { switchMobileList(id, false); return; }
    queueSwitch(viewGate, () => switchMobileList(id, true));
  }
  // The same, never waiting at the gate: for a switch that goes with a
  // view's in the same tap (the gate keeps only the last one waiting)
  function showMobileListNow(id) {
    if (!mobileNav || !MOBILE_LISTS.some(t => t[0] === id)) return;
    switchMobileList(id, phoneLayout.matches);
  }
  function switchMobileList(id, animate) {
    if (id === mobileList) return;
    // (select mode is list 3's: going to list 1 or 2 ends it — left on, the
    // list shown was blurred under the select bar and couldn't be tapped)
    if (selectMode && id !== 'unfollowers') setSelectMode(false);
    const order = MOBILE_LISTS.map(t => t[0]);
    const dir = order.indexOf(id) > order.indexOf(mobileList) ? 1 : -1;
    mobileList = id;
    if (storageGet('mobile_list') !== id) { storageSet('mobile_list', id); pushToCloud({ slow: true }); } // (as the view: one from another device isn't sent back)
    selectSubTab(mobileNav, id);
    const cards = mobileCards();
    const target = document.getElementById(`card-${id}`);
    if (!animate) {
      settleSub(elements.appGrid);
      cards.forEach(c => c.classList.toggle('mobile-on', c === target));
      return;
    }
    slideSub(elements.appGrid, cards, [target], 'mobile-on', c => cards.indexOf(c), dir);
    centerSoon();
  }

  // The switchers inside the changes and stats views.
  function showAltSub(id) {
    queueSwitch(viewGate, () => switchAltSub(id));
  }
  function switchAltSub(id) {
    const view = currentView;
    const tabs = SUB_TABS[view];
    const live = altView && altView.querySelector(':scope > .insights-pane:not(.pane-leaving)');
    const nav = live && live.querySelector(':scope > .changes-nav');
    if (!tabs || !nav || subTab[view] === id || !tabs.some(t => t[0] === id)) return;
    const order = tabs.map(t => t[0]);
    const dir = order.indexOf(id) > order.indexOf(subTab[view]) ? 1 : -1;
    subTab[view] = id;
    if (view === 'stats') { storageSet('stats_sub', id); pushToCloud({ slow: true }); }
    selectSubTab(nav, id);
    const all = [...live.querySelectorAll(':scope > .changes-pane')];
    const target = all.find(p => p.dataset.pane === id);
    slideSub(altView, all, [target], 'active', p => order.indexOf(p.dataset.pane), dir);
    centerSoon();
    if (id === 'timeline') { drawTimeline(target); const tl = target.querySelector('.timeline:not(.timeline-leaving)'); if (tl) countUpTimeline(tl); }
  }

  // ---------- empty texts: centered in list 3's whole box ----------
  // A tab's "no …" text fills its own list's space (so it's clipped with it
  // and slides with it) and is moved up by exactly as much as puts it in
  // the middle of the whole box, switcher included. The amount only
  // depends on the switcher's height, so it's known before a tab shows
  // (no jump on its first frame). Stretching the text over the whole box
  // instead left it showing outside its list mid-slide on iPhone.
  function centerEmpties() {
    const box = document.querySelector('#card-unfollowers .results-container');
    if (!box || !viewNav || !viewNav.offsetHeight) return;
    // Every switcher is the same bar as list 3's own (always on screen),
    // 8px in from the box's top: results' lists start 4px under it, the
    // views' 12px (and end 12px above the box's bottom).
    const h = viewNav.offsetHeight;
    box.style.setProperty('--extra-shift', `${-(8 + h + 4) / 2}px`);
    box.style.setProperty('--pane-shift', `${-(h + 8) / 2}px`);
  }
  const centerSoon = () => requestAnimationFrame(() => safe(centerEmpties, 'empty texts'));

  // ---------- results: its own switcher ----------
  // Unfollowers (list 3 itself) and the export's other lists: requests you
  // sent that are still pending, close friends, blocked, restricted. The
  // switcher sits at the top of list 3's box; the lists slide under it.
  let resultsSubnav = null;
  const extraPanes = {};
  const EXTRA_TEXT = {
    pending: { sub: '', empty: 'no pending requests', missing: 'requests you sent that are still pending' },
    closeFriends: { sub: '', empty: 'no close friends', missing: 'close friends' },
    blocked: { sub: '', empty: 'no blocked accounts', missing: 'blocked accounts' },
    restricted: { sub: '', empty: 'no restricted accounts', missing: 'restricted accounts' }
  };
  const extraListsNow = () => readExtraLists(state.selectedAccountUsername);
  const mainPanes = () => [document.getElementById('unfollowers-empty-state'), elements.listUnfollowers].filter(Boolean);
  const resultsPanes = () => [...mainPanes(), ...Object.values(extraPanes)];
  const resultsSubOf = (el) => el.classList.contains('results-extra') ? el.dataset.sub : 'unfollowers';
  // What's showing for the results view (to slide it as one when switching
  // views): the switcher and the list it's on.
  const resultsEls = () => (resultsSubnav
    ? [resultsSubnav, ...resultsPanes()].filter(el => !el.classList.contains('hidden') && (el === resultsSubnav || el.classList.contains('sub-on') || el.classList.contains('pane-out')))
    : mainPanes().filter(el => !el.classList.contains('hidden')));
  function buildResultsSwitcher() {
    const box = document.querySelector('#card-unfollowers .results-container');
    if (!box || resultsSubnav) return;
    resultsSubnav = document.createElement('div');
    resultsSubnav.className = 'results-subnav';
    resultsSubnav.innerHTML = subNavHtml(SUB_TABS.results, subTab.results);
    box.insertBefore(resultsSubnav, box.firstChild);
    SUB_TABS.results.slice(1).forEach(([id]) => {
      const pane = document.createElement('div');
      pane.className = 'results-extra';
      pane.dataset.sub = id;
      box.insertBefore(pane, altView && altView.parentNode === box ? altView : null);
      extraPanes[id] = pane;
    });
    box.classList.add('has-sub');
    box.classList.toggle('sub-extra', subTab.results !== 'unfollowers');
    mainPanes().forEach(el => el.classList.toggle('sub-on', subTab.results === 'unfollowers'));
    if (extraPanes[subTab.results]) extraPanes[subTab.results].classList.add('sub-on');
    renderExtras(false);
    resultsSubnav.addEventListener('click', (e) => {
      const tab = e.target.closest('[data-sub]');
      if (!tab) return;
      e.stopPropagation();
      showResultsSub(tab.dataset.sub);
    });
    // A pending request's X: it slides off the list like a list 3 row.
    box.addEventListener('click', (e) => {
      const mv = e.target.closest('.results-extra[data-sub="pending"] .user-row .action-star, .results-extra[data-sub="pending"] .user-row .action-delete');
      if (mv) {
        e.stopPropagation();
        const row = mv.closest('.user-row');
        if (!row || row.classList.contains('username-exit')) return;
        movePending([row.dataset.username], mv.classList.contains('action-star') ? 'star' : 'unfollow', row);
        return;
      }
      // Tapping a pending request itself: like a list 3 row — its profile
      // opens and it slides off into the unfollowed list. (The arrow only
      // opens the profile; a miss in the buttons' area does nothing.)
      const pendRow = e.target.closest('.results-extra[data-sub="pending"] .user-row');
      if (pendRow && !e.target.closest('.action-arrow, .action-dismiss')) {
        // The username and picture are links: like list 3's, they open the
        // profile themselves (on iPhone straight into the Instagram app);
        // only a tap elsewhere on the row opens it from here.
        const link = e.target.closest('a');
        if (pendRow.classList.contains('username-exit')) { e.preventDefault(); return; }
        e.stopPropagation();
        const firstBtn = pendRow.querySelector('.action-star');
        // A miss in the buttons' area does nothing (the profile link laid
        // over the box doesn't open from there either).
        if (firstBtn && e.clientX >= firstBtn.getBoundingClientRect().left) { e.preventDefault(); return; }
        const user = (readExtraLists(state.selectedAccountUsername).pending || []).find(u => u.username === pendRow.dataset.username);
        if (!user) return;
        if (!link) openInstagramProfile(user.originalUsername || user.username, safeProfileUrl(user));
        movePending([user.username], 'unfollow', pendRow);
        return;
      }
      const x = e.target.closest('.results-extra .user-row .action-dismiss');
      if (!x) return;
      e.stopPropagation();
      const row = x.closest('.user-row');
      if (!row || row.classList.contains('username-exit')) return;
      removeExtra(x.closest('.results-extra').dataset.sub, row.dataset.username, row);
    });
    const nav = resultsSubnav.querySelector('.changes-nav');
    requestAnimationFrame(() => placeSubIndicator(nav));
    if (window.ResizeObserver) new ResizeObserver(centerSoon).observe(box);
    centerEmpties();
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => placeSubIndicator(nav));
  }
  function showResultsSub(id) {
    if (!resultsSubnav) return;
    queueSwitch(viewGate, () => switchResultsSub(id));
  }
  function switchResultsSub(id) {
    if (!resultsSubnav || subTab.results === id || !SUB_TABS.results.some(t => t[0] === id)) return;
    const order = SUB_TABS.results.map(t => t[0]);
    const dir = order.indexOf(id) > order.indexOf(subTab.results) ? 1 : -1;
    subTab.results = id;
    storageSet('results_sub', id); pushToCloud({ slow: true });
    if (selectMode) setSelectMode(false); // select is per tab
    selectSubTab(resultsSubnav.querySelector('.changes-nav'), id);
    const box = resultsSubnav.parentNode;
    box.classList.toggle('sub-extra', id !== 'unfollowers');
    const targets = id === 'unfollowers' ? mainPanes() : [extraPanes[id]];
    slideSub(box, resultsPanes(), targets, 'sub-on', el => order.indexOf(resultsSubOf(el)), dir);
    refreshToolbar();
    centerSoon();
  }
  // Pending requests are drawn like list 3's own rows (the avatar, the
  // username, the box), with the arrow (opens the profile, to cancel it
  // there) and the X (takes it off the list once you have).
  const X_ICON = '<svg viewBox="0 0 24 24" width="14" height="14" stroke="currentColor" stroke-width="2.5" fill="none" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>';
  const ARROW_ICON = '<svg viewBox="0 0 24 24" width="14" height="14" stroke="currentColor" stroke-width="2.5" fill="none" stroke-linecap="round" stroke-linejoin="round"><line x1="5" y1="12" x2="19" y2="12"></line><polyline points="12 5 19 12 12 19"></polyline></svg>';
  const pendingRowsHtml = (users, empty, noteOf) => boxRowsHtml(users, empty, noteOf, true);
  // Straight to a results tab, no slide (for when the results aren't on
  // screen). The highlight is re-placed once the switcher shows again.
  function jumpResultsSub(id) {
    if (!resultsSubnav || subTab.results === id) return;
    if (selectMode) setSelectMode(false); // (select is per tab, as when one's tapped: it stayed on over the wrong one)
    subTab.results = id;
    storageSet('results_sub', id); pushToCloud({ slow: true });
    const box = resultsSubnav.parentNode;
    settleSub(box);
    resultsSubnav.querySelectorAll('[data-sub]').forEach(t => t.classList.toggle('active', t.dataset.sub === id));
    const ind = resultsSubnav.querySelector('.changes-indicator');
    if (ind) ind._pos = null;
    box.classList.toggle('sub-extra', id !== 'unfollowers');
    resultsPanes().forEach(p => { p.classList.remove('pane-out'); clearPin(p); p.classList.toggle('sub-on', p.classList.contains('results-extra') ? p.dataset.sub === id : id === 'unfollowers'); });
    refreshToolbar();
    // (on screen — a tab from the cloud after a reload: the highlight stayed under the old tab)
    placeSubIndicator(resultsSubnav.querySelector('.changes-nav'));
  }
  function extraContent(id) {
    const text = EXTRA_TEXT[id];
    const list = extraListsNow()[id];
    if (!Array.isArray(list)) {
      return { sub: '', body: `<div class="dropdown-empty-message">${text.empty}</div>` };
    }
    let users = list;
    let flagOf = null;
    if (id === 'closeFriends' && state.followers.length) {
      const f = followersSet();
      users = [...list.filter(u => !f.has(u.username)), ...list.filter(u => f.has(u.username))];
      flagOf = (u) => (f.has(u.username) ? '' : 'doesn’t follow you back');
    }
    if (id === 'pending') return { sub: text.sub, body: boxRowsHtml(users, text.empty, flagOf, 'pending') };
    return { sub: text.sub, body: pendingRowsHtml(users, text.empty, flagOf) };
  }
  // A list's content changed (an account picked, files imported): like list
  // 3's views, the old goes like the instructions window closes and the new
  // comes in like it opens; the line on top stays put.
  function renderExtra(id, animate) {
    const pane = extraPanes[id];
    if (!pane) return;
    const { sub, body } = extraContent(id);
    const sig = `${sub}|${body}`;
    const accSwap = pane._acc !== undefined && pane._acc !== accKey();
    pane._acc = accKey();
    if (pane._sig === sig) return;
    if (animate && holdRedraw(pane, () => renderExtra(id, true))) return;
    pane._sig = sig;
    const old = pane.querySelector(':scope > .extra-body:not(.extra-leaving)');
    const fresh = document.createElement('div');
    fresh.className = 'extra-body';
    fresh.innerHTML = `${sub ? `<div class="insights-sub">${esc(sub)}</div>` : ''}${body}`;
    // (picks still marked when it's drawn again — an undo, say: the bar said
    // "2 selected" over rows showing none)
    const markPicks = (el) => { if (id === 'pending' && selectMode && selectOnPending()) el.querySelectorAll('.user-row').forEach(r => r.classList.toggle('multi-selected', selected.has(r.dataset.username))); };
    markPicks(fresh);
    pane.querySelectorAll(':scope > .extra-leaving').forEach(el => el.remove());
    const showing = animate && !pageLoading && old && pane.classList.contains('sub-on') && pane.getClientRects().length && typeof old.animate === 'function';
    if (!showing) {
      if (old) old.remove();
      pane.appendChild(fresh);
      return;
    }
    swapPendingRows(pane, old, fresh, accSwap);
    markPicks(pane);
  }
  // Pending requests change like list 3's rows (an account picked, files
  // imported): the boxes on screen slide out, the new ones slide in, each
  // with list 3's own row slide (script.js's row engine).
  function swapPendingRows(pane, old, fresh, accSwap = false) {
    // Exactly list 3's own row motion: usernames that stay keep their box
    // and glide to their new spot, gone ones slide out one by one where
    // they were, new ones slide in — the list as a whole never swaps.
    const before = { rows: new Map(), tops: new Map() };
    old.querySelectorAll('.pending-list:not(.rows-waiting) > .user-row:not(.username-exit)').forEach(r => {
      stopRowMotion(r);
      const rect = r.getBoundingClientRect();
      before.tops.set(r.dataset.username, rect.top);
      before.rows.set(r, { top: rect.top, bottom: rect.bottom, left: rect.left, width: rect.width, pitch: r.offsetHeight + (parseFloat(getComputedStyle(r).marginBottom) || 0) });
    });
    if (!accSwap) fillTo(fresh, shownCounts(old));
    const oldHadText = !!old.querySelector('.dropdown-empty-message');
    const ghosts = [...old.querySelectorAll('.dropdown-empty-message')].map(m => captureGhost(m)).filter(Boolean);
    old.replaceWith(fresh);
    const list = fresh.querySelector('.pending-list');
    if (!list) ghosts.length = 0; // still empty: the text stays as it is
    ghosts.forEach(play => play());
    // Another account picked: every old row leaves, and the new ones only
    // come in once they have.
    const left = pinRowsOut(list || fresh, before.rows, accSwap ? null : list);
    if (accSwap && left > 0) pane._swapUntil = performance.now() + ROW_MOTION_MS + 30;
    if (list) { if (accSwap) enterAfterExits(list, left > 0); else animateResultsReentry(list, before.tops); }
    const msg = fresh.querySelector('.dropdown-empty-message');
    // The empty text fades in (after any rows still leaving) — also when
    // the last row had already gone by itself: it used to snap in then.
    if (msg && (left || !oldHadText)) fadeEmptyIn(msg, left ? ROW_MOTION_MS : 0);
    stepRowMotion();
  }
  // Rows that aren't in `list` any more slide out where they were drawn,
  // laid over `host` (the list itself, or its pane once the list is gone).
  function pinRowsOut(host, rows, list) {
    const stay = new Set(list ? [...list.querySelectorAll(':scope > .user-row')].map(r => r.dataset.username) : []);
    if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
    const hr = host.getBoundingClientRect();
    const k = host.offsetWidth ? hr.width / host.offsetWidth : 1;
    const margin = window.innerHeight || 800;
    let n = 0;
    rows.forEach((rect, r) => {
      if (stay.has(r.dataset.username) || rect.bottom < -margin || rect.top > window.innerHeight + margin) return;
      Object.assign(r.style, { position: 'absolute', top: `${(rect.top - hr.top) / k - host.clientTop + host.scrollTop}px`, left: `${(rect.left - hr.left) / k - host.clientLeft}px`, width: `${rect.width / k}px`, margin: '0', zIndex: '1' });
      r.classList.add('username-exit');
      host.appendChild(r);
      slideRowOut(r, r.offsetHeight, ROW_MOTION_MS, () => r.remove()); // its own height (the dashboard's row slide)
      n++;
    });
    return n;
  }
  function renderExtras(animate = true) {
    Object.keys(extraPanes).forEach(id => renderExtra(id, animate));
    centerSoon();
  }
  // Its X tapped (cancelled on Instagram): it slides out like a list 3 row.
  function removeExtra(kind, name, row) {
    const acc = state.selectedAccountUsername;
    const lists = readExtraLists(acc);
    const before = Array.isArray(lists[kind]) ? lists[kind].slice() : [];
    const at = before.findIndex(u => u.username === name);
    if (at < 0) return;
    lists[kind] = before.filter(u => u.username !== name);
    writeExtraLists(acc, lists);
    pushToCloud();
    // (undoable, like list 3's ✕: it was gone for good)
    offerUndo({ acc: accKey(), extraRemoved: { kind, user: before[at], at } }, `@${name} removed`);
    const done = () => {
      // Still that account on screen: the list is already right (the row
      // has gone), unless it's now empty — then the empty text comes in.
      if ((state.selectedAccountUsername || '') !== (acc || '')) return;
      if (lists[kind].length) extraPanes[kind]._sig = (({ sub, body }) => `${sub}|${body}`)(extraContent(kind));
      else renderExtra(kind, true);
    };
    exitListRow(row, done);
  }
  // Pending requests starred or marked unfollowed (a row's buttons or the
  // bulk bar): they leave the pending list and go to that submenu, like
  // list 3's rows do. Undoable.
  function movePending(names, kind, row) {
    const acc = state.selectedAccountUsername;
    const lists = readExtraLists(acc);
    const before = Array.isArray(lists.pending) ? lists.pending.slice() : [];
    const pick = new Set(names);
    const users = before.filter(u => pick.has(u.username));
    if (!users.length) return;
    const snap = { ...snapshot(), pending: before };
    const tag = accKey();
    const target = kind === 'star' ? state.starred : state.unfollowed;
    const have = new Set(target.map(u => u.username));
    // Marked as coming from pending requests: taken back out of the
    // submenu, it returns to pending (it was never in list 1 or 3).
    users.forEach(u => { if (!have.has(u.username)) target.unshift({ ...cleanExtraEntry(u), account: tag, fromPending: true }); });
    lists.pending = before.filter(u => !pick.has(u.username));
    writeExtraLists(acc, lists);
    saveCurrentAccountData();
    // (a request that's in list 1 as well — accepted between the export's snapshots, typed in by hand: it leaves list 3
    // too, as a star there does)
    const inList1 = new Set((state.following || []).map(u => u.username));
    if (users.some(u => inList1.has(u.username)) && typeof calculateUnfollowers === 'function') calculateUnfollowers({ animate: true });
    const done = () => {
      if (kind === 'star') updateStarredUI(users[0].username); else updateUnfollowedUI(users[0].username);
      if ((state.selectedAccountUsername || '') !== (acc || '')) return;
      if (row && lists.pending.length) extraPanes.pending._sig = (({ sub, body }) => `${sub}|${body}`)(extraContent('pending'));
      else renderExtra('pending', true);
    };
    if (row) exitListRow(row, done); else done();
    pushToCloud();
    offerUndo(snap, `${users.length === 1 ? `@${users[0].originalUsername || users[0].username}` : plural(users.length, 'account')} ${kind === 'star' ? 'starred' : 'unfollowed'}`);
  }
  // The lists came in from an import (script.js).
  extraListsChanged = function () {
    safe(() => renderExtras(true), 'extra lists');
    safe(refreshView, 'view');
  };
  // Pending requests used to be merged into list 1 (so they showed as not
  // following you back): moved into their own list, for this account.
  function movePendingOut() {
    if (!state.following.some(u => u && u.isPendingRequest)) return false;
    const moved = state.following.filter(u => u.isPendingRequest).map(cleanExtraEntry);
    state.following = state.following.filter(u => !u.isPendingRequest);
    const acc = state.selectedAccountUsername;
    const lists = readExtraLists(acc);
    const have = new Set((lists.pending || []).map(u => u.username));
    lists.pending = [...(lists.pending || []), ...moved.filter(u => !have.has(u.username))];
    writeExtraLists(acc, lists);
    storageSet(listStorageKey('following'), JSON.stringify(state.following));
    elements.inputFollowing.value = state.following.map(u => `@${u.originalUsername || u.username}`).join('\n');
    return true;
  }

  // Lists 3, 2 and 1 (numbered as on their cards), the submenus, then the rest.
  const EXPORT_LISTS = [
    ['list3', 'list 3 · unfollowers'], ['following', 'list 2 · following'], ['followers', 'list 1 · followers'],
    ['unfollowed', 'unfollowed'], ['starred', 'starred'], ['mutuals', 'mutuals'], ['fans', 'fans'],
    ['pending', 'pending requests'], ['closeFriends', 'close friends'], ['blocked', 'blocked'], ['restricted', 'restricted']
  ];
  function listFor(kind) {
    if (kind === 'following') return state.following;
    if (kind === 'followers') return state.followers;
    if (kind === 'list3') return state.unfollowers;
    if (kind === 'unfollowed') return state.unfollowed;
    if (kind === 'starred') return state.starred;
    if (kind === 'mutuals') { const f = followersSet(); return state.following.filter(u => f.has(u.username)); }
    if (kind === 'fans') { const f = followingSet(); return state.followers.filter(u => !f.has(u.username)); }
    if (EXTRA_TEXT[kind]) { const list = extraListsNow()[kind]; return Array.isArray(list) ? list : []; }
    return [];
  }
  function saveFile(name, blob) {
    const file = new File([blob], name, { type: blob.type });
    // (an iPad says it's a Mac: it got the download link, not the share sheet)
    const phone = /iPhone|iPad|Android/i.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
    if (phone && navigator.canShare && navigator.canShare({ files: [file] })) {
      // Only a cancel is the end of it: a share sheet the phone refused
      // (the tap too long ago, after building the file) saved nothing
      // (says whether it was saved: a cancelled share sheet put the done check on all the same)
      return navigator.share({ files: [file] }).then(() => true, e => { if (e && e.name === 'AbortError') return null; download(); return true; }); // (null: cancelled — no check, no X)
    }
    download();
    return Promise.resolve(true);
    function download() {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = name;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
    }
  }
  // One list: its own file. Several: one file with a 'list' column.
  function exportCsv(kinds) {
    const cell = csvCell;
    const multi = kinds.length > 1;
    const head = ['username', 'full name', 'followed', 'profile'];
    const rows = [multi ? ['list'].concat(head) : head];
    kinds.forEach(kind => {
      const name = (EXPORT_LISTS.find(x => x[0] === kind) || [kind, kind])[1];
      listFor(kind).forEach(u => {
        const t = timeOf(u);
        const row = [u.originalUsername || u.username, u.fullName || '', t ? fileDate(t) : '', safeProfileUrl(u)];
        rows.push(multi ? [name].concat(row) : row);
      });
    });
    // (whose and when, in words: every account's list 3 was "instagram-by-s-list3.csv")
    const words = { list3: 'list-3', following: 'list-2', followers: 'list-1', closeFriends: 'close-friends' };
    const what = multi ? 'lists' : (words[kinds[0]] || kinds[0]);
    const file = `instagram-by-s-${fileAcc()}${what}-${fileDate(Date.now())}.csv`;
    saveFile(file, new Blob(['\ufeff' + rows.map(r => r.map(cell).join(',')).join('\n')], { type: 'text/csv' }));
  }

  let exportOverlay = null;
  function openExport() {
    flushListInputs(); // (its counts with what was just typed)
    if (document.activeElement && typeof document.activeElement.blur === 'function') document.activeElement.blur(); // (the button that opened it let go of)
    if (!exportOverlay) {
      exportOverlay = document.createElement('div');
      exportOverlay.className = 'modal-overlay hidden export-overlay';
      exportOverlay.innerHTML = `
        <div class="account-modal-card glass export-card">
          <div class="account-modal-header"><h3>export</h3><button class="modal-close-btn" type="button" aria-label="close" data-exp="cancel"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="M6 6l12 12"/></svg></button></div>
          <div class="export-options"></div>
          <button class="export-option export-image" data-exp="image">
            <span class="export-check"><svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg></span>
            <span class="export-label">stats image</span>
            <span class="export-count">png</span>
          </button>
          <div class="account-modal-actions">
            <button class="btn btn-secondary" data-exp="cancel">cancel</button>
            <button class="btn btn-primary" data-exp="go"><span class="exp-words">export</span></button>
          </div>
        </div>`;
      document.body.appendChild(exportOverlay);
      exportOverlay.addEventListener('click', (e) => {
        if (e.target === exportOverlay || e.target.closest('[data-exp="cancel"]')) return closeExport();
        if (e.target.closest('[data-exp="go"]')) {
          // The stats image is ticked like a list and saved only now.
          const kinds = [...exportOverlay.querySelectorAll('.export-option.on[data-kind]')].map(o => o.dataset.kind);
          const image = exportOverlay.querySelector('.export-image').classList.contains('on');
          if (!kinds.length && !image) return;
          if (kinds.length) exportCsv(kinds);
          if (image) safe(() => { statsImage().then(blob => blob && saveFile(`instagram-by-s-${fileAcc()}stats-${fileDate(Date.now())}.png`, blob)).catch(err => console.error('[features] stats image failed:', err)); }, 'stats image');
          closeExport();
          return;
        }
        // The stats image or lists, not both: picking one side greys out
        // the other (and a tap on a greyed one switches to it).
        const opt = e.target.closest('.export-option');
        if (opt) {
          const on = opt.classList.toggle('on');
          if (on) {
            const others = opt.classList.contains('export-image')
              ? exportOverlay.querySelectorAll('.export-option.on[data-kind]')
              : exportOverlay.querySelectorAll('.export-image.on');
            others.forEach(o => o.classList.remove('on'));
          }
          updateExportButton();
        }
      });
      document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !exportOverlay.classList.contains('hidden')) closeExport(); });
    }
    // The export's other lists only once they've been imported.
    const lists = extraListsNow();
    const offered = EXPORT_LISTS.filter(([kind]) => !EXTRA_TEXT[kind] || Array.isArray(lists[kind]));
    // (ticked: the first with anyone in it — list 3 empty, a plain tap saved a file of just its header)
    const firstOn = offered.findIndex(([kind]) => listFor(kind).length); // (none: nothing ticked, "export" dimmed)
    exportOverlay.querySelector('.export-options').innerHTML = offered.map(([kind, label], i) => `
      <button class="export-option${i === firstOn ? ' on' : ''}" data-kind="${kind}">
        <span class="export-check"><svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg></span>
        <span class="export-label">${esc(label)}</span>
        <span class="export-count">${fmtNum(listFor(kind).length)}</span>
      </button>`).join('');
    exportOverlay.querySelector('.export-image').classList.remove('on');
    updateExportButton();
    showModalOverlay(exportOverlay);
    lockPageScroll();
  }
  // ---------- stats image (export window) ----------
  // A picture of the stats view to share: the six numbers in their colors
  // and the graph, in the app's current theme. No usernames in it.
  const hexA = (hex, a) => {
    const n = parseInt(hex.slice(1), 16);
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
  };
  function roundRect(ctx, x, y, w, h, r) {
    const rr = typeof r === 'number' ? [r, r, r, r] : r;
    ctx.beginPath();
    ctx.moveTo(x + rr[0], y);
    ctx.lineTo(x + w - rr[1], y); ctx.quadraticCurveTo(x + w, y, x + w, y + rr[1]);
    ctx.lineTo(x + w, y + h - rr[2]); ctx.quadraticCurveTo(x + w, y + h, x + w - rr[2], y + h);
    ctx.lineTo(x + rr[3], y + h); ctx.quadraticCurveTo(x, y + h, x, y + h - rr[3]);
    ctx.lineTo(x, y + rr[0]); ctx.quadraticCurveTo(x, y, x + rr[0], y);
    ctx.closePath();
  }
  async function statsImage() {
    const W = 1080, H = 1350, P = 72;
    const dark = document.documentElement.getAttribute('data-theme') === 'dark';
    // (the app's own colours, as they are now — light or dark)
    const css = (name, or) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || or;
    const C = { bg: css('--bg-color', dark ? '#111513' : '#f4f5f3'), text: css('--text-main', dark ? '#e8ece9' : '#1b1f1d'), muted: css('--text-muted', dark ? '#9aa49f' : '#66706b') };
    const body = getComputedStyle(document.body).fontFamily || 'sans-serif';
    const display = body; // (the app's own serif)
    try { if (document.fonts) await Promise.all([document.fonts.load(`600 80px ${display}`), document.fonts.load(`400 30px ${body}`)]); } catch (e) {}
    const following = state.following.length, followers = state.followers.length;
    const fset = followersSet();
    const mutual = state.following.filter(u => fset.has(u.username)).length;
    const ratio = following ? (mutual === following ? 100 : Math.min(99, Math.max(mutual ? 1 : 0, Math.round((mutual / following) * 100)))) : 0; // (never 100% with someone not following back, nor 0% with one who does)
    const counts = [following, followers, null, following - mutual, state.unfollowed.length, state.starred.length];
    const values = [following, followers, `${ratio}%`, following - mutual, state.unfollowed.length, state.starred.length];
    const labels = ['following', 'followers', 'follow you back', 'don’t follow you back', 'unfollowed', 'starred'];
    const maxCount = Math.max(1, ...counts.filter(c => c !== null));
    const heights = counts.map(c => (c === null ? Math.max(4, ratio) : Math.max(4, Math.round((Math.log1p(c) / Math.log1p(maxCount)) * 100))));

    const canvas = document.createElement('canvas');
    canvas.width = W; canvas.height = H;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = C.bg;
    ctx.fillRect(0, 0, W, H);
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = C.text;
    ctx.font = `600 68px ${display}`; // (the app's weights only: 400 / 500 / 600)
    ctx.fillText('my instagram stats', P, P + 60);
    ctx.fillStyle = C.muted;
    ctx.font = `500 30px ${body}`;
    ctx.fillText(new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }).toLowerCase(), P, P + 112);

    // The six boxes, three to a row.
    const gap = 20, top = P + 170, bw = (W - P * 2 - gap * 2) / 3, bh = 190;
    ctx.textAlign = 'center';
    values.forEach((v, i) => {
      const x = P + (i % 3) * (bw + gap), y = top + Math.floor(i / 3) * (bh + gap);
      roundRect(ctx, x, y, bw, bh, 26);
      ctx.fillStyle = hexA(solidColor(STAT_COLORS[i]), dark ? 0.12 : 0.07);
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = hexA(solidColor(STAT_COLORS[i]), 0.7);
      ctx.stroke();
      ctx.fillStyle = C.text;
      ctx.font = `600 64px ${display}`;
      ctx.fillText(typeof v === 'number' ? fmtNum(v) : String(v), x + bw / 2, y + 102);
      ctx.fillStyle = C.muted;
      ctx.font = `400 25px ${body}`;
      ctx.fillText(labels[i], x + bw / 2, y + 146);
    });

    // The graph: a bar per box, in its color.
    const gTop = top + bh * 2 + gap + 70, gBottom = H - P - 70, gh = gBottom - gTop;
    const barGap = 22, barW = (W - P * 2 - barGap * 5) / 6;
    heights.forEach((h, i) => {
      const bhh = Math.max(10, gh * h / 100), x = P + i * (barW + barGap), y = gBottom - bhh;
      const r = Math.min(18, bhh, barW / 2);
      roundRect(ctx, x, y, barW, bhh, [r, r, 0, 0]);
      ctx.fillStyle = hexA(solidColor(STAT_COLORS[i]), 0.26);
      ctx.fill();
      // Outlined like the app's bars: the top and sides, open at the bottom.
      ctx.beginPath();
      ctx.moveTo(x, gBottom);
      ctx.lineTo(x, y + r); ctx.quadraticCurveTo(x, y, x + r, y);
      ctx.lineTo(x + barW - r, y); ctx.quadraticCurveTo(x + barW, y, x + barW, y + r);
      ctx.lineTo(x + barW, gBottom);
      ctx.lineWidth = 3;
      ctx.strokeStyle = hexA(solidColor(STAT_COLORS[i]), 0.7);
      ctx.stroke();
    });

    ctx.fillStyle = C.muted;
    ctx.font = `500 24px ${body}`;
    ctx.fillText(document.title || 'Instagram by S', W / 2, H - P + 10);
    return new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
  }

  // The export window left open while the lists change under it (another
  // device starred someone, an import landed): its counts follow — it said
  // "list 3 · 6" and wrote a file of 5. An option left with no one is unticked.
  function refreshExportCounts() {
    let ov = null;
    try { ov = exportOverlay; } catch (e) { return; } // (not made yet)
    if (!ov || !ov.classList.contains('show')) return;
    ov.querySelectorAll('.export-option[data-kind]').forEach(o => {
      const c = o.querySelector('.export-count');
      const n = listFor(o.dataset.kind).length;
      const was = readNum(c.textContent) || 0;
      if (was !== n) countTo(c, was, n);
    });
  }

  function updateExportButton() {
    // (a ticked option says it is ticked: a screen reader heard only its name, ticked or not)
    exportOverlay.querySelectorAll('.export-option[data-kind], .export-option.export-image').forEach(o => o.setAttribute('aria-pressed', o.classList.contains('on') ? 'true' : 'false'));
    const lists = exportOverlay.querySelectorAll('.export-option.on[data-kind]').length;
    const image = exportOverlay.querySelector('.export-image').classList.contains('on');
    const go = exportOverlay.querySelector('[data-exp="go"]');
    go.disabled = lists === 0 && !image;
    // (between counts only the number counts — the words stay put; they
    // fade across only when they change: "export" ↔ "export n lists" — the
    // words alone, never the button, its width gliding)
    const words = go.querySelector('.exp-words');
    const n = words.querySelector('.exp-n');
    const text = lists > 1 ? `export ${fmtNum(lists)} lists` : 'export';
    if (lists > 1 && n) countTo(n, readNum(n.textContent) || 0, lists);
    else if (words.textContent !== text) glideWidth(go, () => {
      swapText(words, text);
      if (lists > 1) words.innerHTML = `export <span class="exp-n count-num">${fmtNum(lists)}</span> lists`;
    });
    exportOverlay.querySelectorAll('.export-option[data-kind]').forEach(o => o.classList.toggle('muted', image));
    exportOverlay.querySelector('.export-image').classList.toggle('muted', lists > 0);
  }
  function closeExport() {
    exportOverlay.classList.remove('show');
    unlockPageScroll();
    scheduleOverlayHide(exportOverlay, () => exportOverlay.classList.add('hidden'));
  }

  // An export icon in every list's search row (the search box shrinks to
  // make room): lists 1 and 2 download themselves, list 3 opens the window.
  const EXPORT_ICON = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>';
  function makeIconButton(id, title) {
    const info = document.getElementById('btn-instructions-info');
    const btn = info.cloneNode(false);
    btn.id = id;
    btn.title = title;
    btn.setAttribute('aria-label', title);
    btn.innerHTML = EXPORT_ICON;
    return btn;
  }
  function buildExportButtons() {
    const info = document.getElementById('btn-instructions-info');
    if (!info || document.getElementById('btn-export-list3')) return;
    const b3 = makeIconButton('btn-export-list3', 'export lists');
    info.parentNode.insertBefore(b3, info);
    b3.addEventListener('click', (e) => { e.stopPropagation(); openExport(); });
    [['search-following', 'following', 'export list 2'], ['search-followers', 'followers', 'export list 1']].forEach(([inputId, kind, title]) => {
      const box = document.getElementById(inputId)?.closest('.search-box');
      if (!box) return;
      const row = document.createElement('div');
      row.className = 'list-search-row';
      box.parentNode.insertBefore(row, box);
      row.appendChild(box);
      const btn = makeIconButton(`btn-export-${kind}`, title);
      // The button keeps its full size and outline; this wrapper opens and
      // closes around it (see .export-wrap in style.css).
      const wrap = document.createElement('span');
      wrap.className = 'export-wrap';
      wrap.appendChild(btn);
      row.appendChild(wrap);
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        flushListInputs(); // (what was just typed in the box goes in too)
        if (!listFor(kind).length) return;
        // (once per press: a double-click saved the file twice, and on a
        // phone the second tap's share sheet was refused — the first still
        // open — so the file was downloaded as well)
        if (Date.now() - (btn._exportedAt || 0) < 1000) return;
        btn._exportedAt = Date.now();
        exportCsv([kind]);
      });
    });
    refreshListExports(false);
  }

  // Lists 1/2: the export button only shows while its text box has
  // something in it; the search box eases wider/narrower as it comes and
  // goes (style.css, .export-off).
  function refreshListExports(animate = true) {
    [['following', elements.inputFollowing], ['followers', elements.inputFollowers]].forEach(([kind, ta]) => {
      const btn = document.getElementById(`btn-export-${kind}`);
      if (!btn || !ta) return;
      // (the list too: a search with no matches empties the box — the button went, and stayed gone after it)
      const off = ta.value.trim() === '' && !(state[kind] || []).length;
      if (btn.classList.contains('export-off') === off) return;
      const wrap = btn.parentElement;
      if (!animate) { btn.classList.add('no-anim'); wrap.classList.add('no-anim'); }
      btn.classList.toggle('export-off', off);
      wrap.classList.toggle('export-off', off);
      btn.tabIndex = off ? -1 : 0;
      if (!animate) { void btn.offsetWidth; btn.classList.remove('no-anim'); wrap.classList.remove('no-anim'); }
    });
  }
  // updateListUI runs whenever list 1 or 2 changes (typing, import,
  // switching accounts, clearing).
  const baseUpdateListUI = updateListUI;
  updateListUI = function (type) {
    const moved = type === 'following' && safe(movePendingOut, 'pending requests');
    const result = baseUpdateListUI.call(this, type);
    if (moved) setTimeout(() => calculateUnfollowers({ animate: true }), 0);
    safe(refreshListExports, 'list export');
    return result;
  };
  [elements.inputFollowing, elements.inputFollowers].forEach(ta => ta && ta.addEventListener('input', () => refreshListExports()));
  // ---------- installable app ----------
  function setupInstall() {
    if (!document.querySelector('link[rel="manifest"]')) {
      const link = document.createElement('link');
      link.rel = 'manifest'; link.href = 'manifest.json';
      document.head.appendChild(link);
    }
    const native = window.Capacitor && typeof window.Capacitor.isNativePlatform === 'function' && window.Capacitor.isNativePlatform();
    if (!native && 'serviceWorker' in navigator && location.protocol === 'https:') {
      // Named after the app's version (the sum of the page's ?v= tags), so
      // each release installs a worker, and an offline copy, of its own
      const version = ['style.css', 'script.js', 'features.js'].reduce((sum, file) => {
        const tag = document.querySelector(`link[href*="${file}"], script[src*="${file}"]`);
        const v = tag && /[?&]v=(\d+)/.exec(tag.getAttribute('href') || tag.getAttribute('src'));
        return sum + (v ? +v[1] : 0);
      }, 0);
      navigator.serviceWorker.register(`sw.js?v=${version}`, { updateViaCache: 'none' }).catch(() => {});
    }
  }

  // List 3's search row, in order: search, undo, export, info.
  function arrangeList3Buttons() {
    const row = document.querySelector('#card-unfollowers .search-row');
    const search = row && row.querySelector('.search-box');
    if (!row || !search) return;
    let after = search;
    ['btn-undo', 'btn-export-list3', 'btn-instructions-info'].forEach(id => {
      const btn = document.getElementById(id);
      if (!btn) return;
      row.insertBefore(btn, after.nextSibling);
      after = btn;
    });
  }

  // The daily unfollow tally and the notes were removed: clear what they
  // left on the device.
  function clearOldTally() {
    try {
      storageKeys().forEach(k => { if (k === 'unfollow_tally' || k === 'user_notes' || k.startsWith('unfollow_count_')) storageRemove(k); });
    } catch (e) {}
  }

  // Tab bars too narrow for all their tabs scroll sideways. On desktop that
  // just looked like a tab cut off mid-word, so the edge that has more
  // tabs past it fades out (.fade-left / .fade-right, see style.css), and
  // a mouse wheel over the bar scrolls it sideways (there's no swipe).
  function setupNavOverflow() {
    const NAV = '.instructions-steps-nav';
    const update = nav => {
      const max = nav.scrollWidth - nav.clientWidth;
      const had = nav.classList.contains('fade-left') || nav.classList.contains('fade-right');
      nav.classList.toggle('fade-left', max > 1 && nav.scrollLeft > 1);
      nav.classList.toggle('fade-right', max > 1 && nav.scrollLeft < max - 1);
      // (its last fade easing back to solid keeps the mask till it's done —
      // the mask is only there while there's something to fade: style.css)
      if (had && !nav.classList.contains('fade-left') && !nav.classList.contains('fade-right')) {
        nav.classList.add('fade-easing');
        clearTimeout(nav._fadeT);
        nav._fadeT = setTimeout(() => nav.classList.remove('fade-easing'), ROW_MOTION_MS + 50);
      }
    };
    let queued = false;
    const updateAll = () => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => { queued = false; document.querySelectorAll(NAV).forEach(update); });
    };
    // (at the next frame, with everything else that frame reads: read straight
    // away, a tab bar's scroll as a tab was tapped laid the page out an extra time)
    const pending = new Set();
    let framed = false;
    const later = nav => {
      pending.add(nav);
      if (framed) return;
      framed = true;
      requestAnimationFrame(() => { framed = false; const navs = [...pending]; pending.clear(); navs.forEach(update); });
    };
    document.addEventListener('scroll', e => { if (e.target.matches && e.target.matches(NAV)) later(e.target); }, true);
    document.addEventListener('wheel', e => {
      const nav = e.target.closest && e.target.closest(NAV);
      if (!nav || e.ctrlKey || Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return;
      const max = nav.scrollWidth - nav.clientWidth;
      if (max <= 1) return;
      e.preventDefault();
      nav.scrollLeft = Math.max(0, Math.min(max, nav.scrollLeft + e.deltaY));
    }, { passive: false });
    window.addEventListener('resize', updateAll);
    // Bars are built, re-filled and shown/hidden as views change.
    // (only for a change that's a bar's own, or brings one in, or shows or
    // hides one: any class changing anywhere — a row sliding, a name gliding
    // — measured every bar again, laying the page out on nearly every frame)
    const touchesBar = (node) => node && node.nodeType === 1 && (node.closest(NAV) || node.querySelector(NAV));
    new MutationObserver((records) => {
      for (const r of records) {
        if (r.type === 'childList' ? [...r.addedNodes].some(touchesBar) : touchesBar(r.target)) { updateAll(); return; }
      }
    }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(updateAll);
    updateAll();
  }

  function init() {
    // Each part on its own: one failing can't take the rest (or the app)
    // down with it.
    safe(clearOldTally, 'cleanup');
    safe(setupNavOverflow, 'tab bars');
    safe(setupSavedImports, 'saved imports');
    safe(setupDrive, 'google drive');
    safe(buildToolbar, 'toolbar');
    safe(buildViewSwitcher, 'views');
    safe(setupMobileLists, 'phone lists');
    safe(buildResultsSwitcher, 'results tabs');
    safe(buildExportButtons, 'export');
    safe(buildUndoButton, 'undo');
    safe(arrangeList3Buttons, 'buttons');
    safe(setupInstall, 'install');
    safe(refreshToolbar, 'toolbar');
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  // For the rest of the app (and tests).
  window.igFeatures = { dropUndo, hideToast: () => { if (toastEl) { clearTimeout(toastTimer); toastAction = null; hideToast(); } }, resetUndo: () => { undoStack.length = 0; safe(refreshUndo, 'undo'); }, resetDrive: () => { driveToken = null; tokenGen++; tokenWaiters.splice(0).forEach(w => w.reject(Object.assign(new Error('stopped'), { cancelled: true }))); if (driveSync) { driveSync.cancelled = true; driveSync = null; } }, driveBusy: () => !!driveSync,
    refreshView: () => safe(refreshView, 'view'),
    refreshToolbar: () => safe(refreshToolbar, 'toolbar'),
    // (imports' files still going up — logging out waits for them, so their
    // "files saved" reaches the cloud; at most 15s)
    savesPending: () => savesRunning.size > 0,
    savesSettled: () => Promise.race([Promise.allSettled([...savesRunning]), new Promise(r => setTimeout(r, 15000))]),
    moveLocalFilesToCloud: () => moveLocalFilesToCloud().catch(err => console.error('[features] moving import files failed:', err)),
    // The saved settings, read again once they've come (from the cloud, at
    // log in) or gone (log out): read only as the page opened, before the
    // cloud's, list 3's sort and the stats / results tabs were never restored
    applyPrefs: () => safe(() => {
      const sort = storageGet('list3_sort') || 'default';
      if (sort !== sortMode) {
        sortMode = sort;
        const btn = document.querySelector('.toolbar-pill[data-act="sort"]');
        const bar = btn && btn.closest('.settling');
        if (btn && !bar && cloudReady && !pageLoading) {
          // Changed on another device while the app is up: the rows slide
          // to the new order and the label slides, as for a tap here (the
          // list was redrawn whole, the label swapped in one frame).
          calculateUnfollowers({ animate: true });
          requestAnimationFrame(() => slideSortLabel(btn));
        } else {
          calculateUnfollowers();
          // (your saved sort, come with the app opening: shown as it is — it
          // slid from "sort" to it every time the app opened)
          const text = btn && btn.querySelector('.sort-current');
          if (text) { text.textContent = SORT_LABELS[sortMode]; btn.querySelector('.sort-window').style.width = ''; }
          if (btn) btn.classList.toggle('on', sortMode !== 'default');
        }
      }
      // (no saved view — logged out, say: back to the results, not the last person's tab)
      if (!storageGet('list3_view') && currentView !== 'results') safe(() => showView('results'), 'view');
      subTab.stats = savedSub('stats_sub', 'stats');
      const results = savedSub('results_sub', 'results');
      if (results !== subTab.results) jumpResultsSub(results);
    }, 'settings'),
    renumberKept: (key, moves) => (renumbering = renumbering.then(() => renumberKept(key, moves)).catch(e => console.error('[features] moving kept import files failed:', e))),
    markSelected: (list) => { if (selectMode && !selectOnPending()) list.querySelectorAll('.user-row').forEach(r => r.classList.toggle('multi-selected', selected.has(r.dataset.username))); }, showView, showMobileList, showToast, setSelectMode, refreshToolbar, centerEmpties: () => safe(centerEmpties, 'empty texts') };
})();
