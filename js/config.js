// ROTA NAVİ — yapılandırma
// Ücretsiz servislerle çalışır. Anahtar gerektiren servisler boş bırakılırsa
// ilgili özellik kapalı kalır ve arayüzde açıkça belirtilir.

export const CONFIG = {
  appName: 'ROTA NAVİ',
  defaultCenter: [39.0, 35.0], // Türkiye
  defaultZoom: 6,

  // --- Harita katmanları ---
  tiles: {
    standard: {
      url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> katkıcıları',
      maxZoom: 19,
    },
    night: {
      url: 'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png',
      attribution: '&copy; OpenStreetMap &copy; <a href="https://carto.com/attributions">CARTO</a>',
      maxZoom: 20,
      subdomains: 'abcd',
    },
    satellite: {
      url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      attribution: 'Görüntü &copy; Esri, Maxar, Earthstar Geographics',
      maxZoom: 19,
    },
  },

  // --- Rota (OSRM, FOSSGIS sunucusu: araç / bisiklet / yaya profilleri) ---
  routing: {
    car: 'https://routing.openstreetmap.de/routed-car/route/v1/driving',
    bike: 'https://routing.openstreetmap.de/routed-bike/route/v1/driving',
    foot: 'https://routing.openstreetmap.de/routed-foot/route/v1/driving',
  },

  // --- Adres arama ---
  photon: 'https://photon.komoot.io/api/',
  nominatim: 'https://nominatim.openstreetmap.org',

  // --- Yakındaki yerler ---
  // Biri meşgulse sıradakine geçilir
  overpass: [
    'https://overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
    'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
    'https://overpass.private.coffee/api/interpreter',
  ],

  // --- Canlı trafik (isteğe bağlı) ---
  // TomTom ücretsiz geliştirici anahtarı: https://developer.tomtom.com
  // Boşsa trafik katmanı "veri yok" olarak gösterilir; sahte veri gösterilmez.
  tomtomKey: '',

  // --- Firebase (isteğe bağlı: hesap + çoklu cihaz senkronizasyonu + topluluk bildirimleri) ---
  // Kurulum adımları README.md içinde. Boşsa uygulama yerel (bu cihaz) modunda çalışır.
  firebase: {
    apiKey: '',
    authDomain: '',
    projectId: '',
    storageBucket: '',
    messagingSenderId: '',
    appId: '',
  },

  // Navigasyon eşikleri
  nav: {
    offRouteMeters: 45,
    offRouteFixes: 3,
    arriveMeters: 30,
    approachMeters: 500,
    announce: [1000, 500, 200, 50],
  },
};

export const firebaseEnabled = () => !!(CONFIG.firebase.apiKey && CONFIG.firebase.projectId);
