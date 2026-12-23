/* A file of its own, run before the first paint (GR-09: the security policy allows no inline script). The live page's rule:
   the address says the language first, then what was kept with the visitor's yes; the theme follows the device unless one was kept. */
(function () {
  var root = document.documentElement, kept = function () { return null; }, is = function (q) { try { return matchMedia(q).matches; } catch (e) { return false; } };
  try { var c = JSON.parse(localStorage.getItem("poshtiban_consent") || "null"); if (c && c.prefs === true) kept = function (k) { return localStorage.getItem(k); }; } catch (e) { /* nothing kept */ }
  var theme = kept("poshtiban_theme"), asked = new URLSearchParams(location.search).getAll("lang");
  root.dataset.theme = theme === "dark" || theme === "light" ? theme : is("(prefers-color-scheme: dark)") ? "dark" : "light";
  // Bending the page behind the glass is most of what glass costs: off on phones and small windows, where it is slow. The frost stays.
  if (!is("(min-width: 900px) and (pointer: fine)")) root.dataset.glisseRefraction = "off";
  var clear = (asked[0] === "fa" || asked[0] === "en") && asked.every(function (x) { return x === asked[0]; });
  if ((clear ? asked[0] : kept("poshtiban_lang")) !== "en" || root.dataset.page) return;
  // English is downloaded: the ready-made Persian page stays hidden until it is here, 3 seconds at most
  root.lang = "en"; root.dir = "ltr"; root.dataset.want = "en"; root.dataset.waiting = "";
  setTimeout(function () { if ("waiting" in root.dataset) { delete root.dataset.waiting; root.lang = "fa"; root.dir = "rtl"; } }, 3000);
})();
