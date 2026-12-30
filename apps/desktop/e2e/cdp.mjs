// A small client for the debugging protocol: the window, a mate's page and the main process.
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function until(what, test, ms = 15000) {
  const end = Date.now() + ms; let last;
  for (;;) {
    try { const v = await test(); if (v) return v; last = v; } catch (e) { last = e.message; }
    if (Date.now() > end) throw new Error(`Waited ${ms / 1000}s for: ${what}${last ? ` (last: ${String(last).slice(0, 300)})` : ""}`);
    await sleep(100);
  }
}
export const targets = async (port) => (await fetch(`http://127.0.0.1:${port}/json/list`)).json();

export async function connect(url) {
  const ws = new WebSocket(url);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = () => j(new Error(`No answer at ${url}`)); });
  const waiting = new Map(), heard = []; let next = 0;
  ws.onmessage = ({ data }) => { const m = JSON.parse(data); if (m.id) { const w = waiting.get(m.id); waiting.delete(m.id); m.error ? w.reject(new Error(m.error.message)) : w.resolve(m.result); } else heard.push(m); };
  ws.onclose = () => { for (const w of waiting.values()) w.reject(new Error("The connection closed.")); waiting.clear(); };
  const send = (method, params = {}) => new Promise((resolve, reject) => { if (ws.readyState !== 1) return reject(new Error("The connection closed.")); const id = ++next; waiting.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params })); });
  async function run(expression, more = {}) {
    const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, ...more });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  }
  return { send, run, heard, close: () => ws.close() };
}
