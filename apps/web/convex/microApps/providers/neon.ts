// Databases on Neon, over the Neon API v2
// (https://api-docs.neon.tech/reference/getting-started-with-neon-api, spec at
// https://neon.com/api_spec/release/v2.json). One Neon project per app,
// with a `live` default branch and a `preview` branch made from it; each
// branch has its own read-write compute, so each space has its own
// connection string.

import { httpRequest, providerError, type HttpOptions } from "./http";
import type { DatabasesProvider } from "./types";

export const NEON_API_BASE = "https://console.neon.tech/api/v2";

// Every project is created with this database and role, so a connection
// URI can be asked for on any branch without looking them up.
export const DATABASE_NAME = "app";
export const ROLE_NAME = "app";
export const LIVE_BRANCH = "live";
export const PREVIEW_BRANCH = "preview";

export type NeonConfig = { apiKey: string; orgId?: string; region?: string };
export type NeonOptions = HttpOptions & { pollIntervalMs?: number; maxPolls?: number };

type NeonBranch = { id: string; name: string; default?: boolean; primary?: boolean };
type NeonOperation = { id: string; status: string };

const DONE = new Set(["finished", "skipped", "cancelled"]);
const FAILED = new Set(["failed", "error"]);

export class NeonDatabases implements DatabasesProvider {
  constructor(
    private readonly config: NeonConfig,
    private readonly options: NeonOptions = {},
  ) {}

  private call(operation: string, method: "GET" | "POST" | "DELETE", path: string, body?: unknown, allow?: number[]) {
    return httpRequest(
      {
        provider: "neon",
        operation,
        method,
        url: `${NEON_API_BASE}${path}`,
        headers: { Authorization: `Bearer ${this.config.apiKey}`, Accept: "application/json" },
        body,
        allow,
        secrets: [this.config.apiKey],
      },
      this.options,
    );
  }

  // Neon answers a create at once and finishes the work in operations; the
  // next change to the same project is refused (423) until they are done,
  // so every change waits for its own operations.
  private async settle(op: string, projectId: string, json: unknown) {
    const ops = ((json as { operations?: NeonOperation[] } | null)?.operations ?? []).filter((o) => o && o.id);
    const interval = this.options.pollIntervalMs ?? 1_000;
    const maxPolls = this.options.maxPolls ?? 60;
    for (const o of ops) {
      let status = o.status;
      for (let i = 0; !DONE.has(status); i++) {
        if (FAILED.has(status)) throw providerError("neon", op, `operation ${o.id} ${status}`);
        if (i >= maxPolls) throw providerError("neon", op, `operation ${o.id} still ${status}`);
        if (interval > 0) await new Promise((r) => setTimeout(r, interval));
        const res = await this.call(op, "GET", `/projects/${enc(projectId)}/operations/${enc(o.id)}`);
        status = (res.json as { operation?: NeonOperation } | null)?.operation?.status ?? "failed";
      }
    }
  }

  private async connectionUri(op: string, projectId: string, branchId: string): Promise<string> {
    const query = new URLSearchParams({
      branch_id: branchId,
      database_name: DATABASE_NAME,
      role_name: ROLE_NAME,
      pooled: "true",
    });
    const res = await this.call(op, "GET", `/projects/${enc(projectId)}/connection_uri?${query}`);
    const uri = (res.json as { uri?: string } | null)?.uri;
    if (!uri) throw providerError("neon", op, "no connection URI in the response", res.status);
    // Contract: pooled, sslmode=require. Neon's URIs already carry it; this
    // only makes sure.
    const url = new URL(uri);
    if (url.searchParams.get("sslmode") !== "require") url.searchParams.set("sslmode", "require");
    return url.toString();
  }

  private async branches(op: string, projectId: string): Promise<NeonBranch[]> {
    const res = await this.call(op, "GET", `/projects/${enc(projectId)}/branches`);
    return (res.json as { branches?: NeonBranch[] } | null)?.branches ?? [];
  }

  // A branch with its own read-write compute, made from `parentId`;
  // returns the one of that name if it is already there.
  private async ensureBranch(op: string, projectId: string, parentId: string, name: string): Promise<string> {
    const existing = (await this.branches(op, projectId)).find((b) => b.name === name);
    if (existing) return existing.id;
    const res = await this.call(op, "POST", `/projects/${enc(projectId)}/branches`, {
      branch: { name, parent_id: parentId },
      endpoints: [{ type: "read_write" }],
    });
    const id = (res.json as { branch?: { id?: string } } | null)?.branch?.id;
    if (!id) throw providerError("neon", op, "no branch id in the response", res.status);
    await this.settle(op, projectId, res.json);
    return id;
  }

  async createProject({ name }: { name: string }) {
    const op = "createProject";
    let projectId: string | null = (await this.projectsNamed(op, name))[0] ?? null;
    if (!projectId) {
      const res = await this.call(op, "POST", "/projects", {
        project: {
          name,
          ...(this.config.region ? { region_id: this.config.region } : {}),
          ...(this.config.orgId ? { org_id: this.config.orgId } : {}),
          branch: { name: LIVE_BRANCH, database_name: DATABASE_NAME, role_name: ROLE_NAME },
        },
      });
      projectId = (res.json as { project?: { id?: string } } | null)?.project?.id ?? null;
      if (!projectId) throw providerError("neon", op, "no project id in the response", res.status);
      await this.settle(op, projectId, res.json);
    }

    const branches = await this.branches(op, projectId);
    const live = branches.find((b) => b.name === LIVE_BRANCH) ?? branches.find((b) => b.default || b.primary);
    if (!live) throw providerError("neon", op, `project ${projectId} has no live branch`);
    const previewId = await this.ensureBranch(op, projectId, live.id, PREVIEW_BRANCH);

    return {
      projectId,
      live: { branchId: live.id, connectionUri: await this.connectionUri(op, projectId, live.id) },
      preview: { branchId: previewId, connectionUri: await this.connectionUri(op, projectId, previewId) },
    };
  }

  private async projectsNamed(op: string, name: string): Promise<string[]> {
    const query = new URLSearchParams({ search: name, limit: "400" });
    if (this.config.orgId) query.set("org_id", this.config.orgId);
    const res = await this.call(op, "GET", `/projects?${query}`);
    const projects = (res.json as { projects?: Array<{ id: string; name: string }> } | null)?.projects ?? [];
    // `search` matches parts of names; only the exact one is ours.
    return projects.filter((p) => p.name === name).map((p) => p.id);
  }

  async findProjects({ name }: { name: string }) {
    return await this.projectsNamed("findProjects", name);
  }

  async createBranch(input: { projectId: string; parentBranchId: string; name: string }) {
    const op = "createBranch";
    const branchId = await this.ensureBranch(op, input.projectId, input.parentBranchId, input.name);
    return { branchId, connectionUri: await this.connectionUri(op, input.projectId, branchId) };
  }

  // Restores the branch in place to how it was at `toTimestamp`, keeping its
  // id and compute, so the app's connection string does not change. Neon
  // requires the state being replaced to be kept as another branch when a
  // branch restores from its own history; it is named after the moment.
  async resetBranch(input: { projectId: string; branchId: string; toTimestamp: number }) {
    const op = "resetBranch";
    if (!Number.isFinite(input.toTimestamp)) throw providerError("neon", op, "invalid timestamp");
    const got = await this.call(op, "GET", `/projects/${enc(input.projectId)}/branches/${enc(input.branchId)}`);
    const branchName = (got.json as { branch?: { name?: string } } | null)?.branch?.name ?? input.branchId;
    const res = await this.call(op, "POST", `/projects/${enc(input.projectId)}/branches/${enc(input.branchId)}/restore`, {
      source_branch_id: input.branchId,
      source_timestamp: new Date(input.toTimestamp).toISOString(),
      preserve_under_name: `${branchName}-before-${compactTime(Date.now())}`,
    });
    await this.settle(op, input.projectId, res.json);
  }

  // Gone already counts as done (Neon answers 204 or 404).
  async deleteBranch(input: { projectId: string; branchId: string }) {
    const op = "deleteBranch";
    const res = await this.call(
      op,
      "DELETE",
      `/projects/${enc(input.projectId)}/branches/${enc(input.branchId)}`,
      undefined,
      [404],
    );
    if (res.status === 200) await this.settle(op, input.projectId, res.json);
  }

  async exists({ projectId }: { projectId: string }) {
    const res = await this.call("exists", "GET", `/projects/${enc(projectId)}`, undefined, [404]);
    return res.status === 200;
  }

  async deleteProject({ projectId }: { projectId: string }) {
    await this.call("deleteProject", "DELETE", `/projects/${enc(projectId)}`, undefined, [404]);
  }
}

function enc(s: string): string {
  return encodeURIComponent(s);
}

// "20261120T080102Z": fits a branch name.
function compactTime(ms: number): string {
  return new Date(ms).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}
