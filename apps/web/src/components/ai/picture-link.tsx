import type { Components } from "react-markdown";

/**
 * For Markdown an agent wrote, where no picture of ours can be: a picture
 * is a link to it. Drawn by itself, its address would be fetched, and could
 * carry out what the agent was tricked into writing there (lib/stored-picture.ts).
 */
export const PICTURES_AS_LINKS: Components = {
  img: ({ src, alt }) =>
    typeof src === "string" && /^https?:\/\//i.test(src) ? (
      <a href={src} target="_blank" rel="noreferrer">
        {alt || src}
      </a>
    ) : (
      <>{alt}</>
    ),
};
