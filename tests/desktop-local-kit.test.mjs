import { afterEach, beforeEach, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { BOX, FILE, TOOLS, createKit } from "../apps/desktop/electron/local-apps/kit.cjs";
import { createProjects } from "../apps/desktop/electron/local-apps/project.cjs";
import { changed, look } from "../apps/desktop/electron/local-apps/watch.cjs";

// Where apps built on this Mac run, with Colima and Docker stood in for: which commands are given, never one that runs.

let dir, apps, said, up;
const fine = (out = "") => ({ ok: true, code: 0, log: out, out }), no = (log = "no", code = 1) => ({ ok: false, code, log, out: "" });
let answer = () => null;
const run = async (command, args, more = {}) => {
  const a = args[0] === "-H" ? args.slice(2) : args;
  said.push([path.basename(command), ...a].join(" "));
  const own = answer(path.basename(command), a, more);
  if (own) return own;
  if (a[0] === "start") up = true;
  if (a[0] === "stop" && a[1] === "mates") up = false;
  if (a[0] === "version") return up ? fine() : no("Cannot connect to the Docker daemon");
  if (a[0] === "image") return no();
  return a[0] === "info" ? fine("one\n") : fine();
};
const make = (more = {}) => createKit({ dir: path.join(dir, "tools"), apps, able: true, run, find: (n) => `/bin-of/${n}`, ...more });
beforeEach(() => { dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "mates kit-"))); apps = path.join(dir, "apps"); said = []; up = false; answer = () => null; });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

test("one press starts a profile of our own and makes the image, once", async () => {
  const kit = make(), told = [];
  kit.on((s) => told.push(s.is));
  expect(kit.state()).toEqual({ is: "none" });
  await Promise.all([kit.get(), kit.get()]);
  expect(told[0]).toBe("downloading");
  expect(kit.state()).toEqual({ is: "ready" });
  const [start, ...more] = said.filter((s) => s.startsWith("colima start"));
  expect(more).toEqual([]);
  expect(start).toStartWith("colima start mates --activate=false --ssh-config=false");
  expect(start).toContain(`--memory 3 `);
  expect(start).toEndWith(`--mount ${apps}:w`);
  expect(said.filter((s) => s.startsWith("docker pull"))).toHaveLength(3);
  await kit.down();
  expect(said.filter((s) => s.startsWith("colima")).every((s) => / mates( |$)/.test(s))).toBe(true);
  expect(up).toBe(false);
});

test("the apps' folder is mounted by hand, as its path has a space", async () => {
  let script = "";
  const kit = make({ run: (c, a, more) => { if (a[0] === "ssh") script = more.input; return run(c, a, more); } });
  await kit.get();
  expect(apps).toContain(" ");
  expect(script).toContain(`grep -F '${apps}\tvirtiofs' /etc/fstab`);
  expect(script).toContain(`mount -t virtiofs "$tag" '${apps}'`);
  expect(script).toContain("sed -i '/ .*\\tvirtiofs\\t/s/^[^#]/#&/' /etc/fstab"); // or the next start hangs
});

test("one that hangs at its start is started with an empty folder, and then with the apps'", async () => {
  const home = path.join(dir, "home"), homedir = os.homedir;
  fs.mkdirSync(path.join(home, ".colima/_lima/colima-mates"), { recursive: true });
  fs.writeFileSync(path.join(home, ".colima/_lima/colima-mates/disk"), "");
  os.homedir = () => home;
  try {
    let hangs = 2;
    answer = (_c, a) => (a[0] === "start" && hangs-- > 0 ? no("It took too long and was ended.") : null);
    await make().get();
    const steps = said.filter((s) => /^colima (start|stop)/.test(s)).map((s) => s.replace(/ --activate.*--mount /, " ").replace(/\S*mates-start-\w+/, "EMPTY"));
    expect(steps).toEqual([`colima start mates ${apps}:w`, "colima stop mates -f", "colima start mates EMPTY:w", "colima stop mates -f", "colima start mates EMPTY:w", "colima stop mates", `colima start mates ${apps}:w`]);
  } finally { os.homedir = homedir; }
});

test("every image is named by its hash, and nothing runs as root", () => {
  for (const t of TOOLS) { expect(t.image).toMatch(/@sha256:[0-9a-f]{64}$/); expect(FILE).toContain(t.image); }
  expect(BOX.join(" ")).toContain("--cap-drop ALL --security-opt no-new-privileges");
  expect(BOX[BOX.indexOf("--user") + 1]).not.toStartWith("0:");
});

test("without the wall between the apps and this Mac nothing is started", async () => {
  answer = (_c, a) => (a[0] === "ssh" ? no("iptables") : null);
  const kit = make();
  await expect(kit.get()).rejects.toMatchObject({ code: "broken" });
  expect(said.some((s) => s.startsWith("docker run"))).toBe(false);
});

test("of the person's own network an app reaches nothing, a Postgres on it neither", async () => {
  let script = "";
  await make({ run: (c, a, more) => { if (a[0] === "ssh") script = more.input; return run(c, a, more); } }).get();
  const rules = script.split("\n").filter((l) => l.startsWith("iptables -A MATES")), open = rules.filter((l) => l.includes("5432"));
  expect(open).toEqual(["iptables -A MATES -i br-+ -o br-+ -p tcp --dport 5432 -j RETURN"]); // from one of Docker's own networks into one: Docker keeps those apart itself
});

test("it goes off when nothing was asked for a while, and not under a preview", async () => {
  const kit = make({ idleMs: 30 });
  await kit.up(); kit.hold("a");
  await new Promise((go) => setTimeout(go, 100));
  expect(up).toBe(true);
  kit.release("a");
  await new Promise((go) => setTimeout(go, 100));
  expect(up).toBe(false);
});

test("an app's containers see that app only, and answer this Mac only", async () => {
  const kit = make(), projects = createProjects({ dir: apps, kit, starter: {}, git: {} }), runs = [];
  fs.mkdirSync(path.join(apps, "one/code/.git"), { recursive: true }); fs.writeFileSync(path.join(apps, "one/code/.git/HEAD"), "");
  answer = (_c, a) => { if (a[0] === "run") runs.push(a.join(" ")); return null; };
  expect(await projects.check("one")).toEqual({ ok: true, log: "" });
  await projects.migrate("one");
  await projects.write("one", "src/a.ts", "x");
  await projects.stopAll();
  expect(runs.length).toBeGreaterThan(3);
  for (const r of runs) for (const [, src] of r.matchAll(/type=bind,src=([^,]+)/g)) expect(src).toStartWith(path.join(apps, "one"));
  for (const r of runs.filter((x) => x.includes("dst=/app "))) expect(r).toContain("dst=/app/.git,readonly");
  for (const r of runs.filter((x) => / bun /.test(x) && !x.includes(" run check"))) { expect(r).toContain(" bun install --config=/dev/null --ignore-scripts"); expect(r).toContain("src=mates-one-store,dst=/store"); }
  expect(runs.find((r) => r.includes("-hand "))).toContain("--network none");
  expect(up).toBe(false);
});

test("an install reads no settings of the app, and no app writes what another installs from", async () => {
  const packages = { manifest: "{}", lock: "locked" }, kit = make(), projects = createProjects({ dir: apps, kit, starter: { packages }, git: {} }), runs = [];
  for (const id of ["one", "two"]) { fs.mkdirSync(path.join(apps, id, "code/.git"), { recursive: true }); fs.writeFileSync(path.join(apps, id, "code/.git/HEAD"), ""); }
  answer = (_c, a, more) => { if (a[0] === "run") runs.push([a.join(" "), more.input]); return a[0] === "volume" && a[1] === "ls" ? fine("mates-store\nmates-starter-0123456789ab\nmates-one-store\nmates-one-db\n") : null; };
  await projects.add("one", "left-pad"); await projects.add("two", ["left-pad"], { remove: true }); await projects.stopAll();
  const starter = runs.filter(([, input]) => input);
  expect(starter).toHaveLength(1); // once for all
  expect(JSON.parse(starter[0][1])).toEqual({ "package.json": "{}", "bun.lock": "locked" });
  expect(starter[0][0]).not.toContain("type=bind"); // no app's folder is there
  const bun = runs.map(([r]) => r).filter((r) => / bun (?:add|remove) /.test(r));
  expect(bun.map((r) => / bun .*/.exec(r)[0])).toEqual([" bun add --config=/dev/null --ignore-scripts left-pad", " bun remove --config=/dev/null --ignore-scripts left-pad"]);
  for (const [i, id] of ["one", "two"].entries()) expect([...bun[i].matchAll(/type=volume,src=([^ ]+)/g)].map((m) => m[1]).filter((v) => !v.startsWith(`mates-${id}-`))).toEqual([expect.stringMatching(/^mates-starter-[0-9a-f]{12},dst=\/starter,readonly$/)]);
  expect(said).toContain("docker volume rm mates-store mates-starter-0123456789ab"); // the one all apps once wrote in, and an older starter's
});

test("an app without its files but with its history is still there", () => {
  const projects = createProjects({ dir: apps, kit: make(), starter: {}, git: {} });
  fs.mkdirSync(path.join(apps, "one/code/.git"), { recursive: true }); fs.writeFileSync(path.join(apps, "one/code/.git/HEAD"), "");
  expect(projects.has("one")).toBe(true);
  expect(projects.has("two")).toBe(false);
});

test("a changed, new or deleted file is seen, and packages are not looked at", async () => {
  for (const f of ["src/a.ts", "src/b.ts", "node_modules/x/i.js"]) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), "1"); }
  const before = await look(dir);
  expect([...before.keys()].some((f) => f.includes("node_modules"))).toBe(false);
  fs.writeFileSync(path.join(dir, "src/a.ts"), "22"); fs.rmSync(path.join(dir, "src/b.ts"));
  expect(changed(before, await look(dir)).sort()).toEqual([path.join(dir, "src"), path.join(dir, "src/a.ts")]);
});

const isApp = (id) => { fs.mkdirSync(path.join(apps, id, "code/.git"), { recursive: true }); fs.writeFileSync(path.join(apps, id, "code/.git/HEAD"), ""); };

test("stopped by its owner, an app stays stopped: when it is looked at, and after Mates was closed", async () => {
  isApp("one");
  const open = () => createProjects({ dir: apps, kit: make(), starter: {}, git: {} }), first = open(), told = [];
  first.on((id, p) => told.push([id, p.is]));
  await first.stop("one");
  expect(told).toEqual([["one", "stopped"]]);
  const again = open();
  expect(again.preview("one")).toEqual({ is: "stopped" });
  again.view("one", true);
  await expect(again.look("one", {})).rejects.toThrow("stopped");
  expect(again.preview("one")).toEqual({ is: "stopped" });
  expect(said).toEqual([]);
  again.view("one", false);
  again.wake("one");
  expect(again.preview("one")).toEqual({ is: "off" });
  await again.rest("one"); // for now only
  expect(open().preview("one")).toEqual({ is: "off" });
});

test("what an app uses is the sum of its containers, asked once for all, and never starts anything", async () => {
  isApp("one"); isApp("two");
  const projects = createProjects({ dir: apps, kit: make(), starter: {}, git: {} }), row = (Name, MemUsage, CPUPerc) => JSON.stringify({ Name, MemUsage: `${MemUsage} / 2.8GiB`, CPUPerc });
  expect(await projects.usage("one")).toBe(null);
  expect(said).toEqual([]);
  answer = (_c, a) => (a[0] === "stats" ? fine([row("mates-one-web", "1.5GiB", "120.5%"), row("mates-one-db", "15MiB", "0.5%"), row("mates-one-hand", "780KiB", "0.00%"), row("mates-two-web", "1GiB", "1%")].join("\n")) : null);
  await projects.migrate("one"); // its database runs
  expect(await projects.usage("one")).toEqual({ memory: 1.5 * 1024 ** 3 + 15 * 1024 ** 2 + 780 * 1024, cpu: 121 });
  await projects.usage("one");
  expect(said.filter((s) => s.startsWith("docker stats"))).toHaveLength(1);
  expect(await projects.usage("two")).toBe(null);
  await projects.stopAll();
});
