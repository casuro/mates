import { expect, test } from "bun:test";
import { getOrgInviteHtml, getOrgInviteText } from "../apps/web/convex/communication/emails/main.ts";
import { EMAIL_FROM, PRIVACY_URL, SUPPORT_EMAIL } from "../apps/web/convex/lib/instance.ts";

const invite = { orgName: "Acme", joinUrl: "https://app.getmates.co/auth/invitation/t1", recipientEmail: "ann@acme.com", inviterName: "Ben", role: "member", baseUrl: "https://app.getmates.co" };

test("an invitation is from Mates and names nobody else", () => {
  expect(EMAIL_FROM).toStartWith("Mates <");
  for (const body of [getOrgInviteHtml(invite), getOrgInviteText(invite)]) {
    expect(body).toContain("Join Acme on Mates");
    expect(body).toContain("Ben invited you");
    expect(body).toContain(invite.joinUrl);
    // An edition's own support and privacy addresses may hold its company's name; nothing else does.
    const rest = [SUPPORT_EMAIL, PRIVACY_URL].filter(Boolean).reduce((text, address) => text.replaceAll(address, ""), body);
    expect(rest).not.toMatch(/casuro/i);
    // With no support address set, no made-up one stands in its place.
    if (!SUPPORT_EMAIL) expect(body).not.toMatch(/example\.com|mailto:|Help/);
  }
});

test("what people typed cannot add to the email's HTML", () => {
  const html = getOrgInviteHtml({ ...invite, orgName: '<a href="https://evil.example">Win</a>', inviterName: "<img src=x>" });
  expect(html).not.toContain('<a href="https://evil.example"');
  expect(html).not.toContain("<img src=x>");
});
