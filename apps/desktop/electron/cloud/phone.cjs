// A mate's phone on the server, in the shapes the window has for it (`PhoneApi` in src/types.ts). What a number costs, who may have
// one and every refusal are the server's; this passes them on.

/**
 *   api    the server's functions; rules  clients.cjs
 *   feed   (key, [[function, arguments], ...], make, tell) => what the server has now, told again when it changes
 *   ask    (kind, function, arguments, words for a failure that has none)
 *   on     { phone(mateId, phone), calls(mateId, list) }
 */
function createPhone({ api, rules, feed, ask, on, openLink, appUrl }) {
  const its = (mateId) => ({ mateId });
  const again = "Try again.";

  const phoneOf = (state, request) => {
    if (!state) throw new Error("Phone numbers are not available here.");
    const { line } = state;
    return {
      // In the web's words. A number a mate already has is drawn whatever this says.
      unavailable: line || state.configured ? null : "Phone numbers are not switched on for this deployment yet.",
      line: line && { phoneNumber: line.phoneNumber, status: line.status, releaseAt: line.releaseAt, ownerCallerNumber: line.ownerCallerNumber, verifying: line.verifying, hasPin: line.hasPin, pinLockedUntil: line.pinLockedUntil },
      // As the web app says it before anything is asked for. What is really charged comes with `check`.
      price: { cents: rules().phonePriceCents("monthly"), interval: "monthly", creditsPerMinute: rules().PHONE_CREDITS_PER_MINUTE },
      ineligible: state.eligibility.ok ? null : state.eligibility.reason,
      upgradeUrl: state.upgradeUrl ? new URL(state.upgradeUrl, appUrl()).href : null,
      request: request && { id: request.id, status: request.status, phoneNumber: request.phoneNumber, declineReason: request.declineReason },
    };
  };
  const callOf = (c) => ({
    id: c._id, direction: c.direction, role: c.role, otherParty: c.otherParty, startedAt: c.startedAt, endedAt: c.endedAt, seconds: c.seconds,
    outcome: c.outcome, summary: c.summary, reportState: c.reportState, reportAttempts: c.reportAttempts, transcriptLines: c.transcriptLines,
  });

  return {
    get: async (id) => feed(`phone:${id}`, [[api().mates.phone.line, its(id)], [api().mates.phoneRequests.forMate, its(id)]], phoneOf, (phone) => on.phone?.(id, phone)),
    calls: async (id) => feed(`calls:${id}`, [[api().mates.phone.calls, { mateId: id, limit: 20 }]], (list) => list.map(callOf), (list) => on.calls?.(id, list)),
    async said(_id, callId) { return ((await ask("query", api().mates.phone.call, { callId }, `The call could not be read. ${again}`))?.transcript || []).map(({ speaker, text }) => ({ speaker, text })); },

    check: (id) => ask("action", api().mates.phoneActions.paymentCheck, its(id), `The card could not be checked. ${again}`),
    /** The page it opens ends in the web app, which makes the new card the one charged. */
    async addCard(id) {
      const { url } = await ask("action", api().mates.phoneActions.cardSetupSession, its(id), `The page to add a card could not be opened. ${again}`);
      openLink(url);
    },
    askAdminForCard: (id) => ask("action", api().mates.phoneActions.askAdminForCard, its(id), `Your admin could not be asked. ${again}`),
    search: (id, areaCode) => ask("action", api().mates.phoneActions.search, { mateId: id, areaCode: String(areaCode) }, `The numbers could not be read. ${again}`),
    /** Charges the card. Asked once, and never again by itself: when the end is not seen, the person looks before trying another time. */
    async buy(id, { phoneNumber, areaCode } = {}) {
      const done = await ask("action", api().mates.phoneActions.request, { mateId: id, phoneNumber: String(phoneNumber), areaCode: String(areaCode), agreed: true },
        "It is not known whether the number was bought. Look here again in a few minutes before you try another time.");
      return done.status === "pending" ? { status: "pending" } : { status: "bought", phoneNumber: done.phoneNumber, substituted: done.substituted };
    },
    async cancelRequest(_id, requestId) { await ask("mutation", api().mates.phoneRequests.cancel, { requestId }, `The request could not be taken back. ${again}`); },

    switchOff: (id) => ask("action", api().mates.phoneActions.disable, its(id), `The number could not be switched off. ${again}`),
    async verify(id) {
      const { code, expiresAt } = await ask("mutation", api().mates.phone.startOwnerVerification, its(id), `There is no code yet. ${again}`);
      return { code, expiresAt };
    },
    async forgetPhone(id) { await ask("mutation", api().mates.phone.forgetOwnerPhone, its(id), `Your phone could not be removed. ${again}`); },
    async setPin(id, pin) { await ask("mutation", api().mates.phone.setPin, { mateId: id, pin: String(pin) }, `The PIN could not be saved. ${again}`); },
    // For ../phone-tools.cjs, a mate on this Mac that calls from here: Casuro places it. `key`: the same one rings once.
    place: (id, call, otherwise) => ask("action", api().mates.phoneFromMac.call, { mateId: id, ...call }, otherwise),
    recent: (id, which) => ask("query", api().mates.phoneFromMac.recent, { mateId: id, ...which }, `The calls could not be read. ${again}`),
    /** Calls placed from a Mac that are over, and that no side of the mate has been told of. `tell`: whenever that changes. */
    finished: async (id, tell) => feed(`finished:${id}`, [[api().mates.phoneFromMac.finished, its(id)]], (list) => list, () => tell()),
    /** true: this side tells the mate, and the one in the cloud never hears of it. */
    take: (id, key) => ask("mutation", api().mates.phoneFromMac.take, { mateId: id, key }, `The call could not be read. ${again}`),
    async clearPin(id) { await ask("mutation", api().mates.phone.clearPin, its(id), `The PIN could not be removed. ${again}`); },
  };
}

module.exports = { createPhone };
