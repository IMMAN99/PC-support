"""LA launch item (2026-10-28): a request whose answer is lost (slow line, 10 s timeout) is not created twice.
The page sends a random clientKey with each form fill and reuses it when the same content is sent again after a
failure; the API returns the request it already made for that key (backend: service_request.clientKey).
Applies to the source at 6c13323; not idempotent.
Usage (repo root): python3 tools/patches/patch_la_retry.py پشتیبان_رایانه.html"""
import sys
from pathlib import Path

SRC = Path(sys.argv[1])
s = SRC.read_text(encoding="utf-8")


def rep(old, new, n=1):
    global s
    c = s.count(old)
    if c != n:
        raise SystemExit(f"expected {n} match(es), found {c}: {old[:90]!r}")
    s = s.replace(old, new)


rep("""    let lastSubmittedLast4 = '';
    async function submitServiceRequest(body) {
      if (API_BASE === null) return { ok: false, message: SUBMIT_ERRORS.unreachable };
      let newPanel = false;""",
    """    let lastSubmittedLast4 = '';
    // The same form content sent again after a failure keeps its key, so the server returns the request it already
    // made (the answer may have been lost on a slow line); a new form fill gets a new key.
    let pendingRequestKey = null;
    const newRequestKey = () => (window.crypto && crypto.randomUUID) ? crypto.randomUUID()
      : 'k' + Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
    async function submitServiceRequest(body) {
      if (API_BASE === null) return { ok: false, message: SUBMIT_ERRORS.unreachable };
      const sig = JSON.stringify(body);
      if (!pendingRequestKey || pendingRequestKey.sig !== sig) pendingRequestKey = { sig, key: newRequestKey() };
      body = Object.assign({}, body, { clientKey: pendingRequestKey.key });
      let newPanel = false;""")
rep("""        if (r.status === 201 && r.data && /^PC-[A-Z0-9]{6}$/.test(r.data.code)) {
          if (!customerSession) await loadCustomerSession();""",
    """        if (r.status === 201 && r.data && /^PC-[A-Z0-9]{6}$/.test(r.data.code)) {
          pendingRequestKey = null;
          if (!customerSession) await loadCustomerSession();""")
SRC.write_text(s, encoding="utf-8")
print("patched", SRC)
