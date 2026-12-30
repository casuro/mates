// An ask made on the Home prompt, on its way to a mate's chat. Plain text
// travels in the address (?ask=); images cannot, so an ask that carries any
// waits here across the navigation and the chat takes it when it opens. It
// lives in memory only: a reload on the way drops it, as it would a draft.

export type AskImage = { type: "image"; data: string; mimeType: string; filename: string };

let pending: { mateId: string; text: string; images: AskImage[] } | null = null;

export function setPendingAsk(ask: { mateId: string; text: string; images: AskImage[] }) {
  pending = ask;
}

/** The ask waiting for this mate, if any; taking it clears it. */
export function takePendingAsk(mateId: string) {
  if (pending?.mateId !== mateId) return null;
  const ask = pending;
  pending = null;
  return ask;
}

/** A picked image file as the chat sends one. */
export function readAskImage(file: File): Promise<AskImage> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () =>
      resolve({ type: "image", data: String(reader.result).split(",")[1], mimeType: file.type, filename: file.name });
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}
