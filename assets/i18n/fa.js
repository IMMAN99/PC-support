// Persian script strings (W2 spec 5.1): toasts, messages and dynamic labels, keyed for t(). The strings move here from app.js
// and consent.js in task 18; the table is empty until then. The guard covers a page where neither the boot stub (task 16)
// nor the engine (i18n.js) is present.
(function () {
  var I = window.PoshtibanI18n;
  if (I && typeof I.register === 'function') I.register('fa', {});
})();
