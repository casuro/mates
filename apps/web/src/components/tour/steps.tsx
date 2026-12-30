import { Tour, Step } from "nextstepjs";
import { SETTINGS_HOME } from "@/lib/settings-pages";
import { PRODUCT_NAME, SITE_NAME } from "@/lib/site";

export const CASURO_TOUR = "casuro-product-tour";

// Shared options for steps that spotlight a real element. Retries cover
// elements that mount right after a route transition.
const spotlight: Partial<Step> = {
  pointerPadding: 12,
  pointerRadius: 16,
  selectorRetryAttempts: 15,
  selectorRetryDelay: 200,
  scrollOffset: 80,
};

export function buildTourSteps({
  isAdmin,
  appsEnabled,
  executiveAssistantPath,
  onHome,
}: {
  isAdmin: boolean;
  /** Whether the account has Apps; without it the tour skips that page. */
  appsEnabled: boolean;
  /** Where the tour ends: the person's own Executive Assistant. */
  executiveAssistantPath: string | null;
  /** Whether the person is on Home already. */
  onHome: boolean;
}): Tour[] {
  const steps: Step[] = [
    {
      icon: "👋",
      title: `Welcome to ${SITE_NAME}`,
      content: executiveAssistantPath
        ? "A quick tour of the essentials, ending with the mate that works for you every day. It takes a minute."
        : "A quick tour of the essentials. It takes a minute.",
      // To a page that is open already the library waits for a change that
      // never comes, and the button seems dead.
      ...(onHome ? {} : { nextRoute: "/" }),
    },
    {
      ...spotlight,
      icon: "🤝",
      title: "Your mates",
      content: `A mate is an assistant with its own computer: a browser, a shell, and your logins once you sign in on its screen.${executiveAssistantPath ? " Everyone starts with an Executive Assistant." : ""}`,
      selector: "#tour-mates-intro",
      side: "right",
    },
    {
      ...spotlight,
      icon: "💬",
      title: "Ask for a new mate",
      content:
        `Describe what you would like a mate to do and ${PRODUCT_NAME} sets one up. Prefer to write the brief yourself? Use Create a mate.`,
      selector: "#tour-mates-prompt",
      side: "bottom",
      nextRoute: appsEnabled ? "/apps" : SETTINGS_HOME,
    },
    ...(appsEnabled
      ? [
          {
            ...spotlight,
            icon: "🧩",
            title: "Build an app",
            content:
              "Describe an app and the builder makes it: pages, a database, files and sign-in. Try it in a preview, then publish it at its own address. Or start from a playbook, a finished app someone saved for others to copy.",
            selector: "#tour-apps",
            side: "bottom" as const,
            prevRoute: "/",
            nextRoute: SETTINGS_HOME,
          },
        ]
      : []),
    // Settings is everyone's: it opens on the person's own usage. What an
    // admin can do there is said only to an admin.
    {
      ...spotlight,
      icon: "⚙️",
      title: isAdmin ? "Settings, and running your organization" : "Settings",
      content: isAdmin
        ? `Settings opens on what you have spent this billing period. It also holds the models and skills your organization uses and, as an admin, everything about the organization: members, mates, everyone's usage, billing and API keys.`
        : "Settings opens on what you have spent this billing period. It also shows the models your organization allows and the skills your agents read; your admins manage the rest.",
      selector: "#tour-settings-nav",
      side: "right" as const,
      prevRoute: appsEnabled ? "/apps" : "/",
      ...(executiveAssistantPath ? { nextRoute: executiveAssistantPath } : {}),
    },
    // The tour ends on the person's own Executive Assistant: the mate
    // itself, then its workspace, then the box where they put it to work.
    ...(executiveAssistantPath
      ? [
          {
            ...spotlight,
            icon: "🤝",
            title: "Meet your Executive Assistant",
            content:
              "Every mate has a page of its own, and this one is yours. It briefs you, books meetings, finds things on the web and remembers what you tell it.",
            selector: "#tour-mate-block",
            side: "right" as const,
            prevRoute: SETTINGS_HOME,
          },
          {
            ...spotlight,
            icon: "🖥️",
            title: "Its workspace",
            content:
              "Computer is the screen it works on: watch it, or sign in to a site there so it can use your login. Phone gives it a number to call and be called on. Routines are what it does on a schedule, like a morning brief.",
            selector: "#tour-mate-workspace",
            side: "right" as const,
          },
          {
            ...spotlight,
            icon: "🗓️",
            title: "Put it to work",
            content:
              "This is where most days start. Ask it to brief you, book a meeting, find an event, or log into a site on its screen. Whatever you type here, it gets to work.",
            selector: "#tour-mate-composer",
            side: "top" as const,
          },
        ]
      : [
          {
            icon: "✨",
            title: "You're all set",
            content:
              "That's the essentials. You can replay this tour anytime from your picture at the bottom of the sidebar.",
          },
        ]),
  ];

  return [{ tour: CASURO_TOUR, steps }];
}
