// Timers that go on while the phone is locked in the car. React Native times
// anything shorter than a second by the phone's display, which stands still
// when it is off, and a call would stand still with it. So each timer set from
// here on is also looked at whenever the car's own clock ticks
// (modules/car, CarScreen.swift), and whichever is there first runs it.
// Pure; tests/mobile-car.test.mjs.

type Run = (...args: unknown[]) => void;
type Id = number | object;
type Timer = { at: number; every: number | null; run: () => void };
export type Clock = {
  setTimeout(run: Run, ms?: number, ...args: unknown[]): Id;
  clearTimeout(id?: Id): void;
  setInterval(run: Run, ms?: number, ...args: unknown[]): Id;
  clearInterval(id?: Id): void;
};

/** Puts itself in place of the clock's timers, and returns what a tick calls. */
export function tickedTimers(clock: Clock, now: () => number = Date.now): () => void {
  const was = { ...clock, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, setInterval: clock.setInterval, clearInterval: clock.clearInterval };
  const timers = new Map<Id, Timer>();

  const clear = (id?: Id) => {
    if (id === undefined || id === null) return;
    timers.delete(id);
    // The same in React Native, whichever made it.
    was.clearTimeout(id);
  };
  clock.setTimeout = (run, ms = 0, ...args) => {
    const id: Id = was.setTimeout(() => {
      if (timers.delete(id)) run(...args);
    }, ms);
    timers.set(id, { at: now() + ms, every: null, run: () => run(...args) });
    return id;
  };
  clock.setInterval = (run, ms = 0, ...args) => {
    const timer: Timer = { at: now() + ms, every: ms, run: () => run(...args) };
    const id = was.setInterval(() => {
      // A tick may have run it a moment ago.
      if (!timers.has(id) || now() < timer.at - ms / 2) return;
      timer.at = now() + ms;
      timer.run();
    }, ms);
    timers.set(id, timer);
    return id;
  };
  clock.clearTimeout = clear;
  clock.clearInterval = clear;

  return () => {
    const due = [...timers].filter(([, timer]) => timer.at <= now()).sort(([, a], [, b]) => a.at - b.at);
    for (const [id, timer] of due) {
      // One before it may have cleared it.
      if (!timers.has(id)) continue;
      if (timer.every === null) clear(id);
      else timer.at = now() + timer.every;
      try {
        timer.run();
      } catch (error) {
        // As with any timer, one that fails stops no other.
        was.setTimeout(() => {
          throw error;
        }, 0);
      }
    }
  };
}
