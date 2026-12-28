/* The map of a home visit (claude/Poshtiban_PC_Request_Windows_Map_Design.md). It is a help, never a gate: with no key, no way to Neshan
   or any error the map goes away and the visitor types the address, as before. Neshan's own code runs only inside the sealed frame map.html. */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const BOX = { south: 35.55, north: 35.84, west: 51.08, east: 51.62 };   // the same box as backend/src/map/tehran.ts
  const inTehran = (p) => p.lat >= BOX.south && p.lat <= BOX.north && p.lng >= BOX.west && p.lng <= BOX.east;
  const num = (v) => typeof v === 'number' && Number.isFinite(v);

  let state = 'new';                              // new, loading, ready, off
  let frame = null, timer = 0, lookup = 0, turn = 0, searchTurn = 0;
  const START = { lat: 35.7204, lng: 51.4036 };
  let at = START;                                 // the middle of the map: our office's neighbourhood until the visitor moves it
  let point = null;                               // what the visitor chose: moved, searched or «جای من»; an untouched map says nothing
  const FIELDS = { address: ['bookAddressInput', 'bookAddressError'], neighbourhood: ['bookHoodInput', 'bookHoodError'] };
  let filled = {};                                // what the map wrote last in each field, so that a typed one is never overwritten

  let note = '';                                  // the shown message's key, to say it again in the other language

  const say = (key) => { note = key; $('bookMapNote').textContent = key ? T(key) : ''; $('bookMapNote').hidden = !key; };
  const tell = (m) => frame.contentWindow.postMessage(m, '*');   // the sandboxed frame has no origin to name; it gets a position and the public web key
  async function ask(path) {
    const r = await fetch('/api/map' + path, { headers: { Accept: 'application/json' } });
    if (!r.ok) throw new Error('map ' + r.status);
    return r.json();
  }

  function off() {
    state = 'off'; point = null; clearTimeout(timer); clearTimeout(lookup); turn++;
    $('bookMapWrap').hidden = true;
    if (frame) frame.remove();
    frame = null;
  }

  function fail() { off(); state = 'new'; }         // choosing the visit again tries again

  async function show() {
    if (state !== 'new' || !/^https?:$/.test(location.protocol)) return;
    state = 'loading';
    let key = null;
    try { key = (await ask('')).key; } catch { state = 'new'; return; }   // the next visit to this step tries again
    if (typeof key !== 'string' || !key) return off();
    $('bookMapWrap').hidden = false;
    frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.title = T('map.title');
    frame.dataset.key = key;
    frame.src = '/map.html';
    $('bookMapBox').prepend(frame);
    timer = setTimeout(fail, 35000);              // the frame itself never answered; its own limit for the tiles is 20 s
  }

  function choose(p) {
    at = p; point = p;
    clearTimeout(lookup);
    const mine = ++turn, el = $('bookAddressInput');
    for (const k in FIELDS) if (filled[k] && $(FIELDS[k][0]).value === filled[k]) $(FIELDS[k][0]).value = '';   // the address of the last pin must never go out with this one
    filled = {};
    if (!inTehran(p)) return say(K('map.outside'));
    if (el.value.trim() && $('bookHoodInput').value.trim()) return say(K('map.kept'));     // typed by the visitor: kept, no lookup
    say('');
    lookup = setTimeout(async () => {
      let found = {};
      try { found = await ask(`/address?lat=${p.lat}&lng=${p.lng}`); } catch { /* said below */ }
      if (mine !== turn) return;
      const kept = el.value.trim();
      for (const k in FIELDS) {
        const f = $(FIELDS[k][0]);
        if (!found[k] || f.value.trim()) continue;
        f.value = filled[k] = found[k].slice(0, f.maxLength);
        setFieldError(f, FIELDS[k][1], null);
      }
      if (kept) return say(K('map.kept'));
      if (!found.address) return say(K('map.noaddress'));
      say(K('map.filled'));
    }, 600);
  }
  function go(p) { tell({ type: 'go', lat: p.lat, lng: p.lng }); choose(p); }

  addEventListener('message', (e) => {
    if (!frame || e.source !== frame.contentWindow || !e.data || typeof e.data !== 'object') return;
    const d = e.data;
    if (d.type === 'loaded') tell({ type: 'init', key: frame.dataset.key, lat: at.lat, lng: at.lng, dark: document.documentElement.classList.contains('dark') });
    else if (d.type === 'ready') { state = 'ready'; clearTimeout(timer); $('bookMapBox').dataset.ready = ''; }
    else if (d.type === 'failed') fail();
    else if (d.type === 'moved' && d.byUser === true && num(d.lat) && num(d.lng)) {
      // a zoom or a resize also says "moved", with the middle (almost) where it was
      const still = Math.max(Math.abs(d.lat - at.lat), Math.abs(d.lng - at.lng)) < (point ? 1e-6 : 6e-5);
      if (!still) choose({ lat: d.lat, lng: d.lng });
    }
  });

  // ---- search: a text field with a list of places under it (combobox)
  let items = [], active = -1;
  function list(found) {
    items = found; active = -1;
    const box = $('bookMapList'), input = $('bookMapSearch');
    box.replaceChildren(...found.map((it, i) => {
      const li = document.createElement('li'), b = document.createElement('b'), s = document.createElement('span');
      li.id = 'bookMapItem' + i; li.setAttribute('role', 'option'); li.setAttribute('aria-selected', 'false');
      b.textContent = it.title; s.textContent = it.address;
      li.append(b, s);
      li.addEventListener('click', () => pick(i));
      return li;
    }));
    box.hidden = !found.length;
    input.setAttribute('aria-expanded', String(!!found.length));
    input.removeAttribute('aria-activedescendant');
  }
  function mark(i) {
    active = (i + items.length) % items.length;
    [...$('bookMapList').children].forEach((li, n) => { li.setAttribute('aria-selected', String(n === active)); if (n === active) li.scrollIntoView({ block: 'nearest' }); });
    $('bookMapSearch').setAttribute('aria-activedescendant', 'bookMapItem' + active);
  }
  function pick(i) {
    const it = items[i];
    clearTimeout(typing); $('bookMapSearch').value = it.title; searchTurn++;
    list([]); go({ lat: it.lat, lng: it.lng });
  }
  async function search() {
    const q = $('bookMapSearch').value.trim(), mine = ++searchTurn, near = inTehran(at) ? at : START;
    list([]);
    if (q.length < 2) return;
    let found;
    try { found = (await ask(`/search?q=${encodeURIComponent(q)}&lat=${near.lat}&lng=${near.lng}`)).items; } catch { found = null; }
    if (mine !== searchTurn) return;
    if (!found || !found.length) return say(found ? K('map.none') : K('map.searchfail'));
    say(''); list(found);
  }
  let typing = 0;
  $('bookMapSearch').addEventListener('input', () => { clearTimeout(typing); searchTurn++; typing = setTimeout(search, 700); });   // every search is a paid call
  $('bookMapSearch').addEventListener('blur', () => setTimeout(() => list([]), 200));   // after a tap on an item
  $('bookMapList').addEventListener('mousedown', (e) => e.preventDefault());   // a slow click must not lose the field's focus, which empties the list
  $('bookMapSearch').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); if (active >= 0) pick(active); else { clearTimeout(typing); search(); } }
    else if (!items.length) return;
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); mark(active < 0 && e.key === 'ArrowUp' ? -1 : active + (e.key === 'ArrowDown' ? 1 : -1)); }
    else if (e.key === 'Escape') { e.stopPropagation(); list([]); }   // the window stays open
  });
  $('bookMapSearch').maxLength = 80;

  $('bookMapIn').addEventListener('click', () => tell({ type: 'zoom', by: 1 }));
  $('bookMapOut').addEventListener('click', () => tell({ type: 'zoom', by: -1 }));
  $('bookMapMe').addEventListener('click', () => {
    if (!navigator.geolocation) return say(K('map.me.fail'));
    const mine = turn, late = () => !frame || mine !== turn || !frame.offsetParent;   // the visitor chose another place or went on
    say(K('map.me.wait'));
    navigator.geolocation.getCurrentPosition((g) => {
      if (late()) return;
      const p = { lat: g.coords.latitude, lng: g.coords.longitude };
      if (inTehran(p)) go(p); else say(K('map.me.outside'));
    }, () => { if (!late()) say(K('map.me.fail')); }, { enableHighAccuracy: true, timeout: 10000 });
  });

  addEventListener('pp:languagechange', () => { say(note); if (frame) frame.title = T('map.title'); });

  window.bookMap = {
    show,
    /* After a request was sent: the next one starts without this home's place. */
    reset() {
      clearTimeout(lookup); turn++; searchTurn++; point = null; filled = {}; at = START;
      $('bookMapSearch').value = ''; list([]); say('');
      if (frame && state === 'ready') tell({ type: 'go', ...START });
    },
    point: () => point,
    /* A chosen point outside Tehran can't be a home visit. show: also say so and go there. */
    ok(loud) {
      const fine = !point || inTehran(point);
      if (!fine && loud) { say(K('map.outside')); $('bookMapSearch').focus(); }
      return fine;
    },
  };
})();
