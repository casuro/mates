// What a mate on this Mac may do without its owner's yes, by the mode its owner chose in the prompt box.
// Everything that would ask has a kind; this table says which kinds go through. A question of the mate,
// a sign-in and what is refused outright are not in it: no mode answers those.
//
//   fill     writes where the mate works: a draft, a document, a file, a routine of its own
//   leaves   sends, posts, books, submits, or tells a site something
//   pay, delete, access   costs money, takes away what is there, lets somebody in
//   unclear  cannot be read well enough to know that it is none of those three

const LETS = {
  ask: [],
  edits: ["fill"],
  auto: ["fill", "leaves"],
  full: ["fill", "leaves", "pay", "delete", "access", "unclear"],
};
const APPROVALS = Object.keys(LETS);
/** Anything this does not know is asked about. */
const waives = (mode, kind) => Object.hasOwn(LETS, mode) && LETS[mode].includes(kind);

/**
 * Whether its owner sees a task whole, and says yes, before it goes to this outside agent, in every mode, as in the cloud: until they said
 * always for that agent, and even then for words that somebody else wrote, or while it has as many open jobs as `OPEN_MOST` (`open`). This is the one place that says so. `autoSend` is what the server
 * says of the agent; one from before there was an always says nothing, and cannot be told either (`canAlways`). Nor is it
 * offered where it is so already.
 */
const OPEN_MOST = 20;
const asksOutside = (agent, { othersWords, open = 0 } = {}) => agent.autoSend !== true || Boolean(othersWords) || open >= OPEN_MOST;
const canAlways = (agent) => agent.autoSend === false;

module.exports = { APPROVALS, waives, asksOutside, canAlways };
