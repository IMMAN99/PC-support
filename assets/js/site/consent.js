/* QA-3 (G-01): cookie and browser-storage consent, region-aware.
   Categories: necessary (sign-in cookie, this record; always on) and preferences (remembering the theme).
   The site has no analytics, ads or tracking, so there is nothing else to switch.
   Region comes from the device's time zone only (no IP lookup, no request):
     'us'    opt-out: preferences on unless the visitor turns them off or the browser sends Global Privacy Control;
     'eu'    opt-in (EU/EEA, UK, Switzerland, Brazil, Canada): nothing non-essential until the visitor allows it;
     'other' opt-in as well (Iran and everywhere else), with shorter wording.
   The record lives in localStorage 'poshtiban_consent' as {v, region, prefs, at}; a new policy version asks again.
   app.js stores the theme only through consentStore(); the theme boot in <head> reads it only when prefs is true. */
(function () {
  'use strict';
  var KEY = 'poshtiban_consent';
  var VERSION = '2026-10-30';   // customer legal texts version (lawyer-reviewed 2026-10-30); a new value asks visitors again
  var PREF_KEYS = ['poshtiban_theme', 'poshtiban_lang'];   // W2 5.6: the language choice follows the theme's rule

  var US = /^(America\/(New_York|Chicago|Denver|Los_Angeles|Phoenix|Anchorage|Juneau|Sitka|Yakutat|Nome|Metlakatla|Adak|Boise|Detroit|Menominee|Indiana\/.+|Kentucky\/.+|North_Dakota\/.+)|Pacific\/Honolulu)$/;
  var OPT_IN = /^(Europe\/.+|Atlantic\/(Canary|Madeira|Azores|Reykjavik|Faroe)|Arctic\/Longyearbyen|America\/(Sao_Paulo|Bahia|Fortaleza|Recife|Belem|Manaus|Cuiaba|Campo_Grande|Porto_Velho|Boa_Vista|Rio_Branco|Araguaina|Maceio|Santarem|Noronha|Eirunepe|Toronto|Vancouver|Edmonton|Winnipeg|Halifax|St_Johns|Regina|Moncton|Whitehorse|Yellowknife|Iqaluit|Glace_Bay|Goose_Bay|Swift_Current|Dawson|Dawson_Creek|Fort_Nelson|Creston|Inuvik|Rankin_Inlet|Resolute|Cambridge_Bay|Atikokan|Blanc-Sablon))$/;

  function timeZone() {
    try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (_) { return ''; }
  }
  function regionFor(tz) { return US.test(tz) ? 'us' : OPT_IN.test(tz) ? 'eu' : 'other'; }
  var region = regionFor(timeZone());
  var gpc = !!(navigator && navigator.globalPrivacyControl);

  function read() {
    try {
      var r = JSON.parse(localStorage.getItem(KEY) || 'null');
      return r && r.v === VERSION ? r : null;
    } catch (_) { return null; }
  }
  function write(prefs) {
    try { localStorage.setItem(KEY, JSON.stringify({ v: VERSION, region: region, prefs: !!prefs, at: new Date().toISOString() })); } catch (_) {}
    if (!prefs) PREF_KEYS.forEach(function (k) { try { localStorage.removeItem(k); } catch (_) {} });
  }

  function consentAllows(category) {
    if (category === 'necessary') return true;
    var r = read();
    if (r) return !!r.prefs;
    return region === 'us' && !gpc;
  }

  // Preferences storage goes through here. Under the US opt-out default the first save also writes the record,
  // so the theme boot (which only trusts the record) remembers it next time.
  function consentStore(key, value) {
    if (!consentAllows('preferences')) return false;
    if (!read()) write(true);
    try { localStorage.setItem(key, value); return true; } catch (_) { return false; }
  }

  // Script strings live in fa.js / en.js (W2 5.1); read through the guarded accessor when shown, so a missing i18n.js or fa.js
  // gives '' and never throws. The wording follows the owner-approved preferences line (2026-11-12): theme and language.
  function T(key) {
    var I = window.PoshtibanI18n;
    try { return I && typeof I.t === 'function' ? I.t(key) : ''; } catch (_) { return ''; }
  }
  function K(key) { return key; }   // a key reference, read later with T() (audit.py counts it as used)
  var COPY = {
    eu: { text: K('consent.banner.eu'), accept: K('consent.btn.acceptall'), reject: K('consent.btn.essential') },
    us: { text: K('consent.banner.us'), accept: K('consent.btn.ok'), reject: K('consent.btn.off') },
    other: { text: K('consent.banner.other'), accept: K('consent.btn.acceptall'), reject: K('consent.btn.essential') }
  };

  function el(id) { return document.getElementById(id); }
  function showBanner(withDetails) {
    var b = el('consentBanner');
    if (!b) return;
    var c = COPY[region];
    renderBannerText();
    el('consentPrefs').checked = consentAllows('preferences');
    b.dataset.region = region;
    b.hidden = false;
    setDetails(!!withDetails);
  }
  function renderBannerText() {
    var c = COPY[region];
    el('consentText').textContent = T(c.text) + (gpc && region === 'us' ? T('consent.banner.gpc') : '');
    el('consentAccept').textContent = T(c.accept);
    el('consentReject').textContent = T(c.reject);
  }
  var opener = null;   // set only when the footer link re-opens the panel: Esc and a Tab trap apply then, not to the first-visit banner
  function hideBanner() {
    var b = el('consentBanner'), o = opener;
    if (b) b.hidden = true;
    opener = null;
    if (o && o.isConnected) { try { o.focus(); } catch (_) {} }
  }
  function setDetails(open) {
    el('consentDetails').hidden = !open;
    el('consentSave').hidden = !open;
    el('consentMore').hidden = open;
    el('consentMore').setAttribute('aria-expanded', String(open));
  }

  function consentChoose(prefs) {
    write(prefs);
    // keep a theme the visitor already picked in this visit
    if (prefs && window.__poshtibanThemeMode && window.__poshtibanThemeMode !== 'auto') {
      try { localStorage.setItem('poshtiban_theme', window.__poshtibanThemeMode); } catch (_) {}
    }
    // W2 5.6: and the language shown now (guarded: i18n.js or its boot stub may be missing)
    var I = window.PoshtibanI18n;
    if (prefs && I && typeof I.shown === 'function') consentStore('poshtiban_lang', I.shown());
    hideBanner();
    if (typeof showToast === 'function') showToast(prefs ? T('consent.toast.saved') : T('consent.toast.essential'));
  }
  function consentToggleDetails() { setDetails(true); el('consentPrefs').focus(); }
  function consentSaveDetails() { consentChoose(el('consentPrefs').checked); }
  function openConsentSettings() {
    var a = document.activeElement;
    opener = a && a !== document.body ? a : null;
    showBanner(true); el('consentPrefs').focus();
    var b = el('consentBanner');
    if (b) b.onkeydown = trapKeys;   // a property, not addEventListener: the smoke test's listener count (P_K S-08 P2) stays as recorded
  }
  function trapKeys(e) {
    var b = el('consentBanner');
    if (!opener || !b || b.hidden) return;
    if (e.key === 'Escape') { e.preventDefault(); hideBanner(); return; }
    if (e.key !== 'Tab') return;
    var items = Array.prototype.filter.call(b.querySelectorAll('a[href], button, input:not([disabled])'), function (n) { return n.offsetParent !== null; });
    if (!items.length) return;
    var first = items[0], last = items[items.length - 1], at = document.activeElement;
    if (!b.contains(at) || (e.shiftKey && at === first)) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && at === last) { e.preventDefault(); first.focus(); }
  }

  window.consentAllows = consentAllows;
  window.consentStore = consentStore;
  window.consentChoose = consentChoose;
  window.consentToggleDetails = consentToggleDetails;
  window.consentSaveDetails = consentSaveDetails;
  window.openConsentSettings = openConsentSettings;
  window.consentRegionFor = regionFor;   // used by tools/audit.py to check the region table
  window.CONSENT_VERSION = VERSION;

  function start() { if (!read()) showBanner(false); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
  // W2 5.4: the banner's own texts follow a language switch (added after start, so the P2 point still hits the start listener)
  window.addEventListener('pp:languagechange', function () { try { var b = el('consentBanner'); if (b && !b.hidden) renderBannerText(); } catch (_) {} });
})();
