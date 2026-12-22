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
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);   // a hung endpoint must not leave the status line up
    let res;
    try { res = await window.fetch((base || '') + '/api/human-check', { headers: { Accept: 'application/json' }, credentials: 'same-origin', cache: 'no-store', signal: ctrl.signal }); }
    finally { clearTimeout(timer); }
    if (!res.ok) throw Object.assign(new Error('HUMAN_CHECK_PUZZLE'), { status: res.status });
    const p = await res.json();
    const cfg = window.POSHTIBAN_CONFIG;
    const url = cfg && typeof cfg.humanCheckWorker === 'string' ? cfg.humanCheckWorker : '';
    let number;
    if (url && typeof window.Worker === 'function') { try { number = await solveInWorker(url, p); } catch (_) { number = await solveHere(p); } }
    else number = await solveHere(p);
    return btoa(JSON.stringify(Object.assign({}, p, { number })));
  };
  // send(header) -> {status, data}; one retry with a fresh puzzle on HUMAN_CHECK_FAILED. A puzzle that cannot be fetched or solved
  // answers HUMAN_CHECK_FAILED, except a connection failure (TypeError), which keeps the network classification, and a proxy's
  // 502/503/504 (the API is down), which keeps its status. Errors thrown by
  // send (time-out, abort, network) pass through untouched.
  const FAILED = { status: 400, data: { message: 'HUMAN_CHECK_FAILED' } };
  async function header(base) {
    try { return await window.solveHumanCheck(base); }
    catch (e) {
      if (e && e.name === 'TypeError') {
        const nav = window.navigator;
        throw Object.assign(new Error('NETWORK'), { networkError: true, offlineHint: !!nav && nav.onLine === false });
      }
      return e && e.status >= 502 && e.status <= 504 ? { status: e.status, data: null } : FAILED;
    }
  }
  window.humanCheckedCall = async function (base, send) {
    let h = await header(base);
    if (typeof h !== 'string') return h;
    let r = await send(h);
    if (r && r.status === 400 && r.data && r.data.message === 'HUMAN_CHECK_FAILED') {
      h = await header(base);
      if (typeof h !== 'string') return h;
      r = await send(h);
    }
    return r;
  };
})();
