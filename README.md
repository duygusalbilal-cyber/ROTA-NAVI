# ROTA NAVİ

Türkçe sesli yönlendirmeli, gerçek rota hesaplamalı, topluluk bildirimli web navigasyon uygulaması.
Kurulum gerektirmez; GitHub Pages üzerinde doğrudan çalışır. Telefonda “Ana Ekrana Ekle” ile uygulama gibi açılır.

**Canlı:** https://duygusalbilal-cyber.github.io/ROTA-NAVI/

## Ne çalışıyor?

| Özellik | Durum | Kaynak |
|---|---|---|
| Etkileşimli harita (standart / gece / uydu) | ✅ | OpenStreetMap, CARTO, Esri |
| GPS konumu, yön oku, haritayı takip | ✅ | Geolocation API |
| İzin yoksa elle konum seçme | ✅ | Haritaya uzun bas › “Konumum burası” |
| Adres arama (şehir, ilçe, mahalle, sokak, koordinat) | ✅ | Photon + Nominatim |
| Haritaya dokunarak başlangıç / varış seçme | ✅ | |
| En hızlı, en kısa ve alternatif rotalar | ✅ | OSRM (routing.openstreetmap.de) |
| Otomobil, motosiklet*, bisiklet, yaya | ✅ | *motosiklet araç yol ağını kullanır |
| Toplu taşıma | ↗ | Ücretsiz açık servis yok; gerçek sağlayıcıda açılır |
| Ücretli yol / otoyol / feribot kaçınma | ✅ | OSRM `exclude` (sunucu desteklemezse belirtilir) |
| Sesli Türkçe yönlendirme | ✅ | Web Speech API |
| Büyük dönüş tabelası, kalan mesafe/süre, varış saati | ✅ | |
| Anlık hız ve hız sınırı uyarısı | ✅ | GPS + OSM `maxspeed` (Overpass) |
| Yoldan çıkınca otomatik yeniden rota | ✅ | |
| Varışa yaklaşınca bildirim + titreşim | ✅ | Notification API |
| Yakındaki yerler (12 kategori) + detay + navigasyon | ✅ | Overpass API |
| Topluluk bildirimleri (kaza, radar, polis, yol çalışması, tehlike, kapalı yol, yoğun trafik) | ✅ | Firebase varsa herkese, yoksa yalnızca bu cihaz |
| Canlı trafik renkleri | 🔑 | TomTom anahtarı gerekir; yoksa sahte veri **gösterilmez** |
| Favoriler, ev/iş, son aramalar, geçmiş, ayarlar | ✅ | Cihazda; girişte bulutla eşitlenir |
| Kayıt / giriş / Google ile giriş / çoklu cihaz | 🔑 | Firebase |
| Mesafe ölçme, yakıt maliyeti, rota ve konum paylaşma | ✅ | |
| Çevrimdışı harita | ✅ | Görülen alanlar + “Bu alanı çevrimdışı kaydet” (Service Worker) |
| Koyu / açık tema, mobil alt sayfa, masaüstü yan panel | ✅ | |
| Simülasyon (konumsuz rota önizleme) | ✅ | Ekranda açıkça “SİMÜLASYON” yazar |

🔑 = ücretsiz bir anahtarla açılır (adımlar aşağıda).

## GitHub Pages’te yayınlama

1. Depoda **Settings › Pages** sayfasını açın.
2. **Source:** “Deploy from a branch”, **Branch:** `main`, klasör `/ (root)` seçip **Save**’e basın.
3. 1–2 dakika sonra uygulama `https://duygusalbilal-cyber.github.io/ROTA-NAVI/` adresinde açılır.

GPS ve ses için sayfa **https** üzerinden açılmalı (GitHub Pages zaten https).

## Firebase kurulumu (hesap, Google girişi, senkronizasyon, topluluk bildirimleri)

1. https://console.firebase.google.com › **Proje ekle**.
2. **Build › Authentication › Get started** › *Email/Password* ve *Google* sağlayıcılarını açın.
3. **Authentication › Settings › Authorized domains** listesine `duygusalbilal-cyber.github.io` ekleyin.
4. **Build › Firestore Database › Create database** (production mode, bölge: `eur3`).
5. **Firestore › Rules** sekmesine bu depodaki `firestore.rules` içeriğini yapıştırıp yayınlayın.
6. **Project settings › Your apps › Web (</>)** ile uygulama ekleyin; verilen `firebaseConfig` değerlerini
   `js/config.js` içindeki `firebase` alanına yazın.

Firebase web anahtarı gizli değildir; güvenliği `firestore.rules` ve yetkili alan adı listesi sağlar.

## Canlı trafik (isteğe bağlı)

1. https://developer.tomtom.com adresinden ücretsiz hesap açıp bir API anahtarı oluşturun.
2. Anahtar ayarlarında izinli alan adı olarak `duygusalbilal-cyber.github.io` girin.
3. Anahtarı `js/config.js` › `tomtomKey` alanına yazın. Sağdaki trafik ışığı düğmesi trafiği açar.

## Kullanım limitleri ve lisanslar

- **OpenStreetMap karoları / Nominatim / Overpass / FOSSGIS OSRM** gönüllü sunuculardır: kişisel ve düşük trafikli kullanım içindir.
  Uygulama Nominatim’e saniyede en fazla 1 istek atar ve çevrimdışı kayıtta tek seferde en fazla 250 karo indirir.
  Kullanıcı sayısı artarsa kendi sunucunuza veya ücretli bir sağlayıcıya (MapTiler, GraphHopper, Stadia vb.) geçin — adresler `js/config.js` içindedir.
- Harita verisi © OpenStreetMap katkıcıları (ODbL). Uydu © Esri. Gece haritası © CARTO.

## Bilinen tarayıcı sınırları

- Web uygulamaları müzik uygulamasının ses odağını kontrol edemez; telefon sesli komut sırasında müziği kısa süre kısar ve geri açar. Uygulama yalnızca gerekli, kısa komutları okur ve aynı komutu tekrarlamaz.
- iPhone’da ekran kilitlenince Safari konumu durdurur; navigasyon sırasında uygulama ekranı açık tutmayı ister (Wake Lock).
- Leaflet haritayı döndürmez; harita kuzey yukarıdadır, sizin yönünüzü ok gösterir.

## Dosya yapısı

```
index.html            arayüz
css/style.css         tasarım (koyu/açık, mobil/masaüstü)
js/app.js             arayüz bağlantıları
js/config.js          servis adresleri ve anahtarlar
js/map.js             harita ve katmanlar
js/geo.js             GPS
js/search.js          adres arama
js/routing.js         rota hesaplama
js/instructions.js    Türkçe yönlendirme metinleri
js/nav.js             navigasyon motoru
js/voice.js           sesli asistan
js/poi.js             yakındaki yerler, hız sınırı
js/reports.js         topluluk bildirimleri
js/auth.js            Firebase giriş + senkronizasyon
js/store.js           kullanıcı verisi
sw.js                 çevrimdışı önbellek
firestore.rules       Firestore güvenlik kuralları
```
