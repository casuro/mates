// What went wrong and has to be found again later: the app started from the Finder has nowhere else to say it. One line
// each, with its time, in `file`: app.log in the app's folder. Its owner may send it to support, so nobody's words, names,
// addresses or tokens belong here. No Electron: tests run it.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const MOST = 256 * 1024; // then a new one is begun, and the one before is kept beside it
const LONGEST = 48 * 1024; // of what is shown and sent: its end

function createLog(file, now = () => new Date(), print = console.error) {
  const log = (line) => {
    const said = String(line).replace(/\s+/g, " ").slice(0, 500);
    print.call(console, `[mates] ${said}`);
    keep(said);
  };
  function keep(said) {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      if ((fs.statSync(file, { throwIfNoEntry: false })?.size || 0) > MOST) fs.renameSync(file, `${file}.old`);
      fs.appendFileSync(file, `${now().toISOString()} ${said}\n`, { mode: 0o600 });
    } catch { /* it was said above */ }
  }

  /** Every line this app's own files print about a failure is kept too, without the error's own words. Other programs' lines, which may hold a token, are not. */
  log.hear = (at = console) => {
    const { error } = at;
    at.error = (...args) => {
      error.apply(at, args);
      const line = args.length === 1 && typeof args[0] === "string" && plain(args[0]);
      if (line) keep(line);
    };
  };

  /** The end of what is kept, whole lines of it. */
  log.read = () => {
    const both = [`${file}.old`, file].map((f) => { try { return fs.readFileSync(f, "utf8"); } catch { return ""; } }).join("");
    if (both.length <= LONGEST) return both;
    const end = both.slice(-LONGEST);
    return end.slice(end.indexOf("\n") + 1);
  };
  return log;
}

/** No path, address or quoted words, whatever a line has of them. */
const bare = (text) => text.replace(/["“`][^"”`]*["”`]/g, "…").replace(/\S+@\S+/g, "…").replace(/\b\w+:\/\/\S+/g, "…").replace(/(^|[\s(])~?\/[^\s)]+/g, "$1…");

const CODES = new Set([...Object.keys(os.constants.errno), "ENOTFOUND", "EAI_AGAIN"]);
/** What says why without anybody's words: a system's code, or the status of an answer. */
function codeIn(text) {
  const word = String(text).match(/\bE[A-Z_]{3,}\b/g)?.find((w) => CODES.has(w) || /^ERR_[A-Z_]+$/.test(w));
  return word ?? /\b(?:HTTP|status)(?: code)? ([1-5]\d\d)\b/i.exec(text)?.[1] ?? "";
}

/**
 * A line as our own files print them, "[mates] what failed: why", with only a code left of the why: an error may quote a file,
 * a chat or an address. null for a line of somebody else.
 */
function plain(text) {
  const own = /^\[(mates|apps|wingmate)\] ([^\n]*?)(?::(?=\s)([^]*))?$/.exec(text);
  if (!own) return null;
  const code = own[3] ? codeIn(own[3]) : "";
  return `${own[1] === "mates" ? "" : `${own[1]}: `}${bare(own[2]).trim()}${code ? ` (${code})` : ""}`.slice(0, 300);
}

// Their words name only parts of the program ("Cannot read properties of undefined (reading 'mates')").
const OF_CODE = new Set(["TypeError", "ReferenceError", "RangeError"]);
/** An error nobody expected: its kind, its code and where in the app it came from. Any other error's words stay out of it. `error` may come from the window, as { name, message, stack }. */
function describe(error) {
  const e = error && typeof error === "object" ? error : {}, is = (v, how) => typeof v === "string" && how.test(v);
  const name = is(e.name, /^\w{1,40}$/) ? e.name : "Error", message = String(e.message ?? ""), stack = String(e.stack ?? "");
  const said = OF_CODE.has(name) && /^[^"`\n]{1,160}$/.test(message) ? message : /Minified React error #\d+/.exec(message)?.[0] ?? "";
  const code = is(e.code, /^[A-Z][A-Z0-9_]{2,40}$/) ? e.code : codeIn(message);
  const from = [...stack.matchAll(/^\s*at .*?([\w.-]+\.(?:cjs|mjs|js|tsx?)):(\d+)(?::(\d+))?\)?$/gm)].slice(0, 6).map(([, f, l, c]) => `${f}:${l}${c ? `:${c}` : ""}`);
  return [name, said && `"${said}"`, code && `(${code})`, from.length && `at ${from.join(" < ")}`].filter(Boolean).join(" ");
}

module.exports = { createLog, describe, plain, MOST, LONGEST };
