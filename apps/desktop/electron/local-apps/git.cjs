// The history of an app's code on this Mac, with our own git: never the person's git, settings or keys. `dir` is projects.folder(id).
//
// createGit({ kit }) -> {
//   init(dir): Promise<sha>                                  a repository with the starter as its first commit; the head of one that is there
//   head(dir): Promise<sha>
//   changed(dir): Promise<string[]>                          files not saved yet
//   commit(dir, { message, by?: { name, email } }): Promise<{ sha, files, message } | null>   null: nothing changed. Refuses while conflicts are left. Ends a merge
//   log(dir, { limit = 50, from? }): Promise<{ sha, parents: sha[], at: ms, message }[]>
//   has(dir, sha): Promise<boolean>
//   contains(dir, a, b): Promise<boolean>                    whether a is in the history of b (a === b too)
//   bundle(dir, to): Promise<{ sha, size }>                  the whole history into the file `to`
//   fetch(dir, file): Promise<sha>                           takes a bundle's commits in, changes no file; answers with its main
//   clone(dir, file, commit?): Promise<sha>                  a new folder from a bundle
//   forward(dir, sha): Promise<void>                         moves to a later version. Refuses when something is unsaved or it is not later
//   merge(dir, sha): Promise<{ merged: true, sha } | { conflicts: string[] }>   refuses when something is unsaved; only moves forward where that is enough. With conflicts the marks stand in the files: solve, then commit()
//   conflicts(dir): Promise<string[]>                        files of a merge under way that still have marks
//   merging(dir): Promise<boolean>
//   abort(dir): Promise<void>                                gives a merge up, back to before it
//   restore(dir, sha, { by? }): Promise<{ sha } | null>      the files of an earlier version as a new commit on top; drizzle/ stays as it is
//   read(dir, sha, path): Promise<string | null>
// }

const fs = require("node:fs");
const path = require("node:path");
const { run } = require("./contain.cjs");

const SHA = /^[0-9a-f]{40}$/;
// As the builder in the cloud signs and leaves out (apps/agents/flue/src/sandboxes/app-project.ts; tests/desktop-local-git.test.mjs holds the two together).
const { BUILDER_NAME: NAME, BUILDER_EMAIL: MAIL } = require("../instance.cjs");
const EXCLUDED = [".env", ".env.*", "!.env.example", "node_modules/", ".next/", "*.tsbuildinfo", ".casuro-*", ".clerk/"];
const SETTINGS = ["core.hooksPath=/dev/null", "core.fsmonitor=false", "core.quotePath=false", "core.autocrlf=false", "commit.gpgSign=false", "gc.auto=0", "maintenance.auto=false", "merge.conflictStyle=merge", "transfer.fsckObjects=true", "protocol.allow=never", "protocol.file.allow=always"].flatMap((s) => ["-c", s]);
const WHO = { GIT_AUTHOR_NAME: NAME, GIT_AUTHOR_EMAIL: MAIL, GIT_COMMITTER_NAME: NAME, GIT_COMMITTER_EMAIL: MAIL };
const MARK = /^<<<<<<< /m;

function createGit({ kit }) {
  const sha = (s) => { if (!SHA.test(s)) throw new Error("A version is named by its full number."); return s; };
  /** The app wrote these files, so even our own git is contained: it sees the folder and `also`, and no network. */
  async function ask(dir, args, { also = [], input, may = false } = {}) {
    if (kit.hand) {
      const r = await kit.hand(dir, "git", [...SETTINGS, "-c", "safe.directory=*", ...args], { input, env: { GIT_TEMPLATE_DIR: "", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_ATTR_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", ...WHO } });
      if (!r.ok && !may) throw new Error(`git ${args[0]} did not work: ${r.log.slice(-500)}`);
      return r;
    }
    const p = kit.paths(), tools = path.dirname(path.dirname(p.git));
    const r = await run(p.git, [...SETTINGS, ...args], {
      cwd: dir, input, timeout: 120_000, rules: { read: [tools], write: [dir, ...also] },
      env: { PATH: "/usr/bin:/bin", HOME: dir, LC_ALL: "en_US.UTF-8", GIT_EXEC_PATH: p.gitCore, GIT_TEMPLATE_DIR: "", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_ATTR_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0", GIT_CEILING_DIRECTORIES: path.dirname(dir), ...WHO },
    });
    if (!r.ok && !may) throw new Error(`git ${args[0]} did not work: ${r.log.slice(-500)}`);
    return r;
  }
  const words = async (dir, args, more) => (await ask(dir, args, more)).out.trim();
  const list = async (dir, args) => (await ask(dir, args)).out.split("\0").filter(Boolean);
  /** Read from its file, so that asking what was saved starts nothing. */
  async function head(dir) {
    const text = (name) => { try { return fs.readFileSync(path.join(dir, ".git", name), "utf8"); } catch { return ""; } };
    const ref = /^ref: (refs\/heads\/[\w./-]+)\s*$/.exec(text("HEAD"))?.[1], loose = ref && text(ref).trim();
    return SHA.test(loose) ? loose : words(dir, ["rev-parse", "--verify", "HEAD"]);
  }
  const merging = async (dir) => fs.existsSync(path.join(dir, ".git", "MERGE_HEAD"));
  const exclude = (dir) => { fs.mkdirSync(path.join(dir, ".git", "info"), { recursive: true }); fs.writeFileSync(path.join(dir, ".git", "info", "exclude"), `${EXCLUDED.join("\n")}\n`); };
  async function changed(dir) {
    const all = await list(dir, ["status", "--porcelain", "-z", "--untracked-files=all", "--no-renames"]);
    return all.map((l) => l.slice(3));
  }
  async function conflicts(dir) {
    const open = await list(dir, ["diff", "--name-only", "--diff-filter=U", "-z"]);
    return open.filter((f) => { try { const at = path.join(dir, f); return fs.lstatSync(at).isFile() && MARK.test(fs.readFileSync(at, "utf8")); } catch { return false; } });
  }
  async function clean(dir) { if ((await merging(dir)) || (await changed(dir)).length) throw new Error("Something in this app is not saved yet."); }
  async function save(dir, { message, by }) {
    const text = String(message || "").trim() || "Builder turn", mail = String(by?.email || "").replace(/[<>\s]/g, "");
    const trailer = /^[^@]+@[^@]+$/.test(mail) ? `Co-Authored-By: ${String(by.name || "").replace(/[<>\s]+/g, " ").trim() || mail.split("@")[0]} <${mail}>` : null;
    const whole = trailer && !text.includes(trailer) ? `${text}\n\n${trailer}` : text;
    await ask(dir, ["commit", "-q", "--no-verify", "--cleanup=whitespace", "-F", "-"], { input: `${whole}\n` });
    return { sha: await head(dir), message: whole };
  }
  async function fetch(dir, file) {
    const pass = kit.pass?.(dir);
    if (pass) fs.copyFileSync(file, pass.here);
    try { await ask(dir, ["fetch", "-q", "--no-auto-gc", pass?.there ?? file, "+refs/heads/main:refs/remotes/bundle/main", "+refs/tags/*:refs/tags/*"], { also: [file] }); } finally { if (pass) fs.rmSync(pass.here, { force: true }); }
    return words(dir, ["rev-parse", "--verify", "refs/remotes/bundle/main"]);
  }

  return {
    head, changed, conflicts, merging, fetch,
    async init(dir) {
      const known = fs.existsSync(path.join(dir, ".git", "HEAD")) && (await ask(dir, ["rev-parse", "-q", "--verify", "HEAD"], { may: true })).ok;
      if (!known) await ask(dir, ["init", "-q", "-b", "main"]);
      exclude(dir);
      if (known) return head(dir);
      await ask(dir, ["add", "-A"]);
      await ask(dir, ["commit", "-q", "--allow-empty", "-m", "Starter"]);
      return head(dir);
    },
    async commit(dir, { message, by } = {}) {
      const left = await conflicts(dir);
      if (left.length) throw new Error(`Both versions changed these files, and that is not solved yet: ${left.join(", ")}`);
      const files = await changed(dir);
      if (!files.length && !(await merging(dir))) return null;
      exclude(dir);
      await ask(dir, ["add", "-A"]);
      return { ...(await save(dir, { message, by })), files };
    },
    async log(dir, { limit = 50, from = "HEAD" } = {}) {
      const out = await list(dir, ["log", "-z", `--max-count=${Number(limit)}`, "--format=%H%x1f%P%x1f%ct%x1f%B", from === "HEAD" ? from : sha(from)]);
      return out.map((row) => { const [id, up, at, message] = row.split("\x1f"); return { sha: id, parents: up.split(" ").filter(Boolean), at: Number(at) * 1000, message: message.trim() }; });
    },
    has: async (dir, a) => (await ask(dir, ["cat-file", "-e", `${sha(a)}^{commit}`], { may: true })).ok,
    contains: async (dir, a, b) => (await ask(dir, ["merge-base", "--is-ancestor", sha(a), sha(b)], { may: true })).ok,
    async bundle(dir, to) {
      const at = await head(dir), pass = kit.pass?.(dir);
      try {
        await ask(dir, ["bundle", "create", "-q", pass?.there ?? to, "main", "--tags"], { also: [to, `${to}.lock`] });
        if (pass) fs.copyFileSync(pass.here, to);
      } finally { if (pass) fs.rmSync(pass.here, { force: true }); }
      return { sha: at, size: fs.statSync(to).size };
    },
    async clone(dir, file, commit) {
      fs.mkdirSync(dir, { recursive: true });
      if (fs.readdirSync(dir).length) throw new Error("There is something in that folder already.");
      await ask(dir, ["init", "-q", "-b", "main"]);
      exclude(dir);
      const main = await fetch(dir, file);
      await ask(dir, ["checkout", "-q", "-B", "main", "--no-track", commit ? sha(commit) : main]);
      return head(dir);
    },
    async forward(dir, to) { await clean(dir); await ask(dir, ["merge", "-q", "--ff-only", sha(to)]); },
    async merge(dir, from) {
      await clean(dir);
      // Begun here and in the cloud before either was saved: two first commits. With nothing but the starter here, theirs is the app; otherwise both are kept.
      const apart = !(await ask(dir, ["merge-base", "HEAD", sha(from)], { may: true })).ok;
      if (apart && (await this.log(dir, { limit: 2 })).length === 1) { await ask(dir, ["reset", "-q", "--hard", from]); return { merged: true, sha: from }; }
      const r = await ask(dir, ["merge", "-q", "--no-verify", ...(apart ? ["--allow-unrelated-histories"] : []), "-m", "Bring two versions together", sha(from)], { may: true });
      if (r.ok) return { merged: true, sha: await head(dir) };
      if (!(await merging(dir))) throw new Error(`git merge did not work: ${r.log.slice(-500)}`);
      return { conflicts: await list(dir, ["diff", "--name-only", "--diff-filter=U", "-z"]) };
    },
    async abort(dir) { if (await merging(dir)) await ask(dir, ["merge", "--abort"]); },
    async restore(dir, to, { by } = {}) {
      await clean(dir);
      const [old] = await this.log(dir, { limit: 1, from: to });
      await ask(dir, ["read-tree", "-u", "--reset", sha(to)]);
      // The changes made to the database stay, as when the cloud restores: one that has run them refuses a code that no longer has them.
      await ask(dir, ["rm", "-r", "-q", "-f", "--ignore-unmatch", "--", "drizzle"]);
      if ((await ask(dir, ["cat-file", "-e", "HEAD:drizzle"], { may: true })).ok) await ask(dir, ["checkout", "HEAD", "--", "drizzle"]);
      if ((await ask(dir, ["diff", "--cached", "--quiet"], { may: true })).ok) return null;
      return { sha: (await save(dir, { message: `Back to an earlier version: ${old.message.split("\n")[0]}`, by })).sha };
    },
    async read(dir, from, file) { const r = await ask(dir, ["show", `${sha(from)}:${file}`], { may: true }); return r.ok ? r.out : null; },
  };
}

module.exports = { createGit, NAME, MAIL, EXCLUDED };
