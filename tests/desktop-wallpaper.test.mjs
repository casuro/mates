import { afterAll, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createWallpaper, PICTURES } from "../apps/desktop/electron/wallpaper.cjs";

// The desktop in the first steps of the Mac app comes from the Mac itself. Here the pictures are empty files, and what makes them small is a stand-in.

const folder = fs.mkdtempSync(path.join(os.tmpdir(), "wallpaper-"));
afterAll(() => fs.rmSync(folder, { recursive: true, force: true }));
const maker = ({ bad = [], silent = [] } = {}) => {
  const asked = [], made = [];
  return { asked, made, async make(from, to) {
    const name = path.basename(from);
    asked.push(from); made.push(to);
    if (bad.includes(name)) throw new Error("unreadable");
    if (!silent.includes(name)) fs.writeFileSync(to, name); // else it said it went well and left nothing
  } };
};

test("without any of the pictures there is none, and nothing is made", async () => {
  const { asked, make } = maker();
  expect(await createWallpaper({ folder, make })()).toBeNull();
  expect(asked).toEqual([]);
});

test("the first that can be read is taken, once, whatever the page says, and no copy is left behind", async () => {
  for (const name of PICTURES) fs.writeFileSync(path.join(folder, name), "");
  const { asked, made, make } = maker({ bad: [PICTURES[0]], silent: [PICTURES[1]] }), wallpaper = createWallpaper({ folder, make });
  const third = `data:image/jpeg;base64,${Buffer.from(PICTURES[2]).toString("base64")}`;
  expect(await wallpaper("/etc/passwd")).toBe(third);
  expect(await wallpaper()).toBe(third);
  expect(asked).toEqual(PICTURES.slice(0, 3).map((n) => path.join(folder, n)));
  expect(made.filter((to) => fs.existsSync(path.dirname(to)))).toEqual([]);
});
