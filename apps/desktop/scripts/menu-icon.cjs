// Draws the menu bar's icon from assets/menu-icon.svg: `bunx electron scripts/menu-icon.cjs`. Only needed when that changes; what it makes is kept in
// the repository: electron/menuTemplate.png and @2x, black on clear, 18 points high as macOS wants it.
const { app, BrowserWindow } = require("electron");
const fs = require("node:fs");
const path = require("node:path");

const mark = fs.readFileSync(path.join(__dirname, "../assets/menu-icon.svg"), "utf8");
async function draw(svg, size) {
  const img = new Image();
  img.src = `data:image/svg+xml;base64,${btoa(svg)}`;
  await img.decode();
  const c = Object.assign(document.createElement("canvas"), { width: size, height: size }), edge = size / 18;
  c.getContext("2d").drawImage(img, edge, edge, size - 2 * edge, size - 2 * edge);
  return c.toDataURL("image/png").split(",")[1];
}
app.dock?.hide();
void app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false });
  await win.loadURL("about:blank");
  for (const [size, name] of [[18, "menuTemplate.png"], [36, "menuTemplate@2x.png"]]) {
    const png = await win.webContents.executeJavaScript(`(${draw})(${JSON.stringify(mark)}, ${size})`);
    fs.writeFileSync(path.join(__dirname, "../electron", name), Buffer.from(png, "base64"));
  }
  app.quit();
});
