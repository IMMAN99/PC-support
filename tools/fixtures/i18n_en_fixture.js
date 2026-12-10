// TEST-ONLY English dictionary fixture (W2 task 16). Served by tools/site_smoke.py through page.route in place of the dictionary
// URL for the language, loader and probe tests (kept as their test double after the real en.js arrived in task 17). Not real copy; never shipped or referenced by the site (audit
// w2_fixtures_not_referenced). The marker attribute lets a test see that this file ran.
document.documentElement.setAttribute('data-w2-en-fixture', '1');
window.PoshtibanI18n.register('en', {
  'w2.fixture': 'FIXTURE TITLE',
  'meta.title': 'FIXTURE PAGE TITLE',
  'meta.description': 'FIXTURE DESCRIPTION'
});
