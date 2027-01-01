import { createHash } from "node:crypto";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  within,
} from "@testing-library/react";
import {
  QueryClient,
  QueryClientProvider,
  type Query,
} from "@tanstack/react-query";
import { useEffect } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { insertTid } from "@traycer/html-source";
import type { EpicEditArtboardResponse } from "@traycer/protocol/host/epic/artboard-edit";
import type { CommentThreadWire } from "@traycer/protocol/host/epic/unary-schemas";
import type {
  SandboxFrameProps,
  SandboxSource,
} from "@/components/sandbox/sandbox-frame";
import type { ArtifactManifest } from "@/lib/sandbox/artifact-serving/artifact-manifest";
import type { SandboxBridgeHost } from "@/lib/sandbox/bridge-host";
import type { ElementStamper } from "@/lib/comments/element-stamp";
import type { AnchoredDraftTidInsertion } from "@/components/comments/anchored-draft-popover";
import type { CommentedSurface } from "@/components/comments/commented-surface";
import type { AnchoredDraftSendToChatSurface } from "@/components/comments/anchored-draft-send-to-chat";
import { useAttachedElementId } from "@/components/canvas-artifact/use-attached-element-id";
import {
  closeCommentSession,
  EPIC_ID,
  openCommentSession,
} from "@/lib/comments/__tests__/pending-comment-test-support";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import {
  clearCommentEditorRegistryForTests,
  requestAttachedCommentReveal,
  requestCommentThreadAnchorReveal,
} from "@/lib/comments/comment-editor-registry";
import {
  canvasOfTiles,
  putTileInFront,
  registerShownSurface,
  showTiles,
} from "@/lib/comments/__tests__/comment-tile-test-support";
import { TileFindContext } from "@/components/epic-canvas/tile-find/tile-find-adapter-context";
import { useCommentThreadsStore } from "@/stores/comments/comment-threads-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makeOpenableNodeRef } from "@/stores/epics/canvas/types";
import { usePendingCommentStore } from "@/stores/comments/pending-comment-store";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { Toaster } from "@/components/ui/sonner";
import { useAnchoredDraftStore } from "@/stores/comments/anchored-draft-store";
import {
  attachedElement,
  canvasElement,
  disposeBridges,
  realBridge,
  textSelection,
} from "@/components/canvas-artifact/__tests__/canvas-edit-test-support";
import type { CanvasFrameEvents } from "@/components/canvas-artifact/canvas-frame";
import { CanvasFrameEventsContext } from "@/components/canvas-artifact/canvas-surface-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import { openCommentThread } from "@/lib/comments/open-comment-thread";
import { HtmlArtifactCommentSurface } from "../html-artifact-comment-surface";

// The surface, the selection provider behind it, the pages frame and the
// Comments toggle run for real. The sandboxed iframe is a stand-in that
// records the source it was asked to serve.

const frames = vi.hoisted(() => ({
  latest: null as SandboxFrameProps | null,
  bridge: null as SandboxBridgeHost | null,
  onTidInserted: null as
    | ((insertion: AnchoredDraftTidInsertion) => Promise<void>)
    | null,
  stamper: null as ElementStamper | null,
  surface: null as CommentedSurface | null,
  sendToChat: null as AnchoredDraftSendToChatSurface | null,
}));
vi.mock("@/components/sandbox/sandbox-frame", () => ({
  SandboxFrame: (props: SandboxFrameProps) => {
    frames.latest = props;
    const { onBridge } = props;
    // The page's bridge arrives once the document has mounted.
    useEffect(() => {
      onBridge?.(frames.bridge);
    }, [onBridge]);
    return <iframe title="Page" data-testid="frame" ref={props.ref} />;
  },
}));
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));
const commentsFlag = vi.hoisted(() => ({ enabled: true }));
const commentThreads = vi.hoisted(() => ({
  current: new Array<CommentThreadWire>(),
}));
vi.mock("@/hooks/comments/use-frame-comments-enabled", () => ({
  useFrameCommentsEnabled: () => commentsFlag.enabled,
}));
vi.mock("@/hooks/comments/use-frame-comment-threads", () => ({
  useFrameCommentThreads: () => commentThreads.current,
}));
vi.mock("@/components/comments/anchored-draft-popover", () => ({
  // The real box reports a first comment's stamped id through this prop, and
  // brings its element into view through the surface; the test calls them the
  // way the box does.
  AnchoredDraftPopover: (props: {
    readonly surface: CommentedSurface;
    readonly onTidInserted?: (
      insertion: AnchoredDraftTidInsertion,
    ) => Promise<void>;
    readonly stamper?: ElementStamper;
    readonly sendToChat: AnchoredDraftSendToChatSurface | null;
  }) => {
    frames.sendToChat = props.sendToChat;
    frames.surface = props.surface;
    frames.onTidInserted = props.onTidInserted ?? null;
    frames.stamper = props.stamper ?? null;
    return null;
  },
}));

const SOURCE = {
  kind: "artifact" as const,
  artifactId: "html-1",
  treePath: "site",
  entryPath: "index.html",
  manifest: {
    files: {
      "index.html": {
        sha256: "a".repeat(64),
        byteLength: 10,
        mediaType: "text/html",
      },
    },
  },
  readSpan: () => Promise.reject(new Error("unused")),
  resolveOutsideReference: () => null,
};

/** A surface drawn in the tile `tileInstanceId`. */
function inTile(tileInstanceId: string, surface: ReactNode) {
  return (
    <TileFindContext
      key={tileInstanceId}
      value={{ tileInstanceId, registerAdapter: () => () => undefined }}
    >
      {surface}
    </TileFindContext>
  );
}

/** A thread opened from the list, for the page's tile to show. */
function openPlace(threadId: string): void {
  act(() => {
    useCommentThreadsStore.getState().setActiveThread("epic-1", threadId);
    requestCommentThreadAnchorReveal(
      {
        epicId: "epic-1",
        artifactId: "html-1",
        viewTabId: "tab-1",
        tileInstanceId: "html-tile",
      },
      threadId,
    );
  });
}

function treeOn(
  client: QueryClient,
  source: SandboxSource & { kind: "artifact" },
  title: string,
) {
  return inTile(
    "html-tile",
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <HtmlArtifactCommentSurface
          draftOwner="html-tile"
          epicId="epic-1"
          artifactId="html-1"
          artifactTitle={title}
          hostId="host-1"
          viewTabId="tab-1"
          source={source}
          caption={null}
          onStatus={() => undefined}
          toolbarControls={null}
          menuItems={null}
          raiseToComment={false}
          commentable
        />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

function tree(source: SandboxSource & { kind: "artifact" }) {
  return treeOn(new QueryClient(), source, "Site");
}

function mount() {
  return render(tree(SOURCE));
}

function servedSource(): Extract<
  SandboxFrameProps["source"],
  { kind: "artifact" }
> {
  const source = frames.latest?.source;
  if (source?.kind !== "artifact") throw new Error("no artifact frame");
  return source;
}

const overlay = (): Element | null =>
  document.querySelector("[data-canvas-selection-overlay]");
const zoomIn = (): HTMLElement | null =>
  screen.queryByRole("button", { name: /zoom in/i });

/** The page the frame is showing, proven, so telling it its mode is observable. */
function provenBridge() {
  const bridge = realBridge();
  frames.bridge = bridge;
  const setHtmlView = vi.spyOn(bridge, "setHtmlView");
  const setMode = vi.spyOn(bridge, "setMode");
  const revealElement = vi
    .spyOn(bridge, "revealElement")
    .mockResolvedValue(true);
  return { setHtmlView, setMode, revealElement };
}

/** The page on show proves itself: it names its page, then says ready. */
function prove(path: string): void {
  const frame = frames.latest;
  if (frame === null) throw new Error("no frame");
  act(() => {
    frame.pageNavigation?.onNavigate(path);
    frame.onStatus("ready");
  });
}

function markReady(): void {
  prove("index.html");
}

function elementThread(threadId: string, artboard: string): CommentThreadWire {
  return {
    threadId,
    resolved: false,
    createdAt: 1,
    comments: [],
    data: {
      createdByUserId: "user-1",
      anchorKind: "element",
      artboard,
      elementId: "p",
      label: "Paragraph",
    },
  };
}

function file(sha256: string, mediaType: string) {
  return { sha256, byteLength: 10, mediaType };
}

beforeEach(() => {
  putTileInFront("tab-1", "html-tile");
  frames.latest = null;
  frames.bridge = null;
  frames.onTidInserted = null;
  frames.stamper = null;
  frames.surface = null;
  frames.sendToChat = null;
  commentsFlag.enabled = true;
  commentThreads.current = [];
});

afterEach(() => {
  cleanup();
  disposeBridges();
  vi.restoreAllMocks();
  commentThreads.current = [];
  useCommentThreadsStore.getState().setActiveThread("epic-1", null);
  clearCommentEditorRegistryForTests();
});

describe("<HtmlArtifactCommentSurface />", () => {
  it("serves one commentable page, keeps its zoom, and tells that page when Comments turns on and off", () => {
    const { setMode, setHtmlView } = provenBridge();
    mount();
    const source = servedSource();

    // Reading and commenting are one document. The tool is a message.
    expect(source).toMatchObject({ canvas: true, canvasLinks: "native" });
    expect(zoomIn()).not.toBeNull();
    expect(overlay()).toBeNull();
    expect(
      screen
        .getByRole("button", { name: "Comments" })
        .getAttribute("aria-pressed"),
    ).toBe("false");

    markReady();
    expect(setMode).toHaveBeenLastCalledWith("play");
    expect(setHtmlView).toHaveBeenLastCalledWith({
      enabled: true,
      scale: 1,
      commenting: false,
    });

    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Comments" }));
    });

    expect(servedSource()).toBe(source);
    expect(zoomIn()).not.toBeNull();
    expect(overlay()).not.toBeNull();
    expect(setMode).toHaveBeenLastCalledWith("edit");
    expect(setHtmlView).toHaveBeenLastCalledWith({
      enabled: true,
      scale: 1,
      commenting: true,
    });

    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Comments" }));
    });

    expect(servedSource()).toBe(source);
    expect(zoomIn()).not.toBeNull();
    expect(overlay()).toBeNull();
    expect(setMode).toHaveBeenLastCalledWith("play");
    expect(setHtmlView).toHaveBeenLastCalledWith({
      enabled: true,
      scale: 1,
      commenting: false,
    });
  });

  it("offers no Comments toggle when frame comments are off, and still serves that one page", () => {
    commentsFlag.enabled = false;
    mount();

    expect(screen.queryByRole("button", { name: "Comments" })).toBeNull();
    expect(servedSource()).toMatchObject({
      canvas: true,
      canvasLinks: "native",
    });
    expect(zoomIn()).not.toBeNull();
    expect(overlay()).toBeNull();
  });

  it("drops comment mode with the toggle when frame comments become unavailable, without swapping the page", () => {
    const { setMode, setHtmlView } = provenBridge();
    const view = mount();
    markReady();
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Comments" }));
    });
    const source = servedSource();
    expect(overlay()).not.toBeNull();

    commentsFlag.enabled = false;
    view.rerender(tree(SOURCE));

    expect(screen.queryByRole("button", { name: "Comments" })).toBeNull();
    expect(overlay()).toBeNull();
    expect(servedSource()).toBe(source);
    expect(zoomIn()).not.toBeNull();
    expect(setMode).toHaveBeenLastCalledWith("play");
    expect(setHtmlView).toHaveBeenLastCalledWith({
      enabled: true,
      scale: 1,
      commenting: false,
    });
  });
});

describe("<HtmlArtifactCommentSurface /> keeping the page through a first comment", () => {
  const BEFORE = "a".repeat(64);
  const AFTER = "b".repeat(64);
  const withStyles = {
    ...SOURCE,
    manifest: {
      files: {
        ...SOURCE.manifest.files,
        "style.css": {
          sha256: "c".repeat(64),
          byteLength: 5,
          mediaType: "text/css",
        },
      },
    },
  };

  /** The served source with the given files' hashes replaced. */
  function revised(shas: Readonly<Record<string, string>>) {
    const files = Object.fromEntries(
      Object.entries(withStyles.manifest.files).map(([path, file]) => [
        path,
        { ...file, sha256: shas[path] ?? file.sha256 },
      ]),
    );
    return { ...withStyles, manifest: { files } };
  }

  async function commentOnFirstElement(client: QueryClient) {
    frames.bridge = realBridge();
    vi.spyOn(frames.bridge, "stampTid").mockResolvedValue(true);
    vi.spyOn(frames.bridge, "shiftMarkers").mockResolvedValue(true);
    const view = render(treeOn(client, withStyles, "Site"));
    // Until a page has proved itself, every file counts as another file, so
    // the entry page's own stamp would reload it.
    markReady();
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Comments" }));
    });
    await act(async () => {
      await frames.onTidInserted?.({
        boardPath: "index.html",
        marker: 1,
        tagName: "p",
        tid: "t1",
        sha256Before: BEFORE,
        sha256After: AFTER,
        splices: [{ start: 3, end: 3, replacement: ' data-tid="t1"' }],
      });
    });
    return view;
  }

  function equivalent(next: { readonly manifest: ArtifactManifest }): boolean {
    const frame = frames.latest;
    if (frame === null || frame.source.kind !== "artifact")
      throw new Error("no artifact frame");
    return (
      frame.sourceEquivalent?.(
        frame.source,
        {
          ...frame.source,
          manifest: next.manifest,
        },
        true,
      ) === true
    );
  }

  it("keeps the page when only the entry page moved to the revision the document adopted", async () => {
    await commentOnFirstElement(new QueryClient());
    expect(equivalent(revised({ "index.html": AFTER }))).toBe(true);
  });

  it("keeps that adopted revision when the artifact is renamed", async () => {
    const client = new QueryClient();
    const view = await commentOnFirstElement(client);
    expect(equivalent(revised({ "index.html": AFTER }))).toBe(true);

    // Renaming rebuilds provider events. Filing the board again would
    // drop the bridge and its adopted revision, so the next stamped file
    // list would reload the document.
    view.rerender(treeOn(client, withStyles, "Renamed site"));

    expect(equivalent(revised({ "index.html": AFTER }))).toBe(true);
  });

  it("reloads when another file in the folder changed too", async () => {
    await commentOnFirstElement(new QueryClient());
    expect(
      equivalent(revised({ "index.html": AFTER, "style.css": "d".repeat(64) })),
    ).toBe(false);
  });

  it("reloads when the entry page changed to a revision nobody adopted", async () => {
    await commentOnFirstElement(new QueryClient());
    expect(equivalent(revised({ "index.html": "e".repeat(64) }))).toBe(false);
  });

  it.each([
    { revision: "the adopted", sha: AFTER, keeps: true },
    { revision: "an unadopted", sha: "e".repeat(64), keeps: false },
  ])(
    "keeps the page only for $revision revision when it comes with a new reader",
    async ({ sha, keeps }) => {
      await commentOnFirstElement(new QueryClient());
      const frame = frames.latest;
      if (frame === null || frame.source.kind !== "artifact")
        throw new Error("no artifact frame");

      expect(
        frame.sourceEquivalent?.(
          frame.source,
          {
            ...frame.source,
            manifest: revised({ "index.html": sha }).manifest,
            readSpan: () => Promise.reject(new Error("unused")),
          },
          true,
        ),
      ).toBe(keeps);
    },
  );

  it("keeps a page that took a comment's id, and loads it again when the save fails", async () => {
    const html = "<main><p>One</p></main>";
    const bytes = new TextEncoder().encode(html);
    const served = createHash("sha256").update(html).digest("hex");
    const source = {
      ...SOURCE,
      manifest: {
        files: {
          "index.html": {
            sha256: served,
            byteLength: bytes.length,
            mediaType: "text/html",
          },
        },
      },
      readSpan: () =>
        Promise.resolve({
          bytes,
          totalBytes: bytes.length,
          mediaType: "text/html",
        }),
    };
    frames.bridge = realBridge();
    vi.spyOn(frames.bridge, "stampTid").mockResolvedValue(true);
    vi.spyOn(frames.bridge, "shiftMarkers").mockResolvedValue(true);
    render(tree(source));
    markReady();
    const stamp = await act(async () =>
      frames.stamper?.stamp(
        {
          artifactId: "html-1",
          boardPath: "index.html",
          page: null,
          servedSha256: served,
          element: canvasElement({
            marker: html.indexOf("<p>"),
            tagName: "p",
            tid: null,
          }),
          textRange: null,
        },
        "comment-id",
      ),
    );
    if (typeof stamp !== "object") throw new Error("not stamped");

    const insertion = await act(async () => stamp.insertion());
    if (typeof insertion === "string") throw new Error(insertion);
    const frame = frames.latest;
    if (frame === null || frame.source.kind !== "artifact")
      throw new Error("no artifact frame");
    expect(
      frame.sourceEquivalent?.(
        frame.source,
        {
          ...frame.source,
          manifest: {
            files: {
              "index.html": {
                ...source.manifest.files["index.html"],
                sha256: insertion.sha256After,
              },
            },
          },
        },
        true,
      ),
    ).toBe(true);
    const mounted = frame.remountKey;

    act(() => stamp.disown());

    expect(frames.latest?.remountKey).not.toBe(mounted);
  });

  it("keeps only the page on show when that page adopted the revision", async () => {
    const reportSha = "b".repeat(64);
    const adopted = "f".repeat(64);
    const source = {
      ...withStyles,
      manifest: {
        files: {
          ...withStyles.manifest.files,
          "report.html": file(reportSha, "text/html"),
        },
      },
    };
    frames.bridge = realBridge();
    vi.spyOn(frames.bridge, "stampTid").mockResolvedValue(true);
    vi.spyOn(frames.bridge, "shiftMarkers").mockResolvedValue(true);
    render(tree(source));

    function moved(shas: Readonly<Record<string, string>>): boolean {
      const frame = frames.latest;
      if (frame === null || frame.source.kind !== "artifact")
        throw new Error("no artifact frame");
      const files = Object.fromEntries(
        Object.entries(source.manifest.files).map(([path, entry]) => [
          path,
          { ...entry, sha256: shas[path] ?? entry.sha256 },
        ]),
      );
      return (
        frame.sourceEquivalent?.(
          frame.source,
          {
            ...frame.source,
            manifest: { files },
          },
          true,
        ) === true
      );
    }

    // Before a page proves itself, an entry page change requires a reload.
    expect(moved({ "index.html": adopted })).toBe(false);

    prove("report.html");
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Comments" }));
    });
    await act(async () => {
      await frames.onTidInserted?.({
        boardPath: "report.html",
        marker: 1,
        tagName: "p",
        tid: "t1",
        sha256Before: reportSha,
        sha256After: adopted,
        splices: [{ start: 3, end: 3, replacement: ' data-tid="t1"' }],
      });
    });

    expect(moved({ "report.html": adopted })).toBe(true);
    expect(
      moved({ "report.html": adopted, "index.html": "e".repeat(64) }),
    ).toBe(false);
  });
});

describe("<HtmlArtifactCommentSurface /> giving an attached comment's element its id", () => {
  it("keeps the page when Traycer cloud serves the new file before the answer", async () => {
    const session = openCommentSession();
    onTestFinished(closeCommentSession);
    const task = getOpenEpicRegistry().peek(EPIC_ID);
    if (task === null) throw new Error("the task has no session");
    task.store.setState({ permissionRole: "editor" });
    const html = "<main><p>One</p></main>";
    const marker = html.indexOf("<p>");
    const written = insertTid(
      html,
      { kind: "position", startTagOffset: marker, tagName: "p" },
      "tid-1",
    );
    if (!written.ok) throw new Error(written.reason);
    const shaOf = (text: string): string =>
      createHash("sha256").update(text).digest("hex");
    const bytes = new TextEncoder().encode(html);
    const readSpan = () =>
      Promise.resolve({
        bytes,
        totalBytes: bytes.length,
        mediaType: "text/html",
      });
    const servedAs = (sha256: string) => ({
      ...SOURCE,
      manifest: {
        files: {
          "index.html": {
            ...file(sha256, "text/html"),
            byteLength: bytes.length,
          },
        },
      },
      readSpan,
    });
    const before = servedAs(shaOf(html));
    const after = servedAs(shaOf(written.text));
    let answer: (() => void) | null = null;
    session.editAnswer = () =>
      new Promise<EpicEditArtboardResponse>((resolve) => {
        answer = () =>
          resolve({
            ok: true,
            tid: "tid-1",
            sha256After: shaOf(written.text),
            splices: written.splices,
          });
      });
    frames.bridge = realBridge();
    const stampTid = vi
      .spyOn(frames.bridge, "stampTid")
      .mockResolvedValue(true);
    vi.spyOn(frames.bridge, "shiftMarkers").mockResolvedValue(true);
    const client = new QueryClient();
    const view = render(treeOn(client, before, "Site"));
    markReady();
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Comments" }));
    });
    const sendToChat = frames.sendToChat;
    if (sendToChat === null) throw new Error("nothing to send from");
    const { result } = renderHook(
      () => useAttachedElementId("html-1", sendToChat.revisions),
      {
        wrapper: ({ children }) => (
          <QueryClientProvider client={client}>
            <EpicSessionContext.Provider value={task}>
              <EpicSessionHostClientContext.Provider value={session.client}>
                {children}
              </EpicSessionHostClientContext.Provider>
            </EpicSessionContext.Provider>
          </QueryClientProvider>
        ),
      },
    );
    const mounted = frames.latest?.remountKey;
    /** What the frame asks as its source goes on to the file with the id. */
    const keepsPage = (): boolean | undefined =>
      frames.latest?.sourceEquivalent?.(before, after, true);

    act(() =>
      result.current()("comment-id", {
        artifactId: "html-1",
        boardPath: "index.html",
        page: null,
        servedSha256: shaOf(html),
        element: canvasElement({ marker, tagName: "p", tid: null }),
        textRange: null,
      }),
    );
    await act(() => vi.waitFor(() => expect(answer).not.toBeNull()));
    expect(keepsPage()).toBe(true);
    view.rerender(treeOn(client, after, "Site"));
    await act(async () => {
      answer?.();
      await vi.waitFor(() => expect(stampTid).toHaveBeenCalledOnce());
    });

    expect(keepsPage()).toBe(true);
    expect(frames.latest?.remountKey).toBe(mounted);
  });
});

describe("<HtmlArtifactCommentSurface /> pages", () => {
  function htmlFile(sha256: string) {
    return file(sha256, "text/html");
  }

  it("reads every html page as its own board, entry first, and skips the rest", () => {
    const client = new QueryClient();
    commentThreads.current = [
      elementThread("thread-middle", "middle.html"),
      elementThread("thread-a", "a.html"),
      elementThread("thread-z", "z.html"),
    ];
    render(
      treeOn(
        client,
        {
          ...SOURCE,
          entryPath: "middle.html",
          manifest: {
            files: {
              "z.html": htmlFile("c".repeat(64)),
              "a.html": htmlFile("b".repeat(64)),
              "middle.html": htmlFile("a".repeat(64)),
              "style.css": file("d".repeat(64), "text/css"),
            },
          },
        },
        "Site",
      ),
    );

    const sources = client
      .getQueryCache()
      .findAll({ queryKey: ["canvas.source"] })
      .map((query) => sourceIdentity(query));

    expect(sources.map((source) => source.path)).toEqual([
      "middle.html",
      "a.html",
      "z.html",
    ]);
    expect(sources.map((source) => source.entryPath)).toEqual([
      "middle.html",
      "a.html",
      "z.html",
    ]);
    expect(sources.map((source) => source.sha256)).toEqual([
      "a".repeat(64),
      "b".repeat(64),
      "c".repeat(64),
    ]);
  });

  it("opens the page a revealed thread is on, and Back returns to the one showing", () => {
    const { setMode } = provenBridge();
    commentThreads.current = [
      elementThread("thread-report", "report.html"),
      elementThread("thread-css", "notes.css"),
    ];
    render(
      tree({
        ...SOURCE,
        manifest: {
          files: {
            "index.html": file("a".repeat(64), "text/html"),
            "report.html": file("b".repeat(64), "text/html"),
            "notes.css": file("c".repeat(64), "text/css"),
          },
        },
      }),
    );
    markReady();

    openPlace("thread-css");

    expect(frames.latest?.pageNavigation?.path).toBe("index.html");

    openPlace("thread-report");

    expect(frames.latest?.pageNavigation?.path).toBe("report.html");
    expect(
      screen
        .getByRole("button", { name: "Comments" })
        .getAttribute("aria-pressed"),
    ).toBe("true");

    prove("report.html");
    expect(setMode).toHaveBeenLastCalledWith("edit");

    fireEvent.click(screen.getByRole("button", { name: "Back" }));

    expect(frames.latest?.pageNavigation?.path).toBe("index.html");
  });

  it("shows the page an attached comment is on in comment mode, without opening a comment box", () => {
    const { setMode } = provenBridge();
    render(
      tree({
        ...SOURCE,
        manifest: {
          files: {
            "index.html": file("a".repeat(64), "text/html"),
            "report.html": file("b".repeat(64), "text/html"),
          },
        },
      }),
    );
    markReady();

    act(() =>
      requestAttachedCommentReveal(
        {
          epicId: "epic-1",
          artifactId: "html-1",
          viewTabId: "tab-1",
          tileInstanceId: "html-tile",
        },
        {
          boardPath: "report.html",
          element: attachedElement({}),
          servedSha256: null,
        },
      ),
    );

    expect(frames.latest?.pageNavigation?.path).toBe("report.html");
    expect(
      screen
        .getByRole("button", { name: "Comments" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    prove("report.html");
    expect(setMode).toHaveBeenLastCalledWith("edit");
    expect(useAnchoredDraftStore.getState().byEpicId).toEqual({});
  });

  it("stays on its page for a deleted thread, and still opens the next opened thread's page", () => {
    const panels = useLeftPanelStore.getState();
    onTestFinished(() => {
      useLeftPanelStore.setState(panels);
    });
    const { revealElement } = provenBridge();
    commentThreads.current = [elementThread("thread-report", "report.html")];
    render(
      tree({
        ...SOURCE,
        manifest: {
          files: {
            "index.html": file("a".repeat(64), "text/html"),
            "report.html": file("b".repeat(64), "text/html"),
          },
        },
      }),
    );
    markReady();
    const toasts = toast.getHistory().length;
    const open = (threadId: string): void => {
      act(() =>
        openCommentThread(
          {
            epicId: "epic-1",
            artifactId: "html-1",
            viewTabId: "tab-1",
            tileInstanceId: "html-tile",
            usesModal: false,
          },
          threadId,
        ),
      );
    };

    open("deleted-thread");

    expect(frames.latest?.pageNavigation?.path).toBe("index.html");
    expect(
      screen
        .getByRole("button", { name: "Comments" })
        .getAttribute("aria-pressed"),
    ).toBe("false");
    expect(revealElement).not.toHaveBeenCalled();
    expect(toast.getHistory()).toHaveLength(toasts);

    open("thread-report");

    expect(frames.latest?.pageNavigation?.path).toBe("report.html");
    prove("report.html");
    expect(revealElement).toHaveBeenLastCalledWith({ tid: "p" });
  });

  // The press on the line turns to the comment's page and waits for it, which
  // the reader need not.
  it.each([
    {
      since: "going back",
      run: () => {
        fireEvent.click(screen.getByRole("button", { name: "Back" }));
      },
    },
    {
      since: "a link to another page",
      run: () => {
        act(() => frames.latest?.pageNavigation?.onNavigate("other.html"));
      },
    },
    { since: "another thread opened", run: () => openPlace("thread-entry") },
  ])(
    "leaves the comment's page where it is on a later visit, the line pressed and then $since before it was up",
    ({ run: readerDoes }) => {
      const panels = useLeftPanelStore.getState();
      onTestFinished(() => {
        useLeftPanelStore.setState(panels);
        useAnchoredDraftStore.setState({ byEpicId: {} });
      });
      const { revealElement } = provenBridge();
      commentThreads.current = [elementThread("thread-entry", "index.html")];
      render(
        tree({
          ...SOURCE,
          manifest: {
            files: {
              "index.html": file("a".repeat(64), "text/html"),
              "report.html": file("b".repeat(64), "text/html"),
              "other.html": file("c".repeat(64), "text/html"),
            },
          },
        }),
      );
      markReady();
      act(() =>
        useAnchoredDraftStore.getState().setDraft("epic-1", {
          draftId: "draft-1",
          tileId: "html-tile",
          artifactId: "html-1",
          artifactType: "html",
          anchor: {
            kind: "element",
            artboard: "report.html",
            elementId: "far",
            label: "Paragraph",
          },
          quotedText: "",
          rect: canvasElement({}).box,
          selection: {
            ...textSelection(null, { tid: "far" }),
            artifactId: "html-1",
            boardPath: "report.html",
            servedSha256: "b".repeat(64),
          },
          retargeted: false,
        }),
      );
      const draft = useAnchoredDraftStore.getState().byEpicId["epic-1"];
      act(() => {
        if (draft !== undefined) frames.surface?.bringIntoView(draft);
      });
      expect(frames.latest?.pageNavigation?.path).toBe("report.html");

      readerDoes();
      prove("report.html");

      expect(revealElement).not.toHaveBeenCalledWith({ tid: "far" });
    },
  );

  it("brings an opened thread's element into view again each time it is opened", () => {
    const panels = useLeftPanelStore.getState();
    onTestFinished(() => {
      useLeftPanelStore.setState(panels);
    });
    const { revealElement } = provenBridge();
    commentThreads.current = [elementThread("thread-p", "index.html")];
    mount();
    markReady();
    const open = (): void => {
      act(() =>
        openCommentThread(
          {
            epicId: "epic-1",
            artifactId: "html-1",
            viewTabId: "tab-1",
            tileInstanceId: "html-tile",
            usesModal: false,
          },
          "thread-p",
        ),
      );
    };

    open();
    expect(revealElement).toHaveBeenCalledExactlyOnceWith({ tid: "p" });
    open();

    expect(revealElement).toHaveBeenCalledTimes(2);
  });

  it("does not ask a replaced frame for a comment already shown, until it is opened again", async () => {
    const panels = useLeftPanelStore.getState();
    onTestFinished(() => {
      useLeftPanelStore.setState(panels);
    });
    const shown = Promise.resolve(true);
    const first = provenBridge();
    first.revealElement.mockReturnValue(shown);
    commentThreads.current = [elementThread("thread-p", "index.html")];
    mount();
    markReady();
    const open = (): void => {
      act(() =>
        openCommentThread(
          {
            epicId: "epic-1",
            artifactId: "html-1",
            viewTabId: "tab-1",
            tileInstanceId: "html-tile",
            usesModal: false,
          },
          "thread-p",
        ),
      );
    };
    open();
    await act(() => shown);
    expect(first.revealElement).toHaveBeenCalledExactlyOnceWith({ tid: "p" });

    const next = provenBridge();
    act(() => frames.latest?.onBridge?.(frames.bridge));
    markReady();
    expect(next.revealElement).not.toHaveBeenCalled();
    open();

    expect(next.revealElement).toHaveBeenCalledExactlyOnceWith({ tid: "p" });
  });

  it("re-reads a missing page when the thread on it is revealed", () => {
    commentThreads.current = [elementThread("thread-report", "report.html")];
    render(
      tree({
        ...SOURCE,
        manifest: {
          files: {
            "index.html": file("a".repeat(64), "text/html"),
            "report.html": file("b".repeat(64), "text/html"),
          },
        },
      }),
    );
    markReady();
    const frame = frames.latest;
    if (frame?.pageNavigation === undefined) throw new Error("no navigation");
    act(() => {
      frame.pageNavigation?.onNavigate("report.html");
      frame.pageNavigation?.onPageMissing();
    });
    expect(screen.getByText("This page is not in the artifact.")).toBeTruthy();
    const visit = frames.latest?.pageNavigation?.visit;
    if (visit === undefined) throw new Error("no visit");

    openPlace("thread-report");

    expect(frames.latest?.pageNavigation?.path).toBe("report.html");
    expect(frames.latest?.pageNavigation?.visit).toBe(visit + 1);
    expect(screen.queryByText("This page is not in the artifact.")).toBeNull();
  });

  it("tells the provider the page that just proved itself is ready", () => {
    // Ready can precede the board switch. Report the page that proved
    // itself to the parent tile, even while another page is visible.
    const loads: string[][] = [];
    const parent: CanvasFrameEvents = {
      onBridge: () => undefined,
      onEditPointer: () => undefined,
      onStatus: (path, status) => {
        if (status !== "ready") return;
        const load = loads.at(-1);
        if (load === undefined)
          throw new Error("ready before a page was proved");
        load.push(path);
      },
    };
    // A bridge has to be in place before the page proves itself. The frame
    // treats a missing bridge as not ready and drops the page it just showed.
    frames.bridge = realBridge();
    render(
      <CanvasFrameEventsContext value={parent}>
        {treeOn(
          new QueryClient(),
          {
            ...SOURCE,
            manifest: {
              files: {
                "index.html": file("a".repeat(64), "text/html"),
                "report.html": file("b".repeat(64), "text/html"),
              },
            },
          },
          "Site",
        )}
      </CanvasFrameEventsContext>,
    );

    loads.push([]);
    prove("index.html");
    loads.push([]);
    prove("report.html");

    expect(loads).toEqual([["index.html"], ["report.html"]]);
  });
});

/** The board path, the entry the source is read as, and that file's sha. */
function sourceIdentity(query: Query): {
  readonly path: string;
  readonly entryPath: string;
  readonly sha256: string;
} {
  const path = query.queryKey[2];
  const sha256 = query.queryKey[3];
  const identity = query.queryKey[4];
  if (typeof path !== "string" || typeof sha256 !== "string")
    throw new Error("source query is missing its path");
  if (
    identity === null ||
    typeof identity !== "object" ||
    !("entryPath" in identity) ||
    typeof identity.entryPath !== "string"
  )
    throw new Error("source query is missing its entry path");
  return { path, entryPath: identity.entryPath, sha256 };
}

describe("<HtmlArtifactCommentSurface /> with a failed comment", () => {
  const UNCONFIRMED = "This comment could not be confirmed.";
  /** Past the second a comment may be out of sight, and a toast's own tick. */
  const RAISED_MS = 1_100;
  /** The same after a change that only the next measurement finds. */
  const QUIET_MS = 2_000;

  beforeEach(() => {
    vi.useFakeTimers();
    // A toast leaves on a frame: run frames on the fake clock, at a screen's
    // pace, since each one the clock runs costs a real turn.
    vi.stubGlobal("requestAnimationFrame", (frame: FrameRequestCallback) =>
      window.setTimeout(() => frame(performance.now()), 16),
    );
    vi.stubGlobal("cancelAnimationFrame", (id: number) =>
      window.clearTimeout(id),
    );
    useLeftPanelStore.setState(useLeftPanelStore.getInitialState(), true);
    // Without layout every box is zero-sized and no pin is placed.
    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(800);
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(600);
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 800, 600),
    );
    frames.bridge = realBridge();
    vi.spyOn(frames.bridge, "elementBox").mockResolvedValue({
      x: 10,
      y: 10,
      width: 50,
      height: 20,
    });
    addFailedComment();
    showPageInItsTile();
    render(<Toaster />);
  });

  /** The canvas as the app has it: the page's tile shows this artifact. */
  function showPageInItsTile(): void {
    const page = makeOpenableNodeRef({
      id: "html-1",
      instanceId: "html-tile",
      type: "html",
      name: "Page",
      hostId: "host-test",
    });
    useEpicCanvasStore.setState((state) => ({
      canvasByTabId: {
        ...state.canvasByTabId,
        "tab-1": {
          ...canvasOfTiles(["html-tile"], "html-tile"),
          tilesByInstanceId: { "html-tile": page },
        },
      },
    }));
  }

  afterEach(() => {
    cleanup();
    toast.dismiss();
    vi.unstubAllGlobals();
    usePendingCommentStore.getState().clear();
    useLeftPanelStore.setState(useLeftPanelStore.getInitialState(), true);
    vi.useRealTimers();
  });

  /** A comment on the page whose save could not be confirmed. */
  function addFailedComment(): void {
    const thread = elementThread("thread-failed", "index.html");
    commentThreads.current = [thread];
    const anchor = {
      kind: "element",
      artboard: "index.html",
      elementId: "p",
      label: "Paragraph",
    } as const;
    usePendingCommentStore.getState().add({
      request: {
        epicId: "epic-1",
        artifactId: "html-1",
        artifactType: "html",
        content: { type: "doc", content: [] },
        quotedText: "",
        anchor,
        ids: { threadId: thread.threadId, commentId: "comment-failed" },
      },
      thread,
      draft: {
        draftId: "draft-failed",
        tileId: "html-tile",
        artifactId: "html-1",
        artifactType: "html",
        anchor,
        quotedText: "",
        rect: { x: 0, y: 0, width: 0, height: 0 },
        selection: null,
        retargeted: false,
      },
      status: { state: "failed", reason: "unconfirmed" },
    });
  }

  /** The page's tile, or a card of it in a chat, which comments only raised. */
  interface Surface {
    readonly id: string;
    readonly card: boolean;
  }
  const TILE: Surface = { id: "html-tile", card: false };
  const card = (id: string): Surface => ({ id, card: true });

  const client = new QueryClient();
  const surfacesTree = (surfaces: readonly Surface[]) => (
    <QueryClientProvider client={client}>
      <TooltipProvider>
        {surfaces.map((surface) =>
          inTile(
            surface.id,
            <HtmlArtifactCommentSurface
              draftOwner={surface.card ? "chat-tile" : surface.id}
              commentCardId={surface.card ? surface.id : undefined}
              epicId="epic-1"
              artifactId="html-1"
              artifactTitle="Site"
              hostId="host-1"
              viewTabId="tab-1"
              source={SOURCE}
              caption={null}
              {...(surface.card ? { preview: { open: null } } : {})}
              onStatus={() => undefined}
              toolbarControls={null}
              menuItems={null}
              raiseToComment={surface.card}
              commentable
            />,
          ),
        )}
      </TooltipProvider>
    </QueryClientProvider>
  );

  const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

  /** The toasts a person sees: one on its way out no longer counts. */
  const toasts = (): HTMLElement[] =>
    Array.from(
      document.querySelectorAll<HTMLElement>(
        '[data-sonner-toast][data-removed="false"]',
      ),
    );

  function onlyToast(): HTMLElement {
    expect(toasts()).toHaveLength(1);
    return toasts()[0];
  }

  const pins = () => document.querySelectorAll("[data-comment-pin]");
  const commentsToggle = () => screen.getByRole("button", { name: "Comments" });
  const toggleComments = () =>
    act(() => {
      fireEvent.click(commentsToggle());
    });

  /** The tile's page, proven and in comment mode. */
  async function openCommentingTile() {
    const view = render(surfacesTree([TILE]));
    markReady();
    toggleComments();
    await wait(RAISED_MS);
    return view;
  }

  it("has its pin and no toast in comment mode, a toast once that is left, and Show comment brings the mode back", async () => {
    await openCommentingTile();
    await wait(QUIET_MS);
    expect(pins()).toHaveLength(1);
    expect(toasts()).toEqual([]);

    toggleComments();
    await wait(RAISED_MS);
    expect(onlyToast().textContent).toContain(UNCONFIRMED);

    fireEvent.click(
      within(onlyToast()).getByRole("button", { name: "Show comment" }),
    );
    await wait(QUIET_MS);
    // A dismissed toast is taken off screen a render after it is dismissed.
    await wait(500);

    expect(useLeftPanelStore.getState().getActivePanelId("tab-1")).toBe(
      "comments",
    );
    expect(commentsToggle().getAttribute("aria-pressed")).toBe("true");
    expect(pins()).toHaveLength(1);
    expect(toasts()).toEqual([]);
  });

  it.each([
    { holds: "another artifact", artifactInA: "another-artifact" },
    { holds: "the same artifact", artifactInA: "html-1" },
  ])(
    "shows a pressed pin's place in its own tile, with $holds in the tile in front",
    async ({ artifactInA }) => {
      showTiles("tab-1", ["A", "B"], "A");
      const inA = vi.fn(() => true);
      const inB = vi.fn(() => true);
      registerShownSurface(
        { epicId: "epic-1", artifactId: artifactInA, tileInstanceId: "A" },
        inA,
      );
      // Ahead of the page's own surface, so it is the one asked first.
      registerShownSurface(
        { epicId: "epic-1", artifactId: "html-1", tileInstanceId: "B" },
        inB,
      );
      render(surfacesTree([{ id: "B", card: false }]));
      markReady();
      toggleComments();
      await wait(RAISED_MS);
      expect(pins()).toHaveLength(1);

      fireEvent.click(pins()[0]);

      expect(inB).toHaveBeenCalledExactlyOnceWith("thread-failed");
      expect(inA).not.toHaveBeenCalled();
    },
  );

  it("has a toast as a chat card, which shows no pins inline", async () => {
    render(surfacesTree([card("card-1")]));
    markReady();
    await wait(RAISED_MS);

    expect(pins()).toHaveLength(0);
    expect(onlyToast().textContent).toContain(UNCONFIRMED);
  });

  it("has no toast from a card while the page's own tile has its pin", async () => {
    const view = await openCommentingTile();

    view.rerender(surfacesTree([TILE, card("card-1")]));
    markReady();
    await wait(QUIET_MS);

    expect(pins()).toHaveLength(1);
    expect(toasts()).toEqual([]);
  });

  it("has one toast for two cards of one page in a chat", async () => {
    const view = render(surfacesTree([card("card-1")]));
    markReady();
    view.rerender(surfacesTree([card("card-1"), card("card-2")]));
    markReady();
    await wait(QUIET_MS);

    expect(toasts()).toHaveLength(1);
  });
});
