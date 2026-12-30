// A mate's screen on the server: VNC over a websocket, at an address with a password in it. The password check is passed here, and
// the window is given a stream that asks for none, so neither the address nor the password ever reaches it. The window draws it with
// noVNC (src/panels/CloudScreen.tsx) and what the person clicks and types goes back the same way.

const crypto = require("node:crypto");

const VERSION = "RFB 003.008\n";
const WAIT = 15_000;

/** VNC's own check: the challenge under DES, the password being the key with each byte's bits the other way round. */
function answer(password, challenge) {
  const key = Buffer.alloc(8);
  Buffer.from(password, "latin1").copy(key, 0, 0, 8);
  for (let i = 0; i < 8; i++) key[i] = parseInt(key[i].toString(2).padStart(8, "0").split("").reverse().join(""), 2);
  // Three times with one key is plain DES, which on its own is not offered any more.
  return Buffer.concat([0, 8].map((at) => crypto.createCipheriv("des-ede3-cbc", Buffer.concat([key, key, key]), Buffer.alloc(8)).setAutoPadding(false).update(challenge.subarray(at, at + 8))));
}

/** What has arrived and not been read yet. */
function inbox() {
  let kept = Buffer.alloc(0), wants = null, broken = null;
  const look = () => {
    if (wants && kept.length >= wants.n) { const { n, resolve } = wants; wants = null; const some = kept.subarray(0, n); kept = kept.subarray(n); resolve(some); }
    else if (wants && broken) { const { reject } = wants; wants = null; reject(broken); }
  };
  return {
    add(some) { kept = Buffer.concat([kept, some]); look(); },
    fail(e) { broken ??= e; look(); },
    take: (n) => new Promise((resolve, reject) => { wants = { n, resolve, reject }; look(); }),
    rest() { const some = kept; kept = Buffer.alloc(0); return some; },
  };
}

/** Opens the stream and gets past its password. Resolves with the open socket and whatever came after the check. */
async function enter(address, Socket) {
  const url = new URL(address);
  // As noVNC's own page, which the address is of, finds it.
  const socket = new Socket(`${url.protocol === "http:" ? "ws" : "wss"}://${url.host}/websockify`);
  socket.binaryType = "arraybuffer";
  const box = inbox(), timer = setTimeout(() => box.fail(new Error("It did not answer.")), WAIT);
  socket.onmessage = (e) => box.add(Buffer.from(e.data));
  socket.onclose = socket.onerror = () => box.fail(new Error("It closed."));
  try {
    if (!/^RFB 003\.00[78]/.test((await box.take(12)).toString("latin1"))) throw new Error("It speaks another version.");
    socket.send(Buffer.from(VERSION));
    const kinds = await box.take((await box.take(1))[0]);
    const password = url.searchParams.get("password"), kind = password && kinds.includes(2) ? 2 : kinds.includes(1) ? 1 : 0;
    if (!kind) throw new Error("It asks for something this app cannot give.");
    socket.send(Buffer.from([kind]));
    if (kind === 2) socket.send(answer(password, await box.take(16)));
    if ((await box.take(4)).readUInt32BE() !== 0) throw new Error("It did not take the password.");
  } catch (e) { socket.close(); throw e; } finally { clearTimeout(timer); }
  return { socket, rest: box.rest() };
}

/**
 * One screen is watched at a time.
 *   screenOf(mateId)  { state: "asleep" | "starting" | "ready", address } as the server has it now
 *   on                { screen(mateId, { state, view }), data(connection, bytes), data(connection, null) once it is over }
 */
function createScreens({ screenOf, on, Socket = globalThis.WebSocket }) {
  const watched = new Map(); // mate id -> { state, view } as last told
  let views = 0, connections = 0, open = null, told = null; // `told`: the address last said not to open, once and not at every try

  /** `view` changes when the mate has another screen than before, and the one being drawn is over. */
  function get(id) {
    const { state, address = null } = screenOf(id), was = watched.get(id);
    if (!was || was.state !== state || was.address !== address) watched.set(id, { state, address, view: address === was?.address ? was.view : ++views });
    const now = watched.get(id);
    return { state: now.state, view: now.view };
  }
  /** Something about the mates changed. */
  function look() {
    for (const [id, was] of watched) { const now = get(id); if (watched.get(id) !== was) on.screen(id, now); }
  }

  function end(mine) {
    if (open !== mine) return;
    open = null;
    mine.socket?.close();
    on.data(mine.id, null);
  }

  /** Resolves with the connection's number. Its bytes come through `data`, and begin as if there were no password. */
  async function connect(id) {
    if (open) end(open);
    const { state, address } = screenOf(id), mine = { id: ++connections, socket: null, asked: 13, early: [] };
    if (state !== "ready") throw new Error("The computer is asleep.");
    open = mine;
    let rest;
    try { ({ socket: mine.socket, rest } = await enter(address, Socket)); } catch (e) {
      if (open === mine) open = null;
      if (told !== address) console.error(`[mates] the screen could not be opened: ${e.message}`);
      told = address;
      throw new Error("The screen could not be opened.");
    }
    told = null;
    if (open !== mine) { mine.socket.close(); throw new Error("The screen was closed."); }
    mine.rest = rest;
    mine.socket.onmessage = (e) => { const some = Buffer.from(e.data); if (mine.asked) mine.rest = Buffer.concat([mine.rest, some]); else on.data(mine.id, some); };
    mine.socket.onclose = mine.socket.onerror = () => end(mine);
    on.data(mine.id, Buffer.from(VERSION));
    return mine.id;
  }

  /** From the window: first its version and the kind of check it picks, which are answered here, then everything to the screen. */
  function write(connection, bytes) {
    const mine = open;
    if (mine?.id !== connection || !mine.socket) return;
    let some = Buffer.from(bytes);
    if (mine.asked) {
      const before = mine.asked;
      mine.asked = Math.max(0, before - some.length);
      some = some.subarray(before - mine.asked);
      if (before > 1 && mine.asked <= 1) on.data(connection, Buffer.from([1, 1])); // one kind: none
      if (mine.asked) return;
      on.data(connection, Buffer.alloc(4)); // and it is passed
      if (mine.rest.length) on.data(connection, mine.rest);
      mine.rest = null;
    }
    if (some.length && mine.socket.readyState === 1) mine.socket.send(some);
  }

  return {
    get, look, connect, write,
    close(connection) { if (open?.id === connection) end(open); },
    leave() { if (open) end(open); },
    forget() { if (open) end(open); watched.clear(); },
  };
}

module.exports = { createScreens, answer };
