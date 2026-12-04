// Leaflet harita kurulumu, katmanlar, kullanıcı konum işaretçisi
import { CONFIG } from './config.js';
import { store } from './store.js';

/* global L */
let map, baseLayers = {}, currentBase = null, trafficLayer = null;
let userMarker = null, accuracyCircle = null;

export function initMap() {
  map = L.map('map', {
    center: CONFIG.defaultCenter,
    zoom: CONFIG.defaultZoom,
    zoomControl: false,
    attributionControl: true,
    tapHold: true,
    worldCopyJump: true,
  });
  map.attributionControl.setPrefix('<a href="https://leafletjs.com">Leaflet</a>');

  for (const [k, t] of Object.entries(CONFIG.tiles)) {
    baseLayers[k] = L.tileLayer(t.url, {
      attribution: t.attribution,
      maxZoom: t.maxZoom,
      subdomains: t.subdomains || 'abc',
      crossOrigin: true,
      detectRetina: false,
    });
  }
  applyMapStyle();
  return map;
}

export const getMap = () => map;

export function resolvedStyle() {
  const s = store.settings().mapStyle;
  if (s !== 'auto') return s;
  return document.documentElement.dataset.theme === 'dark' ? 'night' : 'standard';
}

export function applyMapStyle() {
  const style = resolvedStyle();
  const layer = baseLayers[style] || baseLayers.standard;
  if (currentBase === layer) return;
  if (currentBase) map.removeLayer(currentBase);
  layer.addTo(map);
  layer.bringToBack();
  currentBase = layer;
  document.body.dataset.mapstyle = style;
}

export function trafficAvailable() {
  return !!CONFIG.tomtomKey;
}

export function setTraffic(on) {
  if (!trafficAvailable()) return false;
  if (on) {
    if (!trafficLayer) {
      trafficLayer = L.tileLayer(
        `https://api.tomtom.com/traffic/map/4/tile/flow/relative0/{z}/{x}/{y}.png?key=${encodeURIComponent(CONFIG.tomtomKey)}`,
        { opacity: 0.85, maxZoom: 20, attribution: 'Trafik &copy; TomTom', zIndex: 5 }
      );
    }
    trafficLayer.addTo(map);
  } else if (trafficLayer) {
    map.removeLayer(trafficLayer);
  }
  return true;
}

let lastIconKey = '';
function userIcon(heading, nav) {
  const has = heading != null && !isNaN(heading);
  const rot = has ? Math.round(heading) : 0;
  if (nav) {
    return L.divIcon({
      className: 'user-loc',
      html: `<div class="u-wrap moving"><div class="u-nav" style="transform:rotate(${rot}deg)"><svg viewBox="0 0 32 36"><path d="M16 1 30 34 16 26 2 34z" fill="#2f7bff" stroke="#fff" stroke-width="2.5" stroke-linejoin="round"/></svg></div></div>`,
      iconSize: [44, 44], iconAnchor: [22, 22],
    });
  }
  const arrow = has ? `<div class="u-arrow" style="transform:rotate(${rot}deg)"></div>` : '';
  return L.divIcon({
    className: 'user-loc',
    html: `<div class="u-wrap">${arrow}<div class="u-dot"></div><div class="u-pulse"></div></div>`,
    iconSize: [44, 44],
    iconAnchor: [22, 22],
  });
}

export function updateUserMarker(lat, lon, accuracy, heading, nav = false) {
  const ll = [lat, lon];
  const key = `${nav}:${heading == null || isNaN(heading) ? 'x' : Math.round(heading / 4)}`;
  if (!userMarker) {
    userMarker = L.marker(ll, { icon: userIcon(heading, nav), zIndexOffset: 1000, interactive: false }).addTo(map);
    accuracyCircle = L.circle(ll, { radius: accuracy || 0, className: 'acc-circle', interactive: false }).addTo(map);
    lastIconKey = key;
  } else {
    userMarker.setLatLng(ll);
    if (key !== lastIconKey) { userMarker.setIcon(userIcon(heading, nav)); lastIconKey = key; }
    accuracyCircle.setLatLng(ll).setRadius(nav ? 0 : Math.min(accuracy || 0, 500));
  }
}

export function pinIcon(kind) {
  const cls = { start: 'pin-start', end: 'pin-end', pick: 'pin-pick', stop: 'pin-stop' }[kind] || 'pin-pick';
  return L.divIcon({
    className: 'pin ' + cls,
    html: `<svg viewBox="0 0 32 42" width="32" height="42"><path d="M16 0C7.2 0 0 7 0 15.7 0 27.5 16 42 16 42s16-14.5 16-26.3C32 7 24.8 0 16 0z"/><circle cx="16" cy="15.5" r="6.2" fill="#fff"/></svg>`,
    iconSize: [32, 42],
    iconAnchor: [16, 41],
    popupAnchor: [0, -36],
  });
}

export function emojiIcon(emoji, cls = '') {
  return L.divIcon({
    className: 'emoji-pin ' + cls,
    html: `<span>${emoji}</span>`,
    iconSize: [34, 34],
    iconAnchor: [17, 17],
    popupAnchor: [0, -14],
  });
}
