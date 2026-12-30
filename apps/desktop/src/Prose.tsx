import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { attempt } from "./lib";

const link = (href?: string) => (e: { preventDefault(): void }) => { e.preventDefault(); if (href && /^(https?|mailto):/i.test(href)) void attempt(window.api.openLink(href)); };
const parts: Components = {
  a: ({ href, children }) => <a href={href} onClick={link(href)} onAuxClick={link(href)}>{children}</a>,
  // A picture from the web would tell its server who is reading: a link instead.
  img: ({ src, alt }) => { const at = typeof src === "string" ? src : undefined; return <a href={at} onClick={link(at)} onAuxClick={link(at)}>{alt || "Picture"}</a>; },
  table: ({ children }) => <div className="table-box"><table>{children}</table></div>,
};
const plugins = [remarkGfm];

/** What a mate or an agent wrote, at the chat's size. */
export function Prose({ text }: { text: string }) {
  return <div data-selectable className="prose text-[13px]! leading-5! [&>p+p]:mt-2.5!"><Markdown remarkPlugins={plugins} components={parts}>{text}</Markdown></div>;
}
