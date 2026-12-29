/**
 * Artifact cards, mentions, and saved tabs while a task holds its whole
 * artifact list. Rows in that list are still usable.
 *
 * The hold is written to the task's store (no record mode, the whole list
 * still displayed); no real task is driven into it.
 */
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mentionAttachmentFromAttrs } from "@traycer/protocol/common/composer-mention-attrs";
import { artifactProjection } from "@/components/chat/__tests__/agent-reference-chip-support";
import { ChatUserMessageContent } from "@/components/chat/chat-user-message-content";
import { ArtifactCardSegment } from "@/components/chat/segments/artifact-card-segment";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  goBack,
  goForward,
  resolveEligibleHistoryTarget,
} from "@/lib/commands/actions/history-navigation";
import {
  createIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import {
  createPersistentMemoryHistory,
  getHistoryController,
} from "@/lib/persistent-history";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { WHOLE_LIST_MODE } from "@/stores/epics/open-epic/test-support/whole-list-mode";
import type { ReactNode } from "react";

const EPIC_ID = "epic-held-list";
const TAB_ID = "tab-held-list";
const WINDOW_ID = "held-list-window";

const spies = vi.hoisted(() => ({
  openTile: vi.fn(() => null),
  openTaskArtifact: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: spies.openTile }),
}));
vi.mock(
  "@/components/task-bots/task-panel/task-panel-open",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/task-bots/task-panel/task-panel-open")
    >()),
    openTaskArtifact: spies.openTaskArtifact,
  }),
);
vi.mock("sonner", async (importOriginal) => {
  const original = await importOriginal<typeof import("sonner")>();
  return {
    ...original,
    toast: Object.assign(vi.fn(), { error: spies.toastError }),
  };
});
vi.mock("@/components/chat/use-task-reference", () => ({
  useTaskReference: () => ({ kind: "task", title: "This task" }),
}));
vi.mock("@/hooks/epic/use-task-record-requester", () => ({
  useTaskRecordRequester: (client: unknown) => client,
}));
vi.mock("@/lib/host", () => ({
  useHostBinding: () => null,
  useOptionalHostClient: () => ({ label: "window client" }),
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/lib/host/use-durable-stream-transport", async () => {
  const { fakeDurableStreamTransports } =
    await import("@/lib/host/test-support/fake-durable-stream-transport");
  return {
    useDurableStreamTransportFactory: () =>
      fakeDurableStreamTransports().opener,
  };
});
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => "host-test",
  useDerivedEffectiveHostId: () => "host-test",
}));

let rig: IndexLaneRig;

beforeEach(() => {
  rig = createIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID, lane: false });
  spies.openTile.mockClear();
  spies.openTaskArtifact.mockReset();
  spies.toastError.mockReset();
});
afterEach(() => {
  cleanup();
  disposeIndexLaneRig();
  vi.restoreAllMocks();
});

function WhenSessionOpen(props: { readonly children: ReactNode }): ReactNode {
  return useMaybeOpenEpicHandle() === null ? null : props.children;
}

/** Opens the task, holding a whole list of the one artifact `present`. */
async function holdWholeList(
  children: ReactNode,
  mode: "held" | "current",
): Promise<OpenEpicStoreHandle> {
  const tree = (content: ReactNode) => (
    <rig.Wrapper>
      <WhenSessionOpen>
        <span data-testid="session-open" />
        <TooltipProvider>{content}</TooltipProvider>
      </WhenSessionOpen>
    </rig.Wrapper>
  );
  const view = render(tree(null));
  await screen.findByTestId("session-open");
  const handle = getOpenEpicRegistry().peek(EPIC_ID);
  if (handle === null) throw new Error("the task is not open");
  act(() =>
    handle.store.setState((state) => ({
      snapshotLoaded: true,
      tree: {
        ...state.tree,
        nodeById: {
          present: {
            id: "present",
            parentId: null,
            title: "present",
            type: "spec",
            status: null,
            createdAt: 0,
            updatedAt: 0,
          },
        },
      },
      artifacts: {
        allIds: ["present"],
        byId: { present: artifactProjection("present") },
      },
      artifactRecordMode: mode === "held" ? null : WHOLE_LIST_MODE,
      artifactRecordDisplayMode: WHOLE_LIST_MODE,
    })),
  );
  view.rerender(tree(children));
  return handle;
}

function card(artifactId: string): ReactNode {
  return (
    <TabHostContext.Provider value="host-1">
      <ArtifactCardSegment
        findUnitId={null}
        operation="update"
        artifactKind="spec"
        artifactId={artifactId}
        title="Captured label"
        change={null}
      />
    </TabHostContext.Provider>
  );
}

const struck = (): boolean => document.querySelector(".line-through") !== null;

describe("an artifact card on a held whole list", () => {
  it("keeps the label of an artifact missing from the held list", async () => {
    await holdWholeList(card("missing"), "held");

    expect(screen.getByText("Captured label")).toBeTruthy();
    expect(struck()).toBe(false);
    expect(screen.queryByRole("button", { name: /^Open/ })).toBeNull();
  });

  it("draws one in the list live, and opens it", async () => {
    await holdWholeList(card("present"), "held");

    expect(struck()).toBe(false);
    await userEvent.click(screen.getByRole("button", { name: /^Open/ }));
    expect(spies.openTile).toHaveBeenCalledTimes(1);
  });
});

function mentionOf(artifactId: string): ReactNode {
  const mention = mentionAttachmentFromAttrs({
    contextType: "spec",
    epicId: EPIC_ID,
    id: artifactId,
    artifactId,
    label: "Design doc",
  });
  if (mention === null) throw new Error("not a mention");
  return (
    <ChatUserMessageContent
      content={`See @${mention.path} now`}
      attachments={[mention]}
      openMentions
    />
  );
}

async function clickMention(): Promise<void> {
  const chip = document.querySelector("[data-composer-chip='mention']");
  if (chip === null) throw new Error("no mention chip");
  await userEvent.click(chip);
}

function publishResume({ store }: OpenEpicStoreHandle): void {
  act(() =>
    store.setState({
      artifactRecordMode: WHOLE_LIST_MODE,
      artifactMembershipNeedsSnapshot: true,
    }),
  );
}

function replayCreation({ store }: OpenEpicStoreHandle, id: string): void {
  const row = artifactProjection(id);
  act(() =>
    store.setState((state) => ({
      artifacts: {
        allIds: [...state.artifacts.allIds, id],
        byId: { ...state.artifacts.byId, [id]: row },
      },
      tree: {
        ...state.tree,
        nodeById: {
          ...state.tree.nodeById,
          [id]: {
            id,
            parentId: row.parentId,
            title: row.title,
            type: "spec",
            status: row.status,
            createdAt: row.createdAt,
            updatedAt: row.updatedAt,
          },
        },
      },
    })),
  );
}

function publishDeletion({ store }: OpenEpicStoreHandle, id: string): void {
  act(() =>
    store.setState({
      deletedArtifacts: {
        allIds: [id],
        byId: {
          [id]: {
            id,
            kind: "spec",
            title: "Captured label",
            status: null,
            deletedAt: "2026-12-27T00:00:00.000Z",
          },
        },
      },
    }),
  );
}

describe("a mention chip on a held whole list", () => {
  it("treats an artifact missing from the held list as still unanswered", async () => {
    await holdWholeList(mentionOf("missing"), "held");
    await clickMention();

    expect(spies.toastError).toHaveBeenCalledExactlyOnceWith(
      "This artifact can't be opened yet",
    );
    expect(spies.openTaskArtifact).not.toHaveBeenCalled();
  });

  it("opens one in the list", async () => {
    await holdWholeList(mentionOf("present"), "held");
    await clickMention();

    expect(spies.openTaskArtifact).toHaveBeenCalledTimes(1);
    expect(spies.toastError).not.toHaveBeenCalled();
  });
});

it("keeps an unresolved card and mention through resume until creation replays", async () => {
  const task = await holdWholeList(
    <>
      {card("missing")}
      {mentionOf("missing")}
    </>,
    "held",
  );
  publishResume(task);
  expect(struck()).toBe(false);
  await clickMention();
  expect(spies.toastError).toHaveBeenCalledExactlyOnceWith(
    "This artifact can't be opened yet",
  );
  expect(spies.openTaskArtifact).not.toHaveBeenCalled();

  replayCreation(task, "missing");
  expect(struck()).toBe(false);
  expect(screen.getByRole("button", { name: /^Open/ })).toBeTruthy();
  await clickMention();
  expect(spies.openTaskArtifact).toHaveBeenCalledTimes(1);
});

it("shows the card and mention as deleted when the held list includes a tombstone", async () => {
  const task = await holdWholeList(
    <>
      {card("missing")}
      {mentionOf("missing")}
    </>,
    "held",
  );
  publishDeletion(task, "missing");
  expect(struck()).toBe(true);
  await clickMention();
  expect(spies.toastError).toHaveBeenCalledExactlyOnceWith(
    "This artifact is no longer in the task",
  );
  expect(spies.openTaskArtifact).not.toHaveBeenCalled();
});

function specTile(id: string): EpicCanvasTileRef {
  return {
    id,
    instanceId: `inst-${id}`,
    type: "spec",
    name: id,
    hostId: "host-test",
  };
}

/** Closes the tab of `artifactId` and leaves its payload on the Back stack. */
async function closeTab(
  artifactId: string,
  mode: "held" | "current",
  earlier: boolean,
) {
  const task = await holdWholeList(null, mode);
  const closed = specTile(artifactId);
  const store = useEpicCanvasStore.getState();
  const tabId = store.openEpicTab(EPIC_ID, "Task");
  store.openTileInTab(tabId, closed);
  store.openTileInTab(tabId, specTile("other"));
  const paneId =
    useEpicCanvasStore.getState().canvasByTabId[tabId]?.activePaneId ?? null;
  if (paneId === null) throw new Error("no active pane");
  store.closeCanvasTab(tabId, paneId, closed.instanceId);
  const base = `/epics/${EPIC_ID}/${tabId}`;
  const entries = [
    ...(earlier
      ? [`${base}?focusPaneId=${paneId}&focusTileInstanceId=inst-other`]
      : []),
    `${base}?focusPaneId=${paneId}&focusTileInstanceId=${closed.instanceId}`,
    base,
  ];
  window.localStorage.setItem(
    `traycer-gui-app:last-route:${WINDOW_ID}`,
    JSON.stringify({ entries, index: entries.length - 1 }),
  );
  const history = createPersistentMemoryHistory(null, WINDOW_ID);
  const controller = getHistoryController(history);
  if (controller === null) throw new Error("no history controller");
  const saved = () =>
    useEpicCanvasStore.getState().closedTilePayloadsByTabId[tabId]?.[
      closed.instanceId
    ]?.node;
  await waitFor(() => expect(saved()).toEqual(closed));
  return {
    back: () => act(() => goBack({ history })),
    forward: () => act(() => goForward({ history })),
    swipeTarget: () => resolveEligibleHistoryTarget({ history }, -1),
    entryCount: () => controller.getEntries().length,
    historyIndex: () => controller.getIndex(),
    task,
    closed,
    saved,
    openTile: () =>
      useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId[
        closed.instanceId
      ],
  };
}

describe("going back to a closed tab on a held whole list", () => {
  it("preserves the saved tab of an artifact missing from the held list", async () => {
    const tab = await closeTab("missing", "held", false);
    tab.back();

    expect(tab.openTile()).toBeUndefined();
    expect(tab.saved()).toEqual(tab.closed);
  });

  it("drops the saved tab once a current whole list can establish absence", async () => {
    const tab = await closeTab("missing", "current", false);
    tab.back();

    expect(tab.openTile()).toBeUndefined();
    expect(tab.saved()).toBeUndefined();
  });

  it("preserves the saved tab on resume and reopens it once creation replays", async () => {
    const tab = await closeTab("missing", "held", false);
    expect(tab.historyIndex()).toBe(1);
    publishResume(tab.task);
    expect(tab.swipeTarget()).toBeNull();
    tab.back();
    expect(tab.historyIndex()).toBe(1);
    expect(tab.openTile()).toBeUndefined();
    expect(tab.saved()).toEqual(tab.closed);

    replayCreation(tab.task, "missing");
    expect(tab.swipeTarget()?.index).toBe(0);
    tab.back();
    expect(tab.historyIndex()).toBe(0);
    expect(tab.openTile()).toEqual(tab.closed);
  });

  it("skips an unanswered entry with no missed updates and reaches the older page", async () => {
    const tab = await closeTab("missing", "held", true);
    publishResume(tab.task);
    expect(tab.swipeTarget()?.index).toBe(0);
    tab.back();
    expect(tab.historyIndex()).toBe(0);
    expect(tab.entryCount()).toBe(3);
    expect(tab.saved()).toEqual(tab.closed);

    tab.forward();
    expect(tab.historyIndex()).toBe(2);
    replayCreation(tab.task, "missing");
    expect(tab.swipeTarget()?.index).toBe(1);
    tab.back();
    expect(tab.historyIndex()).toBe(1);
    expect(tab.openTile()).toEqual(tab.closed);
  });

  it("discards a peer-deleted tab while the list is held", async () => {
    const tab = await closeTab("missing", "held", false);
    publishDeletion(tab.task, "missing");
    tab.back();
    expect(tab.openTile()).toBeUndefined();
    expect(tab.saved()).toBeUndefined();
  });

  it("reopens the tab of one in the list", async () => {
    const tab = await closeTab("present", "held", false);
    tab.back();

    expect(tab.openTile()).toEqual(tab.closed);
  });
});
