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

// Tesseract keeps character whitelist and page-segmentation settings on the
// worker. Switching modes on a single worker corrupts the next digits-only
// read, so bill and odometer scans each get their own worker.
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
    return T.createWorker('eng', 1, {
      logger: (m: any) => {
        if (!m || !m.status) return;
        const pct = typeof m.progress === 'number' ? ` ${Math.round(m.progress * 100)}%` : '';
        activeStatus?.(`${friendlyStatus(m.status)}${pct}`);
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
  return Math.max(70, Math.min(220, best));
}

interface Prepared {
  gray: Blob;
  binary: Blob;
  inverted: Blob;
  center: Blob;
}

/**
 * Builds a few OCR-friendly versions of the photo up front. Contrast and
 * binarisation rescue faded thermal bills; the inverted version handles white
 * digits on a dark LCD; the centre crop makes small gauges legible.
 */
async function prepare(blob: Blob): Promise<Prepared> {
  const source = await loadImage(blob);
  const width = 'width' in source ? source.width : 0;
  const height = 'height' in source ? source.height : 0;
  if (!width || !height) throw new Error('Could not read the photo.');

  const maxSide = 2000;
  const scale = Math.min(1, maxSide / Math.max(width, height));
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Could not prepare the photo.');
  ctx.drawImage(source, 0, 0, w, h);
  if ('close' in source) source.close();

  const image = ctx.getImageData(0, 0, w, h);
  const data = image.data;
  const lum = new Uint8Array(w * h);
  const hist = new Uint32Array(256);
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    const value = Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
    lum[p] = value;
    hist[value]++;
    const boosted = Math.max(0, Math.min(255, (value - 128) * 1.18 + 128));
    data[i] = boosted;
    data[i + 1] = boosted;
    data[i + 2] = boosted;
  }
  const grayCanvas = document.createElement('canvas');
  grayCanvas.width = w;
  grayCanvas.height = h;
  const grayCtx = grayCanvas.getContext('2d');
  if (!grayCtx) throw new Error('Could not prepare the photo.');
  grayCtx.putImageData(image, 0, 0);

  const threshold = otsuThreshold(hist, w * h);
  const binary = grayCtx.createImageData(w, h);
  const inverted = grayCtx.createImageData(w, h);
  for (let p = 0, i = 0; p < lum.length; p++, i += 4) {
    const ink = lum[p] <= threshold ? 0 : 255;
    binary.data[i] = ink;
    binary.data[i + 1] = ink;
    binary.data[i + 2] = ink;
    binary.data[i + 3] = 255;
    inverted.data[i] = 255 - ink;
    inverted.data[i + 1] = 255 - ink;
    inverted.data[i + 2] = 255 - ink;
    inverted.data[i + 3] = 255;
  }
  const binaryCanvas = document.createElement('canvas');
  binaryCanvas.width = w;
  binaryCanvas.height = h;
  binaryCanvas.getContext('2d')?.putImageData(binary, 0, 0);
  const invertedCanvas = document.createElement('canvas');
  invertedCanvas.width = w;
  invertedCanvas.height = h;
  invertedCanvas.getContext('2d')?.putImageData(inverted, 0, 0);

  // Centre crop: dashboard gauges are usually near the middle of the frame.
  const cw = Math.round(w * 0.62);
  const ch = Math.round(h * 0.62);
  const cx = Math.round((w - cw) / 2);
  const cy = Math.round((h - ch) / 2);
  const centerScale = Math.min(2, 1400 / Math.max(cw, ch));
  const centerCanvas = document.createElement('canvas');
  centerCanvas.width = Math.max(1, Math.round(cw * centerScale));
  centerCanvas.height = Math.max(1, Math.round(ch * centerScale));
  const centerCtx = centerCanvas.getContext('2d');
  if (centerCtx) {
    centerCtx.imageSmoothingQuality = 'high';
    centerCtx.drawImage(grayCanvas, cx, cy, cw, ch, 0, 0, centerCanvas.width, centerCanvas.height);
  }

  const [gray, bin, inv, center] = await Promise.all([
    toBlob(grayCanvas, 'image/jpeg', 0.94),
    toBlob(binaryCanvas, 'image/png'),
    toBlob(invertedCanvas, 'image/png'),
    toBlob(centerCanvas, 'image/jpeg', 0.94)
  ]);
  return { gray, binary: bin, inverted: inv, center };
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

async function recognizePass(
  mode: OcrMode,
  blob: Blob,
  psm: number | string,
  onStatus?: (s: string) => void
): Promise<{ text: string; confidence: number }> {
  return enqueue(async () => {
    const worker = await getWorker(mode);
    activeStatus = onStatus ?? null;
    try {
      await worker.setParameters({
        tessedit_char_whitelist: '',
        preserve_interword_spaces: '1',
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
    .replace(/\b(?:rs\.?|inr)\b/gi, ' ')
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
  const re = /\b(\d{1,2}):(\d{2})(?::\d{2})?\s*(am|pm)?\b/gi;
  for (const match of text.matchAll(re)) {
    let h = Number(match[1]);
    const m = Number(match[2]);
    const suffix = match[3]?.toLowerCase();
    if (m > 59) continue;
    if (suffix) {
      if (h < 1 || h > 12) continue;
      if (suffix === 'pm' && h !== 12) h += 12;
      if (suffix === 'am' && h === 12) h = 0;
    }
    if (h > 23) continue;
    return { h, m };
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
    if (numeric) {
      const a = Number(fixDigits(numeric[1]));
      const b = Number(fixDigits(numeric[2]));
      let yy = Number(fixDigits(numeric[3]));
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

const NUM_TOKEN = '([0-9OoQIlSsB]{1,3}(?:[.,][0-9OoQIlSsB]{1,3})?)';

export function parseLitres(text: string): number | null {
  const patterns = [
    new RegExp(
      `(?:litres?|liters?|ltrs?|lts?|qty|quantity|volume|filled|fuel\\s*(?:qty|quantity|volume|filled))\\b\\s*(?:\\(?\\s*(?:l|lt|ltr|litre|liter)s?\\s*\\)?)?\\s*[:.\\-]?\\s*${NUM_TOKEN}`,
      'gi'
    ),
    new RegExp(`${NUM_TOKEN}\\s*(?:ltrs?|litres?|liters?|lts?)\\b`, 'gi'),
    new RegExp(`([0-9]{1,3}(?:[.,][0-9]{1,2})?)\\s*l\\b`, 'gi')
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
  const re =
    /(grand\s*total|total\s*amount|bill\s*amount|net\s*amount|amount\s*payable|fuel\s*amount|payable|purchase|total|amount|amt|value)\s*[:.\-]?\s*([0-9OoQIlSsB]{1,3}(?:[.,][0-9OoQIlSsB]{1,3})*)/gi;
  let best: { n: number; score: number } | null = null;
  for (const match of text.matchAll(re)) {
    const n = parseNumber(match[2]);
    if (n === null || n < 20 || n > 500000) continue;
    const score = /grand/i.test(match[1])
      ? 4
      : /total\s*amount|net|payable|bill\s*amount|fuel\s*amount/i.test(match[1])
        ? 3
        : /total|amount|amt|value|purchase/i.test(match[1])
          ? 2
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
    /(?:unit\s*price|sale\s*rate|fuel\s*rate|rate|price)(?:\s*(?:\/|per)\s*(?:l|lt|ltr|litre|liter))?\s*[:.\-]?\s*([0-9OoQIlSsB]{2,4}(?:[.,][0-9OoQIlSsB]{1,3})?)/gi,
    /(?:per\s*(?:l|lt|litre|liter)|r\s*\/\s*l|rs\s*\/\s*l|@|at)\s*[:.\-]?\s*([0-9OoQIlSsB]{2,4}(?:[.,][0-9OoQIlSsB]{1,3})?)/gi,
    /([0-9OoQIlSsB]{2,4}(?:[.,][0-9OoQIlSsB]{1,3})?)\s*(?:\/\s*(?:l|lt|litre|liter)\b|per\s*(?:l|lt|litre|liter)\b)/gi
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
  [/\bindian\s*oil\b|\biocl\b/i, 'Indian Oil'],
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
    /(tax\s*invoice|cash\s*memo|fuel\s*receipt|invoice|receipt|gstin|gst\s*no|bill\s*no|date|time|vehicle|reg\s*no|mobile|phone|thank|welcome|customer|^(?:petrol|diesel|cng|fuel|qty|quantity|litre|liter|rate|price|amount|total|sub\s*total)\b)/i;
  for (const line of text.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, 8)) {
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
    /(?:odometer|odo|km\s*reading|kms?\s*reading|total\s*km|reading)\s*[:.\-]?\s*([0-9OoQIlSsB][0-9OoQIlSsB,\s]{2,10})/i
  );
  if (!match) return null;
  const n = parseNumber(match[1].replace(/\s+/g, ''));
  if (n === null || n < 10 || n > 2000000) return null;
  return Math.round(n);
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
    const fuelLines = lines.filter((line) => /(petrol|diesel|cng|fuel|xp\s*9|speed|power|turbo)/i.test(line));
    for (const line of fuelLines) {
      const candidates: number[] = [];
      for (const match of line.matchAll(/(\d{1,3}[.,]\d{1,3})(?![\d])/g)) {
        const n = parseNumber(match[1]);
        if (n !== null && n >= 1 && n <= 250) candidates.push(n);
      }
      const plausible = candidates
        .map((n) => ({ n, rate: amount! / n }))
        .filter((entry) => plausibleRate(entry.rate))
        .sort((a, b) => Math.abs(a.rate - 100) - Math.abs(b.rate - 100));
      if (plausible.length && plausible[0].n !== pricePerL) {
        litres = round2(plausible[0].n);
        break;
      }
    }
    if (litres === null) {
      const candidates: number[] = [];
      for (const match of flat.matchAll(/(\d{1,3}[.,]\d{1,3})(?![\d])/g)) {
        const before = flat[(match.index ?? 0) - 1];
        if (before && /[\d.]/.test(before)) continue;
        const n = parseNumber(match[1]);
        if (n !== null && n >= 1 && n <= 250) candidates.push(n);
      }
      const plausible = candidates
        .map((n) => ({ n, rate: amount! / n }))
        .filter((entry) => plausibleRate(entry.rate))
        .sort((a, b) => Math.abs(a.rate - 100) - Math.abs(b.rate - 100));
      if (plausible.length) litres = round2(plausible[0].n);
    }
  }

  // Cross-check the trio: a misread total is more common than a misread rate.
  if (pricePerL !== null && litres !== null) {
    const expected = pricePerL * litres;
    if (amount === null) amount = round2(expected);
    else if (amount < expected * 0.5 || amount > expected * 2) amount = round2(expected);
  }
  if (pricePerL === null && amount !== null && litres !== null && litres > 0) pricePerL = round2(amount / litres);
  if (litres === null && pricePerL !== null && amount !== null && pricePerL > 0) {
    const value = amount / pricePerL;
    if (value >= 1 && value <= 250) litres = round2(value);
  }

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

export function parseOdometerText(raw: string): number | null {
  const groups = fixDigits(raw)
    .match(/\d[\d\s,.]*/g)
    ?.map((s) => {
      let token = s.trim().replace(/\s+/g, '');
      // A dot with one or two trailing digits is a trip-meter decimal, not a grouping mark.
      const decimal = token.match(/^(\d{1,8})\.(\d{1,2})$/);
      if (decimal) token = decimal[1];
      return token.replace(/[^\d]/g, '');
    })
    .filter((s) => s.length >= 3 && s.length <= 8)
    .sort((a, b) => b.length - a.length || Number(b) - Number(a));
  if (!groups || !groups.length) return null;
  const value = Number(groups[0]);
  return Number.isFinite(value) && value > 0 ? value : null;
}

export async function readOdometer(
  blob: Blob,
  onStatus?: (s: string) => void
): Promise<{ value: number | null; text: string; confidence: number }> {
  onStatus?.('Enhancing photo…');
  const prep = await prepare(blob);
  const passes: { blob: Blob; psm: number; label: string }[] = [
    { blob: prep.gray, psm: 3, label: 'whole frame' },
    { blob: prep.gray, psm: 6, label: 'reading' },
    { blob: prep.binary, psm: 6, label: 'sharpened' },
    { blob: prep.center, psm: 6, label: 'centre' },
    { blob: prep.inverted, psm: 6, label: 'inverted' }
  ];

  const results: { value: number; text: string; confidence: number }[] = [];
  let lastText = '';
  let lastConfidence = 0;
  for (const pass of passes) {
    onStatus?.(`Reading odometer (${pass.label})…`);
    const { text, confidence } = await recognizePass('digits', pass.blob, pass.psm, onStatus);
    lastText = text;
    lastConfidence = confidence;
    const value = parseOdometerText(text);
    if (value !== null) {
      results.push({ value, text, confidence });
      if (confidence >= 82) break;
    }
  }

  if (!results.length) {
    return { value: null, text: lastText, confidence: lastConfidence };
  }
  results.sort((a, b) => b.confidence - a.confidence || String(b.value).length - String(a.value).length);
  const best = results[0];
  return { value: best.value, text: best.text, confidence: best.confidence };
}

function billScore(fields: BillFields): number {
  let score = 0;
  if (fields.amount !== null) score += 3;
  if (fields.litres !== null) score += 2;
  if (fields.pricePerL !== null) score += 2;
  if (fields.date !== null) score += 2;
  if (fields.station !== null) score += 1;
  if (fields.fuelType !== null) score += 1;
  if (fields.odo !== null) score += 1;
  if (fields.vehicleReg !== null) score += 1;
  return score;
}

function keyFields(fields: BillFields): number {
  return [fields.amount, fields.litres, fields.pricePerL, fields.date].filter((v) => v !== null).length;
}

export async function readBill(
  blob: Blob,
  onStatus?: (s: string) => void
): Promise<{ fields: BillFields; text: string; confidence: number }> {
  onStatus?.('Enhancing photo…');
  const prep = await prepare(blob);
  const passes: { blob: Blob; psm: number | string; label: string }[] = [
    { blob: prep.gray, psm: '4', label: 'layout' },
    { blob: prep.binary, psm: '6', label: 'sharpened' },
    { blob: prep.gray, psm: '3', label: 'full page' },
    { blob: prep.inverted, psm: '6', label: 'inverted' }
  ];

  const results: { fields: BillFields; text: string; confidence: number; score: number }[] = [];
  for (const pass of passes) {
    onStatus?.(`Reading bill (${pass.label})…`);
    const { text, confidence } = await recognizePass('bill', pass.blob, pass.psm, onStatus);
    const fields = parseBillText(text);
    results.push({ fields, text, confidence, score: billScore(fields) });
    if (keyFields(fields) === 4 && confidence >= 60) break;
    if (billScore(fields) >= 11) break;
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

  const text =
    results.length > 1
      ? results.map((result, i) => `--- pass ${i + 1} ---\n${result.text.trim()}`).join('\n\n')
      : best.text;
  return { fields: merged, text, confidence: best.confidence };
}
