import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { localWork } from "./micro-apps-local-work-setup.mjs";

// What Flue's check of a version from a Mac turns away (apps/agents/flue/src/sandboxes/app-save.ts).

const { SAVE_LIMITS } = await import("../apps/agents/flue/src/sandboxes/app-save.ts");

const { root, git, create, session, mac, macWith, savedApp } = localWork();

describe("what may not be saved", () => {
  async function fresh() {
    const made = await create();
    const one = macWith("src/a.ts", "a\n");
    await one.send(made.appId, null);
    return { ...made, one, base: one.head() };
  }
  const refusedFor = async (appId, one, parent, why, options) => {
    const before = session().headCommit;
    const answer = await one.send(appId, parent, options);
    expect(answer.refused).toBe("check");
    expect(answer.why).toContain(why);
    expect(session().headCommit).toBe(before);
  };

  test("a history that is not this app's", async () => {
    const { appId, base } = await fresh();
    // The starter again, with none of the app's versions in it.
    const foreign = mac();
    foreign.commit("src/b.ts", "b\n");
    await refusedFor(appId, foreign, base, "does not hold the app's saved history");
    // For a new app: something that never was one of ours.
    const second = await create({ name: "Second" });
    const stranger = mac();
    git(stranger.dir, "checkout", "-q", "--orphan", "x");
    git(stranger.dir, "rm", "-r", "-q", "--cached", ".");
    git(stranger.dir, "add", "package.json");
    git(stranger.dir, "commit", "-q", "-m", "mine");
    git(stranger.dir, "branch", "-M", "main");
    const answer = await stranger.send(second.appId, null);
    expect(answer).toMatchObject({ refused: "check" });
    expect(answer.why).toContain("does not start from Mates' starter");
  });

  test("a cut history, a broken file, and a bundle that is not the commit it was sent as", async () => {
    const { appId, one, base } = await fresh();
    one.commit("src/b.ts", "b\n");
    await refusedFor(appId, one, base, "did not arrive whole", { bytes: one.bundle("main", `^${base}`) });
    await refusedFor(appId, one, base, "did not arrive whole", { bytes: one.bundle().subarray(0, 4000) });
    const other = await savedApp(appId);
    other.commit("src/c.ts", "c\n");
    await refusedFor(appId, one, base, "not the version it was sent as", { bytes: other.bundle() });
    const shallow = join(root, "shallow");
    git(root, "clone", "-q", "--depth", "1", `file://${one.dir}`, shallow);
    const cut = join(root, "cut.bundle");
    git(shallow, "bundle", "create", "-q", cut, "HEAD", "main");
    await refusedFor(appId, one, base, "did not arrive whole", { bytes: readFileSync(cut) });
    // The whole one still goes through.
    expect(await one.send(appId, base)).toMatchObject({ ok: true });
  });

  test("altered, missing or shadowed platform files", async () => {
    for (const [change, why] of [
      [(one) => one.commit("src/proxy.ts", "export default () => {};\n"), "src/proxy.ts was changed"],
      [(one) => (git(one.dir, "rm", "-q", "src/casuro/signature.ts"), git(one.dir, "commit", "-q", "-m", "x")), "src/casuro/signature.ts is missing"],
      [(one) => one.commit("src/middleware.ts", "export {}\n"), "src/middleware.ts must not exist"],
    ]) {
      const { appId } = await fresh();
      const one = await savedApp(appId);
      const base = one.head();
      change(one);
      const answer = await one.send(appId, base);
      expect(answer.why).toContain(why);
      expect(answer.why).toEndWith("then save again.");
    }
  });

  test("values, build output, another repository, and files that are too large", async () => {
    const { appId, one, base } = await fresh();
    for (const path of [".env.local", "app/.env", "node_modules/x/index.js", ".next/a.js"]) {
      one.write(path, "x");
      git(one.dir, "add", "-f", path);
      git(one.dir, "commit", "-q", "-m", path);
      await refusedFor(appId, one, base, `${path} may not be saved`);
      git(one.dir, "reset", "-q", "--hard", base);
    }
    git(one.dir, "update-index", "--add", "--cacheinfo", `160000,${base},vendor`);
    git(one.dir, "commit", "-q", "-m", "submodule");
    await refusedFor(appId, one, base, "vendor is another repository");
    git(one.dir, "reset", "-q", "--hard", base);
    one.commit("public/big.bin", Buffer.alloc(SAVE_LIMITS.fileBytes + 1));
    await refusedFor(appId, one, base, "over 25 MB");
    git(one.dir, "reset", "-q", "--hard", base);
    one.write("app/.env.example", "A=\n");
    git(one.dir, "add", "-f", "app/.env.example");
    git(one.dir, "commit", "-q", "-m", "example");
    expect(await one.send(appId, base)).toMatchObject({ ok: true });
  });
});
