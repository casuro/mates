// What an app built here shares with one built in Casuro's cloud. The two .json files are made by scripts/local-apps-shared.mjs.

const fs = require("node:fs");
const path = require("node:path");

const read = (name) => JSON.parse(fs.readFileSync(path.join(__dirname, name), "utf8"));
let shared, starter;

module.exports = {
  /** { prompt, review, locked, forbidden, notes } */
  shared: () => (shared ||= read("shared.json")),
  /** The starter's files, { path: text }. */
  starter: () => (starter ||= read("starter.json")),
  /** What an app begins with, as Bun reads it. */
  packages: { get manifest() { return module.exports.starter()["package.json"]; }, get lock() { return module.exports.starter()["bun.lock"]; } },
  /** Writes them all into a folder that has nothing in it. */
  writeStarter(dir) {
    fs.mkdirSync(dir, { recursive: true });
    if (fs.readdirSync(dir).length) throw new Error("There is something in that folder already.");
    for (const [name, text] of Object.entries(module.exports.starter())) {
      const file = path.join(dir, name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
    }
  },
};
