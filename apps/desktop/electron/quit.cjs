// Quit asks first, only while mates are at work on this Mac: what they are doing would be cut off. Mates that wait for their owner, and those at work
// on Mates Cloud, lose nothing. Never when the Mac itself is shutting down.

const SHUTTING = 60_000; // ms after which a shutdown that did not come is forgotten

/** The question, or null when there is nothing to lose. */
function question({ names = [], other = false, building = false }) {
  if (names.length === 1) return `Quit while ${names[0]} is working?`;
  if (names.length === 2) return `Quit while ${names[0]} and ${names[1]} are working?`;
  if (names.length > 2) return `Quit while ${names.length} mates are working?`;
  if (other) return "Quit while a mate is working?";
  return building ? "Quit while an app is being built?" : null;
}

/** `working`: () => what `question` takes. `window`: () => the app's window, or null. `leave`: quits. */
function createQuit({ dialog, powerMonitor, window, working, leave, now = Date.now }) {
  let sure = false, asking = false, shutting = -Infinity;
  powerMonitor.on("shutdown", () => { shutting = now(); });
  return {
    /** For `before-quit`: true when it must not go on, because the person is asked. A yes quits again, without a question. */
    asks() {
      if (asking) return true;
      if (sure || now() - shutting < SHUTTING) return false;
      const message = question(working());
      if (!message) return false;
      asking = true;
      const win = window(), box = { type: "question", message, buttons: ["Quit", "Cancel"], defaultId: 1, cancelId: 1 };
      void (win && !win.isDestroyed() && win.isVisible() && !win.isMinimized() ? dialog.showMessageBox(win, box) : dialog.showMessageBox(box))
        .then(({ response }) => { asking = false; if (response === 0) { sure = true; leave(); } }, () => { asking = false; });
      return true;
    },
  };
}

module.exports = { createQuit, question };
