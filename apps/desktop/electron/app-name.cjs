// The name a run goes by, and so its own folder and Keychain entry. A run from source, or a test, must
// never open the installed app's mates or take over its Keychain entry, so it goes by another name.

const path = require("node:path");

const NAME = require("../package.json").productName;

/**
 *   packaged   this is the installed app
 *   env        MATES_USER_DATA, set by tests, is a folder of the test's own
 *   appData    Electron's appData folder, for a run from source
 */
function runName({ packaged, env = {}, appData = "" }) {
  if (packaged) return { name: NAME, userData: null };
  const name = env.MATES_USER_DATA ? `${NAME} e2e` : `${NAME} Dev`;
  return { name, userData: env.MATES_USER_DATA || path.join(appData, name) };
}

/** Before anything asks Electron for a path. The installed app is left as it is. */
function applyRunName(app, env = process.env) {
  const packaged = app.isPackaged && !process.defaultApp;
  const { name, userData } = runName({ packaged, env, appData: app.getPath("appData") });
  if (packaged) return;
  app.setName(name);
  app.setPath("userData", userData);
}

module.exports = { runName, applyRunName };
