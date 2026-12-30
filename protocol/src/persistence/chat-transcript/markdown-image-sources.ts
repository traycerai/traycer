import { markdownAttribute } from "@traycer/protocol/common/markdown-attribute";
import MarkdownIt, { type Token } from "markdown-it";

// `html: true` keeps raw-HTML regions (including `<!-- -->` comments) as
// opaque html tokens, so image syntax inside them stays inert. Extraction
// below reads only markdown `image` tokens, never html token content, so an
// `<img>` in raw HTML cannot smuggle a source in under either setting -
// `html: false` instead re-tokenizes comment interiors as markdown and
// ingests commented-out images.
const IMAGE_MARKDOWN_PARSER = new MarkdownIt({ html: true });
const defaultValidateImageLink = IMAGE_MARKDOWN_PARSER.validateLink;
IMAGE_MARKDOWN_PARSER.validateLink = (url) =>
  /^file:/i.test(url.trim()) || defaultValidateImageLink(url);

export function extractMarkdownImageSources(markdown: string): string[] {
  const sources: string[] = [];
  const visit = (tokens: readonly Token[]): void => {
    for (const token of tokens) {
      if (token.type === "image") {
        const source = markdownAttribute(token, "src");
        // The host keys saved image resolutions by this string. markdown-it
        // 15 leaves IPv6 host brackets raw, while older readers escape them.
        if (source !== null) {
          sources.push(source.replaceAll("[", "%5B").replaceAll("]", "%5D"));
        }
      }
      if (token.children !== null) visit(token.children);
    }
  };
  visit(IMAGE_MARKDOWN_PARSER.parse(markdown, {}));
  return sources;
}
