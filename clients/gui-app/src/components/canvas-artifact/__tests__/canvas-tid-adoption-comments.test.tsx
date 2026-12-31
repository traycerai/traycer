/**
 * `CanvasSelectionProvider`, `CanvasCommentIndex` and `CanvasCommentPins` run
 * together over one board: an id adopted in place, checked against real
 * `insertTid` splices and `crypto.subtle` SHA-256, and a thread opened beside a
 * comment being written. Only the thread feed, popover shell and pin layout
 * layer are faked.
 */
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { useContext, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { insertTid, type HtmlSource } from "@traycer/html-source";
import type { CommentThreadWire } from "@traycer/protocol/host/epic/unary-schemas";
import type { AnchoredDraftTidInsertion } from "@/components/comments/anchored-draft-popover";
import { createDeferred } from "@/components/comments/__tests__/comment-submit-test-support";
import { TileFindContext } from "@/components/epic-canvas/tile-find/tile-find-adapter-context";
import { PaneSurfaceActivityContext } from "@/components/epic-tabs/pane-visibility-context";
import { showTiles } from "@/lib/comments/__tests__/comment-tile-test-support";
import { openCommentThread } from "@/lib/comments/open-comment-thread";
import type { SandboxBridgeHost } from "@/lib/sandbox/bridge-host";
import type { CanvasElement } from "@/lib/sandbox/canvas-bridge";
import { useAnchoredDraftStore } from "@/stores/comments/anchored-draft-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import type { SandboxSource } from "@/components/sandbox/sandbox-frame";
import {
  clearCommentEditorRegistryForTests,
  requestAttachedCommentReveal,
} from "@/lib/comments/comment-editor-registry";
import { createAppQueryClient } from "@/lib/query-client";
import { useAnchorPositionsStore } from "@/stores/comments/anchor-positions-store";
import { useCommentThreadsStore } from "@/stores/comments/comment-threads-store";
import type { CanvasFrameEvents } from "../canvas-frame";
import type { CanvasCommentView } from "../canvas-frame-registry";
import { CanvasSelectionProvider } from "../canvas-selection-provider";
import { useCanvasSelectionStore } from "../canvas-selection-store";
import { CanvasFrameEventsContext } from "../canvas-surface-context";
import {
  attachedElement,
  canvasElement,
  disposeBridges,
  placeInView,
  realBridge,
  textSelection,
} from "./canvas-edit-test-support";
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
    page: null,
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
  readonly host: SandboxBridgeHost;
  readonly events: () => CanvasFrameEvents;
  readonly source: SandboxSource;
  /** The pane is left, and come back to. */
  readonly returnToPane: () => void;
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

  let paneFocused = true;
  showTiles("tab-1", ["tile-1"], "tile-1");
  const renderTree = () => (
    <PaneSurfaceActivityContext value={{ visible: true, focused: paneFocused }}>
      <QueryClientProvider client={queryClient}>
        <TileFindContext
          value={{
            tileInstanceId: "tile-1",
            registerAdapter: () => () => undefined,
          }}
        >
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
        </TileFindContext>
      </QueryClientProvider>
    </PaneSurfaceActivityContext>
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
    host,
    events,
    source: v1Source,
    returnToPane: () => {
      for (const focused of [false, true]) {
        paneFocused = focused;
        rendered.rerender(renderTree());
      }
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
  useAnchoredDraftStore.setState({ byEpicId: {} });
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useLeftPanelStore.setState(useLeftPanelStore.getInitialState(), true);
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

describe("the outline of a comment being written, with a thread or an attached comment opened in the tile", () => {
  const selectedTid = (): string | null | undefined =>
    useCanvasSelectionStore.getState().selection?.element.tid;

  /** A comment being written on the element "drafted". */
  async function writing(commenting: boolean): Promise<MountedAdoptionSurface> {
    const surface = await mountSurface();
    const { host, events, source, shaBefore } = surface;
    vi.spyOn(host, "status", "get").mockReturnValue("ready");
    const place = placeInView(canvasElement({}).box);
    vi.spyOn(host, "elementPlace").mockResolvedValue(place);
    vi.spyOn(host, "watchElementPlace").mockResolvedValue(place);
    vi.spyOn(host, "revealElement").mockResolvedValue(true);
    act(() => {
      events().onStatus(BOARD, "ready");
      events().onFrame?.(BOARD, document.createElement("iframe"));
      events().onCanvasView?.({ ...commentView(source), commenting });
    });
    act(() =>
      useAnchoredDraftStore.getState().setDraft(EPIC_ID, {
        draftId: "draft-1",
        tileId: "tile-1",
        artifactId: ARTIFACT_ID,
        artifactType: "canvas",
        anchor: {
          kind: "element",
          artboard: BOARD,
          elementId: "drafted",
          label: "p",
        },
        quotedText: "",
        rect: canvasElement({}).box,
        selection: {
          ...textSelection(null, { tid: "drafted" }),
          artifactId: ARTIFACT_ID,
          boardPath: BOARD,
          servedSha256: shaBefore,
        },
        retargeted: false,
      }),
    );
    await waitFor(() => expect(selectedTid()).toBe("drafted"));
    return surface;
  }

  function open(threadId: string): void {
    act(() =>
      openCommentThread(
        {
          epicId: EPIC_ID,
          artifactId: ARTIFACT_ID,
          viewTabId: "tab-1",
          tileInstanceId: "tile-1",
          usesModal: false,
        },
        threadId,
      ),
    );
  }

  // Its element is in view by then, and whatever is selected first stays.
  it("stays off while the thread's page has yet to describe its element, which ends up selected", async () => {
    const surface = await writing(true);
    const described = createDeferred<CanvasElement | null>();
    const describe = vi
      .spyOn(surface.host, "describeElement")
      .mockReturnValue(described.promise);
    open(EXISTING_THREAD_ID);
    await waitFor(() => expect(describe).toHaveBeenCalled());

    surface.returnToPane();
    expect(selectedTid()).toBeUndefined();
    await act(async () => {
      described.resolve(canvasElement({ tid: "existing" }));
      await described.promise;
    });

    expect(selectedTid()).toBe("existing");
    surface.dispose();
  });

  // A comment's chip has its element outlined outside comment mode too.
  it("stays off after an attached comment is pressed until its element is described, which ends up selected", async () => {
    const surface = await writing(false);
    const attached = canvasElement({ tid: "existing" });
    const described = createDeferred<CanvasElement | null>();
    // Asked once to find the element, and again to select what was found.
    const describe = vi
      .spyOn(surface.host, "describeElement")
      .mockResolvedValueOnce(attached)
      .mockReturnValue(described.promise);
    act(() =>
      requestAttachedCommentReveal(
        {
          epicId: EPIC_ID,
          artifactId: ARTIFACT_ID,
          viewTabId: "tab-1",
          tileInstanceId: "tile-1",
        },
        {
          boardPath: BOARD,
          element: attachedElement({ tid: "existing" }),
          servedSha256: null,
        },
      ),
    );
    await waitFor(() => expect(describe).toHaveBeenCalledTimes(2));

    surface.returnToPane();
    expect(selectedTid()).toBeUndefined();
    await act(async () => {
      described.resolve(attached);
      await described.promise;
    });

    expect(selectedTid()).toBe("existing");
    surface.dispose();
  });

  // Outside comment mode the thread's page selects nothing.
  it("comes back outside comment mode while the thread's page has yet to show its element", async () => {
    const surface = await writing(false);
    const shown = createDeferred<boolean>();
    const reveal = vi
      .spyOn(surface.host, "revealElement")
      .mockReturnValue(shown.promise);
    open(EXISTING_THREAD_ID);
    await waitFor(() => expect(reveal).toHaveBeenCalled());

    surface.returnToPane();

    expect(selectedTid()).toBe("drafted");
    surface.dispose();
  });

  // Nothing of theirs is selected on a page, so nothing is waited for.
  it.each([
    {
      where: "a spot of the canvas",
      data: { anchorKind: "canvas-point", page: "", x: 0, y: 0 },
    },
    { where: "the whole canvas", data: { anchorKind: "artifact" } },
  ] as const)("comes back with a thread on $where open", async ({ data }) => {
    const surface = await writing(true);
    surface.setThreads([
      { ...existingThread, data: { createdByUserId: "user-1", ...data } },
    ]);
    open(EXISTING_THREAD_ID);
    surface.returnToPane();

    expect(selectedTid()).toBe("drafted");
    surface.dispose();
  });
});
