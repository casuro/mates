import { ConvexError, v } from "convex/values";
import { action, internalQuery } from "../_generated/server";
import type { ActionCtx } from "../_generated/server";
import type { Doc } from "../_generated/dataModel";
import { internal } from "../_generated/api";
import { requireAppManager } from "./access";
import { appFor } from "./forMates";
import { forOwner } from "./manage";
import { providersFromEnv } from "./providers";
import type { MachineLogLine } from "./providers/types";
import { decryptedSpace } from "./secrets";

// What a published app's server prints, for whoever manages the app: its
// page's builder (here or on their Mac) and their mates, so that an error
// only the live app has can be found rather than guessed at.
//
// The app's own code writes these lines, and could print a secret it was
// given: every value of the live space is taken out first. Nothing is kept.

/** As much as is handed over, the newest. */
export const MAX_LOG_CHARS = 16_000;
const MAX_LINES = 400;
/** A shorter value (a flag, a region) would blank out ordinary words. */
const SHORTEST_SECRET = 6;

/** The newest lines as text, without these values. */
export function logText(lines: MachineLogLine[], secrets: string[]): string {
  const hide = [...new Set(secrets)].filter((s) => s.length >= SHORTEST_SECRET).sort((a, b) => b.length - a.length);
  const text = lines
    .slice(-MAX_LINES)
    .map(({ at, level, text: said }) => {
      const clean = hide.reduce((all, secret) => all.replaceAll(secret, "[secret]"), said);
      return `${new Date(at).toISOString()} ${level}: ${clean}`;
    })
    .join("\n");
  if (text.length <= MAX_LOG_CHARS) return text;
  const cut = text.slice(-MAX_LOG_CHARS);
  return cut.slice(cut.indexOf("\n") + 1);
}

/** What a value may look like in a log: as it is, and the password inside an address. */
function shapes(value: string): string[] {
  try {
    const { password } = new URL(value);
    return password ? [value, password, decodeURIComponent(password)] : [value];
  } catch {
    return [value];
  }
}

/** The values of these that are public, such as its own address, stay readable. */
const OPEN = new Set(["CASURO_APP_ORIGIN", "CASURO_APP_ID", "CASURO_SPACE", "CASURO_PLATFORM_URL", "S3_ENDPOINT", "S3_REGION", "S3_PREFIX"]);

async function read(ctx: ActionCtx, app: Doc<"microApps">) {
  if (!app.liveReleaseId || !app.infra) throw new ConvexError("This app is not published yet, so there is no live log");
  const values = Object.entries(await decryptedSpace(ctx, app, "live", { includeDeployOnly: true })).filter(([name]) => !OPEN.has(name));
  let lines: MachineLogLine[];
  try {
    lines = await providersFromEnv().machines.logs({ appName: app.infra.machine.appName });
  } catch (error) {
    // eslint-disable-next-line no-console -- the deployment's log is where an operator finds this failure
    console.error(`[apps] the live log of ${app._id} could not be read: ${error instanceof Error ? error.message : String(error)}`);
    throw new ConvexError("The live log could not be read. Try again in a moment");
  }
  return { log: logText(lines, values.flatMap(([, value]) => shapes(value))) };
}

export const managed = internalQuery({
  args: { appId: v.id("microApps") },
  handler: async (ctx, { appId }) => (await requireAppManager(ctx, appId)).app,
});
export const built = internalQuery({
  args: { secret: v.string(), sessionId: v.id("microAppSessions") },
  handler: async (ctx, { secret, sessionId }) => (await forOwner(ctx, secret, sessionId)).app,
});
export const mates = internalQuery({
  args: { secret: v.string(), mateId: v.id("mates"), app: v.string() },
  handler: async (ctx, { secret, mateId, app }) => (await appFor(ctx, secret, mateId, app)).app,
});

/** For the signed-in person who manages it: the Mac app, for the builder and the mates there. */
export const forManager = action({
  args: { appId: v.id("microApps") },
  handler: async (ctx, args): Promise<{ log: string }> => await read(ctx, await ctx.runQuery(internal.microApps.liveLogs.managed, args)),
});
/** For the app's builder, for the person its conversation belongs to. */
export const forBuilder = action({
  args: { secret: v.string(), sessionId: v.id("microAppSessions") },
  handler: async (ctx, args): Promise<{ log: string }> => await read(ctx, await ctx.runQuery(internal.microApps.liveLogs.built, args)),
});
/** For a mate, for its owner. `app`: a name, an address or an id. */
export const forMate = action({
  args: { secret: v.string(), mateId: v.id("mates"), app: v.string() },
  handler: async (ctx, args): Promise<{ log: string }> => await read(ctx, await ctx.runQuery(internal.microApps.liveLogs.mates, args)),
});
