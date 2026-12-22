// Draws the picture for a set break's main post. Browser only.
import { loadImage } from '@/lib/cardImages';
import { replaceImageBg } from '@/lib/collageBg';
import { highlightLayout, type Box } from '@/lib/setBreak';
import { thumbUrlFromOriginal } from '@/lib/thumbnail';

const LOAD_AT_ONCE = 8;

async function loadCard(url: string, small: boolean): Promise<HTMLImageElement | null> {
  const thumb = small ? thumbUrlFromOriginal(url) : null;
  if (thumb) {
    const img = await loadImage(thumb).catch(() => null);
    if (img) return img;
  }
  return loadImage(url).catch(() => null);
}

export async function buildHighlight(args: {
  title: string; subtitle: string; bgColor: string;
  stars: string[]; // photo URLs
  rest: string[];
}): Promise<{ blob: Blob; missing: number }> {
  const layout = highlightLayout(args.stars.length, args.rest.length);
  const canvas = document.createElement('canvas');
  canvas.width = layout.width;
  canvas.height = layout.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('This browser could not draw the picture.');
  ctx.fillStyle = args.bgColor;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  ctx.fillStyle = '#3d1f4a';
  ctx.fillRect(0, 0, layout.width, layout.banner);
  await document.fonts.load('80px "Alfa Slab One"').catch(() => {});
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const write = (text: string, font: (px: number) => string, px: number, y: number, color: string) => {
    ctx.font = font(px);
    const over = ctx.measureText(text).width / (layout.width - 80);
    if (over > 1) ctx.font = font(Math.floor(px / over));
    ctx.fillStyle = color;
    ctx.fillText(text, layout.width / 2, y);
  };
  write(args.title, px => `${px}px "Alfa Slab One", Georgia, serif`, 78, 66, '#f8ecd0');
  write(args.subtitle, px => `700 ${px}px "DM Sans", sans-serif`, 38, 132, '#e5b53d');

  const jobs = [
    ...args.stars.map((url, i) => ({ url, box: layout.stars[i], small: false })),
    ...args.rest.map((url, i) => ({ url, box: layout.rest[i], small: true })),
  ];
  let missing = 0;
  const draw = (src: HTMLCanvasElement, b: Box) => {
    const scale = Math.min(b.w / src.width, b.h / src.height);
    const w = src.width * scale, h = src.height * scale;
    ctx.drawImage(src, b.x + (b.w - w) / 2, b.y + (b.h - h) / 2, w, h);
  };
  for (let i = 0; i < jobs.length; i += LOAD_AT_ONCE) {
    await Promise.all(jobs.slice(i, i + LOAD_AT_ONCE).map(async j => {
      const img = await loadCard(j.url, j.small);
      if (img) draw(replaceImageBg(img, args.bgColor), j.box);
      else missing++;
    }));
  }
  const blob = await new Promise<Blob | null>(r => canvas.toBlob(r, 'image/jpeg', 0.92));
  if (!blob) throw new Error('This browser could not save the picture.');
  return { blob, missing };
}
