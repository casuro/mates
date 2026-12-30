import { expect, test } from "bun:test";
import { VerificationKeypad } from "../apps/agents/phone/src/verification-keypad.ts";

test("six keypad digits produce one verification code without exposing partial input", () => {
  const keypad = new VerificationKeypad();
  for (const digit of "12345") expect(keypad.add(digit)).toBeNull();
  expect(keypad.add("6")).toBe("123456");
  expect(keypad.add("#")).toBeNull();
});

test("star clears a mistyped code before another attempt", () => {
  const keypad = new VerificationKeypad();
  for (const digit of "123") keypad.add(digit);
  expect(keypad.add("*")).toBeNull();
  for (const digit of "65432") expect(keypad.add(digit)).toBeNull();
  expect(keypad.add("1")).toBe("654321");
});
