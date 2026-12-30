"use node";

import { v } from "convex/values";
import { internalAction } from "../../_generated/server";
import { internal } from "../../_generated/api";

interface FirecrawlBranding {
  images?: {
    logo?: string;
  };
}

// Reads the organization's logo off its website while it is being created;
// the first-run wizard waits for brandingStatus to settle.
export const scrapeOrganizationBranding = internalAction({
  args: {
    orgId: v.id("organizations"),
    websiteUrl: v.string(),
  },
  handler: async (ctx, { orgId, websiteUrl }) => {
    const apiKey = process.env.FIRECRAWL_API_KEY;
    if (!apiKey) {
      console.error("FIRECRAWL_API_KEY not configured, skipping branding scrape");
      await ctx.runMutation(
        internal.core.organizations.main.updateOrganizationBranding,
        { id: orgId, brandingStatus: "failed" }
      );
      return;
    }

    try {
      const response = await fetch("https://api.firecrawl.dev/v2/scrape", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          url: websiteUrl,
          onlyMainContent: false,
          maxAge: 172800000,
          formats: ["branding"],
        }),
      });

      if (!response.ok) {
        const errorText = await response.text();
        console.error("Firecrawl API error:", response.status, errorText);
        await ctx.runMutation(
          internal.core.organizations.main.updateOrganizationBranding,
          { id: orgId, brandingStatus: "failed" }
        );
        return;
      }

      const data = await response.json();
      const branding: FirecrawlBranding = data?.data?.branding ?? {};
      const metadata = data?.data?.metadata;

      const logoUrl =
        branding.images?.logo || metadata?.ogImage || undefined;

      await ctx.runMutation(
        internal.core.organizations.main.updateOrganizationBranding,
        {
          id: orgId,
          imageUrl: logoUrl,
          brandingStatus: "completed",
        }
      );
    } catch (error) {
      console.error("Firecrawl scrape failed:", error);
      await ctx.runMutation(
        internal.core.organizations.main.updateOrganizationBranding,
        { id: orgId, brandingStatus: "failed" }
      );
    }
  },
});
