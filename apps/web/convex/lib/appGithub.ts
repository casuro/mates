import { v } from "convex/values";

// Where an app's code is on its owner's GitHub (microApps.github), in one place for the schema and the functions
// in microApps/github.ts that write it.
export const appGithubRecord = v.object({
  installationId: v.number(),
  accountLogin: v.string(),
  accountType: v.union(v.literal("User"), v.literal("Organization")),
  // The mirror follows the repository's id; its name is as of the last push.
  repoId: v.number(),
  fullName: v.string(),
  htmlUrl: v.string(),
  defaultBranch: v.string(),
  connectedBy: v.id("users"),
  connectedAt: v.number(),
  state: v.union(v.literal("queued"), v.literal("pushing"), v.literal("pushed"), v.literal("failed"), v.literal("stopped")),
  lastPushedCommit: v.optional(v.string()),
  lastPushedAt: v.optional(v.number()),
  lastError: v.optional(v.string()),
  stoppedReason: v.optional(v.literal("diverged")),
});
