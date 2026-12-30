import { useMemo, type ReactNode } from "react";
import { StyleSheet, Text, View, useColorScheme, type ImageStyle, type TextStyle } from "react-native";
import { Renderer, useMarkdown, type MarkedStyles } from "react-native-marked";
import { env } from "@/lib/env";
import { isArrivingPicture, isOpenable, isStoredPicture } from "@/lib/reply-links";
import { font, radius, space, useTheme } from "@/lib/theme";

/** Draws only our own pictures, and opens only web pages and mail (lib/reply-links.ts). */
class ReplyRenderer extends Renderer {
  constructor(private linkStyle: TextStyle) {
    super();
  }
  link(children: string | ReactNode[], href: string, style?: TextStyle, title?: string): ReactNode {
    return isOpenable(href) ? super.link(children, href, style, title) : <Text key={this.getKey()} style={style}>{children}</Text>;
  }
  image(uri: string, alt?: string, style?: ImageStyle, title?: string): ReactNode {
    if (isStoredPicture(uri, env.convexUrl)) return super.image(uri, alt, style, title);
    if (isArrivingPicture(uri, env.convexUrl)) return null;
    return this.link(alt || title || "Picture", uri, this.linkStyle, title);
  }
  linkImage(href: string, imageUrl: string, alt?: string, style?: ImageStyle, title?: string | null): ReactNode {
    const link = isOpenable(href);
    if (isStoredPicture(imageUrl, env.convexUrl)) return link ? super.linkImage(href, imageUrl, alt ?? "", style, title ?? undefined) : super.image(imageUrl, alt, style, title ?? undefined);
    return this.link(alt || title || "Picture", href, this.linkStyle, title ?? undefined);
  }
}

// A mate's reply, as Markdown: headings, lists, tables, code and links in
// the app's own type. Parsed again as the reply grows, which the chat
// paces to a few times a second.
export function Markdown({ text }: { text: string }) {
  const theme = useTheme();
  const scheme = useColorScheme();
  const options = useMemo(() => {
    const body = { fontFamily: font.regular, fontSize: 16, lineHeight: 24, color: theme.ink };
    const heading = { fontFamily: font.semibold, color: theme.ink };
    const link = { fontFamily: font.regular, color: theme.link };
    const styles: MarkedStyles = {
      text: body,
      paragraph: { paddingVertical: 0 },
      strong: { fontFamily: font.semibold },
      em: { fontFamily: font.regular, fontStyle: "italic" },
      link,
      li: body,
      h1: { ...heading, fontSize: 22, lineHeight: 28 },
      h2: { ...heading, fontSize: 19, lineHeight: 26 },
      h3: { ...heading, fontSize: 17, lineHeight: 24 },
      h4: { ...heading, fontSize: 16, lineHeight: 24 },
      h5: { ...heading, fontSize: 16, lineHeight: 24 },
      h6: { ...heading, fontSize: 16, lineHeight: 24 },
      codespan: { fontFamily: "Menlo", fontSize: 14, backgroundColor: theme.muted, color: theme.ink },
      code: { backgroundColor: theme.muted, borderRadius: radius.sm, padding: space.md },
      codeText: { fontFamily: "Menlo", fontSize: 13, lineHeight: 19, color: theme.ink },
      blockquote: { borderLeftColor: theme.hairline, paddingLeft: space.md },
      hr: { backgroundColor: theme.hairline },
      table: { borderColor: theme.hairline },
      tableRow: { borderColor: theme.hairline },
      tableCell: { padding: space.sm },
    };
    return {
      renderer: new ReplyRenderer({ ...body, ...link }),
      colorScheme: scheme ?? undefined,
      styles,
      theme: { colors: { text: theme.ink, link: theme.link, code: theme.muted, border: theme.hairline } },
    };
  }, [scheme, theme]);
  const nodes = useMarkdown(text, options);
  return <View style={styles.block}>{nodes}</View>;
}

const styles = StyleSheet.create({
  block: { gap: space.sm },
});
