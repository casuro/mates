import { useState } from "react";
import { drawn, type Look } from "./faces";
import { Asleep } from "./icons";
import { cn } from "./lib";
import type { AvatarState, Mate } from "./types";

const TILE = "bg-[light-dark(#dce6f1,#4a4a4a)]";

/** The picture itself, for every size: a mate's own avatar, and its character where that cannot be loaded. */
export function Figure({ face, avatar, at }: Look & { at: AvatarState }) {
  const [bad, setBad] = useState<string[]>([]), src = drawn({ face, avatar }, at, bad);
  return <img src={src} alt="" draggable={false} onError={() => setBad((b) => (b.includes(src) ? b : [...b, src]))} className="block size-full" />;
}

/**
 * The same figure on the phone or at its laptop, large: the web app's portraits (apps/web/public/images/mascot-clips/<it>/portrait-*.png)
 * with their white cut out, so one file serves light and dark. 256 px square, and read only once one is drawn.
 */
export function Portrait({ face, avatar, at, size }: Look & { at: AvatarState; size: number }) {
  return <span className={cn("block shrink-0 overflow-hidden", TILE)} style={{ width: size, height: size, borderRadius: size * 0.28 }}><Figure face={face} avatar={avatar} at={at} /></span>;
}

/** A person's or an organization's picture in a mate's shape, or the first letter. `whole`: a logo, which is never cropped. */
export function Picture({ of: { name, picture }, size, whole }: { of: { name: string; picture: string | null }; size: number; whole?: boolean }) {
  const [bad, setBad] = useState<string | null>(null), box = { width: size, height: size, borderRadius: size * 0.28 };
  return picture && bad !== picture
    ? <img src={picture} alt="" draggable={false} onError={() => setBad(picture)} className={cn("shrink-0", whole ? "object-contain" : "object-cover")} style={box} />
    : <span aria-hidden className={cn("flex shrink-0 items-center justify-center bg-tint/14 leading-none font-medium text-foreground", size < 20 ? "text-[10px]" : "text-[11px]")} style={box}>{([...name.trim()][0] ?? "").toUpperCase()}</span>;
}

/** A mate's picture with the sidebar's mark in a gap cut from it, so whatever is behind shows through. `quiet`: what it says is in words beside it. Offline always is. */
export function MarkedFace({ mate, size, offline, quiet, className }: { mate: Pick<Mate, "face" | "avatar" | "status">; size: number; offline?: boolean; quiet?: boolean; className?: string }) {
  const marked = offline || mate.status !== "idle", working = mate.status === "working", gap = offline ? 9.5 : working ? 8 : 6;
  return (
    <span className={cn("relative shrink-0", className)}>
      <span className="flex" style={marked ? { maskImage: `radial-gradient(circle at calc(100% - 1px) calc(100% - 1px), transparent ${gap}px, #000 ${gap + 0.5}px)` } : undefined}><Avatar face={mate.face} avatar={mate.avatar} size={size} /></span>
      {marked && (
        <span {...(offline || quiet ? { "aria-hidden": true } : { role: "img", "aria-label": working ? "Working" : "Needs you" })} className="absolute right-px bottom-px flex size-0 items-center justify-center">
          {offline ? <Asleep size={12.5} className="mr-[3px] shrink-0 overflow-visible text-muted-foreground" />
            : <span className={cn("shrink-0 rounded-full", working ? "size-3 animate-spin border-2 border-(--going)/25 dark:border-(--going)/30 border-t-(--going)! motion-reduce:border-(--going)" : "size-2 bg-casuro-orange")} />}
        </span>
      )}
    </span>
  );
}

/**
 * A mate's picture: the figure in a rounded square, one quiet neutral for every mate. At work it carries a ring, and a full dot when it needs its
 * owner: two shapes, so neither is told by colour alone. The mark is cut from the surface behind, `--surface`.
 */
export function Avatar({ face, avatar, size, status, className }: Look & { size: number; status?: Mate["status"]; className?: string }) {
  const mark = Math.round(Math.max(8, Math.min(14, size * 0.28)));
  return (
    <span className={cn("relative block shrink-0", className)} style={{ width: size, height: size }}>
      <span className={cn("block size-full overflow-hidden", TILE)} style={{ borderRadius: size * 0.28 }}>
        <Figure face={face} avatar={avatar} at="standing" />
      </span>
      {(status === "working" || status === "waiting") && (
        <span aria-hidden className="absolute -right-1 -bottom-1 flex items-center justify-center rounded-full bg-(--surface)" style={{ width: mark + 4, height: mark + 4 }}>
          <span className={cn("rounded-full", status === "working" ? "border-[2.5px] border-(--going)" : "bg-casuro-orange")} style={{ width: mark, height: mark }} />
        </span>
      )}
    </span>
  );
}
