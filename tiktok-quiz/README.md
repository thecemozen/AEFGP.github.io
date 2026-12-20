# 1 mi 2 mi? – TikTok Live Quiz Oyunu

İzleyiciler sohbete **1** veya **2** (ya da A / B, sol / sağ) yazar. Adları yazan karakterleri platformda seçtikleri renkli daireye yürür. Süre bitince yanlış dairenin zemini açılır, oradakiler düşer ("Başarısız!"). Doğru bilenler puan alır.

- Sohbete yazan herkes otomatik katılır (ayrıca `katıl` yazılabilir)
- İzleyici süre bitmeden fikir değiştirebilir, son yazdığı geçerli olur
- **Hediye = 🛡️ Kalkan:** Hediye gönderen bir sonraki yanlışında düşmez
- Üst üste 3+ doğru bilenlere bonus puan ve 🔥 seri
- Liderlik tablosu, 1.'ye 👑 taç
- Profil fotoğrafı varsa karakterin yüzünde görünür
- Yakın çekim soruları: görsel çok yakından başlar, cevapta uzaklaşır

## Kurulum (yayın yapacağın bilgisayarda)

1. [Node.js](https://nodejs.org) kur (18 veya üstü).
2. Bu klasörde terminal aç:
   ```bash
   npm install
   npm start
   ```
3. Tarayıcıda **http://localhost:8080** aç → soldaki panelde TikTok kullanıcı adını yazıp **Bağlan**'a bas. (Bağlanmak için yayının o an açık olması gerekir.)
   - Ya da doğrudan: `node server.js kullaniciadi`

## Yayına ekleme

**OBS veya TikTok LIVE Studio:**
- Kaynak ekle → **Tarayıcı (Browser Source)** → URL: `http://localhost:8080/?obs=1`
- Boyut: **1080 × 1920** (dikey yayın)
- `?obs=1` kontrol panelini gizler. Panel için oyunu ayrıca normal tarayıcı sekmesinde açabilirsin ama iki sayfa ayrı oyun çalıştırır; en kolayı tarayıcı penceresini **Pencere yakalama** ile eklemek ve paneli **H** tuşuyla gizlemek.

## Kontroller

| Tuş | İşlev |
|---|---|
| H / Esc | Paneli göster / gizle |
| Boşluk | Başlat / duraklat |
| N | Süreyi bitir / sonraki soru |
| B | 10 test botu ekle |

Panelden test mesajı da yazabilirsin: `Ali: 1`, `Ayşe: 2`, `Mehmet: hediye`.

URL ayarları: `?sure=15` (soru süresi), `?kullanici=adin` (otomatik bağlan), `?otomatik=0` (kendiliğinden başlamasın).

## Kendi sorularını ekleme

`questions.js` dosyasını düzenle. Örnekler:

```js
// Emoji yakın çekim
{ q: 'Bu yakın çekim ne?', visual: { emoji: '🍓', zoom: 5, fx: .45, fy: .6 },
  a: { text: 'Çilek', emoji: '🍓' }, b: { text: 'Karpuz', emoji: '🍉' }, correct: 'a' },

// Kendi fotoğrafınla yakın çekim (resmi bu klasöre koy)
{ q: 'Bu yakın çekim ne?', visual: { img: 'resimler/kedi-dili.jpg', zoom: 4, fx: .5, fy: .7 },
  a: { text: 'Kedi dili', img: 'resimler/kedi.jpg' }, b: { text: 'Çilek', img: 'resimler/cilek.jpg' }, correct: 'a' },

// Bilgi sorusu
{ q: '7 × 8 kaç eder?', visual: { text: '7 × 8' },
  a: { text: '56' }, b: { text: '54' }, correct: 'a' },
```

`fx`, `fy`: yakınlaştırılan noktanın konumu (0 = sol/üst, 1 = sağ/alt). Fotoğraf kullanacaksan kendi çektiğin ya da kullanım hakkın olan görselleri kullan.

## Notlar

- TikTok sohbeti, resmi olmayan [tiktok-live-connector](https://github.com/zerodytrash/TikTok-Live-Connector) kütüphanesiyle okunur. TikTok bir şey değiştirirse geçici olarak bozulabilir; `npm update` ile güncelle. Çok yoğun kullanımda ücretsiz limitlere takılırsan Euler Stream API anahtarını `EULER_API_KEY` ortam değişkeniyle verebilirsin.
- Sağ alttaki küçük nokta: yeşil = TikTok'a bağlı, turuncu = bağlı değil (botlarla test modu).
- Bilgisayardan yayın açmak için hesabında LIVE (ve LIVE Studio) erişimi olmalı.
