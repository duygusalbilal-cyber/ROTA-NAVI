// Topluluk bildirimleri (Waze tarzı): kaza, radar, yol çalışması, tehlike, kapalı yol, trafik
// Firebase varsa tüm kullanıcılarla gerçek zamanlı paylaşılır; yoksa yalnızca bu cihazda tutulur.
import { auth } from './auth.js';
import { uid } from './util.js';

export const REPORT_TYPES = {
  accident: { label: 'Kaza',           emoji: '💥', ttl: 2 },
  radar:    { label: 'Radar',          emoji: '📸', ttl: 6 },
  police:   { label: 'Polis',          emoji: '🚓', ttl: 2 },
  works:    { label: 'Yol çalışması',  emoji: '🚧', ttl: 72 },
  hazard:   { label: 'Tehlike',        emoji: '⚠️', ttl: 3 },
  closed:   { label: 'Kapalı yol',     emoji: '⛔', ttl: 24 },
  jam:      { label: 'Yoğun trafik',   emoji: '🚦', ttl: 1 },
};

const LKEY = 'rotanavi.reports';
let reports = [];
const subs = new Set();
let unsub = null;

const emit = () => subs.forEach((f) => f(reports));

function loadLocal() {
  try { return JSON.parse(localStorage.getItem(LKEY) || '[]').filter((r) => r.expiresAt > Date.now()); }
  catch { return []; }
}

export const reportsSvc = {
  shared: () => !!(auth.enabled() && auth.db()),
  list: () => reports,
  subscribe(f) { subs.add(f); f(reports); return () => subs.delete(f); },

  start() {
    if (unsub) { unsub(); unsub = null; }
    const fb = auth.db();
    if (!fb) {
      reports = loadLocal();
      emit();
      return;
    }
    const { collection, query, where, onSnapshot, limit } = fb.fsM;
    const q = query(collection(fb.db, 'reports'), where('expiresAt', '>', Date.now()), limit(400));
    unsub = onSnapshot(q, (snap) => {
      reports = snap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((r) => r.expiresAt > Date.now());
      emit();
    }, (e) => {
      console.warn('Bildirimler okunamadı', e);
      reports = loadLocal();
      emit();
    });
  },

  async add(type, lat, lon, note = '') {
    const t = REPORT_TYPES[type];
    if (!t) throw new Error('Geçersiz bildirim');
    const now = Date.now();
    const r = { type, lat, lon, note: note.slice(0, 140), createdAt: now, expiresAt: now + t.ttl * 3600e3, votes: 1 };
    const fb = auth.db();
    if (fb) {
      const u = auth.user();
      if (!u) throw new Error('Topluluğa bildirim göndermek için giriş yapın');
      const { collection, addDoc } = fb.fsM;
      await addDoc(collection(fb.db, 'reports'), { ...r, uid: u.uid });
    } else {
      const local = loadLocal();
      local.push({ ...r, id: uid(), local: true });
      localStorage.setItem(LKEY, JSON.stringify(local));
      reports = local;
      emit();
    }
  },

  async remove(id) {
    const fb = auth.db();
    if (fb) {
      const { doc, deleteDoc } = fb.fsM;
      await deleteDoc(doc(fb.db, 'reports', id));
    } else {
      const local = loadLocal().filter((r) => r.id !== id);
      localStorage.setItem(LKEY, JSON.stringify(local));
      reports = local;
      emit();
    }
  },
};
