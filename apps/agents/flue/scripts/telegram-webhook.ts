// Points a Telegram bot at this deployment's channel route, and shows what
// Telegram currently thinks the webhook is.
//
//   cd apps/agents/flue
//   bun run scripts/telegram-webhook.ts                 # show current state
//   bun run scripts/telegram-webhook.ts https://host    # point it here
//   bun run scripts/telegram-webhook.ts --delete        # stop delivery
//
// Needs TELEGRAM_BOT_TOKEN and TELEGRAM_WEBHOOK_SECRET_TOKEN in the
// environment (apps/agents/flue/.env). The secret is the one @flue/telegram
// checks on every delivery, so it must match what the running server has.
//
// The URL is the deployment's origin; the route path is appended here. In
// development, give it a tunnel origin (the Telegram Bot API only delivers
// to a public HTTPS host, never to localhost).
import "../src/env";
import { Api } from "grammy";

const ROUTE = "/channels/telegram/webhook";

const ALLOWED_UPDATES = ["message", "edited_message", "business_message"];

async function main() {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) throw new Error("TELEGRAM_BOT_TOKEN is not set");
  const client = new Api(token);

  const [arg] = process.argv.slice(2);

  if (arg === "--delete") {
    await client.deleteWebhook({ drop_pending_updates: false });
    console.log("Webhook deleted. Telegram will stop delivering.");
    return;
  }

  if (arg) {
    const secret = process.env.TELEGRAM_WEBHOOK_SECRET_TOKEN;
    if (!secret) throw new Error("TELEGRAM_WEBHOOK_SECRET_TOKEN is not set");
    const url = `${arg.replace(/\/+$/, "")}${ROUTE}`;
    await client.setWebhook(url, {
      secret_token: secret,
      allowed_updates: ALLOWED_UPDATES,
    });
    console.log(`Webhook set to ${url}`);
  }

  const me = await client.getMe();
  const info = await client.getWebhookInfo();
  console.log(`Bot: @${me.username} (${me.first_name})`);
  console.log(`Webhook: ${info.url || "(none)"}`);
  console.log(`Pending updates: ${info.pending_update_count}`);
  if (info.last_error_message) {
    console.log(`Last error: ${info.last_error_message}`);
  }
  console.log(
    "\nSet TELEGRAM_BOT_USERNAME on the Convex deployment to @" +
      me.username +
      " (without the @) so Mates can build the link people open.",
  );
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
