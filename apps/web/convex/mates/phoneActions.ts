"use node";

import { ConvexError, v } from "convex/values";
import { action, internalAction, type ActionCtx } from "../_generated/server";
import type { Doc, Id } from "../_generated/dataModel";
import { internal } from "../_generated/api";
import {
  assertCarrierConfigured,
  buyNumber,
  currentCarrier,
  currentRoute,
  findNumber,
  homeFault,
  placementOf,
  putOnRoute,
  releaseNumber,
  searchNumbers,
  type AvailableNumber,
  type PhoneCarrier,
  type Placement,
} from "../lib/phoneCarrier";
import { callRouteValidator, requireDeployment } from "./phone";
import {
  OrderUnclear,
  type CallRoute,
  formatUsNumber,
  isAreaCode,
  normalizeUsNumber,
} from "../lib/matePhone";
import { billingBaseUrl } from "../billing/actions";
import { agreePhoneTerms, buyingAloneRefused, chargeForPhone, endPhoneBill, phoneSaleRefused } from "../billing/phoneCharges";
import { PHONE_WORDS, phoneBill } from "../billing/phonePrice";
import { sendEach } from "../communication/emails/plain";

// Whether a number can be paid for, and adding a card, under the names the page calls.
export { askAdminForCard, cardSetupSession, confirmCardSetup, paymentCheck } from "../billing/phoneCharges";
export type { PaymentCheck } from "../billing/phoneCharges";

// Buying and giving back a mate's phone number: billing/phoneCharges.ts for
// what it costs the organization, the carrier (lib/phoneCarrier.ts) for the
// number, and the steps in phone.ts and phoneRequests.ts to record each.
//
// The order is what keeps them in step. The mate's place is reserved first,
// so a second click buys nothing; it is paid for next, where numbers are
// sold, and the number bought only after that; whichever step fails undoes
// the ones before it. When nobody can tell whether the carrier gave us the
// number, nothing is undone: settlePurchase asks again until it can.

/** Fails early, before anything is reserved, when the line is not set up. */
function assertConfigured(): void {
  assertCarrierConfigured();
}

/** Numbers the owner can pick from, in an area code or near it. */
export const search = action({
  args: { mateId: v.id("mates"), areaCode: v.string() },
  handler: async (ctx, { mateId, areaCode }): Promise<AvailableNumber[]> => {
    const context = await ctx.runQuery(internal.mates.phone.enableContext, { mateId });
    if (!context) throw new ConvexError("Not authorized");
    if (!context.eligibility.ok) throw new ConvexError(context.eligibility.reason);
    const refused = await phoneSaleRefused(context.payer);
    if (refused) throw new ConvexError(refused);
    if (!isAreaCode(areaCode.trim())) throw new ConvexError("An area code is three digits, like 415");
    return await searchNumbers(areaCode.trim());
  },
});

type Purchase = { phoneNumber: string; substituted: boolean };

/** How soon a purchase whose end was not seen is looked into. */
const SETTLE_SOON_MS = 60_000;

/** The purchase goes on without its buyer: the number is theirs shortly, or it is undone. */
class StillSettling extends ConvexError<string> {
  constructor() {
    super(PHONE_WORDS.settling);
  }
}

/**
 * Get a number for a mate's owner. The mate's place is held with who agreed
 * to it, then it is paid for, and only then is a number bought from the
 * carrier; when that fails the payment is undone. When the number picked is
 * gone, the next one in its area code is bought instead and the result says
 * so. When it is not known whether the carrier sold it, no other is bought
 * and nothing is undone: that is StillSettling, and settlePurchase's. The
 * same path for a member buying on their own and an admin approving a
 * request, whose approval is the agreement.
 */
async function purchase(
  ctx: ActionCtx,
  {
    mateId,
    ownerId,
    agreedBy,
    phoneNumber,
    areaCode,
  }: { mateId: Id<"mates">; ownerId: Id<"users">; agreedBy: Id<"users">; phoneNumber: string; areaCode: string },
): Promise<Purchase> {
  const context = await ctx.runQuery(internal.mates.phone.purchaseContext, { mateId, ownerId });
  if (!context) throw new ConvexError("This mate is not available for a number");
  if (!context.eligibility.ok) throw new ConvexError(context.eligibility.reason);
  if (context.hasLine) throw new ConvexError("This mate already has a phone number");
  const number = normalizeUsNumber(phoneNumber);
  if (!number) throw new ConvexError("Pick one of the numbers offered");
  assertConfigured();
  const carrier = currentCarrier();
  const callRoute = currentRoute();
  // On OpenAI's route the carrier has to be able to ask our server about a
  // call. A number that could not ring is not sold.
  if (callRoute === "openai") {
    const fault = await homeFault(carrier, callRoute).catch((err) => (err instanceof Error ? err.message : String(err)));
    if (fault) {
      console.error("[mate-phone] no number is sold:", fault);
      throw new ConvexError(PHONE_WORDS.notSold);
    }
  }
  const terms = await agreePhoneTerms(context.payer);

  const numberId = await ctx.runMutation(internal.mates.phone.reserve, { mateId, ownerId, phoneNumber: number, agreedBy, terms });

  // 1. The money, where numbers are sold. A failed charge stops everything here.
  const { bill, note } = await chargeForPhone(ctx, { numberId, payer: context.payer, terms });

  // 2. The number. The one picked, or the next in its area code.
  const candidates = [number];
  if (isAreaCode(areaCode)) {
    const nearby = await searchNumbers(areaCode, 5).catch(() => []);
    for (const n of nearby) if (!n.nearby && !candidates.includes(n.phoneNumber)) candidates.push(n.phoneNumber);
  }
  for (const candidate of candidates) {
    await ctx.runMutation(internal.mates.phone.noteOrder, { numberId, phoneNumber: candidate, carrier, callRoute });
    let carrierNumberId: string | undefined;
    try {
      carrierNumberId = await buyNumber(candidate, referenceFor(mateId), carrier, callRoute);
      await ctx.runMutation(internal.mates.phone.activate, {
        numberId,
        carrier,
        callRoute,
        carrierNumberId,
        ...(candidate !== number ? { phoneNumber: candidate } : {}),
      });
      await ctx.scheduler.runAfter(0, internal.mates.phoneActions.notifyPurchase, {
        numberId,
        ...(note ? { note } : {}),
      });
      return { phoneNumber: candidate, substituted: candidate !== number };
    } catch (err) {
      console.error("[mate-phone] purchase failed", candidate, err);
      if (carrierNumberId || err instanceof OrderUnclear) {
        await ctx.scheduler.runAfter(SETTLE_SOON_MS, internal.mates.phoneActions.settlePurchase, { numberId, attempt: 0 });
        throw new StillSettling();
      }
    }
  }
  if (bill) await endPhoneBill(bill, "credit").catch((e) => console.error("[mate-phone] could not undo the charge", number, e));
  await ctx.runMutation(internal.mates.phone.abandon, { numberId });
  throw new ConvexError(PHONE_WORDS.noneLeft);
}

/** What a number is bought for, as the carrier keeps it. */
const referenceFor = (mateId: Id<"mates">) => `mate:${mateId}`;

/** Looks at a carrier that shows no such number before the order counts as never made. */
const LOOKS_FOR_NOTHING = 2;
/** Looks at a number we hold and cannot get working before it is given back. */
const LOOKS_FOR_BROKEN = 4;

/**
 * Bring a purchase that nobody saw the end of to one: the carrier is asked
 * whether we hold the number. Held, it is put on its route and is the
 * mate's; not held, or never working, it is given back and what was paid too.
 * Each look books the next (mates/phone.ts claimSettlement), so a throw here
 * is tried again and a number we pay for is never forgotten.
 */
export const settlePurchase = internalAction({
  args: { numberId: v.id("matePhoneNumbers"), attempt: v.number() },
  handler: async (ctx, { numberId, attempt }): Promise<void> => {
    const open = await ctx.runMutation(internal.mates.phone.claimSettlement, { numberId, attempt });
    if (!open) return;
    const { carrier, route, phoneNumber, bill } = open;
    const looks = attempt + 1;
    const found = carrier && !open.taken ? await findNumber(carrier, phoneNumber, referenceFor(open.mateId)) : null;
    if (found === "unmarked") {
      // We pay for it, and it may be this order's: neither refunded nor given back. The next look is booked.
      console.error("[mate-phone] a number is held with no reference, so its purchase stays open", phoneNumber);
      return;
    }
    if (carrier && found?.ready && open.wanted) {
      try {
        await putOnRoute(carrier, found.id, route);
        await ctx.runMutation(internal.mates.phone.activate, {
          numberId,
          carrier,
          callRoute: route,
          carrierNumberId: found.id,
        });
        await ctx.scheduler.runAfter(0, internal.mates.phoneActions.notifyPurchase, { numberId });
        return;
      } catch (err) {
        console.error("[mate-phone] a bought number does not work yet", phoneNumber, err);
      }
    }
    const over = !carrier || (found ? !open.wanted || looks >= LOOKS_FOR_BROKEN : looks >= LOOKS_FOR_NOTHING);
    if (!over) return;
    if (carrier && found) await releaseNumber(carrier, found.id);
    if (bill) await endPhoneBill(bill, "credit");
    await ctx.runMutation(internal.mates.phone.abandon, { numberId });
    console.error("[mate-phone] a purchase was undone", phoneNumber);
    if (open.wanted && open.ownerEmail) {
      await sendEach([open.ownerEmail], {
        subject: `${open.mateName}'s phone number could not be set up`,
        paragraphs: [
          `${formatUsNumber(phoneNumber)} could not be set up for ${open.mateName}.${bill ? PHONE_WORDS.undone : ""}`,
          `You can pick another number at any time.`,
        ],
        link: `${billingBaseUrl()}/mates/${open.mateId}?tab=phone`,
        cta: "Pick a number",
      });
    }
  },
});

export type RequestResult = { status: "active"; phoneNumber: string; substituted: boolean } | { status: "pending" };

/**
 * Get it, from the mate's phone, once the owner has agreed to the terms.
 * Where the organization lets members buy on their own (or the member is
 * an admin) the number is bought now; otherwise a request goes to the
 * admins.
 */
export const request = action({
  args: { mateId: v.id("mates"), phoneNumber: v.string(), areaCode: v.string(), agreed: v.literal(true) },
  handler: async (ctx, { mateId, phoneNumber, areaCode }): Promise<RequestResult> => {
    const context = await ctx.runQuery(internal.mates.phoneRequests.requestContext, { mateId });
    if (!context) throw new ConvexError("Not authorized");
    if (context.pending) throw new ConvexError("A request for this mate is already waiting");
    if (context.needsApproval) {
      await ctx.runMutation(internal.mates.phoneRequests.insertRequest, {
        organizationId: context.organizationId,
        mateId,
        requesterId: context.requesterId,
        phoneNumber,
        areaCode: areaCode.trim(),
        agreedAt: Date.now(),
      });
      return { status: "pending" };
    }
    const bought = await purchase(ctx, {
      mateId,
      ownerId: context.requesterId,
      agreedBy: context.requesterId,
      phoneNumber,
      areaCode: areaCode.trim(),
    });
    return { status: "active", ...bought };
  },
});

/** An admin approving a member's request: the purchase runs for the member, and the approval is the agreement. */
export const approve = action({
  args: { requestId: v.id("matePhoneRequests") },
  handler: async (ctx, { requestId }): Promise<Purchase> => {
    const context = await ctx.runQuery(internal.mates.phoneRequests.approveContext, { requestId });
    if (!context) throw new ConvexError("Request not found");
    const { request: req, adminId } = context;
    if (req.status !== "pending") throw new ConvexError("This request was already decided");
    if (!adminId) throw new ConvexError("Not authorized");
    const bought = await purchase(ctx, {
      mateId: req.mateId,
      ownerId: req.requesterId,
      agreedBy: adminId,
      phoneNumber: req.phoneNumber,
      areaCode: req.areaCode,
    }).catch(async (err) => {
      // The approval stands, and the purchase goes on by itself.
      if (err instanceof StillSettling) await ctx.runMutation(internal.mates.phoneRequests.markApproved, { requestId, boughtNumber: req.phoneNumber, adminId });
      throw err;
    });
    await ctx.runMutation(internal.mates.phoneRequests.markApproved, { requestId, boughtNumber: bought.phoneNumber, adminId });
    return bought;
  },
});

/**
 * Members buying without asking, or not. Turning it on needs a way to pay
 * where numbers are sold, since no admin looks at a purchase then.
 */
export const setApproval = action({
  args: { organizationId: v.id("organizations"), mode: v.union(v.literal("auto"), v.literal("admin")) },
  handler: async (ctx, { organizationId, mode }): Promise<void> => {
    const context = await ctx.runQuery(internal.mates.phoneRequests.adminContext, { organizationId });
    const refused = mode === "auto" ? await buyingAloneRefused(context.payer) : null;
    if (refused) throw new ConvexError(refused);
    await ctx.runMutation(internal.mates.phoneRequests.setApproval, { organizationId, mode });
  },
});

/** Tell the admins of a new request, or the member that it was declined. */
export const notifyRequest = internalAction({
  args: { requestId: v.id("matePhoneRequests"), kind: v.union(v.literal("requested"), v.literal("declined")) },
  handler: async (ctx, { requestId, kind }) => {
    const n = await ctx.runQuery(internal.mates.phoneRequests.notifyContext, { requestId });
    if (!n) return;
    const base = billingBaseUrl();
    const number = formatUsNumber(n.request.phoneNumber);
    if (kind === "requested") {
      await sendEach(n.adminEmails, {
        subject: `${n.requesterName} asked for a phone number for ${n.mateName}`,
        paragraphs: [
          `${n.requesterName} would like ${number} for their mate ${n.mateName}.${PHONE_WORDS.asked}`,
        ],
        link: `${base}/settings/billing`,
        cta: "Review the request",
      });
      return;
    }
    await sendEach(n.requesterEmail ? [n.requesterEmail] : [], {
      subject: `Your phone number request for ${n.mateName}`,
      paragraphs: [`Your request for ${number} was declined${n.request.declineReason ? `: ${n.request.declineReason}` : "."}`],
      link: `${base}/mates/${n.request.mateId}?tab=phone`,
      cta: `Open ${n.mateName}`,
    });
  },
});

/**
 * After a purchase, two notices: the owner gets the number and what to do
 * next, the billing admins who got it and what was charged, if anything
 * (`note`). An owner who is also a billing admin gets one email with both.
 */
export const notifyPurchase = internalAction({
  args: { numberId: v.id("matePhoneNumbers"), note: v.optional(v.string()) },
  handler: async (ctx, { numberId, note }) => {
    const n = await ctx.runQuery(internal.mates.phoneRequests.purchaseNoticeContext, { numberId });
    if (!n) return;
    const base = billingBaseUrl();
    const number = formatUsNumber(n.phoneNumber);
    const told = note ?? n.charge;
    const charge = told ? [told] : [];
    const yours = [
      ...(n.approverName ? [`${n.approverName} approved your request.`] : []),
      `${n.mateName} answers on ${number}.`,
      `Next, verify your phone from ${n.mateName}'s Phone tab, so a call from you is you, and set a PIN.`,
    ];
    const ownerIsAdmin = Boolean(n.ownerEmail && n.adminEmails.includes(n.ownerEmail));
    await sendEach(n.ownerEmail ? [n.ownerEmail] : [], {
      subject: `${n.mateName} has a phone number: ${number}`,
      paragraphs: ownerIsAdmin ? [...yours, ...charge] : yours,
      link: `${base}/mates/${n.mateId}?tab=phone`,
      cta: "Verify your phone",
    });
    await sendEach(
      n.adminEmails.filter((email) => email !== n.ownerEmail),
      {
        subject: `Phone number added: ${number} for ${n.mateName}`,
        paragraphs: [`${n.ownerName} got ${number} for their mate ${n.mateName}.`, ...charge],
        link: `${base}/settings/billing`,
        cta: "See phone numbers",
      },
    );
  },
});

/**
 * Switch a number off. It keeps answering until the end of a period already
 * paid for, if there is one, then goes back to the carrier.
 */
async function switchOff(
  ctx: ActionCtx,
  line: { id: Id<"matePhoneNumbers">; status: string; bill: string | null },
  paidUntil: number | null,
): Promise<{ releaseAt: number }> {
  if (line.status !== "active") throw new ConvexError("This number is already switched off");
  if (line.bill) await endPhoneBill(line.bill, "keep");
  const now = Date.now();
  const releaseAt = line.bill ? Math.max(now, paidUntil ?? now) : now;
  // Two clicks both get past the read; only the first changes the row.
  const marked = await ctx.runMutation(internal.mates.phone.markReleasing, { numberId: line.id, releaseAt });
  if (marked) await ctx.scheduler.runAt(releaseAt, internal.mates.phoneActions.release, { numberId: line.id });
  return { releaseAt };
}

/** The mate's owner switching its number off. */
export const disable = action({
  args: { mateId: v.id("mates") },
  handler: async (ctx, { mateId }): Promise<{ releaseAt: number }> => {
    const context = await ctx.runQuery(internal.mates.phone.enableContext, { mateId });
    if (!context) throw new ConvexError("Not authorized");
    if (!context.line) throw new ConvexError("This mate has no number to switch off");
    return await switchOff(ctx, context.line, context.paidUntil);
  },
});

/** A billing admin switching off any number in their organization. */
export const adminDisable = action({
  args: { numberId: v.id("matePhoneNumbers") },
  handler: async (ctx, { numberId }): Promise<{ releaseAt: number }> => {
    const line = await ctx.runQuery(internal.mates.phoneRequests.lineForAdmin, { numberId });
    if (!line) throw new ConvexError("Number not found");
    const org = await ctx.runQuery(internal.mates.phoneRequests.adminContext, { organizationId: line.organizationId });
    return await switchOff(ctx, { id: line._id, status: line.status, bill: phoneBill(line) }, org.paidUntil);
  },
});

/** Give the number back to the carrier it came from, if it got as far as one. */
async function giveBack(line: Pick<Doc<"matePhoneNumbers">, "carrier" | "carrierNumberId" | "telnyxNumberId">): Promise<void> {
  const id = line.carrierNumberId ?? line.telnyxNumberId;
  if (id) await releaseNumber(line.carrier ?? "telnyx", id);
}

/** What moving a number found and did. Holds no secret: it is printed. */
export interface Move {
  carrier: PhoneCarrier;
  to: CallRoute;
  /** Where the carrier said the calls in went. */
  before: Placement;
  /** What our row said carries the number's calls. */
  rowBefore: CallRoute;
  changes: { carrier: boolean; row: boolean };
  /** Why it must not be moved there. */
  fault: string | null;
  notes: string[];
  applied: boolean;
  /** Read back from the carrier after the change. */
  after: Placement | null;
}

/**
 * Move one number's calls to OpenAI or back to LiveKit: the carrier's home
 * for it, which decides calls in, then our row, which decides calls out.
 * Only looks unless `apply`. Safe to run again: a move that stopped half way
 * is finished by the next. Run by apps/agents/phone/scripts/move-mate-numbers.ts.
 */
export const moveNumber = internalAction({
  args: { deployment: v.string(), phoneNumber: v.string(), to: callRouteValidator, apply: v.boolean() },
  handler: async (ctx, { deployment, phoneNumber, to, apply }): Promise<Move> => {
    requireDeployment(deployment);
    const line = await ctx.runQuery(internal.mates.phone.lineToMove, { phoneNumber });
    if (!line) throw new ConvexError("No mate has this number");
    const { carrier, carrierNumberId } = line;
    if (!carrierNumberId) throw new ConvexError("This number's row does not say what its carrier calls it");
    const before = await placementOf(carrier, carrierNumberId);
    const changes = { carrier: before.on !== to || before.rewritten, row: line.route !== to };
    const fault = await homeFault(carrier, to);
    const notes =
      to === "openai"
        ? [
            ...(line.ownerVerified ? [] : ["the owner's phone is not verified"]),
            ...(line.hasPin ? [] : ["no PIN is set"]),
          ]
        : [];
    const move: Move = { carrier, to, before, rowBefore: line.route, changes, fault, notes, applied: false, after: null };
    if (!apply || fault || !(changes.carrier || changes.row)) return move;
    await putOnRoute(carrier, carrierNumberId, to);
    if (changes.row) await ctx.runMutation(internal.mates.phone.setCallRoute, { phoneNumber, route: to });
    return { ...move, applied: true, after: await placementOf(carrier, carrierNumberId) };
  },
});

/** Give a switched-off number back once its paid period is over. */
export const release = internalAction({
  args: { numberId: v.id("matePhoneNumbers") },
  handler: async (ctx, { numberId }) => {
    const line = await ctx.runQuery(internal.mates.phone.getLine, { numberId });
    if (!line || line.status !== "releasing") return;
    await giveBack(line);
    await ctx.runMutation(internal.mates.phone.markReleased, { numberId });
  },
});

/**
 * The mate is gone, so its number goes now, and what is left of a paid
 * period is credited.
 */
export const releaseNow = internalAction({
  args: { numberId: v.id("matePhoneNumbers"), reason: v.optional(v.literal("unpaid")) },
  handler: async (ctx, { numberId, reason }) => {
    const line = await ctx.runQuery(internal.mates.phone.getLine, { numberId });
    if (!line || line.status === "released") return;
    const bill = phoneBill(line);
    if (bill) await endPhoneBill(bill, "credit");
    await giveBack(line);
    await ctx.runMutation(internal.mates.phone.markReleased, { numberId });
    if (reason === "unpaid") {
      const n = await ctx.runQuery(internal.mates.phoneRequests.releaseNoticeContext, { numberId });
      if (n?.ownerEmail) {
        await sendEach([n.ownerEmail], {
          subject: `${n.mateName}'s phone number was switched off`,
          paragraphs: [
            `${formatUsNumber(line.phoneNumber)} was switched off because the subscription could not be paid.`,
            `Once billing is sorted out under Settings > Billing, ${n.mateName} can get a new number.`,
          ],
          link: `${billingBaseUrl()}/mates/${line.mateId}?tab=phone`,
          cta: `Open ${n.mateName}`,
        });
      }
    }
  },
});
