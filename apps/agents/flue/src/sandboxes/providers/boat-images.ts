import { BoatApi, Configuration, ResponseError, followCommand, type Sandbox } from "@boatdev/sdk";
import type { ImageRecipe, RecipeStep } from "../images/recipe";
import type { MakeImage } from "./types";

// An image on Boat is a stopped machine with the label IMAGE_LABEL, and a
// new machine is a fork of it. Boat's named snapshots would do the same,
// but only from its $100 plan on; a fork works on every plan.
//
// The server keeps its images past the 14 days Boat promises, like every
// other stopped machine (boat.ts, "the 14 days"); one that is gone is built
// again.

/** On a finished image: its name (ImageRecipe.name). */
export const IMAGE_LABEL = "casuro-image";
/** On one being built, or left behind by a build that broke off. */
const BUILDING_LABEL = "casuro-image-building";

/** Longer than a build takes; a machine left behind stops itself after it. */
const BUILD_S = 60 * 60;
const POLL_MS = 2_000;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function api(): BoatApi {
  const key = process.env.BOAT_API_KEY?.trim();
  if (!key) throw new Error("BOAT_API_KEY is not set");
  return new BoatApi(new Configuration({ basePath: process.env.BOAT_BASE_URL?.trim() || "https://boat.dev/api/v1", accessToken: key }));
}

/** Boat's own words for what went wrong, which the SDK leaves in the response. */
async function told<T>(doing: string, call: Promise<T>): Promise<T> {
  try {
    return await call;
  } catch (error) {
    if (!(error instanceof ResponseError)) throw error;
    const said = (await error.response.json().catch(() => null)) as { code?: string; message?: string } | null;
    throw new Error(`Boat could not ${doing} (${error.response.status}${said?.code ? ` ${said.code}` : ""}): ${said?.message ?? "no reason given"}`, { cause: error });
  }
}

const UP = ["ready", "idle", "running"];

async function until(boat: BoatApi, id: string, states: string[], ms: number): Promise<void> {
  const deadline = Date.now() + ms;
  for (;;) {
    const { sandbox } = await told("look at the machine", boat.get({ sandboxId: id }));
    if (states.includes(sandbox.state)) return;
    if (sandbox.state === "error" || sandbox.state === "cancelled") throw new Error(`The Boat machine ${id} failed: ${sandbox.error ?? sandbox.state}`);
    if (Date.now() > deadline) throw new Error(`The Boat machine ${id} is still ${sandbox.state} after ${Math.round(ms / 1000)} seconds`);
    await wait(POLL_MS);
  }
}

async function labelled(boat: BoatApi, label: string, name: string): Promise<Sandbox[]> {
  const { sandboxes } = await told("list the machines", boat.sandboxes({ label: [`${label}=${name}`] }));
  return sandboxes.filter((one) => one.labels?.[label] === name);
}

const usable = (one: Sandbox) => !one.dataExpiredAt && one.snapshotAvailable && one.state !== "error" && one.state !== "cancelled";

/** The newest finished image of this name, or null when it has to be built. */
export async function findBoatImage(name: string): Promise<Sandbox | null> {
  const found = (await labelled(api(), IMAGE_LABEL, name)).filter(usable);
  return found.sort((a, b) => Number(b.createdAt ?? 0) - Number(a.createdAt ?? 0))[0] ?? null;
}

/** The smallest size with at least this much. */
export function boatSize(cpus: number, memoryMb: number): "small" | "default" | "large" | "xlarge" {
  const sizes = [
    { type: "small", cpus: 2, memoryMb: 4096 },
    { type: "default", cpus: 4, memoryMb: 8192 },
    { type: "large", cpus: 8, memoryMb: 16384 },
  ] as const;
  return sizes.find((size) => size.cpus >= cpus && size.memoryMb >= memoryMb)?.type ?? "xlarge";
}

async function run(boat: BoatApi, id: string, step: Pick<RecipeStep, "name" | "user" | "run">): Promise<void> {
  console.log(`--- ${step.name}`);
  // In the background, which has no limit on how long it takes.
  const commandRequest = { command: step.run, detached: true, ...(step.user === "root" ? { user: "root" } : {}) };
  const started = await told(`start "${step.name}"`, boat.command({ sandboxId: id, commandRequest }));
  if (!("processId" in started)) throw new Error(`Boat did not start "${step.name}" in the background`);
  for await (const frame of followCommand(boat, id, started.processId)) {
    if (frame.type === "stdout" || frame.type === "stderr") process.stdout.write(frame.data ?? "");
    else if (frame.type === "exit" && frame.exitCode === 0) return;
    else throw new Error(`"${step.name}" failed: ${frame.type === "exit" ? `exit status ${frame.exitCode}` : (frame.message ?? frame.error ?? "Boat lost it")}`);
  }
  throw new Error(`Boat stopped following "${step.name}" before its end`);
}

async function build(boat: BoatApi, id: string, recipe: ImageRecipe): Promise<void> {
  await until(boat, id, UP, 5 * 60_000);
  for (const step of recipe.steps) {
    for (const file of step.files ?? []) {
      await told(`write ${file.path}`, boat.writeFile({ sandboxId: id, fileWriteRequest: file }));
    }
    await run(boat, id, step);
  }
  await run(boat, id, { name: "check", user: "user", run: recipe.check });
  await told("stop the machine", boat.stop({ sandboxId: id }));
  await until(boat, id, ["archived"], 15 * 60_000);
  // Only now can it be found, and forked.
  await told("label the image", boat.update({ sandboxId: id, updateSandboxRequest: { labels: { [IMAGE_LABEL]: recipe.name } } }));
}

const remove = (boat: BoatApi, id: string) =>
  told("delete a machine", boat.deleteSandbox({ sandboxId: id, xAsciiConfirmDelete: id })).then(
    () => undefined,
    // A key may delete only what it made itself.
    (error: Error) => console.warn(`The Boat machine ${id} is not needed any more; delete it yourself. ${error.message}`),
  );

export const makeImage: MakeImage = async (recipe) => {
  const boat = api();
  const before = await labelled(boat, IMAGE_LABEL, recipe.name);
  const { sandbox } = await told(
    "make a machine",
    boat.create({
      createSandboxRequest: {
        name: `Image ${recipe.name}`,
        type: boatSize(recipe.cpus, recipe.memoryMb),
        ttlSeconds: BUILD_S,
        labels: { [BUILDING_LABEL]: recipe.name },
        // Nothing of the account's on it: no variables, files or logins.
        noEnv: true,
      },
    }),
  );
  console.log(`Building ${recipe.name} on the Boat machine ${sandbox.id}`);
  try {
    await build(boat, sandbox.id, recipe);
  } catch (error) {
    await remove(boat, sandbox.id);
    throw error;
  }
  // The images this one replaces, and what builds that broke off left.
  const stale = (await labelled(boat, BUILDING_LABEL, recipe.name)).filter((one) => one.state === "archived");
  for (const old of [...before, ...stale]) await remove(boat, old.id);
  return { image: recipe.name, build: sandbox.id };
};
