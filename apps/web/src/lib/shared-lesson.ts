import { api } from "../../convex/_generated/api";
import { convex, secret } from "@/lib/mcp/tasks";

/** A token as Convex makes it (convex/lessons/shared.ts): 32 bytes in base64url. */
const TOKEN = /^[\w-]{43}$/;

/** The lesson somebody shared behind a link, or null: made up, or no longer shared. */
export const sharedLesson = async (token: string) =>
  TOKEN.test(token) ? await convex().query(api.lessons.shared.read, { secret: secret(), token }) : null;
