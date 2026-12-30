/** Whether the web server answers, for a host's health check. Railway takes no
 *  path with a dot in it, so /robots.txt cannot serve as one. */
export const dynamic = "force-dynamic";

export function GET() {
  return Response.json({ ok: true });
}
