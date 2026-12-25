'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const SVG = 'http://www.w3.org/2000/svg';

  /* ---------- small DOM helpers (text always goes in as textContent) ---------- */
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = text;
    return n;
  }
  function button(cls, text, onClick) {
    const b = el('button', cls, text);
    b.type = 'button';
    if (onClick) b.addEventListener('click', () => { if (b.getAttribute('aria-disabled') !== 'true') onClick(b); });
    return b;
  }
  const setOff = (b, off) => b.setAttribute('aria-disabled', off ? 'true' : 'false');
  const signed = n => (n > 0 ? '+' + n : n < 0 ? '\u2212' + -n : '0');
  const cash = c => '$' + (Math.abs(c) / 100).toFixed(2);
  const signedCash = c => (c > 0 ? '+' : c < 0 ? '\u2212' : '') + cash(c);
  const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');

  const store = {
    get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
    set(k, v) { try { v === null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } },
  };

  /* ---------- cards ---------- */
  const PATHS = {
    S: 'M12 2C9 7 3 10 3 15a4.6 4.6 0 0 0 7.8 3.2C10.7 20 10 21.3 8.5 22h7c-1.5-.7-2.2-2-2.3-3.8A4.6 4.6 0 0 0 21 15C21 10 15 7 12 2z',
    H: 'M12 21.5C5 16 2.5 12.5 2.5 8.5A5 5 0 0 1 12 6.2a5 5 0 0 1 9.5 2.3c0 4-2.5 7.5-9.5 13z',
    D: 'M12 1.5 20 12l-8 10.5L4 12z',
    C: 'M12 2a4.7 4.7 0 0 0-4.2 6.8 4.7 4.7 0 1 0 3 8.2c-.1 2.3-.8 4-2.3 5h7c-1.5-1-2.2-2.7-2.3-5a4.7 4.7 0 1 0 3-8.2A4.7 4.7 0 0 0 12 2z',
    star: 'M12 1.5l3 7.1 7.7.6-5.9 5 1.9 7.5L12 17.6l-6.7 4.1 1.9-7.5-5.9-5 7.7-.6z',
  };
  const SUIT = { S: 'spades', H: 'hearts', D: 'diamonds', C: 'clubs' };
  const NAMES = { J: 'jack', Q: 'queen', K: 'king', A: 'ace' };
  const ORDER = ['3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A', '2', 'BJ', 'RJ'];
  const isJoker = c => c === 'BJ' || c === 'RJ';
  const rankOf = c => (isJoker(c) ? c : c.slice(0, -1));
  const suitOf = c => (isJoker(c) ? '' : c.slice(-1));
  const cardName = c => (c === 'BJ' ? 'small joker' : c === 'RJ' ? 'big joker' : (NAMES[rankOf(c)] || rankOf(c)) + ' of ' + SUIT[suitOf(c)]);

  function glyph(name) {
    const s = document.createElementNS(SVG, 'svg');
    s.setAttribute('viewBox', '0 0 24 24');
    s.setAttribute('aria-hidden', 'true');
    const p = document.createElementNS(SVG, 'path');
    p.setAttribute('d', PATHS[name]);
    s.append(p);
    return s;
  }
  function face(card) {
    const f = el('span', 'face');
    const corner = el('span', 'corner'), pip = el('span', 'pip');
    if (isJoker(card)) {
      f.classList.add(card === 'RJ' ? 'joker-big' : 'joker-small');
      corner.append(glyph('star'), el('span', 'jk', card === 'RJ' ? 'Big joker' : 'Small joker'));
      pip.append(glyph('star'));
    } else {
      const r = rankOf(card), s = suitOf(card);
      if (s === 'H' || s === 'D') f.classList.add('red');
      corner.append(el('span', r === '10' ? 'rk ten' : 'rk', r), glyph(s));
      pip.append(glyph(s));
    }
    f.append(corner, pip);
    return f;
  }

  /* Order a finished play so it reads naturally: groups first, sequences low to high. */
  function displayOrder(cards, kind) {
    if (kind === 'straight') {
      const ranks = cards.map(rankOf);
      const aceHigh = ranks.includes('K') && ranks.includes('A') && !ranks.includes('2');
      const v = c => { const r = rankOf(c); return r === 'A' ? (aceHigh ? 14 : 1) : r === '2' ? 2 : ORDER.indexOf(r) + 3; };
      return [...cards].sort((a, b) => v(a) - v(b));
    }
    const count = {};
    cards.forEach(c => { count[rankOf(c)] = (count[rankOf(c)] || 0) + 1; });
    let trios = null;
    if (/^airplane/.test(kind || '')) {
      // The body is the run of consecutive threes; anything else is a kicker.
      const n = cards.length / ({ airplane: 3, airplane_singles: 4, airplane_pairs: 5 }[kind] || 3);
      const has = ORDER.slice(0, 12).map(r => (count[r] || 0) >= 3);
      for (let i = 12 - n; i >= 0; i--) if (has.slice(i, i + n).every(Boolean)) { trios = new Set(ORDER.slice(i, i + n)); break; }
    }
    const weight = c => (trios ? (trios.has(rankOf(c)) ? 1 : 0) : count[rankOf(c)]);
    const dir = trios || kind === 'pair_chain' ? 1 : -1;
    return [...cards].sort((a, b) => weight(b) - weight(a) || dir * (ORDER.indexOf(rankOf(a)) - ORDER.indexOf(rankOf(b))));
  }

  const KIND = {
    single: 'Single', pair: 'Pair', pair_chain: 'Chained pairs', straight: 'Straight',
    trio_single: 'Three with one', trio_pair: 'Three with a pair', airplane: 'Airplane',
    airplane_singles: 'Airplane with singles', airplane_pairs: 'Airplane with pairs', bomb: 'Bomb', rocket: 'Nuke',
  };

  function metrics() {
    const W = innerWidth, H = innerHeight;
    if (H < 480) return { w: 54, h: 78, raise: 12, mw: 32, mh: 45, rowH: 30 };
    if (W < 560 && H >= 640) return { w: 58, h: 84, raise: 14, mw: 42, mh: 58, rowH: 39 };
    if (W < 560) return { w: 58, h: 84, raise: 14, mw: 32, mh: 45, rowH: 30 }; // browser toolbars showing
    if (W >= 900 && H >= 700) return { w: 84, h: 118, raise: 20, mw: 54, mh: 75, rowH: 50 };
    return { w: 68, h: 96, raise: 16, mw: 42, mh: 58, rowH: 39 };
  }

  /* A read-only fan of cards that wraps to as many rows as it needs. */
  function fan(cards, width, m, label) {
    const box = el('div', 'cards');
    box.setAttribute('role', 'img');
    box.setAttribute('aria-label', (label ? label + ': ' : '') + cards.map(cardName).join(', '));
    const minStep = Math.ceil(m.mw * 0.47);
    const per = Math.max(1, Math.floor((width - m.mw) / minStep) + 1);
    const rows = Math.ceil(cards.length / per) || 1;
    const perRow = Math.ceil(cards.length / rows);
    const step = perRow > 1 ? Math.min(m.mw * 0.62, (width - m.mw) / (perRow - 1)) : 0;
    box.style.setProperty('--w', m.mw + 'px');
    box.style.setProperty('--h', m.mh + 'px');
    box.style.width = (m.mw + step * (perRow - 1)) + 'px';
    box.style.height = (m.mh + m.rowH * (rows - 1)) + 'px';
    cards.forEach((c, i) => {
      const f = face(c);
      f.style.left = (i % perRow) * step + 'px';
      f.style.top = Math.floor(i / perRow) * m.rowH + 'px';
      box.append(f);
    });
    return box;
  }

  /* ---------- sounds: made on the spot, so there are no files to load ---------- */
  let audio = null, noise = null, soundOn = store.get('ddz.sound') !== false;
  function unlock() { // browsers only allow sound after a tap
    if (!soundOn) return;
    try {
      if (!audio) {
        audio = new (window.AudioContext || window.webkitAudioContext)();
        noise = audio.createBuffer(1, audio.sampleRate * 0.2, audio.sampleRate);
        const d = noise.getChannelData(0);
        for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      }
      if (audio.state !== 'running') audio.resume().catch(() => {});
    } catch { audio = null; }
  }
  for (const t of ['click', 'touchend', 'keydown']) document.addEventListener(t, unlock, { capture: true, passive: true });
  function hiss(at, freq, q, length, level) {
    const s = audio.createBufferSource(), f = audio.createBiquadFilter(), g = audio.createGain();
    s.buffer = noise; f.type = 'bandpass'; f.frequency.value = freq * (0.9 + Math.random() * 0.2); f.Q.value = q;
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(level, at + length * 0.15);
    g.gain.exponentialRampToValueAtTime(0.0001, at + length);
    s.connect(f).connect(g).connect(audio.destination);
    s.start(at, Math.random() * 0.05, length);
  }
  function thud(at, freq, length, level) {
    const o = audio.createOscillator(), g = audio.createGain();
    o.frequency.setValueAtTime(freq, at);
    o.frequency.exponentialRampToValueAtTime(freq / 2, at + length);
    g.gain.setValueAtTime(level, at);
    g.gain.exponentialRampToValueAtTime(0.0001, at + length);
    o.connect(g).connect(audio.destination);
    o.start(at); o.stop(at + length);
  }
  function sound(what, n) {
    if (!soundOn || !audio || audio.state !== 'running') return;
    const t = audio.currentTime + 0.01;
    if (what === 'deal') for (let i = 0; i < n; i++) hiss(t + i * 0.07, 3200, 0.8, 0.06, 0.22);
    if (what === 'play') for (let i = 0; i < Math.min(n, 6); i++) { hiss(t + i * 0.05, 1900, 0.7, 0.07, 0.5); thud(t + i * 0.05, 170, 0.07, 0.3); }
    if (what === 'bomb') { hiss(t, 500, 0.5, 0.19, 0.8); thud(t, 110, 0.45, 0.7); }
  }
  function paintSound() { $('soundBtn').textContent = soundOn ? 'Turn sound off' : 'Turn sound on'; }
  $('soundBtn').addEventListener('click', () => {
    soundOn = !soundOn;
    store.set('ddz.sound', soundOn);
    paintSound(); unlock(); sound('play', 1);
  });
  paintSound();

  /* ---------- app state ---------- */
  let session = store.get('ddz.session');   // {room, token, seat}
  let state = null;                          // last server state
  let game = null;                           // state.game
  let deadline = null;
  const selected = new Set();
  const fresh = new Set();                   // bottom cards just picked up
  let hints = null, hintAt = -1, hintWanted = false, turnKey = '';
  let resultShown = null, resultTimer = 0;
  let unread = 0, chatLines = [];
  const bubbles = {};

  const me = () => (session ? session.seat : 0);
  const playerAt = s => (state && state.players && state.players[s]) || null;
  const nameOf = s => (s === me() ? 'You' : (playerAt(s) || {}).name || 'Open seat');
  const isHost = () => !!state && state.host === me();

  /* ---------- connection ---------- */
  let ws = null, wsReady = false, wanted = null, tries = 0, retryTimer = 0, lastHeard = 0, probe = 0;
  let firstTry = 0, offlineTimer = 0;

  function dropSocket() {
    if (!ws) return;
    const old = ws;
    ws = null; wsReady = false;
    old.onopen = old.onmessage = old.onclose = old.onerror = null;
    try { old.close(); } catch { /* already gone */ }
  }
  /* wanted = the first message to send: create, join or rejoin. */
  function connect(first) {
    if (first) { wanted = first; tries = 0; firstTry = Date.now(); }
    if (!wanted) return;
    clearTimeout(retryTimer);
    dropSocket();
    let sock;
    try { sock = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws'); }
    catch { return lost(false); }
    ws = sock;
    let opened = false;
    const slow = setTimeout(() => { if (ws === sock && !opened) { dropSocket(); lost(false); } }, 15000);
    sock.onopen = () => {
      clearTimeout(slow);
      opened = true; wsReady = true; lastHeard = Date.now();
      sock.send(JSON.stringify(wanted));
    };
    sock.onmessage = e => {
      lastHeard = Date.now();
      let m;
      try { m = JSON.parse(e.data); } catch { return; }
      receive(m);
    };
    sock.onclose = e => {
      clearTimeout(slow);
      if (ws !== sock) return;
      ws = null; wsReady = false;
      if (e.code === 4001) { // the seat was opened in another tab: do not fight over it
        wanted = null; hideOffline(); openDialog('elsewhere');
      } else lost(opened);
    };
  }
  function lost(opened) {
    if (!wanted) return;
    if (wanted.t !== 'rejoin') {
      // Creating or joining: retry only if the request never went out, so nothing happens twice.
      if (opened || Date.now() - firstTry > 90000) {
        wanted = null;
        homeBusy(false, 'Could not reach the game server. Check your connection and try again.');
        return;
      }
      homeBusy(true, 'Waking up the game server. This can take up to a minute.');
    } else showOffline();
    const wait = Math.min(8000, 500 * 2 ** tries++) * (0.8 + Math.random() * 0.4);
    retryTimer = setTimeout(() => connect(), wait);
  }
  function showOffline() {
    if (!offlineTimer) offlineTimer = setTimeout(() => { $('offline').hidden = false; }, 700);
  }
  function hideOffline() { clearTimeout(offlineTimer); offlineTimer = 0; $('offline').hidden = true; }

  function send(msg) {
    if (ws && wsReady && ws.readyState === 1) { ws.send(JSON.stringify(msg)); return true; }
    toast('Not connected right now. Reconnecting.');
    return false;
  }
  setInterval(() => {
    if (ws && wsReady && ws.readyState === 1) {
      if (Date.now() - lastHeard > 60000) { dropSocket(); lost(true); return; }
      ws.send('{"t":"ping"}');
    }
  }, 25000);

  /* iOS freezes sockets in the background: on return, check the line is alive or replace it. */
  function wake() {
    if (document.visibilityState !== 'visible' || !wanted) return;
    if (!ws || ws.readyState > 1) { tries = 0; connect(); return; }
    if (ws.readyState !== 1) return; // still connecting
    const asked = Date.now();
    ws.send('{"t":"ping"}');
    clearTimeout(probe);
    probe = setTimeout(() => { if (lastHeard < asked && wanted) { tries = 0; showOffline(); connect(); } }, 3000);
  }
  document.addEventListener('visibilitychange', wake);
  addEventListener('pageshow', wake);
  addEventListener('online', wake);

  function receive(m) {
    switch (m.t) {
      case 'joined':
        session = { room: m.room, token: m.token, seat: m.seat };
        store.set('ddz.session', session);
        wanted = { t: 'rejoin', room: m.room, token: m.token };
        tries = 0;
        hideOffline();
        homeBusy(false, '');
        history.replaceState(null, '', '/?room=' + encodeURIComponent(m.room));
        break;
      case 'state': onState(m); break;
      case 'hints': onHints(m.plays || []); break;
      case 'chat': onChat(m); break;
      case 'error': onError(m); break;
    }
  }

  function onError(m) {
    const code = m.code, rejoining = wanted && wanted.t === 'rejoin';
    if (rejoining && (code === 'bad_token' || code === 'no_room')) {
      const room = session && session.room;
      reset();
      goHome(code === 'bad_token' && room ? room : '', code === 'bad_token'
        ? 'Your seat is no longer saved. Join again with the room code.'
        : 'That game has closed. Create a new one or join another.');
      return;
    }
    if (!state && wanted && !rejoining) {
      wanted = null;
      dropSocket();
      homeBusy(false, m.message || 'That did not work. Try again.');
      return;
    }
    hintWanted = false;
    toast(m.message || 'That did not work.');
    render(); // re-enable anything we switched off while waiting
  }

  function reset() {
    wanted = null;
    clearTimeout(retryTimer); clearTimeout(resultTimer); clearTimeout(probe);
    dropSocket(); hideOffline();
    session = null; state = null; game = null; deadline = null; hints = null; hintWanted = false; resultShown = null; turnKey = '';
    selected.clear(); fresh.clear(); chatLines = []; unread = 0; bannerQueue.length = 0;
    for (const k in bubbles) { clearTimeout(bubbles[k].timer); delete bubbles[k]; }
    renderLog(); paintUnread();
    store.set('ddz.session', null);
    document.querySelectorAll('dialog[open]').forEach(d => d.close());
    $('result').hidden = true;
    handEls.forEach(b => b.remove()); handEls.clear();
  }

  /* ---------- screens ---------- */
  function show(id) {
    for (const s of ['home', 'lobby', 'table']) $(s).hidden = s !== id;
    document.body.dataset.screen = id;
  }
  const cleanCode = s => s.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 5);

  function goHome(code, message) {
    history.replaceState(null, '', code ? '/?room=' + code : '/');
    show('home');
    $('codeIn').value = code || '';
    $('nameIn').value = store.get('ddz.name') || $('nameIn').value || '';
    $('home').classList.toggle('invited', !!code);
    const join = $('codeIn').closest('.join-row').parentNode, or = $('orText'), create = $('createBox');
    join.parentNode.append(...(code ? [join, or, create] : [create, or, join])); // main choice first
    $('resumeBtn').hidden = true;
    homeBusy(false, message || '');
    scrollTo(0, 0);
  }
  function homeBusy(on, text) {
    $('createBtn').disabled = $('joinBtn').disabled = $('resumeBtn').disabled = on;
    if (text !== undefined) $('homeStatus').textContent = text;
  }
  function takeName() {
    const n = $('nameIn').value.trim().slice(0, 16);
    if (!n) { $('homeStatus').textContent = 'Enter your name first.'; $('nameIn').focus(); return null; }
    store.set('ddz.name', n);
    return n;
  }
  const MONEY = [0, 5, 10, 20, 50, 100];
  const rate = v => (!v ? 'Off' : v < 100 ? v + '¢' : '$' + v / 100);
  let homeCents = MONEY.includes(store.get('ddz.cents')) ? store.get('ddz.cents') : 0;
  function paintMoney() {
    $('moneyNote').textContent = homeCents ? '1 point = ' + rate(homeCents) + '. Pretend money, just for keeping count.' : 'Turn points into pretend money by choosing what 1 point is worth.';
    [...$('moneySeg').children].forEach((b, i) => b.setAttribute('aria-pressed', MONEY[i] === homeCents ? 'true' : 'false'));
  }
  $('moneySeg').append(...MONEY.map(v => button('seg-b', rate(v), () => { homeCents = v; store.set('ddz.cents', v); paintMoney(); })));
  paintMoney();
  $('createBtn').addEventListener('click', () => {
    const name = takeName();
    if (name) { homeBusy(true, 'Creating your game…'); connect({ t: 'create', name, options: { point_cents: homeCents } }); }
  });
  $('homeForm').addEventListener('submit', e => {
    e.preventDefault();
    if ($('joinBtn').disabled) return;
    if (document.activeElement === $('nameIn') && !$('codeIn').value) { $('nameIn').blur(); return; }
    const name = takeName();
    if (!name) return;
    const room = cleanCode($('codeIn').value);
    if (room.length !== 5) { $('homeStatus').textContent = 'Room codes have 5 letters.'; $('codeIn').focus(); return; }
    homeBusy(true, 'Joining ' + room + '…');
    connect({ t: 'join', room, name });
  });
  $('codeIn').addEventListener('input', e => { const v = cleanCode(e.target.value); if (v !== e.target.value) e.target.value = v; });

  /* ---------- lobby ---------- */
  function renderLobby() {
    $('lobbyCode').textContent = state.room;
    const list = $('seats');
    list.replaceChildren();
    for (let s = 0; s < 3; s++) {
      const p = playerAt(s), li = el('li', p ? 'seat' : 'seat empty');
      if (p) {
        const who = el('div', 'who');
        who.append(el('span', 'nm', p.name));
        const tags = [];
        if (s === me()) tags.push('You');
        if (s === state.host) tags.push('Host');
        if (p.bot) tags.push('Bot');
        if (!p.bot && !p.connected) tags.push('Offline');
        who.append(el('span', 'tags', tags.join(' · ')));
        li.append(who);
        if (p.bot && isHost()) {
          const b = button('btn line', 'Remove', () => send({ t: 'remove_bot', seat: s }));
          b.setAttribute('aria-label', 'Remove ' + p.name);
          li.append(b);
        }
      } else {
        li.append(el('div', 'who note', 'Open seat'));
        if (isHost()) li.append(button('btn line', 'Add bot', () => send({ t: 'add_bot' })));
      }
      list.append(li);
    }
    const missing = emptySeats();
    $('startBtn').hidden = !isHost();
    setOff($('startBtn'), missing > 0);
    $('startNote').textContent = missing > 0
      ? 'Waiting for ' + plural(missing, 'more player') + '.' + (isHost() ? ' Share the code or add bots.' : '')
      : isHost() ? '' : 'Waiting for ' + nameOf(state.host) + ' to start.';
  }
  const emptySeats = () => [0, 1, 2].filter(s => !playerAt(s)).length;
  $('startBtn').addEventListener('click', () => { if ($('startBtn').getAttribute('aria-disabled') !== 'true') send({ t: 'start' }); });

  const OPTS = [
    ['airplanes', 'Airplanes', 'Three or more triples in a row, like 333 444 555, with or without kickers.'],
    ['ace_high_straight', 'Ace-high straights', 'Also allow 10-J-Q-K-A. Ace is always allowed low, as in A-2-3-4-5.'],
    ['spring', 'Spring bonus', 'Double the stake when the losing side hardly got to play.'],
  ];
  let optKey = '';
  function renderOptions() {
    const o = state.options || {}, host = isHost();
    $('optNote').textContent = host ? 'Only you can change these.' : 'Only the host can change these.';
    const key = JSON.stringify([o, host]);
    if (key === optKey) return;
    optKey = key;
    document.querySelectorAll('[data-options]').forEach((box, boxNo) => {
      const focused = box.contains(document.activeElement) ? document.activeElement.dataset.key : null;
      box.replaceChildren();
      const change = (k, v) => send({ t: 'options', options: { ...state.options, [k]: v } });
      for (const [k, title, text] of OPTS) {
        const row = el('div', 'opt'), info = el('div');
        const t = el('div', 'opt-t', title), d = el('div', 'note', text);
        t.id = 'o' + boxNo + k; d.id = t.id + 'd';
        info.append(t, d);
        const b = button('switch', '', () => change(k, !state.options[k]));
        b.dataset.key = k;
        b.setAttribute('role', 'switch');
        b.setAttribute('aria-checked', o[k] ? 'true' : 'false');
        b.setAttribute('aria-labelledby', t.id);
        b.setAttribute('aria-describedby', d.id);
        b.append(el('span', 'sw-t', o[k] ? 'On' : 'Off'));
        setOff(b, !host);
        row.append(info, b);
        box.append(row);
      }
      const choice = (k, title, text, values, label) => {
        const row = el('div', 'opt col'), info = el('div');
        info.append(el('div', 'opt-t', title), el('div', 'note', text));
        const seg = el('div', 'seg');
        seg.setAttribute('role', 'group');
        seg.setAttribute('aria-label', title);
        for (const v of values) {
          const b = button('seg-b', label(v), () => change(k, v));
          b.dataset.key = k + v;
          b.setAttribute('aria-pressed', o[k] === v ? 'true' : 'false');
          setOff(b, !host);
          seg.append(b);
        }
        row.append(info, seg);
        box.append(row);
      };
      choice('point_cents', 'Play money', 'What 1 point is worth in pretend money. Rounds already played keep their value.', MONEY, rate);
      choice('turn_seconds', 'Turn timer', 'When time runs out, the game passes or plays for you.', [0, 30, 60, 90], v => (v ? v + ' s' : 'Off'));
      if (focused) { const f = box.querySelector('[data-key="' + focused + '"]'); if (f) f.focus(); }
    });
  }

  async function share() {
    if (!state) return;
    const url = location.origin + '/?room=' + state.room;
    if (navigator.share) {
      try { await navigator.share({ title: 'Dou dizhu', text: 'Join my Dou dizhu game. Room code ' + state.room, url }); return; }
      catch (err) { if (err && err.name === 'AbortError') return; }
    }
    let ok = false;
    try { await navigator.clipboard.writeText(url); ok = true; }
    catch {
      const t = el('textarea', 'sr'); // plain http has no clipboard API
      t.value = url; t.readOnly = true;
      (document.querySelector('dialog[open]') || document.body).append(t);
      t.select();
      try { ok = document.execCommand('copy'); } catch { /* fall through */ }
      t.remove();
    }
    toast(ok ? 'Invite link copied.' : 'Share this link: ' + url, ok);
  }

  /* ---------- state in ---------- */
  function onState(m) {
    const firstGame = !game && m.game;
    state = m;
    game = m.game || null;
    if (game && typeof game.you === 'number' && session) session.seat = game.you;
    deadline = typeof m.deadline_ms === 'number' ? Date.now() + m.deadline_ms : null;
    if (firstGame) document.querySelectorAll('dialog[open]').forEach(d => d.close());
    if (game) {
      const held = new Set(game.hand || []);
      for (const c of [...selected]) if (!held.has(c)) selected.delete(c);
      const key = [game.round, game.phase, game.turn, JSON.stringify(game.table), (game.hand || []).length].join('|');
      if (key !== turnKey) { turnKey = key; hints = null; hintAt = -1; hintWanted = false; }
    }
    (m.events || []).forEach(announce);
    render();
  }

  function render() {
    if (!state) return;
    renderOptions();
    $('menuCode').textContent = state.room;
    if (!game || game.phase === 'idle') { resultShown = null; $('result').hidden = true; show('lobby'); renderLobby(); return; }
    show('table');
    renderBar(); renderOpponents(); renderMe(); renderActions(); renderHand(); renderZones(); renderPile(); renderResult(); tick();
  }

  function announce(e) {
    const who = typeof e.seat === 'number' ? nameOf(e.seat) : '', mine = e.seat === me();
    const cards = e.cards || [];
    switch (e.type) {
      case 'deal': sound('deal', 17); selected.clear(); fresh.clear(); say('Cards dealt. ' + (mine ? 'You bid first.' : who + ' bids first.')); break;
      case 'bid': banner(e.value ? who + (mine ? ' bid ' : ' bids ') + e.value : who + (mine ? ' passed' : ' passes'), '', 900); break;
      case 'landlord':
        sound('deal', 3);
        if (e.random) banner('Nobody bid. ' + (mine ? 'You were' : who + ' was') + ' drawn as landlord', 'gold', 2800);
        else banner(mine ? 'You are the landlord' : who + ' is the landlord', 'gold');
        if (mine && game && game.bottom) {
          fresh.clear(); game.bottom.forEach(c => fresh.add(c));
          setTimeout(() => { fresh.clear(); handEls.forEach(b => b.classList.remove('fresh')); }, 5000);
        }
        break;
      case 'play':
        sound('play', cards.length);
        if (e.kind === 'bomb' || e.kind === 'rocket') sound('bomb');
        if (e.kind === 'bomb') banner('Bomb! Stake ×2', 'hot');
        if (e.kind === 'rocket') banner('Nuke! Stake ×2', 'hot');
        say(who + ' played ' + (KIND[e.kind] || '').toLowerCase() + ': ' + cards.map(cardName).join(', '));
        break;
      case 'pass': say(who + ' passed'); break;
      case 'trick_won': say(mine ? 'Everyone passed. You lead.' : who + ' leads.'); break;
    }
  }

  /* ---------- table ---------- */
  function renderBar() {
    const b = $('bottom');
    b.replaceChildren();
    if (game.bottom) {
      game.bottom.forEach(c => b.append(face(c)));
      b.setAttribute('aria-label', 'Bottom cards: ' + game.bottom.map(cardName).join(', '));
    } else {
      for (let i = 0; i < 3; i++) b.append(el('span', 'face back'));
      b.setAttribute('aria-label', 'Three bottom cards, face down');
    }
    const s = $('stake');
    if (game.phase === 'bidding') {
      s.replaceChildren(el('strong', '', game.highest_bid ? 'Bid ' + game.highest_bid : 'No bids yet'), el('span', '', 'Round ' + game.round));
    } else {
      s.replaceChildren(el('strong', '', 'Stake ' + game.stake), el('span', '', 'Multiplier ×' + game.multiplier));
    }
  }

  const moneyOn = () => !!(state.options && state.options.point_cents && game.money);
  const roleOf = s => (typeof game.landlord !== 'number' ? '' : game.landlord === s ? 'Landlord' : 'Farmer');
  function roleTag(s) {
    const r = roleOf(s);
    return r ? el('span', 'role ' + r.toLowerCase(), r) : null;
  }
  function clock(s) {
    const c = el('span', 'clock');
    c.dataset.seat = s;
    c.setAttribute('aria-hidden', 'true');
    return c;
  }
  const bubble = s => el('div', 'bubble', bubbles[s].text);
  function renderOpponents() {
    for (const [id, off] of [['oppR', 1], ['oppL', 2]]) {
      const s = (me() + off) % 3, p = playerAt(s) || { name: 'Open seat', connected: true }, box = $(id);
      const turn = game.turn === s && game.phase !== 'round_over', n = game.counts[s];
      box.className = 'opp ' + (off === 1 ? 'right' : 'left') + (turn ? ' turn' : '');
      box.setAttribute('aria-label', p.name);
      const stack = el('div', 'stack-n' + (n <= 2 && game.phase === 'playing' ? ' low' : ''));
      stack.append(el('b', '', n));
      stack.setAttribute('role', 'img');
      stack.setAttribute('aria-label', plural(n, 'card') + ' left');
      const info = el('div', 'opp-i'), meta = el('div', 'meta'), r = roleTag(s);
      if (r) meta.append(r);
      meta.append(el('span', 'score', signed(game.scores[s])));
      const line = el('div', 'st', !p.bot && p.connected === false ? 'Offline' : turn ? (game.phase === 'bidding' ? 'Bidding' : 'Their turn') : '');
      line.append(clock(s));
      info.append(el('div', 'nm', p.name), meta);
      if (moneyOn()) info.append(el('div', 'opp-cash', signedCash(game.money[s])));
      info.append(line);
      box.replaceChildren(stack, info);
      if (bubbles[s]) box.append(bubble(s));
    }
  }

  function renderZones() {
    const m = metrics();
    for (const [id, off] of [['zoneM', 0], ['zoneR', 1], ['zoneL', 2]]) {
      const s = (me() + off) % 3, z = $(id);
      const onTable = game.table && game.table.seat === s;
      const a = onTable ? { type: 'play', cards: game.table.cards, kind: game.table.kind } : game.last_actions && game.last_actions[s];
      z.replaceChildren();
      z.classList.toggle('live', !!onTable);
      if (!a) continue;
      if (a.type === 'play') {
        const k = KIND[a.kind] || '';
        z.append(fan(displayOrder(a.cards, a.kind), z.clientWidth, m, nameOf(s) + ', ' + k), el('div', 'kind', k));
      } else {
        const bid = a.type === 'bid';
        z.append(el('div', 'said' + (bid && a.value ? ' strong' : ''), bid ? (a.value ? 'Bid ' + a.value : 'Pass') : 'Pass'));
      }
    }
  }

  /* The discard pile: every card played this round, dropped a little untidily.
     Plays still lying in front of a player join it when they are replaced or the trick ends. */
  const rnd = n => { const x = Math.sin(n * 12.9898 + 4.1) * 43758.5453; return x - Math.floor(x); };
  const spread = (n, size) => (rnd(n) + rnd(n + 0.37) - 1) * size; // mostly near the middle
  let pileKey = '', pileSeen = 0;
  function renderPile() {
    const box = $('pile'), shown = new Set();
    (game.last_actions || []).forEach(a => a && a.cards && a.cards.forEach(c => shown.add(c)));
    if (game.table) game.table.cards.forEach(c => shown.add(c));
    const plays = (game.pile || []).map((p, i) => ({ ...p, i })).filter(p => !shown.has(p.cards[0]));
    const W = box.clientWidth, H = box.clientHeight, count = plays.reduce((n, p) => n + p.cards.length, 0);
    const key = [game.round, W, H, plays.map(p => p.i).join()].join('|');
    if (key === pileKey) return;
    pileKey = key;
    const h = Math.max(38, Math.min(76, (H || 120) * 0.4)), w = h * 0.72;
    box.style.setProperty('--w', w + 'px');
    box.style.setProperty('--h', h + 'px');
    box.setAttribute('aria-label', count ? 'Pile of ' + plural(count, 'played card') : 'No cards in the pile yet');
    const reachX = Math.min(w * 1.7, W * 0.2), reachY = Math.max(0, Math.min(h * 0.75, (H - h) / 2 - 8));
    const newest = plays.length ? plays[plays.length - 1].i : -1;
    box.replaceChildren();
    for (const p of plays) {
      const seed = game.round * 97 + p.i * 13, tilt = spread(seed, 24), gx = spread(seed + 1, reachX), gy = spread(seed + 2, reachY);
      const step = Math.min(w * 0.3, w * 1.7 / p.cards.length), turn = tilt * Math.PI / 180;
      displayOrder(p.cards, p.kind).forEach((c, j) => {
        const along = (j - (p.cards.length - 1) / 2) * step, k = seed + 3 + j * 1.7, f = face(c);
        f.style.left = 'calc(50% + ' + (gx + along * Math.cos(turn) + spread(k, 5) - w / 2).toFixed(1) + 'px)';
        f.style.top = 'calc(50% + ' + (gy + along * Math.sin(turn) + spread(k + 0.5, 7) - h / 2).toFixed(1) + 'px)';
        f.style.rotate = (tilt + spread(k + 0.9, 11)).toFixed(1) + 'deg';
        if (p.i > pileSeen && p.i <= newest) f.classList.add('drop');
        box.append(f);
      });
    }
    pileSeen = newest;
  }

  function renderMe() {
    const bar = $('mebar'), p = playerAt(me()) || {};
    const mine = game.turn === me() && game.phase !== 'round_over';
    bar.classList.toggle('turn', mine);
    $('table').classList.toggle('my-turn', mine);
    $('table').classList.toggle('their-turn', !mine && game.phase !== 'round_over');
    const left = el('div', 'me-l'), r = roleTag(me());
    left.append(el('span', 'nm', p.name || 'You'));
    if (r) left.append(r);
    left.append(el('span', 'score', signed(game.scores[me()])));
    if (moneyOn()) left.append(el('span', 'cash', signedCash(game.money[me()])));
    const right = el('div', 'me-r', game.phase === 'round_over' ? 'Round over' : !mine ? nameOf(game.turn) + '\u2019s turn' : 'Your turn');
    right.append(clock(me()));
    bar.replaceChildren(left, right);
    if (bubbles[me()]) bar.append(bubble(me()));
  }

  let actKey = '';
  const act = {}, BIDS = [0, 2, 4, 8, 16, 32, 64, 128];
  function renderActions() {
    const box = $('actions'), mine = game.turn === me(), bidding = game.phase === 'bidding';
    if (game.phase !== actKey) {
      actKey = game.phase;
      box.replaceChildren();
      box.classList.toggle('bidding', bidding);
      if (bidding) {
        act.bids = BIDS.map(v => button('btn ' + (v ? 'main' : 'line'), v ? 'Bid ' + v : 'Pass', () => bid(v)));
        box.append(...act.bids);
      } else if (game.phase === 'playing') {
        act.clear = button('btn line', 'Clear', () => { selected.clear(); hintAt = -1; paintSelection(); });
        act.hint = button('btn line', 'Hint', hint);
        act.pass = button('btn line', 'Pass', () => { if (send({ t: 'pass' })) setOff(act.pass, true); });
        act.play = button('btn main', 'Play', play);
        box.append(act.clear, act.hint, act.pass, act.play);
      }
    }
    if (bidding) act.bids.forEach((b, i) => setOff(b, !mine || (i > 0 && BIDS[i] <= game.highest_bid)));
    else if (game.phase === 'playing') {
      setOff(act.hint, !mine);
      setOff(act.pass, !mine || !game.can_pass);
      paintButtons();
    }
  }
  function paintButtons() {
    if (!game || game.phase !== 'playing' || !act.play) return;
    setOff(act.clear, !selected.size);
    setOff(act.play, game.turn !== me() || !selected.size);
  }
  function bid(v) { if (send({ t: 'bid', value: v })) act.bids.forEach(b => setOff(b, true)); }
  function play() { if (send({ t: 'play', cards: game.hand.filter(c => selected.has(c)) })) setOff(act.play, true); }
  function hint() {
    if (hints) return nextHint();
    if (!hintWanted && send({ t: 'hint' })) hintWanted = true;
  }
  function onHints(plays) {
    if (!hintWanted) return; // the turn moved on while we waited
    hintWanted = false; hints = plays; hintAt = -1;
    nextHint();
  }
  function nextHint() {
    if (!hints.length) { toast('Nothing in your hand beats this.'); return; }
    hintAt = (hintAt + 1) % hints.length;
    selected.clear();
    hints[hintAt].forEach(c => { if (game.hand.includes(c)) selected.add(c); });
    paintSelection();
    say('Hint ' + (hintAt + 1) + ' of ' + hints.length + ': ' + hints[hintAt].map(cardName).join(', '));
  }

  /* ---------- hand ----------
     Each button covers only the visible part of its card, so touch and VoiceOver
     targets never sit under a neighbour. The face overflows the button. */
  const handEls = new Map();
  function renderHand() {
    const box = $('hand'), m = metrics(), hand = game.hand || [];
    for (const [c, b] of handEls) if (!hand.includes(c)) { b.remove(); handEls.delete(c); }
    for (const c of hand) if (!handEls.has(c)) {
      const b = el('button', 'card');
      b.type = 'button';
      b.dataset.card = c;
      b.setAttribute('aria-label', cardName(c));
      b.append(face(c));
      handEls.set(c, b);
    }
    const now = [...box.children].map(b => b.dataset.card).join();
    if (now !== hand.join()) hand.forEach(c => box.append(handEls.get(c)));

    const W = box.clientWidth, n = hand.length, tall = innerWidth < 560 && innerHeight >= 480;
    const rows = tall && n > 10 ? 2 : 1;
    const topRow = rows === 2 ? Math.ceil(n / 2) : n;
    const rowH = Math.round(m.h * 0.62);
    const step = topRow > 1 ? Math.min(m.w * 0.78, (W - m.w) / (topRow - 1)) : m.w;
    const spare = tall ? rowH : 0; // keep the height steady all round
    box.style.setProperty('--w', m.w + 'px');
    box.style.setProperty('--h', m.h + 'px');
    box.style.setProperty('--raise', m.raise + 'px');
    box.style.height = m.h + m.raise + spare + 'px';
    hand.forEach((c, i) => {
      const row = i < topRow ? 0 : 1, inRow = row ? n - topRow : topRow, col = row ? i - topRow : i;
      const b = handEls.get(c), last = col === inRow - 1;
      const x0 = (W - (m.w + step * (inRow - 1))) / 2;
      b.style.left = x0 + col * step + 'px';
      b.style.top = m.raise + (rows === 2 ? row * rowH : spare) + 'px';
      b.style.width = (last ? m.w : step) + 'px';
      b.style.height = (rows === 2 && row === 0 ? rowH : m.h) + 'px';
      b.classList.toggle('fresh', fresh.has(c));
    });
    paintSelection();
  }
  function paintSelection() {
    handEls.forEach((b, c) => {
      b.classList.toggle('sel', selected.has(c));
      b.setAttribute('aria-pressed', selected.has(c) ? 'true' : 'false');
    });
    paintButtons();
  }

  let drag = null, lastPointer = 0;
  const handBox = $('hand');
  const cardAt = (x, y) => { const n = document.elementFromPoint(x, y); const b = n && n.closest('#hand .card'); return b ? b.dataset.card : null; };
  function touch(c) {
    if (!c || drag.seen.has(c)) return;
    drag.seen.add(c);
    drag.on ? selected.add(c) : selected.delete(c);
    hintAt = -1;
  }
  handBox.addEventListener('pointerdown', e => {
    lastPointer = Date.now();
    if ((drag && e.pointerType === 'touch' && !e.isPrimary) || (e.pointerType === 'mouse' && e.button !== 0)) return;
    const b = e.target.closest('.card');
    if (!b) return;
    drag = { id: e.pointerId, on: !selected.has(b.dataset.card), seen: new Set(), x: e.clientX, y: e.clientY };
    try { handBox.setPointerCapture(e.pointerId); } catch { /* synthetic event */ }
    touch(b.dataset.card);
    paintSelection();
  });
  handBox.addEventListener('pointermove', e => {
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y, dist = Math.hypot(dx, dy);
    if (dist < 6) return;
    const steps = Math.ceil(dist / 8); // fast swipes skip pixels, so fill the gaps
    for (let i = 1; i <= steps; i++) touch(cardAt(drag.x + dx * i / steps, drag.y + dy * i / steps));
    drag.x = e.clientX; drag.y = e.clientY;
    paintSelection();
  });
  const endDrag = e => { if (drag && e.pointerId === drag.id) drag = null; lastPointer = Date.now(); };
  handBox.addEventListener('pointerup', endDrag);
  handBox.addEventListener('pointercancel', endDrag);
  handBox.addEventListener('click', e => { // keyboard and assistive tech
    const b = e.target.closest('.card');
    if (!b || e.detail !== 0 || Date.now() - lastPointer < 700) return;
    const c = b.dataset.card;
    selected.has(c) ? selected.delete(c) : selected.add(c);
    hintAt = -1;
    paintSelection();
  });
  handBox.addEventListener('keydown', e => {
    const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!d) return;
    const all = [...handBox.children], next = all[all.indexOf(document.activeElement) + d];
    if (next) { next.focus(); e.preventDefault(); }
  });
  handBox.addEventListener('contextmenu', e => e.preventDefault());

  /* ---------- result ---------- */
  function renderResult() {
    const box = $('result');
    if (game.phase !== 'round_over' || !game.result) {
      clearTimeout(resultTimer); resultShown = null; box.hidden = true;
      return;
    }
    fillResult(box, game.result);
    if (resultShown === game.round) return;
    resultShown = game.round;
    clearTimeout(resultTimer); // let the last play be seen first
    resultTimer = setTimeout(() => { if (!game) return; $('toasts').replaceChildren(); box.hidden = false; box.querySelector('.res-b').scrollTop = 0; $('resTitle').focus({ preventScroll: true }); }, 1400);
  }
  function fillResult(box, r) {
    const hadFocus = box.contains(document.activeElement) ? document.activeElement.dataset.act : null;
    const landlordWon = r.winner_side === 'landlord', iWon = (game.landlord === me()) === landlordWon;
    const inner = el('div', 'res-in'), body = el('div', 'res-b'), old = box.querySelector('.res-b');
    const scroll = old ? old.scrollTop : 0;
    const h = el('h2', '', landlordWon ? 'Landlord wins' : 'Farmers win');
    h.id = 'resTitle'; h.tabIndex = -1; h.dataset.act = 'title';
    const why = [game.bids.some(Boolean) ? 'bid ' + game.highest_bid : 'nobody bid, so ' + game.highest_bid];
    if (r.bombs) why.push(plural(r.bombs, 'bomb') + ' ×' + 2 ** r.bombs);
    if (r.spring) why.push('spring ×2');
    body.append(h, el('p', 'res-sub', (iWon ? 'Your side won. ' : 'Your side lost. ') + nameOf(r.winner_seat) + ' went out first.'),
      el('p', 'note', 'Stake ' + r.stake + ' (' + why.join(', ') + ')'));
    const width = Math.min(560, innerWidth - 32) - 36, m = { mw: 32, mh: 45, rowH: 31 };
    for (const s of [me(), (me() + 1) % 3, (me() + 2) % 3]) {
      const row = el('div', 'res-row'), top = el('div', 'res-top');
      top.append(el('span', 'nm', (playerAt(s) || {}).name || 'Open seat'), roleTag(s) || '',
        el('strong', 'delta ' + (r.deltas[s] > 0 ? 'up' : 'down'), signed(r.deltas[s])), el('span', 'total', 'Total ' + signed(game.scores[s])));
      if (moneyOn()) {
        const line = el('div', 'res-cash');
        if (r.point_cents) line.append(el('strong', '', signedCash(r.deltas[s] * r.point_cents)), ' this round, ');
        line.append('total ' + signedCash(game.money[s]));
        top.append(line);
      }
      const cards = (r.hands && r.hands[s]) || [];
      row.append(top, cards.length ? fan(cards, width, m, 'Cards left') : el('p', 'note', 'No cards left'));
      body.append(row);
    }
    const foot = el('div', 'res-foot'), missing = emptySeats();
    const add = (cls, text, name, fn) => { const b = button(cls, text, fn); b.dataset.act = name; foot.append(b); return b; };
    if (missing) foot.append(el('p', 'res-wait', 'Waiting for ' + plural(missing, 'more player') + '.'));
    if (isHost()) {
      setOff(add('btn main wide', 'Next round', 'next', b => { if (send({ t: 'start' })) setOff(b, true); }), missing > 0);
      if (missing) add('btn line', 'Add bot', 'bot', () => send({ t: 'add_bot' }));
      add('btn line', 'Options', 'opts', () => openDialog('options'));
    } else if (!missing) foot.append(el('p', 'res-wait', 'Waiting for ' + nameOf(state.host) + ' to start the next round.'));
    add('btn line', 'Chat', 'chat', () => openDialog('chat'));
    add('btn line', 'Leave', 'leave', askLeave);
    inner.append(body, foot);
    box.replaceChildren(inner);
    body.scrollTop = scroll;
    if (hadFocus) { const f = box.querySelector('[data-act="' + hadFocus + '"]'); if (f) f.focus({ preventScroll: true }); }
  }

  /* ---------- clock, banners, toasts ---------- */
  let warned = '';
  function tick() {
    if (!game || $('table').hidden) return;
    const left = deadline === null ? null : Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
    document.querySelectorAll('.clock').forEach(c => {
      const on = left !== null && +c.dataset.seat === game.turn && game.phase !== 'round_over';
      const t = on ? left + ' s' : '';
      if (c.textContent !== t) c.textContent = t;
      c.classList.toggle('hurry', on && left <= 10);
    });
    if (left !== null && left <= 10 && left > 0 && game.turn === me() && warned !== turnKey) { warned = turnKey; say('10 seconds left'); }
  }
  setInterval(tick, 250);

  const bannerQueue = [];
  let bannerBusy = false;
  function banner(text, tone, ms) {
    say(text);
    bannerQueue.push([text, tone || '', ms || 1500]);
    if (bannerQueue.length > 3) bannerQueue.shift();
    if (!bannerBusy) nextBanner();
  }
  function nextBanner() {
    const b = $('banner'), item = bannerQueue.shift();
    b.hidden = true;
    bannerBusy = !!item;
    if (!item) return;
    b.textContent = item[0];
    b.className = 'banner ' + item[1];
    void b.offsetWidth; // restart the animation
    b.hidden = false;
    setTimeout(nextBanner, item[2]);
  }
  let sayTimer = 0, sayText = [];
  function say(t) { // batch, so quick events are not swallowed by the screen reader
    sayText.push(t);
    clearTimeout(sayTimer);
    sayTimer = setTimeout(() => { $('live').textContent = sayText.join('. '); sayText = []; }, 120);
  }
  function toast(text, good) {
    const box = $('toasts');
    (document.querySelector('dialog[open]') || document.body).append(box); // stay above open sheets
    const t = el('div', 'toast' + (good ? ' good' : ''), text);
    while (box.children.length > 1) box.firstChild.remove();
    box.append(t);
    setTimeout(() => t.remove(), 3500);
  }

  /* ---------- chat ---------- */
  const QUICK = ['Hurry up!', 'Good game', 'Nice play', 'My turn to win', 'Oops', 'Trust me, partner', 'Watch the landlord', 'One more round?'];
  QUICK.forEach(q => $('quick').append(button('btn chip', q, () => { if (send({ t: 'chat', text: q })) $('chat').close(); })));
  $('chatForm').addEventListener('submit', e => {
    e.preventDefault();
    const text = $('chatIn').value.trim().slice(0, 120);
    if (text && send({ t: 'chat', text })) $('chatIn').value = '';
  });
  function onChat(m) {
    const text = String(m.text || '');
    chatLines.push({ seat: m.seat, name: String(m.name || ''), text });
    if (chatLines.length > 100) chatLines.shift();
    renderLog();
    if (!$('chat').open && m.seat !== me()) { unread++; paintUnread(); say(m.name + ' says ' + text); }
    if (typeof m.seat === 'number') {
      if (bubbles[m.seat]) clearTimeout(bubbles[m.seat].timer);
      bubbles[m.seat] = { text, timer: setTimeout(() => { delete bubbles[m.seat]; repaintBubbles(); }, 5000) };
      repaintBubbles();
    }
  }
  function repaintBubbles() { if (game && !$('table').hidden) { renderOpponents(); renderMe(); tick(); } }
  function renderLog() {
    const log = $('chatLog');
    log.replaceChildren(...(chatLines.length ? chatLines.map(l => {
      const li = el('li', l.seat === me() ? 'mine' : '');
      li.append(el('b', '', l.name), el('span', '', l.text));
      return li;
    }) : [el('li', 'none', 'No messages yet. Tap a phrase or write your own.')]));
    log.scrollTop = log.scrollHeight;
  }
  function paintUnread() {
    document.querySelectorAll('[data-unread]').forEach(b => { b.hidden = !unread; b.textContent = unread > 9 ? '9+' : unread; });
  }

  /* ---------- dialogs ---------- */
  function openDialog(id) {
    const d = $(id);
    if (d.open) return;
    document.querySelectorAll('dialog[open]').forEach(o => o.close());
    if (id === 'rules') renderRules();
    d.showModal();
    if (id === 'chat') { unread = 0; paintUnread(); renderLog(); }
    const body = d.querySelector('.sheet-b');
    if (body) body.scrollTop = 0;
  }
  function askLeave() {
    const playing = game && game.phase !== 'round_over' && game.phase !== 'idle';
    $('leaveText').textContent = playing ? 'A bot will play the rest of your hand.' : 'You will need the room code to come back.';
    openDialog('leave');
  }
  document.addEventListener('click', e => {
    const t = e.target.closest('[data-open],[data-close],[data-leave],[data-share]');
    if (t) {
      if (t.dataset.open) openDialog(t.dataset.open);
      else if ('close' in t.dataset) t.closest('dialog').close();
      else if ('leave' in t.dataset) askLeave();
      else share();
    } else if (e.target.tagName === 'DIALOG' && e.target.id !== 'elsewhere') e.target.close();
  });
  $('leaveYes').addEventListener('click', () => {
    if (ws && wsReady && ws.readyState === 1) ws.send('{"t":"leave"}'); // close() still flushes this
    reset();
    goHome('', '');
  });
  $('elsewhere').addEventListener('cancel', e => e.preventDefault());
  $('useHere').addEventListener('click', () => { $('elsewhere').close(); if (session) connect({ t: 'rejoin', room: session.room, token: session.token }); });

  /* ---------- rules ---------- */
  function renderRules() {
    const o = state && state.options, box = $('rulesBody');
    box.replaceChildren();
    const h = t => box.append(el('h3', '', t)), p = t => box.append(el('p', '', t));
    const ul = items => { const u = el('ul'); items.forEach(i => u.append(el('li', '', i))); box.append(u); };
    const onOff = (k, dflt) => ' ' + (o ? (o[k] ? 'On at this table.' : 'Off at this table.') : dflt);
    const defs = rows => {
      const d = el('dl');
      rows.forEach(([name, text, cards]) => {
        const dd = el('dd', '', text);
        if (cards) dd.append(fan(cards.split(' '), 250, { mw: 32, mh: 45, rowH: 31 }, 'Example'));
        d.append(el('dt', '', name), dd);
      });
      box.append(d);
    };
    h('The aim');
    p('Three players, 54 cards. One is the landlord and plays alone. The other two are farmers and win together. The first player with no cards left wins for their side.');
    h('Bidding');
    ul(['Everyone gets 17 cards. Three bottom cards stay face down.',
      'Take turns to bid 2, 4, 8, 16, 32, 64 or 128. A bid must beat the highest so far, and you can skip steps.',
      'Keep raising for as long as you like. If you pass, you are out of the bidding until the next deal. It ends when everyone else has passed, or at once on a bid of 128.',
      'The highest bidder is the landlord, takes the three bottom cards, which everyone can then see, and leads.',
      'If nobody bids, one of the three players is drawn at random to be the landlord, with a stake of 2.']);
    h('Taking turns');
    ul(['Beat the last play with the same kind of combination, the same number of cards and a higher rank. Otherwise pass.',
      'When two players in a row pass, the last player to play leads anything they like. The leader cannot pass.',
      'Passing does not lock you out. If the play comes back to you, you can still beat it.']);
    h('Card ranking');
    p('Low to high: 3, 4, 5, 6, 7, 8, 9, 10, J, Q, K, A, 2, small joker, big joker. Suits never matter. Straights use their own order, below.');
    h('Combinations');
    defs([
      ['Single', 'Any one card.', '9S'],
      ['Pair', 'Two cards of the same rank. Two jokers are not a pair.', '8H 8C'],
      ['Chained pairs', 'Three or more pairs in a row, from 3 up to ace. No 2s and no jokers.', '4S 4D 5H 5C 6S 6H'],
      ['Straight', 'Five or more cards in a row, any suits, running ace to king. Ace is low, so A-2-3-4-5 is the lowest and 9-10-J-Q-K is the highest five-card straight. 2s are allowed, jokers are not, and it cannot wrap round. Only a higher straight of the same length beats it.', 'AS 2H 3C 4D 5S'],
      ['Three with one', 'Three of a kind plus any one card of another rank. It can be a joker. Three of a kind cannot be played on its own.', '7S 7H 7C 3D'],
      ['Three with a pair', 'Three of a kind plus a pair of another rank.', '7S 7H 7C 3D 3S'],
      ['Bomb', 'Four cards of the same rank and nothing else. There is no four with two.', '6S 6H 6C 6D'],
      ['Nuke', 'Both jokers. Nothing beats it.', 'RJ BJ'],
    ]);
    h('Kickers');
    ul(['Kickers are the extra cards played with a triple. They can never share its rank.',
      'Only the rank of the triple counts when comparing plays.']);
    h('Bombs and the nuke');
    p('On your turn you can play a bomb or the nuke on any combination. A higher bomb beats a lower one, and the nuke beats everything. Each one played doubles the stake.');
    h('Scoring');
    p('The stake is the winning bid, doubled for every bomb or nuke played. The landlord wins or loses twice the stake. Each farmer wins or loses the stake once.');
    p('With play money on, every point is also counted as pretend money for as long as the room is running. ' + (o ? (o.point_cents ? 'At this table 1 point is ' + rate(o.point_cents) + '.' : 'Off at this table.') : 'The host picks the value.'));
    h('Table options');
    defs([
      ['Airplanes', 'Three or more triples in a row, from 3 up to ace. Two in a row is not enough. Play them alone, with one single each, or with one pair each. Kickers cannot share a rank with any of the triples. Single kickers may match each other, but not both jokers together. Pairs must be of different ranks.' + onOff('airplanes', 'Normally on.'), '3S 3H 3C 4S 4H 4D 5S 5H 5C 9C JD KD'],
      ['Ace-high straights', 'Ace can also go above king, so 10-J-Q-K-A is allowed.' + onOff('ace_high_straight', 'Normally off.')],
      ['Spring', 'The stake doubles again if the landlord wins before either farmer plays a card, or the farmers win after the landlord played only once.' + onOff('spring', 'Normally on.')],
      ['Turn timer', 'If time runs out, you pass. If you have to lead, the game plays for you. ' + (o ? (o.turn_seconds ? o.turn_seconds + ' seconds at this table.' : 'Off at this table.') : 'Normally 60 seconds.')],
    ]);
  }

  /* ---------- start ---------- */
  ['3S', 'KH', '2C', 'BJ', 'RJ'].forEach((c, i) => {
    const f = face(c);
    f.style.setProperty('--i', i - 2);
    $('heroFan').append(f);
  });
  // Redraw at once when the phone is rotated or the window changes size.
  addEventListener('resize', render);
  if (window.ResizeObserver) new ResizeObserver(render).observe($('table'));

  /* iOS draws its keyboard over the page, so lift bottom sheets above it. */
  const vv = window.visualViewport;
  if (vv) {
    const lift = () => {
      const kb = vv.scale > 1.01 ? 0 : Math.max(0, Math.round(innerHeight - vv.height - vv.offsetTop));
      document.documentElement.style.setProperty('--kb', kb + 'px');
      if (!kb && !$('table').hidden && scrollY) scrollTo(0, 0);
    };
    vv.addEventListener('resize', lift);
    vv.addEventListener('scroll', lift);
  }

  const invited = cleanCode(new URLSearchParams(location.search).get('room') || '');
  const saved = session && session.room && session.token ? session : null;
  const resume = () => { session = saved; homeBusy(true, 'Returning to your game…'); connect({ t: 'rejoin', room: saved.room, token: saved.token }); };
  goHome(invited || (saved ? saved.room : ''), '');
  if (saved && (!invited || invited === saved.room)) resume();
  else {
    session = null;
    if (saved) { // invited to another room while still seated somewhere
      $('resumeBtn').hidden = false;
      $('resumeBtn').textContent = 'Go back to game ' + saved.room;
      $('resumeBtn').addEventListener('click', resume);
    }
  }
})();
