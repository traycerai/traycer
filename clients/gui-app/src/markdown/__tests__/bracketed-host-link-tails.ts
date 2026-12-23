import type { Root } from "hast";
import { rehypeBracketedHostLinks } from "@/markdown/plugins/rehype-bracketed-host-links";

/** Long runs of trailing punctuation after a bracketed-host URL. */
export const LONG_TAILS = [
  {
    tail: "32,000 `)`",
    url: "http://[::1]/",
    rest: ")".repeat(32_000),
  },
  {
    tail: "32,000 `.`",
    url: "http://[::1]/",
    rest: ".".repeat(32_000),
  },
  {
    tail: "16,000 `.)` after a `)` the URL opened",
    url: "http://[::1]/a(b)",
    rest: ".)".repeat(16_000),
  },
] as const;

/** Runs the plugin alone over one paragraph of `text`. */
export function linkParagraph(text: string): Root["children"] {
  const tree: Root = {
    type: "root",
    children: [
      {
        type: "element",
        tagName: "p",
        properties: {},
        children: [{ type: "text", value: text }],
      },
    ],
  };
  rehypeBracketedHostLinks()(tree);
  return tree.children;
}

/** The paragraph `url` linked, followed by `rest` as plain text. */
export function linkedParagraph(url: string, rest: string): Root["children"] {
  return [
    {
      type: "element",
      tagName: "p",
      properties: {},
      children: [
        {
          type: "element",
          tagName: "a",
          properties: { href: url },
          children: [{ type: "text", value: url }],
        },
        { type: "text", value: rest },
      ],
    },
  ];
}
