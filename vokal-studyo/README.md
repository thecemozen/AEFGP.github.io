# Vokal Stüdyo

Telefonda kaydedilen vokali tek dokunuşla temizleyen, notaya oturtan ve mastering'ini yapan Android uygulaması.
İnternet izni yoktur; ses telefondan çıkmaz.

İşlem sırası: patlama ve tıkırtı onarımı → gürültü ve yankı temizliği → susları kapatma → ton düzeltme →
otomatik ekolayzer → de-esser → kompresör → doygunluk → reverb → LUFS hedefi ve tepe sınırlayıcı.

Aynı ekranda hız (0.5–2×) ve reverb: Slowed + Reverb, Nightcore, Slowed, Sped Up. Ayarlar çalarken anında duyulur,
ham kayda da stüdyo sonucuna da uygulanır.

Çalan şarkı arka planda ve ekran kapalıyken sürer; bildirimden ve kulaklıktan yönetilir.

"Ses aralığı" sekmesi üç adımda en pes ve en tiz notayı ölçer, yaklaşık ses türünü (bas … soprano) gösterir.
Bu sırada ses kaydedilmez.

- `dsp/`: ses motoru, saf Kotlin, Android'e bağlı değil
- `app/`: kayıt, dosya açma, dinleme, kaydetme ve paylaşma arayüzü

## Derleme

JDK 17+, Gradle 8.11+ ve Android SDK 35 gerekir (`ANDROID_HOME` tanımlı olmalı).

    gradle :dsp:test
    gradle :app:assembleRelease     # app/build/outputs/apk/release/app-release.apk

Telefonsuz denemek için:

    gradle :dsp:master -Pin=/tam/yol/ses.wav -Pout=/tam/yol/cikis.wav -Ppreset=POP

## Sınırlar

- Yalnızca tek sesli, müziksiz vokal için tasarlandı. Müzikli kayıtta ton düzeltmeyi kapatın.
- Stüdyo dönüşümü en fazla 6, hız ve reverb en fazla 12 dakikalık dosyada çalışır; en düşük sürüm Android 10.
- Ton düzeltme 12 eşit aralıklı sisteme göredir; koma sesli eserlerde "Türkü / Arabesk" tarzı düzeltmeyi kapatır.
- Release APK hata ayıklama anahtarıyla imzalanır. Yayınlamadan önce kendi anahtarınızı tanımlayın.
