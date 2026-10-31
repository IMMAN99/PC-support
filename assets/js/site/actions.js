/* QA-1 (S-01): the page's on*="…" attributes became data-on*="…", so the website runs under a Content-Security-Policy
   without 'unsafe-inline' for scripts. One delegated listener per event type reads the attribute and calls the named
   global functions; nothing is evaluated. A handler is a list of calls separated by ';', e.g.
   data-onclick="closeMobileMenu(); openWalletModal()". Arguments may be 'text' or "text", numbers, true, false, null,
   this (the element that carries the attribute) or event. event.preventDefault() and event.stopPropagation() are
   also allowed.
   Loaded before app.js so these document listeners run before the page's own document listeners, like inline
   handlers did (they ran on the element, before the event reached document). */
(function () {
  'use strict';
  var TYPES = ['click', 'change', 'submit', 'keydown', 'input'];
  var CALL = /^([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)?)\(([\s\S]*)\)$/;

  // Split on a separator that is outside quotes.
  function split(src, sep) {
    var out = [], cur = '', q = '';
    for (var i = 0; i < src.length; i++) {
      var ch = src[i];
      if (q) { cur += ch; if (ch === '\\') { cur += src[++i] || ''; } else if (ch === q) q = ''; continue; }
      if (ch === "'" || ch === '"') { q = ch; cur += ch; continue; }
      if (ch === sep) { out.push(cur); cur = ''; continue; }
      cur += ch;
    }
    out.push(cur);
    return out.map(function (x) { return x.trim(); }).filter(function (x) { return x !== ''; });
  }

  function arg(tok, el, ev) {
    if (tok === 'this') return el;
    if (tok === 'event') return ev;
    if (tok === 'true') return true;
    if (tok === 'false') return false;
    if (tok === 'null') return null;
    if (/^-?\d+(\.\d+)?$/.test(tok)) return Number(tok);
    var q = tok[0];
    if ((q === "'" || q === '"') && tok[tok.length - 1] === q) {
      return tok.slice(1, -1).replace(/\\(.)/g, '$1');
    }
    throw new Error('Unsupported handler argument: ' + tok);
  }

  function run(el, ev, src) {
    var calls = split(src, ';');
    for (var i = 0; i < calls.length; i++) {
      var m = CALL.exec(calls[i]);
      if (!m) throw new Error('Unsupported handler: ' + calls[i]);
      if (m[1] === 'event.preventDefault') { ev.preventDefault(); continue; }
      if (m[1] === 'event.stopPropagation') { ev.stopPropagation(); continue; }
      var fn = m[1].indexOf('.') === -1 ? window[m[1]] : undefined;
      if (typeof fn !== 'function') throw new Error('Unknown handler function: ' + m[1]);
      var args = split(m[2], ',').map(function (t) { return arg(t, el, ev); });
      fn.apply(el, args);
    }
  }

  TYPES.forEach(function (type) {
    var attr = 'data-on' + type;
    document.addEventListener(type, function (ev) {
      // Walk from the target up, like bubbling inline handlers; stopPropagation() in a handler stops the walk.
      for (var el = ev.target; el && el !== document; el = el.parentNode) {
        if (el.nodeType !== 1 || !el.hasAttribute(attr)) continue;
        run(el, ev, el.getAttribute(attr));
        if (ev.cancelBubble) break;
      }
    });
  });
})();
