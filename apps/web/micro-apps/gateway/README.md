# The Apps gateway

A Cloudflare Worker that every request to a published app passes through. An
app lives at `<slug>.<APPS_DOMAIN>`, and its builder preview at
`<slug>--preview.<APPS_DOMAIN>`; the gateway decides whether the
visitor may see it, tells the app who they are in a signed header, and
answers the pages that are the platform's rather than the app's. The app's own
code never handles sign-in. It exists so that no app has to;
the other side of it is the web app's `convex/microApps`.

No runtime dependencies: Web Crypto and `fetch` only.

## Environment

| Name | Kind | What |
|---|---|---|
| `APPS_DOMAIN` | var | the apps domain, e.g. `apps.example.com`; only `<slug>.<APPS_DOMAIN>` is routed |
| `CASURO_WEB_URL` | var | the Mates web app, where visitors sign in |
| `CASURO_PLATFORM_URL` | var | the Convex site URL serving `/api/micro-apps/*` |
| `MICRO_APPS_GATEWAY_SECRET` | secret | bearer for the platform's gateway routes; the same value is set in Convex |
| `MICRO_APPS_COOKIE_SECRET` | secret | signs the session cookie; only the gateway holds it |

Vars are in `wrangler.jsonc`. Secrets go in with `wrangler secret put`,
or in `.dev.vars` (git-ignored) for local runs.

## Running it locally

```bash
cd apps/web/micro-apps/gateway
bun install
printf 'MICRO_APPS_GATEWAY_SECRET=dev\nMICRO_APPS_COOKIE_SECRET=dev\n' > .dev.vars
bun run dev          # wrangler dev, http://localhost:8787
```

With `APPS_DOMAIN=apps.localhost`, open `http://<slug>.apps.localhost:8787`
(browsers resolve `*.localhost` to this machine) and point
`CASURO_PLATFORM_URL` at a Convex deployment that has Apps enabled. Sign-in
returns to `/` rather than the page you started on, since `return` must be
an `https://` URL; `wrangler dev --local-protocol https` avoids that.

`bunx tsc --noEmit` typechecks. The tests are in
`tests/micro-apps-gateway.test.mjs`, run from the repository root with
`bun test tests/micro-apps-gateway.test.mjs`.

## How a request flows

1. **Host.** `src/host.ts` reads the app and space from the host:
   `<slug>.<APPS_DOMAIN>` is the live app, `<slug>--preview.<APPS_DOMAIN>`
   the builder's preview (slugs never contain `--`). Any other host, or a
   slug that could not exist, is a 404 without asking the platform.
2. **Cross-site writes.** A `POST`, `PUT`, `PATCH` or `DELETE` is a 403
   when `Sec-Fetch-Site` is present and not `same-origin`, or, without it,
   when `Origin` is present and is not this host's own origin. A WebSocket
   from another origin is refused too. All apps
   share one site until the apps domain is on the Public Suffix List, so
   SameSite alone would let one app's page write to another as its
   signed-in visitor.
3. **Route.** `src/routing.ts` asks `GET /api/micro-apps/route?slug=`
   (with `&space=preview` on a preview host) and keeps the answer for 30 s
   in the Cache API, keyed by slug and space. The entry holds the space's
   `gatewaySecret`, so it is only read back for its own key. A preview
   answer must say `space: "preview"`, and a preview is private whatever
   it says. Platform errors are not cached.
4. **Status.** Unknown, `draft` (a preview with no sandbox) and `deleted`
   apps are a 404 page; `paused` is "This app is paused". `/_casuro/about`
   and `/_casuro/signout` answer for live and paused apps.
   **Webhook routes.** Next, a `POST` to a path the route's `webhooks`
   names exactly (`src/webhooks.ts`) skips steps 5 and 6 and the public
   app's limits and human check: it is limited by `WEBHOOKS` (per app and
   space), forwarded as in step 7 with no visitor, and its answer is
   passed back undecorated.
5. **Visitor.** `src/cookie.ts` reads `__Host-casuro_session`:
   `${base64url(json {appId, space, visitor, exp})}.${hex hmac}`, `exp` a
   ms epoch, 12 h after sign-in. A cookie for another app or the other
   space, expired or forged, counts as none. Live cookies are
   `SameSite=Lax`; preview cookies are `SameSite=None; Secure;
   Partitioned`, because the builder page on the web app frames the preview.
   Both are `__Host-` cookies, so each host keeps its own and the live and
   preview cookies never overwrite each other.
5b. **Jobs.** A request signed as the platform's clock (`src/jobs.ts`:
   `x-casuro-clock` and its signature, keyed by `MICRO_APPS_GATEWAY_SECRET`,
   over the host, method and path, within 60 s) is forwarded with no
   visitor, no sign-in and no human check, marked for the app with
   `casuro-job` and `casuro-job-signature` (keyed by the space's
   `gatewaySecret`). Anyone else asking for one of the route's `jobPaths`
   gets 403. Incoming `casuro-*` headers are removed like `x-casuro-*`.
   The contracts, "Jobs", have the shapes.
6. **Private apps and the preview.** No valid cookie sets
   `__Host-casuro_state` (16 random bytes, 10 minutes; reused if the
   browser already holds one) and redirects to
   `${CASURO_WEB_URL}/apps/open/<slug>?return=<this URL>&space=<live|preview>&state=<state>`.
   That page sends the visitor back to the space's host at
   `/_casuro/callback?code=&return=`. With no state cookie the callback
   fails without asking the platform; otherwise the gateway posts
   `{ slug, space, code, state }` to `/api/micro-apps/handoff.redeem`,
   which refuses a state other than the one the code was issued with. The
   gateway clears the state cookie either way, sets the session cookie on
   success and redirects to `return` only when it is
   `https://<the space's host>/...`, else to `/`. A failed sign-in links
   back to the app, which starts again with a fresh state. `GET
   /_casuro/health` is passed through without a cookie. Public apps need
   no cookie, but a cookie still names the visitor.
7. **Forward.** `src/gateway.ts` sends the request to the route's
   `origin` with the same method, path, query and body. It removes every
   incoming `x-casuro-*` header, any `e2b-traffic-access-token` and the
   gateway's two cookies (the app's own cookies stay), then adds
   `x-forwarded-host`, the route's `trafficHeaders` (the preview sandbox
   takes no public traffic without them; one that is a `cookie` goes beside
   the app's own, and the visitor's `Origin` is then left out, which such an
   address would refuse), and the signed header from `src/signature.ts`: `x-casuro-visitor`
   (base64url JSON, absent for no one), `x-casuro-timestamp` (ms) and
   `x-casuro-signature`, the hex HMAC-SHA256 of
   `${appId}.${timestamp}.${METHOD}.${pathname}.${visitorHeaderOrEmpty}`
   keyed with the UTF-8 text of the space's `gatewaySecret`. `METHOD` is
   upper case and `pathname` is the forwarded URL's path as `new
   URL(url).pathname` gives it, without the query, so a header captured on
   one request does not verify on another.
8. **Response.** Streamed back as is, redirects included (not followed).
   A `Location` on the origin's own host is rewritten to the app's host,
   and `Set-Cookie` loses any `Domain` attribute and any cookie named
   `__Host-casuro_session` or `__Host-casuro_state`, so one app cannot
   plant cookies on another or touch the gateway's. On a preview host the
   app's own cookies are given `Secure; SameSite=None; Partitioned`, or
   the framed preview could not keep them.
