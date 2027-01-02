import { api } from "../../convex/_generated/api";
import { convex, secret } from "@/lib/mcp/tasks";
import { readMateFile, type MateFile } from "@/lib/mate-file";

/** A token as Convex makes it (convex/mates/links.ts): 32 bytes in base64url. */
const TOKEN = /^[\w-]{43}$/;

/** What the file behind a link says, with the address of the mate's own picture, if it goes along, and the mark of both, or null: made up, or no longer shared. */
export async function sharedMate(token: string): Promise<{ mate: MateFile; seen: string; picture: string | null } | null> {
  const link = TOKEN.test(token) ? await convex().query(api.mates.links.read, { secret: secret(), token }) : null;
  return link && { mate: readMateFile(link.text), seen: link.seen, picture: link.picture };
}
