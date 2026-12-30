import { PRIVACY_URL } from "../../lib/instance";
import { ConvexError, v } from "convex/values";
import { internalAction } from "../../_generated/server";

import { internal } from "../../_generated/api";
import { SITE_NAME, SUPPORT_EMAIL, siteUrl } from "../../../src/lib/site";
import { escapeHtml, sendEmailWithResend } from "./utils";

export { sendEmailWithResend };

/**
 * Organization invitation email. Only reachable from invites.create and
 * invites.resend, which both require an organization admin; the outcome is
 * written back to the invite so the Members page can show a failed send.
 */
export const sendOrgInviteEmail = internalAction({
  args: { inviteId: v.id("invites") },
  handler: async (ctx, { inviteId }) => {
    const invite = await ctx.runQuery(
      internal.communication.emails.index.loadForEmail,
      { inviteId }
    );
    if (!invite) {
      console.warn("[invites] No open invite to email:", inviteId);
      return;
    }

    const baseUrl = siteUrl();
    const joinUrl = `${baseUrl}/auth/invitation/${encodeURIComponent(invite.token)}`;
    const subject = `Join ${invite.orgName} on ${SITE_NAME}`;
    const templateData = {
      orgName: invite.orgName,
      joinUrl,
      recipientEmail: invite.email,
      inviterName: invite.inviterName,
      role: invite.role.replaceAll("_", " "),
      baseUrl,
    };

    try {
      await sendEmailWithResend({
        to: invite.email,
        subject,
        html: getOrgInviteHtml(templateData),
        text: getOrgInviteText(templateData),
      });
      await ctx.runMutation(internal.communication.emails.index.recordEmail, {
        inviteId,
        status: "sent",
      });
    } catch (error) {
      const message =
        error instanceof ConvexError
          ? String(error.data)
          : error instanceof Error
            ? error.message
            : String(error);
      console.error("[invites] Invitation email failed:", inviteId, message);
      await ctx.runMutation(internal.communication.emails.index.recordEmail, {
        inviteId,
        status: "failed",
        error: message,
      });
    }
  },
});

type OrgInvite = {
  orgName: string;
  joinUrl: string;
  recipientEmail: string;
  inviterName?: string;
  role: string;
  baseUrl: string;
};

const invitedBy = (d: OrgInvite) => `${d.inviterName || "Your team"} invited you. Your role: ${d.role}.`;
const NOT_EXPECTED = "Not expecting this? You can ignore it.";

// The same look as the sign-in pages (components/auth/auth-frame.tsx), in the
// plain tables and inline styles mail programs draw.
export function getOrgInviteHtml(d: OrgInvite): string {
  const url = escapeHtml(d.joinUrl);
  const quiet = "margin:0;font-size:13px;line-height:20px;color:#6b6f78;";
  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Join ${escapeHtml(d.orgName)} on ${SITE_NAME}</title>
</head>
<body style="margin:0;padding:0;background:#f0f4f9;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f0f4f9;">
    <tr>
      <td align="center" style="padding:48px 24px;font-family:Arial,sans-serif;color:#10121a;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:360px;">
          <tr>
            <td align="center">
              <img src="${escapeHtml(d.baseUrl)}/mates-icon.png" width="64" height="64" alt="${SITE_NAME}" style="display:block;border:0;border-radius:14px;">
              <h1 style="margin:16px 0 8px;font-size:20px;line-height:26px;font-weight:500;">Join ${escapeHtml(d.orgName)} on ${SITE_NAME}</h1>
              <p style="margin:0 0 24px;font-size:14px;line-height:20px;color:#6b6f78;">${escapeHtml(invitedBy(d))}</p>
              <a href="${url}" style="display:block;background:#10121a;color:#ffffff;border-radius:8px;padding:12px 16px;font-size:14px;line-height:20px;font-weight:bold;text-decoration:none;">Join</a>
              <p style="${quiet}margin-top:24px;">Or open this link:<br><a href="${url}" style="color:#10121a;word-break:break-all;">${url}</a></p>
              <p style="${quiet}margin-top:32px;">Sent to ${escapeHtml(d.recipientEmail)}. ${NOT_EXPECTED}</p>
              <p style="${quiet}margin-top:8px;">${SUPPORT_EMAIL ? `<a href="mailto:${SUPPORT_EMAIL}" style="color:#6b6f78;">Help</a> &nbsp; ` : ""}<a href="${PRIVACY_URL}" style="color:#6b6f78;">Privacy</a></p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export function getOrgInviteText(d: OrgInvite): string {
  return `Join ${d.orgName} on ${SITE_NAME}

${invitedBy(d)}

${d.joinUrl}

Sent to ${d.recipientEmail}. ${NOT_EXPECTED}${SUPPORT_EMAIL ? `\nHelp: ${SUPPORT_EMAIL}` : ""}`;
}
