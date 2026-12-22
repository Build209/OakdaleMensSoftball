/* Shows the app inside a phone or tablet-sized frame. Same origin, so the sign-in carries over. */
(function () {
  var DEVICES = [
    { id: 'iphone-se', group: 'Phones', name: 'iPhone SE', w: 375, h: 667, kind: 'iphone' },
    { id: 'iphone-15', group: 'Phones', name: 'iPhone 15', w: 393, h: 852, kind: 'iphone' },
    { id: 'iphone-15-max', group: 'Phones', name: 'iPhone 15 Pro Max', w: 430, h: 932, kind: 'iphone' },
    { id: 'pixel-8', group: 'Phones', name: 'Google Pixel 8', w: 412, h: 915, kind: 'android' },
    { id: 'galaxy-s23', group: 'Phones', name: 'Samsung Galaxy S23', w: 360, h: 780, kind: 'android' },
    { id: 'ipad-mini', group: 'Tablets', name: 'iPad mini', w: 744, h: 1133, kind: 'tablet' },
    { id: 'ipad-10', group: 'Tablets', name: 'iPad (10th gen)', w: 820, h: 1180, kind: 'tablet' },
    { id: 'ipad-air-11', group: 'Tablets', name: 'iPad Air / Pro 11"', w: 834, h: 1194, kind: 'tablet' },
    { id: 'ipad-pro-13', group: 'Tablets', name: 'iPad Pro 13"', w: 1032, h: 1376, kind: 'tablet' },
    { id: 'galaxy-tab', group: 'Tablets', name: 'Samsung Galaxy Tab S9', w: 800, h: 1280, kind: 'tablet' },
  ];
  var $ = function (id) { return document.getElementById(id); };
  var pick = $('device-pick'), zoom = $('zoom'), frame = $('frame'), device = $('device'), slot = $('slot');
  var params = new URLSearchParams(location.search);
  var store = {
    get: function (k, d) { try { return localStorage.getItem('dp-' + k) || d; } catch (e) { return d; } },
    set: function (k, v) { try { localStorage.setItem('dp-' + k, v); } catch (e) { /* not remembered */ } },
  };
  var groups = {};
  DEVICES.forEach(function (d) {
    if (!groups[d.group]) {
      groups[d.group] = document.createElement('optgroup');
      groups[d.group].label = d.group;
      pick.appendChild(groups[d.group]);
    }
    var o = document.createElement('option');
    o.value = d.id;
    o.textContent = d.name;
    groups[d.group].appendChild(o);
  });
  pick.value = params.get('device') || store.get('device', 'iphone-15');
  if (!pick.value) pick.value = 'iphone-15';
  var landscape = (params.get('rotate') || store.get('rotate', '')) === '1';
  zoom.value = store.get('zoom', 'fit');
  $('path').value = params.get('path') || store.get('path', '/');
  if ($('path').value.indexOf('/device-preview') === 0) $('path').value = '/';

  function current() {
    return DEVICES.filter(function (d) { return d.id === pick.value; })[0] || DEVICES[1];
  }

  function polish() {
    // Phone-like feel inside the frame: hide scrollbars, show a round dot where a finger would be.
    try {
      var doc = frame.contentDocument;
      if (!doc || doc.getElementById('dp-style')) return;
      var dot = "url(\"data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='32' height='32'><circle cx='16' cy='16' r='12' fill='rgba(120,120,120,0.35)' stroke='white' stroke-width='2'/></svg>\") 16 16, auto";
      var style = doc.createElement('style');
      style.id = 'dp-style';
      style.textContent = '*{cursor:' + dot + ' !important}::-webkit-scrollbar{display:none}html{scrollbar-width:none}';
      doc.head.appendChild(style);
    } catch (e) { /* cross-origin page: leave as is */ }
  }

  function layout() {
    var d = current();
    var w = landscape ? d.h : d.w, h = landscape ? d.w : d.h;
    device.className = d.kind === 'tablet' ? 'tablet' : d.kind === 'android' ? 'android' : '';
    var pad = d.kind === 'tablet' ? 20 : 14;
    frame.style.width = w + 'px';
    frame.style.height = h + 'px';
    var totalW = w + pad * 2, totalH = h + pad * 2;
    var scale = 1;
    if (zoom.value === 'fit') {
      var main = document.querySelector('main');
      scale = Math.min(1, (main.clientWidth - 32) / totalW, (window.innerHeight - 190) / totalH);
      scale = Math.max(0.2, scale);
    } else {
      scale = Number(zoom.value);
    }
    device.style.transform = 'scale(' + scale + ')';
    slot.style.width = totalW * scale + 'px';
    slot.style.height = totalH * scale + 'px';
    $('info').textContent = d.name + ' · ' + w + ' × ' + h + (landscape ? ' (sideways)' : '') + ' · ' + Math.round(scale * 100) + '%';
    store.set('device', d.id);
    store.set('rotate', landscape ? '1' : '');
    store.set('zoom', zoom.value);
  }

  function open(path) {
    var clean = path && path.charAt(0) === '/' ? path : '/' + (path || '');
    if (clean.indexOf('/device-preview') === 0) clean = '/';
    frame.src = clean;
    store.set('path', clean);
    $('path').value = clean;
  }

  frame.addEventListener('load', function () {
    polish();
    try {
      var p = frame.contentWindow.location.pathname + frame.contentWindow.location.search;
      $('path').value = p;
      store.set('path', p);
    } catch (e) { /* ignore */ }
  });
  pick.addEventListener('change', layout);
  zoom.addEventListener('change', layout);
  $('rotate').addEventListener('click', function () { landscape = !landscape; layout(); });
  $('reload').addEventListener('click', function () { frame.contentWindow.location.reload(); });
  $('go').addEventListener('submit', function (e) { e.preventDefault(); open($('path').value); });
  window.addEventListener('resize', layout);
  layout();
  open($('path').value);
})();
