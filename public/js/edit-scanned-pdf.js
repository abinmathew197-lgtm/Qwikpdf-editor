/*!
 * QwikPDF – Edit Scanned PDF (OCR)
 * Reads scanned PDFs and photos with Tesseract OCR in the browser, lets the
 * user correct or replace any line, and saves a searchable PDF.
 *
 * Nothing is uploaded. The heavy libraries (pdf.js, Tesseract, pdf-lib) load
 * only when someone adds a file, so the page itself stays light.
 */
(function () {
  'use strict';

  /* ── constants ─────────────────────────────────────────────── */
  var TARGET_DPI = 300;          // OCR works best around 300 dpi
  var MAX_SIDE = 3400;           // cap on the long side of a page for OCR (px)
  var MIN_SIDE = 2000;           // small photos are scaled up to this for OCR
  var DISPLAY_MAX_W = 1100;      // on-screen page width (px)
  var LOW_CONF = 70;             // lines under this confidence get flagged
  var SANS = "Arial, 'Helvetica Neue', Helvetica, 'Liberation Sans', 'Nirmala UI', 'Noto Sans Devanagari', Mangal, 'Kohinoor Devanagari', 'Devanagari Sangam MN', sans-serif";
  var SERIF = "'Times New Roman', Times, 'Liberation Serif', 'Noto Serif Devanagari', 'Nirmala UI', 'Noto Sans Devanagari', Mangal, 'Kohinoor Devanagari', serif";
  var LANG_NAMES = { eng: 'English', hin: 'Hindi', 'eng+hin': 'English + Hindi' };

  // A font with a single empty glyph, half an em wide. It carries the
  // invisible OCR text layer, the same way Tesseract's own PDFs do.
  var GLYPHLESS_TTF = 'AAEAAAAKAIAAAwAgT1MvMkTeRSAAAAEoAAAAYGNtYXAADABGAAABkAAAACxnbHlmAAAAAAAAAcQAAAABaGVhZC3D5fYAAACsAAAANmhoZWED6QH2AAAA5AAAACRobXR4AfQAAAAAAYgAAAAGbG9jYQAAAAAAAAG8AAAABm1heHAAAwACAAABCAAAACBuYW1lGZ8ZNAAAAcgAAABycG9zdDIGAmcAAAI8AAAAKQABAAAAAQAAHTILQ18PPPUAAwPoAAAAAOdW0osAAAAA51bSiwAAAAAAAAAAAAAAAwACAAAAAAAAAAEAAAPoAAAAAAH0AAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAEAAAACAAAAAAAAAAAAAgAAAAAAAAAAAAAAAAAAAAAAAwH0AZAABQAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAPz8/PwAAAAAAAAPoAAAAAAPoAAAAAAAAAAAAAAAAAAAAAAAgAAAB9AAAAAAAAAAAAAIAAAADAAAAFAADAAEAAAAUAAQAGAAAAAIAAgAAAAD//wAA//8AAQAAAAAAAAAAAAAAAAAAAAAABAA2AAEAAAAAAAEADQAAAAEAAAAAAAIABwANAAMAAQQJAAEAGgAUAAMAAQQJAAIADgAuR2x5cGhMZXNzRm9udFJlZ3VsYXIARwBsAHkAcABoAEwAZQBzAHMARgBvAG4AdABSAGUAZwB1AGwAYQByAAAAAgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACAAABAgJnMQAAAA==';

  /* ── state ─────────────────────────────────────────────────── */
  var state = {
    fileName: '',
    kind: null,          // 'pdf' | 'images'
    pdfBytes: null,
    pdf: null,           // pdf.js document
    pages: [],
    lang: 'eng',
    running: false,
    stopRequested: false,
    worker: null,
    workerLang: null,
    active: null         // { page, line } being edited
  };

  var $ = function (id) { return document.getElementById(id); };

  /* ── helpers ───────────────────────────────────────────────── */
  function toast(msg, ms) {
    var t = $('toast');
    if (!t) return;
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { t.classList.remove('show'); }, ms || 2800);
  }

  function track(name, params) {
    try { if (typeof window.gtag === 'function') window.gtag('event', name, params || {}); } catch (e) { /* ignore */ }
  }

  var scriptPromises = {};
  function loadScript(src) {
    if (!scriptPromises[src]) {
      scriptPromises[src] = new Promise(function (resolve, reject) {
        var s = document.createElement('script');
        s.src = src;
        s.async = true;
        s.onload = function () { resolve(); };
        s.onerror = function () { delete scriptPromises[src]; reject(new Error('Could not load ' + src)); };
        document.head.appendChild(s);
      });
    }
    return scriptPromises[src];
  }

  function ensurePdfJs() {
    return loadScript('/js/pdf.min.js').then(function () {
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = '/js/pdf.worker.min.js';
      return window.pdfjsLib;
    });
  }
  function ensurePdfLib() { return loadScript('/js/pdf-lib.min.js').then(function () { return window.PDFLib; }); }
  function ensureTesseract() { return loadScript('/js/tesseract.min.js').then(function () { return window.Tesseract; }); }

  function makeCanvas(w, h) {
    var c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w));
    c.height = Math.max(1, Math.round(h));
    return c;
  }

  function loadImage(src) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      img.onload = function () { resolve(img); };
      img.onerror = function () { reject(new Error('Could not read this image')); };
      img.src = src;
    });
  }

  function canvasToBlob(canvas, type, q) {
    return new Promise(function (resolve) { canvas.toBlob(resolve, type, q); });
  }

  function median(arr) {
    if (!arr.length) return 0;
    var a = arr.slice().sort(function (x, y) { return x - y; });
    return a[a.length >> 1];
  }

  function rgbHex(r, g, b) {
    return '#' + [r, g, b].map(function (v) { return ('0' + Math.max(0, Math.min(255, Math.round(v))).toString(16)).slice(-2); }).join('');
  }
  function hexRgb(hex) {
    var n = parseInt(hex.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  function baseName(name) { return (name || 'document').replace(/\.[^.]+$/, ''); }

  function download(blob, name) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
  }

  // Orientation tag of a JPEG (1 = upright). Used to decide whether the
  // original photo can go into the PDF untouched.
  function jpegOrientation(bytes) {
    var v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (v.byteLength < 4 || v.getUint16(0) !== 0xFFD8) return 0;
    var off = 2;
    while (off + 4 < v.byteLength) {
      var marker = v.getUint16(off);
      var len = v.getUint16(off + 2);
      if (marker === 0xFFE1 && v.getUint32(off + 4) === 0x45786966) {
        var t = off + 10;
        var le = v.getUint16(t) === 0x4949;
        var ifd = t + v.getUint32(t + 4, le);
        var n = v.getUint16(ifd, le);
        for (var i = 0; i < n; i++) {
          var e = ifd + 2 + i * 12;
          if (e + 10 > v.byteLength) break;
          if (v.getUint16(e, le) === 0x0112) return v.getUint16(e + 8, le);
        }
        return 1;
      }
      if ((marker & 0xFF00) !== 0xFF00) break;
      off += 2 + len;
    }
    return 1;
  }

  /* ── loading files ─────────────────────────────────────────── */
  function isPdf(f) { return f.type === 'application/pdf' || /\.pdf$/i.test(f.name); }
  function isImage(f) { return /^image\//.test(f.type) || /\.(jpe?g|jfif|png|webp|gif|bmp|tiff?)$/i.test(f.name); }

  function handleFiles(fileList) {
    if (state.running) { toast('Please wait for the current pages to finish'); return; }
    var files = Array.prototype.slice.call(fileList || []);
    if (!files.length) return;
    var pdfs = files.filter(isPdf);
    var imgs = files.filter(isImage);
    if (pdfs.length) {
      if (pdfs.length > 1 || imgs.length) toast('Opened ' + pdfs[0].name + '. Add one PDF at a time.', 4000);
      openPdf(pdfs[0]);
    } else if (imgs.length) {
      openImages(imgs);
    } else {
      toast('Please choose a PDF, JPG or PNG file');
    }
  }

  function resetAll() {
    state.stopRequested = true;
    state.pages.forEach(function (p) { if (p.url) URL.revokeObjectURL(p.url); });
    state.pages = [];
    levelCache.page = null;
    levelCache.canvas = null;
    state.pdf = null;
    state.pdfBytes = null;
    state.kind = null;
    closeEditor();
    $('pages').innerHTML = '';
    $('workArea').classList.remove('visible');
    $('textNotice').hidden = true;
    $('dropZone').hidden = false;
    $('fileInput').value = '';
    setProgress(null);
  }

  async function openPdf(file) {
    resetAll();
    state.stopRequested = false;
    state.fileName = file.name;
    state.kind = 'pdf';
    showWorkArea();
    setProgress(0, 'Opening ' + file.name + '…');
    try {
      var bytes = new Uint8Array(await file.arrayBuffer());
      state.pdfBytes = bytes;
      var pdfjs = await ensurePdfJs();
      state.pdf = await pdfjs.getDocument({ data: bytes.slice() }).promise;
    } catch (err) {
      console.error(err);
      var msg = /password/i.test(err && err.message) ? 'This PDF is password-protected. Remove the password first, then try again.' : 'This PDF could not be opened. It may be damaged.';
      resetAll();
      toast(msg, 5000);
      return;
    }
    var textPages = 0;
    for (var i = 1; i <= state.pdf.numPages; i++) {
      var pg = await state.pdf.getPage(i);
      var vp = pg.getViewport({ scale: 1 });
      var tc = await pg.getTextContent();
      var chars = tc.items.reduce(function (n, it) { return n + (it.str || '').replace(/\s/g, '').length; }, 0);
      if (chars > 25) textPages++;
      state.pages.push(newPage({ type: 'pdf', num: i }, vp.width, vp.height, chars > 25));
    }
    $('textNotice').hidden = textPages === 0;
    buildPageCards();
    track('scan_file_open', { kind: 'pdf', pages: state.pages.length });
    runOcr();
  }

  async function openImages(files) {
    resetAll();
    state.stopRequested = false;
    state.fileName = files[0].name;
    state.kind = 'images';
    showWorkArea();
    setProgress(0, 'Opening images…');
    for (var i = 0; i < files.length; i++) {
      var f = files[i];
      var url = URL.createObjectURL(f);
      try {
        var img = await loadImage(url);
        var p = newPage({ type: 'image', file: f }, img.naturalWidth, img.naturalHeight, false);
        p.url = url;
        state.pages.push(p);
      } catch (e) {
        URL.revokeObjectURL(url);
        toast(f.name + ' could not be read. Save it as JPG or PNG and try again.', 4500);
      }
    }
    if (!state.pages.length) { resetAll(); return; }
    buildPageCards();
    track('scan_file_open', { kind: 'image', pages: state.pages.length });
    runOcr();
  }

  function newPage(src, w, h, hasText) {
    return {
      src: src,
      srcW: w, srcH: h,        // PDF points, or image pixels
      hasText: hasText,
      workW: 0, workH: 0,      // size of the image OCR ran on
      angle: 0,                // tilt Tesseract found and read the page without (radians)
      lines: [],
      conf: 0,
      status: 'waiting',
      displayBase: null,       // canvas holding the page as shown on screen
      card: null
    };
  }

  /* ── rendering pages ───────────────────────────────────────── */
  // Draws the page at OCR resolution and returns the canvas.
  async function renderWork(page) {
    var c;
    if (page.src.type === 'pdf') {
      var pg = await state.pdf.getPage(page.src.num);
      var vp1 = pg.getViewport({ scale: 1 });
      var scale = Math.min(TARGET_DPI / 72, MAX_SIDE / Math.max(vp1.width, vp1.height));
      if (Math.max(vp1.width, vp1.height) * scale < MIN_SIDE) scale = MIN_SIDE / Math.max(vp1.width, vp1.height);
      var vp = pg.getViewport({ scale: scale });
      c = makeCanvas(vp.width, vp.height);
      var ctx = c.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, c.width, c.height);
      await pg.render({ canvasContext: ctx, viewport: vp }).promise;
      page.pdfScale = scale;
    } else {
      var img = await loadImage(page.url);
      var long = Math.max(img.naturalWidth, img.naturalHeight);
      var k = long > MAX_SIDE ? MAX_SIDE / long : (long < MIN_SIDE ? MIN_SIDE / long : 1);
      c = makeCanvas(img.naturalWidth * k, img.naturalHeight * k);
      var cx = c.getContext('2d');
      cx.fillStyle = '#fff';
      cx.fillRect(0, 0, c.width, c.height);
      cx.imageSmoothingQuality = 'high';
      cx.drawImage(img, 0, 0, c.width, c.height);
    }
    return c;
  }

  function makeDisplayBase(src, page) {
    var k = Math.min(1, DISPLAY_MAX_W / src.width);
    var d = makeCanvas(src.width * k, src.height * k);
    var ctx = d.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(src, 0, 0, d.width, d.height);
    page.displayBase = d;
    page.dispScale = d.width / page.workW;
    page.straightDisplay = null;
  }

  // Tesseract reads a tilted page after turning it level, so line positions
  // are in that levelled page. This turns the canvas so drawing in levelled
  // coordinates lands on the page as it was scanned (same tilt as the scan).
  function toScanned(ctx, page, s) {
    if (!page.angle) return;
    var cx = page.workW / 2 * s, cy = page.workH / 2 * s;
    ctx.translate(cx, cy);
    ctx.rotate(-page.angle);
    ctx.translate(-cx, -cy);
  }

  // The on-screen page turned level, used to sample colours around a line
  function straightDisplay(page) {
    if (!page.angle) return page.displayBase;
    if (!page.straightDisplay) {
      var d = page.displayBase;
      var c = makeCanvas(d.width, d.height);
      var ctx = c.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.translate(c.width / 2, c.height / 2);
      ctx.rotate(page.angle);
      ctx.translate(-c.width / 2, -c.height / 2);
      ctx.drawImage(d, 0, 0);
      page.straightDisplay = c;
    }
    return page.straightDisplay;
  }

  /* ── OCR ───────────────────────────────────────────────────── */
  async function getWorker(lang, onProgress) {
    if (state.worker && state.workerLang === lang) {
      state.workerLogger = onProgress;
      return state.worker;
    }
    if (state.worker) { try { await state.worker.terminate(); } catch (e) { /* ignore */ } state.worker = null; }
    var T = await ensureTesseract();
    state.workerLogger = onProgress;
    var worker = await T.createWorker({
      logger: function (m) { if (state.workerLogger) state.workerLogger(m); },
      errorHandler: function (e) { console.error(e); }
    });
    await worker.loadLanguage(lang);
    await worker.initialize(lang);
    // 3 = automatic page layout. Tesseract.js defaults to one uniform block,
    // which drops headings and side columns on real documents.
    await worker.setParameters({ preserve_interword_spaces: '1', tessedit_pageseg_mode: '3' });
    state.worker = worker;
    state.workerLang = lang;
    return worker;
  }

  async function runOcr() {
    if (state.running) return;
    state.running = true;
    state.stopRequested = false;
    updateButtons();
    var total = state.pages.length;
    var lang = state.lang;
    track('scan_ocr_start', { lang: lang, pages: total });
    try {
      setProgress(0, 'Loading the ' + LANG_NAMES[lang] + ' text reader… (first time takes a few seconds)');
      var current = 0;
      var worker = await getWorker(lang, function (m) {
        if (m.status === 'recognizing text') {
          setProgress((current + m.progress) / total, 'Reading page ' + (current + 1) + ' of ' + total + ' · ' + Math.round(m.progress * 100) + '%');
        } else if (/loading|initializ/i.test(m.status || '') && current === 0) {
          setProgress(0, 'Loading the ' + LANG_NAMES[lang] + ' text reader… ' + (m.progress ? Math.round(m.progress * 100) + '%' : ''));
        }
      });
      for (current = 0; current < total; current++) {
        if (state.stopRequested) break;
        var page = state.pages[current];
        if (page.status === 'done' && page.lang === lang) continue;
        page.status = 'reading';
        updateCard(page);
        setProgress(current / total, 'Reading page ' + (current + 1) + ' of ' + total + '…');
        await ocrPage(worker, page, lang);
        page.status = 'done';
        page.lang = lang;
        updateCard(page);
      }
      if (!state.stopRequested) {
        var lines = state.pages.reduce(function (n, p) { return n + p.lines.length; }, 0);
        setProgress(1, lines ? 'Done. Click any boxed line to edit it.' : 'No text was found. Try another language, or a clearer scan.');
        track('scan_ocr_done', { lang: lang, pages: total, lines: lines });
      }
    } catch (err) {
      console.error(err);
      setProgress(null);
      toast('The text reader could not start. Check your internet connection and try again.', 6000);
      state.pages.forEach(function (p) { if (p.status === 'reading') { p.status = 'waiting'; updateCard(p); } });
    } finally {
      state.running = false;
      updateButtons();
    }
  }

  async function ocrPage(worker, page, lang) {
    var work = await renderWork(page);
    page.workW = work.width;
    page.workH = work.height;
    var res = await worker.recognize(work, { rotateAuto: true }, { text: true, blocks: true, hocr: false, tsv: false });
    var d = res.data;
    page.angle = d.rotateRadians || 0;
    page.lines = [];
    (d.lines || []).forEach(function (l) { page.lines = page.lines.concat(toSegments(l)); });
    page.serifVote = null;
    var confs = page.lines.map(function (l) { return l.conf; });
    page.conf = confs.length ? Math.round(confs.reduce(function (a, b) { return a + b; }, 0) / confs.length) : 0;
    makeDisplayBase(work, page);
    work.width = work.height = 1;
  }

  // Splits a Tesseract line into segments wherever there is a wide gap, so
  // text in separate columns (a reference number on the left, a date on the
  // right) can be edited without pulling the two together.
  function toSegments(l) {
    var b = l.bbox;
    if (!b || b.x1 - b.x0 < 3 || b.y1 - b.y0 < 4) return [];
    var words = (l.words || []).filter(function (w) { return w.text && w.text.trim() && w.bbox; }).map(function (w) {
      return { text: w.text.trim(), bbox: { x0: w.bbox.x0, y0: w.bbox.y0, x1: w.bbox.x1, y1: w.bbox.y1 }, conf: w.confidence };
    });
    if (!words.length) return [];
    var bl = l.baseline && l.baseline.has_baseline !== false && isFinite(l.baseline.y0) ? { x0: l.baseline.x0, y0: l.baseline.y0, x1: l.baseline.x1, y1: l.baseline.y1 } : null;
    var h = b.y1 - b.y0;
    var groups = [[words[0]]];
    for (var k = 1; k < words.length; k++) {
      var gap = words[k].bbox.x0 - words[k - 1].bbox.x1;
      if (gap > Math.max(1.3 * h, 30)) groups.push([words[k]]);
      else groups[groups.length - 1].push(words[k]);
    }
    return groups.map(function (ws) {
      var text = ws.map(function (w) { return w.text; }).join(' ');
      var conf = ws.reduce(function (n, w) { return n + (w.conf || 0); }, 0) / ws.length;
      return {
        text: text,
        newText: text,
        edited: false,
        conf: Math.round(conf),
        bbox: {
          x0: Math.min.apply(null, ws.map(function (w) { return w.bbox.x0; })),
          y0: Math.min(b.y0, Math.min.apply(null, ws.map(function (w) { return w.bbox.y0; }))),
          x1: Math.max.apply(null, ws.map(function (w) { return w.bbox.x1; })),
          y1: Math.max(b.y1, Math.max.apply(null, ws.map(function (w) { return w.bbox.y1; })))
        },
        baseline: bl,
        words: ws,
        style: null
      };
    });
  }

  // y of the baseline at x, in work pixels
  function baselineAt(line, x) {
    var bl = line.baseline;
    if (!bl) return line.bbox.y1 - (line.bbox.y1 - line.bbox.y0) * 0.2;
    if (bl.x1 === bl.x0) return bl.y0;
    var y = bl.y0 + (bl.y1 - bl.y0) * (x - bl.x0) / (bl.x1 - bl.x0);
    // keep it inside the line box, in case the baseline estimate is off
    return Math.max(line.bbox.y0 + 1, Math.min(line.bbox.y1, y));
  }

  /* ── matching the look of a line ───────────────────────────── */
  var measureCtx = makeCanvas(4, 4).getContext('2d');
  function fontString(style, px) {
    return (style.bold ? '700 ' : '400 ') + px.toFixed(2) + 'px ' + (style.serif ? SERIF : SANS);
  }

  // Whether the body text of a page looks like a serif face (Times) or a
  // sans face (Arial), judged from how wide each line is for its height.
  function pageSerif(page) {
    // lines already matched by shape are the best evidence
    var known = page.lines.filter(function (l) { return l.style && l.text.length >= 8; });
    if (known.length) return known.filter(function (l) { return l.style.auto.serif; }).length * 2 >= known.length;
    if (page.serifVote != null) return page.serifVote;
    var errS = 0, errR = 0;
    page.lines.forEach(function (l) {
      if (l.text.length < 14) return;
      var base = baselineAt(l, l.bbox.x0);
      var h = base - l.bbox.y0, w = l.bbox.x1 - l.bbox.x0;
      [false, true].forEach(function (serif) {
        measureCtx.font = fontString({ serif: serif, bold: false }, 100);
        var m = measureCtx.measureText(l.text);
        var px100 = h / (m.actualBoundingBoxAscent || 72) * 100;
        var e = Math.abs(Math.log(w / Math.max(1, m.width * px100 / 100))) * l.text.length;
        if (serif) errR += e; else errS += e;
      });
    });
    page.serifVote = errR < errS;
    return page.serifVote;
  }

  // The page at full OCR size, turned level, kept for the page being edited
  // so colours and letter shapes can be measured at full detail.
  var levelCache = { page: null, canvas: null };
  async function levelledPage(page) {
    if (levelCache.page === page) return levelCache.canvas;
    levelCache.page = null;
    if (levelCache.canvas) levelCache.canvas.width = levelCache.canvas.height = 1;
    var work = await renderWork(page);
    var c = work;
    if (page.angle) {
      c = makeCanvas(work.width, work.height);
      var ctx = c.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.translate(c.width / 2, c.height / 2);
      ctx.rotate(page.angle);
      ctx.translate(-c.width / 2, -c.height / 2);
      ctx.drawImage(work, 0, 0);
      work.width = work.height = 1;
    }
    levelCache.page = page;
    levelCache.canvas = c;
    return c;
  }

  // Works out the background colour, ink colour, font, size and weight of a
  // line from the scan, so replacement text blends in. src is the levelled
  // page, s its pixels per work pixel.
  function analyzeLine(page, line, src, s) {
    var b = line.bbox;
    var ctx = src.getContext('2d');
    var W = src.width, H = src.height;
    var bx0 = Math.max(0, Math.floor(b.x0 * s)), by0 = Math.max(0, Math.floor(b.y0 * s));
    var bx1 = Math.min(W, Math.ceil(b.x1 * s)), by1 = Math.min(H, Math.ceil(b.y1 * s));
    var pad = Math.max(2, Math.round((by1 - by0) * 0.25));
    var rx0 = Math.max(0, bx0 - pad), ry0 = Math.max(0, by0 - pad);
    var rx1 = Math.min(W, bx1 + pad), ry1 = Math.min(H, by1 + pad);
    var data = ctx.getImageData(rx0, ry0, Math.max(1, rx1 - rx0), Math.max(1, ry1 - ry0));
    var px = data.data, rw = data.width, rh = data.height;
    var lum = function (i) { return 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]; };

    // background: the ring of pixels around the line
    var R = [], G = [], B = [];
    for (var y = 0; y < rh; y++) {
      for (var x = 0; x < rw; x++) {
        if (x + rx0 >= bx0 && x + rx0 < bx1 && y + ry0 >= by0 && y + ry0 < by1) continue;
        var i = (y * rw + x) * 4;
        R.push(px[i]); G.push(px[i + 1]); B.push(px[i + 2]);
      }
    }
    var bg = R.length ? [median(R), median(G), median(B)] : [255, 255, 255];
    var bgL = 0.299 * bg[0] + 0.587 * bg[1] + 0.114 * bg[2];
    // paper grain: spread of the background brightness, so the patch can
    // carry the same grain instead of looking like a flat sticker
    var dev = [];
    for (var q = 0; q < R.length; q++) dev.push(Math.abs(0.299 * R[q] + 0.587 * G[q] + 0.114 * B[q] - bgL));
    var grain = median(dev) * 1.48;           // robust standard deviation

    // ink: the dark pixels inside the line
    var minL = 255;
    for (var yy = by0 - ry0; yy < by1 - ry0; yy++) for (var xx = bx0 - rx0; xx < bx1 - rx0; xx++) minL = Math.min(minL, lum((yy * rw + xx) * 4));
    var thr = (bgL + minL) / 2;
    var bw = bx1 - bx0, bh = by1 - by0;
    var scanMask = new Uint8Array(Math.max(1, bw * bh));
    var inks = [];
    for (yy = 0; yy < bh; yy++) {
      for (xx = 0; xx < bw; xx++) {
        var j = ((yy + by0 - ry0) * rw + (xx + bx0 - rx0)) * 4;
        if (lum(j) < thr) { scanMask[yy * bw + xx] = 1; inks.push(j); }
      }
    }
    // ink colour: the darker part of the strokes (stroke edges are blurred
    // towards the paper colour, which would make new text look faded)
    inks.sort(function (a, c) { return lum(a) - lum(c); });
    var fg = [0, 0, 0];
    if (inks.length) {
      var top = inks.slice(0, Math.max(1, Math.round(inks.length * 0.15)));
      fg = [median(top.map(function (k) { return px[k]; })), median(top.map(function (k) { return px[k + 1]; })), median(top.map(function (k) { return px[k + 2]; }))];
    }
    if (bgL - minL < 40) fg = bgL > 128 ? [0, 0, 0] : [255, 255, 255];

    // font: draw each word in each candidate font, fitted to the word's box,
    // and keep the one whose letter shapes overlap the scan best
    var base = baselineAt(line, b.x0);
    var baseOffset = base - b.y0;
    var best = null;
    [[false, false], [false, true], [true, false], [true, true]].forEach(function (c) {
      var st = { serif: c[0], bold: c[1] };
      measureCtx.font = fontString(st, 100);
      var asc = measureCtx.measureText(line.text).actualBoundingBoxAscent || 72;
      var fontPx = baseOffset / asc * 100;
      if (!isFinite(fontPx) || fontPx <= 0) fontPx = (b.y1 - b.y0) * 0.8;
      var cv = makeCanvas(bw, bh);
      var cx = cv.getContext('2d');
      cx.fillStyle = '#000';
      cx.font = fontString(st, fontPx * s);
      var ratios = [];
      line.words.forEach(function (w) {
        var m = cx.measureText(w.text);
        var inkW = (m.actualBoundingBoxLeft || 0) + (m.actualBoundingBoxRight || m.width);
        var k = (w.bbox.x1 - w.bbox.x0) * s / Math.max(1, inkW);
        ratios.push(k);
        cx.save();
        cx.translate((w.bbox.x0 - b.x0) * s + (m.actualBoundingBoxLeft || 0) * k, baseOffset * s + (b.y0 * s - by0));
        cx.scale(k, 1);
        cx.fillText(w.text, 0, 0);
        cx.restore();
      });
      var dd = cx.getImageData(0, 0, bw, bh).data, inter = 0, uni = 0;
      for (var n = 0, t = 0; n < dd.length; n += 4, t++) {
        var a = dd[n + 3] > 110 ? 1 : 0, sc = scanMask[t];
        if (a && sc) inter++;
        if (a || sc) uni++;
      }
      var score = uni ? inter / uni : 0;
      // squeezing letters a lot to fit means the font is the wrong width
      var sx = median(ratios) || 1;
      score -= Math.abs(Math.log(sx)) * 0.15;
      if (!best || score > best.score) best = { score: score, serif: c[0], bold: c[1], fontPx: fontPx, sx: sx };
    });
    // a very short line can't show its font well; follow the page
    var style = { serif: best.serif, bold: best.bold, fontPx: best.fontPx, sx: Math.max(0.75, Math.min(1.3, best.sx)), baseOffset: baseOffset };
    if (line.text.replace(/\s/g, '').length < 4) style.serif = pageSerif(page);

    style.bg = rgbHex(bg[0], bg[1], bg[2]);
    style.fg = rgbHex(fg[0], fg[1], fg[2]);
    style.sizeMul = 1;
    style.pad = Math.max(2, (b.y1 - b.y0) * 0.12);
    // grain measured on a smaller copy is hidden by averaging; scale it up
    style.grain = grain < 1.5 ? 0 : Math.min(grain / Math.max(0.4, Math.sqrt(s)), 40);
    style.auto = { bold: style.bold, serif: style.serif, fg: style.fg };
    line.style = style;
  }

  // Works out what to redraw for an edited line. Words at the start and end
  // that did not change keep their original pixels from the scan; only the
  // changed words in between are covered and drawn again. Sizes in work px.
  function editPlan(line) {
    var st = line.style, b = line.bbox, ow = line.words;
    var restyled = st.sizeMul !== 1 || st.bold !== st.auto.bold || st.serif !== st.auto.serif || st.fg !== st.auto.fg;
    var nt = line.newText.trim() ? line.newText.trim().split(/\s+/) : [];
    var p = 0, q = 0;
    if (!restyled && nt.length) {
      while (p < ow.length && p < nt.length && ow[p].text === nt[p]) p++;
      while (q < ow.length - p && q < nt.length - p && ow[ow.length - 1 - q].text === nt[nt.length - 1 - q]) q++;
      if (p === ow.length && p === nt.length) { p = 0; q = 0; }   // same words: redraw the whole line
    }
    var px = st.fontPx * st.sizeMul;
    measureCtx.font = fontString(st, px);
    var space = measureCtx.measureText(' ').width * st.sx;
    var startX = p < ow.length ? ow[p].bbox.x0 : ow[p - 1].bbox.x1 + space;
    var oldEnd = ow.length - q - 1 >= p ? ow[ow.length - q - 1].bbox.x1 : startX;
    var text = nt.slice(p, nt.length - q).join(' ');
    var m = measureCtx.measureText(text || ' ');
    var w = text ? m.width * st.sx : 0;
    var oldW = oldEnd - startX;
    if (q > 0 && Math.abs(w - oldW) > space * 0.6) {
      // the new words are wider or narrower than the old ones: redraw the
      // rest of the line too, so the spacing stays natural
      q = 0;
      text = nt.slice(p).join(' ');
      oldEnd = ow[ow.length - 1].bbox.x1;
      m = measureCtx.measureText(text || ' ');
      w = text ? m.width * st.sx : 0;
    }
    var base = b.y0 + st.baseOffset;
    // line up the left edge of the new ink with the old ink
    var x = startX + (text ? (m.actualBoundingBoxLeft || 0) * st.sx : 0);
    var asc = Math.max(m.actualBoundingBoxAscent || px * 0.75, st.baseOffset);
    var desc = Math.max(m.actualBoundingBoxDescent || px * 0.2, b.y1 - base);
    var pad = st.pad;
    var x0 = Math.min(startX, x) - pad, x1 = Math.max(oldEnd, x + w) + pad;
    if (p > 0) x0 = Math.max(x0, ow[p - 1].bbox.x1 + 1);
    if (q > 0) x1 = Math.min(x1, ow[ow.length - q].bbox.x0 - 1);
    return {
      text: text, x: x, base: base, width: w, px: px, p: p, q: q,
      x0: x0, x1: Math.max(x1, x0 + 1),
      y0: Math.min(b.y0, base - asc) - pad,
      y1: Math.max(b.y1, base + desc) + pad
    };
  }

  // Covers the old line and draws the new text. s = output px per work px.
  function drawPatch(ctx, line, s) {
    var st = line.style;
    var g = editPlan(line);
    ctx.save();
    var rx = g.x0 * s, ry = g.y0 * s, rw = (g.x1 - g.x0) * s, rh = (g.y1 - g.y0) * s;
    var grain = st.grain ? st.grain * Math.sqrt(Math.min(1, s)) : 0;
    if (grain && rw * rh < 4e6) ctx.drawImage(grainPatch(rw, rh, st.bg, grain), rx, ry);
    else { ctx.fillStyle = st.bg; ctx.fillRect(rx, ry, rw, rh); }
    if (g.text) {
      ctx.fillStyle = st.fg;
      ctx.font = fontString(st, g.px * s);
      ctx.textBaseline = 'alphabetic';
      ctx.translate(g.x * s, g.base * s);
      ctx.scale(st.sx, 1);
      ctx.fillText(g.text, 0, 0);
    }
    ctx.restore();
  }

  // A rectangle of paper colour with random grain of the given strength
  function grainPatch(w, h, hex, sd) {
    var c = makeCanvas(Math.ceil(w), Math.ceil(h));
    var cx = c.getContext('2d');
    var img = cx.createImageData(c.width, c.height);
    var d = img.data, col = hexRgb(hex);
    for (var i = 0; i < d.length; i += 4) {
      // sum of three uniforms is close enough to a bell curve here
      var n = (Math.random() + Math.random() + Math.random() - 1.5) * 2 * sd;
      d[i] = col[0] + n; d[i + 1] = col[1] + n; d[i + 2] = col[2] + n; d[i + 3] = 255;
    }
    cx.putImageData(img, 0, 0);
    return c;
  }

  function paintPage(page) {
    if (!page.card || !page.displayBase) return;
    var c = page.card.querySelector('canvas');
    if (c.width !== page.displayBase.width || c.height !== page.displayBase.height) {
      c.width = page.displayBase.width;
      c.height = page.displayBase.height;
    }
    var ctx = c.getContext('2d');
    ctx.drawImage(page.displayBase, 0, 0);
    ctx.save();
    toScanned(ctx, page, page.dispScale);
    page.lines.forEach(function (l) { if (l.edited) drawPatch(ctx, l, page.dispScale); });
    ctx.restore();
  }

  /* ── page cards and line boxes ─────────────────────────────── */
  function buildPageCards() {
    var wrap = $('pages');
    wrap.innerHTML = '';
    state.pages.forEach(function (page, i) {
      var card = document.createElement('section');
      card.className = 'page-card';
      card.setAttribute('aria-label', 'Page ' + (i + 1));
      card.innerHTML =
        '<div class="page-head"><span class="page-no">Page ' + (i + 1) + '</span><span class="page-info" aria-live="polite">Waiting…</span></div>' +
        '<div class="page-stage"><canvas class="page-canvas" aria-hidden="true"></canvas><div class="line-layer"></div><div class="page-wait"><span class="spinner" aria-hidden="true"></span><span>Waiting to read…</span></div></div>';
      page.card = card;
      wrap.appendChild(card);
    });
  }

  function updateCard(page) {
    if (!page.card) return;
    var info = page.card.querySelector('.page-info');
    var wait = page.card.querySelector('.page-wait');
    var layer = page.card.querySelector('.line-layer');
    var stage = page.card.querySelector('.page-stage');
    if (page.status === 'reading') {
      wait.style.display = 'flex';
      wait.lastChild.textContent = 'Reading text…';
      info.textContent = 'Reading…';
      return;
    }
    if (page.status !== 'done') {
      wait.style.display = 'flex';
      wait.lastChild.textContent = 'Waiting to read…';
      info.textContent = 'Waiting…';
      return;
    }
    wait.style.display = 'none';
    stage.style.aspectRatio = page.workW + ' / ' + page.workH;
    layer.style.transform = page.angle ? 'rotate(' + (-page.angle) + 'rad)' : '';
    paintPage(page);
    layer.innerHTML = '';
    page.lines.forEach(function (line) {
      var el = document.createElement('button');
      el.type = 'button';
      el.className = 'line-box' + (line.conf < LOW_CONF ? ' low' : '') + (line.edited ? ' edited' : '');
      var b = line.bbox;
      var pad = (b.y1 - b.y0) * 0.12;
      el.style.left = ((b.x0 - pad) / page.workW * 100) + '%';
      el.style.top = ((b.y0 - pad) / page.workH * 100) + '%';
      el.style.width = ((b.x1 - b.x0 + 2 * pad) / page.workW * 100) + '%';
      el.style.height = ((b.y1 - b.y0 + 2 * pad) / page.workH * 100) + '%';
      el.setAttribute('aria-label', 'Edit line: ' + line.newText + (line.conf < LOW_CONF ? ' (check this line)' : ''));
      el.title = line.conf < LOW_CONF ? 'This line may be misread. Click to check it.' : 'Click to edit';
      el.addEventListener('click', function () { openEditor(page, line, el); });
      line.el = el;
      layer.appendChild(el);
    });
    var edits = page.lines.filter(function (l) { return l.edited; }).length;
    var low = page.lines.filter(function (l) { return l.conf < LOW_CONF; }).length;
    info.textContent = page.lines.length
      ? page.lines.length + ' lines · ' + page.conf + '% sure' + (low ? ' · ' + low + ' to check' : '') + (edits ? ' · ' + edits + ' edited' : '') + (Math.abs(page.angle) > 0.004 ? ' · tilt ' + Math.abs(page.angle * 180 / Math.PI).toFixed(1) + '° corrected' : '')
      : 'No text found on this page';
    updateStats();
  }

  function updateStats() {
    var edits = 0, lines = 0;
    state.pages.forEach(function (p) { lines += p.lines.length; p.lines.forEach(function (l) { if (l.edited) edits++; }); });
    $('statPages').textContent = state.pages.length;
    $('statLines').textContent = lines;
    $('statEdits').textContent = edits;
  }

  /* ── line editor ───────────────────────────────────────────── */
  async function openEditor(page, line, el) {
    if (!line.style) {
      try {
        analyzeLine(page, line, await levelledPage(page), 1);
      } catch (e) {
        // fall back to the smaller on-screen copy
        console.warn(e);
        analyzeLine(page, line, straightDisplay(page), page.dispScale);
      }
    }
    state.active = { page: page, line: line, before: { text: line.newText, edited: line.edited, style: JSON.stringify(line.style) } };
    document.querySelectorAll('.line-box.active').forEach(function (x) { x.classList.remove('active'); });
    el.classList.add('active');
    var ed = $('lineEditor');
    $('leText').value = line.newText;
    $('leText').setAttribute('dir', 'auto');
    $('leOrig').textContent = line.text;
    $('leConf').textContent = line.conf < LOW_CONF ? 'Read with ' + line.conf + '% confidence, so please check it.' : 'Read with ' + line.conf + '% confidence.';
    $('leConf').className = line.conf < LOW_CONF ? 'le-conf low' : 'le-conf';
    syncEditorControls(line);
    ed.hidden = false;
    placeEditor(el);
    setTimeout(function () { var t = $('leText'); t.focus(); t.setSelectionRange(t.value.length, t.value.length); }, 30);
  }

  function syncEditorControls(line) {
    var st = line.style;
    $('leSize').value = Math.round(st.sizeMul * 100);
    $('leSizeVal').textContent = Math.round(st.sizeMul * 100) + '%';
    $('leBold').setAttribute('aria-pressed', st.bold ? 'true' : 'false');
    $('leSerif').setAttribute('aria-pressed', st.serif ? 'true' : 'false');
    $('leSans').setAttribute('aria-pressed', st.serif ? 'false' : 'true');
    $('leColor').value = st.fg;
  }

  function placeEditor(el) {
    var ed = $('lineEditor');
    if (window.innerWidth <= 640) { ed.classList.add('sheet'); ed.style.left = ''; ed.style.top = ''; return; }
    ed.classList.remove('sheet');
    var r = el.getBoundingClientRect();
    var w = ed.offsetWidth || 380, h = ed.offsetHeight || 260;
    var left = Math.min(Math.max(8, r.left + window.scrollX), window.scrollX + document.documentElement.clientWidth - w - 8);
    var top = r.bottom + window.scrollY + 8;
    if (r.bottom + h + 16 > window.innerHeight && r.top - h - 8 > 0) top = r.top + window.scrollY - h - 8;
    ed.style.left = left + 'px';
    ed.style.top = top + 'px';
  }

  function applyEditorChange() {
    var a = state.active;
    if (!a) return;
    var line = a.line;
    line.newText = $('leText').value.replace(/[\r\n]+/g, ' ');
    var st = line.style;
    line.edited = line.newText !== line.text || st.sizeMul !== 1 || st.bold !== st.auto.bold || st.serif !== st.auto.serif || st.fg !== st.auto.fg;
    paintPage(a.page);
  }

  function closeEditor(commit) {
    var a = state.active;
    $('lineEditor').hidden = true;
    document.querySelectorAll('.line-box.active').forEach(function (x) { x.classList.remove('active'); });
    if (!a) return;
    state.active = null;
    if (commit === false) {
      a.line.newText = a.before.text;
      a.line.edited = a.before.edited;
      a.line.style = JSON.parse(a.before.style);
    } else if (a.line.edited && !a.before.edited) {
      track('scan_line_edit', { lang: state.lang });
    }
    updateCard(a.page);
  }

  function bindEditor() {
    $('leText').addEventListener('input', applyEditorChange);
    $('leText').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); closeEditor(true); }
      if (e.key === 'Escape') { e.preventDefault(); closeEditor(false); }
    });
    $('leSize').addEventListener('input', function () {
      if (!state.active) return;
      state.active.line.style.sizeMul = $('leSize').value / 100;
      $('leSizeVal').textContent = $('leSize').value + '%';
      applyEditorChange();
    });
    $('leBold').addEventListener('click', function () {
      if (!state.active) return;
      var st = state.active.line.style; st.bold = !st.bold; syncEditorControls(state.active.line); applyEditorChange();
    });
    $('leSans').addEventListener('click', function () {
      if (!state.active) return;
      state.active.line.style.serif = false; syncEditorControls(state.active.line); applyEditorChange();
    });
    $('leSerif').addEventListener('click', function () {
      if (!state.active) return;
      state.active.line.style.serif = true; syncEditorControls(state.active.line); applyEditorChange();
    });
    $('leColor').addEventListener('input', function () {
      if (!state.active) return;
      state.active.line.style.fg = $('leColor').value; applyEditorChange();
    });
    $('leErase').addEventListener('click', function () {
      if (!state.active) return;
      $('leText').value = ''; applyEditorChange(); closeEditor(true);
    });
    $('leReset').addEventListener('click', function () {
      if (!state.active) return;
      var line = state.active.line;
      line.newText = line.text;
      var st = line.style;
      st.sizeMul = 1; st.bold = st.auto.bold; st.serif = st.auto.serif; st.fg = st.auto.fg;
      $('leText').value = line.text;
      syncEditorControls(line);
      applyEditorChange();
    });
    $('leDone').addEventListener('click', function () { closeEditor(true); });
    $('leCancel').addEventListener('click', function () { closeEditor(false); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && state.active) closeEditor(false); });
    window.addEventListener('resize', function () { if (state.active && state.active.line.el) placeEditor(state.active.line.el); });
  }

  /* ── searchable PDF output ─────────────────────────────────── */
  function b64ToBytes(b64) {
    var bin = atob(b64), out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function addGlyphlessFont(doc) {
    var L = window.PDFLib;
    var ctx = doc.context;
    var ttf = b64ToBytes(GLYPHLESS_TTF);
    var fontFile = ctx.register(ctx.flateStream(ttf, { Length1: ttf.length }));
    var map = new Uint8Array(65536 * 2);
    for (var i = 0; i < 65536; i++) map[i * 2 + 1] = 1;   // every code -> glyph 1
    var cidToGid = ctx.register(ctx.flateStream(map));
    var cmap = '/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n' +
      '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n' +
      '/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n' +
      '1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n' +
      '1 beginbfrange\n<0000> <FFFF> <0000>\nendbfrange\n' +
      'endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n';
    var toUnicode = ctx.register(ctx.flateStream(cmap));
    var descriptor = ctx.register(ctx.obj({
      Type: 'FontDescriptor', FontName: 'GlyphLessFont', Flags: 5,
      FontBBox: [0, 0, 500, 1000], ItalicAngle: 0, Ascent: 1000, Descent: 0,
      CapHeight: 1000, StemV: 80, FontFile2: fontFile
    }));
    var sysInfo = ctx.obj({ Registry: L.PDFString.of('Adobe'), Ordering: L.PDFString.of('Identity'), Supplement: 0 });
    var cidFont = ctx.register(ctx.obj({
      Type: 'Font', Subtype: 'CIDFontType2', BaseFont: 'GlyphLessFont',
      CIDSystemInfo: sysInfo, FontDescriptor: descriptor, DW: 500, CIDToGIDMap: cidToGid
    }));
    return ctx.register(ctx.obj({
      Type: 'Font', Subtype: 'Type0', BaseFont: 'GlyphLessFont', Encoding: 'Identity-H',
      DescendantFonts: [cidFont], ToUnicode: toUnicode
    }));
  }

  function utf16Hex(str) {
    var h = '';
    for (var i = 0; i < str.length; i++) h += ('000' + str.charCodeAt(i).toString(16)).slice(-4);
    return h.toUpperCase();
  }

  // Runs of invisible text for a page, in work pixels: { text, x0, x1, base, top }
  function textRuns(page, skipUnedited) {
    var runs = [];
    var wordRun = function (line, w, next) {
      var base = baselineAt(line, (w.bbox.x0 + w.bbox.x1) / 2);
      var top = Math.min(w.bbox.y0, base - (base - line.bbox.y0) * 0.9);
      // the gap up to the next word belongs to this word plus a space,
      // so copied text keeps its spaces
      runs.push({
        text: next ? w.text + ' ' : w.text,
        x0: w.bbox.x0,
        x1: next ? Math.max(w.bbox.x1, next.x0) : w.bbox.x1,
        base: base, top: top
      });
    };
    page.lines.forEach(function (line) {
      var ow = line.words;
      if (line.edited) {
        var g = editPlan(line);
        var last = ow.length - g.q;
        for (var i = 0; i < g.p; i++) wordRun(line, ow[i], i + 1 < g.p ? ow[i + 1].bbox : (g.text ? { x0: g.x } : (g.q ? ow[last].bbox : null)));
        if (g.text) {
          runs.push({ text: g.q ? g.text + ' ' : g.text, x0: g.x, x1: g.q ? Math.max(g.x + g.width, ow[last].bbox.x0) : g.x + Math.max(g.width, 1), base: g.base, top: g.base - g.px * 0.75 });
        }
        for (var k = last; k < ow.length; k++) wordRun(line, ow[k], k + 1 < ow.length ? ow[k + 1].bbox : null);
        return;
      }
      if (skipUnedited) return;
      ow.forEach(function (w, n) { wordRun(line, w, n + 1 < ow.length ? ow[n + 1].bbox : null); });
    });
    return runs;
  }

  // Turns a point in the levelled page back into the page as scanned
  // (the same turn as toScanned)
  function unstraighten(page, x, y) {
    if (!page.angle) return [x, y];
    var cx = page.workW / 2, cy = page.workH / 2;
    var a = -page.angle;
    var dx = x - cx, dy = y - cy;
    var c = Math.cos(a), s = Math.sin(a);
    return [cx + dx * c - dy * s, cy + dx * s + dy * c];
  }

  function writeTextLayer(pdfPage, fontRef, runs, toPdf) {
    if (!runs.length) return;
    var L = window.PDFLib;
    var name = L.PDFName.of('QwikOCR');
    pdfPage.node.setFontDictionary(name, fontRef);
    var op = L.PDFOperator.of, N = L.PDFNumber.of;
    var ops = [op('BT'), op('Tr', [N(3)])];
    runs.forEach(function (r) {
      var p0 = toPdf(r.x0, r.base), p1 = toPdf(r.x1, r.base), pt = toPdf(r.x0, r.top);
      var dx = p1[0] - p0[0], dy = p1[1] - p0[1];
      var len = Math.sqrt(dx * dx + dy * dy);
      var size = Math.sqrt(Math.pow(pt[0] - p0[0], 2) + Math.pow(pt[1] - p0[1], 2));
      if (!(len > 0.1) || !(size > 0.5)) return;
      // Write each word straight (or at a quarter turn on rotated pages)
      // even when the scan is a little tilted, centred on the tilted word.
      // Text tools split slanted words apart, which breaks search and copy.
      var q = Math.round(Math.atan2(dy, dx) / (Math.PI / 2)) * (Math.PI / 2);
      var ux = Math.round(Math.cos(q)), uy = Math.round(Math.sin(q));
      var mx = (p0[0] + p1[0]) / 2, my = (p0[1] + p1[1]) / 2;
      var ox = mx - ux * len / 2, oy = my - uy * len / 2;
      var tz = 100 * len / (r.text.length * 0.5 * size);
      ops.push(
        op('Tf', [name, N(round(size))]),
        op('Tz', [N(round(tz))]),
        op('Tm', [N(ux), N(uy), N(-uy), N(ux), N(round(ox)), N(round(oy))]),
        op('Tj', [L.PDFHexString.of(utf16Hex(r.text))])
      );
    });
    ops.push(op('ET'));
    pdfPage.pushOperators.apply(pdfPage, ops);
  }
  function round(n) { return Math.round(n * 1000) / 1000; }

  async function buildPdf() {
    var L = await ensurePdfLib();
    var out = await L.PDFDocument.create();
    var font = addGlyphlessFont(out);
    var src = null;
    if (state.kind === 'pdf') src = await L.PDFDocument.load(state.pdfBytes, { ignoreEncryption: true, updateMetadata: false });
    for (var i = 0; i < state.pages.length; i++) {
      var page = state.pages[i];
      setProgress(i / state.pages.length, 'Building page ' + (i + 1) + ' of ' + state.pages.length + '…');
      var edited = page.lines.some(function (l) { return l.edited; });
      if (edited) {
        // Edited pages are saved as a new image, so the old words are really
        // gone from the file rather than hidden under a box.
        var base = await renderWork(page);
        var ctx = base.getContext('2d');
        ctx.save();
        toScanned(ctx, page, 1);
        page.lines.forEach(function (l) { if (l.edited) drawPatch(ctx, l, 1); });
        ctx.restore();
        var jpg = new Uint8Array(await (await canvasToBlob(base, 'image/jpeg', 0.9)).arrayBuffer());
        var size = pageSizePt(page);
        var p = out.addPage(size);
        var img = await out.embedJpg(jpg);
        p.drawImage(img, { x: 0, y: 0, width: size[0], height: size[1] });
        var W = size[0], H = size[1];
        writeTextLayer(p, font, textRuns(page, false), function (x, y) {
          var q = unstraighten(page, x, y);
          return [q[0] / page.workW * W, H - q[1] / page.workH * H];
        });
        base.width = base.height = 1;
      } else if (page.src.type === 'pdf') {
        var copied = (await out.copyPages(src, [page.src.num - 1]))[0];
        out.addPage(copied);
        if (!page.hasText && page.lines.length) {
          var pg = await state.pdf.getPage(page.src.num);
          var vp = pg.getViewport({ scale: page.pdfScale });
          writeTextLayer(copied, font, textRuns(page, false), function (x, y) {
            var q = unstraighten(page, x, y);
            return vp.convertToPdfPoint(q[0], q[1]);
          });
        }
      } else {
        var sz = pageSizePt(page);
        var ip = out.addPage(sz);
        var pic = await embedOriginalImage(out, page);
        ip.drawImage(pic, { x: 0, y: 0, width: sz[0], height: sz[1] });
        writeTextLayer(ip, font, textRuns(page, false), function (x, y) {
          var q = unstraighten(page, x, y);
          return [q[0] / page.workW * sz[0], sz[1] - q[1] / page.workH * sz[1]];
        });
      }
    }
    out.setProducer('QwikPDF (qwikpdf.com)');
    out.setCreator('QwikPDF Edit Scanned PDF');
    return out.save();
  }

  // Page size in points: PDF pages keep their size; photos fit an A4 sheet.
  function pageSizePt(page) {
    if (page.src.type === 'pdf') {
      var w = page.srcW, h = page.srcH;
      return [w, h];
    }
    var dpi = Math.max(page.srcW / 8.27, page.srcH / 11.69, 72);
    return [page.srcW * 72 / dpi, page.srcH * 72 / dpi];
  }

  async function embedOriginalImage(doc, page) {
    var f = page.src.file;
    var bytes = new Uint8Array(await f.arrayBuffer());
    try {
      if ((f.type === 'image/jpeg' || /\.(jpe?g|jfif)$/i.test(f.name)) && jpegOrientation(bytes) <= 1) return await doc.embedJpg(bytes);
      if (f.type === 'image/png' || /\.png$/i.test(f.name)) return await doc.embedPng(bytes);
    } catch (e) { /* fall through and re-encode */ }
    var img = await loadImage(page.url);
    var c = makeCanvas(img.naturalWidth, img.naturalHeight);
    var cx = c.getContext('2d');
    cx.fillStyle = '#fff';
    cx.fillRect(0, 0, c.width, c.height);
    cx.drawImage(img, 0, 0);
    var jpg = new Uint8Array(await (await canvasToBlob(c, 'image/jpeg', 0.92)).arrayBuffer());
    return doc.embedJpg(jpg);
  }

  async function downloadPdf() {
    if (state.running) { toast('Please wait until every page has been read'); return; }
    if (!state.pages.some(function (p) { return p.status === 'done'; })) { toast('Add a scanned PDF or photo first'); return; }
    closeEditor(true);
    var btn = $('btnDownload');
    btn.disabled = true;
    try {
      var bytes = await buildPdf();
      var edits = state.pages.reduce(function (n, p) { return n + p.lines.filter(function (l) { return l.edited; }).length; }, 0);
      download(new Blob([bytes], { type: 'application/pdf' }), baseName(state.fileName) + (edits ? '-edited' : '-searchable') + '.pdf');
      setProgress(1, edits ? 'Downloaded. Your edits are saved and the text is searchable.' : 'Downloaded. The PDF is now searchable.');
      track('scan_pdf_download', { lang: state.lang, pages: state.pages.length, edits: edits });
    } catch (err) {
      console.error(err);
      setProgress(null);
      toast('Sorry, the PDF could not be built. Please try again.', 5000);
    } finally {
      btn.disabled = false;
    }
  }

  function allText() {
    return state.pages.map(function (p) {
      return p.lines.filter(function (l) { return !l.edited || l.newText.trim(); }).map(function (l) { return l.newText; }).join('\n');
    }).join('\n\n').trim();
  }

  function downloadText() {
    var t = allText();
    if (!t) { toast('No text has been read yet'); return; }
    download(new Blob(['\ufeff' + t], { type: 'text/plain;charset=utf-8' }), baseName(state.fileName) + '.txt');
    track('scan_text_download', { lang: state.lang });
  }

  function copyText() {
    var t = allText();
    if (!t) { toast('No text has been read yet'); return; }
    var done = function () { toast('Text copied'); track('scan_text_copy', { lang: state.lang }); };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(t).then(done, function () { fallbackCopy(t); done(); });
    } else { fallbackCopy(t); done(); }
  }
  function fallbackCopy(t) {
    var ta = document.createElement('textarea');
    ta.value = t; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); } catch (e) { /* ignore */ }
    ta.remove();
  }

  /* ── page chrome ───────────────────────────────────────────── */
  function showWorkArea() {
    $('dropZone').hidden = true;
    $('workArea').classList.add('visible');
    $('fileName').textContent = state.fileName;
    updateStats();
  }

  function setProgress(frac, label) {
    var wrap = $('progressWrap');
    if (frac === null) { wrap.classList.remove('show'); return; }
    wrap.classList.add('show');
    $('progressBar').style.width = Math.round(Math.max(0, Math.min(1, frac)) * 100) + '%';
    if (label) $('progressLabel').textContent = label;
  }

  function updateButtons() {
    $('btnDownload').disabled = state.running;
    $('btnRerun').disabled = state.running;
    $('btnStop').hidden = !state.running;
  }

  function setLang(lang) {
    if (!LANG_NAMES[lang]) return;
    state.lang = lang;
    document.querySelectorAll('[data-lang]').forEach(function (b) {
      var on = b.getAttribute('data-lang') === lang;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    var done = state.pages.some(function (p) { return p.status === 'done' && p.lang !== lang; });
    $('btnRerun').classList.toggle('attention', done);
  }

  function rerun() {
    if (state.running || !state.pages.length) return;
    var edits = state.pages.some(function (p) { return p.lines.some(function (l) { return l.edited; }); });
    if (edits && !window.confirm('Reading the pages again will undo your edits. Continue?')) return;
    closeEditor(false);
    state.pages.forEach(function (p) { p.status = 'waiting'; p.lines = []; p.lang = null; updateCard(p); });
    $('btnRerun').classList.remove('attention');
    runOcr();
  }

  function init() {
    var dz = $('dropZone'), input = $('fileInput');
    if (!dz || !input) return;
    input.addEventListener('change', function () { handleFiles(input.files); });
    dz.addEventListener('click', function (e) { if (e.target.closest('button,label,input')) return; input.click(); });
    dz.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } });
    ['dragenter', 'dragover'].forEach(function (ev) {
      dz.addEventListener(ev, function (e) { e.preventDefault(); dz.classList.add('drag-over'); });
    });
    ['dragleave', 'drop'].forEach(function (ev) {
      dz.addEventListener(ev, function (e) { e.preventDefault(); dz.classList.remove('drag-over'); });
    });
    dz.addEventListener('drop', function (e) { handleFiles(e.dataTransfer.files); });
    document.querySelectorAll('[data-lang]').forEach(function (b) {
      b.addEventListener('click', function (e) { e.stopPropagation(); setLang(b.getAttribute('data-lang')); });
    });
    $('btnDownload').addEventListener('click', downloadPdf);
    $('btnText').addEventListener('click', downloadText);
    $('btnCopy').addEventListener('click', copyText);
    $('btnRerun').addEventListener('click', rerun);
    $('btnStop').addEventListener('click', function () { state.stopRequested = true; setProgress(null); toast('Stopped. Pages already read can still be edited.'); });
    $('btnNew').addEventListener('click', function () {
      var edits = state.pages.some(function (p) { return p.lines.some(function (l) { return l.edited; }); });
      if (edits && !window.confirm('Start over? Your edits will be lost.')) return;
      resetAll();
    });
    bindEditor();
    setLang('eng');
    // Tesseract keeps its worker alive; release it when the page closes
    window.addEventListener('pagehide', function () { if (state.worker) state.worker.terminate(); });
  }

  // for tests and debugging
  window.QwikScan = { state: state, handleFiles: handleFiles, buildPdf: buildPdf, analyzeLine: analyzeLine };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
