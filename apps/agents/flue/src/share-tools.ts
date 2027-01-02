// A mate preparing a copy of itself for its owner to share, in its 1:1 only.
// The file waits in the Share dialog (apps/web/convex/mates/links.ts). Sharing
// it is only ever the owner's: there is no tool for it.

import { defineTool, type ToolDefinition } from "@flue/runtime";
import { anyApi } from "convex/server";
import * as v from "valibot";
import { answered, type BoardBinding } from "./board-tools";
import { CONVEX_TIMEOUT_MS } from "./mate-channel";

const FORMAT = `The top, between the two lines "---", has type: mate, name, and if you like description, face and voice: keep them as they are. The line picture: own sends your own picture along; take it out only if your owner wants that. Under it stands the job in plain words, addressed to the mate. Then these sections, each only if there is something in it:
## What it knows
- One fact on each line
## Routines
- Weekly plan: every Monday at 08:00
  What to do each time. Also: every day at 18:30, every weekday at 9:00, every 2 hours.
## Lessons
### The title of a lesson
> What one can do afterwards, in one line.

1. Its whole text, with the notes under each step, exactly as lesson_read gives it
## Apps
- [Its name](https://its-public-address)
The job with what it knows and the apps has room for 4,000 characters.`;

export function shareTools(b: BoardBinding): ToolDefinition[] {
  const who = () => ({ secret: b.secret(), mateId: b.mateId });
  return [
    defineTool({
      name: "share_copy_read",
      description: "The file your owner would share you with, as it is now: one Markdown text with your job, what you know, routines, lessons and apps, and how it is written. Read it before share_copy_write.",
      input: v.object({}),
      timeoutMs: CONVEX_TIMEOUT_MS,
      async run() {
        return await answered(async () => JSON.stringify({ ...((await b.convex().query(anyApi.mates.links.readCopy, who())) as object), format: FORMAT }));
      },
    }),
    defineTool({
      name: "share_copy_write",
      description: "Prepare the copy of you that your owner can share, when they ask for one: the whole file, which replaces what was prepared before. Put in what they name and leave out what they do not want others to have. Lessons come from lesson_read, an app with its public address from app_details. Nothing private belongs in it: no names of other people, addresses, numbers or passwords, unless your owner asks for it. It shares nothing: your owner reads it, may change it and presses Copy link.",
      input: v.object({ text: v.pipe(v.string(), v.minLength(1), v.description("The whole file, in Markdown, as share_copy_read shows it.")) }),
      durable: true,
      timeoutMs: CONVEX_TIMEOUT_MS,
      async run({ data, step }) {
        return await answered(async () => {
          const { cut } = (await step.do("write", () => b.convex().mutation(anyApi.mates.links.writeCopy, { ...who(), ...data }))) as { cut: boolean };
          return JSON.stringify({
            prepared: true,
            ...(cut ? { cut: "Something that looked private (an email address, a number, a key, or an app's address with one in it) was taken out." } : {}),
            where: "On a card under your reply in the app. It is not shared: your owner looks at it there, may change it, and presses Copy link.",
          });
        });
      },
    }),
  ];
}
