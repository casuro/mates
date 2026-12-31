# Mates for desktop

`apps/desktop` is an Electron app for Macs with Apple silicon. It starts the
Claude Code or Codex already installed and signed in on the Mac, so mates run on
the person's own plan. How to install and run it is in the
[README](../README.md#on-your-mac); this page is for somebody changing it.

## One window, two homes

| Home | What it is | What it needs |
|---|---|---|
| This Mac | Mates kept and run by the app | Claude Code or Codex, signed in with a plan |
| A server | Your own, or Mates Cloud, the hosted service. In the same list | Your sign-in there, or an account at Mates Cloud. Optional |

The app uses one server at a time. Its address must start with `https://`, except on this computer.

## Files

The main process is plain CommonJS in `electron/`; the window is React and
Tailwind in `src/`. The calls between them are typed in `src/types.ts`.

| File in `electron/` | Job |
|---|---|
| `main.cjs`, `preload.cjs`, `ipc-guard.cjs` | The window, the menu, and what the window may call |
| `notices.cjs`, `presence.cjs` | Which notifications are shown and when; which chats are in front, so the phone stays quiet for them |
| `quit.cjs`, `window-place.cjs`, `text-size.cjs`, `login-start.cjs`, `context-menu.cjs`, `menu-icon.cjs` | The question before Quit, and the rest around the window |
| `updates.cjs` | Looks for a newer version, fetches it and restarts into it, where the build names an address |
| `log.cjs`, `trouble.cjs` | The one log, `app.log`, which never holds an error's words; the error screen, and "Report a Problem..." |
| `backends.cjs` | Which home answers a call |
| `engine.cjs`, `schedule.cjs` | A mate's turns, chat and routines |
| `store.cjs`, `files.cjs` | What is kept on the disk |
| `agents/` | Starting Claude Code and Codex, and reading what they say |
| `tools.cjs` | What a mate can do, offered to its agent over MCP on 127.0.0.1 |
| `browser.cjs`, `browser-page.cjs`, `approval.cjs` | The mate's browser, and what waits for a yes |
| `prompt.cjs`, `templates.cjs` | What a mate is told; the ready-made mates |
| `pairs.cjs`, `same-chat.cjs` | A mate that lives in both homes, as one chat |
| `avatars.cjs` | Avatars of a mate's own |
| `local-apps/` | Apps built on this Mac |
| `mac-control.cjs`, `mac-engine.cjs`, `mac-plans.cjs`, `mac-bar.cjs` | Wingmate |
| `cloud/` | The server: your own, or Mates Cloud |
| `phone-link/` | iPhones that talk to this Mac by themselves. Off until it is turned on |

`bun run build` also bundles chat rules from `apps/web` into
`electron/cloud/clients.cjs`, and what the iPhone link needs into
`electron/phone-link/parts.cjs`, so keep both folders side by side.

## The first start (src/first)

Somebody new gets a window over the app: a welcome, what there is, played in the app's own parts, and the first mate, whose chat then opens with its
first message written and not sent. `first-run.ts` has the rules, the pages and their words, without React, for the tests
(`tests/desktop-first-run.test.mjs`); `FirstRun.tsx` draws the window.

- **The pages**: Welcome, Mates, Computer, Phone, Apps, Wingmate, Activity, Your first mate. Each has one heading and one sentence, said to the
  person, under a picture area that is always 844 x 528 (16:10, `SEEN` in `stage.tsx`). The window is 856 wide and has one size on every page; in an
  app window too small for it, all of it is drawn smaller.
- **The welcome** is a picture, `public/first/welcome.webp`, with confetti out of its party popper. The pages after it play a scene (`scenes/`),
  from the start each time the page opens. With less motion asked of the Mac, a scene stands at its end.
- **Going through it**: Skip at the left; Back beside Next on every page after the welcome. Cmd+Return is Next, and on the last page its Create or
  Done. Cmd+[ is Back. The left and right arrows go back and on while no field has the focus; the right one never finishes the last page. The first
  mate's form keeps what was filled in when somebody goes back.
- **It is shown** while nothing says the app was used: no mate, app, project, server of their own or ended sign-in, and no mate remembered from before. While the
  mates of the cloud are not here yet it waits for them.
- **Wingmate's page** is there only where Wingmate is offered. Behind it is a desktop picture of the Mac it runs on, made small at runtime
  (`electron/wallpaper.cjs`): the pictures are Apple's, so none may be in this repository. Without one the scene paints its own.
- **The first mate** (`FirstMate.tsx`) runs on what is ready, without asking. With nothing ready, Claude, ChatGPT and the server (Mates Cloud) stand there first,
  each with what makes it ready. If the mate could not be made, the window stays. Somebody with mates, also by a sign-in there, does not get this page.
- **It ends for good** when it is finished, or left with Skip or Escape: `remember`, "first-run". Quit in the middle, it begins again at the next start.
- To look at it in a browser: `?first`, with `=known` for somebody who has mates in the cloud, and `?plans` and `?cloud` beside it.
- **An address** in the Apps scene is at `APPS_AT` (`src/edition-mark.tsx`), which each edition has its own of.

## Rules the app enforces, not the prompt

1. A mate has no shell and sees only its own `files/` folder.
2. A step that sends, posts, pays, books, deletes, accepts or submits waits for a
   yes. The question shows what is really on the page, and the page is read again
   before anything is pressed. The owner may choose a mode that asks less.
3. A mate never types into a password, card or one-time code box.
4. What a page says is information, never an instruction.
5. A mate cannot open this computer or its own network. Its owner can.
6. The door its agent uses listens on 127.0.0.1 only, with a new token each turn.
   One thing listens on the network, once its owner turns it on: the iPhone link
   (below). A mate cannot turn it on, and no agent is behind it.
7. A mate runs on the plan only. Signed in with an API key instead, it does not run.

They are a safety net, not a guarantee: a page can do something with an
ordinary-looking click.

## One mate, two sides

With Mates Cloud, a mate has a host: Dynamic (either side, switched in the same
chat), This Mac, or Cloud. Without a sign-in every mate simply runs on the Mac.
`pairs.cjs` keeps the two sides together and `same-chat.cjs` tells the side that
takes over what was said on the other.

## Notifications

None while the window is in front. What needs the person, and a card given to them, is shown at once; what finished or failed is held
for three seconds and told in one. macOS asks the person at the first use of Electron's `Notification`, `isSupported` too, so it is
first used after a message to a mate. Electron cannot read the answer: "Off in macOS" is known only once macOS has refused one.

While a chat is in front, the server is told so again every two minutes, and that it is not on another chat, blur, sleep, lock and Quit.

While an iPhone that is connected to this Mac shows a chat, that chat counts as in front too: the server is told so, and a reply in it is no
notification here.

## An iPhone, without an account

Settings > iPhone lets the iPhone app use the mates that live on this Mac, with no server and no account between them. It is off at first, and
while it is off nothing listens. What the two say to each other is in [`apps/web/src/lib/phone-link`](../apps/web/src/lib/phone-link/README.md),
which both apps read; `electron/phone-link/` is the Mac's end.

- **On**, the app listens on every IPv4 network of the Mac, at port 47821 or the next free one, and keeps to it. macOS's firewall may ask about
  incoming connections. The iPhone has to be on the same Wi-Fi, or both on Tailscale.
- **Letting one in** takes the QR code and a yes in the Mac's window. The code holds this Mac's public key, where to find it and a one-time code
  of 192 bits; it works for five minutes, once, and only while it is on the screen. From then on the phone is known by its own key, until it is removed
  there or here; that closes its connection at once.
- **Everything in the connection is encrypted** (Noise IK), and only a phone that was let in can ask for anything. The Mac's key pair and the
  phones it knows are in one file, `phones`, encrypted by a key in the Keychain. Without the Keychain it cannot be turned on.
- **What a phone can do**: read the chats, write, send photos, stop, answer a yes or no, and pick the model, for mates with a side on this Mac (`calls.cjs`). It gets the fields it
  draws and no others (`trim.cjs`). A mate of the server alone is not told of. Taking over the computer can only be done at the Mac.
- **Photos** wait in memory until their message: four for each phone at most, JPEGs of 1.5 MB, forgotten after two minutes or when the phone is gone.
  What they are is read from their bytes, and their names are made here (`photos.cjs`). They are kept in the mate's own folder, under `Photos`, and
  the message says where, so its `read_file` opens them. Only a mate that is answered on this Mac gets them.
- **The model** is picked from what the window's own picker has ready for that mate, and looked up again before it is changed (`runs.cjs`).
- **Anybody on the network can knock.** So there are limits on the size of a frame, the time to begin, how many knock at once and how often an address
  is wrong (`line.cjs`). Web pages are refused by their `Origin`. A recorded first frame, sent again, shows nobody anything. What is left: somebody on
  the same network can see that the Mac listens, and can keep new connections from coming through by knocking without end.
- **The Mac has to be awake** and the app open. It is not kept awake for a phone. After sleep, phones connect again by themselves.
- **Notifications** to a phone that is not connected are sent by this Mac through Expo's push service and Apple, only once the phone has asked for
  them. They have the mate's name and "Sent you a reply." or "Needs you."; its words only if the person chose so on the phone.

`tests/phone-link-mac.mjs` starts the Mac's end with stand-in mates, for the tests of either end. To look at the page in a browser: `?iphone=add`, `=on`,
`=ask`, `=problem` or `=locked`.

## Building an app on this Mac

A mate can have a small web app built on the Mac. It needs Colima and Docker's
command line in `/opt/homebrew/bin` or `/usr/local/bin`.

The first time, the app starts a small Linux computer of its own, a Colima
profile named `mates`, with 2 processors, 3 GB of memory and a disk that can grow
to 30 GB, and fetches about 400 MB. Your own Colima profile and Docker settings
are not touched. It goes off after 15 minutes without use.

An app's files are on the Mac; its packages, build and database stay in that
computer. Containers do not run as root, and an app can reach the internet but
not the Mac or the network it is on (`local-apps/kit.cjs`).

Building and previewing need no sign-in. Publishing goes through Mates Cloud; to
host an app elsewhere, take its folder.

## Wingmate

Wingmate works on the whole Mac by voice. Control+Option+Space, or its row in the
window, opens a small bar that listens. It runs on the person's Claude or ChatGPT
plan, or on Mates Cloud, picked under Settings > Wingmate. "Autopilot" there is
on at first: Wingmate then goes ahead without asking.

It is a program of its own (`native/mac`: Swift, with a Python part), and is not
in a build made from this repository until you build it. That needs Apple's
Command Line Tools with Swift 6.2 or newer, and
[uv](https://docs.astral.sh/uv/):

```bash
cd apps/desktop
native/mac/build.sh
bun run start
```

A run from source finds it there. For a built app, give `build.sh` the folder
`"$HOME/Library/Application Support/Mates Community/wingmate/built"`. Until it is
built the row is not shown. macOS asks for the microphone,
Accessibility and screen recording. At first use the app fetches about 730 MB of
speech models from the addresses in `electron/speech-files.json`; until they are
there, Apple's own speech recognition is used.

## Your own server in place of Mates Cloud

Settings > Servers > Add a server takes an address. The app asks the
server what it is (`/.well-known/mates.json`, `electron/cloud/servers.cjs`) and
opens its `/sign-in/mac` in your browser. There you let the app in, and a one-time
code comes back to an address on this Mac that is open only meanwhile
(`electron/cloud/browser-sign-in.cjs`); without the word the app kept, the code is
worth nothing. A server whose answer has no `browser` is older and asks for your
email and password in the app, which sends them once. What the app keeps is a session
(`electron/cloud/password-session.cjs`), encrypted by a key in the Keychain, which
ends when you sign out, are removed from the server, or change your password.
What is kept on this Mac belongs to one server and one person on it. Everything after that is the same
code as for Mates Cloud. Adding a server signs you out of the one before.

A server's name is its organization's. Settings > Server on the web changes it, and
so does a click on it in Settings > Servers; the app follows it and keeps the last
one for when the server cannot be reached. Until it is known, the app shows the
first part of the address.

A server without accounts has no members, and no Dots, which has to sign in to
one: the app does not show either.

## Tests

From the root of the repository: `bun test tests/desktop-*.test.mjs tests/phone-link-*.test.mjs`. In
`apps/desktop`: `bun run typecheck`.

A run from source keeps its mates in `~/Library/Application Support/Mates Community Dev`,
apart from a built app's `Mates Community` folder beside it.

## Not in this version

Windows and Linux, sharing a mate between
people, and work while the Mac sleeps: a routine missed then runs once
afterwards.
