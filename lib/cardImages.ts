// Browser-only helpers for the card pictures that go on Facebook.
import { replaceImageBg } from '@/lib/collageBg';

export function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to load image'));
    img.src = url;
  });
}

export async function buildSideBySide(frontUrl: string, backUrl: string | null, bgColor: string = '#ffffff'): Promise<Blob | null> {
  try {
    const front = await loadImage(frontUrl);
    const back = backUrl ? await loadImage(backUrl).catch(() => null) : null;
    const frontSrc = replaceImageBg(front, bgColor);
    const backSrc = back ? replaceImageBg(back, bgColor) : null;
    const fw = frontSrc.width, fh = frontSrc.height;
    const bw = backSrc?.width || 0, bh = backSrc?.height || 0;
    const gap = backSrc ? 60 : 0;
    // Cards are taller than they are wide, so equal horizontal/vertical
    // padding visually reads as a tall frame. Side padding stays smaller
    // than the inter-card gap, top/bottom is trimmed further so the
    // cards fill more of the canvas vertically.
    const outerX = 34;
    const outerY = 17;
    const innerW = fw + (backSrc ? bw + gap : 0);
    const innerH = Math.max(fh, bh);
    const w = innerW + outerX * 2;
    const h = innerH + outerY * 2;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.fillStyle = bgColor;
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(frontSrc, outerX, outerY + (innerH - fh) / 2);
    if (backSrc) {
      ctx.drawImage(backSrc, outerX + fw + gap, outerY + (innerH - bh) / 2);
    }
    return await new Promise<Blob | null>(res => canvas.toBlob(b => res(b), 'image/jpeg', 0.95));
  } catch {
    return null;
  }
}

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/** One picture for a card's comment: front and back together, or the front alone. */
export async function cardPhoto(photos: string[] | null | undefined, bgColor: string): Promise<Blob | null> {
  if (!photos?.[0]) return null;
  return buildSideBySide(photos[0], photos[1] || null, bgColor);
}

/** Re-encode a picture at no more than Facebook's 2048px. */
async function resized(blob: Blob, type: 'image/png' | 'image/jpeg'): Promise<Blob> {
  const url = URL.createObjectURL(blob);
  try {
    const img = await loadImage(url);
    const scale = Math.min(1, 2048 / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(img.naturalWidth * scale);
    canvas.height = Math.round(img.naturalHeight * scale);
    canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(b => (b ? resolve(b) : reject(new Error('Could not convert the photo.'))), type, 0.88));
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Browsers only accept PNG on the clipboard. */
export const toClipboardPng = (blob: Blob) => resized(blob, 'image/png');
export const toPostJpeg = (blob: Blob) => resized(blob, 'image/jpeg');
