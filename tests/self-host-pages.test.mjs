import { afterEach, expect, test } from "bun:test";
import { storedPictures } from "../apps/web/src/lib/picture-hosts.ts";
import { isArrivingPicture, isStoredPicture } from "../apps/web/src/lib/stored-picture.ts";

// What the pages do differently by where a copy runs and what is switched
// on for it.

const saved = process.env.NEXT_PUBLIC_CONVEX_URL;
afterEach(() => {
  if (saved === undefined) delete process.env.NEXT_PUBLIC_CONVEX_URL;
  else process.env.NEXT_PUBLIC_CONVEX_URL = saved;
});
const PICTURE = "/api/storage/9f1c0c7e-0000-4000-8000-000000000000";

test("a picture on plain http shows only where the Convex address is http", () => {
  process.env.NEXT_PUBLIC_CONVEX_URL = "http://convex.localhost:3210";
  expect(isStoredPicture(`http://convex.localhost:3210${PICTURE}`)).toBe(true);
  expect(isStoredPicture(`http://convex.localhost:3211${PICTURE}`)).toBe(false);
  expect(isStoredPicture(`https://convex.localhost:3210${PICTURE}`)).toBe(false);
  expect(isArrivingPicture("http://convex.localhost:3210/api/sto")).toBe(true);
  process.env.NEXT_PUBLIC_CONVEX_URL = "https://convex.example.com";
  expect(isStoredPicture(`https://convex.example.com${PICTURE}`)).toBe(true);
  expect(isStoredPicture(`http://convex.example.com${PICTURE}`)).toBe(false);
});

test("next/image may fetch from this copy's own Convex, and from a private address only on http", () => {
  const cloud = { protocol: "https", hostname: "**.convex.cloud", pathname: "/api/storage/**" };
  for (const url of [undefined, "not an address", "https://happy-otter-123.convex.cloud"]) {
    expect(storedPictures(url)).toEqual({ remotePatterns: [cloud] });
  }
  expect(storedPictures("https://convex.example.com")).toEqual({
    remotePatterns: [cloud, { protocol: "https", hostname: "convex.example.com", port: "", pathname: "/api/storage/**" }],
  });
  expect(storedPictures("http://convex.localhost:3210")).toEqual({
    remotePatterns: [cloud, { protocol: "http", hostname: "convex.localhost", port: "3210", pathname: "/api/storage/**" }],
    dangerouslyAllowLocalIP: true,
  });
});
