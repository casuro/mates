// The film's clock inside a piece. Put it FIRST in <head>, as a plain script: <script src="../clock.js"></script>
// Alone the page is not changed: everything runs on the browser's own time. Once the film calls clock.drive(), time in this page (and in the
// pages inside it) only moves when the film says so: a pause holds, and any moment can be drawn (?at=scene,seconds).
(() => {
  if (window.clock) return;
  const w = window, D = Date, perf = performance, now0 = perf.now.bind(perf), raf0 = w.requestAnimationFrame.bind(w), caf0 = w.cancelAnimationFrame.bind(w);
  const st0 = w.setTimeout.bind(w), ct0 = w.clearTimeout.bind(w), si0 = w.setInterval.bind(w), ci0 = w.clearInterval.bind(w);
  const real = { now: now0, raf: raf0, setTimeout: st0, setInterval: si0, clearInterval: ci0 };
  const START = D.now() - now0();
  let driven = false, T = 0, seq = 1e6, timers = new Map(), frames = new Map();
  const time = () => (driven ? T : now0());
  const call = (f, ...a) => { try { typeof f === "function" ? f(...a) : (0, eval)(f); } catch (e) { console.error(e); } };

  const native = (id, e) => { e.stop = e.every != null ? (e.n = si0(() => call(e.fn, ...e.args), e.every), ci0) : (e.n = st0(() => { timers.delete(id); call(e.fn, ...e.args); }, e.ms), ct0); };
  const add = (fn, ms, args, every) => { const id = ++seq; ms = Math.max(0, +ms || 0); const e = { fn, args, ms, due: time() + ms, every: every ? Math.max(4, ms) : null }; timers.set(id, e); if (!driven) native(id, e); return id; };
  const drop = (id) => { const e = timers.get(id); if (e) { e.stop?.(e.n); timers.delete(id); } else if (id != null) { ct0(id); } };
  w.setTimeout = (fn, ms, ...a) => add(fn, ms, a, false);
  w.setInterval = (fn, ms, ...a) => add(fn, ms, a, true);
  w.clearTimeout = w.clearInterval = drop;
  w.requestAnimationFrame = (fn) => { const id = ++seq, e = { fn }; frames.set(id, e); if (!driven) e.n = raf0((t) => { frames.delete(id); call(fn, t); }); return id; };
  w.cancelAnimationFrame = (id) => { const e = frames.get(id); if (e?.n) caf0(e.n); frames.delete(id); };
  perf.now = time;
  class FilmDate extends D { constructor(...a) { if (a.length) super(...a); else super(FilmDate.now()); } static now() { return Math.round(START + time()); } }
  w.Date = FilmDate;

  // The film sits in a page that people scroll. What a piece brings into view or gives the focus moves only what scrolls inside it, never the page around.
  const inside = (el, o) => {
    const smooth = o?.behavior ?? "auto", by = (how, a, b, from, to) => (how === "center" ? (a + b) / 2 - (from + to) / 2 : how === "end" ? b - to : how === "nearest" ? (a >= from && b <= to ? 0 : (a < from) === (b - a < to - from) ? a - from : b - to) : a - from);
    const block = typeof o === "object" ? o?.block ?? "start" : o === false ? "end" : "start", inline = typeof o === "object" ? o?.inline ?? "nearest" : "nearest";
    for (let p = el.parentElement; p; p = p.parentElement) {
      const c = getComputedStyle(p), y = /auto|scroll|hidden/.test(c.overflowY) && p.scrollHeight > p.clientHeight, x = /auto|scroll|hidden/.test(c.overflowX) && p.scrollWidth > p.clientWidth;
      if (!x && !y) continue;
      const a = el.getBoundingClientRect(), b = p.getBoundingClientRect(), k = b.width / p.offsetWidth || 1, t = b.top + p.clientTop * k, l = b.left + p.clientLeft * k;
      p.scrollBy({ top: y ? by(block, a.top, a.bottom, t, t + p.clientHeight * k) / k : 0, left: x ? by(inline, a.left, a.right, l, l + p.clientWidth * k) / k : 0, behavior: smooth });
    }
  };
  if (w.parent !== w) {
    Element.prototype.scrollIntoView = function (o) { inside(this, o); };
    const focus = HTMLElement.prototype.focus;
    HTMLElement.prototype.focus = function (o) {
      let page = null; try { page = w.top.document; } catch {}
      const had = page?.activeElement;
      focus.call(this, { ...o, preventScroll: true });
      if (page && page.activeElement !== had && page.activeElement?.tagName === "IFRAME") { if (had && had !== page.body) focus.call(had, { preventScroll: true }); else page.activeElement.blur(); }
    };
  }
  // Libraries line up a Web Animation with performance.now(): keep that right when our time stood still for a while.
  const S = Object.getOwnPropertyDescriptor(Animation.prototype, "startTime"), shift = () => (driven ? (document.timeline.currentTime ?? 0) - T : 0);
  Object.defineProperty(Animation.prototype, "startTime", { configurable: true, get() { const v = S.get.call(this); return typeof v === "number" ? v - shift() : v; }, set(v) { S.set.call(this, typeof v === "number" ? v + shift() : v); } });

  const kids = () => [...document.querySelectorAll("iframe")].flatMap((f) => { try { return f.contentWindow?.clock ? [f.contentWindow.clock] : []; } catch { return []; } });
  const moving = () => document.getAnimations().filter((a) => a.playState !== "finished" && a.playState !== "idle");
  w.clock = {
    real,
    get driven() { return driven; },
    now: time,
    drive() {
      if (!driven) {
        T = now0(); driven = true;
        for (const e of timers.values()) e.stop?.(e.n);
        for (const e of frames.values()) if (e.n) caf0(e.n);
      }
      kids().forEach((k) => k.drive());
    },
    /** Moves time on. `byHand`: running animations are moved too, for a still. */
    advance(ms, byHand = false) {
      if (!driven) w.clock.drive();
      const to = T + ms;
      for (let n = 0; n < 5000; n++) {
        let id = null, e = null;
        for (const [i, x] of timers) if (x.due <= to && (!e || x.due < e.due)) { id = i; e = x; }
        if (!e) break;
        T = Math.max(T, e.due);
        if (e.every != null) e.due += e.every; else timers.delete(id);
        call(e.fn, ...e.args);
      }
      T = to;
      const batch = [...frames]; frames.clear();
      for (const [, e] of batch) call(e.fn, T);
      if (byHand) for (const a of moving()) { const end = a.effect?.getComputedTiming().endTime ?? 0, t = (+a.currentTime || 0) + ms; if (t >= end && Number.isFinite(end)) { try { a.finish(); } catch {} } else { a.pause(); a.currentTime = t; } }
      kids().forEach((k) => k.advance(ms, byHand));
    },
    /** Stops and starts what the browser itself moves (CSS animations, transitions, Web Animations). */
    hold(on) { for (const a of moving()) { if (on && a.playState === "running") a.pause(); else if (!on && a.playState === "paused") a.play(); } kids().forEach((k) => k.hold(on)); },
  };
})();
