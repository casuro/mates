// Carla's week. States and beats: reel/week.md. Every beat sets out its moves at once, so the film's clock can hold or step it.
const HOUR = 60, FROM = 7, TOP = 7, GAP = 5, LOW = HOUR - GAP;
const HIRING = ["ad", "questions", "applications", "interviews"];
/** [name, from, to, photo, id]; heights are to scale, 60 px an hour. */
const WEEK = [
  ["Mon", 11, [["Pastries", 7, 9, "pastries"], ["Job ad", 9, 11, 0, "ad"], ["Lunch shift", 11.5, 13.5], ["Payroll", 14.5, 16]]],
  ["Tue", 12, [["Open up", 7, 8], ["Questions", 8.5, 9.5, 0, "questions"], ["Coffee machine", 10, 12.5, "machine"], ["Accountant", 13.5, 14.5], ["Menu tasting", 15.5, 17]]],
  ["Wed", 13, [["Bean order", 7, 9, "beans"], ["Applications", 9.5, 12.5, 0, "applications"], ["Staff meeting", 13.5, 16, "team"]]],
  ["Thu", 14, [["Dentist", 8, 9], ["Latte class", 9.5, 12, "latte"], ["Lunch shift", 12, 14], ["Supplier call", 14.5, 15.5], ["Haircut", 16.5, 17.5]]],
  ["Fri", 15, [["Deliveries", 7, 8.5], ["Meet Sam", 10, 11, "sam", "sam"], ["My daughter’s race?", 15, 17.5, "pool", "race"], ["Interviews", 13, 16, 0, "interviews"]]],
  ["Sat", 16, [["Weekend shift", 7, 10, "counter"], ["Stock count", 11.5, 13], ["Close up", 16, 17]]],
  ["Sun", 17, [["Weekend shift", 8, 11], ["Shift plan", 12.5, 13.5], ["Family dinner", 16, 17.5]]],
];
const $ = (id) => document.getElementById(id);
const make = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };
const hour = (h) => `${Math.floor((h + 11) % 12) + 1}:${h % 1 ? "30" : "00"} ${h < 12 ? "am" : "pm"}`;
const slug = (s) => s.toLowerCase().replaceAll(" ", "-");

for (const [day, date, cards] of WEEK) {
  const head = make("span", "", day); head.append(make("b", "", String(date))); $("days").append(head);
  const col = make("div", "day"); col.id = day.toLowerCase(); $("week").append(col);
  for (const [name, a, b, pic, id] of cards) {
    const card = make("div", "card"), inner = make("div", "in"), txt = make("div", "txt"), title = make("b"), when = make("small", "", hour(a));
    card.id = id ?? ($(slug(name)) ? `${slug(name)}-2` : slug(name));
    card.style.top = `${TOP + (a - FROM) * HOUR}px`; card.style.height = `${(b - a) * HOUR - GAP}px`;
    if (id === "race") { const mark = make("span", "", "?"); mark.id = "mark"; title.append(name.slice(0, -1), mark); } else title.textContent = name;
    const face = pic && make(id === "sam" ? "i" : "div", "pic");
    if (face) face.style.backgroundImage = `url(${pic}.jpg)`;
    if (id === "sam") { const words = make("div"); words.append(title, when); txt.append(face, words); } else { if (face) inner.append(face); txt.append(title, when); }
    inner.append(txt); card.append(inner);
    if (HIRING.includes(id)) card.append(make("div", "ring"));
    col.append(card);
  }
}
const all = [...document.querySelectorAll(".card")], hiring = HIRING.map($), rest = all.filter((c) => !hiring.includes(c) && c.id !== "sam");
const part = (card, cls) => card.querySelector("." + cls);

const SOFT = "cubic-bezier(.32,.72,0,1)", EVEN = "cubic-bezier(.6,0,.2,1)";
let speed = 1;
const moves = new Set();
function move(el, frames, ms, { delay = 0, easing = SOFT } = {}) {
  const m = el.animate(frames, { duration: ms / speed, delay: delay / speed, easing, fill: "both" });
  moves.add(m);
  // Written by hand: commitStyles may write an old value while the film's clock moves animations itself.
  return m.finished.then(() => { for (const [k, v] of Object.entries(frames)) if (k !== "easing" && k !== "offset") el.style[k] = v.at(-1); m.cancel(); }, () => {}).finally(() => moves.delete(m));
}
function reset(name = "packed", o = {}) {
  const state = name === "full" ? "packed" : name;
  if (!["packed", "free", "thursday", "booked", "sure"].includes(state)) throw new Error(`week has no state "${name}"`);
  for (const m of [...moves]) m.cancel();
  moves.clear(); speed = 1;
  const packed = state === "packed", late = !packed && state !== "free", rings = o.rings === true ? HIRING : o.rings ?? [];
  [...$("days").children].forEach((d, i) => d.classList.toggle("now", i === (late ? 3 : 0)));
  for (const c of all) { c.style.opacity = 1; c.style.transform = "none"; c.style.zIndex = c.parentElement.style.zIndex = ""; part(c, "in").style.clipPath = ""; c.style.filter = "none"; }
  hiring.forEach((c) => { c.style.opacity = packed ? 1 : 0; part(c, "ring").style.opacity = rings.includes(c.id) ? 1 : 0; part(c, "ring").style.transform = "none"; });
  $("sam").style.opacity = late && state !== "thursday" ? 1 : 0;
  $("mark").style.opacity = state === "sure" ? 0 : 1;
}
// The shadow follows the card's cut, so it stays true while the card gets lower.
const FLAT = "drop-shadow(0 0 0 rgb(16 18 26 / 0)) drop-shadow(0 0 0 rgb(16 18 26 / 0))", HIGH = document.documentElement.dataset.theme === "dark"
  ? "drop-shadow(0 0 .7px rgb(255 255 255 / .55)) drop-shadow(0 4px 9px rgb(0 0 0 / .4))"
  : "drop-shadow(0 0 .7px rgb(16 18 26 / .32)) drop-shadow(0 4px 7px rgb(16 18 26 / .09))";
const beats = {
  ring: ({ id }) => move(part($(id), "ring"), { opacity: [0, 1], transform: ["scale(1.05)", "none"] }, 300),
  unring: () => Promise.all(hiring.map((c) => move(part(c, "ring"), { opacity: [getComputedStyle(part(c, "ring")).opacity, 0] }, 300))),
  /** Up together, then together into one small pile round x, y; every card ends as low as the lowest. */
  take({ x = 640, y = 400 }) {
    const todo = [];
    hiring.forEach((c, i) => {
      const r = c.getBoundingClientRect(), h = c.offsetHeight, dx = x - (r.x + r.width / 2), dy = y - (r.y + LOW / 2) + (i - 1.5) * 9;
      c.style.zIndex = 10 - i; c.parentElement.style.zIndex = 10 - i;
      todo.push(
        move(c, { transform: ["translate(0px,0px)", "translate(0px,-8px)", `translate(${dx}px,${dy}px)`], easing: ["ease-out", EVEN], offset: [0, .24, 1] }, 700, { easing: "linear" }),
        move(c, { filter: [FLAT, HIGH] }, 260),
        move(part(c, "ring"), { opacity: [getComputedStyle(part(c, "ring")).opacity, 0] }, 170),
        move(part(c, "in"), { clipPath: ["inset(0px 0px 0px 0px round 10px)", `inset(0px 0px ${h - LOW}px 0px round 10px)`] }, 480, { delay: 170, easing: EVEN }),
      );
    });
    for (const c of rest) todo.push(move(c, { transform: ["none", "scale(.985)", "none"] }, 520, { delay: 170, easing: "ease-in-out" }));
    return Promise.all(todo);
  },
  sam: () => Promise.all([move($("sam"), { opacity: [0, 1] }, 220), move($("sam"), { transform: ["translateY(8px) scale(.94)", "none"] }, 450)]),
  land: () => { $("sam").style.opacity = 1; return Promise.resolve(); },
  sure: () => move($("mark"), { opacity: [1, 0] }, 300, { easing: "ease" }),
};
window.piece = {
  ready: Promise.all([document.fonts.load('500 17px "Funnel Sans Variable"'), ...["pastries", "machine", "beans", "team", "latte", "sam", "pool", "counter"].map((n) => { const i = new Image(); i.src = `${n}.jpg`; return i.decode().catch(() => {}); })]).then(() => {}),
  reset,
  do(beat, o = {}) { if (!beats[beat]) return Promise.reject(new Error(`week has no beat "${beat}"`)); speed = o.speed ?? 1; return Promise.resolve(beats[beat](o)).then(() => {}); },
  rect(name) { const r = $(name)?.getBoundingClientRect(); return r ? { x: r.x, y: r.y, width: r.width, height: r.height } : null; },
};
reset(new URLSearchParams(location.search).get("state") ?? "packed");
