import { expect, test } from "bun:test";
import { parseVerdict, readsFile, sourceText } from "../apps/agents/flue/src/sandboxes/app-launch-check.ts";

// The check an app passes before it opens to anyone
// (apps/agents/flue/src/sandboxes/app-launch-check.ts): what it reads of the
// code, and how it reads the model's answer.

test("the check reads the app's own code, not stock components, lockfiles or pictures", () => {
  for (const path of ["src/app/page.tsx", "src/app/actions.ts", "src/db/schema.ts", "casuro.json", "drizzle/0001_signups.sql", "next.config.ts"]) {
    expect(readsFile(path)).toBe(true);
  }
  for (const path of ["src/components/ui/button.tsx", "package-lock.json", "bun.lock", "public/generated/hero.png", "drizzle/meta/_journal.json", "favicon.ico"]) {
    expect(readsFile(path)).toBe(false);
  }
});

test("the code is one text, file by file, cut to what the check reads", () => {
  const text = sourceText([
    { path: "src/app/page.tsx", text: "export default function Page() {}" },
    { path: "src/components/ui/button.tsx", text: "stock" },
    { path: "src/app/big.tsx", text: "x".repeat(30_000) },
  ]);
  expect(text).toContain("===== src/app/page.tsx =====");
  expect(text).not.toContain("stock");
  expect(text).toContain("… (cut)");
  // A very long app is cut too, and says so.
  const many = sourceText(Array.from({ length: 20 }, (_, i) => ({ path: `src/app/p${i}.tsx`, text: "y".repeat(20_000) })));
  expect(many.length).toBeLessThan(170_000);
  expect(many).toContain("more files left out");
});

test("only a clear pass is a pass: anything else is a doubt, with a reason", () => {
  expect(parseVerdict('{"verdict":"pass","reasons":[]}')).toEqual({ verdict: "pass", reasons: [] });
  expect(parseVerdict({ verdict: "doubt", reasons: ["src/app/login/page.tsx imitates a bank's sign-in"] })).toEqual({
    verdict: "doubt",
    reasons: ["src/app/login/page.tsx imitates a bank's sign-in"],
  });
  expect(parseVerdict('{"verdict":"doubt","reasons":[]}').reasons).toHaveLength(1);
  for (const answer of ["", "not json", '{"verdict":"maybe"}', null, '{"reasons":["x"]}']) {
    expect(parseVerdict(answer).verdict).toBe("doubt");
  }
});
