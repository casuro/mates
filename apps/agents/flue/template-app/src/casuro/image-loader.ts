import { imageUrl } from "./image";

// next/image's loader (next.config.ts, images.loaderFile): a picture in
// public/ is fetched from /_casuro/image at the width the screen needs; see
// ./image.ts for why. Anything else (another site's picture, an SVG, a GIF,
// an imported file) is fetched as it is: give those `unoptimized`.
export default function casuroImageLoader({ src, width, quality }: { src: string; width: number; quality?: number }): string {
  return imageUrl(src, width, quality);
}
