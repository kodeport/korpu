# Körpü — aşağı gecikməli uzaq masaüstü

Kompüterinizi kod və şifrə ilə paylaşın, istənilən yerdən brauzerlə və ya proqramla qoşulun. Vaxt limiti yoxdur.

- İstifadəçi təlimatı: [docs/Təlimat.html](docs/Təlimat.html)
- Sayt: https://korpu-remote.netlify.app (`build/site`): **Qoşul** (brauzer görüntüləyicisi, telefonda toxunma ilə), **Paylaş** (quraşdırmadan, brauzerdən — yalnız baxış), **Yüklə** (Windows proqramı), **Təlimat**
- Hazır fayllar: `release/`

## Quruluş

| Qovluq | Nədir |
|---|---|
| `src/main/` | Electron main prosesi: pəncərələr, tray, parametrlər (DPAPI ilə şifrələnmiş sirlər), quraşdırıcı, fayl qəbulu |
| `src/main/injector.cs` + `injector.js` | Siçan/klaviatura idarəsi: PowerShell `Add-Type` ilə kompilyasiya olunan C# (`SendInput`, scan kodlar, PMv2 DPI). Həmçinin secure desktop (UAC/kilid ekranı) və administrator pəncərələrini aşkarlayır |
| `src/main/agent.cs` + `agent.js` + `korpu-agent.ps1` + `system-setup.ps1` | **Tam rejim**: SYSTEM köməkçisi (planlaşdırılmış tapşırıq → istifadəçi sessiyasında agent). UAC sorğusunu və kilid ekranını görür/idarə edir, administrator pəncərələrinə giriş göndərir. Named pipe yalnız quraşdırılmış `Korpu.exe`-ni qəbul edir; skriptlər `C:\Program Files\Korpu Agent`-dən işləyir |
| `src/web/core/` | Platformadan asılı olmayan nüvə: siqnal (PeerJS + iki MQTT ehtiyat kanalı, `SignalHub`), WebRTC host/viewer sessiyaları, autentifikasiya, fayl ötürmə |
| `src/web/viewer/` | Qoşulma pəncərəsi — həm Electron-da (`?mode=app`), həm də brauzerdə işləyir; telefonda toxunma jestləri və ekran klaviaturası |
| `src/web/host/` | Brauzerdən paylaşma səhifəsi (`paylas.html`): `getDisplayMedia` + eyni `HostService`, birdəfəlik kod/şifrə, yalnız baxış |
| `src/app/` | Əsas pəncərə: Paylaş / Qoşul / Parametrlər + host platforması (ekran tutma, təsdiq, pano, fayllar, secure desktop kadrları) |
| `src/site/` | Saytın yükləmə səhifəsi (şablon) |
| `src/web/ui/` | Dizayn sistemi (CSS), ikonlar, toast/modal |
| `dev/` | Yalnız inkişaf üçün: test host/viewer, `mock-native.js` (Electron körpüsünün brauzer imitasiyası, `__mockSecure()` daxil), ikon render səhifəsi |
| `scripts/` | Dev server, ikonlar, tək faylılıq veb görüntüləyici, sayt, paketləmə |

## Əmrlər

Node: `.tools/node-v26.15.0-win-x64` (portativ).

```powershell
npm run dev:web      # http://localhost:5173 — dev server (+ /__log, /__save)
npm run icons        # build/korpu.ico + src/assets (əvvəlcə dev/icons.html açılmalıdır)
npm run build:web    # build/korpu-web-viewer.html (CSS/JS inline, CSP sha256 hash-ları ilə)
npm run build:site   # build/site — GitHub Pages üçün sayt (--repo owner/name)
npm run dist         # release/Korpu-<v>-win-x64.zip + release/Korpu-Web-Viewer.html
npm start            # Electron ilə işə sal (Smart App Control söndürülmüş kompüterdə)
```

## Buraxılış

1. `package.json` və `src/web/core/util.js` (`VERSION`) versiyasını artırın, `npm run dist`.
2. GitHub Release yaradın, ZIP-i **`Korpu-win-x64.zip`** adı ilə yükləyin — sayt həmişə `releases/latest/download/Korpu-win-x64.zip` ünvanına keçid verir.
3. `npm run build:site -- --repo kodeport/korpu` və `build/site` qovluğunu Netlify-a yükləyin (`_headers` təhlükəsizlik başlıqları daxildir).

## Test

- `dev/testhost.html?code=900000001&pw=test1234` — canvas mənbəli test host (headless Edge-də işlədilir).
- `dev/testviewer.html` — avtomatlaşdırılmış viewer testi.
- `src/app/index.html?mockcode=…&mockpw=…` — `localhost`-da əsas pəncərə `dev/mock-native.js` ilə açılır və real host kimi işləyir; konsolda `__mockSecure(true, true)` UAC ekranını imitasiya edir.
- Agent test rejimi (adi istifadəçi hüququ ilə): `Add-Type -Path injector.cs, agent.cs …; [KorpuAgent]::AgentTest(<log qovluğu>, <etibarlı exe>)`.

## Protokol qısaca

- Host peer ID: `korpu-<9 rəqəm>`; viewer: `korpu-v-<hex>`. Siqnal mesajları PeerJS formatındadır və eyni anda bütün kanallarla göndərilir (ilk gələn nüsxə qəbul olunur). MQTT kanallarında mövzu peer ID-nin SHA-256-sı, məzmun isə koddan törədilən açarla AES-GCM şifrələnir.
- Bir `RTCPeerConnection`: video + audio (recvonly/sendonly, `replaceTrack`), `ctrl` (etibarlı), `mouse` (etibarsız, sırasız), `file:<id>`.
- Auth: PBKDF2(şifrə, `korpu/v1/<kod>`, 120k) → HMAC; qarşılıqlı challenge-response DTLS fingerprint-lərinə bağlanır.
- Secure desktop: host `{t:'secure', on, agent, elevated}` göndərir; agent varsa video track kadrları canvas axını ilə əvəz olunur.
- Gecikmə: `jitterBufferTarget=0`, ayrı audio/video axınları, H.264 üstünlüyü, `x-google-start-bitrate`, `contentHint`, `degradationPreference`.
