# Contributing

Thank you for helping. For anything larger than a small fix, open an issue
first, so nobody does work that cannot be taken.

What you send in comes in under the [Apache License 2.0](LICENSE), like the
rest. Send only what you wrote yourself or may pass on, and say where copied
code comes from and under which licence.

## Set up

You need [Bun](https://bun.sh) 1.5 or newer and Node 22 or newer. Each app stands alone, so
install in each one:

```bash
for app in apps/web apps/desktop apps/agents/flue apps/agents/flue/template-app apps/agents/phone apps/web/micro-apps/gateway apps/mobile apps/www; do (cd "$app" && bun install --frozen-lockfile); done
```

## Before you open a pull request

- Run the tests from the root: `bun test --parallel=3 tests`. Add one for what you change.
- Check the types in each app you changed: `bunx tsc --noEmit`.
- Lint, in the apps that have it: `bun run lint`.
- To build the web app without a server: `NEXT_PUBLIC_CONVEX_URL=http://127.0.0.1:3210 bun run build` in `apps/web`.
- For anything people see, add a picture, light and dark.

Some files have a second version in the hosted service: if you change one that
[EDITIONS.md](EDITIONS.md) lists, keep the names it exports.

GitHub runs the same checks on every pull request. They use no secrets, so they work in a fork too.

Found a security problem? Do not open an issue: see [SECURITY.md](SECURITY.md).
