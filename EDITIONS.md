# Editions

This repository runs on its own. The hosted product, Mates Cloud, is the
same code with some files of its own. Those files sit at the same paths and
export the same names, so everything else is identical in both.

If you change what one of the files below exports, keep the names and types:
another edition implements them too. If you build your own edition, these are
the files to replace; nothing else should need an edit.

### Billing, plans and credits: nothing is charged or limited

- `apps/web/convex/billing/actions.ts`
- `apps/web/convex/billing/creditOps.ts`
- `apps/web/convex/billing/creditUnit.ts`
- `apps/web/convex/billing/credits.ts`
- `apps/web/convex/billing/periods.ts`
- `apps/web/convex/billing/phoneCharges.ts` and `apps/web/convex/billing/phonePrice.ts` (what a phone
  number costs, and who may have one)
- `apps/web/convex/billing/plans.ts`
- `apps/web/convex/billing/usage.ts`
- `apps/web/convex/billing/webhook.ts`
- `apps/web/convex/lib/ai/autoSavings.ts`
- `apps/web/src/app/settings/usage/auto-savings.tsx`
- `apps/web/src/app/settings/usage/credits-by-person.tsx`
- `apps/web/src/components/billing-gate-overlay.tsx`
- `apps/agents/flue/src/prompts/spending.ts` (what the prompts say of it)
- `apps/agents/flue/src/credits.ts` (a credit in dollars, the same as in `creditUnit.ts`)

### Sign-in: the server's own accounts

- `apps/web/convex/auth.config.ts`
- `apps/web/convex/ownerHome.ts`, `apps/web/convex/ownerSession.ts`, `apps/web/convex/lib/ownerPassword.ts` and
  `apps/web/convex/lib/ownerToken.ts` (only here)
- `apps/web/package.json` (which sign-in packages it has)
- `apps/web/scripts/self-host-setup.mjs` (only here)
- `apps/web/src/app/.well-known/mates.json/route.ts` (only here)
- `apps/web/convex/team/`, `apps/web/convex/lib/signInAccounts.ts` and `apps/web/convex/lib/signInLinks.ts` (only here)
- `apps/web/src/app/api/session/` (only here)
- `apps/web/src/app/join/`, `apps/web/src/app/new-password/`, `apps/web/src/app/sign-in/mac/`,
  `apps/web/src/app/settings/sign-in/`, `apps/web/src/app/settings/iphone/` and `apps/web/src/app/dev/` (only here)
- `apps/web/src/app/settings/members/page.tsx`
- `apps/web/src/components/authenticated-wrapper.tsx`
- `apps/web/src/components/auth/sign-in-screen.tsx`
- `apps/web/src/components/team/` (only here)
- `apps/web/src/lib/gate.ts` (what opens without a session)
- `apps/web/src/lib/owner-sign-in/` (only here)
- `apps/web/tsconfig.edition.json`

The rest of the code imports `@clerk/nextjs`, which the hosted product signs
people in with. Here `tsconfig.edition.json` sends those imports to
`src/lib/owner-sign-in/`, which has the same names, and the package is not
installed. People, sessions and seats go through `convex/lib/signInAccounts.ts`,
passwords through `convex/lib/ownerPassword.ts`, and the team's own provider
through `openid-client`.
`OWN_SERVER` in `apps/web/src/lib/edition-settings.ts` hides what a server has
no use for: a second organization, and agents that sign in. What only admins
see is asked of their seat. `onOwnServer` in `apps/web/convex/editionData.ts`
closes the hosted product's ways to make an organization and to invite, change
and remove people. The organization is called the server here, and its name is
the browser tab's. `tests/two-members.test.mjs` calls every public function as
a second member and as somebody who was removed.

`src/proxy.ts` asks `src/lib/gate.ts` who is let in. Here every page and route
is closed to whoever is not signed in, unless its `OPEN` list names the address
and says why.

### Models: every one OpenRouter serves that can use tools, and no router

- `apps/web/convex/lib/ai/editionModels.ts` (the default model, and what is on from the start)

### No sign-up rules, no rewards and no phone checks

- `apps/web/convex/abuse.ts` (who may make an organization)
- `apps/web/src/lib/edition-organization.ts` (the same, on the first-run page)
- `apps/web/convex/lib/accountHold.ts`
- `apps/web/convex/missions/award.ts`
- `apps/web/convex/missions/index.ts`
- `apps/web/convex/missions/referrals.ts`
- `apps/web/src/components/missions/mission-rewards.tsx`
- `apps/web/src/components/missions/missions-guide.tsx`
- `apps/web/src/components/missions/referral-dialog.tsx`
- `apps/web/src/components/missions/referral-redeemer.tsx`
- `apps/web/src/components/missions/sidebar-missions.tsx`

### Tracking and announcements: none are sent

- `apps/web/convex/analytics/events.ts`
- `apps/web/convex/notifications/loops.ts`
- `apps/web/convex/notifications/slack.ts`
- `apps/web/src/components/analytics-provider.tsx`
- `apps/web/src/components/userjot/userjot-provider.tsx`
- `apps/web/src/lib/mac-release-notes.json` (what is new in each version of the Mac app
  you release; empty here, and `/changelog` is not found until it has an entry), with its
  pictures in `apps/web/public/changelog/`

### The mates' browser: a plain Firefox on the server's own connection

- `apps/agents/flue/scripts/smoke-mate-browser.ts`
- `apps/agents/flue/src/sandboxes/bot-check.ts`
- `apps/agents/flue/src/sandboxes/browser-engine.ts`
- `apps/agents/flue/src/sandboxes/browser-measure.ts`

### Phone calls: no noise filter

- `apps/agents/phone/src/noise-cancellation.ts`

### Lettering: a free font in place of a licensed one

- `apps/web/src/app/edition.css`

### Name, mark and icons: Mates and its penguin

- `apps/web/public/`: `mates-icon.png` (only here), `favicon*`, `android-chrome-*`,
  `apple-touch-icon.png` and `SocialLogoSEO.png` (the picture of a shared link)
- `apps/web/src/app/apple-icon.png` and `apps/web/src/app/manifest.json`
- `apps/web/src/components/mates/edition-clips.ts` (whether the penguin moves; its clips come with the edition)
- `apps/web/src/components/edition-mark.tsx` (what turns while the app loads)
- `apps/desktop/src/edition-mark.tsx` (the mark of the hosted service and of its router,
  and where its apps are, for the picture of one in the first start)
- `apps/web/micro-apps/template-app/`: the starter app's texts

### Who runs the copy, and what an edition adds: tables, jobs, routes, pages

- `apps/agents/flue/src/edition-routes.ts`
- `apps/agents/flue/src/instance.ts`
- `apps/desktop/assets/menu-icon.svg`, `apps/desktop/electron/menuTemplate.png` and `menuTemplate@2x.png` (the menu bar's icon)
- `apps/desktop/electron/cloud/first-step.cjs` (what somebody new must do before they may spend: nothing here)
- `apps/agents/phone/src/instance.ts`
- `apps/desktop/electron/instance.cjs`
- `apps/desktop/native/mac/Info.plist` (the program's id)
- `apps/desktop/package.json` (its name, `build.appId`, signing, and the addresses `downloads`, `news` and `source`)
- `apps/desktop/scripts/dist-icon.cjs`
- `apps/web/convex/editionCrons.ts`
- `apps/web/convex/editionData.ts`
- `apps/web/convex/editionTables.ts` (tables, and fields and indexes on the tables both have)
- `apps/web/convex/lib/editionPlugins.ts`
- `apps/web/convex/lib/instance.ts`
- `apps/web/micro-apps/gateway/src/mark.ts`
- `apps/web/src/lib/edition-config.ts`
- `apps/web/src/lib/edition-settings.ts`
- `tests/desktop-cloud-edition.mjs` (what your server answers besides, for the tests of the Mac app)

### The iPhone app: no phone checks, no router's savings, and nobody's store account

- `apps/mobile/app.json` (its name, address scheme and Apple ids). An own server and the Mac app open the
  iPhone app at `mates://` (`apps/web/src/lib/owner-sign-in/iphone.ts`, `apps/web/src/lib/phone-link/protocol.ts`): an app with another scheme cannot be opened by them
- `apps/mobile/assets/images/sign-in.jpg` (the picture behind signing in), `splash-icon.png` and `splash-icon-dark.png`
- `apps/mobile/src/components/edition-mark.tsx` (the mark beside the model that picks a model)
- `apps/mobile/src/components/usage/auto-savings.tsx`
- `apps/mobile/src/lib/plugin-catalog.ts`, which `scripts/bake-plugins.ts` makes from `editionPlugins.ts`, with `assets/plugins/`
- `apps/mobile/src/components/verify-phone.tsx`
- `apps/mobile/src/lib/instance.ts` (the policy, the terms and where to write)

## Files made from others

The Mac app carries the builder's prompt and the starter app in
`apps/desktop/electron/local-apps/shared.json` and `starter.json`. After a
change to `app-builder/prompt.ts`, `design-references/` or `template-app/`,
run `bun scripts/local-apps-shared.mjs` in `apps/desktop`.

`apps/desktop/electron/avatar-style.cjs` and `apps/web/convex/lib/avatarStyle.ts`
hold the same words; a test compares them.

## Keeping an edition of your own

Merge from this repository and keep your version of the files you replaced:

```bash
git config merge.ours.driver true
echo 'apps/web/convex/billing/plans.ts merge=ours' >> .gitattributes
```

Add one line to `.gitattributes` for each file you replaced.
