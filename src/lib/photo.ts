export interface CropArea {
  /** Normalised 0–1 coordinates relative to the source image. */
  x: number;
  y: number;
  w: number;
  h: number;
}

export async function loadImage(blob: Blob): Promise<ImageBitmap | HTMLImageElement> {
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(blob, { imageOrientation: 'from-image' } as ImageBitmapOptions);
    } catch {
      /* fall back to an <img> (older Safari) */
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

function toBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('Could not prepare the photo.'))),
      type,
      quality
    );
  });
}

/** Crops the photo to the chosen area, keeping enough pixels for OCR. */
export async function cropPhoto(blob: Blob, area: CropArea): Promise<Blob> {
  const source = await loadImage(blob);
  const sw = 'width' in source ? source.width : 0;
  const sh = 'height' in source ? source.height : 0;
  if (!sw || !sh) throw new Error('Could not read the photo.');

  const x = Math.max(0, Math.min(sw - 1, Math.round(area.x * sw)));
  const y = Math.max(0, Math.min(sh - 1, Math.round(area.y * sh)));
  const w = Math.max(1, Math.min(sw - x, Math.round(area.w * sw)));
  const h = Math.max(1, Math.min(sh - y, Math.round(area.h * sh)));

  // Small crops get upscaled so the characters stay legible.
  const maxSide = 2200;
  const upscale = Math.min(2, Math.max(1, 1100 / Math.max(w, h)));
  const scale = Math.min(upscale, maxSide / Math.max(w, h));

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not prepare the photo.');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, x, y, w, h, 0, 0, canvas.width, canvas.height);
  if ('close' in source) source.close();
  return toBlob(canvas, 'image/jpeg', 0.92);
}
