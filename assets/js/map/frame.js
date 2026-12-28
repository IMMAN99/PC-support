/* The map inside map.html, a sandboxed frame. It gets the web key and a position from the page around it and gives back positions,
   nothing else (claude/Poshtiban_PC_Request_Windows_Map_Design.md). Neshan's own script runs here and only here. */
(function () {
  'use strict';
  let map = null, moving = false;
  const num = (v) => typeof v === 'number' && Number.isFinite(v);
  // '*': a sandboxed frame has no origin to name. frame-ancestors lets only our own site hold this frame, and a position is all that is sent.
  const tell = (type, more) => parent.postMessage({ type, ...more }, '*');

  function start(d) {
    document.documentElement.classList.toggle('dark', d.dark === true);
    const box = document.getElementById('map');
    try {
      // the pin stands still in the middle, so every zoom keeps the middle
      map = new L.Map(box, { key: d.key, maptype: d.dark === true ? 'standard-night' : 'dreamy', poi: true, traffic: false, center: [d.lat, d.lng], zoom: 15,
        zoomControl: false, scrollWheelZoom: 'center', doubleClickZoom: 'center', touchZoom: 'center' });
    } catch { return tell('failed'); }
    map.on('moveend', () => {
      const c = map.getCenter(), byUser = !moving;
      moving = false;
      tell('moved', { lat: c.lat, lng: c.lng, byUser });
    });
    // a map without one real tile is no map (no internet to Neshan, a wrong key, the day's quota used up)
    const drawn = () => [...box.querySelectorAll('img.leaflet-tile-loaded')].some((i) => /^https:\/\/tile\d*\.neshan\.org\//.test(i.src));
    const until = Date.now() + 20000;   // the first contact with Neshan took 8 s on a real connection in Tehran
    const look = setInterval(() => {
      if (!drawn() && Date.now() < until) return;
      clearInterval(look);
      tell(drawn() ? 'ready' : 'failed');
    }, 200);
  }

  addEventListener('message', (e) => {
    const d = e.data;
    if (e.source !== parent || !d || typeof d !== 'object') return;
    if (d.type === 'init' && !map && typeof d.key === 'string' && num(d.lat) && num(d.lng)) start(d);
    else if (d.type === 'go' && map && num(d.lat) && num(d.lng)) { moving = true; map.setView([d.lat, d.lng], 17, { animate: false }); moving = false; }
    else if (d.type === 'zoom' && map && (d.by === 1 || d.by === -1)) map.setZoom(map.getZoom() + d.by);
  });
  if (parent !== window) tell('loaded');
})();
