// Gerçek rota hesaplama — OSRM (routing.openstreetmap.de)
import { CONFIG } from './config.js';
import { fetchJSON, haversine } from './util.js';

export const MODES = {
  car:     { label: 'Otomobil',   profile: 'car',  icon: '🚗' },
  moto:    { label: 'Motosiklet', profile: 'car',  icon: '🏍️' },
  bike:    { label: 'Bisiklet',   profile: 'bike', icon: '🚲' },
  foot:    { label: 'Yaya',       profile: 'foot', icon: '🚶' },
  transit: { label: 'Toplu taşıma', profile: null, icon: '🚌' },
};

export async function getRoutes(from, to, mode, opts = {}) {
  const m = MODES[mode] || MODES.car;
  if (!m.profile) {
    const e = new Error('transit');
    e.code = 'TRANSIT';
    throw e;
  }
  const base = CONFIG.routing[m.profile];
  const via = (opts.via || []).filter((v) => v && v.lat != null);
  const pts = [from, ...via, to];
  const coords = pts.map((p) => `${p.lon},${p.lat}`).join(';');
  const params = new URLSearchParams({
    overview: 'full',
    geometries: 'geojson',
    steps: 'true',
    alternatives: opts.noAlternatives || via.length ? 'false' : '3',
    continue_straight: 'default',
  });
  if (opts.bearing != null && !isNaN(opts.bearing)) {
    params.set('bearings', `${Math.round(opts.bearing)},60` + ';'.repeat(pts.length - 1));
    params.set('radiuses', '40' + ';unlimited'.repeat(pts.length - 1));
  }

  const exclude = [];
  if (m.profile === 'car') {
    if (opts.avoidTolls) exclude.push('toll');
    if (opts.avoidMotorways) exclude.push('motorway');
    if (opts.avoidFerries) exclude.push('ferry');
  }

  let data, excludeIgnored = false;
  try {
    const p = new URLSearchParams(params);
    if (exclude.length) p.set('exclude', exclude.join(','));
    data = await fetchJSON(`${base}/${coords}?${p}`, {}, 20000);
  } catch (e) {
    if (exclude.length) {
      // Sunucu bu kaçınma kombinasyonunu desteklemiyorsa tercihsiz tekrar dene
      data = await fetchJSON(`${base}/${coords}?${params}`, {}, 20000);
      excludeIgnored = true;
    } else if (opts.bearing != null) {
      params.delete('bearings'); params.delete('radiuses');
      data = await fetchJSON(`${base}/${coords}?${params}`, {}, 20000);
    } else throw e;
  }
  if (data.code !== 'Ok' || !data.routes?.length) {
    const e = new Error(data.message || 'Rota bulunamadı');
    e.code = data.code;
    throw e;
  }

  const routes = data.routes.map((r, i) => normalize(r, i, mode, via));
  // Motosiklet için araç profili kullanılır; süreyi değiştirmeyiz (gerçek veri dışı tahmin eklemiyoruz)
  const fastest = routes.reduce((a, b) => (b.duration < a.duration ? b : a));
  const shortest = routes.reduce((a, b) => (b.distance < a.distance ? b : a));
  fastest.tags.push('En hızlı');
  if (shortest !== fastest) shortest.tags.push('En kısa');
  else if (routes.length > 1) fastest.tags.push('En kısa');
  routes.sort((a, b) => a.duration - b.duration);
  return { routes, excludeIgnored, profile: m.profile };
}

function normalize(r, i, mode, via = []) {
  const coords = r.geometry.coordinates.map(([lon, lat]) => [lat, lon]);
  // Kümülatif mesafe
  const cum = [0];
  for (let k = 1; k < coords.length; k++) cum.push(cum[k - 1] + haversine(coords[k - 1], coords[k]));
  const steps = [];
  let searchFrom = 0;
  r.legs.forEach((leg, li) => {
    const lastLeg = li === r.legs.length - 1;
    for (const s0 of leg.steps) {
      const s = { ...s0 };
      // Ara duraklar: son bacak dışındaki "varış" adımları ara duraktır
      if (!lastLeg && s.maneuver.type === 'arrive') { s.via = true; s.viaName = via[li]?.name || 'Ara durak'; s.viaIndex = li; }
      if (li > 0 && s.maneuver.type === 'depart') s.viaDepart = true;
      const loc = [s.maneuver.location[1], s.maneuver.location[0]];
      let best = searchFrom, bestD = Infinity;
      const limit = Math.min(coords.length, searchFrom + 4000);
      for (let k = searchFrom; k < limit; k++) {
        const d = haversine(coords[k], loc);
        if (d < bestD) { bestD = d; best = k; }
        if (d < 0.5) break;
      }
      searchFrom = best;
      steps.push({ ...s, idx: best, along: cum[best] });
    }
  });
  return {
    id: i,
    coords,
    cum,
    distance: r.distance,
    duration: r.duration,
    steps,
    mode,
    tags: [],
    summary: r.legs.map((l) => l.summary).filter(Boolean).join(', '),
  };
}

// Toplu taşıma için gerçek sağlayıcıya yönlendirme bağlantısı
export function transitLink(from, to) {
  return `https://www.google.com/maps/dir/?api=1&origin=${from.lat},${from.lon}&destination=${to.lat},${to.lon}&travelmode=transit`;
}
