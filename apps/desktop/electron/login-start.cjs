// Start at login: macOS keeps the setting itself (System Settings > General > Login Items), so it is asked each time. Off until the person switches it on.

/** `installed`: only the installed app may be a login item; a run from source would start Electron. */
function createLoginStart({ app, installed = app.isPackaged }) {
  return {
    /** null: not offered here. */
    get: () => (installed ? app.getLoginItemSettings().openAtLogin === true : null),
    set(on) {
      if (!installed) throw new Error("This is not available here.");
      app.setLoginItemSettings({ openAtLogin: on === true });
      const { openAtLogin, status } = app.getLoginItemSettings();
      if (on === true && !openAtLogin) throw new Error(status === "requires-approval" ? `Allow ${app.name} in System Settings > General > Login Items.` : "This could not be switched on. Try again.");
    },
    /** This start was macOS's, at login: no window then. */
    quietly: () => installed && app.getLoginItemSettings().wasOpenedAtLogin === true,
  };
}

module.exports = { createLoginStart };
