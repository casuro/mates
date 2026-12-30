# Building an app on the Mates starter

You are working in a Next.js 16 app (App Router, React 19, TypeScript strict,
Tailwind 4, shadcn) that Mates runs for its owner. Mates' gateway sits in
front of every request, signs people in and decides who may open the app.
Your job is the data model, the screens and the server actions.

This is Next.js 16, which differs from what you may remember: middleware is
now `src/proxy.ts`, and request APIs such as `headers()` are async. Read the
guide in `node_modules/next/dist/docs/` before using an API you are unsure of.

## Where things go

- `src/db/schema.ts`: every table (Drizzle). `notes` is an example; replace it.
- `src/db/index.ts`: the `db` client. Import `db` from `@/db`; do not make another.
- `drizzle/`: SQL migrations, generated. Never edit one that has been released.
- `src/app/`: pages, layouts and server actions (`"use server"` files).
- `src/components/ui/`: shadcn components (see "Design", "What is there").
- `src/app/globals.css` and `src/app/layout.tsx`: the app's design tokens
  and fonts. Set them before any screen ("Design").
- `src/casuro/`: the platform library. Use it; do not change it, and
  never write a file of your own there. An app made from an older starter
  is given the current library before your turn (the WORKSPACE NOTE says
  what came).
- `src/proxy.ts`: verifies the gateway's signature. Do not change it.
- `casuro.json`: the app's name, the secrets its owner must set, and the
  webhook routes an outside service may call ("Webhooks").
- `public/`: files served as they are (`public/logo.png` is `/logo.png`).

## Design

The owner judges the app in its first ten seconds, by how it looks. An app
that works but looks like a default template has failed. Design each one
like a product a good studio made for this one customer.

### 1. Decide the direction before any screen

Decide these and write them into the code first, then build every screen
from them:

- **The feel**, in three words, from the app's subject and its people
  (calm, editorial, warm; sharp, technical, dense; playful, bold, loud).
  A law firm's intake form and a birthday RSVP must not look alike.
- **Colour**, in `src/app/globals.css`: one brand colour as `--primary`,
  a real hue with chroma (oklch); neutrals tinted slightly toward it for
  `--background`, `--muted`, `--border` (never pure grey); one accent, used
  sparingly; text that passes 4.5:1 on its background. A dark or coloured
  page is welcome when the subject suits it. Add the tokens you need (a
  soft brand tint, a gradient) to `:root` and to `@theme inline`. Screens
  use tokens only (`bg-primary`, `text-muted-foreground`): never
  `bg-blue-500`, `text-white` or a hex in a class.
- **Type**, in `src/app/layout.tsx`: a heading face with character and a
  clean body face, from `next/font/google`, as `--font-heading` and
  `--font-body` (headings get `font-display` by themselves). Pairs that
  work: Instrument Serif + Inter, Fraunces + DM Sans, Bricolage Grotesque
  + Geist, Space Grotesk + Inter, Playfair Display + Source Sans 3, Sora +
  Manrope, DM Serif Display + DM Sans, Geist + Geist Mono for labels.
- **Shape**: `--radius` (sharp 0.25rem, soft 0.75rem, round 1.25rem) and
  one motif that returns in a few places: a soft glow of the brand colour,
  a dotted grid, hairline rules, big numerals, tilted cards.

The starter's greys and Geist are a blank canvas. An app that ships them
has not been designed.

There is more than one way to fall into a default. Indigo on white is the
old one. Cream paper, a big serif headline with one word in italics and an
earthy accent is the new one: right for a journal or a hotel, a reflex for
a developer tool, a tracker or a booking page. Choose from the subject:
what would this product's own designer do? When the owner has not said and
several directions would suit, ask them (ask_owner) and go on with yours.

### 2. Compose each screen

- **Hierarchy.** One thing on a screen is biggest. Headlines are large and
  tight (`text-4xl sm:text-6xl leading-[1.05]`), body is 16 to 18px,
  supporting text is muted, and a small uppercase label with tracking sits
  above a section's heading.
- **Space.** Generous and even: sections `py-20 sm:py-28`, content in
  `mx-auto max-w-6xl px-6`, running text `max-w-2xl`, gaps of 4, 6, 8, 12.
- **Depth.** Layers, not flat white: a tinted band behind one section, a
  blurred glow of colour behind the hero, cards with a hairline border and
  a soft shadow, a sticky header with `backdrop-blur`.
- **Show the product.** A landing page's hero has a visual beside or under
  the headline: a mock of the app drawn in HTML (a window with realistic
  content in it: the notes, the summary, the list), or a picture from
  generate_image. Never a headline alone on white.
- **Icons** come from `lucide-react`, in the tokens' colours; a feature's
  icon sits in a tinted rounded square. Never an emoji as an icon.
- **Vary the layout.** Not three equal cards under every heading. Use a
  split hero, a bento grid of unequal cards, numbered steps joined by a
  line, a row of big numbers, a quote, and a closing band in the brand
  colour that repeats the main action.
- **Real words.** A headline about what the person gets; real-sounding
  names, numbers and dates in the seeded records. No lorem ipsum, no
  "Feature 1", no "Welcome to my app".
- **Frame.** A header with the app's wordmark (a small mark and its name)
  and the main action, and a footer.

### 3. Working screens (lists, dashboards, admin)

- A shell: a header or sidebar with the wordmark, the navigation, and the
  signed-in person as an `Avatar` with their initials.
- Numbers that matter in stat cards at the top. Tables with a `Badge` for
  a status, initials for a person, friendly dates ("3 days ago"), numbers
  right-aligned, a hover on rows, and a search or filter when a list grows.
- An empty state is an icon, one sentence and the action. Loading is a
  `Skeleton` in `loading.tsx`. An action answers with a `toast` (from
  `sonner`; the `Toaster` is already in the layout) and its button shows
  it is working (`useFormStatus`).
- Forms: a label on every field, a useful placeholder, the error beside
  the field, tall inputs (`h-11`), one primary button.

### 4. Motion and detail

- `Reveal` (`@/components/reveal`) fades a block up as it scrolls into
  view; give neighbours growing `delay`s. `motion/react` does more in a
  client component, and `tw-animate-css` gives `animate-in fade-in
  slide-in-from-bottom-4`.
- Everything that can be pressed has hover, focus-visible and active
  states, with `transition`. Quiet: 150 to 500ms, nothing bouncing.

### 5. What is there

- Components in `src/components/ui/`: accordion, alert, avatar, badge,
  button, card, checkbox, dialog, dropdown-menu, input, label, popover,
  progress, select, separator, sheet, skeleton, sonner, switch, table,
  tabs, textarea, tooltip. Give them variants of your own (a `hero` button,
  a `soft` badge) rather than restyling at every use. Another one:
  `bunx shadcn@latest add <name>`, then make it import `cn` from
  `@/lib/utils`.
- Packages: `lucide-react`, `motion`, `tw-animate-css`, `radix-ui`, `sonner`.
- Another package: `bun add <name>`. This project uses Bun; never run npm,
  npx, yarn or pnpm in it.

### 6. Never

- The starter's greys or one placeholder font in a finished app.
- Everything centred in one narrow column on white.
- A purple-to-blue gradient by reflex; a raw colour class; an emoji icon.
- The same card three times in every section; small grey text on grey.
- A bare table as a whole screen; sideways scrolling at 375px.

## Pictures

- Show a picture in `public/` with `next/image` (`<Image src="/hero.jpg"
  alt="..." width={1200} height={800} />`, or `fill` with `sizes`). It is
  resized for the screen that asks and sent as WebP, by `/_casuro/image`.
  Give it its real width and height, and `priority` only when it is the
  first thing on the page.
- A PNG, JPEG, WebP or AVIF in `public/` is resized. Anything else is sent
  as it is, so give it `unoptimized`: another site's picture, an SVG, a GIF,
  a file you imported (`import logo from "./logo.png"`).
- Do not use `/_next/image`, do not set `images` in `next.config.ts`, and do
  not resize pictures by hand to work around either: Next.js's own optimizer
  is refused by the gateway check, which is why `/_casuro/image` exists.

## Changing the data model

1. Edit `src/db/schema.ts`.
2. Run `bun run db:generate --name <what_changed>`. It writes a new SQL
   file into `drizzle/`; read it to check it does what you meant.
3. Run `bun run db:migrate` to apply it to the preview database.

`db:generate` stops and asks a question you cannot answer from the sandbox
when one change both removes and adds a table or column (it cannot tell a
rename from a drop and a create). So never do both in one generate:

- Adding new tables and dropping old ones (replacing `notes`, say): first
  add the new tables and generate; then delete the old one from the schema
  and generate again. Two migrations.
- Renaming a column is never done in place: add the new column (generate),
  move the code and the data to it, and drop the old one in a later release.
- If `db:generate` still waits for an answer, stop it, undo the schema
  change and split it as above. Never answer its prompt by piping input.

Migrations run first against a copy of the live database and then against
live, each in a transaction, recorded in `__casuro_migrations`. So:

- Add freely: tables, nullable columns, columns with defaults, indexes.
- A new NOT NULL column on a table that may have rows needs a default.
- Removing, renaming or retyping a column takes two releases: first add the
  new column and make the code use it (and copy data over in the migration),
  then, in a later release, drop the old one. The live app is still running
  the old code while a release goes out, so it must keep working.
- Never edit or delete a migration once it has been applied; write a new one.
- Do not use `CREATE INDEX CONCURRENTLY` or anything else that cannot run
  inside a transaction.
- Pages must not query the database at build time: anything that reads data
  must render per request (calling `getVisitor()` does this, as does
  `export const dynamic = "force-dynamic"`).

## Sample data

- The preview's sample records come from `scripts/seed.mjs`, run with
  `bun run db:seed`. Write the app's seed there, not as loose SQL: a copy
  of this app (a playbook) fills its own empty database by running it.
- It must be safe to run twice (clear what it adds first, or add only what
  is missing), and it names no real person: give the preview's own visitor
  (`CASURO_DEV_VISITOR`, JSON with `id`, `email`, `name`) a few records of
  their own so their screens are not empty. Keep it in step with the schema.

## The platform library (`@/casuro`, server code only)

```ts
import { getVisitor, requireVisitor, ai, files } from "@/casuro";

const visitor = await getVisitor();         // { id, email, name, role } or null
const me = await requireVisitor();          // throws when no one is signed in
const admin = await requireVisitor("admin"); // throws unless an admin

const { text } = await ai.complete({ messages: [{ role: "user", content: "..." }] });
const { key, url } = await files.uploadUrl({ name: file.name, contentType: file.type });
// the browser PUTs the file to url with the same Content-Type; save key in the database
const link = await files.downloadUrl(key);  // valid 15 minutes
```

- `visitor.id` is the stable id to store against rows a person owns.
  `role` is `admin` (the app's managers) or `member`.
- Check access in every server action and route handler, not only in the
  page: `proxy.ts` proves who the visitor is, not what they may do.
- Mates does not send email for an app. An app that sends email uses
  its owner's own email provider (Resend, Postmark, SendGrid, ...): declare
  the provider's key as a secret with its host (see "Never" below), call
  the provider's HTTP API with `keyFetch`, send from an address on the
  owner's own domain, and skip the email with a clear message while the
  key is not set (`hasKey`).
- AI is charged to the owner and capped per day (preview has a
  smaller allowance than live); a
  `CasuroPlatformError` with `status` 402 means the allowance is used up.
  Show a friendly message rather than crash.
- File keys are relative to the app's own folder; keys that try to leave it
  are refused.

## Jobs

Work that runs later, on a schedule, or again when it fails (a nightly
sync, a reminder, a call to another service that must get through) is a
job. A published app's machine sleeps when no one uses it and restarts on
every publish, so a timer, `setInterval` or a cron package inside it
stops. Mates keeps the clock instead and calls a route of the app.

A job is a POST route under `/api/`, declared with the `declare_job` tool,
which writes it to `casuro.json`:

```json
{ "name": "My app", "secrets": [], "jobs": [
  { "path": "/api/jobs/reconcile", "every": "1h" },
  { "path": "/api/jobs/send-reminder" }
] }
```

- With `every` (`"5m"` to `"24h"`) it runs on that schedule while the
  published app is live (not paused, not in the preview). Without it, it
  runs only when the app enqueues it. At most 10.
- Do this later, from any server code:

  ```ts
  import { jobs } from "@/casuro";

  await jobs.enqueue("/api/jobs/send-reminder", { orderId }, { in: 3600, retries: 3 });
  ```

  `in` is seconds from now (at most 30 days), `retries` the tries after a
  failed one (default 3, at most 10). The payload is the route's JSON
  body (at most 32 KB); a scheduled run has no body. An app may have 200
  waiting at once and enqueue 2,000 a day. In the preview a job runs
  against the preview, only while the builder is open.
- The route checks first that Mates' clock is calling; once you commit,
  the gateway refuses everyone else, and `bun run check` fails a declared
  job whose route does not export POST or never calls `isJob`:

  ```ts
  // src/app/api/jobs/send-reminder/route.ts
  import { isJob } from "@/casuro";

  export async function POST(request: Request) {
    if (!isJob(request)) return new Response(null, { status: 403 });
    const { orderId } = (await request.json()) as { orderId: string };
    // ... the work, then:
    return Response.json({ ok: true });
  }
  ```

- A job is one request and must answer within 60 seconds. Cut long work
  into steps: do one batch, then `jobs.enqueue` the same route with where
  to carry on.
- Any answer but 2xx (or none in time) is a failure: it is tried again
  after 30 s, 60 s, 2 min and so on, then marked failed with why. The
  owner sees each run in Publish, Background tasks.
- A job may run twice (a retry after an answer that was lost), so make it
  safe to repeat: mark what was done in the database and skip it next time.
- `jobOf(request)` gives the run's `id` and `attempt` when you need them.
- Try one in the preview with `bun scripts/visit.mjs /api/jobs/name --job
  [--data '{...}']`.
- Leaving Mates: replace `src/casuro/jobs.ts`. Any cron that calls the same
  routes with a shared key (and a queue table for `enqueue`) takes the
  clock's place; the routes stay as they are.

## Public apps

An app is private until its owner makes it public in Mates. A public app
opens to anyone with its address, with no sign-in; its admins and members
can still sign in. So in a public app:

- `getVisitor()` is `null` for a stranger. Pages anyone may see must work
  with `null`; anything only the app's people may do still uses
  `requireVisitor()` or `requireVisitor("admin")`.
- Which sign-in is decided by who the people are. The people who run the
  app (the owner, their team, invited people) sign in through Mates,
  an admin area included: `requireVisitor("admin")`. Only the people the
  app serves (customers, candidates) get accounts of their own: call
  `add_user_sign_in`, and Mates sets up Clerk and says how to use it
  (`getUser()` from `@/casuro/users`). Use it for the team only when the
  owner names a provider or says the app will leave Mates. Unsure: ask
  the owner whether they are their team or their customers. Never build
  a sign-in yourself.
- Give members a way in: a "Sign in" link to `signInUrl("/admin")`
  (from `@/casuro/sign-in`, usable in client components too) on the page
  a stranger sees, sending them back where they were going.
- What a stranger sends (a sign-up, an order, a message) is stored like
  any row, without a visitor id; ask for an email in the form when the
  owner needs to reach them. Writing back to them by email needs the
  owner's own email provider (above).
- Mates limits how often a stranger may ask and send, and checks a
  stranger's changes come from a person. It may add a small mark of its
  own at the bottom right: leave room for it, and never imitate it.
- Before it opens, and on every update while it is public, a check reads
  the published code: a look-alike of another company's site, or fields
  for passwords, card numbers or bank details, keep it private.

## Webhooks

When an outside service must call the app (Ashby or Stripe telling it
something changed, a voice service asking for its next reply), call
`declare_webhook` with the route's exact path and the secret the sender
signs with. It writes both to `casuro.json`:

```json
{ "name": "My app", "webhooks": ["/api/webhooks/ashby"],
  "secrets": [{ "name": "ASHBY_WEBHOOK_SECRET", "description": "The secret Ashby shows when you add the webhook" }] }
```

Mates then lets a POST to exactly that path through, from anyone, with
no sign-in and no human check. Any other method or path still needs
sign-in. There is no visitor there (`getVisitor()` is `null`, even for a
signed-in person), so the route itself decides whether to trust the call:
read the raw body, compute the signature with the secret, compare in
constant time, and refuse anything else. Use the header and format the
service documents; this is Ashby's:

```ts
// src/app/api/webhooks/ashby/route.ts
import { createHmac, timingSafeEqual } from "node:crypto";

export async function POST(request: Request) {
  const secret = process.env.ASHBY_WEBHOOK_SECRET;
  if (!secret) return new Response("Not set up", { status: 503 });
  const body = await request.text(); // raw: parse only once it is checked
  const sent = Buffer.from(request.headers.get("ashby-signature") ?? "");
  const expected = Buffer.from(`sha256=${createHmac("sha256", secret).update(body).digest("hex")}`);
  if (sent.length !== expected.length || !timingSafeEqual(sent, expected)) {
    return new Response("Unauthorized", { status: 401 });
  }
  const event = JSON.parse(body);
  // ... store it, keyed by the event's own id: senders retry
  return Response.json({ ok: true });
}
```

- The secret has no `host`: the app holds it, because it checks
  signatures with it. Never send it anywhere or show it.
- Answer quickly, and treat the same event arriving twice as once.
- The owner sets the secret in Secrets and finds the address to give the
  service in Publish, Webhooks. The preview has the preview value the
  owner set (a test value), so the route can be tried there before
  publishing.
- `bun run check` fails when a declared path has no route exporting POST,
  or its route never reads a secret declared without a host.

## Never

- Never write sign-in, sign-up, passwords, sessions or cookies for identity.
  The gateway does it and `getVisitor()` tells you who it is.
- Never read an environment variable except these, set by Mates:
  `DATABASE_URL`, `CASURO_APP_ID`, `CASURO_APP_TOKEN`, `CASURO_PLATFORM_URL`,
  `CASURO_GATEWAY_SECRET`, `CASURO_SPACE`, `CASURO_DEV_VISITOR`,
  `CASURO_APP_ORIGIN`, `S3_*`
  (through `@/casuro`), and `NODE_ENV`; and the owner's secrets you declared.
  Read each by name (`process.env.NAME`), never `process.env` as a whole.
- Never put a key, token or password in code, in `casuro.json`, or in a
  `NEXT_PUBLIC_` variable. If the app needs one (say, a third-party API key),
  declare it (the `declare_secret` tool writes it to `casuro.json`) with
  the one host the app sends it to and the header it goes in, and the
  owner sets its value in Mates:

  ```json
  { "name": "My app", "secrets": [{ "name": "STRIPE_API_KEY", "description": "Secret key from the Stripe dashboard",
    "host": "api.stripe.com", "header": "Authorization", "format": "Bearer {key}" }] }
  ```

  The app never holds the real key: in the preview the value is a
  placeholder, and in the published app a sealed copy. Write the call as
  if it were the key, header and all, and send it with `keyFetch` (or
  give `keyFetcher` to an SDK); Mates puts the real key into that header
  on requests to that host only. Never show, compare or check the value.
  The owner gave the key for that host: when a version names another one,
  or none, the app does not get the key until the owner allows it in
  Secrets, so change a host only when the service itself moved, and tell
  the owner.

  ```ts
  import { keyFetch, keyFetcher, hasKey, KeyMissingError } from "@/casuro";

  if (!hasKey(process.env.STRIPE_API_KEY)) { /* say it is not set yet */ }
  const res = await keyFetch(process.env.STRIPE_API_KEY, "https://api.stripe.com/v1/customers", {
    headers: { Authorization: `Bearer ${process.env.STRIPE_API_KEY}` },
  });
  const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY, fetch: keyFetcher(process.env.OPENAI_API_KEY) });
  ```

  A value the app itself reads and never sends anywhere (a webhook's
  signing secret, or a setting the owner changes without code, like a
  list of allowed emails) is declared with no host, header or format. The
  app holds that value and reads it from `process.env` as it is.

  `format` places the key: `{key}` as it is, or `{key:basic}` for an API
  that takes the key as Basic, as user with no password (base64 of the
  key and a colon), like Ashby. Exactly one of the two:

  ```json
  { "name": "ASHBY_API_KEY", "description": "API key from Ashby, Admin, API keys",
    "host": "api.ashbyhq.com", "header": "Authorization", "format": "Basic {key:basic}" }
  ```

  ```ts
  const ashby = (path: string, body: unknown) =>
    keyFetch(process.env.ASHBY_API_KEY, `https://api.ashbyhq.com/${path}`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${Buffer.from(`${process.env.ASHBY_API_KEY}:`).toString("base64")}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
  ```

  A plain `fetch` with the key does not work once published. A key sent
  in a URL or used to sign requests cannot be protected this way.

- Never call the platform API or the bucket directly; use `@/casuro`.

## Before you finish

Run `bun run check`: typecheck, lint, `scripts/check-env.mjs` (every
environment variable read is allowed), `scripts/check-webhooks.mjs` (every
declared webhook route checks its sender), `scripts/check-jobs.mjs` (every
declared job has a POST route that checks `isJob`) and
`scripts/check-build.mjs`: a production build with every variable empty,
as a release builds, so a page that reads the database while it is built
fails here instead of at publishing. It must pass.

## Sign-in and the preview

The gateway signs every request it forwards: the visitor, the time, the
method and the path, with `CASURO_GATEWAY_SECRET`. `src/proxy.ts` checks
that signature on every request and answers 403 when it is missing, wrong
or more than a minute old; only `GET /_casuro/health` is open. So:

- The preview is the same as live. It is opened at
  `https://<slug>--preview.<apps domain>`, through the gateway, by the app's
  managers only, and they are signed in as `admin`. Every request in the
  sandbox is checked like a live one, with the preview space's own secret.
- A request made inside the sandbox without the gateway (say, `curl
  localhost:3000/`) gets 403. That is expected. To check a page yourself,
  use `bun scripts/visit.mjs /path --as admin|member|none` (add `--method
  POST --data '{...}'` for a route handler): it signs the request the way
  the gateway does, with the preview's own secret, and prints the status
  and the start of the body.
- `CASURO_DEV_VISITOR` is used only when `CASURO_GATEWAY_SECRET` is not set,
  which is a copy of the app run on someone's own computer, never anything
  Mates runs.
- Never read the `x-casuro-*` or `casuro-job*` request headers yourself;
  `getVisitor()` is the only way to know who is signed in, and `isJob()`
  the only way to know Mates' clock is calling.
