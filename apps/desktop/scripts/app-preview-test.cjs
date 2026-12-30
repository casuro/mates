// The live preview of an app, tried in the real Electron against a gateway made here and served on this computer:
//   npx electron scripts/app-preview-test.cjs            (from apps/desktop)
// Nothing is shown on the screen, and nothing outside this computer is reached.
const { app, BrowserWindow, WebContentsView, session } = require("electron");
const { createHash } = require("node:crypto"), fs = require("node:fs"), http = require("node:http"), os = require("node:os"), path = require("node:path");
const { createPreview } = require("../electron/app-preview.cjs");
const { photograph } = require("../electron/local-apps/look.cjs");

const home = fs.mkdtempSync(path.join(os.tmpdir(), "mates-preview-test-"));
app.setPath("userData", home);
app.on("window-all-closed", () => {});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, ms = 5000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(30)) if (await what()) return true; return false; };

// As the gateway does it: a visitor without the cookie goes to the web app, one with a code gets the cookie.
let port = 0, asked = [];
const server = http.createServer((q, r) => {
  const at = new URL(q.url, "http://x"), host = q.headers.host, html = (b) => { r.setHeader("content-type", "text/html"); r.end(`<!doctype html>${b}`); };
  asked.push(`${host.split(":")[0]}${q.url}`);
  if (at.pathname === "/away") { r.writeHead(302, { location: at.searchParams.get("to") }); return r.end(); }
  if (at.pathname === "/plain" || at.pathname === "/lan") return html("<title>Plain</title>plain");
  if (host.startsWith("web.")) return html("<title>Sign in to Casuro</title>"); // must never be reached
  if (at.pathname === "/_casuro/callback") {
    if (at.searchParams.get("code") !== "good") { r.statusCode = 403; return html("<title>Refused</title>"); }
    r.writeHead(302, { "set-cookie": "in=1; path=/; httponly", location: at.searchParams.get("return") || "/" }); return r.end();
  }
  if (host.startsWith("astray--")) { r.writeHead(302, { location: `http://elsewhere.localhost:${port}/login` }); return r.end(); }
  if (!/in=1/.test(q.headers.cookie ?? "")) { r.writeHead(302, { location: `http://web.localhost:${port}/apps/open/${host.split("--")[0]}?return=${encodeURIComponent(`http://${host}${q.url}`)}&space=preview&state=s1` }); return r.end(); }
  if (at.pathname === "/file") { r.setHeader("content-disposition", 'attachment; filename="a.zip"'); return r.end("zip"); }
  html(`<title>Page ${at.pathname}</title><body style="margin:0"><nextjs-portal>error box</nextjs-portal><a id=out href="http://elsewhere.localhost:${port}/x" style="position:absolute;left:0;top:0;width:100px;height:50px">out</a><a id=in href="/two" target=_blank style="position:absolute;left:0;top:60px;width:100px;height:50px">in</a>`);
});

server.on("upgrade", (q, socket) => {
  asked.push(`${q.headers.host.split(":")[0]}${q.url}`);
  socket.on("error", () => {}).write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${createHash("sha1").update(`${q.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64")}\r\n\r\n`);
});

let passed = 0, failed = 0;
async function check(name, what) {
  let ok = false, why = ""; try { ok = await what(); } catch (e) { why = ` ${e?.message ?? e}`; }
  if (ok) passed++; else failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${why}`);
}

app.whenReady().then(async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r)); port = server.address().port;
  const win = new BrowserWindow({ show: false, width: 900, height: 700 }); await win.loadURL("data:text/html,window");
  const pages = [], opened = [], calls = [];
  const inSight = new Set(); let waking = null, refused = 0;
  let code = "good", started = false, working = false, broken = false;
  const cloud = {
    async open(id) { calls.push(`open ${id}`); if (broken) throw new Error("It would not start."); await sleep(20); inSight.add(id); await waking?.(id); return { url: `http://${id}--preview.localhost:${port}/`, started }; },
    async close(id) { calls.push(`close ${id}`); inSight.delete(id); }, async wake(id) { calls.push(`wake ${id}`); },
    async enter(url) { const u = new URL(url); if (!inSight.has(u.pathname.split("/")[3])) { refused++; throw new Error("It is not in view."); } calls.push(`enter ${u.pathname} ${u.searchParams.get("state")}`); return `${new URL(u.searchParams.get("return")).origin}/_casuro/callback?code=${code}`; },
    signIn: (url) => new URL(url).host === `web.localhost:${port}`, working: () => working,
  };
  const p = createPreview({ electron: { WebContentsView, session }, window: () => win, cloud, onPage: (id, page) => pages.push([id, page]), openLink: (u) => opened.push(u), localForTests: true });
  const rect = { x: 500, y: 40, width: 380, height: 600 }, views = () => win.contentView.children.filter((v) => v.webContents && v.webContents !== win.webContents);
  const wc = () => views().at(-1).webContents, last = (id) => pages.filter(([i]) => i === id).at(-1)?.[1];
  // A window that is not shown draws nothing a press could land on: the press is sent, and the link followed for it.
  const press = async (id) => { for (const type of ["mouseDown", "mouseUp"]) wc().sendInputEvent({ type, x: 300, y: 400, button: "left", clickCount: 1 }); await sleep(100); await wc().executeJavaScript(`document.getElementById("${id}").click()`, true); };

  await check("a first visit is let in without the web's own page", async () => { await p.show("a1", rect); return (await until(() => last("a1").title === "Page /")) && calls.includes("enter /apps/open/a1 s1") && !asked.some((a) => a.startsWith("web.")); });
  await check("it stands where the window asked", () => { const b = views()[0].getBounds(); return b.x === 500 && b.width === 380 && views()[0].getVisible(); });
  await check("the code is told to nobody", () => !JSON.stringify(pages).includes("_casuro"));
  await check("nothing to go back to at first", () => !last("a1").canBack);
  await check("a typed page, and back", async () => { p.go("a1", "/orders?x=1"); if (!(await until(() => last("a1").url.endsWith("/orders?x=1") && last("a1").canBack))) return false; p.go("a1", "back"); return until(() => new URL(last("a1").url).pathname === "/"); });
  await check("a typed address stays in the app", async () => { p.go("a1", "//elsewhere.localhost/x"); return until(() => last("a1").url === `http://a1--preview.localhost:${port}/elsewhere.localhost/x`); });
  await check("a page cannot leave by itself", async () => { await wc().executeJavaScript(`location.href="http://elsewhere.localhost:${port}/x"`); await sleep(400); return !opened.length && !asked.some((a) => a.startsWith("elsewhere.localhost")); });
  await check("nor download by itself", async () => { let saved = false; const seen = (e) => { saved = !e.defaultPrevented; }; wc().session.on("will-download", seen); await wc().executeJavaScript(`location.href="/file"`).catch(() => {}); await sleep(400); return !saved; });
  await check("a link pressed goes to the person's browser", async () => { await press("out"); return until(() => opened.length === 1 && opened[0].includes("elsewhere")); });
  await check("a new tab of the app opens in place", async () => { await press("in"); return until(() => last("a1").title === "Page /two"); });
  await check("its pages reach the app itself, and nothing else here", async () => {
    const reach = (url) => wc().executeJavaScript(`fetch(${JSON.stringify(url)},{mode:"no-cors"}).then(()=>true,()=>false)`), n = asked.length;
    if (!(await reach("/own"))) throw new Error("not even the app itself");
    for (const url of [`http://127.0.0.1:${port}/lan`, `http://other.localhost:${port}/lan`, `http://[::1]:${port}/lan`, `/away?to=${encodeURIComponent(`http://127.0.0.1:${port}/lan`)}`]) if (await reach(url)) throw new Error(url);
    await wc().executeJavaScript(`new Promise((go)=>{const f=document.createElement("iframe");f.onload=go;f.src="http://127.0.0.1:${port}/lan";document.body.append(f);setTimeout(go,1000)})`);
    if (await wc().executeJavaScript(`new Promise((go)=>{const s=new WebSocket("ws://127.0.0.1:${port}/lan");s.onopen=()=>go(true);s.onerror=()=>go(false)})`)) throw new Error("a socket");
    if (!(await wc().executeJavaScript(`new Promise((go)=>{const s=new WebSocket("ws://"+location.host+"/hot");s.onopen=()=>go(true);s.onerror=()=>go(false)})`))) throw new Error("its own socket");
    return !asked.slice(n).some((a) => a.endsWith("/lan"));
  });
  await check("the builder's picture is of the app, never of what it is sent on to", async () => {
    const base = `http://127.0.0.1:${port}`, el = { session, BrowserWindow }, n = asked.length;
    if (!(await photograph(el, base, { path: "/plain" }))?.length) throw new Error("no picture");
    for (const to of [`http://other.localhost:${port}/lan`, "https://example.com/"]) if (await photograph(el, base, { path: `/away?to=${encodeURIComponent(to)}` }).then(() => true, () => false)) throw new Error(to);
    return !asked.slice(n).some((a) => a.endsWith("/lan"));
  });
  await check("no permission is given", () => wc().executeJavaScript(`navigator.permissions.query({name:"notifications"}).then(s=>s.state!=="granted")`));
  await check("the error box is hidden only while the builder works", async () => { const box = () => wc().executeJavaScript(`getComputedStyle(document.querySelector("nextjs-portal")).display`); working = true; const off = await until(async () => (await box()) === "none"); working = false; return off && until(async () => (await box()) !== "none"); });
  await check("hidden, and it is let go of", async () => { await p.show("a1", null); return !views()[0].getVisible() && calls.at(-1) === "close a1"; });
  await check("back in view it is the same page", async () => { const n = asked.length; await p.show("a1", rect); return views()[0].getVisible() && asked.length === n; });
  await check("loaded anew when its computer was started since", async () => { await p.show("a1", null); started = true; const n = asked.length; await p.show("a1", rect); started = false; return until(() => asked.length > n); });
  await check("a refused code is said, and the view stays away", async () => { await p.show("a1", null); code = "bad"; const said = await p.show("b2", rect).then(() => "", (e) => e.message); return said === "The preview could not be opened." && !views().at(-1).getVisible(); });
  await check("tried again, it opens", async () => { code = "good"; await p.reload("b2"); return calls.includes("wake b2") && views().at(-1).getVisible() && until(() => last("b2").title === "Page /"); });
  await check("sent somewhere else at first, it says so at once", async () => { await p.show("b2", null); const t = Date.now(), said = await Promise.race([p.show("astray", rect).then(() => "", (e) => e.message), sleep(4000).then(() => "still waiting")]); await p.show("astray", null); if (said !== "The preview could not be opened.") throw new Error(said); return Date.now() - t < 2000 && !views().at(-1).getVisible() && !asked.some((a) => a.startsWith("elsewhere.")); });
  await check("its page crashed: the window hears that there is none", async () => { await p.show("b2", rect); if (!last("b2").url) return false; wc().forcefullyCrashRenderer(); return (await until(() => !last("b2").url && !last("b2").loading)) && !views().at(-1).getVisible(); });
  await check("and tried again, it is back", async () => { await p.reload("b2"); return views().at(-1).getVisible() && until(() => last("b2").title === "Page /"); });
  await check("one that would not start says why", async () => { await p.show("b2", null); broken = true; const said = await p.show("c3", rect).then(() => "", (e) => e.message); broken = false; await p.show("c3", null); return said === "It would not start."; });
  await check("at most three are kept", async () => { await p.show("d4", rect); return views().length === 3; });
  await check("each app has a session of its own", () => new Set(views().map((v) => v.webContents.session)).size === 3);
  await check("the window's own page gone, the view goes too", async () => { await win.loadURL("data:text/html,again"); return until(() => !views().some((v) => v.getVisible())); });
  for (const gap of [0, 60]) await check(`its computer asleep: out of view and back while it opens (${gap} ms apart)`, async () => {
    const id = `sleepy${gap}`; let turns = 0, second;
    waking = async () => { if (turns++) return; await p.show(id, null); await sleep(gap); second = p.show(id, rect); }; // as the window does on "waking", then "ready"
    const first = p.show(id, rect); await first; await second; waking = null;
    return !refused && inSight.has(id) && views().at(-1).getVisible() && until(() => last(id).title === "Page /");
  });
  await check("out of view when it was ready to load: it waits, and opens when back", async () => {
    waking = async () => { waking = null; await p.show("late", null); };
    const first = p.show("late", rect); await sleep(300); const early = asked.some((a) => a.startsWith("late--"));
    await p.show("late", rect); await first; return !early && !refused && views().at(-1).getVisible();
  });
  await check("all closed, none left", async () => { p.closeAll(); return views().length === 0; });

  console.log(`${passed} passed, ${failed} failed`);
  server.close(); win.destroy();
  try { fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* Electron still writes there: the system clears it */ }
  app.exit(failed ? 1 : 0);
});
