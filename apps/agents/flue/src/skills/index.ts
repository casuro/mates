import ashby from "./ashby/SKILL.md";
import github from "./github/SKILL.md";
import gmail from "./gmail/SKILL.md";
import googleCalendar from "./google-calendar/SKILL.md";
import googleDrive from "./google-drive/SKILL.md";
import greenhouse from "./greenhouse/SKILL.md";
import linear from "./linear/SKILL.md";
import linkedin from "./linkedin/SKILL.md";
import notion from "./notion/SKILL.md";
import slack from "./slack/SKILL.md";
import stripe from "./stripe/SKILL.md";

// The plugin skills: what a mate knows about a product once its owner has
// added the plugin (convex/lib/matePlugins.ts, `skill: true`). Each is a
// SKILL.md in the Agent Skills format, imported statically so the build
// packages and validates it. Keyed by plugin id, so the mate mounts the
// ones in its seed and nothing else: one catalog line each in the prompt,
// the instructions only when the model activates the skill.
export const PLUGIN_SKILLS = {
  ashby,
  github,
  gmail,
  "google-calendar": googleCalendar,
  "google-drive": googleDrive,
  greenhouse,
  linear,
  linkedin,
  notion,
  slack,
  stripe,
} as const;

export type PluginSkillId = keyof typeof PLUGIN_SKILLS;
