# Run Mates yourself

Mates is four services: the web app, a [Convex](https://github.com/convex/convex-backend)
backend, the agent server (Flue) and Postgres. A phone server is optional.

Only want mates on your own Mac? You need none of this: see
[the Mac app](README.md#on-your-mac).

The Docker steps were run from start to finish on 2026-12-29, on one machine and
without keys: setting up, inviting and removing people, upgrading, and restoring a
backup. On Railway, all four services have been brought up; signing in there has not
been tried. If a step fails, please open an issue with the output.

## What you need

Two accounts, and a key from each:

| Key | From | What it costs |
| --- | --- | --- |
| OpenRouter key | [openrouter.ai](https://openrouter.ai/settings/keys) | What your mates use, pictures and avatars included. Set a limit on the key |
| Boat **or** E2B key | [boat.dev](https://boat.dev/dashboard?tab=api-keys) or [e2b.dev](https://e2b.dev) | Per second while a mate's computer is on |

### Cloud computers

Each mate's computer is a machine at Boat or E2B. Set one key, `BOAT_API_KEY` or
`E2B_API_KEY`; with both, Boat is used. Without one, mates can chat but cannot
open their computer.

- **Boat.** Start a plan or the 7-day trial first, under
  [Billing](https://boat.dev/dashboard?tab=billing). Then make a key with the
  preset `ci`: `full-sandbox` sounds right, but cannot make a machine. Choose no
  end date, or it stops working after 30 days. Keep to that one key: another
  cannot start the machines it made. A computer costs
  [$0.018 an hour](https://docs.boat.dev/pricing) (2 vCPU, 4 GB), taken from the
  plan, which starts at $20 a month.
- **E2B.** Any key works. A computer of the same size costs
  [about $0.17 an hour](https://e2b.dev/pricing).
- **Another provider.** One file adds it: see
  [the providers' README](apps/agents/flue/src/sandboxes/providers/README.md).
  `SANDBOX_PROVIDER` picks one by its id (`boat`, `e2b`) when several keys are
  set.

## With Docker

You need Docker with Compose 2.23.1 or later, and about 8 GB of memory for the
first build. The server must be able to reach the internet while it starts:
Convex fetches one package from npm when the functions are deployed.

1. Copy the settings file, so that only you can read it:

   ```bash
   (umask 077; cp .env.example .env)
   ```

2. Make the six random secrets:

   ```bash
   for n in POSTGRES_PASSWORD FLUE_DB_PASSWORD INSTANCE_SECRET FLUE_ACCESS_TOKEN FLUE_AGENT_SECRET AI_KEY_ENC_SECRET; do sed -i.bak "s/^$n=\$/$n=$(openssl rand -hex 32)/" .env; done; rm -f .env.bak
   ```

3. Open `.env` and paste the two keys.

4. Make the images of the cloud computers in your Boat or E2B account, once:

   ```bash
   docker compose run --rm --build images
   ```

5. Start:

   ```bash
   docker compose up -d --build
   ```

The setup step prints a one-time password at its end:

```bash
docker compose logs setup
```

Open http://localhost:3000 and sign in with it. The page asks for your name, email
and a password of your own, and from then on the one-time password is over. Then
give the server a name, choose how your team signs in and invite people; the last
two can wait. If the page does not come up, the same log says why.

If Docker says that port 3000 is in use, set `APP_PORT` and `APP_URL` in `.env` and
run step 5 again.

To skip the one-time password, set `SERVER_PASSWORD` and `OWNER_EMAIL` in `.env`
before the first start: the first admin signs in with both. The setup step stops
when there is a password and no email.

### Who can sign in

Without signing in, the server shows its sign-in page and nothing else.

You and whoever you invite. Everyone has their own mates and chats, in one
organization. An admin invites people, removes them and changes the server's
settings; a member does not.

**Inviting** makes a link in Settings > Members. Copy it to the person; the server
needs no mail for this. It works once, for that one address, for 14 days.

**Your team's own sign-in.** In Settings > Sign-in choose Google, Microsoft, Okta
or any other OpenID Connect provider:

1. Make a web app at the provider, and give it the return address the page shows.
2. Paste the client ID and secret it gives you.
3. Press **Test**. It signs you in for real, in a window of its own. Only a
   provider that passed can be switched on.

The secret is stored encrypted and is never shown again. An admin's password goes
on working beside it. You can also let in everyone with an email at your domain;
the provider has to say that the email is verified.

**Removing somebody** signs them out on every device and stops their mates.

**A forgotten password**: an admin makes a link for a new one in Settings >
Members. If it is the first admin's own:

```bash
docker compose run --rm setup node scripts/self-host-setup.mjs reset-admin
```

prints such a link, good for a day.

After five wrong passwords from one address, that address waits 15 minutes. An
account that is guessed at from many addresses takes one try at a time, at most a
minute apart. A browser that signed in before waits for nobody's tries but its own.

**A server from before this**: set `OWNER_EMAIL` in `.env` to your email first. It
then moves over by itself on its next start: you sign in with that email and the
server's password, and your mates, chats and sessions stay. After that
`SERVER_PASSWORD` is no longer read and can be deleted.

### On your own machine only

The mates' computers run in Boat's or E2B's cloud and cannot reach an address on your
machine. The app works, but the browser logins of a computer are not backed up:
if that computer is deleted there, its mate has to sign in to websites again. A
server with public addresses does not have this limit.

### On a server

Point three names at the server, such as `mates.example.com`,
`convex.example.com` and `convex-site.example.com`. Fill in the "Addresses"
part of `.env`, open ports 80 and 443, then:

```bash
docker compose --profile https up -d --build
```

Caddy gets the certificates. The addresses are built into the web app, so build
again whenever you change them.

### Talk to a mate

Voice calls need an OpenAI key: put it in `OPENAI_API_KEY` in `.env`, then run
`docker compose up -d`. Open the app at an `https://` address or at
http://localhost:3000: browsers give the microphone to no other page. OpenAI
bills these calls to your key.

### The Mac app

In [the Mac app](README.md#on-your-mac), open Settings > Servers and add this
server by its address. You sign in to it in your browser. Click its name there to change it, or change it
on the web in Settings > Server.

### The iPhone app

Everyone here can use [Mates for iPhone](https://apps.apple.com/app/id6839016612) with
this server. It needs an `https://` address, for the app and for Convex: see
[On a server](#on-a-server).

1. Get the app from the App Store.
2. In the web app on a computer, open Settings > iPhone app and point the phone's
   camera at the code. On the phone itself, the same page has a button. Or choose your
   own server in the app and type the address.
3. The app opens your server's sign-in page. Sign in as you do on the web. If you are
   signed in there already, or come by your team's provider, press **Continue**.

Whoever takes up an invitation is shown the same code at the end.

**Notifications** go from your server to [Expo](https://expo.dev), which hands them to
Apple. They hold the mate's name, the start of what it wrote and the address of its
picture. To keep the words and the picture out, set this in `.env` and run
`docker compose up -d`:

```
PRIVATE_NOTIFICATIONS=true
```

A notification then says "Sent you a reply." or "Needs your approval.", under the
mate's name. Who allows no notifications on their phone is sent none.

### Connect other agents

Your mates can hand work to Grok Bot or Muse. This needs the app on a public
`https://` address. Open Settings > Agents and follow the steps shown there: each
agent gets a code, which the page shows once.

If you use a proxy or CDN of your own, let it pass every request header through.
[`docs/mcp-server.md`](docs/mcp-server.md) says what each address can do.

### The Convex dashboard

```bash
docker compose --profile dashboard up -d
```

```bash
docker compose run --rm setup node scripts/self-host-setup.mjs admin-key
```

Open http://localhost:6791 and paste the key. It can read and change
everything, so do not share it.

### The phone

Fill in the phone part of `.env`, give port 8080 a public HTTPS address, and
add `--profile phone` when you start.

## On Railway

There is no template to press a button for yet;
[`railway-template.md`](railway-template.md) lists the services and variables to
enter by hand. A service of its own, Setup, checks the backend and deploys the
functions.

Then make the images of the cloud computers once, from a copy of this repository
on your own machine, with [Bun](https://bun.sh) installed. Put the same key as on
Railway in place of `YOUR_KEY`; with E2B, write `E2B_API_KEY` instead:

```bash
cd apps/agents/flue && bun install && BOAT_API_KEY=YOUR_KEY bun run scripts/build-images.ts
```

It takes a few minutes. If your E2B account already has a `mate-desktop` you want
to keep, put another name in `E2B_DESKTOP_TEMPLATE_NAME` before the command, and
give Flue the same one in `E2B_DESKTOP_TEMPLATE`.

## Upgrade

1. Back up (below).
2. Get the new version and start it:

   ```bash
   git pull
   ```

   ```bash
   docker compose up -d --build
   ```

The setup step deploys the new functions before the new web app starts. When
the Convex image itself changes, watch `docker compose logs convex` for
`MigrationComplete`, as
[Convex describes](https://github.com/convex/convex-backend/blob/main/self-hosted/advanced/upgrading.md).

**A server from before `FLUE_DB_PASSWORD`** needs this once, before it starts. The
agent server then gets its own way into Postgres, and what it holds stays:

```bash
chmod 600 .env && echo "FLUE_DB_PASSWORD=$(openssl rand -hex 32)" >> .env
```

On Railway, take a volume backup, then deploy the new version. A project from before
the Setup and Database services has
[one change to make first](railway-template.md#a-project-from-before-setup-and-database).

## Back up

Four things together make a full copy: both databases, the Convex volume
(uploaded files) and `.env`. Stop the services that write, so they match:

```bash
docker compose stop web flue convex
```

```bash
(umask 077; docker compose exec -T postgres pg_dumpall -U postgres < /dev/null | gzip | openssl enc -aes-256-cbc -pbkdf2 -iter 600000 -out mates-db.sql.gz.enc)
```

```bash
(umask 077; docker run --rm -v mates_convex:/data:ro postgres:17.6-bookworm tar czf - -C /data . | openssl enc -aes-256-cbc -pbkdf2 -iter 600000 -out mates-files.tgz.enc)
```

```bash
docker compose up -d
```

Both commands ask for a passphrase and encrypt what they write. Keep the
`< /dev/null`: without it Docker takes the passphrase you type, and the command
waits forever.

**An unencrypted dump opens everything.** The setup step stores most of `.env` as
Convex settings, and those are in the database: `AI_KEY_ENC_SECRET`, which encrypts
the keys and sign-ins people save, `SERVER_TOKEN_KEY`, which signs people in, and
your provider keys. So a dump holds the encrypted values and the key to them.
That encryption does not protect a dump, a copy of the Postgres volume or a disk
snapshot: only the passphrase, or an encrypted disk, does.

Keep `.env` and the passphrase somewhere safe, apart from the backups. Without
the passphrase a backup cannot be opened. With another `AI_KEY_ENC_SECRET`, saved
keys and sign-ins cannot be read; with another `INSTANCE_SECRET`, the admin key
changes.

To restore, start on a server that has no Mates data yet, with the same version of
this repository, the same `.env` and the two `.enc` files in its folder:

```bash
docker compose up -d --wait postgres
```

```bash
docker compose exec -T postgres psql -U postgres -c 'DROP DATABASE convex_self_hosted' -c 'DROP DATABASE flue'
```

```bash
openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -in mates-db.sql.gz.enc | gunzip | docker compose exec -T postgres psql -U postgres
```

```bash
openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -in mates-files.tgz.enc | docker compose run --rm -T --no-deps --entrypoint tar convex xzf - -C /convex/data
```

```bash
docker compose up -d
```

People sign in as before, also those who were signed in when the backup was made.

`npx convex export --include-file-storage` also works against your backend, but
it leaves out Flue's conversations and anything scheduled to run later.

On Railway, turn on backups for both volumes, in each service's Backups tab. They
hold the same keys: whoever can open the project can open them.

## What does not work on your own server yet

- **Apps.** Mates on a server cannot build or publish web apps with this setup.
  The Mac app can build them on the Mac.
- **Agents that sign in.** Claude Code and Dots cannot connect to your own server.

## Good to know

- Keep the backend and Postgres on the same machine or in the same region.
- Functions can call any address the backend can reach, private ones included.
  Do not run it beside services that trust their own network.
- Convex is under [FSL-1.1-Apache-2.0](https://github.com/convex/convex-backend/blob/main/LICENSE.md):
  free to run for yourself, not to sell as a rival to Convex.
