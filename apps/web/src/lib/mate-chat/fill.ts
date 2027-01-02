// Words put in a mate's message box from elsewhere on its page, for the
// person to go on from. Kept until a box is there to take them.

const waiting = new Map<string, string>();
const boxes = new Map<string, (words: string) => void>();

export function fillBox(mateId: string, words: string): void {
  const box = boxes.get(mateId);
  if (box) box(words);
  else waiting.set(mateId, words);
}

export function onFill(mateId: string, take: (words: string) => void): () => void {
  boxes.set(mateId, take);
  const words = waiting.get(mateId);
  waiting.delete(mateId);
  if (words) take(words);
  return () => {
    if (boxes.get(mateId) === take) boxes.delete(mateId);
  };
}
