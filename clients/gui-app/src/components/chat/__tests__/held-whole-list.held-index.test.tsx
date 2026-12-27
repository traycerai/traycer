/**
 * A task holding its whole artifact list: an artifact missing from the held
 * list counts as gone, and one in it stays usable.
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
import { goBack } from "@/lib/commands/actions/history-navigation";
import {
  createIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import { createPersistentMemoryHistory } from "@/lib/persistent-history";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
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
): Promise<void> {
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
  it("draws an artifact missing from the list as deleted", async () => {
    await holdWholeList(card("missing"), "held");

    expect(screen.getByText("Captured label")).toBeTruthy();
    expect(struck()).toBe(true);
    expect(screen.queryByRole("button", { name: /^Open/ })).toBeNull();
  });

  it("draws one in the list live, and opens it", async () => {
    await holdWholeList(card("present"), "held");

    expect(struck()).toBe(false);
    await userEvent.click(screen.getByRole("button", { name: /^Open/ }));
    expect(spies.openTile).toHaveBeenCalledTimes(1);
  });
});

/** Draws a sent mention of `artifactId` and clicks its chip. */
async function clickMention(artifactId: string): Promise<void> {
  const mention = mentionAttachmentFromAttrs({
    contextType: "spec",
    epicId: EPIC_ID,
    id: artifactId,
    artifactId,
    label: "Design doc",
  });
  if (mention === null) throw new Error("not a mention");
  await holdWholeList(
    <ChatUserMessageContent
      content={`See @${mention.path} now`}
      attachments={[mention]}
      openMentions
    />,
    "held",
  );
  const chip = document.querySelector("[data-composer-chip='mention']");
  if (chip === null) throw new Error("no mention chip");
  await userEvent.click(chip);
}

describe("a mention chip on a held whole list", () => {
  it("says an artifact missing from the list is no longer in the task", async () => {
    await clickMention("missing");

    expect(spies.toastError).toHaveBeenCalledExactlyOnceWith(
      "This artifact is no longer in the task",
    );
    expect(spies.openTaskArtifact).not.toHaveBeenCalled();
  });

  it("opens one in the list", async () => {
    await clickMention("present");

    expect(spies.openTaskArtifact).toHaveBeenCalledTimes(1);
    expect(spies.toastError).not.toHaveBeenCalled();
  });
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

/** Closes the tab of `artifactId` and goes one history step back to it. */
async function backToClosedTab(artifactId: string, mode: "held" | "current") {
  await holdWholeList(null, mode);
  const closed = specTile(artifactId);
  const store = useEpicCanvasStore.getState();
  const tabId = store.openEpicTab(EPIC_ID, "Task");
  store.openTileInTab(tabId, closed);
  store.openTileInTab(tabId, specTile("other"));
  const paneId =
    useEpicCanvasStore.getState().canvasByTabId[tabId]?.activePaneId ?? null;
  if (paneId === null) throw new Error("no active pane");
  store.closeCanvasTab(tabId, paneId, closed.instanceId);
  window.localStorage.setItem(
    `traycer-gui-app:last-route:${WINDOW_ID}`,
    JSON.stringify({
      entries: [
        `/epics/${EPIC_ID}/${tabId}?focusPaneId=${paneId}&focusTileInstanceId=${closed.instanceId}`,
        `/epics/${EPIC_ID}/${tabId}`,
      ],
      index: 1,
    }),
  );
  const history = createPersistentMemoryHistory(null, WINDOW_ID);
  vi.spyOn(history, "go").mockImplementation(() => {});
  const saved = () =>
    useEpicCanvasStore.getState().closedTilePayloadsByTabId[tabId]?.[
      closed.instanceId
    ]?.node;
  await waitFor(() => expect(saved()).toEqual(closed));
  act(() => goBack({ history }));
  return {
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
    const tab = await backToClosedTab("missing", "held");

    expect(tab.openTile()).toBeUndefined();
    expect(tab.saved()).toEqual(tab.closed);
  });

  it("drops the saved tab once a current whole list can establish absence", async () => {
    const tab = await backToClosedTab("missing", "current");

    expect(tab.openTile()).toBeUndefined();
    expect(tab.saved()).toBeUndefined();
  });

  it("reopens the tab of one in the list", async () => {
    const tab = await backToClosedTab("present", "held");

    expect(tab.openTile()).toEqual(tab.closed);
  });
});
