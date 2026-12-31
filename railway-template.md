# The Railway template

What to enter in Railway's template editor, or in a project by hand. Replace
`OWNER/REPO` with your copy of this repository.

## Services

| Service | Source | Public address | Volume | Health check |
| --- | --- | --- | --- | --- |
| Postgres | `postgres:17.6-bookworm` | none | `/var/lib/postgresql/data` | none |
| Convex | `ghcr.io/convex/convex-backend`, pinned as in `docker-compose.yml` | HTTP, port 3210 | `/convex/data` | `/version` |
| Database | `OWNER/REPO`, root `apps/agents/flue` | none | none | none |
| Flue | `OWNER/REPO`, root `apps/agents/flue` | none; HTTP, port 8787, only for Slack or Telegram | none | `/health` |
| Setup | `OWNER/REPO`, root `apps/web` | none | none | none |
| Web | `OWNER/REPO`, root `apps/web` | HTTP, port 3000 | none | `/health` |

Database and Setup run once on every deploy and end as `Completed`. They hold the
keys that open everything, the Postgres password and `INSTANCE_SECRET`, so that the
servers that go on running, Flue and Web, do not. Leave their restart policy at
`On Failure`.

In a project by hand, make the six services empty, add the volumes, the public
addresses and the variables, and only then give each its source, in this order:
Postgres, Convex, Database, Flue, Setup, Web. Wait for each to be up. A variable that names
another service is empty until that service exists.

To deploy from a folder on your machine in place of a repository, set the same
root folders and run this from the top of the copy, then again for `Web`:

```bash
railway up --service Flue
```

Railway refuses a health check path with a dot in it.

One replica each. Railway does not allow replicas with a volume, and gives a
service one volume ([volumes](https://docs.railway.com/volumes/reference)).

Leave the phone out: it needs a carrier account, a number and webhooks. Someone
who wants it adds a service from `apps/agents/phone` with
`RAILWAY_DOCKERFILE_PATH=Dockerfile.openai-sip`.

## Variables

**Postgres**

```
POSTGRES_PASSWORD=${{secret(48, "abcdef0123456789")}}
POSTGRES_DB=convex_self_hosted
PGDATA=/var/lib/postgresql/data/pgdata
```

**Convex**

```
PORT=3210
INSTANCE_NAME=convex-self-hosted
INSTANCE_SECRET=${{secret(64, "abcdef0123456789")}}
POSTGRES_URL=postgresql://postgres:${{Postgres.POSTGRES_PASSWORD}}@${{Postgres.RAILWAY_PRIVATE_DOMAIN}}:5432
DO_NOT_REQUIRE_SSL=1
CONVEX_CLOUD_ORIGIN=https://${{RAILWAY_PUBLIC_DOMAIN}}
CONVEX_SITE_ORIGIN=https://${{RAILWAY_PUBLIC_DOMAIN}}/http
REDACT_LOGS_TO_CLIENT=true
DISABLE_BEACON=true
DISABLE_METRICS_ENDPOINT=true
```

HTTP actions are served under `/http` on the same address
([Convex on Railway](https://github.com/convex/convex-backend/blob/main/self-hosted/advanced/railway/README.md)),
so a second address is not needed. Without `DISABLE_METRICS_ENDPOINT`, anyone can
read the backend's figures at `/metrics`.

**Database**, start command `node scripts/ensure-database.mjs`. It makes Flue's
database and a role that can open that one and not Convex's.

```
ADMIN_DATABASE_URL=postgresql://postgres:${{Postgres.POSTGRES_PASSWORD}}@${{Postgres.RAILWAY_PRIVATE_DOMAIN}}:5432
DATABASE_URL=${{Flue.DATABASE_URL}}
```

**Flue**

```
PORT=8787
CONVEX_URL=http://${{Convex.RAILWAY_PRIVATE_DOMAIN}}:3210
FLUE_DB_PASSWORD=${{secret(48, "abcdef0123456789")}}
DATABASE_URL=postgresql://flue:${{FLUE_DB_PASSWORD}}@${{Postgres.RAILWAY_PRIVATE_DOMAIN}}:5432/flue
FLUE_ACCESS_TOKEN=${{secret(64, "abcdef0123456789")}}
FLUE_AGENT_SECRET=${{secret(64, "abcdef0123456789")}}
OPENROUTER_API_KEY=            <- asked
BOAT_API_KEY=                  <- asked, or E2B_API_KEY in its place
```

Cloud computers: set one key, `BOAT_API_KEY` or `E2B_API_KEY`; with both, Boat is
used. A Boat key needs the preset `ci`, and a plan or trial first. With E2B, add
`E2B_DESKTOP_TEMPLATE=mate-desktop` too. Before a mate's first computer, make the
images once with the same key: [`SELF_HOSTING.md`](SELF_HOSTING.md#cloud-computers)
has both the keys and the command.

**Setup**, start command `node scripts/self-host-setup.mjs`. It waits for Convex,
makes the key that signs people in, deploys the functions, and prints the one-time
password.

```
NEXT_PUBLIC_CONVEX_URL=${{Web.NEXT_PUBLIC_CONVEX_URL}}
NEXT_PUBLIC_BASE_APP_URL=${{Web.NEXT_PUBLIC_BASE_APP_URL}}
CONVEX_SELF_HOSTED_URL=http://${{Convex.RAILWAY_PRIVATE_DOMAIN}}:3210
INSTANCE_NAME=${{Convex.INSTANCE_NAME}}
INSTANCE_SECRET=${{Convex.INSTANCE_SECRET}}
FLUE_EVAL_URL=http://${{Flue.RAILWAY_PRIVATE_DOMAIN}}:8787
FLUE_ACCESS_TOKEN=${{Flue.FLUE_ACCESS_TOKEN}}
FLUE_AGENT_SECRET=${{Flue.FLUE_AGENT_SECRET}}
OPENROUTER_API_KEY=${{Flue.OPENROUTER_API_KEY}}
AI_KEY_ENC_SECRET=${{secret(64, "abcdef0123456789")}}
```

Any other setting in `docker-compose.yml` under `setup` can be added here by its
name there, such as `OPENAI_API_KEY` for talking to a mate or
`ARTIFICIAL_ANALYSIS_API_KEY` for the scores Auto chooses a model by, or
`PRIVATE_NOTIFICATIONS=true` to keep what mates write out of iPhone notifications.
Those it also lists under `web`, such as `SLACK_CLIENT_ID`, go on Web too.

**Web**

```
PORT=3000
NEXT_PUBLIC_CONVEX_URL=https://${{Convex.RAILWAY_PUBLIC_DOMAIN}}
NEXT_PUBLIC_BASE_APP_URL=https://${{RAILWAY_PUBLIC_DOMAIN}}
FLUE_EVAL_URL=http://${{Flue.RAILWAY_PRIVATE_DOMAIN}}:8787
FLUE_ACCESS_TOKEN=${{Flue.FLUE_ACCESS_TOKEN}}
FLUE_AGENT_SECRET=${{Flue.FLUE_AGENT_SECRET}}
```

The one-time password is at the end of Setup's log. Open the web
address and sign in with it; it is over once you have an account. Until then every
deploy prints a new one. With `SERVER_PASSWORD` and `OWNER_EMAIL` set, the first
admin signs in with those instead; a password without an email stops Setup.

The `NEXT_PUBLIC_` values are build arguments, which Railway passes to a
Dockerfile that declares them
([Dockerfiles](https://docs.railway.com/builds/dockerfiles)). After changing an
address, deploy Setup and Web again.

`secret()` runs once, when the template is deployed
([template functions](https://docs.railway.com/templates/create#template-variable-functions)).

On an upgrade, let Setup and Database complete before Web and Flue are deployed.

### A project from before Setup and Database

1. Take a volume backup, then add the two services with the variables above. Copy
   the value of `AI_KEY_ENC_SECRET` from Web to Setup: a new one makes what people
   saved unreadable. Copy any other setting you added to Web there too.
2. Add `FLUE_DB_PASSWORD` to Flue and change its `DATABASE_URL`. Deploy Database,
   then Flue. What Flue holds stays.
3. Deploy Setup. Then delete `INSTANCE_SECRET`, `INSTANCE_NAME`, `AI_KEY_ENC_SECRET`,
   `CONVEX_SELF_HOSTED_URL` and `OPENROUTER_API_KEY` from Web, take away the pre-deploy
   commands of Web and Flue, and deploy Web.

## What it costs

[Railway's prices](https://docs.railway.com/pricing/plans): memory $10 per GB
a month, CPU $20 per vCPU a month, volumes $0.15 per GB a month, network
$0.05 per GB out. Builds are free.

| | Memory, idle | A month |
| --- | --- | --- |
| Convex | 0.9 GB | $9 |
| Web | 0.15 GB | $1.50 |
| Flue | 0.1 GB | $1 |
| Postgres | 0.1 GB | $1 |
| CPU, volumes, network | almost nothing | under $1 |
| **Total** | | **about $13** |

Measured on 2026-12-28, minutes after the first deploy, with nobody signed in.
Use adds to it; about $15 to $28 is a guess for a copy in daily use. The total
includes the plan's own fee ($5 Hobby, $20 Pro), which counts toward usage.
Railway's Free plan is too small: 0.5 GB of memory and one volume.

On top: OpenRouter usage, and the cloud computers while they are on (2 vCPU,
4 GB): $0.018 an hour at Boat, taken from a plan that starts at $20 a month
([Boat prices](https://docs.boat.dev/pricing)), or about $0.17 an hour at E2B
([E2B prices](https://e2b.dev/pricing)), where new accounts get $100 of credit.

## Before it can be published

1. A public repository with a licence, holding `apps/web/Dockerfile` and
   `apps/web/scripts/self-host-setup.mjs`.
2. A workspace whose name may be shown as the author.
3. A template made in that workspace, with 1:1 transparent icons and an
   overview in [Railway's format](https://docs.railway.com/templates/best-practices#overview).
4. One deploy from scratch that works with no manual fix.
   [Railway requires it](https://docs.railway.com/templates/publish-and-share#publishing-terms),
   along with keeping the template working and answering people who use it.

An unpublished template can already be deployed from its link, so the button can
be tested first.
