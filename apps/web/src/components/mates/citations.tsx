"use client";

import { createContext, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useMessagePartText } from "@assistant-ui/react";
import { useQuery } from "convex/react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { ProviderLogo } from "@/components/ai/provider-logo";
import { isStoredPicture } from "@/lib/stored-picture";
import { AnimatePresence, MotionConfig, motion } from "motion/react";
import { ArrowUpRight, ChevronDown } from "lucide-react";
import { MarkdownLink } from "@/components/assistant-ui/elements/markdown-text";
import { CARD_GUESS, CARD_WIDTH, EASE_OUT, Monogram, hostOf, usePreview, useWidth } from "@/components/kokonutui/ai-citations";
import { faviconSrc } from "@/lib/favicon-policy";
import "./citations.css";

/*
  Citations in a mate's reply, after Kokonut UI's AI
  Citations: every web link in the text becomes a
  chip with the site's icon and name; hovering or focusing one opens a
  preview of the page; a numbered list of the sources closes the reply. The
  sources are numbered in the order the text first cites them. A picture
  the mate made is a source too, after the pages: the model it was made
  with and the description it was made from, with no address. The styles
  are in ./citations.css.
*/

/* A site's favicon, through the app's own endpoint; its monogram when the site has none or it fails to load */
function SiteMark({ url, label, className }: { url: string; label: string; className: string }) {
  const [failed, setFailed] = useState(false);
  const src = faviconSrc(url);
  if (!src || failed) return <Monogram className={className} source={{ id: url, title: label, url, site: label || hostOf(url) }} />;
  // eslint-disable-next-line @next/next/no-img-element
  return <img alt="" aria-hidden="true" className={`${className} is-favicon`} loading="lazy" onError={() => setFailed(true)} src={src} />;
}

export interface CitedSource { url: string; title?: string; quote?: string }
interface Cited { url: string; label: string; title: string; quote: string }

/* The links of a Markdown text, in order, once each: [label](url). A picture (![alt](url)) is not a source. */
export function citationsIn(markdown: string): { url: string; label: string }[] {
  const seen = new Map<string, string>();
  for (const match of markdown.matchAll(/(?<!!)\[([^\]\n]+)\]\(\s*<?(https?:\/\/[^)\s>]+)>?\s*\)/g)) {
    if (!seen.has(match[2])) seen.set(match[2], match[1].trim());
  }
  return [...seen.entries()].map(([url, label]) => ({ url, label }));
}

/* The pictures of a Markdown text that are served from file storage, in order, once each: ![alt](url). */
export function picturesIn(markdown: string): { url: string; alt: string }[] {
  const seen = new Map<string, string>();
  for (const match of markdown.matchAll(/!\[([^\]\n]*)\]\(\s*<?(https:\/\/[^)\s>]+)>?\s*\)/g)) {
    if (isStoredPicture(match[2]) && !seen.has(match[2])) seen.set(match[2], match[1].trim());
  }
  return [...seen.entries()].map(([url, alt]) => ({ url, alt }));
}

/** A picture among a reply's sources: what made it, and from what description. */
export interface PictureSource { url: string; model?: string; modelLabel?: string; prompt: string }

/* The model's maker, as a source's mark */
function ModelMark({ model, className }: { model?: string; className: string }) {
  const provider = (model ?? "").split("/")[0] || "casuro";
  return (
    <span aria-hidden="true" className={`${className} is-model`}>
      <ProviderLogo provider={provider} size={11} />
    </span>
  );
}

interface Context {
  cited: Cited[];
  activeUrl: string | null;
  show: (url: string, chip: HTMLElement, immediate?: boolean) => void;
  hide: (immediate?: boolean) => void;
}
const CitationContext = createContext<Context | null>(null);

export function Citations({ markdown, sources = [], pictures = [], className, children }: { markdown: string; sources?: CitedSource[]; pictures?: PictureSource[]; className?: string; children: ReactNode }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const cardHeight = useRef(CARD_GUESS);
  const rootWidth = useWidth(rootRef, CARD_WIDTH);
  const { preview, warm, show, hide } = usePreview();
  const [listOpen, setListOpen] = useState(false);
  const previewId = useId();
  const listId = useId();

  const cited = useMemo<Cited[]>(() => {
    const byUrl = new Map(sources.map((source) => [source.url, source]));
    return citationsIn(markdown).map(({ url, label }) => ({ url, label, title: byUrl.get(url)?.title || label, quote: byUrl.get(url)?.quote ?? "" }));
  }, [markdown, sources]);

  // The preview's "part" is the cited source's place in the numbered list
  const place = (index: number, chip: HTMLElement) => {
    const root = rootRef.current?.getBoundingClientRect();
    const rect = chip.getBoundingClientRect();
    const width = Math.min(CARD_WIDTH, root?.width ?? CARD_WIDTH);
    const left = rect.left - (root?.left ?? 0) + rect.width / 2 - width / 2;
    const max = (root?.width ?? width) - width;
    const below = rect.top < cardHeight.current + 80;
    return { part: index, x: Math.min(Math.max(0, left), Math.max(0, max)), y: below ? rect.bottom - (root?.top ?? 0) + 8 : rect.top - (root?.top ?? 0) - 8, below };
  };

  useLayoutEffect(() => {
    if (preview && cardRef.current) cardHeight.current = cardRef.current.offsetHeight;
  });

  // Escape, or a press anywhere but a chip, closes a preview opened by keyboard or tap
  useEffect(() => {
    if (!preview) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") hide(true); };
    const onPointer = (event: PointerEvent) => { if (!(event.target instanceof Element && event.target.closest("[data-citation-chip]"))) hide(true); };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => { document.removeEventListener("keydown", onKey); document.removeEventListener("pointerdown", onPointer); };
  }, [preview, hide]);

  const active = preview ? cited[preview.part] : null;
  const context: Context = {
    cited,
    activeUrl: active?.url ?? null,
    show: (url, chip, immediate) => {
      const index = cited.findIndex((item) => item.url === url);
      if (index >= 0) show(place(index, chip), immediate);
    },
    hide,
  };

  return (
    <MotionConfig reducedMotion="user">
      <CitationContext.Provider value={context}>
        <div className={`cite-root ${className ?? ""}`} ref={rootRef}>
          {children}

          <AnimatePresence>
            {preview && active && (
              <motion.div
                animate={{ opacity: 1, scale: 1, x: preview.x, y: preview.y }}
                className="cite-preview"
                exit={{ opacity: 0, scale: 0.97 }}
                id={previewId}
                initial={{ opacity: 0, scale: 0.97, x: preview.x, y: preview.y }}
                role="tooltip"
                style={{ transformOrigin: "50% 0%", width: Math.min(CARD_WIDTH, rootWidth) }}
                transition={{ opacity: { duration: 0.14, ease: EASE_OUT }, scale: { duration: 0.14, ease: EASE_OUT }, x: warm ? { duration: 0.22, ease: EASE_OUT } : { duration: 0 }, y: warm ? { duration: 0.22, ease: EASE_OUT } : { duration: 0 } }}
              >
                <div className={`cite-card${preview.below ? "" : " is-above"}`} ref={cardRef}>
                  <AnimatePresence initial={false} mode="popLayout">
                    <motion.div animate={{ opacity: 1, filter: "blur(0px)" }} exit={{ opacity: 0, filter: "blur(2px)" }} initial={{ opacity: 0, filter: "blur(2px)" }} key={preview.part} transition={{ duration: 0.16, ease: EASE_OUT }}>
                      <div className="cite-card-head">
                        <SiteMark className="cite-monogram" label={active.label} url={active.url} />
                        <span className="cite-card-host">{hostOf(active.url)}</span>
                        <span className="cite-card-number">{preview.part + 1}</span>
                      </div>
                      <p className="cite-card-title">{active.title}</p>
                      {active.quote && <p className="cite-card-quote">“{active.quote}”</p>}
                    </motion.div>
                  </AnimatePresence>
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          {cited.length + pictures.length > 0 && (
            <div className="cite-sources">
              <button aria-controls={listId} aria-expanded={listOpen} className="cite-sources-toggle" onClick={() => setListOpen((open) => !open)} type="button">
                <span className="cite-sources-stack">
                  {cited.slice(0, 4).map((item) => (
                    <SiteMark className="cite-monogram is-stacked" key={item.url} label={item.label} url={item.url} />
                  ))}
                  {pictures.slice(0, Math.max(0, 4 - cited.length)).map((picture) => (
                    <ModelMark className="cite-monogram is-stacked" key={picture.url} model={picture.model} />
                  ))}
                </span>
                {cited.length + pictures.length} {cited.length + pictures.length === 1 ? "source" : "sources"}
                <ChevronDown aria-hidden="true" className={`cite-sources-caret${listOpen ? " is-open" : ""}`} />
              </button>
              <AnimatePresence initial={false}>
                {listOpen && (
                  <motion.ol animate={{ height: "auto", opacity: 1 }} className="cite-sources-list" exit={{ height: 0, opacity: 0 }} id={listId} initial={{ height: 0, opacity: 0 }} transition={{ duration: 0.22, ease: EASE_OUT }}>
                    {cited.map((item, index) => (
                      <li key={item.url}>
                        <a href={item.url} rel="noopener noreferrer" target="_blank">
                          <span className="cite-sources-number">{index + 1}</span>
                          <SiteMark className="cite-monogram" label={item.label} url={item.url} />
                          <span className="cite-sources-title">{item.title}</span>
                          <span className="cite-sources-host">{hostOf(item.url)}</span>
                          <ArrowUpRight aria-hidden="true" className="cite-sources-arrow" />
                        </a>
                      </li>
                    ))}
                    {/* A picture: the model it was made with and the description, and no address. */}
                    {pictures.map((picture, index) => (
                      <li key={picture.url}>
                        <div className="cite-sources-row" title={picture.prompt}>
                          <span className="cite-sources-number">{cited.length + index + 1}</span>
                          <ModelMark className="cite-monogram" model={picture.model} />
                          <span className="cite-sources-model">{picture.modelLabel ?? "Picture"}</span>
                          <span className="cite-sources-prompt">{picture.prompt}</span>
                        </div>
                      </li>
                    ))}
                  </motion.ol>
                )}
              </AnimatePresence>
            </div>
          )}
        </div>
      </CitationContext.Provider>
    </MotionConfig>
  );
}

/* A link in the text, as a citation chip: the site's monogram and name; it opens the page, and previews it on hover or focus. */
export function CitationChip({ href, children }: { href?: string; children?: ReactNode }) {
  const context = useContext(CitationContext);
  const written = typeof children === "string" ? children : Array.isArray(children) ? children.filter((c) => typeof c === "string").join("") : "";
  // Outside a reply's citations, or not a web page: the markdown's own link.
  if (!context || !href || !/^https?:\/\//.test(href)) return <MarkdownLink href={href} target="_blank" rel="noreferrer">{children}</MarkdownLink>;
  // A link written as its own address reads as the site's name.
  const label = /^https?:\/\//.test(written) ? "" : written;
  const isActive = context.activeUrl === href;
  return (
    <a
      className={`cite-chip${isActive ? " is-active" : ""}`}
      data-citation-chip=""
      href={href}
      onBlur={() => context.hide(true)}
      onFocus={(event) => context.show(href, event.currentTarget, true)}
      onPointerEnter={(event) => { if (event.pointerType === "mouse") context.show(href, event.currentTarget); }}
      onPointerLeave={(event) => { if (event.pointerType === "mouse") context.hide(); }}
      rel="noreferrer"
      target="_blank"
    >
      <SiteMark className="cite-monogram is-chip" label={label} url={href} />
      {label || hostOf(href)}
    </a>
  );
}

/*
  A reply's text part with its citations: the part's own markdown names the
  pages it cites and carries the pictures the mate made. What made each
  picture is asked of the mate's own record; until that answers, and for a
  picture it has no record of, the row shows the picture's alt text.
*/
export function CitedReply({ mateId, children }: { mateId?: Id<"mates">; children: ReactNode }) {
  const { text } = useMessagePartText();
  const inText = useMemo(() => picturesIn(text), [text]);
  const details = useQuery(api.mates.images.details, mateId && inText.length > 0 ? { mateId, urls: inText.map((picture) => picture.url) } : "skip");
  const pictures = useMemo<PictureSource[]>(() => {
    const byUrl = new Map((details ?? []).map((detail) => [detail.url, detail]));
    return inText.map(({ url, alt }) => {
      const detail = byUrl.get(url);
      return detail ? { url, model: detail.model, modelLabel: detail.modelLabel, prompt: detail.prompt } : { url, prompt: alt };
    });
  }, [inText, details]);
  return <Citations markdown={text} pictures={pictures}>{children}</Citations>;
}
