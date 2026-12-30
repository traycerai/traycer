import MarkdownIt from "markdown-it";

type MarkdownImageToken = {
  readonly type: string;
  readonly children: readonly MarkdownImageToken[] | null;
  attrGet(name: string): string | null;
};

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
  const visit = (tokens: readonly MarkdownImageToken[]): void => {
    for (const token of tokens) {
      if (token.type === "image") {
        const source = token.attrGet("src");
        if (source !== null) sources.push(source);
      }
      if (token.children !== null) visit(token.children);
    }
  };
  visit(IMAGE_MARKDOWN_PARSER.parse(markdown, {}));
  return sources;
}
