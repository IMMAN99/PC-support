// Unit tests for assets/js/site/i18n.js (tasks 15-16 add the real ones). The file is loaded in a vm context with a fake
// window / location / document, so no browser is needed:  node --test tools/test_site_i18n.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Load assets/js/site/i18n.js into a fresh context; the fakes are minimal and grow with the tests. */
export function loadI18n({ search = '', hash = '' } = {}) {
  const file = path.join(root, 'assets/js/site/i18n.js');
  const source = fs.readFileSync(file, 'utf8');   // throws ENOENT while the file does not exist (task 15)
  const documentElement = { lang: 'fa', dir: 'rtl', classList: { add() {}, remove() {}, contains: () => false } };
  const document = { documentElement, readyState: 'complete', querySelectorAll: () => [], addEventListener() {}, currentScript: null };
  const location = { href: 'http://localhost/' + search + hash, origin: 'http://localhost', search, hash, pathname: '/' };
  const window = { PoshtibanI18n: undefined, location, document, addEventListener() {}, dispatchEvent() {}, setTimeout, clearTimeout };
  window.window = window;
  const context = vm.createContext({ window, document, location, console, URL, setTimeout, clearTimeout });
  vm.runInContext(source, context, { filename: file });
  return { window, document, location };
}

test('i18n.js loads', () => {
  const { window } = loadI18n();
  assert.ok(window.PoshtibanI18n, 'window.PoshtibanI18n is defined after i18n.js runs');
});
