import { artifactEpicIdFromLinkPath } from "@/markdown/links/artifact-link-path";
import { uuidReferencesIn } from "@/markdown/plugins/rehype-traycer-agent-references";

/** A link or a tag with both its ends. */
const WHOLE_LINK_OR_TAG = /\[[^\]]*\]\([^)]*\)|<\/?[a-z][^>]*>/giu;
/** Code between two rows of backticks of the same length. */
const WHOLE_CODE_SPAN = /(?<!`)(`+)(?!`).+?(?<!`)\1(?!`)/gu;
/** The link, the tag, the fence or the word a line ends in. */
const LAST_TOKEN =
  /(?<!\S)(?:\S*?(?:!?\[[^\]]*(?:\](?:\([^)]*)?)?|<\/?(?:[a-z][^>]*)?|~{3}.*)|\S+)$/iu;
/** As far as a word holds nothing that a path, an id or a tag starts with. */
const PLAIN_START = /^(?!\.)[^\d/\\:~[<]*/u;
/** The letters an id may start with, and the mark a picture does. */
const UNSURE_END = /(?:(?<![\p{L}\d-])[a-f-]+)?!*$/iu;
/** A picture, a diagram or a wireframe, which loads wherever it is drawn. */
const LOADS_WHERE_DRAWN =
  /!\[|<img\b|(?=```|~~~)(?<=^(?:[ \t>*+-]|\d+[.)])*)[`~]+[ \t]*(?:mermaid|wireframe)\b/imu;
const WORD = /[^\s<>"'`()[\]]+/gu;

/**
 * What of a text that is still being written stays as it is whatever follows:
 * a path, a link, a tag, a code span or an id at its end is left out until it
 * is whole, because markdown draws it as something else then. Of a longer text
 * it never returns less.
 */
export function settledText(markdown: string): string {
  const lineStart = markdown.lastIndexOf("\n") + 1;
  const code = blank(markdown.slice(lineStart), WHOLE_CODE_SPAN);
  const openCode = code.indexOf("`");
  const line = blank(
    openCode === -1 ? code : code.slice(0, openCode),
    WHOLE_LINK_OR_TAG,
  );
  const last = LAST_TOKEN.exec(line);
  if (last === null) return markdown.slice(0, lineStart + line.length);
  const plain = PLAIN_START.exec(last[0])?.[0] ?? "";
  return (
    markdown.slice(0, lineStart + last.index) + plain.replace(UNSURE_END, "")
  );
}

/**
 * Where a text first holds what the live chat has to draw from the start, or
 * -1: a part that loads, which would come and go again as that takes over, or
 * an id before the task is open, which names what it is drawn as.
 */
export function liveChatPartIndex(
  markdown: string,
  inOpenTask: boolean,
): number {
  const loads = markdown.search(LOADS_WHERE_DRAWN);
  const id = inOpenTask ? -1 : idReferenceIndex(markdown);
  return loads === -1 || id === -1 ? Math.max(loads, id) : Math.min(loads, id);
}

/**
 * Where a text first names an agent or a task by its id, or -1. An id inside a
 * link, a tag or an artifact's path is part of it.
 */
function idReferenceIndex(markdown: string): number {
  for (const word of blank(markdown, WHOLE_LINK_OR_TAG).matchAll(WORD)) {
    if (artifactEpicIdFromLinkPath(word[0]) !== null) continue;
    const ids = uuidReferencesIn(word[0]);
    if (ids.length > 0) return word.index + ids[0].index;
  }
  return -1;
}

function blank(text: string, spans: RegExp): string {
  return text.replace(spans, (span) => " ".repeat(span.length));
}
