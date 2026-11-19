declare global {
  interface Window {
    Tesseract?: any;
    __pwaPrompt?: any;
  }
}

let loader: Promise<any> | null = null;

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

async function recognize(blob: Blob, options: { digitsOnly?: boolean; onStatus?: (s: string) => void }): Promise<string> {
  const T = await loadTesseract();
  const worker = await T.createWorker('eng', 1, {
    logger: (m: any) => {
      if (m && m.status) {
        const pct = typeof m.progress === 'number' ? ` ${Math.round(m.progress * 100)}%` : '';
        options.onStatus?.(`${m.status}${pct}`);
      }
    }
  });
  try {
    if (options.digitsOnly) {
      await worker.setParameters({ tessedit_char_whitelist: '0123456789' });
    }
    const result = await worker.recognize(blob);
    return String(result?.data?.text ?? '');
  } finally {
    await worker.terminate();
  }
}

export async function readOdometer(
  blob: Blob,
  onStatus?: (s: string) => void
): Promise<{ value: number | null; text: string }> {
  onStatus?.('Starting OCR…');
  const text = await recognize(blob, { digitsOnly: true, onStatus });
  const groups = text
    .match(/\d[\d\s,.]*/g)
    ?.map((s) => s.replace(/[^\d]/g, ''))
    .filter((s) => s.length >= 3 && s.length <= 8)
    .sort((a, b) => b.length - a.length);
  const value = groups && groups.length ? Number(groups[0]) : null;
  return { value: value !== null && isFinite(value) ? value : null, text };
}

export interface BillFields {
  litres: number | null;
  amount: number | null;
  pricePerL: number | null;
  date: number | null;
}

function toNumber(raw: string): number | null {
  const cleaned = raw.replace(/,/g, '');
  const n = Number(cleaned);
  return isFinite(n) ? n : null;
}

export async function readBill(
  blob: Blob,
  onStatus?: (s: string) => void
): Promise<{ fields: BillFields; text: string }> {
  onStatus?.('Starting OCR…');
  const text = await recognize(blob, { onStatus });
  const flat = text.replace(/\s+/g, ' ');

  let litres: number | null = null;
  const litresMatch = flat.match(/(\d{1,3}(?:[.,]\d{1,3})?)\s*(?:ltrs?|litres?|liters?|l)\b/i);
  if (litresMatch) litres = toNumber(litresMatch[1]);

  let amount: number | null = null;
  const amountMatch = flat.match(
    /(?:grand\s*total|total\s*amount|net\s*amount|amount|total|payable)\D{0,16}(\d[\d,]*(?:\.\d{1,2})?)/i
  );
  if (amountMatch) amount = toNumber(amountMatch[1]);
  if (amount === null) {
    const candidates = flat
      .match(/\d[\d,]*(?:\.\d{1,2})?/g)
      ?.map(toNumber)
      .filter((n): n is number => n !== null && n > 50 && n < 100000)
      .sort((a, b) => b - a);
    if (candidates && candidates.length) amount = candidates[0];
  }

  let pricePerL: number | null = null;
  const rateMatch = flat.match(/(?:rate|price)\D{0,16}(\d{1,4}(?:\.\d{1,2})?)/i);
  if (rateMatch) pricePerL = toNumber(rateMatch[1]);
  if (pricePerL === null && amount !== null && litres !== null && litres > 0) {
    pricePerL = amount / litres;
  }

  let date: number | null = null;
  const dateMatch = flat.match(/(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2,4})/);
  if (dateMatch) {
    let [, d, m, y] = dateMatch;
    let year = Number(y);
    if (year < 100) year += 2000;
    const parsed = new Date(year, Number(m) - 1, Number(d));
    if (!isNaN(parsed.getTime())) date = parsed.getTime();
  }

  return { fields: { litres, amount, pricePerL, date }, text };
}
