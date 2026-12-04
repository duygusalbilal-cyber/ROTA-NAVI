// Kullanıcı verisi: favoriler, ev/iş, son aramalar, geçmiş, ayarlar.
// Yerelde localStorage'da tutulur; giriş yapılmışsa auth.js bulutla eşitler.

const KEY = 'rotanavi.v1';

const DEFAULTS = {
  favorites: [],      // {id,name,lat,lon,addr}
  home: null,         // {name,lat,lon,addr}
  work: null,
  recents: [],        // {name,lat,lon,addr,t}
  history: [],        // {from,to,mode,dist,dur,t}
  settings: {
    theme: 'auto',          // auto | dark | light
    mapStyle: 'auto',       // auto | standard | night | satellite
    voice: true,
    voiceRate: 1.0,
    voicePack: 'standard',
    navRotate: true,
    voiceName: '',
    mode: 'car',            // car | moto | bike | foot | transit
    avoidTolls: false,
    avoidMotorways: false,
    avoidFerries: false,
    fuelConsumption: 7.0,   // L/100 km
    fuelPrice: 45.0,        // TL/L
    speedWarn: true,
    arriveNotify: true,
  },
  updatedAt: 0,
};

let state = load();
const listeners = new Set();
let cloudPush = null;

function load() {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (!raw) return structuredClone(DEFAULTS);
    return { ...structuredClone(DEFAULTS), ...raw, settings: { ...DEFAULTS.settings, ...(raw.settings || {}) } };
  } catch {
    return structuredClone(DEFAULTS);
  }
}

function save(push = true) {
  state.updatedAt = Date.now();
  try { localStorage.setItem(KEY, JSON.stringify(state)); } catch {}
  listeners.forEach((f) => f(state));
  if (push && cloudPush) cloudPush(state);
}

export const store = {
  get: () => state,
  settings: () => state.settings,
  subscribe: (f) => { listeners.add(f); return () => listeners.delete(f); },
  setCloudPush: (fn) => { cloudPush = fn; },

  // Buluttan gelen veriyi birleştir (daha yeni olan kazanır)
  replaceFromCloud(data) {
    if (!data || (data.updatedAt || 0) <= state.updatedAt) return false;
    state = { ...structuredClone(DEFAULTS), ...data, settings: { ...DEFAULTS.settings, ...(data.settings || {}) } };
    try { localStorage.setItem(KEY, JSON.stringify(state)); } catch {}
    listeners.forEach((f) => f(state));
    return true;
  },

  setSetting(k, v) { state.settings[k] = v; save(); },

  addRecent(p) {
    state.recents = [{ ...p, t: Date.now() }, ...state.recents.filter((r) => !(near(r, p)))].slice(0, 15);
    save();
  },
  clearRecents() { state.recents = []; save(); },

  isFavorite: (p) => state.favorites.some((f) => near(f, p)),
  toggleFavorite(p) {
    if (store.isFavorite(p)) state.favorites = state.favorites.filter((f) => !near(f, p));
    else state.favorites.unshift({ id: Date.now().toString(36), name: p.name, lat: p.lat, lon: p.lon, addr: p.addr || '' });
    save();
    return store.isFavorite(p);
  },
  removeFavorite(id) { state.favorites = state.favorites.filter((f) => f.id !== id); save(); },

  setPlace(kind, p) { state[kind] = p ? { name: p.name, lat: p.lat, lon: p.lon, addr: p.addr || '' } : null; save(); },

  addHistory(h) { state.history = [{ ...h, t: Date.now() }, ...state.history].slice(0, 50); save(); },
  clearHistory() { state.history = []; save(); },
};

function near(a, b) {
  return Math.abs(a.lat - b.lat) < 1e-4 && Math.abs(a.lon - b.lon) < 1e-4;
}
