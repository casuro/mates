// A picture somebody chose for a mate, as every kept one is: a PNG, 512
// pixels square. For the web and the Mac app's window, so no imports.

export const PICTURE_TYPES = ["image/png", "image/jpeg", "image/webp"];
const SIDE = 512;
const LARGEST = 20 * 1024 * 1024;

/** Where a picture goes in the square: filling it from its middle, or, for one that is cut out, whole. */
export function squared(width: number, height: number, whole: boolean, side = SIDE): { x: number; y: number; width: number; height: number } {
  const scale = side / (whole ? Math.max(width, height) : Math.min(width, height));
  const w = width * scale;
  const h = height * scale;
  return { x: (side - w) / 2, y: (side - h) / 2, width: w, height: h };
}

/** Throws, in words for the person, when it is no picture that can be used. */
export async function squarePicture(file: File): Promise<Blob> {
  if (!PICTURE_TYPES.includes(file.type)) throw new Error("Choose a PNG, JPEG or WebP picture");
  if (file.size > LARGEST) throw new Error("Choose a picture under 20 MB");
  const image = await createImageBitmap(file).catch(() => null);
  if (!image) throw new Error("This picture could not be read");
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = SIDE;
  const on = canvas.getContext("2d", { willReadFrequently: true });
  if (!on) throw new Error("This picture could not be read");
  on.imageSmoothingQuality = "high";
  const draw = (whole: boolean) => {
    const to = squared(image.width, image.height, whole);
    on.clearRect(0, 0, SIDE, SIDE);
    on.drawImage(image, to.x, to.y, to.width, to.height);
  };
  const clear = (x: number, y: number) => on.getImageData(x, y, 1, 1).data[3] < 128;
  // Filled first: a see-through corner says it is cut out, as a logo is, and nothing of that is to be lost.
  draw(false);
  if ([[2, 2], [SIDE - 3, 2], [2, SIDE - 3], [SIDE - 3, SIDE - 3]].some(([x, y]) => clear(x, y))) draw(true);
  else {
    // A mate is drawn without a frame in many places, so a photo brings its round corners along.
    on.globalCompositeOperation = "destination-in";
    on.beginPath();
    on.roundRect(0, 0, SIDE, SIDE, SIDE * 0.28);
    on.fill();
  }
  image.close();
  const picture = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/png"));
  if (!picture) throw new Error("This picture could not be read");
  return picture;
}
