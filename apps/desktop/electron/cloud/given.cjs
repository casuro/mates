// Cards another person gave to the one signed in here (apps/web/convex/mates/board.ts, `givenToMe`): one notification for what is new.

/** `seen`: { read(organizationId), write(organizationId, at) }, when the newest one told was given. The first list there ever is tells nothing: it is old news. */
function createGiven({ seen, notify, line }) {
  return function heard(organizationId, cards) {
    const last = seen.read(organizationId), fresh = cards.filter((c) => last !== undefined && c.at > last).sort((a, b) => b.at - a.at);
    const newest = Math.max(last ?? 0, ...cards.map((c) => c.at));
    if (newest !== last) seen.write(organizationId, newest);
    if (!fresh.length) return;
    const [card] = fresh, to = { projectId: card.projectId, cardId: card._id };
    if (fresh.length === 1) notify({ kind: "card", card: to, title: `${card.by.name} gave you a card`, body: line(card.title, 200) });
    else notify({ kind: "card", card: to, title: `${fresh.length} cards for you`, body: line(fresh.map((c) => c.title).join(", "), 200) });
  };
}

module.exports = { createGiven };
