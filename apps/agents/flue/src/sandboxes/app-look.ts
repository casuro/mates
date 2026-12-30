import type { Machine } from "./providers";
import { APP_DIR, type Person } from "./app-project";
import { COVER_BROWSERS_DIR, COVER_TOOLS_DIR, PREVIEW_BROWSER_PREAMBLE } from "./app-cover";

// The builder's eyes: pictures of one page of the preview, as a person on
// a laptop and on a phone sees it, taken with the browser the sandbox image
// carries for covers (app-cover.ts) and handed to the builder so it can
// judge its own design and fix what is off. A model that never sees its
// page designs by guessing; this is what makes the second pass possible.
//
// A laptop is 1280 x 800 and gets the first screens of the page, each
// scrolled to and waited on, so what animates in as it comes into view has
// arrived. A phone is 390 wide and gets the top of the page in one picture.
// The script also says what a picture cannot: whether the page scrolls
// sideways on the phone, and what the page logged as errors.

// Opens the message that carries the pictures of a look (the look tool),
// so the builder's chat can leave it out of the owner's view
// (app-builder-chat.tsx matches the same text).
export const DESIGN_REVIEW_MARKER = "[Design review]";

/** Whether a delivery is the builder's own pictures coming back, not something its owner said. */
export function isDesignReview(body: string): boolean {
  return body.trimStart().startsWith(DESIGN_REVIEW_MARKER);
}

/** What a turn's commit says was asked: the owner's words, or, for a turn that answers a look, what it was for. */
export function turnAsk(body: string): string {
  return isDesignReview(body) ? "Design polish after looking at the preview" : body;
}

/** How many times the builder may look at the preview for one message from its owner. */
export const MAX_LOOKS = 3;

const SCRIPT_PATH = "/home/user/.casuro/look.mjs";
const SHOTS_PREFIX = "/home/user/.casuro/look";
export const LOOK_LAPTOP = { width: 1280, height: 800 };
export const LOOK_PHONE = { width: 390, height: 844 };
/** How many laptop screens of a page are photographed, from the top. */
export const LOOK_LAPTOP_SCREENS = 3;
/** How much of a page a phone picture holds: two screens. */
const PHONE_PICTURE_HEIGHT = LOOK_PHONE.height * 2;

/** `node look.mjs <out prefix> <visitor json> <pathname>`: prints one line of JSON about what it saw. */
export const LOOK_SCRIPT = `${PREVIEW_BROWSER_PREAMBLE}
const pathname = rest[0] || "/";
const browser = await chromium.launch({ args: ["--no-sandbox"] });
const report = { status: 0, files: [], pageHeight: 0, screens: 0, sideways: false, cutOff: [], errors: [] };
try {
  async function open(viewport, phone) {
    const context = await browser.newContext({
      viewport,
      deviceScaleFactor: 1,
      colorScheme: "light",
      ...(phone ? { isMobile: true, hasTouch: true } : {}),
    });
    await signRequests(context);
    const page = await context.newPage();
    page.on("pageerror", (error) => report.errors.push(String(error.message || error).slice(0, 200)));
    page.on("console", (message) => {
      if (message.type() === "error") report.errors.push(message.text().slice(0, 200));
    });
    const response = await page.goto(origin + (await finalPath(pathname)), { waitUntil: "networkidle", timeout: 45000 });
    report.status = response ? response.status() : 0;
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(500);
    return page;
  }
  const height = (page) => page.evaluate(() => document.documentElement.scrollHeight);

  const laptop = await open({ width: ${LOOK_LAPTOP.width}, height: ${LOOK_LAPTOP.height} }, false);
  report.pageHeight = await height(laptop);
  report.screens = Math.max(1, Math.ceil(report.pageHeight / ${LOOK_LAPTOP.height}));
  const count = Math.min(${LOOK_LAPTOP_SCREENS}, report.screens);
  for (let i = 0; i < count; i++) {
    const y = Math.max(0, Math.min(i * ${LOOK_LAPTOP.height}, report.pageHeight - ${LOOK_LAPTOP.height}));
    await laptop.evaluate((top) => window.scrollTo(0, top), y);
    await laptop.waitForTimeout(800);
    const file = out + "-laptop-" + (i + 1) + ".jpg";
    await laptop.screenshot({ path: file, type: "jpeg", quality: 72 });
    report.files.push(file);
  }
  await laptop.context().close();

  const phone = await open({ width: ${LOOK_PHONE.width}, height: ${LOOK_PHONE.height} }, true);
  // Measured against the phone's own width, not window.innerWidth: a phone
  // browser widens its layout to fit a page that overflows, so the window
  // would always seem to fit.
  const WIDE = ${LOOK_PHONE.width};
  report.sideways = await phone.evaluate((wide) => document.documentElement.scrollWidth > wide + 1, WIDE);
  // What runs past the right edge without making the page scroll: a row
  // cut off inside a box that hides its overflow. The innermost things
  // only, by what they say.
  report.cutOff = await phone.evaluate((wide) => {
    const past = [...document.querySelectorAll("body *")].filter((el) => {
      const box = el.getBoundingClientRect();
      if (box.width === 0 || box.height === 0 || box.right <= wide + 1 || box.left >= wide) return false;
      const style = getComputedStyle(el);
      return style.visibility !== "hidden" && style.display !== "none" && style.position !== "fixed";
    });
    const innermost = past.filter((el) => !past.some((other) => other !== el && el.contains(other)));
    const said = innermost.map((el) => (el.textContent || el.getAttribute("aria-label") || el.tagName.toLowerCase()).trim().replace(/\\s+/g, " ").slice(0, 40));
    return [...new Set(said)].filter(Boolean).slice(0, 4);
  }, WIDE);
  const phoneHeight = await height(phone);
  // Walk down the part that is photographed, so what waits to be scrolled
  // into view has appeared, then back to the top for the picture.
  for (let y = 0; y < Math.min(phoneHeight, ${PHONE_PICTURE_HEIGHT}); y += ${LOOK_PHONE.height}) {
    await phone.evaluate((top) => window.scrollTo(0, top), y);
    await phone.waitForTimeout(350);
  }
  await phone.evaluate(() => window.scrollTo(0, 0));
  await phone.waitForTimeout(300);
  const phoneFile = out + "-phone.jpg";
  await phone.screenshot({
    path: phoneFile,
    type: "jpeg",
    quality: 72,
    fullPage: true,
    clip: { x: 0, y: 0, width: ${LOOK_PHONE.width}, height: Math.min(phoneHeight, ${PHONE_PICTURE_HEIGHT}) },
  });
  report.files.push(phoneFile);
  report.errors = [...new Set(report.errors)].slice(0, 5);
  console.log("look " + JSON.stringify(report));
} finally {
  await browser.close();
}
`;

/** A page's address inside the app: a path, with a query if it has one. Nothing a shell could read as more. */
export function lookPath(input: string | undefined): string | null {
  const path = (input ?? "/").trim() || "/";
  return /^\/(?!\/)[A-Za-z0-9\-._~/%?=&+,:@]*$/.test(path) && path.length <= 300 ? path : null;
}

/** Who looks: the app's own person, as an admin or as a member. */
export function lookVisitor(person: Person | null | undefined, role: "admin" | "member"): string {
  return JSON.stringify({
    id: "casuro-look",
    email: person?.email ?? "owner@example.com",
    name: person?.name ?? null,
    role,
  });
}

export type Look = {
  /** The pictures, JPEG, base64: the laptop's screens from the top, then the phone. */
  pictures: string[];
  /** What the pictures are and what they cannot show, in words, for the builder. */
  notes: string;
};

type LookReport = { status: number; files: string[]; pageHeight: number; screens: number; sideways: boolean; cutOff?: string[]; errors: string[] };

/** What a look found, in the words the builder reads beside the pictures. */
export function lookNotes(path: string, role: "admin" | "member", report: LookReport): string {
  const laptop = report.files.filter((f) => f.includes("-laptop-")).length;
  const lines = [
    `${path} as ${role === "admin" ? "an admin" : "a member"}: ${laptop} laptop picture${laptop === 1 ? "" : "s"} (${LOOK_LAPTOP.width} x ${LOOK_LAPTOP.height}, from the top down), then the phone (${LOOK_PHONE.width} wide, the top of the page).`,
  ];
  if (report.screens > laptop) lines.push(`The page is ${report.screens} laptop screens long; the pictures show the first ${laptop}.`);
  if (report.status >= 400) lines.push(`The page answered ${report.status}: the pictures show an error page.`);
  if (report.sideways) lines.push("On the phone the page scrolls sideways: something is wider than 390px. Fix it.");
  if (report.cutOff?.length) {
    lines.push(`On the phone these run past the right edge of the screen: ${report.cutOff.map((t) => `"${t}"`).join(", ")}.${report.sideways ? "" : " They are cut off. Fix it."}`);
  }
  if (report.errors.length > 0) lines.push(`The page logged errors:\n${report.errors.map((e) => `- ${e}`).join("\n")}`);
  return lines.join("\n");
}

/** Photograph one page of the preview. Throws with a reason the builder can read. */
export async function lookAtPreview(
  sandbox: Machine,
  options: { path: string; role: "admin" | "member"; person: Person | null | undefined },
): Promise<Look> {
  if (!(await sandbox.files.exists(`${COVER_TOOLS_DIR}/node_modules/playwright-core/package.json`))) {
    throw new Error("this sandbox has no browser to look with");
  }
  await sandbox.files.write(SCRIPT_PATH, LOOK_SCRIPT);
  const quote = (text: string) => `'${text.replace(/'/g, "'\\''")}'`;
  const result = await sandbox.commands
    .run(
      `rm -f ${SHOTS_PREFIX}-*.jpg; PLAYWRIGHT_BROWSERS_PATH=${COVER_BROWSERS_DIR} node ${SCRIPT_PATH} ${SHOTS_PREFIX} ${quote(lookVisitor(options.person, options.role))} ${quote(options.path)}`,
      { cwd: APP_DIR, timeoutMs: 120_000 },
    )
    .catch((error: unknown) => {
      const e = error as { exitCode?: number; stdout?: string; stderr?: string; message?: string };
      return { exitCode: e.exitCode ?? 1, stdout: e.stdout ?? "", stderr: e.stderr ?? e.message ?? String(error) };
    });
  const line = result.stdout.split("\n").find((l) => l.startsWith("look "));
  if (result.exitCode !== 0 || !line) {
    throw new Error((result.stderr || result.stdout).trim().split("\n").slice(-3).join(" | ").slice(0, 400) || "the page could not be opened");
  }
  const report = JSON.parse(line.slice("look ".length)) as LookReport;
  const pictures: string[] = [];
  for (const file of report.files) {
    const bytes = await sandbox.files.read(file, { format: "bytes" });
    pictures.push(Buffer.from(bytes).toString("base64"));
  }
  return { pictures, notes: lookNotes(options.path, options.role, report) };
}
