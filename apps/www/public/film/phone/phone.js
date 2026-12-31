// Her iPhone's call, taken on the Mac in the Phone app's window; it grows by one part for Otto's words. States and beats: reel/phone.md.
// A beat sets out all its moves and timers at once, so the film's clock can hold it or step through it.
const $ = (id) => document.getElementById(id);
const win = $("window"), wave = $("wave"), accept = $("accept"), hangup = $("hangup");
const OTTO = "Hey! Our AI job board is ready. Shall I launch it?";
const STATES = { closed: 0, ringing: 0, call: 1, asked: 5, answered: 7 };
const ALIAS = { "carla-ringing": "ringing", "carla-call": "call", "carla-asked": "asked", "carla-answered": "answered" };
const LOW = 119, HIGH = 184;
const GLIDE = "cubic-bezier(.32,.72,0,1)";
let speed = 1, seconds = 0, second = 0;
const moves = new Set(), timers = new Map();

function move(el, frames, ms, { delay = 0, easing = "ease" } = {}) {
  const m = el.animate(frames, { duration: ms / speed, delay: delay / speed, easing, fill: "both" });
  moves.add(m);
  // The end is written by hand: commitStyles may write an old value while the film's clock moves animations itself.
  const end = Array.isArray(frames) ? frames.at(-1) : Object.fromEntries(Object.entries(frames).map(([k, v]) => [k, v.at(-1)]));
  return m.finished.then(() => { Object.assign(el.style, end); m.cancel(); }, () => {}).finally(() => moves.delete(m));
}
const fade = (el, to, ms = 200, delay = 0) => move(el, { opacity: [getComputedStyle(el).opacity, to] }, ms, { delay });
const show = (el, on) => { el.style.opacity = on ? 1 : 0; };
/** Runs `then` after a time; its promise also resolves when a reset takes the timer away. */
const after = (ms, then = () => {}) => new Promise((done) => { const id = setTimeout(() => { timers.delete(id); then(); done(); }, ms / speed); timers.set(id, done); });
const press = (button) => move(button.querySelector("u"), [{ opacity: 0 }, { opacity: .3, offset: .3 }, { opacity: .3, offset: .55 }, { opacity: 0 }], 260);

const tick = () => { $("time").textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`; };
function count(from) { clearInterval(second); seconds = from; tick(); second = setInterval(() => { seconds++; tick(); }, 1000 / speed); }

function bars(box, n, top) {
  for (let i = 0; i < n; i++) {
    const bar = document.createElement("i"), x = i / (n - 1), hill = Math.sin(Math.PI * x) ** 1.6, rough = .55 + .45 * Math.abs(Math.sin(i * 12.9898) * Math.cos(i * 4.1));
    bar.style.setProperty("--a", Math.max(.1, hill * rough * top).toFixed(2));
    bar.style.setProperty("--b", Math.max(.1, hill * (1.45 - rough) * top * .7).toFixed(2));
    box.append(bar);
    bar.dataset.at = -((i * 137) % 640);
  }
}
bars(wave, 32, 1);
document.head.append(Object.assign(document.createElement("style"), { textContent: [...wave.children].map((_, i) => `#wave i:nth-child(${i + 1})::before{animation-delay:${-((i * 137) % 640)}ms}`).join("") }));
const talking = (on) => wave.classList.toggle("talking", on);

// A line for each sentence.
$("words").replaceChildren(...OTTO.split(/(?<=\.) /).flatMap((line, i) => [...(i ? [document.createElement("br")] : []), ...line.split(/(?<= )/).map((w) => Object.assign(document.createElement("span"), { textContent: w }))]));
const words = [...$("words").querySelectorAll("span")];
const size = (to, ms, delay = 0) => move(win, { height: [`${win.offsetHeight}px`, `${to}px`] }, ms, { easing: GLIDE, delay });
/** The words go first, then their part closes. */
const quiet = () => (win.offsetHeight > LOW ? [fade($("words"), 0, 180), size(LOW, 420, 110)] : []);

function reset(name = "closed", o = {}) {
  const state = ALIAS[name] ?? name;
  if (!(state in STATES)) throw new Error(`phone has no state "${name}"`);
  for (const m of [...moves]) m.cancel();
  for (const [id, done] of timers) { clearTimeout(id); done(); }
  timers.clear(); clearInterval(second); moves.clear(); speed = 1;
  for (const el of [win, ...win.querySelectorAll("*")]) { el.style.opacity = ""; el.style.transform = ""; }
  win.style.left = (o.x ?? 1135) + "px"; win.style.top = (o.y ?? 10) + "px";
  const call = STATES[state] > 0, text = state === "asked";
  win.hidden = state === "closed"; win.style.height = `${text ? HIGH : LOW}px`;
  show($("from"), !call); show($("timer"), call); show($("ringing"), !call); show($("controls"), call); show(wave, call);
  for (const w of words) show(w, text);
  talking(false); seconds = STATES[state]; tick();
  if (call) count(seconds);
}

const beats = {
  /** A notification: in from the right edge. */
  open(o) {
    reset("ringing", o); speed = o.speed ?? 1;
    return Promise.all([move(win, { transform: ["translateX(392px)", "none"] }, 520, { easing: GLIDE }), move(win, { opacity: [.4, 1] }, 200)]);
  },
  accept() {
    count(0);
    return Promise.all([press(accept), fade($("ringing"), 0, 200, 230), fade($("controls"), 1, 260, 330), fade($("from"), 0, 90, 260), fade($("timer"), 1, 120, 330), fade(wave, 1, 250, 380), after(750)]);
  },
  /** The window grows by one part, and his words come there as he says them. */
  otto() {
    talking(true); show($("words"), true);
    const all = [size(HIGH, 460)];
    let t = 260;
    for (const w of words) { show(w, false); all.push(move(w, { opacity: [0, 1] }, 140, { delay: t, easing: "ease-out" })); t += 115 + w.textContent.length * 8 + (/[.?!]/.test(w.textContent) ? 220 : 0); }
    all.push(after(t - 200, () => talking(false)));
    return Promise.all(all);
  },
  /** She answers: her voice moves the wave, his words go, the window is small again. */
  carla() { talking(true); return Promise.all([...quiet(), after(900, () => talking(false))]); },
  end() {
    after(200, () => clearInterval(second));
    return Promise.all([press(hangup), fade($("timer"), 0, 100, 200), fade($("ended"), 1, 140, 280), fade(wave, 0, 160, 200), fade($("controls"), .45, 200, 260), ...quiet(), after(1000)]);
  },
  close() {
    clearInterval(second);
    return Promise.all([move(win, { transform: ["none", "translateX(392px)"] }, 340, { easing: "cubic-bezier(.5,0,.9,.4)" })]).then(() => { win.hidden = true; });
  },
};
// The whole call, for looking at this page alone. The film plays the beats itself.
beats.call = async () => { await beats.accept(); await after(300); await beats.otto(); await after(1600); await beats.carla(); await after(500); await beats.end(); };

const NAMES = { screen: "window", call: "window" };
window.piece = {
  ready: Promise.all([document.fonts.ready, win.querySelector("img").decode().catch(() => {})]).then(() => {}),
  reset,
  do(beat, o = {}) { if (!beats[beat]) return Promise.reject(new Error(`phone has no beat "${beat}"`)); speed = o.speed ?? 1; return Promise.resolve(beats[beat](o)).then(() => {}); },
  rect(name) { const r = $(NAMES[name] ?? name)?.getBoundingClientRect(); return r && { x: r.x, y: r.y, width: r.width, height: r.height }; },
};
reset(new URLSearchParams(location.search).get("state") ?? "closed");
