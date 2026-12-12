<p align="center"><img src="build/icons/icon-128.png" width="88" alt=""></p>

<h1 align="center">Körpü</h1>

<p align="center">
Kompüteri telefondan, telefonu kompüterdən. Pulsuz, açıq mənbə, qeydiyyatsız uzaq masaüstü.<br>
<a href="https://korpu-remote.netlify.app">korpu-remote.netlify.app</a> ·
<a href="https://github.com/kodeport/korpu/releases/latest">Yüklə</a> ·
<a href="docs/Təlimat.html">Təlimat</a> ·
<a href="#english">English</a>
</p>

---

## Nə edir

| | Windows proqramı | Android tətbiqi | Brauzer |
|---|---|---|---|
| Ekranı paylaşmaq | ✓ tam idarə (siçan, klaviatura, səs, fayl, UAC) | ✓ yalnız baxış | ✓ yalnız baxış (`/paylas`) |
| Başqa cihaza qoşulmaq | ✓ | ✓ toxunuş, touchpad, düymə paneli | ✓ kompüter və telefon brauzerində (`/qosul`) |

- **Qeydiyyat yoxdur.** Paylaşan tərəf 9 rəqəmli kod və şifrə görür, qoşulan tərəf onları yazır.
- **Görüntü serverdən keçmir.** WebRTC ilə birbaşa cihazdan cihaza (DTLS-SRTP). Serverlər yalnız ilk "salam"ı ötürür.
- **Şifrə şəbəkəyə getmir.** PBKDF2 + HMAC çağırış–cavabı, DTLS barmaq izlərinə bağlı. Ətraflı: [SECURITY.md](SECURITY.md).
- **Aşağı gecikmə.** Sıfır jitter-bufer, H.264 aparat kodlaşdırması, 60–144 FPS, oyun rejimində nisbi siçan.

Məhdudiyyətlər, açıq deyək: iPhone/iPad tətbiqi yoxdur (Apple Mac və ödənişli hesab tələb edir; iPhone-da Safari ilə
`/qosul` açmaq olar, amma orada hələ sınaqdan keçirilməyib). Telefonu uzaqdan *idarə etmək* olmur — Android buna yalnız xüsusi əlçatanlıq
xidməti ilə icazə verir. Bəzi korporativ şəbəkələr birbaşa bağlantını bağlayır; onda öz TURN serverinizi
Parametrlərdə yazmaq lazımdır.

## Quruluş

| Qovluq | Nədir |
|---|---|
| `src/web/core/` | Platformadan asılı olmayan nüvə: siqnal (PeerJS + iki MQTT ehtiyat kanalı), WebRTC host/viewer, autentifikasiya, fayl ötürmə |
| `src/web/viewer/` | Qoşulma səhifəsi — Electron-da, brauzerdə və Android tətbiqinin içində eyni kod |
| `src/web/host/` | Brauzerdən paylaşma (`getDisplayMedia`, yalnız baxış) |
| `src/main/`, `src/app/` | Windows proqramı: Electron, `SendInput` ilə idarə, SYSTEM agenti (UAC/kilid ekranı), DPAPI ilə saxlanan sirlər |
| `android/` | Kotlin tətbiqi: MediaProjection + libwebrtc host, eyni protokolun Kotlin portu (`HostCore.kt`, `Signal.kt`) |
| `src/site/` | Vebsaytın səhifələri |
| `scripts/` | Yığma: tək faylda veb səhifələr (CSP hash-ları ilə), sayt, Windows paketi, ikonlar |
| `dev/` | Test host/viewer və Electron körpüsünün brauzer imitasiyası |

## Yığmaq

```powershell
npm install
npm run dev:web      # http://localhost:5173
npm start            # Windows proqramı
npm run build:site   # build/site
npm run dist         # release/Korpu-<versiya>-win-x64.zip
```

Android və buraxılış qaydası: [CONTRIBUTING.md](CONTRIBUTING.md). Hər `v*` teqi GitHub Actions-da Windows ZIP-i və
Android APK-nı yığıb buraxılışa qoşur.

## Protokol qısaca

- Host ID `korpu-<kod>`, viewer `korpu-v-<hex>`. Siqnal mesajları PeerJS formatındadır və bütün kanallardan eyni anda
  göndərilir, ilk gələn qəbul olunur. MQTT-də mövzu peer ID-nin SHA-256-sı, məzmun AES-GCM ilə şifrəlidir.
- Bir `RTCPeerConnection`: video + səs, `ctrl` (etibarlı) və `mouse` (etibarsız, sırasız) kanalları, `file:<id>`.
- `hello → auth → auth-ok` (qarşılıqlı HMAC sübutu) → `stream`. Giriş: `['m',x,y]`, `['b',düymə,basılı]`, `['k',kod,basılı]`…

## Lisenziya

[MIT](LICENSE). İstifadə edin, dəyişin, paylayın.

---

<a id="english"></a>

## English

Körpü ("bridge" in Azerbaijani) is a free, open-source remote desktop with no accounts. The sharing side shows a
9-digit code and a password; the other side types them in. Video and input go peer-to-peer over WebRTC; signalling
servers only relay the setup messages, and the password never crosses the network (PBKDF2 + HMAC challenge–response
bound to the DTLS fingerprints).

- **Windows app** — share with full control (mouse, keyboard, audio, files, UAC prompts) or connect to another device.
- **Android app** — share the phone screen (view only), or control a PC with touch, a touchpad mode and a key bar.
- **Browser** — connect from Chrome or Edge (desktop or phone) at `/qosul`, or share a screen view-only at `/paylas`. Safari is untested.

Not supported: an iOS app (needs a Mac and a paid Apple account), and controlling a phone remotely (Android only
allows that through an accessibility service). Build instructions are in [CONTRIBUTING.md](CONTRIBUTING.md), the
security model in [SECURITY.md](SECURITY.md). Licensed under [MIT](LICENSE).
