// ROTA NAVİ — Service Worker: uygulama kabuğu + görüntülenen harita karoları çevrimdışı
const VERSION = 'rotanavi-v1.6.0';
const SHELL = `${VERSION}-shell`;
const TILES = 'rotanavi-tiles';
const MAX_TILES = 3000;

const SHELL_FILES = [
  './', 'index.html', 'css/style.css', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png',
  'js/app.js', 'js/config.js', 'js/util.js', 'js/store.js', 'js/map.js', 'js/geo.js', 'js/search.js',
  'js/routing.js', 'js/instructions.js', 'js/voice.js', 'js/poi.js', 'js/nav.js', 'js/auth.js', 'js/reports.js', 'js/voicepacks.js', 'js/navextras.js',
  'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css',
  'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(SHELL_FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.endsWith('-shell') && k !== SHELL).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

const isTile = (url) =>
  /tile\.openstreetmap\.org|basemaps\.cartocdn\.com|arcgisonline\.com\/ArcGIS\/rest\/services\/World_Imagery/.test(url);

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = req.url;

  // Harita karoları: önce önbellek, sonra ağ (ve önbelleğe yaz)
  if (isTile(url)) {
    e.respondWith(
      caches.open(TILES).then(async (c) => {
        const hit = await c.match(url);
        if (hit) {
          // Arka planda tazele (çevrimiçiyse)
          fetch(req).then((r) => r.ok && c.put(url, r.clone())).catch(() => {});
          return hit;
        }
        try {
          const r = await fetch(req);
          if (r.ok || r.type === 'opaque') { c.put(url, r.clone()); trim(c); }
          return r;
        } catch {
          return new Response('', { status: 504 });
        }
      })
    );
    return;
  }

  // Uygulama dosyaları: ağ öncelikli, çevrimdışında önbellek
  const sameOrigin = url.startsWith(self.location.origin);
  if (sameOrigin || url.includes('cdnjs.cloudflare.com')) {
    // Tarayıcının 10 dk'lık HTTP önbelleğini atla: güncelleme hemen gelsin
    const fresh = sameOrigin ? new Request(req, { cache: 'no-cache' }) : req;
    e.respondWith(
      fetch(fresh)
        .then((r) => {
          if (r.ok) { const cp = r.clone(); caches.open(SHELL).then((c) => c.put(req, cp)); }
          return r;
        })
        .catch(() => caches.match(req, { ignoreSearch: true }).then((m) => m || caches.match('index.html')))
    );
  }
  // API istekleri (rota, arama, overpass) önbelleğe alınmaz: hep güncel veri
});

let trimming = false;
async function trim(c) {
  if (trimming) return;
  trimming = true;
  try {
    const keys = await c.keys();
    if (keys.length > MAX_TILES) {
      for (const k of keys.slice(0, keys.length - MAX_TILES)) await c.delete(k);
    }
  } finally { trimming = false; }
}

// Seçili alanı çevrimdışı için kaydet (sınırlı sayıda karo, sırayla)
self.addEventListener('message', (e) => {
  if (e.data?.type !== 'precache-tiles') return;
  const urls = (e.data.urls || []).slice(0, 250).filter(isTile);
  const src = e.source;
  e.waitUntil((async () => {
    const c = await caches.open(TILES);
    let ok = 0;
    for (const u of urls) {
      try {
        if (await c.match(u)) { ok++; continue; }
        const r = await fetch(u, { mode: 'cors' });
        if (r.ok) { await c.put(u, r); ok++; }
      } catch {}
      await new Promise((res) => setTimeout(res, 60)); // sunucuyu yormamak için
    }
    trim(c);
    src?.postMessage({ type: 'precache-done', ok, total: urls.length });
  })());
});
