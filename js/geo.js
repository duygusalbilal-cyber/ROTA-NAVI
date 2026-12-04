// GPS konumu (Geolocation API) — izleme, hız ve yön hesaplama
import { haversine, bearing } from './util.js';

let watchId = null;
let last = null;      // son konum {lat,lon,acc,speed,heading,t}
const subs = new Set();
let status = 'idle';  // idle | waiting | ok | denied | unavailable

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
    if (hdg == null && d > 4) hdg = bearing([last.lat, last.lon], [lat, lon]);
    if (hdg == null) hdg = last.heading;
  }
  last = { lat, lon, acc, speed: spd, heading: hdg, t };
  status = 'ok';
  subs.forEach((f) => f(last));
}

function onErr(e) {
  status = e && e.code === 1 ? 'denied' : 'unavailable';
  subs.forEach((f) => f(null, e));
}
