// The maker of avatars in the stand-in for the main process (dev-api.ts): our koala in other colours. The address picks the case:
//   ?avatar (June has one of her own)   ?makers=chatgpt|cloud|none   ?making=slow (never done) |state (the phone never comes) |badstate|failed|credits|limit
import type { AvatarMaker, AvatarMaking, AvatarsApi, MateAvatar, State } from "./types";

const q = new URLSearchParams(location.search), how = q.get("making"), COLOURS = ["sepia(.7) saturate(1.45) hue-rotate(-8deg) brightness(.93)", "hue-rotate(150deg) saturate(.8)", "sepia(.45) saturate(.9)", "hue-rotate(75deg) saturate(1.05)"];
const FILES = { standing: "koala.png", laptop: "koala-laptop.webp", phone: "koala-phone.webp" };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function picture(file: string, filter: string) {
  const img = new Image(); img.src = `./faces/${file}`; await img.decode();
  const c = Object.assign(document.createElement("canvas"), { width: 512, height: 512 }), g = c.getContext("2d")!;
  g.filter = filter; g.drawImage(img, 0, 0, 512, 512);
  return c.toDataURL("image/webp");
}

export function createAvatars(state: State, changed: (avatar: MateAvatar) => void) {
  const all = new Map<string, AvatarMaking & { pick: number }>(), listeners = new Set<(a: AvatarMaking) => void>(); let n = 0;
  const of = (id: string) => { const a = all.get(id); if (!a) throw new Error("There is no such avatar."); return a; };
  const now = (id: string): MateAvatar => { const { standing, laptop, phone } = of(id).states, s = standing.url!; return { id, standing: s, laptop: laptop.url ?? s, phone: phone.url ?? s }; };
  const say = (id: string) => { const a = all.get(id); if (!a) return; listeners.forEach((l) => l(structuredClone(a))); if (a.states.standing.url) changed(now(id)); };
  const blank = (): AvatarMaking["states"] => ({ standing: { status: "making" }, laptop: { status: "making" }, phone: { status: "making" } });
  async function draft(id: string) {
    Object.assign(of(id), { status: "drafting", error: undefined, drafts: [null, null, null, null], states: blank() }); say(id);
    for (const [i, colour] of COLOURS.entries()) {
      await wait(500); const a = all.get(id); if (!a) return;
      if (how === "slow" && i > 1) return;
      const error = how === "failed" ? "The pictures could not be made. Try other words." : how === "limit" ? "Your ChatGPT plan is at its limit until 6:00 PM." : null;
      if (error) { Object.assign(a, { status: "failed", error }); return say(id); }
      a.drafts[i] = await picture(FILES.standing, colour); say(id);
    }
    of(id).status = "drafted"; say(id);
  }
  async function make(id: string, at: keyof typeof FILES) {
    of(id).states[at] = { ...of(id).states[at], status: "making", error: undefined }; say(id); await wait(at === "phone" ? 1600 : 900);
    const a = all.get(id); if (!a || (at === "phone" && how === "state")) return;
    a.states[at] = at === "phone" && how === "badstate" ? { status: "failed", error: "On a call could not be made." } : { status: "ready", url: await picture(FILES[at], COLOURS[a.pick]) };
    if (Object.values(a.states).every((s) => s.status !== "making")) a.status = "ready"; say(id);
  }
  const api: AvatarsApi = {
    async makers() { const only = q.get("makers"); return (["chatgpt", "cloud"] as AvatarMaker[]).filter((m) => (!only || only === m) && (m === "cloud" ? !!state.cloud.account : !!state.agents?.codex.ok)); },
    async start() {
      await wait(200); if (how === "credits") throw new Error("Out of credits. Credits are managed under Settings > Billing.");
      const id = `v${++n}`; all.set(id, { avatarId: id, status: "drafting", drafts: [], states: blank(), pick: 0 }); void draft(id); return id;
    },
    async own(given) {
      const id = `v${++n}`, one = (bytes: Uint8Array) => ({ status: "ready" as const, url: URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: "image/png" })) });
      const first = one((given.standing ?? given.laptop ?? given.phone)!), { laptop, phone } = given;
      all.set(id, { avatarId: id, status: "ready", drafts: [], states: { standing: first, laptop: laptop ? one(laptop) : first, phone: phone ? one(phone) : first }, pick: 0 }); return now(id);
    },
    async redraft(id) { void draft(id); },
    async choose(id, pick) { await wait(200); const a = of(id); Object.assign(a, { pick, status: "making", states: { ...blank(), standing: { status: "ready", url: a.drafts[pick]! } } }); say(id); void make(id, "laptop"); void make(id, "phone"); },
    async again(id, at) { void make(id, at); },
    async drop(id) { all.delete(id); },
    on(cb) { listeners.add(cb); return () => { listeners.delete(cb); }; },
  };
  return {
    api, now,
    /** One that is there from the beginning. */
    async ready(): Promise<string> {
      const [standing, laptop, phone] = await Promise.all(Object.values(FILES).map(async (f) => ({ status: "ready" as const, url: await picture(f, COLOURS[0]) })));
      all.set("v0", { avatarId: "v0", status: "ready", drafts: [], states: { standing, laptop, phone }, pick: 0 }); return "v0";
    },
  };
}
