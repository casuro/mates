import type { DefaultFunctionArgs, RegisteredMutation, RegisteredQuery } from "convex/server";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import type { Doc } from "../_generated/dataModel";

// Running one of the app pages' own functions for a person, from a server
// call that has already proved who that is (forMates.ts: the server secret
// and a mate, whose owner it is). The function runs with its own checks,
// as that person, so a mate can do exactly what its owner can do on the
// pages and the two can never drift apart.
//
// Only for functions that read and write through `ctx.db`: one that calls
// another function (ctx.runQuery) would lose the person on the way.

/** The same context, with this person signed in. */
export function signedInAs<Ctx extends QueryCtx | MutationCtx>(ctx: Ctx, user: Doc<"users">): Ctx {
  const identity = { subject: user.clerkId, issuer: "casuro:server", tokenIdentifier: `casuro:server|${user.clerkId}` };
  return { ...ctx, auth: { ...ctx.auth, getUserIdentity: async () => identity } };
}

type Handler<Ctx, Args, Returns> = { _handler: (ctx: Ctx, args: Args) => Returns };

export async function queryAs<Args extends DefaultFunctionArgs, Returns>(
  ctx: QueryCtx | MutationCtx,
  user: Doc<"users">,
  fn: RegisteredQuery<"public", Args, Returns>,
  args: Args,
): Promise<Awaited<Returns>> {
  return await (fn as unknown as Handler<QueryCtx, Args, Returns>)._handler(signedInAs(ctx, user), args);
}

export async function mutateAs<Args extends DefaultFunctionArgs, Returns>(
  ctx: MutationCtx,
  user: Doc<"users">,
  fn: RegisteredMutation<"public", Args, Returns>,
  args: Args,
): Promise<Awaited<Returns>> {
  return await (fn as unknown as Handler<MutationCtx, Args, Returns>)._handler(signedInAs(ctx, user), args);
}
