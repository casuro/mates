// The menu of a right click, in every page the app shows: Electron has none of its own.

const GUESSES = 5;

/** What it holds for what was clicked, as Electron's `context-menu` tells it. Empty: no menu. */
function itemsFor(p, { contents, copy }) {
  const groups = [], can = p.editFlags ?? {}, selected = Boolean(p.selectionText?.trim());
  if (p.isEditable && p.misspelledWord) {
    groups.push([
      ...p.dictionarySuggestions.slice(0, GUESSES).map((word) => ({ label: word, click: () => contents.replaceMisspelling(word) })),
      { label: "Learn Spelling", click: () => contents.session.addWordToSpellCheckerDictionary(p.misspelledWord) },
    ]);
  }
  if (/^(https?|mailto):/i.test(p.linkURL || "")) groups.push([{ label: "Copy Link", click: () => copy(p.linkURL.replace(/^mailto:/i, "")) }]);
  if (p.isEditable) groups.push([
    { label: "Cut", enabled: Boolean(can.canCut), click: () => contents.cut() },
    { label: "Copy", enabled: Boolean(can.canCopy), click: () => contents.copy() },
    { label: "Paste", enabled: Boolean(can.canPaste), click: () => contents.paste() },
  ]);
  else if (selected) groups.push([{ label: "Copy", enabled: can.canCopy !== false, click: () => contents.copy() }]);
  return groups.flatMap((g, i) => (i ? [{ type: "separator" }, ...g] : g));
}

function addContextMenus({ app, Menu, BrowserWindow, clipboard, window }) {
  app.on("web-contents-created", (_e, contents) => {
    contents.on("context-menu", (_event, params) => {
      const items = itemsFor(params, { contents, copy: (text) => clipboard.writeText(text) });
      if (items.length) Menu.buildFromTemplate(items).popup({ window: BrowserWindow.fromWebContents(contents) ?? window() ?? undefined, frame: params.frame ?? undefined });
    });
  });
}

module.exports = { addContextMenus, itemsFor };
