# Mates website

The one-page site at https://getmates.co, made with [Astro](https://astro.build).
It is plain HTML and pictures: no server, no accounts and no environment
variables. The Mates app itself is in [`apps/web`](../web/README.md) and runs at
https://app.getmates.co.

## Run it

You need [Bun](https://bun.sh) and Node.js 22.12 or newer. From this folder:

```bash
bun install --frozen-lockfile
bun dev           # http://localhost:4600
```

## Build it

```bash
bun run check     # checks the types
bun run build     # writes the site to dist/
bun run preview   # shows dist/ at http://127.0.0.1:4600
```

Any host for static files can serve `dist/`. getmates.co is on Cloudflare; after a
build, `bunx wrangler deploy` puts `dist/` there (`wrangler.jsonc`).

`package.json` holds `@astrojs/language-server` at 2.16.6: installed beside
`sharp`, 2.17.5 fails to start, and with it `bun run check`.

## Where things are

| Path | What it is |
|---|---|
| `src/pages/index.astro` | The page and all its text |
| `src/about.ts` | What search engines and AI assistants are told: title, description, questions, search data and `llms.txt` |
| `src/links.ts` | The addresses of the app, the download and the other links |
| `src/styles/page.css` | The styles |
| `public/img` | Pictures of the app. The people, businesses and messages in them are made up |
| `public/panels` | The painted backgrounds. `bun run panels` makes them again from `scripts/panels.mjs` |
| `public/film` | The film at the top of the page: the Mates app itself with made-up data, played by a clock. Its typefaces are copied there from npm by `scripts/film-fonts.mjs` |

## Licence

The code is under the repository's Apache 2.0 licence. That licence does not
cover the Mates and Casuro names, logos and characters (`public/faces`, the
icons in `public` and where they appear in pictures), nor the marks of other
companies (`public/ai` and in pictures), which belong to their owners.
The typefaces, Funnel Sans and Figtree, come from npm under the SIL Open Font License 1.1.
