// What the phone link keeps: this Mac's own key pair, the phones it knows, its port and whether it is on. One file, unreadable without the key in the
// person's Keychain, so that no other program reads the key pair or adds a phone. No Electron here.
//
//   secrets  { available(), encrypt(text), decrypt(kept) }, both text (main.cjs)

const fs = require("node:fs");
const { writeFile } = require("../store.cjs");

const MOST = 20;
const text = (bytes) => Buffer.from(bytes).toString("base64url"), bytes = (kept) => new Uint8Array(Buffer.from(kept, "base64url"));
const isKey = (v) => typeof v === "string" && /^[\w-]{43}$/.test(v);

/** `keyPair`: makes a new one. */
function createKept({ file, secrets, keyPair }) {
  const available = () => { try { return Boolean(secrets.available()); } catch { return false; } };
  let kept = null; // { secret, public, on, port, phones: [{ id, name, addedAt, seenAt, port?, token?, words? }] }; a phone's `id` is its public key
  const none = { on: false, port: null, phones: [] };
  function all() {
    if (kept) return kept;
    let locked; try { locked = fs.readFileSync(file, "utf8"); } catch (e) { if (e.code === "ENOENT") return none; throw new Error("The iPhones this Mac knows could not be opened."); }
    if (!available()) return none; // asked again next time: the Keychain may be opened by then
    try {
      const was = JSON.parse(secrets.decrypt(locked));
      if (!isKey(was.secret) || !isKey(was.public) || !Array.isArray(was.phones) || !was.phones.every((p) => isKey(p.id))) throw new Error();
      kept = { ...none, ...was };
    } catch { fs.renameSync(file, `${file}.unreadable-${Date.now()}`); return none; } // never written over; each phone has to be added again
    return kept;
  }
  function write(patch) {
    if (!available()) throw new Error("The Keychain is not available, so an iPhone cannot be connected.");
    const was = all(), pair = was.secret ? {} : (({ secret, public: open }) => ({ secret: text(secret), public: text(open) }))(keyPair());
    const next = { ...was, ...pair, ...patch };
    writeFile(file, secrets.encrypt(JSON.stringify(next)));
    kept = next;
  }
  const find = (id) => all().phones.find((p) => p.id === id);
  return {
    available,
    on: () => all().on, port: () => all().port, phones: () => all().phones.map((p) => ({ ...p })), phone: (id) => { const p = find(id); return p ? { ...p } : null; },
    save: write,
    /** As noise.ts has a key pair. */
    own: () => { const { secret, public: open } = all(); return { secret: bytes(secret), public: bytes(open) }; },
    key: () => all().public,
    add(phone) { const others = all().phones.filter((p) => p.id !== phone.id); if (others.length >= MOST) throw new Error(`This Mac knows ${MOST} iPhones already. Remove one first.`); write({ phones: [...others, phone] }); },
    change(id, patch) { if (find(id)) write({ phones: all().phones.map((p) => (p.id === id ? { ...p, ...patch } : p)) }); },
    remove(id) { if (find(id)) write({ phones: all().phones.filter((p) => p.id !== id) }); },
  };
}

module.exports = { createKept, text };
