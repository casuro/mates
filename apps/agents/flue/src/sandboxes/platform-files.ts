import { PRODUCT_NAME } from "../instance";

// The starter's files that make an app safe to put on the internet, and
// every version of them Casuro has shipped since the security review.
// The release job refuses an app whose copies are not one of these, before anything is built or migrated.
//
// Why: an app's machine answers its own address on the public internet
// (<app>.fly.dev), not only through the gateway. What keeps a stranger out
// is src/proxy.ts refusing any request the gateway did not sign; the others
// are what it relies on to verify the signature and to name the visitor. An
// app that changed them, by accident or by a request to its builder, would
// be open to anyone who found that address.
//
// Changing one of these files in the starter means adding its new hash
// here (sha256 of the file's bytes; `shasum -a 256 <file>`). Never remove
// one an app may still carry: apps keep the version they were made with.
// tests/micro-apps-builder.test.mjs fails while the starter's own copy is
// missing from this list.

export const PLATFORM_FILE_VERSIONS: Record<string, readonly string[]> = {
  "src/proxy.ts": [
    // The security review.
    "475513306a9e02a0170158767502baf90333ad82bfb45a0173df8048753f50f1",
    // The space's own address for Server Actions (CASURO_APP_ORIGIN).
    "04fd3be1d03c9d5001841f447d5c0bc5abd721db100466ec53691cab461539b9",
    // A comment names the gateway's new folder.
    "64f1d573ffcd2a691cbeb94022f771113076d74dce168373cc1ccd379990f398",
    // Waits for the clock of a machine that just woke from a suspend.
    "dba24f9d258c168fbb5c6a4c799194d1e5d1dfeb9f8171793ce3263b67659ffb",
  ],
  "src/casuro/signature.ts": [
    "ce612f80e29602e32cd4b47f50f582ccb91b74c967ebb4bb7d6f60e868bfce48",
    // A comment names the gateway's new folder.
    "22773ab6d4ec2e176e28e8326a3ceb5f6204ee8b2009ff42215684147d05c4ad",
    // clockIsBehind().
    "e51676330a9047f27fd764c212380145dedcfb100733f896adf123e4fbdfdcbe",
  ],
  "src/casuro/env.ts": [
    // Bucket keys per space.
    "26f00ca45e84a63874642d89cb6897cd8420b6874b4252c32f00ab048b8a4e5d",
    // appOrigin().
    "4b6b55c32d2d55df2faaba30dccb813fe6f0fe4fdeef14a84119cbbe69219b67",
  ],
  "src/casuro/visitor.ts": [
    "6b1464e4bcd36a8538a246888d0e022e57de68d87c024aef3ec2639c3a8dd7d5",
  ],
  // Jobs: isJob() is what keeps a stranger from running an app's jobs.
  "src/casuro/jobs.ts": [
    "44276575dfd09eb98c9409d17718e5559f9399a717bfdda97177f533297dd9ce",
  ],
  "src/casuro/job-header.ts": [
    "9a6272870f08ef86cf77e8ae13032aebd63ccb3c4e37cfd225dacdd7e32e73fc",
    // A comment only.
    "748d9914f77ca246547f6e63a7755cf0e12d4d65132127757a52009457ffd929",
  ],
};

// Platform files an app made before they were in the starter does not
// have: missing is allowed, changed is not.
export const OPTIONAL_PLATFORM_FILES = new Set(["src/casuro/jobs.ts", "src/casuro/job-header.ts"]);

// Next.js runs one proxy (it was called middleware before 16). Any of these
// would replace or sit beside the starter's, so none may exist.
export const FORBIDDEN_FILES = ["middleware.ts", "middleware.js", "src/middleware.ts", "src/middleware.js", "proxy.ts", "proxy.js", "src/proxy.js"];

/**
 * The command the release job runs in the app's checkout: each platform
 * file's sha256 (or MISSING), then each forbidden file that exists.
 */
export function platformFilesCommand(): string {
  const sums = Object.keys(PLATFORM_FILE_VERSIONS)
    .map((f) => `if [ -f '${f}' ]; then sha256sum '${f}'; else echo 'MISSING  ${f}'; fi`)
    .join("; ");
  const extra = FORBIDDEN_FILES.map((f) => `if [ -e '${f}' ]; then echo 'EXTRA  ${f}'; fi`).join("; ");
  return `${sums}; ${extra}`;
}

/** What is wrong with the app's platform files, from that command's output, or null when nothing is. `then`: what is to be done again once they are right. */
export function platformFilesProblem(output: string, then: "publish" | "save" = "publish"): string | null {
  const seen = new Map<string, string>();
  const extra: string[] = [];
  for (const line of output.split("\n")) {
    const match = /^(\S+)\s+\*?(\S+)$/.exec(line.trim());
    if (!match) continue;
    if (match[1] === "EXTRA") extra.push(match[2]);
    else seen.set(match[2], match[1]);
  }
  const problems: string[] = [];
  for (const [file, allowed] of Object.entries(PLATFORM_FILE_VERSIONS)) {
    const hash = seen.get(file);
    if (!hash || hash === "MISSING") {
      if (!OPTIONAL_PLATFORM_FILES.has(file)) problems.push(`${file} is missing`);
    }
    else if (!allowed.includes(hash)) problems.push(`${file} was changed`);
  }
  for (const file of extra) problems.push(`${file} must not exist`);
  if (problems.length === 0) return null;
  return `${problems.join("; ")}. These files check that every visitor came through ${PRODUCT_NAME}, and an app may not change them. Ask the builder to restore the starter's copies, then ${then} again.`;
}
