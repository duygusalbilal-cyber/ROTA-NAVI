// Firebase Authentication + Firestore (isteğe bağlı)
// config.js içinde firebase alanları doldurulursa etkinleşir.
import { CONFIG, firebaseEnabled } from './config.js';
import { store } from './store.js';

const V = '10.12.2';
let fb = null;          // { app, auth, db, mods }
let user = null;
const subs = new Set();
let unsubDoc = null;

export const auth = {
  enabled: firebaseEnabled,
  user: () => user,
  subscribe(f) { subs.add(f); f(user); return () => subs.delete(f); },
  async init() {
    if (!firebaseEnabled()) return false;
    try {
      const [appM, authM, fsM] = await Promise.all([
        import(`https://www.gstatic.com/firebasejs/${V}/firebase-app.js`),
        import(`https://www.gstatic.com/firebasejs/${V}/firebase-auth.js`),
        import(`https://www.gstatic.com/firebasejs/${V}/firebase-firestore.js`),
      ]);
      const app = appM.initializeApp(CONFIG.firebase);
      const a = authM.getAuth(app);
      a.languageCode = 'tr';
      const db = fsM.getFirestore(app);
      fb = { app, auth: a, db, authM, fsM };
      authM.onAuthStateChanged(a, (u) => {
        user = u ? { uid: u.uid, name: u.displayName || u.email?.split('@')[0] || 'Kullanıcı', email: u.email, photo: u.photoURL } : null;
        startSync();
        subs.forEach((f) => f(user));
      });
      return true;
    } catch (e) {
      console.error('Firebase başlatılamadı', e);
      return false;
    }
  },

  async signUp(email, pass, name) {
    need();
    const c = await fb.authM.createUserWithEmailAndPassword(fb.auth, email, pass);
    if (name) await fb.authM.updateProfile(c.user, { displayName: name });
  },
  async signIn(email, pass) {
    need();
    await fb.authM.signInWithEmailAndPassword(fb.auth, email, pass);
  },
  async google() {
    need();
    const p = new fb.authM.GoogleAuthProvider();
    try {
      await fb.authM.signInWithPopup(fb.auth, p);
    } catch (e) {
      if (e.code === 'auth/popup-blocked' || e.code === 'auth/operation-not-supported-in-this-environment') {
        await fb.authM.signInWithRedirect(fb.auth, p);
      } else throw e;
    }
  },
  async resetPassword(email) {
    need();
    await fb.authM.sendPasswordResetEmail(fb.auth, email);
  },
  async signOut() {
    if (fb) await fb.authM.signOut(fb.auth);
  },

  // --- Topluluk bildirimleri ---
  db: () => fb,
};

function need() {
  if (!fb) throw new Error('Firebase yapılandırılmadı');
}

function startSync() {
  if (unsubDoc) { unsubDoc(); unsubDoc = null; }
  store.setCloudPush(null);
  if (!user || !fb) return;
  const { doc, onSnapshot, setDoc } = fb.fsM;
  const ref = doc(fb.db, 'users', user.uid);
  let pushTimer;
  store.setCloudPush((state) => {
    clearTimeout(pushTimer);
    pushTimer = setTimeout(() => {
      setDoc(ref, { data: JSON.parse(JSON.stringify(state)), updatedAt: state.updatedAt }, { merge: true })
        .catch((e) => console.warn('Senkronizasyon hatası', e));
    }, 800);
  });
  let first = true;
  unsubDoc = onSnapshot(ref, (snap) => {
    const d = snap.data();
    if (d?.data) {
      const changed = store.replaceFromCloud(d.data);
      if (first && !changed && store.get().updatedAt > (d.data.updatedAt || 0)) {
        setDoc(ref, { data: JSON.parse(JSON.stringify(store.get())), updatedAt: store.get().updatedAt }, { merge: true }).catch(() => {});
      }
    } else if (first) {
      setDoc(ref, { data: JSON.parse(JSON.stringify(store.get())), updatedAt: store.get().updatedAt }).catch(() => {});
    }
    first = false;
  });
}
