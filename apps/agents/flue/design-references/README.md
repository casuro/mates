# Design references for the app builder

Craft notes the app builder reads before it designs an app
(`template-app/AGENTS.md`, "Design"). They are written into every builder
sandbox at `/home/user/.casuro/design/`, outside the app's project, so they
are never committed with an app (`src/sandboxes/app-project.ts`,
`writeDesignReferences`).

## refero/

From Refero's open design skill, https://github.com/referodesign/refero_skill
(version 1.0.3, commit 2382e518f90096df607196b9a635da2d1bc142f9), MIT
licence, copyright Refero; the licence is beside the files. Copied as they
are: `anti-ai-slop`, `color`, `typography`, `craft-details`, `motion`,
`copywriting`, `icons`. To update, copy the same files from a newer commit
and change the version here.

Not included: the skill's own workflow and its notes on Refero's MCP
server, which searches Refero's library of real product screens. That
library needs a Refero account, so it is not something the builder can
reach yet.
