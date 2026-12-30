import { defineTool, useAgentStart, useDelivery, usePersistentState } from "@flue/runtime";
import type { DeliveredMessage } from "@flue/runtime";
import { anyApi } from "convex/server";
import { ConvexError } from "convex/values";
import * as v from "valibot";
import { convexClient, glueSecret } from "./glue";
import { joinsRunningReply } from "./joined-deliveries";
import type { BrowserOp } from "./sandboxes/browser";

// Where a mate works in a turn: on its owner's Mac when the message came
// from the desktop app there and the Mac answers, else on its cloud desktop.
// A step for the Mac is
// a row in Convex (convex/mates/macCalls.ts) that the app takes and answers.
//
// The two are different browsers with different files, so two things hold.
// The Mac is given up on once a turn: the rest of it stays in the cloud. And a
// step on a page (a click by its reference) is only ever done in the browser
// that page is open in, so nothing is done twice, or to the wrong page.

/** No Mac took the step by then: this turn is the cloud computer's. */
const TAKE_MS = 3_000;
/** The Mac took it and has said nothing for this long: it is gone. */
const SILENT_MS = 15_000;
/** How often a step is looked at: until it is taken, and from then on. */
const POLL_MS = 300;
const TAKEN_POLL_MS = 1_000;
export type Times = { take: number; silent: number; poll: number; takenPoll: number };
const TIMES: Times = { take: TAKE_MS, silent: SILENT_MS, poll: POLL_MS, takenPoll: TAKEN_POLL_MS };

/**
 * Kept in durable state, so a restart in the middle of a turn goes on where
 * the turn was. `mac` is the running app this turn's steps go to: null on a
 * message from anywhere else, and once that Mac was given up on. `page` is
 * where the page the mate last saw is open; it outlives the turn, as the
 * references in the conversation do.
 */
export type Where = { mac: string | null; page: "mac" | "cloud" };
const CLOUD: Where = { mac: null, page: "cloud" };

// ---- which Mac a message came from ----

// Flue keeps a message's words and attachments and nothing else, so the app
// it was sent from is held here from the send to the start of its turn. Lost
// in a restart between the two, which leaves the turn in the cloud.
const sentFrom = new Map<string, { body: string; mac: string }>();

/** Called with every message for a mate's own conversation before it is admitted (agents/mate.ts prepareMateTurn). */
export function noteSentFrom(mateId: string, message: DeliveredMessage, sent: unknown): void {
  const mac = (sent as { mac?: { id?: unknown } | null } | null | undefined)?.mac?.id;
  if (message.kind === "user" && typeof mac === "string" && mac && mac.length <= 100) sentFrom.set(mateId, { body: message.body, mac });
  else sentFrom.delete(mateId);
}

function macOf(mateId: string, message: DeliveredMessage): string | null {
  const sent = sentFrom.get(mateId);
  return sent && message.kind === "user" && sent.body === message.body ? sent.mac : null;
}

// ---- one step on the Mac ----

type Answer =
  | { status: "done" | "failed"; result: string }
  /** Nobody took it, and nobody can any more: it was not done. */
  | { status: "untaken" }
  /** It was taken, or may have been: whether it was done is not known. */
  | { status: "lost" };

const pause = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });

async function askMac(mateId: string, macId: string, op: string, args: Record<string, unknown>, signal: AbortSignal | undefined, times: Times): Promise<Answer> {
  const secret = glueSecret();
  const calls = anyApi.mates.macCalls;
  let callId: string;
  try {
    callId = (await convexClient().mutation(calls.callForAgent, { secret, mateId, macId, op, args: JSON.stringify(args) })) as string;
  } catch (error) {
    console.warn(`[mac] ${mateId} could not ask for ${op}: ${error instanceof Error ? error.message : String(error)}`);
    // Refused by Convex, there is no call. After any other error it may have been written all the same, and taken.
    return { status: error instanceof ConvexError ? "untaken" : "lost" };
  }
  // An answer that does not arrive counts as taken: never sure that it was not done.
  const end = (ifWaiting = false): Promise<boolean> =>
    convexClient()
      .mutation(calls.endForAgent, { secret, callId, ifWaiting })
      .then((ended) => (ended as { taken: boolean }).taken)
      .catch(() => true);
  const asked = Date.now();
  let taken = false;
  // Timed here by when a beat is first seen: the two clocks need not agree.
  let beat: number | undefined;
  let heard = asked;
  for (;;) {
    await pause(taken ? times.takenPoll : times.poll, signal);
    if (signal?.aborted) {
      await end();
      signal.throwIfAborted();
    }
    const call = (await convexClient()
      .query(calls.readForAgent, { secret, callId })
      .catch(() => undefined)) as { status: string; result?: string; takenAt?: number; beatAt?: number } | null | undefined;
    // Gone with its mate, or under way for too long (macCalls.ts sweep).
    if (call === null || call?.status === "ended") return { status: "lost" };
    if (call?.status === "done" || call?.status === "failed") {
      void end();
      return { status: call.status, result: call.result ?? "" };
    }
    if (call?.status === "taken") {
      taken = true;
      const last = call.beatAt ?? call.takenAt;
      if (last !== beat) {
        beat = last;
        heard = Date.now();
      }
    }
    if (!taken && Date.now() - asked >= times.take) {
      if (!(await end(true))) return { status: "untaken" };
      // Taken in that instant: it is the Mac's after all.
      taken = true;
      heard = Date.now();
    }
    if (taken && Date.now() - heard >= times.silent) {
      await end();
      return { status: "lost" };
    }
  }
}

// ---- the choice ----

const NOW_CLOUD =
  "You now work on your cloud computer: another browser, with its own logins and files. The page that was open on your owner's Mac and your files there are not here. Before anything you have to ask your owner about, ask here in the chat again.";
const NO_ANSWER = "Your owner's Mac does not answer.";
const UNKNOWN =
  "Your owner's Mac went away in the middle of this, so it is not known whether it was done. Do not simply do it again: check first, or ask your owner.";
const NOT_DONE = "Nothing was done: that was for a page that is not open in this browser. Open the page you need with browser_open.";
const NOW_MAC = "This is your browser on your owner's Mac, with its own logins, not the page on your cloud computer.";
const PAGE_IN_CLOUD =
  "Nothing was done: that page is on your cloud computer, and this turn you work on your owner's Mac. Open the page you need with browser_open.";
const NO_PICTURE = "Your browser is on your owner's Mac now, and no picture of it can be sent from there. Say in words what the page shows.";
/**
 * Who asks for a yes on the Mac: the app, before the act itself, by the same
 * mode (apps/desktop/electron/approval.cjs), so the mate does not ask as
 * well. Part of the prompt in every turn, since a prompt that differs from
 * turn to turn costs its cache; it holds only while the file tools are here.
 */
export const macApprovalLine = (owner: string) =>
  `- While you have the list_files tool you work on ${owner}'s Mac, as its description says. For what you do there with the browser_* tools, do not ask or announce it in the chat first, whatever the line above says: take the step. The Mac app stops before anything that needs ${owner}'s yes, shows them what would happen and waits; a no comes back as the tool's answer. Everything else is asked for here as above, and so is the browser when you do not have list_files.`;
/** Said when the shell's computer comes on beside the Mac. */
export const ON_MAC_TOO = " This is your cloud computer: your browser and the files of list_files, read_file and write_file stay on your owner's Mac, and are not on it.";

/** Steps that may change something: never done a second time when it is not known how the first went. */
const ACTS = new Set(["click", "type", "press", "write_file"]);
/** Steps that mean something only on the page they were chosen on. */
const onPage = (op: string, args: Record<string, unknown>) => ["click", "type", "press", "back", "switch"].includes(op) || args.ref !== undefined;

/** Under the page's header, which is read by its place (sandboxes/site-lease.ts pageUrl). */
function withLine(output: string, line: string): string {
  const [head = "", ...rest] = output.split("\n");
  return [head, line, ...rest].join("\n");
}

// One step at a time for each mate. The Mac queues what it is given, but steps
// asked for at once could reach it in another order, and each has to be decided
// knowing how the one before went: with the first given up on and the second
// taken, a turn would work in both places.
const queues = new Map<string, Promise<unknown>>();
function inTurn<T>(mateId: string, work: () => Promise<T>): Promise<T> {
  const mine = (queues.get(mateId) ?? Promise.resolve()).then(work, work);
  const done = () => {
    if (queues.get(mateId) === mine) queues.delete(mateId);
  };
  queues.set(mateId, mine);
  mine.then(done, done);
  return mine;
}

export interface MacComputer {
  /** The mate's browser and files are on the Mac as this renders. */
  here: boolean;
  /** One browser step, on the Mac or, by `cloud`, on the cloud desktop, with what the mate has to know when the place changed. */
  browse(op: BrowserOp, args: Record<string, unknown>, signal: AbortSignal | undefined, cloud: () => Promise<string>): Promise<string>;
  /** One step on the mate's files on the Mac, which the cloud computer does not have. */
  file(op: "list_files" | "read_file" | "write_file", args: Record<string, unknown>, signal?: AbortSignal): Promise<string>;
}

/** The choice itself. `update` changes the durable state and answers with it as it then is. */
export function macComputer(mateId: string, here: boolean, update: (change: (was: Where) => Where) => Where, times: Times = TIMES): MacComputer {
  const now = () => update((was) => was);
  const giveUp = () => {
    console.log(`[mac] ${mateId} goes on in the cloud: its owner's Mac does not answer`);
    update((was) => ({ ...was, mac: null }));
  };

  return {
    here,

    async browse(op, args, signal, cloud) {
      const onMac = await inTurn(mateId, async (): Promise<{ said: string } | { gaveUp: boolean }> => {
        signal?.throwIfAborted();
        const { mac, page } = now();
        if (!mac) return { gaveUp: false };
        if (op === "screenshot") throw new Error(NO_PICTURE);
        if (page === "cloud" && onPage(op, args)) {
          update((was) => ({ ...was, page: "mac" }));
          return { said: PAGE_IN_CLOUD };
        }
        const answer = await askMac(mateId, mac, op, args, signal, times);
        if (answer.status === "failed") throw new Error(answer.result || "The browser action failed.");
        if (answer.status === "done") {
          update((was) => ({ ...was, page: "mac" }));
          return { said: page === "cloud" ? withLine(answer.result, NOW_MAC) : answer.result };
        }
        giveUp();
        if (answer.status === "lost" && ACTS.has(op)) {
          update((was) => ({ ...was, page: "cloud" }));
          return { said: `${UNKNOWN} ${NOW_CLOUD}` };
        }
        return { gaveUp: true };
      });
      if ("said" in onMac) return onMac.said;

      if (!onMac.gaveUp && now().page === "cloud") return await cloud();
      const moved = onMac.gaveUp ? `${NO_ANSWER} ${NOW_CLOUD}` : NOW_CLOUD;
      if (onPage(op, args)) {
        update((was) => ({ ...was, page: "cloud" }));
        return `${moved} ${NOT_DONE}`;
      }
      const output = await cloud();
      // A picture's bytes carry no words, so the next step tells it.
      if (op === "screenshot") return output;
      update((was) => ({ ...was, page: "cloud" }));
      return withLine(output, moved);
    },

    async file(op, args, signal) {
      return await inTurn(mateId, async () => {
        signal?.throwIfAborted();
        const { mac } = now();
        if (!mac) return `${NO_ANSWER} Your files there cannot be reached, so nothing was done.`;
        const answer = await askMac(mateId, mac, op, args, signal, times);
        if (answer.status === "done") return answer.result;
        if (answer.status === "failed") throw new Error(answer.result || "That could not be done.");
        giveUp();
        update((was) => ({ ...was, page: "cloud" }));
        return `${answer.status === "lost" && ACTS.has(op) ? UNKNOWN : `${NO_ANSWER} Your files there cannot be reached, so nothing was done.`} ${NOW_CLOUD}`;
      });
    },
  };
}

/** The choice for this render of a mate's own conversation, set by the message that starts a turn; one that joins a running turn changes nothing. */
export function useMacComputer(mateId: string): MacComputer {
  const message = useDelivery();
  const [where, setWhere] = usePersistentState<Where>("macComputer", CLOUD);
  useAgentStart(() => {
    if (joinsRunningReply(mateId)) return;
    const mac = macOf(mateId, message);
    setWhere((was) => ({ ...was, mac }));
  });
  return macComputer(mateId, where.mac !== null, (change) => {
    // Through the setter, which sees what another step of this same batch wrote.
    let next = where;
    setWhere((was) => (next = change(was)));
    return next;
  });
}

/**
 * The mate's folder on the Mac, offered only while it works there. Their
 * coming and going is also how the mate is told where it is: the prompt
 * stays the same text for every turn, so it costs no instructions update.
 */
export function macFileTools(mac: MacComputer) {
  return [
    defineTool({
      name: "list_files",
      description:
        "List the files in your folder on your owner's Mac. Your owner wrote to you from that Mac, so while you have this tool you work there: the browser_* tools drive your own browser on it, with its own logins, which your owner can see and use, and list_files, read_file and write_file reach your folder on it. The shell and its file tools (computer_on) are on your cloud computer, which has neither.",
      async run({ signal }) {
        return { output: await mac.file("list_files", {}, signal) };
      },
    }),
    defineTool({
      name: "read_file",
      description: "Read a text file in your folder on your owner's Mac.",
      input: v.object({ name: v.pipe(v.string(), v.minLength(1), v.description("The file's name, as list_files shows it")) }),
      async run({ data, signal }) {
        return { output: await mac.file("read_file", data, signal) };
      },
    }),
    defineTool({
      name: "write_file",
      description:
        "Write a text file in your folder on your owner's Mac, such as a list (.md), a table (.csv) or a draft (.txt). The name must end in .txt, .md, .csv, .json or .ics. It replaces a file with the same name, so read that one first to change part of it.",
      input: v.object({ name: v.pipe(v.string(), v.minLength(1)), text: v.pipe(v.string(), v.maxLength(200_000), v.description("Everything the file should hold")) }),
      async run({ data, signal }) {
        return { output: await mac.file("write_file", data, signal) };
      },
    }),
  ];
}
