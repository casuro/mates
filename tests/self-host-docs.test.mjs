import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

// What broke when SELF_HOSTING.md was followed word for word.

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const commands = [...read("SELF_HOSTING.md").matchAll(/```bash\n([\s\S]*?)```/g)].map(([, block]) => block.trim());

test("a backup leaves the typed passphrase to openssl", () => {
  // docker compose exec reads the terminal, with -T too, unless it is given something else to read.
  const backups = commands.filter((line) => /openssl enc -aes/.test(line) && line.includes("docker compose exec"));
  expect(backups).toHaveLength(1);
  for (const line of backups) expect(line.split("|")[0]).toContain("< /dev/null");
});

test("a restore waits for Postgres before it is spoken to", () => {
  const start = commands.findIndex((line) => line.startsWith("docker compose up -d --wait postgres"));
  expect(start).toBeGreaterThan(-1);
  expect(commands[start + 1]).toContain("DROP DATABASE");
});

test("a setting for the functions gets from .env to them", () => {
  // Named in .env.example, handed to the setup step, and copied by it to the backend.
  const name = "PRIVATE_NOTIFICATIONS";
  expect(read(".env.example")).toContain(`# ${name}=true`);
  expect(read("docker-compose.yml")).toContain(`${name}: \${${name}:-}`);
  expect(read("apps/web/scripts/self-host-setup.mjs")).toContain(`"${name}"`);
  expect(read("SELF_HOSTING.md")).toContain(`${name}=true`);
});

test("the images build on a Docker without BuildKit", () => {
  for (const path of ["apps/web/Dockerfile", "apps/agents/flue/Dockerfile", "apps/agents/phone/Dockerfile.openai-sip"]) {
    expect(read(path)).not.toMatch(/^(COPY|ADD|RUN)\b.* --(chmod|link|mount)\b/m);
  }
});
