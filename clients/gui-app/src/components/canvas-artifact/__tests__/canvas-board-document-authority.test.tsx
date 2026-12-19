/**
 * A board's document and the text its comment pins keep, across a change of
 * the reader its source is read through. A fenced reader (an indexed task's
 * content reader) stands for one authority: what was read under one is not
 * handed out under the next, though both name the same object. An unfenced
 * reader's bytes are its object's wherever they are read.
 */
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommentThreadWire } from "@traycer/protocol/host/epic/unary-schemas";
import type { SandboxSource } from "@/components/sandbox/sandbox-frame";
import { CanvasCommentPins } from "@/components/canvas-artifact/canvas-comments";
import { CanvasFrameRegistry } from "@/components/canvas-artifact/canvas-frame-registry";
import { useCanvasBoardDocument } from "@/components/canvas-artifact/use-canvas-board-document";
import { createAppQueryClient } from "@/lib/query-client";
import { canvasSourceAuthority } from "@/lib/query-keys/canvas-query-keys";
import {
  fenceArtifactReadSpan,
  type ArtifactReadSpan,
} from "@/lib/sandbox/artifact-serving/artifact-server";

const ARTIFACT_ID = "canvas-1";
const BOARD = "boards/a.html";
const SHA = "a".repeat(64);
const FIRST = "<p>one</p>";
const SECOND = "<p>two</p>";

const mocks = vi.hoisted(() => ({
  threads: null as ReadonlyArray<CommentThreadWire> | null,
  pinSources: [] as Array<string | null>,
}));

vi.mock("@/hooks/comments/use-frame-comments-enabled", () => ({
  useFrameCommentsEnabled: () => true,
}));
vi.mock("@/hooks/comments/use-frame-comment-threads", () => ({
  useFrameCommentThreads: () => mocks.threads,
}));
vi.mock("@/components/comments/use-ordered-frame-threads", () => ({
  useOrderedFrameThreads: () => [],
}));
// Where each pin lands needs real layout; what text the pins are drawn from
// is what is under test, so the pins record the `source` they are given.
vi.mock("@/components/comments/frame-comment-pins", () => ({
  FrameCommentPins: (props: { readonly source: string | null }) => {
    mocks.pinSources.push(props.source);
    return null;
  },
}));

const scope = {
  epicId: "epic-1",
  artifactId: ARTIFACT_ID,
  artifactTitle: "Canvas",
  artifactType: "canvas" as const,
  hostId: "host-1",
  viewTabId: "tab-1",
};

const boardThread: CommentThreadWire = {
  threadId: "thread-1",
  resolved: false,
  createdAt: 1,
  comments: [],
  data: {
    createdByUserId: "user-1",
    anchorKind: "element",
    elementId: "hero",
    artboard: BOARD,
  },
};

interface TestReader {
  readonly readSpan: ArtifactReadSpan;
  /** How many reads reached it. */
  readonly reads: () => number;
  /** Holds every read made from now until the returned `release`. */
  readonly hold: () => () => void;
}

/** A reader of `html` as the object `SHA`; fenced, it stands for an authority of its own. */
function readerOf(html: string, fenced: boolean): TestReader {
  const bytes = new TextEncoder().encode(html);
  let reads = 0;
  let gate: Promise<void> | null = null;
  const read: ArtifactReadSpan = async (_sha, offset, length, signal) => {
    reads += 1;
    const held = gate;
    if (held !== null)
      await new Promise<void>((resolve, reject) => {
        void held.then(resolve);
        signal.addEventListener(
          "abort",
          () => reject(new DOMException("aborted", "AbortError")),
          { once: true },
        );
      });
    return {
      bytes: bytes.slice(offset, offset + length),
      totalBytes: bytes.length,
      mediaType: "text/html",
    };
  };
  return {
    readSpan: fenced ? fenceArtifactReadSpan(read, () => true) : read,
    reads: () => reads,
    hold: () => {
      let release: () => void = () => undefined;
      gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      return () => {
        release();
        gate = null;
      };
    },
  };
}

/** The board's source, naming the object `SHA`, read through `reader`. */
function sourceOf(
  reader: TestReader,
): Extract<SandboxSource, { kind: "artifact" }> {
  return {
    kind: "artifact",
    artifactId: ARTIFACT_ID,
    treePath: "",
    entryPath: BOARD,
    manifest: {
      files: {
        [BOARD]: {
          sha256: SHA,
          byteLength: FIRST.length,
          mediaType: "text/html",
        },
      },
    },
    readSpan: reader.readSpan,
    resolveOutsideReference: () => null,
  };
}

let registry: CanvasFrameRegistry;

function BoardText() {
  const document = useCanvasBoardDocument(ARTIFACT_ID, BOARD, registry, true);
  return (
    <p data-testid="board">
      {document.data?.text ?? (document.isError ? "error" : "loading")}
    </p>
  );
}

function mountDocument(): void {
  render(
    <QueryClientProvider client={createAppQueryClient()}>
      <BoardText />
    </QueryClientProvider>,
  );
}

function showSource(source: SandboxSource): void {
  act(() => {
    registry.update(BOARD, { source });
  });
}

beforeEach(() => {
  registry = new CanvasFrameRegistry();
  mocks.threads = null;
  mocks.pinSources = [];
});

afterEach(() => {
  cleanup();
});

describe("useCanvasBoardDocument across a change of reader", () => {
  it("reads the same head afresh through a new fenced reader, and does not hand out the document read under the first", async () => {
    const first = readerOf(FIRST, true);
    const second = readerOf(SECOND, true);
    registry.update(BOARD, { source: sourceOf(first) });
    mountDocument();
    await screen.findByText(FIRST);

    showSource(sourceOf(second));

    await screen.findByText(SECOND);
    expect(second.reads()).toBe(1);
    expect(first.reads()).toBe(1);
  });

  it("ends with the new reader's document when the read in flight under the first is cancelled by the change", async () => {
    const first = readerOf(FIRST, true);
    const second = readerOf(SECOND, true);
    first.hold();
    registry.update(BOARD, { source: sourceOf(first) });
    mountDocument();
    await waitFor(() => {
      expect(first.reads()).toBe(1);
    });

    showSource(sourceOf(second));

    await screen.findByText(SECOND);
    expect(second.reads()).toBe(1);
  });

  it("keeps sharing one document between unfenced readers of the same object", async () => {
    const first = readerOf(FIRST, false);
    const second = readerOf(SECOND, false);
    registry.update(BOARD, { source: sourceOf(first) });
    mountDocument();
    await screen.findByText(FIRST);

    showSource(sourceOf(second));

    expect(screen.getByTestId("board").textContent).toBe(FIRST);
    expect(second.reads()).toBe(0);
  });
});

describe("<CanvasCommentPins /> across a change of reader", () => {
  function mountPins(): void {
    render(
      <QueryClientProvider client={createAppQueryClient()}>
        <CanvasCommentPins
          scope={scope}
          boardPath={BOARD}
          registry={registry}
        />
      </QueryClientProvider>,
    );
  }

  it("draws the pins from no text, not the first reader's, while the new reader's is read, and from the new reader's once it is", async () => {
    mocks.threads = [boardThread];
    const first = readerOf(FIRST, true);
    const second = readerOf(SECOND, true);
    registry.update(BOARD, { source: sourceOf(first) });
    mountPins();
    await waitFor(() => {
      expect(mocks.pinSources.at(-1)).toBe(FIRST);
    });

    const release = second.hold();
    showSource(sourceOf(second));
    await waitFor(() => {
      expect(second.reads()).toBe(1);
    });
    expect(mocks.pinSources.at(-1)).toBeNull();

    release();
    await waitFor(() => {
      expect(mocks.pinSources.at(-1)).toBe(SECOND);
    });
  });

  describe("text adopted in place", () => {
    const ADOPTED = "<p>adopted</p>";

    /** The board served at `SHA`, with `ADOPTED` as the text its document adopted under `source`. */
    function adoptedUnder(source: SandboxSource) {
      return {
        source,
        sha256: SHA,
        adoptedText: {
          sha256: SHA,
          text: ADOPTED,
          authority: canvasSourceAuthority(source),
        },
      };
    }

    it("is no longer the pins' or the index's text once the board is read through another reader, and is again the new reader's text once it loads", async () => {
      mocks.threads = [boardThread];
      const first = readerOf(FIRST, true);
      const second = readerOf(SECOND, true);
      registry.update(BOARD, adoptedUnder(sourceOf(first)));
      mountPins();
      await waitFor(() => {
        expect(mocks.pinSources.at(-1)).toBe(ADOPTED);
      });
      expect(registry.getAdoptedTexts().get(BOARD)).toBe(ADOPTED);

      const release = second.hold();
      act(() => {
        registry.update(BOARD, { source: sourceOf(second) });
      });
      await waitFor(() => {
        expect(second.reads()).toBe(1);
      });

      expect(mocks.pinSources.at(-1)).toBeNull();
      expect(registry.getAdoptedTexts().has(BOARD)).toBe(false);
      release();
      await waitFor(() => {
        expect(mocks.pinSources.at(-1)).toBe(SECOND);
      });
    });

    it("stays the text while the board is read through the same reader", async () => {
      mocks.threads = [boardThread];
      const first = readerOf(FIRST, true);
      registry.update(BOARD, adoptedUnder(sourceOf(first)));
      mountPins();
      await waitFor(() => {
        expect(mocks.pinSources.at(-1)).toBe(ADOPTED);
      });

      act(() => {
        registry.update(BOARD, {
          source: { ...sourceOf(first), resolveOutsideReference: () => null },
        });
      });

      expect(mocks.pinSources.at(-1)).toBe(ADOPTED);
      expect(registry.getAdoptedTexts().get(BOARD)).toBe(ADOPTED);
    });
  });

  it("keeps the pins' text through a change of source under one reader's authority", async () => {
    mocks.threads = [boardThread];
    const first = readerOf(FIRST, true);
    registry.update(BOARD, { source: sourceOf(first) });
    mountPins();
    await waitFor(() => {
      expect(mocks.pinSources.at(-1)).toBe(FIRST);
    });

    showSource({ ...sourceOf(first), resolveOutsideReference: () => null });

    expect(mocks.pinSources.at(-1)).toBe(FIRST);
  });
});
