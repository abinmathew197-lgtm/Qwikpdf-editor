/**
 * ╔══════════════════════════════════════════════════════════════════╗
 * ║  DTE BOLDNESS INTEGRATION PATCH  v3.0                           ║
 * ║──────────────────────────────────────────────────────────────────║
 * ║  DROP THIS <script> BLOCK immediately after                      ║
 * ║  dte-boldness-detector.js is loaded on the page.                ║
 * ║                                                                  ║
 * ║  It monkey-patches the inner DTE IIFE to inject the boldness     ║
 * ║  detector into the renderPage / buildOverlay pipeline —          ║
 * ║  zero changes to the existing code required.                     ║
 * ╚══════════════════════════════════════════════════════════════════╝
 *
 * HOW IT WORKS
 * ────────────
 * The DTE IIFE exposes `window.openDTEEditor`.  We wrap that function
 * so we can intercept the moment the page snapshot (S.bgSnap) is ready
 * but before any divs are added to the overlay.
 *
 * We can't reach the private `S` object or `buildOverlay` directly
 * (they're inside the IIFE closure), so instead we:
 *
 *  1. Intercept the snapshot by overriding CanvasRenderingContext2D
 *     .getImageData — for the duration of one render call we record
 *     the snapshot that DTE itself reads.
 *  2. After the overlay divs are in the DOM we walk every
 *     `.dte-editable` element, read its geometry, run the detector,
 *     and apply `fontWeight` directly on the element's style.
 *
 * This is safe: the IIFE applies fontWeight last from `fp.weight`
 * which comes from parseFontName().  We overwrite it after the fact,
 * so our pixel-derived value always wins.
 */

(function () {
  'use strict';

  /* ── Wait for DTEBoldness and the DTE IIFE to both be ready ── */
  function waitForDeps(cb) {
    if (window.DTEBoldness && window.openDTEEditor) { cb(); return; }
    let tries = 0;
    const t = setInterval(() => {
      if (window.DTEBoldness && window.openDTEEditor) { clearInterval(t); cb(); }
      if (++tries > 200) { clearInterval(t); console.warn('[DTEPatch] deps never arrived'); }
    }, 50);
  }

  waitForDeps(function () {

    /* ── We need to intercept the canvas snapshot that DTE takes ── */

    let _interceptedSnap = null;  // holds the last ImageData the DTE read
    const _origGetImageData = CanvasRenderingContext2D.prototype.getImageData;

    function startCapture() {
      _interceptedSnap = null;
      CanvasRenderingContext2D.prototype.getImageData = function (...args) {
        const result = _origGetImageData.apply(this, args);
        /* The DTE snapshot is always the full-canvas call (x=0, y=0) */
        if (args[0] === 0 && args[1] === 0) {
          _interceptedSnap = result;
        }
        return result;
      };
    }

    function stopCapture() {
      CanvasRenderingContext2D.prototype.getImageData = _origGetImageData;
    }

    /* ── Wrap openDTEEditor ── */
    const _origOpen = window.openDTEEditor;

    window.openDTEEditor = async function (...args) {
      startCapture();
      try {
        await _origOpen.apply(this, args);
      } finally {
        stopCapture();
      }

      /* The DTE has now rendered the page and built the overlay.
         Give the browser one microtask tick so layout is flushed,
         then run the boldness pass.                               */
      await new Promise(r => requestAnimationFrame(r));
      applyBoldnessToOverlay();
    };

    /* ── Also intercept toggleDirectTextEditMode which calls openDTEEditor ── */
    const _origToggle = window.toggleDirectTextEditMode;
    if (_origToggle) {
      window.toggleDirectTextEditMode = function (...args) {
        /* openDTEEditor is already wrapped — just call original toggle */
        return _origToggle.apply(this, args);
      };
    }

    /* ════════════════════════════════════════════════════════
       CORE PASS — run detector on every overlay div
    ════════════════════════════════════════════════════════ */
    function applyBoldnessToOverlay() {
      const snap = _interceptedSnap;
      if (!snap) {
        console.warn('[DTEPatch] no snapshot captured — boldness pass skipped');
        return;
      }

      const overlayCanvas = document.getElementById('editorPdfCanvas');
      if (!overlayCanvas) return;

      const snapW = overlayCanvas.width;
      const snapH = overlayCanvas.height;

      const divs = Array.from(
        document.querySelectorAll('#editorOverlay .dte-editable')
      );

      if (divs.length === 0) return;

      /* Build item descriptors from the DOM elements */
      const items = divs.map(div => {
        const left  = parseFloat(div.style.left)  || 0;
        const top   = parseFloat(div.style.top)   || 0;
        const w     = parseFloat(div.style.width) || div.offsetWidth  || 20;
        const h     = parseFloat(div.style.height)|| div.offsetHeight || 12;
        const fs    = parseFloat(div.style.fontSize) || 12;
        return { cvLeft: left, cvTop: top, cvW: w, cvH: h, cvFs: fs };
      });

      /* Batch-detect — synchronous, ~0.5ms per item at normal sizes */
      const results = window.DTEBoldness.batchDetect(snap, snapW, snapH, items);

      /* Apply results */
      let boldCount = 0, normalCount = 0;
      divs.forEach((div, i) => {
        const res = results[i];
        if (!res) return;

        /* Only override if confidence is worth trusting */
        if (res.confidence >= 0.45) {
          div.style.fontWeight = res.weight === 'bold' ? 'bold' : 'normal';

          /* Stamp debug info as a data attribute (useful in DevTools) */
          div.dataset.boldWeight     = res.weight;
          div.dataset.boldConfidence = res.confidence;
          div.dataset.boldSwtRatio   = res.debug.swtRatio;

          if (res.weight === 'bold') boldCount++;
          else normalCount++;
        } else {
          /* Low confidence — keep whatever parseFontName set */
          div.dataset.boldWeight = 'uncertain';
        }
      });

      console.info(
        `[DTEPatch] boldness pass complete: ${boldCount} bold, ` +
        `${normalCount} normal, ${divs.length - boldCount - normalCount} uncertain`
      );
    }

  }); // waitForDeps

})();
