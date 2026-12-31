import { SITE } from "./about";
import { APP, CLOUD } from "./links";
import { PLANS } from "./pricing";

// What the Mates Cloud page and its search data both say.
export const TITLE = "Mates Cloud: AI teammates that are always on";
export const DESCRIPTION = "Your AI teammates, in any browser and on iPhone. Free for 60 days with 10,000 credits, then from $25 a month per person, or $20 a month if you pay yearly.";
export const URL = `${SITE}${CLOUD}`;

export const FAQ: [string, string][] = [
  ["What is Mates Cloud?", "Mates, run for you by Casuro. Open it in any browser or on your iPhone. Your mates keep working when your computer is off."],
  ["Can I use my Claude or ChatGPT subscription in it?", "No, work in the cloud uses credits. In the free Mac app, mates run on your own Claude or ChatGPT subscription and use no credits."],
  ["What happens when my credits run out?", "On Starter, and in your free 60 days, your mates stop. On Team and Business they keep working, and extra credits go on your next invoice at $0.15 per 1,000. There is no limit on that unless an admin sets a monthly one."],
  ["Can a mate move between my Mac and the cloud?", "Yes. In the Mac app, set a mate to Dynamic. You can then switch it between your Mac and the cloud in the same chat."],
  ["Do I need a card to start?", "No. You pay when you choose a plan. After 60 days without one, your mates stop."],
];

const id = `${URL}#cloud`, org = { "@id": `${SITE}/#casuro` };
const price = (amount: number, unitCode: "MON" | "ANN") => ({ "@type": "UnitPriceSpecification", price: amount, priceCurrency: "USD", billingDuration: 1, unitCode, unitText: "person" });
/** The same facts in the form search engines read (schema.org). */
export const DATA = {
  "@context": "https://schema.org",
  "@graph": [
    { "@type": "Organization", ...org, name: "Casuro" },
    { "@type": "WebPage", "@id": URL, url: URL, name: TITLE, description: DESCRIPTION, inLanguage: "en", isPartOf: { "@id": `${SITE}/#site` }, about: { "@id": id } },
    {
      "@type": "SoftwareApplication", "@id": id, name: "Mates Cloud", url: URL, description: DESCRIPTION, applicationCategory: "BusinessApplication", operatingSystem: "Web, iOS",
      image: `${SITE}/og.jpg`, publisher: org,
      offers: PLANS.flatMap((p) => [
        { "@type": "Offer", name: `${p.name}, paid monthly`, price: p.month, priceCurrency: "USD", url: APP, description: `${p.credits} credits per person a month`, priceSpecification: price(p.month, "MON") },
        { "@type": "Offer", name: `${p.name}, paid yearly`, price: p.year * 12, priceCurrency: "USD", url: APP, description: `${p.credits} credits per person a month`, priceSpecification: price(p.year * 12, "ANN") },
      ]),
    },
    { "@type": "FAQPage", "@id": `${URL}#questions`, about: { "@id": id }, mainEntity: FAQ.map(([name, text]) => ({ "@type": "Question", name, acceptedAnswer: { "@type": "Answer", text } })) },
  ],
};
