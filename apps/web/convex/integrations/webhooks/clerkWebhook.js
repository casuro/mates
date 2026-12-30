import { httpAction } from "../../_generated/server";
import { internal } from "../../_generated/api";
import {
  corsHeaders,
  base64ToUint8Array,
  uint8ArrayToBase64,
  normalizeBase64,
} from "./utils";

export function registerClerkWebhookRoutes(http) {
  http.route({
    path: "/clerk/webhook",
    method: "GET",
    handler: httpAction(async () => {
      return new Response(
        JSON.stringify({
          ok: true,
          message: "Clerk webhook endpoint is active",
          supportedEvents: [
            "user.created",
            "user.updated",
            "user.deleted",
          ],
        }),
        {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        }
      );
    }),
  });

  http.route({
    path: "/clerk/webhook",
    method: "POST",
    handler: httpAction(async (ctx, request) => {
      try {
        const rawBody = await request.text();

        const svixId = request.headers.get("svix-id") || "";
        const svixTimestamp = request.headers.get("svix-timestamp") || "";
        const svixSignature = request.headers.get("svix-signature") || "";
        const clerkSecret = process.env.CLERK_WEBHOOK_SECRET || "";

        // Only Clerk may sync people by their Clerk id: without the secret
        // to check its signature, nothing here is believed.
        if (!clerkSecret) {
          console.error("CLERK_WEBHOOK_SECRET is not set; refusing /clerk/webhook");
          return new Response(
            JSON.stringify({ ok: false, error: "not_configured" }),
            {
              status: 500,
              headers: { ...corsHeaders, "Content-Type": "application/json" },
            }
          );
        }

        if (!svixId || !svixTimestamp || !svixSignature) {
          return new Response(
            JSON.stringify({ ok: false, error: "missing_signature" }),
            {
              status: 401,
              headers: { ...corsHeaders, "Content-Type": "application/json" },
            }
          );
        }

        const encoder = new TextEncoder();
        const payloadToSign = encoder.encode(
          `${svixId}.${svixTimestamp}.${rawBody}`
        );

        const base64SecretRaw = clerkSecret.startsWith("whsec_")
          ? clerkSecret.slice("whsec_".length)
          : clerkSecret;
        const base64Secret = normalizeBase64(base64SecretRaw);
        const keyData = base64ToUint8Array(base64Secret);
        const cryptoKey = await crypto.subtle.importKey(
          "raw",
          keyData,
          { name: "HMAC", hash: "SHA-256" },
          false,
          ["sign"]
        );
        const mac = await crypto.subtle.sign(
          "HMAC",
          cryptoKey,
          payloadToSign
        );
        const computedBase64 = uint8ArrayToBase64(new Uint8Array(mac));

        const provided = svixSignature
          .split(",")
          .map((part) => part.trim())
          .map((part, idx, arr) => {
            if (part.includes("=")) return part.split("=")[1];
            if (
              (part === "v1" || part === "v2" || part === "v3") &&
              idx + 1 < arr.length
            ) {
              return arr[idx + 1];
            }
            return part;
          })
          .filter(
            (token) =>
              token && token !== "v1" && token !== "v2" && token !== "v3"
          );

        if (!provided.includes(computedBase64)) {
          return new Response(
            JSON.stringify({ ok: false, error: "invalid_signature" }),
            {
              status: 401,
              headers: { ...corsHeaders, "Content-Type": "application/json" },
            }
          );
        }

        let event = null;
        try {
          event = JSON.parse(rawBody || "{}");
        } catch {
          console.error("Failed to parse a Clerk webhook body");
          return new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }

        const eventType = event?.type;
        const data = event?.data || {};

        console.log("Clerk webhook received:", eventType);

        try {
          if (eventType === "user.created" || eventType === "user.updated") {
            // The primary address, and whether Clerk verified it: only a
            // verified one links the person to a row made before they
            // signed in (core/users/main.ts).
            const addresses = data.email_addresses || [];
            const primary =
              addresses.find((a) => a.id === data.primary_email_address_id) ||
              addresses[0];
            await ctx.runMutation(internal.core.users.main.syncFromClerkWebhook, {
              clerkId: data.id,
              email: primary?.email_address || undefined,
              emailVerified: primary?.verification?.status === "verified",
              firstName: data.first_name || undefined,
              lastName: data.last_name || undefined,
              imageUrl: data.image_url || undefined,
            });
          }

          if (eventType === "user.deleted" && data.id) {
            // The login is gone (deleted by another service on the
            // same Clerk application, or in Clerk's dashboard): the same cleanup
            // as deleting from the app (core/users/deletion.ts). After the
            // app's own deletion this finds nobody and does nothing.
            await ctx.runMutation(internal.core.users.deletion.deleteByClerkId, { clerkId: data.id });
          }
        } catch (handlerError) {
          console.error("Clerk webhook handling error:", handlerError);
        }

        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      } catch (error) {
        console.error("HTTP Action Error (/clerk/webhook):", error);
        return new Response(
          JSON.stringify({ success: false, message: "Internal Server Error" }),
          {
            status: 500,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
          }
        );
      }
    }),
  });

  http.route({
    path: "/clerk/webhook",
    method: "OPTIONS",
    handler: httpAction(async () => {
      return new Response(null, {
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "POST, OPTIONS",
          "Access-Control-Allow-Headers":
            "Content-Type, svix-id, svix-timestamp, svix-signature",
        },
      });
    }),
  });
}
