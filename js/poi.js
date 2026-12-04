// Haritadaki noktalar — Overpass API (OpenStreetMap verisi)
import { CONFIG } from './config.js';
import { haversine } from './util.js';

export const POI_CATS = [
  { id: 'fuel',        label: 'Benzin',       emoji: '⛽', q: ['nwr["amenity"="fuel"]'] },
  { id: 'charging',    label: 'Şarj',         emoji: '🔌', q: ['nwr["amenity"="charging_station"]'] },
  { id: 'restaurant',  label: 'Restoran',     emoji: '🍽️', q: ['nwr["amenity"="restaurant"]', 'nwr["amenity"="fast_food"]'] },
  { id: 'cafe',        label: 'Kafe',         emoji: '☕', q: ['nwr["amenity"="cafe"]'] },
  { id: 'hospital',    label: 'Hastane',      emoji: '🏥', q: ['nwr["amenity"="hospital"]', 'nwr["amenity"="clinic"]'] },
  { id: 'pharmacy',    label: 'Eczane',       emoji: '💊', q: ['nwr["amenity"="pharmacy"]'] },
  { id: 'atm',         label: 'ATM',          emoji: '🏧', q: ['nwr["amenity"="atm"]', 'nwr["amenity"="bank"]["atm"="yes"]'] },
  { id: 'parking',     label: 'Otopark',      emoji: '🅿️', q: ['nwr["amenity"="parking"]'] },
  { id: 'market',      label: 'Market',       emoji: '🛒', q: ['nwr["shop"="supermarket"]', 'nwr["shop"="convenience"]'] },
  { id: 'hotel',       label: 'Otel',         emoji: '🏨', q: ['nwr["tourism"="hotel"]', 'nwr["tourism"="guest_house"]'] },
  { id: 'police',      label: 'Polis',        emoji: '👮', q: ['nwr["amenity"="police"]'] },
  { id: 'attraction',  label: 'Turistik',     emoji: '🏛️', q: ['nwr["tourism"="attraction"]', 'nwr["tourism"="museum"]', 'nwr["tourism"="viewpoint"]', 'nwr["historic"="monument"]'] },
];

const cache = new Map();

export async function findPOIs(catId, lat, lon, radius = 3000) {
  const cat = POI_CATS.find((c) => c.id === catId);
  if (!cat) return [];
  const key = `${catId}:${lat.toFixed(3)}:${lon.toFixed(3)}:${radius}`;
  if (cache.has(key)) return cache.get(key);

  const body = `[out:json][timeout:20];(${cat.q.map((q) => `${q}(around:${radius},${lat},${lon});`).join('')});out center tags 60;`;
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 25000);
  let data;
  try {
    const r = await fetch(CONFIG.overpass, {
      method: 'POST',
      body: 'data=' + encodeURIComponent(body),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      signal: ctrl.signal,
    });
    if (!r.ok) throw new Error(r.status === 429 ? 'Sunucu yoğun, birkaç saniye sonra tekrar deneyin' : `HTTP ${r.status}`);
    data = await r.json();
  } finally {
    clearTimeout(t);
  }

  const out = (data.elements || [])
    .map((e) => {
      const la = e.lat ?? e.center?.lat, lo = e.lon ?? e.center?.lon;
      if (la == null) return null;
      const tg = e.tags || {};
      return {
        id: `${e.type}/${e.id}`,
        cat: cat.id,
        emoji: cat.emoji,
        name: tg.name || tg.brand || tg.operator || cat.label,
        brand: tg.brand || tg.operator || '',
        lat: la, lon: lo,
        dist: haversine([lat, lon], [la, lo]),
        hours: tg.opening_hours || '',
        phone: tg.phone || tg['contact:phone'] || '',
        website: tg.website || tg['contact:website'] || '',
        addr: [tg['addr:street'], tg['addr:housenumber']].filter(Boolean).join(' No:') + (tg['addr:district'] ? ', ' + tg['addr:district'] : ''),
        extra: extraInfo(cat.id, tg),
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.dist - b.dist);

  cache.set(key, out);
  return out;
}

function extraInfo(cat, t) {
  const x = [];
  if (cat === 'fuel') {
    if (t['fuel:diesel'] === 'yes') x.push('Dizel');
    if (t['fuel:lpg'] === 'yes') x.push('LPG');
    if (t['fuel:octane_95'] === 'yes') x.push('Benzin 95');
  }
  if (cat === 'charging') {
    if (t.capacity) x.push(`${t.capacity} soket`);
    if (t['socket:type2_combo']) x.push('CCS');
    if (t['socket:type2']) x.push('Type 2');
    if (t['socket:chademo']) x.push('CHAdeMO');
  }
  if (cat === 'parking') {
    if (t.fee === 'yes') x.push('Ücretli'); else if (t.fee === 'no') x.push('Ücretsiz');
    if (t.capacity) x.push(`${t.capacity} araç`);
  }
  if (cat === 'pharmacy' && t.dispensing === 'yes') x.push('Reçeteli');
  if (cat === 'hospital' && t.emergency === 'yes') x.push('Acil servis');
  if (t.stars) x.push(`${t.stars}★`);
  if (t.cuisine) x.push(t.cuisine.replace(/_/g, ' ').replace(/;/g, ', '));
  return x.join(' · ');
}

// Rota üzerindeki yerden hız sınırı (OSM maxspeed etiketi)
let speedCache = { key: '', val: null };
export async function speedLimitAt(lat, lon) {
  const key = `${lat.toFixed(4)},${lon.toFixed(4)}`;
  if (speedCache.key === key) return speedCache.val;
  const body = `[out:json][timeout:10];way(around:20,${lat},${lon})["highway"]["maxspeed"];out tags 3;`;
  try {
    const r = await fetch(CONFIG.overpass, {
      method: 'POST',
      body: 'data=' + encodeURIComponent(body),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    });
    if (!r.ok) return null;
    const d = await r.json();
    const w = (d.elements || [])[0];
    let v = null;
    if (w) {
      const ms = w.tags.maxspeed;
      const n = parseInt(ms, 10);
      if (!isNaN(n)) v = /mph/.test(ms) ? Math.round(n * 1.609) : n;
      else if (/TR:urban/i.test(ms)) v = 50;
      else if (/TR:rural/i.test(ms)) v = 90;
      else if (/TR:motorway/i.test(ms)) v = 120;
    }
    speedCache = { key, val: v };
    return v;
  } catch {
    return null;
  }
}
