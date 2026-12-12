/* Körpü — file transfer over dedicated, ordered data channels ("file:<id>"). Used in both directions. */
(function (K) {
  'use strict';
  const CHUNK = 64 * 1024;
  const HIGH_WATER = 8 * 1024 * 1024;

  /** Send a File/Blob. Returns { id, promise, cancel }. onProgress(sentBytes, total). */
  function send(pc, file, onProgress) {
    const id = K.util.randomHex(6);
    const dc = pc.createDataChannel(`file:${id}`, { ordered: true });
    dc.binaryType = 'arraybuffer';
    dc.bufferedAmountLowThreshold = 1024 * 1024;
    let cancelled = false;
    let finished = false;
    let sent = 0;
    let rejectFn;
    const promise = new Promise((resolve, reject) => {
      rejectFn = reject;
      dc.onopen = async () => {
        try {
          dc.send(JSON.stringify({ t: 'meta', name: file.name || 'fayl', size: file.size, mime: file.type || '' }));
          for (let off = 0; off < file.size; off += CHUNK) {
            if (cancelled) return;
            const buf = await file.slice(off, off + CHUNK).arrayBuffer();
            if (dc.bufferedAmount > HIGH_WATER) {
              await new Promise((r) => dc.addEventListener('bufferedamountlow', r, { once: true }));
            }
            if (dc.readyState !== 'open') throw new Error('Kanal bağlandı');
            dc.send(buf);
            sent += buf.byteLength;
            if (onProgress) onProgress(sent, file.size);
          }
          dc.send(JSON.stringify({ t: 'end' }));
        } catch (e) { if (!finished) { finished = true; reject(e); } }
      };
      dc.onmessage = (e) => {
        if (typeof e.data !== 'string') return;
        let m; try { m = JSON.parse(e.data); } catch { return; }
        if (m.t === 'done') { finished = true; resolve(m); setTimeout(() => dc.close(), 500); }
        else if (m.t === 'error') { finished = true; reject(new Error(m.message || 'Qəbul edilmədi')); dc.close(); }
      };
      dc.onclose = () => { if (!finished) { finished = true; reject(new Error(cancelled ? 'Ləğv edildi' : 'Bağlantı kəsildi')); } };
    });
    const cancel = () => {
      cancelled = true;
      try { if (dc.readyState === 'open') dc.send(JSON.stringify({ t: 'abort' })); } catch { /* ignore */ }
      if (!finished) { finished = true; rejectFn(new Error('Ləğv edildi')); }
      setTimeout(() => dc.close(), 100);
    };
    return { id, name: file.name, size: file.size, promise, cancel };
  }

  /** Receive on an incoming "file:" channel. sink: { begin(meta)->handle, chunk(handle,u8), end(handle)->info, abort(handle), progress?(meta,got) } */
  function receive(dc, sink) {
    dc.binaryType = 'arraybuffer';
    let handle = null;
    let meta = null;
    let got = 0;
    let done = false;
    let chain = Promise.resolve();
    const fail = (err) => {
      if (done) return;
      done = true;
      try { dc.send(JSON.stringify({ t: 'error', message: String((err && err.message) || err) })); } catch { /* ignore */ }
      chain = chain.then(() => sink.abort(handle)).catch(() => {});
    };
    dc.onmessage = (e) => {
      if (done) return;
      if (typeof e.data === 'string') {
        let m; try { m = JSON.parse(e.data); } catch { return; }
        if (m.t === 'meta') {
          meta = { name: String(m.name || 'fayl').slice(0, 200), size: Number(m.size) || 0, mime: String(m.mime || '') };
          chain = chain.then(async () => { handle = await sink.begin(meta); }).catch(fail);
        } else if (m.t === 'end') {
          chain = chain.then(async () => {
            const info = await sink.end(handle);
            done = true;
            dc.send(JSON.stringify(Object.assign({ t: 'done' }, info || {})));
          }).catch(fail);
        } else if (m.t === 'abort') {
          done = true;
          chain = chain.then(() => sink.abort(handle)).catch(() => {});
        }
        return;
      }
      const u8 = new Uint8Array(e.data);
      got += u8.byteLength;
      const g = got;
      chain = chain.then(() => { sink.chunk(handle, u8); if (sink.progress) sink.progress(meta, g); }).catch(fail);
    };
    dc.onclose = () => { if (!done && meta) { done = true; chain = chain.then(() => sink.abort(handle)).catch(() => {}); } };
  }

  K.files = { send, receive };
})(globalThis.Korpu = globalThis.Korpu || {});
