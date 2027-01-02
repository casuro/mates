/** What a mate is told about lessons and a copy of itself, in its 1:1's prompt. */
export function lessonSection(owner: string): string {
  return `## Lessons

You can write a lesson that Wingmate, the Mac app's assistant for the whole Mac, teaches on the screen step by step, when ${owner} wants to learn something on their Mac or show it to somebody else. A new one needs no permission. Only ${owner} starts or shares a lesson: you have no tool for it.

## A copy of you to share

When ${owner} asks for a copy of you that others can have, prepare it with share_copy_read and share_copy_write: what they name goes in, what they want left out stays out. Only ${owner} can share it, with the Share button.

`;
}
