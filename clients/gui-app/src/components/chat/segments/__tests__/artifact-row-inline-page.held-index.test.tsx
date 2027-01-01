/** The inline page of a chat turn across a hold of the task's index. */
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { use, useEffect, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { markerOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { ChatAttachmentScopeContext } from "@/components/chat/chat-attachment-scope-context";
import { ArtifactRow } from "@/components/chat/segments/artifact-row";
import { useAuthStore } from "@/stores/auth/auth-store";
import { createDetachableIndex } from "@/components/epic-canvas/renderers/__tests__/detachable-index";
import {
  createSavedRecords,
  savedArtifact,
} from "@/components/epic-canvas/renderers/__tests__/saved-records";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import {
  confirmedHead,
  placed,
  resetSessionReads,
  sessionReads,
  sessionRequester,
} from "@/components/epic-canvas/renderers/__tests__/index-lane-session-reads";
import { HtmlArtifactLinkContext } from "@/components/html-artifact/html-artifact-link-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { SandboxSource } from "@/components/sandbox/sandbox-frame";
import { NO_OUTSIDE_REFERENCE } from "@/lib/sandbox/artifact-serving";
import type { SandboxArtifactLink } from "@/lib/sandbox/bridge-host";
import {
  createIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { setTestEpicSessionHostClientResolver } from "@/lib/registries/test-support/epic-session-controller-test-support";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { ChatFindForceTileInstanceIdContext } from "@/stores/chats/chat-find-force-store-context";
import {
  HEAD_SHA,
  STAMP,
  makeArtifactReadClient,
  scopeWithClient,
} from "./artifact-row-fixtures";

const EPIC_ID = "epic-row-held-index";
const TAB_ID = "tab-row-held-index";

const mocks = vi.hoisted(() => ({
  sessionClient: null as HostClient<
    import("@/lib/host").HostRpcRegistry
  > | null,
  frameMounts: 0,
  source: null as SandboxSource | null,
  openPageLink: null as
    | ((link: SandboxArtifactLink, documentSignal: AbortSignal) => void)
    | null,
  openTile: vi.fn(() => null),
  toast: vi.fn<(message: string) => void>(),
}));

vi.mock("sonner", async (importOriginal) => ({
  ...(await importOriginal<typeof import("sonner")>()),
  toast: mocks.toast,
}));

vi.mock("@/components/sandbox/sandbox-frame", () => ({
  SandboxFrame: (props: { readonly source: SandboxSource }) => {
    mocks.openPageLink = use(HtmlArtifactLinkContext);
    mocks.source = props.source;
    useEffect(() => {
      mocks.frameMounts += 1;
    }, []);
    return <div data-testid="sandbox-frame" />;
  },
}));
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: mocks.openTile }),
}));
vi.mock("@/hooks/ui/use-coarse-pointer", () => ({
  useCoarsePointer: () => false,
}));
vi.mock("@/components/html-artifact/html-artifact-download-button", () => ({
  HtmlArtifactDownloadButton: () => null,
}));
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));
vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostSupportsMethod: () => true,
}));
vi.mock("@/hooks/host/use-host-query", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/host/use-host-query")>()),
  useHostQuery: () => ({
    data: undefined,
    isPending: false,
    isError: false,
    isFetching: false,
    refetch: () => undefined,
  }),
}));
vi.mock("@/hooks/comments/use-frame-comments-enabled", () => ({
  useFrameCommentsEnabled: () => true,
}));
vi.mock("@/hooks/comments/use-frame-comment-threads", () => ({
  useFrameCommentThreads: () => [],
}));
vi.mock("@/components/comments/anchored-draft-popover", () => ({
  AnchoredDraftPopover: () => null,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => null,
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => mocks.sessionClient,
}));
vi.mock("@/lib/host/use-durable-stream-transport", async () => {
  const { fakeDurableStreamTransports } =
    await import("@/lib/host/test-support/fake-durable-stream-transport");
  return {
    useDurableStreamTransportFactory: () =>
      fakeDurableStreamTransports().opener,
  };
});
vi.mock("@/hooks/host/use-effective-host-id", async () => {
  const { mockLocalHostEntry } =
    await import("@traycer-clients/shared/host-client/mock/mock-host-directory");
  return {
    useEffectiveHostId: () => mockLocalHostEntry.hostId,
    useDerivedEffectiveHostId: () => mockLocalHostEntry.hostId,
  };
});

const SCOPE = {
  ...scopeWithClient(
    makeArtifactReadClient(() =>
      Promise.reject(new Error("the frame shim reads nothing")),
    ),
  ),
  epicId: EPIC_ID,
};

let rig: IndexLaneRig;

function clickPageLink(href: string): void {
  const open = mocks.openPageLink;
  if (open === null) return;
  act(() =>
    open(
      {
        href,
        pagePath: "report/index.html",
        pageUrl: "traycer-artifact://artifact-page--m1/report/index.html",
      },
      new AbortController().signal,
    ),
  );
}

const { DetachableIndex, detach: detachIndex } = createDetachableIndex();

/** The session that comes back reads under another authority. */
async function reattachIndex(): Promise<void> {
  await act(async () => {
    rig.lane.changeAuthorityEpoch("authority-2");
    rig.serveCurrentEpoch();
    await Promise.resolve();
  });
  act(() => detachIndex(false));
}

let loseAccess: () => void;

function signInAs(userId: string): void {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId, userName: userId, email: `${userId}@example.test` },
      { userId, username: userId },
      [],
    );
}

function WhenSessionOpen(props: { readonly children: ReactNode }): ReactNode {
  const handle = useMaybeOpenEpicHandle();
  useEffect(() => {
    loseAccess = () => handle?.store.setState({ accessLost: true });
  }, [handle]);
  return handle === null ? null : props.children;
}

beforeEach(() => {
  mocks.frameMounts = 0;
  mocks.openPageLink = null;
  mocks.openTile.mockClear();
  mocks.toast.mockClear();
  resetSessionReads();
  rig = createIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID, lane: true });
  mocks.sessionClient = sessionRequester(
    rig.questions.hostClient,
    sessionReads,
  );
  setTestEpicSessionHostClientResolver(() => mocks.sessionClient);
});

afterEach(() => {
  cleanup();
  disposeIndexLaneRig();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  mocks.sessionClient = null;
});

/** The turn's inline row for the HTML page `page`, inside `viewTabId`. */
function renderRow(viewTabId: string | null): void {
  renderRowIn(DetachableIndex, viewTabId);
}

function renderRowIn(
  Task: (props: { readonly children: ReactNode }) => ReactNode,
  viewTabId: string | null,
): void {
  rig.lane.upsert([
    placed(
      {
        id: "page",
        kind: "html",
        folderName: "report",
        layout: "folder",
        relativePath: null,
        parentId: null,
      },
      confirmedHead({ "index.html": HEAD_SHA }, 2_000),
    ),
  ]);
  render(
    <rig.Wrapper>
      <WhenSessionOpen>
        <TooltipProvider>
          <ChatFindForceTileInstanceIdContext value="chat-tile">
            <EpicViewTabContext value={viewTabId}>
              <TabHostContext.Provider value="host-1">
                <Task>
                  <ChatAttachmentScopeContext.Provider value={SCOPE}>
                    <ArtifactRow
                      toolCallId="tool-call-1"
                      artifact={{
                        ...STAMP,
                        artifactId: "page",
                        title: "Report",
                      }}
                      fallback={<div data-testid="fallback" />}
                    />
                  </ChatAttachmentScopeContext.Provider>
                </Task>
              </TabHostContext.Provider>
            </EpicViewTabContext>
          </ChatFindForceTileInstanceIdContext>
        </TooltipProvider>
      </WhenSessionOpen>
    </rig.Wrapper>,
  );
}

function holdIndex(): void {
  act(() => rig.lane.setIndexConfirmed(false));
  expect(
    getEpicSessionController().readArtifactIndexSession(EPIC_ID),
  ).toBeNull();
}

describe("a chat turn's inline page across a hold of the task's index", () => {
  it("keeps the same frame on its page through the hold and after it", async () => {
    renderRow(null);
    const frame = await screen.findByTestId("sandbox-frame");

    holdIndex();

    expect(screen.queryByText("Loading artifact")).toBeNull();
    expect(screen.queryByTestId("sandbox-frame")).toBe(frame);

    act(() => rig.lane.setIndexConfirmed(true));

    expect(screen.queryByTestId("sandbox-frame")).toBe(frame);
  });

  it("disables Open in panel during the hold, and opens the tile once after it", async () => {
    renderRow(null);
    await screen.findByTestId("sandbox-frame");
    const user = userEvent.setup();

    holdIndex();

    const held = screen.getByRole("button", { name: "Open in panel" });
    expect(held).toHaveProperty("disabled", true);
    await user.click(held);
    expect(mocks.openTile).not.toHaveBeenCalled();

    act(() => rig.lane.setIndexConfirmed(true));
    await user.click(screen.getByRole("button", { name: "Open in panel" }));

    expect(mocks.openTile).toHaveBeenCalledTimes(1);
  });

  it("says it was deleted, with nothing to open, once the hold ends on a page deleted during it", async () => {
    renderRow(null);
    const frame = await screen.findByTestId("sandbox-frame");
    holdIndex();
    act(() => rig.lane.remove([markerOf("page")]));
    expect(screen.queryByTestId("sandbox-frame")).toBe(frame);

    act(() => rig.lane.setIndexConfirmed(true));

    expect(await screen.findByText("This artifact was deleted.")).toBeTruthy();
    expect(screen.queryByTestId("sandbox-frame")).toBeNull();
    expect(screen.queryByRole("button", { name: "Open in panel" })).toBeNull();
  });

  it("keeps one mounted frame inside a task tab, and opens no page link during the hold", async () => {
    rig.questions.answer("resolvePaths", (request) => ({
      kind: "answer",
      paths: request.paths.map((path) => ({
        path,
        resolved: {
          result: "artifact",
          artifactId: "sibling",
          artifactKind: "html",
          title: "Sibling",
          naming: "confirmed",
          object: { coverage: "unavailable" },
        },
      })),
    }));
    renderRow(TAB_ID);
    const frame = await screen.findByTestId("sandbox-frame");
    expect(mocks.openPageLink).not.toBeNull();
    clickPageLink("../sibling/index.html");
    await waitFor(() =>
      expect(rig.questions.requests("resolvePaths")).toHaveLength(1),
    );
    await waitFor(() => expect(mocks.openTile).toHaveBeenCalledTimes(1));
    expect(mocks.frameMounts).toBe(1);

    holdIndex();

    expect(screen.queryByTestId("sandbox-frame")).toBe(frame);
    expect(mocks.frameMounts).toBe(1);
    clickPageLink("../sibling/index.html");
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(mocks.openTile).toHaveBeenCalledTimes(1);

    act(() => rig.lane.setIndexConfirmed(true));

    expect(screen.queryByTestId("sandbox-frame")).toBe(frame);
    expect(mocks.frameMounts).toBe(1);
  });

  it.each(["../sibling/index.html", "/sibling/"])(
    "says it couldn't open the link %s pressed during a hold, and opens no tile",
    async (href) => {
      renderRow(TAB_ID);
      await screen.findByTestId("sandbox-frame");
      holdIndex();

      clickPageLink(href);

      expect(mocks.toast).toHaveBeenCalledWith("Couldn't open link");
      expect(mocks.openTile).not.toHaveBeenCalled();
    },
  );

  it("drops the held page at once when another person signs in", async () => {
    signInAs("first-viewer");
    renderRow(null);
    const frame = await screen.findByTestId("sandbox-frame");
    act(() => detachIndex(true));
    expect(screen.queryByTestId("sandbox-frame")).toBe(frame);

    act(() => signInAs("second-viewer"));

    expect(screen.queryByTestId("sandbox-frame")).toBeNull();
  });

  it("drops the held page once access to the task is lost", async () => {
    renderRow(null);
    const frame = await screen.findByTestId("sandbox-frame");
    act(() => detachIndex(true));
    expect(screen.queryByTestId("sandbox-frame")).toBe(frame);

    act(() => loseAccess());

    expect(screen.queryByTestId("sandbox-frame")).toBeNull();
  });

  it.each([null, TAB_ID])(
    "keeps the same frame while the task's index is taken away and given back (tab %s)",
    async (viewTabId) => {
      renderRow(viewTabId);
      const frame = await screen.findByTestId("sandbox-frame");

      act(() => detachIndex(true));

      expect(screen.queryByTestId("sandbox-frame")).toBe(frame);
      expect(screen.queryByText("Loading artifact")).toBeNull();
      expect(
        screen.getByRole("button", { name: "Open in panel" }),
      ).toHaveProperty("disabled", true);

      await reattachIndex();

      expect(screen.queryByTestId("sandbox-frame")).toBe(frame);
      expect(mocks.frameMounts).toBe(1);
      await waitFor(() =>
        expect(
          screen.getByRole("button", { name: "Open in panel" }),
        ).toHaveProperty("disabled", false),
      );
    },
  );
});

async function pickFromVersionMenu(row: RegExp): Promise<void> {
  const user = userEvent.setup();
  await user.click(
    screen.getByRole("button", { name: /HTML version history/ }),
  );
  await user.click(screen.getByRole("menuitemradio", { name: row }));
}

describe("a chat turn's inline page of a task that opens on its saved records", () => {
  /** The card on its saved page. */
  async function openOnRecords() {
    const saved = createSavedRecords(
      savedArtifact("html", { "index.html": HEAD_SHA }),
    );
    renderRowIn(saved.OpensOnSavedRecords, TAB_ID);
    await screen.findByTestId("sandbox-frame");
    return saved;
  }

  function outsideResolver() {
    const source = mocks.source;
    if (source?.kind !== "artifact") throw new Error("no artifact is drawn");
    return source.resolveOutsideReference;
  }

  /** The card on its saved page, and the index attached with nothing said yet. */
  async function attachUnanswered() {
    const saved = await openOnRecords();
    const frame = screen.getByTestId("sandbox-frame");
    rig.lane.mode = "queued";
    act(() => saved.attachIndex());
    return { saved, frame };
  }

  async function answer(): Promise<void> {
    await act(async () => {
      rig.lane.mode = "sync";
      rig.lane.flush();
      await Promise.resolve();
    });
  }

  it("keeps one mounted frame until its index answers, and after it", async () => {
    const { frame } = await attachUnanswered();
    expect(screen.queryByTestId("sandbox-frame")).toBe(frame);
    // Where the page is now is not known yet, so nor is what its links name.
    clickPageLink("../sibling/index.html");

    await answer();
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Open in panel" }),
      ).toHaveProperty("disabled", false),
    );
    clickPageLink("../sibling/index.html");
    await waitFor(() =>
      expect(rig.questions.requests("resolvePaths")).toHaveLength(1),
    );

    expect(screen.queryByTestId("sandbox-frame")).toBe(frame);
    expect(mocks.frameMounts).toBe(1);
  });

  it("looks outside Latest in one way through the hand-over, so its page is not loaded again", async () => {
    const saved = await openOnRecords();
    await pickFromVersionMenu(/Latest/);
    const before = outsideResolver();
    rig.lane.mode = "queued";
    act(() => saved.attachIndex());

    await answer();
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Open in panel" }),
      ).toHaveProperty("disabled", false),
    );

    expect(outsideResolver()).toBe(before);
    expect(before).not.toBe(NO_OUTSIDE_REFERENCE);
  });

  it("says the page was deleted once its index does", async () => {
    await attachUnanswered();
    act(() => rig.lane.remove([markerOf("page")]));

    await answer();

    expect(await screen.findByText("This artifact was deleted.")).toBeTruthy();
    expect(screen.queryByTestId("sandbox-frame")).toBeNull();
  });

  it("drops the saved page once access to the task is lost", async () => {
    const { saved, frame } = await attachUnanswered();
    expect(screen.queryByTestId("sandbox-frame")).toBe(frame);

    act(() => saved.loseAccess());

    expect(screen.queryByTestId("sandbox-frame")).toBeNull();
  });
});
