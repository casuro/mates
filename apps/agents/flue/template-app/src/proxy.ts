import { NextResponse, type NextRequest } from "next/server";
import { appOrigin, gatewayEnv } from "@/casuro/env";
import { TIMESTAMP_HEADER, clockIsBehind, verifiedHeaders, verifyGatewayHeaders } from "@/casuro/signature";

// How long a request waits for the clock of a machine that just woke.
const CLOCK_WAIT_MS = 5_000;
const CLOCK_POLL_MS = 50;

// Every request reaches the app through Casuro's gateway, which signs who the
// visitor is, the method and the path. Anything else (someone calling the
// machine directly) is refused, except the health check the platform uses.
// Do not loosen this: sign-in and access are the gateway's job, and this
// check is what makes them hold.
export function proxy(request: NextRequest) {
  // The path the gateway signed: the WHATWG parser's, as apps/web/micro-apps/gateway computes it.
  const pathname = new URL(request.url).pathname;
  if ((request.method === "GET" || request.method === "HEAD") && pathname === "/_casuro/health") {
    return NextResponse.next();
  }
  return answer(request, pathname);
}

async function answer(request: NextRequest, pathname: string): Promise<NextResponse> {
  const env = gatewayEnv();
  const signed = { method: request.method, pathname };
  // Waited for rather than let through: the app would write the old time into
  // its data, and storage and sign-in would refuse it. The signature is then
  // checked against the right time, as strictly as always.
  for (let waited = 0; waited < CLOCK_WAIT_MS && clockIsBehind(request.headers, env, Date.now(), signed); waited += CLOCK_POLL_MS) {
    await new Promise((resolve) => setTimeout(resolve, CLOCK_POLL_MS));
  }
  const verdict = verifyGatewayHeaders(request.headers, env, Date.now(), signed);
  if (!verdict.ok) return new NextResponse("Forbidden", { status: 403 });

  const timestamp = request.headers.get(TIMESTAMP_HEADER) ?? "";
  const forwarded = new Headers(request.headers);
  for (const name of [...forwarded.keys()]) {
    if (name.toLowerCase().startsWith("x-casuro-")) forwarded.delete(name);
  }
  for (const [name, value] of Object.entries(verifiedHeaders(env, timestamp, verdict.visitor))) {
    forwarded.set(name, value);
  }
  // The address the visitor's browser is on. The host's own proxy (E2B's
  // for preview, Fly's for live) rewrites Host and X-Forwarded-Host on the
  // way here, and Next.js refuses a Server Action whose Origin does not
  // match the forwarded host; the platform tells the app its address instead.
  const origin = appOrigin();
  if (origin) {
    forwarded.set("x-forwarded-host", origin.host);
    forwarded.set("x-forwarded-proto", origin.protocol.replace(/:$/, ""));
  }
  return NextResponse.next({ request: { headers: forwarded } });
}
