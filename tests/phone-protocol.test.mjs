import { test, expect } from "bun:test";
import { readFileSync } from "node:fs";

// The phone agent (apps/agents/phone) and Flue deploy apart and cannot import
// each other, so what they agree on (the agent's name, the room prefix, the
// phone.call signal, the [Phone] marker, the job and report shapes) is kept
// in two copies. They must stay the same file.
test("the phone agent and Flue share one protocol, byte for byte", () => {
  const phone = readFileSync(new URL("../apps/agents/phone/src/protocol.ts", import.meta.url), "utf8");
  const flue = readFileSync(new URL("../apps/agents/flue/src/phone-protocol.ts", import.meta.url), "utf8");
  expect(flue).toBe(phone);
  // Free of imports, so either package can hold it.
  expect(phone).not.toMatch(/^import /m);
});
