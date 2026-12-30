// The microphone, for the calls of the window's own page and nothing else: not another page, not a frame in it, not the camera. macOS asks the person
// first, the first time.

/** An answer for `setPermissionRequestHandler`. `window`: () => the app's window, or null. `ask`: () => a promise of whether macOS lets the app hear. */
function windowMicrophone({ window, ask }) {
  return (contents, permission, done, details = {}) => {
    const win = window(), kinds = details.mediaTypes || [];
    const ours = Boolean(win) && !win.isDestroyed() && contents === win.webContents && details.isMainFrame === true;
    if (!ours || permission !== "media" || kinds.length !== 1 || kinds[0] !== "audio") return done(false);
    Promise.resolve().then(ask).then((yes) => done(yes === true), () => done(false));
  };
}

module.exports = { windowMicrophone };
