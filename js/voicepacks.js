// Ses paketleri: aynı yönlendirmeyi farklı kişiliklerle söyler.
// Güvenlik için her cümle mesafeyi ve yönü mutlaka içerir; şaka bilgiyi gizlemez.
import { spokenText } from './instructions.js';
import { store } from './store.js';

export const PACKS = {
  standard: { label: 'Standart', desc: 'Sade, resmi yönlendirme', pitch: 1.0, rate: 1.0 },
  sapsik:   { label: 'Şapşik Kız 💅', desc: 'Cilveli, şakacı, biraz da azarlayan', pitch: 1.12, rate: 1.05, voice: 'yelda' },
  kanka:    { label: 'Kanka 😎', desc: 'Sokak ağzı, rahat, esprili (Cem sesiyle)', pitch: 0.9, rate: 1.08, voice: 'cem' },
};

export const currentPack = () => PACKS[store.settings().voicePack] ? store.settings().voicePack : 'standard';

const ORD = ['', 'birinci', 'ikinci', 'üçüncü', 'dördüncü', 'beşinci', 'altıncı', 'yedinci', 'sekizinci'];

// Yönü gündelik dille: { pre: 'sağa', verb: 'dön' }
function action(step) {
  const m = step.maneuver || {};
  const mod = m.modifier || 'straight';
  const side = mod.includes('right') ? 'sağ' : mod.includes('left') ? 'sol' : '';
  switch (m.type) {
    case 'depart': return { pre: 'yola', verb: 'çık' };
    case 'roundabout':
    case 'rotary': return { pre: `göbekten ${m.exit ? (ORD[m.exit] || m.exit + '.') : 'doğru'} çıkıştan`, verb: 'çık' };
    case 'exit roundabout':
    case 'exit rotary': return { pre: 'göbekten', verb: 'çık' };
    case 'off ramp': return { pre: `${side === 'sol' ? 'soldaki' : 'sağdaki'} çıkışa`, verb: 'gir' };
    case 'on ramp': return { pre: 'bağlantı yoluna', verb: 'gir' };
    case 'merge': return { pre: 'trafiğe', verb: 'katıl' };
    case 'fork': return side ? { pre: `ayrımda ${side}dan`, verb: 'devam et' } : { pre: 'ayrımda düz', verb: 'devam et' };
  }
  switch (mod) {
    case 'uturn': return { pre: 'U dönüşü', verb: 'yap' };
    case 'slight right': return { pre: 'hafif sağa', verb: 'kır' };
    case 'slight left': return { pre: 'hafif sola', verb: 'kır' };
    case 'sharp right': return { pre: 'keskin sağa', verb: 'dön' };
    case 'sharp left': return { pre: 'keskin sola', verb: 'dön' };
    case 'right': return { pre: 'sağa', verb: 'dön' };
    case 'left': return { pre: 'sola', verb: 'dön' };
    default: return { pre: 'düz', verb: 'devam et' };
  }
}

// "dön" → "dönsene", "kır" → "kırsana" (ünlü uyumu)
function sene(verb) {
  const v = [...verb].reverse().find((c) => 'aeıioöuü'.includes(c));
  return verb + ('aıou'.includes(v) ? 'sana' : 'sene');
}

function dist(m) {
  if (m >= 950) return `${String(Math.round(m / 100) / 10).replace('.', ' virgül ')} kilometre sonra`;
  const r = m >= 300 ? Math.round(m / 100) * 100 : Math.round(m / 50) * 50;
  return `${r} metre sonra`;
}

const camDist = (d) => (d < 120 ? 'hemen ileride' : `${Math.round(d / 50) * 50} metre ileride`);

const last = {};
function pick(key, arr) {
  let i = Math.floor(Math.random() * arr.length);
  if (arr.length > 1 && i === last[key]) i = (i + 1) % arr.length;
  last[key] = i;
  return arr[i];
}
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

// ---- Şapşik Kız
const SAPSIK = {
  far: [
    (d, a) => `${d} ${a.pre} ${sene(a.verb)} len şapşik!`,
    (d, a) => `Bak tatlım, ${d} ${a.pre} ${a.verb}. Kaçırma sakın!`,
    (d, a) => `${cap(d)} ${a.pre} ${a.verb}. Yine kaçırırsan küserim ha!`,
    (d, a) => `Hazır ol yakışıklı, ${d} ${a.pre} ${a.verb}.`,
    (d, a) => `Telefona bakmayı bırak da dinle: ${d} ${a.pre} ${a.verb}.`,
    (d, a) => `Canım benim, ${d} ${a.pre} ${a.verb}, tamam mı?`,
  ],
  now: [
    (a) => `Şimdi ${a.pre} ${sene(a.verb)} şapşik!`,
    (a) => `Hadi hadi, şimdi ${a.pre} ${a.verb}!`,
    (a) => `Tam burada ${a.pre} ${a.verb}, uyuma!`,
    (a) => `Şimdi! ${cap(a.pre)} ${a.verb}, aferin sana.`,
  ],
  start: ['Hadi bakalım yakışıklı, yola çıkıyoruz!', 'Kemerini tak şapşik, gidiyoruz!', 'Ben yol tarif ederim, sen de beni dinlersin. Anlaştık mı?'],
  reroute: ['Yine yanlış yola saptın şapşik! Dur, sana yeni yol buluyorum.', 'Ay hani beni dinleyecektin? Neyse, yeni rota hesaplıyorum.', 'Kayboldun değil mi? Sorun yok, ben buradayım. Yeni rota geliyor.'],
  arrive: ['Geldik şapşik! Bu sefer kaybolmadık, aferin bize.', 'Vardık! Beni iyi gezdirdin ha.', 'İşte geldik tatlım. Park ederken de dikkat et!'],
  soon: (d) => `${cap(d)} geliyoruz, heyecanlandım!`,
  overspeed: ['Yavaş be! Hız sınırını aştın, ceza yersek ben ödemem.', 'Ayağını gazdan çek şapşik, hız sınırını aştın!', 'Formula 1 mi sandın? Hız sınırını aştın, yavaşla!'],
  report: (l) => pick('sr', [`Dikkat et canım, ileride ${l} varmış!`, `Bak ileride ${l} bildirmişler, aman dikkat!`]),
  then: (a) => `Hemen ardından ${a.pre} ${a.verb}.`,
  test: 'Merhaba yakışıklı! 500 metre sonra sağa dönsene len şapşik!',
  camera: (d, l) => pick('cam', [`Radar var şapşik! ${d}${l ? `, sınır ${l}` : ''}. Yavaşla bakayım!`, `Aman tatlım, ${d} radar var${l ? `, hız sınırı ${l}` : ''}. Ceza yemeyelim!`]),
};

// ---- Kanka
const KANKA = {
  far: [
    (d, a) => `Kanka ${d} ${a.pre} ${a.verb}, kafa yapma.`,
    (d, a) => `Bak kardeşim, ${d} ${a.pre} ${a.verb}.`,
    (d, a) => `${cap(d)} ${a.pre} ${a.verb} reis, kaçırma.`,
    (d, a) => `Aslan parçası, ${d} ${a.pre} ${a.verb}.`,
  ],
  now: [
    (a) => `Şimdi ${a.pre} ${a.verb} kanka!`,
    (a) => `Hop! ${cap(a.pre)} ${a.verb}, şimdi!`,
    (a) => `Burası reis, ${a.pre} ${sene(a.verb)}!`,
  ],
  start: ['Bas gaza kanka, gidiyoruz!', 'Yol bizim, müzik senin. Hadi reis!'],
  reroute: ['Kanka yolu kaçırdın ama dert etme, yeni rota çiziyorum.', 'Hayırdır reis, nereye? Neyse, yeni yol buluyorum.'],
  arrive: ['Geldik kanka, helal olsun!', 'Vardık reis! Yolculuk efsaneydi.'],
  soon: (d) => `${cap(d)} varıyoruz kanka.`,
  overspeed: ['Kanka yavaş, hız sınırını aştın!', 'Reis ağır ol, radar var belki. Hız sınırını aştın!'],
  report: (l) => `Kanka dikkat, ileride ${l} varmış.`,
  then: (a) => `Ardından ${a.pre} ${a.verb}.`,
  test: 'Selam kanka! 500 metre sonra sağa dön, kafa yapma.',
  camera: (d, l) => `Kanka radar! ${d}${l ? `, sınır ${l}` : ''}. Ayağını kaldır.`,
};

const FUN = { sapsik: SAPSIK, kanka: KANKA };

// Ana fonksiyon: kind = start | turn | reroute | arrive | overspeed | report | test
export function phrase(kind, ctx = {}) {
  const pack = currentPack();
  const P = FUN[pack];
  if (!P) return standard(kind, ctx);
  switch (kind) {
    case 'start': {
      const s = pick('st', P.start);
      return ctx.step ? `${s} ${turnText(P, ctx.step, ctx.dist, null)}` : s;
    }
    case 'turn': return turnText(P, ctx.step, ctx.dist, ctx.then);
    case 'reroute': return pick('rr', P.reroute);
    case 'arrive': return pick('ar', P.arrive);
    case 'overspeed': return pick('os', P.overspeed);
    case 'report': return P.report(ctx.label);
    case 'test': return P.test;
    case 'camera': return P.camera(camDist(ctx.dist), ctx.limit);
  }
  return '';
}

function turnText(P, step, d, then) {
  if (step.maneuver?.type === 'arrive' && step.via) {
    return d > 60 ? `${cap(dist(d))} ara durağımız var.` : 'Ara durağa geldik!';
  }
  if (step.maneuver?.type === 'arrive') {
    return d > 60 ? P.soon(dist(d)) : pick('ar', P.arrive);
  }
  const a = action(step);
  let t = d == null || d < 50 ? pick('now', P.now)(a) : pick('far', P.far)(dist(d), a);
  if (then) t += ' ' + P.then(action(then));
  return t;
}

function standard(kind, ctx) {
  switch (kind) {
    case 'start': return ctx.step ? `Navigasyon başladı. ${spokenText(ctx.step, ctx.dist)}` : 'Navigasyon başladı.';
    case 'turn': {
      let t = spokenText(ctx.step, ctx.dist);
      if (ctx.then) t += ' Ardından ' + spokenText(ctx.then, 0).toLowerCase();
      return t;
    }
    case 'reroute': return 'Rotadan çıktınız. Yeni rota hesaplanıyor.';
    case 'arrive': return 'Varış noktanıza ulaştınız.';
    case 'overspeed': return 'Hız sınırını aştınız.';
    case 'report': return `Dikkat, ileride ${ctx.label} bildirildi.`;
    case 'test': return '500 metre sonra sağa dönün.';
    case 'camera': return `${cap(camDist(ctx.dist))} hız radarı var.${ctx.limit ? ` Hız sınırı ${ctx.limit}.` : ''}`;
  }
  return '';
}
