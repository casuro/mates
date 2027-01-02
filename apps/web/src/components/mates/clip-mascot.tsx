"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useReducedMotion } from "motion/react";
import { useTheme } from "next-themes";
import { cn } from "@/lib/utils";
import { cutWhite } from "@/lib/white-cut";
import { mascotCharacter, type MascotCharacterId } from "../../../convex/lib/agentLooks";
import { PENGUIN_MOVES } from "./edition-clips";

// A mate's or an agent's face as a character: portraits, and for the characters that have
// them, short video clips. Two states, idle and working. A clip starts in
// one pose and ends in one (standing, or at the laptop), and may follow any
// clip that ends where it starts; the player joins two clips with a short
// crossfade over the few frames where the poses differ.
//
// There is one set of clips per animated character, and each has the same
// clips; a character without clips is its portraits wherever the others
// move. MateMascot and MateAvatar draw it for whoever's look
// names one (convex/lib/agentLooks MASCOT_CHARACTERS).

export type CharacterId = MascotCharacterId;

/** The character a look's shape names, if it names one. */
export const characterOf = mascotCharacter;

type Pose = "stand" | "laptop";
// `aside` is whatever the character does between stretches of typing.
export type ClipId = "breathing" | "thinking" | "lean" | "yoga" | "intro" | "typing" | "aside" | "outro";
type ClipDef = {
  src: string;
  label: string;
  from: Pose;
  to: Pose;
  /**
   * A steady motion: it may be left at any frame, so a change of state does
   * not wait for it, and it may follow itself.
   */
  steady?: boolean;
};

/**
 * The square of the frame a small mascot shows, as fractions of its width:
 * the clips leave wide margins around the character, and the whole frame at
 * 20px is ten pixels of it. Standing, that is the head and chest; at the
 * laptop it widens to take the screen in.
 */
type Crop = { x: number; y: number; size: number };
type Motion = { clips: Record<ClipId, ClipDef>; closeUp: Record<Pose, Crop> };
/** `motion` is absent for a character that has only its portraits. */
type Character = { label: string; folder: string; motion?: Motion };

// A character's files (public/images/mascot-clips/<folder>): the clips, all
// square, and its portraits (portrait-<name>.png, see Portrait), which are
// what it is wherever it does not move. `idle` is made from the generated breathing clip, which
// closes its eyes several times in five seconds and does not end where it
// starts: one stretch of it, eyes open, played out and back, then played on
// into one blink and back out of it. So it breathes, blinks once, and ends
// on the frame it starts on, with no cut inside it.
function clipsIn(folder: string, aside: { file: string; label: string }): Record<ClipId, ClipDef> {
  const at = (file: string) => `/images/mascot-clips/${folder}/${file}.mp4`;
  return {
    breathing: { src: at("idle"), label: "Breathing", from: "stand", to: "stand", steady: true },
    thinking: { src: at("thinking"), label: "Thinking", from: "stand", to: "stand" },
    lean: { src: at("lean"), label: "Lean down", from: "stand", to: "stand" },
    yoga: { src: at("yoga"), label: "Yoga stretch", from: "stand", to: "stand" },
    intro: { src: at("laptop-intro"), label: "Open laptop", from: "stand", to: "laptop" },
    typing: { src: at("laptop-typing"), label: "Typing", from: "laptop", to: "laptop", steady: true },
    aside: { src: at(aside.file), label: aside.label, from: "laptop", to: "laptop" },
    outro: { src: at("laptop-outro"), label: "Close laptop", from: "laptop", to: "stand" },
  };
}

export const CHARACTERS: Record<CharacterId, Character> = {
  penguin: {
    label: "Penguin",
    folder: "penguin",
    ...(PENGUIN_MOVES && {
      motion: {
        clips: clipsIn("penguin", { file: "laptop-glasses", label: "Glasses on" }),
        closeUp: { stand: { x: 0.19, y: 0, size: 0.62 }, laptop: { x: 0.175, y: 0.07, size: 0.78 } },
      },
    }),
  },
  koala: {
    label: "Koala",
    folder: "koala",
    motion: {
      clips: clipsIn("koala", { file: "laptop-points", label: "Points at the screen" }),
      // Wide ears, and a laptop that reaches the right edge of the frame.
      closeUp: { stand: { x: 0.1, y: 0, size: 0.7 }, laptop: { x: 0.06, y: 0.06, size: 0.94 } },
    },
  },
  // Portraits only, until their clips are made.
  elephant: { label: "Elephant", folder: "elephant" },
  "red-panda": { label: "Red panda", folder: "red-panda" },
};
export const CHARACTER_IDS = Object.keys(CHARACTERS) as CharacterId[];
/** The characters that move. */
export const ANIMATED_CHARACTER_IDS = CHARACTER_IDS.filter((id) => CHARACTERS[id].motion);
export const CLIP_IDS = Object.keys(CHARACTERS.koala.motion!.clips) as ClipId[];

/** A character has clips: live, it moves, and it opens a laptop to work. */
export function isAnimated(character: CharacterId): boolean {
  return CHARACTERS[character].motion !== undefined;
}

/** A character's still pictures: head and shoulders, on white. Every character has these. */
export type Portrait = "neutral" | "laptop" | "phone" | "thinking" | "notes";

export type ClipMode = "idle" | "working";
export type ClipSnapshot = { cur: ClipId; next: ClipId | null; trail: ClipId[]; queue: ClipId[] };
export const FIRST_SNAPSHOT: ClipSnapshot = { cur: "breathing", next: null, trail: [], queue: [] };

/** What an idle mascot does between breaths. */
const EXTRAS: ClipId[] = ["lean", "yoga", "thinking"];
// After each round of breathing (five to seven seconds, one blink in it) an
// idle mascot does one of the extras or breathes again: an extra about
// every fifteen seconds.
const EXTRA_CHANCE = 0.4;
/** How often a typing mascot stops for its aside. */
const ASIDE_CHANCE = 0.3;

/** At and below this size the mascot is a close-up. */
const CLOSE_UP_BELOW = 40;

/** The close-up for a clip at a moment of it: a clip that changes pose moves the frame through its middle half. */
function closeUpAt(character: Motion, id: ClipId, progress: number): Crop {
  const a = character.closeUp[character.clips[id].from];
  const b = character.closeUp[character.clips[id].to];
  if (a === b) return a;
  const t = Math.min(1, Math.max(0, (progress - 0.25) / 0.5));
  const k = t * t * (3 - 2 * t);
  return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, size: a.size + (b.size - a.size) * k };
}

// The clips sit on pure white (255) and have no transparency. A canvas that
// asks to be cut out has that white removed after each frame is drawn
// (lib/white-cut).
function cutOut(ctx: CanvasRenderingContext2D, w: number, h: number) {
  const image = ctx.getImageData(0, 0, w, h);
  cutWhite(image.data, w, h);
  ctx.putImageData(image, 0, 0);
}

/**
 * Plays one character's clips into every registered canvas: one decoder per clip (two
 * for a steady one, which crosses into itself), however many mascots are on
 * the page.
 */
export class ClipPlayer {
  fade = 0.3;
  rate = 1;
  private mode: ClipMode = "idle";
  private pool = new Map<ClipId, HTMLVideoElement[]>();
  private cur: ClipId = "breathing";
  private curVideo: HTMLVideoElement;
  private next: ClipId | null = null;
  private nextVideo: HTMLVideoElement | null = null;
  private fadeFrom = 0;
  private cutNow = false;
  private lastExtra: ClipId | null = null;
  private trail: ClipId[] = [];
  private queue: ClipId[] = [];
  private raf = 0;
  private character: Motion;
  private clips: Record<ClipId, ClipDef>;

  constructor(
    character: CharacterId,
    private targets: Set<HTMLCanvasElement>,
    private onChange: (s: ClipSnapshot) => void = () => undefined,
  ) {
    const motion = CHARACTERS[character].motion;
    if (!motion) throw new Error(`${character} has no clips to play`);
    this.character = motion;
    this.clips = motion.clips;
    for (const id of CLIP_IDS) {
      this.pool.set(
        id,
        (this.clips[id].steady ? [0, 1] : [0]).map(() => {
          const v = document.createElement("video");
          v.src = this.clips[id].src;
          v.muted = true;
          v.playsInline = true;
          v.preload = "auto";
          return v;
        }),
      );
    }
    this.curVideo = this.pool.get("breathing")![0];
    this.play(this.curVideo);
    this.raf = requestAnimationFrame(this.frame);
  }

  stop() {
    cancelAnimationFrame(this.raf);
    for (const pair of this.pool.values()) {
      for (const v of pair) {
        v.pause();
        v.removeAttribute("src");
        v.load();
      }
    }
  }

  setMode(mode: ClipMode) {
    if (mode === this.mode) return;
    this.mode = mode;
    this.cut();
  }

  enqueue(id: ClipId) {
    this.queue.push(id);
    this.cut();
    this.emit();
  }

  setRate(rate: number) {
    this.rate = rate;
    this.curVideo.playbackRate = rate;
    if (this.nextVideo) this.nextVideo.playbackRate = rate;
  }

  /** Leave a steady clip now rather than at its end. */
  private cut() {
    if (!this.next && this.clips[this.cur].steady) this.cutNow = true;
  }

  /** A decoder for the clip other than the one on screen; null when its only one is. */
  private take(id: ClipId): HTMLVideoElement | null {
    return this.pool.get(id)!.find((v) => v !== this.curVideo) ?? null;
  }

  private play(v: HTMLVideoElement) {
    v.currentTime = 0;
    v.playbackRate = this.rate;
    void v.play().catch(() => undefined);
  }

  private pick(): ClipId {
    const pose = this.clips[this.cur].to;
    const queued = this.queue[0];
    if (queued) {
      // A queued clip that starts in the other pose is reached through the laptop opening or closing.
      if (this.clips[queued].from !== pose) return pose === "stand" ? "intro" : "outro";
      this.queue.shift();
      return queued;
    }
    if (pose === "laptop") {
      if (this.mode !== "working") return "outro";
      return this.cur === "typing" && Math.random() < ASIDE_CHANCE ? "aside" : "typing";
    }
    if (this.mode === "working") return "intro";
    // Idle: breathe, and now and then do something else, never the same thing twice running.
    if (this.cur !== "breathing") return "breathing";
    if (Math.random() < EXTRA_CHANCE) {
      const options = EXTRAS.filter((e) => e !== this.lastExtra);
      this.lastExtra = options[Math.floor(Math.random() * options.length)];
      return this.lastExtra;
    }
    return "breathing";
  }

  private emit() {
    this.onChange({ cur: this.cur, next: this.next, trail: this.trail.slice(-8), queue: [...this.queue] });
  }

  private frame = (now: number) => {
    const cv = this.curVideo;
    const duration = cv.duration || 5;
    const lead = Math.max(this.fade, 0.04) * this.rate;
    if (!this.next && (this.cutNow || cv.currentTime >= duration - lead)) {
      this.cutNow = false;
      const id = this.pick();
      const video = this.take(id);
      if (video) {
        this.next = id;
        this.nextVideo = video;
        this.play(video);
        this.fadeFrom = now;
      } else {
        // The same one-decoder clip again (only a queue asks for that): from the top, no crossfade.
        this.trail.push(this.cur);
        this.play(cv);
      }
      this.emit();
    }
    const nv = this.nextVideo;
    const mix = !this.next ? 0 : this.fade === 0 ? 1 : Math.min(1, (now - this.fadeFrom) / (this.fade * 1000));
    const curCrop = closeUpAt(this.character, this.cur, cv.currentTime / duration);
    const nextCrop = this.next && nv ? closeUpAt(this.character, this.next, nv.currentTime / (nv.duration || 5)) : null;
    for (const canvas of this.targets) {
      const ctx = canvas.getContext("2d");
      if (!ctx) continue;
      ctx.imageSmoothingQuality = "high";
      ctx.globalAlpha = 1;
      const closeUp = canvas.dataset.crop === "close";
      const draw = (v: HTMLVideoElement, crop: Crop) => {
        const w = v.videoWidth;
        if (closeUp) {
          ctx.drawImage(v, w * crop.x, w * crop.y, w * crop.size, w * crop.size, 0, 0, canvas.width, canvas.height);
        } else ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
      };
      if (cv.readyState >= 2) draw(cv, curCrop);
      if (nv && nextCrop && nv.readyState >= 2 && mix > 0) {
        ctx.globalAlpha = mix;
        draw(nv, nextCrop);
      }
      if (canvas.dataset.cut === "out" && cv.readyState >= 2) cutOut(ctx, canvas.width, canvas.height);
    }
    if (this.next && nv && mix >= 1) {
      cv.pause();
      this.trail.push(this.cur);
      this.cur = this.next;
      this.curVideo = nv;
      this.next = null;
      this.nextVideo = null;
      this.emit();
    }
    this.raf = requestAnimationFrame(this.frame);
  };
}

/** A canvas a player paints into, sized for the screen's pixel density. */
export function ClipCanvas({
  targets,
  size,
  cutOut = false,
  label,
  className,
}: {
  targets: Set<HTMLCanvasElement>;
  size: number;
  /** Remove the clips' white, so the mascot may stand over anything. Costs a read of the canvas each frame. */
  cutOut?: boolean;
  label?: string;
  className?: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const px = Math.round(size * Math.min(window.devicePixelRatio || 1, 3));
    canvas.width = px;
    canvas.height = px;
    // The first getContext fixes the context's options: a cut-out is read back every frame.
    canvas.getContext("2d", { willReadFrequently: cutOut });
    targets.add(canvas);
    return () => {
      targets.delete(canvas);
    };
  }, [targets, size, cutOut]);
  return (
    <canvas
      ref={ref}
      role={label ? "img" : undefined}
      aria-label={label}
      data-crop={size <= CLOSE_UP_BELOW ? "close" : "full"}
      data-cut={cutOut ? "out" : undefined}
      style={{ width: size, height: size }}
      className={className}
    />
  );
}

// Every mascot of one wearer on a page is the one mate or agent, so they
// share a player: it runs while any of them is on screen, and it is working
// while any of them says so. Two wearers of the same character do not share
// one (one may be at work while the other rests), and a character nobody is
// showing has none, so its clips are not fetched.
type Shared = {
  targets: Set<HTMLCanvasElement>;
  player: ClipPlayer | null;
  users: number;
  workers: number;
  laptopOut: boolean;
  listeners: Set<() => void>;
};
const sharedBy = new Map<string, Shared>();

function sharedFor(character: CharacterId, wearer: string): Shared {
  const key = `${character}:${wearer}`;
  let shared = sharedBy.get(key);
  if (!shared) {
    shared = { targets: new Set(), player: null, users: 0, workers: 0, laptopOut: false, listeners: new Set() };
    sharedBy.set(key, shared);
  }
  return shared;
}

/** Keep `laptopOut` to what a wearer's shared player shows; null when it has stopped. */
function publish(character: CharacterId, wearer: string, s: ClipSnapshot | null) {
  const shared = sharedFor(character, wearer);
  const clips = CHARACTERS[character].motion?.clips;
  const out =
    s !== null && !!clips && (clips[s.cur].from === "laptop" || clips[s.cur].to === "laptop" || s.next === "intro");
  if (out === shared.laptopOut) return;
  shared.laptopOut = out;
  for (const listener of shared.listeners) listener();
}

/**
 * A wearer's shared mascot has its laptop out: from the moment it reaches
 * for it until it has put it away, which is a few seconds after the work
 * ends. A mascot shown only while a mate works stays until this is false, so
 * it is not removed mid-gesture. Never true for a character without clips,
 * or for no character.
 */
export function useClipLaptopOut(character: CharacterId | null, wearer: string): boolean {
  return useSyncExternalStore(
    (listener) => {
      if (!character) return () => undefined;
      const { listeners } = sharedFor(character, wearer);
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => character !== null && sharedFor(character, wearer).laptopOut,
    () => false,
  );
}

const noChange = () => () => {};

/**
 * A character as a mate's or an agent's face. Live, it breathes and
 * fidgets, and opens its laptop while `working`; not live (lists, the
 * header, the phone), with motion reduced, or when the character has no
 * clips, it is a portrait: the one asked for, or the one at the laptop
 * while `working`, or the plain one. The clips and portraits sit on white,
 * which is blended away on a light page; on a dark one, or with `cutOut`,
 * the white is cut out instead.
 */
export function ClipMascot({
  character,
  wearer = "",
  size,
  working = false,
  live = true,
  cutOut = false,
  portrait,
  label,
  className,
}: {
  character: CharacterId;
  /** Whose face this is (a name): its mascots on a page move as one, apart from anyone else's. */
  wearer?: string;
  size: number;
  working?: boolean;
  live?: boolean;
  /** Which picture to be when not live. */
  portrait?: Portrait;
  /** Cut the white out rather than blend it away, to stand over text or colour (see ClipCanvas). Live only. */
  cutOut?: boolean;
  label?: string;
  className?: string;
}) {
  const still = useReducedMotion();
  const moving = live && !still && isAnimated(character);
  // Multiplying the white away turns the mascot black on a dark page.
  // Not before the page is hydrated: the server cannot know the theme, and
  // what it drew would keep its blend.
  const hydrated = useSyncExternalStore(noChange, () => true, () => false);
  const dark = useTheme().resolvedTheme === "dark" && hydrated;

  useEffect(() => {
    if (!moving) return;
    const shared = sharedFor(character, wearer);
    shared.users += 1;
    shared.player ??= new ClipPlayer(character, shared.targets, (s) => publish(character, wearer, s));
    shared.player.setMode(shared.workers > 0 ? "working" : "idle");
    return () => {
      shared.users -= 1;
      if (shared.users > 0) return;
      shared.player?.stop();
      shared.player = null;
      publish(character, wearer, null);
    };
  }, [moving, character, wearer]);

  useEffect(() => {
    if (!moving || !working) return;
    const shared = sharedFor(character, wearer);
    shared.workers += 1;
    shared.player?.setMode("working");
    return () => {
      shared.workers -= 1;
      if (shared.workers === 0) shared.player?.setMode("idle");
    };
  }, [moving, working, character, wearer]);

  if (moving) {
    return (
      <ClipCanvas
        targets={sharedFor(character, wearer).targets}
        size={size}
        cutOut={cutOut || dark}
        label={label}
        className={cn("shrink-0", !(cutOut || dark) && "mix-blend-multiply", className)}
      />
    );
  }
  const src = `/images/mascot-clips/${CHARACTERS[character].folder}/portrait-${portrait ?? (working ? "laptop" : "neutral")}.png`;
  return (
    <span
      role="img"
      aria-label={label}
      className={cn("inline-block shrink-0 bg-cover", !dark && "mix-blend-multiply", className)}
      style={{ width: size, height: size, backgroundImage: dark ? undefined : `url(${src})` }}
    >
      {dark && <CutPortrait src={src} />}
    </span>
  );
}

// A portrait with its white cut out, made once per picture in this tab.
const cutPortraits = new Map<string, Promise<string>>();

function cutPortrait(src: string): Promise<string> {
  let made = cutPortraits.get(src);
  if (!made) {
    made = new Promise<string>((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement("canvas");
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) return reject(new Error("no 2d context"));
        ctx.drawImage(img, 0, 0);
        cutOut(ctx, canvas.width, canvas.height);
        canvas.toBlob((blob) => (blob ? resolve(URL.createObjectURL(blob)) : reject(new Error("no blob"))));
      };
      img.onerror = () => reject(new Error(`could not load ${src}`));
      img.src = src;
    });
    cutPortraits.set(src, made);
  }
  return made;
}

/** Fills its parent with the portrait at `src`, its white cut out, once that is ready. */
function CutPortrait({ src }: { src: string }) {
  const [cut, setCut] = useState<{ src: string; url: string } | null>(null);
  useEffect(() => {
    let live = true;
    cutPortrait(src).then(
      (url) => live && setCut({ src, url }),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [src]);
  if (cut?.src !== src) return null;
  return <span aria-hidden className="block size-full bg-cover" style={{ backgroundImage: `url(${cut.url})` }} />;
}
