import {
  CHROME_STABLE_MAJOR,
  ENGINE,
  ENGINE_CHECK_SH,
  ENGINE_INSTALL_SH,
  ENGINE_PROCESS,
  ENGINE_PY,
  ENGINE_VERSION_SH,
  PROFILE_NAME,
  WINDOW_CLASSES,
} from "./browser-engine";
import { randomInt } from "node:crypto";
import { MEASURE_PY } from "./browser-measure";
import { splitId, type Machine } from "./providers";
import { anyApi } from "convex/server";
import { convexClient, glueSecret } from "../glue";
import { withBotCheckHint } from "./bot-check";
import { noteOutcome, type ReportedOutcome } from "./browser-outcomes";
import { noteActivity, onDesktopPause, onDesktopSweep } from "./desktop";
import wordmark from "../assets/wordmark.svg?raw";
import { PRODUCT_NAME } from "../instance";

// One computer, one view per mate. On the person's desktop sandbox, every
// mate gets its own virtual display (Xvfb :10, :11, ...) running a full
// XFCE desktop, with its own browser window (a Firefox: browser-engine.ts
// says which), a terminal that mirrors the mate's shell work, its own noVNC
// stream for the owner to watch and take over, and its own Playwright
// daemon that launches and drives that browser.
// Two mates can work at once without sharing a mouse; the
// disk is shared, and so are logins: every daemon syncs its cookies
// through one jar on that disk (cookies.json), so a login done on any
// mate's screen reaches the others within seconds.
//
// The view shows what the mate is doing: a browser action raises the browser, a
// shell command raises the terminal (with the command and its output
// appended to the mate's shell log, which the terminal tails).
//
// The model reads pages as accessibility snapshots with element references
// (r12 button "Send") - the same shape the AI candidate uses - and every
// action answers with a fresh snapshot. Clicks and typing are real input
// events, so the owner sees them happen on the stream.

const MATE_DIR = "/home/user/.mate";
// Displays start well above the template's own :0.
const FIRST_DISPLAY = 10;
const VIEW_WIDTH = 1280;
const VIEW_HEIGHT = 800;
// The daemon launches the browser itself (browser-engine.ts) on a
// persistent profile per view. There is no CDP: the daemon owns the
// browser, so stopping the daemon stops the browser, and the profile on
// disk brings the logins back on the next launch. Chrome stays in the
// template for one job, rendering the wallpaper.

// Where a view's browser keeps its profile, and what its process is found
// by; the first letter is bracketed so a pattern never matches the shell
// that runs it.
const profileDir = (display: number | string) => `/home/user/.config/${PROFILE_NAME}-${display}`;
const processOf = (display: number | string) =>
  `[${ENGINE_PROCESS[0]}]${ENGINE_PROCESS.slice(1)}.*-profile ${profileDir(display)} `;

const TOKEN_HEADER = "X-Mate-Token";

/** The curl that sends a view's daemon a command, with the token it left on this machine (DAEMON_PY). */
export const curlDaemon = (display: number, seconds: number, body: string) =>
  `curl -s -m ${seconds} -X POST -H 'Content-Type: application/json' -H "${TOKEN_HEADER}: $(cat ${MATE_DIR}/daemon-${display}.token)" ` +
  `--data-binary @${body} localhost:${ports(display).daemon}/act`;

export type BrowserOp =
  | "open"
  | "snapshot"
  | "click"
  | "type"
  | "press"
  | "scroll"
  | "wait"
  | "back"
  | "tabs"
  | "switch"
  | "screenshot";

export interface MateView {
  display: number;
  daemonPort: number;
  streamUrl: string;
  // The name the wallpaper was rendered with; a rename re-renders it.
  mateName: string;
  // The browser and the daemon are up (the browser stage ran).
  browser: boolean;
  // The daemon source this view was brought up with. A newer DAEMON_PY on
  // our side means view.sh has to run again to swap the daemon out (and
  // with it the browser it launched); a healthy view of an old daemon
  // must not be reused.
  version: string;
  // The browser's major version, read once when the
  // browser stage came up, and the configuration id it makes (configId),
  // stamped on every outcome. Named for the Chrome it replaced, as the
  // profile rows (mateProfiles.chromeMajor) still are.
  chromeMajor: string;
  configId: string;
}

const ports = (display: number) => ({
  daemon: 8931 + display,
  vnc: 5900 + display,
  novnc: 6080 + display,
});

// Runs in the page: assigns data-casuro-ref to interactive elements and
// renders the visible text and controls as lines the model can act on.
const SNAPSHOT_JS = `(() => {
  const INTERACTIVE = 'a[href],button,input,textarea,select,summary,[role=button],[role=link],[role=textbox],[role=tab],[role=menuitem],[role=checkbox],[role=radio],[role=option],[role=switch],[role=combobox],[contenteditable=true]';
  const TEXTUAL = 'h1,h2,h3,h4,h5,h6,p,li,td,th,label,dt,dd,blockquote,pre,figcaption';
  window.__casuroRefSeq = window.__casuroRefSeq || 0;
  function visible(el) {
    if (!(el instanceof Element)) return false;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }
  function refOf(el) {
    if (!el.dataset.casuroRef) el.dataset.casuroRef = 'r' + (++window.__casuroRefSeq);
    return el.dataset.casuroRef;
  }
  function trim(text, max) {
    const t = (text || '').replace(/\\s+/g, ' ').trim();
    return t.length > max ? t.slice(0, max - 1) + '…' : t;
  }
  function roleOf(el) {
    const role = el.getAttribute('role');
    if (role) return role;
    const tag = el.tagName.toLowerCase();
    if (tag === 'a') return 'link';
    if (tag === 'button' || tag === 'summary') return 'button';
    if (tag === 'select') return 'select';
    if (tag === 'textarea') return 'textbox';
    if (tag === 'input') {
      const type = (el.getAttribute('type') || 'text').toLowerCase();
      if (type === 'checkbox' || type === 'radio' || type === 'submit' || type === 'button') return type;
      return 'textbox';
    }
    if (el.isContentEditable) return 'textbox';
    return tag;
  }
  function visibleText(el) {
    // textContent minus icon-font glyphs and hidden helpers: "add Create
    // arrow_drop_down" is the Create button wearing two icons.
    let out = '';
    const walk = (n) => {
      if (n.nodeType === 3) { out += n.nodeValue; return; }
      if (n.nodeType !== 1) return;
      if (n.getAttribute('aria-hidden') === 'true') return;
      const cls = (n.getAttribute('class') || '') + ' ' + (n.getAttribute('style') || '');
      if (/material-icons|material-symbols|icon-font|google-symbols|Material Icons|Material Symbols/i.test(cls)) return;
      for (const c of n.childNodes) walk(c);
    };
    walk(el);
    return out;
  }
  function nameOf(el) {
    let label = el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('alt');
    if (!label && el.id) {
      const lab = document.querySelector('label[for="' + el.id + '"]');
      if (lab) label = lab.textContent;
    }
    if (!label && el.tagName === 'INPUT' && el.name) label = el.name;
    return trim(label || visibleText(el) || el.textContent, 80);
  }
  const lines = [];
  let textCount = 0;
  const nodes = document.body ? document.body.querySelectorAll(INTERACTIVE + ',' + TEXTUAL) : [];
  for (let i = 0; i < nodes.length && lines.length < 320; i++) {
    const el = nodes[i];
    if (!visible(el)) continue;
    if (el.matches(INTERACTIVE)) {
      const role = roleOf(el);
      let line = refOf(el) + ' ' + role + ' "' + nameOf(el) + '"';
      if (role === 'textbox' || role === 'select' || role === 'combobox') {
        line += ' value="' + trim(el.value !== undefined ? el.value : el.textContent, 60) + '"';
      }
      if (role === 'checkbox' || role === 'radio' || role === 'switch') {
        line += (el.checked || el.getAttribute('aria-checked') === 'true') ? ' [checked]' : ' [unchecked]';
      }
      if (el.disabled || el.getAttribute('aria-disabled') === 'true') line += ' [disabled]';
      if (el.getAttribute('aria-selected') === 'true' || el.getAttribute('aria-current')) line += ' [selected]';
      if (role === 'link' && el.href && !el.href.startsWith('javascript:')) line += ' -> ' + trim(el.getAttribute('href'), 80);
      lines.push(line);
    } else if (textCount < 180) {
      if (el.querySelector(INTERACTIVE) && trim(el.textContent, 400).length < 120) continue;
      const text = trim(el.textContent, 240);
      if (!text) continue;
      lines.push((el.tagName[0] === 'H' ? '# ' : '- ') + text);
      textCount++;
    }
  }
  const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
  const head = 'page: ' + trim(document.title, 70) + ' · ' + trim(location.href, 120) + ' · scroll ' + Math.round(window.scrollY) + '/' + Math.round(maxScroll);
  if (lines.length >= 320) lines.push('… (snapshot truncated; scroll or look at a specific area)');
  return head + '\\n' + lines.join('\\n');
})()`;

// The daemon: Playwright's sync API, a single-threaded HTTP server on
// localhost (argv: display number, listen port, cookie jar path, identity
// path). The host reaches it with curl through the sandbox's exec, so
// nothing is exposed outside the sandbox.
//
// The pages it opens run on the same machine, so they can reach localhost
// too. A command is taken only with this daemon's own token, which it makes
// as it starts and leaves in a file only this machine's user can read
// (curlDaemon), as JSON, addressed to localhost, and never from a page
// (a browser names the page in Origin).
//
// Cookie sharing: every few seconds, and around every action, the daemon
// diffs its Chrome's cookies against what it last saw, writes the changes
// into the jar (stamped), and applies the jar's newer entries from other
// mates. The first sync after start only imports, so a fresh browser never
// overwrites a login another mate already holds. A cookie gone since the
// last sync (a logout, a site clearing its data) is written as a
// tombstone, and the other daemons delete it too, so signing out on one
// mate's screen signs out all of them. A tombstone keeps a null "c" so a
// daemon of an older version, still running until its next use, skips it.
export const DAEMON_PY = `import base64, fcntl, hmac, json, os, secrets, subprocess, sys, time
from urllib.parse import urlsplit
from http.server import BaseHTTPRequestHandler, HTTPServer
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
SNAPSHOT_JS = open(os.path.join(HERE, "snapshot.js")).read()
N = int(sys.argv[1]) if len(sys.argv) > 1 else 0   # the view's display number; DISPLAY is set
PORT = int(sys.argv[2]) if len(sys.argv) > 2 else 0
JAR = sys.argv[3] if len(sys.argv) > 3 else ""
IDENTITY = sys.argv[4] if len(sys.argv) > 4 else ""   # what the engine keeps between launches, JSON, if it keeps anything
PROFILE = "/home/user/.config/${PROFILE_NAME}-%d" % N
TOKEN_FILE = os.path.join(HERE, "daemon-%d.token" % N)
TOKEN = secrets.token_urlsafe(32)
SYNC_EVERY = 5.0
# Where a launch says it is, when ${PRODUCT_NAME} has nothing of the owner's
# (homeForAgent says the same).
DEFAULT_HOME = {"timezone": "America/Los_Angeles", "languages": ["en-US", "en"]}

${ENGINE_PY}
class S:
    pw = None
    context = None
    closed = True
    launched = False   # a launch request arrived; before it, no browser
    home = None        # the owner's timezone and languages
    page = None
    known = None       # own cookies as of the last sync, by key
    imported_ts = 0.0  # jar entries newer than this get applied
    last_sync = 0.0
    responses = {}     # each page's last main-frame response: (url, status, headers)

# Every page's main-frame response, for the outcome of a navigation.
def watch(p):
    def on_response(r):
        try:
            if r.request.is_navigation_request() and r.frame == p.main_frame:
                S.responses[p] = (r.url, r.status, r.headers)
        except Exception:
            pass
    p.on("response", on_response)
    p.on("close", lambda: S.responses.pop(p, None))

def on_page(p):
    watch(p)
    S.page = p

def connect():
    # Where a launch spends its time, reported with the launch so the host
    # can log it: the options, and the browser itself.
    t0 = time.time()
    S.pw = sync_playwright().start()
    opts = prepare_launch(S.home)
    t1 = time.time()
    S.context = open_browser(S.pw, opts)
    S.timing = {"options_ms": int((t1 - t0) * 1000), "browser_ms": int((time.time() - t1) * 1000)}
    S.closed = False
    S.context.on("close", lambda c: setattr(S, "closed", True))
    S.context.on("page", on_page)
    for p in S.context.pages:
        watch(p)
    S.page = S.context.pages[-1] if S.context.pages else S.context.new_page()

def connected():
    return S.context is not None and not S.closed

# The launch request: the owner's home. A browser already up on the same
# home is kept; another relaunches it.
def launch(a):
    home = a.get("home") or None
    if S.launched and connected() and home == S.home:
        return ""
    if connected():
        try:
            S.context.close()
        except Exception:
            pass
    S.home = home
    S.launched = True
    ensure_connected()
    timing = dict(getattr(S, "timing", None) or {})
    return json.dumps({"timing": timing})

# The browser can go away under us (a crash, or a shell command that killed
# it); this launches it again on the same profile.
def ensure_connected():
    if connected():
        return
    try:
        if S.pw is not None:
            S.pw.stop()
    except Exception:
        pass
    S.pw = S.context = S.page = None
    S.closed = True
    S.known = None
    connect()

def ckey(c):
    return "%s|%s|%s" % (c.get("name"), c.get("domain"), c.get("path"))

def sync_cookies():
    S.last_sync = time.time()
    try:
        mine = {ckey(c): c for c in S.context.cookies()}
    except Exception:
        return
    first = S.known is None
    changed = {} if first else {k: c for k, c in mine.items() if S.known.get(k) != c}
    gone = [] if first else [k for k in S.known if k not in mine]
    now = time.time()
    os.makedirs(os.path.dirname(JAR), exist_ok=True)
    with open(JAR, "a+") as f:
        fcntl.flock(f, fcntl.LOCK_EX)
        f.seek(0)
        try:
            jar = json.load(f)
        except Exception:
            jar = {}
        for k, c in changed.items():
            jar[k] = {"c": c, "ts": now}
        for k in gone:
            jar[k] = {"c": None, "deleted": True, "ts": now}
        newer = {k: v for k, v in jar.items() if v["ts"] > S.imported_ts and k not in changed and k not in gone}
        incoming = [v["c"] for k, v in newer.items() if v.get("c") and mine.get(k) != v["c"]]
        dropped = [mine[k] for k, v in newer.items() if v.get("deleted") and k in mine]
        if changed or gone:
            f.seek(0)
            f.truncate()
            json.dump(jar, f)
        fcntl.flock(f, fcntl.LOCK_UN)
    for c in incoming:
        try:
            S.context.add_cookies([c])
        except Exception:
            pass
    for c in dropped:
        try:
            S.context.clear_cookies(name=c["name"], domain=c["domain"], path=c["path"])
        except Exception:
            pass
    S.imported_ts = now
    try:
        S.known = {ckey(c): c for c in S.context.cookies()}
    except Exception:
        S.known = mine

def current():
    pages = S.context.pages
    if S.page is None or S.page.is_closed():
        S.page = pages[-1] if pages else S.context.new_page()
    return S.page

def settle(page, ms=500, min_ms=0):
    # Wait for the page to stop changing, not for a fixed time: two
    # snapshots in a row that agree, polled every 120ms, capped at ms.
    # A click that changes nothing settles in one poll; a page still
    # loading gets the full cap. The fixed sleep this replaces was most
    # of every action's cost (700 of ~800ms per click).
    #
    # min_ms is for typing: a suggestion list arrives from the network
    # a few hundred ms after the keystrokes, and two quiet frames before
    # it lands are not a settled page. Stability only counts after it.
    try:
        page.wait_for_load_state("domcontentloaded", timeout=3000)
    except Exception:
        pass
    start = time.time()
    deadline = start + max(0.2, ms / 1000.0)
    last = None
    while True:
        time.sleep(0.12)
        try:
            now_snap = page.evaluate(SNAPSHOT_JS)
        except Exception:
            now_snap = None
        settled = now_snap is not None and now_snap == last
        last = now_snap
        if settled and time.time() - start >= min_ms / 1000.0:
            return
        if time.time() >= deadline:
            return

def snapshot(page):
    try:
        return page.evaluate(SNAPSHOT_JS)
    except Exception:
        settle(page, 800)
        return page.evaluate(SNAPSHOT_JS)

def loc(page, ref):
    l = page.locator('[data-casuro-ref="%s"]' % ref).first
    if l.count() == 0:
        raise Exception("No element %s on the page now; take a fresh look first" % ref)
    return l

# What a page the mate reached shows a bot classifier (the host's
# bot-check.ts): its host, never the path; the main frame's status and
# headers; the frames on it as host and first path segment (an invisible
# reCAPTCHA rides on ordinary pages and is left out); and the top of its
# text, read on the host for markers and never stored. "#px-captcha" heads
# the text when HUMAN's widget is on the page.
OUTCOME_JS = """() => {
  const nl = String.fromCharCode(10);
  const text = (document.body ? document.body.innerText : '').split(nl).map((l) => l.trim()).filter(Boolean).slice(0, 40).join(nl).slice(0, 2000);
  return (document.getElementById('px-captcha') ? '#px-captcha' + nl : '') + text;
}"""

def without_fragment(url):
    return (url or "").split("#", 1)[0]

def outcome(page):
    host = urlsplit(page.url).hostname or ""
    resp = S.responses.get(page)
    same = resp is not None and urlsplit(resp[0]).hostname == host
    frames = set()
    for f in page.frames:
        if "size=invisible" in f.url:
            continue
        parts = urlsplit(f.url)
        if parts.hostname:
            first = parts.path.strip("/").split("/", 1)[0]
            frames.add(parts.hostname + ("/" + first if first else ""))
    try:
        title = page.title()
    except Exception:
        title = ""
    try:
        text = page.evaluate(OUTCOME_JS)
    except Exception:
        text = ""
    return {"domain": host, "status": resp[1] if same else None, "headers": resp[2] if same else {},
            "frameHosts": sorted(frames), "title": title, "textHead": text}

def raise_browser():
    for cls in ${JSON.stringify(WINDOW_CLASSES)}:
        try:
            subprocess.Popen(["xdotool", "search", "--onlyvisible", "--class", cls, "windowactivate"],
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        except Exception:
            pass

${MEASURE_PY}
def act(op, a):
    if op == "measure":
        return measure(a)
    page = current()
    if op not in ("snapshot", "tabs"):
        raise_browser()
    if op == "open":
        url = str(a.get("url", "")).strip()
        if not url.startswith("http"):
            url = "https://" + url
        page.bring_to_front()
        page.goto(url, wait_until="domcontentloaded", timeout=45000)
        settle(page, 1500)
        return snapshot(page)
    if op == "snapshot":
        return snapshot(page)
    if op == "screenshot":
        # The page as the owner would see it, small enough to send as a
        # photo: base64 JPEG of the viewport.
        return base64.b64encode(page.screenshot(type="jpeg", quality=80)).decode("ascii")
    if op == "wait":
        time.sleep(min(20000, max(0, int(a.get("ms", 1000)))) / 1000.0)
        return snapshot(current())
    if op == "back":
        page.go_back(wait_until="domcontentloaded", timeout=30000)
        settle(page)
        return snapshot(page)
    if op == "tabs":
        return "\\n".join("%d: %s - %s" % (i, p.title()[:60], p.url) for i, p in enumerate(S.context.pages))
    if op == "switch":
        S.page = S.context.pages[int(a.get("index", 0))]
        S.page.bring_to_front()
        return snapshot(S.page)
    if op == "scroll":
        if a.get("ref"):
            loc(page, a["ref"]).scroll_into_view_if_needed(timeout=5000)
        else:
            vs = page.viewport_size
            dy = (vs["height"] if vs else 700) * 0.8
            page.mouse.wheel(0, dy if a.get("direction", "down") == "down" else -dy)
        settle(page, 500)
        return snapshot(page)
    if op == "click":
        l = loc(page, a["ref"])
        l.scroll_into_view_if_needed(timeout=5000)
        before = len(S.context.pages)
        l.click(timeout=8000)
        settle(page, 900)
        if len(S.context.pages) > before:
            S.page = S.context.pages[-1]
            S.page.bring_to_front()
        return snapshot(current())
    if op == "type":
        l = loc(page, a["ref"])
        l.scroll_into_view_if_needed(timeout=5000)
        l.click(timeout=8000)
        text = str(a.get("text", ""))
        try:
            l.fill(text, timeout=8000)
        except Exception:
            page.keyboard.press("Control+A")
            page.keyboard.type(text)
        if a.get("submit"):
            page.keyboard.press("Enter")
        settle(page, 1200, min_ms=450)
        return snapshot(current())
    if op == "press":
        key = str(a.get("key", "Enter"))
        if a.get("ref"):
            loc(page, a["ref"]).press(key, timeout=8000)
        else:
            page.keyboard.press(key)
        settle(page, 900, min_ms=300)
        return snapshot(current())
    raise Exception("Unknown browser op " + str(op))

def keep_token():
    new = TOKEN_FILE + ".new"
    if os.path.exists(new):
        os.remove(new)
    with os.fdopen(os.open(new, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as f:
        f.write(TOKEN)
    os.replace(new, TOKEN_FILE)

class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass
    def _send(self, code, obj):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)
    def _local(self):
        # A name a page's own site was pointed at this machine by is not ours.
        return self.headers.get("Host") in ("localhost:%d" % PORT, "127.0.0.1:%d" % PORT)
    def _refusal(self):
        if not self._local() or self.headers.get("Origin") is not None:
            return 403, "Not from here"
        if (self.headers.get("Content-Type") or "").split(";")[0].strip().lower() != "application/json":
            return 415, "Send JSON"
        if not hmac.compare_digest((self.headers.get("${TOKEN_HEADER}") or "").encode(), TOKEN.encode()):
            return 403, "Wrong token"
        return None
    def do_GET(self):
        if self.path == "/health" and self._local():
            alive = connected()
            # "up": the daemon listens; "ok": the browser was launched and lives.
            return self._send(200, {"up": True, "ok": alive and S.launched, "pages": len(S.context.pages) if alive else 0})
        self._send(404, {"ok": False})
    def do_POST(self):
        refused = self._refusal()
        if refused:
            return self._send(refused[0], {"ok": False, "error": refused[1]})
        n = int(self.headers.get("Content-Length", "0"))
        req = json.loads(self.rfile.read(n) or b"{}")
        op = req.get("op")
        before = None
        if op == "launch":
            try:
                return self._send(200, {"ok": True, "output": launch(req.get("args") or {})})
            except Exception as e:
                return self._send(200, {"ok": False, "error": str(e)[:700]})
        if not S.launched:
            return self._send(200, {"ok": False, "error": "The browser has not been launched"})
        try:
            try:
                ensure_connected()
                sync_cookies()
                before = without_fragment(current().url)
                out = act(req.get("op"), req.get("args") or {})
            except Exception as e:
                # A browser that died mid-action: re-attach once and retry.
                if "closed" not in str(e).lower() or connected():
                    raise
                ensure_connected()
                out = act(req.get("op"), req.get("args") or {})
            sync_cookies()
            reply = {"ok": True, "output": out}
            # Every open, and any other action that took the page somewhere
            # else, reports what it reached.
            if op == "open" or (op not in ("snapshot", "tabs", "switch", "screenshot") and without_fragment(current().url) != before):
                try:
                    reply["outcome"] = outcome(current())
                except Exception:
                    pass
            self._send(200, reply)
        except Exception as e:
            reply = {"ok": False, "error": str(e)[:700]}
            if op == "open":
                url = str((req.get("args") or {}).get("url", "")).strip()
                host = urlsplit(url if url.startswith("http") else "https://" + url).hostname or ""
                reply["outcome"] = {"domain": host, "failed": True}
            self._send(200, reply)

# The browser comes up on the launch request.
# (Imported rather than run, by tests/mate-identity.test.mjs, it only defines.)
if __name__ == "__main__":
    server = HTTPServer(("127.0.0.1", PORT), Handler)
    # Once the port is this daemon's, and before it answers anything.
    keep_token()
    server.timeout = 1.0
    while True:
        server.handle_request()
        if time.time() - S.last_sync > SYNC_EVERY and connected():
            sync_cookies()
`;

// The desktop wallpaper: Casuro's, with the mate's name in the corner so
// the owner always knows whose screen they are looking at. This page is
// rendered once, without a name, by headless Chrome when the template is
// built (RENDER_WALLPAPER_SH); view.sh draws the name onto a copy of it
// (WALLPAPER_NAME_PY) and sets that on the XFCE desktop, so bringing a view
// up starts no Chrome.
const WALLPAPER_HTML = `<!doctype html>
<html><head><meta charset="utf-8"><style>
  html, body { margin: 0; width: ${VIEW_WIDTH}px; height: ${VIEW_HEIGHT}px; overflow: hidden; background: #10121A; }
  body { position: relative; font-family: "Funnel Sans", "DejaVu Sans", sans-serif; }
  .glow { position: absolute; inset: 0; background: radial-gradient(62% 58% at 50% 44%, #262b37 0%, #181b23 52%, #10121A 100%); }
  .grid { position: absolute; inset: 0; opacity: .5;
    background-image: linear-gradient(rgba(255,255,255,.045) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,.045) 1px, transparent 1px);
    background-size: 64px 64px; }
  .mark { position: absolute; left: 50%; top: 50%; width: 330px; transform: translate(-50%, -58%); opacity: .34; }
  .mark svg { width: 100%; height: auto; display: block; }
</style></head>
<body>
  <div class="glow"></div><div class="grid"></div>
  <div class="mark">${wordmark}</div>
</body></html>
`;

// The wallpaper without a name, where the template keeps it.
const WALLPAPER_BASE = `${MATE_DIR}/wallpaper.png`;

// Renders WALLPAPER_HTML to WALLPAPER_BASE: run by
// scripts/build-images.ts, and by ensureToolkit on a computer
// from a template built before it (two at once each in their own folder).
export const RENDER_WALLPAPER_SH =
  `mkdir -p ${MATE_DIR} && W=$(mktemp -d ${MATE_DIR}/wallpaper.XXXXXX) && echo ${Buffer.from(WALLPAPER_HTML).toString("base64")} | base64 -d > $W/wallpaper.html && ` +
  `timeout 60 google-chrome --headless=new --disable-gpu --hide-scrollbars --no-first-run --user-data-dir=$W/chrome ` +
  `--window-size=${VIEW_WIDTH},${VIEW_HEIGHT} --screenshot=$W/wallpaper.png file://$W/wallpaper.html > /dev/null 2>&1; ` +
  `test -s $W/wallpaper.png && mv $W/wallpaper.png ${WALLPAPER_BASE}; R=$?; rm -rf $W; exit $R`;

// Draws the mate's name onto the wallpaper (argv: name, base, out) with
// Cairo and Pango, which the desktop has for GTK, the way the page drew it
// as text: the bottom left corner, 40px in and 72px up, 15px uppercase
// letters spaced .34em apart, white at 46%, in the face Chrome picks for
// Funnel Sans here.
const WALLPAPER_NAME_PY = `import os, sys, cairo, gi
gi.require_version("Pango", "1.0")
gi.require_version("PangoCairo", "1.0")
from gi.repository import Pango, PangoCairo
name, base, out = sys.argv[1:4]
surface = cairo.ImageSurface.create_from_png(base)
cr = cairo.Context(surface)
layout = PangoCairo.create_layout(cr)
font = Pango.FontDescription.from_string("Funnel Sans, DejaVu Sans Medium")
font.set_absolute_size(15 * Pango.SCALE)
layout.set_font_description(font)
attrs = Pango.AttrList()
attrs.insert(Pango.attr_letter_spacing_new(int(15 * 0.34 * Pango.SCALE)))
layout.set_attributes(attrs)
layout.set_text(name.upper(), -1)
height = layout.get_pixel_extents()[1].height
cr.move_to(40, ${VIEW_HEIGHT} - 72 - height)
cr.set_source_rgba(1, 1, 1, 0.46)
PangoCairo.show_layout(cr, layout)
surface.write_to_png(out + ".tmp")
os.replace(out + ".tmp", out)
`;

// Brings one mate's view up, idempotently, in a single exec: its display
// number (allocated once per mate and remembered on disk, so a resumed
// sandbox keeps the same view), Xvfb, the XFCE desktop with its wallpaper,
// the shell terminal (minimized until a command runs), x11vnc (password
// remembered on disk for the same reason), and the noVNC proxy. With
// "browser" as the fifth argument it also brings up the daemon, which
// launches the browser on its own profile; without it the screen is a
// plain desktop until the mate's first browser action. The third argument
// stamps the daemon's source, retiring an older daemon and its browser.
// Prints "<display> <password>" on success.
const VIEW_SH = `#!/bin/bash
set -u
MATEID="$1"; NEWPW="$2"; VERSION="$3"; MATENAME="$4"; STAGE="\${5:-desktop}"; MATE=${MATE_DIR}
mkdir -p $MATE

# Display allocation, under a lock: one number per mate, forever.
exec 9>$MATE/views.lock; flock 9
N=$(python3 - "$MATEID" <<'PY'
import json, sys
import base64
path = "${MATE_DIR}/views.json"
try:
    views = json.load(open(path))
except Exception:
    views = {}
mate = sys.argv[1]
if mate not in views:
    used = set(views.values())
    n = ${FIRST_DISPLAY}
    while n in used:
        n += 1
    views[mate] = n
    json.dump(views, open(path, "w"))
print(views[mate])
PY
)
exec 9>&-

D=":$N"; DAEMON=$((8931+N)); VNC=$((5900+N)); NOVNC=$((6080+N))
export DISPLAY=$D
# A fresh session bus per display, so each XFCE session is its own.
unset DBUS_SESSION_BUS_ADDRESS

if [ -f $MATE/vnc-$N.pw ]; then PW=$(cat $MATE/vnc-$N.pw); else PW="$NEWPW"; echo -n "$PW" > $MATE/vnc-$N.pw; fi

if ! pgrep -f "Xvfb $D " >/dev/null; then
  rm -f /tmp/.X$N-lock
  nohup Xvfb $D -ac -screen 0 ${VIEW_WIDTH}x${VIEW_HEIGHT}x24 -dpi 96 -nolisten tcp > $MATE/xvfb-$N.log 2>&1 &
  for i in $(seq 1 50); do xdpyinfo -display $D >/dev/null 2>&1 && break; sleep 0.1; done
fi

# The desktop itself (the same session the template runs on :0).
has_wm() { xprop -display $D -root _NET_SUPPORTING_WM_CHECK 2>/dev/null | grep -q "window id"; }
if ! has_wm; then
  nohup startxfce4 > $MATE/xfce-$N.log 2>&1 &
  for i in $(seq 1 60); do has_wm && break; sleep 0.5; done
fi
has_wm || { echo "DESKTOP_FAILED"; tail -5 $MATE/xfce-$N.log; exit 1; }

# The wallpaper with the mate's name on it, drawn again when the name
# changes, and set on this display's desktop through its own session bus
# (each XFCE session has one; read it off the session process).
if [ "$(cat $MATE/wallpaper-$N.name 2>/dev/null)" != "$MATENAME" ] || [ ! -s $MATE/wallpaper-$N.png ]; then
  python3 $MATE/wallpaper-name.py "$MATENAME" ${WALLPAPER_BASE} $MATE/wallpaper-$N.png > $MATE/wallpaper-$N.log 2>&1 \\
    && echo -n "$MATENAME" > $MATE/wallpaper-$N.name
fi
if [ -s $MATE/wallpaper-$N.png ]; then
  SESSION_PID=""
  for p in $(pgrep -x xfce4-session); do
    if tr '\\0' '\\n' < /proc/$p/environ 2>/dev/null | grep -qx "DISPLAY=$D"; then SESSION_PID=$p; break; fi
  done
  if [ -n "$SESSION_PID" ]; then
    export DBUS_SESSION_BUS_ADDRESS=$(tr '\\0' '\\n' < /proc/$SESSION_PID/environ | grep ^DBUS_SESSION_BUS_ADDRESS= | cut -d= -f2-)
    PROPS=$(xfconf-query -c xfce4-desktop -l 2>/dev/null | grep -E '/last-image$' || true)
    [ -z "$PROPS" ] && PROPS="/backdrop/screen0/monitor0/workspace0/last-image /backdrop/screen0/monitorscreen/workspace0/last-image"
    for prop in $PROPS; do
      xfconf-query -c xfce4-desktop -p "$prop" -n -t string -s "$MATE/wallpaper-$N.png" 2>/dev/null || true
      xfconf-query -c xfce4-desktop -p "\${prop%/last-image}/image-style" -n -t int -s 5 2>/dev/null || true
    done
  fi
fi

# The terminal that shows the mate's shell work (the host appends every
# command and its output to the log it tails). Minimized until then.
touch $MATE/shell-$N.log
if ! pgrep -f "tail -n 40 -f $MATE/shell-$N.log" >/dev/null; then
  nohup xfce4-terminal --title="Shell" --hide-menubar --geometry=120x30+60+50 --minimize \\
    -e "tail -n 40 -f $MATE/shell-$N.log" > /dev/null 2>&1 &
fi

# The VNC desktop name is what noVNC's "Connected to ..." toast shows:
# the mate's name. A rename restarts x11vnc (the viewer reconnects).
if [ "$(cat $MATE/vnc-$N.desktop 2>/dev/null)" != "$MATENAME" ]; then
  pkill -f "x11vnc.*-rfbport $VNC" 2>/dev/null
  echo -n "$MATENAME" > $MATE/vnc-$N.desktop
fi
if ! pgrep -f "x11vnc.*-rfbport $VNC" >/dev/null; then
  x11vnc -storepasswd "$PW" $MATE/vnc-$N.pass >/dev/null 2>&1
  x11vnc -bg -display $D -forever -shared -rfbport $VNC -rfbauth $MATE/vnc-$N.pass \\
    -desktop "$MATENAME" -o $MATE/x11vnc-$N.log >/dev/null 2>&1
fi

# The whole "cd && proxy" list is what runs in the background: a shell
# that lives as long as the proxy, so it must not hold this script's
# output open too, or the command that ran view.sh never ends.
if ! pgrep -f "novnc_proxy.*--listen $NOVNC" >/dev/null; then
  (cd /opt/noVNC/utils && nohup ./novnc_proxy --vnc localhost:$VNC --listen $NOVNC --web /opt/noVNC > $MATE/novnc-$N.log 2>&1 &) > /dev/null 2>&1
fi

if [ "$STAGE" != "browser" ]; then echo "$N $PW"; exit 0; fi

# --- the browser stage: the daemon and, through it, the browser, on the
# first browser action (and on the first one after the idle sweep stopped
# them). Stamped as used first, under the view's lock, so the sweep never
# stops a browser this stage is bringing up.
(flock -w 20 8; touch $MATE/used-$N) 8>$MATE/view-$N.lock
# A daemon from an older browser.py keeps running its old code; the
# version stamp retires it (and the browser it launched) so an upgrade
# takes effect on the next use. The pattern names this view's daemon only:
# "browser.py 1 " does not match "browser.py 10 ".
if [ "$(cat $MATE/daemon-$N.version 2>/dev/null)" != "$VERSION" ]; then
  pkill -f "browser.py $N " 2>/dev/null
  echo -n "$VERSION" > $MATE/daemon-$N.version
fi
# The daemon listens; the browser comes up on the launch request the host
# sends next.
if ! curl -s -m 2 localhost:$DAEMON/health | grep -q '"up": true'; then
  pkill -f "browser.py $N " 2>/dev/null
  pkill -TERM -f "${processOf("$N")}" 2>/dev/null
  nohup python3 $MATE/browser.py $N $DAEMON $MATE/cookies.json $MATE/identity.json > $MATE/browser-$N.log 2>&1 &
  for i in $(seq 1 60); do curl -s -m 1 localhost:$DAEMON/health | grep -q '"up": true' && break; sleep 0.5; done
fi
curl -s -m 2 localhost:$DAEMON/health | grep -q '"up": true' || { echo "DAEMON_FAILED"; tail -6 $MATE/browser-$N.log; exit 1; }
echo "$N $PW"
`;

// `ok` is a zero exit. `exited` says the command ran to an exit at all: a
// non-zero exit comes back as an error carrying its exit code, while a
// command that hit its timeout (or never reached the sandbox) carries none.
// On a starved machine the two look alike to `ok`, and only one of them
// means the thing checked for is missing.
async function run(
  sandbox: Machine,
  cmd: string,
  timeoutMs = 30_000
): Promise<{ ok: boolean; exited: boolean; out: string }> {
  try {
    const r = await sandbox.commands.run(cmd, { timeoutMs });
    return { ok: r.exitCode === 0, exited: true, out: `${r.stdout}${r.stderr}` };
  } catch (error) {
    const e = error as { exitCode?: unknown; stdout?: string; stderr?: string; message?: string };
    return {
      ok: false,
      exited: typeof e.exitCode === "number",
      out: `${e.stdout ?? ""}${e.stderr ?? ""}${e.message ?? ""}`,
    };
  }
}

// What the browser tool answers when the computer is too loaded to run a
// short check in time. Phrased for the mate's owner: nothing is broken.
export const BUSY_MESSAGE = "The mate's computer is busy and did not answer in time; try again in a moment.";

// A check whose answer decides an install: true when it exited zero, false
// when it exited non-zero (the thing is missing), and a throw when it never
// answered, because installing on a machine that cannot run `python3 -c` in
// 30 seconds only times out too.
async function check(sandbox: Machine, cmd: string): Promise<boolean> {
  const r = await run(sandbox, cmd);
  if (!r.exited) throw new Error(BUSY_MESSAGE);
  return r.ok;
}

// Views this process has brought up, by "<sandboxId>:<mateId>". Re-verified
// with a health check on use; dropped when an action fails to reach one.
const views = new Map<string, MateView>();

// Desktop-only bring-ups, by the same key: when each began, when its
// desktop was up, and what its restore and desktop stage took. The browser
// stage that follows within BRING_UP_FOLLOWS_MS (a mate's first browser
// action shows the screen, then brings the browser up) logs the view's
// start-up from there.
const bringUps = new Map<string, { start: number; upAt: number; restoreMs: number; desktopMs: number }>();
const BRING_UP_FOLLOWS_MS = 60_000;

// The desktop is up when its VNC server is; the browser when the daemon
// answers (which it only does with a live browser behind it). A check made
// for a browser action also stamps the view as used, under the view's
// lock, before asking the daemon: the idle sweep reads the same stamp
// under the same lock, so it either stopped this browser first (and the
// daemon does not answer here, which brings the browser stage back) or
// sees the fresh stamp and leaves it alone.
async function healthy(
  sandbox: Machine,
  view: MateView,
  browser: boolean,
  use = false
): Promise<boolean> {
  if (!browser) {
    return (await run(sandbox, `pgrep -f "x11vnc.*-rfbport ${ports(view.display).vnc}"`)).ok;
  }
  const r = await run(
    sandbox,
    `${use ? `${stampUse(view.display)}; ` : ""}curl -s -m 2 localhost:${view.daemonPort}/health`
  );
  return r.ok && r.out.includes('"ok": true');
}

// Marks a view's browser as used now: the file the idle sweep reads.
const stampUse = (display: number | string) =>
  `(flock -w 20 8; touch ${MATE_DIR}/used-${display}) 8>${MATE_DIR}/view-${display}.lock`;

// The sandbox-wide pieces: Playwright (once per desktop; the wheel bundles
// its driver), the browser, Xvfb and zstd if the template
// lacks them, and the scripts. Only a check that ran and
// said no leads to an install; one that did not answer is a busy computer.
export async function ensureToolkit(sandbox: Machine): Promise<void> {
  if (!(await check(sandbox, `python3 -c "import playwright.sync_api"`))) {
    const install = await run(
      sandbox,
      `pip3 install --user --quiet --disable-pip-version-check playwright`,
      240_000
    );
    if (!install.ok) throw new Error(`Could not install Playwright: ${install.out.trim().slice(-300)}`);
  }
  if (!(await check(sandbox, `which Xvfb xdpyinfo`))) {
    const install = await run(sandbox, `sudo apt-get install -y -qq xvfb x11-utils`, 240_000);
    if (!install.ok) throw new Error(`Could not install Xvfb: ${install.out.trim().slice(-300)}`);
  }
  // zstd for the profile backups; desktops from a template built before it
  // was added lack it (and the package lists, hence the update).
  if (!(await check(sandbox, `which zstd`))) {
    const install = await run(sandbox, `sudo apt-get update -qq && sudo apt-get install -y -qq zstd`, 240_000);
    if (!install.ok) throw new Error(`Could not install zstd: ${install.out.trim().slice(-300)}`);
  }
  // The browser (the template carries it; a computer built before it
  // fetches it once, which takes a minute or so).
  if (!(await check(sandbox, ENGINE_CHECK_SH))) {
    const install = await run(
      sandbox,
      `sudo apt-get install -y -qq --no-install-recommends libgtk-3-0 libdbus-glib-1-2 libasound2 libx11-xcb1 >/dev/null 2>&1; ` +
        `${ENGINE_INSTALL_SH} >/dev/null 2>&1 && ${ENGINE_CHECK_SH}`,
      15 * 60_000
    );
    if (!install.ok) throw new Error(`Could not install the browser: ${install.out.trim().slice(-300)}`);
  }
  // The wallpaper without a name (the template renders it; a computer
  // built before that renders it once here).
  if (!(await check(sandbox, `test -s ${WALLPAPER_BASE}`))) {
    const render = await run(sandbox, RENDER_WALLPAPER_SH, 90_000);
    if (!render.ok) console.error(`[desktop] ${new Date().toISOString()} ${sandbox.sandboxId} could not render the wallpaper: ${render.out.trim().slice(-200)}`);
  }
  await sandbox.files.makeDir(MATE_DIR);
  await sandbox.files.write(`${MATE_DIR}/snapshot.js`, SNAPSHOT_JS);
  await sandbox.files.write(`${MATE_DIR}/browser.py`, DAEMON_PY);
  await sandbox.files.write(`${MATE_DIR}/view.sh`, VIEW_SH);
  await sandbox.files.write(`${MATE_DIR}/wallpaper-name.py`, WALLPAPER_NAME_PY);
}

// A short stamp (djb2) of the daemon's source, so view.sh can retire a
// daemon that runs an older version. The daemon owns the browser, so the
// upgrade closes the mate's tabs; the profile keeps its logins.
function stamp(source: string): string {
  let h = 5381;
  for (let i = 0; i < source.length; i++) h = ((h * 33) ^ source.charCodeAt(i)) >>> 0;
  return h.toString(16);
}

function daemonVersion(): string {
  return stamp(DAEMON_PY);
}

/**
 * The browser configuration a page was met with, as one short id: the
 * provider the desktop is at, the browser's major version, the screen,
 * and the engine driving it.
 * Stamped on every outcome row, so a change to any of them starts a new
 * series.
 */
export function configId(
  chromeMajor: string,
  provider: string
): string {
  return stamp(`${provider}|${chromeMajor}|${VIEW_WIDTH}x${VIEW_HEIGHT}|${ENGINE}`);
}

// The browser's version ("156.0.1") -> "156": read once per view, and
// by the profile backups (snapshotProfile, restoreProfile) to tell which
// browser a profile belongs to. Kept under the Chrome name the rows carry.
async function readChromeMajor(sandbox: Machine): Promise<string> {
  const r = await run(sandbox, ENGINE_VERSION_SH);
  return /(\d+)\./.exec(r.out)?.[1] ?? "unknown";
}

function randomPassword(): string {
  const alphabet = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  let out = "";
  for (let i = 0; i < 16; i++) out += alphabet[randomInt(alphabet.length)];
  return out;
}

// Shell-quote a value for view.sh's arguments.
const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;

/**
 * What the identity record holds beside the engine's own file: the owner's
 * timezone and languages (from their own browser), and the screen and
 * Firefox major the config was generated for.
 */
export interface BrowserHome {
  screen: string;
  timezone: string;
  locale: string;
  // "en-US,en": navigator.languages, as Accept-Language lists them.
  acceptLanguage: string;
  engineMajor: string;
}

/** The home a store answers: recorded once the identity is, else the owner's as Casuro knows it. */
export type StoredHome = Pick<BrowserHome, "timezone" | "locale" | "acceptLanguage"> &
  Partial<Pick<BrowserHome, "screen" | "engineMajor">> & { recorded: boolean };

/**
 * Where the owner's browser identity lives when it is not on this
 * computer: read before the browser first comes up here, written once
 * after the first launch anywhere generated it.
 */
export interface IdentityStore {
  load: () => Promise<string | null>;
  home: () => Promise<StoredHome>;
  save: (identity: string, home: BrowserHome) => Promise<void>;
}

// When Casuro knows nothing of the owner: said in the record, and in the
// daemon's DEFAULT_HOME.
export const DEFAULT_HOME: StoredHome = {
  timezone: "America/Los_Angeles",
  locale: "en-US",
  acceptLanguage: "en-US,en",
  recorded: false,
};

/** The record of an identity: the owner's home, and the screen and Firefox its config was generated for. */
export function recordOf(identity: string, home: StoredHome): BrowserHome {
  let config: Record<string, unknown> = {};
  try {
    config = JSON.parse(identity) as Record<string, unknown>;
  } catch {
    // An unreadable identity is recorded with what the home says.
  }
  const width = config["screen.width"];
  const height = config["screen.height"];
  const ua = typeof config["navigator.userAgent"] === "string" ? config["navigator.userAgent"] : "";
  return {
    screen: typeof width === "number" && typeof height === "number" ? `${width}x${height}` : (home.screen ?? ""),
    timezone: home.timezone,
    locale: home.locale,
    acceptLanguage: home.acceptLanguage,
    engineMajor: /Firefox\/(\d+)/.exec(ua)?.[1] ?? home.engineMajor ?? "",
  };
}

const IDENTITY_FILE = `${MATE_DIR}/identity.json`;

/**
 * The mate's view on this desktop: up and streaming, or throw. A plain
 * desktop by default; with `browser`, the daemon and its browser as well.
 * Given the workspace key, a desktop that lacks the view's profile (a new
 * one) or holds an older copy gets the last backup back before the browser
 * starts (restoreProfile); given the identity store, one that lacks the
 * owner's identity gets it first, and one that generated it hands it over.
 */
export async function ensureMateView(
  sandbox: Machine,
  mateId: string,
  mateName: string,
  options: { browser?: boolean; workspaceKey?: string; identity?: IdentityStore } = {}
): Promise<MateView> {
  const browser = options.browser ?? false;
  const key = `${sandbox.sandboxId}:${mateId}`;
  const known = views.get(key);
  if (
    known &&
    known.mateName === mateName &&
    known.version === daemonVersion() &&
    (known.browser || !browser) &&
    (await healthy(sandbox, known, known.browser, browser))
  ) {
    return known;
  }
  views.delete(key);

  // What the bring-up spends where, for the line it ends with, counted from
  // the desktop-only bring-up a browser stage follows, when there was one.
  const start = Date.now();
  const since = (t: number) => Date.now() - t;
  const before = bringUps.get(key);
  bringUps.delete(key);
  const first = browser && before && since(before.upAt) < BRING_UP_FOLLOWS_MS ? before : { start, restoreMs: 0, desktopMs: 0 };
  let restoreMs = 0;
  let desktopMs = 0;
  await ensureToolkit(sandbox);
  const { workspaceKey } = options;
  if (workspaceKey) {
    // The desktop's own files first: on a new desktop the display
    // allocation comes back with the jar, so this mate gets its old display
    // and, with it, its own profile.
    let t = Date.now();
    await restoreProfile(sandbox, workspaceKey, 0);
    restoreMs += since(t);
    if (browser) {
      // The display comes from the desktop stage, run first when this
      // process has not brought the view up yet.
      t = Date.now();
      const display = known?.display ?? (await bringUpView(sandbox, mateId, mateName, false)).display;
      desktopMs = since(t);
      t = Date.now();
      await restoreProfile(sandbox, workspaceKey, display);
      restoreMs += since(t);
    }
  }
  const stageStart = Date.now();
  // The identity on this computer, or the stored one put here first; a
  // computer with neither lets the daemon generate it (keep_identity).
  let stored: string | null = null;
  if (browser && options.identity && !(await check(sandbox, `test -s ${IDENTITY_FILE}`))) {
    stored = await options.identity.load();
    if (stored) await sandbox.files.write(IDENTITY_FILE, stored);
  }
  // The owner's timezone and languages, which the page is told.
  const home = browser && options.identity ? await options.identity.home() : DEFAULT_HOME;
  const view = await bringUpView(sandbox, mateId, mateName, browser, home);
  if (!browser) {
    bringUps.set(key, { start, upAt: Date.now(), restoreMs, desktopMs: since(stageStart) });
  } else {
    console.log(
      `[desktop] ${new Date().toISOString()} ${sandbox.sandboxId} view :${view.display} up in ${since(first.start)}ms ` +
        `(restore ${first.restoreMs + restoreMs}ms, desktop ${first.desktopMs + desktopMs}ms, browser ${since(stageStart)}ms)`
    );
  }
  if (browser && options.identity && (!stored || !home.recorded)) {
    // Generated on this computer, or kept from before the record carried
    // the owner's home: keep both for the next computer.
    const kept = stored ?? (await sandbox.files.read(IDENTITY_FILE).catch(() => ""));
    if (kept.trim().startsWith("{")) await options.identity.save(kept, recordOf(kept, home));
  }
  if (browser && !chromeChecked.has(sandbox.sandboxId)) {
    chromeChecked.add(sandbox.sandboxId);
    const major = Number(view.chromeMajor);
    if (major > 0 && CHROME_STABLE_MAJOR - major > 2) {
      console.log(
        `[desktop] ${new Date().toISOString()} ${sandbox.sandboxId} runs Firefox ${major}, ${CHROME_STABLE_MAJOR - major} majors behind stable (${CHROME_STABLE_MAJOR}): rebuild the template (scripts/build-images.ts)`
      );
    }
    // The identity names the Firefox it was generated with; a newer one
    // running it says another version than the engine it is.
    if (home.engineMajor && view.chromeMajor && home.engineMajor !== view.chromeMajor) {
      console.log(`[desktop] ${new Date().toISOString()} ${sandbox.sandboxId} runs Firefox ${view.chromeMajor} with an identity from Firefox ${home.engineMajor}`);
    }
  }
  views.set(key, view);
  return view;
}

// One run of view.sh: the view as it came up, or throw.
async function bringUpView(
  sandbox: Machine,
  mateId: string,
  mateName: string,
  browser: boolean,
  home: StoredHome = DEFAULT_HOME
): Promise<MateView> {
  const r = await run(
    sandbox,
    `bash ${MATE_DIR}/view.sh ${mateId} ${randomPassword()} ${daemonVersion()} ${quote(mateName)} ${browser ? "browser" : "desktop"}`,
    browser ? 240_000 : 150_000
  );
  const line = r.out.trim().split("\n").pop() ?? "";
  const match = /^(\d+) (\S+)$/.exec(line);
  if (!r.ok || !match) {
    throw new Error(`The mate's view did not come up: ${r.out.trim().slice(-400)}`);
  }
  const display = Number(match[1]);
  const password = match[2];
  const { daemon, novnc } = ports(display);
  const { origin } = await sandbox.expose(novnc);
  // The id at the end is for who shows it: a stream of a computer the owner
  // no longer has is told by it (mate-screen.tsx, the Mac app's screenOf).
  const streamUrl = `${origin}/vnc.html?autoconnect=true&resize=scale&password=${encodeURIComponent(password)}&computer=${sandbox.sandboxId}`;
  const chromeMajor = browser ? await readChromeMajor(sandbox) : "";
  if (browser) await launchBrowser(sandbox, display, home);
  return {
    display,
    daemonPort: daemon,
    streamUrl,
    mateName,
    browser,
    version: daemonVersion(),
    chromeMajor,
    configId: configId(chromeMajor, splitId(sandbox.sandboxId).provider),
  };
}

// The launch request to a view's daemon: the browser comes up with the
// owner's home.
async function launchBrowser(
  sandbox: Machine,
  display: number,
  home: StoredHome
): Promise<void> {
  const body = JSON.stringify({
    op: "launch",
    args: {
      home: { timezone: home.timezone, languages: home.acceptLanguage.split(",").map((l) => l.trim()).filter(Boolean) },
    },
  });
  const r = await run(
    sandbox,
    `printf '%s' ${quote(body)} | ${curlDaemon(display, 240, "-")}`,
    250_000
  );
  const parsed = r.out.trim().startsWith("{") ? (JSON.parse(r.out) as { ok: boolean; output?: string; error?: string }) : null;
  if (!parsed?.ok) throw new Error(`The mate's browser did not launch: ${(parsed?.error ?? r.out).trim().slice(-400)}`);
  if (!parsed.output) return;
  const seen = JSON.parse(parsed.output) as { timing?: { options_ms?: number; browser_ms?: number } };
  if (seen.timing && (seen.timing.options_ms !== undefined || seen.timing.browser_ms !== undefined)) {
    const t = seen.timing;
    console.log(
      `[desktop] ${new Date().toISOString()} ${sandbox.sandboxId} browser launch: options ${t.options_ms ?? "?"} ms, browser ${t.browser_ms ?? "?"} ms`
    );
  }
}

// The desktops whose browser was already checked against CHROME_STABLE_MAJOR.
const chromeChecked = new Set<string>();

// What the terminal on the mate's desktop shows: every shell command with
// its output, and every file the mate writes. Appended to the log the
// terminal tails, and the terminal is raised so the owner sees it happen.
// Best-effort and detached: never slows a tool call down or fails it.
export function mirrorShell(
  sandbox: Machine,
  mateId: string,
  entry: { command: string; output?: string } | { wrote: string }
): void {
  const view = views.get(`${sandbox.sandboxId}:${mateId}`);
  if (!view) return;
  const text =
    "wrote" in entry
      ? `# wrote ${entry.wrote}\n`
      : `$ ${entry.command}\n${(entry.output ?? "").trim().slice(-2000)}\n`.replace(/\n+$/, "\n") + "\n";
  const safe = text.split("\n").filter((line) => line.trim() !== "CASURO_EOF").join("\n");
  const log = `${MATE_DIR}/shell-${view.display}.log`;
  void sandbox.commands
    .run(
      `cat >> ${log} <<'CASURO_EOF'\n${safe}CASURO_EOF\n` +
        `DISPLAY=:${view.display} xdotool search --onlyvisible --class xfce4-terminal windowactivate >/dev/null 2>&1 || true`,
      { timeoutMs: 10_000 }
    )
    .catch(() => undefined);
}

/** One browser action in the mate's view, answered with the page afterwards. */
export async function browserAct(
  workspaceKey: string,
  sandbox: Machine,
  mateId: string,
  mateName: string,
  op: BrowserOp,
  args: Record<string, unknown> = {},
  identity?: IdentityStore
): Promise<string> {
  noteActivity(workspaceKey);
  const view = await ensureMateView(sandbox, mateId, mateName, { browser: true, workspaceKey, identity });
  // One file per call: two browser calls at once must not overwrite each other's request.
  const request = `${MATE_DIR}/request-${view.display}-${crypto.randomUUID()}.json`;
  await sandbox.files.write(request, JSON.stringify({ op, args }));
  const r = await run(
    sandbox,
    `${curlDaemon(view.display, 90, request)}; rm -f ${request}`,
    95_000
  );
  if (!r.ok || !r.out.trim()) {
    views.delete(`${sandbox.sandboxId}:${mateId}`);
    throw new Error("The browser did not answer; try the action once more.");
  }
  const parsed = JSON.parse(r.out) as { ok: boolean; output?: string; error?: string; outcome?: ReportedOutcome };
  // What the page was (fine, a bot check, a block), counted and kept for the hint.
  const verdict = parsed.outcome ? noteOutcome({ workspaceKey, mateId, configId: view.configId }, parsed.outcome) : undefined;
  if (!parsed.ok) {
    // A daemon whose browser is gone answers with a closed-target error;
    // retire it so the next use rebuilds the view (daemon and browser).
    if (/closed|disconnected/i.test(parsed.error ?? "")) {
      views.delete(`${sandbox.sandboxId}:${mateId}`);
      await run(sandbox, `pkill -f "[b]rowser.py ${view.display} " || true`);
    }
    throw new Error(parsed.error ?? "The browser action failed.");
  }
  const output = parsed.output ?? "";
  if (op === "screenshot" || op === "tabs") return output;
  return withBotCheckHint(output, verdict);
}

// ---- idle views --------------------------------------------------------------
//
// A mate's browser otherwise runs until the whole desktop is paused, so the
// mates that are not browsing keep eating the one that is: three browsers
// on a 2 CPU machine were enough to time out a 30 second check. A view
// whose browser has not been used for VIEW_IDLE_MS gets its browser and
// daemon stopped. The rest of the view stays (Xvfb, the XFCE session, the
// terminal, x11vnc and noVNC), so the owner's stream keeps showing the
// desktop on the same URL and password; the next browser action runs the
// browser stage again, and the profile on disk and the cookie jar bring
// the logins back with it.
//
// The sweep works from what runs on the desktop, not from this process's
// memory, so it also finds the browsers of views brought up before a
// restart, or of mates that no longer exist.

export const VIEW_IDLE_MS = 10 * 60 * 1000;

// Every view with a browser or a daemon running, with the seconds since its
// browser was last used, or "never" for a view with no stamp (one brought
// up before stamps existed); a never-used view counts as idle.
const LIST_VIEWS_SH = `cd ${MATE_DIR} 2>/dev/null || exit 0
now=$(date +%s)
{
  pgrep -af -- "-profile /home/user/.config/${PROFILE_NAME}-[0-9]+ " | grep -oE "${PROFILE_NAME}-[0-9]+ " | grep -oE "[0-9]+"
  pgrep -af "browser[.]py [0-9]+ " | grep -oE "browser[.]py [0-9]+" | grep -oE "[0-9]+$"
} | sort -un | while read -r N; do
  if used=$(stat -c %Y used-$N 2>/dev/null); then echo "view $N $((now - used))"; else echo "view $N never"; fi
done`;

// Stops the browser of each listed view, under the view's lock, after
// reading the stamp again there: a browser action that arrived since the
// listing has stamped it and keeps its browser. The patterns are view.sh's
// own (the daemon by display number, and the browser by its profile),
// bracketed so they do not match this command's own shell. The browser
// gets a TERM to close cleanly (its session and cookies flushed), then a
// KILL if it is still there.
function stopViewsSh(displays: number[], idleSeconds: number): string {
  return `cd ${MATE_DIR} || exit 0
for N in ${displays.join(" ")}; do
  (
    flock -w 20 8
    used=$(stat -c %Y used-$N 2>/dev/null || echo 0)
    if [ $(( $(date +%s) - used )) -lt ${idleSeconds} ]; then echo "kept $N"; exit 0; fi
    pkill -f "[b]rowser[.]py $N " 2>/dev/null
    pkill -TERM -f "${processOf("$N")}" 2>/dev/null
    for i in $(seq 1 20); do pgrep -f "${processOf("$N")}" >/dev/null || break; sleep 0.25; done
    if pgrep -f "${processOf("$N")}" >/dev/null; then
      pkill -KILL -f "${processOf("$N")}" 2>/dev/null
      sleep 1
    fi
    echo "stopped $N"
  ) 8>view-$N.lock
done`;
}

// Desktops a sweep is still working on; a slow one is not swept twice.
const sweeping = new Set<string>();

/**
 * Stop the browser of every view on this desktop idle past `idleMs`, and,
 * given the workspace key, back up the profiles of the ones it stopped.
 * Returns the displays it stopped.
 */
export async function stopIdleViews(
  sandbox: Machine,
  workspaceKey?: string,
  idleMs = VIEW_IDLE_MS
): Promise<number[]> {
  const id = sandbox.sandboxId;
  if (sweeping.has(id)) return [];
  sweeping.add(id);
  try {
    const idleSeconds = Math.floor(idleMs / 1000);
    const listed = await run(sandbox, LIST_VIEWS_SH);
    if (!listed.ok) return [];
    // Display -> seconds unused, null for never.
    const idle = new Map<number, number | null>();
    for (const line of listed.out.split("\n")) {
      const m = /^view (\d+) (\d+|never)$/.exec(line.trim());
      if (!m) continue;
      const seconds = m[2] === "never" ? null : Number(m[2]);
      if (seconds === null || seconds >= idleSeconds) idle.set(Number(m[1]), seconds);
    }
    if (idle.size === 0) return [];
    const r = await run(sandbox, stopViewsSh([...idle.keys()], idleSeconds), 60_000);
    const stopped = [...r.out.matchAll(/^stopped (\d+)$/gm)].map((m) => Number(m[1]));
    for (const display of stopped) {
      // Still a view of this desktop, but its browser stage has to run
      // again; the display and stream stay as they were.
      for (const [key, view] of views) {
        if (key.startsWith(`${id}:`) && view.display === display) views.set(key, { ...view, browser: false });
      }
      const seconds = idle.get(display);
      const unused = seconds == null ? "no use on record" : `unused ${Math.round(seconds / 60)} min`;
      console.log(`[desktop] ${id} stopped the idle browser on :${display} (${unused})`);
    }
    // A stopped browser has flushed everything to disk: the moment to copy it.
    if (workspaceKey && stopped.length > 0) {
      for (const display of [...stopped, 0]) await snapshotProfile(sandbox, workspaceKey, display);
    }
    return stopped;
  } finally {
    sweeping.delete(id);
  }
}

onDesktopSweep("idle-views", (sandbox, key) => stopIdleViews(sandbox, key).then(() => undefined));

// ---- profile backups -----------------------------------------------------------
//
// What a view's browser keeps on disk (its logins, local storage, history)
// lives in its profile folder (profileDir) on the desktop, and a
// desktop can be lost: killed, expired, or replaced by one from a newer
// template. So each profile is backed up to Convex file storage
// (convex/mates/mateProfiles.ts) when its browser stops for idleness and
// before the desktop pauses, and restored before its browser starts on a
// desktop that lacks it or holds an older copy than the last backup.
// Display 0, never a mate's, stands for the desktop's own files: the cookie
// jar and the display allocation (views.json), so on a new desktop each
// mate gets its old display, and with it its own profile.
//
// The archive goes between the sandbox and storage with curl; the host only
// passes the URLs. A Firefox profile's bulk is its caches (cache2, the
// startup cache, the shader cache) and the things it rebuilds on its own
// (crash reports, the safe-browsing and extension staging stores), so those
// are left out, and the locks a running browser holds. Firefox keeps its
// cookies and logins unencrypted by any machine key, so the copy opens on
// any machine.

const PROFILE_EXCLUDES = [
  "cache2",
  "startupCache",
  "shader-cache",
  "thumbnails",
  "crashes",
  "minidumps",
  "datareporting",
  "saved-telemetry-pings",
  "safebrowsing*",
  "storage/temporary",
  "lock",
  ".parentlock",
  "*.lock",
  "sessionstore-backups/recovery.baklz4",
];

// What a backup of `display` is made of, in shell: the directory tar runs
// in, its members, the file whose presence says the desktop has it, and
// the lock it is taken and restored under (display 0's is view.sh's own
// allocation lock, so a restore never races an allocation).
function backupOf(display: number) {
  return display === 0
    ? { dir: MATE_DIR, members: "$(ls cookies.json views.json 2>/dev/null)", present: "views.json", lock: "views.lock" }
    : { dir: profileDir(display), members: ".", present: profileDir(display), lock: `profile-${display}.lock` };
}

// The browser process of a view, by view.sh's own pattern, bracketed so it
// does not match the shell running the check.
const chromeOf = processOf;

// Archives one backup into /tmp, unless nothing in it changed since the
// last one (profile-<N>.hash is stamped with that backup's time). Prints
// "archive <sha256> <bytes>", "unchanged" or "none".
function snapshotSh(display: number): string {
  const { dir, members, present, lock } = backupOf(display);
  const excludes = PROFILE_EXCLUDES.map((p) => `--exclude=${quote(p)}`).join(" ");
  return `cd ${MATE_DIR} || exit 0
N=${display}; ARCHIVE=/tmp/mate-profile-$N.tar.zst
(
  flock -w 60 8 || { echo "LOCKED"; exit 1; }
  [ -e ${present} ] || { echo "none"; exit 0; }
  if [ -f profile-$N.hash ] && [ -z "$(cd ${dir} && find ${members} -newer ${MATE_DIR}/profile-$N.hash -print -quit 2>/dev/null)" ]; then echo "unchanged"; exit 0; fi
  touch profile-$N.taken
  tar --zstd -cf $ARCHIVE -C ${dir} ${excludes} --warning=no-file-changed --ignore-failed-read ${members} 2>/dev/null
  [ $? -le 1 ] || { echo "TAR_FAILED"; exit 1; }
  echo "archive $(sha256sum $ARCHIVE | cut -d' ' -f1) $(stat -c %s $ARCHIVE)"
) 8>${lock}`;
}

// Unpacks a backup in place of the desktop's copy, unless the view's
// browser is running (never under a live one) or the copy is already this one.
// Prints "restored", "current" or "running".
function restoreSh(display: number, hash: string, url: string): string {
  const { dir, present, lock } = backupOf(display);
  const unpack =
    display === 0
      ? `tar --zstd -xf $ARCHIVE -C ${dir}`
      : `rm -rf ${dir}.restore && mkdir -p ${dir}.restore && tar --zstd -xf $ARCHIVE -C ${dir}.restore && rm -rf ${dir} && mv ${dir}.restore ${dir}`;
  return `mkdir -p ${MATE_DIR} && cd ${MATE_DIR} || exit 1
N=${display}; ARCHIVE=/tmp/mate-restore-$N.tar.zst
(
  flock -w 60 8 || { echo "LOCKED"; exit 1; }
  ${display === 0 ? "" : `if pgrep -f "${chromeOf(display)}" >/dev/null; then echo "running"; exit 0; fi`}
  if [ -e ${present} ] && [ "$(cat profile-$N.hash 2>/dev/null)" = "${hash}" ]; then echo "current"; exit 0; fi
  curl -sf -m 300 -o $ARCHIVE ${quote(url)} || { echo "DOWNLOAD_FAILED"; exit 1; }
  [ "$(sha256sum $ARCHIVE | cut -d' ' -f1)" = "${hash}" ] || { echo "HASH_MISMATCH"; rm -f $ARCHIVE; exit 1; }
  ${unpack} || { echo "UNPACK_FAILED"; rm -f $ARCHIVE; exit 1; }
  rm -f $ARCHIVE
  echo -n "${hash}" > profile-$N.hash
  echo "restored"
) 8>${lock}`;
}

const mb = (bytes: number) => `${(bytes / 1e6).toFixed(1)} MB`;

// Backups in flight, by "<sandboxId>:<display>": the sweep and a pause can
// ask for the same one at once.
const backingUp = new Set<string>();

/**
 * Back up one view's browser profile (display 0: the desktop's cookie jar
 * and display allocation) to Convex, unless nothing changed since the last
 * backup. Best-effort: a failure is logged and the next stop tries again.
 */
export async function snapshotProfile(sandbox: Machine, workspaceKey: string, display: number): Promise<void> {
  const id = `${sandbox.sandboxId}:${display}`;
  if (backingUp.has(id)) return;
  backingUp.add(id);
  const archive = `/tmp/mate-profile-${display}.tar.zst`;
  try {
    const taken = await run(sandbox, snapshotSh(display), 120_000);
    const m = /^archive ([0-9a-f]{64}) (\d+)$/m.exec(taken.out);
    if (!m) {
      if (!taken.ok) console.error(`[desktop] ${sandbox.sandboxId} could not back up :${display}: ${taken.out.trim().slice(-200)}`);
      return;
    }
    const [, hash, size] = m;
    const client = convexClient();
    const uploadUrl = (await client.mutation(anyApi.mates.mateProfiles.uploadUrl, { secret: glueSecret() })) as string;
    const sent = await run(
      sandbox,
      `curl -sf -m 300 -X POST -H 'Content-Type: application/zstd' --data-binary @${archive} ${quote(uploadUrl)}`,
      310_000
    );
    const storageId = /"storageId"\s*:\s*"([^"]+)"/.exec(sent.out)?.[1];
    if (!sent.ok || !storageId) throw new Error(`upload failed: ${sent.out.trim().slice(-200)}`);
    await client.mutation(anyApi.mates.mateProfiles.record, {
      secret: glueSecret(),
      workspaceKey,
      display,
      storageId,
      hash,
      bytes: Number(size),
      chromeMajor: display === 0 ? "" : await readChromeMajor(sandbox),
    });
    // Stamped with the time the archive was taken, so a change made while
    // it uploaded still counts as unsaved.
    await run(
      sandbox,
      `cd ${MATE_DIR} && echo -n ${hash} > profile-${display}.hash && touch -r profile-${display}.taken profile-${display}.hash`
    );
    console.log(`[desktop] ${sandbox.sandboxId} backed up :${display} (${mb(Number(size))})`);
  } catch (error) {
    console.error(`[desktop] ${sandbox.sandboxId} could not back up :${display}:`, error instanceof Error ? error.message : error);
  } finally {
    await run(sandbox, `rm -f ${archive}`).catch(() => undefined);
    backingUp.delete(id);
  }
}

// Backups this process has checked a desktop against, by
// "<sandboxId>:<display>": after the first check the desktop's own copy is
// the newer one until it is backed up again.
const restored = new Set<string>();

/**
 * Put the last backup of one view's profile (display 0: the desktop's jar
 * and display allocation) on this desktop when it lacks one or holds an
 * older copy, before the browser starts. A failure is logged and the
 * browser starts on what the desktop has.
 */
export async function restoreProfile(sandbox: Machine, workspaceKey: string, display: number): Promise<void> {
  const id = `${sandbox.sandboxId}:${display}`;
  if (restored.has(id)) return;
  try {
    const backup = (await convexClient().query(anyApi.mates.mateProfiles.get, {
      secret: glueSecret(),
      workspaceKey,
      display,
    })) as { hash: string; bytes: number; chromeMajor: string; at: number; url: string } | null;
    const local = display > 0 && backup ? Number(await readChromeMajor(sandbox)) : 0;
    if (backup && local > 0 && Number(backup.chromeMajor) > local) {
      // A profile from a newer browser does not open in an older one.
      console.log(`[desktop] ${new Date().toISOString()} ${sandbox.sandboxId} kept :${display} as it is: its backup is from Firefox ${backup.chromeMajor}`);
    } else if (backup) {
      const r = await run(sandbox, restoreSh(display, backup.hash, backup.url), 320_000);
      if (!r.ok) throw new Error(r.out.trim().slice(-200));
      if (/^restored$/m.test(r.out)) {
        const age = Math.round((Date.now() - backup.at) / 60_000);
        console.log(`[desktop] ${new Date().toISOString()} ${sandbox.sandboxId} restored :${display} (${mb(backup.bytes)}, backed up ${age} min ago)`);
      }
    }
    restored.add(id);
  } catch (error) {
    console.error(`[desktop] ${new Date().toISOString()} ${sandbox.sandboxId} could not restore :${display}:`, error instanceof Error ? error.message : error);
  }
}

// Every profile on the desktop and its jar, before the desktop pauses. A
// browser still running is copied as it is; cookies it had not flushed yet
// are in the jar, which every daemon writes within seconds.
async function snapshotProfiles(sandbox: Machine, workspaceKey: string): Promise<void> {
  const listed = await run(sandbox, `ls -d ${profileDir("*")} 2>/dev/null | grep -oE "[0-9]+$"`);
  const displays = [...listed.out.matchAll(/^(\d+)$/gm)].map((m) => Number(m[1]));
  for (const display of [...displays, 0]) await snapshotProfile(sandbox, workspaceKey, display);
}

onDesktopPause("profiles", snapshotProfiles);
