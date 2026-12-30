// GET /_casuro/health. The folder is named %5Fcasuro because Next.js treats
// folders starting with "_" as private and leaves them out of routing.
export const dynamic = "force-dynamic";

export function GET() {
  return new Response("ok", { status: 200, headers: { "content-type": "text/plain" } });
}
