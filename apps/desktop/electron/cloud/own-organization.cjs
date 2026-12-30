// Someone new belongs to no organization, and nothing on the service can be used without one. The web makes them their own as they
// first arrive (ensureOwnOrganization in apps/web/convex/core/organizations/main.ts); signing in from this app passes no page of the
// web, so the app asks for it. The server decides: who already is somewhere gets that one, an address that may not sign up gets none.
//
//   make    asks the server for it. Only for somebody whose own list is empty: an invitation, or a place that was switched off, counts
//   retry   asks again what the person belongs to, which comes to `make` when that is still nothing
//   refusal (error) the server's own words, when it said no
//   none    () => what is said when there is no organization and no better reason
//   settled there is an answer, one way or the other: the window is told

const PATIENCE = 20_000;

function createOwnOrganization({ make, retry, refusal, none, settled }) {
  let turn = null, trouble = null; // the request under way, and why the last one came to nothing: { words, final }
  const waiting = new Set();

  function end(why) {
    turn = null;
    trouble = why;
    for (const w of [...waiting]) w(why ? new Error(why.words) : null);
  }
  const failed = (mine, words) => { if (turn !== mine) return; end({ words: words || none(), final: Boolean(words) }); settled(); };

  return {
    /** The person belongs to nothing. */
    want() {
      if (turn) return;
      const mine = turn = {};
      trouble = null;
      // Once made, it comes with the list of organizations (`came`).
      make().then(() => setTimeout(() => failed(mine), PATIENCE).unref?.(), (e) => failed(mine, refusal(e)));
    },
    came: () => end(null),
    /** Nothing can be made here, and the reason is not known. */
    cannot: () => end({ words: none(), final: true }),
    /** Asks again after a failure. Resolves once there is one. */
    again() {
      if (trouble?.final) return Promise.reject(new Error(trouble.words));
      return new Promise((resolve, reject) => {
        const done = (e) => { clearTimeout(late); waiting.delete(done); if (e) reject(e); else resolve(); };
        const late = setTimeout(done, PATIENCE, new Error(none()));
        waiting.add(done);
        if (trouble) retry();
      });
    },
    /** Signed out, or the line is let go: whoever waits is told, and nothing is kept. */
    forget() { end(waiting.size ? { words: none() } : null); trouble = null; },
    words: () => trouble?.words ?? none(),
    mayRetry: () => Boolean(trouble && !trouble.final),
  };
}

module.exports = { createOwnOrganization };
