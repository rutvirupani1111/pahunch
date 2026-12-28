// Landing page: language switch and translated text. Everything works without this script too.
(function () {
  'use strict';
  function paint() {
    document.querySelectorAll('[data-t]').forEach((el) => { el.textContent = PA.t(el.getAttribute('data-t')); });
    document.title = PA.t('l_title');
    const slot = document.getElementById('langs');
    slot.replaceChildren(PA.langSwitch(paint));
  }
  paint();
  // After "Delete my account" the app comes here; say it worked, then tidy the address.
  if (/[?&]deleted=1/.test(location.search)) {
    PA.toast(PA.t('l_deleted'));
    history.replaceState(null, '', '/');
  }
})();
