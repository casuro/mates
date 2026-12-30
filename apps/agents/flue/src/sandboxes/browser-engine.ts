// The browser a mate's view runs: Firefox, as Playwright ships it, on a
// profile that lasts. browser.ts and scripts/build-images.ts read
// everything about the engine here, so an edition with another browser
// replaces this file and nothing else (EDITIONS.md).

/**
 * The browser's current stable major, for the line browser.ts logs when a
 * computer's is far behind. 0 turns it off: Playwright pins the Firefox it
 * drives, so a rebuild of the template with a newer Playwright is what
 * moves it.
 */
export const CHROME_STABLE_MAJOR: number = 0;
/** What drives the browser: part of the configuration id (browser.ts configId). */
export const ENGINE = "firefox";
/** The name its process is found by, and the start of a view's profile folder. */
export const ENGINE_PROCESS = "firefox";
export const PROFILE_NAME = "mate-browser";
/** The window classes it may show under. */
export const WINDOW_CLASSES = ["firefox"];

// Playwright knows where it put its Firefox; asked for it in one line.
const PATH_PY = "from playwright.sync_api import sync_playwright; p = sync_playwright().start(); print(p.firefox.executable_path); p.stop()";

/** Exits zero when the browser is installed. */
export const ENGINE_CHECK_SH = `test -x "$(python3 -c "${PATH_PY}")"`;
/** Installs it for the user, with the system libraries it needs (Playwright asks sudo for those itself). */
export const ENGINE_INSTALL_SH = `pip3 install --user --quiet --disable-pip-version-check playwright && python3 -m playwright install --with-deps firefox`;
/** Prints its version, "Mozilla Firefox 151.0". */
export const ENGINE_VERSION_SH = `"$(python3 -c "${PATH_PY}")" --version`;

/** The daemon's part that launches it (browser.ts DAEMON_PY, whose imports, PROFILE and DEFAULT_HOME it uses). */
export const ENGINE_PY = `# The page is told the owner's timezone and language rather than those of
# wherever the computer runs.
# The window opens as large as the desktop lets it. Its size is not asked
# for: Firefox 162 takes the number in --width=1280 for an address, opens
# 0.0.5.0, and the launch never ends.
def prepare_launch(home):
    home = home or DEFAULT_HOME
    return {
        "headless": False,
        "no_viewport": True,
        "timezone_id": home.get("timezone") or DEFAULT_HOME["timezone"],
        "locale": (home.get("languages") or DEFAULT_HOME["languages"])[0],
    }

def open_browser(pw, opts):
    return pw.firefox.launch_persistent_context(PROFILE, **opts)
`;
