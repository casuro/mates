// Machines on Fly.io, over the Machines REST API
// (https://docs.machines.dev, spec at https://docs.machines.dev/openapi.json).
// Each app is one Fly app named from its id (types.ts resourceName), holding one machine that
// is suspended when idle and wakes on the next request; the machine keeps no
// data, so replacing it is always safe.

import { httpRequest, providerError, type HttpOptions } from "./http";
import { ProviderError, type MachineLogLine, type MachineSize, type MachinesProvider } from "./types";

export const FLY_API_BASE = "https://api.machines.dev/v1";

// Logs are not part of the Machines API: this is what `fly logs --no-tail`
// reads (superfly/fly-go, resource_logs.go).
export const FLY_LOGS_BASE = "https://api.fly.io/api/v1";

// The port the starter's server listens on.
export const APP_PORT = 3000;

// Machine name, so a retried create can be recognised by the next deploy.
const MACHINE_NAME = "web";

const SIZES: Record<MachineSize, { cpu_kind: "shared"; cpus: number; memory_mb: number }> = {
  "shared-1x-256": { cpu_kind: "shared", cpus: 1, memory_mb: 256 },
  "shared-1x-512": { cpu_kind: "shared", cpus: 1, memory_mb: 512 },
  "shared-1x-1024": { cpu_kind: "shared", cpus: 1, memory_mb: 1024 },
};

// Fly app names: lowercase letters, digits and dashes; resourceName's are.
const APP_NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;

// In a log: a terminal's colours, which would also split a word in two, and
// the lines of the virtual machine itself, which say nothing of the app.
const COLOURS = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");
const OF_THE_MACHINE = /\[[0-9A-Z]{26}:(?:main|fc_\w+)\] /;

export type FlyConfig = { apiToken: string; orgSlug: string; region: string };

type FlyMachine = { id: string; name?: string; state?: string };
type FlyLog = { attributes?: { timestamp?: string; message?: string; level?: string } };
type FlyIp = { ip?: string; shared?: boolean; egress?: boolean };

// How long a machine call waits for a just-pushed image to be listed: up to
// eight tries, four seconds apart.
const IMAGE_LISTED_ATTEMPTS = 8;
const IMAGE_LISTED_WAIT_MS = 4_000;

export class FlyMachines implements MachinesProvider {
  constructor(
    private readonly config: FlyConfig,
    private readonly http: HttpOptions = {},
  ) {}

  // A token made with `fly tokens create org` is already "FlyV1 fm2_...";
  // a personal access token goes after "Bearer".
  private auth(): string {
    const t = this.config.apiToken;
    return t.startsWith("FlyV1 ") ? t : `Bearer ${t}`;
  }

  private call(
    operation: string,
    method: "GET" | "POST" | "DELETE",
    path: string,
    body?: unknown,
    allow?: number[],
    secrets: string[] = [],
  ) {
    return httpRequest(
      {
        provider: "fly",
        operation,
        method,
        url: `${FLY_API_BASE}${path}`,
        headers: { Authorization: this.auth() },
        body,
        allow,
        secrets: [this.config.apiToken, ...secrets],
      },
      this.http,
    );
  }

  /**
   * A machine call that names an image, tried again while Fly's registry
   * does not yet answer for it. A release asks for the machine the moment
   * the build's push returns, and the registry can take a few seconds to
   * list a new tag: the Machines API then answers 400 MANIFEST_UNKNOWN for
   * an image that is there (seen on a second release, 2026-11-20). Any
   * other answer, and a tag still missing after the wait, is the caller's.
   */
  private async onceImageIsListed<T>(call: () => Promise<T>): Promise<T> {
    const waitMs = this.http?.retryDelayMs ?? IMAGE_LISTED_WAIT_MS;
    for (let attempt = 1; ; attempt++) {
      try {
        return await call();
      } catch (error) {
        const unlisted =
          error instanceof ProviderError && error.status === 400 && /MANIFEST_UNKNOWN|failed to get manifest/i.test(error.message);
        if (!unlisted || attempt >= IMAGE_LISTED_ATTEMPTS) throw error;
        await new Promise<void>((resolve) => setTimeout(resolve, waitMs));
      }
    }
  }

  private checkName(operation: string, name: string) {
    if (!APP_NAME.test(name)) throw providerError("fly", operation, `invalid app name "${name}"`);
  }

  async createApp({ name }: { name: string }) {
    const op = "createApp";
    this.checkName(op, name);
    const app = encodeURIComponent(name);

    if (!(await this.ownApp(op, name))) {
      // `name` only: the older reference page calls it `app_name`, but Fly
      // refuses a request carrying both ("name and app_name params
      // conflict"). The idempotency key makes a retried
      // create return the same app.
      const created = await this.call(
        op,
        "POST",
        "/apps",
        { name, org_slug: this.config.orgSlug, idempotency_key: `casuro-${name}` },
        [422],
      );
      if (created.status === 422) {
        // name_taken: ours from an earlier attempt is fine, anyone else's is not.
        if (!(await this.ownApp(op, name))) {
          throw new ProviderError({ provider: "fly", operation: op, status: 422, message: `the app name "${name}" is taken` });
        }
      }
    }

    // `<app>.fly.dev` answers only once the app has public addresses: a
    // shared IPv4 (free) and a dedicated IPv6.
    const listed = await this.call(op, "GET", `/apps/${app}/ip_assignments`);
    const ips = (((listed.json as { ips?: FlyIp[] } | null)?.ips) ?? []).filter((i) => !i.egress);
    if (!ips.some((i) => i.shared)) {
      await this.call(op, "POST", `/apps/${app}/ip_assignments`, { type: "shared_v4" });
    }
    if (!ips.some((i) => !i.shared && (i.ip ?? "").includes(":") && !(i.ip ?? "").toLowerCase().startsWith("fdaa"))) {
      await this.call(op, "POST", `/apps/${app}/ip_assignments`, { type: "v6" });
    }

    // A fresh deploy token on every call: limited to this app, and it lives
    // as long as the platform's own token.
    const minted = await this.call(op, "POST", `/apps/${app}/deploy_token`, {});
    const deployToken = (minted.json as { token?: string } | null)?.token;
    if (!deployToken) throw providerError("fly", op, "no deploy token in the response", minted.status);

    return { appName: name, url: `https://${name}.fly.dev`, deployToken };
  }

  // True when the app exists and belongs to our organization.
  private async ownApp(op: string, name: string): Promise<boolean> {
    const res = await this.call(op, "GET", `/apps/${encodeURIComponent(name)}`, undefined, [404, 403]);
    if (res.status !== 200) return false;
    const org = (res.json as { organization?: { slug?: string } } | null)?.organization?.slug;
    if (org && org !== this.config.orgSlug) {
      throw new ProviderError({ provider: "fly", operation: op, status: 409, message: `the app "${name}" belongs to another organization` });
    }
    return true;
  }

  private async machines(op: string, appName: string): Promise<FlyMachine[]> {
    const res = await this.call(op, "GET", `/apps/${encodeURIComponent(appName)}/machines`);
    const list = Array.isArray(res.json) ? (res.json as FlyMachine[]) : [];
    return list.filter((m) => m.state !== "destroyed" && m.state !== "destroying");
  }

  async deploy(input: {
    appName: string;
    image: string;
    env: Record<string, string>;
    secrets: Record<string, string>;
    size: MachineSize;
    autostart?: boolean;
  }) {
    const op = "deploy";
    // Fly's proxy wakes an idle machine on the next request unless the
    // service says not to; a paused app is deployed with it off.
    const autostart = input.autostart ?? true;
    this.checkName(op, input.appName);
    const app = encodeURIComponent(input.appName);
    const secretValues = Object.values(input.secrets);

    // Secrets: set the given ones and remove any the app no longer has, in
    // one update; the version it returns makes the machine wait for them.
    const current = await this.call(op, "GET", `/apps/${app}/secrets`, undefined, undefined, secretValues);
    const existing = (((current.json as { secrets?: Array<{ name?: string }> } | null)?.secrets) ?? [])
      .map((s) => s.name)
      .filter((n): n is string => typeof n === "string");
    const values: Record<string, string | null> = { ...input.secrets };
    for (const name of existing) if (!(name in input.secrets)) values[name] = null;
    let secretsVersion: number | undefined;
    if (Object.keys(values).length > 0) {
      const updated = await this.call(op, "POST", `/apps/${app}/secrets`, { values }, undefined, secretValues);
      const v = (updated.json as { version?: number } | null)?.version;
      if (typeof v === "number") secretsVersion = v;
    }

    const config = {
      image: input.image,
      env: input.env,
      guest: SIZES[input.size],
      metadata: { casuro: "micro-app" },
      restart: { policy: "on-failure", max_retries: 3 },
      services: [
        {
          protocol: "tcp",
          internal_port: APP_PORT,
          // Its memory is kept, so a wake takes a few hundred ms rather than
          // a start's two seconds; Fly starts it afresh when it no longer has
          // the memory. The starter is ready for both: src/db closes idle
          // connections and src/proxy.ts waits for a clock left behind.
          autostop: "suspend",
          autostart,
          min_machines_running: 0,
          ports: [
            { port: 80, handlers: ["http"], force_https: true },
            { port: 443, handlers: ["tls", "http"] },
          ],
          checks: [
            { type: "http", method: "GET", path: "/_casuro/health", interval: "30s", timeout: "5s", grace_period: "10s" },
          ],
        },
      ],
    };
    const versionField = secretsVersion === undefined ? {} : { min_secrets_version: secretsVersion };

    const found = await this.machines(op, input.appName);
    // Prefer the machine we named; any other is left over from a retried
    // create and is removed so the app keeps exactly one.
    const keep = found.find((m) => m.name === MACHINE_NAME) ?? found[0];
    let machineId: string;
    if (keep) {
      const res = await this.onceImageIsListed(() =>
        this.call(
          op,
          "POST",
          `/apps/${app}/machines/${encodeURIComponent(keep.id)}`,
          { config, ...versionField },
          undefined,
          secretValues,
        ),
      );
      machineId = (res.json as { id?: string } | null)?.id ?? keep.id;
    } else {
      const res = await this.onceImageIsListed(() =>
        this.call(
          op,
          "POST",
          `/apps/${app}/machines`,
          { name: MACHINE_NAME, region: this.config.region, config, ...versionField },
          undefined,
          secretValues,
        ),
      );
      const id = (res.json as { id?: string } | null)?.id;
      if (!id) throw providerError("fly", op, "no machine id in the response", res.status);
      machineId = id;
    }
    for (const extra of found) {
      if (extra.id === machineId) continue;
      await this.call(op, "DELETE", `/apps/${app}/machines/${encodeURIComponent(extra.id)}?force=true`, undefined, [404]);
    }
    return { machineId };
  }

  async stop({ appName }: { appName: string }) {
    const op = "stop";
    this.checkName(op, appName);
    for (const m of await this.machines(op, appName)) {
      if (m.state === "stopped" || m.state === "suspended") continue;
      await this.call(op, "POST", `/apps/${encodeURIComponent(appName)}/machines/${encodeURIComponent(m.id)}/stop`, {});
    }
  }

  async start({ appName }: { appName: string }) {
    const op = "start";
    this.checkName(op, appName);
    for (const m of await this.machines(op, appName)) {
      if (m.state === "started" || m.state === "starting") continue;
      await this.call(op, "POST", `/apps/${encodeURIComponent(appName)}/machines/${encodeURIComponent(m.id)}/start`);
    }
  }

  async exists({ appName }: { appName: string }) {
    const op = "exists";
    this.checkName(op, appName);
    const res = await this.call(op, "GET", `/apps/${encodeURIComponent(appName)}`, undefined, [404]);
    return res.status === 200;
  }

  async logs({ appName }: { appName: string }): Promise<MachineLogLine[]> {
    const op = "logs";
    this.checkName(op, appName);
    const res = await httpRequest(
      {
        provider: "fly",
        operation: op,
        method: "GET",
        url: `${FLY_LOGS_BASE}/apps/${encodeURIComponent(appName)}/logs?next_token=`,
        headers: { Authorization: this.auth() },
        secrets: [this.config.apiToken],
      },
      this.http,
    );
    const rows = (res.json as { data?: FlyLog[] } | null)?.data ?? [];
    return rows
      .map(({ attributes: a }) => ({ at: Date.parse(a?.timestamp ?? "") || 0, level: a?.level ?? "info", text: (a?.message ?? "").replace(COLOURS, "") }))
      .filter((line) => line.text && !OF_THE_MACHINE.test(line.text))
      .sort((a, b) => a.at - b.at);
  }

  // Removes the app, its machines, addresses, secrets and image; an app
  // that is already gone counts as done.
  async destroyApp({ appName }: { appName: string }) {
    const op = "destroyApp";
    this.checkName(op, appName);
    await this.call(op, "DELETE", `/apps/${encodeURIComponent(appName)}?force=true`, undefined, [404]);
  }
}
