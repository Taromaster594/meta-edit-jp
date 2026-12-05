"use strict";
/* Minimal ZIP reader/writer (store + deflate-raw via CompressionStream).
   MetaEdit Web — no external libraries, fully offline. */
(function (global) {
  const CRC_TABLE = (() => {
    const t = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c;
    }
    return t;
  })();
  function crc32(bytes) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }
  async function streamToBytes(stream) {
    const buf = await new Response(stream).arrayBuffer();
    return new Uint8Array(buf);
  }
  async function deflateRaw(bytes) {
    const cs = new CompressionStream("deflate-raw");
    const writer = cs.writable.getWriter();
    writer.write(bytes); writer.close();
    return streamToBytes(cs.readable);
  }
  async function inflateRaw(bytes) {
    const ds = new DecompressionStream("deflate-raw");
    const writer = ds.writable.getWriter();
    writer.write(bytes); writer.close();
    return streamToBytes(ds.readable);
  }
  function dosTime(ms) {
    const d = new Date(ms);
    let y = d.getFullYear(); if (y < 1980) y = 1980; if (y > 2107) y = 2107;
    const dosT = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
    const dosD = ((y - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    return { dosT, dosD };
  }
  function dosToMs(dosT, dosD) {
    const y = ((dosD >> 9) & 0x7F) + 1980, mo = ((dosD >> 5) & 0xF) - 1, da = dosD & 0x1F;
    const h = (dosT >> 11) & 0x1F, mi = (dosT >> 5) & 0x3F, s = (dosT & 0x1F) * 2;
    return new Date(y, mo, da, h, mi, s).getTime();
  }
  /* Read ZIP -> [{name, data:Uint8Array, time:ms}] preserving entry order. */
  async function readZip(bytes) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    // find EOCD
    let eocd = -1;
    const min = Math.max(0, bytes.length - 65557);
    for (let i = bytes.length - 22; i >= min; i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error("ZIP形式ではありません (EOCDが見つかりません)");
    const total = dv.getUint16(eocd + 10, true);
    let off = dv.getUint32(eocd + 16, true);
    const entries = [];
    const dec = new TextDecoder("utf-8");
    for (let i = 0; i < total; i++) {
      if (dv.getUint32(off, true) !== 0x02014b50) throw new Error("ZIP中央ディレクトリが壊れています");
      const method = dv.getUint16(off + 10, true);
      const dosT = dv.getUint16(off + 12, true), dosD = dv.getUint16(off + 14, true);
      const csize = dv.getUint32(off + 20, true);
      const nlen = dv.getUint16(off + 28, true), xlen = dv.getUint16(off + 30, true), clen = dv.getUint16(off + 32, true);
      const lhoff = dv.getUint32(off + 42, true);
      const name = dec.decode(bytes.subarray(off + 46, off + 46 + nlen));
      // local header
      if (dv.getUint32(lhoff, true) !== 0x04034b50) throw new Error("ZIPローカルヘッダが壊れています");
      const lnlen = dv.getUint16(lhoff + 26, true), lxlen = dv.getUint16(lhoff + 28, true);
      const dataStart = lhoff + 30 + lnlen + lxlen;
      const raw = bytes.subarray(dataStart, dataStart + csize);
      let data;
      if (method === 0) data = new Uint8Array(raw);
      else if (method === 8) data = await inflateRaw(raw);
      else throw new Error("未対応のZIP圧縮形式です (method=" + method + ")");
      entries.push({ name, data, time: dosToMs(dosT, dosD) });
      off += 46 + nlen + xlen + clen;
    }
    return entries;
  }
  /* Write ZIP. entries: [{name, data, time}] — time(ms) applied to every entry when >=0. */
  async function writeZip(entries, entryTimeMs) {
    const enc = new TextEncoder();
    const chunks = [];
    const centrals = [];
    let offset = 0;
    for (const e of entries) {
      const nameB = enc.encode(e.name);
      const time = entryTimeMs >= 0 ? entryTimeMs : e.time;
      const { dosT, dosD } = dosTime(time || Date.now());
      const crc = crc32(e.data);
      let method = 0, payload = e.data;
      try { const def = await deflateRaw(e.data); if (def.length < e.data.length) { method = 8; payload = def; } } catch (err) { /* store */ }
      const lh = new DataView(new ArrayBuffer(30));
      lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true);
      lh.setUint16(8, method, true); lh.setUint16(10, dosT, true); lh.setUint16(12, dosD, true);
      lh.setUint32(14, crc, true); lh.setUint32(18, payload.length, true); lh.setUint32(22, e.data.length, true);
      lh.setUint16(26, nameB.length, true);
      chunks.push(new Uint8Array(lh.buffer), nameB, payload);
      const ch = new DataView(new ArrayBuffer(46));
      ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true);
      ch.setUint16(10, method, true); ch.setUint16(12, dosT, true); ch.setUint16(14, dosD, true);
      ch.setUint32(16, crc, true); ch.setUint32(20, payload.length, true); ch.setUint32(24, e.data.length, true);
      ch.setUint16(28, nameB.length, true); ch.setUint32(42, offset, true);
      centrals.push(new Uint8Array(ch.buffer), nameB);
      offset += 30 + nameB.length + payload.length;
    }
    const cdStart = offset;
    let cdSize = 0; for (const c of centrals) cdSize += c.length;
    const eo = new DataView(new ArrayBuffer(22));
    eo.setUint32(0, 0x06054b50, true);
    eo.setUint16(8, entries.length, true); eo.setUint16(10, entries.length, true);
    eo.setUint32(12, cdSize, true); eo.setUint32(16, cdStart, true);
    chunks.push(...centrals, new Uint8Array(eo.buffer));
    let total = 0; for (const c of chunks) total += c.length;
    const out = new Uint8Array(total); let p = 0;
    for (const c of chunks) { out.set(c, p); p += c.length; }
    return out;
  }
  global.ZipUtil = { readZip, writeZip, crc32 };
})(typeof window !== "undefined" ? window : globalThis);
