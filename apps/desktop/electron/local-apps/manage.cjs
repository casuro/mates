// The settings window of an app that is on this Mac, in the shapes of `AppSettingsApi` in src/types.ts. Its versions are those of its folder. All else
// is Casuro's (../cloud/app-manage.cjs): shown once it has a place there, and the first thing that needs one gives it that. An app that is not here is Casuro's whole.

const CLOUD = ["connectGithub", "pickGithub", "cancelGithub", "retryGithub", "disconnectGithub", "saveSecret", "removeSecret", "setWho", "addPerson", "setPersonRole", "removePerson"];
const PAGE = 50;

/**
 *   here       (id) => its record when it is on this Mac, or null;  cloudId (id) => its id there, or null
 *   settings   the cloud's `AppSettingsApi`;  reaches (r) => whether it can be asked;  signedIn () => whether anybody is
 *   git, projects, busy(id)
 *   there      (r) => a promise: it has a place on the server, and all that is here is in it
 *   restored   (r) => a promise: its files are others now
 *   on         (id, value) as `AppSettingsApi.onChange`
 */
function createManage({ here, cloudId, settings, reaches, signedIn, git, projects, busy, there, restored, on }) {
  let open = null; // { id, r, count, cloud: Casuro's part or null }: only of an app that is here

  async function valueOf({ r, cloud, count }) {
    const log = projects.has(r.id) ? await git.log(projects.folder(r.id), { limit: count + 2 }) : [], versions = log.filter((c) => c.parents.length); // the first one is the bare starter
    const theirs = new Map((cloud?.versions ?? []).map((v) => [v.commit, v]));
    return {
      address: null, running: "draft", who: { is: "private", canBePublic: false, note: null, reasons: [] }, secrets: [], people: [],
      github: signedIn() ? { step: "idle", accounts: [], repo: null, changes: [] } : null, ...cloud, name: r.name,
      versions: versions.slice(0, count).map((c) => ({ commit: c.sha, title: c.message.split("\n")[0].slice(0, 200), at: c.at, number: theirs.get(c.sha)?.number ?? null, live: theirs.get(c.sha)?.live ?? false, canRestore: c.sha !== log[0].sha })),
      moreVersions: versions.length > count,
    };
  }
  /** Something of it changed. */
  async function told(id) {
    const p = open;
    if (p?.id !== id) return;
    const value = await valueOf(p).catch((e) => ({ error: e.message }));
    if (open === p) on(id, value);
  }
  async function cloudPart(p) { if (p.r.cloud && reaches(p.r)) p.cloud = await settings.open(p.r.cloud); }

  return {
    told,
    /** What the cloud says of an app, by the id it has there. true: it was the one of here that is open. */
    news(id, value) {
      if (!open || open.r.cloud !== id) return false;
      if (value.error) on(open.id, value); else { open.cloud = value; void told(open.id); }
      return true;
    },
    calls: {
      async open(id) {
        const r = here(id);
        open = null;
        if (!r) return settings.open(cloudId(id));
        const p = open = { id, r, count: PAGE, cloud: null };
        await cloudPart(p);
        return valueOf(p);
      },
      async close(id) { if (open?.id === id) open = null; const theirs = cloudId(id); if (theirs) await settings.close(theirs); },
      async olderVersions(id) {
        if (open?.id !== id) return settings.olderVersions(cloudId(id));
        open.count += PAGE;
        const value = await valueOf(open);
        on(id, value);
        return value.moreVersions;
      },
      /** That version's code as a new one on top; what is there now stays in the history. */
      async restore(id, commit) {
        const r = here(id);
        if (!r) return settings.restore(cloudId(id), commit);
        if (busy(id)) throw new Error("The builder is at work on this app. Restore it once that is done.");
        const at = projects.folder(id);
        if ((await git.changed(at)).length) await git.commit(at, { message: "Changes made in the folder" });
        await git.restore(at, commit);
        await restored(r);
        await told(id);
      },
      ...Object.fromEntries(CLOUD.map((name) => [name, async (id, ...args) => {
        const r = here(id);
        if (!r) return settings[name](cloudId(id), ...args);
        if (name === "cancelGithub" && !r.cloud) return;
        await there(r);
        const p = open?.id === id ? open : null;
        if (p && !p.cloud) { await cloudPart(p); await told(id); }
        return settings[name](r.cloud, ...args);
      }])),
    },
  };
}

module.exports = { createManage };
