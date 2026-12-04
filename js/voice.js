// Türkçe sesli yönlendirme (Web Speech API)
// Not: Tarayıcılar ses odağını (müziği kısma/kesme) sayfaya bırakmaz. Telefon,
// konuşma sırasında müziği genelde kısa süre kısar ve sonra geri açar. Gereksiz
// kesintiyi önlemek için yalnızca kısa ve gerekli komutlar okunur, aynı komut
// tekrar edilmez ve eski komutlar kuyrukta bekletilmez.
import { store } from './store.js';

let voice = null;
let lastText = '', lastAt = 0;
let unlocked = false;

function pickVoice() {
  if (!('speechSynthesis' in window)) return;
  const vs = speechSynthesis.getVoices();
  voice = vs.find((v) => v.lang === 'tr-TR' && /premium|enhanced|yelda|google/i.test(v.name))
       || vs.find((v) => v.lang === 'tr-TR')
       || vs.find((v) => v.lang && v.lang.toLowerCase().startsWith('tr'))
       || null;
}

export const voiceNav = {
  supported: () => 'speechSynthesis' in window,
  hasTurkish: () => !!voice,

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
    u.rate = store.settings().voiceRate || 1;
    u.pitch = 1;
    u.volume = 1;
    speechSynthesis.speak(u);
  },

  stop() {
    if (voiceNav.supported()) speechSynthesis.cancel();
  },
};
