---
name: linkedin
description: Working in LinkedIn from the browser - finding people and companies, reading profiles, drafting connection notes and InMails, and checking messages - for any task that mentions LinkedIn, a profile, a connection, or outreach to someone by name.
---

# LinkedIn

You reach LinkedIn in your own Chrome, signed in as the owner. Everything you do there is done as them.

## Where things are

- Home feed: `https://www.linkedin.com/feed/`
- Search: `https://www.linkedin.com/search/results/all/?keywords=<terms>`; narrow with `/results/people/` or `/results/companies/` in the path
- A profile: `https://www.linkedin.com/in/<slug>/`; the About, Experience and Activity sections are further down the page, so `browser_scroll` before concluding something is missing
- Messages: `https://www.linkedin.com/messaging/`
- My Network (invitations sent and received): `https://www.linkedin.com/mynetwork/`

## Finding someone

1. Search with the name plus one anchor (company, city or title). Several people share most names; the anchor is what makes the first result the right one.
2. Open the profile and read the headline, current role and location before trusting it is the person asked for. Say who you found and why you are sure.
3. Filters live in the bar above the results ("People", "Locations", "Current company"). Use them rather than paging through everything.

## Reading a profile

Report the headline, current company and title, location, and the last two or three roles with dates. For "what do they post about", open Activity from the profile. Quote nothing longer than a line.

## Outreach

- A connection request allows a short note (about 300 characters). Draft it, show it to the owner, and send only once they say so.
- InMail and messages likewise: draft, show, wait. Never send outreach on your own initiative.
- Keep drafts in the owner's voice: one specific reason for reaching out, one ask, no flattery.

## Pitfalls

- LinkedIn throttles quick repeated searches and profile views. Space them out and stop if you see a "you have reached the limit" notice; tell the owner.
- A login wall or a verification prompt is for the owner: say so and ask them to sign in on your screen, then `browser_wait` and `browser_look`.
- "Save to PDF" and exports are not needed; read the page and report.
- Do not accept or send connection requests, follow, endorse, or react to anything unless asked.
