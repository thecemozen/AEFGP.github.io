# Vokal Stüdyo

Telefonda kaydedilen vokali tek dokunuşla temizleyen, notaya oturtan ve mastering'ini yapan Android uygulaması.
İnternet izni yoktur; ses telefondan çıkmaz.

İşlem sırası: patlama ve tıkırtı onarımı → gürültü ve yankı temizliği → susları kapatma → ton düzeltme →
otomatik ekolayzer → de-esser → kompresör → doygunluk → reverb → LUFS hedefi ve tepe sınırlayıcı.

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
- En uzun kayıt 6 dakika, en düşük sürüm Android 10.
- Ton düzeltme 12 eşit aralıklı sisteme göredir; koma sesli eserlerde "Türkü / Arabesk" tarzı düzeltmeyi kapatır.
- Release APK hata ayıklama anahtarıyla imzalanır. Yayınlamadan önce kendi anahtarınızı tanımlayın.
