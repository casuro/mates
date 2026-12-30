// Which models a mate on this Mac can run on: what Claude Code and Codex themselves list (agents/*.cjs
// `models`), as `AgentModels` in src/types.ts, and what of a mate's choice a turn is started with. Reading a
// list asks no model anything. No model is named in this app.
//
//   agents  { claude: { models(signal), installed() }, codex: ... }
//           models() => { models: [{ ...AgentModel, run? }], version?, update? }, or fails; `run` is the agent's
//           own word for what the window does not need: { id } to start it by, { tier } for its Fast, { about } what it says of it
//           installed() => a word that changes with the installed copy, or null when there is none
//   on      () when a list changed

const LIMIT = 20_000;
/** How the tools describe their small models, the surest words first. */
const QUICK = [/\b(fastest|quick|affordable)\b/i, /\b(simpler|easier|smaller|small)\b/i];

function createModels({ agents, on = () => {}, limit = LIMIT }) {
  const last = {}; // agent -> { models, version?, update? }; missing: not read
  const copies = {}, reading = {};
  let closed = false;

  function read(agent) {
    if (reading[agent]) return reading[agent].over;
    const stop = new AbortController(), clock = setTimeout(() => stop.abort(), limit);
    const over = (async () => {
      try {
        const copy = await agents[agent].installed();
        const next = copy ? await agents[agent].models(stop.signal) : { models: [] };
        if (closed) return;
        const news = JSON.stringify(next) !== JSON.stringify(last[agent]);
        last[agent] = next;
        copies[agent] = copy;
        if (news) on();
      } catch (e) { if (!closed) console.error(`[mates] the models of ${agent} could not be read: ${e.message}`); } // what was known stays
      finally { clearTimeout(clock); delete reading[agent]; }
    })();
    reading[agent] = { over, stop };
    return over;
  }

  const find = (agent, id) => { const all = last[agent].models; return (id && all.find((m) => m.id === id && !m.needs)) || all.find((m) => m.default); };
  /** A mate's choice as far as its tool has it: { model?, effort?, fast? }. As it was saved while the list is not known. */
  function fit(agent, { model, effort, fast }) {
    if (!last[agent]) return { ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...(fast ? { fast: true } : {}) };
    const m = find(agent, model);
    return {
      ...(model && m?.id === model ? { model } : {}),
      ...(m?.efforts.some((e) => e.id === effort) ? { effort } : {}),
      ...(fast && m?.fast ? { fast: true } : {}),
    };
  }

  return {
    fit,
    /** For the window. */
    state: () => Object.fromEntries(Object.keys(agents).map((a) => [a, { ...last[a], models: (last[a]?.models || []).map(({ run, ...m }) => m) }])),
    /** Everything is read again: who is signed in, or what is installed, may have changed. */
    refresh: () => Promise.all(Object.keys(agents).map(read)),
    /** Whether another copy was installed meanwhile, as when the person comes back from updating it. */
    async look() { await Promise.all(Object.keys(agents).map(async (a) => { if ((await agents[a].installed()) !== copies[a]) await read(a); })); },
    /**
     * What a turn is started with: { model?, effort?, fast?, tier? }, each left out where the tool has no such
     * thing. The tool's own default is named too: a conversation would else go on with the model it last had.
     */
    async turn(agent, saved) {
      if (!last[agent]) await read(agent);
      const mine = fit(agent, saved);
      if (!last[agent]) return mine;
      const m = find(agent, mine.model), effort = mine.effort || m?.effort;
      return m ? { model: m.run?.id || m.id, ...(effort ? { effort } : {}), ...(mine.fast ? { fast: true, ...(m.run?.tier ? { tier: m.run.tier } : {}) } : {}) } : {};
    },
    /** A small fast one of the tool's, thinking little, for work beside a mate's own. By the tool's own words for it; where none says so, its default. */
    async quick(agent) {
      if (!last[agent]) await read(agent);
      const there = (last[agent]?.models || []).filter((m) => !m.needs), m = QUICK.map((q) => there.find((x) => q.test(x.run?.about || ""))).find(Boolean) || there.find((x) => x.default);
      return m ? { model: m.run?.id || m.id, ...(m.efforts.some((e) => e.id === "low") ? { effort: "low" } : {}) } : {};
    },
    async close() { closed = true; const all = Object.values(reading); for (const r of all) r.stop.abort(); await Promise.all(all.map((r) => r.over)); },
  };
}

/** The tools' ids for how hard to think, as a person reads them. */
const EFFORT = { xhigh: "Extra high" };
const effort = (id) => ({ id, name: EFFORT[id] || `${id[0].toUpperCase()}${id.slice(1)}` });

module.exports = { createModels, effort };
