# Mates on the iPhone

The iPhone app, made with [Expo](https://docs.expo.dev). It shows the same mates and chats as
[the web app](../web/README.md) and shares its chat code (`apps/web/src/lib/mate-chat`).

The first screen asks where your mates live. The phone is connected to one place at a time, and
**Account > Switch** leaves it for another.

| Place | How it connects | What it needs |
| --- | --- | --- |
| **Mates Cloud** | Its sign-in page | An account there |
| **[Your own server](../../SELF_HOSTING.md)** | The server's address, then its own sign-in page. An older server asks for an email and a password | An account on that server. The person who set it up and everybody they invited do the same |
| **[Your Mac](../../docs/mates-desktop.md)** | The code the Mac app shows | The Mac app, awake. No account |

A link can open the last two: `mates://server?url=https%3A%2F%2Fmates.example.com` fills the address
in, and `mates://mac?...` is what the Mac's code says. The app always asks before it connects, and
before it leaves another place.

## Run it

You need [Bun](https://bun.sh), Xcode and an iPhone simulator.

```bash
bun install --frozen-lockfile
bunx expo run:ios
```

That is enough for your own server and your Mac. To offer Mates Cloud too, or a cloud of your own
that signs in with Clerk, copy `.env.example` to `.env.local` and fill it in first. Run from source,
the app also takes a server at `http://localhost:3000`; one you install takes `https://` only.

Before you put it on a phone or in a store, set your own `ios.bundleIdentifier` in `app.json`. Push
notifications need an Expo project of yours too (`bunx eas init`), whichever place they come from:
every server sends them through Expo and Apple.

## Where things are

- `src/lib/connection.ts`: where the phone is connected, and what runs when it leaves.
- `src/lib/auth.ts`: who is signed in, whichever place it is. Only `cloud-auth.tsx` knows Mates
  Cloud's sign-in; `server-session.ts` is the one of your own server.
- `src/app/(app)`: the app on Mates Cloud and on a server. `src/app/on-mac` and `src/mac`: on a Mac.
- `src/app/sign-in.tsx`, `use-server.tsx`, `connect-mac.tsx`: the ways in.

## Unencrypted addresses in app.json

iOS lets an app talk only to `https://`. `app.json` makes exceptions for one thing, the WebSocket to
your Mac (`ws://`), which has no certificate to show:

- `NSAllowsLocalNetworking`: names on your own network, such as `studio.local`.
- `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`: addresses on your own network, which iOS 17 and
  later want named.
- `100.64.0.0/10` and `ts.net`: the addresses and names [Tailscale](https://tailscale.com) gives your
  Mac, to reach it from outside.

The app encrypts everything in that WebSocket itself, and checks that it is your Mac
([how](../web/src/lib/phone-link/README.md)). `NSAllowsArbitraryLoads` stays off, and a server's
address has to be `https://` whatever iOS allows.

## Check it

```bash
bunx tsc --noEmit
bun run lint
bunx expo export --platform ios    # bundles the app into dist/
cd ../.. && bun test tests/mobile-*.test.mjs
```

Then on an iPhone, since a simulator has no camera and no push notifications:

- Update a phone that is signed in to Mates Cloud: it stays signed in and never shows the first screen.
- Each of the three ways in, closing the sign-in page half way, and **Switch** from each to another.
- On your own server: a plugin's sign-in, a picture in a chat, a notification with the app closed, and
  none any more after signing out. End the phone's session on the web: it signs out by itself.
- The `mates://server` and `mates://mac` links, with the app closed, open, and connected elsewhere.
- Your Mac on the same Wi-Fi, and over Tailscale without it.
- No connection when the app starts, and a sign-out without one.

## Licence

The code is under the repository's Apache 2.0 licence. The Mates name, icons and characters
(`assets/brand`, `assets/characters`, `assets/images`) and the marks of other companies
(`assets/agents`, `assets/plugins`, `assets/providers`) are not: see [NOTICE](../../NOTICE).
