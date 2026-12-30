// The sites a mate may open without asking. A site is a host as an address bar shows it.

/** The host of an address or of a bare name such as "calendar.google.com"; null for anything else. */
function siteOf(text) {
  const said = String(text || "").trim();
  let u; try { u = new URL(/^https?:\/\//i.test(said) ? said : `https://${said}`); } catch { return null; }
  if (u.username || u.password || !/^[^.]+(\.[^.]+)+$/.test(u.hostname)) return null;
  return u.host.replace(/^www\./, "");
}

// Only what is certainly an address: written with http or www, or a bare name with a common ending.
// "report.md" and "Smith.Bo" are not; and the name after an @ is a person's, not a site to go to.
const ADDRESS = /(?<![\w@.-])(?:https?:\/\/|www\.)[^\s<>"'`()[\]{}]+|(?<![\w@./-])(?:[a-z0-9-]+\.)+(?:com|org|net|io|ai|co|app|dev|eu|de|fr|es|it|nl|be|at|ch|uk|us|ca|au|in|jp|se|no|dk|fi|pl|pt|ie|nz|br|gov|edu|shop|store)(?![\w@-]|\.\w)/gi;
/** The sites named in a message its owner wrote. Never used on text from a page, a file or a mate. */
const sitesIn = (text) => [...new Set((String(text).match(ADDRESS) || []).map((a) => siteOf(a.replace(/[.,;:!?]+$/, ""))).filter(Boolean))];

const MOST = 500;
/** What an owner lets a mate do without asking, `list`, with one more: { site } opens a site, { site, button } presses one button there. */
function withKnown(list, item) {
  const site = siteOf(item?.site), button = item?.button ? String(item.button).slice(0, 500) : undefined;
  if (!site) throw new Error("That is not a site.");
  const one = { site, ...(button ? { button } : {}) };
  return list.some((k) => isSame(k, one)) ? list : [...list, one].slice(-MOST);
}
const isSame = (a, b) => a.site === b.site && (a.button || null) === (b.button || null);

module.exports = { siteOf, sitesIn, withKnown, isSame };
