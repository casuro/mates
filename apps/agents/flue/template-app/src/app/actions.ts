"use server";

import { revalidatePath } from "next/cache";
import { requireVisitor } from "@/casuro";
import { db } from "@/db";
import { notes } from "@/db/schema";

// A server action checks who is calling every time; proxy.ts has verified the
// visitor, but deciding what they may do is the action's job.
export async function addNote(formData: FormData) {
  const visitor = await requireVisitor();
  const body = String(formData.get("body") ?? "").trim();
  if (!body) return;
  await db.insert(notes).values({ body: body.slice(0, 2000), authorId: visitor.id, authorName: visitor.name });
  revalidatePath("/");
}
