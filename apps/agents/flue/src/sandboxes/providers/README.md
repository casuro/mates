# Providers of cloud machines

Mates' computers and apps run on machines of one of the providers in
`index.ts`. The first one whose key is set is used; `SANDBOX_PROVIDER=<id>`
picks one when several are.

To add one:

1. Write `<id>.ts` here, exporting an object that fulfils `Provider` in
   `types.ts`. Everything particular to the provider stays in that file: its
   SDK, its variables, its images, what it cannot do.
2. Write `<id>-images.ts`, exporting `makeImage`: it takes a recipe
   (`../images/recipe.ts`, what to install) and saves a machine with those
   steps run on it, the way this provider saves one. `scripts/build-images.ts`
   calls it; neither it nor the recipe changes for a new provider.
   Does the provider delete a paused machine after some days? Then give the
   object in `<id>.ts` a `renew()` too, which is called once a day.
3. Add it to the list in `index.ts`: id, name, the variable of its key, and
   how to load the two files. The id is kept with every machine, so it never
   changes.
4. Install its SDK here with `bun add`. It is loaded only when it is used.
5. Add a fake of its API to `tests/sandbox-providers.test.mjs`. The tests
   there run against every provider in the list.

Nothing outside this folder needs to know. If you find yourself writing
`if (provider === ...)` somewhere else, the interface is missing something.
