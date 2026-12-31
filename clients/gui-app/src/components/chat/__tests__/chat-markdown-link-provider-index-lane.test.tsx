/**
 * A same-task artifact-shaped chat link under the real
 * `ChatMarkdownLinkProvider` and `buildChatLinkPolicy`, on a task read through
 * the index lane. The chat's own computer is unreachable (its client is
 * `null`, its id is not the serving one): the path is resolved by
 * `epic.index.resolvePaths` on the computer serving the task alone, and no
 * projection row is bound for the result.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClientProvider } from "@tanstack/react-query";
import { use, type ReactNode } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { EpicIndexResolvedPath } from "@traycer/protocol/host/epic/index-questions";
import { ChatMarkdownLinkProvider } from "@/components/chat/chat-markdown-link-provider";
import {
  ChatAttachmentScopeContext,
  type ChatAttachmentScopeValue,
} from "@/components/chat/chat-attachment-scope-context";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import type { EpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import {
  MarkdownLinkContext,
  type MarkdownFileLink,
} from "@/markdown/links/markdown-link-context";
import {
  createIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import {
  __getOpenEpicRegistryForTests,
  getEpicSessionHandleHostId,
} from "@/lib/registries/epic-session-registry";
import {
  epicIndexConfirmationOf,
  useEpicIndexQuestion,
} from "@/hooks/epic/use-epic-index-question";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { readHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { TILE_NOT_PLACED } from "@/stores/epics/canvas/actions";

const EPIC_ID = "epic-chat-link";
const TAB_ID = "tab-chat-link";
const CHAT_HOST_ID = "host-chat-unreachable";
const LOGICAL_PATH = "tickets/known";

const spies = vi.hoisted(() => ({
  openTile: vi.fn<EpicTileNavigation["openTile"]>(() => null),
  openTileReportingPlacement:
    vi.fn<EpicTileNavigation["openTileReportingPlacement"]>(),
  toast: vi.fn<(message: string) => void>(),
  navigate: vi.fn(),
  hostClient: null as HostClient<import("@/lib/host").HostRpcRegistry> | null,
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => spies.navigate,
}));
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({
    openTile: spies.openTile,
    openTileReportingPlacement: spies.openTileReportingPlacement,
  }),
}));
vi.mock("sonner", () => ({ toast: (message: string) => spies.toast(message) }));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => null,
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
}));
// The chat's computer has no client; every other id is the serving computer.
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    hostId === CHAT_HOST_ID ? null : spies.hostClient,
}));
vi.mock("@/lib/host/use-durable-stream-transport", async () => {
  const { fakeDurableStreamTransports } =
    await import("@/lib/host/test-support/fake-durable-stream-transport");
  return {
    useDurableStreamTransportFactory: () =>
      fakeDurableStreamTransports().opener,
  };
});
// The fake requester is addressed to the shared local entry; the session's
// serving host must be that same id, as the app checks.
vi.mock("@/hooks/host/use-effective-host-id", async () => {
  const { mockLocalHostEntry } =
    await import("@traycer-clients/shared/host-client/mock/mock-host-directory");
  return {
    useEffectiveHostId: () => mockLocalHostEntry.hostId,
    useDerivedEffectiveHostId: () => mockLocalHostEntry.hostId,
  };
});

const CHAT_SCOPE: ChatAttachmentScopeValue = {
  epicId: EPIC_ID,
  chatId: "chat-1",
  hostId: CHAT_HOST_ID,
  servingHostId: CHAT_HOST_ID,
  computerOutOfReach: true,
  imageWaitsFor: null,
  hostVersion: null,
  client: null,
};

const LINK: MarkdownFileLink = {
  path: `/Users/me/.traycer/epics/${EPIC_ID}/artifacts/${LOGICAL_PATH}`,
  line: null,
  col: null,
  isDirectory: true,
  mustExist: false,
};

let rig: IndexLaneRig;

function LinkButton(props: { readonly link: MarkdownFileLink }) {
  const policy = use(MarkdownLinkContext);
  return (
    <button
      type="button"
      onClick={() => {
        policy?.openFileLink(props.link);
      }}
    >
      Open artifact
    </button>
  );
}

/** What each link in a chat's text does: read the policy, and draw again when it changes. */
function CountedLink(props: { readonly onDraw: () => void }): ReactNode {
  props.onDraw();
  use(MarkdownLinkContext);
  return null;
}

/**
 * Chat surfaces mount only under an open task session. The session provider
 * publishes `null` on its first render, so the real provider mounts once the
 * handle is published, as in the app.
 */
function WhenSessionOpen(props: { readonly children: ReactNode }): ReactNode {
  return useMaybeOpenEpicHandle() === null ? null : props.children;
}

function renderLink(link: MarkdownFileLink): void {
  render(
    <rig.Wrapper>
      <WhenSessionOpen>
        <TabHostContext.Provider value={CHAT_HOST_ID}>
          <ChatAttachmentScopeContext.Provider value={CHAT_SCOPE}>
            <ChatMarkdownLinkProvider tabId={TAB_ID} workspaceRoots={["/repo"]}>
              <LinkButton link={link} />
            </ChatMarkdownLinkProvider>
          </ChatAttachmentScopeContext.Provider>
        </TabHostContext.Provider>
      </WhenSessionOpen>
    </rig.Wrapper>,
  );
}

function artifactPath(naming: "confirmed" | "local"): EpicIndexResolvedPath {
  return {
    result: "artifact",
    artifactId: "artifact-known",
    artifactKind: "spec",
    title: "Known spec",
    naming,
    object: { coverage: "confirmed", object: null },
  };
}

function answerWith(resolved: EpicIndexResolvedPath): void {
  rig.questions.answer("resolvePaths", (request) => ({
    kind: "answer",
    paths: request.paths.map((path) => ({ path, resolved })),
  }));
}

function servingHostId(): string | null {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  return handle === null ? null : getEpicSessionHandleHostId(handle);
}

/** The registered session, read by task rather than through a second mount. */
async function confirmedSession(): Promise<string> {
  return waitFor(() => {
    const readiness = readHostReadiness(rig.questions.hostClient);
    if (!readiness.canExecute)
      throw new Error("the serving computer is not ready");
    if (
      servingHostId() === null ||
      servingHostId() !== readiness.hostId ||
      servingHostId() !== mockLocalHostEntry.hostId
    ) {
      throw new Error("the session is not served by the requester's computer");
    }
    const session =
      getEpicSessionController().readArtifactIndexSession(EPIC_ID);
    const confirmation =
      session === null ? null : epicIndexConfirmationOf(session);
    if (confirmation === null) throw new Error("no confirmed index session");
    return confirmation;
  });
}

function clickLink(): void {
  fireEvent.click(screen.getByRole("button", { name: "Open artifact" }));
}

function answerUnavailable(reason: "notOpen" | "loading"): void {
  rig.questions.answer("resolvePaths", { kind: "unavailable", reason });
}

async function clickExpectingFailure(): Promise<void> {
  const before = spies.toast.mock.calls.length;
  clickLink();
  await waitFor(() => expect(spies.toast).toHaveBeenCalledTimes(before + 1));
  expect(spies.toast).toHaveBeenLastCalledWith("Couldn't open link");
}

async function renewConfirmation(previous: string): Promise<void> {
  act(() => {
    rig.lane.setIndexConfirmed(false);
  });
  act(() => {
    rig.lane.setIndexConfirmed(true);
  });
  expect(await confirmedSession()).not.toBe(previous);
}

/** The task's own question hook, on the key the link asks under. */
function mountQuestionReader() {
  const session = getEpicSessionController().readArtifactIndexSession(EPIC_ID);
  if (session === null) throw new Error("no index session");
  return renderHook(
    () =>
      useEpicIndexQuestion({
        session,
        client: rig.questions.hostClient,
        method: "epic.index.resolvePaths",
        params: { epicId: EPIC_ID, paths: [LOGICAL_PATH] },
        enabled: true,
        keepPreviousAnswer: false,
      }),
    {
      wrapper: (props: { readonly children: ReactNode }) => (
        <QueryClientProvider client={rig.queryClient}>
          {props.children}
        </QueryClientProvider>
      ),
    },
  );
}

async function requestsSeen(count: number): Promise<void> {
  await waitFor(() => {
    expect(rig.questions.requests("resolvePaths")).toHaveLength(count);
  });
}

describe("a same-task artifact link in a chat whose computer is unreachable, on the index lane", () => {
  beforeEach(() => {
    window.localStorage.clear();
    spies.openTile.mockClear();
    spies.openTileReportingPlacement.mockReset();
    spies.openTileReportingPlacement.mockReturnValue({
      target: null,
      placement: TILE_NOT_PLACED,
    });
    spies.toast.mockClear();
    spies.navigate.mockReset();
    rig = createIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID, lane: true });
    spies.hostClient = rig.questions.hostClient;
  });

  afterEach(() => {
    cleanup();
    disposeIndexLaneRig();
    spies.hostClient = null;
  });

  it.each([
    { naming: "confirmed", suffix: "/index.md" },
    { naming: "local", suffix: "" },
  ] as const)(
    "opens the returned ID of a $naming-named Markdown artifact on the serving computer",
    async ({ naming, suffix }) => {
      answerWith(artifactPath(naming));

      renderLink({
        ...LINK,
        path: `${LINK.path}${suffix}`,
        isDirectory: suffix === "",
      });
      await confirmedSession();
      clickLink();

      await waitFor(() => {
        expect(spies.openTile).toHaveBeenCalledTimes(1);
      });
      expect(servingHostId()).not.toBeNull();
      expect(spies.openTile.mock.calls[0][0].node).toMatchObject({
        id: "artifact-known",
        type: "spec",
        name: "Known spec",
        hostId: servingHostId(),
      });
      // Only the index was asked: the unreachable chat computer never was.
      expect(rig.questions.allRequests()).toEqual([
        { epicId: EPIC_ID, paths: [`${LOGICAL_PATH}${suffix}`] },
      ]);
      expect(spies.toast).not.toHaveBeenCalled();
    },
  );

  it.each([
    { name: "unconfirmed", resolved: { result: "unconfirmed" } },
    { name: "ambiguous", resolved: { result: "ambiguous" } },
    { name: "notFound", resolved: { result: "notFound" } },
  ] satisfies ReadonlyArray<{
    readonly name: string;
    readonly resolved: EpicIndexResolvedPath;
  }>)(
    "reports a $name path and opens nothing, with no fallback to a file",
    async ({ resolved }) => {
      answerWith(resolved);

      renderLink(LINK);
      await confirmedSession();
      clickLink();

      await waitFor(() => {
        expect(spies.toast).toHaveBeenCalledWith("Couldn't open link");
      });
      expect(spies.openTile).not.toHaveBeenCalled();
      expect(rig.questions.requests("resolvePaths")).toHaveLength(1);
    },
  );

  it("draws no link again as the chat's pane is hidden and shown, and asks at the click whether the pane is shown", async () => {
    answerWith(artifactPath("confirmed"));
    const onDraw = vi.fn();
    const chat = (
      <TabHostContext.Provider value={CHAT_HOST_ID}>
        <ChatAttachmentScopeContext.Provider value={CHAT_SCOPE}>
          <ChatMarkdownLinkProvider tabId={TAB_ID} workspaceRoots={["/repo"]}>
            <CountedLink onDraw={onDraw} />
            <LinkButton link={LINK} />
          </ChatMarkdownLinkProvider>
        </ChatAttachmentScopeContext.Provider>
      </TabHostContext.Provider>
    );
    const pane = (visible: boolean): ReactNode => (
      <WhenSessionOpen>
        <PaneVisibilityContext value={visible}>{chat}</PaneVisibilityContext>
      </WhenSessionOpen>
    );
    const view = render(pane(true), { wrapper: rig.Wrapper });
    await confirmedSession();
    expect(onDraw).toHaveBeenCalled();
    onDraw.mockClear();

    view.rerender(pane(false));
    view.rerender(pane(true));
    view.rerender(pane(false));
    clickLink();
    expect(rig.questions.allRequests()).toEqual([]);

    view.rerender(pane(true));
    expect(onDraw).not.toHaveBeenCalled();
    clickLink();
    await waitFor(() => {
      expect(spies.openTile).toHaveBeenCalledTimes(1);
    });
    expect(rig.questions.allRequests()).toHaveLength(1);
  });

  it("reports the link, asks nothing and opens nothing while the serving computer has no endpoint", async () => {
    answerWith(artifactPath("confirmed"));

    renderLink(LINK);
    await confirmedSession();
    act(() => {
      rig.questions.setEndpoint(false);
    });
    clickLink();

    await waitFor(() => {
      expect(spies.toast).toHaveBeenCalledWith("Couldn't open link");
    });
    expect(spies.openTile).not.toHaveBeenCalled();
    expect(rig.questions.requests("resolvePaths")).toEqual([]);
  });

  it("reports a link clicked in the index's hold at once, and opens nothing once the hold ends", async () => {
    answerWith(artifactPath("confirmed"));
    renderLink(LINK);
    await confirmedSession();
    act(() => {
      rig.lane.setIndexConfirmed(false);
    });

    clickLink();
    expect(spies.toast).toHaveBeenCalledExactlyOnceWith("Couldn't open link");
    act(() => {
      rig.lane.setIndexConfirmed(true);
    });
    await confirmedSession();
    await act(async () => {
      await waitFor(() => {
        expect(rig.queryClient.isFetching()).toBe(0);
      });
    });

    expect(spies.openTile).not.toHaveBeenCalled();
    expect(spies.toast).toHaveBeenCalledTimes(1);
    expect(rig.questions.allRequests()).toEqual([]);
  });

  it("reports a link as the index's hold takes its answer, and opens nothing once the hold ends", async () => {
    answerWith(artifactPath("confirmed"));
    const held = rig.questions.holdNext("resolvePaths");

    renderLink(LINK);
    await confirmedSession();
    clickLink();
    await requestsSeen(1);
    act(() => {
      rig.lane.setIndexConfirmed(false);
    });

    await waitFor(() => {
      expect(spies.toast).toHaveBeenCalledExactlyOnceWith("Couldn't open link");
    });
    held.release({
      kind: "answer",
      paths: [{ path: LOGICAL_PATH, resolved: artifactPath("confirmed") }],
    });
    act(() => {
      rig.lane.setIndexConfirmed(true);
    });
    await confirmedSession();
    await act(async () => {
      await waitFor(() => {
        expect(rig.queryClient.isFetching()).toBe(0);
      });
    });
    expect(spies.openTile).not.toHaveBeenCalled();
    expect(spies.toast).toHaveBeenCalledTimes(1);
    expect(rig.questions.requests("resolvePaths")).toHaveLength(1);
  });

  it.each([
    { reason: "notOpen", requests: 1 },
    { reason: "loading", requests: 2 },
  ] as const)(
    "bounds repeated clicks on $reason and reads again under a new confirmation",
    async ({ reason, requests }) => {
      answerUnavailable(reason);

      renderLink(LINK);
      const confirmation = await confirmedSession();
      await clickExpectingFailure();
      expect(rig.questions.requests("resolvePaths")).toHaveLength(1);
      await clickExpectingFailure();
      await clickExpectingFailure();

      expect(rig.questions.requests("resolvePaths")).toHaveLength(requests);
      expect(spies.openTile).not.toHaveBeenCalled();

      answerWith(artifactPath("confirmed"));
      await renewConfirmation(confirmation);
      clickLink();

      await waitFor(() => {
        expect(spies.openTile).toHaveBeenCalledTimes(1);
      });
      expect(rig.questions.requests("resolvePaths")).toHaveLength(requests + 1);
      expect(spies.openTile.mock.calls[0][0].node).toMatchObject({
        id: "artifact-known",
        hostId: servingHostId(),
      });
    },
  );

  it("opens a live positive on the next click after a confirmed notFound, under the same confirmation", async () => {
    answerWith({ result: "notFound" });

    renderLink(LINK);
    await confirmedSession();
    await clickExpectingFailure();
    expect(rig.questions.requests("resolvePaths")).toHaveLength(1);
    expect(spies.openTile).not.toHaveBeenCalled();

    answerWith(artifactPath("confirmed"));
    clickLink();

    await waitFor(() => {
      expect(spies.openTile).toHaveBeenCalledTimes(1);
    });
    expect(rig.questions.requests("resolvePaths")).toHaveLength(2);
  });

  it("shares the one loading recovery between the link and the question hook on the same key", async () => {
    answerUnavailable("loading");

    renderLink(LINK);
    await confirmedSession();
    await clickExpectingFailure();
    await clickExpectingFailure();
    await requestsSeen(2);
    const { result } = mountQuestionReader();
    expect(result.current.data).toEqual({
      kind: "unavailable",
      reason: "loading",
    });
    await clickExpectingFailure();

    expect(rig.questions.requests("resolvePaths")).toHaveLength(2);
  });

  it("leaves the link no recovery once the question hook has consumed the loading one", async () => {
    answerUnavailable("loading");

    renderLink(LINK);
    await confirmedSession();
    const { result } = mountQuestionReader();
    await requestsSeen(2);
    await waitFor(() => {
      expect(result.current.fetchStatus).toBe("idle");
      expect(result.current.data).toEqual({
        kind: "unavailable",
        reason: "loading",
      });
    });
    await clickExpectingFailure();
    await clickExpectingFailure();

    expect(rig.questions.requests("resolvePaths")).toHaveLength(2);
    expect(spies.openTile).not.toHaveBeenCalled();
  });
});
