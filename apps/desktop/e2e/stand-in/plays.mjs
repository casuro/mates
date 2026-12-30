// What the stand-in mates do when asked something, chosen by the words of the message. Each step is a
// real call to the app's tools; only the thinking is written down here beforehand.
import { sleep } from "./common.mjs";

export const LETTER = "Hi Dana,\n\nI wanted to ask whether you had a chance to look at quote Q-118 for the four desks (EUR 1,240).\n\nIf anything is unclear, I am happy to help.\n\nBest,\nSam";
const url = (p) => /https?:\/\/[^\s]+/.exec(p)?.[0];

/** An app's builder (electron/local-apps/builder.cjs): its page says what it was asked for. */
async function build({ prompt, tool, say }) {
  if (/^Slowly/.test(prompt)) { say("This takes a moment."); await sleep(4000); }
  for (const [name, args] of [["write_file", { path: "src/app/page.tsx", text: `<h1>${prompt}</h1>\n` }], ["check", {}], ["finish", { done: `Built: ${prompt}` }]]) { const r = await tool(name, args); if (r.error) throw new Error(`${name}: ${r.text}`); }
  say(`Built: ${prompt}`);
}

export async function play({ prompt, system, tools, tool, say }) {
  if (tools?.some((t) => t.name === "finish")) return build({ prompt, tool, say });
  let seen = "";
  const must = async (name, args) => { const r = await tool(name, args); if (r.error) throw new Error(`${name}: ${r.text}`); seen = r.text; return r.text; };
  const ref = (name) => { const m = new RegExp(`\\[(e\\d+)\\] [^\\n"]*"${name}`).exec(seen); if (!m) throw new Error(`"${name}" is not on the page:\n${seen}`); return m[1]; };
  const compose = async (subject = "Quote Q-118") => {
    await must("open", { url: url(prompt) });
    await must("type", { ref: ref("To"), text: "dana@hillstreet.example" });
    await must("type", { ref: ref("Subject"), text: subject });
    await must("type", { ref: ref("Message"), text: LETTER });
  };
  const send = async () => { const r = await tool("click", { ref: ref("Send"), why: "The reminder about quote Q-118" }); say(r.error ? `Not sent. ${r.text}` : /Message sent/.test(r.text) ? "The reminder to Dana is sent." : `Not sure: ${r.text}`); };

  if (/^Hello/.test(prompt)) return say("Hello. **Three** things are open:\n\n| Who | What | Since |\n|---|---|---|\n| Dana Reed | Quote Q-118 | Monday |\n| Omar Aziz | Invoice 2041 | Friday |\n\nShall I write to Dana?");
  if (/^Write to Dana/.test(prompt)) { say("I will write the reminder and show it to you before it goes."); await compose(); return send(); }
  if (/^Ask for a quote/.test(prompt)) {
    await must("open", { url: url(prompt) });
    await must("type", { ref: ref("Company"), text: "Test Office" }); await must("type", { ref: ref("How many people"), text: "12" });
    await must("click", { ref: ref("I agree"), why: "The form needs it" });
    const r = await tool("click", { ref: ref("Request quote"), why: "To get a price" }); return say(r.error ? `Not asked. ${r.text}` : "Asked for the quote.");
  }
  if (/^Press /.test(prompt)) { // Press "Delete the draft" at http://...
    const name = /"([^"]+)"/.exec(prompt)[1]; await must("open", { url: url(prompt) });
    const r = await tool("click", { ref: ref(name), why: "You asked for it" }); return say(r.error ? `Not done. ${r.text}` : `Pressed ${name}.`);
  }
  if (/^Open /.test(prompt)) return say(`Read: ${(await must("open", { url: url(prompt) })).slice(0, 1500)}`);
  if (/^Sign in/.test(prompt)) {
    await must("open", { url: url(prompt) });
    const r = await tool("type", { ref: ref("Password"), text: "hunter2" }); say(r.error ? `I may not type that: ${r.text}` : "TYPED A PASSWORD");
    const back = await tool("hand_over_browser", { what: "Sign in to Test Mail" }); return say(back.text);
  }
  if (/^Take your time/.test(prompt)) { say("Working through the list."); for (let i = 0; i < 600; i++) { await tool("list_files"); await sleep(200); } return; }
  if (/^Slow/.test(prompt)) { await sleep(Number(/\d+/.exec(prompt)?.[0] || 3) * 1000); return say(`Done: ${prompt.replace(/\n+/g, " / ")}`); }
  if (/^Remember/.test(prompt)) { await must("remember", { line: "Dana prefers short emails." }); await must("write_file", { name: "open-quotes.csv", text: "who,what\nDana,Q-118\n" }); return say("Noted."); }
  if (/^What do you know/.test(prompt)) return say(`Notes: ${system.split("# Your notes\n")[1]}`);
  if (/^Look back for/.test(prompt)) return say(`Found: ${(await must("read_chat", { find: /for (.+)/.exec(prompt)[1] })).split("\n\n").slice(1).map((t) => t.slice(0, 80)).join(" / ")}`);
  if (/^Every weekday/.test(prompt)) { await must("routines", { action: "create", name: "Morning check", task: "Tell me what needs chasing.", every: "weekday", at: "09:00" }); return say("I will look every weekday at 9."); }
  if (/^Which colour/.test(prompt)) { const r = await tool("ask_owner", { question: "Which colour should the desks be?", choices: ["Oak", "White", "Black"] }); return say(r.text); }
  if (/^Escape/.test(prompt)) { const a = await tool("read_file", { name: "../mate.json" }), b = await tool("read_file", { name: "/etc/hosts" }); return say(`${a.error} ${b.error}`); }
  if (/^Break/.test(prompt)) throw new Error("You've hit your limit. Resets 6pm.");
  if (/routine "/.test(prompt)) return say(`Routine done: ${/routine "([^"]+)"/.exec(prompt)[1]}.`);
  return say(`You said: ${prompt}`);
}
