// Unit test for the inline markdown of AI answers (assets/js/site/app.js: mdEscape + mdInline), run without a browser:
//   node --test tools/test_site_markdown.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = fs.readFileSync(path.join(root, 'assets/js/site/app.js'), 'utf8');
const start = src.indexOf('const mdEscape');
const end = src.indexOf('function formatMarkdownToHtml');
assert.ok(start > 0 && end > start, 'mdEscape / mdInline not found in app.js');
const ctx = vm.createContext({});
vm.runInContext(src.slice(start, end) + '; this.mdInline = mdInline;', ctx);
const mdInline = ctx.mdInline;

test('a bold link keeps a clean href (C-10)', () => {
  const html = mdInline('**https://x.com**');
  assert.match(html, /href="https:\/\/x\.com"/);
  assert.doesNotMatch(html, /href="[^"]*[<>]/);
  assert.match(html, /<strong[^>]*><a [^>]*>https:\/\/x\.com<\/a><\/strong>/);
});

test('plain link and trailing punctuation are unchanged', () => {
  assert.match(mdInline('see https://x.com/a?b=1&c=2.'), /href="https:\/\/x\.com\/a\?b=1&amp;c=2"[^>]*>https:\/\/x\.com\/a\?b=1&amp;c=2<\/a>\.$/);
});
