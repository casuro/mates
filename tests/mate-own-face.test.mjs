import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "../apps/web/node_modules/react";
import { renderToStaticMarkup } from "../apps/web/node_modules/react-dom/server";
import { avatarOf, avatarPicture, avatarState } from "../apps/web/src/lib/own-avatar.ts";
import { MateAvatar } from "../apps/web/src/components/mates/mate-avatar.tsx";

// A mate's own avatar on the web: which still is shown, and what stands in
// for one that is missing (src/lib/own-avatar, components/mates/own-face).

const own = { avatarId: "a1", standing: "https://f/standing", laptop: "https://f/laptop", phone: "https://f/phone" };

test("the state follows what the mate does, and an animal's extra poses take the nearest", () => {
  expect(avatarState({})).toBe("standing");
  expect(avatarState({ working: true })).toBe("laptop");
  expect(avatarState({ portrait: "phone", working: true })).toBe("phone");
  expect(avatarState({ portrait: "neutral" })).toBe("standing");
  expect(avatarState({ portrait: "thinking" })).toBe("standing");
  expect(avatarState({ portrait: "notes" })).toBe("laptop");
});

test("a picture that cannot load gives way to standing, then to the animal", () => {
  expect(avatarPicture(own, "laptop", [])).toBe(own.laptop);
  expect(avatarPicture(own, "laptop", [own.laptop])).toBe(own.standing);
  expect(avatarPicture(own, "laptop", [own.laptop, own.standing])).toBeNull();
  // Standing's address stands in for a state not made yet.
  expect(avatarPicture({ ...own, phone: own.standing }, "phone", [own.standing])).toBeNull();
});

test("a row's avatar is read as the same object, and anything incomplete is none", () => {
  expect(avatarOf({ avatar: own })).toBe(own);
  expect(avatarOf({ mateAvatar: own }, "mateAvatar")).toBe(own);
  for (const row of [undefined, null, {}, { avatar: null }, { avatar: { standing: "x" } }, { avatar: { ...own, standing: "" } }]) {
    expect(avatarOf(row)).toBeNull();
  }
});

test("a mate with its own avatar is drawn from it, and one without as its animal", () => {
  const draw = (props) => renderToStaticMarkup(createElement(MateAvatar, { name: "June", shape: "koala", ...props }));
  expect(draw({ avatar: own })).toContain(`src="${own.standing}"`);
  expect(draw({ avatar: own, working: true, frozen: false })).toContain(`src="${own.laptop}"`);
  expect(draw({ avatar: own, portrait: "phone" })).toContain(`src="${own.phone}"`);
  expect(draw({ avatar: own, frozen: false })).not.toContain("<canvas");
  expect(draw({ avatar: null })).toContain("/koala/portrait-neutral.png");
});

test("every screen that draws a mate from its shape hands over its avatar too", () => {
  const src = join(import.meta.dir, "../apps/web/src");
  const missing = readdirSync(src, { recursive: true })
    .filter((file) => file.endsWith(".tsx"))
    .flatMap((file) =>
      [...readFileSync(join(src, file), "utf8").matchAll(/<(?:MateAvatar|MateWorking|ClipMateStatus)\b[\s\S]*?\/?>\n?/g)]
        .map(([tag]) => tag)
        .filter((tag) => tag.includes("shape={") && !tag.includes("APP_BUILDER_CHARACTER") && !tag.includes("avatar="))
        .map((tag) => `${file}: ${tag}`),
    );
  expect(missing).toEqual([]);
});
