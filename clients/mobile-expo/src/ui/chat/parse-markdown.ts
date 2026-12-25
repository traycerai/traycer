import { documentBlocks, markdownDocument } from "./markdown/document";
import { plainBlocks } from "./markdown/plain";
import type { Block, Source } from "./markdown/types";

export type { Block, Inline, Mention, Picture, Source } from "./markdown/types";

/** The whole text as native blocks. Every block is parsed once and kept. */
export function parse(text: string, streaming: boolean): readonly Block[] {
  return markdownDocument(text, streaming).flatMap(documentBlocks);
}

/**
 * The top-level blocks of a text as separate sources, each drawable by its own
 * `<Markdown>`. While text is only appended, keys stay and only the last
 * block's text changes. Reading them does not parse their content.
 */
export function markdownBlocks(
  text: string,
  streaming: boolean,
): readonly Source[] {
  return markdownDocument(text, streaming).map((block) => {
    const used = Object.entries(block.links).filter(([label]) =>
      block.text.toLowerCase().includes("[" + label + "]"),
    );
    return used.length === 0
      ? block
      : {
          key: block.key,
          text: [
            block.text.trimEnd(),
            ...used.map(([label, link]) => `[${label}]: <${link.href}>`),
          ].join("\n\n"),
        };
  });
}

/** The text without its syntax, for copying, quoting and previews. */
export function plainText(text: string): string {
  return plainBlocks(parse(text, false));
}
