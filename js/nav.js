// Navigasyon motoru: konumu rotaya oturtur, kalan mesafe/süre, sonraki dönüş,
// sesli komutlar, rotadan sapma ile yeniden rota, varış ve hız sınırı uyarıları.
import { CONFIG } from './config.js';
import { haversine, nearestOnSegment } from './util.js';
import { phrase } from './voicepacks.js';
import { voiceNav } from './voice.js';
import { speedLimitAt } from './poi.js';
import { REPORT_TYPES } from './reports.js';
import { store } from './store.js';

export class Navigator {
  constructor({ onUpdate, onReroute, onArrive, onApproach, onVia }) {
    this.onVia = onVia;
    this.onUpdate = onUpdate;
    this.onReroute = onReroute;
    this.onArrive = onArrive;
    this.onApproach = onApproach;
    this.active = false;
    this.reports = [];
  }

  start(route, dest, { simulated = false } = {}) {
    this.route = route;
    this.dest = dest;
    this.simulated = simulated;
    this.active = true;
    this.segIdx = 0;
    this.along = 0;
    this.announced = new Map();     // stepIndex -> Set(threshold)
    this.offCount = 0;
    this.rerouting = false;
    this.approachSent = false;
    this.arrived = false;
    this.lastLimitCheck = { t: 0, pos: null };
    this.speedLimit = null;
    this.overSpeedAt = 0;
    this.reportAlerted = new Set();
    this.startedAt = Date.now();
    this.lastGoodSpeed = 0;
    this.cameras = [];
    this.camAlerted = new Set();
    this.lastGoodAt = Date.now();
    const small = route.mode === 'foot' || route.mode === 'bike';
    this.thresholds = small ? [250, 80, 20] : CONFIG.nav.announce;
    const first = route.steps[0];
    const second = route.steps[1];
    if (first && second) {
      voiceNav.say(phrase('start', { step: second, dist: second.along }), { priority: true });
      // Başlangıçta okunan mesafeden büyük eşikleri tekrar okuma
      this.announced.set(1, new Set(this.thresholds.filter((x) => x >= second.along * 0.8)));
    }
  }

  replaceRoute(route) {
    this.route = route;
    this.cameras = [];
    this.segIdx = 0;
    this.along = 0;
    this.announced = new Map();
    this.offCount = 0;
    this.rerouting = false;
  }

  stop() {
    this.active = false;
    voiceNav.stop();
  }

  setReports(list) { this.reports = list || []; }
  setCameras(list) { this.cameras = list || []; this.camAlerted = new Set(); }

  // GPS yokken (tünel): son iyi hızla rota üzerinde ilerle
  deadReckon(dtSec) {
    if (!this.active || this.arrived || !this.route) return null;
    if (Date.now() - this.lastGoodAt > 180000) return null; // 3 dk'dan uzun tahmin yapma
    const v = Math.min(this.lastGoodSpeed || 0, 36); // en fazla ~130 km/s
    if (v < 1) return null;
    const r = this.route;
    const target = Math.min(r.distance - 5, this.along + v * dtSec);
    let i = r.cum.findIndex((c) => c > target);
    if (i <= 0) i = Math.max(1, r.coords.length - 1);
    const a = r.coords[i - 1], b = r.coords[i];
    const seg = (r.cum[i] - r.cum[i - 1]) || 1;
    const t = Math.min(1, Math.max(0, (target - r.cum[i - 1]) / seg));
    const pt = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    const toR = Math.PI / 180;
    const y = Math.sin((b[1] - a[1]) * toR) * Math.cos(b[0] * toR);
    const x = Math.cos(a[0] * toR) * Math.sin(b[0] * toR) - Math.sin(a[0] * toR) * Math.cos(b[0] * toR) * Math.cos((b[1] - a[1]) * toR);
    const heading = ((Math.atan2(y, x) / toR) + 360) % 360;
    const fix = { lat: pt[0], lon: pt[1], acc: 5, speed: v, heading, t: Date.now(), estimated: true };
    this.segIdx = Math.max(0, i - 1);
    this.feed(fix);
    return fix;
  }

  feed(fix) {
    if (!this.active || !fix || this.arrived) return;
    const est = !!fix.estimated;
    // Zayıf GPS (tünel, köprü altı, yüksek binalar): rotadan sapma sayılmaz
    const weak = est || (fix.acc || 0) > 60;
    // Gerçek ama çok kötü konum: tahmini konumu geriye çekmesin, yanlış yeniden rota üretmesin
    if (!est && (fix.acc || 0) > 60) return;
    if (!weak) {
      this.lastGoodAt = Date.now();
      if (fix.speed != null && fix.speed >= 0) this.lastGoodSpeed = fix.speed;
    }
    const r = this.route;
    const p = [fix.lat, fix.lon];

    // --- Rotaya oturt (arama penceresi) ---
    let best = { d: Infinity, i: this.segIdx, pt: r.coords[0], t: 0 };
    const from = Math.max(0, this.segIdx - 60);
    const to = Math.min(r.coords.length - 1, this.segIdx + 400);
    for (let i = from; i < to; i++) {
      const s = nearestOnSegment(p, r.coords[i], r.coords[i + 1]);
      const d = haversine(p, s.point);
      if (d < best.d) best = { d, i, pt: s.point, t: s.t };
    }
    // Pencerede bulunamazsa tüm rotayı tara
    if (best.d > 150) {
      for (let i = 0; i < r.coords.length - 1; i++) {
        const s = nearestOnSegment(p, r.coords[i], r.coords[i + 1]);
        const d = haversine(p, s.point);
        if (d < best.d) best = { d, i, pt: s.point, t: s.t };
      }
    }
    this.segIdx = best.i;
    this.along = r.cum[best.i] + haversine(r.coords[best.i], best.pt);
    const remaining = Math.max(0, r.distance - this.along);
    const remainingTime = r.distance ? r.duration * (remaining / r.distance) : 0;
    const toDest = haversine(p, [this.dest.lat, this.dest.lon]);

    // --- Varış ---
    if (toDest < CONFIG.nav.arriveMeters || (remaining < CONFIG.nav.arriveMeters && best.d < 60)) {
      this.arrived = true;
      voiceNav.say(phrase('arrive'), { priority: true });
      this.onArrive?.();
      return;
    }
    if (!this.approachSent && remaining < CONFIG.nav.approachMeters) {
      this.approachSent = true;
      this.onApproach?.(remaining);
    }

    // --- Ara durak geçildi mi? ---
    for (const st of r.steps) {
      if (st.via && !st.viaDone && this.along >= st.along - 30) {
        st.viaDone = true;
        this.onVia?.(st);
      }
    }

    // --- Rotadan sapma ---
    const tol = Math.max(CONFIG.nav.offRouteMeters, Math.min(fix.acc || 0, 80));
    if (best.d > tol && !this.simulated && !weak) {
      this.offCount++;
      if (this.offCount >= CONFIG.nav.offRouteFixes && !this.rerouting) {
        this.rerouting = true;
        voiceNav.say(phrase('reroute'), { priority: true });
        this.onReroute?.(fix);
      }
    } else {
      this.offCount = 0;
    }

    // --- Sonraki manevra ---
    let nextIdx = r.steps.findIndex((s, k) => k > 0 && !s.viaDepart && s.along > this.along + 3);
    if (nextIdx < 0) nextIdx = r.steps.length - 1;
    const next = r.steps[nextIdx];
    const distToNext = Math.max(0, next.along - this.along);
    const after = r.steps[nextIdx + 1];

    // --- Sesli komutlar ---
    if (!this.rerouting) {
      const done = this.announced.get(nextIdx) || new Set();
      for (const th of this.thresholds) {
        if (distToNext <= th && !done.has(th)) {
          // Bu eşik ve daha büyükleri okundu say (geç yakalanan eşikleri tekrar okuma)
          this.thresholds.filter((x) => x >= th).forEach((x) => done.add(x));
          const stepLen = next.along - (r.steps[nextIdx - 1]?.along || 0);
          if (th === this.thresholds[0] && stepLen < th * 0.6) break; // kısa adımda uzak uyarıyı atla
          const isLast = th === this.thresholds[this.thresholds.length - 1];
          const withThen = after && isLast && after.along - next.along < 120 && after.maneuver.type !== 'arrive' && !after.viaDepart && !next.via;
          const txt = phrase('turn', { step: next, dist: isLast ? 0 : distToNext, then: withThen ? after : null });
          voiceNav.say(txt);
          break;
        }
      }
      this.announced.set(nextIdx, done);
    }

    // --- Hız sınırı (OSM maxspeed) ---
    const speedKmh = fix.speed != null ? fix.speed * 3.6 : null;
    const moved = this.lastLimitCheck.pos ? haversine(this.lastLimitCheck.pos, p) : Infinity;
    if (!this.simulated && !est && Date.now() - this.lastLimitCheck.t > 20000 && moved > 150) {
      this.lastLimitCheck = { t: Date.now(), pos: p };
      speedLimitAt(best.pt[0], best.pt[1]).then((v) => { this.speedLimit = v; });
    }
    let overSpeed = false;
    if (this.speedLimit && speedKmh != null && speedKmh > this.speedLimit + 5) {
      overSpeed = true;
      if (store.settings().speedWarn && Date.now() - this.overSpeedAt > 60000) {
        this.overSpeedAt = Date.now();
        voiceNav.say(phrase('overspeed'));
      }
    }

    // --- İlerideki topluluk bildirimleri ---
    let alert = null;
    for (const rep of this.reports) {
      if (this.reportAlerted.has(rep.id)) continue;
      const dHere = haversine(p, [rep.lat, rep.lon]);
      if (dHere > 900) continue;
      // Rotaya yakın ve önümüzde mi?
      let onRoute = false, repAlong = 0;
      for (let i = this.segIdx; i < Math.min(r.coords.length - 1, this.segIdx + 250); i++) {
        const s = nearestOnSegment([rep.lat, rep.lon], r.coords[i], r.coords[i + 1]);
        if (haversine(s.point, [rep.lat, rep.lon]) < 40) { onRoute = true; repAlong = r.cum[i]; break; }
      }
      if (onRoute && repAlong >= this.along - 10 && repAlong - this.along < 800) {
        this.reportAlerted.add(rep.id);
        const t = REPORT_TYPES[rep.type];
        if (t) {
          alert = `${t.emoji} İleride ${t.label.toLowerCase()} bildirildi`;
          voiceNav.say(phrase('report', { label: t.label.toLowerCase() }));
        }
      }
    }

    // --- Radarlar (OpenStreetMap) ---
    let camera = null;
    for (const c of this.cameras || []) {
      const d = c.along - this.along;
      if (d < -15) continue;
      if (d > 1200) break;
      camera = { ...c, dist: Math.max(0, d) };
      const small = this.route.mode === 'foot' || this.route.mode === 'bike';
      if (!small && d <= 600 && d > 20 && !this.camAlerted.has(c.id)) {
        this.camAlerted.add(c.id);
        voiceNav.say(phrase('camera', { dist: d, limit: c.limit || this.speedLimit }), { priority: true });
      }
      break;
    }

    this.onUpdate?.({
      camera,
      fix, snapped: best.pt, offRoute: best.d, along: this.along,
      remaining, remainingTime, next, nextIdx, distToNext, after,
      speedKmh, speedLimit: this.speedLimit, overSpeed, alert, weak, estimated: est,
    });
  }
}
