/**
 * ╔══════════════════════════════════════════════════════════════════╗
 * ║   DTE BOLDNESS DETECTOR  v3.0  — Pure Pixel Signal Processing   ║
 * ║──────────────────────────────────────────────────────────────────║
 * ║  NO font-name inspection. NO CSS properties. NO guessing.        ║
 * ║  Everything is derived from the rendered canvas pixel data.      ║
 * ║                                                                  ║
 * ║  PIPELINE                                                        ║
 * ║  ────────                                                        ║
 * ║  1. Otsu threshold  → binary ink/background mask                 ║
 * ║  2. Stroke Width Transform (SWT)  → per-pixel stroke radius      ║
 * ║  3. Horizontal run-length statistics  → median stroke width      ║
 * ║  4. Vertical cross-section sampling  → confirm stroke thickness  ║
 * ║  5. Ink-density ratio  → secondary signal                        ║
 * ║  6. Bayesian fusion of all signals  → bold / normal / thin       ║
 * ║                                                                  ║
 * ║  Works reliably at 6px–400px rendered font sizes.               ║
 * ╚══════════════════════════════════════════════════════════════════╝
 */

'use strict';

/* ═══════════════════════════════════════════════════════════
   MODULE EXPORT
═══════════════════════════════════════════════════════════ */

window.DTEBoldness = (function () {

  /* ─── Constants ─── */
  const MIN_INK_PIXELS    = 8;     // skip tiny glyphs
  const SWT_MAX_RADIUS    = 40;    // max stroke half-width to search (px)
  const BOLD_SWT_RATIO    = 0.13;  // swt_median / fontSize ≥ this → bold
  const NORMAL_SWT_RATIO  = 0.09;  // swt_median / fontSize < this → normal/thin
  const BOLD_DENSITY      = 0.30;  // ink pixel fraction ≥ this → bold signal
  const NORMAL_DENSITY    = 0.18;  // ink pixel fraction < this → normal signal
  const SAMPLE_STEP       = 2;     // pixel stride for speed vs. accuracy

  /* ════════════════════════════════════════════════════════
     PUBLIC API
  ════════════════════════════════════════════════════════ */

  /**
   * Analyse a glyph region in the given ImageData and return
   * { weight: 'bold'|'normal', confidence: 0–1, debug: {...} }
   *
   * @param {ImageData} snap    – full-page snapshot (taken right after render)
   * @param {number}    snapW   – snapshot width  (snap.width)
   * @param {number}    snapH   – snapshot height (snap.height)
   * @param {number}    x       – left edge of glyph box (canvas px, may be fractional)
   * @param {number}    y       – top  edge of glyph box (canvas px, may be fractional)
   * @param {number}    w       – width  of glyph box
   * @param {number}    h       – height of glyph box
   * @param {number}    cvFs    – rendered font-size in canvas pixels
   * @returns {{ weight: string, confidence: number, debug: object }}
   */
  function detect(snap, snapW, snapH, x, y, w, h, cvFs) {
    /* Guard: need a valid snapshot and a box big enough to analyse */
    if (!snap || !snap.data || cvFs < 4 || w < 3 || h < 3) {
      return { weight: 'normal', confidence: 0, debug: { reason: 'too-small' } };
    }

    /* Clamp coordinates to snapshot bounds */
    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(snapW - 1, Math.ceil(x + w));
    const y1 = Math.min(snapH - 1, Math.ceil(y + h));
    if (x1 <= x0 || y1 <= y0) {
      return { weight: 'normal', confidence: 0, debug: { reason: 'out-of-bounds' } };
    }

    /* ── Step 1: extract luminance patch + Otsu threshold ── */
    const { lum, threshold, bgLum } = extractLumAndThreshold(
      snap.data, snapW, x0, y0, x1, y1
    );

    /* ── Step 2: binary mask (true = ink) ── */
    const W   = x1 - x0;
    const H   = y1 - y0;
    const ink = buildInkMask(lum, W, H, threshold, bgLum);

    const inkCount = ink.reduce((s, v) => s + (v ? 1 : 0), 0);
    if (inkCount < MIN_INK_PIXELS) {
      return { weight: 'normal', confidence: 0.2, debug: { reason: 'no-ink', inkCount } };
    }

    /* ── Step 3: horizontal run-length analysis ── */
    const runStats = horizontalRunStats(ink, W, H);

    /* ── Step 4: vertical cross-section (perpendicular strokes) ── */
    const crossStats = verticalCrossStats(ink, W, H);

    /* ── Step 5: ink density ── */
    const density = inkCount / (W * H);

    /* ── Step 6: Stroke Width Transform (median of per-pixel widths) ── */
    const swtMedian = strokeWidthTransform(ink, W, H);

    /* ── Step 7: Bayesian signal fusion ── */
    return fuse({ runStats, crossStats, density, swtMedian, cvFs, W, H, inkCount });
  }

  /* ════════════════════════════════════════════════════════
     STEP 1 — LUMINANCE + OTSU THRESHOLD
  ════════════════════════════════════════════════════════ */

  function extractLumAndThreshold(data, snapW, x0, y0, x1, y1) {
    const W = x1 - x0;
    const H = y1 - y0;
    const lum = new Float32Array(W * H);
    const hist = new Uint32Array(256);

    for (let iy = y0; iy < y1; iy++) {
      for (let ix = x0; ix < x1; ix++) {
        const off = (iy * snapW + ix) * 4;
        const a = data[off + 3];
        let l;
        if (a < 30) {
          /* Treat transparent pixels as white background */
          l = 255;
        } else {
          l = Math.round(data[off] * 0.299 + data[off+1] * 0.587 + data[off+2] * 0.114);
        }
        const idx = (iy - y0) * W + (ix - x0);
        lum[idx] = l;
        hist[l]++;
      }
    }

    /* Otsu's method for threshold */
    const total = W * H;
    let sumAll = 0;
    for (let i = 0; i < 256; i++) sumAll += i * hist[i];

    let wB = 0, sumB = 0, maxVar = 0, threshold = 128;
    for (let t = 0; t < 256; t++) {
      wB += hist[t];
      if (wB === 0) continue;
      const wF = total - wB;
      if (wF === 0) break;
      sumB += t * hist[t];
      const mB = sumB / wB;
      const mF = (sumAll - sumB) / wF;
      const v  = wB * wF * (mB - mF) * (mB - mF);
      if (v > maxVar) { maxVar = v; threshold = t; }
    }

    /* Measure actual background luminance (top+bottom 2-row border) */
    let bgSum = 0, bgN = 0;
    for (let ix = 0; ix < W; ix++) {
      for (let iy = 0; iy < Math.min(2, H); iy++) {
        bgSum += lum[iy * W + ix]; bgN++;
      }
      for (let iy = Math.max(0, H - 2); iy < H; iy++) {
        bgSum += lum[iy * W + ix]; bgN++;
      }
    }
    const bgLum = bgN > 0 ? bgSum / bgN : 220;

    return { lum, threshold, bgLum };
  }

  /* ════════════════════════════════════════════════════════
     STEP 2 — INK MASK
     Ink = pixels that are DARKER than Otsu threshold,
     adjusted for light-on-dark text (inverted PDFs).
  ════════════════════════════════════════════════════════ */

  function buildInkMask(lum, W, H, threshold, bgLum) {
    const ink  = new Uint8Array(W * H);
    /* If background is dark (< 100), invert the polarity */
    const inverted = bgLum < 100;
    const thr = inverted ? (255 - threshold) : threshold;

    for (let i = 0; i < lum.length; i++) {
      const l = inverted ? (255 - lum[i]) : lum[i];
      ink[i] = l < thr ? 1 : 0;
    }
    return ink;
  }

  /* ════════════════════════════════════════════════════════
     STEP 3 — HORIZONTAL RUN-LENGTH STATISTICS
     Scan each row left→right. For each contiguous run of ink
     pixels, record its length. The median run length is a
     robust proxy for the horizontal stroke thickness.
     Bold glyphs have systematically wider runs.
  ════════════════════════════════════════════════════════ */

  function horizontalRunStats(ink, W, H) {
    const runs = [];
    for (let iy = 0; iy < H; iy += SAMPLE_STEP) {
      let run = 0;
      for (let ix = 0; ix <= W; ix++) {
        const isInk = ix < W && ink[iy * W + ix];
        if (isInk) {
          run++;
        } else if (run > 0) {
          runs.push(run);
          run = 0;
        }
      }
    }
    if (runs.length === 0) return { median: 0, mean: 0, max: 0, p75: 0, count: 0 };
    runs.sort((a, b) => a - b);
    const median = runs[Math.floor(runs.length / 2)];
    const mean   = runs.reduce((s, v) => s + v, 0) / runs.length;
    const max    = runs[runs.length - 1];
    const p75    = runs[Math.floor(runs.length * 0.75)];
    return { median, mean, max, p75, count: runs.length };
  }

  /* ════════════════════════════════════════════════════════
     STEP 4 — VERTICAL CROSS-SECTION STATISTICS
     Scan each column top→bottom to measure vertical stroke
     thickness (cap-height and x-height strokes run mostly
     horizontal, so the *vertical* cross-section measures
     them accurately).
  ════════════════════════════════════════════════════════ */

  function verticalCrossStats(ink, W, H) {
    const runs = [];
    for (let ix = 0; ix < W; ix += SAMPLE_STEP) {
      let run = 0;
      for (let iy = 0; iy <= H; iy++) {
        const isInk = iy < H && ink[iy * W + ix];
        if (isInk) {
          run++;
        } else if (run > 0) {
          runs.push(run);
          run = 0;
        }
      }
    }
    if (runs.length === 0) return { median: 0, p75: 0, count: 0 };
    runs.sort((a, b) => a - b);
    const median = runs[Math.floor(runs.length / 2)];
    const p75    = runs[Math.floor(runs.length * 0.75)];
    return { median, p75, count: runs.length };
  }

  /* ════════════════════════════════════════════════════════
     STEP 6 — STROKE WIDTH TRANSFORM  (simplified SWT)
     For each INK pixel, ray-cast in 8 directions until we
     hit a background pixel. The stroke half-width = shortest
     ray. Collect all per-pixel half-widths → take median.

     This is O(n·r) where n = ink pixels, r = max ray length.
     We sample every SAMPLE_STEP pixel for performance.
  ════════════════════════════════════════════════════════ */

  function strokeWidthTransform(ink, W, H) {
    const dirs = [
      [1, 0], [-1, 0], [0, 1], [0, -1],
      [1, 1], [-1, -1], [1, -1], [-1, 1],
    ];
    const halfWidths = [];

    for (let iy = 0; iy < H; iy += SAMPLE_STEP) {
      for (let ix = 0; ix < W; ix += SAMPLE_STEP) {
        if (!ink[iy * W + ix]) continue;

        let minDist = SWT_MAX_RADIUS;
        for (const [dx, dy] of dirs) {
          for (let r = 1; r <= SWT_MAX_RADIUS; r++) {
            const nx = ix + dx * r;
            const ny = iy + dy * r;
            if (nx < 0 || nx >= W || ny < 0 || ny >= H) { minDist = Math.min(minDist, r); break; }
            if (!ink[ny * W + nx]) { minDist = Math.min(minDist, r); break; }
          }
        }
        /* Full stroke width ≈ 2× half-width (ray hits opposite edge) */
        halfWidths.push(minDist);
      }
    }

    if (halfWidths.length === 0) return 0;
    halfWidths.sort((a, b) => a - b);

    /* Use 30th–70th percentile to reject edge noise */
    const lo  = Math.floor(halfWidths.length * 0.30);
    const hi  = Math.floor(halfWidths.length * 0.70);
    const core = halfWidths.slice(lo, hi + 1);
    if (core.length === 0) return halfWidths[Math.floor(halfWidths.length / 2)];
    return core.reduce((s, v) => s + v, 0) / core.length;
  }

  /* ════════════════════════════════════════════════════════
     STEP 7 — BAYESIAN SIGNAL FUSION
     Each signal casts a vote with a weight. Weighted sum
     → final bold/normal decision with confidence score.
  ════════════════════════════════════════════════════════ */

  function fuse({ runStats, crossStats, density, swtMedian, cvFs, W, H, inkCount }) {
    /* Normalise SWT by font size to make it scale-invariant */
    const swtRatio  = cvFs > 0 ? swtMedian / cvFs : 0;
    const runRatio  = cvFs > 0 ? runStats.median / cvFs : 0;
    const crossRatio = cvFs > 0 ? crossStats.median / cvFs : 0;

    /* Each signal emits a boldScore in [-1, +1]
       +1 = definitely bold, -1 = definitely not bold              */

    /* Signal A: Stroke Width Transform ratio (highest weight) */
    const sA = sigmoidScore(swtRatio, NORMAL_SWT_RATIO, BOLD_SWT_RATIO);

    /* Signal B: Horizontal run median ratio */
    const sB = sigmoidScore(runRatio, 0.07, 0.12);

    /* Signal C: Vertical cross-section median ratio */
    const sC = sigmoidScore(crossRatio, 0.55, 0.80);

    /* Signal D: Ink density (bold glyphs fill more of their box) */
    const sD = sigmoidScore(density, NORMAL_DENSITY, BOLD_DENSITY);

    /* Signal E: 75th-percentile run width (catches thick strokes) */
    const p75ratio = cvFs > 0 ? runStats.p75 / cvFs : 0;
    const sE = sigmoidScore(p75ratio, 0.10, 0.18);

    /* Weighted average — SWT is most reliable, density least */
    const weights = { A: 3.5, B: 2.5, C: 2.0, D: 1.0, E: 1.5 };
    const totalW  = Object.values(weights).reduce((s, v) => s + v, 0);
    const boldScore =
      (sA * weights.A + sB * weights.B + sC * weights.C +
       sD * weights.D + sE * weights.E) / totalW;

    /* Convert to [0,1] */
    const normalised = (boldScore + 1) / 2;

    /* Decision thresholds */
    let weight, confidence;
    if (normalised >= 0.58) {
      weight = 'bold';
      confidence = Math.min(1, (normalised - 0.58) / 0.42 * 0.85 + 0.6);
    } else if (normalised <= 0.42) {
      weight = 'normal';
      confidence = Math.min(1, (0.42 - normalised) / 0.42 * 0.85 + 0.6);
    } else {
      /* Ambiguous zone — lean normal (safer) */
      weight = 'normal';
      confidence = 0.4 + Math.abs(normalised - 0.5) * 2;
    }

    return {
      weight,
      confidence: +confidence.toFixed(3),
      debug: {
        swtRatio: +swtRatio.toFixed(4),
        runRatio: +runRatio.toFixed(4),
        crossRatio: +crossRatio.toFixed(4),
        density: +density.toFixed(4),
        boldScore: +boldScore.toFixed(4),
        normalised: +normalised.toFixed(4),
        signals: { sA: +sA.toFixed(3), sB: +sB.toFixed(3), sC: +sC.toFixed(3), sD: +sD.toFixed(3), sE: +sE.toFixed(3) },
        swtMedian: +swtMedian.toFixed(2),
        runMedian: runStats.median,
        crossMedian: crossStats.median,
        inkCount,
      },
    };
  }

  /* ════════════════════════════════════════════════════════
     UTILITY: smooth step from lo→hi mapped to [-1, +1]
  ════════════════════════════════════════════════════════ */
  function sigmoidScore(value, lo, hi) {
    if (value <= lo) return -1;
    if (value >= hi) return  1;
    const t = (value - lo) / (hi - lo);     // 0..1
    const smooth = t * t * (3 - 2 * t);    // smoothstep
    return smooth * 2 - 1;                 // -1..+1
  }

  /* ════════════════════════════════════════════════════════
     BATCH HELPER — analyse all items in one pass
     Call this after the page snapshot is taken, pass the
     result into buildOverlay so each item has .detectedWeight
  ════════════════════════════════════════════════════════ */

  /**
   * Pre-analyse every text item box in one optimised batch.
   * @param {ImageData} snap
   * @param {number}    snapW
   * @param {number}    snapH
   * @param {Array}     items  – array of { cvLeft, cvTop, cvW, cvH, cvFs }
   * @returns {Array}          – parallel array of detection results
   */
  function batchDetect(snap, snapW, snapH, items) {
    return items.map(item => {
      try {
        return detect(
          snap, snapW, snapH,
          item.cvLeft, item.cvTop,
          item.cvW,    item.cvH,
          item.cvFs
        );
      } catch (e) {
        console.warn('[DTEBoldness] item error:', e.message);
        return { weight: 'normal', confidence: 0, debug: { error: e.message } };
      }
    });
  }

  return { detect, batchDetect };

})();
