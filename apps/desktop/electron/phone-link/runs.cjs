// What a mate runs on and may run on, for a phone: what the window's own picker offers for it (src/ModelPicker.tsx `providersOf`, src/RunsOn.tsx
// `changeTo`), of what can be used now. A pick is looked up here again, so nothing that is not offered is ever passed on. Pure.

const TOOLS = { claude: { name: "Claude", program: "Claude Code", provider: "anthropic" }, codex: { name: "ChatGPT", program: "Codex", provider: "openai" } };
const LINE = 200, MOST = 500;
const str = (v) => String(v ?? "").slice(0, LINE);
const allows = (host, on) => (host ?? "dynamic") === "dynamic" || (host === "cloud") === (on === "cloud");
const onOf = (m) => (m.home === "cloud" ? "cloud" : m.agent);
const signedIn = ({ cloud }) => Boolean(cloud?.account) && ["ready", "connecting"].includes(cloud.link);
/** As in the window: what is not to be chosen there is not here. */
const mayPick = (m, state) => Boolean((m.can?.agents || m.can?.models) && state.agentModels && !(m.home === "cloud" && (m.held || !signedIn(state))));

/** [{ on, name, models: [{ id, name, provider, older?, efforts, effort?, fast, chosen }] }] */
function groupsOf(m, state) {
  const now = onOf(m), groups = [];
  if (allows(m.host, "cloud") && signedIn(state)) {
    const { models = [], server } = state.cloud, list = m.modelOff && now === "cloud" && !models.some((x) => x.id === m.modelOff.id) ? [...models, m.modelOff] : models;
    groups.push({ on: "cloud", name: server?.own ? server.name : "Mates", models: list.map((x) => ({ ...x, efforts: x.efforts ?? [], fast: false, chosen: now === "cloud" && x.id === m.model })) });
  }
  for (const [on, tool] of Object.entries(TOOLS)) {
    if (!allows(m.host, on) || (state.agents && !state.agents[on]?.ok)) continue;
    const models = state.agentModels[on]?.models ?? [];
    groups.push({ on, name: tool.program, models: models.length
      ? models.filter((x) => !x.needs).map((x) => ({ ...x, efforts: x.efforts ?? [], fast: Boolean(x.fast), provider: tool.provider, chosen: now === on && (m.model ? x.id === m.model : Boolean(x.default)) }))
      : [{ id: "", name: tool.name, provider: tool.provider, efforts: [], fast: false, chosen: now === on }] });
  }
  return groups.filter((g) => g.models.length);
}

/** For the message box: { name, provider }, or null where nothing can be chosen. */
function modelOf(m, state) {
  if (!mayPick(m, state)) return null;
  const x = groupsOf(m, state).flatMap((g) => g.models).find((one) => one.chosen), tool = TOOLS[onOf(m)];
  return x ? { name: str(x.name), provider: str(x.provider) } : { name: tool?.name ?? "Model", provider: tool?.provider ?? "casuro" };
}
/** `PhoneModels` of protocol.ts. */
function modelsFor(m, state) {
  if (!mayPick(m, state)) return [];
  let left = MOST;
  return groupsOf(m, state).map(({ on, name, models }) => {
    // Where there are more than a phone lists, the older ones go first.
    const list = [...models.filter((x) => x.chosen || !x.older), ...models.filter((x) => !x.chosen && x.older)].slice(0, left);
    left -= list.length;
    return { on, name: str(name), models: list.map((x) => ({
      id: String(x.id), name: str(x.name), provider: str(x.provider), ...(x.older ? { older: true } : {}), ...(x.chosen ? { chosen: true } : {}),
      ...(x.efforts.length ? { efforts: x.efforts.slice(0, 20).map((e) => ({ id: String(e.id), name: str(e.name) })) } : {}),
      ...(x.chosen && (m.effort ?? x.effort) ? { effort: String(m.effort ?? x.effort) } : {}),
    })) };
  }).filter((g) => g.models.length);
}
/** What `update` is told for a pick, {} when it is as it was, or null when it is not offered. */
function changeFor(m, state, { on, id, effort } = {}) {
  if (!mayPick(m, state)) return null;
  const x = groupsOf(m, state).find((g) => g.on === on)?.models.find((one) => one.id === id);
  if (!x || x.id === m.modelOff?.id && !x.chosen || (effort !== undefined && !x.efforts.some((e) => e.id === effort))) return null;
  if (x.chosen) return effort === undefined || effort === (m.effort ?? x.effort) ? {} : { effort };
  const home = on === "cloud" ? "cloud" : "mac", same = on === onOf(m), kept = effort ?? (same && x.efforts.some((e) => e.id === m.effort) ? m.effort : "");
  return { ...(home !== m.home ? { home } : {}), ...(on !== "cloud" ? { agent: on, fast: Boolean(same && m.fast && x.fast) } : {}), ...(id ? { model: id } : {}), effort: kept };
}

module.exports = { changeFor, modelOf, modelsFor };
