// Which AI Wingmate asks (mac-control.cjs): the person's own Claude or ChatGPT plan on this Mac (mac-plans.cjs), or Mates Cloud. What was
// picked in Settings is kept. Until then it is the first that can be used, in that order. Autopilot is kept beside it: whether Wingmate goes ahead
// without asking yes or no, which it does until that is switched off. So is how its text on the screen looks. No Electron in this file, so tests run it.
//
//   keep     { read(), write(kept) }: { on?: "claude" | "codex" | "casuro", model?, autopilot?, text? }, or undefined; what was never picked is missing
//   agents   () => { claude: { ok }, codex: { ok } }: the tools here, or null while that is not known
//   listed   () => { claude: { models }, codex: { models } }: what they can run, as `AgentModels` in src/types.ts
//   plans    mac-plans.cjs
//   cloud    { signedIn(), openOrg(), macModels(), openMac(model) }

/** What each runs on until another is picked: `like` finds it in the list, else it is the list's own default or first, and `id` while there is no list. */
const FIRST = {
  claude: { like: /opus/i, id: "opus" },
  codex: { like: /gpt-6\.1.terra/i, id: "gpt-6.1-terra" },
  casuro: { id: "openai/gpt-6.1-terra" }, // the server's first is its default
};

/** Its text on the screen: how large, and the seconds an answer stays, 0 until the next one. The first of each is what it is until another is picked. */
const TEXT = { size: ["medium", "small", "large"], stay: [10, 30, 0] };

function createMacChoice({ keep, agents, listed, plans, cloud }) {
  const can = (on) => (on === "casuro" ? cloud.signedIn() : Boolean(agents()?.[on].ok));
  const models = (on) => (on === "casuro" ? cloud.macModels() : listed()[on].models.filter((m) => !m.needs));
  function first(on) {
    const all = models(on), { like } = FIRST[on];
    return ((like && all.find((m) => like.test(`${m.id} ${m.name}`))) || all.find((m) => m.default) || all[0] || FIRST[on]).id;
  }

  /** What was picked stays, also while it cannot be used: nothing else is paid with in its place. A model that is gone gives way to the first. */
  function chosen() {
    const { on: picked, model } = keep.read() ?? {};
    if (!picked) { const on = Object.keys(FIRST).find(can) ?? "casuro"; return { on, model: first(on) }; }
    const all = models(picked);
    return { on: picked, model: all.length && !all.some((m) => m.id === model) ? first(picked) : model };
  }

  const autopilot = () => keep.read()?.autopilot !== false;
  const text = () => ({ size: TEXT.size[0], stay: TEXT.stay[0], ...keep.read()?.text });

  return {
    /** Whether there is anything to ask. Not before the tools here were looked at, or it would be Casuro for a moment. */
    here: () => Boolean(agents()) && Object.keys(FIRST).some(can),
    /** A word that changes with what is asked and who pays. */
    payer() { const { on, model } = chosen(); return [on, model, on === "casuro" && cloud.openOrg()].join(" "); },
    /** At the press: a plan's programs take a moment to start, and `open` later finds them there. */
    warm() { const { on, model } = chosen(); if (on !== "casuro") plans.open({ on, model }).catch(() => {}); }, // `open` says what is wrong
    async open() {
      const { on, model } = chosen();
      if (on !== "casuro") return await plans.open({ on, model });
      plans.close();
      return await cloud.openMac(model);
    },
    /** `model` missing: the first there. */
    choose(on, model) {
      if (!Object.hasOwn(FIRST, on) || (model !== undefined && typeof model !== "string")) throw new Error("There is no such model.");
      keep.write({ ...keep.read(), on, model: model ?? first(on) });
    },
    autopilot,
    setAutopilot(on) {
      if (typeof on !== "boolean") throw new Error("Autopilot is on or off.");
      keep.write({ ...keep.read(), autopilot: on });
    },
    text,
    /** One of them or both; the other stays. */
    setText(next) {
      if (!Object.entries(next).every(([what, to]) => Object.hasOwn(TEXT, what) && TEXT[what].includes(to))) throw new Error("There is no such choice.");
      keep.write({ ...keep.read(), text: { ...text(), ...next } });
    },
    /** For the window. */
    state: () => ({ ...chosen(), autopilot: autopilot(), text: text(), models: cloud.macModels() }),
  };
}

module.exports = { createMacChoice };
