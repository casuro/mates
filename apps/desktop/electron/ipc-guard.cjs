// The window's channels answer the window's own page and nothing else. The app also shows pages that
// are not its own (a mate's browser, another place's site), and none of them may reach a channel meant
// for the window: every handler goes through here, which checks that the sender is the window's own
// main frame.

const fromMainFrame = (win, e) => Boolean(win) && !win.isDestroyed() && e?.sender === win.webContents && Boolean(e.senderFrame) && e.senderFrame === win.webContents.mainFrame;

/** `ipcMain.handle`, refusing a sender that `isOurs(event)` does not accept. */
function guardIpc(ipcMain, isOurs) {
  return {
    handle(channel, fn) {
      ipcMain.handle(channel, (e, ...args) => {
        if (!isOurs(e)) throw new Error("Not allowed");
        return fn(...args);
      });
    },
  };
}

module.exports = { guardIpc, fromMainFrame };
