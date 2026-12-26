import { createContext } from "react";
import { artifactEpicIdFromLinkPath } from "./links/artifact-link-path";
import { classifyHref } from "./links/classify-href";

export type TrailingArtifactPathKind = "bare" | "code";

/**
 * Identifies the single artifact path still arriving at the open end of a
 * streaming markdown body (`"bare:<written>"` or `"code:<written>"`), or `null`
 * when the body is not streaming or its final artifact path has already been
 * closed by syntax, punctuation, whitespace, or later text.
 *
 * Kept `null` on all other frames so trailing-path subscribers bail via
 * `Object.is(null, null)` while subsequent blocks stream and when streaming
 * finishes.
 */
export const UnfinishedArtifactTailContext = createContext<string | null>(null);

const MAX_ARTIFACT_TAIL_SCAN_CHARS = 4096;

export function isArtifactReferenceText(raw: string): boolean {
  if (!raw.includes("artifacts")) return false;
  const link = classifyHref(raw);
  return link.kind === "file" && artifactEpicIdFromLinkPath(link.path) !== null;
}

export function formatUnfinishedArtifactTail(
  kind: TrailingArtifactPathKind,
  written: string,
): string {
  return `${kind}:${written}`;
}

export function unfinishedArtifactTailOf(
  markdown: string,
  isStreaming: boolean,
): string | null {
  if (!isStreaming || markdown.length === 0) return null;
  const windowStart = Math.max(
    0,
    markdown.length - MAX_ARTIFACT_TAIL_SCAN_CHARS,
  );
  if (!markdown.includes("artifacts", windowStart)) return null;
  if (isInsideOpenCodeFence(markdown)) return null;

  const unclosedCode = unclosedInlineCodeTail(lastParagraphSlice(markdown));
  if (unclosedCode !== null) {
    return isArtifactReferenceText(unclosedCode)
      ? formatUnfinishedArtifactTail("code", unclosedCode)
      : null;
  }

  const tokenMatch = /([^\s<>"'`]+)$/u.exec(markdown);
  if (tokenMatch === null) return null;
  const token = tokenMatch[1];
  // Any non-dot trailing delimiter in `splitArtifactPaths`'s punctuation set
  // (or closing emphasis `*` / `~`) already ended the bare prose path. A
  // trailing `.` with no whitespace after it yet can still continue into a
  // file extension (`plan.` -> `plan.md`, `index.` -> `index.html`).
  if (/[,;!?)\]}*~]$/u.test(token)) return null;
  const withoutLeading = token.replace(/^[*_~([{]+/u, "");
  const candidate = withoutLeading.endsWith(".")
    ? withoutLeading.replace(/\.+$/u, "")
    : withoutLeading;
  if (candidate.length === 0 || !isArtifactReferenceText(candidate)) {
    return null;
  }
  return formatUnfinishedArtifactTail("bare", candidate);
}

function lastParagraphSlice(markdown: string): string {
  let start = 0;
  for (const match of markdown.matchAll(/\r?\n[\t ]*\r?\n/gu)) {
    start = match.index + match[0].length;
  }
  return markdown.slice(start);
}

function unclosedInlineCodeTail(paragraph: string): string | null {
  let openTickLength = 0;
  let contentStart = -1;
  for (const match of paragraph.matchAll(/`+/gu)) {
    const tickLength = match[0].length;
    if (openTickLength === 0) {
      openTickLength = tickLength;
      contentStart = match.index + tickLength;
    } else if (tickLength === openTickLength) {
      openTickLength = 0;
      contentStart = -1;
    }
  }
  if (openTickLength === 0 || contentStart < 0) return null;
  // Tailmark's `remend` trims trailing spaces before appending the synthetic
  // closing backticks, and CommonMark collapses internal line breaks to spaces.
  return paragraph
    .slice(contentStart)
    .replace(/\r?\n/gu, " ")
    .replace(/ +$/u, "");
}

function isInsideOpenCodeFence(text: string): boolean {
  let openMarker: string | null = null;
  let lineStart = 0;
  while (lineStart <= text.length) {
    const newlineIndex = text.indexOf("\n", lineStart);
    const lineEnd = newlineIndex === -1 ? text.length : newlineIndex;
    const rawLine = text.slice(lineStart, lineEnd);
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    const match = /^( {0,3})(`{3,}|~{3,})/u.exec(line);
    if (match !== null) {
      const indent = match[1];
      const fence = match[2];
      if (openMarker === null) {
        if (
          fence[0] !== "`" ||
          !line.slice(indent.length + fence.length).includes("`")
        ) {
          openMarker = fence;
        }
      } else if (
        fence[0] === openMarker[0] &&
        fence.length >= openMarker.length &&
        line.trimEnd() === `${indent}${fence}`
      ) {
        openMarker = null;
      }
    }
    if (newlineIndex === -1) break;
    lineStart = newlineIndex + 1;
  }
  return openMarker !== null;
}
