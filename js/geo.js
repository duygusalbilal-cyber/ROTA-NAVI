// GPS konumu (Geolocation API) — izleme, hız ve yön hesaplama
import { haversine, bearing } from './util.js';

let watchId = null;
let last = null;      // son konum {lat,lon,acc,speed,heading,t}
const subs = new Set();
let status = 'idle';
let compass = null, compassOn = false, compassAt = 0;
const compassSubs = new Set();  // idle | waiting | ok | denied | unavailable

export const geo = {
  last: () => last,
  status: () => status,
  supported: () => 'geolocation' in navigator,
  subscribe(f) { subs.add(f); return () => subs.delete(f); },

  // Elle konum (izin reddedildiğinde)
  setManual(lat, lon) {
    last = { lat, lon, acc: 0, speed: null, heading: null, t: Date.now(), manual: true };
    subs.forEach((f) => f(last));
  },

  once() {
    return new Promise((res, rej) => {
      if (!geo.supported()) return rej(new Error('unsupported'));
      navigator.geolocation.getCurrentPosition(
        (p) => { handle(p); res(last); },
        (e) => { onErr(e); rej(e); },
        { enableHighAccuracy: true, timeout: 15000, maximumAge: 5000 }
      );
    });
  },

  start() {
    if (!geo.supported()) { status = 'unavailable'; return false; }
    if (watchId != null) return true;
    status = 'waiting';
    watchId = navigator.geolocation.watchPosition(handle, onErr, {
      enableHighAccuracy: true,
      maximumAge: 1000,
      timeout: 20000,
    });
    return true;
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
      if (e.webkitCompassHeading != null) c = e.webkitCompassHeading;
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
    if (watchId != null) navigator.geolocation.clearWatch(watchId);
    watchId = null;
  },
};

function handle(p) {
  const { latitude: lat, longitude: lon, accuracy: acc, speed, heading } = p.coords;
  const t = p.timestamp || Date.now();
  let spd = speed != null && !isNaN(speed) ? speed : null;
  let hdg = heading != null && !isNaN(heading) ? heading : null;
  if (last && !last.manual) {
    const d = haversine([last.lat, last.lon], [lat, lon]);
    const dt = (t - last.t) / 1000;
    if (spd == null && dt > 0.5 && dt < 30) spd = d / dt;
    // GPS titremesinden sahte yön üretme: yalnızca gerçekten hareket ederken
    if (hdg == null && d > 8 && (spd || 0) > 1.5) hdg = bearing([last.lat, last.lon], [lat, lon]);
    if (hdg == null && (spd || 0) > 1.5) hdg = last.heading;
  }
  last = { lat, lon, acc, speed: spd, heading: hdg, t };
  status = 'ok';
  subs.forEach((f) => f(last));
}

function onErr(e) {
  status = e && e.code === 1 ? 'denied' : 'unavailable';
  subs.forEach((f) => f(null, e));
}
