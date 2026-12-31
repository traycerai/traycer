// A stand-in host that saves a retyped text for real. It runs in vitest and in
// the browser fixtures, so it imports nothing that needs a test runner.
import {
  insertTid,
  locateElement,
  setTextNode,
  type ElementLocator,
} from "@traycer/html-source";
import type {
  EpicEditArtboardRequest,
  EpicEditArtboardResponse,
} from "@traycer/protocol/host/epic/artboard-edit";
import { webCryptoSha256Hex } from "@traycer-clients/shared/cloud-chat/bytes";

export interface SourceSplice {
  readonly start: number;
  readonly end: number;
  readonly replacement: string;
}

/** A board's file and the hash the host knows it by. */
export interface HostBoard {
  readonly text: string;
  readonly sha256: string;
}

export function sha256Of(text: string): Promise<string> {
  return webCryptoSha256Hex(new TextEncoder().encode(text));
}

/** `text` with the splices applied, as the host writes the file. */
export function splicedText(
  text: string,
  splices: readonly SourceSplice[],
): string {
  return splices
    .toSorted((a, b) => b.start - a.start)
    .reduce(
      (current, { start, end, replacement }) =>
        current.slice(0, start) + replacement + current.slice(end),
      text,
    );
}

function refused(
  board: HostBoard,
  reason: "stale" | "not-found" | "text-mismatch" | "text-node-not-found",
): { board: HostBoard; response: EpicEditArtboardResponse } {
  return {
    board,
    response: {
      ok: false,
      reason,
      detail: "The artboard changed. Select the element again and retry.",
    },
  };
}

/**
 * Saves one `set-text-node` edit as the host does: an element without an id
 * gets `newTid`, and a position in a version that is not the file's is refused.
 */
export async function answerTextEdit(
  board: HostBoard,
  request: EpicEditArtboardRequest,
  newTid: string,
): Promise<{ board: HostBoard; response: EpicEditArtboardResponse }> {
  const { edit, fallbackTid } = request;
  if (edit.kind !== "set-text-node")
    throw new Error(`the stand-in host cannot save ${edit.kind}`);
  let locator: ElementLocator = request.locator;
  if (request.servedSha256 !== board.sha256 && locator.kind === "position") {
    if (fallbackTid === null) return refused(board, "stale");
    locator = { kind: "tid", tid: fallbackTid };
  }
  const located = locateElement(board.text, locator);
  if (!located.ok) return refused(board, "not-found");
  const node = located.element.children
    .filter((child) => child.kind === "text")
    .at(edit.index);
  if (node === undefined) return refused(board, "text-node-not-found");
  // A file that has the new text already is no mismatch, and stays as it is.
  const isWritten = node.value === edit.text;
  if (!isWritten && node.value !== edit.expectedText)
    return refused(board, "text-mismatch");
  const changed = setTextNode(board.text, locator, edit.index, edit.text);
  if (!changed.ok) return refused(board, "not-found");
  const splices: SourceSplice[] = isWritten ? [] : [...changed.splices];
  const tid = located.element.effectiveTid ?? newTid;
  if (located.element.effectiveTid === null) {
    const inserted = insertTid(board.text, locator, newTid);
    if (!inserted.ok) return refused(board, "not-found");
    splices.push(...inserted.splices);
  }
  splices.sort((a, b) => a.start - b.start);
  const text = splicedText(board.text, splices);
  const sha256 = await sha256Of(text);
  return {
    board: { text, sha256 },
    response: { ok: true, tid, sha256After: sha256, splices },
  };
}
