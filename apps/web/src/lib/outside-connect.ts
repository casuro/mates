import { OUTSIDE_KINDS, type OutsideKind } from "../../convex/lib/outsideKinds";
import { OWN_SERVER } from "./edition-settings";
import { PRODUCT_NAME } from "@/lib/site";

// Connecting an agent outside Casuro, as the steps a person does in its app
// (Settings > Agents), one list per kind. Plain data, so a test
// reads it: **bold** is a name on the other app's screen, `field` is typed
// or pasted here, `copy` is pasted there. The first half ends with what
// Casuro keeps, the second with what makes the agent call Casuro.

export type ConnectField = "webhookUrl" | "webhookKey" | "name";

export type ConnectStep = {
  text: string;
  field?: { name: ConnectField; label: string };
  copy?: { label: string; value: string; mono?: boolean };
  /** A page of the other app to open. */
  link?: { label: string; href: string };
};

/** What the second half hands over: Casuro's address, and the code, shown this once ("" for a kind that signs in instead). */
export type Handover = { url: string; token: string };

export type ConnectKind = {
  /** Before there is a code. */
  before: ConnectStep[];
  /** With the code, for an agent just connected. */
  after: (given: Handover) => ConnectStep[];
  /** With a new code, for one already set up. Left out for a kind that signs in and has no code. */
  again?: (given: Handover) => ConnectStep[];
};

const CONNECTOR = PRODUCT_NAME;
const FIRST_CALL = `Use the ${CONNECTOR} connector: call read_task and tell me what it says.`;
const nameStep: ConnectStep = { text: "Name this agent. Your mates will call it this", field: { name: "name", label: "Name" } };

const copyName: ConnectStep["copy"] = { label: "connector name", value: CONNECTOR };
const copyUrl = (url: string): ConnectStep["copy"] => ({ label: "server URL", value: url, mono: true });
const copyHeader: ConnectStep["copy"] = { label: "header name", value: "Authorization", mono: true };
const copyCode = (token: string): ConnectStep["copy"] => ({ label: "header value", value: `Bearer ${token}`, mono: true });

// docs.grok.com/grok-bot/routine-triggers and /computer-and-apps.
const grokConnector = ({ url, token }: Handover): ConnectStep[] => [
  { text: "In Grok Bot on your computer, open **Connect apps** in the sidebar" },
  { text: "At the bottom, choose **Add a custom connector**" },
  { text: "Paste this into **Name**", copy: copyName },
  { text: "For **Type**, pick **Remote HTTPS**" },
  { text: "Paste this into **Server URL**", copy: copyUrl(url) },
  { text: "Under **HTTP headers**, paste this into **Key**", copy: copyHeader },
  { text: "Paste this into **Value**. It is shown only now", copy: copyCode(token) },
  { text: "If asked where to run it, pick Grok Bot's computer. Leave **Client ID** empty" },
  { text: "Choose **Add plugin**" },
  { text: "Send your bot this message", copy: { label: "message", value: FIRST_CALL } },
];

const grokBot: ConnectKind = {
  before: [
    {
      text: "Open Grok Bot on your computer and send it this message",
      // A webhook routine is made only by asking the bot, instruction and all.
      copy: {
        label: "message",
        value:
          `Make a routine with a webhook trigger. Its instruction: "When you are woken, use the ${CONNECTOR} connector: ` +
          `call read_task, then claim_task, do the work, then finish_task." I will add the ${CONNECTOR} connector next.`,
      },
    },
    { text: "Click your bot's name at the top of the chat, then **Details**, then the routine it just made" },
    { text: "Under **Webhook**, copy the address next to **POST to** and paste it here", field: { name: "webhookUrl", label: "POST to address" } },
    { text: "Copy the key from the same place and paste it here", field: { name: "webhookKey", label: "Key" } },
    nameStep,
  ],
  after: grokConnector,
  again: (given) => [{ text: `In Grok Bot, remove the old **${CONNECTOR}** connector` }, ...grokConnector(given)],
};

// meta.com/help/superintelligence: connectors and schedules are both made by asking in the chat.
const museKey = (token: string): ConnectStep => ({
  text: "When Muse asks for the key, paste this into its secure prompt, not the chat. It is shown only now",
  copy: { label: "key", value: token, mono: true },
});
const museAllow: ConnectStep = { text: `If Muse asks to use ${PRODUCT_NAME}, choose **Always allow**. Otherwise it waits for you each time` };
/** Always the last step: its call is what makes the dialog say Connected. */
const museCheck: ConnectStep = { text: "Send this message", copy: { label: "message", value: FIRST_CALL } };

const muse: ConnectKind = {
  before: [nameStep],
  after: ({ url, token }) => [
    {
      text: "Open Muse, start a chat and send this message",
      copy: {
        label: "connector message",
        value:
          `Create a custom connector named ${CONNECTOR}. It is a remote MCP server at ${url}, over streamable HTTP. ` +
          "It needs a key, sent as an Authorization: Bearer header. Ask me for the key in your secure prompt, not in this chat. " +
          "Then list its tools and save the connector so you can use it later. The tools are read_task, claim_task and finish_task.",
      },
    },
    museKey(token),
    museAllow,
    {
      text: "Send this message, which makes its schedule",
      copy: {
        label: "schedule message",
        value: `Every hour, check ${PRODUCT_NAME} for tasks, using the connector named ${CONNECTOR}.

1. Call read_task without an id. It gives the oldest task waiting.
2. If no task is waiting, do nothing and do not message me.
3. Call claim_task for that task. If it cannot be claimed, stop until the next check.
4. Do the work the task asks for.
5. Call finish_task with the result. If you could not do it, call finish_task and say why.
6. Go back to step 1 and take the next one, one after another, until none is waiting.`,
      },
    },
    museCheck,
  ],
  again: ({ token }) => [
    {
      text: "Open Muse and send this message",
      copy: { label: "key message", value: `Replace the key of my connector named ${CONNECTOR}. Ask me for the new key in your secure prompt, not in this chat.` },
    },
    museKey(token),
    museAllow,
    museCheck,
  ],
};

// ChatGPT signs in to Casuro (OAuth) and is woken by an event its dot watches for.
const dots: ConnectKind = {
  before: [nameStep],
  after: ({ url }) => [
    { text: "In ChatGPT, open **Plugins**", link: { label: "chatgpt.com/plugins", href: "https://chatgpt.com/plugins" } },
    { text: "Press **+**, then **Add custom MCP server**" },
    { text: "Paste this into **Name**", copy: { label: "name", value: CONNECTOR } },
    { text: "Paste this into **Server URL**", copy: copyUrl(url) },
    { text: "For **Authentication**, pick **OAuth**" },
    // With it on, ChatGPT cannot confirm the sign-in (docs/mcp-server.md, "Dots: /mcp/dots").
    { text: "Open the advanced OAuth settings and untick **OIDC enabled**" },
    { text: `Create it as a plugin, install it, then sign in to ${PRODUCT_NAME}` },
    {
      text: "Send your dot this message",
      copy: {
        label: "message",
        value:
          `Watch ${CONNECTOR} for the task.waiting event. Each time one arrives, call read_task with its task_id, ` +
          "then claim_task, do the work, and call finish_task once with the result.",
      },
    },
  ],
};

export const CONNECT_KINDS: Record<OutsideKind, ConnectKind> = { grok_bot: grokBot, muse, dots };

/** The kinds a person can connect here. Dots signs in by itself, which an own server has no way for. */
export const CONNECTABLE = (Object.keys(OUTSIDE_KINDS) as OutsideKind[]).filter((kind) => kind !== "dots" || !OWN_SERVER);

/** Where an agent of this kind calls Casuro: at `configured`, the public address of /mcp/agents, else on this page's own origin. */
export function serverUrlOf(kind: OutsideKind, configured: string | undefined, origin: string): string {
  if (kind === "dots") return `${configured ? new URL(configured).origin : origin}/mcp/dots`;
  return configured || `${origin}/mcp/agents`;
}

export type Progress = "waiting" | "signed_in" | "connected";

/** How far a Dots has come: it signs in first, then watches for tasks. */
export function dotsProgress({ lastSeenAt, watching }: { lastSeenAt?: number; watching?: boolean }): Progress {
  return watching ? "connected" : lastSeenAt === undefined ? "waiting" : "signed_in";
}

export const DOTS_PROGRESS: Record<Progress, string> = {
  waiting: "Waiting for ChatGPT to sign in",
  signed_in: "Signed in, not watching yet",
  connected: "Connected",
};
