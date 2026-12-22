/* Runs before the first paint, so a saved dark theme never flashes light. A file, not an inline script: the portal's CSP allows only 'self'.
   Same rule as src/theme.ts: key portal-theme, anything but light or dark follows the device. */
try {
  var t = localStorage.getItem("portal-theme");
  document.documentElement.dataset.theme = t === "light" || t === "dark" ? t : matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
} catch (e) { document.documentElement.dataset.theme = "light"; }
