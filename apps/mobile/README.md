# Mates on the iPhone

The iPhone app, made with [Expo](https://docs.expo.dev). It shows the same mates and chats as
[the web app](../web/README.md) and shares its chat code (`apps/web/src/lib/mate-chat`).

It works with Mates Cloud only for now, not with [your own server](../../SELF_HOSTING.md).

## Run it

You need [Bun](https://bun.sh), Xcode and an iPhone simulator.

```bash
bun install --frozen-lockfile
cp .env.example .env.local     # and fill it in
bunx expo run:ios
```

Before you put it on a phone or in a store, set your own `ios.bundleIdentifier` in `app.json`.

## Check it

```bash
bunx tsc --noEmit
bun run lint
bunx expo export --platform ios    # bundles the app into dist/
```

## Licence

The code is under the repository's Apache 2.0 licence. The Mates name, icons and characters
(`assets/brand`, `assets/characters`, `assets/images`) and the marks of other companies
(`assets/agents`, `assets/plugins`, `assets/providers`) are not: see [NOTICE](../../NOTICE).
