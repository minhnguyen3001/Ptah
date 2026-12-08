/** URL of a file under public/assets, honouring the deploy base (/Ptah/ on GitHub Pages). */
export function assetUrl(path: string): string {
  return `${import.meta.env.BASE_URL}assets/${path}`;
}

/** Decoded image (decoded off the main thread); rejects on network or decode failure so callers keep their fallback look. */
export async function loadImage(path: string): Promise<HTMLImageElement> {
  const img = new Image();
  img.src = assetUrl(path);
  await img.decode();
  return img;
}

/** RGBA pixels of an image drawn at w×h, top row first (for texture arrays and CPU analysis). */
export function pixels(img: CanvasImageSource, w: number, h: number): Uint8ClampedArray {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const x = c.getContext('2d', { willReadFrequently: true })!;
  x.drawImage(img, 0, 0, w, h);
  return x.getImageData(0, 0, w, h).data;
}
