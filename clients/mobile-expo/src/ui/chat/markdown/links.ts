import { classifyHref } from "@/markdown/links/classify-href";
import type { MarkdownHost } from "./host";

export interface OpenableLink {
  readonly open: () => void;
  /** The address of a page, which can be copied and shared. */
  readonly url: string | null;
}

/** `name.ts:12` has the form of a scheme and a path, but names a line. */
const FILE_LINE = /^[\w.-]+\.[a-z\d]+:\d+(?::\d+)?$/i;

/**
 * What a tap on `href` does here, or `null` when nothing may open it, such as
 * a `javascript:` address. Every link and linked picture goes through this.
 */
export function openable(
  href: string,
  host: MarkdownHost,
): OpenableLink | null {
  const link = classifyHref(FILE_LINE.test(href) ? "./" + href : href);
  if (link.kind === "external")
    return { url: link.url, open: () => host.openLink(link.url) };
  const { openFile } = host;
  return link.kind === "file" && openFile
    ? { url: null, open: () => openFile(link.path, link.line) }
    : null;
}
