// Notifications to iPhones that are not connected, through Expo's push service, as the server sends its own (apps/web/convex/mates/push.ts). They pass
// Expo and Apple, so what a mate said is in one only where the person asked for that on the phone. No Electron here.

const { preview } = require("./trim.cjs");

const SEND = "https://exp.host/--/api/v2/push/send", RECEIPTS = "https://exp.host/--/api/v2/push/getReceipts";
/** Expo has a receipt ready within this long of accepting a notification. */
const RECEIPTS_AFTER = 15 * 60_000, PATIENCE = 20_000, WORDS = 140;

const isToken = (v) => typeof v === "string" && v.length <= 200 && /^Expo(nent)?PushToken\[[^\]\s]+\]$/.test(v);

/** `kind`: "done", "failed" or "needs". `said`: the reply, or what is asked. */
function wording({ kind, name, said }, words) {
  const own = words && kind !== "failed" ? preview(said, WORDS) : "";
  return { title: name, body: own || (kind === "done" ? "Sent you a reply." : kind === "failed" ? "Could not finish." : "Needs you.") };
}

/** `dead`: (token) => nobody is behind it any more: the app was removed, or its notifications are off. */
function createPush({ fetch = globalThis.fetch, dead, receiptsAfter = RECEIPTS_AFTER }) {
  const timers = new Set();
  async function post(url, body) {
    const answer = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(PATIENCE) });
    if (!answer.ok) throw new Error(`HTTP ${answer.status}`);
    return (await answer.json())?.data;
  }
  const isDead = (ticket) => ticket?.status === "error" && ticket.details?.error === "DeviceNotRegistered";
  function look(sent) {
    const timer = setTimeout(() => {
      timers.delete(timer);
      void post(RECEIPTS, { ids: sent.map((s) => s.id) }).then((receipts) => { for (const s of sent) if (isDead(receipts?.[s.id])) dead(s.token); }).catch(() => {});
    }, receiptsAfter);
    timer.unref?.();
    timers.add(timer);
  }
  return {
    /** `phones`: [{ token, words }]. */
    async send(phones, notice) {
      if (!phones.length) return;
      try {
        const tickets = await post(SEND, phones.map(({ token, words }) => ({ to: token, ...wording(notice, words), sound: "default", data: { mateId: notice.mateId, mac: true } }))), sent = [];
        phones.forEach(({ token }, i) => {
          const ticket = Array.isArray(tickets) ? tickets[i] : null;
          if (isDead(ticket)) dead(token);
          else if (ticket?.status === "ok") sent.push({ id: ticket.id, token });
          else console.error(`[phone] a notification was not accepted: ${String(ticket?.details?.error ?? "no reason given").slice(0, 60)}`);
        });
        if (sent.length) look(sent);
      } catch (e) { console.error(`[phone] a notification could not be sent: ${/^HTTP \d+$/.test(e.message) ? e.message : e.name}`); }
    },
    close() { for (const timer of timers) clearTimeout(timer); timers.clear(); },
  };
}

module.exports = { createPush, isToken, wording };
