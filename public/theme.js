/* Runs in <head> before first paint.
   1. Applies the saved theme so pages never flash the wrong colours.
   2. Adds .fl-js to <html>. Hidden "before reveal" animation states are scoped to .fl-js,
      so if scripts are blocked every page is still fully visible. */
(function () {
  var root = document.documentElement;
  var THEMES = ['light', 'classic', 'black', 'navy', 'grey'];
  try {
    var t = localStorage.getItem('theme');
    if (t && THEMES.indexOf(t) !== -1) root.setAttribute('data-theme', t);
  } catch (e) { /* storage unavailable: keep default theme */ }
  root.classList.add('fl-js');
})();
