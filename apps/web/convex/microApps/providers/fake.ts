// An in-memory Providers for tests and for MICRO_APPS_PROVIDERS=fake: every
// id, URL and credential is derived from the inputs, so the same calls give
// the same answers in any order and on any run, and creates are idempotent
// exactly as the real ones promise. `calls` records what was asked.

import { type MachineLogLine, FILES_PREFIX, PLATFORM_PREFIX, PRESIGN_EXPIRES_SECONDS, ProviderError, appBucket, type MachineSize, type Providers } from "./types";

export type FakeCall = { operation: string; input: unknown };

type FakeApp = {
  appName: string;
  machineId: string | null;
  running: boolean;
  image: string | null;
  env: Record<string, string>;
  secrets: Record<string, string>;
  size: MachineSize | null;
  autostart: boolean;
};
type FakeProject = { name: string; branches: Map<string, { name: string; parentId: string | null }> };

export const FAKE_PLATFORM_BUCKET = "casuro-platform-fake";
export const FAKE_ENDPOINT = "https://fake.storage.test";

function fakeUri(projectId: string, branchId: string): string {
  return `postgresql://app:fake-password@${branchId}-pooler.fake.neon.tech/app?sslmode=require&project=${projectId}`;
}

export class FakeProviders implements Providers {
  readonly calls: FakeCall[] = [];
  readonly apps = new Map<string, FakeApp>();
  readonly projects = new Map<string, FakeProject>();
  readonly buckets = new Set<string>();
  readonly objects = new Map<string, string>(); // by "<bucket>/<key>"

  private record(operation: string, input: unknown) {
    this.calls.push({ operation, input });
  }

  private fail(operation: string, message: string, status = 404): never {
    throw new ProviderError({ provider: "fake", operation, status, message });
  }

  private app(operation: string, appName: string): FakeApp {
    return this.apps.get(appName) ?? this.fail(operation, `no app ${appName}`);
  }

  private project(operation: string, projectId: string): FakeProject {
    return this.projects.get(projectId) ?? this.fail(operation, `no project ${projectId}`);
  }

  /** What `machines.logs` answers. */
  logLines: MachineLogLine[] = [];

  machines: Providers["machines"] = {
    createApp: async ({ name }) => {
      this.record("machines.createApp", { name });
      if (!this.apps.has(name)) {
        this.apps.set(name, { appName: name, machineId: null, running: false, image: null, env: {}, secrets: {}, size: null, autostart: true });
      }
      return { appName: name, url: `https://${name}.fly.dev`, deployToken: `fake-deploy-token-${name}` };
    },
    deploy: async (input) => {
      this.record("machines.deploy", { ...input, secrets: Object.keys(input.secrets) });
      const app = this.app("deploy", input.appName);
      app.machineId = app.machineId ?? `fake-machine-${input.appName}`;
      app.image = input.image;
      app.env = { ...input.env };
      app.secrets = { ...input.secrets };
      app.size = input.size;
      app.autostart = input.autostart ?? true;
      app.running = true;
      return { machineId: app.machineId };
    },
    stop: async ({ appName }) => {
      this.record("machines.stop", { appName });
      this.app("stop", appName).running = false;
    },
    start: async ({ appName }) => {
      this.record("machines.start", { appName });
      const app = this.app("start", appName);
      if (app.machineId) app.running = true;
    },
    destroyApp: async ({ appName }) => {
      this.record("machines.destroyApp", { appName });
      this.apps.delete(appName);
    },
    exists: async ({ appName }) => this.apps.has(appName),
    logs: async ({ appName }) => {
      this.record("machines.logs", { appName });
      return this.logLines;
    },
  };

  databases: Providers["databases"] = {
    createProject: async ({ name }) => {
      this.record("databases.createProject", { name });
      const projectId = `fake-project-${name}`;
      const live = `br-${name}-live`;
      const preview = `br-${name}-preview`;
      if (!this.projects.has(projectId)) {
        this.projects.set(projectId, {
          name,
          branches: new Map([
            [live, { name: "live", parentId: null }],
            [preview, { name: "preview", parentId: live }],
          ]),
        });
      }
      return {
        projectId,
        live: { branchId: live, connectionUri: fakeUri(projectId, live) },
        preview: { branchId: preview, connectionUri: fakeUri(projectId, preview) },
      };
    },
    createBranch: async ({ projectId, parentBranchId, name }) => {
      this.record("databases.createBranch", { projectId, parentBranchId, name });
      const project = this.project("createBranch", projectId);
      if (!project.branches.has(parentBranchId)) this.fail("createBranch", `no branch ${parentBranchId}`);
      const existing = [...project.branches].find(([, b]) => b.name === name)?.[0];
      const branchId = existing ?? `br-${project.name}-${name}`;
      if (!existing) project.branches.set(branchId, { name, parentId: parentBranchId });
      return { branchId, connectionUri: fakeUri(projectId, branchId) };
    },
    resetBranch: async ({ projectId, branchId, toTimestamp }) => {
      this.record("databases.resetBranch", { projectId, branchId, toTimestamp });
      if (!this.project("resetBranch", projectId).branches.has(branchId)) this.fail("resetBranch", `no branch ${branchId}`);
    },
    deleteBranch: async ({ projectId, branchId }) => {
      this.record("databases.deleteBranch", { projectId, branchId });
      this.projects.get(projectId)?.branches.delete(branchId);
    },
    deleteProject: async ({ projectId }) => {
      this.record("databases.deleteProject", { projectId });
      this.projects.delete(projectId);
    },
    findProjects: async ({ name }) => [...this.projects].filter(([, p]) => p.name === name).map(([id]) => id),
    exists: async ({ projectId }) => this.projects.has(projectId),
  };

  files: Providers["files"] = {
    setOrigins: async ({ appId, space, origins }) => {
      this.record("files.setOrigins", { appId, space, origins });
    },
    // A bucket and a key per space, as Tigris gives them; the key is the
    // same on every call here, where the real one is replaced.
    createPrefix: async ({ appId, space, origins }) => {
      this.record("files.createPrefix", { appId, space, ...(origins ? { origins } : {}) });
      const bucket = appBucket(appId, space);
      this.buckets.add(bucket);
      return {
        bucket,
        prefix: FILES_PREFIX,
        endpoint: FAKE_ENDPOINT,
        region: "auto",
        accessKeyId: `fake-key-${bucket}`,
        secretAccessKey: `fake-secret-${bucket}`,
      };
    },
    deletePrefix: async ({ appId }) => {
      this.record("files.deletePrefix", { appId });
      for (const space of ["live", "preview"] as const) {
        const bucket = appBucket(appId, space);
        this.buckets.delete(bucket);
        for (const key of [...this.objects.keys()]) if (key.startsWith(`${bucket}/`)) this.objects.delete(key);
      }
    },
    presignPut: async ({ key, contentType }) => {
      this.record("files.presignPut", { key, contentType });
      if (!key.startsWith(PLATFORM_PREFIX)) this.fail("presignPut", `refusing a key outside ${PLATFORM_PREFIX}`, 0);
      return `${FAKE_ENDPOINT}/${FAKE_PLATFORM_BUCKET}/${key}?X-Amz-Expires=${PRESIGN_EXPIRES_SECONDS}&method=PUT`;
    },
    presignGet: async ({ key }) => {
      this.record("files.presignGet", { key });
      if (!key.startsWith(PLATFORM_PREFIX)) this.fail("presignGet", `refusing a key outside ${PLATFORM_PREFIX}`, 0);
      return `${FAKE_ENDPOINT}/${FAKE_PLATFORM_BUCKET}/${key}?X-Amz-Expires=${PRESIGN_EXPIRES_SECONDS}&method=GET`;
    },
    deletePlatformObject: async ({ key }) => {
      this.record("files.deletePlatformObject", { key });
      this.objects.delete(`${FAKE_PLATFORM_BUCKET}/${key}`);
    },
    listPlatformObjects: async ({ prefix }) => {
      const at = `${FAKE_PLATFORM_BUCKET}/`;
      return [...this.objects.keys()].filter((key) => key.startsWith(at + prefix)).map((key) => key.slice(at.length));
    },
    leftovers: async ({ appId, platformKeys = [] }) => [
      ...(["live", "preview"] as const).map((space) => appBucket(appId, space)).filter((b) => this.buckets.has(b)).map((b) => `bucket ${b}`),
      ...platformKeys.filter((key) => this.objects.has(`${FAKE_PLATFORM_BUCKET}/${key}`)).map((key) => `platform object ${key}`),
    ],
  };
}
