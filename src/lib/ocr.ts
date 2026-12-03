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
      reject(new Error('OCR needs an internet connection the first time. Enter the value manually.'));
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

/**
 * Phones produce 8–12 MP photos. Shrinking to a readable width and boosting
 * contrast makes recognition both faster and more accurate on receipts.
 */
async function preprocess(blob: Blob): Promise<Blob> {
  const source: ImageBitmap | HTMLImageElement = await loadImage(blob);
  const width = 'width' in source ? source.width : 0;
  const height = 'height' in source ? source.height : 0;
  if (!width || !height) throw new Error('Could not read the photo.');

  const maxSide = 1800;
  const scale = Math.min(1, maxSide / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Could not prepare the photo.');
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  if ('close' in source) source.close();

  const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const data = image.data;
  for (let i = 0; i < data.length; i += 4) {
    const gray = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    const boosted = Math.max(0, Math.min(255, (gray - 128) * 1.22 + 128));
    data[i] = boosted;
    data[i + 1] = boosted;
    data[i + 2] = boosted;
  }
  ctx.putImageData(image, 0, 0);

  return new Promise((resolve) => {
    canvas.toBlob((result) => resolve(result ?? blob), 'image/jpeg', 0.92);
  });
}

async function loadImage(blob: Blob): Promise<ImageBitmap | HTMLImageElement> {
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(blob, { imageOrientation: 'from-image' } as ImageBitmapOptions);
    } catch {
      /* fall through to the <img> path */
    }
  }
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.decoding = 'async';
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('Could not read the photo.'));
      img.src = url;
    });
    return img;
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }
}

async function recognize(
  blob: Blob,
  options: { mode: OcrMode; onStatus?: (s: string) => void }
): Promise<{ text: string; confidence: number }> {
  return enqueue(async () => {
    const worker = await getWorker(options.mode);
    const digitsOnly = options.mode === 'digits';
    activeStatus = options.onStatus ?? null;
    try {
      options.onStatus?.('Preparing photo…');
      let input = blob;
      try {
        input = await preprocess(blob);
      } catch {
        /* use the original image if preprocessing is unavailable */
      }
      await worker.setParameters(
        digitsOnly
          ? {
              tessedit_char_whitelist: '',
              preserve_interword_spaces: '1',
              tessedit_pageseg_mode: 3
            }
          : {
              tessedit_char_whitelist: '',
              preserve_interword_spaces: '1',
              tessedit_pageseg_mode: '4'
            }
      );
      const result = await worker.recognize(input);
      const text = String(result?.data?.text ?? '');
      const confidence = Number(result?.data?.confidence ?? 0);
      return { text, confidence: Number.isFinite(confidence) ? confidence : 0 };
    } catch (error) {
      try {
        await worker.terminate();
      } catch {
        /* ignore */
      }
      workers.delete(options.mode);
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

export function parseLitres(text: string): number | null {
  const token = '([0-9OoQ]{1,3}(?:[.,][0-9OoQ]{1,3})?)';
  const patterns = [
    new RegExp(
      `(?:litres?|liters?|ltrs?|lts?|qty|quantity|volume|fuel\\s*qty)\\s*(?:\\(?\\s*(?:l|lt|ltr|litre|liter)s?\\s*\\)?)?\\s*[:.\\-]?\\s*${token}`,
      'gi'
    ),
    new RegExp(`${token}\\s*(?:ltrs?|litres?|liters?|lts?)\\b`, 'gi'),
    new RegExp(`([0-9]{1,3}(?:[.,][0-9]{1,2})?)\\s*l\\b`, 'gi')
  ];
  for (const re of patterns) {
    for (const match of text.matchAll(re)) {
      const n = parseNumber(match[1]);
      if (n !== null && n >= 1 && n <= 200) return n;
    }
  }
  return null;
}

export function parseAmount(text: string): number | null {
  const re =
    /(grand\s*total|total\s*amount|net\s*amount|bill\s*amount|amount\s*payable|payable|total|amount|amt)\s*[:.\-]?\s*([0-9OoQIlSsB]{1,3}(?:[.,][0-9OoQIlSsB]{1,3})*)/gi;
  let best: { n: number; score: number } | null = null;
  for (const match of text.matchAll(re)) {
    const n = parseNumber(match[2]);
    if (n === null || n < 20 || n > 500000) continue;
    const score = /grand/i.test(match[1]) ? 3 : /payable|net|amount|amt/i.test(match[1]) ? 2 : 1;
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
  const re =
    /(?:rate|price(?:\s*(?:\/|per)\s*(?:l|lt|litre|liter))?|per\s*(?:l|lt|litre|liter)|r\s*\/\s*l|rs\s*\/\s*l)\s*[:.\-]?\s*([0-9OoQIlSsB]{2,4}(?:[.,][0-9OoQIlSsB]{1,3})?)/gi;
  for (const match of text.matchAll(re)) {
    const n = parseNumber(match[1]);
    if (n !== null && n >= 10 && n <= 500) return n;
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
  if (/\bdiesel\b/i.test(text)) return 'diesel';
  if (/\bcng\b|compressed\s*natural\s*gas/i.test(text)) return 'cng';
  if (/\bpetrol\b|\bxp\s*9[05]\b|\bpower\s*petrol\b|\bpremium\s*petrol\b|\bspeed\b/i.test(text)) return 'petrol';
  return null;
}

export function parseVehicleReg(text: string): string | null {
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

export function parseBillText(raw: string): BillFields {
  const text = normalize(raw);
  const flat = text.replace(/\s+/g, ' ');
  let litres = parseLitres(text) ?? parseLitres(flat);
  let amount = parseAmount(text) ?? parseAmount(flat);
  let pricePerL = parsePricePerLitre(text) ?? parsePricePerLitre(flat);

  // Cross-check the trio: bills sometimes print the rate twice and the total once.
  if (pricePerL !== null && litres !== null) {
    const expected = pricePerL * litres;
    if (amount === null) amount = round2(expected);
    else if (Math.abs(amount - pricePerL) < 1 && expected > 50) amount = round2(expected);
    else if (amount < expected * 0.5 || amount > expected * 2) amount = round2(expected);
  }

  // Column-style bills ("PETROL 40.00 100.00 4000.00") do not label litres.
  if (litres === null && amount !== null) {
    const candidates: number[] = [];
    for (const match of flat.matchAll(/(\d{1,3}[.,]\d{1,3})(?![\d])/g)) {
      const before = flat[(match.index ?? 0) - 1];
      if (before && /[\d.]/.test(before)) continue;
      const n = parseNumber(match[1]);
      if (n !== null && n >= 1 && n <= 200) candidates.push(n);
    }
    const plausible = candidates
      .map((n) => ({ n, rate: amount / n }))
      .filter((entry) => entry.rate >= 40 && entry.rate <= 300)
      .sort((a, b) => Math.abs(a.rate - 100) - Math.abs(b.rate - 100));
    if (plausible.length) litres = round2(plausible[0].n);
  }

  if (pricePerL === null && amount !== null && litres !== null && litres > 0) pricePerL = round2(amount / litres);
  if (litres === null && pricePerL !== null && amount !== null && pricePerL > 0) {
    const value = amount / pricePerL;
    if (value >= 1 && value <= 200) litres = round2(value);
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
  onStatus?.('Starting scanner…');
  const { text, confidence } = await recognize(blob, { mode: 'digits', onStatus });
  return { value: parseOdometerText(text), text, confidence };
}

export async function readBill(
  blob: Blob,
  onStatus?: (s: string) => void
): Promise<{ fields: BillFields; text: string; confidence: number }> {
  onStatus?.('Starting scanner…');
  const { text, confidence } = await recognize(blob, { mode: 'bill', onStatus });
  return { fields: parseBillText(text), text, confidence };
}
