/**
 * `PptxPreview` end to end (pptx-preview.tsx + pptx-dom-renderer.ts +
 * shadow-document-viewer.tsx) over a real `zipSync`-built `.pptx`: slides are
 * built node by node inside a shadow root, deck text can never become markup,
 * embedded images (SVG included) only ever appear as `<img src="blob:...">`,
 * links route through the app's link policy or the slide navigator, and every
 * blob URL is revoked on unmount. Comment submission runs through the real
 * composer and a fake host transport.
 */
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  type RenderResult,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { epicCreateCommentThreadV12 } from "@traycer/protocol/host/epic/contracts";
import type { HostRpcRegistry } from "@/lib/host";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { createKeyedLostAnswerHost } from "@/lib/host/test-support/keyed-lost-answer-host";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  EMPTY_ANCHOR_POSITION_MAP,
  useArtifactAnchorPositions,
} from "@/stores/comments/anchor-positions-store";
import { toast } from "sonner";
import { openCommentThread } from "@/lib/comments/open-comment-thread";
import { useCommentThreadsStore } from "@/stores/comments/comment-threads-store";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import {
  activateTile,
  leaveEveryTile,
} from "@/stores/tile-find/test-support/activate-tile";
import {
  composerEditorAt,
  typeIntoEditor,
} from "@/components/comments/__tests__/comment-submit-test-support";
import { strToU8, zipSync } from "fflate";
import { expectSearchControlsToWorkTheAppBar } from "@/components/epic-canvas/document-preview/__tests__/document-find-controls";
import { TileFindScope } from "@/components/epic-canvas/tile-find/tile-find-scope";
import type { DocumentViewerProps } from "@/components/epic-canvas/document-preview/lazy-document-viewer";
import type { OpenLink } from "@/lib/links/open-link";

const state = vi.hoisted(() => ({
  openLink: vi.fn<OpenLink>(),
  warn: vi.fn<
    (message: string, fields: Readonly<Record<string, unknown>>) => void
  >(),
}));

vi.mock("@/lib/logger", () => ({
  appLogger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: state.warn,
    error: vi.fn(),
    errorSummary: vi.fn(),
  },
}));

vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => state.openLink,
}));

import PptxPreview from "../pptx-preview";
import { FileCommentContext } from "../../document-preview/file-comment-context";
import { useAnchoredDraftStore } from "@/stores/comments/anchored-draft-store";
import {
  clearCommentEditorRegistryForTests,
  requestCommentThreadAnchorReveal,
} from "@/lib/comments/comment-editor-registry";
import {
  putTileInFront,
  registerShownSurface,
  showTiles,
} from "@/lib/comments/__tests__/comment-tile-test-support";

const comments = vi.hoisted(() => ({
  client: null as HostClient<HostRpcRegistry> | null,
  scope: {
    epicId: "epic",
    artifactId: "deck",
    tileId: "tile",
    viewTabId: "tab",
    sha256: "a".repeat(64),
  },
  threads: [
    {
      threadId: "saved",
      resolved: false,
      data: {
        anchorKind: "element",
        artboard: "Slide 1",
        elementId: "a".repeat(64) + ":2",
        label: "Title",
      },
    },
  ],
}));
vi.mock("@/hooks/comments/use-frame-comment-threads", () => ({
  useFrameCommentThreads: () => comments.threads,
}));
vi.mock("@/hooks/comments/use-frame-comments-enabled", () => ({
  useFrameCommentsEnabled: () => true,
}));
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => comments.client,
}));
import {
  BASE_DECK,
  BASE_SLIDE,
  buildPptx,
  paragraphXml,
  pictureXml,
  pngHeader,
  relationship,
  runXml,
  shapeXml,
  xfrmXml,
  type DeckSpec,
} from "./pptx-fixtures";

const INJECTION = "<img src=x onerror=alert(1)>";
const SVG_WITH_SCRIPT =
  '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><rect width="1" height="1"/></svg>';

const BOX = xfrmXml({ xPx: 48, yPx: 48, widthPx: 400, heightPx: 80 });

function textShape(id: number, runs: string, cNvPrChildren: string): string {
  return shapeXml({
    id,
    box: BOX,
    preset: "rect",
    spPrExtra: "",
    cNvPrChildren,
    bodyPrAttrs: "",
    paragraphs: paragraphXml("", runs),
  });
}

function imageRel(id: string, target: string): string {
  return relationship({ id, type: "image", target, external: false });
}

const DECK: DeckSpec = {
  ...BASE_DECK,
  media: {
    "ppt/media/image1.png": pngHeader(10, 10),
    "ppt/media/image2.svg": strToU8(SVG_WITH_SCRIPT),
  },
  slides: [
    {
      ...BASE_SLIDE,
      shapes:
        textShape(2, runXml(INJECTION, ""), "") +
        textShape(
          3,
          runXml("Open the ", "") +
            runXml("report", '<a:hlinkClick r:id="rIdExternal"/>'),
          "",
        ) +
        textShape(4, runXml("Go to the end", ""), "").replace(
          "</p:cNvPr>",
          '<a:hlinkClick r:id="" action="ppaction://hlinkshowjump?jump=lastslide"/></p:cNvPr>',
        ) +
        pictureXml({
          id: 5,
          relId: "rIdPng",
          box: xfrmXml({ xPx: 500, yPx: 48, widthPx: 100, heightPx: 100 }),
          nvPrChildren: "",
        }) +
        pictureXml({
          id: 6,
          relId: "rIdSvg",
          box: xfrmXml({ xPx: 620, yPx: 48, widthPx: 100, heightPx: 100 }),
          nvPrChildren: "",
        }),
      rels: [
        relationship({
          id: "rIdExternal",
          type: "hyperlink",
          target: "https://example.com/report",
          external: true,
        }),
        imageRel("rIdPng", "../media/image1.png"),
        imageRel("rIdSvg", "../media/image2.svg"),
      ],
    },
    {
      ...BASE_SLIDE,
      shapes: textShape(
        2,
        runXml("ne", "") + runXml("edle in a haystack", ""),
        "",
      ),
    },
    {
      ...BASE_SLIDE,
      shapes: textShape(2, runXml("another needle", ""), ""),
    },
  ],
};

interface CreatedUrl {
  readonly url: string;
  readonly type: string;
}

const created: CreatedUrl[] = [];
const revoked: string[] = [];

class StubResizeObserver implements ResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

function stubFetchWith(bytes: Uint8Array): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(() =>
      Promise.resolve({
        blob: () => Promise.resolve(new Blob([bytes.slice()])),
      }),
    ),
  );
}

function baseProps(
  overrides: Partial<DocumentViewerProps>,
): DocumentViewerProps {
  return {
    url: "blob:deck",
    fileName: "deck.pptx",
    compact: false,
    toolbarActions: null,
    onRenderFailure: vi.fn(),
    ...overrides,
  };
}

function shadowRootOf(): ShadowRoot {
  const root = screen.getByTestId("pptx-preview-host").shadowRoot;
  if (root === null) throw new Error("missing pptx shadow root");
  return root;
}

async function renderDeck(
  deck: DeckSpec,
  overrides: Partial<DocumentViewerProps>,
): Promise<RenderResult> {
  stubFetchWith(buildPptx(deck));
  const view = render(
    <TileFindScope
      node={{ id: "deck", instanceId: "pptx-tile", type: "file" }}
      viewTabId="view-1"
      tileId="pane-1"
      epicId="epic-1"
      isActive
    >
      <PptxPreview {...baseProps(overrides)} />
    </TileFindScope>,
  );
  await screen.findByText(`/ ${deck.slides.length}`);
  return view;
}

beforeEach(() => {
  created.length = 0;
  revoked.length = 0;
  vi.stubGlobal("ResizeObserver", StubResizeObserver);
  vi.stubGlobal("CSS", { highlights: new Map() });
  vi.stubGlobal(
    "Highlight",
    class {
      readonly ranges: Range[];
      constructor(...ranges: Range[]) {
        this.ranges = ranges;
      }

      add(range: Range): void {
        this.ranges.push(range);
      }
    },
  );
  Object.defineProperty(URL, "createObjectURL", {
    configurable: true,
    value: (blob: Blob) => {
      const url = `blob:test/${created.length}`;
      created.push({ url, type: blob.type });
      return url;
    },
  });
  Object.defineProperty(URL, "revokeObjectURL", {
    configurable: true,
    value: (url: string) => {
      revoked.push(url);
    },
  });
  state.openLink.mockReset();
  state.openLink.mockResolvedValue(undefined);
  state.warn.mockReset();
});

afterEach(() => {
  cleanup();
  clearCommentEditorRegistryForTests();
  useAnchoredDraftStore.getState().clearDrafts();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** One tile's deck with its comments on: its pin, and the pinned shape's scroll. */
async function openDeckIn(session: OpenEpicStoreHandle, tileId: string) {
  const view = within(
    render(
      <QueryClientProvider client={new QueryClient()}>
        <EpicSessionContext value={session}>
          <FileCommentContext value={{ ...comments.scope, tileId }}>
            <PptxPreview {...baseProps({})} />
          </FileCommentContext>
        </EpicSessionContext>
      </QueryClientProvider>,
    ).container,
  );
  fireEvent.click(
    await view.findByRole("button", { name: "Comments, 1 open" }),
  );
  const pin = view
    .getByTestId("pptx-preview-host")
    .shadowRoot?.querySelector<HTMLElement>(".pptx-el > button");
  const node = pin?.parentElement;
  if (!pin || !node) throw new Error("Expected a comment pin");
  const scroll = vi.fn();
  node.scrollIntoView = scroll;
  return { tileId, pin, scroll };
}

describe("<PptxPreview />", () => {
  it("renders every slide inside the shadow root and labels the toolbar for slides", async () => {
    const onRenderFailure = vi.fn();
    await renderDeck(DECK, { onRenderFailure });

    const host = screen.getByTestId("pptx-preview-host");
    expect(
      host.shadowRoot?.querySelectorAll("section.pptx-slide"),
    ).toHaveLength(3);
    // The deck lives behind the shadow boundary.
    expect(host.querySelector("section")).toBeNull();
    expect(
      screen.getByRole("toolbar", { name: "Presentation preview controls" }),
    ).toBeTruthy();
    for (const name of ["Previous slide", "Next slide", "Search slides"]) {
      expect(screen.getByRole("button", { name })).toBeTruthy();
    }
    expect(screen.getByLabelText<HTMLInputElement>("Slide number").value).toBe(
      "1",
    );
    expect(onRenderFailure).not.toHaveBeenCalled();
  });

  it("shows deck text that looks like HTML as literal text and never builds an element from it", async () => {
    await renderDeck(DECK, {});
    const root = shadowRootOf();

    expect(root.textContent).toContain(INJECTION);
    expect(root.querySelector("[onerror]")).toBeNull();
    expect(root.querySelector('img[src="x"]')).toBeNull();
    expect(root.querySelector("script")).toBeNull();
  });

  it("renders embedded PNG and SVG only as <img src=blob:> and revokes every blob URL on unmount", async () => {
    const view = await renderDeck(DECK, {});
    const root = shadowRootOf();

    await waitFor(() =>
      expect(root.querySelectorAll('img[src^="blob:"]')).toHaveLength(2),
    );
    expect(created.map((entry) => entry.type).sort()).toEqual([
      "image/png",
      "image/svg+xml",
    ]);
    // An embedded SVG is never parsed into the page, so its script cannot run.
    expect(root.querySelector("svg script")).toBeNull();
    expect(root.querySelector("script")).toBeNull();
    expect(revoked).toEqual([]);

    view.unmount();

    expect([...revoked].sort()).toEqual(
      created.map((entry) => entry.url).sort(),
    );
  });

  it("opens and closes the app's bar from Find and from its own search controls", async () => {
    await renderDeck(DECK, {});

    vi.useFakeTimers();
    expectSearchControlsToWorkTheAppBar("Search slides");
  });

  it("finds text across runs and counts matches across slides", async () => {
    await renderDeck(DECK, {});
    fireEvent.click(screen.getByRole("button", { name: "Search slides" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Find in tile" }), {
      target: { value: "needle" },
    });

    // "ne" + "edle ..." on slide 2 spans two runs; slide 3 has it in one.
    expect(screen.getByText("1 of 2")).toBeTruthy();
  });

  it("posts on linked text, restores keyboard focus on Escape, and opens a pinned thread", async () => {
    stubFetchWith(buildPptx(DECK));
    const scope = comments.scope;
    const createThread = vi.fn(() => ({
      threadId: "posted",
      commentId: "comment-1",
    }));
    const host = createKeyedLostAnswerHost("pool", () => ({
      "epic.createCommentThread": createThread,
      "epic.listCollaborators": () => ({
        collaborators: [],
        collaboratorsAvailable: true,
      }),
    }));
    const queryClient = new QueryClient();
    const session = openStoreForTest({
      epicId: scope.epicId,
      userId: "viewer",
      factories: silentLaneFactories(),
      writeCommand: null,
    });
    mountTestSelectionAuthority({ hosts: [], pool: "ready" });
    recordNegotiatedHostManifest(POOL_HOST_ID, {
      "epic.createCommentThread": epicCreateCommentThreadV12.schemaVersion,
    });
    const previousAuth = useAuthStore.getState();
    const previousThreads = useCommentThreadsStore.getState();
    const previousPanels = useLeftPanelStore.getState();
    onTestFinished(() => {
      cleanup();
      comments.client = null;
      session.dispose();
      host.dispose();
      queryClient.clear();
      resetNegotiatedManifests();
      useAuthStore.setState(previousAuth);
      useCommentThreadsStore.setState(previousThreads);
      useLeftPanelStore.setState(previousPanels);
    });
    useAuthStore
      .getState()
      .setSignedIn(
        { userId: "viewer", userName: "Viewer", email: "viewer@example.test" },
        { userId: "viewer", username: "viewer" },
        [],
      );
    comments.client = host.requester;
    putTileInFront(scope.viewTabId, scope.tileId);
    render(
      <QueryClientProvider client={queryClient}>
        <EpicSessionContext value={session}>
          <FileCommentContext value={scope}>
            <PptxPreview {...baseProps({})} />
          </FileCommentContext>
        </EpicSessionContext>
      </QueryClientProvider>,
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Comments, 1 open" }),
    );
    const link = shadowRootOf().querySelector("a[href]");
    const node = link?.closest<HTMLElement>(".pptx-el");
    if (!link || !node) throw new Error("Expected linked shape");
    act(() => node.focus());
    fireEvent.keyDown(node, { key: "Enter" });
    const draft = screen.getByRole("dialog", { name: "New comment" });
    act(() => composerEditorAt(0).view.dom.focus());
    fireEvent.keyDown(draft, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "New comment" })).toBeNull();
    expect(shadowRootOf().activeElement).toBe(node);

    fireEvent.click(link);
    expect(state.openLink).not.toHaveBeenCalled();
    const reopened = screen.getByRole("dialog", { name: "New comment" });
    expect(
      within(reopened).getByText("Slide 1 · Open the report"),
    ).toBeTruthy();
    typeIntoEditor(composerEditorAt(0), "Please review the report");
    fireEvent.click(within(reopened).getByRole("button", { name: /^Comment/ }));
    await waitFor(() => {
      expect(
        useCommentThreadsStore.getState().activeByEpicId[scope.epicId],
      ).toBe("posted");
    });
    expect(createThread).toHaveBeenCalledWith(
      expect.objectContaining({
        artifactId: "deck",
        artifactType: "file",
        anchor: {
          kind: "element",
          artboard: "Slide 1",
          elementId: scope.sha256 + ":2",
          label: "Slide 1 · Open the report",
        },
      }),
    );
    const pin = node.querySelector("button");
    if (pin === null) throw new Error("Expected a comment pin");
    const scroll = vi.fn();
    node.scrollIntoView = scroll;
    fireEvent.click(pin);
    expect(useCommentThreadsStore.getState().activeByEpicId[scope.epicId]).toBe(
      "saved",
    );
    expect(useLeftPanelStore.getState().getActivePanelId(scope.viewTabId)).toBe(
      "comments",
    );
    scroll.mockClear();
    act(() => {
      requestCommentThreadAnchorReveal(
        { ...scope, tileInstanceId: scope.tileId },
        "saved",
      );
    });
    expect(scroll).toHaveBeenCalled();
  });

  // The slides are behind a shadow boundary, so a press on one reaches the
  // window as a press on the viewer's host element.
  it.each([
    {
      on: "a slide",
      target: () => shadowRootOf().querySelectorAll("section.pptx-slide")[1],
      asked: 1,
    },
    {
      on: "the viewer's toolbar",
      target: () => screen.getByText(`/ ${DECK.slides.length}`),
      asked: 0,
    },
  ])(
    "asks $asked times at a press on $on, with words in the comment box",
    async ({ target, asked }) => {
      stubFetchWith(buildPptx(DECK));
      const previousThreads = useCommentThreadsStore.getState();
      const session = openStoreForTest({
        epicId: comments.scope.epicId,
        userId: "viewer",
        factories: silentLaneFactories(),
        writeCommand: null,
      });
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
      onTestFinished(() => {
        cleanup();
        session.dispose();
        confirm.mockRestore();
        useCommentThreadsStore.setState(previousThreads);
      });
      render(
        <QueryClientProvider client={new QueryClient()}>
          <EpicSessionContext value={session}>
            <FileCommentContext value={comments.scope}>
              <PptxPreview {...baseProps({})} />
            </FileCommentContext>
          </EpicSessionContext>
        </QueryClientProvider>,
      );
      fireEvent.click(
        await screen.findByRole("button", { name: "Comments, 1 open" }),
      );
      const shape = shadowRootOf()
        .querySelector("a[href]")
        ?.closest<HTMLElement>(".pptx-el");
      if (!shape) throw new Error("Expected linked shape");
      fireEvent.keyDown(shape, { key: "Enter" });
      typeIntoEditor(composerEditorAt(0), "Please review the report");

      fireEvent.pointerDown(target());

      expect(confirm).toHaveBeenCalledTimes(asked);
      expect(composerEditorAt(0).getText()).toBe("Please review the report");
    },
  );

  it.each([
    { what: "an open thread with no place on the deck", sha: "b", opens: true },
    { what: "only threads placed on it", sha: "a", opens: false },
  ])(
    "opens the Comments panel when Comments is pressed with $what: $opens",
    async ({ sha, opens }) => {
      stubFetchWith(buildPptx(DECK));
      const threads = comments.threads;
      const previousPanels = useLeftPanelStore.getState();
      const session = openStoreForTest({
        epicId: comments.scope.epicId,
        userId: "viewer",
        factories: silentLaneFactories(),
        writeCommand: null,
      });
      onTestFinished(() => {
        cleanup();
        session.dispose();
        comments.threads = threads;
        useLeftPanelStore.setState(previousPanels);
      });
      comments.threads = threads.map((thread) => ({
        ...thread,
        data: { ...thread.data, elementId: sha.repeat(64) + ":2" },
      }));
      render(
        <QueryClientProvider client={new QueryClient()}>
          <EpicSessionContext value={session}>
            <FileCommentContext value={comments.scope}>
              <PptxPreview {...baseProps({})} />
            </FileCommentContext>
          </EpicSessionContext>
        </QueryClientProvider>,
      );

      fireEvent.click(
        await screen.findByRole("button", { name: "Comments, 1 open" }),
      );

      expect(
        useLeftPanelStore.getState().commentsActiveByTabId[
          comments.scope.viewTabId
        ] ?? false,
      ).toBe(opens);
    },
  );

  it.each(["tile", "tile-second"])(
    "scrolls only the pane a pin was pressed in, of two that show the deck: %s",
    async (pressed) => {
      stubFetchWith(buildPptx(DECK));
      const previousThreads = useCommentThreadsStore.getState();
      const previousPanels = useLeftPanelStore.getState();
      // A pin press brings the task's comments panel forward.
      const session = openStoreForTest({
        epicId: comments.scope.epicId,
        userId: "viewer",
        factories: silentLaneFactories(),
        writeCommand: null,
      });
      onTestFinished(() => {
        cleanup();
        session.dispose();
        useCommentThreadsStore.setState(previousThreads);
        useLeftPanelStore.setState(previousPanels);
        leaveEveryTile();
      });
      const panes = await Promise.all(
        ["tile", "tile-second"].map((tileId) => openDeckIn(session, tileId)),
      );
      // The first stays in front, as on a phone that shows two tiles.
      showTiles(comments.scope.viewTabId, ["tile", "tile-second"], "tile");
      act(() => activateTile(pressed, comments.scope.artifactId));

      for (const { tileId, pin } of panes)
        if (tileId === pressed) fireEvent.click(pin);

      expect(panes.map(({ scroll }) => scroll.mock.calls.length > 0)).toEqual(
        panes.map(({ tileId }) => tileId === pressed),
      );
    },
  );

  it.each([
    { holds: "another artifact", artifactInA: "another-artifact" },
    { holds: "the same artifact", artifactInA: "deck" },
  ])(
    "shows a pressed pin's place in its own tile, with $holds in the tile in front",
    async ({ artifactInA }) => {
      stubFetchWith(buildPptx(DECK));
      const previousThreads = useCommentThreadsStore.getState();
      const previousPanels = useLeftPanelStore.getState();
      const session = openStoreForTest({
        epicId: comments.scope.epicId,
        userId: "viewer",
        factories: silentLaneFactories(),
        writeCommand: null,
      });
      onTestFinished(() => {
        cleanup();
        session.dispose();
        useCommentThreadsStore.setState(previousThreads);
        useLeftPanelStore.setState(previousPanels);
      });
      showTiles(comments.scope.viewTabId, ["A", "B"], "A");
      const inA = vi.fn(() => true);
      registerShownSurface(
        {
          epicId: comments.scope.epicId,
          artifactId: artifactInA,
          tileInstanceId: "A",
        },
        inA,
      );
      const { pin, scroll } = await openDeckIn(session, "B");

      fireEvent.click(pin);

      expect(scroll).toHaveBeenCalled();
      expect(inA).not.toHaveBeenCalled();
    },
  );

  it("moves nothing and raises no toast for a deleted thread, and still brings the next opened thread into view", async () => {
    stubFetchWith(buildPptx(DECK));
    const previousThreads = useCommentThreadsStore.getState();
    const previousPanels = useLeftPanelStore.getState();
    const session = openStoreForTest({
      epicId: comments.scope.epicId,
      userId: "viewer",
      factories: silentLaneFactories(),
      writeCommand: null,
    });
    onTestFinished(() => {
      cleanup();
      session.dispose();
      useCommentThreadsStore.setState(previousThreads);
      useLeftPanelStore.setState(previousPanels);
    });
    putTileInFront(comments.scope.viewTabId, "tile");
    const { scroll } = await openDeckIn(session, "tile");
    const toasts = toast.getHistory().length;
    const open = (threadId: string): void => {
      act(() =>
        openCommentThread(
          { ...comments.scope, tileInstanceId: "tile", usesModal: false },
          threadId,
        ),
      );
    };

    open("deleted-thread");

    expect(scroll).not.toHaveBeenCalled();
    expect(toast.getHistory()).toHaveLength(toasts);

    open("saved");

    expect(scroll).toHaveBeenCalledOnce();
  });

  it("leaves a thread's place to the named pane while its deck loads", async () => {
    const previousThreads = useCommentThreadsStore.getState();
    const session = openStoreForTest({
      epicId: comments.scope.epicId,
      userId: "viewer",
      factories: silentLaneFactories(),
      writeCommand: null,
    });
    const scroll = vi
      .spyOn(HTMLElement.prototype, "scrollIntoView")
      .mockImplementation(() => undefined);
    onTestFinished(() => {
      cleanup();
      session.dispose();
      scroll.mockRestore();
      useCommentThreadsStore.setState(previousThreads);
    });
    const deckIn = (tileId: string) =>
      render(
        <QueryClientProvider client={new QueryClient()}>
          <EpicSessionContext value={session}>
            <FileCommentContext value={{ ...comments.scope, tileId }}>
              <PptxPreview {...baseProps({})} />
            </FileCommentContext>
          </EpicSessionContext>
        </QueryClientProvider>,
      ).container;
    putTileInFront(comments.scope.viewTabId, "tile");
    stubFetchWith(buildPptx(DECK));
    const behind = deckIn("tile-second");
    await within(behind).findByRole("button", { name: "Comments, 1 open" });
    const front = Promise.withResolvers<{ blob: () => Promise<Blob> }>();
    vi.stubGlobal(
      "fetch",
      vi.fn(() => front.promise),
    );
    const inFront = deckIn("tile");

    act(() => {
      useCommentThreadsStore
        .getState()
        .setActiveThread(comments.scope.epicId, "saved");
      requestCommentThreadAnchorReveal(
        { ...comments.scope, tileInstanceId: "tile" },
        "saved",
      );
    });
    expect(scroll).not.toHaveBeenCalled();
    front.resolve({
      blob: () => Promise.resolve(new Blob([buildPptx(DECK).slice()])),
    });

    await waitFor(() => expect(scroll).toHaveBeenCalled());
    expect(
      scroll.mock.contexts.map((node) => {
        const root = node instanceof Node ? node.getRootNode() : null;
        return root instanceof ShadowRoot && inFront.contains(root.host);
      }),
    ).toEqual([true]);
  });

  it("says nothing of where threads are until the deck is drawn", async () => {
    const session = openStoreForTest({
      epicId: comments.scope.epicId,
      userId: "viewer",
      factories: silentLaneFactories(),
      writeCommand: null,
    });
    onTestFinished(() => {
      cleanup();
      session.dispose();
    });
    const file = Promise.withResolvers<{ blob: () => Promise<Blob> }>();
    vi.stubGlobal(
      "fetch",
      vi.fn(() => file.promise),
    );
    const positions = renderHook(() =>
      useArtifactAnchorPositions(
        comments.scope.epicId,
        comments.scope.artifactId,
      ),
    );
    render(
      <QueryClientProvider client={new QueryClient()}>
        <EpicSessionContext value={session}>
          <FileCommentContext value={comments.scope}>
            <PptxPreview {...baseProps({})} />
          </FileCommentContext>
        </EpicSessionContext>
      </QueryClientProvider>,
    );
    expect(positions.result.current).toBe(EMPTY_ANCHOR_POSITION_MAP);

    file.resolve({
      blob: () => Promise.resolve(new Blob([buildPptx(DECK).slice()])),
    });

    await waitFor(() =>
      expect([...positions.result.current.positions.keys()]).toEqual(["saved"]),
    );
  });

  it("opens an external hyperlink through the markdown link policy", async () => {
    await renderDeck(DECK, {});
    const anchor = shadowRootOf().querySelector<HTMLAnchorElement>(
      'a[href="https://example.com/report"]',
    );
    if (anchor === null) throw new Error("missing hyperlink");

    fireEvent.click(anchor);

    expect(state.openLink).toHaveBeenCalledWith(
      "https://example.com/report",
      "markdown",
      expect.objectContaining({ button: 0 }),
    );
  });

  it("navigates to the target slide when an internal slide-jump link is clicked", async () => {
    await renderDeck(DECK, {});
    const jump = shadowRootOf().querySelector<HTMLAnchorElement>(
      'a[data-slide-target="3"]',
    );
    if (jump === null) throw new Error("missing slide-jump link");

    fireEvent.click(jump);

    expect(screen.getByLabelText<HTMLInputElement>("Slide number").value).toBe(
      "3",
    );
    expect(state.openLink).not.toHaveBeenCalled();
  });

  it("renders wrap=none, multi-viewBox custGeom, vertical crop offsets, unsupported connectors and alpha lists safely", async () => {
    const noWrapAndList = shapeXml({
      id: 2,
      box: BOX,
      preset: "rect",
      spPrExtra: "",
      cNvPrChildren: "",
      bodyPrAttrs: 'wrap="none"',
      paragraphs: paragraphXml(
        '<a:pPr><a:buAutoNum type="alphaLcPeriod" startAt="3"/></a:pPr>',
        runXml("Single line", ""),
      ),
    });
    const multiPathCustom = `<p:sp><p:nvSpPr><p:cNvPr id="3" name="MultiPath"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>${BOX}<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/><a:rect l="0" t="0" r="r" b="b"/><a:pathLst><a:path w="100" h="100"><a:moveTo><a:pt x="0" y="0"/></a:moveTo><a:lnTo><a:pt x="100" y="100"/></a:lnTo></a:path><a:path w="200" h="200"><a:moveTo><a:pt x="0" y="0"/></a:moveTo><a:lnTo><a:pt x="200" y="200"/></a:lnTo></a:path></a:pathLst></a:custGeom><a:solidFill><a:srgbClr val="112233"/></a:solidFill></p:spPr></p:sp>`;
    const croppedPic = `<p:pic><p:nvPicPr><p:cNvPr id="4" name="Crop" descr="Cropped"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rIdPng"/><a:srcRect t="20000"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${BOX}</p:spPr></p:pic>`;
    const bentCxn = `<p:cxnSp><p:nvCxnSpPr><p:cNvPr id="5" name="Bent4"/><p:cNvCxnSpPr/><p:nvPr/></p:nvCxnSpPr><p:spPr>${BOX}<a:prstGeom prst="bentConnector4"><a:avLst/></a:prstGeom><a:ln w="12700"><a:solidFill><a:srgbClr val="000000"/></a:solidFill></a:ln></p:spPr></p:cxnSp>`;

    await renderDeck(
      {
        ...BASE_DECK,
        media: { "ppt/media/image1.png": pngHeader(10, 10) },
        slides: [
          {
            ...BASE_SLIDE,
            shapes: noWrapAndList + multiPathCustom + croppedPic + bentCxn,
            rels: [
              relationship({
                id: "rIdPng",
                type: "image",
                target: "../media/image1.png",
                external: false,
              }),
            ],
          },
        ],
      },
      {},
    );

    const shadow = shadowRootOf();
    const styleText = shadow.querySelector("style")?.textContent ?? "";
    expect(styleText).toContain(".pptx-text.pptx-nowrap p");
    expect(styleText).toContain(".pptx-text a");
    expect(styleText).toContain("z-index: 2");
    expect(shadow.querySelector(".pptx-text.pptx-nowrap")).not.toBeNull();
    expect(shadow.textContent).toContain("c.");

    const nestedSvgs = Array.from(shadow.querySelectorAll("svg svg"));
    expect(nestedSvgs.map((svg) => svg.getAttribute("viewBox"))).toEqual([
      "0 0 100 100",
      "0 0 200 200",
    ]);

    await waitFor(() =>
      expect(shadow.querySelector('img[alt="Cropped"]')).not.toBeNull(),
    );
    const img = shadow.querySelector<HTMLImageElement>('img[alt="Cropped"]');
    expect(img?.style.position).toBe("absolute");
    expect(img?.style.top).toBe("-25%");
    expect(img?.style.marginTop).toBe("");

    const connectorPath = shadow.querySelector(
      'svg:not([preserveAspectRatio]) path[fill="none"]',
    );
    expect(connectorPath?.getAttribute("d")).toMatch(/^M 0 0 L /);
  });

  it("maps internal slide-jump targets to the matching rendered slide when an earlier slide part is missing", async () => {
    const NS_DECL =
      'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
    const jumpShape = shapeXml({
      id: 2,
      box: BOX,
      preset: "rect",
      spPrExtra: "",
      cNvPrChildren: "",
      bodyPrAttrs: "",
      paragraphs: paragraphXml(
        "",
        runXml(
          "Go to slide 3",
          '<a:hlinkClick r:id="rIdJump3" action="ppaction://hlinksldjump"/>',
        ),
      ),
    });
    const slideDoc = (shapes: string): Uint8Array =>
      strToU8(
        `<p:sld ${NS_DECL}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${shapes}</p:spTree></p:cSld></p:sld>`,
      );
    const bytes = zipSync({
      "ppt/presentation.xml": strToU8(
        `<p:presentation ${NS_DECL}><p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/><p:sldId id="258" r:id="rId3"/><p:sldId id="259" r:id="rId4"/></p:sldIdLst><p:sldSz cx="9144000" cy="5143500"/></p:presentation>`,
      ),
      "ppt/_rels/presentation.xml.rels": strToU8(
        `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relationship({ id: "rId1", type: "slide", target: "slides/slide1.xml", external: false })}${relationship({ id: "rId2", type: "slide", target: "slides/slide2.xml", external: false })}${relationship({ id: "rId3", type: "slide", target: "slides/slide3.xml", external: false })}${relationship({ id: "rId4", type: "slide", target: "slides/slide4.xml", external: false })}</Relationships>`,
      ),
      "ppt/slides/slide1.xml": slideDoc(jumpShape),
      "ppt/slides/_rels/slide1.xml.rels": strToU8(
        `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relationship({ id: "rIdJump3", type: "slide", target: "slide3.xml", external: false })}</Relationships>`,
      ),
      // slide2.xml is intentionally absent so rendered pages are [slide 1, slide 3, slide 4].
      "ppt/slides/slide3.xml": slideDoc(""),
      "ppt/slides/slide4.xml": slideDoc(""),
    });

    stubFetchWith(bytes);
    render(<PptxPreview {...baseProps({})} />);
    await waitFor(() =>
      expect(
        shadowRootOf().querySelectorAll("section.pptx-slide"),
      ).toHaveLength(3),
    );

    const jump = shadowRootOf().querySelector<HTMLAnchorElement>(
      'a[data-slide-target="3"]',
    );
    if (jump === null) throw new Error("missing jump link to slide 3");
    fireEvent.click(jump);

    // Slide 3 is the 2nd rendered page (not the 3rd, which is slide 4).
    expect(screen.getByLabelText<HTMLInputElement>("Slide number").value).toBe(
      "2",
    );
  });

  it.each([
    ["bytes that are not a ZIP", strToU8("this is not a presentation")],
    [
      "a legacy .ppt container",
      Uint8Array.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0]),
    ],
  ])("reports a render failure for %s", async (_label, bytes) => {
    stubFetchWith(bytes);
    const onRenderFailure = vi.fn();

    render(<PptxPreview {...baseProps({ onRenderFailure })} />);

    await waitFor(() => expect(onRenderFailure).toHaveBeenCalledTimes(1));
    expect(state.warn).toHaveBeenCalledWith(
      "pptx-preview: document failed to open",
      { error: "Presentation is not a valid .pptx ZIP package" },
    );
  });
});
