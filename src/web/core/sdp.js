/* Körpü — SDP / codec helpers and authentication crypto. */
(function (K) {
  'use strict';

  const AUX = new Set(['rtx', 'red', 'ulpfec', 'flexfec-03']);
  const family = (mime) => String(mime || '').toLowerCase().split('/')[1] || '';

  /** Order codecs so the preferred family comes first (H.264 High > Main > Constrained Baseline). */
  function sortCodecs(codecs, preferred) {
    const pref = String(preferred || 'h264').toLowerCase();
    const fallback = { h264: 100, vp9: 200, av1: 300, vp8: 400 };
    const score = (c) => {
      const fam = family(c.mimeType);
      if (AUX.has(fam)) return 10000;
      let s = fam === pref ? 0 : (fallback[fam] || 900);
      const f = c.sdpFmtpLine || '';
      if (fam === 'h264') {
        if (!/packetization-mode=1/.test(f)) s += 50;
        const m = /profile-level-id=([0-9a-f]{6})/i.exec(f);
        const p = m ? m[1].toLowerCase() : '42001f';
        s += p.startsWith('64') ? 0 : p.startsWith('4d') ? 2 : p.startsWith('42e0') ? 4 : 6;
      } else if (fam === 'vp9' && /profile-id=[1-3]/.test(f)) s += 10;
      else if (fam === 'av1' && /profile=[1-2]/.test(f)) s += 10;
      return s;
    };
    return codecs.map((c, i) => ({ c, i, s: score(c) })).sort((a, b) => a.s - b.s || a.i - b.i).map((x) => x.c);
  }

  function applyCodecPrefs(transceiver, kind, preferred) {
    try {
      if (!transceiver || !transceiver.setCodecPreferences || !RTCRtpReceiver.getCapabilities) return false;
      const caps = RTCRtpReceiver.getCapabilities(kind);
      if (!caps || !caps.codecs) return false;
      transceiver.setCodecPreferences(sortCodecs(caps.codecs, preferred));
      return true;
    } catch (e) {
      console.warn('[korpu] setCodecPreferences failed', e);
      return false;
    }
  }

  /** Tweaks applied to the SDP we send to the remote sender:
   *  - x-google-start-bitrate: skip the slow bandwidth ramp-up (sharp picture from the first second)
   *  - opus stereo + high bitrate for game/music audio */
  function mungeForSender(sdp, opts) {
    const o = Object.assign({ startKbps: 0, stereo: true }, opts);
    const lines = sdp.split('\r\n');
    const rtpmap = {};
    for (const l of lines) {
      const m = /^a=rtpmap:(\d+) ([\w-]+)\//.exec(l);
      if (m) rtpmap[m[1]] = m[2].toLowerCase();
    }
    const isVideo = (pt) => ['h264', 'vp8', 'vp9', 'av1'].includes(rtpmap[pt]);
    const isOpus = (pt) => rtpmap[pt] === 'opus';
    const hasFmtp = new Set();
    const out = lines.map((l) => {
      const m = /^a=fmtp:(\d+) (.*)$/.exec(l);
      if (!m) return l;
      const pt = m[1];
      let p = m[2];
      hasFmtp.add(pt);
      if (o.startKbps && isVideo(pt) && !/x-google-start-bitrate/.test(p)) p += `;x-google-start-bitrate=${o.startKbps}`;
      if (o.stereo && isOpus(pt)) {
        if (!/(^|;)\s*stereo=/.test(p)) p += ';stereo=1';
        if (!/sprop-stereo=/.test(p)) p += ';sprop-stereo=1';
        if (!/maxaveragebitrate=/.test(p)) p += ';maxaveragebitrate=256000';
      }
      return `a=fmtp:${pt} ${p}`;
    });
    if (o.startKbps) {
      for (const pt of Object.keys(rtpmap)) {
        if (!isVideo(pt) || hasFmtp.has(pt)) continue;
        const idx = out.findIndex((l) => l.startsWith(`a=rtpmap:${pt} `));
        if (idx >= 0) out.splice(idx + 1, 0, `a=fmtp:${pt} x-google-start-bitrate=${o.startKbps}`);
      }
    }
    return out.join('\r\n');
  }

  /** DTLS fingerprint from an SDP; binding auth to it defeats signaling-server MITM. */
  function fingerprint(sdp) {
    const m = /^a=fingerprint:(\S+) (\S+)/m.exec(sdp || '');
    return m ? `${m[1].toLowerCase()} ${m[2].toUpperCase()}` : '';
  }

  K.sdp = { sortCodecs, applyCodecPrefs, mungeForSender, fingerprint };

  // ---- auth: PBKDF2(password, code) -> HMAC key; mutual challenge/response bound to DTLS fingerprints
  const enc = new TextEncoder();
  const keyCache = new Map();
  function deriveKey(password, code) {
    const id = `${code}\u0000${password}`;
    if (keyCache.has(id)) return keyCache.get(id);
    const p = (async () => {
      const base = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
      return crypto.subtle.deriveKey(
        { name: 'PBKDF2', salt: enc.encode(`korpu/v1/${code}`), iterations: 120000, hash: 'SHA-256' },
        base, { name: 'HMAC', hash: 'SHA-256', length: 256 }, false, ['sign'],
      );
    })();
    keyCache.set(id, p);
    p.catch(() => keyCache.delete(id));
    if (keyCache.size > 8) keyCache.delete(keyCache.keys().next().value);
    return p;
  }
  async function proof(key, ...parts) {
    const sig = await crypto.subtle.sign('HMAC', key, enc.encode(parts.join('|')));
    return K.util.b64(sig);
  }
  K.auth = { deriveKey, proof };
})(globalThis.Korpu = globalThis.Korpu || {});
