import { Directory, File, Paths } from "expo-file-system";
import type { PhoneItem, PhoneState } from "../../../web/src/lib/phone-link/protocol";
import type { Keep } from "./session";

// The mates and the last of each chat, kept in the cache folder so that they
// can still be read while the Mac is offline. iOS may clear it, and it is in
// no backup. Gone when the phone leaves the Mac.

const folder = () => new Directory(Paths.cache, "on-mac");
const STATE = "state.json";
/** An id of the Mac's, as the name of a file. */
const chatFile = (mateId: string) => `chat-${encodeURIComponent(mateId)}.json`;

function read<T>(name: string): T | null {
  try {
    const file = new File(folder(), name);
    return file.exists ? (JSON.parse(file.textSync()) as T) : null;
  } catch {
    return null;
  }
}

function write(name: string, value: unknown): void {
  try {
    const file = new File(folder(), name);
    if (value === null) {
      if (file.exists) file.delete();
      return;
    }
    folder().create({ intermediates: true, idempotent: true });
    file.write(JSON.stringify(value));
  } catch {
    // Then there is less to read while the Mac is offline.
  }
}

export function forgetKept(): void {
  try {
    if (folder().exists) folder().delete();
  } catch {
    // Nothing was kept.
  }
}

/** `macKey`: what another Mac left behind is not shown as this one's. */
export function keepFor(macKey: string): Keep {
  const kept = read<{ mac: string; state: PhoneState }>(STATE);
  if (kept?.mac !== macKey) forgetKept();
  return {
    state: () => (kept?.mac === macKey ? kept.state : null),
    chat: (mateId) => read<PhoneItem[]>(chatFile(mateId)),
    keepState: (state) => write(STATE, { mac: macKey, state }),
    keepChat: (mateId, items) => write(chatFile(mateId), items),
  };
}
