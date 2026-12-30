// Draws the app's icon from a square picture: `bunx electron scripts/dist-icon.cjs <picture.png>`. Only needed when the
// picture changes; what it makes is kept in the repository.
//
//   assets/icon.png   1024 x 1024, clear corners
//   build/icon.icns   every size macOS asks for, read by electron-builder
//
// On Apple's grid a Mac icon is 824 points wide in a 1024 canvas, with continuous corners and a soft
// shadow under it. The picture fills its own canvas, as an iPhone icon does; the corners are cut here.
const { app, BrowserWindow } = require("electron");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const at = (p) => path.join(__dirname, "..", p);
const SOURCE = process.argv.slice(1).filter((a) => a.endsWith(".png")).map((a) => path.resolve(a))[0];
if (!SOURCE) { console.error("usage: bunx electron scripts/dist-icon.cjs <picture.png>"); process.exit(2); }
const SIZES = [16, 32, 128, 256, 512].flatMap((s) => [[s, `icon_${s}x${s}.png`], [s * 2, `icon_${s}x${s}@2x.png`]]);

async function draw(src, widths) {
  const img = new Image();
  img.src = src;
  await img.decode();
  const canvas = (w) => Object.assign(document.createElement("canvas"), { width: w, height: w });

  // One quarter of the outline, from the middle of the top edge to the middle of the right one, turned
  // four times: the curve Apple draws for continuous corners.
  const S = 824, R = 185.4, half = S / 2;
  const corner = [
    ["L", [1.528665, 0]],
    ["C", [1.08849296, 0], [0.86840694, 0], [0.63149379, 0.07491139]],
    ["C", [0.37282383, 0.16905956], [0.16905956, 0.37282383], [0.07491139, 0.63149379]],
    ["C", [0, 0.86840694], [0, 1.08849296], [0, 1.528665]],
  ];
  const outline = new Path2D();
  for (let turn = 0; turn < 4; turn++) {
    const a = (turn * Math.PI) / 2;
    const put = ([dx, dy]) => {
      const x = half - dx * R, y = -half + dy * R;
      return [512 + x * Math.cos(a) - y * Math.sin(a), 512 + x * Math.sin(a) + y * Math.cos(a)];
    };
    corner.forEach(([kind, ...points], i) => {
      const flat = points.flatMap(put);
      if (kind === "C") outline.bezierCurveTo(...flat);
      else if (turn === 0 && i === 0) outline.moveTo(...flat);
      else outline.lineTo(...flat);
    });
  }
  outline.closePath();

  const full = canvas(1024);
  const g = full.getContext("2d");
  g.imageSmoothingQuality = "high";
  g.save();
  g.shadowColor = "rgba(0,0,0,0.3)";
  g.shadowBlur = 20;
  g.shadowOffsetY = 10;
  g.fillStyle = "#fff";
  g.fill(outline);
  g.restore();
  g.save();
  g.clip(outline);
  g.drawImage(img, 100, 100, S, S);
  g.restore();

  return widths.map((w) => {
    // Halved step by step: one big jump down drops pixels and small sizes come out rough.
    let from = full;
    while (from.width > w) {
      const to = canvas(Math.max(w, from.width / 2));
      const t = to.getContext("2d");
      t.imageSmoothingQuality = "high";
      t.drawImage(from, 0, 0, to.width, to.width);
      from = to;
    }
    return from.toDataURL("image/png").split(",")[1];
  });
}

app.dock?.hide();
app.setPath("userData", fs.mkdtempSync(path.join(os.tmpdir(), "mates-icon-")));
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false });
  await win.loadURL("data:text/html,");
  const src = `data:image/png;base64,${fs.readFileSync(SOURCE).toString("base64")}`;
  const made = await win.webContents.executeJavaScript(`(${draw})(${JSON.stringify(src)}, ${JSON.stringify(SIZES.map(([w]) => w))})`);
  const set = path.join(app.getPath("userData"), "icon.iconset");
  fs.mkdirSync(set);
  SIZES.forEach(([, name], i) => fs.writeFileSync(path.join(set, name), Buffer.from(made[i], "base64")));
  fs.copyFileSync(path.join(set, "icon_512x512@2x.png"), at("assets/icon.png"));
  execFileSync("iconutil", ["-c", "icns", set, "-o", at("build/icon.icns")]);
  console.log("made assets/icon.png and build/icon.icns");
  app.quit();
}).catch((e) => { console.error(e); app.exit(1); });
