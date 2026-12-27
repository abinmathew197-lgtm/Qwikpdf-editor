// QwikPDF – compress a PDF until it fits under a target size.
//
// Ghostscript has no "make it X KB" switch, so we try a ladder of settings,
// from best quality to smallest file, and keep the first result that fits.
// Text, fonts and vectors are never rasterised; only embedded images are
// downsampled and recompressed.

// JPEG quality factor for Ghostscript's automatic image filters.
// Higher = smaller and blurrier. (/screen uses 0.76; 1.0 is avoided because
// Ghostscript produces larger files at exactly 1.0 than at 0.76.)
function qualityParams(q) {
  const dict = `<< /QFactor ${q} /Blocks 1 /HSamples [2 1 1 2] /VSamples [2 1 1 2] >>`;
  return `<< /ColorACSImageDict ${dict} /GrayACSImageDict ${dict} >> setdistillerparams`;
}

function downsampleArgs(dpi) {
  const mono = dpi >= 72 ? 300 : dpi >= 50 ? 200 : 150; // keep black-and-white scans legible
  return [
    '-dDownsampleColorImages=true',
    '-dDownsampleGrayImages=true',
    '-dDownsampleMonoImages=true',
    '-dColorImageDownsampleType=/Bicubic',
    '-dGrayImageDownsampleType=/Bicubic',
    '-dMonoImageDownsampleType=/Subsample',
    `-dColorImageResolution=${dpi}`,
    `-dGrayImageResolution=${dpi}`,
    `-dMonoImageResolution=${mono}`,
    // Downsample any image above the target resolution (default is 1.5x).
    '-dColorImageDownsampleThreshold=1.0',
    '-dGrayImageDownsampleThreshold=1.0',
    '-dMonoImageDownsampleThreshold=1.0',
  ];
}

// Best quality first. `dpi` is the image resolution of that step.
export const LADDER = [
  { label: 'high quality (150 dpi images)', dpi: 150, preset: 'ebook' },
  { label: '120 dpi images', dpi: 120 },
  { label: '96 dpi images', dpi: 96 },
  { label: '72 dpi images', dpi: 72 },
  { label: '72 dpi images, stronger JPEG', dpi: 72, q: 1.5 },
  { label: '60 dpi images, stronger JPEG', dpi: 60, q: 2.0 },
  { label: '50 dpi images, strong JPEG', dpi: 50, q: 2.5 },
  { label: '36 dpi images, strongest JPEG', dpi: 36, q: 3.0 },
];

// Steps at or below this resolution can make scanned text hard to read.
export const LOW_DPI_WARNING = 50;

export function buildArgs(step, inPath = '/input.pdf', outPath = '/output.pdf') {
  const args = ['-sDEVICE=pdfwrite', '-dCompatibilityLevel=1.4'];
  if (step.preset) {
    args.push(`-dPDFSETTINGS=/${step.preset}`);
  } else {
    args.push('-dPDFSETTINGS=/screen', ...downsampleArgs(step.dpi));
  }
  args.push('-dNOPAUSE', '-dQUIET', '-dBATCH', `-sOutputFile=${outPath}`);
  if (step.q) args.push('-c', qualityParams(step.q), '-f');
  args.push(inPath);
  return args;
}

/**
 * Compress until the output is at most `targetBytes`.
 *
 * @param {object}   o
 * @param {Uint8Array} o.inputBytes  the original PDF
 * @param {number}   o.targetBytes   size limit in bytes
 * @param {(args: string[], input: Uint8Array) => Promise<Uint8Array>} o.run
 *                   runs Ghostscript with `args` and returns /output.pdf
 * @param {(i: number, total: number, step: object) => void} [o.onStep]
 * @returns {Promise<{bytes: Uint8Array, step: object|null, met: boolean, original: boolean}>}
 *          `step` is null when the original file was returned unchanged.
 */
export async function compressToTarget({ inputBytes, targetBytes, run, onStep }) {
  let best = null;      // smallest output so far: { bytes, step }
  let prevSize = null;  // output size of the previous step
  let skipped = -1;     // index of a step we jumped over
  let noGain = 0;       // consecutive steps that barely shrank the file

  const finish = (out, step) => {
    // Already small enough before we started? Keep whichever is smaller.
    if (inputBytes.byteLength < out.byteLength) {
      return { bytes: inputBytes, step: null, met: true, original: true };
    }
    return { bytes: out, step, met: true, original: false };
  };

  for (let i = 0; i < LADDER.length; i++) {
    const step = LADDER[i];
    if (onStep) onStep(i, LADDER.length, step);
    const out = await run(buildArgs(step), inputBytes);
    if (!best || out.byteLength < best.bytes.byteLength) best = { bytes: out, step };

    if (out.byteLength <= targetBytes) {
      // We fit after jumping over a step: that step has better image quality,
      // so try it once and keep it if it also fits.
      if (skipped >= 0 && skipped === i - 1) {
        if (onStep) onStep(skipped, LADDER.length, LADDER[skipped]);
        const better = await run(buildArgs(LADDER[skipped]), inputBytes);
        if (better.byteLength <= targetBytes) return finish(better, LADDER[skipped]);
      }
      return finish(out, step);
    }

    // Two steps in a row with no real gain: images aren't what makes the file
    // big (text, fonts or vectors are), so stronger settings won't help.
    if (prevSize !== null && out.byteLength >= prevSize * 0.97) {
      if (++noGain >= 2) break;
    } else {
      noGain = 0;
    }
    prevSize = out.byteLength;

    // Far from the target: jump over the next step to save time.
    if (out.byteLength > targetBytes * 4 && i < LADDER.length - 2) {
      skipped = i + 1;
      i++;
    }
  }

  if (inputBytes.byteLength <= targetBytes) {
    return { bytes: inputBytes, step: null, met: true, original: true };
  }
  if (inputBytes.byteLength <= best.bytes.byteLength) {
    return { bytes: inputBytes, step: null, met: false, original: true };
  }
  return { bytes: best.bytes, step: best.step, met: false, original: false };
}
