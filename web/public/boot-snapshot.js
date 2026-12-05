// Plan C (Ben, 2026-12-04): the last-seen first screen, from the copy the app kept of it
// (src/app/startup/startSnapshot.ts, which says what is kept and when it is cleared), on screen
// before the app's code runs. The first thing in the body, so the first paint has it. Shown only
// when everything it was kept for still holds (the key: build, view, day, zones, light or dark,
// language, width), and display only: hidden from screen readers, inert, and taps and keys on it
// are swallowed until the live screen takes its place. A file, not inline: the page's CSP allows
// no inline script.
(function () {
  var COPY = 'pecklist.startSnapshot';
  var ID = 'pl-snapshot';
  // What a kept copy may hold, the same lists the app keeps it with (startSnapshot.ts; the tests hold
  // them equal): applied again here, so a copy changed in storage once can't bring a form, a
  // redirect or a picture back at every start (Security N1).
  var KEPT =
    'class style placeholder type disabled checked viewbox d fill fill-rule clip-rule stroke stroke-width stroke-linecap stroke-linejoin stroke-dasharray opacity transform points cx cy r rx ry x y x1 y1 x2 y2 width height xmlns data-day';
  var DROPPED =
    'script,style,link,meta,base,form,iframe,frame,frameset,object,embed,portal,img,picture,video,audio,canvas,image,use,foreignObject,animate,animateMotion,animateTransform,set,template,noscript,math';
  try {
    if (localStorage.getItem(COPY + '.off') !== null) return;
    // A tab viewing the app as someone else shares this storage: never the admin's own screen.
    if (/^#view-as=/.test(location.hash) || sessionStorage.getItem('pecklist.viewAs')) return;
    var text = localStorage.getItem(COPY);
    if (!text) return;
    var kept = JSON.parse(text);
    if (!kept || kept.v !== 1) return;

    var script = document.currentScript || document.querySelector('script[data-build]');
    var stored = localStorage.getItem('pecklist.themeMode');
    var scheme =
      stored === 'light' || stored === 'dark'
        ? stored
        : window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches
          ? 'dark'
          : 'light';
    var browser =
      navigator.languages && navigator.languages.length
        ? navigator.languages
        : [navigator.language];
    // Today's date in the zone the copy's "today" was in (core/dates.ts todayIn).
    var parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: kept.zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date());
    var part = function (type) {
      for (var i = 0; i < parts.length; i++) if (parts[i].type === type) return parts[i].value;
      return '';
    };
    var now = {
      build: (script && script.getAttribute('data-build')) || '',
      path: (location.pathname === '/' ? '/today' : location.pathname) + location.search,
      zone: kept.zone,
      day: part('year') + '-' + part('month') + '-' + part('day'),
      deviceZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      scheme: scheme,
      language: (localStorage.getItem('pecklist.language') || '') + '|' + browser.join(','),
      width: window.innerWidth,
    };
    for (var field in now) if (now[field] !== kept[field]) return;

    var cover = document.createElement('div');
    cover.id = ID;
    cover.setAttribute('aria-hidden', 'true');
    cover.setAttribute('aria-busy', 'true');
    var style = document.createElement('style');
    style.textContent =
      kept.css +
      '#' +
      ID +
      '{position:fixed;inset:0;z-index:2147483647;overflow-x:hidden;overflow-y:' +
      (kept.scrollBar ? 'scroll' : 'hidden') +
      ';background:' +
      kept.background +
      '}';
    var page = document.createElement('div');
    page.setAttribute('inert', '');
    // Parsed into a template first, where nothing loads, runs or navigates, and scrubbed there.
    var parsed = document.createElement('template');
    parsed.innerHTML = kept.html;
    var keptNames = ' ' + KEPT + ' ';
    var gone = parsed.content.querySelectorAll(DROPPED);
    for (var g = 0; g < gone.length; g++) gone[g].parentNode.removeChild(gone[g]);
    var all = parsed.content.querySelectorAll('*');
    for (var e = 0; e < all.length; e++) {
      var element = all[e];
      for (var a = element.attributes.length - 1; a >= 0; a--) {
        var attribute = element.attributes[a];
        var name = attribute.name.toLowerCase();
        if (
          keptNames.indexOf(' ' + name + ' ') < 0 ||
          (name === 'style' && /url\s*\(/i.test(attribute.value))
        ) {
          element.removeAttribute(attribute.name);
        }
      }
      if (element.tagName === 'TEXTAREA') element.textContent = '';
    }
    page.appendChild(parsed.content);
    cover.appendChild(style);
    cover.appendChild(page);
    var swallow = function (event) {
      event.preventDefault();
      event.stopPropagation();
    };
    var kinds = [
      'pointerdown',
      'pointerup',
      'mousedown',
      'mouseup',
      'click',
      'dblclick',
      'contextmenu',
      'touchstart',
      'touchend',
      'wheel',
    ];
    for (var k = 0; k < kinds.length; k++)
      cover.addEventListener(kinds[k], swallow, { capture: true, passive: false });
    // Keys too, while it shows: before the app's own listeners, which come later.
    window.addEventListener(
      'keydown',
      function (event) {
        if (document.getElementById(ID)) {
          event.preventDefault();
          event.stopImmediatePropagation();
        }
      },
      true,
    );
    document.body.appendChild(cover);
    performance.mark('pecklist:snapshot');
    // A start that takes this long shows its own loading screen instead.
    setTimeout(function () {
      var shown = document.getElementById(ID);
      if (shown) shown.remove();
    }, 4000);
  } catch {
    // No storage, a broken copy, an old browser: the start-up screen, as before.
  }
})();
