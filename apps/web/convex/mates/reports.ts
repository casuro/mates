import { ConvexError, v } from "convex/values";
import { internalAction, mutation } from "../_generated/server";
import { internal } from "../_generated/api";
import { sendEmailWithResend } from "../communication/emails/utils";
import { SUPPORT_EMAIL } from "../../src/lib/site";
import { ownedMate } from "./index";

// Reporting a mate's reply as objectionable (App Store guideline 1.2: an
// app whose content is made by AI has a way to report it, and the reports
// are answered). The iPhone app files one from a held-down reply; it is
// kept, and emailed to support at once so someone reads it.

const TEXT_MAX = 4000;
const REASON_MAX = 500;

export const report = mutation({
  args: { mateId: v.id("mates"), text: v.string(), reason: v.optional(v.string()) },
  handler: async (ctx, { mateId, text, reason }) => {
    const owned = await ownedMate(ctx, mateId);
    if (!owned) throw new ConvexError("Not authorized");
    const said = text.trim().slice(0, TEXT_MAX);
    if (!said) throw new ConvexError("There is nothing to report");
    const why = reason?.trim().slice(0, REASON_MAX) || undefined;
    const reportId = await ctx.db.insert("mateReplyReports", {
      organizationId: owned.mate.organizationId,
      userId: owned.user._id,
      mateId,
      model: owned.mate.model,
      text: said,
      reason: why,
      createdAt: Date.now(),
    });
    await ctx.scheduler.runAfter(0, internal.mates.reports.notify, {
      reportId,
      from: owned.user.email,
      mateName: owned.mate.name,
      model: owned.mate.model,
      text: said,
      reason: why,
    });
    return null;
  },
});

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export const notify = internalAction({
  args: {
    reportId: v.id("mateReplyReports"),
    from: v.string(),
    mateName: v.string(),
    model: v.optional(v.string()),
    text: v.string(),
    reason: v.optional(v.string()),
  },
  handler: async (_ctx, { reportId, from, mateName, model, text, reason }) => {
    // Nobody is named to read it: the report stays in its table.
    if (!SUPPORT_EMAIL) return null;
    const lines = [
      `${from} reported a reply from their mate ${mateName}${model ? ` (${model})` : ""}.`,
      `Why: ${reason ?? "no reason given"}`,
      `The reply:\n${text}`,
      `Report ${reportId}`,
    ];
    await sendEmailWithResend({
      to: SUPPORT_EMAIL,
      subject: `A mate's reply was reported (${mateName})`,
      text: lines.join("\n\n"),
      html: lines.map((line) => `<p>${escapeHtml(line).replace(/\n/g, "<br>")}</p>`).join(""),
    });
    return null;
  },
});
