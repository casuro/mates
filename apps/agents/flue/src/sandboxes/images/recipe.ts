// What is installed on the saved images new machines start from, whoever
// the provider is. scripts/build-images.ts has the provider in use turn
// each recipe into an image of its own (ProviderEntry.images, one small
// file per provider).
//
// A recipe starts from the provider's own base, whatever is on it already,
// so every step can run where its result is there: apt leaves an installed
// package alone, and anything fetched is checked for first. A base is
// Debian or Ubuntu on x86-64 with bash, a user `user` in /home/user, sudo
// without a password, and Node 22 or newer with npm.
import { existsSync, readFileSync } from "node:fs";
import { DESKTOP_TEMPLATE } from "../../instance";
import { COVER_BROWSERS_DIR, COVER_TOOLS_DIR } from "../app-cover";
import { RENDER_WALLPAPER_SH } from "../browser";
import { ENGINE_CHECK_SH, ENGINE_INSTALL_SH } from "../browser-engine";
import type { MachineKind } from "../providers/types";

export interface RecipeStep {
  /** For the log. */
  name: string;
  user: "root" | "user";
  /** Run by bash; a non-zero exit stops the build. */
  run: string;
  /** Files put on the machine before it runs, readable by everyone. */
  files?: { path: string; content: string }[];
  /** Fetches something that moves on, so no build reuses an earlier one's result. */
  fresh?: boolean;
}

export interface ImageRecipe {
  kind: MachineKind;
  /** The image's name, unless the provider's own variables say another. */
  name: string;
  cpus: number;
  memoryMb: number;
  steps: RecipeStep[];
  /** Run as the user on the finished machine; a non-zero exit stops the build. */
  check: string;
}

const apt = (packages: string[]) =>
  "export DEBIAN_FRONTEND=noninteractive; apt-get -o DPkg::Lock::Timeout=300 update -qq && " +
  `apt-get -o DPkg::Lock::Timeout=300 install -y -qq --no-install-recommends --no-upgrade ${packages.join(" ")}`;

// ---- a mate's computer ---------------------------------------------------------

// The viewer of a mate's screen: noVNC as E2B keeps it for its desktops, so
// that a screen looks the same everywhere, and the proxy behind it.
const NOVNC = { repo: "https://github.com/e2b-dev/noVNC.git", commit: "af7c2d17a92b04025a0b91c21b45dcbf7d3ff5e8" };
const WEBSOCKIFY = { repo: "https://github.com/novnc/websockify.git", tag: "v0.12.0" };

const NO_BLANKING = `[Desktop Entry]
Type=Application
Name=Disable Screen Blanking
Exec=sh -c "sleep 2; xset s off; xset s noblank; xset -dpms"
Hidden=false
NoDisplay=true
X-GNOME-Autostart-enabled=true
`;

const NO_ICONS = `<?xml version="1.0" encoding="UTF-8"?>
<channel name="xfce4-desktop" version="1.0">
  <property name="desktop-icons" type="empty">
    <property name="style" type="int" value="0"/>
  </property>
</channel>
`;

const desktop: ImageRecipe = {
  kind: "desktop",
  name: DESKTOP_TEMPLATE,
  // One XFCE session with a browser window per mate, mostly idle while the
  // model thinks, so two CPUs do. Memory is what the browser needs: at 2 GB,
  // two mates with a page open each (Wikipedia and GitHub, then YouTube and
  // a WebGL test) left 63 MB and no swap. 4 GB leaves room.
  cpus: 2,
  memoryMb: 4096,
  steps: [
    {
      // What view.sh (browser.ts) runs: a display per mate, XFCE on it, the
      // stream; what draws the name on the wallpaper; zstd for the profile
      // backups; and the programs a mate opens files with.
      name: "the desktop",
      user: "root",
      run: apt([
        ..."xvfb x11-utils x11-xserver-utils x11-apps xauth dbus-x11 x11vnc xdotool scrot".split(" "),
        ..."xfce4 xfce4-terminal adwaita-icon-theme elementary-xfce-icon-theme tango-icon-theme fonts-dejavu-core".split(" "),
        ..."python3-pip python3-numpy python3-gi python3-gi-cairo gir1.2-pango-1.0".split(" "),
        ..."libdbus-glib-1-2 libx11-xcb1 libgtk-3-bin".split(" "),
        ..."libreoffice gedit galculator pcmanfm xpdf ffmpeg".split(" "),
        ..."zstd git curl wget ca-certificates net-tools netcat-openbsd util-linux".split(" "),
      ]),
    },
    {
      name: "the screen's viewer",
      user: "root",
      run: [
        `test -e /opt/noVNC/vnc.html || { rm -rf /opt/noVNC && git clone -q ${NOVNC.repo} /opt/noVNC && git -C /opt/noVNC checkout -q ${NOVNC.commit}; }`,
        `test -e /opt/noVNC/utils/websockify/run || git clone -q --depth 1 --branch ${WEBSOCKIFY.tag} ${WEBSOCKIFY.repo} /opt/noVNC/utils/websockify`,
      ].join(" && "),
    },
    {
      // From Ubuntu 23.04 on, pip refuses to install for a user beside the
      // system's Python unless told; browser.ts installs that way too. An
      // older pip ignores the line.
      name: "pip for the user",
      user: "root",
      run: "printf '[global]\\nbreak-system-packages = true\\n' > /etc/pip.conf",
    },
    {
      // A base may come with a desktop of its own, whose programs would start
      // on every mate's screen as well (calendars, indexers, a second file
      // manager: about 90 MB a screen) and whose shortcuts would cover the
      // mate's name. The screen stays on: nobody is there to wake it.
      name: "a clean screen that stays on",
      user: "user",
      files: [
        { path: "/tmp/mate-desktop/no-blanking.desktop", content: NO_BLANKING },
        { path: "/tmp/mate-desktop/no-icons.xml", content: NO_ICONS },
      ],
      run: [
        "set -e; A=~/.config/autostart; X=~/.config/xfce4/xfconf/xfce-perchannel-xml; mkdir -p $A $X",
        'for f in /etc/xdg/autostart/*.desktop $A/*.desktop; do case "$(basename "$f")" in "*.desktop"|xfsettingsd.desktop|at-spi-dbus-bus.desktop) ;; ' +
          "*) printf '[Desktop Entry]\\nType=Application\\nName=Off\\nHidden=true\\n' > \"$A/$(basename \"$f\")\" ;; esac; done",
        "cp /tmp/mate-desktop/no-blanking.desktop $A/screensaver.desktop",
        "test -e $X/xfce4-desktop.xml || cp /tmp/mate-desktop/no-icons.xml $X/xfce4-desktop.xml",
      ].join("\n"),
    },
    {
      // Chrome renders the wallpaper, below, and nothing else; the browser
      // of a view is installed after it (browser-engine.ts).
      name: "Chrome",
      user: "root",
      fresh: true,
      run:
        "export DEBIAN_FRONTEND=noninteractive; apt-get -o DPkg::Lock::Timeout=300 update -qq; " +
        "if command -v google-chrome >/dev/null; then apt-get -o DPkg::Lock::Timeout=300 install -y -qq --only-upgrade google-chrome-stable; " +
        "else curl -fsSL https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb -o /tmp/chrome.deb && " +
        "apt-get -o DPkg::Lock::Timeout=300 install -y -qq /tmp/chrome.deb && rm /tmp/chrome.deb; fi",
    },
    // Without a name on it: view.sh draws the mate's onto a copy.
    { name: "the wallpaper", user: "user", fresh: true, run: RENDER_WALLPAPER_SH },
    // Here rather than on a computer's first browser action, which would
    // take a minute.
    { name: "the browser and what drives it", user: "user", fresh: true, run: ENGINE_INSTALL_SH },
  ],
  check:
    'python3 -c "import playwright.sync_api, cairo, gi" && which Xvfb xdpyinfo xprop startxfce4 xfce4-terminal x11vnc xdotool zstd && ' +
    `test -x /opt/noVNC/utils/novnc_proxy && test -s ~/.mate/wallpaper.png && ${ENGINE_CHECK_SH}`,
};

// ---- the machine an app is built on ----------------------------------------------

// The starter itself is not in the image: Flue copies template-app/ onto
// each new machine, so a change to it arrives with a deploy. The image has
// Bun's cache warmed from its lockfile; build it again when the starter's
// dependencies change.
//
// This file runs from here, or from dist/ in the built server.
const STARTER = ["../../../template-app/", "../template-app/"].map((path) => new URL(path, import.meta.url)).find((dir) => existsSync(dir));
if (!STARTER) throw new Error("template-app is not beside the server");
const starter = (file: string) => readFileSync(new URL(file, STARTER), "utf8");
const WARM_DIR = "/tmp/starter-warm";

// The Bun every app is installed with: the starter's package.json names it,
// and its Dockerfile must name the same (tests/micro-apps-starter.test.mjs).
const BUN = (JSON.parse(starter("package.json")) as { packageManager: string }).packageManager;
if (!/^bun@\d+\.\d+\.\d+$/.test(BUN)) throw new Error(`The starter must name an exact Bun version in packageManager, found ${BUN}`);

// The browser driver for covers and looks. Only the image has it: Flue itself
// does not use playwright-core.
const PLAYWRIGHT_VERSION = "1.63.0";

const app: ImageRecipe = {
  kind: "app",
  name: "casuro-app-builder",
  // next dev, a typecheck or build, the look browser and the builder's own
  // commands side by side. 4 GB ran out on a larger app (a job board with a
  // rich-text editor, animation and drag and drop, 2026-11-21): the sandbox
  // stopped answering mid-turn.
  cpus: 4,
  memoryMb: 8192,
  steps: [
    { name: "git and curl", user: "root", run: apt(["git", "curl", "ca-certificates", "unzip"]) },
    {
      // Linked into /usr/local/bin, ahead of a Bun the base may have.
      name: "Bun",
      user: "root",
      run: `npm install -g --no-audit --no-fund ${BUN} && B="$(npm prefix -g)/bin/bun" && { [ "$B" = /usr/local/bin/bun ] || ln -sf "$(readlink -f "$B")" /usr/local/bin/bun; } && ln -sf /usr/local/bin/bun /usr/local/bin/bunx`,
    },
    {
      // playwright-core and Chromium's headless shell with the system
      // libraries and fonts it needs, outside the user's home so an app's
      // own installs never touch it (app-cover.ts).
      name: "the browser for covers",
      user: "root",
      run: [
        "export DEBIAN_FRONTEND=noninteractive",
        `mkdir -p ${COVER_TOOLS_DIR} && cd ${COVER_TOOLS_DIR}`,
        "npm init -y >/dev/null",
        `npm install --no-audit --no-fund playwright-core@${PLAYWRIGHT_VERSION}`,
        `PLAYWRIGHT_BROWSERS_PATH=${COVER_BROWSERS_DIR} npx playwright-core install --with-deps --only-shell chromium`,
        `chmod -R a+rX ${COVER_TOOLS_DIR}`,
      ].join(" && "),
    },
    {
      // Where app-release.ts expects it.
      name: "flyctl",
      user: "user",
      run: "curl -fsSL https://fly.io/install.sh | sh && /home/user/.fly/bin/flyctl version",
    },
    {
      name: "the starter's packages",
      user: "user",
      files: ["package.json", "bun.lock"].map((file) => ({ path: `${WARM_DIR}/${file}`, content: starter(file) })),
      run: `cp -r ${WARM_DIR} ${WARM_DIR}-own && cd ${WARM_DIR}-own && bun install --frozen-lockfile --ignore-scripts && cd / && rm -rf ${WARM_DIR}-own`,
    },
  ],
  check:
    `test "$(bun --version)" = ${BUN.slice("bun@".length)} && node -e 'process.exit(+process.versions.node.split(".")[0] >= 22 ? 0 : 1)' && ` +
    `test -e ${COVER_TOOLS_DIR}/node_modules/playwright-core/package.json && test -x /home/user/.fly/bin/flyctl && git --version`,
};

export const RECIPES: Record<MachineKind, ImageRecipe> = { desktop, app };
