import { v, type Infer } from "convex/values";

// When a routine runs (schema: mateRoutines; the arithmetic is in routines.ts).

/** As Date counts them, from Sunday. */
export const WEEK = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"] as const;

const daysOn = v.union(
  v.literal("weekday"),
  v.literal("monday"),
  v.literal("tuesday"),
  v.literal("wednesday"),
  v.literal("thursday"),
  v.literal("friday"),
  v.literal("saturday"),
  v.literal("sunday"),
);
export type DaysOn = Infer<typeof daysOn>;

export const mateSchedule = v.union(
  v.object({ kind: v.literal("interval"), minutes: v.number() }),
  v.object({
    kind: v.literal("daily"),
    hour: v.number(),
    minute: v.number(),
    timezone: v.string(),
    /** Only on these days; absent is every day. */
    on: v.optional(daysOn),
  }),
);
