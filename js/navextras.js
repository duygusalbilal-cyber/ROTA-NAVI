// Navigasyon ekleri: şerit yönlendirmesi, rota üzerindeki radarlar, yön-yukarı dönen harita
import { haversine, nearestOnSegment } from './util.js';
import { overpass } from './poi.js';

/* ------------------------------------------------------------------ ŞERİTLER */
// OSRM: step.intersections[0].lanes = [{ indications: ['left','straight'], valid: true }, ...]
const LANE_ROT = {
  'sharp left': -135, 'left': -90, 'slight left': -40, 'straight': 0,
  'slight right': 40, 'right': 90, 'sharp right': 135,
};

function laneArrow(ind, on) {
  const color = on ? '#fff' : 'rgba(255,255,255,.35)';
  if (ind === 'uturn') {
    return `<path d="M15 22V10a4 4 0 0 0-8 0v4" fill="none" stroke="${color}" stroke-width="2.6" stroke-linecap="round"/><path d="M4 11.5l3 3.5 3-3.5" fill="none" stroke="${color}" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>`;
  }
  const r = LANE_ROT[ind] ?? 0;
  // Gövde aşağıdan gelir, ok ucu yöne doğru kıvrılır
  if (r === 0) return `<path d="M12 22V5M7 10l5-5 5 5" fill="none" stroke="${color}" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>`;
  const dir = r > 0 ? 1 : -1;
  const a = Math.abs(r);
  const ex = 12 + dir * (a >= 90 ? 8 : 5), ey = a >= 135 ? 16 : a >= 90 ? 9 : 5;
  return `<g fill="none" stroke="${color}" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">
    <path d="M12 22V14Q12 ${a >= 90 ? 9 : 10} ${ex} ${ey}"/>
    <path transform="rotate(${r} ${ex} ${ey})" d="M${ex - 4} ${ey + 4}L${ex} ${ey}L${ex + 4} ${ey + 4}"/></g>`;
}

export function lanesHTML(step) {
  const lanes = step?.intersections?.[0]?.lanes;
  if (!lanes || lanes.length < 2 || !lanes.some((l) => l.valid) || lanes.every((l) => l.valid)) return '';
  return lanes.map((l) => {
    const inds = (l.indications && l.indications.length ? l.indications : ['straight']).filter((x) => x !== 'none');
    const show = inds.length ? inds : ['straight'];
    return `<span class="lane ${l.valid ? 'on' : ''}"><svg viewBox="0 0 24 24">${show.map((i) => laneArrow(i, l.valid)).join('')}</svg></span>`;
  }).join('');
}

/* ------------------------------------------------------------------ RADARLAR */
// OpenStreetMap'te kayıtlı sabit hız radarları (highway=speed_camera)
export async function camerasOnRoute(route) {
  const c = route.coords;
  // Rotayı ~40 km'lik parçalara böl, her parçanın kutusunu sorgula
  const boxes = [];
  let start = 0;
  for (let i = 1; i < c.length; i++) {
    if (route.cum[i] - route.cum[start] > 40000 || i === c.length - 1) {
      let s = 90, w = 180, n = -90, e = -180;
      for (let k = start; k <= i; k++) {
        s = Math.min(s, c[k][0]); n = Math.max(n, c[k][0]);
        w = Math.min(w, c[k][1]); e = Math.max(e, c[k][1]);
      }
      boxes.push([s - 0.003, w - 0.003, n + 0.003, e + 0.003]);
      start = i;
    }
    if (boxes.length >= 40) break;
  }
  if (!boxes.length) return [];
  const q = `[out:json][timeout:25];(${boxes.map((b) => `node["highway"="speed_camera"](${b.map((x) => x.toFixed(5)).join(',')});`).join('')});out tags;`;
  const d = await overpass(q, 25000);
  const out = [];
  for (const el of d.elements || []) {
    const p = [el.lat, el.lon];
    // Rotaya en yakın nokta
    let best = { d: Infinity, along: 0 };
    for (let i = 0; i < c.length - 1; i++) {
      if (Math.abs(c[i][0] - p[0]) > 0.01 || Math.abs(c[i][1] - p[1]) > 0.01) continue;
      const s = nearestOnSegment(p, c[i], c[i + 1]);
      const dd = haversine(p, s.point);
      if (dd < best.d) best = { d: dd, along: route.cum[i] + haversine(c[i], s.point) };
    }
    if (best.d > 45) continue;
    const ms = parseInt(el.tags?.maxspeed, 10);
    out.push({ id: el.id, lat: p[0], lon: p[1], along: best.along, limit: isNaN(ms) ? null : ms });
  }
  return out.sort((a, b) => a.along - b.along);
}

/* ------------------------------------------------------------------ YÖN YUKARI HARİTA */
// Leaflet harita döndürmeyi desteklemez: harita kabını köşegen boyuna büyütüp CSS ile döndürüyoruz.
let rotOn = false, angle = 0, lastHeading = null;

export const mapRotation = {
  on: () => rotOn,
  enable(map) {
    if (rotOn) return;
    rotOn = true;
    const el = map.getContainer();
    const D = Math.ceil(Math.hypot(innerWidth, innerHeight)) + 20;
    el.classList.add('rotating');
    el.style.width = el.style.height = D + 'px';
    el.style.left = (innerWidth - D) / 2 + 'px';
    el.style.top = (innerHeight - D) / 2 + 'px';
    map.invalidateSize({ pan: false });
  },
  disable(map) {
    if (!rotOn) return;
    rotOn = false;
    const el = map.getContainer();
    el.classList.remove('rotating');
    el.style.cssText = '';
    angle = 0; lastHeading = null;
    map.invalidateSize({ pan: false });
  },
  // Yönü yumuşakça uygula (359° → 1° geçişinde ters tur atmasın)
  setHeading(map, heading) {
    if (!rotOn || heading == null || isNaN(heading)) return angle;
    if (lastHeading == null) { angle = heading; }
    else {
      let d = heading - lastHeading;
      if (d > 180) d -= 360;
      if (d < -180) d += 360;
      if (Math.abs(d) < 3) return angle; // titremeyi yok say
      angle += d;
    }
    lastHeading = heading;
    map.getContainer().style.transform = `rotate(${-angle}deg)`;
    return angle;
  },
  heading: () => (lastHeading == null ? 0 : lastHeading),
};

/* ------------------------------------------------------------------ YOL ÜSTÜ YERLER */
// Rotanın önümüzdeki kısmında (koridor ~250 m) kategoriye uyan yerler
export async function poisAlongRoute(route, cat, fromAlong = 0, ahead = 40000) {
  const c = route.coords, cum = route.cum;
  const pts = [];
  let next = fromAlong;
  for (let i = 0; i < c.length; i++) {
    if (cum[i] < fromAlong) continue;
    if (cum[i] > fromAlong + ahead) break;
    if (cum[i] >= next) { pts.push(c[i]); next = cum[i] + 400; }
  }
  if (pts.length < 2) return [];
  const line = pts.map((p) => `${p[0].toFixed(5)},${p[1].toFixed(5)}`).join(',');
  const q = `[out:json][timeout:25];(${cat.q.map((x) => `${x}(around:250,${line});`).join('')});out center tags 80;`;
  const d = await overpass(q, 25000);
  const out = [];
  for (const el of d.elements || []) {
    const la = el.lat ?? el.center?.lat, lo = el.lon ?? el.center?.lon;
    if (la == null) continue;
    const p = [la, lo];
    let best = { d: Infinity, along: 0 };
    for (let i = 0; i < c.length - 1; i++) {
      if (cum[i] < fromAlong - 200 || cum[i] > fromAlong + ahead + 500) continue;
      if (Math.abs(c[i][0] - la) > 0.006 || Math.abs(c[i][1] - lo) > 0.008) continue;
      const s = nearestOnSegment(p, c[i], c[i + 1]);
      const dd = haversine(p, s.point);
      if (dd < best.d) best = { d: dd, along: cum[i] + haversine(c[i], s.point) };
    }
    if (best.d > 300 || best.along < fromAlong) continue;
    const t = el.tags || {};
    out.push({
      id: `${el.type}/${el.id}`, lat: la, lon: lo, emoji: cat.emoji, cat: cat.id,
      name: t.name || t.brand || t.operator || cat.label, brand: t.brand || '',
      ahead: best.along - fromAlong, off: best.d,
      hours: t.opening_hours || '',
    });
  }
  return out.sort((a, b) => a.ahead - b.ahead).slice(0, 40);
}
