// Adres arama (Photon, yedek: Nominatim) ve ters geocoding (Nominatim)
import { CONFIG } from './config.js';
import { fetchJSON } from './util.js';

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

export async function searchPlaces(q, near) {
  q = q.trim();
  if (q.length < 2) return [];
  const coord = parseCoords(q);
  if (coord) return [{ name: `${coord[0].toFixed(5)}, ${coord[1].toFixed(5)}`, addr: 'Koordinat', lat: coord[0], lon: coord[1], type: 'Koordinat' }];

  const bias = near || { lat: CONFIG.defaultCenter[0], lon: CONFIG.defaultCenter[1] };
  try {
    const url = `${CONFIG.photon}?q=${encodeURIComponent(q)}&limit=8&lat=${bias.lat}&lon=${bias.lon}&location_bias_scale=0.3`;
    const data = await fetchJSON(url, {}, 8000);
    const res = (data.features || []).map((f) => {
      const lb = photonLabel(f.properties);
      return { ...lb, lat: f.geometry.coordinates[1], lon: f.geometry.coordinates[0], cc: f.properties.countrycode };
    });
    // Türkiye sonuçlarını öne al
    res.sort((a, b) => (b.cc === 'TR') - (a.cc === 'TR'));
    if (res.length) return res;
  } catch (e) {
    console.warn('Photon hata, Nominatim deneniyor', e);
  }
  await nominatimThrottle();
  const url = `${CONFIG.nominatim}/search?format=jsonv2&q=${encodeURIComponent(q)}&limit=8&addressdetails=1&accept-language=tr&countrycodes=tr`;
  const data = await fetchJSON(url, { headers: { Accept: 'application/json' } }, 10000);
  return data.map((d) => ({
    name: d.name || d.display_name.split(',')[0],
    addr: d.display_name.split(',').slice(1, 4).join(',').trim(),
    lat: +d.lat, lon: +d.lon,
    type: TYPE_TR[d.type] || TYPE_TR[d.category] || '',
  }));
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
