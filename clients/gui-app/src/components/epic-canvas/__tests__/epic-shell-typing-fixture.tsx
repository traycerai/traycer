import * as Y from "yjs";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import { encodeDocStateVectorBase64 } from "@/stores/epics/open-epic/runtime/dirty-watermark";
import { SessionSurface } from "./epic-shell-typing-surface";
import {
  act,
  fireEvent,
  render,
  waitFor,
  within,
  type RenderResult,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { editorOf } from "@/__tests__/tiptap-editor-of";
import { epicStatusSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/status-subscribe";
import { epicStateSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/state-subscribe";
import { expect, onTestFinished, vi } from "vitest";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import { TestRouterProvider } from "@/__tests__/with-test-router";
import { TooltipProvider } from "@/components/ui/tooltip";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { CommandPaletteRouterContext } from "@/components/command-palette/command-palette-context";
import type { KeybindingRouter } from "@/lib/keybindings/dispatch";
import {
  deliverPositionedDoc,
  deliverPositionedDocAck,
  documentParagraphs,
  openTaskLanes,
  type WaitRig,
  WAIT_RIG_BASE_TEXT,
} from "@/lib/registries/test-support/epic-session-wait-rig";
import { openAllOnPool } from "@/lib/registries/test-support/epic-session-wait-rig-more";
import {
  assertPoolTaskLanes,
  assertTestFixture,
  COMPLETE_TEST_LANE_MANIFEST,
  installPoolTaskTransportSpy,
  poolStatusLaneSnapshot,
} from "@/lib/registries/test-support/epic-session-pool-test-support";
import { seedLanes } from "@/lib/registries/test-support/pool-task-tab-fixture";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { remoteEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { openTestEpicTab } from "@/lib/registries/test-support/epic-session-controller-test-support";
import { tapRuntimeWorkerFatals } from "@/lib/registries/test-support/runtime-worker-fatal-tap";
import { setEpicSurfaceVisibility } from "@/lib/browser-view/tiles/surface-host-opened-tab";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { HOST_STARTING_BUDGET_MS } from "@traycer-clients/shared/host-selection/selection-authority-engine";
import { useAuthStore } from "@/stores/auth/auth-store";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { ESTABLISHING_DEADLINE_MS } from "@/lib/host/bounded-load-budgets";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  group,
  pane,
} from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import { useCommentThreadsStore } from "@/stores/comments/comment-threads-store";

const noop = (): void => undefined;

function installShellFakeTimers(): void {
  // Testing Library detects a Jest clock to advance its polling loop.
  vi.useFakeTimers({
    toFake: [
      "setTimeout",
      "clearTimeout",
      "setInterval",
      "clearInterval",
      "Date",
    ],
  });
  vi.stubGlobal("jest", { advanceTimersByTime: vi.advanceTimersByTime });
}
const SLOW_POOL_DELAYS: Readonly<Record<string, number>> = {
  "slow-pool-worker-fatal": 5_000,
  "slow-pool-14s": 14_000,
  "slow-pool-16s": 16_000,
  "slow-pool-outgoing-worker-fatal": 16_000,
  "slow-pool-outgoing-worker-fatal-retarget": 16_000,
  "slow-pool-40s": 40_000,
};
const messengerFactory: MessengerFactory<HostRpcRegistry> = ({ registry }) =>
  new MockHostMessenger({
    registry,
    requestId: () => "synthetic-request",
    handlers: {},
  });
const router: KeybindingRouter = {
  getPathname: () => "/",
  navigateHome: noop,
  navigateSettings: noop,
  navigateToEpic: noop,
  navigateToEpicTab: noop,
  navigateToEpicList: noop,
  navigateSettingsSection: noop,
  navigateToTabIntent: noop,
  goBack: noop,
  goForward: noop,
  isHistoryNavAvailable: () => false,
  canGoBack: () => false,
  canGoForward: () => false,
};

/** What the surface needs of a task: its tab and the controller that serves it. */
type SessionTarget = Pick<WaitRig, "epicId" | "tabId" | "controller">;

/** The real shell over the real providers, following the tab's session. */
function renderSessionSurface(
  target: SessionTarget,
  remoteHosts: readonly RemoteHostDirectoryEntry[],
): RenderResult {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://example.com",
    authnBaseUrl: "https://example.com",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
  return render(
    <TestRouterProvider>
      <QueryClientProvider client={client}>
        <RunnerHostProvider runnerHost={runnerHost}>
          <HostRuntimeProvider
            registry={hostRpcRegistry}
            messengerFactory={messengerFactory}
            invalidator={null}
            requestId={null}
            remoteFetcher={() =>
              Promise.resolve({ kind: "hosts", entries: [...remoteHosts] })
            }
            fallback={null}
          >
            <TooltipProvider>
              <CommandPaletteRouterContext.Provider value={router}>
                <SessionSurface rig={target} />
              </CommandPaletteRouterContext.Provider>
            </TooltipProvider>
          </HostRuntimeProvider>
        </RunnerHostProvider>
      </QueryClientProvider>
    </TestRouterProvider>,
  );
}

async function mountMovingDocument(loss: string) {
  const name = `structural-move-${loss}`;
  const rig = await openAllOnPool(name, 1);
  const docId = rig.documents[0].artifactId;
  assertPoolTaskLanes(rig.poolSession, "Expected the pool status lane");
  const cloudStatus = epicStatusSubscribeServerFrameSchemaV11.parse({
    kind: "cloudSyncStatus",
    hasBinaryPayload: false,
    authorityEpoch: `${name}-pool`,
    status: "connected",
    durability: "cloud",
  });
  if (cloudStatus.kind !== "cloudSyncStatus")
    throw new Error("Expected cloud status");
  const statusLane = rig.poolSession.status;
  act(() => statusLane.onTransition(cloudStatus, true));
  await rig.flush();
  const documentTile = {
    type: "spec" as const,
    id: docId,
    instanceId: "document-instance",
    name: "Document",
    hostId: "host-a",
  };
  const otherTile = {
    type: "blank" as const,
    id: "blank",
    instanceId: "blank-instance",
    name: "New tab",
    hostId: "host-a",
  };
  useEpicCanvasStore.setState({
    tabsById: {
      [rig.tabId]: {
        tabId: rig.tabId,
        epicId: rig.epicId,
        name: "Example",
      },
    },
    canvasByTabId: {
      [rig.tabId]: {
        root: group("root", "horizontal", [
          pane("document-pane", [documentTile.instanceId]),
          pane("other-pane", [otherTile.instanceId]),
        ]),
        activePaneId: "document-pane",
        tilesByInstanceId: {
          [documentTile.instanceId]: documentTile,
          [otherTile.instanceId]: otherTile,
        },
        sizesByGroupId: {},
      },
    },
    openTabOrder: [rig.tabId],
    activeTabId: rig.tabId,
  });
  const result = renderSessionSurface(rig, []);
  const editor = () => {
    const element = result.container.querySelector<HTMLElement>(
      "[data-artifact-editor]",
    );
    if (element === null) throw new Error("Expected the real document editor");
    return element;
  };
  await waitFor(() => expect(editor().textContent).toBe(WAIT_RIG_BASE_TEXT));
  const documentPane = result.container.querySelector<HTMLElement>(
    '[data-group-id="document-pane"]',
  );
  const otherPane = result.container.querySelector<HTMLElement>(
    '[data-group-id="other-pane"]',
  );
  if (documentPane === null || otherPane === null)
    throw new Error("Expected both real panes");
  const docTab = within(documentPane).getByTestId("tab-item-document-instance");
  const otherTab = within(otherPane).getByTestId("tab-item-blank-instance");
  const resize = within(result.container).getByTestId("split-resize-handle");
  const otherBody = otherPane.querySelector<HTMLElement>(
    '[data-tab-instance-id="blank-instance"]',
  );
  if (otherBody === null) throw new Error("Expected the other tile body");
  const expectFence = (active: boolean) => {
    expect(editor().closest("[inert]")).toBeNull();
    expect(docTab.closest("[inert]") !== null).toBe(active);
    expect(otherTab.closest("[inert]") !== null).toBe(active);
    expect(otherBody.closest("[inert]") !== null).toBe(active);
    expect(resize.closest("[inert]") !== null).toBe(active);
  };
  expectFence(false);
  const selectAndComment = () => {
    const instance = editorOf(editor());
    act(() => {
      instance.commands.focus();
      instance.commands.setTextSelection({ from: 1, to: 5 });
      instance.commands.keyboardShortcut("Mod-Alt-m");
    });
  };
  expect(rig.poolHandle.store.getState().permissionRole).toBe("owner");
  expect(rig.poolHandle.store.getState().hostTransportStatus).toBe("open");
  selectAndComment();
  await waitFor(() =>
    expect(
      useCommentThreadsStore.getState().draftByEpicId[rig.epicId],
    ).toBeTruthy(),
  );
  const originalDraft =
    useCommentThreadsStore.getState().draftByEpicId[rig.epicId];
  if (!originalDraft) {
    throw new Error("Expected the comment draft before the move");
  }
  const expectOriginalDraft = () => {
    expect(
      useCommentThreadsStore.getState().draftByEpicId[rig.epicId]?.draftId,
    ).toBe(originalDraft.draftId);
  };
  return {
    name,
    rig,
    docId,
    statusLane,
    result,
    editor,
    expectFence,
    expectOriginalDraft,
    selectAndComment,
  };
}

async function closeCandidateStatus(
  rig: WaitRig,
  index: number,
  code: "POOL_TASK_UNAVAILABLE" | "EPIC_NOT_FOUND",
): Promise<void> {
  const candidate = rig.candidateAt(index);
  if (code === "POOL_TASK_UNAVAILABLE")
    rig.candidatePublishesRecords(candidate);
  const { session } = candidate;
  assertPoolTaskLanes(session, "expected pool task lanes");
  act(() =>
    session.status.onConnectionStatus(
      "closed",
      {
        kind: "fatalError",
        signInVerdict: null,
        details: {
          code,
          reason: code,
          retryable: false,
          incompatibleMethods: null,
          upgradeGuidance: null,
        },
      },
      null,
      null,
    ),
  );
  await rig.flush();
}

interface SlowPoolOptions {
  readonly rig: WaitRig;
  readonly result: RenderResult;
  readonly editor: () => HTMLElement;
  readonly expectFence: (active: boolean) => void;
  readonly docId: string;
  readonly loss: string;
}

async function exerciseConcurrentFailure({
  rig,
  result,
  editor,
  docId,
  loss,
}: SlowPoolOptions): Promise<void> {
  // The shared setup opens a comment composer, which takes focus on its next frame.
  act(() => useCommentThreadsStore.getState().clearDraft(rig.epicId));
  const held = editor();
  const instance = editorOf(held);
  act(() => {
    instance.view.focus();
    instance.commands.setTextSelection(instance.state.doc.content.size - 1);
    instance.commands.insertContent(" before failure");
  });
  expect(held.contains(document.activeElement)).toBe(true);
  if (loss === "slow-pool-early-local-failure") {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(rig.spy.sessions).toHaveLength(4);
    await closeCandidateStatus(rig, 3, "POOL_TASK_UNAVAILABLE");
    expect(result.getByTestId("epic-repoint-failure")).toBeTruthy();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(rig.spy.sessions).toHaveLength(4);
    fireEvent.click(result.getByRole("button", { name: "Retry" }));
    await rig.flush();
    expect(rig.spy.sessions).toHaveLength(5);
    return;
  }
  await act(async () => {
    await vi.advanceTimersByTimeAsync(16_000);
  });
  expect(rig.spy.sessions).toHaveLength(5);
  const first = rig.candidateAt(3).session;
  const second = rig.candidateAt(4).session;
  if (loss === "slow-pool-task-refusal") {
    await closeCandidateStatus(rig, 3, "EPIC_NOT_FOUND");
    expect(result.getByTestId("epic-repoint-failure")).toBeTruthy();
    expect(first.statusClosed && first.stateClosed).toBe(true);
    expect(second.statusClosed && second.stateClosed).toBe(true);
    return;
  }
  await closeCandidateStatus(rig, 3, "POOL_TASK_UNAVAILABLE");
  expect(first.statusClosed && first.stateClosed).toBe(true);
  expect(second.statusClosed || second.stateClosed).toBe(false);
  let winner = 4;
  if (loss === "slow-pool-both-fail") {
    await closeCandidateStatus(rig, 4, "POOL_TASK_UNAVAILABLE");
    expect(second.statusClosed && second.stateClosed).toBe(true);
    // The first rebuild is immediate. Its failure takes the next backoff rung.
    await closeCandidateStatus(rig, 5, "POOL_TASK_UNAVAILABLE");
    expect(rig.spy.sessions).toHaveLength(6);
    expect(rig.presentation()).toMatchObject({
      kind: "failed",
      successorPending: true,
      retryAtCapacity: false,
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    winner = 6;
  } else {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_000);
    });
  }
  expect(result.queryByTestId("epic-repoint-failure")).toBeNull();
  expect(editor()).toBe(held);
  expect(held.contains(document.activeElement)).toBe(true);
  expect(held.getAttribute("contenteditable")).toBe("true");
  act(() => {
    instance.commands.insertContent(" after failure");
  });
  await rig.poolServesAgain(winner);
  await rig.poolSettles(docId);
  expect(rig.presentation().kind).toBe("ready");
  expect(documentParagraphs(docId, rig.doc(docId).poolDoc)).toEqual([
    WAIT_RIG_BASE_TEXT + " before failure after failure",
  ]);
}

async function exerciseSlowPoolFallback(
  options: SlowPoolOptions,
): Promise<void> {
  const { rig, result, editor, expectFence, docId, loss } = options;
  const held = editor();
  const instance = editorOf(held);
  act(() => {
    held.focus();
    instance.commands.focus("end");
    instance.commands.insertContent(" first key");
  });
  expect(rig.spy.sessions).toHaveLength(4);

  const answerDelay = SLOW_POOL_DELAYS[loss];
  await act(async () => {
    await vi.advanceTimersByTimeAsync(answerDelay);
  });
  if (loss === "slow-pool-worker-fatal") {
    rig.computerDies(rig.candidateAt(3));
    await rig.flush();
    expect(rig.spy.sessions).toHaveLength(5);
  }
  if (answerDelay > ESTABLISHING_DEADLINE_MS) {
    expect(rig.spy.sessions).toHaveLength(5);
    expect(
      (result.getByRole("button", { name: "Retry" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  }
  if (loss.startsWith("slow-pool-outgoing-worker-fatal")) {
    const outgoing = rig.registry.peek(rig.epicId);
    expect(outgoing?.hostId).toBe("host-a");
    expect(rig.presentation()).toMatchObject({
      kind: "failed",
      successorPending: true,
      retryAtCapacity: true,
    });
    rig.computerDies(rig.candidateAt(2));
    await rig.flush();
    expect(rig.spy.sessions).toHaveLength(5);
    expect(
      (result.getByRole("button", { name: "Retry" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(result.getByText(/two attempts are still connecting/i)).toBeTruthy();
    const first = rig.candidateAt(3).session;
    const second = rig.candidateAt(4).session;
    act(() => rig.republishSelection());
    await rig.flush();
    expect(rig.spy.sessions).toHaveLength(5);
    expect([first, second]).toEqual([
      expect.objectContaining({ statusClosed: false, stateClosed: false }),
      expect.objectContaining({ statusClosed: false, stateClosed: false }),
    ]);
    if (loss.endsWith("-retarget")) {
      act(() => rig.controller.openOnOriginalHost(rig.epicId));
      await rig.flush();
      expect(first.statusClosed && first.stateClosed).toBe(true);
      expect(second.statusClosed && second.stateClosed).toBe(true);
      expect(rig.presentation().targetHostId).toBe("host-a");
    } else {
      await rig.poolServesAgain(3);
      expect(rig.presentation().kind).toBe("ready");
      expect(second.statusClosed && second.stateClosed).toBe(true);
      expect(rig.spy.sessions).toHaveLength(5);
    }
    return;
  }
  expect(result.queryByTestId("epic-repoint-failure")).toBeNull();
  expectFence(true);
  expect(editor()).toBe(held);
  expect(held.contains(document.activeElement)).toBe(true);
  expect(held.getAttribute("contenteditable")).toBe("true");
  await act(async () => {
    instance.commands.insertContent(" deadline key");
    await Promise.resolve();
  });
  expect(held.textContent).toBe(WAIT_RIG_BASE_TEXT + " first key deadline key");
  const winner =
    loss === "slow-pool-40s" || loss === "slow-pool-worker-fatal" ? 4 : 3;
  const outgoing = rig.registry.peek(rig.epicId);
  const installs = new Set();
  const unsubscribe = rig.registry.subscribe(() => {
    const handle = rig.registry.peek(rig.epicId);
    if (handle && handle !== outgoing) installs.add(handle);
  });
  try {
    await rig.poolServesAgain(winner);
    if (answerDelay > ESTABLISHING_DEADLINE_MS) {
      const loser = rig.candidateAt(winner === 3 ? 4 : 3);
      const mounted = editor();
      seedLanes(loser.session, "late-epoch", "Late reply");
      await rig.flush();
      expect(editor()).toBe(mounted);
      expect(mounted.contains(document.activeElement)).toBe(true);
    }
    expect(installs.size).toBe(1);
  } finally {
    unsubscribe();
  }
  await rig.poolSettles(docId);
  expect(documentParagraphs(docId, rig.doc(docId).poolDoc)).toEqual([
    WAIT_RIG_BASE_TEXT + " first key deadline key",
  ]);
  expect(rig.presentation().kind).toBe("ready");
}

export async function exerciseMountedMove(loss: string): Promise<void> {
  installShellFakeTimers();
  const {
    name,
    rig,
    docId,
    statusLane,
    result,
    editor,
    expectFence,
    expectOriginalDraft,
    selectAndComment,
  } = await mountMovingDocument(loss);
  const computer = await rig.beginReturn({
    sessionIndex: 2,
    explicit: false,
  });
  if (loss === "pool-fenced-deadline") {
    const liveEditor = editor();
    act(() => {
      statusLane.onSnapshot(
        poolStatusLaneSnapshot(`${name}-replacement`),
        true,
      );
    });
    await waitFor(() =>
      expect(rig.poolHandle.store.getState().poolTaskStatus).toBe("replace"),
    );
    await waitFor(() => expect(rig.presentation().kind).toBe("establishing"));
    expectFence(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ESTABLISHING_DEADLINE_MS);
    });
    await waitFor(() => expect(rig.presentation().kind).toBe("failed"));
    expect(rig.presentation()).toMatchObject({
      kind: "failed",
      targetHostId: "host-a",
    });
    expect(editor()).toBe(liveEditor);
    expect(liveEditor.isConnected).toBe(true);
    expectFence(true);
    expect(liveEditor.getAttribute("contenteditable")).toBe("true");
    const boundEditor = editorOf(liveEditor);
    act(() => {
      boundEditor.commands.insertContent("synthetic key");
    });
    expect(liveEditor.textContent).toContain("synthetic key");
    return;
  }
  const computerCloudStatus = epicStatusSubscribeServerFrameSchemaV11.parse({
    kind: "cloudSyncStatus",
    hasBinaryPayload: false,
    authorityEpoch: computer.epoch,
    status: "connected",
    durability: "cloud",
  });
  if (computerCloudStatus.kind !== "cloudSyncStatus") {
    throw new Error("Expected the computer's cloud status");
  }
  assertPoolTaskLanes(computer.session, "Expected computer task lanes");
  const computerStatusLane = computer.session.status;
  act(() => computerStatusLane.onTransition(computerCloudStatus, true));
  await rig.computerSeeds(computer, docId);
  await waitFor(() => expect(rig.servingHostId()).toBe("host-a"));
  expectOriginalDraft();
  act(() => rig.computerGoesAway());
  await waitFor(() => expect(rig.presentation().kind).toBe("establishing"));
  expectFence(true);
  if (
    [
      "slow-pool-local-failure",
      "slow-pool-early-local-failure",
      "slow-pool-both-fail",
      "slow-pool-task-refusal",
    ].includes(loss)
  ) {
    await exerciseConcurrentFailure({
      rig,
      result,
      editor,
      docId,
      loss,
      expectFence,
    });
    return;
  }
  if (loss.startsWith("slow-pool-")) {
    await exerciseSlowPoolFallback({
      rig,
      result,
      editor,
      expectFence,
      docId,
      loss,
    });
    return;
  }
  expectOriginalDraft();
  selectAndComment();
  expectOriginalDraft();
  const draftBeforeEscape =
    useCommentThreadsStore.getState().draftByEpicId[rig.epicId];
  fireEvent.keyDown(window, { key: "Escape" });
  expect(
    useCommentThreadsStore.getState().draftByEpicId[rig.epicId] ?? null,
  ).toBe(draftBeforeEscape);
  const image = new File(["synthetic"], "example.png", {
    type: "image/png",
  });
  const transfer = {
    files: [image],
    items: [{ kind: "file", type: image.type, getAsFile: () => image }],
    getData: (type: string) => (type === "text/plain" ? "synthetic paste" : ""),
    types: ["Files", "text/plain"],
  };
  fireEvent.paste(editor(), { clipboardData: transfer });
  const pastedText = editor().textContent;
  expect(pastedText).toContain("synthetic paste");
  expect(pastedText.split("synthetic paste")).toHaveLength(2);
  expect(editor().querySelector("img")).toBeNull();
  const editorInstance = editorOf(editor());
  expect(editorInstance.state.selection.$from.parent.textContent).toContain(
    "synthetic paste",
  );
  expect(editorInstance.state.selection.$from.parentOffset).toBe(
    editorInstance.state.selection.$from.parent.textContent.indexOf(
      "synthetic paste",
    ) + "synthetic paste".length,
  );
  const afterPaste = editor().textContent;
  fireEvent.drop(editor(), { dataTransfer: transfer });
  expect(editor().textContent).toBe(afterPaste);
  expect(editor().querySelector("img")).toBeNull();
  await act(async () => {
    await rig.poolServesAgain(3);
  });
  await waitFor(() => expect(rig.presentation().kind).toBe("ready"));
  expectFence(false);
  const resumed = rig.spy.sessions.at(3);
  if (resumed === undefined)
    throw new Error("Expected the resumed pool session");
  assertPoolTaskLanes(resumed, "Expected the resumed pool lanes");
  const previousEditor = editor();
  if (loss === "viewer") {
    const viewer = epicStatusSubscribeServerFrameSchemaV11.parse({
      kind: "permissionChanged",
      hasBinaryPayload: false,
      authorityEpoch: `${name}-pool-3`,
      securityEpoch: 2,
      permissionRole: "viewer",
    });
    if (viewer.kind !== "permissionChanged")
      throw new Error("Expected permission transition");
    act(() => resumed.status.onTransition(viewer, true));
  } else {
    const deleted = epicStateSubscribeServerFrameSchemaV11.parse({
      kind: "delta",
      hasBinaryPayload: false,
      authorityEpoch: `${name}-pool-3`,
      seq: 1,
      artifactUpserts: [],
      artifactTombstones: [
        {
          kind: "spec",
          id: docId,
          title: "Synthetic document",
          deletedAt: "2026-12-04T00:00:00.000Z",
          revision: 2,
        },
      ],
      commentThreadUpserts: [],
      commentThreadRemovals: [],
      epicMeta: null,
      roleClaims: null,
    });
    if (deleted.kind !== "delta")
      throw new Error("Expected deletion transition");
    act(() => resumed.state.onDelta(deleted));
  }
  await rig.flush();
  await waitFor(() =>
    expect(
      !previousEditor.isConnected ||
        previousEditor.getAttribute("contenteditable") === "false",
    ).toBe(true),
  );
}

const OPEN_EPIC_ID = "epic-slow-open";
const OPEN_TAB_ID = "tab-slow-open";

/**
 * A tab that shows the real shell over the real controller, with the pool's
 * transport scripted. The wait rig always opens on a computer and moves to the
 * pool, so a first open and a move between two computers are built here.
 */
function mountScriptedTab(options: {
  readonly hosts: readonly string[];
  readonly savedPick: string | null;
  readonly pool: "ready" | "offline" | "disabled";
}) {
  installShellFakeTimers();
  useAuthStore.setState({
    status: "signed-in",
    profile: {
      userId: "synthetic-user",
      userName: "synthetic-user",
      email: "synthetic-user",
    },
    contextMetadata: { userId: "synthetic-user", username: "synthetic-user" },
  });
  const controller = getEpicSessionController();
  const registry = __getOpenEpicRegistryForTests();
  const spy = installPoolTaskTransportSpy(COMPLETE_TEST_LANE_MANIFEST);
  const fatals = tapRuntimeWorkerFatals();
  const authority = mountTestSelectionAuthority({
    hosts: options.hosts.map((hostId) => ({
      hostId,
      kind: "remote",
      teamOwned: false,
      route: "relay",
    })),
    savedPick: options.savedPick,
    readyComputers: options.hosts,
    pool: options.pool,
  });
  openTestEpicTab(OPEN_TAB_ID, OPEN_EPIC_ID, "Slow task");
  controller.attachSurface(OPEN_EPIC_ID, OPEN_TAB_ID);
  setEpicSurfaceVisibility(OPEN_EPIC_ID, OPEN_TAB_ID, true);
  const target = {
    epicId: OPEN_EPIC_ID,
    tabId: OPEN_TAB_ID,
    controller,
  };
  const advance = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  return {
    controller,
    registry,
    spy,
    fatals,
    authority,
    render: () =>
      renderSessionSurface(
        target,
        options.hosts.map((hostId) => remoteEntry(hostId, null)),
      ),
    advance,
  };
}

/** A first open on Traycer cloud that answers after the 15 s deadline. */
export async function exerciseFirstOpenAnswersLate(): Promise<void> {
  const { controller, registry, spy, render, advance } = mountScriptedTab({
    hosts: [],
    savedPick: null,
    pool: "ready",
  });
  const result = render();
  await waitFor(() => expect(spy.sessions).toHaveLength(1));
  await advance(ESTABLISHING_DEADLINE_MS);
  const line = result.getByText("Still connecting to Traycer cloud…");
  expect(
    within(line.parentElement ?? line).getByRole("button", { name: "Retry" }),
  ).toBeTruthy();
  expect(result.queryByTestId("epic-repoint-failure")).toBeNull();
  const sessionsAtDeadline = spy.sessions.length;

  await advance(1_000);
  seedLanes(spy.sessions.at(0), "late-open-epoch", "Slow task");
  await waitFor(() =>
    expect(
      controller.readTabSnapshot(OPEN_EPIC_ID, OPEN_TAB_ID).presentation,
    ).toMatchObject({ kind: "ready" }),
  );
  expect(registry.peek(OPEN_EPIC_ID)?.hostId).toBe(POOL_HOST_ID);
  expect(spy.sessions).toHaveLength(sessionsAtDeadline);
  expect(result.queryByText("Still connecting to Traycer cloud…")).toBeNull();
  expect(result.queryByTestId("epic-repoint-failure")).toBeNull();
}

/** A document of the task, as one computer holds it. */
function computerCopyOf(artifactId: string, clientId: number): Y.Doc {
  const doc = new Y.Doc();
  doc.clientID = clientId;
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.insert(0, [new Y.XmlText(WAIT_RIG_BASE_TEXT)]);
  doc
    .getXmlFragment(artifactBodyFragmentName(artifactId))
    .insert(0, [paragraph]);
  onTestFinished(() => doc.destroy());
  return doc;
}

/**
 * The real shell over a tab that shows computer A, with one document open in
 * the real editor and A's body lane served from A's own copy.
 */
async function mountDocumentOnComputerA(
  hosts: readonly string[],
  pool: "ready" | "offline" | "disabled",
) {
  const tab = mountScriptedTab({ hosts, savedPick: "host-a", pool });
  const { spy, registry, authority, advance } = tab;
  const artifactId = "spec-slow-move";
  const documentTile = {
    type: "spec" as const,
    id: artifactId,
    instanceId: "document-instance",
    name: "Document",
    hostId: "host-a",
  };
  useEpicCanvasStore.setState({
    tabsById: {
      [OPEN_TAB_ID]: { tabId: OPEN_TAB_ID, epicId: OPEN_EPIC_ID, name: "Slow" },
    },
    canvasByTabId: {
      [OPEN_TAB_ID]: {
        root: group("root", "horizontal", [
          pane("document-pane", [documentTile.instanceId]),
        ]),
        activePaneId: "document-pane",
        tilesByInstanceId: { [documentTile.instanceId]: documentTile },
        sizesByGroupId: {},
      },
    },
    openTabOrder: [OPEN_TAB_ID],
    activeTabId: OPEN_TAB_ID,
  });
  const result = tab.render();
  await waitFor(() => expect(spy.sessions).toHaveLength(1));
  const sessionA = spy.sessions.at(0);
  assertTestFixture(sessionA, "expected computer A's session");
  const copyA = computerCopyOf(artifactId, 7001);
  openTaskLanes(sessionA, "computer-a-epoch", [artifactId], []);
  await waitFor(() => expect(sessionA.bodyLanes).toHaveLength(1));
  const laneA = sessionA.bodyLanes.at(0);
  assertTestFixture(laneA, "expected computer A's body lane");
  act(() => {
    deliverPositionedDoc(laneA, "computer-a-epoch", {
      docGuid: "computer-a-guid",
      doc: copyA,
      publishedSeq: undefined,
      readOnly: undefined,
    });
  });
  const editor = () => {
    const element = result.container.querySelector<HTMLElement>(
      "[data-artifact-editor]",
    );
    if (element === null) throw new Error("Expected the real document editor");
    return element;
  };
  await waitFor(() => expect(editor().textContent).toBe(WAIT_RIG_BASE_TEXT));
  const outgoing = registry.peek(OPEN_EPIC_ID);
  expect(outgoing?.hostId).toBe("host-a");
  // The provider's own selection bridge writes the store once it has mounted;
  // the scripted authority publishes again after it.
  await advance(1);
  act(() => {
    authority.advance(0);
  });
  return { ...tab, result, artifactId, laneA, copyA, editor, outgoing };
}

/**
 * The window shows computer A with one document open, A's runtime dies and
 * the selection moves to computer B, which answers at 20 s. The person types
 * at 16 s, while A is dead and B has not answered. The wait rig only models
 * one computer, so the two computers are scripted here: each has its own copy
 * of the document and its own body lane.
 */
export async function exerciseMoveToSlowComputer(): Promise<void> {
  const {
    controller,
    registry,
    spy,
    fatals,
    authority,
    advance,
    result,
    artifactId,
    editor,
    outgoing,
  } = await mountDocumentOnComputerA(["host-a", "host-b"], "disabled");

  await act(async () => {
    await authority.activate("host-b");
  });
  await waitFor(() => expect(spy.sessions).toHaveLength(2));
  const sessionB = spy.sessions.at(1);
  assertTestFixture(sessionB, "expected computer B's session");
  act(() => fatals.at(0)?.());
  // A's runtime ended under the move: the move keeps its display and names B,
  // and before the deadline nothing says it is slow.
  await advance(1_000);
  expect(
    controller.readTabSnapshot(OPEN_EPIC_ID, OPEN_TAB_ID).presentation,
  ).toMatchObject({ kind: "establishing", targetHostId: "host-b" });
  expect(result.queryByText(/Still connecting to/)).toBeNull();
  await advance(15_000);

  expect(result.queryByTestId("epic-repoint-failure")).toBeNull();
  expect(result.getByText("Still connecting to label-host-b…")).toBeTruthy();
  // The displayed canvas stays and nothing around it is made inert.
  const canvas = result.container.querySelector(
    "[data-epic-repoint-read-only]",
  );
  expect(canvas).not.toBeNull();
  expect(canvas?.closest("[inert]")).toBeNull();
  expect(registry.peek(OPEN_EPIC_ID)).toBe(outgoing);
  const held = editor();
  const instance = editorOf(held);
  expect(held.getAttribute("contenteditable")).toBe("true");
  await act(async () => {
    instance.commands.focus("end");
    instance.commands.insertContent(" w16");
    await Promise.resolve();
  });
  expect(held.textContent).toBe(`${WAIT_RIG_BASE_TEXT} w16`);

  await advance(4_000);
  const copyB = computerCopyOf(artifactId, 9001);
  openTaskLanes(sessionB, "computer-b-epoch", [artifactId], []);
  await waitFor(() =>
    expect(
      controller.readTabSnapshot(OPEN_EPIC_ID, OPEN_TAB_ID).presentation,
    ).toMatchObject({ kind: "ready" }),
  );
  await waitFor(() => expect(sessionB.bodyLanes.length).toBeGreaterThan(0));
  const laneB = sessionB.bodyLanes.at(-1);
  assertTestFixture(laneB, "expected computer B's body lane");
  act(() => {
    deliverPositionedDoc(laneB, "computer-b-epoch", {
      docGuid: "computer-b-guid",
      doc: copyB,
      publishedSeq: undefined,
      readOnly: undefined,
    });
  });
  // B takes in every write its lane is sent, and answers it.
  for (let pass = 0; pass < 10; pass += 1) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    const taken = laneB.updates.splice(0);
    if (taken.length === 0 && pass > 2) break;
    for (const { update } of taken) Y.applyUpdate(copyB, update);
    if (taken.length > 0)
      act(() => {
        deliverPositionedDocAck(laneB, "computer-b-epoch", {
          docGuid: "computer-b-guid",
          coverageStateVectorBase64: encodeDocStateVectorBase64(copyB),
          publishedSeq: undefined,
        });
      });
  }
  expect(registry.peek(OPEN_EPIC_ID)?.hostId).toBe("host-b");
  expect(result.queryByTestId("epic-repoint-failure")).toBeNull();
  expect(documentParagraphs(artifactId, copyB)).toEqual([
    `${WAIT_RIG_BASE_TEXT} w16`,
  ]);
  expect(editor().textContent).toBe(`${WAIT_RIG_BASE_TEXT} w16`);
}

/**
 * The window is on computer A with a document open and its editor focused. A
 * stops, no computer serves and the pool is configured but blocked, so the
 * authority reads `connecting` and then `offline` with no serving peer. The
 * task stays usable at every step: nothing is inert, no failure card shows,
 * the editor keeps focus and keys keep landing. A returns and takes the word.
 */
export async function exerciseNoHostAvailable(): Promise<void> {
  const {
    controller,
    registry,
    spy,
    authority,
    advance,
    result,
    artifactId,
    editor,
    outgoing,
    laneA,
    copyA,
  } = await mountDocumentOnComputerA(["host-a"], "offline");
  const held = editor();
  const instance = editorOf(held);
  await act(async () => {
    held.focus();
    instance.commands.focus("end");
    instance.commands.insertContent(" k1");
    await Promise.resolve();
  });
  expect(held.textContent).toBe(`${WAIT_RIG_BASE_TEXT} k1`);
  expect(held.contains(document.activeElement), "focused before").toBe(true);

  const expectUsable = (label: string): void => {
    expect(result.queryByTestId("epic-repoint-failure"), label).toBeNull();
    const canvas = result.container.querySelector(
      "[data-epic-repoint-read-only]",
    );
    expect(canvas, `${label}: canvas gate`).not.toBeNull();
    expect(canvas?.closest("[inert]"), `${label}: inert`).toBeNull();
    expect(editor(), `${label}: same editor`).toBe(held);
    expect(held.contains(document.activeElement), `${label}: focus`).toBe(true);
    expect(registry.peek(OPEN_EPIC_ID), `${label}: session`).toBe(outgoing);
  };

  act(() => {
    authority.goCold("host-a");
  });
  expect(authority.snapshot().noPeerPresentation).toBe("connecting");
  await advance(1);
  expectUsable("connecting");
  expect(
    controller.readTabSnapshot(OPEN_EPIC_ID, OPEN_TAB_ID).presentation,
  ).toMatchObject({ kind: "establishing", targetHostId: null });

  act(() => {
    authority.advance(HOST_STARTING_BUDGET_MS);
  });
  expect(authority.snapshot().noPeerPresentation).toBe("offline");
  await advance(1);
  expectUsable("offline");
  expect(
    controller.readTabSnapshot(OPEN_EPIC_ID, OPEN_TAB_ID).presentation,
  ).toMatchObject({ kind: "establishing", targetHostId: null });

  await act(async () => {
    instance.commands.insertContent(" k2");
    await Promise.resolve();
  });
  expect(held.textContent).toBe(`${WAIT_RIG_BASE_TEXT} k1 k2`);
  expectUsable("typed offline");

  act(() => {
    authority.connectComputer("host-a");
  });
  await advance(1_000);
  // The same session serves again: it is the one holding the words, so no
  // other session is opened, and A takes in every write its lane was sent.
  expect(registry.peek(OPEN_EPIC_ID)).toBe(outgoing);
  expect(spy.sessions).toHaveLength(1);
  for (let pass = 0; pass < 10; pass += 1) {
    await advance(10);
    const taken = laneA.updates.splice(0);
    if (taken.length === 0 && pass > 2) break;
    for (const { update } of taken) Y.applyUpdate(copyA, update);
    if (taken.length > 0)
      act(() => {
        deliverPositionedDocAck(laneA, "computer-a-epoch", {
          docGuid: "computer-a-guid",
          coverageStateVectorBase64: encodeDocStateVectorBase64(copyA),
          publishedSeq: undefined,
        });
      });
  }
  expect(
    controller.readTabSnapshot(OPEN_EPIC_ID, OPEN_TAB_ID).presentation,
  ).toMatchObject({ kind: "ready", targetHostId: "host-a" });
  expect(documentParagraphs(artifactId, copyA)).toEqual([
    `${WAIT_RIG_BASE_TEXT} k1 k2`,
  ]);
  expect(editor().textContent).toBe(`${WAIT_RIG_BASE_TEXT} k1 k2`);
}
