import type { MutationCtx, QueryCtx } from "../../_generated/server";
import type { Doc, Id } from "../../_generated/dataModel";

// The models a mate's generate_image makes pictures with
// (apps/agents/flue src/image-tools.ts). There is no
// setting of their own: they are the models turned on under Settings >
// Models, "Allowed models", that the registry lists as putting out
// images. One is on from the start (DEFAULT_IMAGE_MODEL), and the last one
// cannot be turned off (ai/models.ts setEnabled), so a mate can always
// make a picture. A mate uses the first unless its owner asks for another
// by name.

/** The picture model every account starts with on. */
export const DEFAULT_IMAGE_MODEL = "google/gemini-3.1-flash-image";

/** A registry model that can be asked for a picture. OpenRouter's own routers list image output too, and are not models. */
export function makesImages(row: Pick<Doc<"aiModels">, "modelId" | "outputModalities">): boolean {
  // A row from before the registry recorded what a model puts out makes no pictures.
  return (row.outputModalities ?? []).includes("image") && !row.modelId.startsWith("openrouter/");
}

/** What a model is called: the registry's name without its house ("Google: Nano Banana 2"), else the id's last part. */
export const pictureModelLabel = (id: string, name: string | undefined) =>
  name ? (name.includes(":") ? name.slice(name.indexOf(":") + 1).trim() : name) : (id.split("/").pop() ?? id);

export interface PictureModel {
  id: string;
  label: string;
}

/**
 * The picture models an account has on: the default unless it was turned
 * off, and every other one a switch turned on. The default first, the rest
 * by name. `without` leaves one out, to ask what turning it off would leave.
 */
export async function enabledImageModels(
  ctx: QueryCtx | MutationCtx,
  organizationId: Id<"organizations">,
  without?: string,
): Promise<PictureModel[]> {
  const access = await ctx.db
    .query("orgModelAccess")
    .withIndex("by_org", (q) => q.eq("organizationId", organizationId))
    .collect();
  const on = new Set(access.filter((row) => row.enabled).map((row) => row.modelId));
  const off = new Set(access.filter((row) => !row.enabled).map((row) => row.modelId));
  if (!off.has(DEFAULT_IMAGE_MODEL)) on.add(DEFAULT_IMAGE_MODEL);
  if (without) on.delete(without);
  const models: PictureModel[] = [];
  for (const id of on) {
    const row = await ctx.db
      .query("aiModels")
      .withIndex("by_model", (q) => q.eq("modelId", id))
      .first();
    // The default is a picture model whether or not the registry has synced it yet.
    if (row ? makesImages(row) : id === DEFAULT_IMAGE_MODEL) models.push({ id, label: pictureModelLabel(id, row?.name) });
  }
  return models.sort((a, b) => Number(b.id === DEFAULT_IMAGE_MODEL) - Number(a.id === DEFAULT_IMAGE_MODEL) || a.label.localeCompare(b.label));
}

/**
 * The picture models a mate of this account may use, the usual one first.
 * Never empty: the switch refuses to turn the last one off, and an account
 * that somehow has none still gets the default.
 */
export async function imageModelsFor(ctx: QueryCtx | MutationCtx, organizationId: Id<"organizations">): Promise<PictureModel[]> {
  const models = await enabledImageModels(ctx, organizationId);
  if (models.length > 0) return models;
  const row = await ctx.db
    .query("aiModels")
    .withIndex("by_model", (q) => q.eq("modelId", DEFAULT_IMAGE_MODEL))
    .first();
  return [{ id: DEFAULT_IMAGE_MODEL, label: pictureModelLabel(DEFAULT_IMAGE_MODEL, row?.name) }];
}
