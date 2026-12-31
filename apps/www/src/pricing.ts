import { SITE } from "./about";
import { DOWNLOAD, PRICING } from "./links";

// The plans, prices and texts of /pricing. The numbers are the ones the app's billing page shows: change one here only when it changes there.
export const CONTACT = "support@casuro.ai";
export const MAIL = `mailto:${CONTACT}?subject=Mates%20for%20our%20team`;
export const money = (n: number) => `$${n.toLocaleString("en-US")}`;
/** US dollars for each person: a month when paid yearly, and a month when paid monthly. */
export const PLANS = [
  { name: "Starter", year: 20, month: 25, credits: "180,000", more: ["A computer in the cloud for your mates", "In your browser and on iPhone", "A board for people and mates"] },
  { name: "Team", year: 200, month: 225, credits: "1,850,000", more: ["Everything in Starter", "Extra credits at $0.15 per 1,000", "A monthly limit, if you set one"] },
  { name: "Business", year: 1000, month: 1200, credits: "9,500,000", more: ["Everything in Team", "Your own Slack channel with us", "New features first"] },
];
export const ENTERPRISE = { name: "Enterprise", price: "Custom", more: ["No limit on credits", "A price and terms we agree together", "Your own Slack channel with us", "New features first"] };
export const TRIAL = "Your first 60 days of Mates Cloud are free and come with 10,000 credits, once.";
export const TRIAL_NOTE = "For now, the free credits need a US or Canadian mobile number.";

type Cell = boolean | string;
const all = (what: string): [string, ...Cell[]] => [what, true, true, true, true];
/** What each plan has, in the order Starter, Team, Business, Enterprise. true: yes. false: no. Every row is in the product today. */
export const COMPARE: { name: string; rows: [string, ...Cell[]][] }[] = [
  { name: "Credits and billing", rows: [
    ["Credits for each person, a month", "180,000", "1,850,000", "9,500,000", "No limit"],
    ["When your credits run out", "Mates stop", "$0.15 per 1,000", "$0.15 per 1,000", "No limit"],
    ["A monthly limit on extra credits", "Not needed", true, true, "Not needed"],
    ["Move credits from one person to another", true, true, true, "Not needed"],
    all("See what each person and mate used"),
  ] },
  { name: "Your mates", rows: [
    all("As many mates as you like"),
    all("A computer in the cloud, with a window for each mate"),
    all("Work while your own computer is off"),
    all("Routines, such as every weekday at 9"),
    all("Claude, GPT, Gemini, Grok and other AI models"),
    all("Mates Auto, which picks the model for you"),
    all("Research on the web"),
    all("Make and change pictures"),
    all("A face of its own for each mate"),
  ] },
  { name: "Working together", rows: [
    all("Invite your team"),
    all("Owners, admins and members"),
    all("Projects, each with a board"),
    all("Projects only you can see"),
    all("Channels for people and mates"),
    all("Skills you write once for all your mates"),
  ] },
  { name: "Connections", rows: [
    all("Write to your mates from Slack and Telegram"),
    all("Notion, Linear, Asana, Airtable and more"),
    all("Hand work to Grok Bot, Muse and Dots"),
    all("Reach your mates from Claude and other AI apps"),
    all("Switch a mate between the cloud and your Mac"),
  ] },
  { name: "Calls and phone", rows: [
    all("Talk to a mate in your browser or on iPhone"),
    ["A US phone number for a mate, a month", "$9.99", "$9.99", "$9.99", "Ask us"],
    ["Credits for a minute on that number", "1,000", "1,000", "1,000", "Ask us"],
    all("Every phone call written down"),
  ] },
  { name: "You stay in control", rows: [
    all("Choose what a mate must ask you first"),
    all("Watch a mate's screen and take over"),
    all("Stop a mate at any time"),
    all("Choose what a mate may share with others"),
    all("A log of what mates share, for admins"),
  ] },
  { name: "Help from us", rows: [
    all("Help by email"),
    ["Your own Slack channel with us", false, false, true, true],
    ["New features first", false, false, true, true],
    ["Terms we agree together", false, false, false, true],
  ] },
];

export const TITLE = "Mates pricing: free on your Mac, plans for the cloud";
export const DESCRIPTION = "Mates for Mac is free and uses the AI subscription you have. Mates Cloud starts at $25 a month per person, or $20 a month if you pay yearly.";
export const FAQ: [string, string][] = [
  ["What is a credit?", "Credits count the work your mates do in Mates Cloud. A short answer uses few. A long job uses more. They are the same on every plan."],
  ["Can I use my own Claude or ChatGPT subscription?", "Yes, on your Mac. Mates for Mac is free, and work there needs no credits. Work in Mates Cloud uses credits, not your subscription."],
  ["What can I try for free?", "Mates for Mac is free to keep. Mates Cloud is free for 60 days, with 10,000 credits for each person, once. You do not need a card. After 60 days, your mates in the cloud stop until you choose a plan."],
  ["What happens when my credits run out?", "On Starter, your mates stop and you pay nothing more. On Team and Business, they keep working at $0.15 per 1,000 extra credits. An admin can set a monthly limit. Until then, there is none."],
  ["Is the price per person?", "Yes. Each person has their own credits every month. An admin can move credits from one person to another."],
  ["Is it cheaper to pay yearly?", "Yes. You pay once for the year and get the same credits. You save 20% on Starter, 11% on Team and 17% on Business."],
  ["Can I run Mates on my own server?", "Yes. The code is free and open source. You bring the server and your own keys."],
];

const url = `${SITE}${PRICING}`, app = `${SITE}/#mates`;
const offer = (name: string, price: number, credits: string) => ({
  "@type": "Offer", name, price: String(price), priceCurrency: "USD", description: `${credits} credits per person a month`, url,
  priceSpecification: { "@type": "UnitPriceSpecification", price: String(price), priceCurrency: "USD", unitText: "person a month", referenceQuantity: { "@type": "QuantitativeValue", value: 1, unitCode: "MON" } },
});
/** The same prices and questions in the form search engines read (schema.org). */
export const DATA = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "SoftwareApplication", "@id": app, name: "Mates", url: `${SITE}/`, applicationCategory: "BusinessApplication", operatingSystem: "macOS (Apple silicon), iOS, Web",
      offers: [
        { "@type": "Offer", name: "Mates for Mac", price: "0", priceCurrency: "USD", url: DOWNLOAD },
        ...PLANS.flatMap((p) => [offer(`Mates Cloud ${p.name}, paid yearly`, p.year, p.credits), offer(`Mates Cloud ${p.name}, paid monthly`, p.month, p.credits)]),
      ],
    },
    { "@type": "FAQPage", "@id": `${url}#questions`, about: { "@id": app }, mainEntity: FAQ.map(([name, text]) => ({ "@type": "Question", name, acceptedAnswer: { "@type": "Answer", text } })) },
  ],
};
