"use server";

import { auth } from "@clerk/nextjs/server";
import type { ObjectType } from "convex/values";
import { api } from "../../convex/_generated/api";
import type { newOrganizationArgs } from "../../convex/abuse";
import { fetchAction, fetchQuery, fetchMutation } from "convex/nextjs";

export interface DomainMatchResult {
  id: string;
  name: string | null;
  slug: string | null;
  publicMetadata?: Record<string, any>;
  source?: "clerk" | "convex";
}

export async function findConvexOrganizationByDomain(
  domain: string
): Promise<DomainMatchResult | null> {
  try {
    const convexOrg = await fetchQuery(
      api.core.organizations.index.getOrganizationByDomain,
      {
        domain: domain.toLowerCase().trim(),
      }
    );

    if (convexOrg) {
      return {
        id: convexOrg._id,
        name: convexOrg.name,
        slug: convexOrg.slug || null,
        source: "convex",
      };
    }

    return null;
  } catch (error) {
    console.error("Error querying Convex organization:", error);
    return null;
  }
}

export async function hasAnyConvexMembership(
  clerkUserId: string
): Promise<boolean> {
  try {
    const session = await auth();
    if (session.userId !== clerkUserId) return false;
    const token = await session.getToken({ template: "convex" });
    if (!token) return false;
    // Check if user exists in Convex and has any memberships
    const userDoc = await fetchQuery(api.core.users.index.getUser, {
      clerkId: clerkUserId,
    }, { token });

    if (!userDoc) {
      return false;
    }

    // Get user's organizations
    const orgs = await fetchQuery(api.core.organizations.index.listForUser, {
      userId: userDoc._id,
    }, { token });

    return orgs.some((org) => org !== null);
  } catch (error) {
    console.error("Error checking memberships:", error);
    return false;
  }
}

/** What an edition adds to a new organization (edition-organization.ts). */
export type NewOrganizationExtras = Partial<ObjectType<typeof newOrganizationArgs>>;

export interface CreateOrganizationInput {
  name: string;
  domain: string;
  slug?: string;
  imageUrl?: string;
  website?: string;
  extras?: NewOrganizationExtras;
}

export async function createOrganizationWithDetails(
  input: CreateOrganizationInput,
  creatorUserId: string,
  logoFile?: File | null
): Promise<{ id: string }> {
  // Generate a proper slug based on organization name, with domain as fallback
  const generateSlug = (name: string, domain: string) => {
    // First try to use the organization name
    if (name && name.trim()) {
      return name
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9\s-]/g, '') // Remove special chars except spaces and hyphens
        .replace(/\s+/g, '-') // Replace spaces with hyphens
        .replace(/-+/g, '-') // Replace multiple hyphens with single hyphen
        .replace(/^-|-$/g, ''); // Remove leading/trailing hyphens
    }

    // Fallback to domain-based slug
    return domain.replace(/\./g, "-").toLowerCase();
  };

  let slug = input.slug || generateSlug(input.name, input.domain);

  // Ensure slug has minimum length and isn't empty
  if (!slug || slug.length < 2) {
    // Use first part of domain as fallback
    const domainPart = input.domain.split('.')[0];
    slug = domainPart.length >= 2 ? domainPart : `org-${Date.now()}`;
  }

  // fetchMutation/fetchQuery make anonymous calls unless we forward the
  // caller's Clerk JWT — without it, createOrganization's auth gate rejects
  // with UNAUTHENTICATED even though the user is signed in.
  const { getToken } = await auth();
  const token = (await getToken({ template: "convex" })) ?? undefined;
  if (!token) {
    throw new Error(
      "Could not obtain a Convex auth token for the current session."
    );
  }

  // The organization seats its creator as owner inside createOrganization,
  // so the Convex user must exist first: the signed-in person's own sync,
  // which finds their row or makes it from their session.
  const userDoc = await fetchQuery(
    api.core.users.main.getUser,
    { clerkId: creatorUserId },
    { token }
  );
  if (!userDoc?._id) {
    await fetchAction(api.core.users.main.syncUserFromClerk, {}, { token });
  }

  // Create organization in Convex ONLY (no Clerk organization)
  const convexOrgId = await fetchMutation(
    api.core.organizations.main.createOrganization,
    {
      name: input.name,
      slug,
      domain: input.domain.toLowerCase(),
      imageUrl: input.imageUrl,
      website: input.website,
      ...input.extras,
    },
    { token }
  );

  return { id: convexOrgId };
}
