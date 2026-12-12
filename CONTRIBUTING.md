# Töhfə vermək · Contributing

Körpü pulsuz və açıq mənbəlidir (MIT). Xəta hesabatı, tərcümə, kod — hamısı xoşdur.
Körpü is free and open source (MIT). Bug reports, translations and code are all welcome.

## Başlamaq · Getting started

Lazım olan: Node.js 20+ (Windows proqramı üçün Windows 10/11), Android üçün JDK 17 və Android SDK.
You need Node.js 20+ (Windows 10/11 for the desktop app), and JDK 17 + the Android SDK for the phone app.

```powershell
npm install
npm run dev:web        # http://localhost:5173 — veb səhifələr, test host
npm start              # Windows proqramı (Electron)
npm run build:site     # build/site — vebsayt
npm run dist           # release/Korpu-<versiya>-win-x64.zip
```

Android tətbiqi `android/` qovluğundadır. Əvvəlcə görüntüləyicini tətbiqə qoyun, sonra yığın:
The Android app lives in `android/`. Bundle the web viewer into it first, then build:

```powershell
node scripts/build-web.mjs
New-Item -ItemType Directory -Force android/app/src/main/assets/web | Out-Null
Copy-Item build/korpu-web-viewer.html android/app/src/main/assets/web/qosul.html
gradle -p android assembleDebug
```

Test üçün iki brauzer pəncərəsi kifayətdir: `dev/testhost.html?code=900000001&pw=test1234` saxta ekranı paylaşır,
`src/web/viewer/viewer.html` ona qoşulur. Telefon jestlərini brauzerin mobil emulyasiyasında yoxlayın.
Two browser windows are enough to test: `dev/testhost.html?code=900000001&pw=test1234` shares a fake screen and
`src/web/viewer/viewer.html` connects to it. Check touch gestures with the browser's mobile emulation.

## Qaydalar · Ground rules

- **Protokolu dəyişirsinizsə**, üç tərəfi birlikdə dəyişin: `src/web/core/` (JS), `android/…/HostCore.kt` və
  `Signal.kt` (Kotlin). Köhnə versiyalarla uyğunluq pozulursa, `PROTO` nömrəsini artırın.
  **If you change the protocol**, change all three sides together: `src/web/core/` (JS) and `android/…/HostCore.kt`,
  `Signal.kt` (Kotlin). Bump `PROTO` when older versions can no longer talk to the new one.
- İstifadəçiyə görünən mətnlər Azərbaycan dilindədir. User-facing text is in Azerbaijani.
- Asılılıq əlavə etməzdən əvvəl issue açın: proqram kiçik və yoxlanıla bilən qalmalıdır.
  Open an issue before adding a dependency: the app should stay small and auditable.
- Təhlükəsizlik problemləri üçün [SECURITY.md](SECURITY.md). Security issues: see [SECURITY.md](SECURITY.md).

## Buraxılış · Releasing

1. `package.json` və `src/web/core/util.js` (`VERSION`) versiyasını artırın.
2. `git tag v<versiya> && git push --tags` — GitHub Actions Windows ZIP-i, Android APK-nı və veb görüntüləyicini
   yığıb buraxılışa əlavə edir. Sayt həmişə `releases/latest/download/…` ünvanına keçid verir.
3. `node scripts/build-site.mjs --repo kodeport/korpu` və `build/site` qovluğunu yayımlayın.
