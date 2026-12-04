// Adres arama (Photon, yedek: Nominatim) ve ters geocoding (Nominatim)
import { CONFIG } from './config.js';
import { fetchJSON, haversine } from './util.js';

const TYPE_TR = {
  city: 'Şehir', town: 'İlçe', village: 'Köy', suburb: 'Mahalle', neighbourhood: 'Mahalle', quarter: 'Mahalle',
  street: 'Sokak', residential: 'Sokak', primary: 'Cadde', secondary: 'Cadde', tertiary: 'Cadde',
  house: 'Adres', fuel: 'Benzin istasyonu', restaurant: 'Restoran', cafe: 'Kafe', hospital: 'Hastane',
  pharmacy: 'Eczane', atm: 'ATM', parking: 'Otopark', supermarket: 'Market', hotel: 'Otel', police: 'Polis',
  attraction: 'Turistik yer', museum: 'Müze', school: 'Okul', university: 'Üniversite', mosque: 'Cami',
  park: 'Park', bus_station: 'Otogar', aerodrome: 'Havalimanı', station: 'İstasyon', state: 'İl', county: 'İlçe',
  district: 'İlçe', administrative: 'Bölge',
};

function photonLabel(p) {
  const name = p.name || [p.street, p.housenumber].filter(Boolean).join(' ') || p.city || 'İsimsiz yer';
  const parts = [];
  if (p.street && p.name && p.name !== p.street) parts.push([p.street, p.housenumber].filter(Boolean).join(' No:'));
  for (const k of ['district', 'locality', 'city', 'county', 'state']) {
    if (p[k] && p[k] !== name && !parts.includes(p[k])) parts.push(p[k]);
  }
  if (p.country && p.countrycode !== 'TR') parts.push(p.country);
  return { name, addr: parts.slice(0, 4).join(', '), type: TYPE_TR[p.osm_value] || TYPE_TR[p.type] || '' };
}

let lastNominatim = 0;
async function nominatimThrottle() {
  // Nominatim kullanım politikası: saniyede en fazla 1 istek
  const wait = Math.max(0, lastNominatim + 1100 - Date.now());
  if (wait) await new Promise((r) => setTimeout(r, wait));
  lastNominatim = Date.now();
}

const norm = (t) => (t || '').toLocaleLowerCase('tr-TR')
  .replace(/[çc]/g, 'c').replace(/[ğg]/g, 'g').replace(/[ıi]/g, 'i').replace(/[öo]/g, 'o').replace(/[şs]/g, 's').replace(/[üu]/g, 'u');

async function photon(q, bias, bbox, limit = 10) {
  let url = `${CONFIG.photon}?q=${encodeURIComponent(q)}&limit=${limit}`;
  if (bias) url += `&lat=${bias.lat}&lon=${bias.lon}`;
  if (bbox) url += `&bbox=${bbox.join(',')}`;
  const data = await fetchJSON(url, {}, 8000);
  return (data.features || []).map((f) => {
    const lb = photonLabel(f.properties);
    return { ...lb, lat: f.geometry.coordinates[1], lon: f.geometry.coordinates[0], cc: f.properties.countrycode, key: `${f.properties.osm_type}${f.properties.osm_id}` };
  });
}

async function nominatim(q, near) {
  await nominatimThrottle();
  let url = `${CONFIG.nominatim}/search?format=jsonv2&q=${encodeURIComponent(q)}&limit=8&addressdetails=1&accept-language=tr&countrycodes=tr`;
  if (near) url += `&viewbox=${near.lon - 0.7},${near.lat + 0.5},${near.lon + 0.7},${near.lat - 0.5}`;
  const data = await fetchJSON(url, { headers: { Accept: 'application/json' } }, 10000);
  return data.map((d) => ({
    name: d.name || d.display_name.split(',')[0],
    addr: d.display_name.split(',').slice(1, 4).join(',').trim(),
    lat: +d.lat, lon: +d.lon, cc: 'TR',
    type: TYPE_TR[d.type] || TYPE_TR[d.category] || '',
    key: `${(d.osm_type || '')[0]?.toUpperCase()}${d.osm_id}`,
  }));
}

// Arama: önce kullanıcının çevresi (~60 km), sonra Türkiye, en son dünya.
// deep=true (Enter / Ara) ise Nominatim de denenir.
export async function searchPlaces(q, near, { deep = false } = {}) {
  q = q.trim();
  if (q.length < 2) return [];
  const coord = parseCoords(q);
  if (coord) return [{ name: `${coord[0].toFixed(5)}, ${coord[1].toFixed(5)}`, addr: 'Koordinat', lat: coord[0], lon: coord[1], type: 'Koordinat' }];

  const bias = near || { lat: CONFIG.defaultCenter[0], lon: CONFIG.defaultCenter[1] };
  const localBox = near ? [near.lon - 0.7, near.lat - 0.5, near.lon + 0.7, near.lat + 0.5] : null;
  const TR_BOX = [25.6, 35.8, 44.9, 42.2];

  const jobs = [
    localBox ? photon(q, bias, localBox, 10).catch(() => []) : Promise.resolve([]),
    photon(q, bias, TR_BOX, 10).catch(() => []),
    photon(q, bias, null, 6).catch(() => null),
  ];
  // Birden fazla kelime: en uzun kelimeyle de yerel ara ("Now Bomonti" → "Bomonti")
  const words = q.split(/\s+/).filter((w) => w.length >= 3);
  if (localBox && words.length > 1) {
    const longest = [...words].sort((a, b) => b.length - a.length)[0];
    jobs.push(photon(longest, bias, localBox, 6).then((r) => r.map((x) => ({ ...x, partial: true }))).catch(() => []));
  }
  const [local, tr, world, partial = []] = await Promise.all(jobs);
  let all = [...local, ...tr, ...partial, ...(world || [])];

  if (deep || (!local.length && !tr.length)) {
    try { all = [...(await nominatim(q, near)), ...all]; } catch {}
  }
  if (!all.length && world === null) throw new Error('Arama servisine ulaşılamadı');

  // Tekilleştir
  const seen = new Set();
  all = all.filter((r) => {
    const k = r.key || `${r.name}:${r.lat.toFixed(4)}:${r.lon.toFixed(4)}`;
    const k2 = `${norm(r.name)}:${r.lat.toFixed(3)}:${r.lon.toFixed(3)}`;
    if (seen.has(k) || seen.has(k2)) return false;
    seen.add(k); seen.add(k2);
    return true;
  });

  // Türkiye sonucu varsa yurt dışını gösterme
  if (all.some((r) => r.cc === 'TR')) all = all.filter((r) => r.cc === 'TR' || !r.cc);

  // Sırala: isim eşleşmesi + yakınlık
  const qn = norm(q), toks = qn.split(/\s+/).filter(Boolean);
  for (const r of all) {
    const nn = norm(r.name) + ' ' + norm(r.addr);
    const hits = toks.filter((t) => nn.includes(t)).length;
    r.dist = haversine([bias.lat, bias.lon], [r.lat, r.lon]);
    let score = hits / toks.length * 3;
    if (norm(r.name).startsWith(toks[0])) score += 1;
    if (r.partial) score -= 0.5;
    score -= Math.log10(1 + r.dist / 1000) * (near ? 0.9 : 0.2); // yakın olan öne
    r.score = score;
  }
  all.sort((a, b) => b.score - a.score);
  return all.slice(0, 8);
}

export async function reverseGeocode(lat, lon) {
  await nominatimThrottle();
  try {
    const d = await fetchJSON(
      `${CONFIG.nominatim}/reverse?format=jsonv2&lat=${lat}&lon=${lon}&zoom=18&addressdetails=1&accept-language=tr`,
      {}, 10000
    );
    const a = d.address || {};
    const street = [a.road, a.house_number].filter(Boolean).join(' No:');
    const name = d.name || street || a.neighbourhood || a.suburb || a.village || a.town || 'Seçilen konum';
    const addr = [street !== name ? street : '', a.suburb || a.neighbourhood, a.town || a.city_district || a.county, a.province || a.city || a.state]
      .filter(Boolean).filter((v, i, arr) => arr.indexOf(v) === i).join(', ');
    return { name, addr, lat, lon };
  } catch {
    return { name: 'Seçilen konum', addr: `${lat.toFixed(5)}, ${lon.toFixed(5)}`, lat, lon };
  }
}

function parseCoords(q) {
  const m = q.match(/^\s*(-?\d{1,2}(?:[.,]\d+)?)\s*[,; ]\s*(-?\d{1,3}(?:[.,]\d+)?)\s*$/);
  if (!m) return null;
  const lat = parseFloat(m[1].replace(',', '.')), lon = parseFloat(m[2].replace(',', '.'));
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return [lat, lon];
}
