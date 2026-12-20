// Soru listesi. İstediğin kadar soru ekleyebilir / silebilirsin.
//
// Her soru:
//   q        : Soru metni (kartın üstünde yazar)
//   visual   : Büyük kartta gösterilecek görsel
//                { emoji: '🍓' }                       -> emoji
//                { emoji: '🍓', zoom: 4.5, fx: .5, fy: .3 } -> YAKIN ÇEKİM (cevapta uzaklaşır)
//                { img: 'resimler/kedi-dili.jpg', zoom: 4, fx: .5, fy: .7 } -> kendi fotoğrafın
//                { text: '7 × 8' }                     -> büyük yazı
//              (fx, fy: yakınlaştırılan noktanın 0..1 arası konumu)
//   a, b     : Seçenekler. { text: 'Çilek', emoji: '🍓' } ya da { text: 'Kedi dili', img: '...' }
//   correct  : 'a' (1) veya 'b' (2)

window.QUESTIONS = [
  { q: 'Bu yakın çekim ne?', visual: { emoji: '🍓', zoom: 4.5, fx: .45, fy: .6 },
    a: { text: 'Çilek', emoji: '🍓' }, b: { text: 'Karpuz', emoji: '🍉' }, correct: 'a' },
  { q: 'Bu yakın çekim ne?', visual: { emoji: '🍍', zoom: 4.5, fx: .5, fy: .7 },
    a: { text: 'Kozalak', emoji: '🌲' }, b: { text: 'Ananas', emoji: '🍍' }, correct: 'b' },
  { q: 'Bu yakın çekim ne?', visual: { emoji: '🐯', zoom: 4.5, fx: .3, fy: .3 },
    a: { text: 'Kaplan', emoji: '🐯' }, b: { text: 'Kedi', emoji: '🐱' }, correct: 'a' },
  { q: 'Bu yakın çekim ne?', visual: { emoji: '⚽', zoom: 5, fx: .5, fy: .5 },
    a: { text: 'Basketbol', emoji: '🏀' }, b: { text: 'Futbol topu', emoji: '⚽' }, correct: 'b' },
  { q: 'Bu yakın çekim ne?', visual: { emoji: '🥝', zoom: 4.5, fx: .6, fy: .45 },
    a: { text: 'Kivi', emoji: '🥝' }, b: { text: 'Avokado', emoji: '🥑' }, correct: 'a' },
  { q: 'Bu yakın çekim ne?', visual: { emoji: '🦓', zoom: 4.5, fx: .45, fy: .65 },
    a: { text: 'Kaplan', emoji: '🐅' }, b: { text: 'Zebra', emoji: '🦓' }, correct: 'b' },
  { q: 'Bu yakın çekim ne?', visual: { emoji: '🍩', zoom: 4.5, fx: .7, fy: .4 },
    a: { text: 'Simit', emoji: '🥯' }, b: { text: 'Donut', emoji: '🍩' }, correct: 'b' },
  { q: 'Bu yakın çekim ne?', visual: { emoji: '🌻', zoom: 5, fx: .5, fy: .35 },
    a: { text: 'Ayçiçeği', emoji: '🌻' }, b: { text: 'Papatya', emoji: '🌼' }, correct: 'a' },
  { q: 'Bu yakın çekim ne?', visual: { emoji: '🐙', zoom: 5, fx: .5, fy: .8 },
    a: { text: 'Ahtapot', emoji: '🐙' }, b: { text: 'Denizanası', emoji: '🪼' }, correct: 'a' },
  { q: 'Bu yakın çekim ne?', visual: { emoji: '🍕', zoom: 4.5, fx: .5, fy: .55 },
    a: { text: 'Lahmacun', emoji: '🫓' }, b: { text: 'Pizza', emoji: '🍕' }, correct: 'b' },

  { q: 'Türkiye\'nin başkenti neresi?', visual: { emoji: '🏛️' },
    a: { text: 'İstanbul', emoji: '🌉' }, b: { text: 'Ankara', emoji: '🏛️' }, correct: 'b' },
  { q: 'Hangisi daha ağır?', visual: { text: '⚖️' },
    a: { text: 'Fil', emoji: '🐘' }, b: { text: 'Zürafa', emoji: '🦒' }, correct: 'a' },
  { q: '7 × 8 kaç eder?', visual: { text: '7 × 8' },
    a: { text: '56', emoji: '✅' }, b: { text: '54', emoji: '❓' }, correct: 'a' },
  { q: 'Hangisi bir meyve DEĞİL?', visual: { emoji: '🤔' },
    a: { text: 'Domates', emoji: '🍅' }, b: { text: 'Havuç', emoji: '🥕' }, correct: 'b' },
  { q: 'Örümceklerin kaç bacağı var?', visual: { emoji: '🕷️' },
    a: { text: '6', emoji: '🐜' }, b: { text: '8', emoji: '🕷️' }, correct: 'b' },
  { q: 'Hangisi memeli?', visual: { emoji: '🌊' },
    a: { text: 'Yunus', emoji: '🐬' }, b: { text: 'Köpek balığı', emoji: '🦈' }, correct: 'a' },
  { q: 'Güneş sistemindeki en büyük gezegen?', visual: { emoji: '🪐' },
    a: { text: 'Jüpiter', emoji: '🪐' }, b: { text: 'Mars', emoji: '🔴' }, correct: 'a' },
  { q: 'Hangisi daha hızlı?', visual: { text: '🏁' },
    a: { text: 'Çita', emoji: '🐆' }, b: { text: 'At', emoji: '🐎' }, correct: 'a' },
  { q: 'Bir yılda kaç ay var?', visual: { emoji: '📅' },
    a: { text: '12', emoji: '📆' }, b: { text: '10', emoji: '❌' }, correct: 'a' },
  { q: 'Penguenler uçabilir mi?', visual: { emoji: '🐧' },
    a: { text: 'Evet', emoji: '🕊️' }, b: { text: 'Hayır', emoji: '🚫' }, correct: 'b' },
  { q: 'Hangisi Türkiye\'de değil?', visual: { emoji: '🗺️' },
    a: { text: 'Kapadokya', emoji: '🎈' }, b: { text: 'Eyfel Kulesi', emoji: '🗼' }, correct: 'b' },
  { q: 'Gökkuşağında kaç renk var?', visual: { emoji: '🌈' },
    a: { text: '7', emoji: '🌈' }, b: { text: '5', emoji: '🎨' }, correct: 'a' },
  { q: 'Hangisi bir sebze?', visual: { emoji: '🥗' },
    a: { text: 'Brokoli', emoji: '🥦' }, b: { text: 'Muz', emoji: '🍌' }, correct: 'a' },
  { q: 'Su kaç derecede kaynar? (deniz seviyesi)', visual: { emoji: '♨️' },
    a: { text: '90°C', emoji: '🌡️' }, b: { text: '100°C', emoji: '🔥' }, correct: 'b' },
  { q: 'Hangisi daha büyük?', visual: { text: '🌍 ☀️' },
    a: { text: 'Dünya', emoji: '🌍' }, b: { text: 'Güneş', emoji: '☀️' }, correct: 'b' },
  { q: 'Arılar ne üretir?', visual: { emoji: '🐝' },
    a: { text: 'Bal', emoji: '🍯' }, b: { text: 'Süt', emoji: '🥛' }, correct: 'a' },
  { q: '15 + 27 kaç eder?', visual: { text: '15 + 27' },
    a: { text: '41', emoji: '❓' }, b: { text: '42', emoji: '✅' }, correct: 'b' },
  { q: 'Hangisi gece aktiftir?', visual: { emoji: '🌙' },
    a: { text: 'Baykuş', emoji: '🦉' }, b: { text: 'Horoz', emoji: '🐓' }, correct: 'a' },
  { q: 'Hangisi bir enstrüman?', visual: { emoji: '🎶' },
    a: { text: 'Bağlama', emoji: '🪕' }, b: { text: 'Çaydanlık', emoji: '🫖' }, correct: 'a' },
  { q: 'Kutup ayıları nerede yaşar?', visual: { emoji: '🐻‍❄️' },
    a: { text: 'Kuzey Kutbu', emoji: '🧊' }, b: { text: 'Çöl', emoji: '🏜️' }, correct: 'a' },
];
