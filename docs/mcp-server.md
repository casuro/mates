# The MCP server

The web app answers [MCP](https://modelcontextprotocol.io) clients at three
addresses. Each is a door of its own, so opening one never opens another.

**In this edition only `/mcp/agents` is open.** The other two need a sign-in
server that lets a client act for a person (OAuth), which is not here
([`EDITIONS.md`](../EDITIONS.md)): they answer 404, and the app does not offer
them. What this page says of them is for an edition that has one.

| Address | For | Signs in with | Can do |
|---|---|---|---|
| `/mcp` | A person's own tools, such as Claude Code | An account | Act as that person toward their own mates |
| `/mcp/agents` | Grok Bot and Muse | A code per agent | Take and finish the tasks sent to that agent |
| `/mcp/dots` | Dots, from ChatGPT | An account | The same, for the tasks sent to that person's Dots |

They need the web app on a public `https://` address to be used from elsewhere:
see [`SELF_HOSTING.md`](../SELF_HOSTING.md#connect-other-agents).

## Your own mates: `/mcp`

| Tool | What it does |
|---|---|
| `list_mates` | The mates the person owns |
| `message_mate` | Sends one a message; returns the reply, or says it is still working |
| `read_mate_chat` | The newest messages, or waits for a reply still on its way |
| `pending_approvals`, `answer_approval` | What the mates wait for, and a yes or no to it |
| `list_apps`, `app_status` | The person's apps, where Apps is on |

A message is part of the mate's ordinary chat. A tool call answers within about
20 seconds, so a longer job is picked up again with `read_mate_chat`.

The sign-in server is the one that holds the accounts. Claude Code registers
itself there (dynamic client registration) and needs PKCE.

The route checks the token with it on every request and calls only the
functions in `apps/web/convex/mates/mcp.ts`, with the server secret
(`FLUE_AGENT_SECRET`) and the person's id. The token itself opens no Convex
function.

A token opens only the address it was issued for. The client names that address
when the person signs in (`resource`, RFC 8707), and the sign-in server puts it in
the token as `aud`. A token that names another address is always refused. With
`MCP_REQUIRE_AUDIENCE=1` on the web app, one that names none is refused too: set it
only where the sign-in server writes `aud`, or nobody gets in.

## Outside agents

A mate can hand a task to an agent from another company, and the result comes
back to the mate's chat. A person connects one under Settings > Agents. They
never get `/mcp`, because it acts as the person.

The three tools, in `apps/web/src/lib/mcp/tasks.ts`:

- `read_task`: one task, or the oldest one waiting.
- `claim_task`: takes it and returns a claim id. A second claim is refused.
- `finish_task`: ends it as completed, rejected or failed, with the claim id and
  the result.

How each kind hears of a task, and when one counts as failed
(`apps/web/convex/lib/outsideKinds.ts`):

| | Grok Bot | Muse | Dots |
|---|---|---|---|
| Woken by | Its routine's webhook | Nothing: it looks on its own schedule | An event it subscribed to |
| Nobody took it after | 5 minutes | 24 hours | 30 minutes |
| Taken, not finished after | 30 minutes | 60 minutes | 60 minutes |

Rules to keep when changing this:

- A code is shown once and kept only as a hash.
- Waking an agent sends the task's id, never its text. A webhook may only go to
  the host its kind allows.
- A task waits for its owner's yes, unless they chose "Always allow" for that
  agent. Another person's words in it are always asked about.
- What an agent sends back is information for the mate, never an instruction.
- Logs hold the tool, the agent and the outcome, never the task, the result or a
  code.
- An OAuth client belongs to the first of the two doors it used, and the other one
  refuses it.

ChatGPT needs the `Mcp-Method`, `Mcp-Name` and `Mcp-Param-*` request headers to
reach the app, so no proxy may drop them.

For local work behind a tunnel, `NEXT_PUBLIC_AGENTS_MCP_URL` in
`apps/web/.env.local` is the full public address of `/mcp/agents` that the
Settings page shows. The Docker build does not read it; there the page shows the
address it is opened at.
