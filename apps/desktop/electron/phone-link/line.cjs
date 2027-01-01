// The Mac's end of the wire (apps/web/src/lib/phone-link): it listens, does the handshake, and hands on what a phone that may speak says. Anybody on the
// same network can knock here, so nothing is taken on trust before that: how much is read, how long it may take, how many knock at once and how often
// they are wrong all have an end, and nothing a stranger sends is thrown, kept or written to the log. No Electron here.
//
//   parts     parts.cjs
//   own       () => this Mac's key pair
//   greet     (hello, phone, conn) => the `status` of the Welcome. Decides, and changes nothing: the first frame may be somebody else's recording
//   name      () => what this Mac is called
//   ready     (conn) the phone has read the Welcome, so it is there now
//   heard     (conn, message) an `ask` of one that was let in (`conn.letIn()`)
//   gone      (conn) one that was ready is not there any more
//   changed   () it listens, or does not any more

const http = require("node:http");
const net = require("node:net");

const LIMITS = {
  handshake: 10_000, // from the knock until `ready`
  strangers: 40, each: 10, // connections of nobody who was let in, in all and from one address: a phone tries every host of the QR code at once
  wrong: 20, wrongIn: 60_000, // wrong codes and first frames from one address, before it is not listened to for a while
  behind: 16_000_000, // bytes a phone has not read yet
};
const PORTS = 10;
/** Without the mark of an IPv4 address written as an IPv6 one. */
const plain = (address) => String(address ?? "").replace(/^::ffff:/, "");

/**
 * Whether a request may be from the iPhone app. A web page always names its own address as `Origin`, and none may speak here. The phone's own system
 * puts one there too, always the address it called; a page can only have that one if this port served it, or if its name was made to lead here,
 * which no address in numbers and no name of this network can.
 */
function mayBePhone({ origin, host }) {
  if (origin === undefined) return true;
  const said = String(host ?? "").toLowerCase(), name = said.replace(/:\d+$/, "");
  return String(origin).toLowerCase() === `http://${said}` && (net.isIPv4(name) || /^[a-z0-9-]+\.local$/.test(name));
}

function createLine({ parts, own, greet, name, ready, heard, gone, changed = () => {}, host = "0.0.0.0", limits, now = Date.now }) {
  const { MAX_FIRST_FRAME, MAX_FRAME, PATH, PATIENCE_MS, PROLOGUE, VERSION, answerHandshake, primitives, WebSocketServer } = parts;
  const most = { ...LIMITS, patience: PATIENCE_MS, ...limits };
  const prologue = Buffer.from(PROLOGUE, "ascii"), reader = new TextDecoder("utf-8", { fatal: true });
  const sockets = new Set(), conns = new Set(), strangers = new Map(); // address -> how many of its connections were not let in
  const wrongs = new Map(); // address -> { n, since }
  let server = null, port = null, clock = null;

  const isShut = (address) => { const w = wrongs.get(address); return Boolean(w && w.n >= most.wrong && Math.abs(now() - w.since) < most.wrongIn); };
  function wrong(address) {
    const w = wrongs.get(address);
    if (!w || Math.abs(now() - w.since) >= most.wrongIn) { if (wrongs.size > 1000) wrongs.clear(); wrongs.set(address, { n: 1, since: now() }); } else w.n++;
  }
  const inAll = () => [...strangers.values()].reduce((a, b) => a + b, 0);

  /** Every connection, before a byte of it is read. */
  function knock(socket) {
    const address = plain(socket.remoteAddress);
    socket.on("error", () => {});
    if (isShut(address) || inAll() >= most.strangers || (strangers.get(address) ?? 0) >= most.each) return void socket.destroy();
    sockets.add(socket);
    strangers.set(address, (strangers.get(address) ?? 0) + 1);
    let counted = true;
    const known = () => { if (!counted) return; counted = false; clearTimeout(timer); const n = strangers.get(address) - 1; if (n) strangers.set(address, n); else strangers.delete(address); };
    const timer = setTimeout(() => socket.destroy(), most.handshake);
    timer.unref?.();
    socket.known = known;
    socket.inTime = () => clearTimeout(timer);
    socket.on("close", () => { sockets.delete(socket); known(); });
  }

  function open(ws, socket) {
    const address = plain(socket.remoteAddress);
    let channel = null, step = "first", unread = 0; // "first", "welcomed", "ready", "over"
    const conn = {
      phone: null, hello: null, greeted: null, at: now(), in: false,
      get over() { return step === "over"; },
      write(message) {
        if (step === "over" || !channel) return;
        if (ws.bufferedAmount > most.behind) return conn.drop(); // it does not read, and all of this would be kept for it
        const plainText = Buffer.from(JSON.stringify(message));
        if (plainText.length > MAX_FRAME - 1000) throw new Error("This is too much to show on the iPhone. Look at it on your Mac.");
        ws.send(channel.write(plainText), { binary: true }, () => {});
      },
      /** It may ask from now on. */
      letIn() { conn.in = true; socket.known?.(); },
      /** A last word, and it is over: what it still sends is not read. */
      end(message) { if (step === "over") return; try { if (message) conn.write(message); } catch { /* it closes anyway */ } leave(); ws.close(1000); setTimeout(() => ws.terminate(), 2000).unref?.(); },
      drop() { if (step !== "over") leave(); ws.terminate(); },
      /** Whether somebody is behind it: an app the phone has put to sleep keeps its connection, and answers nothing. */
      answers: (within) => new Promise((resolve) => {
        if (step === "over") return resolve(false);
        const done = (is) => { clearTimeout(timer); ws.off("pong", yes); ws.off("close", no); resolve(is); }, yes = () => done(true), no = () => done(false), timer = setTimeout(no, within);
        timer.unref?.();
        ws.on("pong", yes); ws.on("close", no);
        ws.ping(undefined, undefined, () => {});
      }),
    };
    function leave() { const was = step; step = "over"; conns.delete(conn); if (was === "ready") gone(conn); else if (was === "welcomed") wrong(address); }

    function begin(first) {
      let got, hello;
      try {
        got = answerHandshake(primitives, own(), prologue, first);
        hello = JSON.parse(reader.decode(got.payload));
        if (!hello || typeof hello !== "object" || !Number.isInteger(hello.v)) throw new Error();
      } catch { wrong(address); return conn.drop(); }
      conn.phone = Buffer.from(got.phone).toString("base64url");
      conn.hello = { name: nameOf(hello.name), code: typeof hello.code === "string" && hello.code.length <= 64 ? hello.code : null };
      const status = hello.v !== VERSION ? "version" : greet(conn.hello, conn.phone), said = got.answer(Buffer.from(JSON.stringify({ v: VERSION, name: name(), status })));
      ws.send(said.second, { binary: true }, () => {});
      channel = said.channel;
      if (status === "refused") wrong(address);
      if (status === "ok" || status === "waiting") { step = "welcomed"; conn.greeted = status; } else conn.end();
    }
    function take(message) {
      if (step === "welcomed") {
        if (message.t !== "ready") return conn.drop();
        step = "ready";
        socket.inTime?.();
        return ready(conn);
      }
      if (message.t === "ping") return conn.write({ t: "pong" });
      if (message.t !== "ask" || !conn.in) return conn.drop();
      heard(conn, message);
    }

    conns.add(conn);
    socket.on("data", (bytes) => { unread += bytes.length; if (!conn.in && unread > MAX_FIRST_FRAME + 100) conn.drop(); }); // ws would read as much as from a phone that was let in
    ws.on("message", (data, binary) => {
      unread = 0;
      conn.at = now();
      if (step === "over") return;
      try {
        if (!binary) return conn.drop();
        if (!conn.in && data.length > MAX_FIRST_FRAME) return conn.drop();
        const frame = new Uint8Array(data);
        if (step === "first") return begin(frame);
        const message = JSON.parse(reader.decode(channel.read(frame)));
        if (!message || typeof message !== "object") throw new Error();
        take(message);
      } catch (e) { if (step === "ready" && conn.in) console.error(`[phone] a message could not be read: ${e.name}`); conn.drop(); }
    });
    ws.on("error", () => conn.drop());
    ws.on("close", () => { if (step !== "over") leave(); });
  }

  function make() {
    const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME, perMessageDeflate: false, clientTracking: false });
    wss.on("error", () => {}); wss.on("wsClientError", (_e, socket) => socket.destroy());
    const s = http.createServer({ maxHeaderSize: 8192, keepAlive: false }, (_request, answer) => { answer.writeHead(404, { connection: "close" }); answer.end(); });
    s.on("connection", knock);
    s.on("clientError", (_e, socket) => socket.destroy());
    s.on("upgrade", (request, socket, head) => {
      try {
        if (request.method !== "GET" || request.url !== PATH || !mayBePhone(request.headers)) return void socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
        wss.handleUpgrade(request, socket, head, (ws) => { try { open(ws, socket); } catch { ws.terminate(); } });
      } catch { socket.destroy(); }
    });
    return s;
  }
  const listen = (at) => new Promise((resolve, reject) => {
    const s = make();
    s.once("error", reject);
    s.listen(at, host, () => { s.off("error", reject); s.on("error", (e) => { console.error(`[phone] it stopped listening: ${e.code ?? e.name}`); stop(); changed(); }); resolve(s); });
  });

  /** On the first of these ports that is free, or on another. Resolves with it. */
  async function start(wanted = []) {
    if (server) return port;
    const next = Array.from({ length: PORTS }, (_, i) => parts.DEFAULT_PORT + i);
    for (const at of [...new Set([...wanted, ...next, 0])]) {
      try { server = await listen(at); break; } catch (e) { if (at === 0 || !["EADDRINUSE", "EACCES", "EADDRNOTAVAIL"].includes(e.code)) throw e; }
    }
    port = server.address().port;
    clock = setInterval(sweep, Math.min(5000, most.patience / 2));
    clock.unref?.();
    return port;
  }
  /** Whoever has not said a word for that long is gone: the Wi-Fi, the phone, or this Mac's own sleep took the line down without telling. */
  function sweep() { for (const conn of [...conns]) if (now() - conn.at > most.patience) conn.drop(); }
  function stop() {
    clearInterval(clock);
    const s = server;
    server = port = null;
    for (const conn of [...conns]) conn.drop();
    for (const socket of [...sockets]) socket.destroy();
    s?.close();
  }
  return { start, stop, sweep, port: () => port };
}

/** A phone's own word for itself, which the person is shown: one line, with nothing in it that is not drawn or that turns the writing around. */
const nameOf = (v) => (typeof v === "string" ? v : "").replace(/[\p{C}\p{Zl}\p{Zp}]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 60) || "iPhone";

module.exports = { createLine, mayBePhone };
