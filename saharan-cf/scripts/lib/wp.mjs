// Helpers for reading the WordPress export. No dependencies.

import { readFileSync } from 'node:fs';

/**
 * The source database stores Windows-1252 bytes raw inside utf8mb4 columns
 * (a classic latin1 -> utf8 migration artifact): ~2270 occurrences across the
 * posts, mostly apostrophes (0x92), curly quotes (0x93/0x94) and dashes (0x97).
 * Repair by consuming valid UTF-8 greedily and falling back to cp1252 for any
 * byte that cannot start a valid sequence. JSON structure bytes are ASCII, so
 * this is safe to run over a whole export file before parsing it.
 */
const CP1252_HIGH = {
  0x80:'€',0x82:'‚',0x83:'ƒ',0x84:'„',0x85:'…',0x86:'†',0x87:'‡',0x88:'ˆ',
  0x89:'‰',0x8a:'Š',0x8b:'‹',0x8c:'Œ',0x8e:'Ž',0x91:'‘',0x92:'’',0x93:'“',
  0x94:'”',0x95:'•',0x96:'–',0x97:'—',0x98:'˜',0x99:'™',0x9a:'š',0x9b:'›',
  0x9c:'œ',0x9e:'ž',0x9f:'Ÿ',
};

export function repairEncoding(buf) {
  const dec = new TextDecoder('utf-8', { fatal: true });
  const out = [];
  let i = 0;
  while (i < buf.length) {
    const b = buf[i];
    if (b < 0x80) { out.push(String.fromCharCode(b)); i++; continue; }
    let consumed = 0;
    for (const len of [4, 3, 2]) {
      if (i + len > buf.length) continue;
      try { out.push(dec.decode(buf.subarray(i, i + len))); consumed = len; break; }
      catch { /* not a valid sequence of this length */ }
    }
    if (consumed) { i += consumed; continue; }
    // Lone high byte: interpret as cp1252.
    out.push(CP1252_HIGH[b] ?? String.fromCharCode(b)); // 0xa0-0xff match latin-1
    i++;
  }
  return out.join('');
}

export function readExport(path) {
  return JSON.parse(repairEncoding(readFileSync(path)));
}

/** Minimal PHP unserialize, enough for _wp_attachment_metadata. */
export function phpUnserialize(str) {
  let i = 0;
  const fail = (m) => { throw new Error(`${m} at offset ${i}`); };
  function value() {
    const t = str[i];
    if (t === 'N') { i += 2; return null; }
    if (t === 'b') { i += 2; const v = str[i] === '1'; i += 2; return v; }
    if (t === 'i') { i += 2; const j = str.indexOf(';', i); const v = parseInt(str.slice(i, j), 10); i = j + 1; return v; }
    if (t === 'd') { i += 2; const j = str.indexOf(';', i); const v = parseFloat(str.slice(i, j)); i = j + 1; return v; }
    if (t === 's') {
      i += 2;
      const c = str.indexOf(':', i);
      const len = parseInt(str.slice(i, c), 10);
      // Lengths are byte counts; our string is already decoded, so walk by
      // byte weight to find the true end.
      let start = c + 2, end = start, bytes = 0;
      while (bytes < len && end < str.length) {
        bytes += byteLen(str.codePointAt(end));
        const cp = str.codePointAt(end);
        end += cp > 0xffff ? 2 : 1;
      }
      const v = str.slice(start, end);
      i = end + 2;
      return v;
    }
    if (t === 'a') {
      i += 2;
      const c = str.indexOf(':', i);
      const n = parseInt(str.slice(i, c), 10);
      i = c + 2;
      const obj = {};
      for (let k = 0; k < n; k++) { const key = value(); obj[key] = value(); }
      i += 1; // closing }
      return obj;
    }
    fail(`unexpected type '${t}'`);
  }
  function byteLen(cp) { return cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4; }
  return value();
}

/** Image dimensions straight from the file header. No dependencies. */
export function imageSize(buf) {
  // PNG
  if (buf.length > 24 && buf[0] === 0x89 && buf[1] === 0x50) {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), mime: 'image/png' };
  }
  // GIF
  if (buf.length > 10 && buf[0] === 0x47 && buf[1] === 0x49) {
    return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8), mime: 'image/gif' };
  }
  // WebP (VP8X / VP8 / VP8L)
  if (buf.length > 30 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    const fmt = buf.toString('ascii', 12, 16);
    if (fmt === 'VP8X') return { width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3), mime: 'image/webp' };
    if (fmt === 'VP8 ') return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff, mime: 'image/webp' };
    return { width: null, height: null, mime: 'image/webp' };
  }
  // JPEG: walk the segment markers to SOFn
  if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let p = 2;
    while (p + 9 < buf.length) {
      if (buf[p] !== 0xff) { p++; continue; }
      const m = buf[p + 1];
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { p += 2; continue; }
      const len = buf.readUInt16BE(p + 2);
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
        return { width: buf.readUInt16BE(p + 7), height: buf.readUInt16BE(p + 5), mime: 'image/jpeg' };
      }
      p += 2 + len;
    }
    return { width: null, height: null, mime: 'image/jpeg' };
  }
  if (buf.toString('ascii', 0, 5).includes('<?xml') || buf.toString('ascii', 0, 400).includes('<svg')) {
    const s = buf.toString('utf8', 0, 2000);
    const w = /width="([\d.]+)/.exec(s), h = /height="([\d.]+)/.exec(s);
    return { width: w ? Math.round(+w[1]) : null, height: h ? Math.round(+h[1]) : null, mime: 'image/svg+xml' };
  }
  return { width: null, height: null, mime: null };
}

/** Single-quoted SQL literal for D1/SQLite. */
export function sq(v) {
  if (v === null || v === undefined || v === '') return 'NULL';
  if (typeof v === 'number') return String(v);
  return "'" + String(v).replace(/'/g, "''") + "'";
}
