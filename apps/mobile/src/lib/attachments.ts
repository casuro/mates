import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import * as ImagePicker from "expo-image-picker";

// Photos to send to a mate. Images only, as on the web. A phone's photos
// are far larger than a model reads them at and than a request through the
// web app's proxy should carry, so each is scaled down before it is sent.

/** An image ready to send: Flue's attachment shape plus where to show it from. */
export interface PickedImage {
  type: "image";
  /** Base64-encoded bytes. */
  data: string;
  mimeType: string;
  filename: string;
  /** The file on the device, for the thumbnail. */
  uri: string;
}

/** How many photos one message may carry. */
export const MAX_IMAGES = 4;
/** The longest side a photo is sent at, in pixels. */
const MAX_SIDE = 1600;

/**
 * The owner picks photos from their library (the system's own picker, which
 * needs no permission). Resolves with those chosen, scaled and encoded;
 * empty when they cancel. `room` is how many more the message can take.
 */
export async function pickImages(room: number): Promise<PickedImage[]> {
  if (room <= 0) return [];
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ["images"],
    allowsMultipleSelection: room > 1,
    selectionLimit: room,
    quality: 1,
  });
  if (result.canceled) return [];
  return Promise.all(
    result.assets.slice(0, room).map(async (asset, index) => {
      const context = ImageManipulator.manipulate(asset.uri);
      if (Math.max(asset.width, asset.height) > MAX_SIDE) {
        context.resize(asset.width >= asset.height ? { width: MAX_SIDE } : { height: MAX_SIDE });
      }
      const rendered = await context.renderAsync();
      const saved = await rendered.saveAsync({ format: SaveFormat.JPEG, compress: 0.82, base64: true });
      const name = (asset.fileName ?? `photo-${index + 1}`).replace(/\.[^.]+$/, "");
      return {
        type: "image" as const,
        data: saved.base64 ?? "",
        mimeType: "image/jpeg",
        filename: `${name}.jpg`,
        uri: saved.uri,
      };
    }),
  );
}
