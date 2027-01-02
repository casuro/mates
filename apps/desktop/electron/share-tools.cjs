// The copy of a mate that its owner can share by link, for the mate itself: it reads the file and writes what its owner wants in it, as they would in
// the Share dialog. Nothing goes out from here: only its owner's own press of "Copy link" shares it. A refusal is a sentence the mate reads.

const text = (t) => [{ type: "text", text: t }];
const LONGEST = 200_000; // characters of a mate's file (apps/web/src/lib/mate-file.ts)

/** `share`: () => cloud.mateShare; `cloudOf`: (id) => its side in the cloud, or null; `signedIn`: () => whether its owner is. */
function createShareTools({ engine, share, cloudOf, signedIn }) {
  /** Its side in the cloud, in a turn of its owner's own message. */
  function asked(id) {
    if (!engine.ownerTurn(id)) throw new Error("Nothing was done: the copy to share needs your owner's own message, and this turn was not started by one.");
    const there = signedIn() ? cloudOf(id) : null;
    if (!there) throw new Error("Your owner has to sign in before you can be shared.");
    return there;
  }
  const tools = {
    share_copy_read: {
      description: "The copy of you that your owner can share by link, as one Markdown file: your name and face, your job, and the sections What it knows, Routines, Lessons and Apps.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      run: async (id) => text((await share().get(asked(id))).start),
      said: () => ({ text: "Looked at its copy to share", doing: "Looking at its copy to share" }),
    },
    share_copy_write: {
      description: `Prepare the copy of you that your owner can share, when they ask for that or want something in it or out of it. Read it with share_copy_read first and give back the whole file, in the same form. It changes nothing about you and shares nothing: your owner looks at it and presses Copy link.
Whoever has the link can read all of it, so put in only what your owner asked for, and nothing private: no names, contacts or details of other people, no passwords.
- "## What it knows": "- " and one fact on each line.
- "## Routines": "- Weekly plan: every Monday at 08:00", and what to do on the lines below, two spaces in.
- "## Lessons": "### " and the title, "> " and the description, then the whole lesson as lesson_read gives it: its about, and every step as "1. " and its do, with all of its notes in a paragraph below, three spaces in. Without the notes nobody can be taught it.
- "## Apps": "- [Name](https://address)", only for an app that is live.`,
      inputSchema: { type: "object", properties: { text: { type: "string", maxLength: LONGEST, description: "The whole file." } }, required: ["text"], additionalProperties: false },
      async run(id, a, signal) {
        const there = asked(id), file = typeof a.text === "string" ? a.text : "";
        if (!file.trim()) throw new Error("The file is empty.");
        if (file.length > LONGEST) throw new Error("The file is too long.");
        if (signal?.aborted) throw new Error("This turn is over.");
        const cut = (await share().prepare(there, file)).trim() !== file.trim();
        return text(`${cut ? "Something that looked private was taken out of it. " : ""}The copy is ready, and not shared yet. Your owner finds a Share button here in the chat: they look it over and press Copy link.`);
      },
      said: () => ({ text: "Prepared a copy to share", doing: "Preparing a copy to share", share: true }),
    },
  };
  return { here: (id) => Boolean(signedIn() && cloudOf(id)), tools };
}

module.exports = { createShareTools };
