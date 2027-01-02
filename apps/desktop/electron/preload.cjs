// The one door between the window's page and the main process: `window.api`, as src/types.ts has it.

const { contextBridge, ipcRenderer } = require("electron");

const call = (channel) => async (...args) => {
  try { return await ipcRenderer.invoke(channel, ...args); } catch (e) {
    // Electron puts its own words in front of the message, which is written for the person.
    throw new Error(String(e?.message || e).replace(/^Error invoking remote method '[^']*': (?:Error: )?/, ""));
  }
};
const listen = (channel) => (cb) => {
  const on = (_e, ...args) => cb(...args);
  ipcRenderer.on(channel, on);
  return () => ipcRenderer.removeListener(channel, on);
};

contextBridge.exposeInMainWorld("api", {
  state: call("state"), onState: listen("on:state"),
  chat: call("chat"), older: call("older"), onItem: listen("on:item"), onCleared: listen("on:cleared"), onOpen: listen("on:open"), inView: call("inView"),
  setNotifications: call("setNotifications"), openNotificationSettings: call("openNotificationSettings"),
  checkAgents: call("checkAgents"), templates: call("templates"), installUpdate: call("installUpdate"), onSettings: listen("on:settingsPage"),
  create: call("create"), update: call("update"), remove: call("remove"),
  send: call("send"), stop: call("stop"), seen: call("seen"), clearChat: call("clearChat"),
  mateShare: { get: call("mateShare.get"), copy: call("mateShare.copy"), prepare: call("mateShare.prepare"), stop: call("mateShare.stop") },
  standIn: call("standIn"), drafting: call("drafting"),
  answer: call("answer"), known: call("known"), forget: call("forget"),
  notes: call("notes"), saveNotes: call("saveNotes"), onNotes: listen("on:notes"),
  routines: call("routines"), saveRoutine: call("saveRoutine"), removeRoutine: call("removeRoutine"), runRoutine: call("runRoutine"), onRoutines: listen("on:routines"),
  browser: { show: call("browser.show"), go: call("browser.go"), page: call("browser.page"), onPage: listen("on:page") },
  logins: { list: call("logins.list"), remove: call("logins.remove"), answer: call("logins.answer"), onAsk: listen("on:loginAsk") },
  usage: { get: call("usage.get"), refresh: call("usage.refresh"), onUsage: listen("on:usage") },
  speech: { start: call("speech.start"), stop: call("speech.stop"), remove: call("speech.remove"), onSpeech: listen("on:speech") },
  openCall: call("openCall"),
  activity: { get: call("activity.get"), onActivity: listen("on:activity") },
  apps: {
    ...Object.fromEntries(["create", "cover", "get", "chat", "older", "send", "stop", "seen", "answer", "publish", "retry", "rename", "pause", "resume", "remove", "openWeb", "openFolder", "getKit", "setHost", "setRuns"].map((n) => [n, call(`apps.${n}`)])),
    preview: { show: call("apps.preview.show"), reload: call("apps.preview.reload"), go: call("apps.preview.go"), still: call("apps.preview.still"), stop: call("apps.preview.stop"), start: call("apps.preview.start"), usage: call("apps.preview.usage"), onPage: listen("on:appPage") },
    onApp: listen("on:app"),
  },
  appSettings: {
    ...Object.fromEntries(["open", "close", "olderVersions", "restore", "connectGithub", "pickGithub", "cancelGithub", "retryGithub", "disconnectGithub", "saveSecret", "removeSecret", "setWho", "addPerson", "setPersonRole", "removePerson"].map((n) => [n, call(`appSettings.${n}`)])),
    onChange: listen("on:appSettings"),
  },
  settings: {
    // The list of backends.cjs, which a sandboxed preload cannot load.
    ...Object.fromEntries(["get", "close", "openWeb", "calls", "spent", "moveCredits", "setModel", "chooseModel", "setSkill", "saveSkill", "archiveSkill", "skillFile", "readSkillFile", "renameOrganization", "chooseLogo", "deleteOrganization", "invite", "inviteLink", "resendInvite", "setRole", "setDisabled", "removeMember", "setOwnerOnly", "setLimit", "channels", "log", "invoices", "setOverageLimit", "setPhoneApproval", "declinePhone", "switchOffPhone", "createKey", "deactivateKey", "deleteKey", "connectAgent", "setAgent", "newAgentCode", "removeAgent"].map((n) => [n, call(`settings.${n}`)])),
    onSettings: listen("on:settings"),
  },
  projects: {
    ...Object.fromEntries(["create", "rename", "archive", "people", "board", "leave", "addCard", "changeCard", "moveCard", "startCard", "removeCard"].map((n) => [n, call(`projects.${n}`)])),
    onBoard: listen("on:board"),
  },
  phone: {
    ...Object.fromEntries(["get", "calls", "said", "check", "addCard", "askAdminForCard", "search", "buy", "cancelRequest", "switchOff", "verify", "forgetPhone", "setPin", "clearPin"].map((n) => [n, call(`phone.${n}`)])),
    onPhone: listen("on:phone"), onCalls: listen("on:calls"),
  },
  screen: { get: call("screen.get"), connect: call("screen.connect"), write: call("screen.write"), close: call("screen.close"), onScreen: listen("on:screen"), onData: listen("on:screenData") },
  mac: { state: call("mac.state"), toggle: call("mac.toggle"), stop: call("mac.stop"), choose: call("mac.choose"), setAutopilot: call("mac.setAutopilot"), setText: call("mac.setText"), onState: listen("on:mac"),
    lessons: { ...Object.fromEntries(["list", "save", "remove", "file", "read", "start", "shared", "share", "stopSharing", "look", "add"].map((n) => [n, call(`mac.lessons.${n}`)])), onLessons: listen("on:lessons"), onUnsent: listen("on:lessonUnsent") } },
  avatars: { ...Object.fromEntries(["makers", "start", "own", "redraft", "choose", "again", "drop"].map((n) => [n, call(`avatars.${n}`)])), on: listen("on:avatar") },
  textSize: { get: call("textSize.get"), set: call("textSize.set"), onSize: listen("on:textSize") },
  loginStart: { get: call("loginStart.get"), set: call("loginStart.set") },
  wallpaper: call("wallpaper"),
  signIn: call("signIn"), signOut: call("signOut"), useServer: call("useServer"), openWorkspace: call("openWorkspace"), makeOrganization: call("makeOrganization"), takeStep: call("takeStep"),
  accountDeletion: call("accountDeletion"), deleteAccount: call("deleteAccount"),
  trouble: { tell: call("trouble.tell"), get: call("trouble.get"), open: call("trouble.open"), save: call("trouble.save"), ready: call("trouble.ready"), onReport: listen("on:report") },
  openFiles: call("openFiles"), openLink: call("openLink"),
});
