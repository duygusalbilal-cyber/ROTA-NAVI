// Türkçe sesli yönlendirme (Web Speech API)
// Not: Tarayıcılar ses odağını (müziği kısma/kesme) sayfaya bırakmaz. Telefon,
// konuşma sırasında müziği genelde kısa süre kısar ve sonra geri açar. Gereksiz
// kesintiyi önlemek için yalnızca kısa ve gerekli komutlar okunur, aynı komut
// tekrar edilmez ve eski komutlar kuyrukta bekletilmez.
import { store } from './store.js';
import { PACKS, currentPack } from './voicepacks.js';

let voice = null;
let lastText = '', lastAt = 0;
let unlocked = false;

// Doğal sesler önce: iOS'ta "Yelda (Gelişmiş/Üstün)", diğerlerinde Google/Microsoft neural
const QUALITY = /premium|enhanced|geliştirilmiş|gelişmiş|üstün|neural|natural|online|google/i;
export function turkishVoices() {
  if (!('speechSynthesis' in window)) return [];
  return speechSynthesis.getVoices()
    .filter((v) => v.lang && v.lang.toLowerCase().replace('_', '-').startsWith('tr'))
    .sort((a, b) => QUALITY.test(b.name) - QUALITY.test(a.name));
}
// Paketin tercih ettiği ses: Şapşik → Yelda (kadın), Kanka → Cem (erkek)
function pickVoice() {
  if (!('speechSynthesis' in window)) return;
  const list = turkishVoices();
  const want = store.settings().voiceName;
  const pref = PACKS[currentPack()].voice;
  voice = (want && list.find((v) => v.name === want))
    || (pref && list.find((v) => new RegExp(pref, 'i').test(v.name) && QUALITY.test(v.name)))
    || (pref && list.find((v) => new RegExp(pref, 'i').test(v.name)))
    || list.find((v) => /yelda/i.test(v.name) && QUALITY.test(v.name))
    || list[0] || null;
}

export const voiceNav = {
  supported: () => 'speechSynthesis' in window,
  hasTurkish: () => !!voice,
  voiceName: () => voice?.name || '',
  isNatural: () => !!voice && QUALITY.test(voice.name),
  refresh: () => pickVoice(),

  init() {
    if (!voiceNav.supported()) return;
    pickVoice();
    speechSynthesis.onvoiceschanged = pickVoice;
  },

  // iOS Safari sesi ancak kullanıcı etkileşimiyle açar
  unlock() {
    if (unlocked || !voiceNav.supported()) return;
    try {
      const u = new SpeechSynthesisUtterance(' ');
      u.volume = 0;
      speechSynthesis.speak(u);
      unlocked = true;
    } catch {}
  },

  say(text, { force = false, priority = false } = {}) {
    if (!voiceNav.supported() || !text) return;
    if (!store.settings().voice && !force) return;
    const now = Date.now();
    if (!force && text === lastText && now - lastAt < 15000) return;
    lastText = text; lastAt = now;
    if (priority || speechSynthesis.pending) speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'tr-TR';
    if (voice) u.voice = voice;
    const pk = PACKS[currentPack()];
    pickVoice();
    u.rate = (store.settings().voiceRate || 1) * pk.rate;
    // Gerçek erkek ses (Cem) varsa sesi kalınlaştırmaya gerek yok
    u.pitch = voice && /cem/i.test(voice.name) ? 1 : pk.pitch;
    u.volume = 1;
    speechSynthesis.speak(u);
  },

  stop() {
    if (voiceNav.supported()) speechSynthesis.cancel();
  },
};
