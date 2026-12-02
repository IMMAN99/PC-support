/* Human check client: window.solveHumanCheck(base) fetches the puzzle, finds the number, returns the x-human-check header value.
   Runs in a Web Worker from our own file when the build gives its address (POSHTIBAN_CONFIG.humanCheckWorker); otherwise
   (offline preview, no Worker) the same loop runs here. */
(function () {
  const enc = new TextEncoder();
  async function solveHere(p) {
    for (let n = 0; n <= p.maxNumber; n++) {
      const d = new Uint8Array(await window.crypto.subtle.digest('SHA-256', enc.encode(p.salt + n)));
      let h = '';
      for (let i = 0; i < d.length; i++) h += (d[i] < 16 ? '0' : '') + d[i].toString(16);
      if (h === p.challenge) return n;
    }
    throw new Error('HUMAN_CHECK_UNSOLVED');
  }
  function solveInWorker(url, p) {
    return new Promise((resolve, reject) => {
      const w = new window.Worker(url);
      w.onmessage = e => { w.terminate(); e.data.number >= 0 ? resolve(e.data.number) : reject(new Error('HUMAN_CHECK_UNSOLVED')); };
      w.onerror = () => { w.terminate(); reject(new Error('HUMAN_CHECK_WORKER')); };
      w.postMessage(p);
    });
  }
  window.solveHumanCheck = async function (base) {
    const res = await window.fetch((base || '') + '/api/human-check', { headers: { Accept: 'application/json' }, credentials: 'same-origin', cache: 'no-store' });
    if (!res.ok) throw new Error('HUMAN_CHECK_PUZZLE');
    const p = await res.json();
    const cfg = window.POSHTIBAN_CONFIG;
    const url = cfg && typeof cfg.humanCheckWorker === 'string' ? cfg.humanCheckWorker : '';
    let number;
    if (url && typeof window.Worker === 'function') { try { number = await solveInWorker(url, p); } catch (_) { number = await solveHere(p); } }
    else number = await solveHere(p);
    return btoa(JSON.stringify(Object.assign({}, p, { number })));
  };
  // send(header) -> {status, data}; one retry with a fresh puzzle when the server says HUMAN_CHECK_FAILED
  window.humanCheckedCall = async function (base, send) {
    let r = await send(await window.solveHumanCheck(base));
    if (r && r.status === 400 && r.data && r.data.message === 'HUMAN_CHECK_FAILED') r = await send(await window.solveHumanCheck(base));
    return r;
  };
})();
