// The icon in the menu bar: who needs the person, who is at work, and the way into the app while it has no window.
// Its picture is a template image, which macOS draws for a light or a dark menu bar (scripts/menu-icon.cjs makes it).

const path = require("node:path");

const MOST = 8; // names under one heading

/** The menu: `needs` and `working` are lists of { id, name }. */
function menuFor({ needs, working }, { name, openMate, openApp, quit }) {
  const group = (label, list) => (list.length ? [{ label, enabled: false }, ...list.slice(0, MOST).map((m) => ({ label: m.name, click: () => openMate(m.id) })), { type: "separator" }] : []);
  return [...group("Needs you", needs), ...group("Working", working), { label: `Open ${name}`, click: openApp }, { label: "Quit", click: quit }];
}

/** Who is where in what the window is told (`State`). One that needs the person is not listed as working too. */
function whoOf({ mates = [], needs = [] }) {
  const waited = new Set(needs.map((n) => n.mateId)), of = (list) => list.map(({ id, name }) => ({ id, name }));
  return { needs: of(mates.filter((m) => waited.has(m.id))), working: of(mates.filter((m) => m.status === "working" && !waited.has(m.id))) };
}

function createMenuIcon({ Tray, Menu, nativeImage, ...does }) {
  const picture = nativeImage.createFromPath(path.join(__dirname, "menuTemplate.png")); // and menuTemplate@2x.png beside it
  picture.setTemplateImage(true);
  const tray = new Tray(picture);
  let was = "";
  tray.setToolTip(does.name);
  return {
    /** Only a change makes a new menu: one that is open would shut. */
    look(state) {
      const who = whoOf(state), is = JSON.stringify(who);
      if (is === was) return;
      was = is;
      tray.setContextMenu(Menu.buildFromTemplate(menuFor(who, does)));
    },
  };
}

module.exports = { createMenuIcon, menuFor, whoOf };
