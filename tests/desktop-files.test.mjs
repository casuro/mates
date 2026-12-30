import { afterEach, beforeEach, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import F from "../apps/desktop/electron/files.cjs";

let top, root;
beforeEach(() => { top = fs.mkdtempSync(path.join(os.tmpdir(), "mates-files-")); root = path.join(top, "files"); fs.mkdirSync(root); fs.writeFileSync(path.join(top, "secret.txt"), "secret"); });
afterEach(() => fs.rmSync(top, { recursive: true, force: true }));

test("writes, lists and reads back, in folders too", () => {
  expect(F.write(root, "quotes/open.csv", "a,b")).toBe("quotes/open.csv");
  expect(F.list(root)).toEqual(["quotes/open.csv (3 bytes)"]);
  expect(F.read(root, "quotes/open.csv")).toEqual({ type: "text", text: "a,b" });
});

test("nothing outside the folder is reached, by any road", () => {
  fs.symlinkSync(top, path.join(root, "up"));
  fs.symlinkSync(path.join(top, "secret.txt"), path.join(root, "link.txt"));
  fs.symlinkSync(path.join(top, "not-yet.txt"), path.join(root, "dangling.txt"));
  for (const name of ["../secret.txt", path.join(top, "secret.txt"), "up/secret.txt", "link.txt", "a/../../secret.txt"]) {
    expect(() => F.read(root, name)).toThrow("outside");
    expect(() => F.write(root, name, "x")).toThrow("outside");
  }
  expect(() => F.write(root, "dangling.txt", "x")).toThrow();
  expect(() => F.write(root, "up/new.txt", "x")).toThrow("outside");
  expect(fs.readdirSync(top).sort()).toEqual(["files", "secret.txt"]);
  expect(fs.readFileSync(path.join(top, "secret.txt"), "utf8")).toBe("secret");
  expect(F.list(root)).toEqual([]);
});

test("a folder beside it whose name starts the same is outside", () => {
  fs.mkdirSync(`${root}-other`); fs.writeFileSync(`${root}-other/a.txt`, "x");
  expect(() => F.read(root, "../files-other/a.txt")).toThrow("outside");
});

test("says plainly what cannot be opened", () => {
  fs.writeFileSync(path.join(root, "a.pdf"), Buffer.from([37, 80, 0, 1]));
  fs.mkdirSync(path.join(root, "dir"));
  expect(() => F.read(root, "a.pdf")).toThrow("not a text file");
  expect(() => F.read(root, "nope.txt")).toThrow("no file named nope.txt");
  expect(() => F.read(root, "dir")).toThrow("no file named dir");
  expect(() => F.write(root, "dir", "x")).toThrow("a folder");
  expect(() => F.write(root, "", "x")).toThrow("name");
});

test("a picture comes as a picture and a long file is cut", () => {
  fs.writeFileSync(path.join(root, "a.png"), "png");
  expect(F.read(root, "a.png")).toEqual({ type: "image", mimeType: "image/png", data: Buffer.from("png").toString("base64") });
  fs.writeFileSync(path.join(root, "long.txt"), "x".repeat(1_000_000));
  const { text } = F.read(root, "long.txt");
  expect(text.length).toBeLessThan(201_000);
  expect(text).toEndWith("[cut here: the file is longer]");
});

test("nothing hidden, and nothing that acts when it is opened", () => {
  for (const name of [".mcp.json", ".codex/config.txt", "a/.b/c.md"]) {
    expect(() => F.write(root, name, "x")).toThrow("dot");
    expect(() => F.read(root, name)).toThrow("dot");
  }
  for (const name of ["run.command", "Quotes.terminal", "a.sh", "a.html", "a.docx", "README", "a.txt.app"]) expect(() => F.write(root, name, "x")).toThrow("must end in");
  fs.writeFileSync(path.join(root, "page.html"), "<p>hi"); fs.writeFileSync(path.join(root, "x.sh"), "rm");
  expect(F.read(root, "page.html").text).toBe("<p>hi");
  expect(() => F.read(root, "x.sh")).toThrow("kind of file");
  expect(F.list(root)).toEqual(["page.html (5 bytes)"]);
});

test("the folder has a limit, and replacing a file counts once", () => {
  F.write(root, "a.txt", "x".repeat(60), 100);
  F.write(root, "a.txt", "x".repeat(90), 100);
  expect(() => F.write(root, "b.txt", "x".repeat(20), 100)).toThrow("full");
});
