import { expect, test } from "bun:test";
import { createElement } from "../apps/web/node_modules/react/index.js";
import { renderToStaticMarkup } from "../apps/web/node_modules/react-dom/server.node.js";
import { SetCell } from "../apps/web/src/components/apps/back/secrets/secret-grid.tsx";

// A key an app now sends elsewhere waits for its owner's yes, given on the
// button that names the host (Secrets).
test("the owner is shown the whole host they allow, never one cut before its end", () => {
  const host = "api.stripe.com.a-long-name-that-goes-on.evil.example";
  const html = renderToStaticMarkup(createElement(SetCell, {
    secret: { name: "STRIPE_KEY", space: "live", source: "owner", updatedAt: 0, held: true },
    route: null, held: { host, busy: false, onAllow() {} }, onReveal: async () => null, onReplace() {}, onDelete() {},
  }));
  const button = html.match(new RegExp(`<button[^>]*>Allow ${host}</button>`))?.[0];
  expect(button).toBeDefined();
  expect(button).not.toContain("truncate");
  // The row grows with it.
  expect(html).not.toMatch(/class="[^"]*(^|\s)h-7 min-w-0/);
});
