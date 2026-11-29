/* FieldLink progressive enhancement layer.
   Every page still works without this file. Animation here only toggles classes and CSS custom
   properties; the CSS animates transform and opacity. */
(function () {
  'use strict';

  var root = document.documentElement;
  var reduceMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  // ------------------------------------------------------------------ scroll reveal
  // Items that enter the viewport together are staggered by their position; later items reveal one by one.
  // Once the transition has played, the reveal classes are removed so hover transitions are not slowed down.
  var REVEAL = [
    '.page-head', '.directory-head', '.profile-banner', '.directory-tabs', '.tabs',
    '.card', '.stat', '.ticket', '.technician-card', '.table-wrap', '.empty', '.trust'
  ].join(',');

  function isRevealTarget(el) {
    if (el.closest('.hero, dialog')) return false;           // hero has its own entrance sequence
    var parent = el.parentElement;
    return !(parent && parent.closest(REVEAL));              // nested items ride along with their parent
  }

  if (!reduceMotion && 'IntersectionObserver' in window) {
    var targets = Array.prototype.filter.call(document.querySelectorAll(REVEAL), isRevealTarget);
    var revealObserver = new IntersectionObserver(function (entries, observer) {
      var batch = entries.filter(function (e) { return e.isIntersecting; }).sort(function (a, b) {
        var ra = a.boundingClientRect, rb = b.boundingClientRect;
        return (Math.round(ra.top / 24) - Math.round(rb.top / 24)) || (ra.left - rb.left);
      });
      batch.forEach(function (entry, index) {
        var el = entry.target;
        var delay = Math.min(index, 8) * 70;
        observer.unobserve(el);
        el.style.setProperty('--d', delay + 'ms');
        el.classList.add('fl-revealed');
        el.classList.remove('fl-reveal-pending');
        window.setTimeout(function () {
          el.classList.remove('fl-revealed');
          el.style.removeProperty('--d');
        }, delay + 1000);
      });
    }, { threshold: 0.06, rootMargin: '0px 0px -40px 0px' });
    targets.forEach(function (el) {
      el.classList.add('fl-reveal-pending');
      revealObserver.observe(el);
    });
  }

  // ------------------------------------------------------------------ sticky header glass layer
  var headers = document.querySelectorAll('.topbar, .pub-top');
  var ticking = false;
  function updateHeader() {
    var scrolled = window.scrollY > 8;
    headers.forEach(function (header) { header.classList.toggle('is-scrolled', scrolled); });
    ticking = false;
  }
  if (headers.length) {
    window.addEventListener('scroll', function () {
      if (!ticking) {
        ticking = true;
        window.requestAnimationFrame(updateHeader);
      }
    }, { passive: true });
    updateHeader();
  }

  // ------------------------------------------------------------------ theme pickers (header, drawer, footer)
  var pickers = document.querySelectorAll('.theme select');
  function currentTheme() { return root.getAttribute('data-theme') || 'light'; }
  pickers.forEach(function (picker) {
    picker.value = currentTheme();
    picker.addEventListener('change', function () {
      var value = picker.value;
      root.setAttribute('data-theme', value);
      try { localStorage.setItem('theme', value); } catch (e) { /* ignore */ }
      pickers.forEach(function (other) { other.value = value; });
    });
  });

  // ------------------------------------------------------------------ quick view: open a job or profile in a dialog without leaving the list
  var dlg = document.getElementById('qv');
  function closeQuick() {
    if (!dlg || !dlg.open || dlg.classList.contains('is-closing')) return;
    if (reduceMotion) { dlg.close(); return; }
    dlg.classList.add('is-closing');
    window.setTimeout(function () {
      dlg.classList.remove('is-closing');
      if (dlg.open) dlg.close();
    }, 180);
  }
  if (dlg && typeof dlg.showModal === 'function') {
    document.addEventListener('click', function (e) {
      var a = e.target.closest && e.target.closest('a[data-quick]');
      if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
      e.preventDefault();
      var url = a.getAttribute('href');
      fetch(url + (url.indexOf('?') >= 0 ? '&' : '?') + 'partial=1', { credentials: 'same-origin' })
        .then(function (r) { if (!r.ok) throw new Error('bad status'); return r.text(); })
        .then(function (markup) {
          dlg.innerHTML = '<div class="qv-bar"><a class="btn btn-sm btn-ghost" href="' + url.replace(/"/g, '') + '">Open full page</a>' +
            '<button type="button" class="icon-btn qv-close" aria-label="Close">✕</button></div>' + markup;
          dlg.classList.remove('is-closing');
          dlg.showModal();
        })
        .catch(function () { window.location.href = url; });
    });
    dlg.addEventListener('click', function (e) {
      if (e.target === dlg || (e.target.closest && e.target.closest('.qv-close'))) closeQuick();
    });
    dlg.addEventListener('cancel', function (e) {
      e.preventDefault();
      closeQuick();
    });
  }

  // ------------------------------------------------------------------ confirm before destructive actions
  document.addEventListener('submit', function (e) {
    var msg = e.target.getAttribute && e.target.getAttribute('data-confirm');
    if (msg && !window.confirm(msg)) e.preventDefault();
  });

  // ------------------------------------------------------------------ avatar picker: crop to a small square in the browser, send as a data URL
  var file = document.querySelector('input[type=file][data-avatar]');
  if (file) {
    file.addEventListener('change', function () {
      var f = file.files && file.files[0];
      if (!f || !/^image\//.test(f.type)) return;
      var img = new Image();
      img.onload = function () {
        var size = 192, c = document.createElement('canvas');
        c.width = c.height = size;
        var s = Math.min(img.width, img.height);
        c.getContext('2d').drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, size, size);
        var out = c.toDataURL('image/jpeg', 0.82);
        document.getElementById('avatar-data').value = out;
        var prev = document.getElementById('avatar-preview');
        if (prev) prev.src = out;
        URL.revokeObjectURL(img.src);
      };
      img.src = URL.createObjectURL(f);
    });
  }

  // ------------------------------------------------------------------ mobile drawer
  // The drawer is a CSS checkbox so it works without JavaScript. This adds keyboard access, focus handling,
  // Escape to close, a focus trap while open, and closes it when the viewport grows past the drawer breakpoint.
  var navToggle = document.getElementById('navtoggle');
  var side = document.querySelector('.side');
  var menuBtn = document.querySelector('.menu-btn');
  if (navToggle && side) {
    if (!side.id) side.id = 'side-nav';
    if (menuBtn) {
      menuBtn.setAttribute('role', 'button');
      menuBtn.setAttribute('tabindex', '0');
      menuBtn.setAttribute('aria-controls', side.id);
      menuBtn.setAttribute('aria-expanded', 'false');
      menuBtn.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          navToggle.checked = !navToggle.checked;
          navToggle.dispatchEvent(new Event('change'));
        }
      });
    }
    var FOCUSABLE = 'a[href], button:not([disabled]), select, input:not([type=hidden]), [tabindex]:not([tabindex="-1"])';
    function closeDrawer(returnFocus) {
      if (!navToggle.checked) return;
      navToggle.checked = false;
      navToggle.dispatchEvent(new Event('change'));
      if (returnFocus && menuBtn) menuBtn.focus({ preventScroll: true });
    }
    navToggle.addEventListener('change', function () {
      if (menuBtn) menuBtn.setAttribute('aria-expanded', navToggle.checked ? 'true' : 'false');
      if (navToggle.checked) {
        var first = side.querySelector('.nav-a');
        if (first) window.setTimeout(function () { first.focus({ preventScroll: true }); }, 60);
      }
    });
    document.addEventListener('click', function (event) {
      var link = event.target.closest && event.target.closest('.side a');
      if (link) closeDrawer(false);
    });
    document.addEventListener('keydown', function (event) {
      if (!navToggle.checked) return;
      if (event.key === 'Escape') { closeDrawer(true); return; }
      if (event.key !== 'Tab') return;
      var items = Array.prototype.filter.call(side.querySelectorAll(FOCUSABLE), function (el) { return el.offsetParent !== null; });
      if (!items.length) return;
      var firstItem = items[0], lastItem = items[items.length - 1];
      if (event.shiftKey && document.activeElement === firstItem) { event.preventDefault(); lastItem.focus(); }
      else if (!event.shiftKey && document.activeElement === lastItem) { event.preventDefault(); firstItem.focus(); }
      else if (!side.contains(document.activeElement)) { event.preventDefault(); firstItem.focus(); }
    });
    if (window.matchMedia) {
      var wide = window.matchMedia('(min-width: 901px)');
      var onWide = function (e) { if (e.matches) closeDrawer(false); };
      if (wide.addEventListener) wide.addEventListener('change', onWide);
      else if (wide.addListener) wide.addListener(onWide);
    }
  }

  // ------------------------------------------------------------------ keep media boxes stable when intrinsic dimensions are available
  document.querySelectorAll('img:not([width]):not([height])').forEach(function (img) {
    function setRatio() {
      if (img.naturalWidth && img.naturalHeight) img.style.aspectRatio = img.naturalWidth + ' / ' + img.naturalHeight;
    }
    if (img.complete) setRatio();
    else img.addEventListener('load', setRatio, { once: true });
  });
})();
