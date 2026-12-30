import type {
  CommentThreadStatusFilter,
  CommentsListThreadsResponse,
  CommentsSetThreadStatusResponse,
} from "@traycer/protocol/host/comments";
import type { CommentThreadWire } from "@traycer/protocol/host/epic/unary-schemas";
import { jsonContentToMarkdown } from "@traycer/protocol/common/json-content-serializer";

type FormatCommentsListThreadsXmlInput = {
  readonly response: CommentsListThreadsResponse;
  readonly platform: "POSIX" | "WINDOWS";
  readonly query: {
    readonly artifactPaths: readonly string[] | null;
    readonly status: CommentThreadStatusFilter;
  };
};

type XmlThread = {
  readonly thread: CommentThreadWire;
  readonly anchorStatus: "present" | "missing" | "unavailable";
  readonly anchorWarning: string | null;
};

export function formatCommentsListThreadsXml(
  input: FormatCommentsListThreadsXmlInput,
): string {
  const lines = ["<traycer_comments>"];
  const matchingThreadCount = input.response.artifacts.reduce(
    (count, artifact) => count + artifact.threads.length,
    0,
  );
  const hasArtifactWarnings = input.response.artifacts.some(
    (artifact) => artifact.warning !== null,
  );

  if (matchingThreadCount === 0 && !hasArtifactWarnings) {
    return emptyListMessage(input.query);
  }

  for (const artifact of input.response.artifacts) {
    lines.push(
      "",
      `<artifact ${[
        exactAttribute("path", artifact.artifactPath),
        attribute("kind", artifact.kind),
        attribute("title", artifact.title),
      ].join(" ")}>`,
    );
    if (artifact.warning !== null) {
      lines.push(`<warning>${escapeXmlText(artifact.warning)}</warning>`);
    }
    for (const thread of artifact.threads) {
      lines.push("", serializeThread(thread, input.platform));
    }
    lines.push("", "</artifact>");
  }

  lines.push("", "</traycer_comments>", "");
  return lines.join("\n");
}

export function formatCommentsSetThreadStatusResponse(
  response: CommentsSetThreadStatusResponse,
): string {
  const lines: string[] = [];
  lines.push(`Updated status for ${response.updated.length} threads.`);
  if (response.failed.length > 0) {
    lines.push(
      "",
      `Failed to update status for ${response.failed.length} threads:`,
    );
    for (const failure of response.failed) {
      lines.push(
        `- ${failure.artifactPath} ${failure.threadId}: ${failure.reason}`,
      );
    }
  }
  return lines.join("\n");
}

function emptyListMessage(
  query: FormatCommentsListThreadsXmlInput["query"],
): string {
  const comments =
    query.status === "all" ? "comments" : `${query.status} comments`;
  const scope =
    query.artifactPaths === null ? "the task" : "the selected artifacts";
  return `No ${comments} found in ${scope}.`;
}

function serializeThread(
  input: XmlThread,
  platform: "POSIX" | "WINDOWS",
): string {
  const { thread } = input;
  const author = authorAttribute(
    thread.data.createdByHandle ?? null,
    thread.data.createdByUserId,
  );
  const attrs = [
    attribute("id", thread.threadId),
    author,
    attribute("created_at", isoTimestamp(thread.createdAt)),
    attribute("status", thread.resolved ? "resolved" : "open"),
  ]
    .filter((value): value is string => value !== null)
    .join(" ");
  const lines = [`<thread ${attrs}>`];
  const quotedText = thread.data.quotedText?.trim() ?? "";

  const canvasPoint = canvasPointAttributes(thread.data);
  if (canvasPoint !== null) lines.push(`<canvas_point ${canvasPoint}/>`);

  if (quotedText.length > 0) {
    const quotedSectionAttrs = [
      attribute("anchor", input.anchorStatus),
      input.anchorWarning === null
        ? null
        : attribute("reason", input.anchorWarning),
    ].filter((value): value is string => value !== null);
    lines.push(
      `<quoted_section ${quotedSectionAttrs.join(" ")}>${escapeXmlText(quotedText)}</quoted_section>`,
    );
  }

  thread.comments.forEach((comment, index) => {
    const commentAuthor = authorAttribute(
      comment.author.fallbackHandle,
      comment.author.userId,
    );
    const commentAttrs = [
      attribute("id", comment.commentId),
      attribute("n", String(index + 1)),
      commentAuthor,
      attribute("created_at", isoTimestamp(comment.createdAt)),
      comment.updatedAt === null
        ? null
        : attribute("edited_at", isoTimestamp(comment.updatedAt)),
    ].filter((value): value is string => value !== null);
    const body = jsonContentToMarkdown(comment.content, {
      mentionFormat: "user",
      platform,
    });

    lines.push(
      `<comment ${commentAttrs.join(" ")}>`,
      escapeXmlText(body),
      "</comment>",
    );
  });

  lines.push("</thread>");
  return lines.join("\n");
}

/**
 * What a comment on the canvas itself points at: a spot, by its page and
 * canvas-space coordinates or by its board and the offset from the board's top
 * left corner, or an item drawn there, by its key under `notes` alone. The spot
 * clicked on an item or a board is wrong as soon as that moves.
 */
function canvasPointAttributes({
  anchorKind,
  board,
  boardX,
  boardY,
  noteId,
  page,
  x,
  y,
}: CommentThreadWire["data"]): string | null {
  if (anchorKind !== "canvas-point") return null;
  if (noteId !== undefined) return exactAttribute("note", noteId);
  if (board !== undefined && boardX !== undefined && boardY !== undefined)
    return [
      exactAttribute("board", board),
      attribute("x", String(Math.round(boardX))),
      attribute("y", String(Math.round(boardY))),
    ].join(" ");
  if (page === undefined || x === undefined || y === undefined) return null;
  return [
    exactAttribute("page", page),
    attribute("x", String(Math.round(x))),
    attribute("y", String(Math.round(y))),
  ].join(" ");
}

// Legacy comments were persisted before author handles were guaranteed at
// write time; fall back to the stable user id (as `user_id=`, mirroring what
// the GUI shows) so the model always gets an attribution signal instead of an
// anonymous comment.
function authorAttribute(
  providerHandle: string | null,
  userId: string,
): string | null {
  const trimmedHandle = providerHandle?.trim() ?? "";
  if (trimmedHandle.length > 0) {
    return attribute("author", trimmedHandle);
  }
  const trimmedUserId = userId.trim();
  return trimmedUserId.length > 0 ? attribute("user_id", trimmedUserId) : null;
}

function attribute(name: string, value: string): string {
  return `${name}="${escapeXmlAttribute(value)}"`;
}

/**
 * What the reader looks something up by, which can be any string: an artifact's
 * path, or a key of `canvas.json`. One that XML cannot carry is given as its
 * JSON string, under a `_json` name: a stand-in character would look like the
 * value and match nothing.
 */
function exactAttribute(name: string, value: string): string {
  if (value.search(NOT_IN_XML) === -1) return attribute(name, value);
  const json = JSON.stringify(value).replace(
    NOT_IN_XML,
    (character) =>
      `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
  return attribute(`${name}_json`, json);
}

function isoTimestamp(value: number): string {
  return new Date(value).toISOString();
}

/** What an XML document cannot hold, written out or as a reference. */
const NOT_IN_XML =
  /[^\t\n\r\u{20}-\u{D7FF}\u{E000}-\u{FFFD}\u{10000}-\u{10FFFF}]/gu;

function escapeXmlText(value: string): string {
  return value
    .replace(NOT_IN_XML, "\uFFFD")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escapeXmlAttribute(value: string): string {
  return (
    escapeXmlText(value)
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&apos;")
      // A reader turns these into spaces unless they are references.
      .replace(/[\t\n\r]/g, (space) => `&#${space.charCodeAt(0)};`)
  );
}
