// What somebody new still has to do on the server's own page before they may spend anything there. Nothing, here: another edition may ask for
// something, and has its own file in this place (EDITIONS.md).

/** `watch(fn, args, use)`: follows one of the server's queries for as long as this sign-in lasts. `changed`: the answer is another now. */
function createFirstStep(_ways) {
  return {
    /** Signed in: whatever it has to ask the server, it asks now. */
    begin() {},
    forget() {},
    /** For a reason why nothing may be spent: { label, path } of the page to open, as a button says it, or null when that would not help. */
    of: (_why) => null,
    /** The reason, in the words for this person. */
    say: (why) => why,
  };
}

module.exports = { createFirstStep };
