// The logins the person saved for their mates, and the cookies that would be gone when the app quits: one
// file, unreadable without the key in their Keychain. No Electron here, so tests run it.
//
//   secrets  { available(), encrypt(text), decrypt(kept) }, both text (main.cjs)
//
// A password leaves here only through `get`, for browser.cjs to put into the page of its own site.

const fs = require("node:fs");
const { writeFile } = require("./store.cjs");

function createLogins({ file, secrets }) {
  const available = () => { try { return secrets.available(); } catch { return false; } };
  let kept = null; // { logins: { [site]: { username, password } }, cookies: [...] }
  function all() {
    if (kept) return kept;
    const none = { logins: {}, cookies: [] };
    if (!available()) return none; // asked again next time: the Keychain may be opened by then
    let locked; try { locked = fs.readFileSync(file, "utf8"); } catch (e) { if (e.code !== "ENOENT") throw new Error("The saved logins could not be opened."); }
    try {
      const was = locked === undefined ? none : JSON.parse(secrets.decrypt(locked));
      if (!was.logins || typeof was.logins !== "object" || !Array.isArray(was.cookies)) throw new Error();
      kept = was;
    }
    catch { fs.renameSync(file, `${file}.unreadable-${Date.now()}`); kept = none; } // never written over
    return kept;
  }
  function write(patch) {
    if (!available()) throw new Error("The Keychain is not available, so nothing was saved.");
    const next = { ...all(), ...patch };
    writeFile(file, secrets.encrypt(JSON.stringify(next)));
    kept = next;
  }
  const get = (site) => { const { logins } = all(); return Object.hasOwn(logins, site) ? { ...logins[site] } : null; };
  return {
    available, get,
    list: () => Object.entries(all().logins).map(([site, { username }]) => ({ site, username })).sort((a, b) => a.site.localeCompare(b.site)),
    /** One for each site: the last one saved. */
    save: ({ site, username, password }) => write({ logins: { ...all().logins, [site]: { username, password } } }),
    remove(site) { if (!get(site)) return; const { [site]: _gone, ...logins } = all().logins; write({ logins }); },
    cookies: () => all().cookies,
    /** Written only when they differ: pages set the same ones again and again. */
    saveCookies(cookies) { if (available() && JSON.stringify(cookies) !== JSON.stringify(all().cookies)) write({ cookies }); },
  };
}

module.exports = { createLogins };
