import { Template, defaultBuildLogger } from "e2b";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { MachineKind, MakeImage } from "./types";

// An image on E2B is a template. New machines are made from the one that
// E2B_DESKTOP_TEMPLATE and E2B_APP_TEMPLATE name (e2b.ts), so a build is
// named after them; a build under the same name reaches every new machine
// at once. To try one without that, give it a name of its own in the first
// variable here, and point one server's E2B_..._TEMPLATE at it.
const NAMES: Record<MachineKind, string[]> = {
  desktop: ["E2B_DESKTOP_TEMPLATE_NAME", "E2B_DESKTOP_TEMPLATE"],
  app: ["APP_TEMPLATE_NAME", "E2B_APP_TEMPLATE"],
};

// E2B's own desktop (Ubuntu with XFCE, Chrome and noVNC) has most of the
// desktop recipe on it already, which makes for a quick build.
const base = (kind: MachineKind, files: string) => {
  const template = Template({ fileContextPath: files });
  if (kind === "desktop") return template.fromTemplate("desktop");
  return template
    .fromImage("node:26-bookworm")
    .runCmd("id -u user >/dev/null 2>&1 || useradd -m -u 1000 -s /bin/bash user", { user: "root" });
};

export const makeImage: MakeImage = async (recipe) => {
  const name = NAMES[recipe.kind].map((variable) => process.env[variable]?.trim()).find(Boolean) ?? recipe.name;
  const files = mkdtempSync(join(tmpdir(), "mates-image-"));
  try {
    let template = base(recipe.kind, files);
    for (const step of recipe.steps) {
      if (step.fresh) template = template.skipCache();
      for (const file of step.files ?? []) {
        mkdirSync(join(files, dirname(file.path)), { recursive: true });
        writeFileSync(join(files, file.path), file.content);
        template = template.copy(file.path.slice(1), file.path, { mode: 0o644 });
      }
      template = template.runCmd(step.run, { user: step.user });
    }
    const info = await Template.build(template.runCmd(recipe.check, { user: "user" }), name, {
      cpuCount: recipe.cpus,
      memoryMB: recipe.memoryMb,
      onBuildLogs: defaultBuildLogger(),
    });
    return { image: name, build: info.buildId };
  } finally {
    rmSync(files, { recursive: true, force: true });
  }
};
