"use client";

import { createContext, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { MotionConfig, motion } from "motion/react";
import { useLightbox } from "@/components/kokonutui/lightbox-grid";
import { cn } from "@/lib/utils";

/*
  A picture an agent makes, from the moment it is asked for. One quiet
  surface in the picture's own shape: a slow band of light crosses it
  while the picture is being made, and the picture fades in over it the
  moment it exists. Nothing else: no label, no counter, no description.

  It is drawn once. In a mate's chat the pictures of a reply sit above its
  text, in the place held for them from the start, and the text arrives
  underneath; the picture's line in the text is not drawn again. A
  picture's shape is not known until it loads: the surface eases from the
  shape asked for (square when none was) into the picture's own as it
  fades in.

  A click opens it: the picture grows out of its place into a full view,
  with the description it was made from underneath, and flies back on a
  drag, Escape or a click outside (Kokonut UI's Lightbox Grid, as
  components/kokonutui/lightbox-grid.tsx). One picture is drawn large;
  two or more are a grid of square tiles, with arrows between them once
  open. After 21st.dev's "Image Generation" placeholder (a stable
  surface that reveals the picture with no layout shift), built from the
  app's own parts.
*/

/** The tallest a picture is drawn in a reply. */
const MAX_HEIGHT_REM = 28;

const EASE = [0.22, 1, 0.36, 1] as const;
const LAYOUT = { layout: { duration: 0.55, ease: EASE } };

/** "16:9" as a number; square when absent or unreadable. */
export function ratioOf(aspect: unknown): number {
  const match = typeof aspect === "string" ? /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(aspect.trim()) : null;
  const ratio = match ? Number(match[1]) / Number(match[2]) : 1;
  return Number.isFinite(ratio) && ratio > 0 ? ratio : 1;
}

// What is known of a picture, by its address: the surface it is on, its
// shape, and whether it has loaded. A surface that is drawn again (the
// reply after a tool call is a new message; a turn ends) starts from
// here, so the picture neither changes shape nor fades in a second time.
interface Known { surface: string; ratio: number; loaded: boolean; width?: number; height?: number }
type Size = { width: number; height: number };
const known = new Map<string, Known>();

/** The surface a picture is on: the one it was made on, else its own address. */
export const surfaceOf = (url: string) => known.get(url)?.surface ?? url;

/** As wide as the text column allows, never taller than MAX_HEIGHT_REM, in the picture's shape. */
const box = (ratio: number): CSSProperties => ({
  aspectRatio: String(ratio),
  width: `min(100%, ${MAX_HEIGHT_REM * ratio}rem)`,
});

/** A file name from a picture's description: its first words, plain. */
function fileName(description: string | undefined): string {
  const words = (description ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(Boolean).slice(0, 6);
  return words.length > 0 ? words.join("-") : "picture";
}

/** A slow band of light crossing the surface while there is nothing to show yet. */
function Sheen() {
  return (
    <motion.span
      aria-hidden="true"
      className="pointer-events-none absolute inset-y-0 w-1/2 bg-gradient-to-r from-transparent via-background/60 to-transparent"
      initial={{ left: "-50%" }}
      animate={{ left: "100%" }}
      transition={{ duration: 2.2, ease: "easeInOut", repeat: Infinity, repeatDelay: 0.6 }}
    />
  );
}

export interface ReplyPicture {
  /** Stable for the picture's whole life: its tool call's id, or `surfaceOf` its address. */
  id: string;
  /** The shape to hold until the picture says its own. */
  ratio: number;
  /** Its address, once it is made. */
  url?: string;
  alt?: string;
  /** Under the open picture: the description it was made from. */
  caption?: string;
}

/**
 * One picture: its surface, the light across it until there is a picture,
 * and the picture fading in as the surface eases into its shape. Once
 * there, a click opens it full size.
 */
function Picture({
  id,
  ratio,
  url,
  alt,
  className,
  tile,
  away,
  thumbRef,
  onOpen,
  onSize,
}: ReplyPicture & {
  className?: string;
  /** One of several: a square tile of a grid, cropped to fill it. */
  tile: boolean;
  /** Open in the viewer: its place stays, empty, until it flies back. */
  away: boolean;
  thumbRef?: (node: HTMLElement | null) => void;
  onOpen: () => void;
  onSize: (url: string, size: Size) => void;
}) {
  const before = url ? known.get(url) : undefined;
  const ref = useRef<HTMLImageElement>(null);
  const [loaded, setLoaded] = useState(before?.loaded ?? false);
  const [natural, setNatural] = useState<number | null>(before?.loaded ? before.ratio : null);
  const shape = natural ?? before?.ratio ?? ratio;
  if (url && !before) known.set(url, { surface: id, ratio: shape, loaded: false });
  const settle = (img: HTMLImageElement) => {
    if (!url) return;
    // Its own shape, which the surface eases into as the picture fades in.
    const sized = img.naturalWidth > 0 && img.naturalHeight > 0;
    const own = sized ? img.naturalWidth / img.naturalHeight : shape;
    known.set(url, {
      surface: known.get(url)?.surface ?? id,
      ratio: own,
      loaded: true,
      ...(sized ? { width: img.naturalWidth, height: img.naturalHeight } : {}),
    });
    setNatural(own);
    setLoaded(true);
    if (sized) onSize(url, { width: img.naturalWidth, height: img.naturalHeight });
  };
  // A picture already in the browser's cache has loaded before this runs.
  useEffect(() => {
    const img = ref.current;
    if (img?.complete && img.naturalWidth > 0) settle(img);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per address
  }, [url]);
  return (
    <motion.div
      ref={thumbRef}
      layoutId={`picture-${id}`}
      role={url ? undefined : "status"}
      aria-label={url ? undefined : "Making a picture"}
      className={cn(
        "relative overflow-hidden rounded-xl bg-casuro-muted",
        tile ? "aspect-square w-full" : "my-3 first:mt-0 last:mb-0",
        away && "invisible",
        className,
      )}
      style={tile ? undefined : box(shape)}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ opacity: { duration: 0.5, ease: EASE }, ...LAYOUT }}
    >
      {!loaded && <Sheen />}
      {url && (
        <button
          type="button"
          aria-label={`Open ${alt || "the picture"}`}
          disabled={!loaded}
          onClick={onOpen}
          className="aui-md-img-link absolute inset-0 block cursor-zoom-in outline-offset-2 focus-visible:outline-2 focus-visible:outline-casuro-dark disabled:cursor-default"
        >
          <motion.img
            layout
            ref={ref}
            src={url}
            alt={alt ?? ""}
            draggable={false}
            onLoad={(event) => settle(event.currentTarget)}
            className={cn(
              "aui-md-img absolute inset-0 size-full object-cover transition-[opacity,filter] duration-[900ms] ease-[cubic-bezier(0.22,1,0.36,1)]",
              loaded ? "opacity-100 blur-0" : "opacity-0 blur-md",
            )}
            transition={LAYOUT}
          />
        </button>
      )}
    </motion.div>
  );
}

/**
 * A reply's pictures, in order: the ones being made and the ones made.
 * One is drawn large; several are a grid. Each opens into the viewer once
 * it has loaded.
 */
export function Pictures({ pictures }: { pictures: ReplyPicture[] }) {
  // Sizes as the pictures load: the viewer fits a picture by its real size.
  const [sizes, setSizes] = useState<Record<string, Size>>({});
  const sizeOf = (url: string): Size | undefined => {
    const before = known.get(url);
    return sizes[url] ?? (before?.width && before.height ? { width: before.width, height: before.height } : undefined);
  };
  const openable = pictures.filter((picture) => picture.url && sizeOf(picture.url));
  const key = openable.map((picture) => `${picture.url}|${picture.caption ?? ""}`).join("\n");
  const images = useMemo(
    () => openable.map((picture) => ({ src: picture.url!, alt: picture.alt || "Picture", ...sizeOf(picture.url!)!, caption: picture.caption, downloadName: fileName(picture.caption ?? picture.alt) })),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the list is its addresses and captions, and sizes arrive with the addresses
    [key],
  );
  const { active, open, thumb, viewer } = useLightbox(images);
  if (pictures.length === 0) return null;
  const tile = pictures.length > 1;
  const items = pictures.map((picture) => {
    const index = openable.indexOf(picture);
    return (
      <Picture
        key={picture.id}
        {...picture}
        tile={tile}
        away={index >= 0 && active === index}
        thumbRef={index >= 0 ? thumb(index) : undefined}
        onOpen={() => index >= 0 && open(index)}
        onSize={(url, size) => setSizes((all) => (all[url] ? all : { ...all, [url]: size }))}
      />
    );
  });
  return (
    <MotionConfig reducedMotion="user">
      {tile ? <div className="my-3 grid max-w-xl grid-cols-2 gap-2 first:mt-0 last:mb-0">{items}</div> : items}
      {viewer}
    </MotionConfig>
  );
}

/** A picture from file storage where the Markdown has it, for a chat that does not lift its pictures above the text. */
export function StoredPicture({ src, alt }: { src: string; alt?: string; className?: string }) {
  return <Pictures pictures={[{ id: surfaceOf(src), ratio: 1, url: src, alt }]} />;
}

/**
 * False where a reply's pictures are drawn above its text (a mate's
 * chat): the Markdown then leaves the picture's own line out, so it is
 * drawn once.
 */
export const InlinePicturesContext = createContext(true);
