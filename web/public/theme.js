// Loaded in <head> as a file, so the CSP needs no inline script: apply the saved theme before first paint, then
// wire every [data-theme-toggle] button. No saved choice means the system theme decides.
(function () {
  var KEY = 'kaas-qa-theme';
  var root = document.documentElement;
  function saved() {
    try {
      return localStorage.getItem(KEY);
    } catch (e) {
      return null;
    }
  }
  function current() {
    var t = root.getAttribute('data-theme');
    if (t === 'light' || t === 'dark') return t;
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  function label(btn) {
    var next = current() === 'dark' ? 'light' : 'dark';
    btn.setAttribute('aria-label', 'Switch to ' + next + ' theme');
    btn.setAttribute('aria-pressed', String(current() === 'dark'));
  }
  var s = saved();
  if (s === 'light' || s === 'dark') root.setAttribute('data-theme', s);
  document.addEventListener('DOMContentLoaded', function () {
    var buttons = document.querySelectorAll('[data-theme-toggle]');
    buttons.forEach(function (btn) {
      label(btn);
      btn.addEventListener('click', function () {
        var next = current() === 'dark' ? 'light' : 'dark';
        root.setAttribute('data-theme', next);
        try {
          localStorage.setItem(KEY, next);
        } catch (e) {}
        buttons.forEach(label);
      });
    });
  });
})();
