---
name: github
description: GitHub through connected tools or the browser - reading issues, pull requests, diffs and CI results, searching code and repositories, and commenting, filing issues or merging on the owner's instructions - for any task about a repo, a PR, an issue, a commit, a review, or a failing check.
---

# GitHub

Use `mcp__github` tools when connected; otherwise use `https://github.com/` in your Chrome, signed in as the owner. Comments, reviews, merges and issues carry the owner's name: carry out an explicit instruction, and ask before an action the owner has not specified.

If a connected tool returns `403 Resource not accessible by integration`, report that GitHub denied this action for the current app installation. Ask the owner to check its approved permissions and repository selection in GitHub Settings > Applications > Installed GitHub Apps. Do not call the whole connection read-only or claim that reconnecting grants permissions. A GitHub App permission change must be approved on each installation.

## Where things are

- A repo: `https://github.com/<owner>/<repo>`; tabs for Code, Issues, Pull requests, Actions
- A PR: `.../pull/<n>`; "Files changed" shows the diff, "Checks" the CI results, "Conversation" the review
- Issues: `.../issues?q=is%3Aopen+<terms>`; the same `is:`, `label:`, `author:` filters as search
- Code search: `https://github.com/search?q=<terms>&type=code`

## Reading a PR

Report the title, author, what it changes (from the description and the file list), review state (approved, changes requested, waiting), and whether checks pass. For a failing check, open it and read the last lines of the log for the actual error.

## Reading an issue

Report who opened it, what they are asking, the latest comment, and any assignee or milestone.

## Writing

1. Draft the comment, review, or issue body. If the owner explicitly asked you to post it, submit it and confirm with the link; otherwise show the draft and ask first.
2. For closing, assigning and labelling, follow the owner's explicit instruction. Ask if the requested action or target is unclear.
3. Merging cannot be undone. Even when asked, first say exactly what will merge (the PR, its target branch, and whether checks pass and it is approved) and merge only once the owner confirms that.

## Pitfalls

- Large diffs load lazily; expand "Load diff" before concluding a file is unchanged.
- Private repos need the owner's session; a 404 on a repo they own usually means the session expired. Ask them to sign in on your screen.
- Never approve a review or merge on your own judgement.
