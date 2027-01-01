import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import { MAX_PHOTO_BYTES, MAX_PHOTOS } from "../../../web/src/lib/phone-link/protocol";
import { pickImages, type PickedImage } from "@/lib/attachments";

// Photos for a mate on the Mac: picked and scaled as for the cloud's, and
// scaled further where one would still be more than the Mac takes.

const bytesOf = (base64: string) => Math.floor((base64.length * 3) / 4);

async function fitting(image: PickedImage): Promise<PickedImage> {
  if (bytesOf(image.data) <= MAX_PHOTO_BYTES) return image;
  const rendered = await ImageManipulator.manipulate(image.uri).resize({ width: 1000 }).renderAsync();
  const saved = await rendered.saveAsync({ format: SaveFormat.JPEG, compress: 0.6, base64: true });
  if (!saved.base64 || bytesOf(saved.base64) > MAX_PHOTO_BYTES) throw new Error("That photo is too large.");
  return { ...image, data: saved.base64, uri: saved.uri };
}

export async function pickPhotos(had: number): Promise<PickedImage[]> {
  return Promise.all((await pickImages(MAX_PHOTOS - had)).map(fitting));
}
