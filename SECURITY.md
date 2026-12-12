# Təhlükəsizlik · Security

## Zəifliyi necə bildirmək olar

Körpü başqasının kompüterinə giriş verən proqramdır, ona görə təhlükəsizlik problemlərini **açıq issue kimi yazmayın**.
GitHub-da **Security → Report a vulnerability** düyməsi ilə gizli bildiriş göndərin. Nə baş verdiyini, necə təkrarlamağı və
hansı versiyada gördüyünüzü yazın. İlk cavab adətən bir neçə gün ərzində gəlir; düzəliş buraxılandan sonra adınızı
(istəsəniz) buraxılış qeydlərində qeyd edirik.

## Reporting a vulnerability

Körpü gives remote access to a computer, so please **do not open a public issue** for security problems.
Use **Security → Report a vulnerability** on GitHub to send a private report with steps to reproduce and the version.
You will usually hear back within a few days; once a fix ships you are credited in the release notes if you want to be.

## Necə qorunur · How it is protected

- **Şifrə heç vaxt şəbəkəyə getmir.** Hər iki tərəf PBKDF2-SHA256 (120 000 iterasiya, duz = cihaz kodu) ilə açar
  çıxarır və bir-birinə HMAC çağırış–cavabı ilə sübut göstərir. Sübut DTLS barmaq izlərinə bağlıdır, ona görə siqnal
  serveri ortada dayanıb bağlantını oğurlaya bilməz.
- **Video, səs və idarə** birbaşa iki cihaz arasında WebRTC (DTLS-SRTP) ilə şifrələnir. Siqnal serverləri yalnız
  bağlantı qurulana qədər qısa mesajları ötürür; ehtiyat MQTT kanallarında bu mesajlar da koddan çıxarılan açarla
  AES-GCM ilə şifrələnir.
- **Kobud gücə qarşı:** ardıcıl 5 yanlış şifrədən sonra yeni cəhdlər 30 saniyə bloklanır, hər dəfə iki qat artaraq
  15 dəqiqəyə qədər.
- **Sayt:** sərt CSP (skriptlər yalnız SHA-256 hash ilə), çərçivəyə salınma qadağası, HSTS, `no-referrer`.

- **The password never crosses the network.** Both sides derive a key with PBKDF2-SHA256 (120,000 iterations, salted with
  the device code) and prove it to each other with an HMAC challenge–response bound to the DTLS fingerprints, so a
  signalling server cannot sit in the middle.
- **Video, audio and input** go peer-to-peer over WebRTC (DTLS-SRTP). Signalling servers only relay the short setup
  messages; on the MQTT fallback channels those are AES-GCM encrypted with a key derived from the code.
- **Brute force:** after 5 wrong passwords in a row new attempts are blocked for 30 s, doubling up to 15 minutes.
- **Website:** strict CSP (scripts allowed by SHA-256 hash only), no framing, HSTS, `no-referrer`.

## Dəstəklənən versiyalar · Supported versions

Yalnız ən son buraxılış düzəliş alır. Only the latest release receives fixes.
