// ROTA NAVİ — ana uygulama
import { CONFIG, firebaseEnabled } from './config.js';
import { $, $$, haversine, fmtDist, fmtDur, fmtClock, debounce, esc, toast } from './util.js';
import { store } from './store.js';
import { initMap, getMap, applyMapStyle, updateUserMarker, pinIcon, emojiIcon, setTraffic, trafficAvailable, resolvedStyle } from './map.js';
import { geo } from './geo.js';
import { searchPlaces, reverseGeocode } from './search.js';
import { getRoutes, MODES, transitLink } from './routing.js';
import { instructionText, maneuverIcon } from './instructions.js';
import { voiceNav, turkishVoices } from './voice.js';
import { PACKS, phrase } from './voicepacks.js';
import { lanesHTML, camerasOnRoute, mapRotation, poisAlongRoute } from './navextras.js';
import { nearestOnSegment } from './util.js';
import { POI_CATS, findPOIs } from './poi.js';
import { Navigator } from './nav.js';
import { auth } from './auth.js';
import { reportsSvc, REPORT_TYPES } from './reports.js';

/* global L */

// ------------------------------------------------------------------ durum
const S = {
  view: 'explore',
  place: null,            // seçili yer
  from: null,             // null => Konumum
  to: null,
  routes: [],
  sel: 0,
  follow: true,
  navigating: false,
  sim: null,
  measure: null,
  pickFor: null,          // 'from' | 'to' (haritadan seçim)
  poiCat: null,
  trafficOn: false,
  followMe: true,
  stops: [],
  trip: null,
  interactAt: 0,
};

let map, placeMarker, fromMarker, toMarker;
let routeLayers = [], turnLayer, poiLayer, reportLayer, camLayer, parkLayer, navTrail;
let stopMarkers = [];
let navigator_;
let wakeLock = null;

// ------------------------------------------------------------------ tema
function applyTheme() {
  const t = store.settings().theme;
  const dark = t === 'dark' || (t === 'auto' && (matchMedia('(prefers-color-scheme: dark)').matches || isNight()));
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.querySelector('meta[name=theme-color]').content = dark ? '#0b0f17' : '#eef2f7';
  if (map) applyMapStyle();
  $$('#segTheme button').forEach((b) => b.classList.toggle('active', b.dataset.v === t));
}
function isNight() { const h = new Date().getHours(); return h >= 20 || h < 6; }

// ------------------------------------------------------------------ başlat
async function boot() {
  applyTheme();
  map = initMap();
  turnLayer = L.layerGroup().addTo(map);
  poiLayer = L.layerGroup().addTo(map);
  reportLayer = L.layerGroup().addTo(map);
  camLayer = L.layerGroup().addTo(map);
  parkLayer = L.layerGroup().addTo(map);
  voiceNav.init();

  setupSheet();
  setupTabs();
  setupSearch();
  setupMapEvents();
  setupFabs();
  setupChips();
  setupRouteView();
  setupPlaceView();
  setupNavUI();
  setupReports();
  setupProfile();
  setupExplore();
  renderSaved();
  store.subscribe(() => { renderRecents(); renderSaved(); renderQuick(); });
  renderRecents(); renderQuick();

  navigator_ = new Navigator({
    onVia: onViaReached,
    onUpdate: onNavUpdate,
    onReroute: doReroute,
    onArrive: onArrive,
    onApproach: onApproach,
  });

  // Konum
  geo.subscribe(onFix);
  startLocation(true);

  // Firebase (isteğe bağlı)
  if (firebaseEnabled()) await auth.init();
  auth.subscribe(renderAccount);
  reportsSvc.start();
  reportsSvc.subscribe((list) => { renderReports(list); navigator_.setReports(list); });
  auth.subscribe(() => { reportsSvc.start(); updateReportMode(); });

  setupVoiceSearch();
  setupInstallTip();
  handleUrlParams();
  registerSW();
  window.addEventListener('online', updateStatus);
  window.addEventListener('offline', updateStatus);
  matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', applyTheme);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && S.navigating) requestWakeLock();
  });
  updateStatus();
}

// ------------------------------------------------------------------ konum
let firstFix = true;
function startLocation(initial = false) {
  if (!geo.supported()) {
    setStatus('Bu cihaz konum desteklemiyor. Haritaya dokunarak konum seçebilirsiniz.', true);
    return;
  }
  geo.start();
  if (!initial) toast('Konum alınıyor…');
}

function onFix(fix, err) {
  if (!fix) {
    if (geo.status() === 'denied') {
      setStatus('Konum izni verilmedi — haritaya uzun basıp “Konumum burası” seçin veya adres arayın.', true);
    } else if (!geo.last()) {
      setStatus('GPS sinyali alınamadı. Açık alanda tekrar deneyin veya konumu elle seçin.');
    }
    return;
  }
  updateStatus();
  if (S.sim) return; // simülasyonda gerçek konum işaretçiyi oynatmasın
  if (S.navigating && fix.acc > 60) return; // tünelde zayıf konum: tahmini konum kullanılıyor
  drawMe(fix);
  if (firstFix && !fix.manual) {
    firstFix = false;
    setFollow(true);
    if (!S.to && !S.place) map.setView([fix.lat, fix.lon], 15, { animate: true });
  }
  updateDriveSpeed(fix);
  if (S.navigating && !S.sim) {
    navigator_.feed(fix);
    return;
  }
  const moving = (fix.speed || 0) > 3;
  // Kullanıcı haritayı kaydırdıysa ve hareket ediyorsa 15 sn sonra takibe geri dön
  if (!S.followMe && moving && Date.now() - S.interactAt > 15000 && !S.place && !S.routes.length && !S.poiCat && !S.measure) {
    setFollow(true);
  }
  if (S.followMe && !firstFix) {
    const ll = [fix.lat, fix.lon];
    if (moving) {
      const z = map.getZoom() < 13 ? 16 : map.getZoom();
      map.setView(ll, z, { animate: true, duration: 0.9, easeLinearity: 1 });
    } else {
      map.panTo(ll, { animate: true });
    }
  }
}

function setFollow(on) {
  S.followMe = on;
  $('#btnLocate').classList.toggle('following', on);
}

function updateDriveSpeed(fix) {
  const el = $('#driveSpeed');
  const kmh = fix.speed != null ? fix.speed * 3.6 : null;
  if (S.navigating || kmh == null || kmh < 4) { el.hidden = true; return; }
  el.hidden = false;
  $('#dsVal').textContent = Math.round(kmh);
}

// GPS donarsa kullanıcıya göster
setInterval(() => {
  if (!geo.watching() || S.sim) return;
  const age = geo.lastFixAge();
  if (geo.status() !== 'denied' && navigator.onLine && geo.last() && !geo.last().manual) {
    if (age > 15000) setStatus(`GPS sinyali bekleniyor… (son konum ${Math.round(age / 1000)} sn önce)`);
    else if ($('#statusbar').textContent.startsWith('GPS sinyali bekleniyor')) setStatus(null);
  }
  if (age > 8000) $('#driveSpeed').hidden = true;
}, 3000);

function drawMe(fix) {
  const moving = fix.heading != null && (fix.speed || 0) > 1.5;
  const hd = moving ? fix.heading : geo.compass();
  updateUserMarker(fix.lat, fix.lon, fix.acc, hd, S.navigating);
}
geo.onCompass(() => { const l = geo.last(); if (l && !S.sim) drawMe(l); });

function myPos() {
  const l = geo.last();
  return l ? { lat: l.lat, lon: l.lon, name: 'Konumum', addr: '', mine: true } : null;
}

function setStatus(msg, err = false) {
  const el = $('#statusbar');
  if (!msg) { el.hidden = true; return; }
  el.textContent = msg;
  el.classList.toggle('err', err);
  el.hidden = false;
}
function updateStatus() {
  if (!navigator.onLine) setStatus('Çevrimdışısınız — kaydedilmiş harita alanları gösteriliyor; rota ve arama çalışmaz.', true);
  else if (geo.status() === 'denied') setStatus('Konum izni verilmedi — haritaya uzun basıp “Konumum burası” seçin.', true);
  else setStatus(null);
}

// ------------------------------------------------------------------ alt sayfa
const sheet = () => $('#sheet');
function setSheet(state) { sheet().dataset.state = state; document.body.dataset.sheet = state; }
function setupSheet() {
  const g = $('#grabber');
  let startY = 0, startT = 0, dragging = false, h = 0;
  const states = ['peek', 'half', 'full'];
  const cur = () => {
    const m = getComputedStyle(sheet()).transform;
    return m && m !== 'none' ? new DOMMatrix(m).m42 : 0;
  };
  const down = (y) => { dragging = true; startY = y; startT = cur(); h = sheet().offsetHeight; sheet().classList.add('dragging'); };
  const move = (y) => {
    if (!dragging) return;
    const t = Math.max(0, Math.min(h - 120, startT + (y - startY)));
    sheet().style.transform = `translateY(${t}px)`;
  };
  const up = (y) => {
    if (!dragging) return;
    dragging = false;
    sheet().classList.remove('dragging');
    sheet().style.transform = '';
    const dy = y - startY;
    const i = states.indexOf(sheet().dataset.state);
    if (Math.abs(dy) < 8) setSheet(states[(i + 1) % 3]);
    else if (dy < -40) setSheet(states[Math.min(2, i + 1)]);
    else if (dy > 40) setSheet(states[Math.max(0, i - 1)]);
  };
  g.addEventListener('pointerdown', (e) => { g.setPointerCapture(e.pointerId); down(e.clientY); });
  g.addEventListener('pointermove', (e) => move(e.clientY));
  g.addEventListener('pointerup', (e) => up(e.clientY));
  g.addEventListener('pointercancel', (e) => up(e.clientY));
}

function showView(v, sheetState) {
  S.view = v;
  $$('.view').forEach((el) => (el.hidden = el.dataset.view !== v));
  $$('#tabbar button').forEach((b) => b.classList.toggle('active', b.dataset.tab === v));
  if (sheetState) setSheet(sheetState);
  $('#sheetBody').scrollTop = 0;
}

function setupTabs() {
  $$('#tabbar button').forEach((b) =>
    b.addEventListener('click', () => {
      const t = b.dataset.tab;
      if (t === 'route') return openRoutePlanner();
      showView(t, 'half');
    })
  );
  $$('[data-close]').forEach((b) => b.addEventListener('click', () => {
    clearPlace(); clearPOI(); showView('explore', 'peek');
  }));
  $$('[data-back]').forEach((b) => b.addEventListener('click', () => {
    clearRoute(); showView(S.place ? 'place' : 'explore', S.place ? 'half' : 'peek');
  }));
}

// ------------------------------------------------------------------ arama
let activeInput = null; // ana arama | from | to
function setupSearch() {
  const inp = $('#searchInput');
  const box = $('#suggest');
  let seq = 0;
  const doSearch = async (q, target, deep = false) => {
    if (q.trim().length < 2) { renderSuggest(target, null); return; }
    const id = ++seq;
    try {
      const res = await searchPlaces(q, myPos() || centerPos(), { deep });
      if (id === seq && activeInput === target) renderSuggest(target, res);
    } catch (e) {
      if (id === seq) renderSuggest(target, [], navigator.onLine ? 'Arama servisine ulaşılamadı' : 'Çevrimdışısınız');
    }
  };
  const run = debounce(doSearch, 400);

  inp.addEventListener('focus', () => { activeInput = 'main'; showQuickSuggest('main'); });
  inp.addEventListener('input', () => {
    $('#btnClearSearch').hidden = !inp.value;
    activeInput = 'main';
    if (!inp.value.trim()) return showQuickSuggest('main');
    box.hidden = false;
    box.innerHTML = '<div class="sg-empty">Aranıyor…</div>';
    run(inp.value, 'main');
  });
  inp.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      // Ara tuşu: daha kapsamlı arama yapıp listeyi göster
      box.hidden = false;
      box.innerHTML = '<div class="sg-empty">Daha kapsamlı aranıyor…</div>';
      inp.blur();
      doSearch(inp.value, 'main', true);
    }
    if (e.key === 'Escape') { box.hidden = true; inp.blur(); }
  });
  $('#btnClearSearch').addEventListener('click', () => {
    inp.value = ''; $('#btnClearSearch').hidden = true; box.hidden = true;
    $('#btnMic').hidden = !(window.SpeechRecognition || window.webkitSpeechRecognition); clearPlace(); clearPOI(); showView('explore', 'peek');
  });
  document.addEventListener('pointerdown', (e) => {
    if (!e.target.closest('#topbar') && !e.target.closest('.od')) {
      box.hidden = true; $('#odSuggest').hidden = true;
    }
  });

  for (const which of ['from', 'to', 'stop']) {
    const el = $(`#${which}Input`);
    el.addEventListener('focus', () => { activeInput = which; el.select(); showQuickSuggest(which); });
    el.addEventListener('input', () => {
      activeInput = which;
      if (!el.value.trim()) return showQuickSuggest(which);
      const b = $('#odSuggest');
      b.hidden = false; b.innerHTML = '<div class="sg-empty">Aranıyor…</div>';
      run(el.value, which);
    });
    el.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      $('#odSuggest').hidden = false;
      $('#odSuggest').innerHTML = '<div class="sg-empty">Daha kapsamlı aranıyor…</div>';
      doSearch(el.value, which, true);
    });
  }
  $('#btnBrand').addEventListener('click', () => { clearRoute(); clearPlace(); clearPOI(); showView('explore', 'peek'); const p = myPos(); if (p) map.setView([p.lat, p.lon], 15); });
  $('#btnAvatar').addEventListener('click', () => showView('profile', 'full'));
}

function centerPos() { const c = map.getCenter(); return { lat: c.lat, lon: c.lng }; }

function showQuickSuggest(target) {
  const st = store.get();
  const items = [];
  if (target !== 'main') {
    if (geo.last()) items.push({ special: 'me', name: 'Konumum', addr: 'GPS konumu', ico: '📍' });
    items.push({ special: 'pick', name: 'Haritadan seç', addr: 'Haritaya dokunarak nokta belirleyin', ico: '👆' });
  }
  if (st.home) items.push({ ...st.home, ico: '🏠', name: 'Ev', addr: st.home.addr || st.home.name });
  if (st.work) items.push({ ...st.work, ico: '💼', name: 'İş', addr: st.work.addr || st.work.name });
  st.favorites.slice(0, 4).forEach((f) => items.push({ ...f, ico: '⭐' }));
  st.recents.slice(0, 6).forEach((r) => items.push({ ...r, ico: '🕘' }));
  renderSuggest(target, items, null, true);
}

function renderSuggest(target, items, errMsg, quick = false) {
  const box = target === 'main' ? $('#suggest') : $('#odSuggest');
  if (items == null) { box.hidden = true; return; }
  box.hidden = false;
  if (errMsg) { box.innerHTML = `<div class="sg-empty">${esc(errMsg)}</div>`; return; }
  if (!items.length) { box.innerHTML = quick ? '' : '<div class="sg-empty">Sonuç bulunamadı</div>'; box.hidden = quick; return; }
  box.innerHTML = items.map((it, i) => `
    <button class="sg-item" data-i="${i}">
      <span class="sg-ico">${it.ico || '📍'}</span>
      <span class="sg-main"><div class="sg-name">${esc(it.name)}</div><div class="sg-addr">${esc(it.addr || '')}</div></span>
      ${it.type ? `<span class="sg-type">${esc(it.type)}</span>` : ''}
      ${!quick && myPos() && it.lat ? `<span class="sg-type" style="color:var(--muted)">${fmtDist(haversine([myPos().lat, myPos().lon], [it.lat, it.lon]))}</span>` : ''}
    </button>`).join('');
  $$('.sg-item', box).forEach((b) => b.addEventListener('click', () => {
    const it = items[+b.dataset.i];
    box.hidden = true;
    chooseSuggestion(target, it);
  }));
}

function chooseSuggestion(target, it) {
  if (target === 'main') {
    $('#searchInput').value = it.name;
    $('#btnClearSearch').hidden = false;
    $('#searchInput').blur();
    store.addRecent({ name: it.name, lat: it.lat, lon: it.lon, addr: it.addr || '' });
    openPlace({ name: it.name, lat: it.lat, lon: it.lon, addr: it.addr, type: it.type });
    return;
  }
  if (it.special === 'pick') {
    S.pickFor = target;
    setSheet('peek');
    toast(target === 'from' ? 'Başlangıç için haritaya dokunun' : target === 'stop' ? 'Ara durak için haritaya dokunun' : 'Varış için haritaya dokunun');
    return;
  }
  const p = it.special === 'me' ? null : { name: it.name, lat: it.lat, lon: it.lon, addr: it.addr || '' };
  if (p && !it.special) store.addRecent(p);
  setEndpoint(target, p);
}

function setEndpoint(which, p) {
  if (which === 'stop') { if (p) addStop(p); return; }
  S[which] = p;
  $(`#${which}Input`).value = p ? p.name : (which === 'from' ? 'Konumum' : '');
  computeRoutes();
}

// ------------------------------------------------------------------ harita olayları
function setupMapEvents() {
  map.on('click', (e) => onMapTap(e.latlng));
  map.on('contextmenu', (e) => onMapTap(e.latlng, true)); // masaüstü sağ tık + mobil uzun basma
  map.on('popupclose', () => { popupClosedAt = Date.now(); });
  map.on('moveend', () => { if (S.poiCat && userMoved && !S.navigating) $('#btnAreaSearch').hidden = false; userMoved = false; });
  $('#btnAreaSearch').addEventListener('click', () => { $('#btnAreaSearch').hidden = true; if (S.poiCat) loadPOI(S.poiCat, centerPos()); });
  map.on('dragstart', () => {
    userMoved = true;
    S.interactAt = Date.now();
    setFollow(false);
    if (S.navigating) { S.follow = false; $('#navRecenter').hidden = false; }
  });
}
let popupClosedAt = 0;
let userMoved = false;

let lastTap = 0;
let tapHints = 0;
async function onMapTap(ll, long = false) {
  if (!S.measure && Date.now() - lastTap < 400) return;
  lastTap = Date.now();
  if (S.navigating) return;
  if (S.measure) return measureAdd(ll);
  if (!long && Date.now() - popupClosedAt < 350) return; // açık menüyü kapatan dokunuş
  if (S.pickFor) {
    const which = S.pickFor;
    S.pickFor = null;
    const p = await reverseGeocode(ll.lat, ll.lng);
    showView('route', 'half');
    setEndpoint(which, p);
    return;
  }
  if (!long) {
    // Tek dokunuş: açık panelleri sadeleştir; menü için basılı tutulur
    $('#suggest').hidden = true;
    if (document.activeElement?.blur) document.activeElement.blur();
    if (sheet().dataset.state === 'full') setSheet('half');
    if (tapHints < 2 && S.view === 'explore') { tapHints++; toast('Bir noktayı seçmek için haritaya basılı tutun'); }
    return;
  }
  // Bağlam menüsü
  const popup = L.popup({ closeButton: false, autoPanPadding: [40, 120] })
    .setLatLng(ll)
    .setContent(`<div class="pop-title">Seçilen nokta</div><div class="pop-sub" id="popAddr">${ll.lat.toFixed(5)}, ${ll.lng.toFixed(5)}</div>
      <div class="pop-actions">
        <button class="go" data-a="to">Buraya git</button>
        <button data-a="from">Buradan başla</button>
        <button data-a="info">Detay</button>
        <button data-a="me">Konumum burası</button>
        <button data-a="report">Bildir</button>
      </div>`)
    .openOn(map);
  const el = popup.getElement();
  let place = null;
  reverseGeocode(ll.lat, ll.lng).then((p) => {
    place = p;
    const a = el?.querySelector('#popAddr');
    if (a) a.textContent = [p.name, p.addr].filter(Boolean).join(' — ');
  });
  el.querySelectorAll('button').forEach((b) => b.addEventListener('click', async () => {
    map.closePopup();
    const p = place || { name: 'Seçilen konum', addr: `${ll.lat.toFixed(5)}, ${ll.lng.toFixed(5)}`, lat: ll.lat, lon: ll.lng };
    switch (b.dataset.a) {
      case 'to': openRoutePlanner(null, p); break;
      case 'from': openRoutePlanner(p, S.to); break;
      case 'info': openPlace(p); break;
      case 'me':
        geo.stop();
        geo.setManual(ll.lat, ll.lng);
        updateStatus();
        toast('Konumunuz elle ayarlandı', 'ok');
        break;
      case 'report': showView('report', 'half'); S.reportAt = { lat: ll.lat, lon: ll.lng }; toast('Bildirim türünü seçin — konum: seçilen nokta'); break;
    }
  }));
}

// ------------------------------------------------------------------ sağ butonlar
function setupFabs() {
  $('#btnLocate').addEventListener('click', async () => {
    voiceNav.unlock();
    geo.enableCompass();
    const l = geo.last();
    if (geo.status() === 'denied') {
      toast('Konum izni kapalı. Tarayıcı ayarlarından izin verin veya haritaya uzun basın.', 'err', 5000);
      return;
    }
    if (!l || l.manual || geo.lastFixAge() > 10000) {
      geo.start();
      geo.restart();
      if (!l || l.manual) { try { toast('Konum alınıyor…'); await geo.once(); } catch { return; } }
    }
    const p = geo.last();
    if (p) {
      map.setView([p.lat, p.lon], Math.max(map.getZoom(), 16), { animate: true });
      setFollow(true);
    }
  });
  $('#btnZoomIn').addEventListener('click', () => map.zoomIn());
  $('#btnZoomOut').addEventListener('click', () => map.zoomOut());
  $('#btnLayers').addEventListener('click', openLayers);
}

function toggleTraffic() {
  if (!trafficAvailable()) {
    openModal(`<h2>Canlı trafik</h2>
      <div class="notice"><b>Canlı trafik verisi bağlı değil.</b><br>Sahte trafik gösterilmez. Gerçek trafik
      renklerini (yeşil / turuncu / kırmızı) görmek için ücretsiz bir TomTom geliştirici anahtarı alıp
      <code>js/config.js</code> içindeki <code>tomtomKey</code> alanına yazın.</div>
      <p class="muted small" style="margin-top:12px">Topluluk bildirimleri (kaza, yol çalışması, yoğun trafik) “Bildir” sekmesinden gerçek kullanıcılar tarafından eklenir ve haritada gösterilir.</p>
      <div class="actions"><a class="btn primary" href="https://developer.tomtom.com/user/register" target="_blank" rel="noopener">TomTom anahtarı al</a></div>`);
    return;
  }
  S.trafficOn = !S.trafficOn;
  setTraffic(S.trafficOn);
  $('#btnLayers').classList.toggle('on', S.trafficOn);
  toast(S.trafficOn ? 'Canlı trafik açık (TomTom)' : 'Trafik kapalı');
}

function openLayers() {
  const cur = store.settings().mapStyle;
  const opts = [
    ['auto', 'Otomatik', 'linear-gradient(135deg,#e8edf3 50%,#1b2333 50%)'],
    ['standard', 'Standart', 'linear-gradient(135deg,#f2efe9,#cfe3c9 60%,#aad3df)'],
    ['night', 'Gece', 'linear-gradient(135deg,#1b2333,#2b3446 60%,#0e1420)'],
    ['satellite', 'Uydu', 'linear-gradient(135deg,#2f4a2a,#5b6b3a 50%,#203540)'],
  ];
  openModal(`<h2>Harita görünümü</h2>
    <div class="layer-grid">${opts.map(([k, l, bg]) => `<button class="layer-opt ${cur === k ? 'active' : ''}" data-k="${k}"><div class="prev" style="background:${bg}"></div>${l}</button>`).join('')}</div>
    <h3 class="sec-title">Katmanlar</h3>
    <label class="switch"><input type="checkbox" id="lyReports" ${map.hasLayer(reportLayer) ? 'checked' : ''}/><span></span>Topluluk bildirimleri</label>
    <label class="switch"><input type="checkbox" id="lyTraffic" ${S.trafficOn ? 'checked' : ''}/><span></span>Canlı trafik ${trafficAvailable() ? '' : '<small class="muted">(veri bağlı değil)</small>'}</label>
    <h3 class="sec-title">Araçlar</h3>
    <button class="btn" id="lyMeasure" style="width:100%">📏 Mesafe ölç</button>`);
  $$('.layer-opt').forEach((b) => b.addEventListener('click', () => {
    store.setSetting('mapStyle', b.dataset.k);
    applyMapStyle();
    $$('.layer-opt').forEach((x) => x.classList.toggle('active', x === b));
  }));
  $('#lyReports').addEventListener('change', (e) => e.target.checked ? reportLayer.addTo(map) : map.removeLayer(reportLayer));
  $('#lyTraffic').addEventListener('change', (e) => { if (!trafficAvailable()) { e.target.checked = false; } toggleTraffic(); });
  $('#lyMeasure').addEventListener('click', () => { closeModal(); startMeasure(); });
}

// ------------------------------------------------------------------ modal
function openModal(html) {
  $('#modalBody').innerHTML = html;
  $('#modal').hidden = false;
}
function closeModal() { $('#modal').hidden = true; $('#modalBody').innerHTML = ''; }
$('#modalClose').addEventListener('click', closeModal);
$('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal') closeModal(); });

// ------------------------------------------------------------------ yer detayı
function openPlace(p) {
  S.place = p;
  setFollow(false);
  clearRoute(true);
  if (placeMarker) map.removeLayer(placeMarker);
  placeMarker = L.marker([p.lat, p.lon], { icon: pinIcon('pick') }).addTo(map);
  map.setView([p.lat, p.lon], Math.max(map.getZoom(), 16), { animate: true });
  $('#placeType').textContent = p.type || (p.emoji ? '' : 'Konum');
  $('#placeName').textContent = p.name;
  $('#placeAddr').textContent = p.addr || '';
  $('#placeExtra').textContent = [p.extra, p.hours ? 'Saatler: ' + p.hours : ''].filter(Boolean).join(' · ');
  const me = myPos();
  $('#placeDist').textContent = me ? `Kuş uçuşu ${fmtDist(haversine([me.lat, me.lon], [p.lat, p.lon]))} uzaklıkta` : '';
  const links = [];
  if (p.phone) links.push(`<a href="tel:${esc(p.phone.replace(/\s/g, ''))}">📞 ${esc(p.phone)}</a>`);
  if (p.website) links.push(`<a href="${esc(p.website.startsWith('http') ? p.website : 'https://' + p.website)}" target="_blank" rel="noopener">🌐 Web sitesi</a>`);
  $('#placeLinks').innerHTML = links.join('');
  updateFavBtn();
  showView('place', 'half');
  placeEta(p);
}

let etaReq = 0;
async function placeEta(p) {
  const id = ++etaReq;
  const btn = $('#btnDirections');
  btn.querySelector('.eta')?.remove();
  const me = myPos();
  if (!me || !navigator.onLine) return;
  const d = haversine([me.lat, me.lon], [p.lat, p.lon]);
  if (d < 30 || d > 1500000) return;
  const mode = store.settings().mode === 'transit' ? 'car' : store.settings().mode;
  try {
    const { routes } = await getRoutes(me, p, mode, { ...store.settings(), noAlternatives: true });
    if (id !== etaReq || S.place !== p) return;
    const r = routes[0];
    btn.insertAdjacentHTML('beforeend', `<span class="eta">· ${fmtDur(r.duration)}</span>`);
    $('#placeDist').textContent = `${MODES[mode].icon} ${fmtDur(r.duration)} · ${fmtDist(r.distance)} yol · varış ${fmtClock(new Date(Date.now() + r.duration * 1000))}`;
  } catch {}
}
function updateFavBtn() {
  if (!S.place) return;
  const f = store.isFavorite(S.place);
  $('#btnFav').textContent = f ? '★ Kaydedildi' : '☆ Kaydet';
  $('#btnFav').classList.toggle('on', f);
}
function clearPlace() {
  S.place = null;
  if (placeMarker) { map.removeLayer(placeMarker); placeMarker = null; }
}
function setupPlaceView() {
  $('#btnDirections').addEventListener('click', () => openRoutePlanner(null, S.place));
  $('#btnGoNow').addEventListener('click', async () => {
    voiceNav.unlock();
    openRoutePlanner(null, S.place);
    const ok = await computeRoutes();
    if (ok) startNavigation(false);
  });
  $('#btnFav').addEventListener('click', () => {
    const on = store.toggleFavorite(S.place);
    updateFavBtn();
    toast(on ? 'Favorilere eklendi' : 'Favorilerden çıkarıldı', 'ok');
  });
  $('#btnSetHome').addEventListener('click', () => { store.setPlace('home', S.place); toast('Ev adresi kaydedildi', 'ok'); });
  $('#btnSetWork').addEventListener('click', () => { store.setPlace('work', S.place); toast('İş adresi kaydedildi', 'ok'); });
  $('#btnSharePlace').addEventListener('click', () => sharePoint(S.place, S.place.name));
  $('#btnNearbyHere').addEventListener('click', () => {
    S.poiAt = { lat: S.place.lat, lon: S.place.lon };
    toast('Yukarıdaki kategorilerden birini seçin');
    $('#chips').scrollIntoView?.({ behavior: 'smooth' });
  });
}

// ------------------------------------------------------------------ rota
function openRoutePlanner(from = null, to = null) {
  if (from !== undefined) S.from = from;
  if (to) S.to = to;
  $('#fromInput').value = S.from ? S.from.name : (geo.last() ? 'Konumum' : '');
  $('#toInput').value = S.to ? S.to.name : '';
  renderModes();
  showView('route', 'half');
  if (!S.to) setTimeout(() => $('#toInput').focus(), 200);
  else computeRoutes();
}

function renderModes() {
  const cur = store.settings().mode;
  $('#modes').innerHTML = Object.entries(MODES).map(([k, m]) =>
    `<button class="mode ${k === cur ? 'active' : ''}" data-m="${k}"><span class="m-ico">${m.icon}</span>${m.label}</button>`).join('');
  $$('#modes .mode').forEach((b) => b.addEventListener('click', () => {
    store.setSetting('mode', b.dataset.m);
    renderModes();
    computeRoutes();
  }));
  const st = store.settings();
  $('#optTolls').checked = st.avoidTolls;
  $('#optMotorways').checked = st.avoidMotorways;
  $('#optFerries').checked = st.avoidFerries;
  $('#routeOpts').hidden = !['car', 'moto'].includes(cur);
}

function setupRouteView() {
  $('#btnSwap').addEventListener('click', () => {
    const f = S.from || myPos();
    const t = S.to;
    S.from = t; S.to = f && f.mine ? { ...f, name: 'Konumum (sabit)' } : f;
    $('#fromInput').value = S.from ? S.from.name : 'Konumum';
    $('#toInput').value = S.to ? S.to.name : '';
    computeRoutes();
  });
  for (const [id, key] of [['optTolls', 'avoidTolls'], ['optMotorways', 'avoidMotorways'], ['optFerries', 'avoidFerries']]) {
    $('#' + id).addEventListener('change', (e) => { store.setSetting(key, e.target.checked); computeRoutes(); });
  }
  $('#btnStart').addEventListener('click', () => { voiceNav.unlock(); startNavigation(false); });
  $('#btnSim').addEventListener('click', () => { voiceNav.unlock(); startNavigation(true); });
  $('#btnShareRoute').addEventListener('click', shareRoute);
}

let routeReq = 0;
async function computeRoutes() {
  setFollow(false);
  const from = S.from || myPos();
  const to = S.to;
  const status = $('#routeStatus');
  $('#routeList').innerHTML = '';
  $('#routeActions').hidden = true;
  $('#btnAlong').hidden = true;
  $('#stepsBox').hidden = true;
  clearRouteLayers();
  if (!to) { status.textContent = 'Varış noktası seçin.'; status.className = 'route-status'; return false; }
  if (!from) {
    status.innerHTML = 'Başlangıç konumu yok. Konum izni verin veya başlangıç noktasını yazın / haritadan seçin.';
    status.className = 'route-status err';
    return false;
  }
  drawEndpoints(from, to);
  const mode = store.settings().mode;
  if (mode === 'transit') {
    status.innerHTML = `Ücretsiz açık bir toplu taşıma rota servisi Türkiye için bulunmuyor; sahte sefer göstermiyoruz.
      <div class="actions"><a class="btn primary" target="_blank" rel="noopener" href="${transitLink(from, to)}">🚌 Toplu taşıma rotasını aç</a></div>`;
    status.className = 'route-status';
    fitBounds([[from.lat, from.lon], [to.lat, to.lon]]);
    return false;
  }
  if (!navigator.onLine) { status.textContent = 'Rota hesaplamak için internet bağlantısı gerekli.'; status.className = 'route-status err'; return false; }
  const id = ++routeReq;
  status.innerHTML = '<span class="spinner"></span>Rota hesaplanıyor…';
  status.className = 'route-status';
  const st = store.settings();
  try {
    const { routes, excludeIgnored } = await getRoutes(from, to, mode, { ...st, via: S.stops });
    if (id !== routeReq) return false;
    S.routes = routes;
    S.sel = 0;
    status.textContent = excludeIgnored ? 'Not: Rota sunucusu seçilen kaçınma tercihini desteklemedi; standart rota gösteriliyor.' : (mode === 'moto' ? 'Motosiklet için otomobil yol ağı kullanılır.' : '');
    status.className = 'route-status';
    drawRoutes();
    renderRouteList();
    $('#routeActions').hidden = false;
    $('#btnAlong').hidden = false;
    return true;
  } catch (e) {
    if (id !== routeReq) return false;
    console.error(e);
    status.textContent = e.code === 'NoRoute' ? 'Bu iki nokta arasında rota bulunamadı.' : e.name === 'AbortError' ? 'Rota servisi zaman aşımına uğradı. Tekrar deneyin.' : `Rota alınamadı (${e.message}).`;
    status.className = 'route-status err';
    return false;
  }
}

function drawEndpoints(from, to) {
  if (fromMarker) map.removeLayer(fromMarker);
  if (toMarker) map.removeLayer(toMarker);
  if (placeMarker) { map.removeLayer(placeMarker); placeMarker = null; }
  fromMarker = from.mine && !S.from ? null : L.marker([from.lat, from.lon], { icon: pinIcon('start') }).addTo(map);
  toMarker = L.marker([to.lat, to.lon], { icon: pinIcon('end') }).addTo(map);
  drawStopMarkers();
}
function drawStopMarkers() {
  stopMarkers.forEach((m) => map.removeLayer(m));
  stopMarkers = S.stops.map((p, i) => L.marker([p.lat, p.lon], { icon: pinIcon('stop') }).bindTooltip(`${i + 1}. durak: ${p.name}`).addTo(map));
}

// ------------------------------------------------------------------ ara duraklar
function renderStops() {
  $('#stopRows').innerHTML = S.stops.map((p, i) => `<div class="od-row stop-row"><span class="dot stop"></span><input value="${esc(p.name)}" readonly aria-label="${i + 1}. ara durak" /><button class="rm" data-rm="${i}" aria-label="Durağı kaldır">✕</button></div>`).join('');
  $$('#stopRows [data-rm]').forEach((b) => b.addEventListener('click', () => {
    S.stops.splice(+b.dataset.rm, 1);
    renderStops();
    computeRoutes();
  }));
  $('#btnAddStop').hidden = S.stops.length >= 5;
}
// Durakları seçili rota üzerindeki sırasına göre diz
function alongOf(route, p) {
  let best = { d: Infinity, a: Infinity };
  for (let i = 0; i < route.coords.length - 1; i++) {
    const s = nearestOnSegment([p.lat, p.lon], route.coords[i], route.coords[i + 1]);
    const d = haversine([p.lat, p.lon], s.point);
    if (d < best.d) best = { d, a: route.cum[i] };
  }
  return best.a;
}
function addStop(p) {
  S.stops.push({ name: p.name, lat: p.lat, lon: p.lon, addr: p.addr || '' });
  const r = S.routes[S.sel] || navigator_?.route;
  if (r && S.stops.length > 1) S.stops.sort((a, b) => alongOf(r, a) - alongOf(r, b));
  $('#stopAddRow').hidden = true;
  $('#stopInput').value = '';
  renderStops();
  if (S.navigating) rerouteWithStops();
  else computeRoutes();
}
async function rerouteWithStops() {
  const l = S.sim ? null : geo.last();
  const r0 = navigator_.route;
  const here = l ? { lat: l.lat, lon: l.lon } : (() => { const i = navigator_.segIdx || 0; return { lat: r0.coords[i][0], lon: r0.coords[i][1] }; })();
  try {
    const { routes } = await getRoutes(here, S.to, store.settings().mode, { ...store.settings(), noAlternatives: true, via: S.stops, bearing: l?.heading });
    if (!S.navigating) return;
    S.routes = [routes[0]]; S.sel = 0;
    drawRoutes(); drawStopMarkers();
    navigator_.replaceRoute(routes[0]);
    loadCameras(routes[0]);
    voiceNav.say(store.settings().voicePack === 'sapsik' ? 'Tamam tatlım, durağı ekledim. Rota güncellendi.' : 'Ara durak eklendi. Rota güncellendi.', { priority: true });
    toast('Ara durak eklendi', 'ok');
  } catch (e) {
    S.stops.shift();
    toast('Durak eklenemedi: ' + e.message, 'err');
  }
}
function onViaReached(step) {
  const i = step.viaIndex ?? 0;
  const p = S.stops[0];
  S.stops.shift();
  drawStopMarkers(); renderStops();
  toast(`📍 Ara durak: ${p?.name || step.viaName}`, 'ok', 4000);
}

// ------------------------------------------------------------------ yol üstünde ara
const ALONG_CATS = ['fuel', 'charging', 'restaurant', 'cafe', 'pharmacy', 'parking', 'market', 'atm'];
function openAlong() {
  const nav = S.navigating;
  const route = nav ? navigator_.route : S.routes[S.sel];
  if (!route) return toast('Önce bir rota hesaplayın', 'err');
  const fromAlong = nav ? navigator_.along : 0;
  openModal(`<h2>Yol üstünde ara</h2><p class="muted small">Rotanızın önümüzdeki 40 km’sinde, yoldan en fazla ~300 m sapmayla</p>
    <div class="along-cats">${ALONG_CATS.map((id) => { const c = POI_CATS.find((x) => x.id === id); return `<button class="chip" data-c="${id}">${c.emoji} ${c.label}</button>`; }).join('')}</div>
    <ul class="list along-list" id="alongList"><li class="empty">Bir kategori seçin</li></ul>`);
  const load = async (id) => {
    $$('.along-cats .chip').forEach((b) => b.classList.toggle('active', b.dataset.c === id));
    const list = $('#alongList');
    list.innerHTML = '<li class="empty">Aranıyor…</li>';
    try {
      const items = await poisAlongRoute(route, POI_CATS.find((x) => x.id === id), fromAlong, 40000);
      if (!$('#alongList')) return;
      list.innerHTML = items.length ? items.map((p, i) => `<li data-i="${i}"><span class="li-ico">${p.emoji}</span>
        <span class="li-main"><div class="li-name">${esc(p.name)}</div><div class="li-sub">${fmtDist(p.ahead)} ileride · yoldan ${fmtDist(p.off)}${p.hours ? ' · ' + esc(p.hours) : ''}</div></span>
        <span class="li-side"><button class="btn primary" data-add="${i}">Ekle</button></span></li>`).join('') : '<li class="empty">Bu kategoride rota üstünde yer bulunamadı</li>';
      $$('#alongList [data-add]').forEach((b) => b.addEventListener('click', (e) => {
        e.stopPropagation();
        const p = items[+b.dataset.add];
        closeModal();
        addStop(p);
      }));
      $$('#alongList li[data-i]').forEach((li) => li.addEventListener('click', () => {
        const p = items[+li.dataset.i];
        if (!nav) { closeModal(); map.setView([p.lat, p.lon], 17); }
      }));
    } catch (e) {
      list.innerHTML = `<li class="empty">${esc(e.message)}</li>`;
    }
  };
  $$('.along-cats .chip').forEach((b) => b.addEventListener('click', () => load(b.dataset.c)));
  load('fuel');
}

// ------------------------------------------------------------------ park yeri
function renderParking() {
  parkLayer.clearLayers();
  const p = store.get().parking;
  if (p) L.marker([p.lat, p.lon], { icon: emojiIcon('🚗'), zIndexOffset: 500 }).bindTooltip('Park yerim').addTo(parkLayer);
}
function saveParking(lat, lon, quiet = false) {
  store.setPlace('parking', { name: 'Park yerim', lat, lon, addr: new Date().toLocaleString('tr-TR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) + ' tarihinde kaydedildi' });
  renderParking();
  if (!quiet) toast('🅿️ Park yeri kaydedildi', 'ok');
}
function openParking() {
  const p = store.get().parking;
  if (!p) return toast('Kayıtlı park yeri yok. Arabanın yanındayken “Buraya park ettim”e dokunun.', 'info', 4500);
  const me = myPos();
  openModal(`<div class="trip-head">🚗</div><h2 style="text-align:center">Park yerim</h2>
    <p class="muted small" style="text-align:center">${esc(p.addr || '')}${me ? ` · ${fmtDist(haversine([me.lat, me.lon], [p.lat, p.lon]))} uzakta` : ''}</p>
    <div class="actions"><button class="btn primary" id="pkWalk">🚶 Yürüyerek git</button><button class="btn" id="pkShow">Haritada göster</button></div>
    <div class="actions"><button class="btn" id="pkDel" style="flex:1">Park yerini sil</button></div>`);
  $('#pkWalk').addEventListener('click', () => { closeModal(); store.setSetting('mode', 'foot'); openRoutePlanner(null, { ...p }); });
  $('#pkShow').addEventListener('click', () => { closeModal(); map.setView([p.lat, p.lon], 18); setSheet('peek'); });
  $('#pkDel').addEventListener('click', () => { store.setPlace('parking', null); renderParking(); closeModal(); toast('Park yeri silindi'); });
}

// ------------------------------------------------------------------ yolculuk özeti
function tripTrack(u) {
  const t = S.trip; if (!t) return;
  const p = [u.fix.lat, u.fix.lon];
  if (t.last && !u.weak) { const d = haversine(t.last, p); if (d < 500) t.dist += d; }
  if (!u.weak) t.last = p;
  if (u.speedKmh != null && !u.estimated && u.speedKmh < 250) t.max = Math.max(t.max, u.speedKmh);
}
function showTripSummary() {
  const t = S.trip; if (!t) return;
  const sec = (Date.now() - t.start) / 1000;
  if (sec < 60 || t.dist < 200) return;
  const avg = (t.dist / 1000) / (sec / 3600);
  const car = ['car', 'moto'].includes(t.mode);
  openModal(`<div class="trip-head">🏁</div><h2 style="text-align:center">Yolculuk tamamlandı</h2>
    <p class="muted small" style="text-align:center">${esc(t.to || '')}</p>
    <div class="trip-grid">
      <div><b>${fmtDur(sec)}</b><small>süre</small></div>
      <div><b>${fmtDist(t.dist)}</b><small>mesafe</small></div>
      <div><b>${Math.round(avg)} km/s</b><small>ortalama hız</small></div>
      <div><b>${Math.round(t.max)} km/s</b><small>en yüksek hız</small></div>
      ${car ? `<div style="grid-column:1/-1"><b>~${Math.round(fuelCost(t.dist))} ₺</b><small>tahmini yakıt (${store.settings().fuelConsumption} L/100 km, ${store.settings().fuelPrice} ₺/L)</small></div>` : ''}
    </div>
    ${t.parked ? '<p class="muted small" style="text-align:center">🅿️ Park yerin kaydedildi — Keşfet › “Arabam nerede?”</p>' : ''}
    <div class="actions"><button class="btn primary" id="tripOk">Tamam</button></div>`);
  $('#tripOk').addEventListener('click', closeModal);
}

function routeColor(sel) {
  const css = getComputedStyle(document.documentElement);
  return sel ? css.getPropertyValue('--route').trim() : css.getPropertyValue('--route-alt').trim();
}

function drawRoutes() {
  clearRouteLayers();
  S.routes.forEach((r, i) => {
    if (i === S.sel) return;
    const l = L.polyline(r.coords, { color: routeColor(false), weight: 7, opacity: .75, lineCap: 'round' }).addTo(map);
    l.on('click', (e) => { L.DomEvent.stop(e); selectRoute(i); });
    routeLayers.push(l);
  });
  const r = S.routes[S.sel];
  const casing = L.polyline(r.coords, { color: '#0a2a6b', weight: 11, opacity: .55, lineCap: 'round' }).addTo(map);
  const main = L.polyline(r.coords, { color: routeColor(true), weight: 7, opacity: 1, lineCap: 'round' }).addTo(map);
  routeLayers.push(casing, main);
  // Dönüş noktaları
  turnLayer.clearLayers();
  r.steps.forEach((s, k) => {
    if (k === 0 || s.maneuver.type === 'arrive') return;
    if (['new name', 'continue'].includes(s.maneuver.type) && (s.maneuver.modifier || 'straight') === 'straight') return;
    L.circleMarker([s.maneuver.location[1], s.maneuver.location[0]], { radius: 5, color: routeColor(true), weight: 3, fillColor: '#fff', fillOpacity: 1 })
      .bindTooltip(instructionText(s), { direction: 'top' })
      .addTo(turnLayer);
  });
  if (!S.navigating) fitBounds(r.coords);
}

function fitBounds(coords) {
  const desk = innerWidth >= 900;
  map.fitBounds(L.latLngBounds(coords), {
    paddingTopLeft: desk ? [520, 60] : [30, 150],
    paddingBottomRight: desk ? [80, 60] : [30, innerHeight * 0.5],
    maxZoom: 17,
  });
}

function selectRoute(i) {
  S.sel = i;
  drawRoutes();
  renderRouteList();
}

function fuelCost(m) {
  const st = store.settings();
  return (m / 1000) * (st.fuelConsumption / 100) * st.fuelPrice;
}

function renderRouteList() {
  const mode = store.settings().mode;
  const fastest = Math.min(...S.routes.map((r) => r.duration));
  $('#routeList').innerHTML = S.routes.map((r, i) => {
    const eta = new Date(Date.now() + r.duration * 1000);
    const diff = r.duration - fastest;
    const showFuel = mode === 'car' || mode === 'moto';
    return `<li class="route-card ${i === S.sel ? 'sel' : ''}" data-i="${i}">
      <div class="rc-top"><span class="rc-time ${i === 0 ? 'fast' : ''}">${fmtDur(r.duration)}</span><span class="rc-dist">${fmtDist(r.distance)}</span></div>
      <div class="rc-sub">Varış ${fmtClock(eta)}${diff > 60 ? ` · +${fmtDur(diff)}` : ''}${r.summary ? ' · ' + esc(r.summary) : ''}</div>
      <div class="rc-tags">${r.tags.map((t) => `<span class="tag ${t === 'En hızlı' ? 'green' : ''}">${t}</span>`).join('')}
        ${showFuel ? `<span class="tag gray">⛽ ~${Math.round(fuelCost(r.distance))} ₺</span>` : ''}
        <span class="tag gray">Trafik verisi yok</span></div>
    </li>`;
  }).join('');
  $$('#routeList .route-card').forEach((c) => c.addEventListener('click', () => selectRoute(+c.dataset.i)));
  // Adımlar
  const r = S.routes[S.sel];
  $('#stepsBox').hidden = false;
  $('#stepList').innerHTML = r.steps.map((s, k) => `<li data-k="${k}"><span class="si">${maneuverIcon(s)}</span><span>${esc(instructionText(s))}</span><span class="sd">${s.distance ? fmtDist(s.distance) : ''}</span></li>`).join('');
  $$('#stepList li').forEach((li) => li.addEventListener('click', () => {
    const s = r.steps[+li.dataset.k];
    map.setView([s.maneuver.location[1], s.maneuver.location[0]], 17);
    if (innerWidth < 900) setSheet('peek');
  }));
}

function clearRouteLayers() {
  routeLayers.forEach((l) => map.removeLayer(l));
  routeLayers = [];
  turnLayer?.clearLayers();
}
function clearRoute(keepEnds = false) {
  clearRouteLayers();
  S.routes = [];
  if (!keepEnds) { S.to = null; S.from = null; S.stops = []; renderStops(); }
  stopMarkers.forEach((m) => map.removeLayer(m)); stopMarkers = [];
  if (fromMarker) { map.removeLayer(fromMarker); fromMarker = null; }
  if (toMarker) { map.removeLayer(toMarker); toMarker = null; }
}

// ------------------------------------------------------------------ navigasyon
async function startNavigation(simulated) {
  const r = S.routes[S.sel];
  if (!r) return toast('Önce bir rota hesaplayın', 'err');
  if (!simulated && (!geo.last() || geo.last().manual)) {
    if (geo.status() === 'denied') {
      toast('Gerçek navigasyon için GPS izni gerekli. Simülasyonla rotayı izleyebilirsiniz.', 'err', 5000);
      return;
    }
    geo.start();
  }
  S.navigating = true;
  S.follow = true;
  geo.enableCompass();
  $('#installTip').hidden = true;
  $('#btnAreaSearch').hidden = true;
  document.body.classList.add('navigating');
  $('#navUI').hidden = false;
  $('#simBadge').hidden = !simulated;
  $('#navRecenter').hidden = true;
  map.closePopup();
  clearPOI();
  // Alternatifleri gizle, sadece seçilen rotayı göster
  S.routes = [r]; S.sel = 0; drawRoutes();
  S.trip = { start: Date.now(), dist: 0, max: 0, last: null, mode: r.mode, to: S.to.name, sim: simulated };
  navigator_.start(r, S.to, { simulated });
  navigator_.setReports(reportsSvc.list());
  updateMuteIco();
  requestWakeLock();
  if (store.settings().arriveNotify && 'Notification' in window && Notification.permission === 'default') {
    Notification.requestPermission().catch(() => {});
  }
  store.addHistory({
    from: (S.from || { name: 'Konumum' }).name, to: S.to.name,
    toLat: S.to.lat, toLon: S.to.lon, mode: r.mode, dist: r.distance, dur: r.duration,
  });
  map.setZoom(17);
  startTunnelWatch();
  loadCameras(r);
  if (store.settings().navRotate !== false) rotationOn();
  updateRotBtn();
  if (simulated) runSimulation(r);
  else if (geo.last()) navigator_.feed(geo.last());
}

// GPS kesilirse (tünel) tahmini konumla devam et
let tunnelTimer = null;
function startTunnelWatch() {
  clearInterval(tunnelTimer);
  let lastTick = Date.now();
  tunnelTimer = setInterval(() => {
    const now = Date.now();
    const dt = (now - lastTick) / 1000;
    lastTick = now;
    if (!S.navigating || S.sim) return;
    const l = geo.last();
    const noSignal = geo.lastFixAge() > 3000 || (l && l.acc > 60);
    if (!noSignal) return;
    const fix = navigator_.deadReckon(Math.min(dt, 2));
    if (fix) updateUserMarker(fix.lat, fix.lon, 0, fix.heading, true);
    else $('#tunnelBadge').hidden = true;
  }, 1000);
}

function stopNavigation(arrived = false) {
  S.navigating = false;
  clearInterval(tunnelTimer);
  $('#tunnelBadge').hidden = true;
  rotationOff();
  camLayer.clearLayers();
  $('#camChip').hidden = true; $('#nbLanes').hidden = true;
  document.body.classList.remove('has-lanes');
  if (S.sim) { clearInterval(S.sim); S.sim = null; }
  navigator_.stop();
  document.body.classList.remove('navigating');
  $('#navUI').hidden = true;
  $('#navAlert').hidden = true;
  releaseWakeLock();
  if (navTrail) { map.removeLayer(navTrail); navTrail = null; }
  const l = geo.last();
  if (l) drawMe(l);
  if (arrived) { clearRoute(); showView('explore', 'peek'); }
  else { showView('route', 'half'); if (S.routes[0]) fitBounds(S.routes[0].coords); }
}

function runSimulation(r) {
  let along = 0;
  const speed = { car: 16, moto: 16, bike: 5, foot: 1.6 }[r.mode] || 14; // m/s
  let lastPt = r.coords[0];
  S.sim = setInterval(() => {
    along += speed;
    if (along >= r.distance) along = r.distance;
    // along konumundaki noktayı bul
    let i = r.cum.findIndex((c) => c > along);
    if (i < 0) i = r.coords.length - 1;
    const a = r.coords[Math.max(0, i - 1)], b = r.coords[i];
    const segLen = (r.cum[i] - r.cum[Math.max(0, i - 1)]) || 1;
    const t = Math.min(1, Math.max(0, (along - r.cum[Math.max(0, i - 1)]) / segLen));
    const pt = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    const hd = bearingOf(lastPt, pt);
    lastPt = pt;
    const fix = { lat: pt[0], lon: pt[1], acc: 5, speed, heading: hd, t: Date.now(), sim: true };
    updateUserMarker(fix.lat, fix.lon, 0, hd, true);
    navigator_.feed(fix);
    if (along >= r.distance && S.navigating) navigator_.feed({ ...fix, lat: S.to.lat, lon: S.to.lon });
  }, 1000);
}
function bearingOf(a, b) {
  const toR = Math.PI / 180;
  const y = Math.sin((b[1] - a[1]) * toR) * Math.cos(b[0] * toR);
  const x = Math.cos(a[0] * toR) * Math.sin(b[0] * toR) - Math.sin(a[0] * toR) * Math.cos(b[0] * toR) * Math.cos((b[1] - a[1]) * toR);
  return ((Math.atan2(y, x) / toR) + 360) % 360;
}

function onNavUpdate(u) {
  $('#nbIcon').innerHTML = maneuverIcon(u.next);
  $('#nbDist').textContent = u.next.maneuver.type === 'arrive' && !u.next.via ? fmtDist(u.remaining) : fmtDist(u.distToNext);
  $('#nbInstr').textContent = instructionText(u.next);
  $('#navBanner').classList.toggle('off', u.offRoute > 60 && !S.sim && !u.weak);
  $('#tunnelBadge').hidden = !u.estimated;
  tripTrack(u);
  if (u.after && !u.after.viaDepart && !u.next.via && u.after.along - u.next.along < 300) {
    $('#nbThen').hidden = false;
    $('#nbThen').innerHTML = `Sonra ${maneuverIcon(u.after)}`;
  } else $('#nbThen').hidden = true;

  // Dönüşe geri sayım çubuğu
  const prevAlong = navigator_.route?.steps[u.nextIdx - 1]?.along || 0;
  const base = Math.max(50, Math.min(u.next.along - prevAlong, 800));
  $('#nbBar').style.width = `${Math.max(0, Math.min(1, 1 - u.distToNext / base)) * 100}%`;
  // Şeritler
  const lanes = u.distToNext < 1500 && u.next.maneuver.type !== 'arrive' ? lanesHTML(u.next) : '';
  $('#nbLanes').innerHTML = lanes;
  $('#nbLanes').hidden = !lanes;
  document.body.classList.toggle('has-lanes', !!lanes);
  // Radar
  if (u.camera && u.camera.dist <= 1000) {
    $('#camChip').hidden = false;
    $('#camDist').textContent = fmtDist(u.camera.dist);
    const lim = u.camera.limit || u.speedLimit;
    $('#camLimit').textContent = lim ? ` · ${lim}` : '';
  } else $('#camChip').hidden = true;

  $('#navEta').textContent = fmtClock(new Date(Date.now() + u.remainingTime * 1000));
  $('#navTime').textContent = fmtDur(u.remainingTime);
  $('#navDist').textContent = fmtDist(u.remaining);
  $('#spdVal').textContent = u.speedKmh != null ? Math.round(u.speedKmh) : '–';
  $('#spdLimit').hidden = !u.speedLimit;
  $('#spdLimitVal').textContent = u.speedLimit || '';
  $('#speedo').classList.toggle('over', !!u.overSpeed);
  if (u.alert) {
    const a = $('#navAlert');
    a.textContent = u.alert; a.hidden = false;
    clearTimeout(a._t); a._t = setTimeout(() => (a.hidden = true), 6000);
  }
  if (!S.follow && Date.now() - S.interactAt > 12000) resumeFollow();
  if (S.follow) {
    const ll = u.fix.lat != null ? [u.fix.lat, u.fix.lon] : u.snapped;
    // Kullanıcıyı ekranın alt kısmında tut (ileriyi daha çok göster)
    const z = u.speedKmh > 80 ? 15 : u.speedKmh > 40 ? 16 : 17;
    const off = innerHeight * 0.2;
    let shift = [0, -off];
    if (mapRotation.on()) {
      const fixHd = u.fix.heading != null && (u.speedKmh == null || u.speedKmh > 4) ? u.fix.heading : null;
      if (fixHd != null) mapRotation.setHeading(map, fixHd);
      const h = (mapRotation.heading() * Math.PI) / 180;
      shift = [Math.sin(h) * off, -Math.cos(h) * off];
    }
    const pt = map.project(ll, z).add(shift);
    map.setView(map.unproject(pt, z), z, { animate: true, duration: .8 });
  }
}

function rotationOn() {
  if (innerWidth >= 900) return; // masaüstünde yan panel varken döndürme yok
  mapRotation.enable(map);
  map.dragging.disable();
  S.rotPaused = false;
}
function rotationOff() {
  mapRotation.disable(map);
  map.dragging.enable();
}
function updateRotBtn() {
  const on = store.settings().navRotate !== false;
  $('#navRotate').classList.toggle('on', on);
  $('#rotIco').textContent = on ? '🧭' : 'N';
}
function resumeFollow() {
  S.follow = true;
  $('#navRecenter').hidden = true;
  if (S.rotPaused && store.settings().navRotate !== false) rotationOn();
}
let camReq = 0;
async function loadCameras(route) {
  const id = ++camReq;
  camLayer.clearLayers();
  if (route.mode === 'foot' || route.mode === 'bike') return;
  try {
    const cams = await camerasOnRoute(route);
    if (id !== camReq || !S.navigating) return;
    navigator_.setCameras(cams);
    cams.forEach((c) => L.marker([c.lat, c.lon], { icon: emojiIcon('📸', 'cam-pin'), interactive: false }).addTo(camLayer));
    if (cams.length) toast(`Rotada ${cams.length} hız radarı var 📸`, 'info', 3500);
  } catch (e) {
    console.warn('Radar verisi alınamadı', e);
  }
}
addEventListener('resize', () => {
  if (S.navigating && mapRotation.on()) { rotationOff(); rotationOn(); }
});

async function doReroute(fix) {
  if (S.sim) return;
  try {
    const mode = store.settings().mode;
    const { routes } = await getRoutes({ lat: fix.lat, lon: fix.lon }, S.to, mode, { ...store.settings(), noAlternatives: true, bearing: fix.heading, via: S.stops });
    if (!S.navigating) return;
    S.routes = [routes[0]]; S.sel = 0;
    drawRoutes();
    navigator_.replaceRoute(routes[0]);
    loadCameras(routes[0]);
    toast('Yeni rota oluşturuldu', 'ok');
  } catch (e) {
    navigator_.rerouting = false;
    toast('Yeni rota alınamadı, tekrar denenecek', 'err');
  }
}

function onApproach(rem) {
  if (!store.settings().arriveNotify) return;
  toast(`Varış noktasına ${fmtDist(rem)} kaldı`, 'ok');
  if ('Notification' in window && Notification.permission === 'granted' && document.visibilityState !== 'visible') {
    try { new Notification('ROTA NAVİ', { body: `${S.to.name} — ${fmtDist(rem)} kaldı`, icon: 'icons/icon-192.png' }); } catch {}
  }
  if (navigator.vibrate) navigator.vibrate([120, 80, 120]);
}

function onArrive() {
  const l = geo.last();
  if (S.trip && !S.trip.sim && ['car', 'moto'].includes(S.trip.mode) && l && !l.manual) {
    saveParking(l.lat, l.lon, true);
    S.trip.parked = true;
  }
  setTimeout(showTripSummary, 2600);
  toast(`🏁 Varış noktanıza ulaştınız: ${S.to?.name || ''}`, 'ok', 5000);
  if ('Notification' in window && Notification.permission === 'granted' && document.visibilityState !== 'visible') {
    try { new Notification('ROTA NAVİ', { body: 'Varış noktanıza ulaştınız.', icon: 'icons/icon-192.png' }); } catch {}
  }
  setTimeout(() => stopNavigation(true), 2500);
}

function setupNavUI() {
  $('#navEnd').addEventListener('click', () => stopNavigation(false));
  $('#navRecenter').addEventListener('click', () => { resumeFollow(); const l = S.sim ? null : geo.last(); if (l && !mapRotation.on()) map.setView([l.lat, l.lon], 17); });
  $('#navRotate').addEventListener('click', () => {
    const on = store.settings().navRotate === false;
    store.setSetting('navRotate', on);
    if (on) rotationOn(); else rotationOff();
    updateRotBtn();
    toast(on ? 'Harita gidiş yönüne dönüyor' : 'Kuzey yukarı');
  });
  $('#navMute').addEventListener('click', () => {
    store.setSetting('voice', !store.settings().voice);
    if (!store.settings().voice) voiceNav.stop();
    updateMuteIco();
    toast(store.settings().voice ? 'Sesli yönlendirme açık' : 'Ses kapalı');
  });
  $('#navOverview').addEventListener('click', () => {
    S.follow = false; S.interactAt = Date.now(); $('#navRecenter').hidden = false;
    if (mapRotation.on()) { rotationOff(); S.rotPaused = true; }
    if (S.routes[0]) map.fitBounds(L.latLngBounds(S.routes[0].coords), { padding: [60, 160] });
  });
  $('#navShare').addEventListener('click', shareRoute);
  $('#navReport').addEventListener('click', () => {
    const l = S.sim ? null : geo.last();
    openModal(`<h2>Hızlı bildirim</h2><p class="muted small">Bulunduğunuz konuma eklenir.</p><div class="report-grid">${reportButtons()}</div>`);
    bindReportButtons($('#modalBody'), () => l ? { lat: l.lat, lon: l.lon } : null, true);
  });
}
function updateMuteIco() { $('#muteIco').textContent = store.settings().voice ? '🔊' : '🔇'; }

async function requestWakeLock() {
  try { if ('wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen'); } catch {}
}
function releaseWakeLock() { try { wakeLock?.release(); } catch {} wakeLock = null; }

// ------------------------------------------------------------------ yakındaki yerler
function setupChips() {
  $('#chips').innerHTML = POI_CATS.map((c) => `<button class="chip" data-c="${c.id}"><span>${c.emoji}</span>${c.label}</button>`).join('');
  $$('#chips .chip').forEach((b) => b.addEventListener('click', () => {
    if (S.poiCat === b.dataset.c) { clearPOI(); showView('explore', 'peek'); return; }
    loadPOI(b.dataset.c);
  }));
}

async function loadPOI(cat, at) {
  const c = POI_CATS.find((x) => x.id === cat);
  S.poiCat = cat;
  $$('#chips .chip').forEach((b) => b.classList.toggle('active', b.dataset.c === cat));
  const center = at || S.poiAt || (map.getZoom() >= 13 ? centerPos() : myPos() || centerPos());
  S.poiAt = null;
  $('#btnAreaSearch').hidden = true;
  showView('poi', 'half');
  $('#poiTitle').textContent = `${c.emoji} ${c.label}`;
  $('#poiSub').textContent = 'Aranıyor…';
  $('#poiList').innerHTML = '';
  poiLayer.clearLayers();
  try {
    let items = await findPOIs(cat, center.lat, center.lon, 3000);
    if (items.length < 3) items = await findPOIs(cat, center.lat, center.lon, 10000);
    if (S.poiCat !== cat) return;
    const me = myPos();
    $('#poiSub').textContent = items.length ? `${items.length} sonuç · OpenStreetMap verisi` : 'Bu bölgede kayıtlı yer bulunamadı';
    items.forEach((p) => {
      const m = L.marker([p.lat, p.lon], { icon: emojiIcon(p.emoji) }).addTo(poiLayer);
      m.on('click', () => openPlace({ ...p, type: c.label }));
    });
    $('#poiList').innerHTML = items.slice(0, 40).map((p, i) => `<li data-i="${i}">
      <span class="li-ico">${p.emoji}</span>
      <span class="li-main"><div class="li-name">${esc(p.name)}</div><div class="li-sub">${esc([p.extra, p.addr].filter(Boolean).join(' · ') || c.label)}</div></span>
      <span class="li-side">${fmtDist(me ? haversine([me.lat, me.lon], [p.lat, p.lon]) : p.dist)}</span></li>`).join('') || '';
    $$('#poiList li').forEach((li) => li.addEventListener('click', () => openPlace({ ...items[+li.dataset.i], type: c.label })));
    if (items.length) map.fitBounds(L.latLngBounds(items.slice(0, 15).map((p) => [p.lat, p.lon]).concat([[center.lat, center.lon]])), {
      paddingTopLeft: innerWidth >= 900 ? [520, 80] : [30, 160], paddingBottomRight: innerWidth >= 900 ? [80, 40] : [30, innerHeight * 0.5], maxZoom: 16,
    });
  } catch (e) {
    $('#poiSub').textContent = `Yerler yüklenemedi: ${e.message || 'bağlantı hatası'}`;
  }
}
function clearPOI() {
  S.poiCat = null;
  $('#btnAreaSearch').hidden = true;
  poiLayer?.clearLayers();
  $$('#chips .chip').forEach((b) => b.classList.remove('active'));
}

// ------------------------------------------------------------------ keşfet / kayıtlı
function setupExplore() {
  const goPlace = (kind) => {
    const p = store.get()[kind];
    if (p) openRoutePlanner(null, { ...p, name: kind === 'home' ? 'Ev' : 'İş' });
    else { toast(`${kind === 'home' ? 'Ev' : 'İş'} adresi için bir yer arayıp “${kind === 'home' ? 'Ev' : 'İş'} yap”a dokunun`); $('#searchInput').focus(); }
  };
  $('#qHome').addEventListener('click', () => goPlace('home'));
  $('#qWork').addEventListener('click', () => goPlace('work'));
  $('#sHome').addEventListener('click', () => goPlace('home'));
  $('#sWork').addEventListener('click', () => goPlace('work'));
  $('#qRoute').addEventListener('click', () => openRoutePlanner());
  $('#qFuel').addEventListener('click', () => loadPOI('fuel', myPos() || centerPos()));
  $('#btnClearRecents').addEventListener('click', () => store.clearRecents());
  $('#btnClearHistory').addEventListener('click', () => store.clearHistory());
  $('#tShareLoc').addEventListener('click', () => {
    const p = myPos();
    if (!p) return toast('Önce konumunuz alınmalı', 'err');
    sharePoint(p, 'Konumum');
  });
  $('#tMeasure').addEventListener('click', startMeasure);
  $('#tOffline').addEventListener('click', saveOfflineArea);
  $('#tFuelCalc').addEventListener('click', openFuelCalc);
  $('#tParking').addEventListener('click', openParking);
  $('#tSavePark').addEventListener('click', async () => {
    let l = geo.last();
    if (!l || l.manual || geo.lastFixAge() > 30000) { try { toast('Konum alınıyor…'); l = await geo.once(); } catch { return toast('Konum alınamadı', 'err'); } }
    saveParking(l.lat, l.lon);
  });
  $('#btnAddStop').addEventListener('click', () => { $('#stopAddRow').hidden = false; $('#stopInput').focus(); });
  $('#btnAlong').addEventListener('click', openAlong);
  $('#navAlong').addEventListener('click', openAlong);
  renderParking();
}

function renderQuick() {
  const st = store.get();
  $('#qHomeSub').textContent = st.home ? (st.home.addr || st.home.name).split(',')[0] : 'Ekle';
  $('#qWorkSub').textContent = st.work ? (st.work.addr || st.work.name).split(',')[0] : 'Ekle';
  $('#sHomeSub').textContent = st.home ? st.home.name : 'Ayarlanmadı';
  $('#sWorkSub').textContent = st.work ? st.work.name : 'Ayarlanmadı';
}

function renderRecents() {
  const r = store.get().recents;
  $('#recentList').innerHTML = r.length ? r.slice(0, 8).map((p, i) => `<li data-i="${i}"><span class="li-ico">🕘</span><span class="li-main"><div class="li-name">${esc(p.name)}</div><div class="li-sub">${esc(p.addr || '')}</div></span></li>`).join('')
    : '<li class="empty">Henüz arama yok</li>';
  $$('#recentList li[data-i]').forEach((li) => li.addEventListener('click', () => openPlace(r[+li.dataset.i])));
}

function renderSaved() {
  const st = store.get();
  $('#favList').innerHTML = st.favorites.length ? st.favorites.map((f) => `<li data-id="${f.id}"><span class="li-ico">⭐</span><span class="li-main"><div class="li-name">${esc(f.name)}</div><div class="li-sub">${esc(f.addr || '')}</div></span><button class="li-act" data-del="${f.id}" aria-label="Sil">✕</button></li>`).join('')
    : '<li class="empty">Bir yeri açıp “Kaydet”e dokunun</li>';
  $$('#favList li[data-id]').forEach((li) => li.addEventListener('click', (e) => {
    if (e.target.closest('[data-del]')) { store.removeFavorite(e.target.closest('[data-del]').dataset.del); return; }
    const f = st.favorites.find((x) => x.id === li.dataset.id);
    if (f) openPlace(f);
  }));
  $('#historyList').innerHTML = st.history.length ? st.history.slice(0, 20).map((h, i) => `<li data-i="${i}"><span class="li-ico">${MODES[h.mode]?.icon || '🧭'}</span><span class="li-main"><div class="li-name">${esc(h.to)}</div><div class="li-sub">${esc(h.from)} → ${esc(h.to)} · ${fmtDist(h.dist)} · ${new Date(h.t).toLocaleDateString('tr-TR')}</div></span></li>`).join('')
    : '<li class="empty">Navigasyon geçmişi boş</li>';
  $$('#historyList li[data-i]').forEach((li) => li.addEventListener('click', () => {
    const h = st.history[+li.dataset.i];
    if (h.toLat != null) openRoutePlanner(null, { name: h.to, lat: h.toLat, lon: h.toLon });
  }));
  updateFavBtn();
}

// ------------------------------------------------------------------ bildirimler
function reportButtons() {
  return Object.entries(REPORT_TYPES).map(([k, t]) => `<button class="report-btn" data-t="${k}"><span>${t.emoji}</span>${t.label}</button>`).join('');
}
function bindReportButtons(root, getPos, closeAfter = false) {
  $$('.report-btn', root).forEach((b) => b.addEventListener('click', async () => {
    const pos = getPos();
    if (!pos) return toast('Konum yok. Haritada bir noktaya uzun basıp “Bildir” seçin.', 'err', 4500);
    try {
      await reportsSvc.add(b.dataset.t, pos.lat, pos.lon);
      toast(`${REPORT_TYPES[b.dataset.t].label} bildirildi — teşekkürler!`, 'ok');
      if (closeAfter) closeModal();
    } catch (e) {
      toast(e.message, 'err', 4500);
    }
  }));
}
function setupReports() {
  $('#reportGrid').innerHTML = reportButtons();
  bindReportButtons($('#reportGrid'), () => {
    const p = S.reportAt || myPos();
    S.reportAt = null;
    return p;
  });
  updateReportMode();
}
function updateReportMode() {
  $('#reportMode').innerHTML = reportsSvc.shared()
    ? (auth.user() ? 'Bildirimler tüm ROTA NAVİ kullanıcılarıyla gerçek zamanlı paylaşılır.' : 'Bildirimleri görebilirsiniz; göndermek için Profil’den giriş yapın.')
    : '<b>Yerel mod:</b> Bildirimler şu an yalnızca bu cihazda saklanıyor. Topluluk paylaşımı için Firebase kurulumu gerekir (README).';
}
function renderReports(list) {
  reportLayer.clearLayers();
  const me = myPos() || centerPos();
  list.forEach((r) => {
    const t = REPORT_TYPES[r.type]; if (!t) return;
    const ago = Math.round((Date.now() - r.createdAt) / 60000);
    L.marker([r.lat, r.lon], { icon: emojiIcon(t.emoji, 'report') })
      .bindPopup(`<div class="pop-title">${t.emoji} ${t.label}</div><div class="pop-sub">${ago < 60 ? ago + ' dk' : Math.round(ago / 60) + ' saat'} önce bildirildi${r.local ? ' · yalnızca bu cihaz' : ''}</div>`)
      .addTo(reportLayer);
  });
  const near = list.map((r) => ({ ...r, d: haversine([me.lat, me.lon], [r.lat, r.lon]) })).filter((r) => r.d < 30000).sort((a, b) => a.d - b.d);
  $('#reportList').innerHTML = near.length ? near.slice(0, 20).map((r) => {
    const t = REPORT_TYPES[r.type];
    const mine = r.local || (auth.user() && r.uid === auth.user().uid);
    return `<li data-id="${r.id}"><span class="li-ico">${t.emoji}</span><span class="li-main"><div class="li-name">${t.label}</div><div class="li-sub">${fmtDist(r.d)} uzakta · ${new Date(r.createdAt).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' })}</div></span>${mine ? `<button class="li-act" data-del="${r.id}" aria-label="Kaldır">✕</button>` : ''}</li>`;
  }).join('') : '<li class="empty">Yakında aktif bildirim yok</li>';
  $$('#reportList li[data-id]').forEach((li) => li.addEventListener('click', (e) => {
    const del = e.target.closest('[data-del]');
    if (del) { reportsSvc.remove(del.dataset.del).catch((er) => toast(er.message, 'err')); return; }
    const r = list.find((x) => x.id === li.dataset.id);
    if (r) { map.setView([r.lat, r.lon], 16); if (innerWidth < 900) setSheet('peek'); }
  }));
}

// ------------------------------------------------------------------ profil
function setupProfile() {
  $$('#segTheme button').forEach((b) => b.addEventListener('click', () => { store.setSetting('theme', b.dataset.v); applyTheme(); drawRoutesIfAny(); }));
  const st = store.settings();
  $('#setVoice').checked = st.voice;
  $('#setSpeedWarn').checked = st.speedWarn;
  $('#setArrive').checked = st.arriveNotify;
  $('#setRate').value = st.voiceRate;
  $('#setCons').value = st.fuelConsumption;
  $('#setPrice').value = st.fuelPrice;
  $('#setVoice').addEventListener('change', (e) => store.setSetting('voice', e.target.checked));
  $('#setSpeedWarn').addEventListener('change', (e) => store.setSetting('speedWarn', e.target.checked));
  $('#setArrive').addEventListener('change', (e) => {
    store.setSetting('arriveNotify', e.target.checked);
    if (e.target.checked && 'Notification' in window && Notification.permission === 'default') Notification.requestPermission();
  });
  $('#setRate').addEventListener('change', (e) => store.setSetting('voiceRate', +e.target.value));
  $('#setCons').addEventListener('change', (e) => { store.setSetting('fuelConsumption', Math.max(1, +e.target.value || 7)); if (S.routes.length) renderRouteList(); });
  $('#setPrice').addEventListener('change', (e) => { store.setSetting('fuelPrice', Math.max(1, +e.target.value || 45)); if (S.routes.length) renderRouteList(); });
  $('#btnTestVoice').addEventListener('click', () => { voiceNav.unlock(); voiceNav.say(phrase('test'), { force: true, priority: true }); });
  renderPacks();
  fillVoices();
  if ('speechSynthesis' in window) speechSynthesis.addEventListener?.('voiceschanged', fillVoices);
  $('#setVoiceName').addEventListener('change', (e) => {
    store.setSetting('voiceName', e.target.value);
    voiceNav.refresh();
    voiceNav.unlock();
    voiceNav.say(phrase('test'), { force: true, priority: true });
    fillVoices();
  });
  const vinfo = () => {
    $('#voiceInfo').textContent = !voiceNav.supported() ? 'Bu tarayıcı sesli okumayı desteklemiyor.'
      : voiceNav.hasTurkish() ? 'Türkçe ses bulundu.' : 'Cihazda Türkçe ses bulunamadı; varsayılan ses kullanılacak. (Ayarlar › Erişilebilirlik › Seslendirme’den Türkçe ses indirebilirsiniz.)';
  };
  vinfo(); setTimeout(vinfo, 1500);
  $('#srcTraffic').textContent = trafficAvailable() ? 'Trafik: TomTom (canlı)' : 'Trafik: canlı veri bağlı değil (sahte veri gösterilmez)';
  $('#srcSync').textContent = firebaseEnabled() ? 'Hesap ve senkronizasyon: Firebase' : 'Hesap: yerel mod (Firebase yapılandırılmadı)';
}
function drawRoutesIfAny() { if (S.routes.length) drawRoutes(); }

function renderAccount(u) {
  const box = $('#accountBox');
  const av = $('#avatarTxt');
  if (u) {
    av.innerHTML = u.photo ? `<img src="${esc(u.photo)}" alt="" referrerpolicy="no-referrer">` : esc(u.name.charAt(0).toUpperCase());
    box.innerHTML = `<div class="account"><span class="avatar">${u.photo ? `<img src="${esc(u.photo)}" alt="" referrerpolicy="no-referrer">` : esc(u.name.charAt(0).toUpperCase())}</span>
      <div style="flex:1;min-width:0"><b>${esc(u.name)}</b><div class="muted small">${esc(u.email || '')}</div><div class="muted small">✓ Verileriniz cihazlar arasında eşitleniyor</div></div>
      <button class="btn" id="btnSignOut">Çıkış</button></div>`;
    $('#btnSignOut').addEventListener('click', () => auth.signOut().then(() => toast('Çıkış yapıldı')));
    return;
  }
  av.innerHTML = '<svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="4" fill="currentColor"/><path d="M4 21c1-4.5 4.5-6.5 8-6.5s7 2 8 6.5" fill="currentColor"/></svg>';
  if (!firebaseEnabled()) {
    box.innerHTML = `<h2>Profil</h2><div class="notice"><b>Yerel mod.</b> Favoriler, ev/iş, geçmiş ve ayarlar bu cihazda saklanıyor.
      Kayıt / giriş, Google ile giriş ve çoklu cihaz senkronizasyonu için <code>js/config.js</code> içine Firebase bilgilerinizi ekleyin (README’de adım adım).</div>`;
    return;
  }
  box.innerHTML = `<h2>Giriş yap</h2><p class="muted small">Favorilerinizi ve geçmişinizi tüm cihazlarınızda kullanın.</p>
    <div class="form" id="authForm">
      <input id="auName" placeholder="Ad (kayıt için)" autocomplete="name" hidden />
      <input id="auEmail" type="email" placeholder="E-posta" autocomplete="email" />
      <input id="auPass" type="password" placeholder="Şifre (en az 6 karakter)" autocomplete="current-password" />
      <button class="btn primary" id="auSubmit">Giriş yap</button>
      <button class="btn" id="auToggle">Hesabın yok mu? Kayıt ol</button>
      <div class="or">veya</div>
      <button class="btn google" id="auGoogle"><svg viewBox="0 0 24 24"><path fill="#4285F4" d="M22.5 12.3c0-.8-.1-1.5-.2-2.3H12v4.3h5.9a5 5 0 0 1-2.2 3.3v2.7h3.6c2-1.9 3.2-4.7 3.2-8z"/><path fill="#34A853" d="M12 23c3 0 5.5-1 7.3-2.7l-3.6-2.7c-1 .7-2.2 1.1-3.7 1.1-2.9 0-5.3-1.9-6.2-4.5H2.1v2.8A11 11 0 0 0 12 23z"/><path fill="#FBBC05" d="M5.8 14.2a6.6 6.6 0 0 1 0-4.3V7.1H2.1a11 11 0 0 0 0 9.9z"/><path fill="#EA4335" d="M12 5.4c1.6 0 3 .6 4.2 1.6l3.1-3.1A11 11 0 0 0 2.1 7.1l3.7 2.8C6.7 7.3 9.1 5.4 12 5.4z"/></svg>Google ile devam et</button>
      <button class="link" id="auReset" style="align-self:center">Şifremi unuttum</button>
    </div>`;
  let signup = false;
  $('#auToggle').addEventListener('click', () => {
    signup = !signup;
    $('#auName').hidden = !signup;
    $('#auSubmit').textContent = signup ? 'Kayıt ol' : 'Giriş yap';
    $('#auToggle').textContent = signup ? 'Zaten hesabın var mı? Giriş yap' : 'Hesabın yok mu? Kayıt ol';
  });
  $('#auSubmit').addEventListener('click', async () => {
    const email = $('#auEmail').value.trim(), pass = $('#auPass').value;
    if (!email || pass.length < 6) return toast('E-posta ve en az 6 karakterli şifre girin', 'err');
    try {
      if (signup) await auth.signUp(email, pass, $('#auName').value.trim());
      else await auth.signIn(email, pass);
      toast('Hoş geldiniz!', 'ok');
    } catch (e) { toast(authError(e), 'err', 4500); }
  });
  $('#auGoogle').addEventListener('click', () => auth.google().catch((e) => toast(authError(e), 'err', 4500)));
  $('#auReset').addEventListener('click', async () => {
    const email = $('#auEmail').value.trim();
    if (!email) return toast('Önce e-posta adresinizi yazın', 'err');
    try { await auth.resetPassword(email); toast('Şifre sıfırlama e-postası gönderildi', 'ok'); } catch (e) { toast(authError(e), 'err'); }
  });
}
function authError(e) {
  const m = {
    'auth/invalid-credential': 'E-posta veya şifre hatalı',
    'auth/wrong-password': 'Şifre hatalı',
    'auth/user-not-found': 'Bu e-posta ile kayıt bulunamadı',
    'auth/email-already-in-use': 'Bu e-posta zaten kayıtlı',
    'auth/invalid-email': 'Geçersiz e-posta',
    'auth/weak-password': 'Şifre çok zayıf',
    'auth/popup-closed-by-user': 'Giriş penceresi kapatıldı',
    'auth/unauthorized-domain': 'Bu alan adı Firebase’de yetkili değil (Authentication › Settings › Authorized domains)',
    'auth/network-request-failed': 'Ağ hatası',
  };
  return m[e.code] || e.message || 'Giriş hatası';
}

function renderPacks() {
  const cur = store.settings().voicePack || 'standard';
  $('#packList').innerHTML = Object.entries(PACKS).map(([k, p]) =>
    `<button class="pack ${k === cur ? 'active' : ''}" data-k="${k}"><span><b>${p.label}</b><small>${p.desc}</small></span><span class="play" data-play="${k}">▶</span></button>`).join('');
  $$('#packList .pack').forEach((b) => b.addEventListener('click', () => {
    store.setSetting('voicePack', b.dataset.k);
    store.setSetting('voiceName', '');
    voiceNav.refresh();
    renderPacks();
    fillVoices();
    voiceNav.unlock();
    voiceNav.say(phrase('test'), { force: true, priority: true });
  }));
}

function fillVoices() {
  const list = turkishVoices();
  const sel = $('#setVoiceName');
  const cur = voiceNav.voiceName();
  sel.innerHTML = list.length
    ? list.map((v) => `<option value="${esc(v.name)}" ${v.name === cur ? 'selected' : ''}>${esc(v.name)}</option>`).join('')
    : '<option value="">Türkçe ses yok</option>';
  const help = $('#voiceHelp');
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
  if (!voiceNav.isNatural()) {
    help.hidden = false;
    help.innerHTML = ios
      ? '<b>Daha doğal, insan gibi ses için:</b> iPhone <b>Ayarlar › Erişilebilirlik › Oku ve Seslendir › Sesler › Türkçe</b> altından <b>Yelda (Geliştirilmiş)</b> ve Kanka paketi için <b>Cem (Geliştirilmiş)</b> sesini indirin. (Eski iOS’ta menü adı “Seslendirilen İçerik”.) Sonra Safari’yi kapatıp açın ve buradan o sesi seçin.'
      : '<b>Daha doğal ses için:</b> Chrome veya Edge kullanın; “Google Türkçe” ya da “Microsoft … Online (Natural)” sesini buradan seçin.';
  } else help.hidden = true;
}

// ------------------------------------------------------------------ mesafe ölçme
function startMeasure() {
  if (S.measure) return;
  S.measure = { pts: [], layer: L.layerGroup().addTo(map) };
  $('#measureBar').hidden = false;
  $('#measureTxt').textContent = 'Haritada noktalara dokunun';
  setSheet('peek');

}
function measureAdd(ll) {
  const m = S.measure;
  m.pts.push([ll.lat, ll.lng]);
  L.circleMarker(ll, { radius: 6, color: '#fff', weight: 3, fillColor: '#2f7bff', fillOpacity: 1 }).addTo(m.layer);
  if (m.pts.length > 1) {
    m.line?.remove();
    m.line = L.polyline(m.pts, { color: '#2f7bff', weight: 4, dashArray: '8 8' }).addTo(m.layer);
    let d = 0;
    for (let i = 1; i < m.pts.length; i++) d += haversine(m.pts[i - 1], m.pts[i]);
    $('#measureTxt').textContent = `Kuş uçuşu: ${fmtDist(d)}`;
    L.tooltip({ permanent: true, direction: 'top', className: 'measure-label', offset: [0, -8] }).setLatLng(ll).setContent(fmtDist(d)).addTo(m.layer);
  }
}
$('#measureReset').addEventListener('click', () => {
  if (!S.measure) return;
  S.measure.layer.clearLayers(); S.measure.pts = []; S.measure.line = null;
  $('#measureTxt').textContent = 'Haritada noktalara dokunun';
});
$('#measureClose').addEventListener('click', () => {
  if (!S.measure) return;
  map.removeLayer(S.measure.layer); S.measure = null;
  $('#measureBar').hidden = true;

});

// ------------------------------------------------------------------ yakıt hesaplama
function openFuelCalc() {
  const st = store.settings();
  const r = S.routes[S.sel];
  openModal(`<h2>Yakıt maliyeti</h2>
    <div class="form">
      <div class="row-field"><label>Mesafe (km)</label><input type="number" id="fcKm" value="${r ? (r.distance / 1000).toFixed(1) : 100}" step="0.1" inputmode="decimal"></div>
      <div class="row-field"><label>Tüketim (L/100 km)</label><input type="number" id="fcCons" value="${st.fuelConsumption}" step="0.1" inputmode="decimal"></div>
      <div class="row-field"><label>Fiyat (₺/L)</label><input type="number" id="fcPrice" value="${st.fuelPrice}" step="0.01" inputmode="decimal"></div>
      <div class="row-field"><label>Kişi sayısı</label><input type="number" id="fcPpl" value="1" min="1" step="1" inputmode="numeric"></div>
    </div>
    <div class="route-card sel" style="margin-top:12px"><div class="rc-top"><span class="rc-time" id="fcTotal">–</span><span class="rc-dist" id="fcLit">–</span></div><div class="rc-sub" id="fcPer"></div></div>
    <p class="muted small" style="margin-top:8px">${r ? 'Mesafe seçili rotadan alındı.' : 'Rota seçerseniz mesafe otomatik dolar.'} Yakıt fiyatını güncel pompa fiyatına göre girin.</p>`);
  const calc = () => {
    const km = +$('#fcKm').value || 0, c = +$('#fcCons').value || 0, p = +$('#fcPrice').value || 0, n = Math.max(1, +$('#fcPpl').value || 1);
    const lit = km * c / 100, tot = lit * p;
    $('#fcTotal').textContent = `${tot.toLocaleString('tr-TR', { maximumFractionDigits: 0 })} ₺`;
    $('#fcLit').textContent = `${lit.toFixed(1).replace('.', ',')} L`;
    $('#fcPer').textContent = n > 1 ? `Kişi başı ${(tot / n).toLocaleString('tr-TR', { maximumFractionDigits: 0 })} ₺` : '';
  };
  $$('#modalBody input').forEach((i) => i.addEventListener('input', calc));
  $('#fcCons').addEventListener('change', (e) => store.setSetting('fuelConsumption', +e.target.value || 7));
  $('#fcPrice').addEventListener('change', (e) => store.setSetting('fuelPrice', +e.target.value || 45));
  calc();
}

// ------------------------------------------------------------------ paylaşım
async function shareURL(url, title, text) {
  try {
    if (navigator.share) { await navigator.share({ title, text, url }); return; }
  } catch (e) { if (e.name === 'AbortError') return; }
  try { await navigator.clipboard.writeText(url); toast('Bağlantı kopyalandı', 'ok'); }
  catch { prompt('Bağlantıyı kopyalayın:', url); }
}
function baseURL() { return location.origin + location.pathname; }
function sharePoint(p, label) {
  const url = `${baseURL()}?loc=${p.lat.toFixed(6)},${p.lon.toFixed(6)}&n=${encodeURIComponent(label || p.name || '')}`;
  shareURL(url, 'ROTA NAVİ konum', `${label || p.name} — ROTA NAVİ`);
}
function shareRoute() {
  const from = S.from || myPos();
  if (!from || !S.to) return toast('Paylaşılacak rota yok', 'err');
  const q = new URLSearchParams({
    from: `${from.lat.toFixed(6)},${from.lon.toFixed(6)}`,
    fn: from.mine ? 'Başlangıç' : from.name,
    to: `${S.to.lat.toFixed(6)},${S.to.lon.toFixed(6)}`,
    tn: S.to.name,
    mode: store.settings().mode,
  });
  shareURL(`${baseURL()}?${q}`, 'ROTA NAVİ rota', `${S.to.name} rotası — ROTA NAVİ`);
}
function handleUrlParams() {
  const q = new URLSearchParams(location.search);
  const pt = (s) => { if (!s) return null; const [a, b] = s.split(',').map(Number); return isFinite(a) && isFinite(b) ? [a, b] : null; };
  const loc = pt(q.get('loc'));
  const to = pt(q.get('to'));
  if (loc) {
    openPlace({ name: q.get('n') || 'Paylaşılan konum', lat: loc[0], lon: loc[1], addr: `${loc[0].toFixed(5)}, ${loc[1].toFixed(5)}`, type: 'Paylaşılan konum' });
  } else if (to) {
    const from = pt(q.get('from'));
    if (q.get('mode') && MODES[q.get('mode')]) store.setSetting('mode', q.get('mode'));
    openRoutePlanner(from ? { name: q.get('fn') || 'Başlangıç', lat: from[0], lon: from[1] } : null, { name: q.get('tn') || 'Varış', lat: to[0], lon: to[1] });
  }
  if (loc || to) history.replaceState(null, '', location.pathname);
}

// ------------------------------------------------------------------ çevrimdışı
async function saveOfflineArea() {
  if (!('serviceWorker' in navigator) || !navigator.serviceWorker.controller) {
    return toast('Çevrimdışı önbellek bu tarayıcıda henüz hazır değil; sayfayı yenileyip tekrar deneyin.', 'err', 4500);
  }
  if (resolvedStyle() !== 'standard' && resolvedStyle() !== 'night') return toast('Uydu görüntüsü çevrimdışı kaydedilemez; standart veya gece haritasına geçin.', 'err', 4500);
  const b = map.getBounds();
  const z0 = map.getZoom();
  if (z0 < 12) return toast('Daha küçük bir alan seçin (biraz yakınlaştırın).', 'err');
  const tpl = document.body.dataset.mapstyle === 'night' ? CONFIG.tiles.night : CONFIG.tiles.standard;
  const urls = [];
  for (let z = z0; z <= Math.min(z0 + 2, 18); z++) {
    const nw = map.project(b.getNorthWest(), z).divideBy(256).floor();
    const se = map.project(b.getSouthEast(), z).divideBy(256).floor();
    for (let x = nw.x; x <= se.x; x++) for (let y = nw.y; y <= se.y; y++) {
      urls.push(tpl.url.replace('{s}', 'abcd'[(x + y) % 4]).replace('{z}', z).replace('{x}', x).replace('{y}', y).replace('{r}', ''));
    }
  }
  // Harita sağlayıcısının kullanım politikasına saygı: tek seferde sınırlı sayıda karo
  const MAX = 250;
  if (urls.length > MAX) return toast(`Alan çok büyük (${urls.length} karo). Biraz yakınlaştırıp tekrar deneyin.`, 'err', 4500);
  toast(`${urls.length} harita karosu kaydediliyor…`);
  navigator.serviceWorker.controller.postMessage({ type: 'precache-tiles', urls });
}
navigator.serviceWorker?.addEventListener('message', (e) => {
  if (e.data?.type === 'precache-done') toast(`Alan çevrimdışı kaydedildi (${e.data.ok}/${e.data.total} karo)`, 'ok', 4000);
});

function registerSW() {
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js').catch((e) => console.warn('SW kaydı başarısız', e));
  }
}

// ------------------------------------------------------------------ sesli arama
function setupVoiceSearch() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) return;
  const btn = $('#btnMic');
  btn.hidden = false;
  let rec = null;
  btn.addEventListener('click', () => {
    if (rec) { rec.stop(); return; }
    rec = new SR();
    rec.lang = 'tr-TR';
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    btn.classList.add('listening');
    toast('Dinliyorum… gitmek istediğiniz yeri söyleyin');
    const inp = $('#searchInput');
    rec.onresult = (e) => {
      const txt = [...e.results].map((r) => r[0].transcript).join('').replace(/\b(git|gitmek istiyorum|yol tarifi|navigasyon)\b/gi, '').trim();
      inp.value = txt;
      if (e.results[e.results.length - 1].isFinal) {
        inp.dispatchEvent(new Event('input'));
        inp.focus();
      }
    };
    rec.onerror = (e) => { if (e.error === 'not-allowed') toast('Mikrofon izni verilmedi', 'err'); };
    rec.onend = () => { btn.classList.remove('listening'); rec = null; };
    try { rec.start(); } catch { btn.classList.remove('listening'); rec = null; }
  });
  $('#searchInput').addEventListener('input', () => { btn.hidden = !!$('#searchInput').value; });
}

// ------------------------------------------------------------------ iPhone tam ekran ipucu
function setupInstallTip() {
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
  const standalone = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
  let seen = false;
  try { seen = localStorage.getItem('rotanavi.installTip') === '1'; } catch {}
  if (!ios || standalone || seen) return;
  setTimeout(() => { if (!S.navigating) $('#installTip').hidden = false; }, 4000);
  $('#installClose').addEventListener('click', () => {
    $('#installTip').hidden = true;
    try { localStorage.setItem('rotanavi.installTip', '1'); } catch {}
  });
}

// ------------------------------------------------------------------ çalıştır
boot().catch((e) => {
  console.error(e);
  toast('Uygulama başlatılırken hata: ' + e.message, 'err', 6000);
});
