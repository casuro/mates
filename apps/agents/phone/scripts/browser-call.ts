// Talk to a mate's phone line from a browser on this machine, with no phone
// and no carrier: a page on localhost that joins a LiveKit room as the
// caller. The worker must run with PHONE_BROWSER_TEST=1.
//
//   PHONE_BROWSER_TEST=1 bun run dev
//   bun run scripts/browser-call.ts <mate's number> <caller's number>
//
// The caller is whoever Convex says that number is: the owner's verified
// phone is the owner. Not covered here: phone audio, keypad codes, carriers.
import "dotenv/config";
import { AccessToken, RoomAgentDispatch, RoomServiceClient } from "livekit-server-sdk";
import { BROWSER_AGENT_NAME } from "../src/browser-test";

const [dialled, caller] = process.argv.slice(2);
const { LIVEKIT_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET } = process.env;
if (!dialled || !caller) throw new Error("Usage: bun run scripts/browser-call.ts <mate's number> <caller's number>");
if (!LIVEKIT_URL || !LIVEKIT_API_KEY || !LIVEKIT_API_SECRET) throw new Error("LIVEKIT_URL, LIVEKIT_API_KEY and LIVEKIT_API_SECRET are not set");

const PORT = Number(process.env.PORT ?? 8799);
const rooms = new RoomServiceClient(LIVEKIT_URL.replace(/^wss:/, "https:"), LIVEKIT_API_KEY, LIVEKIT_API_SECRET);

const bundle = await Bun.build({ entrypoints: [new URL("./browser-call-page.ts", import.meta.url).pathname], target: "browser", minify: true });
if (!bundle.success) throw new AggregateError(bundle.logs, "The page did not build");
const script = await bundle.outputs[0].text();

const PAGE = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Call a mate</title>
<style>
  :root { color-scheme: light dark; }
  body { font: 16px/1.5 system-ui, sans-serif; max-width: 40rem; margin: 12vh auto; padding: 0 1.5rem; }
  header { display: flex; align-items: center; gap: 1rem; }
  button { font: inherit; font-weight: 600; padding: .6rem 1.4rem; border: 0; border-radius: 999px; background: #1a7f4b; color: #fff; cursor: pointer; }
  button.live { background: #c0362c; }
  button:disabled { opacity: .5; cursor: default; }
  ol { list-style: none; margin: 2rem 0; padding: 0; }
  li { margin: .75rem 0; }
  b { display: block; font-size: .8rem; opacity: .6; }
</style>
<header><button id="call">Call</button><span id="status" role="status">Not connected</span></header>
<ol id="lines" aria-live="polite"></ol>
<script type="module" src="/page.js"></script>
</html>`;

Bun.serve({
  hostname: "127.0.0.1",
  port: PORT,
  async fetch(request) {
    const { pathname } = new URL(request.url);
    if (pathname === "/") return new Response(PAGE, { headers: { "content-type": "text/html; charset=utf-8" } });
    if (pathname === "/page.js") return new Response(script, { headers: { "content-type": "text/javascript; charset=utf-8" } });
    // A JSON body, so another site's page cannot start a call from here.
    if (pathname === "/call" && request.method === "POST" && request.headers.get("content-type") === "application/json") {
      const room = `phone-browser-${crypto.randomUUID()}`;
      const agents = [new RoomAgentDispatch({ agentName: BROWSER_AGENT_NAME, metadata: JSON.stringify({ browser: true, dialled, caller }) })];
      await rooms.createRoom({ name: room, emptyTimeout: 60, agents });
      const token = new AccessToken(LIVEKIT_API_KEY, LIVEKIT_API_SECRET, { identity: "browser-caller", ttl: "20m" });
      token.addGrant({ roomJoin: true, room, canPublish: true, canSubscribe: true });
      return Response.json({ url: LIVEKIT_URL, token: await token.toJwt() });
    }
    return new Response("Not found", { status: 404 });
  },
});
console.log(`Call the mate at http://127.0.0.1:${PORT}`);
