// The program behind Wingmate (mac-control.cjs), which works on the whole Mac. It does not come with the app. A build that names a download
// (mac-helper.json) fetches it on the first press, into a folder named by what it is, so a newer one takes the place of the last; one that
// names none uses the program built on this Mac with native/mac/build.sh. Beside it are the models it hears with, fetched behind the first use: until they
// are here it hears with what macOS brings.

const { execFile } = require("node:child_process");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { promisify } = require("node:util");
const { failedFetch, fetchFile } = require("./fetch-file.cjs");

/** What is set around the app to try things out. Not in a built one: whoever starts it could have it run a program of theirs as its own. */
const trying = (env = process.env, from = __dirname) => (/\.asar[/\\]/.test(from) ? {} : Object.fromEntries(Object.entries(env).filter(([name]) => name.startsWith("MATES_MAC_"))));

/** One zip with the program at its top: { url, size, sha256, program: "MatesMac.app/Contents/MacOS/..." }. Whoever
 *  publishes builds writes it as mac-helper.json beside this file. Without it, the program is one built on this Mac (`local`). */
const readJson = (name) => { try { return JSON.parse(fs.readFileSync(path.join(__dirname, name), "utf8")); } catch { return null; } };
const FILE = readJson("mac-helper.json");
/** The models, as their makers publish them, each file by its hash: [{ to, url, size, sha256 }]. */
const SPEECH = readJson("speech-files.json");
const STUCK = 20_000; // ms without a byte

const run = promisify(execFile);
const unzip = (file, dir) => run("/usr/bin/ditto", ["-xk", file, dir]);
/** macOS lists an app under Accessibility only when it knows of it, and nobody ever opens this one in the Finder. */
const makeKnown = (app) => run("/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister", ["-f", app]);

/** Where one built on this Mac may be: in the app's own folder, or, run from source, where native/mac/build.sh puts it. */
const PROGRAM = "MatesMac.app/Contents/MacOS/MatesMac";
const builtHere = (dir) => [path.join(path.dirname(dir), "built", PROGRAM), path.join(__dirname, "../native/mac/out", PROGRAM)];

/** `built`: the path of one to use in place of any other. `local`: the paths to look at when there is none to fetch. */
function createMacEngine({ dir, built = trying().MATES_MAC_HELPER, file = FILE, local = builtHere(dir), speech = SPEECH, models = trying().MATES_MAC_MODELS, fetch, unpack = unzip, register = makeKnown, able = process.platform === "darwin" && process.arch === "arm64" }) {
  const home = file && path.join(dir, file.sha256.slice(0, 16));
  const own = () => built || (!file && local.find((p) => fs.existsSync(p))) || null; // looked for each time: it may be built while the app is open
  const program = () => own() || (file ? path.join(home, file.program) : local[0]);
  const allSpeech = path.join(path.dirname(dir), "speech"), ears = speech && path.join(allSpeech, createHash("sha256").update(JSON.stringify(speech)).digest("hex").slice(0, 16));
  let fetching = null, hearing = null, last = Promise.resolve();

  async function fetchIt(onProgress, stop) {
    const zip = `${home}.zip`, fresh = `${home}.new`;
    let told = -1;
    const onBytes = (n) => { const part = Math.floor((n / file.size) * 100); if (part > told) { told = part; onProgress(part / 100); } };
    try {
      await fs.promises.mkdir(dir, { recursive: true });
      await fetchFile({ ...file, name: "the program", to: zip, stop, stuck: STUCK, onBytes, fetch });
      await fs.promises.rm(fresh, { recursive: true, force: true });
      await unpack(zip, fresh);
      for (const name of await fs.promises.readdir(dir)) if (path.join(dir, name) !== fresh) await fs.promises.rm(path.join(dir, name), { recursive: true, force: true });
      await fs.promises.rename(fresh, home);
      await register(path.join(home, file.program.split("/")[0])).catch((e) => console.error(`[wingmate] macOS was not told of it: ${e.message}`)); // it is here all the same
    } catch (e) { throw failedFetch("Wingmate", e); }
  }

  /** File by file, so that one cut short goes on where it was. The folder has its name only when all of it is there. */
  async function fetchSpeech() {
    const fresh = `${ears}.new`, never = new AbortController().signal;
    await fs.promises.mkdir(fresh, { recursive: true });
    for (const name of await fs.promises.readdir(allSpeech)) if (path.join(allSpeech, name) !== fresh) await fs.promises.rm(path.join(allSpeech, name), { recursive: true, force: true });
    for (const f of speech) {
      const to = path.join(fresh, f.to);
      if (fs.statSync(to, { throwIfNoEntry: false })?.size === f.size) continue; // it was kept only when its hash was right
      await fs.promises.mkdir(path.dirname(to), { recursive: true });
      await fetchFile({ ...f, name: f.to, to, stop: never, stuck: STUCK, onBytes() {}, fetch });
    }
    await fs.promises.rename(fresh, ears);
  }

  return {
    /** The folder of the models, or null: then they are fetched, and the program has them the next time it starts. */
    speech() {
      if (models || !able || !speech) return models || null;
      if (fs.existsSync(ears)) return ears;
      hearing ??= fetchSpeech().catch((e) => console.error(`[wingmate] the speech models could not be fetched: ${e.message}`)).finally(() => { hearing = null; });
      return null;
    },
    available: () => Boolean(able && (own() || file)),
    ready: () => fs.existsSync(program()),
    program,
    /** Fetches it, once the one that was given up has let go. */
    get(onProgress) {
      fetching = new AbortController();
      const { signal } = fetching;
      return (last = last.catch(() => {}).then(() => fetchIt(onProgress, signal)));
    },
    /** Gives up a download under way. */
    stop: () => fetching?.abort(),
  };
}

module.exports = { createMacEngine, trying };
