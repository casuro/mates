// The desktop behind Wingmate in the first steps (src/first/scenes/Wingmate.tsx): a small copy of a picture macOS brings, made on the Mac it runs on.
// The pictures are Apple's, so none comes with the app, and the page cannot name another.

const { execFile } = require("node:child_process");
const fs = require("node:fs/promises"), os = require("node:os"), path = require("node:path");

const FOLDER = "/System/Library/Desktop Pictures";
/** The best first. Which are there depends on the macOS. */
const PICTURES = ["Sonoma.heic", "iMac Blue.heic", "Mac Blue.heic", "Radial Sky Blue.heic"];
/** px, the longer side: as wide as the scene is on a screen with two pixels to a point. */
const SIZE = 1688;

/** By macOS's own tool: Electron cannot read these, and its thumbnails are at times only the icon of a file. */
const shrink = (from, to) => new Promise((done, failed) => {
  execFile("/usr/bin/sips", ["-s", "format", "jpeg", "-s", "formatOptions", "82", "-Z", String(SIZE), from, "--out", to], { timeout: 15_000 }, (e) => (e ? failed(e) : done()));
});

function createWallpaper({ folder = FOLDER, make = shrink } = {}) {
  async function read() {
    for (const name of PICTURES) {
      const from = path.join(folder, name);
      let dir;
      try {
        await fs.access(from);
        dir = await fs.mkdtemp(path.join(os.tmpdir(), "mates-wallpaper-"));
        const to = path.join(dir, "small.jpg");
        await make(from, to);
        return `data:image/jpeg;base64,${(await fs.readFile(to)).toString("base64")}`;
      } catch { /* the next one */ } finally { if (dir) await fs.rm(dir, { recursive: true, force: true }).catch(() => {}); }
    }
    return null;
  }
  let picture;
  /** A data address, made once. null: there is none, and the scene paints its own. */
  return () => (picture ??= read());
}

module.exports = { createWallpaper, PICTURES };
