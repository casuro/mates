# Mates for desktop

Mates are AI assistants you give a name, a job and routines. This is the Mac app. It runs them on your
own computer, on the Claude or ChatGPT plan you already pay for: there is no account to make and no key
to paste.

A mate can search and read the web, use a browser of its own, keep notes and files, and work on a
schedule. When a step would act on the world, such as sending or paying, it stops and asks you.

This is an early version, for the Mac only. A build of this repository is called Mates Community, so it can stand beside the
hosted service's own app and never opens its data.

## Where a mate can live

| Place | What it is | What you pay |
|---|---|---|
| This Mac | Mates kept and run by this app | Your own Claude or ChatGPT plan |
| Your own server | A Mates server you host, in place of Mates Cloud | Whatever that server costs you |
| Mates Cloud | The hosted service at [app.getmates.co](https://app.getmates.co) | An account there, and credits |

Neither server is needed. Signed in to one, its mates are in the same list as the ones on your Mac, and a mate can have
either as its host: Dynamic, This Mac or Cloud, switched in the same chat. Talking to a mate, its phone number and publishing an
app you built also go through it.

Your own server is added in Settings > Servers by its address; you sign in to it in your browser, or with your email and password if it is an older one. Adding one signs you out of Mates Cloud.

## On your iPhone

Settings > iPhone shows a code to scan with the Mates app on your iPhone. It then uses the mates on this Mac, with no account and no server.
Both have to be on the same Wi-Fi, or on Tailscale, and the Mac awake with Mates open. macOS may ask whether Mates may accept incoming
connections. It is off until you turn it on, each iPhone waits for your yes, and what the two say to each other is encrypted.

## What you need

- A Mac with Apple silicon.
- [Claude Code](https://claude.com/claude-code) or [Codex](https://developers.openai.com/codex), installed
  and signed in with your Claude or ChatGPT plan. Either is enough, and each mate can use a different one.
  The app starts the copy on your computer and never sees your login. If it is signed in with an API key
  instead of a plan, the app says so and does not run.
- To have a mate build you an app on this Mac: Colima and Docker's command line, `brew install colima docker`. The app starts a
  small Linux computer of its own with them the first time. Everything else works without.
- To run from source: [Bun](https://bun.sh) and Node 22 or newer.

Everything your mates do counts towards the limits of your plan.

## Run it from source

```bash
cd apps/web && bun install
cd ../desktop && bun install
bun run start
```

`apps/web` is needed because the build takes the chat's rules (`scripts/cloud-clients.mjs`) and what the iPhone and the Mac say to each other (`scripts/phone-link-parts.mjs`) from it.

The tests are at the root of the repository: `bun test tests/desktop-*.test.mjs tests/phone-link-*.test.mjs`. Check types with
`bun run typecheck`.

## Build the app

```bash
bun run dist:unsigned
```

This makes `release/Mates-Community-arm64.dmg` and `release/mac-arm64/Mates Community.app`, then checks what is
inside. The build is not signed by a developer Apple knows, so use it on the Mac that made it: another
Mac will refuse to open a copy that was downloaded.

To give it to others, sign it as yourself. Put your own name and id into `productName` and `build.appId` in `package.json`, and
the id into `native/mac/Info.plist`. Then, with your Developer ID certificate in the keychain and a
notarytool profile:

```bash
APPLE_KEYCHAIN_PROFILE=<your profile> bun run dist
```

electron-builder picks your certificate; `CSC_NAME` names one when you have several. Nothing here publishes a build.

To change the icon: `bunx electron scripts/dist-icon.cjs <square picture.png>`. The menu bar's is drawn from
`assets/menu-icon.svg`: `bunx electron scripts/menu-icon.cjs`.

### Updates and reports

Three addresses in `package.json` are off here, for whoever gives builds to others:

| Field | What it turns on |
|---|---|
| `downloads` | Updates. The app reads `<downloads>/feed.json` at its start, after sleep and every four hours, and takes a newer version only if it is signed with the same certificate. The file is what Electron's `autoUpdater` reads as `serverType: "json"`, with the version's own entry of the news list as `notes` |
| `news` | "What's New" in the Help menu, and the link and picture of the card after an update. The card's words are in `apps/web/src/lib/mac-release-notes.json` |
| `source` | "Open issue" in Help > Report a Problem, as `https://github.com/<you>/<repository>`. Without it a report is only saved as a file |

## Build Wingmate

Wingmate works on the whole Mac by voice. It is a program of its own, in `native/mac`: Swift, with a Python part. It is not in the
app, and its row is not shown until you have built it. It needs Apple's Command Line Tools with Swift 6.2 or newer, and
[uv](https://docs.astral.sh/uv/).

For a run from source, build it where the app looks:

```bash
native/mac/build.sh
```

For a built app, put it into that app's folder:

```bash
native/mac/build.sh "$HOME/Library/Application Support/Mates Community/wingmate/built"
```

It is signed with your Developer ID if you have one, and otherwise for this Mac only: then macOS may ask for its permissions
again after each build. `TIMESTAMP=1` makes one to give to others: it then obeys only the app named in `package.json` (`build.appId`), signed
by the same Apple team. For a run from source, `MATES_MAC_HELPER` names another program to use, by the path of
`MatesMac.app/Contents/MacOS/MatesMac`. macOS asks for the microphone, Accessibility and screen recording. On first use
the app fetches about 730 MB of speech models from the addresses in `electron/speech-files.json`; until they are here, Apple's own
speech recognition is used.

"Autopilot" under Settings > Wingmate is on at first: Wingmate then goes ahead without asking.

## Where your data is

In `~/Library/Application Support/Mates Community`, as plain files you can open:

```
mates/<id>/mate.json       its name, job and face
mates/<id>/notes.md        what it remembers; you can edit it
mates/<id>/chat.json       your conversation
mates/<id>/routines.json   what it does on a schedule
mates/<id>/files/          the only folder its file tools can reach
removed/                   mates you removed, kept until you delete them
settings.json              your servers and choices
phones                     the iPhones you allowed, encrypted
```

Run from source, the app uses `Mates Community Dev` beside it, so it never touches the built app's mates.

The same folder holds each mate's browser data, which includes the sites you signed in to for it. These
files are not encrypted by the app where nothing else is said, so anyone who can use your Mac account can read them.

The app does not send this to Casuro, unless you sign in to Mates Cloud and use it. To do its work, a mate sends what it needs, such as your messages,
its notes and the pages it reads, to the maker of the model it runs on (Anthropic or OpenAI), under the
terms of your plan. Claude Code and Codex may also keep a record of conversations in their own folders.

## What the approval check does, and does not

The app checks a mate's steps itself. It does not rely on the mate to follow a rule.

What it does:

- Before a mate presses something that sends, posts, pays, books, deletes, accepts or submits, a button
  with no name, or a form that is not a search, you are shown the site, the button and the text that is
  really in the form. Nothing is pressed until you say yes.
- After your yes, the page is read again. If the button or the text has changed, nothing is pressed.
- A yes counts once. Stopping the mate or closing the app counts as no.
- A mate never types into a password, card or one-time code box. It asks you to take over.
- A mate has no command line, and its file tools reach only its own `files/` folder.

What it does not do:

- It is a safety net, not a guarantee. It judges a button by what the page says about it, and a page can
  do something with an ordinary-looking click that nobody can foresee.
- It cannot tell whether what a mate wrote is right. Read it before you say yes.
- It does not stop a web page from trying to mislead a mate. Mates are told that what a page says is
  information and not an instruction, but a model can still be fooled.
- It covers mates on this Mac. On a server or in Mates Cloud, that server's own rules apply.

Give a mate only the accounts it needs, and take care with ones that hold money.

## Good to know

- Mates work while the app is open and the Mac is awake. A routine missed meanwhile runs once when you
  are back.
- The files another edition replaces: [EDITIONS.md](../../EDITIONS.md).
- The licences of what is in it: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
- How it is built: [docs/mates-desktop.md](../../docs/mates-desktop.md).
