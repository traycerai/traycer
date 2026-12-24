import type { QueryClient } from "@tanstack/react-query";
import {
  parseHtmlSource,
  type HtmlElement,
  type HtmlSourceDocument,
} from "@traycer/html-source";
import {
  EPIC_READ_ARTIFACT_OBJECT_RANGE_MAX_BYTES,
  EPIC_READ_ARTIFACT_OBJECT_TEXT_MAX_BYTES,
} from "@traycer/protocol/host/epic/artifact-objects";
import type { SandboxSource } from "@/components/sandbox/sandbox-frame";
import { canvasQueryKeys } from "@/lib/query-keys/canvas-query-keys";
import { savedTid } from "@/lib/comments/board-file-order";
import type { CanvasElement } from "@/lib/sandbox/canvas-bridge";
import {
  adoptedTextAt,
  type CanvasSelectionFrame,
} from "./canvas-frame-registry";
import type { CanvasSelection } from "./canvas-selection-store";

export interface CanvasBoardDocument {
  readonly sha256: string;
  readonly text: string;
  readonly parsed: HtmlSourceDocument;
}
export async function readCanvasBoardDocument(
  source: SandboxSource,
  signal: AbortSignal,
): Promise<CanvasBoardDocument> {
  if (
    source.kind !== "artifact" ||
    !Object.hasOwn(source.manifest.files, source.entryPath)
  )
    throw new Error("This artboard is unavailable.");
  const entry = source.manifest.files[source.entryPath];
  if (entry.byteLength > EPIC_READ_ARTIFACT_OBJECT_TEXT_MAX_BYTES)
    throw new Error("This artboard is too large to edit here.");
  const bytes = new Uint8Array(entry.byteLength);
  let offset = 0;
  while (offset < bytes.length) {
    signal.throwIfAborted();
    const result = await source.readSpan(
      entry.sha256,
      offset,
      Math.min(
        bytes.length - offset,
        EPIC_READ_ARTIFACT_OBJECT_RANGE_MAX_BYTES,
      ),
      signal,
    );
    if ("unavailable" in result)
      throw new Error("This artboard is unavailable.");
    if (
      result.totalBytes !== bytes.length ||
      result.bytes.length === 0 ||
      result.bytes.length > bytes.length - offset
    )
      throw new Error("The artboard could not be read. Try again.");
    bytes.set(result.bytes, offset);
    offset += result.bytes.length;
  }
  signal.throwIfAborted();
  // Preserve a leading BOM: markers are offsets into the original decoded file.
  const text = new TextDecoder("utf-8", {
    fatal: true,
    ignoreBOM: true,
  }).decode(bytes);
  return { sha256: entry.sha256, text, parsed: parseHtmlSource(text) };
}

type BoardTextFrame = Pick<CanvasSelectionFrame, "adoptedText" | "source">;

function boardSourceKey(
  { artifactId, boardPath, servedSha256 }: CanvasSelection,
  source: SandboxSource,
) {
  return canvasQueryKeys.source(artifactId, boardPath, servedSha256, source);
}

/** The text {@link readBoardText} answers, when it needs no reading. */
export function loadedBoardText(
  queryClient: QueryClient,
  selection: CanvasSelection,
  frame: BoardTextFrame,
): string | null {
  const adopted = adoptedTextAt(frame, selection.servedSha256);
  if (adopted !== null) return adopted;
  const { source } = frame;
  if (source === null) return null;
  return (
    queryClient.getQueryData<CanvasBoardDocument>(
      boardSourceKey(selection, source),
    )?.text ?? null
  );
}

/**
 * The board's text as the selection's revision has it: what a frame adopted in
 * place, else its file. Throws when no frame has that revision.
 */
export async function readBoardText(
  queryClient: QueryClient,
  selection: CanvasSelection,
  frames: readonly BoardTextFrame[],
): Promise<string> {
  for (const frame of frames) {
    const adopted = adoptedTextAt(frame, selection.servedSha256);
    if (adopted !== null) return adopted;
    const { source } = frame;
    if (
      source?.kind !== "artifact" ||
      source.manifest.files[source.entryPath]?.sha256 !== selection.servedSha256
    )
      continue;
    const document = await queryClient.fetchQuery({
      queryKey: boardSourceKey(selection, source),
      staleTime: Infinity,
      retry: false,
      queryFn: ({ signal }) => readCanvasBoardDocument(source, signal),
    });
    return document.text;
  }
  throw new Error("The page changed. Select the text again.");
}

/** The hash a board's file has with this text. */
export async function boardTextSha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

export function canvasSourceElement(
  document: CanvasBoardDocument,
  element: CanvasElement,
): HtmlElement | null {
  if (element.generated) return null;
  const tid = savedTid(element.tid);
  const matches = document.parsed.elements.filter((candidate) =>
    tid !== null
      ? candidate.effectiveTid === tid
      : candidate.startTag?.start === element.marker &&
        candidate.tagName === element.tagName,
  );
  return matches.length === 1 && matches[0].isUniqueSource ? matches[0] : null;
}
export interface CanvasTextDraftTarget {
  readonly text: string;
  readonly textNodeIndex: number | null;
}
export function canvasTextDraftTarget(
  element: HtmlElement,
): CanvasTextDraftTarget | null {
  if (element.isRawText || element.isVoid || element.endTag === null)
    return null;
  const textNodes = element.children.filter((child) => child.kind === "text");
  if (element.children.every((child) => child.kind === "text"))
    return {
      text: textNodes.map((child) => child.value).join(""),
      textNodeIndex: null,
    };
  // Only one direct literal text node can be edited without replacing siblings.
  if (textNodes.length === 1)
    return { text: textNodes[0].value, textNodeIndex: 0 };
  return null;
}
