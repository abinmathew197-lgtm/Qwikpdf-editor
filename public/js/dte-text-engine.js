/*!
 * QwikPDF text engine (dte-text-engine.js)
 *
 * Edits existing text inside a PDF page *in place*: the page's content stream
 * is parsed, the glyphs of the edited line are removed, and the new text is
 * written at the same spot with the same text state (font, size, colour,
 * character/word spacing, horizontal scaling, rise, rendering mode, matrix).
 *
 * The original embedded font is reused whenever it contains every glyph the
 * new text needs. Only characters it cannot draw fall back to the closest
 * matching font (standard 14 font, Carlito for Calibri, Caladea for Cambria,
 * Noto Sans / Noto Serif, Noto Sans <Indic script> for Indian scripts).
 *
 * When an edit makes a line longer than its paragraph, the words flow on through the
 * following lines of the paragraph (kept glyphs stay exactly as drawn), and if the
 * paragraph needs extra lines, the text below it in the column moves down to make room,
 * until a gap that is big enough. Drawings and images are never moved: when they are in
 * the way, the end of the edit runs past the edge and the result says `overflow`.
 *
 * Works in the browser (window.QwikTextEngine) and in Node (module.exports)
 * so it can be tested without a browser.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.QwikTextEngine = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  // ───────────────────────── small helpers ─────────────────────────
  const EPS = 1e-6;
  const IDENT = [1, 0, 0, 1, 0, 0];

  function mul(m1, m2) {
    // m1 × m2 in PDF row-vector convention
    return [
      m1[0] * m2[0] + m1[1] * m2[2],
      m1[0] * m2[1] + m1[1] * m2[3],
      m1[2] * m2[0] + m1[3] * m2[2],
      m1[2] * m2[1] + m1[3] * m2[3],
      m1[4] * m2[0] + m1[5] * m2[2] + m2[4],
      m1[4] * m2[1] + m1[5] * m2[3] + m2[5],
    ];
  }
  function applyPt(m, x, y) {
    return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
  }
  function applyVec(m, x, y) {
    return [m[0] * x + m[2] * y, m[1] * x + m[3] * y];
  }
  function invert(m) {
    const det = m[0] * m[3] - m[1] * m[2];
    if (Math.abs(det) < 1e-12) return null;
    const a = m[3] / det, b = -m[1] / det, c = -m[2] / det, d = m[0] / det;
    return [a, b, c, d, -(m[4] * a + m[5] * c), -(m[4] * b + m[5] * d)];
  }
  // solve [dx dy] × L = [vx vy] for the 2×2 linear part of matrix L
  function solveVec(L, vx, vy) {
    const inv = invert([L[0], L[1], L[2], L[3], 0, 0]);
    if (!inv) return [0, 0];
    return applyVec(inv, vx, vy);
  }
  function fmt(n) {
    if (!isFinite(n)) n = 0;
    let s = (Math.round(n * 10000) / 10000).toFixed(4);
    s = s.replace(/0+$/, "").replace(/\.$/, "");
    return s === "-0" ? "0" : s;
  }
  function hex(bytes) {
    let s = "<";
    for (const b of bytes) s += (b < 16 ? "0" : "") + b.toString(16);
    return s + ">";
  }
  function latin1(bytes, start, end) {
    let s = "";
    for (let i = start; i < end; i++) s += String.fromCharCode(bytes[i]);
    return s;
  }
  function toBytes(str) {
    const out = new Uint8Array(str.length);
    for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i) & 0xff;
    return out;
  }
  function concatBytes(parts) {
    let n = 0;
    for (const p of parts) n += p.length;
    const out = new Uint8Array(n);
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  }
  function hexToRgb(h) {
    h = String(h || "#000000").replace("#", "");
    if (h.length === 3) h = h.split("").map((c) => c + c).join("");
    return [parseInt(h.slice(0, 2), 16) / 255 || 0, parseInt(h.slice(2, 4), 16) / 255 || 0, parseInt(h.slice(4, 6), 16) / 255 || 0];
  }

  // ───────────────────────── content stream lexer ─────────────────────────
  const isWS = (c) => c === 0x20 || c === 0x0a || c === 0x0d || c === 0x09 || c === 0x0c || c === 0x00;
  const isDelim = (c) => c === 0x28 || c === 0x29 || c === 0x3c || c === 0x3e || c === 0x5b || c === 0x5d || c === 0x7b || c === 0x7d || c === 0x2f || c === 0x25;

  function Lexer(bytes) {
    this.b = bytes;
    this.p = 0;
  }
  Lexer.prototype.skip = function () {
    const b = this.b;
    for (;;) {
      while (this.p < b.length && isWS(b[this.p])) this.p++;
      if (this.p < b.length && b[this.p] === 0x25) {
        while (this.p < b.length && b[this.p] !== 0x0a && b[this.p] !== 0x0d) this.p++;
        continue;
      }
      break;
    }
  };
  // returns {t, v, s, e} or null at EOF
  Lexer.prototype.next = function () {
    this.skip();
    const b = this.b;
    if (this.p >= b.length) return null;
    const s = this.p;
    const c = b[this.p];
    if (c === 0x28) return this.litString(s);
    if (c === 0x3c) {
      if (b[this.p + 1] === 0x3c) { this.p += 2; return { t: "<<", s, e: this.p }; }
      return this.hexString(s);
    }
    if (c === 0x3e) {
      if (b[this.p + 1] === 0x3e) { this.p += 2; return { t: ">>", s, e: this.p }; }
      this.p++;
      return { t: "op", v: ">", s, e: this.p };
    }
    if (c === 0x5b) { this.p++; return { t: "[", s, e: this.p }; }
    if (c === 0x5d) { this.p++; return { t: "]", s, e: this.p }; }
    if (c === 0x7b || c === 0x7d) { this.p++; return { t: "op", v: String.fromCharCode(c), s, e: this.p }; }
    if (c === 0x2f) {
      this.p++;
      let name = "";
      while (this.p < b.length && !isWS(b[this.p]) && !isDelim(b[this.p])) {
        if (b[this.p] === 0x23 && this.p + 2 < b.length) {
          const h = parseInt(latin1(b, this.p + 1, this.p + 3), 16);
          if (!isNaN(h)) { name += String.fromCharCode(h); this.p += 3; continue; }
        }
        name += String.fromCharCode(b[this.p++]);
      }
      return { t: "name", v: name, s, e: this.p };
    }
    // number or keyword
    while (this.p < b.length && !isWS(b[this.p]) && !isDelim(b[this.p])) this.p++;
    const word = latin1(b, s, this.p);
    if (this.p === s) { this.p++; return { t: "op", v: String.fromCharCode(c), s, e: this.p }; }
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(word)) return { t: "num", v: parseFloat(word), s, e: this.p };
    if (word === "true" || word === "false") return { t: "bool", v: word === "true", s, e: this.p };
    if (word === "null") return { t: "null", v: null, s, e: this.p };
    return { t: "op", v: word, s, e: this.p };
  };
  Lexer.prototype.litString = function (s) {
    const b = this.b;
    this.p++;
    let depth = 1;
    const out = [];
    while (this.p < b.length) {
      const c = b[this.p++];
      if (c === 0x5c) {
        const n = b[this.p++];
        if (n === 0x6e) out.push(10);
        else if (n === 0x72) out.push(13);
        else if (n === 0x74) out.push(9);
        else if (n === 0x62) out.push(8);
        else if (n === 0x66) out.push(12);
        else if (n === 0x0d) { if (b[this.p] === 0x0a) this.p++; }
        else if (n === 0x0a) { /* line continuation */ }
        else if (n >= 0x30 && n <= 0x37) {
          let v = n - 0x30;
          for (let k = 0; k < 2 && b[this.p] >= 0x30 && b[this.p] <= 0x37; k++) v = v * 8 + (b[this.p++] - 0x30);
          out.push(v & 0xff);
        } else if (n !== undefined) out.push(n);
      } else if (c === 0x28) { depth++; out.push(c); }
      else if (c === 0x29) { depth--; if (depth === 0) break; out.push(c); }
      else out.push(c);
    }
    return { t: "str", v: out, s, e: this.p };
  };
  Lexer.prototype.hexString = function (s) {
    const b = this.b;
    this.p++;
    let digits = "";
    while (this.p < b.length && b[this.p] !== 0x3e) {
      const c = b[this.p++];
      if (!isWS(c)) digits += String.fromCharCode(c);
    }
    this.p++;
    if (digits.length % 2) digits += "0";
    const out = [];
    for (let i = 0; i < digits.length; i += 2) out.push(parseInt(digits.substr(i, 2), 16) || 0);
    return { t: "str", v: out, hex: true, s, e: this.p };
  };

  // Parse a content stream into operations [{op, args, s, e}].
  function parseContent(bytes) {
    const lx = new Lexer(bytes);
    const ops = [];
    let stack = [];
    let argStart = -1;
    function readValue(tok) {
      if (tok.t === "[") {
        const arr = [];
        for (;;) {
          const t = lx.next();
          if (!t || t.t === "]") break;
          arr.push(readValue(t));
        }
        return { t: "arr", v: arr, s: tok.s, e: lx.p };
      }
      if (tok.t === "<<") {
        const d = {};
        for (;;) {
          const k = lx.next();
          if (!k || k.t === ">>") break;
          if (k.t !== "name") continue;
          const vt = lx.next();
          if (!vt || vt.t === ">>") break;
          d[k.v] = readValue(vt);
        }
        return { t: "dict", v: d, s: tok.s, e: lx.p };
      }
      return tok;
    }
    for (;;) {
      const tok = lx.next();
      if (!tok) break;
      if (tok.t === "op") {
        const op = { op: tok.v, args: stack, s: argStart >= 0 ? argStart : tok.s, e: tok.e };
        if (tok.v === "BI") {
          // inline image: skip to EI
          const b = bytes;
          let i = lx.p;
          // find ID keyword
          for (;;) {
            const t = lx.next();
            if (!t) break;
            if (t.t === "op" && t.v === "ID") { i = lx.p + 1; break; }
          }
          let j = i;
          for (; j < b.length - 1; j++) {
            if (b[j] === 0x45 && b[j + 1] === 0x49 && (j === 0 || isWS(b[j - 1])) && (j + 2 >= b.length || isWS(b[j + 2]) || isDelim(b[j + 2]))) break;
          }
          lx.p = Math.min(b.length, j + 2);
          op.e = lx.p;
          op.op = "BI";
        }
        ops.push(op);
        stack = [];
        argStart = -1;
        continue;
      }
      if (argStart < 0) argStart = tok.s;
      stack.push(readValue(tok));
    }
    return ops;
  }

  // ───────────────────────── glyph tables ─────────────────────────
  /* Generated from the Adobe Glyph List and the PDF base encodings (via reportlab). */
  var QWK_ENCODINGS={"WinAnsiEncoding": ". . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . space exclam quotedbl numbersign dollar percent ampersand quotesingle parenleft parenright asterisk plus comma hyphen period slash zero one two three four five six seven eight nine colon semicolon less equal greater question at A B C D E F G H I J K L M N O P Q R S T U V W X Y Z bracketleft backslash bracketright asciicircum underscore grave a b c d e f g h i j k l m n o p q r s t u v w x y z braceleft bar braceright asciitilde bullet Euro bullet quotesinglbase florin quotedblbase ellipsis dagger daggerdbl circumflex perthousand Scaron guilsinglleft OE bullet Zcaron bullet bullet quoteleft quoteright quotedblleft quotedblright bullet endash emdash tilde trademark scaron guilsinglright oe bullet zcaron Ydieresis space exclamdown cent sterling currency yen brokenbar section dieresis copyright ordfeminine guillemotleft logicalnot hyphen registered macron degree plusminus twosuperior threesuperior acute mu paragraph periodcentered cedilla onesuperior ordmasculine guillemotright onequarter onehalf threequarters questiondown Agrave Aacute Acircumflex Atilde Adieresis Aring AE Ccedilla Egrave Eacute Ecircumflex Edieresis Igrave Iacute Icircumflex Idieresis Eth Ntilde Ograve Oacute Ocircumflex Otilde Odieresis multiply Oslash Ugrave Uacute Ucircumflex Udieresis Yacute Thorn germandbls agrave aacute acircumflex atilde adieresis aring ae ccedilla egrave eacute ecircumflex edieresis igrave iacute icircumflex idieresis eth ntilde ograve oacute ocircumflex otilde odieresis divide oslash ugrave uacute ucircumflex udieresis yacute thorn ydieresis", "MacRomanEncoding": ". . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . space exclam quotedbl numbersign dollar percent ampersand quotesingle parenleft parenright asterisk plus comma hyphen period slash zero one two three four five six seven eight nine colon semicolon less equal greater question at A B C D E F G H I J K L M N O P Q R S T U V W X Y Z bracketleft backslash bracketright asciicircum underscore grave a b c d e f g h i j k l m n o p q r s t u v w x y z braceleft bar braceright asciitilde . Adieresis Aring Ccedilla Eacute Ntilde Odieresis Udieresis aacute agrave acircumflex adieresis atilde aring ccedilla eacute egrave ecircumflex edieresis iacute igrave icircumflex idieresis ntilde oacute ograve ocircumflex odieresis otilde uacute ugrave ucircumflex udieresis dagger degree cent sterling section bullet paragraph germandbls registered copyright trademark acute dieresis . AE Oslash . plusminus . . yen mu . . . . . ordfeminine ordmasculine . ae oslash questiondown exclamdown logicalnot . florin . . guillemotleft guillemotright ellipsis space Agrave Atilde Otilde OE oe endash emdash quotedblleft quotedblright quoteleft quoteright divide . ydieresis Ydieresis fraction currency guilsinglleft guilsinglright fi fl daggerdbl periodcentered quotesinglbase quotedblbase perthousand Acircumflex Ecircumflex Aacute Edieresis Egrave Iacute Icircumflex Idieresis Igrave Oacute Ocircumflex . Ograve Uacute Ucircumflex Ugrave dotlessi circumflex tilde macron breve dotaccent ring cedilla hungarumlaut ogonek caron", "StandardEncoding": ". . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . space exclam quotedbl numbersign dollar percent ampersand quoteright parenleft parenright asterisk plus comma hyphen period slash zero one two three four five six seven eight nine colon semicolon less equal greater question at A B C D E F G H I J K L M N O P Q R S T U V W X Y Z bracketleft backslash bracketright asciicircum underscore quoteleft a b c d e f g h i j k l m n o p q r s t u v w x y z braceleft bar braceright asciitilde . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . exclamdown cent sterling fraction yen florin section currency quotesingle quotedblleft guillemotleft guilsinglleft guilsinglright fi fl . endash dagger daggerdbl periodcentered . paragraph bullet quotesinglbase quotedblbase quotedblright guillemotright ellipsis perthousand . questiondown . grave acute circumflex tilde macron breve dotaccent dieresis . ring cedilla . hungarumlaut ogonek caron emdash . . . . . . . . . . . . . . . . AE . ordfeminine . . . . Lslash Oslash OE ordmasculine . . . . . ae . . . dotlessi . . lslash oslash oe germandbls . . . .", "SymbolEncoding": ". . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . space exclam universal numbersign existential percent ampersand suchthat parenleft parenright asteriskmath plus comma minus period slash zero one two three four five six seven eight nine colon semicolon less equal greater question congruent Alpha Beta Chi Delta Epsilon Phi Gamma Eta Iota theta1 Kappa Lambda Mu Nu Omicron Pi Theta Rho Sigma Tau Upsilon sigma1 Omega Xi Psi Zeta bracketleft therefore bracketright perpendicular underscore radicalex alpha beta chi delta epsilon phi gamma eta iota phi1 kappa lambda mu nu omicron pi theta rho sigma tau upsilon omega1 omega xi psi zeta braceleft bar braceright similar . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . . Euro Upsilon1 minute lessequal fraction infinity florin club diamond heart spade arrowboth arrowleft arrowup arrowright arrowdown degree plusminus second greaterequal multiply proportional partialdiff bullet divide notequal equivalence approxequal ellipsis arrowvertex arrowhorizex carriagereturn aleph Ifraktur Rfraktur weierstrass circlemultiply circleplus emptyset intersection union propersuperset reflexsuperset notsubset propersubset reflexsubset element notelement angle gradient registerserif copyrightserif trademarkserif product radical dotmath logicalnot logicaland logicalor arrowdblboth arrowdblleft arrowdblup arrowdblright arrowdbldown lozenge angleleft registersans copyrightsans trademarksans summation parenlefttp parenleftex parenleftbt bracketlefttp bracketleftex bracketleftbt bracelefttp braceleftmid braceleftbt braceex . angleright integral integraltp integralex integralbt parenrighttp parenrightex parenrightbt bracketrighttp bracketrightex bracketrightbt bracerighttp bracerightmid bracerightbt ."};
  var QWK_AGL="A:41,AE:c6,AEacute:1fc,AEmacron:1e2,AEsmall:f7e6,Aacute:c1,Aacutesmall:f7e1,Abreve:102,Abreveacute:1eae,Abrevecyrillic:4d0,Abrevedotbelow:1eb6,Abrevegrave:1eb0,Abrevehookabove:1eb2,Abrevetilde:1eb4,Acaron:1cd,Acircle:24b6,Acircumflex:c2,Acircumflexacute:1ea4,Acircumflexdotbelow:1eac,Acircumflexgrave:1ea6,Acircumflexhookabove:1ea8,Acircumflexsmall:f7e2,Acircumflextilde:1eaa,Acute:f6c9,Acutesmall:f7b4,Acyrillic:410,Adblgrave:200,Adieresis:c4,Adieresiscyrillic:4d2,Adieresismacron:1de,Adieresissmall:f7e4,Adotbelow:1ea0,Adotmacron:1e0,Agrave:c0,Agravesmall:f7e0,Ahookabove:1ea2,Aiecyrillic:4d4,Ainvertedbreve:202,Alpha:391,Alphatonos:386,Amacron:100,Amonospace:ff21,Aogonek:104,Aring:c5,Aringacute:1fa,Aringbelow:1e00,Aringsmall:f7e5,Asmall:f761,Atilde:c3,Atildesmall:f7e3,Aybarmenian:531,B:42,Bcircle:24b7,Bdotaccent:1e02,Bdotbelow:1e04,Becyrillic:411,Benarmenian:532,Beta:392,Bhook:181,Blinebelow:1e06,Bmonospace:ff22,Brevesmall:f6f4,Bsmall:f762,Btopbar:182,C:43,Caarmenian:53e,Cacute:106,Caron:f6ca,Caronsmall:f6f5,Ccaron:10c,Ccedilla:c7,Ccedillaacute:1e08,Ccedillasmall:f7e7,Ccircle:24b8,Ccircumflex:108,Cdot:10a,Cdotaccent:10a,Cedillasmall:f7b8,Chaarmenian:549,Cheabkhasiancyrillic:4bc,Checyrillic:427,Chedescenderabkhasiancyrillic:4be,Chedescendercyrillic:4b6,Chedieresiscyrillic:4f4,Cheharmenian:543,Chekhakassiancyrillic:4cb,Cheverticalstrokecyrillic:4b8,Chi:3a7,Chook:187,Circumflexsmall:f6f6,Cmonospace:ff23,Coarmenian:551,Csmall:f763,D:44,DZ:1f1,DZcaron:1c4,Daarmenian:534,Dafrican:189,Dcaron:10e,Dcedilla:1e10,Dcircle:24b9,Dcircumflexbelow:1e12,Dcroat:110,Ddotaccent:1e0a,Ddotbelow:1e0c,Decyrillic:414,Deicoptic:3ee,Delta:2206,Deltagreek:394,Dhook:18a,Dieresis:f6cb,DieresisAcute:f6cc,DieresisGrave:f6cd,Dieresissmall:f7a8,Digammagreek:3dc,Djecyrillic:402,Dlinebelow:1e0e,Dmonospace:ff24,Dotaccentsmall:f6f7,Dslash:110,Dsmall:f764,Dtopbar:18b,Dz:1f2,Dzcaron:1c5,Dzeabkhasiancyrillic:4e0,Dzecyrillic:405,Dzhecyrillic:40f,E:45,Eacute:c9,Eacutesmall:f7e9,Ebreve:114,Ecaron:11a,Ecedillabreve:1e1c,Echarmenian:535,Ecircle:24ba,Ecircumflex:ca,Ecircumflexacute:1ebe,Ecircumflexbelow:1e18,Ecircumflexdotbelow:1ec6,Ecircumflexgrave:1ec0,Ecircumflexhookabove:1ec2,Ecircumflexsmall:f7ea,Ecircumflextilde:1ec4,Ecyrillic:404,Edblgrave:204,Edieresis:cb,Edieresissmall:f7eb,Edot:116,Edotaccent:116,Edotbelow:1eb8,Efcyrillic:424,Egrave:c8,Egravesmall:f7e8,Eharmenian:537,Ehookabove:1eba,Eightroman:2167,Einvertedbreve:206,Eiotifiedcyrillic:464,Elcyrillic:41b,Elevenroman:216a,Emacron:112,Emacronacute:1e16,Emacrongrave:1e14,Emcyrillic:41c,Emonospace:ff25,Encyrillic:41d,Endescendercyrillic:4a2,Eng:14a,Enghecyrillic:4a4,Enhookcyrillic:4c7,Eogonek:118,Eopen:190,Epsilon:395,Epsilontonos:388,Ercyrillic:420,Ereversed:18e,Ereversedcyrillic:42d,Escyrillic:421,Esdescendercyrillic:4aa,Esh:1a9,Esmall:f765,Eta:397,Etarmenian:538,Etatonos:389,Eth:d0,Ethsmall:f7f0,Etilde:1ebc,Etildebelow:1e1a,Euro:20ac,Ezh:1b7,Ezhcaron:1ee,Ezhreversed:1b8,F:46,Fcircle:24bb,Fdotaccent:1e1e,Feharmenian:556,Feicoptic:3e4,Fhook:191,Fitacyrillic:472,Fiveroman:2164,Fmonospace:ff26,Fourroman:2163,Fsmall:f766,G:47,GBsquare:3387,Gacute:1f4,Gamma:393,Gammaafrican:194,Gangiacoptic:3ea,Gbreve:11e,Gcaron:1e6,Gcedilla:122,Gcircle:24bc,Gcircumflex:11c,Gcommaaccent:122,Gdot:120,Gdotaccent:120,Gecyrillic:413,Ghadarmenian:542,Ghemiddlehookcyrillic:494,Ghestrokecyrillic:492,Gheupturncyrillic:490,Ghook:193,Gimarmenian:533,Gjecyrillic:403,Gmacron:1e20,Gmonospace:ff27,Grave:f6ce,Gravesmall:f760,Gsmall:f767,Gsmallhook:29b,Gstroke:1e4,H:48,H18533:25cf,H18543:25aa,H18551:25ab,H22073:25a1,HPsquare:33cb,Haabkhasiancyrillic:4a8,Hadescendercyrillic:4b2,Hardsigncyrillic:42a,Hbar:126,Hbrevebelow:1e2a,Hcedilla:1e28,Hcircle:24bd,Hcircumflex:124,Hdieresis:1e26,Hdotaccent:1e22,Hdotbelow:1e24,Hmonospace:ff28,Hoarmenian:540,Horicoptic:3e8,Hsmall:f768,Hungarumlaut:f6cf,Hungarumlautsmall:f6f8,Hzsquare:3390,I:49,IAcyrillic:42f,IJ:132,IUcyrillic:42e,Iacute:cd,Iacutesmall:f7ed,Ibreve:12c,Icaron:1cf,Icircle:24be,Icircumflex:ce,Icircumflexsmall:f7ee,Icyrillic:406,Idblgrave:208,Idieresis:cf,Idieresisacute:1e2e,Idieresiscyrillic:4e4,Idieresissmall:f7ef,Idot:130,Idotaccent:130,Idotbelow:1eca,Iebrevecyrillic:4d6,Iecyrillic:415,Ifraktur:2111,Igrave:cc,Igravesmall:f7ec,Ihookabove:1ec8,Iicyrillic:418,Iinvertedbreve:20a,Iishortcyrillic:419,Imacron:12a,Imacroncyrillic:4e2,Imonospace:ff29,Iniarmenian:53b,Iocyrillic:401,Iogonek:12e,Iota:399,Iotaafrican:196,Iotadieresis:3aa,Iotatonos:38a,Ismall:f769,Istroke:197,Itilde:128,Itildebelow:1e2c,Izhitsacyrillic:474,Izhitsadblgravecyrillic:476,J:4a,Jaarmenian:541,Jcircle:24bf,Jcircumflex:134,Jecyrillic:408,Jheharmenian:54b,Jmonospace:ff2a,Jsmall:f76a,K:4b,KBsquare:3385,KKsquare:33cd,Kabashkircyrillic:4a0,Kacute:1e30,Kacyrillic:41a,Kadescendercyrillic:49a,Kahookcyrillic:4c3,Kappa:39a,Kastrokecyrillic:49e,Kaverticalstrokecyrillic:49c,Kcaron:1e8,Kcedilla:136,Kcircle:24c0,Kcommaaccent:136,Kdotbelow:1e32,Keharmenian:554,Kenarmenian:53f,Khacyrillic:425,Kheicoptic:3e6,Khook:198,Kjecyrillic:40c,Klinebelow:1e34,Kmonospace:ff2b,Koppacyrillic:480,Koppagreek:3de,Ksicyrillic:46e,Ksmall:f76b,L:4c,LJ:1c7,LL:f6bf,Lacute:139,Lambda:39b,Lcaron:13d,Lcedilla:13b,Lcircle:24c1,Lcircumflexbelow:1e3c,Lcommaaccent:13b,Ldot:13f,Ldotaccent:13f,Ldotbelow:1e36,Ldotbelowmacron:1e38,Liwnarmenian:53c,Lj:1c8,Ljecyrillic:409,Llinebelow:1e3a,Lmonospace:ff2c,Lslash:141,Lslashsmall:f6f9,Lsmall:f76c,M:4d,MBsquare:3386,Macron:f6d0,Macronsmall:f7af,Macute:1e3e,Mcircle:24c2,Mdotaccent:1e40,Mdotbelow:1e42,Menarmenian:544,Mmonospace:ff2d,Msmall:f76d,Mturned:19c,Mu:39c,N:4e,NJ:1ca,Nacute:143,Ncaron:147,Ncedilla:145,Ncircle:24c3,Ncircumflexbelow:1e4a,Ncommaaccent:145,Ndotaccent:1e44,Ndotbelow:1e46,Nhookleft:19d,Nineroman:2168,Nj:1cb,Njecyrillic:40a,Nlinebelow:1e48,Nmonospace:ff2e,Nowarmenian:546,Nsmall:f76e,Ntilde:d1,Ntildesmall:f7f1,Nu:39d,O:4f,OE:152,OEsmall:f6fa,Oacute:d3,Oacutesmall:f7f3,Obarredcyrillic:4e8,Obarreddieresiscyrillic:4ea,Obreve:14e,Ocaron:1d1,Ocenteredtilde:19f,Ocircle:24c4,Ocircumflex:d4,Ocircumflexacute:1ed0,Ocircumflexdotbelow:1ed8,Ocircumflexgrave:1ed2,Ocircumflexhookabove:1ed4,Ocircumflexsmall:f7f4,Ocircumflextilde:1ed6,Ocyrillic:41e,Odblacute:150,Odblgrave:20c,Odieresis:d6,Odieresiscyrillic:4e6,Odieresissmall:f7f6,Odotbelow:1ecc,Ogoneksmall:f6fb,Ograve:d2,Ogravesmall:f7f2,Oharmenian:555,Ohm:2126,Ohookabove:1ece,Ohorn:1a0,Ohornacute:1eda,Ohorndotbelow:1ee2,Ohorngrave:1edc,Ohornhookabove:1ede,Ohorntilde:1ee0,Ohungarumlaut:150,Oi:1a2,Oinvertedbreve:20e,Omacron:14c,Omacronacute:1e52,Omacrongrave:1e50,Omega:2126,Omegacyrillic:460,Omegagreek:3a9,Omegaroundcyrillic:47a,Omegatitlocyrillic:47c,Omegatonos:38f,Omicron:39f,Omicrontonos:38c,Omonospace:ff2f,Oneroman:2160,Oogonek:1ea,Oogonekmacron:1ec,Oopen:186,Oslash:d8,Oslashacute:1fe,Oslashsmall:f7f8,Osmall:f76f,Ostrokeacute:1fe,Otcyrillic:47e,Otilde:d5,Otildeacute:1e4c,Otildedieresis:1e4e,Otildesmall:f7f5,P:50,Pacute:1e54,Pcircle:24c5,Pdotaccent:1e56,Pecyrillic:41f,Peharmenian:54a,Pemiddlehookcyrillic:4a6,Phi:3a6,Phook:1a4,Pi:3a0,Piwrarmenian:553,Pmonospace:ff30,Psi:3a8,Psicyrillic:470,Psmall:f770,Q:51,Qcircle:24c6,Qmonospace:ff31,Qsmall:f771,R:52,Raarmenian:54c,Racute:154,Rcaron:158,Rcedilla:156,Rcircle:24c7,Rcommaaccent:156,Rdblgrave:210,Rdotaccent:1e58,Rdotbelow:1e5a,Rdotbelowmacron:1e5c,Reharmenian:550,Rfraktur:211c,Rho:3a1,Ringsmall:f6fc,Rinvertedbreve:212,Rlinebelow:1e5e,Rmonospace:ff32,Rsmall:f772,Rsmallinverted:281,Rsmallinvertedsuperior:2b6,S:53,SF010000:250c,SF020000:2514,SF030000:2510,SF040000:2518,SF050000:253c,SF060000:252c,SF070000:2534,SF080000:251c,SF090000:2524,SF100000:2500,SF110000:2502,SF190000:2561,SF200000:2562,SF210000:2556,SF220000:2555,SF230000:2563,SF240000:2551,SF250000:2557,SF260000:255d,SF270000:255c,SF280000:255b,SF360000:255e,SF370000:255f,SF380000:255a,SF390000:2554,SF400000:2569,SF410000:2566,SF420000:2560,SF430000:2550,SF440000:256c,SF450000:2567,SF460000:2568,SF470000:2564,SF480000:2565,SF490000:2559,SF500000:2558,SF510000:2552,SF520000:2553,SF530000:256b,SF540000:256a,Sacute:15a,Sacutedotaccent:1e64,Sampigreek:3e0,Scaron:160,Scarondotaccent:1e66,Scaronsmall:f6fd,Scedilla:15e,Schwa:18f,Schwacyrillic:4d8,Schwadieresiscyrillic:4da,Scircle:24c8,Scircumflex:15c,Scommaaccent:218,Sdotaccent:1e60,Sdotbelow:1e62,Sdotbelowdotaccent:1e68,Seharmenian:54d,Sevenroman:2166,Shaarmenian:547,Shacyrillic:428,Shchacyrillic:429,Sheicoptic:3e2,Shhacyrillic:4ba,Shimacoptic:3ec,Sigma:3a3,Sixroman:2165,Smonospace:ff33,Softsigncyrillic:42c,Ssmall:f773,Stigmagreek:3da,T:54,Tau:3a4,Tbar:166,Tcaron:164,Tcedilla:162,Tcircle:24c9,Tcircumflexbelow:1e70,Tcommaaccent:162,Tdotaccent:1e6a,Tdotbelow:1e6c,Tecyrillic:422,Tedescendercyrillic:4ac,Tenroman:2169,Tetsecyrillic:4b4,Theta:398,Thook:1ac,Thorn:de,Thornsmall:f7fe,Threeroman:2162,Tildesmall:f6fe,Tiwnarmenian:54f,Tlinebelow:1e6e,Tmonospace:ff34,Toarmenian:539,Tonefive:1bc,Tonesix:184,Tonetwo:1a7,Tretroflexhook:1ae,Tsecyrillic:426,Tshecyrillic:40b,Tsmall:f774,Twelveroman:216b,Tworoman:2161,U:55,Uacute:da,Uacutesmall:f7fa,Ubreve:16c,Ucaron:1d3,Ucircle:24ca,Ucircumflex:db,Ucircumflexbelow:1e76,Ucircumflexsmall:f7fb,Ucyrillic:423,Udblacute:170,Udblgrave:214,Udieresis:dc,Udieresisacute:1d7,Udieresisbelow:1e72,Udieresiscaron:1d9,Udieresiscyrillic:4f0,Udieresisgrave:1db,Udieresismacron:1d5,Udieresissmall:f7fc,Udotbelow:1ee4,Ugrave:d9,Ugravesmall:f7f9,Uhookabove:1ee6,Uhorn:1af,Uhornacute:1ee8,Uhorndotbelow:1ef0,Uhorngrave:1eea,Uhornhookabove:1eec,Uhorntilde:1eee,Uhungarumlaut:170,Uhungarumlautcyrillic:4f2,Uinvertedbreve:216,Ukcyrillic:478,Umacron:16a,Umacroncyrillic:4ee,Umacrondieresis:1e7a,Umonospace:ff35,Uogonek:172,Upsilon:3a5,Upsilon1:3d2,Upsilonacutehooksymbolgreek:3d3,Upsilonafrican:1b1,Upsilondieresis:3ab,Upsilondieresishooksymbolgreek:3d4,Upsilonhooksymbol:3d2,Upsilontonos:38e,Uring:16e,Ushortcyrillic:40e,Usmall:f775,Ustraightcyrillic:4ae,Ustraightstrokecyrillic:4b0,Utilde:168,Utildeacute:1e78,Utildebelow:1e74,V:56,Vcircle:24cb,Vdotbelow:1e7e,Vecyrillic:412,Vewarmenian:54e,Vhook:1b2,Vmonospace:ff36,Voarmenian:548,Vsmall:f776,Vtilde:1e7c,W:57,Wacute:1e82,Wcircle:24cc,Wcircumflex:174,Wdieresis:1e84,Wdotaccent:1e86,Wdotbelow:1e88,Wgrave:1e80,Wmonospace:ff37,Wsmall:f777,X:58,Xcircle:24cd,Xdieresis:1e8c,Xdotaccent:1e8a,Xeharmenian:53d,Xi:39e,Xmonospace:ff38,Xsmall:f778,Y:59,Yacute:dd,Yacutesmall:f7fd,Yatcyrillic:462,Ycircle:24ce,Ycircumflex:176,Ydieresis:178,Ydieresissmall:f7ff,Ydotaccent:1e8e,Ydotbelow:1ef4,Yericyrillic:42b,Yerudieresiscyrillic:4f8,Ygrave:1ef2,Yhook:1b3,Yhookabove:1ef6,Yiarmenian:545,Yicyrillic:407,Yiwnarmenian:552,Ymonospace:ff39,Ysmall:f779,Ytilde:1ef8,Yusbigcyrillic:46a,Yusbigiotifiedcyrillic:46c,Yuslittlecyrillic:466,Yuslittleiotifiedcyrillic:468,Z:5a,Zaarmenian:536,Zacute:179,Zcaron:17d,Zcaronsmall:f6ff,Zcircle:24cf,Zcircumflex:1e90,Zdot:17b,Zdotaccent:17b,Zdotbelow:1e92,Zecyrillic:417,Zedescendercyrillic:498,Zedieresiscyrillic:4de,Zeta:396,Zhearmenian:53a,Zhebrevecyrillic:4c1,Zhecyrillic:416,Zhedescendercyrillic:496,Zhedieresiscyrillic:4dc,Zlinebelow:1e94,Zmonospace:ff3a,Zsmall:f77a,Zstroke:1b5,a:61,aabengali:986,aacute:e1,aadeva:906,aagujarati:a86,aagurmukhi:a06,aamatragurmukhi:a3e,aarusquare:3303,aavowelsignbengali:9be,aavowelsigndeva:93e,aavowelsigngujarati:abe,abbreviationmarkarmenian:55f,abbreviationsigndeva:970,abengali:985,abopomofo:311a,abreve:103,abreveacute:1eaf,abrevecyrillic:4d1,abrevedotbelow:1eb7,abrevegrave:1eb1,abrevehookabove:1eb3,abrevetilde:1eb5,acaron:1ce,acircle:24d0,acircumflex:e2,acircumflexacute:1ea5,acircumflexdotbelow:1ead,acircumflexgrave:1ea7,acircumflexhookabove:1ea9,acircumflextilde:1eab,acute:b4,acutebelowcmb:317,acutecmb:301,acutecomb:301,acutedeva:954,acutelowmod:2cf,acutetonecmb:341,acyrillic:430,adblgrave:201,addakgurmukhi:a71,adeva:905,adieresis:e4,adieresiscyrillic:4d3,adieresismacron:1df,adotbelow:1ea1,adotmacron:1e1,ae:e6,aeacute:1fd,aekorean:3150,aemacron:1e3,afii00208:2015,afii08941:20a4,afii10017:410,afii10018:411,afii10019:412,afii10020:413,afii10021:414,afii10022:415,afii10023:401,afii10024:416,afii10025:417,afii10026:418,afii10027:419,afii10028:41a,afii10029:41b,afii10030:41c,afii10031:41d,afii10032:41e,afii10033:41f,afii10034:420,afii10035:421,afii10036:422,afii10037:423,afii10038:424,afii10039:425,afii10040:426,afii10041:427,afii10042:428,afii10043:429,afii10044:42a,afii10045:42b,afii10046:42c,afii10047:42d,afii10048:42e,afii10049:42f,afii10050:490,afii10051:402,afii10052:403,afii10053:404,afii10054:405,afii10055:406,afii10056:407,afii10057:408,afii10058:409,afii10059:40a,afii10060:40b,afii10061:40c,afii10062:40e,afii10063:f6c4,afii10064:f6c5,afii10065:430,afii10066:431,afii10067:432,afii10068:433,afii10069:434,afii10070:435,afii10071:451,afii10072:436,afii10073:437,afii10074:438,afii10075:439,afii10076:43a,afii10077:43b,afii10078:43c,afii10079:43d,afii10080:43e,afii10081:43f,afii10082:440,afii10083:441,afii10084:442,afii10085:443,afii10086:444,afii10087:445,afii10088:446,afii10089:447,afii10090:448,afii10091:449,afii10092:44a,afii10093:44b,afii10094:44c,afii10095:44d,afii10096:44e,afii10097:44f,afii10098:491,afii10099:452,afii10100:453,afii10101:454,afii10102:455,afii10103:456,afii10104:457,afii10105:458,afii10106:459,afii10107:45a,afii10108:45b,afii10109:45c,afii10110:45e,afii10145:40f,afii10146:462,afii10147:472,afii10148:474,afii10192:f6c6,afii10193:45f,afii10194:463,afii10195:473,afii10196:475,afii10831:f6c7,afii10832:f6c8,afii10846:4d9,afii299:200e,afii300:200f,afii301:200d,afii57381:66a,afii57388:60c,afii57392:660,afii57393:661,afii57394:662,afii57395:663,afii57396:664,afii57397:665,afii57398:666,afii57399:667,afii57400:668,afii57401:669,afii57403:61b,afii57407:61f,afii57409:621,afii57410:622,afii57411:623,afii57412:624,afii57413:625,afii57414:626,afii57415:627,afii57416:628,afii57417:629,afii57418:62a,afii57419:62b,afii57420:62c,afii57421:62d,afii57422:62e,afii57423:62f,afii57424:630,afii57425:631,afii57426:632,afii57427:633,afii57428:634,afii57429:635,afii57430:636,afii57431:637,afii57432:638,afii57433:639,afii57434:63a,afii57440:640,afii57441:641,afii57442:642,afii57443:643,afii57444:644,afii57445:645,afii57446:646,afii57448:648,afii57449:649,afii57450:64a,afii57451:64b,afii57452:64c,afii57453:64d,afii57454:64e,afii57455:64f,afii57456:650,afii57457:651,afii57458:652,afii57470:647,afii57505:6a4,afii57506:67e,afii57507:686,afii57508:698,afii57509:6af,afii57511:679,afii57512:688,afii57513:691,afii57514:6ba,afii57519:6d2,afii57534:6d5,afii57636:20aa,afii57645:5be,afii57658:5c3,afii57664:5d0,afii57665:5d1,afii57666:5d2,afii57667:5d3,afii57668:5d4,afii57669:5d5,afii57670:5d6,afii57671:5d7,afii57672:5d8,afii57673:5d9,afii57674:5da,afii57675:5db,afii57676:5dc,afii57677:5dd,afii57678:5de,afii57679:5df,afii57680:5e0,afii57681:5e1,afii57682:5e2,afii57683:5e3,afii57684:5e4,afii57685:5e5,afii57686:5e6,afii57687:5e7,afii57688:5e8,afii57689:5e9,afii57690:5ea,afii57694:fb2a,afii57695:fb2b,afii57700:fb4b,afii57705:fb1f,afii57716:5f0,afii57717:5f1,afii57718:5f2,afii57723:fb35,afii57793:5b4,afii57794:5b5,afii57795:5b6,afii57796:5bb,afii57797:5b8,afii57798:5b7,afii57799:5b0,afii57800:5b2,afii57801:5b1,afii57802:5b3,afii57803:5c2,afii57804:5c1,afii57806:5b9,afii57807:5bc,afii57839:5bd,afii57841:5bf,afii57842:5c0,afii57929:2bc,afii61248:2105,afii61289:2113,afii61352:2116,afii61573:202c,afii61574:202d,afii61575:202e,afii61664:200c,afii63167:66d,afii64937:2bd,agrave:e0,agujarati:a85,agurmukhi:a05,ahiragana:3042,ahookabove:1ea3,aibengali:990,aibopomofo:311e,aideva:910,aiecyrillic:4d5,aigujarati:a90,aigurmukhi:a10,aimatragurmukhi:a48,ainarabic:639,ainfinalarabic:feca,aininitialarabic:fecb,ainmedialarabic:fecc,ainvertedbreve:203,aivowelsignbengali:9c8,aivowelsigndeva:948,aivowelsigngujarati:ac8,akatakana:30a2,akatakanahalfwidth:ff71,akorean:314f,alef:5d0,alefarabic:627,alefdageshhebrew:fb30,aleffinalarabic:fe8e,alefhamzaabovearabic:623,alefhamzaabovefinalarabic:fe84,alefhamzabelowarabic:625,alefhamzabelowfinalarabic:fe88,alefhebrew:5d0,aleflamedhebrew:fb4f,alefmaddaabovearabic:622,alefmaddaabovefinalarabic:fe82,alefmaksuraarabic:649,alefmaksurafinalarabic:fef0,alefmaksurainitialarabic:fef3,alefmaksuramedialarabic:fef4,alefpatahhebrew:fb2e,alefqamatshebrew:fb2f,aleph:2135,allequal:224c,alpha:3b1,alphatonos:3ac,amacron:101,amonospace:ff41,ampersand:26,ampersandmonospace:ff06,ampersandsmall:f726,amsquare:33c2,anbopomofo:3122,angbopomofo:3124,angkhankhuthai:e5a,angle:2220,anglebracketleft:3008,anglebracketleftvertical:fe3f,anglebracketright:3009,anglebracketrightvertical:fe40,angleleft:2329,angleright:232a,angstrom:212b,anoteleia:387,anudattadeva:952,anusvarabengali:982,anusvaradeva:902,anusvaragujarati:a82,aogonek:105,apaatosquare:3300,aparen:249c,apostrophearmenian:55a,apostrophemod:2bc,apple:f8ff,approaches:2250,approxequal:2248,approxequalorimage:2252,approximatelyequal:2245,araeaekorean:318e,araeakorean:318d,arc:2312,arighthalfring:1e9a,aring:e5,aringacute:1fb,aringbelow:1e01,arrowboth:2194,arrowdashdown:21e3,arrowdashleft:21e0,arrowdashright:21e2,arrowdashup:21e1,arrowdblboth:21d4,arrowdbldown:21d3,arrowdblleft:21d0,arrowdblright:21d2,arrowdblup:21d1,arrowdown:2193,arrowdownleft:2199,arrowdownright:2198,arrowdownwhite:21e9,arrowheaddownmod:2c5,arrowheadleftmod:2c2,arrowheadrightmod:2c3,arrowheadupmod:2c4,arrowhorizex:f8e7,arrowleft:2190,arrowleftdbl:21d0,arrowleftdblstroke:21cd,arrowleftoverright:21c6,arrowleftwhite:21e6,arrowright:2192,arrowrightdblstroke:21cf,arrowrightheavy:279e,arrowrightoverleft:21c4,arrowrightwhite:21e8,arrowtableft:21e4,arrowtabright:21e5,arrowup:2191,arrowupdn:2195,arrowupdnbse:21a8,arrowupdownbase:21a8,arrowupleft:2196,arrowupleftofdown:21c5,arrowupright:2197,arrowupwhite:21e7,arrowvertex:f8e6,asciicircum:5e,asciicircummonospace:ff3e,asciitilde:7e,asciitildemonospace:ff5e,ascript:251,ascriptturned:252,asmallhiragana:3041,asmallkatakana:30a1,asmallkatakanahalfwidth:ff67,asterisk:2a,asteriskaltonearabic:66d,asteriskarabic:66d,asteriskmath:2217,asteriskmonospace:ff0a,asterisksmall:fe61,asterism:2042,asuperior:f6e9,asymptoticallyequal:2243,at:40,atilde:e3,atmonospace:ff20,atsmall:fe6b,aturned:250,aubengali:994,aubopomofo:3120,audeva:914,augujarati:a94,augurmukhi:a14,aulengthmarkbengali:9d7,aumatragurmukhi:a4c,auvowelsignbengali:9cc,auvowelsigndeva:94c,auvowelsigngujarati:acc,avagrahadeva:93d,aybarmenian:561,ayin:5e2,ayinaltonehebrew:fb20,ayinhebrew:5e2,b:62,babengali:9ac,backslash:5c,backslashmonospace:ff3c,badeva:92c,bagujarati:aac,bagurmukhi:a2c,bahiragana:3070,bahtthai:e3f,bakatakana:30d0,bar:7c,barmonospace:ff5c,bbopomofo:3105,bcircle:24d1,bdotaccent:1e03,bdotbelow:1e05,beamedsixteenthnotes:266c,because:2235,becyrillic:431,beharabic:628,behfinalarabic:fe90,behinitialarabic:fe91,behiragana:3079,behmedialarabic:fe92,behmeeminitialarabic:fc9f,behmeemisolatedarabic:fc08,behnoonfinalarabic:fc6d,bekatakana:30d9,benarmenian:562,bet:5d1,beta:3b2,betasymbolgreek:3d0,betdagesh:fb31,betdageshhebrew:fb31,bethebrew:5d1,betrafehebrew:fb4c,bhabengali:9ad,bhadeva:92d,bhagujarati:aad,bhagurmukhi:a2d,bhook:253,bihiragana:3073,bikatakana:30d3,bilabialclick:298,bindigurmukhi:a02,birusquare:3331,blackcircle:25cf,blackdiamond:25c6,blackdownpointingtriangle:25bc,blackleftpointingpointer:25c4,blackleftpointingtriangle:25c0,blacklenticularbracketleft:3010,blacklenticularbracketleftvertical:fe3b,blacklenticularbracketright:3011,blacklenticularbracketrightvertical:fe3c,blacklowerlefttriangle:25e3,blacklowerrighttriangle:25e2,blackrectangle:25ac,blackrightpointingpointer:25ba,blackrightpointingtriangle:25b6,blacksmallsquare:25aa,blacksmilingface:263b,blacksquare:25a0,blackstar:2605,blackupperlefttriangle:25e4,blackupperrighttriangle:25e5,blackuppointingsmalltriangle:25b4,blackuppointingtriangle:25b2,blank:2423,blinebelow:1e07,block:2588,bmonospace:ff42,bobaimaithai:e1a,bohiragana:307c,bokatakana:30dc,bparen:249d,bqsquare:33c3,braceex:f8f4,braceleft:7b,braceleftbt:f8f3,braceleftmid:f8f2,braceleftmonospace:ff5b,braceleftsmall:fe5b,bracelefttp:f8f1,braceleftvertical:fe37,braceright:7d,bracerightbt:f8fe,bracerightmid:f8fd,bracerightmonospace:ff5d,bracerightsmall:fe5c,bracerighttp:f8fc,bracerightvertical:fe38,bracketleft:5b,bracketleftbt:f8f0,bracketleftex:f8ef,bracketleftmonospace:ff3b,bracketlefttp:f8ee,bracketright:5d,bracketrightbt:f8fb,bracketrightex:f8fa,bracketrightmonospace:ff3d,bracketrighttp:f8f9,breve:2d8,brevebelowcmb:32e,brevecmb:306,breveinvertedbelowcmb:32f,breveinvertedcmb:311,breveinverteddoublecmb:361,bridgebelowcmb:32a,bridgeinvertedbelowcmb:33a,brokenbar:a6,bstroke:180,bsuperior:f6ea,btopbar:183,buhiragana:3076,bukatakana:30d6,bullet:2022,bulletinverse:25d8,bulletoperator:2219,bullseye:25ce,c:63,caarmenian:56e,cabengali:99a,cacute:107,cadeva:91a,cagujarati:a9a,cagurmukhi:a1a,calsquare:3388,candrabindubengali:981,candrabinducmb:310,candrabindudeva:901,candrabindugujarati:a81,capslock:21ea,careof:2105,caron:2c7,caronbelowcmb:32c,caroncmb:30c,carriagereturn:21b5,cbopomofo:3118,ccaron:10d,ccedilla:e7,ccedillaacute:1e09,ccircle:24d2,ccircumflex:109,ccurl:255,cdot:10b,cdotaccent:10b,cdsquare:33c5,cedilla:b8,cedillacmb:327,cent:a2,centigrade:2103,centinferior:f6df,centmonospace:ffe0,centoldstyle:f7a2,centsuperior:f6e0,chaarmenian:579,chabengali:99b,chadeva:91b,chagujarati:a9b,chagurmukhi:a1b,chbopomofo:3114,cheabkhasiancyrillic:4bd,checkmark:2713,checyrillic:447,chedescenderabkhasiancyrillic:4bf,chedescendercyrillic:4b7,chedieresiscyrillic:4f5,cheharmenian:573,chekhakassiancyrillic:4cc,cheverticalstrokecyrillic:4b9,chi:3c7,chieuchacirclekorean:3277,chieuchaparenkorean:3217,chieuchcirclekorean:3269,chieuchkorean:314a,chieuchparenkorean:3209,chochangthai:e0a,chochanthai:e08,chochingthai:e09,chochoethai:e0c,chook:188,cieucacirclekorean:3276,cieucaparenkorean:3216,cieuccirclekorean:3268,cieuckorean:3148,cieucparenkorean:3208,cieucuparenkorean:321c,circle:25cb,circlemultiply:2297,circleot:2299,circleplus:2295,circlepostalmark:3036,circlewithlefthalfblack:25d0,circlewithrighthalfblack:25d1,circumflex:2c6,circumflexbelowcmb:32d,circumflexcmb:302,clear:2327,clickalveolar:1c2,clickdental:1c0,clicklateral:1c1,clickretroflex:1c3,club:2663,clubsuitblack:2663,clubsuitwhite:2667,cmcubedsquare:33a4,cmonospace:ff43,cmsquaredsquare:33a0,coarmenian:581,colon:3a,colonmonetary:20a1,colonmonospace:ff1a,colonsign:20a1,colonsmall:fe55,colontriangularhalfmod:2d1,colontriangularmod:2d0,comma:2c,commaabovecmb:313,commaaboverightcmb:315,commaaccent:f6c3,commaarabic:60c,commaarmenian:55d,commainferior:f6e1,commamonospace:ff0c,commareversedabovecmb:314,commareversedmod:2bd,commasmall:fe50,commasuperior:f6e2,commaturnedabovecmb:312,commaturnedmod:2bb,compass:263c,congruent:2245,contourintegral:222e,control:2303,controlACK:6,controlBEL:7,controlBS:8,controlCAN:18,controlCR:d,controlDC1:11,controlDC2:12,controlDC3:13,controlDC4:14,controlDEL:7f,controlDLE:10,controlEM:19,controlENQ:5,controlEOT:4,controlESC:1b,controlETB:17,controlETX:3,controlFF:c,controlFS:1c,controlGS:1d,controlHT:9,controlLF:a,controlNAK:15,controlRS:1e,controlSI:f,controlSO:e,controlSOT:2,controlSTX:1,controlSUB:1a,controlSYN:16,controlUS:1f,controlVT:b,copyright:a9,copyrightsans:f8e9,copyrightserif:f6d9,cornerbracketleft:300c,cornerbracketlefthalfwidth:ff62,cornerbracketleftvertical:fe41,cornerbracketright:300d,cornerbracketrighthalfwidth:ff63,cornerbracketrightvertical:fe42,corporationsquare:337f,cosquare:33c7,coverkgsquare:33c6,cparen:249e,cruzeiro:20a2,cstretched:297,curlyand:22cf,curlyor:22ce,currency:a4,cyrBreve:f6d1,cyrFlex:f6d2,cyrbreve:f6d4,cyrflex:f6d5,d:64,daarmenian:564,dabengali:9a6,dadarabic:636,dadeva:926,dadfinalarabic:febe,dadinitialarabic:febf,dadmedialarabic:fec0,dagesh:5bc,dageshhebrew:5bc,dagger:2020,daggerdbl:2021,dagujarati:aa6,dagurmukhi:a26,dahiragana:3060,dakatakana:30c0,dalarabic:62f,dalet:5d3,daletdagesh:fb33,daletdageshhebrew:fb33,dalethebrew:5d3,dalfinalarabic:feaa,dammaarabic:64f,dammalowarabic:64f,dammatanaltonearabic:64c,dammatanarabic:64c,danda:964,dargahebrew:5a7,dargalefthebrew:5a7,dasiapneumatacyrilliccmb:485,dblGrave:f6d3,dblanglebracketleft:300a,dblanglebracketleftvertical:fe3d,dblanglebracketright:300b,dblanglebracketrightvertical:fe3e,dblarchinvertedbelowcmb:32b,dblarrowleft:21d4,dblarrowright:21d2,dbldanda:965,dblgrave:f6d6,dblgravecmb:30f,dblintegral:222c,dbllowline:2017,dbllowlinecmb:333,dbloverlinecmb:33f,dblprimemod:2ba,dblverticalbar:2016,dblverticallineabovecmb:30e,dbopomofo:3109,dbsquare:33c8,dcaron:10f,dcedilla:1e11,dcircle:24d3,dcircumflexbelow:1e13,dcroat:111,ddabengali:9a1,ddadeva:921,ddagujarati:aa1,ddagurmukhi:a21,ddalarabic:688,ddalfinalarabic:fb89,dddhadeva:95c,ddhabengali:9a2,ddhadeva:922,ddhagujarati:aa2,ddhagurmukhi:a22,ddotaccent:1e0b,ddotbelow:1e0d,decimalseparatorarabic:66b,decimalseparatorpersian:66b,decyrillic:434,degree:b0,dehihebrew:5ad,dehiragana:3067,deicoptic:3ef,dekatakana:30c7,deleteleft:232b,deleteright:2326,delta:3b4,deltaturned:18d,denominatorminusonenumeratorbengali:9f8,dezh:2a4,dhabengali:9a7,dhadeva:927,dhagujarati:aa7,dhagurmukhi:a27,dhook:257,dialytikatonos:385,dialytikatonoscmb:344,diamond:2666,diamondsuitwhite:2662,dieresis:a8,dieresisacute:f6d7,dieresisbelowcmb:324,dieresiscmb:308,dieresisgrave:f6d8,dieresistonos:385,dihiragana:3062,dikatakana:30c2,dittomark:3003,divide:f7,divides:2223,divisionslash:2215,djecyrillic:452,dkshade:2593,dlinebelow:1e0f,dlsquare:3397,dmacron:111,dmonospace:ff44,dnblock:2584,dochadathai:e0e,dodekthai:e14,dohiragana:3069,dokatakana:30c9,dollar:24,dollarinferior:f6e3,dollarmonospace:ff04,dollaroldstyle:f724,dollarsmall:fe69,dollarsuperior:f6e4,dong:20ab,dorusquare:3326,dotaccent:2d9,dotaccentcmb:307,dotbelowcmb:323,dotbelowcomb:323,dotkatakana:30fb,dotlessi:131,dotlessj:f6be,dotlessjstrokehook:284,dotmath:22c5,dottedcircle:25cc,doubleyodpatah:fb1f,doubleyodpatahhebrew:fb1f,downtackbelowcmb:31e,downtackmod:2d5,dparen:249f,dsuperior:f6eb,dtail:256,dtopbar:18c,duhiragana:3065,dukatakana:30c5,dz:1f3,dzaltone:2a3,dzcaron:1c6,dzcurl:2a5,dzeabkhasiancyrillic:4e1,dzecyrillic:455,dzhecyrillic:45f,e:65,eacute:e9,earth:2641,ebengali:98f,ebopomofo:311c,ebreve:115,ecandradeva:90d,ecandragujarati:a8d,ecandravowelsigndeva:945,ecandravowelsigngujarati:ac5,ecaron:11b,ecedillabreve:1e1d,echarmenian:565,echyiwnarmenian:587,ecircle:24d4,ecircumflex:ea,ecircumflexacute:1ebf,ecircumflexbelow:1e19,ecircumflexdotbelow:1ec7,ecircumflexgrave:1ec1,ecircumflexhookabove:1ec3,ecircumflextilde:1ec5,ecyrillic:454,edblgrave:205,edeva:90f,edieresis:eb,edot:117,edotaccent:117,edotbelow:1eb9,eegurmukhi:a0f,eematragurmukhi:a47,efcyrillic:444,egrave:e8,egujarati:a8f,eharmenian:567,ehbopomofo:311d,ehiragana:3048,ehookabove:1ebb,eibopomofo:311f,eight:38,eightarabic:668,eightbengali:9ee,eightcircle:2467,eightcircleinversesansserif:2791,eightdeva:96e,eighteencircle:2471,eighteenparen:2485,eighteenperiod:2499,eightgujarati:aee,eightgurmukhi:a6e,eighthackarabic:668,eighthangzhou:3028,eighthnotebeamed:266b,eightideographicparen:3227,eightinferior:2088,eightmonospace:ff18,eightoldstyle:f738,eightparen:247b,eightperiod:248f,eightpersian:6f8,eightroman:2177,eightsuperior:2078,eightthai:e58,einvertedbreve:207,eiotifiedcyrillic:465,ekatakana:30a8,ekatakanahalfwidth:ff74,ekonkargurmukhi:a74,ekorean:3154,elcyrillic:43b,element:2208,elevencircle:246a,elevenparen:247e,elevenperiod:2492,elevenroman:217a,ellipsis:2026,ellipsisvertical:22ee,emacron:113,emacronacute:1e17,emacrongrave:1e15,emcyrillic:43c,emdash:2014,emdashvertical:fe31,emonospace:ff45,emphasismarkarmenian:55b,emptyset:2205,enbopomofo:3123,encyrillic:43d,endash:2013,endashvertical:fe32,endescendercyrillic:4a3,eng:14b,engbopomofo:3125,enghecyrillic:4a5,enhookcyrillic:4c8,enspace:2002,eogonek:119,eokorean:3153,eopen:25b,eopenclosed:29a,eopenreversed:25c,eopenreversedclosed:25e,eopenreversedhook:25d,eparen:24a0,epsilon:3b5,epsilontonos:3ad,equal:3d,equalmonospace:ff1d,equalsmall:fe66,equalsuperior:207c,equivalence:2261,erbopomofo:3126,ercyrillic:440,ereversed:258,ereversedcyrillic:44d,escyrillic:441,esdescendercyrillic:4ab,esh:283,eshcurl:286,eshortdeva:90e,eshortvowelsigndeva:946,eshreversedloop:1aa,eshsquatreversed:285,esmallhiragana:3047,esmallkatakana:30a7,esmallkatakanahalfwidth:ff6a,estimated:212e,esuperior:f6ec,eta:3b7,etarmenian:568,etatonos:3ae,eth:f0,etilde:1ebd,etildebelow:1e1b,etnahtafoukhhebrew:591,etnahtafoukhlefthebrew:591,etnahtahebrew:591,etnahtalefthebrew:591,eturned:1dd,eukorean:3161,euro:20ac,evowelsignbengali:9c7,evowelsigndeva:947,evowelsigngujarati:ac7,exclam:21,exclamarmenian:55c,exclamdbl:203c,exclamdown:a1,exclamdownsmall:f7a1,exclammonospace:ff01,exclamsmall:f721,existential:2203,ezh:292,ezhcaron:1ef,ezhcurl:293,ezhreversed:1b9,ezhtail:1ba,f:66,fadeva:95e,fagurmukhi:a5e,fahrenheit:2109,fathaarabic:64e,fathalowarabic:64e,fathatanarabic:64b,fbopomofo:3108,fcircle:24d5,fdotaccent:1e1f,feharabic:641,feharmenian:586,fehfinalarabic:fed2,fehinitialarabic:fed3,fehmedialarabic:fed4,feicoptic:3e5,female:2640,ff:fb00,ffi:fb03,ffl:fb04,fi:fb01,fifteencircle:246e,fifteenparen:2482,fifteenperiod:2496,figuredash:2012,filledbox:25a0,filledrect:25ac,finalkaf:5da,finalkafdagesh:fb3a,finalkafdageshhebrew:fb3a,finalkafhebrew:5da,finalmem:5dd,finalmemhebrew:5dd,finalnun:5df,finalnunhebrew:5df,finalpe:5e3,finalpehebrew:5e3,finaltsadi:5e5,finaltsadihebrew:5e5,firsttonechinese:2c9,fisheye:25c9,fitacyrillic:473,five:35,fivearabic:665,fivebengali:9eb,fivecircle:2464,fivecircleinversesansserif:278e,fivedeva:96b,fiveeighths:215d,fivegujarati:aeb,fivegurmukhi:a6b,fivehackarabic:665,fivehangzhou:3025,fiveideographicparen:3224,fiveinferior:2085,fivemonospace:ff15,fiveoldstyle:f735,fiveparen:2478,fiveperiod:248c,fivepersian:6f5,fiveroman:2174,fivesuperior:2075,fivethai:e55,fl:fb02,florin:192,fmonospace:ff46,fmsquare:3399,fofanthai:e1f,fofathai:e1d,fongmanthai:e4f,forall:2200,four:34,fourarabic:664,fourbengali:9ea,fourcircle:2463,fourcircleinversesansserif:278d,fourdeva:96a,fourgujarati:aea,fourgurmukhi:a6a,fourhackarabic:664,fourhangzhou:3024,fourideographicparen:3223,fourinferior:2084,fourmonospace:ff14,fournumeratorbengali:9f7,fouroldstyle:f734,fourparen:2477,fourperiod:248b,fourpersian:6f4,fourroman:2173,foursuperior:2074,fourteencircle:246d,fourteenparen:2481,fourteenperiod:2495,fourthai:e54,fourthtonechinese:2cb,fparen:24a1,fraction:2044,franc:20a3,g:67,gabengali:997,gacute:1f5,gadeva:917,gafarabic:6af,gaffinalarabic:fb93,gafinitialarabic:fb94,gafmedialarabic:fb95,gagujarati:a97,gagurmukhi:a17,gahiragana:304c,gakatakana:30ac,gamma:3b3,gammalatinsmall:263,gammasuperior:2e0,gangiacoptic:3eb,gbopomofo:310d,gbreve:11f,gcaron:1e7,gcedilla:123,gcircle:24d6,gcircumflex:11d,gcommaaccent:123,gdot:121,gdotaccent:121,gecyrillic:433,gehiragana:3052,gekatakana:30b2,geometricallyequal:2251,gereshaccenthebrew:59c,gereshhebrew:5f3,gereshmuqdamhebrew:59d,germandbls:df,gershayimaccenthebrew:59e,gershayimhebrew:5f4,getamark:3013,ghabengali:998,ghadarmenian:572,ghadeva:918,ghagujarati:a98,ghagurmukhi:a18,ghainarabic:63a,ghainfinalarabic:fece,ghaininitialarabic:fecf,ghainmedialarabic:fed0,ghemiddlehookcyrillic:495,ghestrokecyrillic:493,gheupturncyrillic:491,ghhadeva:95a,ghhagurmukhi:a5a,ghook:260,ghzsquare:3393,gihiragana:304e,gikatakana:30ae,gimarmenian:563,gimel:5d2,gimeldagesh:fb32,gimeldageshhebrew:fb32,gimelhebrew:5d2,gjecyrillic:453,glottalinvertedstroke:1be,glottalstop:294,glottalstopinverted:296,glottalstopmod:2c0,glottalstopreversed:295,glottalstopreversedmod:2c1,glottalstopreversedsuperior:2e4,glottalstopstroke:2a1,glottalstopstrokereversed:2a2,gmacron:1e21,gmonospace:ff47,gohiragana:3054,gokatakana:30b4,gparen:24a2,gpasquare:33ac,gradient:2207,grave:60,gravebelowcmb:316,gravecmb:300,gravecomb:300,gravedeva:953,gravelowmod:2ce,gravemonospace:ff40,gravetonecmb:340,greater:3e,greaterequal:2265,greaterequalorless:22db,greatermonospace:ff1e,greaterorequivalent:2273,greaterorless:2277,greateroverequal:2267,greatersmall:fe65,gscript:261,gstroke:1e5,guhiragana:3050,guillemotleft:ab,guillemotright:bb,guilsinglleft:2039,guilsinglright:203a,gukatakana:30b0,guramusquare:3318,gysquare:33c9,h:68,haabkhasiancyrillic:4a9,haaltonearabic:6c1,habengali:9b9,hadescendercyrillic:4b3,hadeva:939,hagujarati:ab9,hagurmukhi:a39,haharabic:62d,hahfinalarabic:fea2,hahinitialarabic:fea3,hahiragana:306f,hahmedialarabic:fea4,haitusquare:332a,hakatakana:30cf,hakatakanahalfwidth:ff8a,halantgurmukhi:a4d,hamzaarabic:621,hamzalowarabic:621,hangulfiller:3164,hardsigncyrillic:44a,harpoonleftbarbup:21bc,harpoonrightbarbup:21c0,hasquare:33ca,hatafpatah:5b2,hatafpatah16:5b2,hatafpatah23:5b2,hatafpatah2f:5b2,hatafpatahhebrew:5b2,hatafpatahnarrowhebrew:5b2,hatafpatahquarterhebrew:5b2,hatafpatahwidehebrew:5b2,hatafqamats:5b3,hatafqamats1b:5b3,hatafqamats28:5b3,hatafqamats34:5b3,hatafqamatshebrew:5b3,hatafqamatsnarrowhebrew:5b3,hatafqamatsquarterhebrew:5b3,hatafqamatswidehebrew:5b3,hatafsegol:5b1,hatafsegol17:5b1,hatafsegol24:5b1,hatafsegol30:5b1,hatafsegolhebrew:5b1,hatafsegolnarrowhebrew:5b1,hatafsegolquarterhebrew:5b1,hatafsegolwidehebrew:5b1,hbar:127,hbopomofo:310f,hbrevebelow:1e2b,hcedilla:1e29,hcircle:24d7,hcircumflex:125,hdieresis:1e27,hdotaccent:1e23,hdotbelow:1e25,he:5d4,heart:2665,heartsuitblack:2665,heartsuitwhite:2661,hedagesh:fb34,hedageshhebrew:fb34,hehaltonearabic:6c1,heharabic:647,hehebrew:5d4,hehfinalaltonearabic:fba7,hehfinalalttwoarabic:feea,hehfinalarabic:feea,hehhamzaabovefinalarabic:fba5,hehhamzaaboveisolatedarabic:fba4,hehinitialaltonearabic:fba8,hehinitialarabic:feeb,hehiragana:3078,hehmedialaltonearabic:fba9,hehmedialarabic:feec,heiseierasquare:337b,hekatakana:30d8,hekatakanahalfwidth:ff8d,hekutaarusquare:3336,henghook:267,herutusquare:3339,het:5d7,hethebrew:5d7,hhook:266,hhooksuperior:2b1,hieuhacirclekorean:327b,hieuhaparenkorean:321b,hieuhcirclekorean:326d,hieuhkorean:314e,hieuhparenkorean:320d,hihiragana:3072,hikatakana:30d2,hikatakanahalfwidth:ff8b,hiriq:5b4,hiriq14:5b4,hiriq21:5b4,hiriq2d:5b4,hiriqhebrew:5b4,hiriqnarrowhebrew:5b4,hiriqquarterhebrew:5b4,hiriqwidehebrew:5b4,hlinebelow:1e96,hmonospace:ff48,hoarmenian:570,hohipthai:e2b,hohiragana:307b,hokatakana:30db,hokatakanahalfwidth:ff8e,holam:5b9,holam19:5b9,holam26:5b9,holam32:5b9,holamhebrew:5b9,holamnarrowhebrew:5b9,holamquarterhebrew:5b9,holamwidehebrew:5b9,honokhukthai:e2e,hookabovecomb:309,hookcmb:309,hookpalatalizedbelowcmb:321,hookretroflexbelowcmb:322,hoonsquare:3342,horicoptic:3e9,horizontalbar:2015,horncmb:31b,hotsprings:2668,house:2302,hparen:24a3,hsuperior:2b0,hturned:265,huhiragana:3075,huiitosquare:3333,hukatakana:30d5,hukatakanahalfwidth:ff8c,hungarumlaut:2dd,hungarumlautcmb:30b,hv:195,hyphen:2d,hypheninferior:f6e5,hyphenmonospace:ff0d,hyphensmall:fe63,hyphensuperior:f6e6,hyphentwo:2010,i:69,iacute:ed,iacyrillic:44f,ibengali:987,ibopomofo:3127,ibreve:12d,icaron:1d0,icircle:24d8,icircumflex:ee,icyrillic:456,idblgrave:209,ideographearthcircle:328f,ideographfirecircle:328b,ideographicallianceparen:323f,ideographiccallparen:323a,ideographiccentrecircle:32a5,ideographicclose:3006,ideographiccomma:3001,ideographiccommaleft:ff64,ideographiccongratulationparen:3237,ideographiccorrectcircle:32a3,ideographicearthparen:322f,ideographicenterpriseparen:323d,ideographicexcellentcircle:329d,ideographicfestivalparen:3240,ideographicfinancialcircle:3296,ideographicfinancialparen:3236,ideographicfireparen:322b,ideographichaveparen:3232,ideographichighcircle:32a4,ideographiciterationmark:3005,ideographiclaborcircle:3298,ideographiclaborparen:3238,ideographicleftcircle:32a7,ideographiclowcircle:32a6,ideographicmedicinecircle:32a9,ideographicmetalparen:322e,ideographicmoonparen:322a,ideographicnameparen:3234,ideographicperiod:3002,ideographicprintcircle:329e,ideographicreachparen:3243,ideographicrepresentparen:3239,ideographicresourceparen:323e,ideographicrightcircle:32a8,ideographicsecretcircle:3299,ideographicselfparen:3242,ideographicsocietyparen:3233,ideographicspace:3000,ideographicspecialparen:3235,ideographicstockparen:3231,ideographicstudyparen:323b,ideographicsunparen:3230,ideographicsuperviseparen:323c,ideographicwaterparen:322c,ideographicwoodparen:322d,ideographiczero:3007,ideographmetalcircle:328e,ideographmooncircle:328a,ideographnamecircle:3294,ideographsuncircle:3290,ideographwatercircle:328c,ideographwoodcircle:328d,ideva:907,idieresis:ef,idieresisacute:1e2f,idieresiscyrillic:4e5,idotbelow:1ecb,iebrevecyrillic:4d7,iecyrillic:435,ieungacirclekorean:3275,ieungaparenkorean:3215,ieungcirclekorean:3267,ieungkorean:3147,ieungparenkorean:3207,igrave:ec,igujarati:a87,igurmukhi:a07,ihiragana:3044,ihookabove:1ec9,iibengali:988,iicyrillic:438,iideva:908,iigujarati:a88,iigurmukhi:a08,iimatragurmukhi:a40,iinvertedbreve:20b,iishortcyrillic:439,iivowelsignbengali:9c0,iivowelsigndeva:940,iivowelsigngujarati:ac0,ij:133,ikatakana:30a4,ikatakanahalfwidth:ff72,ikorean:3163,ilde:2dc,iluyhebrew:5ac,imacron:12b,imacroncyrillic:4e3,imageorapproximatelyequal:2253,imatragurmukhi:a3f,imonospace:ff49,increment:2206,infinity:221e,iniarmenian:56b,integral:222b,integralbottom:2321,integralbt:2321,integralex:f8f5,integraltop:2320,integraltp:2320,intersection:2229,intisquare:3305,invbullet:25d8,invcircle:25d9,invsmileface:263b,iocyrillic:451,iogonek:12f,iota:3b9,iotadieresis:3ca,iotadieresistonos:390,iotalatin:269,iotatonos:3af,iparen:24a4,irigurmukhi:a72,ismallhiragana:3043,ismallkatakana:30a3,ismallkatakanahalfwidth:ff68,issharbengali:9fa,istroke:268,isuperior:f6ed,iterationhiragana:309d,iterationkatakana:30fd,itilde:129,itildebelow:1e2d,iubopomofo:3129,iucyrillic:44e,ivowelsignbengali:9bf,ivowelsigndeva:93f,ivowelsigngujarati:abf,izhitsacyrillic:475,izhitsadblgravecyrillic:477,j:6a,jaarmenian:571,jabengali:99c,jadeva:91c,jagujarati:a9c,jagurmukhi:a1c,jbopomofo:3110,jcaron:1f0,jcircle:24d9,jcircumflex:135,jcrossedtail:29d,jdotlessstroke:25f,jecyrillic:458,jeemarabic:62c,jeemfinalarabic:fe9e,jeeminitialarabic:fe9f,jeemmedialarabic:fea0,jeharabic:698,jehfinalarabic:fb8b,jhabengali:99d,jhadeva:91d,jhagujarati:a9d,jhagurmukhi:a1d,jheharmenian:57b,jis:3004,jmonospace:ff4a,jparen:24a5,jsuperior:2b2,k:6b,kabashkircyrillic:4a1,kabengali:995,kacute:1e31,kacyrillic:43a,kadescendercyrillic:49b,kadeva:915,kaf:5db,kafarabic:643,kafdagesh:fb3b,kafdageshhebrew:fb3b,kaffinalarabic:feda,kafhebrew:5db,kafinitialarabic:fedb,kafmedialarabic:fedc,kafrafehebrew:fb4d,kagujarati:a95,kagurmukhi:a15,kahiragana:304b,kahookcyrillic:4c4,kakatakana:30ab,kakatakanahalfwidth:ff76,kappa:3ba,kappasymbolgreek:3f0,kapyeounmieumkorean:3171,kapyeounphieuphkorean:3184,kapyeounpieupkorean:3178,kapyeounssangpieupkorean:3179,karoriisquare:330d,kashidaautoarabic:640,kashidaautonosidebearingarabic:640,kasmallkatakana:30f5,kasquare:3384,kasraarabic:650,kasratanarabic:64d,kastrokecyrillic:49f,katahiraprolongmarkhalfwidth:ff70,kaverticalstrokecyrillic:49d,kbopomofo:310e,kcalsquare:3389,kcaron:1e9,kcedilla:137,kcircle:24da,kcommaaccent:137,kdotbelow:1e33,keharmenian:584,kehiragana:3051,kekatakana:30b1,kekatakanahalfwidth:ff79,kenarmenian:56f,kesmallkatakana:30f6,kgreenlandic:138,khabengali:996,khacyrillic:445,khadeva:916,khagujarati:a96,khagurmukhi:a16,khaharabic:62e,khahfinalarabic:fea6,khahinitialarabic:fea7,khahmedialarabic:fea8,kheicoptic:3e7,khhadeva:959,khhagurmukhi:a59,khieukhacirclekorean:3278,khieukhaparenkorean:3218,khieukhcirclekorean:326a,khieukhkorean:314b,khieukhparenkorean:320a,khokhaithai:e02,khokhonthai:e05,khokhuatthai:e03,khokhwaithai:e04,khomutthai:e5b,khook:199,khorakhangthai:e06,khzsquare:3391,kihiragana:304d,kikatakana:30ad,kikatakanahalfwidth:ff77,kiroguramusquare:3315,kiromeetorusquare:3316,kirosquare:3314,kiyeokacirclekorean:326e,kiyeokaparenkorean:320e,kiyeokcirclekorean:3260,kiyeokkorean:3131,kiyeokparenkorean:3200,kiyeoksioskorean:3133,kjecyrillic:45c,klinebelow:1e35,klsquare:3398,kmcubedsquare:33a6,kmonospace:ff4b,kmsquaredsquare:33a2,kohiragana:3053,kohmsquare:33c0,kokaithai:e01,kokatakana:30b3,kokatakanahalfwidth:ff7a,kooposquare:331e,koppacyrillic:481,koreanstandardsymbol:327f,koroniscmb:343,kparen:24a6,kpasquare:33aa,ksicyrillic:46f,ktsquare:33cf,kturned:29e,kuhiragana:304f,kukatakana:30af,kukatakanahalfwidth:ff78,kvsquare:33b8,kwsquare:33be,l:6c,labengali:9b2,lacute:13a,ladeva:932,lagujarati:ab2,lagurmukhi:a32,lakkhangyaothai:e45,lamaleffinalarabic:fefc,lamalefhamzaabovefinalarabic:fef8,lamalefhamzaaboveisolatedarabic:fef7,lamalefhamzabelowfinalarabic:fefa,lamalefhamzabelowisolatedarabic:fef9,lamalefisolatedarabic:fefb,lamalefmaddaabovefinalarabic:fef6,lamalefmaddaaboveisolatedarabic:fef5,lamarabic:644,lambda:3bb,lambdastroke:19b,lamed:5dc,lameddagesh:fb3c,lameddageshhebrew:fb3c,lamedhebrew:5dc,lamfinalarabic:fede,lamhahinitialarabic:fcca,laminitialarabic:fedf,lamjeeminitialarabic:fcc9,lamkhahinitialarabic:fccb,lamlamhehisolatedarabic:fdf2,lammedialarabic:fee0,lammeemhahinitialarabic:fd88,lammeeminitialarabic:fccc,largecircle:25ef,lbar:19a,lbelt:26c,lbopomofo:310c,lcaron:13e,lcedilla:13c,lcircle:24db,lcircumflexbelow:1e3d,lcommaaccent:13c,ldot:140,ldotaccent:140,ldotbelow:1e37,ldotbelowmacron:1e39,leftangleabovecmb:31a,lefttackbelowcmb:318,less:3c,lessequal:2264,lessequalorgreater:22da,lessmonospace:ff1c,lessorequivalent:2272,lessorgreater:2276,lessoverequal:2266,lesssmall:fe64,lezh:26e,lfblock:258c,lhookretroflex:26d,lira:20a4,liwnarmenian:56c,lj:1c9,ljecyrillic:459,ll:f6c0,lladeva:933,llagujarati:ab3,llinebelow:1e3b,llladeva:934,llvocalicbengali:9e1,llvocalicdeva:961,llvocalicvowelsignbengali:9e3,llvocalicvowelsigndeva:963,lmiddletilde:26b,lmonospace:ff4c,lmsquare:33d0,lochulathai:e2c,logicaland:2227,logicalnot:ac,logicalnotreversed:2310,logicalor:2228,lolingthai:e25,longs:17f,lowlinecenterline:fe4e,lowlinecmb:332,lowlinedashed:fe4d,lozenge:25ca,lparen:24a7,lslash:142,lsquare:2113,lsuperior:f6ee,ltshade:2591,luthai:e26,lvocalicbengali:98c,lvocalicdeva:90c,lvocalicvowelsignbengali:9e2,lvocalicvowelsigndeva:962,lxsquare:33d3,m:6d,mabengali:9ae,macron:af,macronbelowcmb:331,macroncmb:304,macronlowmod:2cd,macronmonospace:ffe3,macute:1e3f,madeva:92e,magujarati:aae,magurmukhi:a2e,mahapakhhebrew:5a4,mahapakhlefthebrew:5a4,mahiragana:307e,maichattawalowleftthai:f895,maichattawalowrightthai:f894,maichattawathai:e4b,maichattawaupperleftthai:f893,maieklowleftthai:f88c,maieklowrightthai:f88b,maiekthai:e48,maiekupperleftthai:f88a,maihanakatleftthai:f884,maihanakatthai:e31,maitaikhuleftthai:f889,maitaikhuthai:e47,maitholowleftthai:f88f,maitholowrightthai:f88e,maithothai:e49,maithoupperleftthai:f88d,maitrilowleftthai:f892,maitrilowrightthai:f891,maitrithai:e4a,maitriupperleftthai:f890,maiyamokthai:e46,makatakana:30de,makatakanahalfwidth:ff8f,male:2642,mansyonsquare:3347,maqafhebrew:5be,mars:2642,masoracirclehebrew:5af,masquare:3383,mbopomofo:3107,mbsquare:33d4,mcircle:24dc,mcubedsquare:33a5,mdotaccent:1e41,mdotbelow:1e43,meemarabic:645,meemfinalarabic:fee2,meeminitialarabic:fee3,meemmedialarabic:fee4,meemmeeminitialarabic:fcd1,meemmeemisolatedarabic:fc48,meetorusquare:334d,mehiragana:3081,meizierasquare:337e,mekatakana:30e1,mekatakanahalfwidth:ff92,mem:5de,memdagesh:fb3e,memdageshhebrew:fb3e,memhebrew:5de,menarmenian:574,merkhahebrew:5a5,merkhakefulahebrew:5a6,merkhakefulalefthebrew:5a6,merkhalefthebrew:5a5,mhook:271,mhzsquare:3392,middledotkatakanahalfwidth:ff65,middot:b7,mieumacirclekorean:3272,mieumaparenkorean:3212,mieumcirclekorean:3264,mieumkorean:3141,mieumpansioskorean:3170,mieumparenkorean:3204,mieumpieupkorean:316e,mieumsioskorean:316f,mihiragana:307f,mikatakana:30df,mikatakanahalfwidth:ff90,minus:2212,minusbelowcmb:320,minuscircle:2296,minusmod:2d7,minusplus:2213,minute:2032,miribaarusquare:334a,mirisquare:3349,mlonglegturned:270,mlsquare:3396,mmcubedsquare:33a3,mmonospace:ff4d,mmsquaredsquare:339f,mohiragana:3082,mohmsquare:33c1,mokatakana:30e2,mokatakanahalfwidth:ff93,molsquare:33d6,momathai:e21,moverssquare:33a7,moverssquaredsquare:33a8,mparen:24a8,mpasquare:33ab,mssquare:33b3,msuperior:f6ef,mturned:26f,mu:b5,mu1:b5,muasquare:3382,muchgreater:226b,muchless:226a,mufsquare:338c,mugreek:3bc,mugsquare:338d,muhiragana:3080,mukatakana:30e0,mukatakanahalfwidth:ff91,mulsquare:3395,multiply:d7,mumsquare:339b,munahhebrew:5a3,munahlefthebrew:5a3,musicalnote:266a,musicalnotedbl:266b,musicflatsign:266d,musicsharpsign:266f,mussquare:33b2,muvsquare:33b6,muwsquare:33bc,mvmegasquare:33b9,mvsquare:33b7,mwmegasquare:33bf,mwsquare:33bd,n:6e,nabengali:9a8,nabla:2207,nacute:144,nadeva:928,nagujarati:aa8,nagurmukhi:a28,nahiragana:306a,nakatakana:30ca,nakatakanahalfwidth:ff85,napostrophe:149,nasquare:3381,nbopomofo:310b,nbspace:a0,ncaron:148,ncedilla:146,ncircle:24dd,ncircumflexbelow:1e4b,ncommaaccent:146,ndotaccent:1e45,ndotbelow:1e47,nehiragana:306d,nekatakana:30cd,nekatakanahalfwidth:ff88,newsheqelsign:20aa,nfsquare:338b,ngabengali:999,ngadeva:919,ngagujarati:a99,ngagurmukhi:a19,ngonguthai:e07,nhiragana:3093,nhookleft:272,nhookretroflex:273,nieunacirclekorean:326f,nieunaparenkorean:320f,nieuncieuckorean:3135,nieuncirclekorean:3261,nieunhieuhkorean:3136,nieunkorean:3134,nieunpansioskorean:3168,nieunparenkorean:3201,nieunsioskorean:3167,nieuntikeutkorean:3166,nihiragana:306b,nikatakana:30cb,nikatakanahalfwidth:ff86,nikhahitleftthai:f899,nikhahitthai:e4d,nine:39,ninearabic:669,ninebengali:9ef,ninecircle:2468,ninecircleinversesansserif:2792,ninedeva:96f,ninegujarati:aef,ninegurmukhi:a6f,ninehackarabic:669,ninehangzhou:3029,nineideographicparen:3228,nineinferior:2089,ninemonospace:ff19,nineoldstyle:f739,nineparen:247c,nineperiod:2490,ninepersian:6f9,nineroman:2178,ninesuperior:2079,nineteencircle:2472,nineteenparen:2486,nineteenperiod:249a,ninethai:e59,nj:1cc,njecyrillic:45a,nkatakana:30f3,nkatakanahalfwidth:ff9d,nlegrightlong:19e,nlinebelow:1e49,nmonospace:ff4e,nmsquare:339a,nnabengali:9a3,nnadeva:923,nnagujarati:aa3,nnagurmukhi:a23,nnnadeva:929,nohiragana:306e,nokatakana:30ce,nokatakanahalfwidth:ff89,nonbreakingspace:a0,nonenthai:e13,nonuthai:e19,noonarabic:646,noonfinalarabic:fee6,noonghunnaarabic:6ba,noonghunnafinalarabic:fb9f,nooninitialarabic:fee7,noonjeeminitialarabic:fcd2,noonjeemisolatedarabic:fc4b,noonmedialarabic:fee8,noonmeeminitialarabic:fcd5,noonmeemisolatedarabic:fc4e,noonnoonfinalarabic:fc8d,notcontains:220c,notelement:2209,notelementof:2209,notequal:2260,notgreater:226f,notgreaternorequal:2271,notgreaternorless:2279,notidentical:2262,notless:226e,notlessnorequal:2270,notparallel:2226,notprecedes:2280,notsubset:2284,notsucceeds:2281,notsuperset:2285,nowarmenian:576,nparen:24a9,nssquare:33b1,nsuperior:207f,ntilde:f1,nu:3bd,nuhiragana:306c,nukatakana:30cc,nukatakanahalfwidth:ff87,nuktabengali:9bc,nuktadeva:93c,nuktagujarati:abc,nuktagurmukhi:a3c,numbersign:23,numbersignmonospace:ff03,numbersignsmall:fe5f,numeralsigngreek:374,numeralsignlowergreek:375,numero:2116,nun:5e0,nundagesh:fb40,nundageshhebrew:fb40,nunhebrew:5e0,nvsquare:33b5,nwsquare:33bb,nyabengali:99e,nyadeva:91e,nyagujarati:a9e,nyagurmukhi:a1e,o:6f,oacute:f3,oangthai:e2d,obarred:275,obarredcyrillic:4e9,obarreddieresiscyrillic:4eb,obengali:993,obopomofo:311b,obreve:14f,ocandradeva:911,ocandragujarati:a91,ocandravowelsigndeva:949,ocandravowelsigngujarati:ac9,ocaron:1d2,ocircle:24de,ocircumflex:f4,ocircumflexacute:1ed1,ocircumflexdotbelow:1ed9,ocircumflexgrave:1ed3,ocircumflexhookabove:1ed5,ocircumflextilde:1ed7,ocyrillic:43e,odblacute:151,odblgrave:20d,odeva:913,odieresis:f6,odieresiscyrillic:4e7,odotbelow:1ecd,oe:153,oekorean:315a,ogonek:2db,ogonekcmb:328,ograve:f2,ogujarati:a93,oharmenian:585,ohiragana:304a,ohookabove:1ecf,ohorn:1a1,ohornacute:1edb,ohorndotbelow:1ee3,ohorngrave:1edd,ohornhookabove:1edf,ohorntilde:1ee1,ohungarumlaut:151,oi:1a3,oinvertedbreve:20f,okatakana:30aa,okatakanahalfwidth:ff75,okorean:3157,olehebrew:5ab,omacron:14d,omacronacute:1e53,omacrongrave:1e51,omdeva:950,omega:3c9,omega1:3d6,omegacyrillic:461,omegalatinclosed:277,omegaroundcyrillic:47b,omegatitlocyrillic:47d,omegatonos:3ce,omgujarati:ad0,omicron:3bf,omicrontonos:3cc,omonospace:ff4f,one:31,onearabic:661,onebengali:9e7,onecircle:2460,onecircleinversesansserif:278a,onedeva:967,onedotenleader:2024,oneeighth:215b,onefitted:f6dc,onegujarati:ae7,onegurmukhi:a67,onehackarabic:661,onehalf:bd,onehangzhou:3021,oneideographicparen:3220,oneinferior:2081,onemonospace:ff11,onenumeratorbengali:9f4,oneoldstyle:f731,oneparen:2474,oneperiod:2488,onepersian:6f1,onequarter:bc,oneroman:2170,onesuperior:b9,onethai:e51,onethird:2153,oogonek:1eb,oogonekmacron:1ed,oogurmukhi:a13,oomatragurmukhi:a4b,oopen:254,oparen:24aa,openbullet:25e6,option:2325,ordfeminine:aa,ordmasculine:ba,orthogonal:221f,oshortdeva:912,oshortvowelsigndeva:94a,oslash:f8,oslashacute:1ff,osmallhiragana:3049,osmallkatakana:30a9,osmallkatakanahalfwidth:ff6b,ostrokeacute:1ff,osuperior:f6f0,otcyrillic:47f,otilde:f5,otildeacute:1e4d,otildedieresis:1e4f,oubopomofo:3121,overline:203e,overlinecenterline:fe4a,overlinecmb:305,overlinedashed:fe49,overlinedblwavy:fe4c,overlinewavy:fe4b,overscore:af,ovowelsignbengali:9cb,ovowelsigndeva:94b,ovowelsigngujarati:acb,p:70,paampssquare:3380,paasentosquare:332b,pabengali:9aa,pacute:1e55,padeva:92a,pagedown:21df,pageup:21de,pagujarati:aaa,pagurmukhi:a2a,pahiragana:3071,paiyannoithai:e2f,pakatakana:30d1,palatalizationcyrilliccmb:484,palochkacyrillic:4c0,pansioskorean:317f,paragraph:b6,parallel:2225,parenleft:28,parenleftaltonearabic:fd3e,parenleftbt:f8ed,parenleftex:f8ec,parenleftinferior:208d,parenleftmonospace:ff08,parenleftsmall:fe59,parenleftsuperior:207d,parenlefttp:f8eb,parenleftvertical:fe35,parenright:29,parenrightaltonearabic:fd3f,parenrightbt:f8f8,parenrightex:f8f7,parenrightinferior:208e,parenrightmonospace:ff09,parenrightsmall:fe5a,parenrightsuperior:207e,parenrighttp:f8f6,parenrightvertical:fe36,partialdiff:2202,paseqhebrew:5c0,pashtahebrew:599,pasquare:33a9,patah:5b7,patah11:5b7,patah1d:5b7,patah2a:5b7,patahhebrew:5b7,patahnarrowhebrew:5b7,patahquarterhebrew:5b7,patahwidehebrew:5b7,pazerhebrew:5a1,pbopomofo:3106,pcircle:24df,pdotaccent:1e57,pe:5e4,pecyrillic:43f,pedagesh:fb44,pedageshhebrew:fb44,peezisquare:333b,pefinaldageshhebrew:fb43,peharabic:67e,peharmenian:57a,pehebrew:5e4,pehfinalarabic:fb57,pehinitialarabic:fb58,pehiragana:307a,pehmedialarabic:fb59,pekatakana:30da,pemiddlehookcyrillic:4a7,perafehebrew:fb4e,percent:25,percentarabic:66a,percentmonospace:ff05,percentsmall:fe6a,period:2e,periodarmenian:589,periodcentered:b7,periodhalfwidth:ff61,periodinferior:f6e7,periodmonospace:ff0e,periodsmall:fe52,periodsuperior:f6e8,perispomenigreekcmb:342,perpendicular:22a5,perthousand:2030,peseta:20a7,pfsquare:338a,phabengali:9ab,phadeva:92b,phagujarati:aab,phagurmukhi:a2b,phi:3c6,phi1:3d5,phieuphacirclekorean:327a,phieuphaparenkorean:321a,phieuphcirclekorean:326c,phieuphkorean:314d,phieuphparenkorean:320c,philatin:278,phinthuthai:e3a,phisymbolgreek:3d5,phook:1a5,phophanthai:e1e,phophungthai:e1c,phosamphaothai:e20,pi:3c0,pieupacirclekorean:3273,pieupaparenkorean:3213,pieupcieuckorean:3176,pieupcirclekorean:3265,pieupkiyeokkorean:3172,pieupkorean:3142,pieupparenkorean:3205,pieupsioskiyeokkorean:3174,pieupsioskorean:3144,pieupsiostikeutkorean:3175,pieupthieuthkorean:3177,pieuptikeutkorean:3173,pihiragana:3074,pikatakana:30d4,pisymbolgreek:3d6,piwrarmenian:583,plus:2b,plusbelowcmb:31f,pluscircle:2295,plusminus:b1,plusmod:2d6,plusmonospace:ff0b,plussmall:fe62,plussuperior:207a,pmonospace:ff50,pmsquare:33d8,pohiragana:307d,pointingindexdownwhite:261f,pointingindexleftwhite:261c,pointingindexrightwhite:261e,pointingindexupwhite:261d,pokatakana:30dd,poplathai:e1b,postalmark:3012,postalmarkface:3020,pparen:24ab,precedes:227a,prescription:211e,primemod:2b9,primereversed:2035,product:220f,projective:2305,prolongedkana:30fc,propellor:2318,propersubset:2282,propersuperset:2283,proportion:2237,proportional:221d,psi:3c8,psicyrillic:471,psilipneumatacyrilliccmb:486,pssquare:33b0,puhiragana:3077,pukatakana:30d7,pvsquare:33b4,pwsquare:33ba,q:71,qadeva:958,qadmahebrew:5a8,qafarabic:642,qaffinalarabic:fed6,qafinitialarabic:fed7,qafmedialarabic:fed8,qamats:5b8,qamats10:5b8,qamats1a:5b8,qamats1c:5b8,qamats27:5b8,qamats29:5b8,qamats33:5b8,qamatsde:5b8,qamatshebrew:5b8,qamatsnarrowhebrew:5b8,qamatsqatanhebrew:5b8,qamatsqatannarrowhebrew:5b8,qamatsqatanquarterhebrew:5b8,qamatsqatanwidehebrew:5b8,qamatsquarterhebrew:5b8,qamatswidehebrew:5b8,qarneyparahebrew:59f,qbopomofo:3111,qcircle:24e0,qhook:2a0,qmonospace:ff51,qof:5e7,qofdagesh:fb47,qofdageshhebrew:fb47,qofhebrew:5e7,qparen:24ac,quarternote:2669,qubuts:5bb,qubuts18:5bb,qubuts25:5bb,qubuts31:5bb,qubutshebrew:5bb,qubutsnarrowhebrew:5bb,qubutsquarterhebrew:5bb,qubutswidehebrew:5bb,question:3f,questionarabic:61f,questionarmenian:55e,questiondown:bf,questiondownsmall:f7bf,questiongreek:37e,questionmonospace:ff1f,questionsmall:f73f,quotedbl:22,quotedblbase:201e,quotedblleft:201c,quotedblmonospace:ff02,quotedblprime:301e,quotedblprimereversed:301d,quotedblright:201d,quoteleft:2018,quoteleftreversed:201b,quotereversed:201b,quoteright:2019,quoterightn:149,quotesinglbase:201a,quotesingle:27,quotesinglemonospace:ff07,r:72,raarmenian:57c,rabengali:9b0,racute:155,radeva:930,radical:221a,radicalex:f8e5,radoverssquare:33ae,radoverssquaredsquare:33af,radsquare:33ad,rafe:5bf,rafehebrew:5bf,ragujarati:ab0,ragurmukhi:a30,rahiragana:3089,rakatakana:30e9,rakatakanahalfwidth:ff97,ralowerdiagonalbengali:9f1,ramiddlediagonalbengali:9f0,ramshorn:264,ratio:2236,rbopomofo:3116,rcaron:159,rcedilla:157,rcircle:24e1,rcommaaccent:157,rdblgrave:211,rdotaccent:1e59,rdotbelow:1e5b,rdotbelowmacron:1e5d,referencemark:203b,reflexsubset:2286,reflexsuperset:2287,registered:ae,registersans:f8e8,registerserif:f6da,reharabic:631,reharmenian:580,rehfinalarabic:feae,rehiragana:308c,rekatakana:30ec,rekatakanahalfwidth:ff9a,resh:5e8,reshdageshhebrew:fb48,reshhebrew:5e8,reversedtilde:223d,reviahebrew:597,reviamugrashhebrew:597,revlogicalnot:2310,rfishhook:27e,rfishhookreversed:27f,rhabengali:9dd,rhadeva:95d,rho:3c1,rhook:27d,rhookturned:27b,rhookturnedsuperior:2b5,rhosymbolgreek:3f1,rhotichookmod:2de,rieulacirclekorean:3271,rieulaparenkorean:3211,rieulcirclekorean:3263,rieulhieuhkorean:3140,rieulkiyeokkorean:313a,rieulkiyeoksioskorean:3169,rieulkorean:3139,rieulmieumkorean:313b,rieulpansioskorean:316c,rieulparenkorean:3203,rieulphieuphkorean:313f,rieulpieupkorean:313c,rieulpieupsioskorean:316b,rieulsioskorean:313d,rieulthieuthkorean:313e,rieultikeutkorean:316a,rieulyeorinhieuhkorean:316d,rightangle:221f,righttackbelowcmb:319,righttriangle:22bf,rihiragana:308a,rikatakana:30ea,rikatakanahalfwidth:ff98,ring:2da,ringbelowcmb:325,ringcmb:30a,ringhalfleft:2bf,ringhalfleftarmenian:559,ringhalfleftbelowcmb:31c,ringhalfleftcentered:2d3,ringhalfright:2be,ringhalfrightbelowcmb:339,ringhalfrightcentered:2d2,rinvertedbreve:213,rittorusquare:3351,rlinebelow:1e5f,rlongleg:27c,rlonglegturned:27a,rmonospace:ff52,rohiragana:308d,rokatakana:30ed,rokatakanahalfwidth:ff9b,roruathai:e23,rparen:24ad,rrabengali:9dc,rradeva:931,rragurmukhi:a5c,rreharabic:691,rrehfinalarabic:fb8d,rrvocalicbengali:9e0,rrvocalicdeva:960,rrvocalicgujarati:ae0,rrvocalicvowelsignbengali:9c4,rrvocalicvowelsigndeva:944,rrvocalicvowelsigngujarati:ac4,rsuperior:f6f1,rtblock:2590,rturned:279,rturnedsuperior:2b4,ruhiragana:308b,rukatakana:30eb,rukatakanahalfwidth:ff99,rupeemarkbengali:9f2,rupeesignbengali:9f3,rupiah:f6dd,ruthai:e24,rvocalicbengali:98b,rvocalicdeva:90b,rvocalicgujarati:a8b,rvocalicvowelsignbengali:9c3,rvocalicvowelsigndeva:943,rvocalicvowelsigngujarati:ac3,s:73,sabengali:9b8,sacute:15b,sacutedotaccent:1e65,sadarabic:635,sadeva:938,sadfinalarabic:feba,sadinitialarabic:febb,sadmedialarabic:febc,sagujarati:ab8,sagurmukhi:a38,sahiragana:3055,sakatakana:30b5,sakatakanahalfwidth:ff7b,sallallahoualayhewasallamarabic:fdfa,samekh:5e1,samekhdagesh:fb41,samekhdageshhebrew:fb41,samekhhebrew:5e1,saraaathai:e32,saraaethai:e41,saraaimaimalaithai:e44,saraaimaimuanthai:e43,saraamthai:e33,saraathai:e30,saraethai:e40,saraiileftthai:f886,saraiithai:e35,saraileftthai:f885,saraithai:e34,saraothai:e42,saraueeleftthai:f888,saraueethai:e37,saraueleftthai:f887,sarauethai:e36,sarauthai:e38,sarauuthai:e39,sbopomofo:3119,scaron:161,scarondotaccent:1e67,scedilla:15f,schwa:259,schwacyrillic:4d9,schwadieresiscyrillic:4db,schwahook:25a,scircle:24e2,scircumflex:15d,scommaaccent:219,sdotaccent:1e61,sdotbelow:1e63,sdotbelowdotaccent:1e69,seagullbelowcmb:33c,second:2033,secondtonechinese:2ca,section:a7,seenarabic:633,seenfinalarabic:feb2,seeninitialarabic:feb3,seenmedialarabic:feb4,segol:5b6,segol13:5b6,segol1f:5b6,segol2c:5b6,segolhebrew:5b6,segolnarrowhebrew:5b6,segolquarterhebrew:5b6,segoltahebrew:592,segolwidehebrew:5b6,seharmenian:57d,sehiragana:305b,sekatakana:30bb,sekatakanahalfwidth:ff7e,semicolon:3b,semicolonarabic:61b,semicolonmonospace:ff1b,semicolonsmall:fe54,semivoicedmarkkana:309c,semivoicedmarkkanahalfwidth:ff9f,sentisquare:3322,sentosquare:3323,seven:37,sevenarabic:667,sevenbengali:9ed,sevencircle:2466,sevencircleinversesansserif:2790,sevendeva:96d,seveneighths:215e,sevengujarati:aed,sevengurmukhi:a6d,sevenhackarabic:667,sevenhangzhou:3027,sevenideographicparen:3226,seveninferior:2087,sevenmonospace:ff17,sevenoldstyle:f737,sevenparen:247a,sevenperiod:248e,sevenpersian:6f7,sevenroman:2176,sevensuperior:2077,seventeencircle:2470,seventeenparen:2484,seventeenperiod:2498,seventhai:e57,sfthyphen:ad,shaarmenian:577,shabengali:9b6,shacyrillic:448,shaddaarabic:651,shaddadammaarabic:fc61,shaddadammatanarabic:fc5e,shaddafathaarabic:fc60,shaddakasraarabic:fc62,shaddakasratanarabic:fc5f,shade:2592,shadedark:2593,shadelight:2591,shademedium:2592,shadeva:936,shagujarati:ab6,shagurmukhi:a36,shalshelethebrew:593,shbopomofo:3115,shchacyrillic:449,sheenarabic:634,sheenfinalarabic:feb6,sheeninitialarabic:feb7,sheenmedialarabic:feb8,sheicoptic:3e3,sheqel:20aa,sheqelhebrew:20aa,sheva:5b0,sheva115:5b0,sheva15:5b0,sheva22:5b0,sheva2e:5b0,shevahebrew:5b0,shevanarrowhebrew:5b0,shevaquarterhebrew:5b0,shevawidehebrew:5b0,shhacyrillic:4bb,shimacoptic:3ed,shin:5e9,shindagesh:fb49,shindageshhebrew:fb49,shindageshshindot:fb2c,shindageshshindothebrew:fb2c,shindageshsindot:fb2d,shindageshsindothebrew:fb2d,shindothebrew:5c1,shinhebrew:5e9,shinshindot:fb2a,shinshindothebrew:fb2a,shinsindot:fb2b,shinsindothebrew:fb2b,shook:282,sigma:3c3,sigma1:3c2,sigmafinal:3c2,sigmalunatesymbolgreek:3f2,sihiragana:3057,sikatakana:30b7,sikatakanahalfwidth:ff7c,siluqhebrew:5bd,siluqlefthebrew:5bd,similar:223c,sindothebrew:5c2,siosacirclekorean:3274,siosaparenkorean:3214,sioscieuckorean:317e,sioscirclekorean:3266,sioskiyeokkorean:317a,sioskorean:3145,siosnieunkorean:317b,siosparenkorean:3206,siospieupkorean:317d,siostikeutkorean:317c,six:36,sixarabic:666,sixbengali:9ec,sixcircle:2465,sixcircleinversesansserif:278f,sixdeva:96c,sixgujarati:aec,sixgurmukhi:a6c,sixhackarabic:666,sixhangzhou:3026,sixideographicparen:3225,sixinferior:2086,sixmonospace:ff16,sixoldstyle:f736,sixparen:2479,sixperiod:248d,sixpersian:6f6,sixroman:2175,sixsuperior:2076,sixteencircle:246f,sixteencurrencydenominatorbengali:9f9,sixteenparen:2483,sixteenperiod:2497,sixthai:e56,slash:2f,slashmonospace:ff0f,slong:17f,slongdotaccent:1e9b,smileface:263a,smonospace:ff53,sofpasuqhebrew:5c3,softhyphen:ad,softsigncyrillic:44c,sohiragana:305d,sokatakana:30bd,sokatakanahalfwidth:ff7f,soliduslongoverlaycmb:338,solidusshortoverlaycmb:337,sorusithai:e29,sosalathai:e28,sosothai:e0b,sosuathai:e2a,space:20,spacehackarabic:20,spade:2660,spadesuitblack:2660,spadesuitwhite:2664,sparen:24ae,squarebelowcmb:33b,squarecc:33c4,squarecm:339d,squarediagonalcrosshatchfill:25a9,squarehorizontalfill:25a4,squarekg:338f,squarekm:339e,squarekmcapital:33ce,squareln:33d1,squarelog:33d2,squaremg:338e,squaremil:33d5,squaremm:339c,squaremsquared:33a1,squareorthogonalcrosshatchfill:25a6,squareupperlefttolowerrightfill:25a7,squareupperrighttolowerleftfill:25a8,squareverticalfill:25a5,squarewhitewithsmallblack:25a3,srsquare:33db,ssabengali:9b7,ssadeva:937,ssagujarati:ab7,ssangcieuckorean:3149,ssanghieuhkorean:3185,ssangieungkorean:3180,ssangkiyeokkorean:3132,ssangnieunkorean:3165,ssangpieupkorean:3143,ssangsioskorean:3146,ssangtikeutkorean:3138,ssuperior:f6f2,sterling:a3,sterlingmonospace:ffe1,strokelongoverlaycmb:336,strokeshortoverlaycmb:335,subset:2282,subsetnotequal:228a,subsetorequal:2286,succeeds:227b,suchthat:220b,suhiragana:3059,sukatakana:30b9,sukatakanahalfwidth:ff7d,sukunarabic:652,summation:2211,sun:263c,superset:2283,supersetnotequal:228b,supersetorequal:2287,svsquare:33dc,syouwaerasquare:337c,t:74,tabengali:9a4,tackdown:22a4,tackleft:22a3,tadeva:924,tagujarati:aa4,tagurmukhi:a24,taharabic:637,tahfinalarabic:fec2,tahinitialarabic:fec3,tahiragana:305f,tahmedialarabic:fec4,taisyouerasquare:337d,takatakana:30bf,takatakanahalfwidth:ff80,tatweelarabic:640,tau:3c4,tav:5ea,tavdages:fb4a,tavdagesh:fb4a,tavdageshhebrew:fb4a,tavhebrew:5ea,tbar:167,tbopomofo:310a,tcaron:165,tccurl:2a8,tcedilla:163,tcheharabic:686,tchehfinalarabic:fb7b,tchehinitialarabic:fb7c,tchehmedialarabic:fb7d,tcircle:24e3,tcircumflexbelow:1e71,tcommaaccent:163,tdieresis:1e97,tdotaccent:1e6b,tdotbelow:1e6d,tecyrillic:442,tedescendercyrillic:4ad,teharabic:62a,tehfinalarabic:fe96,tehhahinitialarabic:fca2,tehhahisolatedarabic:fc0c,tehinitialarabic:fe97,tehiragana:3066,tehjeeminitialarabic:fca1,tehjeemisolatedarabic:fc0b,tehmarbutaarabic:629,tehmarbutafinalarabic:fe94,tehmedialarabic:fe98,tehmeeminitialarabic:fca4,tehmeemisolatedarabic:fc0e,tehnoonfinalarabic:fc73,tekatakana:30c6,tekatakanahalfwidth:ff83,telephone:2121,telephoneblack:260e,telishagedolahebrew:5a0,telishaqetanahebrew:5a9,tencircle:2469,tenideographicparen:3229,tenparen:247d,tenperiod:2491,tenroman:2179,tesh:2a7,tet:5d8,tetdagesh:fb38,tetdageshhebrew:fb38,tethebrew:5d8,tetsecyrillic:4b5,tevirhebrew:59b,tevirlefthebrew:59b,thabengali:9a5,thadeva:925,thagujarati:aa5,thagurmukhi:a25,thalarabic:630,thalfinalarabic:feac,thanthakhatlowleftthai:f898,thanthakhatlowrightthai:f897,thanthakhatthai:e4c,thanthakhatupperleftthai:f896,theharabic:62b,thehfinalarabic:fe9a,thehinitialarabic:fe9b,thehmedialarabic:fe9c,thereexists:2203,therefore:2234,theta:3b8,theta1:3d1,thetasymbolgreek:3d1,thieuthacirclekorean:3279,thieuthaparenkorean:3219,thieuthcirclekorean:326b,thieuthkorean:314c,thieuthparenkorean:320b,thirteencircle:246c,thirteenparen:2480,thirteenperiod:2494,thonangmonthothai:e11,thook:1ad,thophuthaothai:e12,thorn:fe,thothahanthai:e17,thothanthai:e10,thothongthai:e18,thothungthai:e16,thousandcyrillic:482,thousandsseparatorarabic:66c,thousandsseparatorpersian:66c,three:33,threearabic:663,threebengali:9e9,threecircle:2462,threecircleinversesansserif:278c,threedeva:969,threeeighths:215c,threegujarati:ae9,threegurmukhi:a69,threehackarabic:663,threehangzhou:3023,threeideographicparen:3222,threeinferior:2083,threemonospace:ff13,threenumeratorbengali:9f6,threeoldstyle:f733,threeparen:2476,threeperiod:248a,threepersian:6f3,threequarters:be,threequartersemdash:f6de,threeroman:2172,threesuperior:b3,threethai:e53,thzsquare:3394,tihiragana:3061,tikatakana:30c1,tikatakanahalfwidth:ff81,tikeutacirclekorean:3270,tikeutaparenkorean:3210,tikeutcirclekorean:3262,tikeutkorean:3137,tikeutparenkorean:3202,tilde:2dc,tildebelowcmb:330,tildecmb:303,tildecomb:303,tildedoublecmb:360,tildeoperator:223c,tildeoverlaycmb:334,tildeverticalcmb:33e,timescircle:2297,tipehahebrew:596,tipehalefthebrew:596,tippigurmukhi:a70,titlocyrilliccmb:483,tiwnarmenian:57f,tlinebelow:1e6f,tmonospace:ff54,toarmenian:569,tohiragana:3068,tokatakana:30c8,tokatakanahalfwidth:ff84,tonebarextrahighmod:2e5,tonebarextralowmod:2e9,tonebarhighmod:2e6,tonebarlowmod:2e8,tonebarmidmod:2e7,tonefive:1bd,tonesix:185,tonetwo:1a8,tonos:384,tonsquare:3327,topatakthai:e0f,tortoiseshellbracketleft:3014,tortoiseshellbracketleftsmall:fe5d,tortoiseshellbracketleftvertical:fe39,tortoiseshellbracketright:3015,tortoiseshellbracketrightsmall:fe5e,tortoiseshellbracketrightvertical:fe3a,totaothai:e15,tpalatalhook:1ab,tparen:24af,trademark:2122,trademarksans:f8ea,trademarkserif:f6db,tretroflexhook:288,triagdn:25bc,triaglf:25c4,triagrt:25ba,triagup:25b2,ts:2a6,tsadi:5e6,tsadidagesh:fb46,tsadidageshhebrew:fb46,tsadihebrew:5e6,tsecyrillic:446,tsere:5b5,tsere12:5b5,tsere1e:5b5,tsere2b:5b5,tserehebrew:5b5,tserenarrowhebrew:5b5,tserequarterhebrew:5b5,tserewidehebrew:5b5,tshecyrillic:45b,tsuperior:f6f3,ttabengali:99f,ttadeva:91f,ttagujarati:a9f,ttagurmukhi:a1f,tteharabic:679,ttehfinalarabic:fb67,ttehinitialarabic:fb68,ttehmedialarabic:fb69,tthabengali:9a0,tthadeva:920,tthagujarati:aa0,tthagurmukhi:a20,tturned:287,tuhiragana:3064,tukatakana:30c4,tukatakanahalfwidth:ff82,tusmallhiragana:3063,tusmallkatakana:30c3,tusmallkatakanahalfwidth:ff6f,twelvecircle:246b,twelveparen:247f,twelveperiod:2493,twelveroman:217b,twentycircle:2473,twentyhangzhou:5344,twentyparen:2487,twentyperiod:249b,two:32,twoarabic:662,twobengali:9e8,twocircle:2461,twocircleinversesansserif:278b,twodeva:968,twodotenleader:2025,twodotleader:2025,twodotleadervertical:fe30,twogujarati:ae8,twogurmukhi:a68,twohackarabic:662,twohangzhou:3022,twoideographicparen:3221,twoinferior:2082,twomonospace:ff12,twonumeratorbengali:9f5,twooldstyle:f732,twoparen:2475,twoperiod:2489,twopersian:6f2,tworoman:2171,twostroke:1bb,twosuperior:b2,twothai:e52,twothirds:2154,u:75,uacute:fa,ubar:289,ubengali:989,ubopomofo:3128,ubreve:16d,ucaron:1d4,ucircle:24e4,ucircumflex:fb,ucircumflexbelow:1e77,ucyrillic:443,udattadeva:951,udblacute:171,udblgrave:215,udeva:909,udieresis:fc,udieresisacute:1d8,udieresisbelow:1e73,udieresiscaron:1da,udieresiscyrillic:4f1,udieresisgrave:1dc,udieresismacron:1d6,udotbelow:1ee5,ugrave:f9,ugujarati:a89,ugurmukhi:a09,uhiragana:3046,uhookabove:1ee7,uhorn:1b0,uhornacute:1ee9,uhorndotbelow:1ef1,uhorngrave:1eeb,uhornhookabove:1eed,uhorntilde:1eef,uhungarumlaut:171,uhungarumlautcyrillic:4f3,uinvertedbreve:217,ukatakana:30a6,ukatakanahalfwidth:ff73,ukcyrillic:479,ukorean:315c,umacron:16b,umacroncyrillic:4ef,umacrondieresis:1e7b,umatragurmukhi:a41,umonospace:ff55,underscore:5f,underscoredbl:2017,underscoremonospace:ff3f,underscorevertical:fe33,underscorewavy:fe4f,union:222a,universal:2200,uogonek:173,uparen:24b0,upblock:2580,upperdothebrew:5c4,upsilon:3c5,upsilondieresis:3cb,upsilondieresistonos:3b0,upsilonlatin:28a,upsilontonos:3cd,uptackbelowcmb:31d,uptackmod:2d4,uragurmukhi:a73,uring:16f,ushortcyrillic:45e,usmallhiragana:3045,usmallkatakana:30a5,usmallkatakanahalfwidth:ff69,ustraightcyrillic:4af,ustraightstrokecyrillic:4b1,utilde:169,utildeacute:1e79,utildebelow:1e75,uubengali:98a,uudeva:90a,uugujarati:a8a,uugurmukhi:a0a,uumatragurmukhi:a42,uuvowelsignbengali:9c2,uuvowelsigndeva:942,uuvowelsigngujarati:ac2,uvowelsignbengali:9c1,uvowelsigndeva:941,uvowelsigngujarati:ac1,v:76,vadeva:935,vagujarati:ab5,vagurmukhi:a35,vakatakana:30f7,vav:5d5,vavdagesh:fb35,vavdagesh65:fb35,vavdageshhebrew:fb35,vavhebrew:5d5,vavholam:fb4b,vavholamhebrew:fb4b,vavvavhebrew:5f0,vavyodhebrew:5f1,vcircle:24e5,vdotbelow:1e7f,vecyrillic:432,veharabic:6a4,vehfinalarabic:fb6b,vehinitialarabic:fb6c,vehmedialarabic:fb6d,vekatakana:30f9,venus:2640,verticalbar:7c,verticallineabovecmb:30d,verticallinebelowcmb:329,verticallinelowmod:2cc,verticallinemod:2c8,vewarmenian:57e,vhook:28b,vikatakana:30f8,viramabengali:9cd,viramadeva:94d,viramagujarati:acd,visargabengali:983,visargadeva:903,visargagujarati:a83,vmonospace:ff56,voarmenian:578,voicediterationhiragana:309e,voicediterationkatakana:30fe,voicedmarkkana:309b,voicedmarkkanahalfwidth:ff9e,vokatakana:30fa,vparen:24b1,vtilde:1e7d,vturned:28c,vuhiragana:3094,vukatakana:30f4,w:77,wacute:1e83,waekorean:3159,wahiragana:308f,wakatakana:30ef,wakatakanahalfwidth:ff9c,wakorean:3158,wasmallhiragana:308e,wasmallkatakana:30ee,wattosquare:3357,wavedash:301c,wavyunderscorevertical:fe34,wawarabic:648,wawfinalarabic:feee,wawhamzaabovearabic:624,wawhamzaabovefinalarabic:fe86,wbsquare:33dd,wcircle:24e6,wcircumflex:175,wdieresis:1e85,wdotaccent:1e87,wdotbelow:1e89,wehiragana:3091,weierstrass:2118,wekatakana:30f1,wekorean:315e,weokorean:315d,wgrave:1e81,whitebullet:25e6,whitecircle:25cb,whitecircleinverse:25d9,whitecornerbracketleft:300e,whitecornerbracketleftvertical:fe43,whitecornerbracketright:300f,whitecornerbracketrightvertical:fe44,whitediamond:25c7,whitediamondcontainingblacksmalldiamond:25c8,whitedownpointingsmalltriangle:25bf,whitedownpointingtriangle:25bd,whiteleftpointingsmalltriangle:25c3,whiteleftpointingtriangle:25c1,whitelenticularbracketleft:3016,whitelenticularbracketright:3017,whiterightpointingsmalltriangle:25b9,whiterightpointingtriangle:25b7,whitesmallsquare:25ab,whitesmilingface:263a,whitesquare:25a1,whitestar:2606,whitetelephone:260f,whitetortoiseshellbracketleft:3018,whitetortoiseshellbracketright:3019,whiteuppointingsmalltriangle:25b5,whiteuppointingtriangle:25b3,wihiragana:3090,wikatakana:30f0,wikorean:315f,wmonospace:ff57,wohiragana:3092,wokatakana:30f2,wokatakanahalfwidth:ff66,won:20a9,wonmonospace:ffe6,wowaenthai:e27,wparen:24b2,wring:1e98,wsuperior:2b7,wturned:28d,wynn:1bf,x:78,xabovecmb:33d,xbopomofo:3112,xcircle:24e7,xdieresis:1e8d,xdotaccent:1e8b,xeharmenian:56d,xi:3be,xmonospace:ff58,xparen:24b3,xsuperior:2e3,y:79,yaadosquare:334e,yabengali:9af,yacute:fd,yadeva:92f,yaekorean:3152,yagujarati:aaf,yagurmukhi:a2f,yahiragana:3084,yakatakana:30e4,yakatakanahalfwidth:ff94,yakorean:3151,yamakkanthai:e4e,yasmallhiragana:3083,yasmallkatakana:30e3,yasmallkatakanahalfwidth:ff6c,yatcyrillic:463,ycircle:24e8,ycircumflex:177,ydieresis:ff,ydotaccent:1e8f,ydotbelow:1ef5,yeharabic:64a,yehbarreearabic:6d2,yehbarreefinalarabic:fbaf,yehfinalarabic:fef2,yehhamzaabovearabic:626,yehhamzaabovefinalarabic:fe8a,yehhamzaaboveinitialarabic:fe8b,yehhamzaabovemedialarabic:fe8c,yehinitialarabic:fef3,yehmedialarabic:fef4,yehmeeminitialarabic:fcdd,yehmeemisolatedarabic:fc58,yehnoonfinalarabic:fc94,yehthreedotsbelowarabic:6d1,yekorean:3156,yen:a5,yenmonospace:ffe5,yeokorean:3155,yeorinhieuhkorean:3186,yerahbenyomohebrew:5aa,yerahbenyomolefthebrew:5aa,yericyrillic:44b,yerudieresiscyrillic:4f9,yesieungkorean:3181,yesieungpansioskorean:3183,yesieungsioskorean:3182,yetivhebrew:59a,ygrave:1ef3,yhook:1b4,yhookabove:1ef7,yiarmenian:575,yicyrillic:457,yikorean:3162,yinyang:262f,yiwnarmenian:582,ymonospace:ff59,yod:5d9,yoddagesh:fb39,yoddageshhebrew:fb39,yodhebrew:5d9,yodyodhebrew:5f2,yodyodpatahhebrew:fb1f,yohiragana:3088,yoikorean:3189,yokatakana:30e8,yokatakanahalfwidth:ff96,yokorean:315b,yosmallhiragana:3087,yosmallkatakana:30e7,yosmallkatakanahalfwidth:ff6e,yotgreek:3f3,yoyaekorean:3188,yoyakorean:3187,yoyakthai:e22,yoyingthai:e0d,yparen:24b4,ypogegrammeni:37a,ypogegrammenigreekcmb:345,yr:1a6,yring:1e99,ysuperior:2b8,ytilde:1ef9,yturned:28e,yuhiragana:3086,yuikorean:318c,yukatakana:30e6,yukatakanahalfwidth:ff95,yukorean:3160,yusbigcyrillic:46b,yusbigiotifiedcyrillic:46d,yuslittlecyrillic:467,yuslittleiotifiedcyrillic:469,yusmallhiragana:3085,yusmallkatakana:30e5,yusmallkatakanahalfwidth:ff6d,yuyekorean:318b,yuyeokorean:318a,yyabengali:9df,yyadeva:95f,z:7a,zaarmenian:566,zacute:17a,zadeva:95b,zagurmukhi:a5b,zaharabic:638,zahfinalarabic:fec6,zahinitialarabic:fec7,zahiragana:3056,zahmedialarabic:fec8,zainarabic:632,zainfinalarabic:feb0,zakatakana:30b6,zaqefgadolhebrew:595,zaqefqatanhebrew:594,zarqahebrew:598,zayin:5d6,zayindagesh:fb36,zayindageshhebrew:fb36,zayinhebrew:5d6,zbopomofo:3117,zcaron:17e,zcircle:24e9,zcircumflex:1e91,zcurl:291,zdot:17c,zdotaccent:17c,zdotbelow:1e93,zecyrillic:437,zedescendercyrillic:499,zedieresiscyrillic:4df,zehiragana:305c,zekatakana:30bc,zero:30,zeroarabic:660,zerobengali:9e6,zerodeva:966,zerogujarati:ae6,zerogurmukhi:a66,zerohackarabic:660,zeroinferior:2080,zeromonospace:ff10,zerooldstyle:f730,zeropersian:6f0,zerosuperior:2070,zerothai:e50,zerowidthjoiner:feff,zerowidthnonjoiner:200c,zerowidthspace:200b,zeta:3b6,zhbopomofo:3113,zhearmenian:56a,zhebrevecyrillic:4c2,zhecyrillic:436,zhedescendercyrillic:497,zhedieresiscyrillic:4dd,zihiragana:3058,zikatakana:30b8,zinorhebrew:5ae,zlinebelow:1e95,zmonospace:ff5a,zohiragana:305e,zokatakana:30be,zparen:24b5,zretroflexhook:290,zstroke:1b6,zuhiragana:305a,zukatakana:30ba";
  

  // ───────────────────────── glyph names / encodings ─────────────────────────
  let ENC = null, AGL = null, AGL_REV = null;
  function glyphData() {
    if (ENC) return;
    ENC = {};
    for (const k of Object.keys(QWK_ENCODINGS)) ENC[k] = QWK_ENCODINGS[k].split(" ").map((x) => (x === "." ? null : x));
    AGL = new Map();
    for (const p of QWK_AGL.split(",")) {
      const i = p.indexOf(":");
      AGL.set(p.slice(0, i), String.fromCodePoint(parseInt(p.slice(i + 1), 16)));
    }
  }
  function glyphToUni(name) {
    if (!name) return null;
    glyphData();
    if (AGL.has(name)) return AGL.get(name);
    let m = /^uni((?:[0-9A-Fa-f]{4})+)$/.exec(name);
    if (m) {
      let s = "";
      for (let i = 0; i < m[1].length; i += 4) s += String.fromCharCode(parseInt(m[1].substr(i, 4), 16));
      return s;
    }
    m = /^u([0-9A-Fa-f]{4,6})$/.exec(name);
    if (m) return String.fromCodePoint(parseInt(m[1], 16));
    const dot = name.indexOf(".");
    if (dot > 0) return glyphToUni(name.slice(0, dot));
    if (name.indexOf("_") > 0) {
      const parts = name.split("_").map(glyphToUni);
      if (parts.every(Boolean)) return parts.join("");
    }
    return null;
  }

  // Standard 14 font name for a BaseFont, or null.
  function std14Name(base) {
    const n = String(base || "").replace(/^[A-Z]{6}\+/, "").replace(/[ _]/g, "").toLowerCase();
    const bold = /bold|black|heavy/.test(n);
    const italic = /italic|oblique|-it$|,it$/.test(n);
    let fam = null;
    if (/^(helvetica|arial|liberationsans|arimo|nimbussans)/.test(n)) fam = "Helvetica";
    else if (/^(times|liberationserif|tinos|nimbusrom)/.test(n)) fam = "Times";
    else if (/^(courier|liberationmono|cousine|nimbusmono)/.test(n)) fam = "Courier";
    else if (/^symbol/.test(n)) return "Symbol";
    else if (/^zapfdingbats/.test(n)) return "ZapfDingbats";
    if (!fam) return null;
    if (fam === "Times") return bold && italic ? "Times-BoldItalic" : bold ? "Times-Bold" : italic ? "Times-Italic" : "Times-Roman";
    const suf = bold && italic ? "-BoldOblique" : bold ? "-Bold" : italic ? "-Oblique" : "";
    return fam + suf;
  }

  // ───────────────────────── pdf-lib access helpers ─────────────────────────
  function Pdf(P, doc) {
    const ctx = doc.context;
    const N = (s) => P.PDFName.of(s);
    const lk = (o) => (o instanceof P.PDFRef ? ctx.lookup(o) : o);
    const raw = (d, k) => (d && d.get ? d.get(N(k)) : undefined);
    const get = (d, k) => lk(raw(d, k));
    const num = (o) => (o instanceof P.PDFNumber ? o.asNumber() : undefined);
    const name = (o) => (o instanceof P.PDFName ? o.decodeText() : undefined);
    const arr = (o) => (o instanceof P.PDFArray ? o.asArray().map(lk) : null);
    const dictOf = (o) => (o instanceof P.PDFDict ? o : o && o.dict instanceof P.PDFDict ? o.dict : null);
    function streamBytes(s) {
      if (!s) return null;
      if (s instanceof P.PDFRawStream) return P.decodePDFRawStream(s).decode();
      if (typeof s.getUnencodedContents === "function") return s.getUnencodedContents();
      if (typeof s.getContents === "function") return s.getContents();
      return null;
    }
    const strBytes = (o) => (o && typeof o.asBytes === "function" ? Array.from(o.asBytes()) : []);
    return { P, doc, ctx, N, lk, raw, get, num, name, arr, dictOf, streamBytes, strBytes };
  }

  // ───────────────────────── CMaps ─────────────────────────
  function utf16be(bytes) {
    let s = "";
    for (let i = 0; i + 1 < bytes.length; i += 2) s += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
    if (bytes.length % 2) s += String.fromCharCode(bytes[bytes.length - 1]);
    return s;
  }
  const bytesToInt = (b) => b.reduce((a, x) => a * 256 + x, 0);
  const ckey = (code, len) => code + len * 4294967296;

  function parseCMap(bytes) {
    const lx = new Lexer(bytes);
    const res = { codespace: [], uni: new Map(), cid: new Map(), cidRanges: [], uniRanges: [] };
    const toks = [];
    for (let t; (t = lx.next()); ) {
      if (t.t === "[") {
        const a = [];
        for (let u; (u = lx.next()) && u.t !== "]"; ) a.push(u);
        toks.push({ t: "arr", v: a });
      } else toks.push(t);
    }
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i];
      if (t.t !== "op") continue;
      if (t.v === "begincodespacerange") {
        for (i++; i + 1 < toks.length && !(toks[i].t === "op" && toks[i].v === "endcodespacerange"); i += 2) {
          const lo = toks[i].v, hi = toks[i + 1].v;
          if (Array.isArray(lo) && Array.isArray(hi)) res.codespace.push({ len: lo.length, lo: bytesToInt(lo), hi: bytesToInt(hi) });
        }
      } else if (t.v === "beginbfchar") {
        for (i++; i + 1 < toks.length && !(toks[i].t === "op" && toks[i].v === "endbfchar"); i += 2) {
          const src = toks[i].v, dst = toks[i + 1];
          if (!Array.isArray(src)) continue;
          const u = dst.t === "str" ? utf16be(dst.v) : dst.t === "name" ? glyphToUni(dst.v) : null;
          if (u != null) res.uni.set(ckey(bytesToInt(src), src.length), u);
        }
      } else if (t.v === "beginbfrange") {
        for (i++; i + 2 < toks.length && !(toks[i].t === "op" && toks[i].v === "endbfrange"); i += 3) {
          const lo = toks[i].v, hi = toks[i + 1].v, dst = toks[i + 2];
          if (!Array.isArray(lo) || !Array.isArray(hi)) continue;
          const a = bytesToInt(lo), b = bytesToInt(hi), len = lo.length;
          if (b - a > 65535) continue;
          if (dst.t === "arr") {
            for (let k = 0; k <= b - a && k < dst.v.length; k++) if (dst.v[k].t === "str") res.uni.set(ckey(a + k, len), utf16be(dst.v[k].v));
          } else if (dst.t === "str") {
            const base = dst.v.slice();
            for (let k = 0; k <= b - a; k++) {
              const d = base.slice();
              let carry = k;
              for (let j = d.length - 1; j >= 0 && carry; j--) {
                const v = d[j] + carry;
                d[j] = v & 0xff;
                carry = v >> 8;
              }
              res.uni.set(ckey(a + k, len), utf16be(d));
            }
          }
        }
      } else if (t.v === "begincidrange") {
        for (i++; i + 2 < toks.length && !(toks[i].t === "op" && toks[i].v === "endcidrange"); i += 3) {
          const lo = toks[i].v, hi = toks[i + 1].v, c = toks[i + 2].v;
          if (Array.isArray(lo)) res.cidRanges.push({ len: lo.length, lo: bytesToInt(lo), hi: bytesToInt(hi), cid: c });
        }
      } else if (t.v === "begincidchar") {
        for (i++; i + 1 < toks.length && !(toks[i].t === "op" && toks[i].v === "endcidchar"); i += 2) {
          const src = toks[i].v;
          if (Array.isArray(src)) res.cid.set(ckey(bytesToInt(src), src.length), toks[i + 1].v);
        }
      }
    }
    return res;
  }

  // ───────────────────────── fonts ─────────────────────────
  const SCRIPT_RANGES = [
    ["Devanagari", 0x0900, 0x097f], ["Bengali", 0x0980, 0x09ff], ["Gurmukhi", 0x0a00, 0x0a7f], ["Gujarati", 0x0a80, 0x0aff],
    ["Oriya", 0x0b00, 0x0b7f], ["Tamil", 0x0b80, 0x0bff], ["Telugu", 0x0c00, 0x0c7f], ["Kannada", 0x0c80, 0x0cff],
    ["Malayalam", 0x0d00, 0x0d7f], ["Sinhala", 0x0d80, 0x0dff], ["Thai", 0x0e00, 0x0e7f], ["Lao", 0x0e80, 0x0eff],
    ["Tibetan", 0x0f00, 0x0fff], ["Myanmar", 0x1000, 0x109f], ["Khmer", 0x1780, 0x17ff], ["Hebrew", 0x0590, 0x05ff],
    ["Arabic", 0x0600, 0x06ff], ["Arabic", 0x0750, 0x077f], ["Arabic", 0xfb50, 0xfdff], ["Arabic", 0xfe70, 0xfeff],
    ["Devanagari", 0xa8e0, 0xa8ff],
  ];
  function scriptOf(cp) {
    for (const [n, a, b] of SCRIPT_RANGES) if (cp >= a && cp <= b) return n;
    return null;
  }
  const COMPLEX = new Set(["Devanagari", "Bengali", "Gurmukhi", "Gujarati", "Oriya", "Tamil", "Telugu", "Kannada", "Malayalam", "Sinhala", "Thai", "Lao", "Tibetan", "Myanmar", "Khmer", "Hebrew", "Arabic"]);

  function familyKey(base) {
    return String(base || "").replace(/^[A-Z]{6}\+/, "").split(/[-,]/)[0].replace(/(PS)?MT$/, "").replace(/[ _]/g, "").toLowerCase();
  }

  function FontInfo(pdf, dict, opts) {
    const { get, num, name, arr, streamBytes, strBytes } = pdf;
    this.pdf = pdf;
    this.dict = dict;
    this.subtype = name(get(dict, "Subtype")) || "Type1";
    this.baseFont = name(get(dict, "BaseFont")) || "";
    this.isType0 = this.subtype === "Type0";
    this.isType3 = this.subtype === "Type3";
    this.isSubset = /^[A-Z]{6}\+/.test(this.baseFont);
    this.unsupported = null;
    this.vertical = false;
    this.used = new Set();
    this.fontkit = opts && opts.fontkit;
    this.addedW = new Map(); // cid -> width, for glyphs we start using
    this.fontMatrix = [0.001, 0, 0, 0.001, 0, 0];

    let desc;
    if (this.isType0) {
      const desc0 = (arr(get(dict, "DescendantFonts")) || [])[0];
      this.cidFont = desc0;
      this.cidSubtype = name(get(desc0, "Subtype"));
      desc = get(desc0, "FontDescriptor");
      if (!this.baseFont) this.baseFont = name(get(desc0, "BaseFont")) || "";
      this.isSubset = /^[A-Z]{6}\+/.test(this.baseFont);
      const enc = get(dict, "Encoding");
      const encName = name(enc);
      if (encName === "Identity-H" || encName === "Identity-V") {
        this.identity = true;
        this.vertical = encName === "Identity-V";
        this.codespace = [{ len: 2, lo: 0, hi: 0xffff }];
      } else if (enc && !encName) {
        try {
          const cm = parseCMap(streamBytes(enc));
          this.codespace = cm.codespace.length ? cm.codespace : [{ len: 2, lo: 0, hi: 0xffff }];
          this.encCMap = cm;
          const wm = num(get(pdf.dictOf(enc), "WMode"));
          if (wm === 1) this.vertical = true;
        } catch (e) {
          this.unsupported = "font encoding";
        }
      } else {
        this.unsupported = "predefined CMap " + encName;
        this.codespace = [{ len: 2, lo: 0, hi: 0xffff }];
        if (/-V$/.test(encName || "")) this.vertical = true;
      }
      // widths
      this.dw = num(get(desc0, "DW"));
      if (this.dw === undefined) this.dw = 1000;
      this.wmap = new Map();
      const W = arr(get(desc0, "W")) || [];
      for (let i = 0; i < W.length; ) {
        const first = num(W[i]);
        const next = W[i + 1];
        if (next && next.asArray) {
          const ws = next.asArray().map((x) => num(pdf.lk(x)));
          ws.forEach((w, k) => this.wmap.set(first + k, w));
          i += 2;
        } else {
          const last = num(next), w = num(W[i + 2]);
          for (let c = first; c <= last && c - first < 65536; c++) this.wmap.set(c, w);
          i += 3;
        }
      }
      // CID -> GID
      const c2g = get(desc0, "CIDToGIDMap");
      if (c2g && !name(c2g)) {
        try {
          const b = streamBytes(c2g);
          this.cidToGid = new Map();
          this.gidToCid = new Map();
          for (let i = 0; i + 1 < b.length; i += 2) {
            const g = (b[i] << 8) | b[i + 1];
            if (g) { this.cidToGid.set(i >> 1, g); if (!this.gidToCid.has(g)) this.gidToCid.set(g, i >> 1); }
          }
        } catch (e) {}
      }
    } else {
      desc = get(dict, "FontDescriptor");
      this.firstChar = num(get(dict, "FirstChar")) || 0;
      const ws = arr(get(dict, "Widths"));
      this.widths = ws ? ws.map((x) => num(x) || 0) : null;
      if (this.isType3) {
        const fm = arr(get(dict, "FontMatrix"));
        if (fm && fm.length === 6) this.fontMatrix = fm.map((x) => num(x) || 0);
        const cp = get(dict, "CharProcs");
        this.charProcs = new Set(cp && cp.keys ? cp.keys().map((k) => k.decodeText()) : []);
      }
      // encoding
      glyphData();
      const enc = get(dict, "Encoding");
      let base = null, diffs = null;
      const flags = num(get(desc, "Flags")) || 0;
      this.symbolic = !!(flags & 4) && !(flags & 32);
      const std = std14Name(this.baseFont);
      if (name(enc)) base = name(enc);
      else if (enc) {
        base = name(get(enc, "BaseEncoding")) || null;
        diffs = arr(get(enc, "Differences"));
      }
      let table;
      if (base && ENC[base]) table = ENC[base].slice();
      else if (std === "Symbol") table = ENC.SymbolEncoding.slice();
      else if (this.subtype === "TrueType" && !this.symbolic) table = ENC.WinAnsiEncoding.slice();
      else if (this.symbolic && !std) table = new Array(256).fill(null);
      else table = ENC.StandardEncoding.slice();
      if (diffs) {
        let code = 0;
        for (const d of diffs) {
          if (d instanceof pdf.P.PDFNumber) code = d.asNumber();
          else if (d instanceof pdf.P.PDFName) table[code++] = d.decodeText();
        }
      }
      this.codeToName = table;
      this.codespace = [{ len: 1, lo: 0, hi: 255 }];
      this.std14 = !get(desc, "FontFile") && !get(desc, "FontFile2") && !get(desc, "FontFile3") && !this.isType3 ? std : null;
      if (this.std14 || std) {
        try { this.stdMetrics = pdf.P.StandardFontEmbedder.for(this.std14 || std).font; } catch (e) {}
      }
    }
    this.desc = desc;
    this.flags = num(get(desc, "Flags")) || 0;
    this.fontWeight = num(get(desc, "FontWeight")) || 0;
    this.italicAngle = num(get(desc, "ItalicAngle")) || 0;
    this.embedded = !!(get(desc, "FontFile") || get(desc, "FontFile2") || get(desc, "FontFile3")) || this.isType3;
    this.fontFile2 = get(desc, "FontFile2");
    const fontFile3 = get(desc, "FontFile3");
    if (fontFile3 && name(get(pdf.dictOf(fontFile3), "Subtype")) === "OpenType") this.fontFileOT = fontFile3;
    const cs = get(desc, "CharSet");
    if (cs && cs.asBytes) this.charSet = new Set(String.fromCharCode.apply(null, Array.from(cs.asBytes())).split("/").filter(Boolean));

    // ToUnicode
    const tu = get(dict, "ToUnicode");
    this.toUni = new Map();
    if (tu && !name(tu)) {
      try {
        const cm = parseCMap(streamBytes(tu));
        this.toUni = cm.uni;
        if (!this.isType0 && cm.codespace.length) {
          /* simple fonts are always 1-byte */
        }
      } catch (e) {}
    }
    // style
    const key = familyKey(this.baseFont);
    const lowerBase = this.baseFont.toLowerCase();
    this.family = key;
    this.bold = /bold|black|heavy|semibold|demibold|extrabold|ultrabold/.test(lowerBase) || this.fontWeight >= 600 || !!(this.flags & 262144);
    this.italic = /italic|oblique/.test(lowerBase) || !!(this.flags & 64) || Math.abs(this.italicAngle) > 1;
    this.mono = !!(this.flags & 1) || /courier|mono|consol|typewriter|code/.test(lowerBase);
    this.serif = !this.mono && (/times|roman|serif|garamond|georgia|cambria|caladea|palatino|book|minion|century|cmr|lmroman|nimbusrom|mincho|song/.test(lowerBase) && !/sans/.test(lowerBase) || (!!(this.flags & 2) && !/sans|arial|helvet|calibri|carlito|verdana|tahoma|segoe/.test(lowerBase)));
  }

  FontInfo.prototype.decode = function (bytes) {
    // -> [{code, len, start}]
    const out = [];
    if (!this.isType0) {
      for (let i = 0; i < bytes.length; i++) out.push({ code: bytes[i], len: 1, start: i });
      return out;
    }
    const cs = this.codespace;
    for (let i = 0; i < bytes.length; ) {
      let matched = false;
      for (let len = 1; len <= 4 && i + len <= bytes.length; len++) {
        let code = 0;
        for (let k = 0; k < len; k++) code = code * 256 + bytes[i + k];
        if (cs.some((r) => r.len === len && code >= r.lo && code <= r.hi)) {
          out.push({ code, len, start: i });
          i += len;
          matched = true;
          break;
        }
      }
      if (!matched) {
        const len = Math.min(2, bytes.length - i);
        let code = 0;
        for (let k = 0; k < len; k++) code = code * 256 + bytes[i + k];
        out.push({ code, len, start: i });
        i += len;
      }
    }
    return out;
  };
  FontInfo.prototype.cid = function (code, len) {
    if (!this.isType0) return code;
    if (this.identity) return code;
    const cm = this.encCMap;
    if (!cm) return code;
    const k = ckey(code, len);
    if (cm.cid.has(k)) return cm.cid.get(k);
    for (const r of cm.cidRanges) if (r.len === len && code >= r.lo && code <= r.hi) return r.cid + (code - r.lo);
    return 0;
  };
  // width in 1/1000 of text space unit
  FontInfo.prototype.width = function (code, len) {
    if (this.isType0) {
      const cid = this.cid(code, len);
      if (this.wmap.has(cid)) return this.wmap.get(cid);
      if (this.addedW.has(cid)) return this.addedW.get(cid);
      return this.dw;
    }
    let w;
    if (this.widths && code >= this.firstChar && code < this.firstChar + this.widths.length) w = this.widths[code - this.firstChar];
    if (w === undefined || (w === 0 && this.stdMetrics && !this.embedded)) {
      if (this.stdMetrics && this.codeToName[code]) {
        try { w = this.stdMetrics.getWidthOfGlyph(this.codeToName[code]); } catch (e) {}
      }
      if (w === undefined) {
        const mw = this.pdf.num(this.pdf.get(this.desc, "MissingWidth"));
        w = mw !== undefined ? mw : 0;
      }
    }
    if (this.isType3) return w * this.fontMatrix[0] * 1000;
    return w;
  };
  FontInfo.prototype.unicode = function (code, len) {
    const k = ckey(code, len);
    if (this.toUni.has(k)) return this.toUni.get(k);
    if (!this.isType0 && this.codeToName) {
      const u = glyphToUni(this.codeToName[code]);
      if (u) return u;
    }
    return null;
  };
  FontInfo.prototype.codeBytes = function (code, len) {
    const out = [];
    for (let k = len - 1; k >= 0; k--) out.push(Math.floor(code / Math.pow(256, k)) & 0xff);
    return out;
  };
  FontInfo.prototype._fk = function () {
    if (this._fkFont !== undefined) return this._fkFont;
    this._fkFont = null;
    const src = this.fontFile2 || this.fontFileOT;
    if (src && this.fontkit) {
      try {
        const b = this.pdf.streamBytes(src);
        this._fkFont = this.fontkit.create(b instanceof Uint8Array ? b : new Uint8Array(b));
      } catch (e) { this._fkFont = null; }
    }
    return this._fkFont;
  };
  function glyphHasInk(g) {
    try { return g && g.path && g.path.commands && g.path.commands.length > 0; } catch (e) { return false; }
  }
  // Is this code drawable by the font (glyph present)?
  FontInfo.prototype._available = function (code, len, ch) {
    if (this.used.has(ckey(code, len))) return true;
    if (this.toUni.has(ckey(code, len)) && this.embedded) return true;
    if (this.isType3) {
      const n = this.codeToName[code];
      return !!(n && this.charProcs.has(n));
    }
    if (!this.embedded) {
      if (this.isType0) return false;
      if (this.stdMetrics) {
        const n = this.codeToName[code];
        try { return !!n && this.stdMetrics.getWidthOfGlyph(n) !== undefined; } catch (e) { return false; }
      }
      return !!this.codeToName[code];
    }
    const fk = this._fk();
    if (fk) {
      try {
        let g = null;
        if (this.isType0) {
          const cid = this.cid(code, len);
          const gid = this.cidToGid ? this.cidToGid.get(cid) || 0 : cid;
          if (gid > 0 && gid < fk.numGlyphs) g = fk.getGlyph(gid);
        } else if (ch) {
          g = fk.glyphForCodePoint(ch.codePointAt(0));
          if (!g || !g.id) g = fk.glyphForCodePoint(0xf000 + code);
        }
        if (g && g.id && (glyphHasInk(g) || /\s/.test(ch || ""))) return true;
        if (this.isSubset) return false;
      } catch (e) {}
    }
    if (this.charSet && this.codeToName) return this.charSet.has(this.codeToName[code]);
    if (this.isSubset) return false;
    // full embedded simple font: trust the width table
    if (!this.isType0 && this.widths) return code >= this.firstChar && code < this.firstChar + this.widths.length && this.widths[code - this.firstChar] > 0;
    return false;
  };
  // Encode a single character (string, may be a surrogate pair) -> {code,len} or null
  FontInfo.prototype.encodeChar = function (ch) {
    if (this.unsupported || this.vertical) return null;
    if (!this._rev) {
      this._rev = new Map();
      for (const [k, u] of this.toUni) {
        if (u && !this._rev.has(u)) {
          const len = Math.floor(k / 4294967296), code = k - len * 4294967296;
          this._rev.set(u, { code, len });
        }
      }
      if (!this.isType0 && this.codeToName) {
        for (let c = 0; c < 256; c++) {
          const u = glyphToUni(this.codeToName[c]);
          if (u && !this._rev.has(u)) this._rev.set(u, { code: c, len: 1 });
        }
      }
    }
    let r = (this._learned && this._learned.get(ch)) || this._rev.get(ch);
    if (r && this._available(r.code, r.len, ch)) return r;
    if (ch === " " && !this.isType0 && this._available(32, 1, ch) && this.width(32, 1) > 0) return { code: 32, len: 1 };
    // glyph present in an embedded TrueType program but never used yet
    if (this.isType0 && this.identity && !this.unsupported) {
      const fk = this._fk();
      if (fk) {
        try {
          const g = fk.glyphForCodePoint(ch.codePointAt(0));
          if (g && g.id && (glyphHasInk(g) || /\s/.test(ch))) {
            const cid = this.gidToCid ? this.gidToCid.get(g.id) : this.cidToGid ? undefined : g.id;
            if (cid !== undefined) {
              if (!this.wmap.has(cid) && !this.addedW.has(cid)) this.addedW.set(cid, Math.round((g.advanceWidth * 1000) / fk.unitsPerEm));
              return { code: cid, len: 2 };
            }
          }
        } catch (e) {}
      }
    }
    return null;
  };
  FontInfo.prototype.learn = function (u, code, len) {
    if (!this._learned) this._learned = new Map();
    if (!this._learned.has(u)) this._learned.set(u, { code, len });
  };
  // Persist widths of glyphs we started using.
  FontInfo.prototype.commit = function () {
    if (!this.isType0 || !this.addedW.size) return;
    const { P, ctx, N } = this.pdf;
    let W = this.pdf.get(this.cidFont, "W");
    if (!(W instanceof P.PDFArray)) {
      W = ctx.obj([]);
      this.cidFont.set(N("W"), W);
    }
    for (const [cid, w] of this.addedW) {
      W.push(ctx.obj(cid));
      W.push(ctx.obj([w]));
      this.wmap.set(cid, w);
    }
    this.addedW.clear();
  };

  // ───────────────────────── content interpreter ─────────────────────────
  function Interp(pdf, opts) {
    this.pdf = pdf;
    this.opts = opts || {};
    this.fontCache = new Map();
    this.streams = [];
    this.glyphs = [];
    this.shapes = []; // painted paths and images, as user-space boxes (used to find free space)
    this.formsSeen = new Set();
  }
  Interp.prototype.fontFor = function (resources, resName) {
    const pdf = this.pdf;
    const fd = pdf.get(resources, "Font");
    if (!fd || !fd.get) return null;
    const rawRef = fd.get(pdf.N(resName));
    if (!rawRef) return null;
    const key = rawRef instanceof pdf.P.PDFRef ? rawRef.toString() : rawRef;
    if (this.fontCache.has(key)) return this.fontCache.get(key);
    let f = null;
    try {
      const dict = pdf.lk(rawRef);
      if (dict instanceof pdf.P.PDFDict) f = new FontInfo(pdf, dict, this.opts);
    } catch (e) {
      f = null;
    }
    this.fontCache.set(key, f);
    return f;
  };

  Interp.prototype.runStream = function (info, ctm0, depth) {
    const pdf = this.pdf;
    const ops = (info.ops = parseContent(info.bytes));
    info.bts = [];
    const stack = [];
    let gs = {
      ctm: ctm0.slice(), fill: null, stroke: null, Tc: 0, Tw: 0, Th: 1, TL: 0, Tfs: 0, res: null, font: null, Tr: 0, Ts: 0,
    };
    let Tm = IDENT.slice(), Tlm = IDENT.slice();
    let curBT = -1;
    const self = this;
    const mcStack = []; // marked content: {actual: string|null, first: bool}
    const raw = (op) => latin1(info.bytes, op.s, op.e);
    const n = (op, i) => (op.args[i] && op.args[i].t === "num" ? op.args[i].v : 0);
    let path = null;
    const addPt = (x, y) => {
      const [ux, uy] = applyPt(gs.ctm, x, y);
      if (!path) path = [ux, uy, ux, uy];
      else { path[0] = Math.min(path[0], ux); path[1] = Math.min(path[1], uy); path[2] = Math.max(path[2], ux); path[3] = Math.max(path[3], uy); }
    };
    const paint = () => { if (path) self.shapes.push({ sid: info.id, box: path }); path = null; };

    function td(tx, ty) {
      Tlm = mul([1, 0, 0, 1, tx, ty], Tlm);
      Tm = Tlm.slice();
    }
    function show(op, opIndex, elems) {
      // elems: array of lexer values (str or num)
      op.elems = [];
      const f = gs.font;
      for (let ei = 0; ei < elems.length; ei++) {
        const el = elems[ei];
        const M = mul(Tm, gs.ctm);
        const mxLen = Math.hypot(M[0], M[1]) || 1;
        if (el.t === "num") {
          const tx = (-el.v / 1000) * gs.Tfs * gs.Th;
          op.elems.push({ kind: "num", v: el.v, txU: tx * mxLen });
          Tm = mul([1, 0, 0, 1, tx, 0], Tm);
          continue;
        }
        if (el.t !== "str") continue;
        const rec = { kind: "str", bytes: el.v, glyphs: [] };
        op.elems.push(rec);
        const codes = f ? f.decode(el.v) : el.v.map((c, i) => ({ code: c, len: 1, start: i }));
        for (const c of codes) {
          const M2 = mul(Tm, gs.ctm);
          const Trm = mul([gs.Tfs * gs.Th, 0, 0, gs.Tfs, 0, gs.Ts], M2);
          const w = f ? f.width(c.code, c.len) : 0;
          const isSpace = c.len === 1 && c.code === 32;
          const adv = ((w / 1000) * gs.Tfs + gs.Tc + (isSpace ? gs.Tw : 0)) * gs.Th;
          const mx = Math.hypot(M2[0], M2[1]) || 1;
          const dl = Math.hypot(Trm[0], Trm[1]) || 1;
          if (f) f.used.add(ckey(c.code, c.len));
          let uni = f ? f.unicode(c.code, c.len) : null;
          const mc = mcStack.length ? mcStack.find((m) => m.actual != null) : null;
          if (mc) { uni = mc.first ? mc.actual : ""; mc.first = false; }
          const g = {
            id: self.glyphs.length, sid: info.id, op: opIndex, el: op.elems.length - 1, bs: c.start, bl: c.len,
            code: c.code, len: c.len, uni, w, adv, advU: adv * mx,
            x: Trm[4], y: Trm[5], dx: Trm[0] / dl, dy: Trm[1] / dl, h: Math.hypot(Trm[2], Trm[3]),
            font: f, res: gs.res, Tfs: gs.Tfs, Th: gs.Th, Tc: gs.Tc, Tw: gs.Tw, Ts: gs.Ts, Tr: gs.Tr,
            Tm: Tm.slice(), ctm: gs.ctm.slice(), fill: gs.fill, stroke: gs.stroke, bt: curBT, mxLen: mx,
            vertical: !!(f && f.vertical),
          };
          self.glyphs.push(g);
          rec.glyphs.push(g.id);
          Tm = mul([1, 0, 0, 1, adv, 0], Tm);
        }
      }
    }

    for (let i = 0; i < ops.length; i++) {
      const op = ops[i];
      switch (op.op) {
        case "q": stack.push({ ...gs, ctm: gs.ctm.slice() }); break;
        case "Q": if (stack.length) gs = stack.pop(); break;
        case "cm": gs.ctm = mul([n(op, 0), n(op, 1), n(op, 2), n(op, 3), n(op, 4), n(op, 5)], gs.ctm); break;
        case "g": case "rg": case "k": gs.fill = raw(op); break;
        case "G": case "RG": case "K": gs.stroke = raw(op); break;
        case "cs": gs.fillCS = raw(op); gs.fill = gs.fillCS; break;
        case "CS": gs.strokeCS = raw(op); gs.stroke = gs.strokeCS; break;
        case "sc": case "scn": gs.fill = (gs.fillCS ? gs.fillCS + " " : "") + raw(op); break;
        case "SC": case "SCN": gs.stroke = (gs.strokeCS ? gs.strokeCS + " " : "") + raw(op); break;
        case "BT":
          Tm = IDENT.slice(); Tlm = IDENT.slice(); curBT = i;
          info.bts.push({ bt: i, et: ops.length });
          break;
        case "ET":
          if (info.bts.length) info.bts[info.bts.length - 1].et = i;
          op.btOf = curBT;
          curBT = -1;
          break;
        case "Tc": gs.Tc = n(op, 0); break;
        case "Tw": gs.Tw = n(op, 0); break;
        case "Tz": gs.Th = n(op, 0) / 100; break;
        case "TL": gs.TL = n(op, 0); break;
        case "Ts": gs.Ts = n(op, 0); break;
        case "Tr": gs.Tr = n(op, 0); break;
        case "Tf":
          gs.res = op.args[0] && op.args[0].t === "name" ? op.args[0].v : null;
          gs.Tfs = n(op, 1);
          gs.font = gs.res ? self.fontFor(info.resources, gs.res) : null;
          break;
        case "Td": case "TD": case "T*": case "Tm": {
          op.tlmBefore = Tlm.slice(); op.ctm = gs.ctm.slice(); op.TL = gs.TL; op.bt = curBT;
          if (op.op === "Td") td(n(op, 0), n(op, 1));
          else if (op.op === "TD") { gs.TL = -n(op, 1); td(n(op, 0), n(op, 1)); }
          else if (op.op === "T*") td(0, -gs.TL);
          else { Tlm = [n(op, 0), n(op, 1), n(op, 2), n(op, 3), n(op, 4), n(op, 5)]; Tm = Tlm.slice(); }
          break;
        }
        case "Tj": op.bt = curBT; show(op, i, op.args.slice(-1)); break;
        case "TJ": op.bt = curBT; show(op, i, op.args.length && op.args[op.args.length - 1].t === "arr" ? op.args[op.args.length - 1].v : []); break;
        case "'":
          op.tlmBefore = Tlm.slice(); op.ctm = gs.ctm.slice(); op.TL = gs.TL; op.bt = curBT;
          td(0, -gs.TL); show(op, i, op.args.slice(-1)); break;
        case '"':
          gs.Tw = n(op, 0); gs.Tc = n(op, 1);
          op.tlmBefore = Tlm.slice(); op.ctm = gs.ctm.slice(); op.TL = gs.TL; op.bt = curBT;
          td(0, -gs.TL); show(op, i, op.args.slice(-1)); break;
        case "m": case "l": addPt(n(op, 0), n(op, 1)); break;
        case "c": addPt(n(op, 0), n(op, 1)); addPt(n(op, 2), n(op, 3)); addPt(n(op, 4), n(op, 5)); break;
        case "v": case "y": addPt(n(op, 0), n(op, 1)); addPt(n(op, 2), n(op, 3)); break;
        case "re": addPt(n(op, 0), n(op, 1)); addPt(n(op, 0) + n(op, 2), n(op, 1) + n(op, 3)); break;
        case "S": case "s": case "f": case "F": case "f*": case "B": case "B*": case "b": case "b*": paint(); break;
        case "n": path = null; break;
        case "BMC": mcStack.push({ actual: null }); break;
        case "BDC": {
          const d = op.args[1] && op.args[1].t === "dict" ? op.args[1].v : null;
          const at = d && d.ActualText && d.ActualText.t === "str" ? d.ActualText.v : null;
          let actual = null;
          if (at) actual = at[0] === 0xfe && at[1] === 0xff ? utf16be(at.slice(2)) : String.fromCharCode.apply(null, at);
          mcStack.push({ actual, first: true });
          break;
        }
        case "EMC": mcStack.pop(); break;
        case "Do": {
          if (depth > 8) break;
          const nm = op.args[0] && op.args[0].v;
          const xd = pdf.get(info.resources, "XObject");
          if (!xd || !xd.get) break;
          const rawRef = xd.get(pdf.N(nm));
          const xo = pdf.lk(rawRef);
          const d = pdf.dictOf(xo);
          if (d && pdf.name(pdf.get(d, "Subtype")) === "Image") {
            path = null; addPt(0, 0); addPt(1, 0); addPt(0, 1); addPt(1, 1); paint();
            break;
          }
          if (!d || pdf.name(pdf.get(d, "Subtype")) !== "Form") break;
          const key = rawRef instanceof pdf.P.PDFRef ? rawRef.toString() : null;
          if (key && this.formsSeen.has(key)) break;
          if (key) this.formsSeen.add(key);
          let bytes;
          try { bytes = pdf.streamBytes(xo); } catch (e) { break; }
          if (!bytes) break;
          const mArr = pdf.arr(pdf.get(d, "Matrix"));
          const fm = mArr && mArr.length === 6 ? mArr.map((x) => pdf.num(x) || 0) : IDENT;
          let res = pdf.get(d, "Resources");
          const sub = { id: this.streams.length, kind: "form", ref: rawRef instanceof pdf.P.PDFRef ? rawRef : null, stream: xo, bytes, resources: res || info.resources, ownResources: !!res };
          this.streams.push(sub);
          this.runStream(sub, mul(fm, gs.ctm), depth + 1);
          break;
        }
        default: break;
      }
    }
  };

  // ───────────────────────── fallback fonts ─────────────────────────
  const FONT_FILES = {
    Carlito: { r: "Carlito-Regular.ttf", b: "Carlito-Bold.ttf", i: "Carlito-Italic.ttf", bi: "Carlito-BoldItalic.ttf" },
    Caladea: { r: "Caladea-Regular.ttf", b: "Caladea-Bold.ttf", i: "Caladea-Italic.ttf", bi: "Caladea-BoldItalic.ttf" },
    NotoSans: { r: "NotoSans-Regular.ttf", b: "NotoSans-Bold.ttf", i: "NotoSans-Italic.ttf", bi: "NotoSans-BoldItalic.ttf" },
    NotoSerif: { r: "NotoSerif-Regular.ttf", b: "NotoSerif-Bold.ttf", i: "NotoSerif-Italic.ttf", bi: "NotoSerif-BoldItalic.ttf" },
    Devanagari: { r: "NotoSansDevanagari-Regular.ttf", b: "NotoSansDevanagari-Bold.ttf" },
    Bengali: { r: "NotoSansBengali-Regular.ttf", b: "NotoSansBengali-Bold.ttf" },
    Gurmukhi: { r: "NotoSansGurmukhi-Regular.ttf", b: "NotoSansGurmukhi-Bold.ttf" },
    Gujarati: { r: "NotoSansGujarati-Regular.ttf", b: "NotoSansGujarati-Bold.ttf" },
    Tamil: { r: "NotoSansTamil-Regular.ttf", b: "NotoSansTamil-Bold.ttf" },
    Telugu: { r: "NotoSansTelugu-Regular.ttf", b: "NotoSansTelugu-Bold.ttf" },
    Kannada: { r: "NotoSansKannada-Regular.ttf", b: "NotoSansKannada-Bold.ttf" },
    Malayalam: { r: "NotoSansMalayalam-Regular.ttf", b: "NotoSansMalayalam-Bold.ttf" },
  };
  const styleKey = (b, i) => (b && i ? "bi" : b ? "b" : i ? "i" : "r");

  function FontPool(pdf, opts) {
    this.pdf = pdf;
    this.opts = opts;
    this.cache = new Map(); // key -> {pdfFont, fk, kind, label}
  }
  FontPool.prototype.standard = async function (name) {
    const key = "std:" + name;
    if (!this.cache.has(key)) {
      const pdfFont = await this.pdf.doc.embedFont(name);
      const set = new Set(pdfFont.getCharacterSet());
      this.cache.set(key, { key, kind: "std", pdfFont, label: name, has: (cp) => set.has(cp) });
    }
    return this.cache.get(key);
  };
  FontPool.prototype.custom = async function (family, sk) {
    const files = FONT_FILES[family];
    if (!files) return null;
    const file = files[sk] || files[sk === "bi" ? "b" : sk === "i" ? "r" : "r"] || files.r;
    const key = "ttf:" + file;
    if (this.cache.has(key)) return this.cache.get(key);
    let entry = null;
    try {
      if (!this.opts.fontkit || !this.opts.loadFontBytes) throw new Error("no font loader");
      const bytes = await this.opts.loadFontBytes(file);
      const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
      const fk = this.opts.fontkit.create(u8);
      const pdfFont = await this.pdf.doc.embedFont(u8, { subset: true });
      entry = { key, kind: "ttf", pdfFont, fk, label: family + (sk === "r" ? "" : "-" + sk), has: (cp) => fk.hasGlyphForCodePoint(cp) };
    } catch (e) {
      entry = null;
    }
    this.cache.set(key, entry);
    return entry;
  };
  // Pick a font able to draw `cluster` in the requested style.
  FontPool.prototype.pick = async function (cluster, want) {
    const cps = Array.from(cluster).map((c) => c.codePointAt(0));
    const script = cps.map(scriptOf).find(Boolean) || null;
    const sk = styleKey(want.bold, want.italic);
    const tries = [];
    if (script && FONT_FILES[script]) tries.push(() => this.custom(script, want.bold ? "b" : "r"));
    else if (script) return null; // Arabic, Hebrew, Thai… not bundled
    else {
      const fam = want.family || "";
      if (/calibri|carlito/.test(fam)) tries.push(() => this.custom("Carlito", sk));
      if (/cambria|caladea/.test(fam)) tries.push(() => this.custom("Caladea", sk));
      const std = want.mono
        ? ["Courier", "Courier-Bold", "Courier-Oblique", "Courier-BoldOblique"]
        : want.serif
          ? ["Times-Roman", "Times-Bold", "Times-Italic", "Times-BoldItalic"]
          : ["Helvetica", "Helvetica-Bold", "Helvetica-Oblique", "Helvetica-BoldOblique"];
      tries.push(() => this.standard(std[{ r: 0, b: 1, i: 2, bi: 3 }[sk]]));
      tries.push(() => this.custom(want.serif ? "NotoSerif" : "NotoSans", sk));
      tries.push(() => this.custom(want.serif ? "NotoSans" : "NotoSerif", sk));
    }
    for (const t of tries) {
      const f = await t();
      if (f && cps.every((cp) => f.has(cp))) return f;
    }
    return null;
  };

  // Encode text with an embedded fallback font into TJ pieces.
  // Returns {pieces:[{bytes|num|rise}], adv1000 (advance in 1/1000 em, without Tc), glyphCount, twCount}
  function encodeFallback(f, text) {
    if (f.kind === "std") {
      const pieces = [];
      let adv = 0;
      for (const ch of text) {
        const h = f.pdfFont.encodeText(ch).toString().replace(/[<>]/g, "");
        const w = f.pdfFont.widthOfTextAtSize(ch, 1000);
        pieces.push({ bytes: [parseInt(h.substr(0, 2), 16)], w, space: ch === " " });
        adv += w;
      }
      return { pieces, adv1000: adv };
    }
    const emb = f.pdfFont.embedder;
    const hexStr = f.pdfFont.encodeText(text).toString().replace(/[<>]/g, "");
    const ids = [];
    for (let i = 0; i < hexStr.length; i += 4) ids.push(parseInt(hexStr.substr(i, 4), 16));
    const run = emb.font.layout(text, emb.fontFeatures);
    const upm = emb.font.unitsPerEm;
    const sc = 1000 / upm;
    const pieces = [];
    let adv = 0;
    let rise = 0;
    for (let i = 0; i < run.glyphs.length && i < ids.length; i++) {
      const g = run.glyphs[i], p = run.positions[i];
      const advW = g.advanceWidth * sc;
      const xOff = (p.xOffset || 0) * sc, yOff = (p.yOffset || 0) * sc, xAdv = (p.xAdvance || 0) * sc;
      if (Math.abs(yOff - rise) > 0.01) { pieces.push({ rise: yOff }); rise = yOff; }
      if (Math.abs(xOff) > 0.01) pieces.push({ num: -xOff });
      pieces.push({ bytes: [(ids[i] >> 8) & 0xff, ids[i] & 0xff], w: advW });
      const corr = xAdv - xOff - advW;
      if (Math.abs(corr) > 0.01) pieces.push({ num: -corr });
      adv += xAdv;
    }
    if (rise) pieces.push({ rise: 0 });
    return { pieces, adv1000: adv };
  }

  function graphemes(text) {
    try {
      if (typeof Intl !== "undefined" && Intl.Segmenter) return Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text), (s) => s.segment);
    } catch (e) {}
    const out = [];
    for (const ch of text) {
      if (out.length && /\p{M}/u.test(ch)) out[out.length - 1] += ch;
      else out.push(ch);
    }
    return out;
  }

  // ───────────────────────── writing helpers ─────────────────────────
  function pdfNameStr(s) {
    let out = "/";
    for (const ch of String(s)) {
      const c = ch.charCodeAt(0);
      if (c < 0x21 || c > 0x7e || "#()<>[]{}/%".includes(ch)) out += "#" + (c < 16 ? "0" : "") + (c & 0xff).toString(16);
      else out += ch;
    }
    return out;
  }
  function serializeTJ(items) {
    let s = "[";
    let buf = [];
    let num = null;
    const flushB = () => { if (buf.length) { s += hex(buf); buf = []; } };
    const flushN = () => { if (num !== null) { if (Math.abs(num) > 1e-4) s += " " + fmt(num) + " "; num = null; } };
    for (const it of items) {
      if (it.b) { flushN(); buf = buf.concat(it.b); }
      else { flushB(); num = (num || 0) + it.n; }
    }
    flushB(); flushN();
    return s.replace(/\s+/g, " ").replace(/\[ /, "[").replace(/ \]$/, "]") + "] TJ";
  }

  function Emitter(A, ratio) {
    this.out = [];
    this.items = [];
    this.A = A;
    this.cur = { res: A.res, size: A.Tfs, Tc: A.Tc, Tw: A.Tw, Ts: A.Ts };
    this.Th = A.Th || 1;
    this.mx = A.mxLen || 1;
    this.cursor = 0;
    this.ratio = ratio;
  }
  Emitter.prototype.flush = function () {
    if (this.items.length) {
      if (this.items.some((i) => i.b)) this.out.push(serializeTJ(this.items));
      else {
        const n = this.items.reduce((a, i) => a + i.n, 0);
        if (Math.abs(n) > 1e-4) this.out.push("[" + fmt(n) + "] TJ");
      }
      this.items = [];
    }
  };
  Emitter.prototype.raw = function (s) { this.flush(); this.out.push(s); };
  Emitter.prototype.setFont = function (res, size) {
    if (res === this.cur.res && Math.abs(size - this.cur.size) < 1e-6) return;
    this.raw(pdfNameStr(res) + " " + fmt(size) + " Tf");
    this.cur.res = res;
    this.cur.size = size;
  };
  Emitter.prototype.setTc = function (v) { if (Math.abs(v - this.cur.Tc) > 1e-6) { this.raw(fmt(v) + " Tc"); this.cur.Tc = v; } };
  Emitter.prototype.setTw = function (v) { if (Math.abs(v - this.cur.Tw) > 1e-6) { this.raw(fmt(v) + " Tw"); this.cur.Tw = v; } };
  Emitter.prototype.setTs = function (v) { if (Math.abs(v - this.cur.Ts) > 1e-6) { this.raw(fmt(v) + " Ts"); this.cur.Ts = v; } };
  Emitter.prototype.moveTo = function (target) {
    const gap = target - this.cursor;
    if (Math.abs(gap) > 1e-3 && this.cur.size) {
      this.items.push({ n: -((gap / this.mx) * 1000) / (this.cur.size * this.Th) });
    }
    this.cursor = target;
  };
  Emitter.prototype.glyph = function (bytes, w1000, isSpace) {
    this.items.push({ b: bytes });
    this.cursor += ((w1000 / 1000) * this.cur.size + this.cur.Tc + (isSpace ? this.cur.Tw : 0)) * this.Th * this.mx;
  };
  Emitter.prototype.num = function (n) {
    this.items.push({ n });
    this.cursor += (-n / 1000) * this.cur.size * this.Th * this.mx;
  };


  // Glyphs of the page that belong to a line made of pdf.js text items.
  function matchLine(glyphs, members, claimed, d0, h0) {
    const own = [];
    for (const g of glyphs) {
      if (claimed.has(g.id)) continue;
      if (g.dx * d0[0] + g.dy * d0[1] < 0.95) continue;
      for (const m of members) {
        const t = m.transform;
        const l = Math.hypot(t[0], t[1]) || 1;
        const dx = t[0] / l, dy = t[1] / l;
        const h = Math.hypot(t[2], t[3]) || g.h || h0;
        const vx = g.x - t[4], vy = g.y - t[5];
        const along = vx * dx + vy * dy, perp = -vx * dy + vy * dx;
        if (Math.abs(perp) > 0.3 * h) continue;
        const wd = m.width > 0 ? m.width : h * String(m.str || "").length * 0.5;
        if (along < -0.08 * h) continue;
        if (along > wd - Math.min(0.08 * h, Math.max(g.advU, 0.01) * 0.5)) continue;
        own.push(g);
        break;
      }
    }
    // whitespace glyphs that sit between own glyphs in the same op belong to the line too
    if (own.length) {
      const byOp = new Map();
      for (const g of own) {
        const k = g.sid + ":" + g.op;
        const r = byOp.get(k) || [Infinity, -Infinity];
        byOp.set(k, [Math.min(r[0], g.id), Math.max(r[1], g.id)]);
      }
      const ids = new Set(own.map((g) => g.id));
      for (const [k, [a, b]] of byOp) {
        for (let id = a; id <= b; id++) {
          const g = glyphs[id];
          if (!ids.has(id) && !claimed.has(id) && g.sid + ":" + g.op === k && (g.uni == null || /^\s*$/.test(g.uni))) { own.push(g); ids.add(id); }
        }
      }
    }
    return own;
  }

  // Text of a line as the PDF itself declares it (ToUnicode, glyph names, ActualText).
  async function readLines(opts) {
    const P = opts.PDFLib;
    const doc = await P.PDFDocument.load(opts.pdfBytes, { updateMetadata: false });
    const pdf = Pdf(P, doc);
    const page = doc.getPage(opts.pageIndex);
    const resources = pdf.lk(page.node.getInheritableAttribute ? page.node.getInheritableAttribute(pdf.N("Resources")) : page.node.Resources());
    const contents = pdf.get(page.node, "Contents");
    const list = contents instanceof P.PDFArray ? contents.asArray().map(pdf.lk) : contents ? [contents] : [];
    const parts = [];
    for (const s of list) { const b = pdf.streamBytes(s); if (b) { parts.push(b); parts.push(toBytes("\n")); } }
    const it = new Interp(pdf, {});
    const info = { id: 0, kind: "page", bytes: concatBytes(parts), resources };
    it.streams.push(info);
    it.runStream(info, IDENT, 0);
    const claimed = new Set();
    return opts.lines.map((members) => {
      const t0 = members[0].transform;
      const dl = Math.hypot(t0[0], t0[1]) || 1;
      const d0 = [t0[0] / dl, t0[1] / dl];
      const h0 = Math.hypot(t0[2], t0[3]) || 10;
      const own = matchLine(it.glyphs, members, claimed, d0, h0);
      if (!own.length || own.some((g) => g.uni == null)) return null;
      own.forEach((g) => claimed.add(g.id));
      const al = (g) => (g.x - t0[4]) * d0[0] + (g.y - t0[5]) * d0[1];
      own.sort((a, b) => al(a) - al(b) || a.id - b.id);
      let s = "";
      own.forEach((g, i) => {
        if (i) {
          const p = own[i - 1];
          const gap = al(g) - (al(p) + p.advU);
          if (gap > 0.2 * h0) s += "\u0000";
        }
        s += g.uni;
      });
      return s.replace(/\s*\u0000+\s*/g, (m) => (/[^\u0000]/.test(m) ? m.replace(/\u0000/g, "") : " "));
    });
  }
  // ───────────────────────── main ─────────────────────────
  function cssToWant(css) {
    const s = String(css || "").toLowerCase();
    const first = s.split(",")[0].replace(/['"]/g, "").trim();
    return {
      family: first.replace(/\s+/g, ""),
      mono: /monospace|courier|consol|lucida console/.test(s),
      serif: /(^|[^-])serif/.test(s) && !/sans-serif/.test(s),
    };
  }

  async function applyEdits(opts) {
    const P = opts.PDFLib;
    const doc = await P.PDFDocument.load(opts.pdfBytes, { updateMetadata: false });
    if (opts.fontkit) doc.registerFontkit(opts.fontkit);
    const pdf = Pdf(P, doc);
    const page = doc.getPage(opts.pageIndex);
    page.node.normalize();
    const resources = page.node.Resources();
    const contents = pdf.get(page.node, "Contents");
    const list = contents instanceof P.PDFArray ? contents.asArray().map(pdf.lk) : contents ? [contents] : [];
    const parts = [];
    for (const s of list) {
      const b = pdf.streamBytes(s);
      if (b) { parts.push(b); parts.push(toBytes("\n")); }
    }
    const it = new Interp(pdf, { fontkit: opts.fontkit });
    const pageInfo = { id: 0, kind: "page", bytes: concatBytes(parts), resources, ownResources: true };
    it.streams.push(pageInfo);
    it.runStream(pageInfo, IDENT, 0);

    const pool = new FontPool(pdf, opts);
    const plans = new Map();
    const planFor = (sid) => {
      if (!plans.has(sid)) plans.set(sid, { removeG: new Set(), removeN: new Set(), numBefore: new Map(), blockBefore: new Map(), beforeOp: new Map(), afterOp: new Map(), posMod: new Map(), append: [], moveD: new Map(), preNum: new Map() });
      return plans.get(sid);
    };
    const resNames = new Map();
    function resNameFor(info, pdfFont) {
      const key = info.id + "|" + pdfFont.ref.toString();
      if (resNames.has(key)) return resNames.get(key);
      let resDict = info.kind === "page" || !info.ownResources ? resources : info.resources;
      let fd = pdf.get(resDict, "Font");
      if (!(fd instanceof P.PDFDict)) {
        fd = pdf.ctx.obj({});
        resDict.set(pdf.N("Font"), fd);
      }
      let i = 1, nm;
      do { nm = "QwkF" + i++; } while (fd.get(pdf.N(nm)));
      fd.set(pdf.N(nm), pdfFont.ref);
      resNames.set(key, nm);
      return nm;
    }
    function pageFonts(info) {
      const fd = pdf.get(info.resources, "Font");
      if (!fd || !fd.keys) return [];
      return fd.keys().map((k) => ({ res: k.decodeText(), f: it.fontFor(info.resources, k.decodeText()) })).filter((x) => x.f);
    }

    const claimed = new Set();
    const results = new Array(opts.edits.length).fill(null);
    // the glyphs of each edited line, matched in the same order as before
    {
      const seen = new Set();
      for (const edit of opts.edits) {
        try {
          const G = lineGeom(edit);
          edit._own = matchLine(it.glyphs, edit.members, seen, G.d0, G.h0);
          edit._own.forEach((g) => seen.add(g.id));
        } catch (e) {
          edit._own = null;
        }
      }
    }
    // long edits first flow on inside their paragraphs; the rest are rewritten in place
    try {
      await planAllWraps(opts.edits, results);
    } catch (e) {
      if (typeof console !== "undefined") console.warn("[QwikTextEngine] wrap skipped", e);
    }
    for (let i = 0; i < opts.edits.length; i++) {
      if (results[i]) continue;
      let r;
      try {
        r = await planEdit(opts.edits[i]);
      } catch (e) {
        r = { status: "skipped", message: e && e.message ? e.message : String(e) };
      }
      results[i] = r;
    }

    // keep the rest of each touched text object in place (or flowing after an edited line)
    for (const [sid, plan] of plans) {
      const info = it.streams[sid];
      const firstByBT = new Map();
      const note = (id) => {
        const g = it.glyphs[id];
        if (g.sid !== sid || g.bt < 0) return;
        const cur = firstByBT.get(g.bt);
        if (cur === undefined || id < cur) firstByBT.set(g.bt, id);
      };
      plan.removeG.forEach(note);
      plan.blockBefore.forEach((_, id) => note(id));
      plan.moveD.forEach((_, id) => note(id));
      for (const [bt, firstId] of firstByBT) walk(info, plan, bt, firstId);
    }
    // write streams
    for (const [sid, plan] of plans) {
      const info = it.streams[sid];
      const bytes = serializeStream(info, plan);
      if (info.kind === "page") {
        const ref = pdf.ctx.register(pdf.ctx.flateStream(bytes));
        page.node.set(pdf.N("Contents"), pdf.ctx.obj([ref]));
      } else if (info.ref) {
        const old = pdf.dictOf(info.stream);
        const ns = pdf.ctx.flateStream(bytes);
        for (const [k, v] of old.entries()) {
          const kn = k.decodeText();
          if (kn === "Length" || kn === "Filter" || kn === "DecodeParms" || kn === "DL") continue;
          ns.dict.set(k, v);
        }
        if (!info.ownResources && info.addedRes) ns.dict.set(pdf.N("Resources"), resources);
        pdf.ctx.assign(info.ref, ns);
      }
    }
    for (const f of it.fontCache.values()) if (f) f.commit();
    const out = await doc.save();
    return { bytes: out, results };

    // ───────── per-edit planning ─────────
    async function planEdit(edit, dry) {
      const m0 = edit.members[0];
      const t0 = m0.transform;
      const dl = Math.hypot(t0[0], t0[1]) || 1;
      const d0 = [t0[0] / dl, t0[1] / dl];
      const o0 = [t0[4], t0[5]];
      const h0 = Math.hypot(t0[2], t0[3]) || 10;
      const alongOf = (g) => (g.x - o0[0]) * d0[0] + (g.y - o0[1]) * d0[1];
      const perpOf = (g) => -(g.x - o0[0]) * d0[1] + (g.y - o0[1]) * d0[0];
      const st = edit.style || {};
      const newText = String(edit.newText == null ? "" : edit.newText);

      // 1. find the glyphs of this line
      let own = edit._own ? edit._own.slice() : matchLine(it.glyphs, edit.members, claimed, d0, h0);
      if (!dry) own.forEach((g) => claimed.add(g.id));
      own.sort((a, b) => alongOf(a) - alongOf(b) || a.id - b.id);
      // learn unicode values the font does not declare from the text pdf.js extracted
      if (own.some((g) => g.uni == null)) {
        const pdfChars = Array.from(edit.members.map((m) => m.str || "").join("").replace(/\s+/g, ""));
        const ink = own.filter((g) => !(g.uni != null && /^\s+$/.test(g.uni)));
        if (pdfChars.length === ink.length) {
          ink.forEach((g, i) => {
            if (g.uni == null) { g.uni = pdfChars[i]; if (g.font) g.font.learn(pdfChars[i], g.code, g.len); }
          });
        }
      }

      const A = own[0];
      const sameStream = own.every((g) => g.sid === (A && A.sid));
      const invisible = own.length && own.every((g) => g.Tr === 3 || g.Tr === 7);
      const fontOk = A && A.font && !A.font.unsupported && !A.font.vertical && A.Tfs !== 0 && A.Th !== 0;

      const ratio = st.sizeRatio && Math.abs(st.sizeRatio - 1) > 0.01 ? st.sizeRatio : 1;
      const fontChange = st.bold != null || st.italic != null || !!st.family;

      if (!own.length || !sameStream || invisible || !fontOk) {
        if (dry) return { status: "nowrap" };
        // ── fallback: remove what we can, then draw the new text on top ──
        const canRemove = own.length && fontOk && own.every((g) => g.bt >= 0);
        if (canRemove) removeGlyphs(own);
        return await legacyDraw(edit, own, { cover: !canRemove || invisible, d0, o0, h0, ratio, st, newText });
      }

      const info = it.streams[A.sid];
      const plan = planFor(A.sid);
      const origFont = A.font;
      const want = {
        bold: st.bold != null ? st.bold : origFont.bold,
        italic: st.italic != null ? st.italic : origFont.italic,
        serif: origFont.serif, mono: origFont.mono, family: origFont.family,
      };
      if (st.family) Object.assign(want, cssToWant(st.family));

      // 2. what changed in the text?
      const gl = own;
      const gapBefore = gl.map((g, i) => (i === 0 ? 0 : alongOf(g) - (alongOf(gl[i - 1]) + gl[i - 1].advU)));
      const softGap = 0.08 * h0;
      const hasComplex = Array.from(newText).some((c) => COMPLEX.has(scriptOf(c.codePointAt(0))));
      const origStr = gl.map((g) => g.uni || "").join("");
      const textChanged = newText.trim() !== String(edit.origText || origStr).trim();
      if (!textChanged && ratio === 1 && !fontChange && !st.color && !st.spacingEm && !st.rise && !st.underline && !st.strike && !st.bg) {
        return { status: "unchanged" };
      }
      const full = fontChange || (hasComplex && textChanged);
      const { kp, ks, ip, js, prefixGap } = diffLine(gl, newText, full, textChanged, gapBefore, softGap);
      const prefix = full ? [] : gl.slice(0, kp);
      const suffix = full ? [] : gl.slice(ks);
      const removed = full ? gl.slice() : gl.slice(kp, ks);
      const midText = full ? newText : newText.slice(ip, js);

      // 3. segment the new text into font runs
      const runs = await buildRuns(midText, { origFont, A, info, fontChange, st, want });

      // 4. build the replacement block, written where the line starts
      const a0 = alongOf(A);
      const em = new Emitter(A, ratio);
      const strokeMode = [1, 2, 5, 6].includes(A.Tr);
      if (st.color) {
        const [r, g, b] = hexToRgb(st.color).map(fmt);
        em.raw(`${r} ${g} ${b} rg` + (strokeMode ? ` ${r} ${g} ${b} RG` : ""));
      }
      const sizeA = A.Tfs * ratio;
      if (st.spacingEm) em.setTc(A.Tc + st.spacingEm * sizeA);
      if (st.rise) em.setTs(A.Ts + (st.rise === "super" ? 0.33 : -0.14) * A.Tfs);
      const t3 = origFont.isType3 ? Math.abs(origFont.fontMatrix[3]) * 1000 || 1 : 1;
      const tgt = (g) => (alongOf(g) - a0) * ratio;
      const emitOrig = (g) => {
        em.setFont(g.res, g.Tfs * ratio);
        em.moveTo(tgt(g) + shift);
        em.glyph(g.font.codeBytes(g.code, g.len), g.w, g.len === 1 && g.code === 32);
      };
      let shift = 0;
      for (const g of prefix) emitOrig(g);
      // where the new text starts
      const end = (g) => alongOf(g) + g.advU;
      let startOld;
      if (removed.length) startOld = alongOf(removed[0]);
      else if (prefixGap && suffix.length) startOld = alongOf(suffix[0]);
      else if (prefix.length) startOld = end(prefix[prefix.length - 1]);
      else if (suffix.length) startOld = alongOf(suffix[0]);
      else startOld = a0;
      const startTarget = (startOld - a0) * ratio;
      if (runs.length || removed.length) em.moveTo(Math.max(startTarget, prefix.length ? em.cursor : startTarget));
      const fbUsed = emitRuns(em, runs, { sizeA, origFont, info, t3, dry });
      if (suffix.length) {
        const s0 = suffix[0];
        let gapOld;
        if (removed.length) gapOld = alongOf(s0) - end(removed[removed.length - 1]);
        else if (prefixGap) gapOld = 0;
        else if (prefix.length) gapOld = alongOf(s0) - end(prefix[prefix.length - 1]);
        else gapOld = 0;
        if (runs.length || removed.length) shift = em.cursor + Math.max(0, gapOld) * ratio - tgt(s0);
        for (const g of suffix) emitOrig(g);
      }
      // restore the text state for whatever follows in the stream
      em.setFont(A.res, A.Tfs);
      em.setTc(A.Tc);
      em.setTs(A.Ts);
      if (st.color) em.raw((A.fill || "0 g") + (strokeMode ? " " + (A.stroke || "0 G") : ""));
      em.flush();
      const blockRaw = em.out.join("\n");
      const oldEnd = end(gl[gl.length - 1]);
      const newEnd = a0 + em.cursor;
      const D = newEnd - oldEnd;
      if (dry) return { status: "dry", dryEnd: newEnd };

      // 5. record the changes
      removeGlyphs(gl);
      plan.blockBefore.set(A.id, { raw: blockRaw, advU: em.cursor });

      // decorations and highlight, drawn outside the text object
      const bt = info.bts.find((b) => b.bt === A.bt);
      const decoW = newEnd - a0;
      if (st.bg || st.underline || st.strike) {
        const inv = invert(A.ctm) || IDENT;
        const P0 = [A.x, A.y];
        const nrm = [-d0[1], d0[0]];
        const hh = A.h * ratio;
        const quad = (b0, b1) => {
          const pts = [[0, b0], [decoW, b0], [decoW, b1], [0, b1]].map(([u, v]) => applyPt(inv, P0[0] + d0[0] * u + nrm[0] * v, P0[1] + d0[1] * u + nrm[1] * v));
          return pts.map((p, i) => fmt(p[0]) + " " + fmt(p[1]) + (i ? " l" : " m")).join(" ") + " h f";
        };
        if (st.bg) {
          const [r, g, b] = hexToRgb(st.bg).map(fmt);
          const s = `q ${r} ${g} ${b} rg ${quad(-0.22 * hh, 0.9 * hh)} Q`;
          if (bt) plan.beforeOp.set(bt.bt, (plan.beforeOp.get(bt.bt) || "") + s + "\n");
          else plan.append.push(s);
        }
        const lineCol = st.color || edit.fgHex || "#000000";
        const [r, g, b] = hexToRgb(lineCol).map(fmt);
        const th = Math.max(0.05 * hh, 0.3);
        let s = "";
        if (st.underline) s += `q ${r} ${g} ${b} rg ${quad(-0.12 * hh - th / 2, -0.12 * hh + th / 2)} Q\n`;
        if (st.strike) s += `q ${r} ${g} ${b} rg ${quad(0.3 * hh - th / 2, 0.3 * hh + th / 2)} Q\n`;
        if (s) {
          if (bt && bt.et < info.ops.length) plan.afterOp.set(bt.et, (plan.afterOp.get(bt.et) || "") + s);
          else plan.append.push(s);
        }
      }

      // text after the line, in the same text object and on the same baseline, follows the new end
      const move = new Set();
      if (Math.abs(D) > 1e-3) {
        const cands = it.glyphs.filter((g) => g.sid === A.sid && !claimed.has(g.id) && g.bt >= 0 && Math.abs(perpOf(g)) < 0.3 * h0 && alongOf(g) > oldEnd - 0.3 * h0 && g.dx * d0[0] + g.dy * d0[1] > 0.95);
        cands.sort((a, b) => alongOf(a) - alongOf(b));
        let prevEnd = oldEnd;
        for (const g of cands) {
          const a = alongOf(g);
          if (a - prevEnd > 1.0 * h0) break;
          move.add(g.id);
          prevEnd = Math.max(prevEnd, a + g.advU);
        }
      }
      for (const id of move) plan.moveD.set(id, D);
      const keptOriginal = !fontChange && runs.every((r) => r.kind !== "fb");
      return {
        status: keptOriginal ? "exact" : "fallback",
        fallbackText: fbUsed,
        fallbackFonts: Array.from(new Set(runs.filter((r) => r.kind === "fb").map((r) => r.entry.label))),
        font: origFont.baseFont.replace(/^[A-Z]{6}\+/, ""),
      };
    }


    // Which glyphs at the start and end of a line the new text leaves as they are.
    function diffLine(gl, newText, full, textChanged, gapBefore, softGap) {
      let kp = 0, ip = 0, prefixGap = false;
      let ks = gl.length, js = newText.length;
      if (!full && !textChanged) { kp = ks = gl.length; ip = js = newText.length; }
      else if (!full) {
        let usedGap = -1;
        while (kp < gl.length && ip < newText.length) {
          const g = gl[kp];
          if (newText[ip] === " " && g.uni !== " " && kp > 0 && gapBefore[kp] > softGap && usedGap !== kp) { ip++; usedGap = kp; prefixGap = true; continue; }
          const u = g.uni;
          if (u === "") { kp++; continue; }
          if (u && newText.startsWith(u, ip)) { ip += u.length; kp++; prefixGap = false; continue; }
          break;
        }
        let usedGap2 = -1;
        while (ks > kp && js > ip) {
          const g = gl[ks - 1];
          const u = g.uni;
          if (u === "") { ks--; continue; }
          if (u && js - u.length >= ip && newText.endsWith(u, js)) { js -= u.length; ks--; continue; }
          // a space typed where the PDF only had a gap
          if (newText[js - 1] === " " && ks < gl.length && gapBefore[ks] > softGap && usedGap2 !== ks && !(prefixGap && ks === kp)) { js--; usedGap2 = ks; continue; }
          break;
        }
        // never let a suffix space consume the gap the prefix already used
      }
      return { kp, ks, ip, js, prefixGap };
    }

    // Split new text into runs, each drawn with one font: the line's own font where it has the glyphs.
    async function buildRuns(midText, c) {
      const { origFont, A, info, fontChange, st, want } = c;
      const runs = [];
      if (midText.length) {
        let siblings = null;
        for (const cl of graphemes(midText)) {
          const isSpace = /^\s+$/.test(cl);
          const cps = Array.from(cl);
          const complex = cps.some((c) => COMPLEX.has(scriptOf(c.codePointAt(0))));
          let choice = null;
          if (isSpace && runs.length) {
            const last = runs[runs.length - 1];
            if (last.kind === "orig" && last.font.encodeChar(" ")) choice = last;
            else if (last.kind === "fb" && last.entry.has(32)) choice = last;
            if (choice) { choice.text += " "; continue; }
          }
          if (!fontChange && !complex) {
            const codes = cps.map((c) => origFont.encodeChar(c));
            if (codes.every(Boolean)) choice = { kind: "orig", font: origFont, res: A.res };
          }
          if (!choice && fontChange && (st.bold != null || st.italic != null) && !st.family && !complex) {
            if (!siblings) siblings = pageFonts(info).filter((x) => x.f !== origFont && x.f.family === origFont.family);
            const sib = siblings.find((x) => x.f.bold === want.bold && x.f.italic === want.italic && cps.every((c) => x.f.encodeChar(c)));
            if (sib) choice = { kind: "orig", font: sib.f, res: sib.res };
          }
          if (!choice && isSpace) choice = { kind: "gap" };
          if (!choice) {
            const entry = await pool.pick(cl, want);
            if (!entry) throw new Error("This font has no way to show: " + cl);
            choice = { kind: "fb", entry, complex };
          }
          const last = runs[runs.length - 1];
          const same = last && last.kind === choice.kind && (choice.kind === "gap" || (choice.kind === "orig" ? last.font === choice.font : last.entry === choice.entry));
          if (same) last.text += cl;
          else runs.push(Object.assign({}, choice, { text: cl }));
        }
      }
      return runs;
    }

    // Write runs made by buildRuns into an emitter; returns the text drawn with fallback fonts.
    function emitRuns(em, runs, o) {
      const { sizeA, origFont, info, t3 } = o;
      let fbUsed = "";
      for (const run of runs) {
        if (run.kind === "orig") {
          em.setFont(run.res, sizeA);
          for (const ch of run.text) {
            const c = run.font.encodeChar(ch);
            if (c) em.glyph(run.font.codeBytes(c.code, c.len), run.font.width(c.code, c.len), c.len === 1 && c.code === 32);
            else em.num(-250);
          }
        } else if (run.kind === "gap") {
          em.num(-(origFont.mono ? 600 : origFont.serif ? 250 : 278) * run.text.length);
        } else {
          fbUsed += run.text;
          const res = o.dry ? "QwkDry" : resNameFor(info, run.entry.pdfFont);
          const baseTs = em.cur.Ts, baseTc = em.cur.Tc;
          em.setFont(res, sizeA * t3);
          if (run.complex) em.setTc(0);
          const enc = encodeFallback(run.entry, run.text);
          for (const p of enc.pieces) {
            if (p.rise !== undefined) em.setTs(baseTs + (p.rise / 1000) * em.cur.size);
            else if (p.num !== undefined) em.num(p.num);
            else em.glyph(p.bytes, p.w, !!p.space);
          }
          em.setTs(baseTs);
          em.setTc(baseTc);
        }
      }
      return fbUsed;
    }

    // ───────── wrapping: long edits flow on inside their paragraph ─────────
    // When an edited line no longer fits its paragraph, the words after the edit move on to the
    // following lines of the same paragraph (and, where the page is empty below it, to new lines),
    // keeping each word's own font, size, colour and the paragraph's line spacing.
    function lineGeom(edit) {
      const t0 = edit.members[0].transform;
      const dl = Math.hypot(t0[0], t0[1]) || 1;
      const d0 = [t0[0] / dl, t0[1] / dl];
      const o0 = [t0[4], t0[5]];
      const al = (x, y) => (x - o0[0]) * d0[0] + (y - o0[1]) * d0[1];
      const pp = (x, y) => -(x - o0[0]) * d0[1] + (y - o0[1]) * d0[0];
      return { d0, o0, n0: [-d0[1], d0[0]], h0: Math.hypot(t0[2], t0[3]) || 10, al, pp, ga: (g) => al(g.x, g.y), gp: (g) => pp(g.x, g.y) };
    }
    function isWs(g) { return g.uni != null ? /^\s+$/.test(g.uni) : g.len === 1 && g.code === 32; }

    // Rows of text on the page that run in the direction of the edited line.
    function pageRows(G, hA) {
      const visible = (g) => g.Tr !== 3 && g.Tr !== 7 && !g.vertical;
      const same = it.glyphs.filter((g) => visible(g) && g.dx * G.d0[0] + g.dy * G.d0[1] > 0.999 && Math.abs(g.h - hA) <= 0.04 * hA);
      const pts = same.map((g) => ({ g, a: G.ga(g), p: G.gp(g) })).sort((x, y) => y.p - x.p);
      const segs = [];
      let i = 0;
      while (i < pts.length) {
        let j = i;
        while (j < pts.length && pts[i].p - pts[j].p < 0.2 * hA) j++;
        const cl = pts.slice(i, j).sort((x, y) => x.a - y.a || x.g.id - y.g.id);
        let cur = null, end = -Infinity;
        for (const q of cl) {
          if (!cur || q.a - end > 1.5 * hA) { cur = { gl: [], ps: [] }; segs.push(cur); end = -Infinity; }
          cur.gl.push(q.g);
          cur.ps.push(q.p);
          end = Math.max(end, q.a + q.g.advU);
        }
        i = j;
      }
      for (const s of segs) {
        const ink = s.gl.filter((g) => !isWs(g));
        const base = ink.length ? ink : s.gl;
        s.left = Math.min(...base.map(G.ga));
        s.right = Math.max(...base.map((g) => G.ga(g) + g.advU));
        const ps = base.map(G.gp).sort((a, b) => a - b);
        s.p = ps[ps.length >> 1];
        s.ids = new Set(s.gl.map((g) => g.id));
      }
      // glyphs of another size or direction inside a row (superscripts, symbols…) make it one we leave alone
      for (const g of it.glyphs) {
        if (!visible(g)) continue;
        if (g.dx * G.d0[0] + g.dy * G.d0[1] > 0.999 && Math.abs(g.h - hA) <= 0.04 * hA) continue;
        const a = G.ga(g), p = G.gp(g);
        for (const s of segs) if (!s.mixed && p > s.p - 0.4 * hA && p < s.p + 0.8 * hA && a > s.left - 0.2 * hA && a < s.right + 0.2 * hA) s.mixed = true;
      }
      return segs;
    }

    // Boxes of everything drawn on the page, in the line's own coordinates.
    function inkBoxes(G) {
      const out = [];
      const box = (pts) => {
        const a = pts.map(([x, y]) => G.al(x, y)), p = pts.map(([x, y]) => G.pp(x, y));
        return [Math.min(...a), Math.min(...p), Math.max(...a), Math.max(...p)];
      };
      for (const g of it.glyphs) {
        if (g.Tr === 3 || g.Tr === 7) continue;
        const d = [g.dx, g.dy], n = [-g.dy, g.dx], w = g.advU || 0.5 * g.h;
        const c = (u, v) => [g.x + d[0] * u + n[0] * v, g.y + d[1] * u + n[1] * v];
        out.push({ id: g.id, b: box([c(0, -0.2 * g.h), c(w, -0.2 * g.h), c(0, 0.75 * g.h), c(w, 0.75 * g.h)]) });
      }
      for (const s of it.shapes) {
        const [x0, y0, x1, y1] = s.box;
        out.push({ shape: true, b: box([[x0, y0], [x1, y0], [x0, y1], [x1, y1]]) });
      }
      return out;
    }

    function wrapContext(idx, edits, ownerOf) {
      const edit = edits[idx];
      const st = edit.style || {};
      if (st.sizeRatio && Math.abs(st.sizeRatio - 1) > 0.01) return null;
      const G = lineGeom(edit);
      const own = (edit._own || []).slice().sort((a, b) => G.ga(a) - G.ga(b) || a.id - b.id);
      if (!own.length) return null;
      const A = own[0];
      const hA = A.h;
      const okGlyph = (g) => g.font && !g.font.unsupported && !g.font.vertical && g.Tfs !== 0 && g.Th !== 0 && g.Tr !== 3 && g.Tr !== 7 && g.bt >= 0 && g.sid === A.sid && Math.abs(g.Th - A.Th) < 1e-3;
      if (!own.every(okGlyph) || A.font.vertical) return null;
      const segs = pageRows(G, hA);
      const R0 = segs.find((s) => s.ids.has(A.id));
      if (!R0 || R0.mixed || !R0.gl.every(okGlyph)) return null;
      const editOk = (j) => { const e = edits[j], r = (e.style || {}).sizeRatio; return (!r || Math.abs(r - 1) <= 0.01) && e._own.every((o) => o.sid === A.sid); };
      const rowOk = (s) => !s.mixed && s.gl.every(okGlyph) && s.gl.every((g) => !ownerOf.has(g.id) || (editOk(ownerOf.get(g.id)) && edits[ownerOf.get(g.id)]._own.every((o) => s.ids.has(o.id))));
      if (!rowOk(R0)) return null;
      const spaceW = (() => {
        const c = A.font.encodeChar(" ");
        const w = c ? A.font.width(c.code, c.len) : 250;
        return ((w / 1000) * A.Tfs + A.Tc) * A.Th * A.mxLen;
      })();
      const firstWord = (s) => {
        let end = s.left;
        for (let k = 0; k < s.gl.length; k++) {
          const g = s.gl[k];
          if (isWs(g)) { if (k) break; else continue; }
          const a = G.ga(g);
          if (k && a - end > 0.08 * hA) break;
          end = Math.max(end, a + g.advU);
        }
        return end - s.left;
      };
      // neighbouring rows: same column, regular spacing
      const near = (s, dir, L) => {
        let best = null;
        for (const c of segs) {
          if (c === s) continue;
          const dp = (s.p - c.p) * dir;
          if (L ? Math.abs(dp - L) > 0.12 * hA : dp < 0.95 * hA || dp > 2.2 * hA) continue;
          if (c.left > s.right || c.right < s.left - 3 * hA) continue;
          if (Math.abs(c.left - s.left) > 3 * hA) continue;
          if (!best || Math.abs(c.left - s.left) < Math.abs(best.left - s.left)) best = c;
        }
        return best;
      };
      // line spacing: the closer of the rows just above and just below (a wider gap is a paragraph break)
      const nUp = near(R0, -1, 0), nDn = near(R0, 1, 0);
      const gUp = nUp ? nUp.p - R0.p : 0, gDn = nDn ? R0.p - nDn.p : 0;
      let L = gUp && gDn ? Math.min(gUp, gDn) : gUp || gDn;
      const down = [], up = [];
      for (let s = R0, k = 0; L && k < 400; k++) {
        const c = near(s, 1, L);
        if (!c) break;
        if (down.length && Math.abs(c.left - down[0].left) > 0.35 * hA) break;
        down.push(c);
        s = c;
      }
      for (let s = R0, k = 0; L && k < 400; k++) {
        const c = near(s, -1, L);
        if (!c) break;
        const ref = down.length ? down[0].left : R0.left;
        if (c.left < ref - 0.35 * hA || c.left > ref + 3 * hA) break;
        up.push(c);
        s = c;
        if (Math.abs(c.left - ref) > 0.35 * hA) break; // an indented first line starts the paragraph
      }
      // keep only rows joined by soft line breaks (the next word did not fit)
      const chain = up.slice().reverse().concat([R0], down);
      const Wmax = Math.max(...chain.map((s) => s.right));
      const fullRows = chain.slice(0, -1).filter((s) => Math.abs(s.right - Wmax) < 0.3 + 0.03 * hA);
      const looksJustified = fullRows.length >= 2 && fullRows.length >= chain.length - 2;
      const rowText = (s) => s.gl.map((g) => g.uni || "").join("").trim();
      const soft = (p, q) => {
        if (p.right + spaceW + firstWord(q) <= Wmax - 0.02 * hA) return false; // the next word would have fitted: a hard break
        // the widest line of ragged text tells us nothing about the column width: use the sentence
        if (!looksJustified && p.right >= Wmax - 0.5 * spaceW && /[.!?:;]["')\u201d\u2019]?$/.test(rowText(p)) && /^["'(\u201c\u2018]?[A-Z0-9\u2022\u2013\u2014-]/.test(rowText(q))) return false;
        return true;
      };
      const para = [R0];
      for (let k = 0, prev = R0; k < down.length; k++) {
        if (!soft(prev, down[k])) break;
        para.push(down[k]);
        prev = down[k];
      }
      const above = [];
      for (let k = 0, next = R0; k < up.length; k++) {
        if (!soft(up[k], next)) break;
        above.push(up[k]);
        next = up[k];
      }
      // narrow ragged blocks (addresses, lists, table cells) are lines of their own
      const blockW = Math.max(...above.concat(para).map((s) => s.right)) - Math.min(...above.concat(para).map((s) => s.left));
      if (!looksJustified && blockW < 15 * hA) { para.length = 1; above.length = 0; }
      // rows we may rewrite: the edited row and the paragraph rows below it, while they can be rewritten
      let rows = [R0];
      for (let k = 1; k < para.length; k++) { if (!rowOk(para[k])) break; rows.push(para[k]); }
      const all = above.slice().reverse().concat(para);
      // page box in line coordinates
      const cb = page.getCropBox ? page.getCropBox() : page.getSize();
      const bx = cb.x || 0, by = cb.y || 0;
      const corners = [[bx, by], [bx + cb.width, by], [bx, by + cb.height], [bx + cb.width, by + cb.height]];
      const pa = corners.map(([x, y]) => G.al(x, y)), pq = corners.map(([x, y]) => G.pp(x, y));
      const pg = { a0: Math.min(...pa), a1: Math.max(...pa), p0: Math.min(...pq), p1: Math.max(...pq) };
      let W, align = "left", paraLeft = rows.length > 1 ? rows[1].left : R0.left;
      if (above.length && rows.length === 1) paraLeft = R0.left;
      if (all.length > 1) {
        W = Math.max(...all.map((s) => s.right));
      } else {
        // a line on its own may grow until it meets something on its row or the page margin
        const margin = Math.max(18, Math.min(72, R0.left - pg.a0));
        let right = pg.a1 - margin;
        const centre = (pg.a0 + pg.a1) / 2;
        if (Math.abs((R0.left + R0.right) / 2 - centre) < 2 && R0.left - pg.a0 > 0.12 * (pg.a1 - pg.a0)) {
          align = "center";
          const tm = Math.max(18, Math.min(...it.glyphs.filter((g) => g.Tr !== 3 && g.Tr !== 7 && !isWs(g)).map(G.ga)) - pg.a0);
          right = pg.a1 - tm;
          paraLeft = pg.a0 + tm;
        } else {
          for (const o of inkBoxes(G)) {
            if (o.id !== undefined && R0.ids.has(o.id)) continue;
            const b = o.b;
            if (b[1] < R0.p + 0.75 * hA && b[3] > R0.p - 0.2 * hA && b[0] >= R0.right - 0.1 * hA) right = Math.min(right, b[0] - hA);
          }
        }
        W = Math.max(R0.right, right);
      }
      const notLast = all.filter((s) => s !== para[para.length - 1]);
      const justified = notLast.length >= 2 && notLast.every((s) => Math.abs(s.right - W) < 0.3 + 0.03 * hA);
      if (!L) L = 1.2 * hA;
      return { idx, edit, G, own, A, hA, R0, rows, para, above, rowOk, editOk, W, L, align, paraLeft, justified, spaceW, segs, pg, single: all.length === 1 };
    }

    // Atoms of a row: kept glyphs, new text (from edits) and word breaks.
    function rowAtoms(ctx, s, edits, ownerOf, used) {
      const { G, hA } = ctx;
      const out = [];
      const sp = () => { if (out.length && out[out.length - 1].t !== "sp") out.push({ t: "sp" }); };
      let prevEnd = null;
      const pushGlyph = (g) => {
        const a = G.ga(g);
        if (isWs(g)) { sp(); prevEnd = a + g.advU; return; }
        if (prevEnd !== null && a - prevEnd > 0.08 * hA) sp();
        out.push({ t: "g", g });
        prevEnd = a + g.advU;
      };
      for (let k = 0; k < s.gl.length; k++) {
        const g = s.gl[k];
        const j = ownerOf.has(g.id) ? ownerOf.get(g.id) : -1;
        if (j < 0) { pushGlyph(g); continue; }
        if (used.has(j)) continue;
        used.add(j);
        const e = edits[j];
        const st = e.style || {};
        const ge = lineGeom(e);
        const gl = e._own.slice().sort((a, b) => ge.ga(a) - ge.ga(b) || a.id - b.id);
        const A = gl[0];
        const newText = String(e.newText == null ? "" : e.newText).replace(/\s+/g, " ");
        const styled = st.bold != null || st.italic != null || !!st.family || !!st.color || !!st.spacingEm || !!st.rise || !!st.underline || !!st.strike || !!st.bg;
        const hasComplex = Array.from(newText).some((c) => COMPLEX.has(scriptOf(c.codePointAt(0))));
        const origStr = gl.map((x) => x.uni || "").join("");
        const textChanged = newText.trim() !== String(e.origText || origStr).replace(/\s+/g, " ").trim();
        const piece = { t: "x", j, A, st, text: "" };
        const addText = (txt) => {
          for (const ch of txt) {
            if (/\s/.test(ch)) { sp(); continue; }
            const last = out[out.length - 1];
            if (last && last.t === "x" && last.j === j) last.text += ch;
            else out.push(Object.assign({}, piece, { text: ch }));
          }
        };
        if (styled || (hasComplex && textChanged)) {
          if (prevEnd !== null && G.ga(A) - prevEnd > 0.08 * hA) sp();
          addText(newText);
        } else {
          const gapBefore = gl.map((x, i) => (i === 0 ? 0 : ge.ga(x) - (ge.ga(gl[i - 1]) + gl[i - 1].advU)));
          const softGap = 0.08 * ge.h0;
          const { kp, ks, ip, js, prefixGap } = diffLine(gl, newText, false, textChanged, gapBefore, softGap);
          for (let q = 0; q < kp; q++) pushGlyph(gl[q]);
          if (!kp && prevEnd !== null && G.ga(A) - prevEnd > 0.08 * hA) sp();
          if (prefixGap) sp();
          addText(newText.slice(ip, js));
          if (ks < gl.length && (gapBefore[ks] > softGap || /\s$/.test(newText.slice(0, js)))) sp();
          prevEnd = null;
          for (let q = ks; q < gl.length; q++) pushGlyph(gl[q]);
        }
        prevEnd = G.ga(gl[gl.length - 1]) + gl[gl.length - 1].advU;
        // skip the rest of this edit's glyphs in the row
        const ids = new Set(gl.map((x) => x.id));
        while (k + 1 < s.gl.length && ids.has(s.gl[k + 1].id)) k++;
      }
      while (out.length && out[out.length - 1].t === "sp") out.pop();
      while (out.length && out[0].t === "sp") out.shift();
      return out;
    }

    function wantFor(A, st) {
      const want = { bold: st.bold != null ? st.bold : A.font.bold, italic: st.italic != null ? st.italic : A.font.italic, serif: A.font.serif, mono: A.font.mono, family: A.font.family };
      if (st.family) Object.assign(want, cssToWant(st.family));
      return want;
    }
    function setFill(em, f) { f = f || "0 g"; if (em.fill !== f) { em.raw(f); em.fill = f; } }
    function setStroke(em, f) { if (f && em.stroke !== f) { em.raw(f); em.stroke = f; } }
    function setTr(em, v) { if (em.Tr !== v) { em.raw(v + " Tr"); em.Tr = v; } }

    // Draw one word (kept glyphs and new text) at the emitter's cursor.
    // `lift` moves the word across the line (user units), for rows whose spacing changes.
    function emitWord(em, word, anchor, info, dry, spans, ga, lift) {
      let fb = "";
      const liftTs = lift ? (lift * anchor.Tfs) / (anchor.h || 1) : 0;
      let prev = null;
      for (const part of word.parts) {
        if (part.t === "g") {
          const g = part.g, k = g.mxLen / anchor.mxLen;
          // keep the original kerning between letters of the same word
          if (prev && prev.t === "g" && prev.g.sid === g.sid && prev.g.bt === g.bt) {
            const gap = ga(g) - (ga(prev.g) + prev.g.advU);
            if (Math.abs(gap) > 1e-3 && Math.abs(gap) < 0.5 * g.h) em.moveTo(em.cursor + gap);
          }
          setFill(em, g.fill);
          if ([1, 2, 5, 6].includes(g.Tr)) setStroke(em, g.stroke);
          setTr(em, g.Tr);
          em.setFont(g.res, g.Tfs * k);
          em.setTc(g.Tc * k);
          em.setTs(g.Ts * k + liftTs);
          em.glyph(g.font.codeBytes(g.code, g.len), g.w, false);
        } else {
          const A = part.A, st = part.st, k = A.mxLen / anchor.mxLen;
          const strokeMode = [1, 2, 5, 6].includes(A.Tr);
          if (st.color) {
            const [r, gg, b] = hexToRgb(st.color).map(fmt);
            setFill(em, `${r} ${gg} ${b} rg`);
            if (strokeMode) setStroke(em, `${r} ${gg} ${b} RG`);
          } else {
            setFill(em, A.fill);
            if (strokeMode) setStroke(em, A.stroke);
          }
          setTr(em, A.Tr);
          const sizeA = A.Tfs * k;
          em.setTc(A.Tc * k + (st.spacingEm ? st.spacingEm * sizeA : 0));
          em.setTs(A.Ts * k + liftTs + (st.rise ? (st.rise === "super" ? 0.33 : -0.14) * sizeA : 0));
          const t3 = A.font.isType3 ? Math.abs(A.font.fontMatrix[3]) * 1000 || 1 : 1;
          const x0 = em.cursor;
          fb += emitRuns(em, part.runs, { sizeA, origFont: A.font, info, t3, dry });
          if (spans && (st.bg || st.underline || st.strike)) spans.push({ a: x0, b: em.cursor, st, A, j: part.j });
        }
        prev = part;
      }
      return fb;
    }

    function wordText(w) { return w.parts.map((p) => (p.t === "g" ? p.g.uni || "" : p.text)).join(""); }

    // The words of a run of rows, with where each row's own words start.
    async function paraWords(ctx, rows, edits, ownerOf, info) {
      const used = new Set();
      const words = [], rowStartWord = [], rowHasEdit = [];
      for (let r = 0; r < rows.length; r++) {
        const before = used.size;
        const atoms = rowAtoms(ctx, rows[r], edits, ownerOf, used);
        rowHasEdit.push(used.size > before);
        rowStartWord.push(words.length);
        const joinPrev = words.length > 0 && /[-\u2010\u00ad]$/.test(wordText(words[words.length - 1]));
        let cur = null, firstInRow = true;
        for (const at of atoms) {
          if (at.t === "sp") { cur = null; continue; }
          if (!cur) {
            cur = { parts: [], row: r, noSp: firstInRow && joinPrev };
            firstInRow = false;
            words.push(cur);
          }
          const last = cur.parts[cur.parts.length - 1];
          if (at.t === "x" && last && last.t === "x" && last.j === at.j) last.text += at.text;
          else cur.parts.push(Object.assign({}, at));
        }
      }
      for (const w of words) {
        for (const p of w.parts) {
          if (p.t !== "x") continue;
          const fontChange = p.st.bold != null || p.st.italic != null || !!p.st.family;
          p.runs = await buildRuns(p.text, { origFont: p.A.font, A: p.A, info, fontChange, st: p.st, want: wantFor(p.A, p.st) });
        }
        const em = new Emitter(ctx.A, 1);
        em.fill = ctx.A.fill || "0 g"; em.stroke = ctx.A.stroke; em.Tr = ctx.A.Tr;
        emitWord(em, w, ctx.A, info, true, null, ctx.G.ga, 0);
        w.width = em.cursor;
      }
      return { words, rowStartWord, rowHasEdit };
    }

    // Greedy line filling. Words never move up to an earlier row; rows past the existing ones are new.
    function fillRows(ctx, pw, rows, canAdd) {
      const { words, rowStartWord, rowHasEdit } = pw;
      const lim = ctx.W + 0.02 * ctx.hA;
      const lay = [];
      let pos = 0, synced = false, stuck = false;
      for (let r = 0; pos < words.length; r++) {
        const existing = r < rows.length;
        if (!existing && !canAdd(r)) { stuck = true; break; }
        const start = ctx.align === "center" ? ctx.paraLeft : existing ? rows[r].left : ctx.paraLeft;
        let x = start, i = pos;
        while (i < words.length) {
          const w = words[i];
          const gap = i === pos || w.noSp ? 0 : ctx.spaceW;
          if (i > pos && ((existing && w.row > r) || x + gap + w.width > lim)) break;
          x += gap + w.width;
          i++;
        }
        lay.push({ r, existing, start, from: pos, to: i, end: x });
        pos = i;
        if (pos < words.length && r + 1 < rows.length && pos === rowStartWord[r + 1] && !rowHasEdit[r + 1]) { synced = true; break; }
      }
      return { lay, pos, synced, stuck };
    }

    async function planWrap(ctx, edits, ownerOf) {
      const { G, hA, W, L, spaceW, A: A0 } = ctx;
      const info = it.streams[A0.sid];
      let rows = ctx.rows;
      let pw = await paraWords(ctx, rows, edits, ownerOf, info);
      if (!pw.words.length) return null;
      const boxes = inkBoxes(G);
      const lastP = rows[rows.length - 1].p;
      const encloses = (b) => b[0] <= ctx.R0.left && b[1] <= ctx.R0.p - 0.2 * hA && b[2] >= ctx.R0.right && b[3] >= ctx.R0.p + 0.75 * hA;
      const blockedBy = (skip, test) => boxes.some((o) => !(o.id !== undefined && skip.has(o.id)) && !(o.shape && encloses(o.b)) && test(o.b));
      const idsOf = (rs) => { const s = new Set(); rs.forEach((r) => r.gl.forEach((g) => s.add(g.id))); return s; };
      let skip = idsOf(rows);
      const a0 = ctx.paraLeft;
      // the first thing below the paragraph, and the gap above it now
      let nextTop = -Infinity;
      for (const o of boxes) {
        if ((o.id !== undefined && skip.has(o.id)) || (o.shape && encloses(o.b))) continue;
        const b = o.b;
        if (b[3] < lastP - 0.2 * hA + 1e-6 && b[0] < W + 0.1 * hA && b[2] > a0 - 0.1 * hA) nextTop = Math.max(nextTop, b[3]);
      }
      const gap0 = lastP - 0.2 * hA - nextTop;
      const free = (p) => {
        if (p - 0.2 * hA < ctx.pg.p0 + 18 || p + 0.75 * hA > ctx.pg.p1) return false;
        // a new line may use empty room, but not the space that keeps this paragraph apart from the next thing
        if (p - 0.2 * hA - nextTop < Math.min(gap0, 1.5 * hA)) return false;
        const q = [a0 - 0.1 * hA, p - 0.2 * hA, W + 0.1 * hA, p + 0.75 * hA];
        return !blockedBy(skip, (b) => b[0] < q[2] && b[2] > q[0] && b[1] < q[3] && b[3] > q[1]);
      };
      let f = fillRows(ctx, pw, rows, (r) => free(lastP - L * (r - rows.length + 1)));
      const pos = (r, k) => (r < rows.length ? rows[r].p : lastP - L * (k - rows.length + 1));
      let overflow = false;
      let push = null;
      if (f.stuck) {
        // no free room for the new lines: move what follows in the column down, as a word processor would
        const fAll = fillRows(ctx, pw, rows, () => true);
        const k = fAll.lay.length - rows.length;
        if (k > 0) push = planPush(ctx, boxes, skip, k * L, a0, ownerOf, edits);
        if (push) f = fAll;
        else {
          // the rest stays on the last line, past the edge, as before
          overflow = true;
          const last = f.lay[f.lay.length - 1];
          for (let i = f.pos; i < pw.words.length; i++) last.end += (pw.words[i].noSp ? 0 : spaceW) + pw.words[i].width;
          last.to = pw.words.length;
        }
      }
      const { words } = pw;
      if (f.lay.length === 1 && !overflow) return null; // nothing actually wraps
      const lay = f.lay.map((l, k) => Object.assign(l, { p: pos(l.r, k) }));
      // positions of words in each row
      const rowsOut = lay.map((l, k) => {
        const isLast = !f.synced && k === lay.length - 1;
        let gaps = 0;
        for (let i = l.from + 1; i < l.to; i++) if (!words[i].noSp) gaps++;
        let extra = 0;
        if (ctx.justified && !isLast && gaps && l.end < W) { extra = (W - l.end) / gaps; if (extra > 1.5 * hA) extra = 0; }
        let x = ctx.align === "center" ? (ctx.paraLeft + W) / 2 - (l.end - l.start) / 2 : l.start;
        const xs = [];
        for (let i = l.from; i < l.to; i++) {
          if (i > l.from && !words[i].noSp) x += spaceW + extra;
          xs.push(x);
          x += words[i].width;
        }
        return Object.assign({}, l, { xs });
      });
      // write the rows
      const rec = { blocks: [], remove: [], after: [], before: [] };
      const fbByEdit = new Map();
      const decos = (spans, anchorPt, ctm) => {
        let bg = "", fg = "";
        const inv = invert(ctm) || IDENT;
        const nrm = G.n0;
        const quad = (u0, u1, b0, b1) => [[u0, b0], [u1, b0], [u1, b1], [u0, b1]].map(([u, v]) => applyPt(inv, anchorPt[0] + G.d0[0] * u + nrm[0] * v, anchorPt[1] + G.d0[1] * u + nrm[1] * v)).map((q, i) => fmt(q[0]) + " " + fmt(q[1]) + (i ? " l" : " m")).join(" ") + " h f";
        const merged = [];
        for (const s of spans) {
          const m = merged[merged.length - 1];
          if (m && m.j === s.j && s.a - m.b < spaceW * 3 + 0.5 * hA) m.b = s.b;
          else merged.push(Object.assign({}, s));
        }
        for (const s of merged) {
          const h = s.A.h;
          if (s.st.bg) {
            const [r, g, b] = hexToRgb(s.st.bg).map(fmt);
            bg += `q ${r} ${g} ${b} rg ${quad(s.a, s.b, -0.22 * h, 0.9 * h)} Q\n`;
          }
          const [r, g, b] = hexToRgb(s.st.color || edits[s.j].fgHex || "#000000").map(fmt);
          const th = Math.max(0.05 * h, 0.3);
          if (s.st.underline) fg += `q ${r} ${g} ${b} rg ${quad(s.a, s.b, -0.12 * h - th / 2, -0.12 * h + th / 2)} Q\n`;
          if (s.st.strike) fg += `q ${r} ${g} ${b} rg ${quad(s.a, s.b, 0.3 * h - th / 2, 0.3 * h + th / 2)} Q\n`;
        }
        return { bg, fg };
      };
      const drawWords = (em, anchor, origin, ro, spans, lift, words) => {
        const spaceCode = anchor.font.encodeChar(" ");
        if (spaceCode) em.setTw(0);
        for (let i = ro.from; i < ro.to; i++) {
          const w = words[i];
          if (i > ro.from && !w.noSp && spaceCode) {
            em.setFont(anchor.res, anchor.Tfs);
            em.setTc(anchor.Tc);
            em.setTs(anchor.Ts + (lift ? (lift * anchor.Tfs) / (anchor.h || 1) : 0));
            em.glyph(anchor.font.codeBytes(spaceCode.code, spaceCode.len), anchor.font.width(spaceCode.code, spaceCode.len), true);
          }
          em.moveTo(ro.xs[i - ro.from] - origin);
          const fb = emitWord(em, w, anchor, info, false, spans, G.ga, lift);
          if (fb) for (const p of w.parts) if (p.t === "x") fbByEdit.set(p.j, (fbByEdit.get(p.j) || "") + fb);
        }
      };
      // rewrite an existing row: its glyphs go, the words are drawn from its first glyph, `ro.p` across
      const writeRow = (s, ro, ws) => {
        const anchor = s.gl.slice().sort((a, b) => G.ga(a) - G.ga(b) || a.id - b.id)[0];
        const inf = it.streams[anchor.sid];
        const lift = ro.p - G.gp(anchor);
        const em = new Emitter(anchor, 1);
        em.fill = anchor.fill || "0 g"; em.stroke = anchor.stroke; em.Tr = anchor.Tr;
        const spans = [];
        drawWords(em, anchor, G.ga(anchor), ro, spans, Math.abs(lift) > 1e-3 ? lift : 0, ws);
        em.setFont(anchor.res, anchor.Tfs);
        em.setTc(anchor.Tc);
        em.setTw(anchor.Tw);
        em.setTs(anchor.Ts);
        if (em.fill !== (anchor.fill || "0 g")) setFill(em, anchor.fill);
        if (anchor.stroke && em.stroke !== anchor.stroke) setStroke(em, anchor.stroke);
        setTr(em, anchor.Tr);
        em.flush();
        rec.blocks.push({ sid: anchor.sid, id: anchor.id, raw: em.out.join("\n"), advU: em.cursor });
        rec.remove.push(...s.gl);
        if (spans.length) {
          const d = decos(spans, [anchor.x + G.n0[0] * lift, anchor.y + G.n0[1] * lift], anchor.ctm);
          const btr = inf.bts.find((b) => b.bt === anchor.bt);
          if (d.bg) rec.before.push({ sid: anchor.sid, at: btr ? btr.bt : -1, s: d.bg });
          if (d.fg) rec.after.push({ sid: anchor.sid, at: btr && btr.et < inf.ops.length ? btr.et : -1, s: d.fg });
        }
        return s.gl.find((g) => !isWs(g)) || anchor;
      };
      let lastAnchor = rows[0].gl.find((g) => !isWs(g)) || rows[0].gl[0];
      for (const ro of rowsOut) {
        if (ro.existing) {
          lastAnchor = writeRow(rows[ro.r], ro, words);
          continue;
        } else {
          // a new row below the paragraph, drawn as its own text object right after the paragraph's
          const T = lastAnchor;
          const tx = ro.xs.length ? ro.xs[0] : ro.start;
          const Pw = [G.o0[0] + G.d0[0] * tx + G.n0[0] * ro.p, G.o0[1] + G.d0[1] * tx + G.n0[1] * ro.p];
          const [ttx, tty] = solveVec(mul(T.Tm, T.ctm), Pw[0] - T.x, Pw[1] - T.y);
          const Tm2 = mul([1, 0, 0, 1, ttx, tty], T.Tm);
          const em = new Emitter(T, 1);
          em.cur.Tw = 0;
          em.fill = T.fill || "0 g"; em.stroke = T.stroke; em.Tr = T.Tr;
          const spans = [];
          drawWords(em, T, tx, ro, spans, 0, words);
          em.flush();
          const head = [T.fill || "0 g"];
          if (T.stroke) head.push(T.stroke);
          const d = spans.length ? decos(spans, Pw, T.ctm) : { bg: "", fg: "" };
          const s = "q\n" + head.join("\n") + "\n" + d.bg + "BT\n" + `${pdfNameStr(T.res)} ${fmt(T.Tfs)} Tf ${fmt(T.Tc)} Tc 0 Tw ${fmt(T.Th * 100)} Tz ${fmt(T.Ts)} Ts ${T.Tr} Tr\n` + Tm2.map(fmt).join(" ") + " Tm\n" + em.out.join("\n") + "\nET\n" + d.fg + "Q";
          const btr = info.bts.find((b) => b.bt === T.bt);
          rec.after.push({ sid: info.id, at: btr && btr.et < info.ops.length ? btr.et : -1, s: s + "\n" });
        }
      }
      const consumed = new Set();
      if (push) {
        // lines with other edits that had to move down: written again, lower, with their new text
        for (const lr of push.lifted) {
          const pwL = await paraWords(ctx, [lr], edits, ownerOf, info);
          const a = lr.gl.find((g) => !isWs(g)) || lr.gl[0];
          const c = a.font.encodeChar(" ");
          const sw = (((c ? a.font.width(c.code, c.len) : 250) / 1000) * a.Tfs + a.Tc) * a.Th * a.mxLen;
          let x = lr.left;
          const xs = [];
          pwL.words.forEach((w, i) => { if (i && !w.noSp) x += sw; xs.push(x); x += w.width; });
          writeRow(lr, { from: 0, to: pwL.words.length, xs, p: lr.p - push.D }, pwL.words);
          lr.gl.forEach((g) => { if (ownerOf.has(g.id)) consumed.add(ownerOf.get(g.id)); });
        }
      }
      const rewritten = rowsOut.filter((r) => r.existing).length;
      for (const ro of rowsOut) for (let i = ro.from; i < ro.to; i++) for (const p of words[i].parts) if (p.t === "x") consumed.add(p.j);
      for (let r = 0; r < rewritten; r++) rows[r].gl.forEach((g) => { if (ownerOf.has(g.id)) consumed.add(ownerOf.get(g.id)); });
      if (push) {
        rec.blocks.push(...push.blocks);
        rec.remove.push(...push.remove);
      }
      return { rec, rewritten, newRows: rowsOut.length - rewritten, overflow, pushed: push ? push.count : 0, consumed, fbByEdit, info };
    }

    function commitWrap(w) {
      removeGlyphs(w.rec.remove);
      for (const b of w.rec.blocks) planFor(b.sid).blockBefore.set(b.id, { raw: b.raw, advU: b.advU });
      for (const b of w.rec.before) {
        const plan = planFor(b.sid);
        if (b.at >= 0) plan.beforeOp.set(b.at, (plan.beforeOp.get(b.at) || "") + b.s);
        else plan.append.push(b.s);
      }
      for (const b of w.rec.after) {
        const plan = planFor(b.sid);
        if (b.at >= 0) plan.afterOp.set(b.at, (plan.afterOp.get(b.at) || "") + b.s);
        else plan.append.push(b.s);
      }
      w.rec.remove.forEach((g) => claimed.add(g.id));
    }

    // Move the text below a paragraph down by D (user units) until a gap big enough to take it.
    // Returns null when something there cannot be moved (drawings, images, other edits, page end).
    function planPush(ctx, boxes, skip, D, a0, ownerOf, edits) {
      const { G, hA, W } = ctx;
      let colL = Math.min(a0, ctx.R0.left) - 0.1 * hA, colR = W + 0.1 * hA;
      if (ctx.single) {
        // a line on its own: everything below it on the page, across the text width, moves together
        const ink = it.glyphs.filter((g) => g.Tr !== 3 && g.Tr !== 7 && !isWs(g));
        colL = Math.min(colL, ...ink.map(G.ga)) - 0.1 * hA;
        colR = Math.max(colR, ...ink.map((g) => G.ga(g) + g.advU)) + 0.1 * hA;
      }
      const encloses = (b) => b[0] <= ctx.R0.left && b[1] <= ctx.R0.p - 0.2 * hA && b[2] >= ctx.R0.right && b[3] >= ctx.R0.p + 0.75 * hA;
      const lastP = ctx.rows[ctx.rows.length - 1].p;
      const items = boxes.filter((o) => !(o.id !== undefined && skip.has(o.id)) && !(o.shape && encloses(o.b)) && o.b[0] < colR && o.b[2] > colL && o.b[3] < lastP);
      items.sort((x, y) => y.b[3] - x.b[3]);
      let ceiling = lastP - 0.2 * hA;
      const ids = new Set();
      for (const o of items) {
        if (ceiling - o.b[3] >= D + 0.8 * hA) break;
        if (o.shape) return null;
        ids.add(o.id);
        ceiling = Math.min(ceiling, o.b[1]);
      }
      if (!ids.size) return { blocks: [], remove: [], lifted: [], D, count: 0 };
      if (ceiling - D < ctx.pg.p0 + 18) return null;
      // whole baselines move together
      const base = (g) => G.gp(g) - (g.Ts * g.h) / (g.Tfs || 1);
      const key = (g) => g.sid + ":" + g.bt + ":" + Math.round(base(g) * 50);
      const want = new Set([...ids].map((id) => key(it.glyphs[id])));
      const groups = new Map();
      for (const g of it.glyphs) {
        if (g.Tr === 3 || g.Tr === 7) { if (ids.has(g.id)) return null; continue; }
        const k = key(g);
        if (!want.has(k)) continue;
        if (skip.has(g.id)) return null;
        if (!g.font || g.font.unsupported || g.font.vertical || g.bt < 0 || !g.Tfs || !g.Th) return null;
        if (g.dx * G.d0[0] + g.dy * G.d0[1] < 0.999) return null;
        if (!groups.has(k)) groups.set(k, []);
        groups.get(k).push(g);
      }
      const blocks = [], remove = [];
      // lines that hold other edits are rewritten whole (moved down with their new text)
      const liftRows = new Map();
      for (const [k, gl] of groups) {
        if (!gl.some((g) => ownerOf.has(g.id))) continue;
        const bk = k.split(":")[2];
        if (!liftRows.has(bk)) liftRows.set(bk, []);
        liftRows.get(bk).push(...gl);
        groups.delete(k);
      }
      const lifted = [];
      for (const gl of liftRows.values()) {
        // every glyph of those edits must be on the line
        const ids = new Set(gl.map((g) => g.id));
        for (const g of gl) if (ownerOf.has(g.id) && !edits[ownerOf.get(g.id)]._own.every((o) => ids.has(o.id))) return null;
        if (!gl.every((g) => !ownerOf.has(g.id) || ctx.editOk(ownerOf.get(g.id)))) return null;
        gl.sort((a, b) => G.ga(a) - G.ga(b) || a.id - b.id);
        const ink = gl.filter((g) => !isWs(g));
        const base = ink.length ? ink : gl;
        const ps = base.map(G.gp).sort((a, b) => a - b);
        lifted.push({ gl, ids, left: Math.min(...base.map(G.ga)), right: Math.max(...base.map((g) => G.ga(g) + g.advU)), p: ps[ps.length >> 1] });
      }
      for (const gl of groups.values()) {
        // a line shared with another column cannot move with this one
        const byA = gl.slice().sort((a, b) => G.ga(a) - G.ga(b));
        let segStart = G.ga(byA[0]), segEnd = segStart;
        for (const g of byA) {
          const a = G.ga(g);
          if (a - segEnd > 1.5 * hA) {
            if (segEnd < colL - 0.5 * hA || segStart > colR + 0.5 * hA) return null;
            segStart = a;
          }
          segEnd = Math.max(segEnd, a + g.advU);
        }
        if (segEnd < colL - 0.5 * hA || segStart > colR + 0.5 * hA) return null;
        gl.sort((a, b) => a.id - b.id);
        const anchor = gl[0];
        const lift = (-D * anchor.Tfs) / (anchor.h || 1);
        const em = new Emitter(anchor, 1);
        em.fill = anchor.fill || "0 g"; em.stroke = anchor.stroke; em.Tr = anchor.Tr;
        const a00 = G.ga(anchor);
        em.setTw(0);
        for (const g of gl) {
          const k = g.mxLen / anchor.mxLen;
          em.moveTo(G.ga(g) - a00);
          setFill(em, g.fill);
          if ([1, 2, 5, 6].includes(g.Tr)) setStroke(em, g.stroke);
          setTr(em, g.Tr);
          em.setFont(g.res, g.Tfs * k);
          em.setTc(g.Tc * k);
          em.setTs(g.Ts * k + lift);
          em.glyph(g.font.codeBytes(g.code, g.len), g.w, false);
        }
        em.setFont(anchor.res, anchor.Tfs);
        em.setTc(anchor.Tc);
        em.setTw(anchor.Tw);
        em.setTs(anchor.Ts);
        if (em.fill !== (anchor.fill || "0 g")) setFill(em, anchor.fill);
        if (anchor.stroke && em.stroke !== anchor.stroke) setStroke(em, anchor.stroke);
        setTr(em, anchor.Tr);
        em.flush();
        blocks.push({ sid: anchor.sid, id: anchor.id, raw: em.out.join("\n"), advU: em.cursor });
        remove.push(...gl);
      }
      return { blocks, remove, lifted, D, count: groups.size + lifted.length };
    }

    async function planAllWraps(edits, results) {
      if (opts.wrap === false) return;
      const ownerOf = new Map();
      edits.forEach((e, i) => (e._own || []).forEach((g) => ownerOf.set(g.id, i)));
      const cands = [];
      for (let i = 0; i < edits.length; i++) {
        let ctx = null;
        try { ctx = wrapContext(i, edits, ownerOf); } catch (e) { ctx = null; }
        if (!ctx) continue;
        let dry;
        try { dry = await planEdit(edits[i], true); } catch (e) { continue; }
        if (dry && dry.status === "dry" && dry.dryEnd > ctx.W + 0.08 * ctx.hA) cands.push(ctx);
      }
      // top of the page first, in one frame of reference
      if (cands.length > 1) {
        const ref = cands[0].G;
        const key = (c) => [ref.pp(c.A.x, c.A.y), ref.al(c.A.x, c.A.y)];
        cands.sort((a, b) => key(b)[0] - key(a)[0] || key(a)[1] - key(b)[1]);
      }
      const done = new Set();
      for (const ctx of cands) {
        if (done.has(ctx.idx)) continue;
        let w = null;
        try { w = await planWrap(ctx, edits, ownerOf); } catch (e) { w = null; }
        if (!w) continue;
        if ([...w.consumed].some((j) => done.has(j))) continue;
        commitWrap(w);
        for (const j of w.consumed) {
          done.add(j);
          const e = edits[j];
          const st = e.style || {};
          const fontChange = st.bold != null || st.italic != null || !!st.family;
          const fb = w.fbByEdit.get(j) || "";
          const f = e._own && e._own[0] && e._own[0].font;
          results[j] = {
            status: !fontChange && !fb ? "exact" : "fallback",
            fallbackText: fb,
            fallbackFonts: [],
            font: f ? f.baseFont.replace(/^[A-Z]{6}\+/, "") : "",
            wrapped: true,
          };
          // how wide the edited line's box is now, from where the line starts (the editor sizes its outline with it)
          const t0 = e.members[0].transform;
          results[j].wrapWidth = Math.max(0, ctx.W - ctx.G.al(t0[4], t0[5]));
          if (j === ctx.idx) Object.assign(results[j], { rows: w.rewritten + w.newRows, newRows: w.newRows, overflow: w.overflow, movedDown: w.pushed });
        }
      }
    }

    function removeGlyphs(gl) {
      const bySid = new Map();
      for (const g of gl) {
        const plan = planFor(g.sid);
        plan.removeG.add(g.id);
        if (!bySid.has(g.sid)) bySid.set(g.sid, []);
        bySid.get(g.sid).push(g);
      }
      for (const [sid, list] of bySid) {
        const info = it.streams[sid];
        const plan = planFor(sid);
        // numbers between removed glyphs inside one op go too
        const byOp = new Map();
        for (const g of list) {
          const r = byOp.get(g.op) || [Infinity, -Infinity];
          byOp.set(g.op, [Math.min(r[0], g.el * 1e6 + g.bs), Math.max(r[1], g.el * 1e6 + g.bs)]);
        }
        for (const [opi, [a, b]] of byOp) {
          const op = info.ops[opi];
          (op.elems || []).forEach((el, ei) => {
            if (el.kind === "num" && ei * 1e6 > a && ei * 1e6 < b) plan.removeN.add(opi + ":" + ei);
          });
        }
      }
    }

    // Draw the new text on top of the page (used for invisible OCR text and fonts we cannot rewrite)
    async function legacyDraw(edit, own, o) {
      const plan = planFor(0);
      const A0 = own[0];
      const st = o.st;
      const size = o.h0 * o.ratio;
      const want = { bold: st.bold != null ? st.bold : !!(A0 && A0.font && A0.font.bold), italic: st.italic != null ? st.italic : !!(A0 && A0.font && A0.font.italic), serif: !!(A0 && A0.font && A0.font.serif), mono: !!(A0 && A0.font && A0.font.mono), family: A0 && A0.font ? A0.font.family : "" };
      if (st.family) Object.assign(want, cssToWant(st.family));
      const runs = [];
      for (const cl of graphemes(o.newText)) {
        const entry = await pool.pick(cl, want);
        if (!entry) throw new Error("This font has no way to show: " + cl);
        const last = runs[runs.length - 1];
        if (last && last.entry === entry) last.text += cl;
        else runs.push({ entry, text: cl });
      }
      const width = Math.max(...edit.members.map((m) => {
        const t = m.transform;
        const along = (t[4] - o.o0[0]) * o.d0[0] + (t[5] - o.o0[1]) * o.d0[1];
        return along + (m.width || 0);
      }));
      const M = [o.d0[0], o.d0[1], -o.d0[1], o.d0[0], o.o0[0], o.o0[1]];
      let s = "";
      const Mc = M.map(fmt).join(" ");
      if (o.cover) {
        const [cr, cg, cb] = hexToRgb(edit.bgHex || "#ffffff").map(fmt);
        s += `q ${Mc} cm ${cr} ${cg} ${cb} rg -0.5 ${fmt(-0.33 * o.h0)} ${fmt(width + 1)} ${fmt(1.3 * o.h0)} re f Q\n`;
      }
      const [r, g, b] = hexToRgb(st.color || edit.fgHex || "#000000").map(fmt);
      s += `BT ${r} ${g} ${b} rg 0 Tr ${Mc} Tm\n`;
      const fake = { res: null, Tfs: size, Tc: 0, Tw: 0, Th: 1, Ts: 0, mxLen: 1 };
      const em = new Emitter(fake, 1);
      if (st.spacingEm) em.setTc(st.spacingEm * size);
      if (st.rise) em.setTs((st.rise === "super" ? 0.33 : -0.14) * o.h0);
      for (const run of runs) {
        em.setFont(resNameFor(pageInfo, run.entry.pdfFont), size);
        const enc = encodeFallback(run.entry, run.text);
        const baseTs = em.cur.Ts;
        for (const p of enc.pieces) {
          if (p.rise !== undefined) em.setTs(baseTs + (p.rise / 1000) * size);
          else if (p.num !== undefined) em.num(p.num);
          else em.glyph(p.bytes, p.w, !!p.space);
        }
        em.setTs(baseTs);
      }
      em.flush();
      s += em.out.join("\n") + "\nET\n";
      const w = em.cursor;
      const lc = `${r} ${g} ${b} rg`;
      const th = Math.max(0.05 * size, 0.3);
      if (st.underline) s += `q ${Mc} cm ${lc} 0 ${fmt(-0.12 * size - th / 2)} ${fmt(w)} ${fmt(th)} re f Q\n`;
      if (st.strike) s += `q ${Mc} cm ${lc} 0 ${fmt(0.3 * size - th / 2)} ${fmt(w)} ${fmt(th)} re f Q\n`;
      plan.append.push("q\n" + s + "Q");
      return { status: "redrawn", reason: !own.length ? "text not found in the page" : own.every((g) => g.Tr === 3 || g.Tr === 7) ? "invisible (scanned) text" : "unsupported font", fallbackFonts: runs.map((r) => r.entry.label) };
    }

    // ───────── keep the rest of the text object in place ─────────
    function walk(info, plan, btIndex, firstId) {
      const ops = info.ops;
      const btRec = info.bts.find((b) => b.bt === btIndex);
      const i0 = btIndex + 1;
      const etIndex = btRec ? Math.min(btRec.et, ops.length - 1) : ops.length - 1;
      const desiredOf = (g) => plan.moveD.get(g.id) || 0;
      let tmShift = 0, tlmShift = 0;
      const isPos = (op) => op.op === "Td" || op.op === "TD" || op.op === "T*" || op.op === "Tm" || op.op === "'" || op.op === '"';
      function nextSurvivor(fromOp) {
        for (let j = fromOp; j <= etIndex; j++) {
          const op = ops[j];
          if (j > fromOp && isPos(op)) return null;
          if (!op.elems) continue;
          for (const el of op.elems) {
            if (el.kind !== "str") continue;
            for (const id of el.glyphs) if (!plan.removeG.has(id)) return it.glyphs[id];
          }
        }
        return null;
      }
      function posShift(op, opi, ng) {
        const desired = ng ? desiredOf(ng) : 0;
        const base = op.op === "Tm" ? 0 : tlmShift;
        const delta = desired - base;
        if (Math.abs(delta) > 1e-3 && ng) {
          const V = [ng.dx * delta, ng.dy * delta];
          if (op.op === "Tm") {
            const [de, df] = solveVec(op.ctm, V[0], V[1]);
            plan.posMod.set(opi, { de, df });
          } else {
            const [dx, dy] = solveVec(mul(op.tlmBefore, op.ctm), V[0], V[1]);
            plan.posMod.set(opi, { dx, dy });
          }
          tlmShift = tmShift = desired;
        } else {
          tlmShift = tmShift = base;
        }
      }
      for (let i = i0; i <= etIndex; i++) {
        const op = ops[i];
        if (op.op === "Td" || op.op === "TD" || op.op === "T*" || op.op === "Tm") {
          posShift(op, i, nextSurvivor(i + 1));
          continue;
        }
        if (!op.elems) continue;
        if (op.op === "'" || op.op === '"') posShift(op, i, nextSurvivor(i));
        op.elems.forEach((el, ei) => {
          if (el.kind === "num") {
            if (plan.removeN.has(i + ":" + ei)) tmShift -= el.txU;
            return;
          }
          for (const id of el.glyphs) {
            const g = it.glyphs[id];
            const blk = plan.blockBefore.get(id);
            if (blk) {
              if (Math.abs(tmShift) > 1e-3) {
                plan.preNum.set(id, -((-tmShift / g.mxLen) * 1000) / (g.Tfs * g.Th || 1));
                tmShift = 0;
              }
              tmShift += blk.advU;
            }
            if (plan.removeG.has(id)) { tmShift -= g.advU; continue; }
            const desired = desiredOf(g);
            if (Math.abs(desired - tmShift) > 1e-3) {
              const n = -(((desired - tmShift) / g.mxLen) * 1000) / (g.Tfs * g.Th || 1);
              plan.numBefore.set(id, (plan.numBefore.get(id) || 0) + n);
              tmShift = desired;
            }
          }
        });
      }
    }

    function serializeStream(info, plan) {
      const ops = info.ops, b = info.bytes;
      const touched = new Set();
      const mark = (id) => touched.add(it.glyphs[id].op);
      plan.removeG.forEach((id) => { if (it.glyphs[id].sid === info.id) mark(id); });
      plan.numBefore.forEach((_, id) => mark(id));
      plan.blockBefore.forEach((_, id) => mark(id));
      plan.removeN.forEach((k) => touched.add(+k.split(":")[0]));
      const out = [];
      let pos = 0;
      for (let i = 0; i < ops.length; i++) {
        const op = ops[i];
        const t = touched.has(i), pm = plan.posMod.get(i), bo = plan.beforeOp.get(i), ao = plan.afterOp.get(i);
        if (!t && !pm && !bo && !ao) continue;
        out.push(b.subarray(pos, op.s));
        if (bo) out.push(toBytes("\n" + bo));
        if (t || (pm && (op.op === "'" || op.op === '"'))) {
          // some writers put no space before the operands ("Tf[<01>]TJ"): keep the new operators apart
          const prev = op.s > 0 ? b[op.s - 1] : 10;
          const sep = prev === 32 || prev === 10 || prev === 13 || prev === 9 ? "" : "\n";
          out.push(toBytes(sep + renderShow(op, i, plan)));
        }
        else if (pm) out.push(toBytes(renderPos(op, pm)));
        else out.push(b.subarray(op.s, op.e));
        if (ao) out.push(toBytes("\n" + ao));
        pos = op.e;
      }
      out.push(b.subarray(pos));
      if (plan.append.length) out.push(toBytes("\n" + plan.append.join("\n") + "\n"));
      return concatBytes(out);
    }
    function argNum(op, k) { return op.args[k] && op.args[k].t === "num" ? op.args[k].v : 0; }
    function renderPos(op, pm) {
      const a = (k) => argNum(op, k);
      if (op.op === "Td") return `${fmt(a(0) + pm.dx)} ${fmt(a(1) + pm.dy)} Td`;
      if (op.op === "TD") return `${fmt(-a(1))} TL ${fmt(a(0) + pm.dx)} ${fmt(a(1) + pm.dy)} Td`;
      if (op.op === "T*") return `${fmt(pm.dx)} ${fmt(-op.TL + pm.dy)} Td`;
      if (op.op === "Tm") return `${fmt(a(0))} ${fmt(a(1))} ${fmt(a(2))} ${fmt(a(3))} ${fmt(a(4) + pm.de)} ${fmt(a(5) + pm.df)} Tm`;
      return "";
    }
    function renderShow(op, i, plan) {
      let s = "";
      if (op.op === "'" || op.op === '"') {
        if (op.op === '"') s += `${fmt(argNum(op, 0))} Tw ${fmt(argNum(op, 1))} Tc `;
        const pm = plan.posMod.get(i);
        s += pm ? `${fmt(pm.dx)} ${fmt(-op.TL + pm.dy)} Td\n` : "T*\n";
      }
      const pieces = [];
      let items = [];
      const flush = () => {
        if (items.length) {
          if (items.some((x) => x.b)) pieces.push(serializeTJ(items));
          else {
            const n = items.reduce((a, x) => a + x.n, 0);
            if (Math.abs(n) > 1e-4) pieces.push("[" + fmt(n) + "] TJ");
          }
        }
        items = [];
      };
      (op.elems || []).forEach((el, ei) => {
        if (el.kind === "num") {
          if (!plan.removeN.has(i + ":" + ei)) items.push({ n: el.v });
          return;
        }
        for (const id of el.glyphs) {
          const g = it.glyphs[id];
          const blk = plan.blockBefore.get(id);
          if (blk) {
            const pn = plan.preNum.get(id);
            if (pn) items.push({ n: pn });
            flush();
            pieces.push(blk.raw);
          }
          const nb = plan.numBefore.get(id);
          if (nb) items.push({ n: nb });
          if (plan.removeG.has(id)) continue;
          items.push({ b: el.bytes.slice(g.bs, g.bs + g.bl) });
        }
      });
      flush();
      return s + (pieces.length ? pieces.join("\n") : "");
    }
  }

  // ───────────────────────── adapter for the QwikPDF editor (DTE) ─────────────────────────
  function sameFamily(a, b) {
    const n = (s) => String(s || "").split(",")[0].replace(/['"\s]/g, "").toLowerCase();
    return n(a) === n(b);
  }
  function fromEditorItems(items) {
    return items.map((e) => {
      const ed = e.edits || {};
      const fi = e._fontInfo || {};
      let text = ed.text != null ? ed.text : e.origText || "";
      const tt = ed.textTransform || "";
      if (tt === "uppercase") text = text.toUpperCase();
      else if (tt === "lowercase") text = text.toLowerCase();
      else if (tt === "capitalize") text = text.replace(/\b\w/g, (c) => c.toUpperCase());
      text = text.replace(/\u00a0/g, " ");
      const base = e._fittedFontSizePt || e._fontSizePt;
      let sizeRatio = ed.fontSizePt > 0 && base ? ed.fontSizePt / base : 1;
      if (Math.abs(sizeRatio - 1) < 0.02) sizeRatio = 1;
      const isBold = (v) => v === "bold" || parseInt(v, 10) >= 600;
      const style = { sizeRatio };
      if (ed.fontWeight !== undefined && isBold(ed.fontWeight) !== !!fi.bold) style.bold = isBold(ed.fontWeight);
      if (ed.fontStyle !== undefined && (ed.fontStyle === "italic") !== !!fi.italic) style.italic = ed.fontStyle === "italic";
      if (ed.fontFamily && ed.fontFamily !== "inherit" && !sameFamily(ed.fontFamily, fi.cssFamily) && !sameFamily(ed.fontFamily, e._cssFamily)) style.family = ed.fontFamily;
      const orig = (e._origFg || "").toLowerCase();
      if (ed.color && orig && ed.color.toLowerCase() !== orig) style.color = ed.color;
      if (ed.backgroundColor && ed.backgroundColor !== "CLEAR") style.bg = ed.backgroundColor;
      const deco = ed.textDecoration || "";
      if (deco.includes("underline")) style.underline = true;
      if (deco.includes("line-through")) style.strike = true;
      if (ed.letterSpacingEm) style.spacingEm = ed.letterSpacingEm;
      if (ed.verticalAlign === "super" || ed.verticalAlign === "sub") style.rise = ed.verticalAlign;
      const members = (e._members && e._members.length ? e._members : [{ it: e.pdfItem }]).map((m) => ({
        transform: m.it.transform, width: m.it.width, str: m.it.str,
      }));
      return { members, origText: e.origText, newText: text, style, fgHex: e.fgHex, bgHex: e.bgHex };
    });
  }

  return { applyEdits, readLines, fromEditorItems, _internals: { parseContent, parseCMap, FontInfo, Interp, Pdf, glyphToUni, std14Name } };

});
