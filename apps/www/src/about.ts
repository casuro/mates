import { APP, CASURO, CLOUD, DOWNLOAD, GITHUB, IPHONE, LINKEDIN, PRICING, X } from "./links";

// What search engines and AI assistants are told about Mates: the page's head, its questions, its search data and llms.txt all read this.
export const SITE = "https://getmates.co";
export const TITLE = "Mates: Turn your AI subscriptions into teammates";
export const DESCRIPTION = "Mates do your team's work with the Claude and ChatGPT subscriptions you already pay for. Free, open source app for Mac. Also on iPhone and the web.";

export const FAQ: [string, string][] = [
  ["What is Mates?", "Mates is a free, open source app that turns your AI subscriptions into teammates. Each mate has its own chat, notes and browser. You say what you need, and it does the work."],
  ["Do I need a new AI subscription?", "No. On your Mac, mates use the Claude or ChatGPT subscription you already have. With your own server or our cloud, they can also hand work to Grok Bot and Muse. Dots needs our cloud."],
  ["How much does Mates cost?", "The Mac app is free, and so is the code to run Mates on your own server. Mates Cloud, which we host, has paid plans and uses credits. You keep paying Claude or ChatGPT as you do now."],
  ["How is Mates different from ChatGPT or Claude?", "ChatGPT and Claude each run on their own maker's AI. Mates works with both. You can switch in the middle of a chat, and your mate keeps its notes."],
  ["Is Mates open source?", "Yes. The code is on GitHub under the Apache 2.0 licence. You can read it, change it and run it on your own server."],
  ["Will a mate send things without asking?", "It asks first. You can let a mate ask less once you trust it."],
  ["Where are my chats and files?", "On your Mac, in a folder you can open. If you use your own server or our cloud, they are kept there."],
  ["Does Mates work on Windows?", "Yes, in the browser. The app is for Macs with Apple silicon, and for iPhone."],
];

const org = `${SITE}/#casuro`, app = `${SITE}/#mates`;
/** The same facts in the form search engines read (schema.org). */
export const DATA = {
  "@context": "https://schema.org",
  "@graph": [
    { "@type": "Organization", "@id": org, name: "Casuro", url: CASURO, brand: { "@type": "Brand", name: "Mates", logo: `${SITE}/icon.png` }, sameAs: [X, LINKEDIN] },
    { "@type": "WebSite", "@id": `${SITE}/#site`, name: "Mates", alternateName: "Mates by Casuro", url: `${SITE}/`, description: DESCRIPTION, inLanguage: "en", publisher: { "@id": org } },
    {
      "@type": "SoftwareApplication", "@id": app, name: "Mates", alternateName: ["Mates by Casuro", "Casuro Mates"], url: `${SITE}/`, description: DESCRIPTION,
      applicationCategory: "BusinessApplication", operatingSystem: "macOS (Apple silicon), iOS, Web", downloadUrl: DOWNLOAD, image: `${SITE}/og.jpg`, license: `${GITHUB}/blob/main/LICENSE`,
      isAccessibleForFree: true, offers: { "@type": "Offer", price: "0", priceCurrency: "USD", description: "The Mac app" }, publisher: { "@id": org }, sameAs: [GITHUB, IPHONE],
    },
    { "@type": "FAQPage", "@id": `${SITE}/#questions`, about: { "@id": app }, mainEntity: FAQ.map(([name, text]) => ({ "@type": "Question", name, acceptedAnswer: { "@type": "Answer", text } })) },
  ],
};

/** The site in plain text, for AI assistants (llmstxt.org). */
export const LLMS = `# Mates

> ${DESCRIPTION}

Mates is made by Casuro. It is for small teams who want AI to do the work, and not only talk about it. You give a mate a name and a job, and write to it as you would to a colleague.

## What Mates does

- Runs mates on your own Claude or ChatGPT subscription on your Mac, or on about 300 models with one OpenRouter key on your own server
- Gives each mate its own chat, notes and browser, and shows you what it is about to send or pay before it does
- Does work on a routine, such as every weekday at 9
- Builds small apps from a description, such as a booking form or an order list
- Hands work to Grok Bot and Muse (needs your own server or Mates Cloud) and to Dots (needs Mates Cloud)
- Shares work between people and mates on a board, and takes voice calls (needs your own server or Mates Cloud)
- Includes Wingmate, an open source alternative to Skydive: you say it, and it clicks and types in the apps on your Mac

## Where it runs

- On your Mac (Apple silicon): chats, notes and files are plain files in a folder you can open
- On your own server, with your own keys
- In Mates Cloud, which Casuro hosts, in any browser and on iPhone

## Questions

${FAQ.map(([q, a]) => `### ${q}\n\n${a}`).join("\n\n")}

## Links

- [Website](${SITE}/)
- [Download for Mac](${DOWNLOAD})
- [Mates for iPhone](${IPHONE})
- [Mates Cloud: what it adds](${SITE}${CLOUD})
- [Pricing: plans, credits and what is free](${SITE}${PRICING})
- [Open Mates Cloud](${APP})
- [Source code](${GITHUB})
- [Run your own server](${GITHUB}/blob/main/SELF_HOSTING.md)
- [Releases](${GITHUB}/releases)
- [Privacy](${SITE}/privacy)
- [Terms](${SITE}/terms)
`;
