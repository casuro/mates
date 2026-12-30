// electron e2e/old-cookies.cjs <data folder> <mate id> <url> <name=value>
// Leaves a data folder as the app before saved logins left it: a cookie in that mate's own browser.
const { app, session } = require("electron");
const [data, mate, url, pair] = process.argv.slice(2), [name, value] = pair.split("=");
app.setPath("userData", data); app.dock?.hide(); app.setActivationPolicy?.("accessory");
app.whenReady().then(async () => {
  const ses = session.fromPartition(`persist:mate-${mate}`);
  await ses.cookies.set({ url, name, value, expirationDate: Date.now() / 1000 + 86400 }); await ses.cookies.flushStore();
  app.quit();
}).catch((e) => { console.error(e); process.exit(1); });
