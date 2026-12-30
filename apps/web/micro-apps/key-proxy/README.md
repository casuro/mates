# Key proxy

A published app never holds its owner's API keys. Its machine gets a sealed
copy of each key it declares (with the host it is sent to), which only this
proxy can open, and the starter's `keyFetch` sends those requests through it.
The proxy opens the key, checks the request comes from the Fly app the key
was sealed for (Fly signs this, `Fly-Src`) and goes to the key's host, and
sets the declared header. See
apps/web/convex/microApps/keyLock.ts. A version that names another host than
the owner gave the key for gets no key until they allow it in Secrets
(apps/web/convex/microApps/secrets.ts, "Where a key may go").

It is Fly's own [Tokenizer](https://github.com/superfly/tokenizer), unchanged,
at commit `b6d819bca67399e931cf52ad7028cad2021a0ad1`. Only `fly.toml` is ours.

## Deploy (once per environment)

It must have no public address: anyone who can reach it can use it as an
open proxy into the private network.

```sh
git clone https://github.com/superfly/tokenizer && cd tokenizer
git checkout b6d819bca67399e931cf52ad7028cad2021a0ad1
cp <this repository>/apps/web/micro-apps/key-proxy/fly.toml .
APP=<name>-tokenizer
fly apps create $APP -o <the apps' Fly org>
fly secrets set --stage OPEN_KEY=$(openssl rand -hex 32) -a $APP
fly ips allocate-v6 --private -a $APP
fly deploy -a $APP --no-public-ips --remote-only --ha=false
fly logs -a $APP --no-tail | grep seal_key   # the public key, for the next step
```

Then on the Convex deployment:

| Variable | Value |
|---|---|
| `MICRO_APPS_KEY_PROXY_URL` | `http://<APP>.flycast` |
| `MICRO_APPS_KEY_PROXY_SEAL_KEY` | the `seal_key` from the log (hex) |
| `MICRO_APPS_KEY_PROXY_FLY_ORG` | the org's name as Fly-Src gives it, which is not always its slug (a `personal` one can be `example-org-1`); the proxy's log prints `flysrc-org` for each request |

Without these, published apps get their keys as before, and Secrets says the
keys are not locked. Each app's next deploy (publishing, or saving a live
key) seals its keys.

`OPEN_KEY` is the one secret: whoever has it can open every sealed key.
Never copy it anywhere else; to replace it, set a new one, redeploy, update
`MICRO_APPS_KEY_PROXY_SEAL_KEY`, and redeploy every live app.
