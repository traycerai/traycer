import { Extension, type MarkdownToken } from "@tiptap/core";

const LONE_BREAK_HTML = /^<br\s*\/?>$/i;

/**
 * Preserve a standalone `<br>` as literal text like the host. A paragraph
 * containing only a hard break cannot round-trip through artifact Markdown
 * and can lose its surrounding quote. Inline breaks stay hard breaks and
 * other HTML blocks follow default parsing.
 */
export const BlockBreakAsText = Extension.create({
  name: "blockBreakAsText",

  markdownTokenName: "html",

  parseMarkdown: (token: MarkdownToken) => {
    const html = (token.text ?? token.raw ?? "").trim();
    if (token.block !== true || !LONE_BREAK_HTML.test(html)) return [];
    return { type: "paragraph", content: [{ type: "text", text: html }] };
  },
});
