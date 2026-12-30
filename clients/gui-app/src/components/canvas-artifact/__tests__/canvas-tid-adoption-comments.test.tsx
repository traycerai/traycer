/**
 * Integrated tests for `adoptInsertedTid` -> `CanvasFrameRegistry` ->
 * `CanvasCommentIndex` / `CanvasCommentPins`: all three production modules run
 * together against real `insertTid` splices and `crypto.subtle` SHA-256 checks;
 * only the thread feed, popover shell, and pin layout layer are faked.
 */
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { useContext, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { insertTid, type HtmlSource } from "@traycer/html-source";
import type { CommentThreadWire } from "@traycer/protocol/host/epic/unary-schemas";
import type { AnchoredDraftTidInsertion } from "@/components/comments/anchored-draft-popover";
import type { SandboxSource } from "@/components/sandbox/sandbox-frame";
import { clearCommentEditorRegistryForTests } from "@/lib/comments/comment-editor-registry";
import { createAppQueryClient } from "@/lib/query-client";
import { useAnchorPositionsStore } from "@/stores/comments/anchor-positions-store";
import { useCommentThreadsStore } from "@/stores/comments/comment-threads-store";
import type { CanvasFrameEvents } from "../canvas-frame";
import type { CanvasCommentView } from "../canvas-frame-registry";
import { CanvasSelectionProvider } from "../canvas-selection-provider";
import { useCanvasSelectionStore } from "../canvas-selection-store";
import { CanvasFrameEventsContext } from "../canvas-surface-context";
import { disposeBridges, realBridge } from "./canvas-edit-test-support";
import { STILL_COMMENT_SURFACE } from "@/components/comments/test-support/still-comment-surface";

const EPIC_ID = "epic-1";
const ARTIFACT_ID = "canvas-1";
const BOARD = "boards/a.html";
const EXISTING_THREAD_ID = "thread-existing";
const NEW_THREAD_ID = "thread-new";
const NEW_TID = "comment-1";
const V1_HTML = `<main><p data-tid="existing">Old</p><p>New</p></main>`;

const mocks = vi.hoisted(() => ({
  threads: [] as readonly CommentThreadWire[],
  onTidInserted: null as
    | ((insertion: AnchoredDraftTidInsertion) => Promise<void>)
    | null,
  pinsSource: null as string | null,
}));

vi.mock("@/hooks/comments/use-frame-comments-enabled", () => ({
  useFrameCommentsEnabled: () => true,
}));
vi.mock("@/hooks/comments/use-frame-comment-threads", () => ({
  useFrameCommentThreads: () => mocks.threads,
}));
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));
vi.mock("@/components/comments/anchored-draft-popover", () => ({
  AnchoredDraftPopover: (props: {
    readonly onTidInserted: (
      insertion: AnchoredDraftTidInsertion,
    ) => Promise<void>;
  }) => {
    mocks.onTidInserted = props.onTidInserted;
    return null;
  },
}));
vi.mock("@/components/comments/frame-comment-pins", () => ({
  FrameCommentPins: (props: { readonly source: HtmlSource | null }) => {
    mocks.pinsSource = props.source?.text ?? null;
    return null;
  },
}));

function threadOn(threadId: string, elementId: string): CommentThreadWire {
  return {
    threadId,
    resolved: false,
    createdAt: 1,
    comments: [],
    data: {
      createdByUserId: "user-1",
      anchorKind: "element",
      artboard: BOARD,
      elementId,
    },
  };
}

const existingThread = threadOn(EXISTING_THREAD_ID, "existing");
const newThread = threadOn(NEW_THREAD_ID, NEW_TID);

async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

function boardSource(html: string, sha256: string): SandboxSource {
  const bytes = new TextEncoder().encode(html);
  return {
    kind: "artifact",
    artifactId: ARTIFACT_ID,
    treePath: "",
    entryPath: BOARD,
    manifest: {
      files: {
        [BOARD]: {
          sha256,
          byteLength: bytes.length,
          mediaType: "text/html",
        },
      },
    },
    readSpan: (_sha, offset, length, signal) => {
      signal.throwIfAborted();
      return Promise.resolve({
        bytes: bytes.slice(offset, offset + length),
        totalBytes: bytes.length,
        mediaType: "text/html",
      });
    },
    resolveOutsideReference: () => null,
  };
}

function commentView(source: SandboxSource): CanvasCommentView {
  return {
    tool: "select",
    play: false,
    playedBoard: null,
    commenting: false,
    setCommenting: () => undefined,
    outlinesSelection: true,
    order: [BOARD],
    drawn: { pages: [""], boards: [BOARD] },
    sourceForBoard: (path) => (path === BOARD ? source : null),
    revealBoard: () => true,
    notePages: new Map(),
    placedBoards: new Map(),
    placedOn: () => ({ notes: new Map(), boards: new Map() }),
    revealCanvasPin: () => true,
    clearNodeSelection: () => undefined,
  };
}

function anchorPosition(threadId: string): number | undefined {
  const mapByKey = useAnchorPositionsStore.getState().mapByKey;
  const key = `${EPIC_ID}::${ARTIFACT_ID}`;
  return Object.hasOwn(mapByKey, key)
    ? mapByKey[key].positions.get(threadId)
    : undefined;
}

interface MountedAdoptionSurface {
  readonly shaBefore: string;
  readonly shaAfter: string;
  readonly v2Html: string;
  readonly adopt: (sha256After: string) => Promise<void>;
  readonly setThreads: (next: readonly CommentThreadWire[]) => void;
  readonly setServedSha: (sha256: string) => void;
  readonly dispose: () => void;
}

async function mountSurface(): Promise<MountedAdoptionSurface> {
  const marker = V1_HTML.indexOf("<p>New</p>");
  const edited = insertTid(
    V1_HTML,
    { kind: "position", startTagOffset: marker, tagName: "p" },
    NEW_TID,
  );
  if (!edited.ok) throw new Error("insertTid failed on fixture html");
  const v2Html = edited.text;
  const shaBefore = await sha256Hex(V1_HTML);
  const shaAfter = await sha256Hex(v2Html);
  const v1Source = boardSource(V1_HTML, shaBefore);

  mocks.threads = [existingThread];
  const queryClient = createAppQueryClient();
  let capturedEvents: CanvasFrameEvents | null = null;

  function Harness(): ReactNode {
    const events = useContext(CanvasFrameEventsContext);
    capturedEvents = events;
    return (
      <>
        {events?.renderOverlay?.(BOARD, false) ?? null}
        {events?.renderCommentDraft?.(STILL_COMMENT_SURFACE) ?? null}
      </>
    );
  }

  const renderTree = () => (
    <QueryClientProvider client={queryClient}>
      <CanvasSelectionProvider
        epicId={EPIC_ID}
        artifactId={ARTIFACT_ID}
        artifactTitle="Canvas"
        artifactType="canvas"
        hostId="host-1"
        viewTabId="tab-1"
        draftOwner="tile-1"
      >
        <Harness />
      </CanvasSelectionProvider>
    </QueryClientProvider>
  );

  const rendered = render(renderTree());
  const events = (): CanvasFrameEvents => {
    if (capturedEvents === null) throw new Error("events not captured");
    return capturedEvents;
  };
  const host = realBridge();
  vi.spyOn(host, "stampTid").mockResolvedValue(true);
  vi.spyOn(host, "shiftMarkers").mockResolvedValue(true);

  act(() => {
    events().onBridge(BOARD, host);
    events().onSource?.(BOARD, v1Source);
    events().onServedSource?.(BOARD, shaBefore);
    events().onCanvasView?.(commentView(v1Source));
  });

  await waitFor(() => {
    expect(anchorPosition(EXISTING_THREAD_ID)).toBe(
      V1_HTML.indexOf('<p data-tid="existing">'),
    );
    expect(mocks.pinsSource).toBe(V1_HTML);
  });

  return {
    shaBefore,
    shaAfter,
    v2Html,
    adopt: async (sha256After) => {
      const onTidInserted = mocks.onTidInserted;
      if (onTidInserted === null) throw new Error("onTidInserted not captured");
      await act(async () => {
        await onTidInserted({
          boardPath: BOARD,
          marker,
          tagName: "p",
          tid: NEW_TID,
          sha256Before: shaBefore,
          sha256After,
          splices: edited.splices,
        });
      });
    },
    setThreads: (next) => {
      mocks.threads = next;
      rendered.rerender(renderTree());
    },
    setServedSha: (sha256) => {
      act(() => events().onServedSource?.(BOARD, sha256));
    },
    dispose: () => {
      queryClient.clear();
    },
  };
}

beforeEach(() => {
  mocks.threads = [];
  mocks.onTidInserted = null;
  mocks.pinsSource = null;
  useAnchorPositionsStore.setState({ mapByKey: {} });
  useCommentThreadsStore.setState({ activeByEpicId: {} });
  useCanvasSelectionStore.getState().clear();
});

afterEach(() => {
  cleanup();
  disposeBridges();
  clearCommentEditorRegistryForTests();
  useAnchorPositionsStore.setState({ mapByKey: {} });
  useCommentThreadsStore.setState({ activeByEpicId: {} });
  useCanvasSelectionStore.getState().clear();
});

describe("adopted board text after in-place tid insertion", () => {
  it("anchors the new thread in the comment list while the edited file is still unreported", async () => {
    const surface = await mountSurface();
    try {
      await surface.adopt(surface.shaAfter);
      surface.setThreads([existingThread, newThread]);

      expect(anchorPosition(NEW_THREAD_ID)).toBe(
        surface.v2Html.indexOf(`<p data-tid="${NEW_TID}">`),
      );
      expect(anchorPosition(EXISTING_THREAD_ID)).toBe(
        surface.v2Html.indexOf('<p data-tid="existing">'),
      );
      expect(mocks.pinsSource).toBe(surface.v2Html);
    } finally {
      surface.dispose();
    }
  });

  it("refuses adopted text whose hash does not match and falls back to the last board text", async () => {
    const surface = await mountSurface();
    try {
      await surface.adopt("f".repeat(64));
      surface.setThreads([existingThread, newThread]);

      expect(anchorPosition(NEW_THREAD_ID)).toBeUndefined();
      expect(anchorPosition(EXISTING_THREAD_ID)).toBe(
        V1_HTML.indexOf('<p data-tid="existing">'),
      );
      expect(mocks.pinsSource).toBe(V1_HTML);
    } finally {
      surface.dispose();
    }
  });

  it("ignores stale adopted text once the board's served hash moves on", async () => {
    const surface = await mountSurface();
    try {
      await surface.adopt(surface.shaAfter);
      surface.setThreads([existingThread, newThread]);
      expect(anchorPosition(NEW_THREAD_ID)).toBe(
        surface.v2Html.indexOf(`<p data-tid="${NEW_TID}">`),
      );
      expect(mocks.pinsSource).toBe(surface.v2Html);

      surface.setServedSha("e".repeat(64));

      expect(anchorPosition(NEW_THREAD_ID)).toBeUndefined();
      expect(anchorPosition(EXISTING_THREAD_ID)).toBe(
        V1_HTML.indexOf('<p data-tid="existing">'),
      );
      expect(mocks.pinsSource).toBe(V1_HTML);
    } finally {
      surface.dispose();
    }
  });
});
