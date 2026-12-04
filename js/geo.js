// GPS konumu (Geolocation API) — sürekli izleme, takılmaya karşı bekçi, hız ve yön hesaplama
import { haversine, bearing } from './util.js';

let watchId = null;
let wanted = false;       // kullanıcı/uygulama izleme istiyor mu
let last = null;          // son konum {lat,lon,acc,speed,heading,t}
let lastFixAt = 0;
let restarts = 0;
const subs = new Set();
let status = 'idle';      // idle | waiting | ok | denied | unavailable
let compass = null, compassOn = false, compassAt = 0;
const compassSubs = new Set();

const OPTS = { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 };

function watch() {
  if (watchId != null) navigator.geolocation.clearWatch(watchId);
  watchId = navigator.geolocation.watchPosition(handle, onErr, OPTS);
}

export const geo = {
  last: () => last,
  status: () => status,
  lastFixAge: () => (lastFixAt ? Date.now() - lastFixAt : Infinity),
  watching: () => wanted,
  supported: () => 'geolocation' in navigator,
  subscribe(f) { subs.add(f); return () => subs.delete(f); },

  // Elle konum (izin reddedildiğinde)
  setManual(lat, lon) {
    geo.stop();
    last = { lat, lon, acc: 0, speed: null, heading: null, t: Date.now(), manual: true };
    subs.forEach((f) => f(last));
  },

  once() {
    return new Promise((res, rej) => {
      if (!geo.supported()) return rej(new Error('unsupported'));
      navigator.geolocation.getCurrentPosition(
        (p) => { handle(p); res(last); },
        (e) => { onErr(e); rej(e); },
        { enableHighAccuracy: true, timeout: 15000, maximumAge: 3000 }
      );
    });
  },

  start() {
    if (!geo.supported()) { status = 'unavailable'; return false; }
    wanted = true;
    if (watchId != null) return true;
    if (status !== 'ok') status = 'waiting';
    watch();
    return true;
  },

  // İzlemeyi baştan başlat (iOS bazen watchPosition'ı sessizce durdurur)
  restart() {
    if (!wanted || !geo.supported()) return;
    restarts++;
    watch();
    // Hemen bir konum da iste: izleme geri gelene kadar boşluk kalmasın
    navigator.geolocation.getCurrentPosition(handle, () => {}, { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 });
  },

  // Pusula (telefon yönü) — iOS'ta kullanıcı dokunuşuyla izin istenir
  async enableCompass() {
    if (compassOn || typeof DeviceOrientationEvent === 'undefined') return compassOn;
    try {
      if (typeof DeviceOrientationEvent.requestPermission === 'function') {
        const r = await DeviceOrientationEvent.requestPermission();
        if (r !== 'granted') return false;
      }
    } catch { return false; }
    const h = (e) => {
      let c = null;
      if (e.webkitCompassHeading != null && e.webkitCompassHeading >= 0) c = e.webkitCompassHeading;
      else if (e.absolute && e.alpha != null) c = (360 - e.alpha) % 360;
      if (c == null) return;
      const now = Date.now();
      if (now - compassAt < 150) return;
      compassAt = now;
      compass = c;
      compassSubs.forEach((f) => f(c));
    };
    window.addEventListener('deviceorientationabsolute', h, true);
    window.addEventListener('deviceorientation', h, true);
    compassOn = true;
    return true;
  },
  compass: () => compass,
  onCompass(f) { compassSubs.add(f); return () => compassSubs.delete(f); },

  stop() {
    wanted = false;
    if (watchId != null) navigator.geolocation.clearWatch(watchId);
    watchId = null;
  },
};

// Bekçi: 10 sn'den uzun süre konum gelmezse izlemeyi yeniden başlat
setInterval(() => {
  if (wanted && document.visibilityState === 'visible' && status !== 'denied' && Date.now() - lastFixAt > 10000) {
    geo.restart();
  }
}, 5000);

// Uygulama ön plana dönünce (ekran açılınca) izlemeyi tazele
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && wanted) geo.restart();
});
window.addEventListener('pageshow', () => { if (wanted) geo.restart(); });

const valid = (v) => v != null && !isNaN(v) && v >= 0;

function handle(p) {
  const { latitude: lat, longitude: lon, accuracy: acc } = p.coords;
  // iOS geçersiz değerlerde -1 veya NaN verir
  let spd = valid(p.coords.speed) ? p.coords.speed : null;
  let hdg = valid(p.coords.heading) ? p.coords.heading : null;
  const t = Date.now();
  if (last && !last.manual) {
    const d = haversine([last.lat, last.lon], [lat, lon]);
    const dt = (t - last.t) / 1000;
    // Aynı konum tekrar geldiyse (önbellekten) yok say
    if (d < 1 && dt < 3) { lastFixAt = t; return; }
    if (spd == null && dt > 0.5 && dt < 30 && d > Math.min(acc || 20, 20) * 0.5) spd = d / dt;
    if (spd == null && dt > 0.5) spd = 0;
    // GPS titremesinden sahte yön üretme: yalnızca gerçekten hareket ederken
    if (hdg == null && d > 6 && (spd || 0) > 1.5) hdg = bearing([last.lat, last.lon], [lat, lon]);
    if (hdg == null && (spd || 0) > 1.5) hdg = last.heading;
  }
  last = { lat, lon, acc, speed: spd, heading: hdg, t };
  lastFixAt = t;
  status = 'ok';
  subs.forEach((f) => f(last));
}

function onErr(e) {
  if (e && e.code === 1) {
    status = 'denied';
  } else if (!last || Date.now() - lastFixAt > 30000) {
    status = 'unavailable';
  }
  // Zaman aşımı / geçici hata: izleme devam etsin, gerekirse yeniden başlat
  if (e && e.code !== 1 && wanted) setTimeout(() => geo.restart(), 1500);
  subs.forEach((f) => f(null, e));
}
