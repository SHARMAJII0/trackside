import { loadImage } from './photo';

declare global {
  interface Window {
    Tesseract?: any;
    __pwaPrompt?: any;
  }
}

type OcrMode = 'bill' | 'digits';

let loader: Promise<any> | null = null;
let queue: Promise<unknown> = Promise.resolve();
let activeStatus: ((message: string) => void) | null = null;

// Tesseract keeps segmentation settings on the worker. Switching between bill
// and digits layouts on one worker corrupts the next read, so each mode gets
// its own worker.
const workers = new Map<OcrMode, Promise<any>>();

function loadTesseract(): Promise<any> {
  if (window.Tesseract) return Promise.resolve(window.Tesseract);
  if (loader) return loader;
  loader = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';
    script.async = true;
    script.onload = () => {
      if (window.Tesseract) resolve(window.Tesseract);
      else reject(new Error('OCR engine did not load.'));
    };
    script.onerror = () => {
      loader = null;
      reject(new Error('OCR needs an internet connection the first time. Enter the values manually.'));
    };
    document.head.appendChild(script);
  });
  return loader;
}

function friendlyStatus(status: string): string {
  const s = status.toLowerCase();
  if (s.includes('loading tesseract core')) return 'Loading scanner engine';
  if (s.includes('initializing tesseract')) return 'Starting scanner';
  if (s.includes('loading language traineddata')) return 'Loading language data';
  if (s.includes('initializing api')) return 'Preparing scanner';
  if (s.includes('recognizing text')) return 'Reading photo';
  return status;
}

function getWorker(mode: OcrMode): Promise<any> {
  const existing = workers.get(mode);
  if (existing) return existing;
  const created = (async () => {
    const T = await loadTesseract();
    let lastText = '';
    let lastPercent = -1;
    let lastAt = 0;
    return T.createWorker('eng', 1, {
      logger: (m: any) => {
        if (!m || !m.status) return;
        const percent = typeof m.progress === 'number' ? Math.round(m.progress * 100) : -1;
        const text = `${friendlyStatus(m.status)}${percent >= 0 ? ` ${percent}%` : ''}`;
        const now = Date.now();
        if (text === lastText) return;
        if (now - lastAt < 120) return;
        if (percent >= 0 && lastPercent >= 0 && percent - lastPercent < 4 && now - lastAt < 400) return;
        lastText = text;
        lastPercent = percent;
        lastAt = now;
        activeStatus?.(text);
      }
    });
  })();
  workers.set(mode, created);
  created.catch(() => {
    if (workers.get(mode) === created) workers.delete(mode);
  });
  return created;
}

function enqueue<T>(job: () => Promise<T>): Promise<T> {
  const run = queue.then(job, job);
  queue = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

// Preparing a photo builds several large canvases. Serialising it stops two
// auto-scans from doubling peak memory on a phone.
let prepareQueue: Promise<unknown> = Promise.resolve();
function serialPrepare<T>(job: () => Promise<T>): Promise<T> {
  const run = prepareQueue.then(job, job);
  prepareQueue = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

/** Otsu's method: picks a threshold that separates ink from paper. */
function otsuThreshold(hist: Uint32Array, total: number): number {
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0;
  let weightB = 0;
  let best = 140;
  let bestVariance = -1;
  for (let t = 0; t < 256; t++) {
    weightB += hist[t];
    if (!weightB) continue;
    const weightF = total - weightB;
    if (!weightF) break;
    sumB += t * hist[t];
    const meanB = sumB / weightB;
    const meanF = (sum - sumB) / weightF;
    const between = weightB * weightF * (meanB - meanF) * (meanB - meanF);
    if (between > bestVariance) {
      bestVariance = between;
      best = t;
    }
  }
  return Math.max(60, Math.min(225, best));
}

function toBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('Could not prepare the photo.'))),
      type,
      quality
    );
  });
}

function canvasFromData(data: ImageData): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = data.width;
  canvas.height = data.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not prepare the photo.');
  ctx.putImageData(data, 0, 0);
  return canvas;
}

function scaledCrop(
  source: HTMLCanvasElement,
  x: number,
  y: number,
  w: number,
  h: number,
  maxSide: number
): HTMLCanvasElement {
  const scale = Math.min(2.6, Math.max(1, maxSide / Math.max(w, h)));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, x, y, w, h, 0, 0, canvas.width, canvas.height);
  }
  return canvas;
}

interface Prepared {
  gray: Blob;
  sharp: Blob;
  adaptive: Blob;
  grayInverted: Blob;
  binaryInverted: Blob;
  localLight: Blob;
  localSoft: Blob;
  center: Blob;
  centerSharp: Blob;
  band: Blob;
  bottomBand: Blob;
  lowerLeft: Blob;
  lowerRight: Blob;
  rotated: Blob;
  rotatedCcw: Blob;
}

/**
 * Builds several OCR-friendly versions of the photo. A percentile contrast
 * stretch and a local (shadow-aware) threshold rescue real phone photos that a
 * single global threshold turns into a black or white rectangle. A sharpened
 * copy helps small thermal-printer text, and the centre/band crops make a
 * dashboard odometer large enough to read.
 */
async function prepare(blob: Blob, mode: OcrMode): Promise<Prepared> {
  const source = await loadImage(blob);
  const sourceWidth = 'width' in source ? source.width : 0;
  const sourceHeight = 'height' in source ? source.height : 0;
  if (!sourceWidth || !sourceHeight) throw new Error('Could not read the photo.');

  const target = mode === 'bill' ? 2400 : 2000;
  const scale = Math.min(3, target / Math.max(sourceWidth, sourceHeight));
  const w = Math.max(1, Math.round(sourceWidth * scale));
  const h = Math.max(1, Math.round(sourceHeight * scale));

  const base = document.createElement('canvas');
  base.width = w;
  base.height = h;
  const baseCtx = base.getContext('2d', { willReadFrequently: true });
  if (!baseCtx) throw new Error('Could not prepare the photo.');
  baseCtx.drawImage(source, 0, 0, w, h);
  if ('close' in source) source.close();

  const sourceData = baseCtx.getImageData(0, 0, w, h);
  const lum = new Uint8Array(w * h);
  const hist = new Uint32Array(256);
  for (let i = 0, p = 0; i < sourceData.data.length; i += 4, p++) {
    const value = Math.round(0.299 * sourceData.data[i] + 0.587 * sourceData.data[i + 1] + 0.114 * sourceData.data[i + 2]);
    lum[p] = value;
    hist[value]++;
  }

  // Stretch the darkest 2% and brightest 1.5% to the full range. Real photos
  // are often underexposed or have a grey cast.
  const total = w * h;
  const percentile = (fraction: number): number => {
    let seen = 0;
    const goal = total * fraction;
    for (let i = 0; i < 256; i++) {
      seen += hist[i];
      if (seen >= goal) return i;
    }
    return 255;
  };
  const low = percentile(0.02);
  const high = percentile(0.985);
  const span = Math.max(18, high - low);
  const grayValues = new Uint8Array(total);
  for (let p = 0; p < total; p++) {
    grayValues[p] = Math.max(0, Math.min(255, Math.round(((lum[p] - low) * 255) / span)));
  }

  const grayData = baseCtx.createImageData(w, h);
  for (let p = 0, i = 0; p < total; p++, i += 4) {
    const value = grayValues[p];
    grayData.data[i] = value;
    grayData.data[i + 1] = value;
    grayData.data[i + 2] = value;
    grayData.data[i + 3] = 255;
  }
  const grayCanvas = canvasFromData(grayData);

  // Mild unsharp mask: keeps edges crisp without turning paper grain into ink.
  const sharpData = baseCtx.createImageData(w, h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      const value = grayValues[p];
      const left = grayValues[y * w + Math.max(0, x - 1)];
      const right = grayValues[y * w + Math.min(w - 1, x + 1)];
      const up = grayValues[Math.max(0, y - 1) * w + x];
      const down = grayValues[Math.min(h - 1, y + 1) * w + x];
      const sharpened = Math.max(0, Math.min(255, Math.round(value + 0.55 * (4 * value - left - right - up - down))));
      const i = p * 4;
      sharpData.data[i] = sharpened;
      sharpData.data[i + 1] = sharpened;
      sharpData.data[i + 2] = sharpened;
      sharpData.data[i + 3] = 255;
    }
  }
  const sharpCanvas = canvasFromData(sharpData);

  const stretchHist = new Uint32Array(256);
  for (let p = 0; p < total; p++) stretchHist[grayValues[p]]++;
  const threshold = otsuThreshold(stretchHist, total);

  const binaryData = baseCtx.createImageData(w, h);
  for (let p = 0, i = 0; p < total; p++, i += 4) {
    const ink = grayValues[p] <= threshold ? 0 : 255;
    binaryData.data[i] = ink;
    binaryData.data[i + 1] = ink;
    binaryData.data[i + 2] = ink;
    binaryData.data[i + 3] = 255;
  }

  // Local-mean threshold. This is what saves a photo with a shadow across the
  // bill or a dim dashboard display.
  const stride = w + 1;
  const integral = new Uint32Array(stride * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += grayValues[y * w + x];
      integral[(y + 1) * stride + (x + 1)] = integral[y * stride + (x + 1)] + row;
    }
  }
  const radius = Math.max(10, Math.min(46, Math.round(Math.min(w, h) / 32)));
  // A much wider window estimates the backlight of an LCD rather than the
  // inside of each digit, so light-on-dark readings come out solid.
  const largeRadius = Math.max(70, Math.min(240, Math.round(Math.min(w, h) / 7)));
  const adaptiveData = baseCtx.createImageData(w, h);
  const localLightData = baseCtx.createImageData(w, h);
  const localSoftData = baseCtx.createImageData(w, h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - radius);
    const y1 = Math.min(h - 1, y + radius);
    const ly0 = Math.max(0, y - largeRadius);
    const ly1 = Math.min(h - 1, y + largeRadius);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(w - 1, x + radius);
      const lx0 = Math.max(0, x - largeRadius);
      const lx1 = Math.min(w - 1, x + largeRadius);
      const sum =
        integral[(y1 + 1) * stride + (x1 + 1)] -
        integral[y0 * stride + (x1 + 1)] -
        integral[(y1 + 1) * stride + x0] +
        integral[y0 * stride + x0];
      const count = (x1 - x0 + 1) * (y1 - y0 + 1);
      const mean = sum / count;
      const localThreshold = Math.max(8, mean - 10);
      const value = grayValues[y * w + x];
      const ink = value <= localThreshold ? 0 : 255;
      const largeSum =
        integral[(ly1 + 1) * stride + (lx1 + 1)] -
        integral[ly0 * stride + (lx1 + 1)] -
        integral[(ly1 + 1) * stride + lx0] +
        integral[ly0 * stride + lx0];
      const largeCount = (lx1 - lx0 + 1) * (ly1 - ly0 + 1);
      const background = largeSum / largeCount;
      const lightDiff = value - background;
      // Light digits on a dark LCD: keep only pixels brighter than the
      // surrounding backlight, then print them black on white for Tesseract.
      const lightInk = lightDiff > 16 ? 0 : 255;
      const soft = Math.max(0, Math.min(255, Math.round(128 + lightDiff * 1.8)));
      const i = (y * w + x) * 4;
      adaptiveData.data[i] = ink;
      adaptiveData.data[i + 1] = ink;
      adaptiveData.data[i + 2] = ink;
      adaptiveData.data[i + 3] = 255;
      localLightData.data[i] = lightInk;
      localLightData.data[i + 1] = lightInk;
      localLightData.data[i + 2] = lightInk;
      localLightData.data[i + 3] = 255;
      localSoftData.data[i] = soft;
      localSoftData.data[i + 1] = soft;
      localSoftData.data[i + 2] = soft;
      localSoftData.data[i + 3] = 255;
    }
  }
  const adaptiveCanvas = canvasFromData(adaptiveData);
  const localLightCanvas = canvasFromData(localLightData);
  const localSoftCanvas = canvasFromData(localSoftData);

  const grayInvertedData = baseCtx.createImageData(w, h);
  const binaryInvertedData = baseCtx.createImageData(w, h);
  for (let p = 0, i = 0; p < total; p++, i += 4) {
    const grayInk = 255 - grayValues[p];
    grayInvertedData.data[i] = grayInk;
    grayInvertedData.data[i + 1] = grayInk;
    grayInvertedData.data[i + 2] = grayInk;
    grayInvertedData.data[i + 3] = 255;
    const binaryInk = 255 - binaryData.data[i];
    binaryInvertedData.data[i] = binaryInk;
    binaryInvertedData.data[i + 1] = binaryInk;
    binaryInvertedData.data[i + 2] = binaryInk;
    binaryInvertedData.data[i + 3] = 255;
  }
  const grayInvertedCanvas = canvasFromData(grayInvertedData);
  const binaryInvertedCanvas = canvasFromData(binaryInvertedData);

  // The crop variants only matter for a dashboard gauge; skipping them for a
  // bill keeps peak memory much lower on a phone.
  let centerCanvas: HTMLCanvasElement | null = null;
  let centerSharpCanvas: HTMLCanvasElement | null = null;
  let bandCanvas: HTMLCanvasElement | null = null;
  let bottomCanvas: HTMLCanvasElement | null = null;
  let lowerLeftCanvas: HTMLCanvasElement | null = null;
  let lowerRightCanvas: HTMLCanvasElement | null = null;
  if (mode === 'digits') {
    // 88% still removes most of the dashboard, but does not cut off a gauge
    // that sits near the left or right edge.
    const centreWidth = Math.round(w * 0.88);
    const centreHeight = Math.round(h * 0.88);
    const centreX = Math.round((w - centreWidth) / 2);
    const centreY = Math.round((h - centreHeight) / 2);
    centerCanvas = scaledCrop(grayCanvas, centreX, centreY, centreWidth, centreHeight, 1900);
    centerSharpCanvas = scaledCrop(sharpCanvas, centreX, centreY, centreWidth, centreHeight, 1900);

    const bandHeight = Math.round(h * 0.56);
    const bandY = Math.round((h - bandHeight) / 2);
    bandCanvas = scaledCrop(grayInvertedCanvas, 0, bandY, w, bandHeight, 2100);

    const bottomHeight = Math.round(h * 0.6);
    bottomCanvas = scaledCrop(grayInvertedCanvas, 0, h - bottomHeight, w, bottomHeight, 2100);

    const cornerWidth = Math.round(w * 0.64);
    const cornerHeight = Math.round(h * 0.6);
    lowerLeftCanvas = scaledCrop(grayInvertedCanvas, 0, h - cornerHeight, cornerWidth, cornerHeight, 1900);
    lowerRightCanvas = scaledCrop(
      grayInvertedCanvas,
      w - cornerWidth,
      h - cornerHeight,
      cornerWidth,
      cornerHeight,
      1900
    );
  }

  const rotatedCanvas = document.createElement('canvas');
  rotatedCanvas.width = h;
  rotatedCanvas.height = w;
  const rotatedCtx = rotatedCanvas.getContext('2d');
  if (rotatedCtx) {
    rotatedCtx.translate(h, 0);
    rotatedCtx.rotate(Math.PI / 2);
    rotatedCtx.drawImage(grayCanvas, 0, 0);
  }

  const rotatedCcwCanvas = document.createElement('canvas');
  rotatedCcwCanvas.width = h;
  rotatedCcwCanvas.height = w;
  const rotatedCcwCtx = rotatedCcwCanvas.getContext('2d');
  if (rotatedCcwCtx) {
    rotatedCcwCtx.translate(0, w);
    rotatedCcwCtx.rotate(-Math.PI / 2);
    rotatedCcwCtx.drawImage(grayCanvas, 0, 0);
  }

  const [gray, sharp, adaptive, rotated, rotatedCcw] = await Promise.all([
    toBlob(grayCanvas, 'image/jpeg', 0.95),
    toBlob(sharpCanvas, 'image/jpeg', 0.95),
    toBlob(adaptiveCanvas, 'image/png'),
    toBlob(rotatedCanvas, 'image/jpeg', 0.95),
    toBlob(rotatedCcwCanvas, 'image/jpeg', 0.95)
  ]);

  let grayInverted = gray;
  let binaryInverted = gray;
  let localLight = gray;
  let localSoft = gray;
  let center = gray;
  let centerSharp = sharp;
  let band = gray;
  let bottomBand = gray;
  let lowerLeft = gray;
  let lowerRight = gray;
  if (
    mode === 'digits' &&
    centerCanvas &&
    centerSharpCanvas &&
    bandCanvas &&
    bottomCanvas &&
    lowerLeftCanvas &&
    lowerRightCanvas
  ) {
    [
      grayInverted,
      binaryInverted,
      localLight,
      localSoft,
      center,
      centerSharp,
      band,
      bottomBand,
      lowerLeft,
      lowerRight
    ] = await Promise.all([
      toBlob(grayInvertedCanvas, 'image/jpeg', 0.95),
      toBlob(binaryInvertedCanvas, 'image/png'),
      toBlob(localLightCanvas, 'image/png'),
      toBlob(localSoftCanvas, 'image/jpeg', 0.95),
      toBlob(centerCanvas, 'image/jpeg', 0.95),
      toBlob(centerSharpCanvas, 'image/jpeg', 0.95),
      toBlob(bandCanvas, 'image/jpeg', 0.95),
      toBlob(bottomCanvas, 'image/jpeg', 0.95),
      toBlob(lowerLeftCanvas, 'image/jpeg', 0.95),
      toBlob(lowerRightCanvas, 'image/jpeg', 0.95)
    ]);
  }

  return {
    gray,
    sharp,
    adaptive,
    grayInverted,
    binaryInverted,
    localLight,
    localSoft,
    center,
    centerSharp,
    band,
    bottomBand,
    lowerLeft,
    lowerRight,
    rotated,
    rotatedCcw
  };
}

async function recognizePass(
  mode: OcrMode,
  blob: Blob,
  psm: string,
  onStatus?: (s: string) => void
): Promise<{ text: string; confidence: number }> {
  return enqueue(async () => {
    const worker = await getWorker(mode);
    activeStatus = onStatus ?? null;
    try {
      await worker.setParameters({
        preserve_interword_spaces: '1',
        user_defined_dpi: '300',
        tessedit_pageseg_mode: psm
      });
      const result = await worker.recognize(blob);
      const text = String(result?.data?.text ?? '');
      const confidence = Number(result?.data?.confidence ?? 0);
      return { text, confidence: Number.isFinite(confidence) ? confidence : 0 };
    } catch (error) {
      try {
        await worker.terminate();
      } catch {
        /* ignore */
      }
      workers.delete(mode);
      throw error;
    } finally {
      activeStatus = null;
    }
  });
}

function fixDigits(raw: string): string {
  return raw.replace(/[OoQ]/g, '0').replace(/[Il|]/g, '1').replace(/[Ss]/g, '5').replace(/[Bb]/g, '8');
}

/** Parses amounts like 4,000.00 / 4000 / 1,23,456.78 even when OCR swaps O/0 or I/1. */
export function parseNumber(raw: string): number | null {
  let s = fixDigits(raw).replace(/[^\d.,]/g, '');
  if (!s) return null;
  const dots = (s.match(/\./g) || []).length;
  const commas = (s.match(/,/g) || []).length;
  if (dots > 1) {
    const last = s.lastIndexOf('.');
    const frac = s.slice(last + 1);
    if (frac.length <= 2) s = `${s.slice(0, last).replace(/[.,]/g, '')}.${frac}`;
    else s = s.replace(/[.,]/g, '');
  } else if (commas > 0 && dots === 0) {
    const last = s.lastIndexOf(',');
    const frac = s.slice(last + 1);
    if (frac.length === 1 || frac.length === 2) s = `${s.slice(0, last).replace(/,/g, '')}.${frac}`;
    else s = s.replace(/,/g, '');
  } else {
    s = s.replace(/,/g, '');
  }
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function normalize(text: string): string {
  return text
    .replace(/[₹]/g, ' ')
    .replace(/\brs\.?\s*/gi, ' ')
    .replace(/\binr\b/gi, ' ')
    .replace(/\brupees?\b/gi, ' ')
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+/g, ' ');
}

const MONTHS: Record<string, number> = {
  jan: 0,
  feb: 1,
  mar: 2,
  apr: 3,
  may: 4,
  jun: 5,
  jul: 6,
  aug: 7,
  sep: 8,
  oct: 9,
  nov: 10,
  dec: 11
};

function parseTime(text: string): { h: number; m: number } | null {
  const colon = /\b(\d{1,2}):(\d{2})(?::\d{2})?\s*(am|pm|hrs?|hours?)?\b/gi;
  for (const match of text.matchAll(colon)) {
    let h = Number(match[1]);
    const m = Number(match[2]);
    const suffix = match[3]?.toLowerCase();
    if (m > 59) continue;
    if (suffix) {
      if (suffix.startsWith('a') || suffix.startsWith('p')) {
        if (h < 1 || h > 12) continue;
        if (suffix.startsWith('p') && h !== 12) h += 12;
        if (suffix.startsWith('a') && h === 12) h = 0;
      }
    }
    if (h > 23) continue;
    return { h, m };
  }

  // Bills sometimes print "6.45 PM" or "1845 hrs".
  const dotted = /\b(\d{1,2})\.(\d{2})\s*(am|pm|hrs?|hours?)\b/gi;
  for (const match of text.matchAll(dotted)) {
    let h = Number(match[1]);
    const m = Number(match[2]);
    const suffix = match[3].toLowerCase();
    if (m > 59 || h < 1 || h > 12) continue;
    if (suffix.startsWith('p') && h !== 12) h += 12;
    if (suffix.startsWith('a') && h === 12) h = 0;
    return { h, m };
  }
  const compact = /\b(\d{2})(\d{2})\s*(?:hrs?|hours?)\b/gi;
  for (const match of text.matchAll(compact)) {
    const h = Number(match[1]);
    const m = Number(match[2]);
    if (h <= 23 && m <= 59) return { h, m };
  }
  return null;
}

export function parseBillDate(text: string): number | null {
  const now = new Date();
  let y: number | null = null;
  let mo: number | null = null;
  let d: number | null = null;

  const iso = text.match(/\b(20\d{2})[/\-.](\d{1,2})[/\-.](\d{1,2})\b/);
  if (iso) {
    y = Number(iso[1]);
    mo = Number(iso[2]);
    d = Number(iso[3]);
  } else {
    const numeric = text.match(/(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2,4})/);
    const spaced = text.match(/(?:date|dt|dated)\s*[:.\-]?\s*(\d{1,2})[\/\-.\s]+(\d{1,2})[\/\-.\s]+(\d{2,4})/i);
    const chosen = numeric ?? spaced;
    if (chosen) {
      const a = Number(fixDigits(chosen[1]));
      const b = Number(fixDigits(chosen[2]));
      let yy = Number(fixDigits(chosen[3]));
      if (yy < 100) yy += 2000;
      if (a > 12 && b <= 12) {
        d = a;
        mo = b;
      } else if (b > 12 && a <= 12) {
        d = b;
        mo = a;
      } else {
        // Indian receipts use dd/mm/yyyy.
        d = a;
        mo = b;
      }
      y = yy;
    } else {
      const textual = text.match(/(\d{1,2})\s*[-\s]\s*([A-Za-z]{3,9})[a-z]*[\s,.-]+(\d{2,4})/);
      if (textual) {
        const month = MONTHS[textual[2].slice(0, 3).toLowerCase()];
        if (month !== undefined) {
          d = Number(textual[1]);
          mo = month + 1;
          let yy = Number(textual[3]);
          if (yy < 100) yy += 2000;
          y = yy;
        }
      } else {
        const textual2 = text.match(/([A-Za-z]{3,9})[a-z]*[\s,.-]+(\d{1,2})[\s,.-]+(\d{2,4})/);
        if (textual2) {
          const month = MONTHS[textual2[1].slice(0, 3).toLowerCase()];
          if (month !== undefined) {
            d = Number(textual2[2]);
            mo = month + 1;
            let yy = Number(textual2[3]);
            if (yy < 100) yy += 2000;
            y = yy;
          }
        } else {
          const compact = text.match(/(?:date|dt|dated)\s*[:.\-]?\s*(\d{2})(\d{2})(20\d{2}|\d{2})\b/i);
          if (compact) {
            d = Number(compact[1]);
            mo = Number(compact[2]);
            let yy = Number(compact[3]);
            if (yy < 100) yy += 2000;
            y = yy;
          }
        }
      }
    }
  }

  if (y === null || mo === null || d === null) return null;
  if (y < 2015 || y > now.getFullYear() + 1) return null;
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;

  const date = new Date(y, mo - 1, d);
  if (date.getFullYear() !== y || date.getMonth() !== mo - 1 || date.getDate() !== d) return null;

  const time = parseTime(text);
  const sameDay = date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate();
  if (time) date.setHours(time.h, time.m, 0, 0);
  else date.setHours(sameDay ? now.getHours() : 12, sameDay ? now.getMinutes() : 0, 0, 0);
  return date.getTime();
}

// The digit lookahead stops words like "OIL" or "Bill" from being read as
// numbers when OCR swaps letters for digits.
const NUM_TOKEN = '((?=[0-9OoQIlSsB]*[0-9])[0-9OoQIlSsB]{1,3}(?:[.,][0-9OoQIlSsB]{1,3})*)';
const PRICE_TOKEN = '((?=[0-9OoQIlSsB]*[0-9])[0-9OoQIlSsB]{2,4}(?:[.,][0-9OoQIlSsB]{1,3})?)';
const AMOUNT_TOKEN =
  '((?=[0-9OoQIlSsB.,]*[0-9])(?:[0-9OoQIlSsB]{1,3}(?:[.,][0-9OoQIlSsB]{1,3})+|[0-9OoQIlSsB]{1,7}(?:[.,][0-9OoQIlSsB]{1,3})?))';

export function parseLitres(text: string): number | null {
  const patterns = [
    new RegExp(
      `(?:litres?|liters?|ltrs?|lts?|qty|quantity|volume|vol|sale\\s*qty|fuel\\s*qty|delivered|dispensed|filled)\\b\\s*(?:\\(?\\s*(?:l|lt|ltr|litre|liter)s?\\s*\\)?)?\\s*[:.\\-]?\\s*${NUM_TOKEN}`,
      'gi'
    ),
    new RegExp(`${NUM_TOKEN}\\s*(?:ltrs?|litres?|liters?|lts?|l)\\b`, 'gi'),
    new RegExp(`${NUM_TOKEN}\\s*(?:lt|ltr|litre|liter)\\b`, 'gi')
  ];
  for (const re of patterns) {
    for (const match of text.matchAll(re)) {
      const n = parseNumber(match[1]);
      if (n !== null && n >= 1 && n <= 250) return n;
    }
  }
  return null;
}

export function parseAmount(text: string): number | null {
  const re = new RegExp(
    `(grand\\s*total|total\\s*amount|bill\\s*amount|bill\\s*amt|net\\s*amount|amount\\s*payable|fuel\\s*amount|invoice\\s*total|total\\s*paid|amount\\s*paid|paid|payable|purchase|total|amount|amt|value)\\s*[:.\\-]?\\s*${AMOUNT_TOKEN}`,
    'gi'
  );
  let best: { n: number; score: number } | null = null;
  for (const match of text.matchAll(re)) {
    const n = parseNumber(match[2]);
    if (n === null || n < 20 || n > 500000) continue;
    const score = /grand/i.test(match[1])
      ? 5
      : /total\s*amount|net|payable|bill\s*amt|bill\s*amount|fuel\s*amount|invoice\s*total|paid/i.test(match[1])
        ? 4
        : /total|amount|amt|value|purchase/i.test(match[1])
          ? 3
          : 1;
    if (!best || score > best.score || (score === best.score && n > best.n)) best = { n, score };
  }
  if (best) return best.n;

  const money: number[] = [];
  for (const match of text.matchAll(/(\d{1,3}(?:,\d{2,3})*\.\d{2}|\d+\.\d{2})(?!\d)/g)) {
    const before = text[(match.index ?? 0) - 1];
    if (before && /[\d.,]/.test(before)) continue;
    const n = parseNumber(match[0]);
    if (n !== null && n >= 50 && n <= 500000) money.push(n);
  }
  return money.length ? Math.max(...money) : null;
}

export function parsePricePerLitre(text: string): number | null {
  const patterns = [
    new RegExp(
      `(?:unit\\s*price|sale\\s*rate|fuel\\s*rate|rate|price)\\s*(?:\\(?\\s*(?:rs\\.?|inr|₹)?\\s*(?:\\/|per|@)\\s*(?:l|lt|ltr|litre|liter)\\s*\\)?)?\\s*[:.\\-]?\\s*${PRICE_TOKEN}`,
      'gi'
    ),
    new RegExp(
      `(?:per\\s*(?:l|lt|litre|liter)|rs\\.?\\s*\\/\\s*l|r\\s*\\/\\s*l|\\/\\s*l)\\s*[:.\\-]?\\s*${PRICE_TOKEN}`,
      'gi'
    ),
    new RegExp(`${PRICE_TOKEN}\\s*(?:\\/\\s*(?:l|lt|litre|liter)\\b|per\\s*(?:l|lt|litre|liter)\\b)`, 'gi')
  ];
  for (const re of patterns) {
    for (const match of text.matchAll(re)) {
      const n = parseNumber(match[1]);
      if (n !== null && n >= 10 && n <= 500) return n;
    }
  }
  return null;
}

const BRANDS: Array<[RegExp, string]> = [
  [/\bindian\s*oil\b|\bindianoil\b|\biocl\b/i, 'Indian Oil'],
  [/\bbharat\s*petroleum\b|\bbpcl\b/i, 'Bharat Petroleum'],
  [/\bhindustan\s*petroleum\b|\bhpcl\b|\bhp\s*(?:petroleum|petro|petrol|gas|club|pump)\b/i, 'HP'],
  [/\bshell\b/i, 'Shell'],
  [/\bnayara\b/i, 'Nayara Energy'],
  [/\bjio[\s-]*bp\b|\breliance\b/i, 'Jio-bp'],
  [/\btotal\s*energies\b/i, 'TotalEnergies'],
  [/\bessar\b/i, 'Essar']
];

export function parseStation(text: string): string | null {
  for (const [re, name] of BRANDS) {
    if (re.test(text)) return name;
  }
  const junk =
    /(tax\s*invoice|cash\s*memo|fuel\s*receipt|invoice|receipt|gstin|gst\s*no|cin|fssai|bill\s*no|date|time|vehicle|reg\s*no|mobile|phone|thank|welcome|customer|address|road|street|nagar|survey|pin\s*code|product|description|qty|quantity|litre|liter|rate|price|amount|total|sub\s*total|sl\.?\s*no|hsn|sac)/i;
  for (const rawLine of text.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 12)) {
    // OCR often glues the GSTIN onto the station name. Drop it before scoring.
    const line = rawLine
      .replace(/\b(?:gstin|gst\s*no|cin|fssai)\b.*$/i, '')
      .replace(/\s{2,}.*$/, '')
      .trim();
    if (!line) continue;
    const letters = (line.match(/[A-Za-z]/g) || []).length;
    if (letters >= 4 && line.length <= 48 && !junk.test(line) && !/\d{3,}/.test(line)) {
      return line.replace(/\s+/g, ' ').slice(0, 60);
    }
  }
  return null;
}

export function parseFuelType(text: string): 'petrol' | 'diesel' | 'cng' | null {
  if (/\bdiesel\b|hi[\s-]*speed\s*diesel|turbo\s*jet/i.test(text)) return 'diesel';
  if (/\bcng\b|compressed\s*natural\s*gas/i.test(text)) return 'cng';
  if (/\bpetrol\b|\bxp\s*9[05]\b|xtra\s*premium|power\s*petrol|premium\s*petrol|\bpower\b|\bspeed\b/i.test(text)) {
    return 'petrol';
  }
  return null;
}

export function parseVehicleReg(text: string): string | null {
  const bh = text.match(/\b(\d{2})\s*BH\s*(\d{4})\s*([A-Z]{1,2})\b/i);
  if (bh) return `${bh[1]} BH ${bh[2]} ${bh[3].toUpperCase()}`;
  const match = text.match(/\b([A-Z]{2})[\s.\-]?(\d{1,2})[\s.\-]?([A-Z]{1,3})[\s.\-]?(\d{4})\b/i);
  if (!match) return null;
  return `${match[1].toUpperCase()} ${match[2]} ${match[3].toUpperCase()} ${match[4]}`;
}

export function parseBillOdometer(text: string): number | null {
  const match = text.match(
    /(?:odometer|odo|km\s*reading|kms?\s*reading|total\s*km|reading|opening\s*km)\s*[:.\-]?\s*([0-9OoQIlSsB][0-9OoQIlSsB,.\s]{2,12})/i
  );
  if (!match) return null;
  // OCR often reads the thousands comma as a dot ("12.453"). The odometer
  // candidate parser treats a 3-digit dot group as grouping, not a decimal.
  const n = parseOdometerText(match[1]);
  if (n === null || n < 10 || n > 2000000) return null;
  return n;
}

export interface BillFields {
  litres: number | null;
  amount: number | null;
  pricePerL: number | null;
  date: number | null;
  station: string | null;
  fuelType: 'petrol' | 'diesel' | 'cng' | null;
  odo: number | null;
  vehicleReg: string | null;
}

function plausibleRate(value: number): boolean {
  return value >= 40 && value <= 300;
}

export function parseBillText(raw: string): BillFields {
  const text = normalize(raw);
  const flat = text.replace(/\s+/g, ' ');
  let litres = parseLitres(text) ?? parseLitres(flat);
  let amount = parseAmount(text) ?? parseAmount(flat);
  let pricePerL = parsePricePerLitre(text) ?? parsePricePerLitre(flat);

  // A bill row like "PETROL 40.00 100.00 4,000.00" has no labels. Use the
  // line that names a fuel, then check which number makes rate = amount ÷ litres.
  if (litres === null && amount !== null) {
    const lines = text.split('\n');
    const fuelLines = lines.filter((line) => /(petrol|diesel|cng|xp\s*9|speed|power|turbo)/i.test(line));
    for (const line of fuelLines) {
      const candidates: number[] = [];
      for (const match of line.matchAll(/(\d{1,4}(?:[.,]\d{1,3})?)(?!\d)/g)) {
        const start = match.index ?? 0;
        const before = line[start - 1];
        const after = line[start + match[0].length];
        if (before && /[\d.,A-Za-z]/.test(before)) continue;
        if (after && /[A-Za-z]/.test(after)) continue;
        const n = parseNumber(match[1]);
        if (n !== null && n >= 1 && n <= 250) candidates.push(n);
      }
      const scored = candidates
        .map((n) => ({ n, rate: amount! / n }))
        .filter((entry) => plausibleRate(entry.rate))
        .map((entry) => ({
          ...entry,
          distance: pricePerL !== null ? Math.abs(entry.rate - pricePerL) : Math.abs(entry.rate - 100)
        }))
        .sort((a, b) => a.distance - b.distance);
      if (scored.length && scored[0].n !== pricePerL) {
        litres = round2(scored[0].n);
        break;
      }
    }
    if (litres === null) {
      const candidates: number[] = [];
      for (const match of flat.matchAll(/(\d{1,3}[.,]\d{1,3})(?![\d])/g)) {
        const start = match.index ?? 0;
        const before = flat[start - 1];
        const after = flat[start + match[0].length];
        if (before && /[\d.]/.test(before)) continue;
        if (after && /[A-Za-z]/.test(after)) continue;
        const n = parseNumber(match[1]);
        if (n !== null && n >= 1 && n <= 250) candidates.push(n);
      }
      const scored = candidates
        .map((n) => ({ n, rate: amount! / n }))
        .filter((entry) => plausibleRate(entry.rate))
        .map((entry) => ({
          ...entry,
          distance: pricePerL !== null ? Math.abs(entry.rate - pricePerL) : Math.abs(entry.rate - 100)
        }))
        .sort((a, b) => a.distance - b.distance);
      if (scored.length) litres = round2(scored[0].n);
    }
  }

  // Cross-check the trio. Keep the printed total (usually the most reliable
  // number) and correct whichever of rate/litres disagrees with it.
  if (pricePerL !== null && litres !== null) {
    const expected = pricePerL * litres;
    if (amount === null) amount = round2(expected);
    else {
      const computed = amount / litres;
      if (Math.abs(computed - pricePerL) > Math.max(1, pricePerL * 0.05)) {
        if (plausibleRate(computed)) pricePerL = round2(computed);
        else if (pricePerL > 0) {
          const correctedLitres = amount / pricePerL;
          if (correctedLitres >= 1 && correctedLitres <= 250) litres = round2(correctedLitres);
        }
      }
    }
  }
  if (pricePerL === null && amount !== null && litres !== null && litres > 0) pricePerL = round2(amount / litres);
  if (litres === null && pricePerL !== null && amount !== null && pricePerL > 0) {
    const value = amount / pricePerL;
    if (value >= 1 && value <= 250) litres = round2(value);
  }
  if (amount === null && pricePerL !== null && litres !== null) amount = round2(pricePerL * litres);

  return {
    litres,
    amount,
    pricePerL,
    date: parseBillDate(text),
    station: parseStation(text),
    fuelType: parseFuelType(text),
    odo: parseBillOdometer(flat),
    vehicleReg: parseVehicleReg(flat)
  };
}

export interface OdoCandidate {
  value: number;
  digits: number;
  decimal: boolean;
  raw: string;
}

/**
 * Pulls every plausible odometer number out of a text block. It merges digits
 * split by spaces ("1 2,453") but keeps a trip-meter decimal ("123.4") separate.
 */
export function parseOdometerCandidates(raw: string): OdoCandidate[] {
  const out: OdoCandidate[] = [];
  const push = (token: string, source: string) => {
    let t = fixDigits(token).trim();
    if (!t) return;
    let decimal = false;
    const trip = t.match(/^(\d{3,})\.(\d{1,2})$/);
    if (trip) {
      decimal = true;
      t = trip[1];
    } else {
      t = t.replace(/[^\d]/g, '');
    }
    if (t.length < 1 || t.length > 8) return;
    const value = Number(t);
    if (!Number.isFinite(value) || value <= 0) return;
    out.push({ value, digits: t.length, decimal, raw: source });
  };

  // Replace O/I/S/B only inside tokens that are mostly numeric. Doing it to the
  // whole line turns "INDIAN OIL" into "1101".
  const text = raw
    .split(/\n/)
    .map((line) =>
      line.replace(/[A-Za-z0-9][A-Za-z0-9,.]*/g, (token) => {
        const digits = (token.match(/\d/g) || []).length;
        const swaps = (token.match(/[OoQIlSsB]/g) || []).length;
        const body = token.replace(/[.,]/g, '');
        if (digits >= 1 && swaps > 0 && digits + swaps >= body.length) return fixDigits(token);
        return token;
      })
    )
    .join('\n');

  const time = /\b\d{1,2}:\d{2}(?::\d{2})?\s*(?:am|pm|hrs?)?\b/i;
  const date = /\b\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4}\b/;
  for (const line of text.split(/\n+/)) {
    const tripDecimal = /\d\.\d{1,2}(?!\d)/.test(line);
    if (!time.test(line) && !tripDecimal && !date.test(line)) {
      const compact = line.replace(/[^\d]/g, '');
      if (compact.length >= 3 && compact.length <= 8) push(compact, line.trim());
    }

    const runs = Array.from(line.matchAll(/\d[\d,.]*\d|\d/g), (m) => ({
      token: m[0],
      index: m.index ?? 0
    }));
    for (let i = 0; i < runs.length; i++) {
      let token = runs[i].token;
      let source = runs[i].token;
      while (i + 1 < runs.length && /^\d{1,2}$/.test(token) && !/[.,]/.test(token)) {
        const between = line.slice(runs[i].index + runs[i].token.length, runs[i + 1].index);
        if (!/^\s+$/.test(between)) break;
        const next = runs[i + 1].token;
        const nextDigits = next.replace(/[^\d]/g, '');
        if (nextDigits.length >= 3 && nextDigits.length <= 6) {
          token += next;
          source += ` ${next}`;
          i++;
        } else break;
      }
      push(token, `${source} ${line.trim()}`);
    }

    // "1 2 4 5 3" or "12 453": only merge when every gap is whitespace, so
    // dates like 27/11/2026 are not glued into one number.
    if (!tripDecimal) {
      const groups: { token: string; index: number }[] = [];
      for (const run of runs) {
        if (!/^\d{1,2}$/.test(run.token)) break;
        if (groups.length) {
          const previous = groups[groups.length - 1];
          const between = line.slice(previous.index + previous.token.length, run.index);
          if (!/^\s+$/.test(between)) break;
        }
        groups.push(run);
      }
      if (groups.length >= 2 && groups.length <= 7) {
        const merged = groups.map((group) => group.token).join('');
        if (merged.length >= 4 && merged.length <= 7) push(merged, line.trim());
      }
    }
  }

  const seen = new Set<string>();
  return out.filter((candidate) => {
    const key = `${candidate.value}:${candidate.digits}:${candidate.decimal}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function odoCandidateScore(candidate: OdoCandidate, confidence: number, passes: number, known?: number): number {
  let score = confidence;
  if (candidate.digits >= 5 && candidate.digits <= 6) score += 18;
  else if (candidate.digits === 4) score += 6;
  else if (candidate.digits === 7) score += 8;
  else score -= 22;
  if (candidate.decimal) score -= 14;
  if (candidate.digits === 4 && candidate.value >= 2020 && candidate.value <= 2035) score -= 40;
  // Dashboard layouts print several numbers. A number next to ODO is the
  // odometer; one next to TRIP is a trip meter; "km/h" marks the speed.
  if (/\bodo(?:meter)?\b/i.test(candidate.raw)) score += 14;
  else if (/\bkm\b/i.test(candidate.raw)) score += 5;
  if (/\btrip\b/i.test(candidate.raw)) score -= 18;
  if (/km\s*\/\s*h/i.test(candidate.raw)) score -= 12;
  if (known && known > 0) {
    if (candidate.value >= known * 0.98 && candidate.value <= known * 1.6) score += 42;
    else if (candidate.value < known * 0.98) score -= 35;
    else score -= 8;
  }
  if (passes > 1) score += Math.min(15, (passes - 1) * 5);
  return score;
}

export function parseOdometerText(raw: string): number | null {
  const candidates = parseOdometerCandidates(raw);
  if (!candidates.length) return null;
  candidates.sort((a, b) => odoCandidateScore(b, 0, 1) - odoCandidateScore(a, 0, 1));
  return candidates[0].value;
}

// Exposed so the local OCR test harness can inspect each preprocessing variant.
export const __debugPrepare = prepare;

function combinePassText(passes: { label: string; text: string }[]): string {
  return passes
    .map((pass, index) => `--- ${pass.label} (pass ${index + 1}) ---\n${pass.text.trim()}`)
    .join('\n\n');
}

export async function readOdometer(
  blob: Blob,
  onStatus?: (s: string) => void,
  options?: { known?: number }
): Promise<{ value: number | null; text: string; confidence: number }> {
  onStatus?.('Enhancing photo…');
  const prep = await serialPrepare(() => prepare(blob, 'digits'));
  const passes: { blob: Blob; psm: string; label: string }[] = [
    { blob: prep.center, psm: '6', label: 'centre' },
    { blob: prep.center, psm: '11', label: 'centre sparse' },
    { blob: prep.grayInverted, psm: '6', label: 'dark display' },
    { blob: prep.localLight, psm: '6', label: 'display digits' },
    { blob: prep.localSoft, psm: '6', label: 'display soft' },
    { blob: prep.centerSharp, psm: '6', label: 'centre sharp' },
    { blob: prep.lowerLeft, psm: '6', label: 'lower left' },
    { blob: prep.lowerRight, psm: '6', label: 'lower right' },
    { blob: prep.bottomBand, psm: '6', label: 'lower dash' },
    { blob: prep.band, psm: '6', label: 'middle band' },
    { blob: prep.binaryInverted, psm: '6', label: 'high contrast display' },
    { blob: prep.gray, psm: '6', label: 'whole frame' },
    { blob: prep.grayInverted, psm: '11', label: 'whole frame sparse' },
    { blob: prep.adaptive, psm: '6', label: 'shadow-safe' },
    { blob: prep.rotated, psm: '6', label: 'sideways photo' },
    { blob: prep.rotatedCcw, psm: '6', label: 'sideways photo (other way)' }
  ];

  interface Vote {
    candidate: OdoCandidate;
    confidence: number;
    passes: number;
    text: string;
  }
  const votes = new Map<number, Vote>();
  const texts: { label: string; text: string }[] = [];
  let bestConfidence = 0;

  const best = (): Vote | null => {
    let winner: Vote | null = null;
    let winnerScore = -Infinity;
    for (const vote of votes.values()) {
      const score = odoCandidateScore(vote.candidate, vote.confidence, vote.passes, options?.known);
      if (score > winnerScore || (score === winnerScore && vote.confidence > (winner?.confidence ?? -1))) {
        winner = vote;
        winnerScore = score;
      }
    }
    return winner;
  };

  for (const pass of passes) {
    onStatus?.(`Reading odometer (${pass.label})…`);
    const { text, confidence } = await recognizePass('digits', pass.blob, pass.psm, onStatus);
    texts.push({ label: pass.label, text });
    bestConfidence = Math.max(bestConfidence, confidence);
    for (const candidate of parseOdometerCandidates(text)) {
      const existing = votes.get(candidate.value);
      if (existing) {
        existing.passes++;
        if (confidence > existing.confidence) {
          existing.confidence = confidence;
          existing.text = text;
          existing.candidate = candidate;
        }
      } else {
        votes.set(candidate.value, { candidate, confidence, passes: 1, text });
      }
    }
    const current = best();
    if (current) {
      // Never stop on a reading that is clearly below the last known odometer:
      // that is the classic "scanner missed the first digit" failure.
      const nearKnown = !options?.known || current.candidate.value >= options.known * 0.98;
      const strong = current.confidence >= 84 && current.candidate.digits >= 5 && nearKnown;
      const agreed = current.passes >= 2 && nearKnown;
      if (strong || agreed) break;
    }
  }

  const winner = best();
  let value = winner?.candidate.value ?? null;
  // A reading far below the last known odometer means a digit was missed, and
  // one far above it is usually a duplicated digit. In both cases it is safer
  // to leave the field empty than to fill in a wrong number.
  if (value !== null && options?.known && options.known > 0) {
    if (value < options.known * 0.9 || value > options.known * 3) value = null;
  }
  return {
    value,
    text: combinePassText(texts),
    confidence: winner?.confidence ?? bestConfidence
  };
}

function billScore(fields: BillFields): number {
  let score = 0;
  if (fields.amount !== null) score += 4;
  if (fields.litres !== null) score += 3;
  if (fields.pricePerL !== null) score += 2;
  if (fields.date !== null) score += 2;
  if (fields.station !== null) score += 1;
  if (fields.fuelType !== null) score += 1;
  if (fields.odo !== null) score += 1;
  if (fields.vehicleReg !== null) score += 1;
  if (fields.amount !== null && fields.litres !== null && fields.pricePerL !== null && fields.litres > 0) {
    const computed = fields.amount / fields.litres;
    if (Math.abs(computed - fields.pricePerL) <= Math.max(0.5, computed * 0.03)) score += 4;
  }
  return score;
}

function keyFields(fields: BillFields): number {
  return [fields.amount, fields.litres, fields.pricePerL, fields.date].filter((value) => value !== null).length;
}

export async function readBill(
  blob: Blob,
  onStatus?: (s: string) => void
): Promise<{ fields: BillFields; text: string; confidence: number }> {
  onStatus?.('Enhancing photo…');
  const prep = await serialPrepare(() => prepare(blob, 'bill'));
  const passes: { blob: Blob; psm: string; label: string }[] = [
    { blob: prep.gray, psm: '6', label: 'clear text' },
    { blob: prep.adaptive, psm: '6', label: 'shadow-safe' },
    { blob: prep.sharp, psm: '6', label: 'sharp text' },
    { blob: prep.gray, psm: '4', label: 'column layout' },
    { blob: prep.gray, psm: '11', label: 'sparse text' },
    { blob: prep.rotated, psm: '6', label: 'sideways photo' },
    { blob: prep.rotatedCcw, psm: '6', label: 'sideways photo (other way)' }
  ];

  const results: { fields: BillFields; text: string; confidence: number; score: number; label: string }[] = [];
  const texts: { label: string; text: string }[] = [];
  for (const pass of passes) {
    onStatus?.(`Reading bill (${pass.label})…`);
    const { text, confidence } = await recognizePass('bill', pass.blob, pass.psm, onStatus);
    const fields = parseBillText(text);
    const score = billScore(fields);
    results.push({ fields, text, confidence, score, label: pass.label });
    texts.push({ label: pass.label, text });
    if (keyFields(fields) === 4 && confidence >= 55) break;
    if (score >= 14) break;
  }

  results.sort((a, b) => b.score - a.score || b.confidence - a.confidence);
  const best = results[0];
  const merged: BillFields = { ...best.fields };
  for (const result of results.slice(1)) {
    if (merged.litres === null) merged.litres = result.fields.litres;
    if (merged.amount === null) merged.amount = result.fields.amount;
    if (merged.pricePerL === null) merged.pricePerL = result.fields.pricePerL;
    if (merged.date === null) merged.date = result.fields.date;
    if (merged.station === null) merged.station = result.fields.station;
    if (merged.fuelType === null) merged.fuelType = result.fields.fuelType;
    if (merged.odo === null) merged.odo = result.fields.odo;
    if (merged.vehicleReg === null) merged.vehicleReg = result.fields.vehicleReg;
  }

  return { fields: merged, text: combinePassText(texts), confidence: best.confidence };
}
