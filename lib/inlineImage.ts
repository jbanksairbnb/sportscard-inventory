import { thumbUrlFromOriginal } from '@/lib/thumbnail';

// Fetch a photo and return it as a data: URL for next/og. satori only renders
// PNG/JPEG reliably and a broken remote image would fail the whole render, so
// anything else (or a failed fetch) comes back null. Tries the thumbnail first.
export async function inlineImage(url: string | null | undefined): Promise<string | null> {
  if (!url) return null;
  for (const candidate of [thumbUrlFromOriginal(url), url].filter(Boolean) as string[]) {
    try {
      const res = await fetch(candidate, { signal: AbortSignal.timeout(4000) });
      if (!res.ok) continue;
      const type = (res.headers.get('content-type') || '').split(';')[0];
      if (type !== 'image/jpeg' && type !== 'image/png') continue;
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > 4_000_000) continue;
      return `data:${type};base64,${buf.toString('base64')}`;
    } catch {
      // try the next candidate
    }
  }
  return null;
}
