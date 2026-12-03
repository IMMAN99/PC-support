// Solver loop for the human check (own file: the CSP allows scripts from this site only). Message in: the puzzle; out: the answer number.
self.onmessage = async function (e) {
  const p = e.data, enc = new TextEncoder();
  for (let n = 0; n <= p.maxNumber; n++) {
    const d = new Uint8Array(await self.crypto.subtle.digest('SHA-256', enc.encode(p.salt + n)));
    let h = '';
    for (let i = 0; i < d.length; i++) h += (d[i] < 16 ? '0' : '') + d[i].toString(16);
    if (h === p.challenge) return self.postMessage({ number: n });
  }
  self.postMessage({ number: -1 });
};
