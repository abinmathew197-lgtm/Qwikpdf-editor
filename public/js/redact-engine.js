/*
 * QwikPDF redaction engine.
 *
 * True redaction, done entirely in the browser: content under each redaction
 * box is removed from the file, not just covered.
 *
 *  - Text: every glyph whose box falls under a redaction area is cut out of the
 *    page's content stream (Tj/TJ/'/" rewritten), with spacing kept so the text
 *    around it does not move. Works inside form XObjects too, and for invisible
 *    text such as the OCR layer of a scanned page.
 *  - Images: pixels under the box are overwritten in the image data itself, and
 *    the image is re-encoded. Inline images that touch a box are removed.
 *  - Vector shapes that sit fully inside a box are removed.
 *  - Annotations, links and form fields that touch a box are removed.
 *  - Marked-content ActualText/Alt around removed text is dropped.
 *  - Optional: document info, XMP metadata, attachments, JavaScript and page
 *    thumbnails are removed, and searched words are scrubbed from bookmarks,
 *    annotations and other strings in the file.
 *  - Unreferenced objects (old revisions, replaced streams) are deleted before
 *    saving, so nothing removed can be read back out of the raw file.
 *  - Where something can't be removed precisely (an unusual font encoding, an
 *    image format the browser can't decode), that page is flattened: it is
 *    rebuilt as an image rendered with the boxes already painted in.
 *
 * Usage:  const R = createRedactor(PDFLib);
 *         const glyphs = R.extractGlyphs(pdfDoc, pageIndex)     // for search
 *         const rects  = R.findMatches(glyphs, regex)
 *         const { bytes, report } = await R.redact(pdfBytes, options)
 *
 * No network, no uploads. Depends only on pdf-lib (passed in).
 */

export function createRedactor(PDFLib) {
  const {
    PDFDocument, PDFName, PDFDict, PDFArray, PDFNumber, PDFString, PDFHexString,
    PDFRef, PDFRawStream, PDFStream, PDFBool, PDFNull, decodePDFRawStream,
    StandardFontEmbedder, PDFContentStream,
  } = PDFLib;

  const N = (s) => PDFName.of(s);

  // ------------------------------------------------------------------ matrices
  const IDENT = [1, 0, 0, 1, 0, 0];
  function mul(m1, m2) {
    return [
      m1[0] * m2[0] + m1[1] * m2[2],
      m1[0] * m2[1] + m1[1] * m2[3],
      m1[2] * m2[0] + m1[3] * m2[2],
      m1[2] * m2[1] + m1[3] * m2[3],
      m1[4] * m2[0] + m1[5] * m2[2] + m2[4],
      m1[4] * m2[1] + m1[5] * m2[3] + m2[5],
    ];
  }
  const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
  function invert(m) {
    const det = m[0] * m[3] - m[1] * m[2];
    if (!det) return null;
    return [m[3] / det, -m[1] / det, -m[2] / det, m[0] / det,
      (m[2] * m[5] - m[3] * m[4]) / det, (m[1] * m[4] - m[0] * m[5]) / det];
  }

  // ------------------------------------------------------------------ rects
  // A region is an axis-aligned rect {x0,y0,x1,y1}, optionally with `quad`
  // (four [x,y] points) for areas that follow rotated text. x0..y1 is then
  // the quad's bounding box.
  function normRect(r) {
    if (r.quad && r.quad.length === 4) {
      const q = r.quad.map((p) => [+p[0], +p[1]]);
      return { ...quadBBox(q), quad: q };
    }
    return { x0: Math.min(r.x0, r.x1), y0: Math.min(r.y0, r.y1), x1: Math.max(r.x0, r.x1), y1: Math.max(r.y0, r.y1) };
  }
  function inPoly(q, x, y) {
    let inside = false;
    for (let i = 0, j = q.length - 1; i < q.length; j = i++) {
      const [xi, yi] = q[i], [xj, yj] = q[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }
  const inRect = (r, x, y) => x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1 && (!r.quad || inPoly(r.quad, x, y));
  // Grow a region by `pad` user-space units on every side.
  function growRegion(r, pad) {
    if (!r.quad) return { x0: r.x0 - pad, y0: r.y0 - pad, x1: r.x1 + pad, y1: r.y1 + pad };
    const cx = r.quad.reduce((a, p) => a + p[0], 0) / 4, cy = r.quad.reduce((a, p) => a + p[1], 0) / 4;
    const q = r.quad.map(([x, y]) => { const d = Math.hypot(x - cx, y - cy) || 1; return [x + ((x - cx) / d) * pad * 1.5, y + ((y - cy) / d) * pad * 1.5]; });
    return { ...quadBBox(q), quad: q };
  }
  function regionPath(r) {
    if (!r.quad) return `${fmt(r.x0)} ${fmt(r.y0)} ${fmt(r.x1 - r.x0)} ${fmt(r.y1 - r.y0)} re`;
    const [a, b, c, d] = r.quad;
    return `${fmt(a[0])} ${fmt(a[1])} m ${fmt(b[0])} ${fmt(b[1])} l ${fmt(c[0])} ${fmt(c[1])} l ${fmt(d[0])} ${fmt(d[1])} l h`;
  }
  const inAny = (rects, x, y) => rects.some((r) => inRect(r, x, y));
  function quadBBox(q) {
    const xs = q.map((p) => p[0]), ys = q.map((p) => p[1]);
    return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
  }
  const bboxOverlap = (a, b) => a.x0 <= b.x1 && a.x1 >= b.x0 && a.y0 <= b.y1 && a.y1 >= b.y0;
  const bboxInside = (a, r) => [[a.x0, a.y0], [a.x1, a.y0], [a.x0, a.y1], [a.x1, a.y1]].every(([x, y]) => inRect(r, x, y));

  // A glyph (or image) quad counts as "under" the redaction when its centre is
  // inside a box, or at least 30% of a sample grid over it is.
  function quadCovered(q, rects) {
    const bb = quadBBox(q);
    if (!rects.some((r) => bboxOverlap(bb, r))) return false;
    const [p0, p1, , p3] = q;
    const ux = p1[0] - p0[0], uy = p1[1] - p0[1];
    const vx = p3[0] - p0[0], vy = p3[1] - p0[1];
    if (inAny(rects, p0[0] + ux / 2 + vx / 2, p0[1] + uy / 2 + vy / 2)) return true;
    let hit = 0, tot = 0;
    for (let i = 0; i < 6; i++) {
      for (let j = 0; j < 5; j++) {
        const s = (i + 0.5) / 6, t = (j + 0.5) / 5;
        tot++;
        if (inAny(rects, p0[0] + ux * s + vx * t, p0[1] + uy * s + vy * t)) hit++;
      }
    }
    return hit / tot >= 0.3;
  }

  // ------------------------------------------------------------------ bytes
  const latin1 = (bytes, s = 0, e = bytes.length) => {
    let out = '';
    for (let i = s; i < e; i += 8192) out += String.fromCharCode.apply(null, bytes.subarray(i, Math.min(e, i + 8192)));
    return out;
  };
  const toBytes = (str) => {
    const b = new Uint8Array(str.length);
    for (let i = 0; i < str.length; i++) b[i] = str.charCodeAt(i) & 0xff;
    return b;
  };
  function concatBytes(parts) {
    let len = 0;
    for (const p of parts) len += p.length;
    const out = new Uint8Array(len);
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  }

  // ------------------------------------------------------------------ content stream lexer
  const WS = new Uint8Array(256);
  [0, 9, 10, 12, 13, 32].forEach((c) => (WS[c] = 1));
  const DELIM = new Uint8Array(256);
  '()<>[]{}/%'.split('').forEach((c) => (DELIM[c.charCodeAt(0)] = 1));

  class Lexer {
    constructor(bytes) { this.b = bytes; this.p = 0; }
    skipWS() {
      const b = this.b;
      for (;;) {
        while (this.p < b.length && WS[b[this.p]]) this.p++;
        if (b[this.p] === 37) { // % comment
          while (this.p < b.length && b[this.p] !== 10 && b[this.p] !== 13) this.p++;
        } else return;
      }
    }
    // Returns {t:type, v:value, s:start, e:end} or null at EOF.
    next() {
      this.skipWS();
      const b = this.b;
      if (this.p >= b.length) return null;
      const s = this.p;
      const c = b[this.p];
      if (c === 40) return { t: 'str', v: this.litString(), s, e: this.p, hex: false };
      if (c === 60) {
        if (b[this.p + 1] === 60) { this.p += 2; return { t: '<<', s, e: this.p }; }
        return { t: 'str', v: this.hexString(), s, e: this.p, hex: true };
      }
      if (c === 62 && b[this.p + 1] === 62) { this.p += 2; return { t: '>>', s, e: this.p }; }
      if (c === 91) { this.p++; return { t: '[', s, e: this.p }; }
      if (c === 93) { this.p++; return { t: ']', s, e: this.p }; }
      if (c === 123 || c === 125 || c === 41 || c === 62) { this.p++; return { t: 'junk', s, e: this.p }; }
      if (c === 47) {
        this.p++;
        let name = '';
        while (this.p < b.length && !WS[b[this.p]] && !DELIM[b[this.p]]) {
          if (b[this.p] === 35 && this.p + 2 < b.length) {
            const h = parseInt(String.fromCharCode(b[this.p + 1], b[this.p + 2]), 16);
            if (!isNaN(h)) { name += String.fromCharCode(h); this.p += 3; continue; }
          }
          name += String.fromCharCode(b[this.p++]);
        }
        return { t: 'name', v: name, s, e: this.p };
      }
      let word = '';
      while (this.p < b.length && !WS[b[this.p]] && !DELIM[b[this.p]]) word += String.fromCharCode(b[this.p++]);
      if (!word) { this.p++; return { t: 'junk', s, e: this.p }; }
      if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(word)) return { t: 'num', v: parseFloat(word), s, e: this.p };
      if (/^[+-]?\d*\.\d*[+-]\d/.test(word) || /^-+\d/.test(word)) return { t: 'num', v: parseFloat(word.replace(/^-+/, '-')) || 0, s, e: this.p };
      if (word === 'true' || word === 'false') return { t: 'bool', v: word === 'true', s, e: this.p };
      if (word === 'null') return { t: 'null', v: null, s, e: this.p };
      return { t: 'op', v: word, s, e: this.p };
    }
    litString() {
      const b = this.b;
      this.p++;
      const out = [];
      let depth = 1;
      while (this.p < b.length) {
        const c = b[this.p++];
        if (c === 92) {
          const n = b[this.p++];
          if (n === 110) out.push(10); else if (n === 114) out.push(13); else if (n === 116) out.push(9);
          else if (n === 98) out.push(8); else if (n === 102) out.push(12);
          else if (n === 13) { if (b[this.p] === 10) this.p++; } else if (n === 10) { /* continuation */ }
          else if (n >= 48 && n <= 55) {
            let v = n - 48;
            for (let k = 0; k < 2 && b[this.p] >= 48 && b[this.p] <= 55; k++) v = v * 8 + (b[this.p++] - 48);
            out.push(v & 0xff);
          } else if (n !== undefined) out.push(n);
        } else if (c === 40) { depth++; out.push(c); }
        else if (c === 41) { if (--depth === 0) break; out.push(c); }
        else out.push(c);
      }
      return Uint8Array.from(out);
    }
    hexString() {
      const b = this.b;
      this.p++;
      let hex = '';
      while (this.p < b.length && b[this.p] !== 62) {
        const c = b[this.p++];
        if (!WS[c]) hex += String.fromCharCode(c);
      }
      this.p++;
      if (hex.length % 2) hex += '0';
      const out = new Uint8Array(hex.length / 2);
      for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16) || 0;
      return out;
    }
  }

  // Parse a whole content stream into operations with byte spans.
  // op = { op, args, s, e, (for BI) dict, data }
  function parseContent(bytes) {
    const lx = new Lexer(bytes);
    const ops = [];
    let stack = [];
    let opStart = -1;
    const readValue = (tok) => {
      if (tok.t === 'num' || tok.t === 'bool' || tok.t === 'null') return tok.v;
      if (tok.t === 'name') return { name: tok.v };
      if (tok.t === 'str') return { str: tok.v, hex: tok.hex };
      if (tok.t === '[') {
        const arr = [];
        for (;;) {
          const t = lx.next();
          if (!t || t.t === ']') break;
          if (t.t === 'op') { arr.push({ op: t.v }); continue; }
          arr.push(readValue(t));
        }
        return { arr };
      }
      if (tok.t === '<<') {
        const dict = {};
        for (;;) {
          const k = lx.next();
          if (!k || k.t === '>>') break;
          if (k.t !== 'name') continue;
          const vt = lx.next();
          if (!vt || vt.t === '>>') break;
          dict[k.v] = vt.t === 'op' ? { op: vt.v } : readValue(vt);
        }
        return { dict };
      }
      return { junk: true };
    };
    for (;;) {
      const tok = lx.next();
      if (!tok) break;
      if (opStart < 0) opStart = tok.s;
      if (tok.t === 'op') {
        if (tok.v === 'BI') {
          const dict = {};
          for (;;) {
            const k = lx.next();
            if (!k) break;
            if (k.t === 'op' && k.v === 'ID') break;
            if (k.t !== 'name') continue;
            const vt = lx.next();
            if (!vt) break;
            dict[k.v] = vt.t === 'op' ? { op: vt.v } : readValue(vt);
          }
          // one whitespace byte after ID, then data up to EI
          let p = lx.p;
          if (WS[bytes[p]]) p++;
          const dataStart = p;
          let end = -1;
          const L = dict.L ?? dict.Length;
          if (typeof L === 'number' && L > 0) {
            let q = dataStart + L;
            while (q < bytes.length && WS[bytes[q]]) q++;
            if (bytes[q] === 69 && bytes[q + 1] === 73) end = q;
          }
          for (let q = dataStart; end < 0 && q < bytes.length - 1; q++) {
            if (bytes[q] === 69 && bytes[q + 1] === 73 && (q === dataStart || WS[bytes[q - 1]]) &&
                (q + 2 >= bytes.length || WS[bytes[q + 2]] || DELIM[bytes[q + 2]])) end = q;
          }
          if (end < 0) end = bytes.length - 2;
          let dataEnd = end;
          if (WS[bytes[dataEnd - 1]] && dataEnd - 1 >= dataStart) dataEnd--;
          lx.p = end + 2;
          ops.push({ op: 'BI', args: [], s: opStart, e: lx.p, dict, data: bytes.subarray(dataStart, dataEnd) });
          stack = []; opStart = -1;
          continue;
        }
        ops.push({ op: tok.v, args: stack, s: opStart, e: tok.e });
        stack = []; opStart = -1;
      } else {
        stack.push(readValue(tok));
      }
    }
    return ops;
  }

  // ------------------------------------------------------------------ serialising content values
  const fmt = (n) => {
    if (!isFinite(n)) return '0';
    const r = Math.round(n * 10000) / 10000;
    return Object.is(r, -0) ? '0' : String(r);
  };
  const hexOf = (bytes) => {
    let s = '<';
    for (const x of bytes) s += x.toString(16).padStart(2, '0');
    return s + '>';
  };
  function nameOut(n) {
    let s = '/';
    for (const ch of n) {
      const c = ch.charCodeAt(0);
      s += c < 33 || c > 126 || '#()<>[]{}/%'.includes(ch) ? '#' + c.toString(16).padStart(2, '0') : ch;
    }
    return s;
  }
  function valOut(v) {
    if (typeof v === 'number') return fmt(v);
    if (typeof v === 'boolean') return v ? 'true' : 'false';
    if (v === null || v === undefined) return 'null';
    if (v.name !== undefined) return nameOut(v.name);
    if (v.str) return hexOf(v.str);
    if (v.arr) return '[' + v.arr.map(valOut).join(' ') + ']';
    if (v.dict) return '<<' + Object.entries(v.dict).map(([k, x]) => nameOut(k) + ' ' + valOut(x)).join(' ') + '>>';
    if (v.op) return v.op;
    return 'null';
  }

  // ------------------------------------------------------------------ pdf object helpers
  const num = (o, d = 0) => (o instanceof PDFNumber ? o.asNumber() : d);
  const nm = (o) => (o instanceof PDFName ? o.decodeText() : undefined);

  function lookup(ctx, o) { return o instanceof PDFRef ? ctx.lookup(o) : o; }
  function dget(ctx, dict, key) {
    if (!(dict instanceof PDFDict)) return undefined;
    return lookup(ctx, dict.get(N(key)));
  }
  function streamDict(o) { return o instanceof PDFStream ? o.dict : (o instanceof PDFDict ? o : undefined); }
  function arrNums(ctx, a) {
    a = lookup(ctx, a);
    if (!(a instanceof PDFArray)) return null;
    return a.asArray().map((x) => num(lookup(ctx, x)));
  }
  function strText(o) {
    if (o instanceof PDFString || o instanceof PDFHexString) return o.decodeText();
    return undefined;
  }

  // PNG / TIFF predictors (pdf-lib's decoder leaves them in place).
  function unpredict(ctx, data, parms) {
    const pv = (k, d) => num(lookup(ctx, parms.get(N(k))), d);
    const pred = pv('Predictor', 1);
    if (pred < 2) return data;
    const colors = pv('Colors', 1), bpc = pv('BitsPerComponent', 8);
    const cols = pv('Columns', 1);
    const bpp = Math.max(1, Math.ceil((colors * bpc) / 8));
    const rowLen = Math.ceil((colors * bpc * cols) / 8);
    if (pred === 2) {
      if (bpc !== 8) return data;
      const out = new Uint8Array(data);
      for (let r = 0; r * rowLen < out.length; r++) {
        for (let i = bpp; i < rowLen; i++) { const k = r * rowLen + i; if (k < out.length) out[k] = (out[k] + out[k - bpp]) & 255; }
      }
      return out;
    }
    const rows = Math.floor(data.length / (rowLen + 1));
    const out = new Uint8Array(rows * rowLen);
    let prev = new Uint8Array(rowLen);
    for (let r = 0; r < rows; r++) {
      const f = data[r * (rowLen + 1)];
      const src = data.subarray(r * (rowLen + 1) + 1, (r + 1) * (rowLen + 1));
      const cur = out.subarray(r * rowLen, (r + 1) * rowLen);
      for (let i = 0; i < rowLen; i++) {
        const a = i >= bpp ? cur[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
        let v = src[i];
        if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
        else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
        cur[i] = v & 255;
      }
      prev = cur;
    }
    return out;
  }

  // Decode a stream through all filters except those listed in `stopAt`.
  // Returns { data, remaining: [filterNames] }.
  function decodeStreamData(ctx, stream, stopAt = []) {
    if (stream instanceof PDFContentStream) return { data: stream.getUnencodedContents(), remaining: [] };
    if (!(stream instanceof PDFRawStream)) return { data: new Uint8Array(0), remaining: [] };
    const dict = stream.dict;
    let filters = lookup(ctx, dict.get(N('Filter')));
    let parms = lookup(ctx, dict.get(N('DecodeParms'))) || lookup(ctx, dict.get(N('DP')));
    filters = filters instanceof PDFArray ? filters.asArray().map((f) => lookup(ctx, f)) : filters ? [filters] : [];
    parms = parms instanceof PDFArray ? parms.asArray().map((p) => lookup(ctx, p)) : [parms];
    let data = stream.contents;
    for (let i = 0; i < filters.length; i++) {
      const f = nm(filters[i]);
      if (stopAt.includes(f)) return { data, remaining: filters.slice(i).map(nm), parms: parms.slice(i) };
      const p = parms[i] instanceof PDFDict ? parms[i] : undefined;
      const tmp = PDFRawStream.of(ctx.obj(p ? { Filter: filters[i], DecodeParms: p } : { Filter: filters[i] }), data);
      data = decodePDFRawStream(tmp).decode();
      if (p && (f === 'FlateDecode' || f === 'LZWDecode' || f === 'Fl' || f === 'LZW')) data = unpredict(ctx, data, p);
    }
    return { data, remaining: [] };
  }

  function contentBytes(ctx, contents) {
    contents = lookup(ctx, contents);
    if (contents instanceof PDFArray) {
      const parts = [];
      for (const c of contents.asArray()) {
        const s = lookup(ctx, c);
        if (s instanceof PDFStream) { parts.push(decodeStreamData(ctx, s).data); parts.push(toBytes('\n')); }
      }
      return concatBytes(parts);
    }
    if (contents instanceof PDFStream) return decodeStreamData(ctx, contents).data;
    return new Uint8Array(0);
  }

  // ------------------------------------------------------------------ glyph names / encodings
  let _glyphToUni = null;
  function glyphUnicode(name) {
    if (!name) return '';
    if (!_glyphToUni) {
      _glyphToUni = Object.create(null);
      try {
        // Names from pdf-lib's built-in encodings (WinAnsi, Symbol, ZapfDingbats).
        const enc = StandardFontEmbedder.for('Helvetica').encoding;
        for (const [cp, [, gname]] of Object.entries(enc.unicodeMappings)) _glyphToUni[gname] = String.fromCodePoint(+cp);
      } catch (e) { /* ignore */ }
      Object.assign(_glyphToUni, {
        fi: 'fi', fl: 'fl', ff: 'ff', ffi: 'ffi', ffl: 'ffl', dotlessi: 'ı', Lslash: 'Ł', lslash: 'ł', fraction: '⁄',
        minus: '−', nbspace: '\u00a0', space: ' ', quotesingle: "'", grave: '`', hyphen: '-', sfthyphen: '\u00ad',
        breve: '˘', dotaccent: '˙', ring: '˚', ogonek: '˛', caron: 'ˇ', hungarumlaut: '˝', Delta: 'Δ', Omega: 'Ω',
        mu: 'µ', pi: 'π', apple: '', notequal: '≠', infinity: '∞', lessequal: '≤', greaterequal: '≥',
        partialdiff: '∂', summation: '∑', product: '∏', integral: '∫', radical: '√', approxequal: '≈', lozenge: '◊',
      });
    }
    if (_glyphToUni[name] !== undefined) return _glyphToUni[name];
    let m = /^uni([0-9A-Fa-f]{4,})$/.exec(name);
    if (m) {
      let s = '';
      for (let i = 0; i + 4 <= m[1].length; i += 4) s += String.fromCharCode(parseInt(m[1].substr(i, 4), 16));
      return s;
    }
    m = /^u([0-9A-Fa-f]{4,6})$/.exec(name);
    if (m) return String.fromCodePoint(parseInt(m[1], 16));
    const base = name.split('.')[0].split('_');
    if (base.length > 1 || base[0] !== name) return base.map((b) => _glyphToUni[b] ?? '').join('');
    if (name.length === 1) return name;
    return '';
  }

  const MAC_HIGH = ('Adieresis Aring Ccedilla Eacute Ntilde Odieresis Udieresis aacute agrave acircumflex adieresis atilde aring ccedilla eacute egrave ' +
    'ecircumflex edieresis iacute igrave icircumflex idieresis ntilde oacute ograve ocircumflex odieresis otilde uacute ugrave ucircumflex udieresis ' +
    'dagger degree cent sterling section bullet paragraph germandbls registered copyright trademark acute dieresis notequal AE Oslash ' +
    'infinity plusminus lessequal greaterequal yen mu partialdiff summation product pi integral ordfeminine ordmasculine Omega ae oslash ' +
    'questiondown exclamdown logicalnot radical florin approxequal Delta guillemotleft guillemotright ellipsis space Agrave Atilde Otilde OE oe ' +
    'endash emdash quotedblleft quotedblright quoteleft quoteright divide lozenge ydieresis Ydieresis fraction currency guilsinglleft guilsinglright fi fl ' +
    'daggerdbl periodcentered quotesinglbase quotedblbase perthousand Acircumflex Ecircumflex Aacute Edieresis Egrave Iacute Icircumflex Idieresis Igrave Oacute Ocircumflex ' +
    'apple Ograve Uacute Ucircumflex Ugrave dotlessi circumflex tilde macron breve dotaccent ring cedilla hungarumlaut ogonek caron').split(' ');

  const _encCache = {};
  function baseEncoding(name, stdFontName) {
    const key = name + '|' + (stdFontName || '');
    if (_encCache[key]) return _encCache[key];
    const t = new Array(256).fill(undefined);
    try {
      if (name === 'WinAnsiEncoding' || name === 'MacRomanEncoding') {
        const enc = StandardFontEmbedder.for('Helvetica').encoding;
        for (const [, [code, gname]] of Object.entries(enc.unicodeMappings)) if (code < 256) t[code] = gname;
        if (name === 'MacRomanEncoding') {
          for (let i = 128; i < 256; i++) t[i] = MAC_HIGH[i - 128];
          t[39] = 'quotesingle'; t[96] = 'grave';
        }
      } else {
        // StandardEncoding (or a standard font's built-in encoding) from its AFM.
        const font = StandardFontEmbedder.for(stdFontName || 'Helvetica').font;
        for (const cm of font.CharMetrics) if (cm.C >= 0 && cm.C < 256) t[cm.C] = cm.N;
      }
    } catch (e) { /* leave empty */ }
    return (_encCache[key] = t);
  }

  function standardFontFor(baseFont) {
    if (!baseFont) return null;
    const n = baseFont.replace(/^[A-Z]{6}\+/, '');
    const l = n.toLowerCase();
    let fam = null;
    if (l.includes('courier')) fam = 'Courier';
    else if (l.includes('times')) fam = 'Times';
    else if (l.includes('helvetica') || l.includes('arial')) fam = 'Helvetica';
    else if (l.includes('symbol')) return 'Symbol';
    else if (l.includes('zapf') || l.includes('dingbat')) return 'ZapfDingbats';
    if (!fam) return null;
    const bold = /bold|black|heavy|semibold|demi/.test(l), it = /italic|oblique/.test(l);
    if (fam === 'Times') return bold && it ? 'Times-BoldItalic' : bold ? 'Times-Bold' : it ? 'Times-Italic' : 'Times-Roman';
    return fam + (bold && it ? '-BoldOblique' : bold ? '-Bold' : it ? '-Oblique' : '');
  }

  // ------------------------------------------------------------------ CMaps
  function parseCMap(text) {
    const cm = { codespace: [], uni: new Map(), cid: new Map(), cidRanges: [], wmode: 0 };
    const hexB = (h) => { const s = h.replace(/[<>\s]/g, ''); const out = []; for (let i = 0; i < s.length; i += 2) out.push(parseInt(s.substr(i, 2), 16)); return out; };
    const hexNum = (h) => hexB(h).reduce((a, b) => a * 256 + b, 0);
    const utf16 = (h) => { const b = hexB(h); let s = ''; for (let i = 0; i + 1 < b.length; i += 2) s += String.fromCharCode((b[i] << 8) | b[i + 1]); if (b.length % 2) s += String.fromCharCode(b[b.length - 1]); return s; };
    const wm = /\/WMode\s+(\d)/.exec(text); if (wm) cm.wmode = +wm[1];
    let m;
    const blocks = (kw) => { const re = new RegExp('begin' + kw + '([\\s\\S]*?)end' + kw, 'g'); const out = []; let x; while ((x = re.exec(text))) out.push(x[1]); return out; };
    for (const b of blocks('codespacerange')) {
      const re = /<([0-9A-Fa-f\s]*)>\s*<([0-9A-Fa-f\s]*)>/g;
      while ((m = re.exec(b))) { const lo = hexB(m[1]), hi = hexB(m[2]); if (lo.length) cm.codespace.push({ len: lo.length, lo, hi }); }
    }
    for (const b of blocks('bfchar')) {
      const re = /<([0-9A-Fa-f\s]*)>\s*(<[0-9A-Fa-f\s]*>|\/[^\s<\[]+)/g;
      while ((m = re.exec(b))) {
        const dst = m[2][0] === '/' ? glyphUnicode(m[2].slice(1)) : utf16(m[2]);
        cm.uni.set(hexB(m[1]).length + ':' + hexNum(m[1]), dst);
      }
    }
    for (const b of blocks('bfrange')) {
      const re = /<([0-9A-Fa-f\s]*)>\s*<([0-9A-Fa-f\s]*)>\s*(<[0-9A-Fa-f\s]*>|\[[^\]]*\])/g;
      while ((m = re.exec(b))) {
        const len = hexB(m[1]).length, lo = hexNum(m[1]), hi = hexNum(m[2]);
        if (hi - lo > 65535) continue;
        if (m[3][0] === '[') {
          const items = m[3].match(/<[0-9A-Fa-f\s]*>/g) || [];
          for (let c = lo; c <= hi && c - lo < items.length; c++) cm.uni.set(len + ':' + c, utf16(items[c - lo]));
        } else {
          const base = utf16(m[3]);
          for (let c = lo; c <= hi; c++) {
            const off = c - lo;
            cm.uni.set(len + ':' + c, base.slice(0, -1) + String.fromCharCode(base.charCodeAt(base.length - 1) + off));
          }
        }
      }
    }
    for (const b of blocks('cidchar')) {
      const re = /<([0-9A-Fa-f\s]*)>\s*(\d+)/g;
      while ((m = re.exec(b))) cm.cid.set(hexB(m[1]).length + ':' + hexNum(m[1]), +m[2]);
    }
    for (const b of blocks('cidrange')) {
      const re = /<([0-9A-Fa-f\s]*)>\s*<([0-9A-Fa-f\s]*)>\s*(\d+)/g;
      while ((m = re.exec(b))) cm.cidRanges.push({ len: hexB(m[1]).length, lo: hexNum(m[1]), hi: hexNum(m[2]), cid: +m[3] });
    }
    return cm;
  }

  function splitCodes(bytes, codespace, fallbackLen) {
    const codes = [];
    let i = 0;
    while (i < bytes.length) {
      let len = 0;
      if (codespace && codespace.length) {
        for (const r of codespace) {
          if (i + r.len > bytes.length) continue;
          let ok = true;
          for (let k = 0; k < r.len; k++) if (bytes[i + k] < r.lo[k] || bytes[i + k] > r.hi[k]) { ok = false; break; }
          if (ok && (!len || r.len < len)) len = r.len;
        }
      }
      if (!len) len = Math.min(fallbackLen, bytes.length - i);
      let code = 0;
      for (let k = 0; k < len; k++) code = code * 256 + bytes[i + k];
      codes.push({ code, len, bytes: bytes.subarray(i, i + len) });
      i += len;
    }
    return codes;
  }

  // ------------------------------------------------------------------ fonts
  function loadFont(ctx, fontDict, cache) {
    if (cache.has(fontDict)) return cache.get(fontDict);
    const f = { type: nm(dget(ctx, fontDict, 'Subtype')) || 'Type1', unsupported: false, approx: false };
    cache.set(fontDict, f);
    const baseFont = nm(dget(ctx, fontDict, 'BaseFont'));
    let toUni = null;
    const tu = dget(ctx, fontDict, 'ToUnicode');
    if (tu instanceof PDFStream) {
      try { toUni = parseCMap(latin1(decodeStreamData(ctx, tu).data)); } catch (e) { toUni = null; }
    }
    let desc;
    if (f.type === 'Type0') {
      const descs = dget(ctx, fontDict, 'DescendantFonts');
      const cid = descs instanceof PDFArray ? lookup(ctx, descs.get(0)) : undefined;
      desc = dget(ctx, cid, 'FontDescriptor');
      f.dw = num(dget(ctx, cid, 'DW'), 1000);
      f.w = new Map();
      const W = dget(ctx, cid, 'W');
      if (W instanceof PDFArray) {
        const a = W.asArray().map((x) => lookup(ctx, x));
        for (let i = 0; i < a.length;) {
          const c0 = num(a[i]);
          if (a[i + 1] instanceof PDFArray) {
            a[i + 1].asArray().forEach((w, k) => f.w.set(c0 + k, num(lookup(ctx, w))));
            i += 2;
          } else {
            const c1 = num(a[i + 1]), w = num(a[i + 2]);
            for (let c = c0; c <= c1 && c - c0 < 65536; c++) f.w.set(c, w);
            i += 3;
          }
        }
      }
      const enc = dget(ctx, fontDict, 'Encoding');
      const encName = nm(enc);
      if (encName === 'Identity-H') { f.codespace = [{ len: 2, lo: [0, 0], hi: [255, 255] }]; f.identity = true; }
      else if (encName === 'Identity-V') { f.unsupported = 'it has vertical text'; }
      else if (enc instanceof PDFStream) {
        try {
          const cm = parseCMap(latin1(decodeStreamData(ctx, enc).data));
          if (cm.wmode === 1) f.unsupported = 'it has vertical text';
          f.codespace = cm.codespace.length ? cm.codespace : [{ len: 2, lo: [0, 0], hi: [255, 255] }];
          f.cmap = cm;
        } catch (e) { f.unsupported = 'it uses a font that can\'t be edited in the browser'; }
      } else {
        f.unsupported = 'it uses a font that can\'t be edited in the browser';
      }
      f.cidOf = (code, len) => {
        if (f.identity || !f.cmap) return code;
        const c = f.cmap.cid.get(len + ':' + code);
        if (c !== undefined) return c;
        for (const r of f.cmap.cidRanges) if (r.len === len && code >= r.lo && code <= r.hi) return r.cid + code - r.lo;
        return 0;
      };
      f.width = (code, len) => { const cid = f.cidOf(code, len); const w = f.w.get(cid); return (w === undefined ? f.dw : w) / 1000; };
      f.unicode = (code, len) => (toUni && toUni.uni.get(len + ':' + code)) ?? '';
      f.split = (bytes) => splitCodes(bytes, f.codespace, 2);
    } else {
      desc = dget(ctx, fontDict, 'FontDescriptor');
      const first = num(dget(ctx, fontDict, 'FirstChar'), 0);
      const widths = arrNums(ctx, dget(ctx, fontDict, 'Widths'));
      const missing = num(dget(ctx, desc, 'MissingWidth'), 0);
      const std = standardFontFor(baseFont);
      let stdFont = null;
      if (std) { try { stdFont = StandardFontEmbedder.for(std).font; } catch (e) { stdFont = null; } }
      // Encoding -> glyph names
      const enc = dget(ctx, fontDict, 'Encoding');
      let baseName = nm(enc);
      let diffs = null;
      if (enc instanceof PDFDict) {
        baseName = nm(dget(ctx, enc, 'BaseEncoding'));
        const d = dget(ctx, enc, 'Differences');
        if (d instanceof PDFArray) {
          diffs = new Map();
          let c = 0;
          for (const x of d.asArray().map((y) => lookup(ctx, y))) {
            if (x instanceof PDFNumber) c = x.asNumber();
            else if (x instanceof PDFName) diffs.set(c++, x.decodeText());
          }
        }
      }
      let table;
      if (baseName === 'WinAnsiEncoding' || baseName === 'MacRomanEncoding') table = baseEncoding(baseName);
      else if (std === 'Symbol' || std === 'ZapfDingbats') table = baseEncoding('builtin', std);
      else if (f.type === 'TrueType' && !baseName) table = baseEncoding('WinAnsiEncoding');
      else table = baseEncoding('StandardEncoding');
      f.glyphName = (code) => (diffs && diffs.has(code) ? diffs.get(code) : table[code]);
      if (f.type === 'Type3') {
        const fm = arrNums(ctx, dget(ctx, fontDict, 'FontMatrix')) || [0.001, 0, 0, 0.001, 0, 0];
        f.scale = fm[0] || 0.001;
        f.yscale = fm[3] || 0.001;
        const bb = arrNums(ctx, dget(ctx, fontDict, 'FontBBox'));
        if (bb && bb[3] !== bb[1]) { f.ascent = bb[3] * f.yscale; f.descent = bb[1] * f.yscale; }
      }
      const sc = f.type === 'Type3' ? f.scale : 0.001;
      f.width = (code) => {
        if (widths && code >= first && code - first < widths.length) return widths[code - first] * sc;
        if (widths) return missing * sc;
        if (stdFont) {
          const g = f.glyphName(code);
          const w = g ? stdFont.getWidthOfGlyph(g) : undefined;
          if (w !== undefined) return w / 1000;
          return missing ? missing / 1000 : 0;
        }
        if (missing) return missing * sc;
        f.approx = true;
        return 0.5;
      };
      f.unicode = (code, len) => {
        const t = toUni ? toUni.uni.get('1:' + code) : undefined;
        if (t !== undefined) return t;
        const g = f.glyphName(code);
        const u = glyphUnicode(g);
        if (u) return u;
        return code >= 32 && code < 127 && !diffs ? String.fromCharCode(code) : '';
      };
      f.split = (bytes) => splitCodes(bytes, null, 1);
      if (stdFont && f.ascent === undefined) { f.ascent = stdFont.Ascender / 1000 || 0.75; f.descent = stdFont.Descender / 1000 || -0.25; }
    }
    if (f.ascent === undefined) {
      let asc = num(dget(ctx, desc, 'Ascent'), 0), dsc = num(dget(ctx, desc, 'Descent'), 0);
      const bb = arrNums(ctx, dget(ctx, desc, 'FontBBox'));
      if (asc <= 0 && bb) asc = bb[3];
      if (dsc >= 0 && bb) dsc = bb[1];
      if (!(asc > 0)) asc = 800;
      if (!(dsc < 0)) dsc = -200;
      f.ascent = Math.min(Math.max(asc / 1000, 0.5), 1.3);
      f.descent = Math.max(Math.min(dsc / 1000, -0.05), -0.6);
    }
    return f;
  }

  // ------------------------------------------------------------------ resources
  function inheritedAttr(ctx, pageNode, key) {
    let node = pageNode;
    for (let i = 0; node && i < 64; i++) {
      const v = node.get(N(key));
      if (v !== undefined) return lookup(ctx, v);
      node = lookup(ctx, node.get(N('Parent')));
    }
    return undefined;
  }
  function resEntry(ctx, res, cat, name) {
    const d = dget(ctx, res, cat);
    if (!(d instanceof PDFDict)) return { obj: undefined, ref: undefined };
    const raw = d.get(N(name));
    return { obj: lookup(ctx, raw), ref: raw instanceof PDFRef ? raw : undefined };
  }

  // ------------------------------------------------------------------ the interpreter
  //
  // Walks a content stream, tracking graphics and text state. Calls
  //   hooks.glyph(g)        for each glyph shown,
  //   hooks.image(info)     for each image XObject,
  //   hooks.inline(info)    for each inline image,
  //   hooks.path(info)      for each painted path,
  //   hooks.form(info)      before recursing into a form XObject (return false to skip),
  //   hooks.unsupported(why)
  // Each callback receives the op index so the caller can plan edits.
  function interpret(ctx, bytes, resources, ctm0, hooks, fontCache, depth = 0) {
    const ops = parseContent(bytes);
    let gs = { ctm: ctm0, Tc: 0, Tw: 0, Th: 1, TL: 0, font: null, fontDict: null, Tfs: 0, Trise: 0, Tr: 0, fontName: null };
    const stack = [];
    let Tm = IDENT, Tlm = IDENT;
    let path = null; // { first: opIndex, bbox, segs }
    let clipPending = false;
    const mc = []; // marked content stack: { opIndex }
    const extend = (x, y) => {
      const [ux, uy] = apply(gs.ctm, x, y);
      if (!path.bbox) path.bbox = { x0: ux, y0: uy, x1: ux, y1: uy };
      else { path.bbox.x0 = Math.min(path.bbox.x0, ux); path.bbox.y0 = Math.min(path.bbox.y0, uy); path.bbox.x1 = Math.max(path.bbox.x1, ux); path.bbox.y1 = Math.max(path.bbox.y1, uy); }
    };
    const startPath = (i) => { if (!path) path = { first: i, bbox: null, segs: 0 }; };

    const showString = (opIndex, strBytes, arrIndex) => {
      const f = gs.font;
      if (!f) return;
      if (f.unsupported) { hooks.unsupported && hooks.unsupported(f.unsupported, opIndex); }
      const codes = f.split(strBytes);
      const trmBase = [gs.Tfs * gs.Th, 0, 0, gs.Tfs, 0, gs.Trise];
      for (let k = 0; k < codes.length; k++) {
        const c = codes[k];
        const adv = f.unsupported ? 0.5 : f.width(c.code, c.len);
        const trm = mul(mul(trmBase, Tm), gs.ctm);
        const w = adv > 0.001 ? adv : 0.001;
        const quad = [apply(trm, 0, f.descent), apply(trm, w, f.descent), apply(trm, w, f.ascent), apply(trm, 0, f.ascent)];
        const isSpace = c.len === 1 && c.code === 32;
        const tx = (adv * gs.Tfs + gs.Tc + (isSpace ? gs.Tw : 0)) * gs.Th;
        if (hooks.glyph) {
          hooks.glyph({
            opIndex, arrIndex, codeIndex: k, codes, code: c, adv, quad,
            unicode: f.unsupported ? '' : f.unicode(c.code, c.len), fontSize: Math.abs(gs.Tfs) * Math.hypot(trm[2], trm[3]) / (Math.abs(gs.Tfs) || 1) || 1,
            Tfs: gs.Tfs, Tc: gs.Tc, Tw: isSpace ? gs.Tw : 0, Th: gs.Th, mcStack: mc.slice(), invisible: gs.Tr === 3 || gs.Tr === 7,
          });
        }
        Tm = mul([1, 0, 0, 1, tx, 0], Tm);
      }
    };

    for (let i = 0; i < ops.length; i++) {
      const o = ops[i];
      const a = o.args;
      const n = (k) => (typeof a[k] === 'number' ? a[k] : 0);
      switch (o.op) {
        case 'q': stack.push({ ...gs }); break;
        case 'Q': if (stack.length) gs = stack.pop(); break;
        case 'cm': gs.ctm = mul([n(0), n(1), n(2), n(3), n(4), n(5)], gs.ctm); break;
        case 'BT': Tm = IDENT; Tlm = IDENT; break;
        case 'ET': break;
        case 'Tc': gs.Tc = n(0); break;
        case 'Tw': gs.Tw = n(0); break;
        case 'Tz': gs.Th = n(0) / 100; break;
        case 'TL': gs.TL = n(0); break;
        case 'Ts': gs.Trise = n(0); break;
        case 'Tr': gs.Tr = n(0); break;
        case 'Tf': {
          gs.Tfs = n(1);
          gs.fontName = a[0] && a[0].name;
          const { obj } = resEntry(ctx, resources, 'Font', gs.fontName);
          gs.font = obj instanceof PDFDict ? loadFont(ctx, obj, fontCache) : null;
          break;
        }
        case 'Td': Tlm = mul([1, 0, 0, 1, n(0), n(1)], Tlm); Tm = Tlm; break;
        case 'TD': gs.TL = -n(1); Tlm = mul([1, 0, 0, 1, n(0), n(1)], Tlm); Tm = Tlm; break;
        case 'Tm': Tlm = [n(0), n(1), n(2), n(3), n(4), n(5)]; Tm = Tlm; break;
        case 'T*': Tlm = mul([1, 0, 0, 1, 0, -gs.TL], Tlm); Tm = Tlm; break;
        case 'Tj': if (a[0] && a[0].str) showString(i, a[0].str, -1); break;
        case "'":
          Tlm = mul([1, 0, 0, 1, 0, -gs.TL], Tlm); Tm = Tlm;
          if (a[0] && a[0].str) showString(i, a[0].str, -1);
          break;
        case '"':
          gs.Tw = n(0); gs.Tc = n(1);
          Tlm = mul([1, 0, 0, 1, 0, -gs.TL], Tlm); Tm = Tlm;
          if (a[2] && a[2].str) showString(i, a[2].str, -1);
          break;
        case 'TJ': {
          const arr = (a[0] && a[0].arr) || [];
          arr.forEach((el, k) => {
            if (typeof el === 'number') Tm = mul([1, 0, 0, 1, (-el / 1000) * gs.Tfs * gs.Th, 0], Tm);
            else if (el && el.str) showString(i, el.str, k);
          });
          break;
        }
        case 'BMC': mc.push({ opIndex: i }); break;
        case 'BDC': mc.push({ opIndex: i }); break;
        case 'EMC': mc.pop(); break;
        case 'm': case 'l': startPath(i); path.segs++; extend(n(0), n(1)); break;
        case 'c': startPath(i); path.segs++; extend(n(0), n(1)); extend(n(2), n(3)); extend(n(4), n(5)); break;
        case 'v': case 'y': startPath(i); path.segs++; extend(n(0), n(1)); extend(n(2), n(3)); break;
        case 're': startPath(i); path.segs += 4; extend(n(0), n(1)); extend(n(0) + n(2), n(1) + n(3)); extend(n(0), n(1) + n(3)); extend(n(0) + n(2), n(1)); break;
        case 'h': break;
        case 'W': case 'W*': clipPending = true; break;
        case 'S': case 's': case 'f': case 'F': case 'f*': case 'B': case 'B*': case 'b': case 'b*': case 'n':
          if (path && hooks.path) hooks.path({ first: path.first, last: i, bbox: path.bbox, segs: path.segs, clip: clipPending, op: o.op });
          path = null; clipPending = false;
          break;
        case 'Do': {
          const name = a[0] && a[0].name;
          const { obj, ref } = resEntry(ctx, resources, 'XObject', name);
          if (!(obj instanceof PDFStream)) break;
          const st = nm(obj.dict.get(N('Subtype')));
          if (st === 'Image') {
            hooks.image && hooks.image({ opIndex: i, name, obj, ref, ctm: gs.ctm });
          } else if (st === 'Form' && depth < 12) {
            const fm = arrNums(ctx, obj.dict.get(N('Matrix'))) || IDENT;
            const fctm = mul(fm, gs.ctm);
            const fres = dget(ctx, obj.dict, 'Resources');
            if (hooks.form) hooks.form({ opIndex: i, name, obj, ref, ctm: fctm, resources: fres instanceof PDFDict ? fres : resources, depth });
          }
          break;
        }
        case 'BI': hooks.inline && hooks.inline({ opIndex: i, ctm: gs.ctm }); break;
        default: break;
      }
    }
    return ops;
  }

  // ------------------------------------------------------------------ text extraction (for search)
  function walkGlyphs(ctx, bytes, resources, ctm, out, fontCache, depth, seen) {
    interpret(ctx, bytes, resources, ctm, {
      glyph: (g) => out.push({ u: g.unicode, quad: g.quad, size: g.fontSize }),
      form: (fi) => {
        if (seen.has(fi.obj) || depth > 10) return;
        seen.add(fi.obj);
        walkGlyphs(ctx, decodeStreamData(ctx, fi.obj).data, fi.resources, fi.ctm, out, fontCache, depth + 1, seen);
        seen.delete(fi.obj);
      },
    }, fontCache, depth);
  }

  function extractGlyphs(pdfDoc, pageIndex) {
    const ctx = pdfDoc.context;
    const page = pdfDoc.getPage(pageIndex);
    const node = page.node;
    const res = inheritedAttr(ctx, node, 'Resources');
    const out = [];
    walkGlyphs(ctx, contentBytes(ctx, node.get(N('Contents'))), res instanceof PDFDict ? res : ctx.obj({}), IDENT, out, new Map(), 0, new Set());
    return out;
  }

  // Build a searchable string from glyphs, inserting spaces at gaps / line breaks.
  function glyphText(glyphs) {
    let text = '';
    const map = []; // char index -> glyph index (or -1 for inserted space)
    let prev = null;
    glyphs.forEach((g, gi) => {
      if (prev) {
        const pq = prev.quad, q = g.quad;
        const dirx = pq[1][0] - pq[0][0], diry = pq[1][1] - pq[0][1];
        const len = Math.hypot(dirx, diry) || 1;
        const ux = dirx / len, uy = diry / len;
        const along = (q[0][0] - pq[1][0]) * ux + (q[0][1] - pq[1][1]) * uy;
        const across = Math.abs((q[0][0] - pq[0][0]) * -uy + (q[0][1] - pq[0][1]) * ux);
        const size = prev.size || 10;
        const sep = across > size * 0.5 ? ' ' : along > size * 0.2 || along < -size * 1.5 ? ' ' : '';
        if (sep && !/\s$/.test(text) && !/^\s/.test(g.u)) { text += sep; map.push(-1); }
      }
      const u = g.u || '\uFFFD';
      for (const ch of u) { text += ch; map.push(gi); }
      prev = g;
    });
    return { text, map };
  }

  // Find regex matches; returns array of { text, rects: [{x0,y0,x1,y1}] } in PDF user space.
  function findMatches(glyphs, regex) {
    const { text, map } = glyphText(glyphs);
    const results = [];
    const re = new RegExp(regex.source, regex.flags.includes('g') ? regex.flags : regex.flags + 'g');
    let m;
    while ((m = re.exec(text))) {
      if (!m[0].length) { re.lastIndex++; continue; }
      const gis = [];
      for (let i = m.index; i < m.index + m[0].length; i++) if (map[i] >= 0 && gis[gis.length - 1] !== map[i]) gis.push(map[i]);
      // Group into runs along one line; rotated runs get an oriented quad.
      const runs = [];
      let cur = null;
      for (const gi of gis) {
        const g = glyphs[gi];
        const q = g.quad;
        const ux0 = q[1][0] - q[0][0], uy0 = q[1][1] - q[0][1];
        const len = Math.hypot(ux0, uy0);
        const size = g.size || 10;
        if (cur && len > 1e-6) {
          const dot = (ux0 * cur.ux + uy0 * cur.uy) / len;
          const off = (q[0][0] - cur.ox) * -cur.uy + (q[0][1] - cur.oy) * cur.ux;
          const along = (q[0][0] - cur.ox) * cur.ux + (q[0][1] - cur.oy) * cur.uy;
          if (dot > 0.98 && Math.abs(off) < size * 0.5 && along > cur.maxU - size * 1.5) { cur.glyphs.push(g); cur.maxU = Math.max(cur.maxU, along + len); continue; }
        }
        const ux = len > 1e-6 ? ux0 / len : 1, uy = len > 1e-6 ? uy0 / len : 0;
        cur = { ux, uy, ox: q[0][0], oy: q[0][1], glyphs: [g], maxU: len };
        runs.push(cur);
      }
      const pad = 0.6;
      const rects = runs.map((run) => {
        const pts = run.glyphs.flatMap((g) => g.quad);
        const axis = Math.abs(run.uy) < 0.02 || Math.abs(run.ux) < 0.02;
        if (axis) {
          const bb = quadBBox(pts);
          return { x0: bb.x0 - pad, y0: bb.y0 - pad, x1: bb.x1 + pad, y1: bb.y1 + pad };
        }
        // oriented box in the run's own axes
        const U = (p) => (p[0] - run.ox) * run.ux + (p[1] - run.oy) * run.uy;
        const V = (p) => (p[0] - run.ox) * -run.uy + (p[1] - run.oy) * run.ux;
        const u0 = Math.min(...pts.map(U)) - pad, u1 = Math.max(...pts.map(U)) + pad;
        const v0 = Math.min(...pts.map(V)) - pad, v1 = Math.max(...pts.map(V)) + pad;
        const P = (u, v) => [run.ox + u * run.ux - v * run.uy, run.oy + u * run.uy + v * run.ux];
        const quad = [P(u0, v0), P(u1, v0), P(u1, v1), P(u0, v1)];
        return { ...quadBBox(quad), quad };
      });
      results.push({ text: m[0], rects });
    }
    return results;
  }

  // ------------------------------------------------------------------ image pixel painting
  function colorComponents(ctx, cs) {
    cs = lookup(ctx, cs);
    const n = nm(cs);
    if (n) {
      if (n === 'DeviceGray' || n === 'CalGray' || n === 'G') return 1;
      if (n === 'DeviceRGB' || n === 'CalRGB' || n === 'RGB' || n === 'Lab') return 3;
      if (n === 'DeviceCMYK' || n === 'CMYK') return 4;
      if (n === 'Indexed' || n === 'I') return 1;
      return 0;
    }
    if (cs instanceof PDFArray) {
      const fam = nm(lookup(ctx, cs.get(0)));
      if (fam === 'ICCBased') { const s = lookup(ctx, cs.get(1)); return num(lookup(ctx, s && s.dict && s.dict.get(N('N'))), 3); }
      if (fam === 'Indexed' || fam === 'I' || fam === 'Separation') return 1;
      if (fam === 'CalRGB' || fam === 'Lab') return 3;
      if (fam === 'CalGray') return 1;
      if (fam === 'DeviceN') { const names = lookup(ctx, cs.get(1)); return names instanceof PDFArray ? names.size() : 0; }
      if (fam === 'Pattern') return 0;
    }
    return 0;
  }

  // Which pixels of an image (W x H) drawn with `ctm` fall under `rects`?
  // Returns {x0,x1,y0,y1, test(px,py)} in image pixel space, or null.
  function pixelRegion(ctm, W, H, rects) {
    const inv = invert(ctm);
    if (!inv) return null;
    const pixU = Math.hypot(ctm[0], ctm[1]) / W, pixV = Math.hypot(ctm[2], ctm[3]) / H;
    const pad = Math.max(pixU, pixV) * 1.5;
    const grown = rects.map((r) => growRegion(r, pad));
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const r of grown) {
      for (const [x, y] of [[r.x0, r.y0], [r.x1, r.y0], [r.x0, r.y1], [r.x1, r.y1]]) {
        const [u, v] = apply(inv, x, y);
        const px = u * W, py = (1 - v) * H;
        x0 = Math.min(x0, px); x1 = Math.max(x1, px); y0 = Math.min(y0, py); y1 = Math.max(y1, py);
      }
    }
    x0 = Math.max(0, Math.floor(x0)); y0 = Math.max(0, Math.floor(y0));
    x1 = Math.min(W - 1, Math.ceil(x1)); y1 = Math.min(H - 1, Math.ceil(y1));
    if (x0 > x1 || y0 > y1) return null;
    const test = (px, py) => {
      const [x, y] = apply(ctm, (px + 0.5) / W, 1 - (py + 0.5) / H);
      return inAny(grown, x, y);
    };
    return { x0, x1, y0, y1, test };
  }

  function paintSamples(data, W, H, ncomp, bpc, region, value) {
    const rowBytes = Math.ceil((W * ncomp * bpc) / 8);
    let count = 0;
    for (let py = region.y0; py <= region.y1; py++) {
      for (let px = region.x0; px <= region.x1; px++) {
        if (!region.test(px, py)) continue;
        count++;
        for (let c = 0; c < ncomp; c++) {
          const bit = (px * ncomp + c) * bpc;
          if (bpc === 8) { data[py * rowBytes + px * ncomp + c] = value; continue; }
          if (bpc === 16) { const k = py * rowBytes + (px * ncomp + c) * 2; data[k] = value; data[k + 1] = value; continue; }
          const byte = py * rowBytes + (bit >> 3);
          if (byte >= data.length) continue;
          const shift = 8 - (bit & 7) - bpc;
          const mask = ((1 << bpc) - 1) << shift;
          const v = value ? (1 << bpc) - 1 : 0;
          data[byte] = (data[byte] & ~mask) | ((v << shift) & mask);
        }
      }
    }
    return count;
  }

  // Returns { newStream, painted } or { unsupported: reason } or { untouched: true }
  async function redactImage(ctx, imgStream, ctm, rects, codec) {
    const d = imgStream.dict;
    const W = num(lookup(ctx, d.get(N('Width')))), H = num(lookup(ctx, d.get(N('Height'))));
    if (!W || !H) return { untouched: true };
    const quad = [apply(ctm, 0, 0), apply(ctm, 1, 0), apply(ctm, 1, 1), apply(ctm, 0, 1)];
    if (!rects.some((r) => bboxOverlap(quadBBox(quad), r))) return { untouched: true };
    const region = pixelRegion(ctm, W, H, rects);
    if (!region) return { untouched: true };
    // Any pixel actually inside?
    let any = false;
    for (let py = region.y0; py <= region.y1 && !any; py++) for (let px = region.x0; px <= region.x1; px++) if (region.test(px, py)) { any = true; break; }
    if (!any) return { untouched: true };

    const isMask = lookup(ctx, d.get(N('ImageMask'))) === PDFBool.True;
    let bpc = isMask ? 1 : num(lookup(ctx, d.get(N('BitsPerComponent'))), 8);
    const ncomp = isMask ? 1 : colorComponents(ctx, d.get(N('ColorSpace')));
    let dec;
    try { dec = decodeStreamData(ctx, imgStream, ['DCTDecode', 'DCT', 'JPXDecode', 'JBIG2Decode', 'CCITTFaxDecode', 'CCF']); }
    catch (e) { return { unsupported: 'it has an image that could not be read' }; }
    const entries = {};
    for (const [k, v] of d.entries()) {
      const key = k.decodeText();
      if (!['Filter', 'DecodeParms', 'DP', 'Length', 'F', 'FFilter', 'FDecodeParms'].includes(key)) entries[key] = v;
    }
    if (dec.remaining.length) {
      const f = dec.remaining[0];
      if (dec.remaining.length > 1 || (f !== 'DCTDecode' && f !== 'DCT')) {
        const kind = /JPX/.test(f) ? 'a JPEG 2000 image' : /JBIG2|CCITT|CCF/.test(f) ? 'a black-and-white scan image' : 'an image';
        return { unsupported: `it has ${kind} that can't be edited in the browser` };
      }
      if (!codec || !codec.decodeJpeg) return { unsupported: 'it has a JPEG image that could not be read' };
      let img;
      try { img = await codec.decodeJpeg(dec.data); } catch (e) { return { unsupported: 'it has a JPEG image that could not be read' }; }
      if (!img || img.width !== W || img.height !== H) return { unsupported: 'it has a JPEG image that could not be read' };
      const painted = paintSamples(img.data, W, H, 4, 8, region, 0);
      for (let i = 3; i < img.data.length; i += 4) img.data[i] = 255;
      const jpeg = await codec.encodeJpeg(img);
      entries.ColorSpace = N('DeviceRGB');
      entries.BitsPerComponent = PDFNumber.of(8);
      delete entries.Decode;
      const newStream = ctx.stream(jpeg, { ...entries, Filter: N('DCTDecode') });
      const sm = await redactSMask(ctx, d, ctm, rects);
      if (sm.unsupported) return sm;
      if (sm.ref) newStream.dict.set(N('SMask'), sm.ref);
      return { newStream, painted };
    }
    if (!ncomp || ![1, 2, 4, 8, 16].includes(bpc)) return { unsupported: 'it has an image in an unusual colour format' };
    const data = new Uint8Array(dec.data);
    const need = Math.ceil((W * ncomp * bpc) / 8) * H;
    if (data.length < need) return { unsupported: 'it has a damaged image' };
    const painted = paintSamples(data, W, H, ncomp, bpc, region, 0);
    const newStream = ctx.flateStream(data, entries);
    const sm = await redactSMask(ctx, d, ctm, rects);
    if (sm.unsupported) return sm;
    if (sm.ref) newStream.dict.set(N('SMask'), sm.ref);
    return { newStream, painted };
  }

  async function redactSMask(ctx, imgDict, ctm, rects) {
    const raw = imgDict.get(N('SMask'));
    const sm = lookup(ctx, raw);
    if (!(sm instanceof PDFStream)) return {};
    const W = num(lookup(ctx, sm.dict.get(N('Width')))), H = num(lookup(ctx, sm.dict.get(N('Height'))));
    const bpc = num(lookup(ctx, sm.dict.get(N('BitsPerComponent'))), 8);
    const region = pixelRegion(ctm, W, H, rects);
    if (!region) return {};
    let dec;
    try { dec = decodeStreamData(ctx, sm, ['DCTDecode', 'DCT', 'JPXDecode', 'JBIG2Decode', 'CCITTFaxDecode']); } catch (e) { return { unsupported: 'it has an image mask that could not be read' }; }
    if (dec.remaining.length) return { unsupported: 'it has an image mask that can\'t be edited in the browser' };
    const data = new Uint8Array(dec.data);
    paintSamples(data, W, H, 1, bpc, region, 255);
    const entries = {};
    for (const [k, v] of sm.dict.entries()) { const key = k.decodeText(); if (!['Filter', 'DecodeParms', 'Length'].includes(key)) entries[key] = v; }
    return { ref: ctx.register(ctx.flateStream(data, entries)) };
  }

  // ------------------------------------------------------------------ redacting one content stream
  //
  // Returns { bytes (new content), changed, resMods: Map(name -> ref) for XObjects,
  //           stats, unsupported: [reasons], removedText: [string] }
  async function redactStream(env, bytes, resources, ctm, rects, depth) {
    const { ctx, fontCache, codec } = env;
    const glyphEdits = new Map(); // opIndex -> Set of "arrIndex:codeIndex" removed
    const opGlyphs = new Map(); // opIndex -> list of glyph records
    const pendingImages = [];
    const pendingForms = [];
    const removeRanges = []; // [firstOpIndex, lastOpIndex]
    const unsupported = [];
    const touchedMC = new Set();
    const stats = { glyphs: 0, images: 0, inline: 0, paths: 0 };
    let removedRun = '';
    const removedText = [];

    const ops = interpret(ctx, bytes, resources, ctm, {
      glyph: (g) => {
        if (!opGlyphs.has(g.opIndex)) opGlyphs.set(g.opIndex, []);
        opGlyphs.get(g.opIndex).push(g);
        const covered = quadCovered(g.quad, rects);
        if (covered) {
          if (g.Tfs === 0 && (g.Tc || g.Tw)) { unsupported.push('it has hidden zero-size text'); return; }
          g.remove = true;
          stats.glyphs++;
          removedRun += g.unicode;
          g.mcStack.forEach((m) => touchedMC.add(m.opIndex));
        } else if (removedRun) { removedText.push(removedRun); removedRun = ''; }
      },
      unsupported: (why, opIndex) => {
        // Only matters if this text may be near a box: be conservative and flag it.
        unsupported.push(why);
      },
      image: (info) => pendingImages.push(info),
      inline: (info) => {
        const q = [apply(info.ctm, 0, 0), apply(info.ctm, 1, 0), apply(info.ctm, 1, 1), apply(info.ctm, 0, 1)];
        if (rects.some((r) => bboxOverlap(quadBBox(q), r))) { removeRanges.push([info.opIndex, info.opIndex]); stats.inline++; }
      },
      path: (p) => {
        if (p.clip || !p.bbox) return;
        if (rects.some((r) => bboxInside(p.bbox, growRegion(r, 0.5)))) {
          removeRanges.push([p.first, p.last]); stats.paths++;
        } else if (p.segs >= 12 && rects.some((r) => bboxOverlap(p.bbox, r))) {
          stats.partialPaths = (stats.partialPaths || 0) + 1;
        }
      },
      form: (fi) => pendingForms.push(fi),
    }, fontCache, depth);
    if (removedRun) removedText.push(removedRun);

    const edits = []; // { s, e, text }
    const resMods = new Map();

    // Text edits
    for (const [opIndex, glyphs] of opGlyphs) {
      if (!glyphs.some((g) => g.remove)) continue;
      const o = ops[opIndex];
      // Rebuild as a TJ array.
      const out = [];
      let curStr = [];
      const flushStr = () => { if (curStr.length) { out.push({ str: concatBytes(curStr), hex: true }); curStr = []; } };
      const pushNum = (n) => {
        flushStr();
        if (typeof out[out.length - 1] === 'number') out[out.length - 1] += n; else out.push(n);
      };
      const removedAt = new Map(glyphs.map((g) => [g.arrIndex + ':' + g.codeIndex, g]));
      const emitString = (bytesArr, arrIndex) => {
        const g0 = glyphs.find((g) => g.arrIndex === arrIndex);
        if (!g0) { curStr.push(bytesArr); return; }
        const codes = g0.codes;
        codes.forEach((c, k) => {
          const g = removedAt.get(arrIndex + ':' + k);
          if (g && g.remove) {
            const tfs = g.Tfs;
            const n = tfs ? -1000 * (g.adv * tfs + g.Tc + g.Tw) / tfs : 0;
            pushNum(n);
          } else curStr.push(c.bytes);
        });
      };
      let prefix = '';
      if (o.op === 'TJ') {
        (o.args[0].arr || []).forEach((el, k) => {
          if (typeof el === 'number') pushNum(el);
          else if (el && el.str) emitString(el.str, k);
        });
      } else if (o.op === 'Tj') emitString(o.args[0].str, -1);
      else if (o.op === "'") { prefix = 'T* '; emitString(o.args[0].str, -1); }
      else if (o.op === '"') { prefix = `${fmt(o.args[0])} Tw ${fmt(o.args[1])} Tc T* `; emitString(o.args[2].str, -1); }
      flushStr();
      const arrOut = out.map((v) => (typeof v === 'number' ? fmt(v) : hexOf(v.str))).join(' ');
      edits.push({ s: o.s, e: o.e, text: `${prefix}[${arrOut}] TJ` });
    }

    // Drop ActualText / Alt / E from marked content that wrapped removed text.
    for (const opIndex of touchedMC) {
      const o = ops[opIndex];
      if (o.op !== 'BDC') continue;
      const props = o.args[1];
      if (props && props.dict) {
        const keys = Object.keys(props.dict);
        if (keys.some((k) => ['ActualText', 'Alt', 'E'].includes(k))) {
          const dict = {};
          for (const k of keys) if (!['ActualText', 'Alt', 'E'].includes(k)) dict[k] = props.dict[k];
          edits.push({ s: o.s, e: o.e, text: `${valOut(o.args[0])} ${valOut({ dict })} BDC` });
        }
      }
    }

    // Removed paths and inline images
    for (const [a, b] of removeRanges) edits.push({ s: ops[a].s, e: ops[b].e, text: ' ' });

    // Images
    let uid = env.uid;
    for (const im of pendingImages) {
      const r = await redactImage(ctx, im.obj, im.ctm, rects, codec);
      if (r.unsupported) { unsupported.push(r.unsupported); continue; }
      if (r.untouched) continue;
      stats.images++;
      const ref = ctx.register(r.newStream);
      const newName = `QRedImg${++env.uid}`;
      resMods.set(newName, ref);
      const o = ops[im.opIndex];
      edits.push({ s: o.s, e: o.e, text: `${nameOut(newName)} Do` });
    }

    // Forms
    for (const fi of pendingForms) {
      const fbb = formBBoxUser(ctx, fi);
      if (fbb && !rects.some((r) => bboxOverlap(fbb, r))) continue;
      if (env.formStack.has(fi.obj)) continue;
      env.formStack.add(fi.obj);
      const fbytes = decodeStreamData(ctx, fi.obj).data;
      const sub = await redactStream(env, fbytes, fi.resources, fi.ctm, rects, depth + 1);
      env.formStack.delete(fi.obj);
      unsupported.push(...sub.unsupported);
      removedText.push(...sub.removedText);
      for (const k of Object.keys(sub.stats)) stats[k] = (stats[k] || 0) + sub.stats[k];
      if (!sub.changed) continue;
      // New form object for this invocation.
      const entries = {};
      for (const [k, v] of fi.obj.dict.entries()) {
        const key = k.decodeText();
        if (!['Filter', 'DecodeParms', 'Length'].includes(key)) entries[key] = v;
      }
      if (sub.resMods.size || sub.changed) entries.Resources = cloneResources(ctx, fi.resources, sub.resMods, usedXObjects(sub.bytes));
      const newForm = ctx.flateStream(sub.bytes, entries);
      const ref = ctx.register(newForm);
      const newName = `QRedFm${++env.uid}`;
      resMods.set(newName, ref);
      const o = ops[fi.opIndex];
      edits.push({ s: o.s, e: o.e, text: `${nameOut(newName)} Do` });
    }

    if (!edits.length) return { bytes, changed: false, resMods, stats, unsupported, removedText };
    edits.sort((x, y) => x.s - y.s);
    const parts = [];
    let pos = 0;
    for (const ed of edits) {
      if (ed.s < pos) continue; // overlapping (e.g. inline image inside removed range)
      parts.push(bytes.subarray(pos, ed.s), toBytes(' ' + ed.text + ' '));
      pos = ed.e;
    }
    parts.push(bytes.subarray(pos));
    return { bytes: concatBytes(parts), changed: true, resMods, stats, unsupported, removedText };
  }

  function formBBoxUser(ctx, fi) {
    const bb = arrNums(ctx, fi.obj.dict.get(N('BBox')));
    if (!bb || bb.length < 4) return null;
    const q = [apply(fi.ctm, bb[0], bb[1]), apply(fi.ctm, bb[2], bb[1]), apply(fi.ctm, bb[2], bb[3]), apply(fi.ctm, bb[0], bb[3])];
    return quadBBox(q);
  }

  // Names used by Do in a content stream.
  function usedXObjects(bytes) {
    const used = new Set();
    for (const o of parseContent(bytes)) if (o.op === 'Do' && o.args[0] && o.args[0].name) used.add(o.args[0].name);
    return used;
  }

  // Copy a resources dict, adding new XObjects and dropping XObjects the new
  // content no longer uses (so the unredacted originals are not kept around).
  function cloneResources(ctx, res, xobjMods, used) {
    const out = ctx.obj({});
    if (res instanceof PDFDict) for (const [k, v] of res.entries()) out.set(k, v);
    const xo = dget(ctx, res, 'XObject');
    const newXo = ctx.obj({});
    if (xo instanceof PDFDict) for (const [k, v] of xo.entries()) if (!used || used.has(k.decodeText())) newXo.set(k, v);
    for (const [name, ref] of xobjMods) newXo.set(N(name), ref);
    out.set(N('XObject'), newXo);
    return out;
  }

  // ------------------------------------------------------------------ annotations & forms
  function removeAnnots(ctx, pdfDoc, pageNode, rects, removeAll) {
    const annots = lookup(ctx, pageNode.get(N('Annots')));
    if (!(annots instanceof PDFArray)) return 0;
    const keep = [];
    const removed = [];
    for (const raw of annots.asArray()) {
      const a = lookup(ctx, raw);
      if (!(a instanceof PDFDict)) continue;
      const r = arrNums(ctx, a.get(N('Rect')));
      const hit = removeAll || (r && rects.some((x) => bboxOverlap(normRect({ x0: r[0], y0: r[1], x1: r[2], y1: r[3] }), x)));
      if (hit) removed.push({ raw, a }); else keep.push(raw);
    }
    // Popups belonging to removed annotations go too.
    const removedSet = new Set(removed.map((x) => x.a));
    const finalKeep = keep.filter((raw) => {
      const a = lookup(ctx, raw);
      const parent = lookup(ctx, a.get(N('Parent')));
      if (nm(a.get(N('Subtype'))) === 'Popup' && parent && removedSet.has(parent)) { removed.push({ raw, a }); return false; }
      return true;
    });
    if (!removed.length) return 0;
    pageNode.set(N('Annots'), ctx.obj(finalKeep));
    // Remove widgets from the form tree.
    const acro = dget(ctx, pdfDoc.catalog, 'AcroForm');
    for (const { raw, a } of removed) {
      if (nm(a.get(N('Subtype'))) !== 'Widget') continue;
      let field = a;
      const parent = lookup(ctx, a.get(N('Parent')));
      if (parent instanceof PDFDict && !a.get(N('T'))) {
        const kids = lookup(ctx, parent.get(N('Kids')));
        if (kids instanceof PDFArray) {
          const rest = kids.asArray().filter((k) => lookup(ctx, k) !== a);
          parent.set(N('Kids'), ctx.obj(rest));
          if (rest.length) { parent.delete(N('V')); parent.delete(N('DV')); continue; }
        }
        field = parent;
      }
      field.delete(N('V')); field.delete(N('DV'));
      const container = lookup(ctx, field.get(N('Parent')));
      const listOwner = container instanceof PDFDict ? container : acro;
      const key = container instanceof PDFDict ? 'Kids' : 'Fields';
      const list = dget(ctx, listOwner, key);
      if (list instanceof PDFArray) listOwner.set(N(key), ctx.obj(list.asArray().filter((k) => lookup(ctx, k) !== field)));
    }
    return removed.length;
  }

  // ------------------------------------------------------------------ hidden data & string scrubbing
  function removeHiddenData(ctx, pdfDoc) {
    const cat = pdfDoc.catalog;
    ctx.trailerInfo.Info = undefined;
    cat.delete(N('Metadata'));
    cat.delete(N('PieceInfo'));
    const names = dget(ctx, cat, 'Names');
    if (names instanceof PDFDict) { names.delete(N('EmbeddedFiles')); names.delete(N('JavaScript')); }
    const oa = dget(ctx, cat, 'OpenAction');
    if (oa instanceof PDFDict && nm(oa.get(N('S'))) === 'JavaScript') cat.delete(N('OpenAction'));
    cat.delete(N('AA'));
    for (const page of pdfDoc.getPages()) {
      page.node.delete(N('Thumb'));
      page.node.delete(N('PieceInfo'));
      page.node.delete(N('Metadata'));
      page.node.delete(N('AA'));
    }
  }

  // Replace any text matching `re` in strings throughout the document.
  function scrubStrings(ctx, re) {
    let count = 0;
    const fix = (o) => {
      if (o instanceof PDFString || o instanceof PDFHexString) {
        let t;
        try { t = o.decodeText(); } catch (e) { return o; }
        re.lastIndex = 0;
        if (!re.test(t)) return o;
        re.lastIndex = 0;
        count++;
        return PDFHexString.fromText(t.replace(re, ''));
      }
      return o;
    };
    const walk = (o, seen) => {
      if (!o || seen.has(o)) return;
      seen.add(o);
      if (o instanceof PDFDict || o instanceof PDFStream) {
        const d = o instanceof PDFStream ? o.dict : o;
        for (const [k, v] of d.entries()) {
          const nv = fix(v);
          if (nv !== v) d.set(k, nv); else walk(v, seen);
        }
      } else if (o instanceof PDFArray) {
        for (let i = 0; i < o.size(); i++) {
          const v = o.get(i);
          const nv = fix(v);
          if (nv !== v) o.set(i, nv); else walk(v, seen);
        }
      }
    };
    const seen = new Set();
    for (const [, obj] of ctx.enumerateIndirectObjects()) walk(obj, seen);
    if (ctx.trailerInfo.Info) walk(lookup(ctx, ctx.trailerInfo.Info), seen);
    return count;
  }

  // Delete every object that can't be reached from the document root.
  function collectGarbage(ctx) {
    const reach = new Set();
    const stack = [];
    const push = (o) => { if (o) stack.push(o); };
    push(ctx.trailerInfo.Root);
    push(ctx.trailerInfo.Info);
    while (stack.length) {
      const o = stack.pop();
      if (o instanceof PDFRef) {
        const key = o.tag;
        if (reach.has(key)) continue;
        reach.add(key);
        push(ctx.lookup(o));
      } else if (o instanceof PDFDict) {
        for (const [, v] of o.entries()) push(v);
      } else if (o instanceof PDFStream) {
        push(o.dict);
      } else if (o instanceof PDFArray) {
        for (const v of o.asArray()) push(v);
      }
    }
    let removed = 0;
    for (const [ref] of ctx.enumerateIndirectObjects()) {
      if (!reach.has(ref.tag)) { ctx.delete(ref); removed++; }
    }
    return removed;
  }

  // ------------------------------------------------------------------ page flattening fallback
  async function flattenPage(ctx, pdfDoc, pageIndex, img) {
    const page = pdfDoc.getPage(pageIndex);
    const node = page.node;
    const mb = page.getMediaBox();
    const cb = (() => { try { return page.getCropBox(); } catch (e) { return mb; } })();
    const isPng = img.format === 'png';
    let image;
    if (isPng) image = await pdfDoc.embedPng(img.bytes); else image = await pdfDoc.embedJpg(img.bytes);
    // img is rendered for the crop box, upright as stored (rotation 0).
    const content = `q ${fmt(cb.width)} 0 0 ${fmt(cb.height)} ${fmt(cb.x)} ${fmt(cb.y)} cm /QRedPage Do Q`;
    const stream = ctx.flateStream(toBytes(content), {});
    node.set(N('Contents'), ctx.register(stream));
    node.set(N('Resources'), ctx.obj({ XObject: { QRedPage: image.ref } }));
    node.delete(N('Annots'));
    node.delete(N('Group'));
  }

  // ------------------------------------------------------------------ main entry
  /**
   * options:
   *   regions: { [pageIndex]: [{x0,y0,x1,y1}] }   in PDF user space
   *   color: [r,g,b] 0..1 (box colour), or null for no box
   *   scrubPattern: RegExp  (searched text, scrubbed from metadata/bookmarks/etc.)
   *   removeHidden: bool    (metadata, attachments, JavaScript, thumbnails)
   *   flattenAll: bool      (rebuild every redacted page as an image)
   *   codec: { decodeJpeg(bytes) -> {width,height,data:RGBA}, encodeJpeg(img) -> bytes }
   *   renderPage: async (pageIndex, rects, color) -> { bytes, format:'jpeg'|'png' }  (for flattening)
   */
  async function redact(input, options) {
    const opts = { color: [0, 0, 0], removeHidden: true, ...options };
    let pdfDoc;
    try {
      pdfDoc = await PDFDocument.load(input, { updateMetadata: false });
    } catch (e) {
      if (/encrypt/i.test(String(e && e.message))) { const err = new Error('encrypted'); err.code = 'ENCRYPTED'; throw err; }
      throw e;
    }
    const ctx = pdfDoc.context;
    const env = { ctx, fontCache: new Map(), codec: opts.codec, uid: 0, formStack: new Set() };
    const report = { pages: [], warnings: [], scrubbed: 0, removedObjects: 0 };
    const allRemovedText = [];
    const pageCount = pdfDoc.getPageCount();

    for (const [key, list] of Object.entries(opts.regions || {})) {
      const pi = +key;
      if (!(pi >= 0 && pi < pageCount) || !list || !list.length) continue;
      const rects = list.map(normRect);
      const page = pdfDoc.getPage(pi);
      const node = page.node;
      const pr = { page: pi + 1, boxes: rects.length, glyphs: 0, images: 0, inline: 0, paths: 0, annots: 0, flattened: false, reasons: [] };
      report.pages.push(pr);

      if (opts.flattenAll) { pr.flatten = 'requested'; continue; }

      const resRaw = inheritedAttr(ctx, node, 'Resources');
      const res = resRaw instanceof PDFDict ? resRaw : ctx.obj({});
      const bytes = contentBytes(ctx, node.get(N('Contents')));
      const result = await redactStream(env, bytes, res, IDENT, rects, 0);
      Object.assign(pr, { glyphs: result.stats.glyphs, images: result.stats.images, inline: result.stats.inline, paths: result.stats.paths });
      if (result.stats.partialPaths) pr.partialPaths = result.stats.partialPaths;
      allRemovedText.push(...result.removedText);
      const reasons = [...new Set(result.unsupported)];
      if (reasons.length) { pr.flatten = 'fallback'; pr.reasons = reasons; continue; }

      // New page content: original (rewritten) inside q/Q, then the boxes.
      let tail = '';
      if (opts.color) {
        const [r, g, b] = opts.color;
        tail = `\nq ${fmt(r)} ${fmt(g)} ${fmt(b)} rg ` + rects.map((x) => `${regionPath(x)} f`).join(' ') + ' Q\n';
      }
      const newContent = concatBytes([toBytes('q\n'), result.bytes, toBytes('\nQ'), toBytes(tail)]);
      node.set(N('Contents'), ctx.register(ctx.flateStream(newContent, {})));
      node.set(N('Resources'), cloneResources(ctx, res, result.resMods, usedXObjects(result.bytes)));
      pr.annots = removeAnnots(ctx, pdfDoc, node, rects, false);
      node.delete(N('Thumb'));
    }

    // Flatten pages that need it (fallback or requested).
    for (const pr of report.pages) {
      if (!pr.flatten) continue;
      const pi = pr.page - 1;
      if (!opts.renderPage) {
        const err = new Error('Page ' + pr.page + ' needs flattening but no renderer was given: ' + pr.reasons.join(', '));
        err.code = 'NEEDS_RENDER';
        throw err;
      }
      const rects = opts.regions[pi].map(normRect);
      const img = await opts.renderPage(pi, rects, opts.color || [0, 0, 0]);
      const annotsBefore = lookup(ctx, pdfDoc.getPage(pi).node.get(N('Annots')));
      pr.annots = annotsBefore instanceof PDFArray ? annotsBefore.size() : 0;
      removeAnnots(ctx, pdfDoc, pdfDoc.getPage(pi).node, rects, true);
      await flattenPage(ctx, pdfDoc, pi, img);
      pr.flattened = true;
    }

    // Scrub text that was redacted from strings elsewhere (bookmarks, annotations, struct tree, metadata).
    const phrases = [...new Set(allRemovedText.map((t) => t.trim()).filter((t) => t.length >= 4))];
    const parts = phrases.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    let pattern = null;
    if (opts.scrubPattern) parts.unshift(opts.scrubPattern.source);
    if (parts.length) pattern = new RegExp(parts.join('|'), 'gi' + (opts.scrubPattern && opts.scrubPattern.flags.includes('u') ? 'u' : ''));

    if (opts.removeHidden) removeHiddenData(ctx, pdfDoc);
    report.removedObjects = collectGarbage(ctx);
    if (pattern) report.scrubbed = scrubStrings(ctx, pattern);
    // XMP metadata (if kept) is dropped when it mentions redacted text.
    const meta = dget(ctx, pdfDoc.catalog, 'Metadata');
    if (meta instanceof PDFStream && pattern) {
      try {
        const xml = new TextDecoder().decode(decodeStreamData(ctx, meta).data);
        pattern.lastIndex = 0;
        if (pattern.test(xml)) pdfDoc.catalog.delete(N('Metadata'));
      } catch (e) { pdfDoc.catalog.delete(N('Metadata')); }
    }

    report.removedObjects += collectGarbage(ctx);
    const out = await pdfDoc.save({ useObjectStreams: true, updateFieldAppearances: false });
    return { bytes: out, report };
  }

  // Glyphs on a page of an already-redacted PDF that fall under the given rects
  // (used to double-check the result).
  async function verify(bytes, regions) {
    const pdfDoc = await PDFDocument.load(bytes, { updateMetadata: false });
    const problems = [];
    for (const [key, list] of Object.entries(regions || {})) {
      const pi = +key;
      if (pi >= pdfDoc.getPageCount()) continue;
      const rects = list.map(normRect);
      const glyphs = extractGlyphs(pdfDoc, pi);
      const left = glyphs.filter((g) => quadCovered(g.quad, rects));
      if (left.length) problems.push({ page: pi + 1, text: left.map((g) => g.u).join('') });
    }
    return problems;
  }

  return { redact, verify, extractGlyphs, findMatches, glyphText, parseContent, _internal: { quadCovered, collectGarbage, scrubStrings } };
}
