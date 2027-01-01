import { remoteEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import {
  installHostConnectionRegistrySource,
  resetHostConnectionRegistryForTest,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { QueueChatSettingsContext } from "@/components/chat/queued-message-stages";
import {
  installPayers,
  atlas,
  birch,
} from "@/lib/traycer-accounts/__tests__/paying-accounts";
import { onTestFinished, afterEach, describe, expect, it, vi } from "vitest";
import { useState, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type {
  OpenChatQueuedItem,
  OpenChatQueuedPromptItem,
  ChatQueuedManagedCommandItem,
  ChatQueuedPortForwardItem,
  ChatQueuedTaskCheckinItem,
  ChatQueuedMemoryCurationItem,
  ChatQueuedNotificationDigestItem,
  ChatQueuedTaskOverdueItem,
  ChatRunSettings,
  ChatActiveTurn,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { buildQueuedMessageOrderKey } from "@/components/chat/queued-message-reorder-dnd";
import {
  QueuedMessagePanel,
  QUEUED_MESSAGE_PAUSED_LABEL,
  QUEUED_MESSAGE_QUEUED_LABEL,
  QUEUED_MESSAGE_STEER_LABEL,
} from "@/components/chat/queued-message-surface";
import * as copy from "@/components/chat/fallback/fallback-copy";
import { QUEUE_PAUSED_AFTER_ERROR_TOOLTIP } from "@/components/chat/fallback/fallback-copy";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueueMessageInputContext } from "@/components/chat/queue-message-input-context";
import type { ChatSessionState } from "@/stores/chats/chat-session-store";
import { optimisticQueuedItemId } from "@/stores/chats/optimistic-queue";
import {
  createChatSessionStore,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import { queueWithDrainingPrompts } from "@/stores/chats/chat-send-state";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import type { Chat } from "@traycer/protocol/persistence/epic/schemas";

import { tooltipTextNear } from "@/components/ui/__tests__/tooltip-probe";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";
import { PersonMembersContext } from "@/hooks/identity/use-person-identity";
import { useAuthStore } from "@/stores/auth/auth-store";
interface TestDndEvent {
  readonly active: {
    readonly data: { readonly current: unknown };
  };
  readonly over: {
    readonly data: { readonly current: unknown };
    readonly rect: { readonly top: number; readonly height: number };
  } | null;
}

type TestDndHandler = (event: TestDndEvent) => void;

interface TestCollisionArgs {
  readonly pointerCoordinates: {
    readonly x: number;
    readonly y: number;
  } | null;
}

interface TestTransform {
  readonly x: number;
  readonly y: number;
  readonly scaleX: number;
  readonly scaleY: number;
}

interface TestClientRect {
  readonly width: number;
  readonly height: number;
  readonly top: number;
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
}

type TestDndModifier = (args: {
  readonly activatorEvent: Event | null;
  readonly active: null;
  readonly activeNodeRect: TestClientRect | null;
  readonly draggingNodeRect: TestClientRect | null;
  readonly containerNodeRect: TestClientRect | null;
  readonly over: null;
  readonly overlayNodeRect: TestClientRect | null;
  readonly scrollableAncestors: ReadonlyArray<Element>;
  readonly scrollableAncestorRects: ReadonlyArray<TestClientRect>;
  readonly transform: TestTransform;
  readonly windowRect: TestClientRect | null;
}) => TestTransform;

interface CapturedDndContextProps {
  readonly children: ReactNode;
  readonly autoScroll: boolean;
  readonly collisionDetection: (args: TestCollisionArgs) => unknown;
  readonly modifiers: ReadonlyArray<TestDndModifier>;
  readonly onDragStart: TestDndHandler;
  readonly onDragMove: TestDndHandler;
  readonly onDragOver: TestDndHandler;
  readonly onDragEnd: TestDndHandler;
}

interface CapturedSortableContextProps {
  readonly children: ReactNode;
}

const testState = vi.hoisted(() => ({
  providerProps: null as CapturedDndContextProps | null,
  sortableData: new Map<string, unknown>(),
}));

vi.mock("@dnd-kit/core", () => ({
  DndContext: (props: CapturedDndContextProps) => {
    testState.providerProps = props;
    return (
      <div data-testid="queued-message-dnd-provider">{props.children}</div>
    );
  },
  KeyboardSensor: class {},
  PointerSensor: class {},
  closestCenter: () => [],
  useSensor: () => null,
  useSensors: () => [],
}));

vi.mock("@dnd-kit/sortable", () => ({
  SortableContext: (props: CapturedSortableContextProps) => (
    <div data-testid="queued-message-sortable-context">{props.children}</div>
  ),
  sortableKeyboardCoordinates: () => null,
  verticalListSortingStrategy: () => [],
  useSortable: (options: { readonly id: string; readonly data: unknown }) => {
    testState.sortableData.set(options.id, options.data);
    return {
      setNodeRef: () => null,
      setActivatorNodeRef: () => null,
      // These are the attributes the REAL `useSortable` returns, and they must be
      // here or the AX7 pin below is vacuous. That is not hypothetical: this mock
      // returned `attributes: {}`, and under an ablation that re-threaded
      // `{...attributes}` onto the handle the pin stayed GREEN - spreading an
      // empty object changes no markup, so the cell asserting those attributes
      // are ABSENT could not fail whatever production did.
      //
      // An under-provisioned mock reads as a missing feature. The pin's subject
      // is "the handle does not carry dnd-kit's keyboard advertisement", so the
      // fixture has to be able to supply that advertisement.
      attributes: {
        role: "button",
        tabIndex: 0,
        "aria-disabled": false,
        "aria-roledescription": "sortable",
        "aria-describedby": "DndDescribedBy-0",
      },
      listeners: {},
      transform: null,
      transition: undefined,
      isDragging: false,
      isOver: false,
    };
  },
}));

const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "codex",
  model: "codex-test",
  permissionMode: "supervised",
  reasoningEffort: "medium",
  serviceTier: null,
  agentMode: "epic",
  profileId: null,
};

const onAbortSteerSpy = vi.fn();
const onCancelSpy = vi.fn();
const legacyResumeSpy = vi.fn(() => "legacy-resume");
const onSteerNowSpy = vi.fn();

describe("<QueuedMessagePanel />", () => {
  afterEach(() => {
    cleanup();
    useAuthStore.setState(useAuthStore.getInitialState());
    vi.clearAllMocks();
    testState.providerProps = null;
    testState.sortableData.clear();
  });

  it("names only the paused rows paid by a different account, without exposing an unknown team id", () => {
    installPayers("host-a", birch);
    const chat = {
      ...SETTINGS,
      harnessId: "traycer",
      profileId: "traycer:team:team-b",
    } as const;
    const queue = queueState(
      [atlas, birch, { type: "TEAM" as const, teamId: "missing-id" }].map(
        (accountContext, index) => ({
          ...queuedItem(
            accountContext.teamId,
            "Waiting message " + index,
            "paused",
          ),
          settings: {
            ...chat,
            profileId: "traycer:team:" + accountContext.teamId,
          },
          accountContext,
        }),
      ),
    );
    render(
      <TooltipProvider delayDuration={0}>
        <QueueChatSettingsContext.Provider value={chat}>
          <StatefulQueuePanel
            input={{ queue, readOnly: false, canAct: true, onReorder: null }}
          />
        </QueueChatSettingsContext.Provider>
      </TooltipProvider>,
    );
    const rows = screen.getAllByTestId("queued-message-row");
    expect(
      rows.map((row) => within(row).queryByText(/^Paid by/)?.textContent),
    ).toEqual(["Paid by Atlas", undefined, "Paid by Team"]);
    expect(screen.queryByText(/missing-id/)).toBeNull();
  });

  const person = { kind: "user", id: "owner-1" } as const;
  const team = { kind: "team", id: atlas.teamId, name: "Atlas" } as const;
  it.each([
    {
      name: "personal computer",
      owner: person,
      labels: ["Atlas", null, "Personal"],
    },
    { name: "team computer", owner: team, labels: ["Atlas", "Atlas", "Atlas"] },
    {
      name: "unlisted owner",
      owner: { ...team, id: "missing-id", name: "Hidden" },
      labels: ["Team", "Team", "Team"],
    },
    {
      name: "personal default",
      owner: person,
      unnamed: true,
      labels: ["Atlas", null, "Personal"],
    },
    {
      name: "owner default",
      owner: team,
      unnamed: true,
      labels: [null, null, null],
    },
    {
      name: "Codex",
      owner: person,
      unnamed: true,
      labels: ["Atlas", "Birch", "Personal"],
    },
    { name: "unknown owner", owner: null, labels: [null, null, null] },
    { name: "older computer", owner: person, labels: [null, null, null] },
    {
      name: "other senders and Claude",
      owner: person,
      labels: [null, null, null],
    },
  ])(
    "compares paused legacy payers with the chat on $name",
    ({ name, owner, labels, unnamed }) => {
      const hostId = "host-a";
      installPayers(hostId, birch);
      if (name === "older computer")
        recordNegotiatedHostManifest(hostId, {
          "providers.list": { major: 10, minor: 25 },
        });
      const entry = { ...remoteEntry(hostId, null), owner };
      installHostConnectionRegistrySource({
        directory: {
          findById: (id) => (id === hostId ? entry : null),
          onDirectoryChanged: () => ({ dispose: () => undefined }),
        },
        leases: null,
      });
      onTestFinished(resetHostConnectionRegistryForTest);
      const settings = {
        ...SETTINGS,
        harnessId: "traycer" as const,
        profileId: null,
      };
      const chat = {
        ...settings,
        harnessId: name === "Codex" ? ("codex" as const) : settings.harnessId,
        profileId: unnamed ? null : "traycer:team:team-b",
      };
      const queue = queueState(
        name === "other senders and Claude"
          ? [
              {
                ...agentQueuedItem("agent", "agent reply"),
                status: "paused",
                settings,
                accountContext: atlas,
              },
              {
                ...externalQueuedItem("outside", "paused", "next_turn"),
                settings,
                accountContext: atlas,
              },
              {
                ...queuedItem("other", "Claude", "paused"),
                settings: { ...settings, harnessId: "claude" },
                accountContext: atlas,
              },
            ]
          : [atlas, birch, { type: "PERSONAL" as const }].map(
              (accountContext, index) => ({
                ...queuedItem("row-" + index, "waiting " + index, "paused"),
                settings,
                accountContext,
              }),
            ),
      );
      const client = new QueryClient();
      onTestFinished(() => client.clear());
      render(
        <QueryClientProvider client={client}>
          <TabHostContext value={hostId}>
            <TooltipProvider delayDuration={0}>
              <QueueChatSettingsContext value={chat}>
                <StatefulQueuePanel
                  input={{
                    queue,
                    readOnly: false,
                    canAct: true,
                    onReorder: null,
                  }}
                />
              </QueueChatSettingsContext>
            </TooltipProvider>
          </TabHostContext>
        </QueryClientProvider>,
      );
      expect(
        screen
          .getAllByTestId("queued-message-row")
          .map(
            (row) => within(row).queryByText(/^Paid by/)?.textContent ?? null,
          ),
      ).toEqual(
        labels.map((label) => (label === null ? null : "Paid by " + label)),
      );
      expect(document.body.textContent).not.toContain("missing-id");
    },
  );

  it("renders drag handles for movable queued rows and removes arrow actions", () => {
    renderPanel({
      queue: queueState([
        queuedItem("queue-1", "First queued prompt", "pending"),
        queuedItem("queue-2", "Second queued prompt", "pending"),
      ]),
      readOnly: false,
      canAct: true,
      onReorder: null,
    });

    expect(screen.getAllByTestId("queued-message-row")).toHaveLength(2);
    expect(screen.getAllByTestId("queued-message-drag-handle")).toHaveLength(2);
    expect(
      screen.queryByRole("button", { name: "Move queued message up" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Move queued message down" }),
    ).toBeNull();
  });

  it("renders the drag handle disabled when only one queued row is visible", () => {
    renderPanel({
      queue: queueState([queuedItem("queue-1", "Only prompt", "pending")]),
      readOnly: false,
      canAct: true,
      onReorder: null,
    });

    expect(screen.getAllByTestId("queued-message-row")).toHaveLength(1);
    const handle = screen.getByTestId("queued-message-drag-handle");
    expect(handle.getAttribute("data-disabled")).toBe("true");
    expect(handle.tagName).toBe("SPAN");
    expect(
      screen.queryByRole("button", { name: "Drag to reorder queued message" }),
    ).toBeNull();
  });

  it("AX7: the drag handle is hidden from assistive technology and out of the tab order, for EVERY row - enabled ones included", () => {
    renderPanel({
      queue: queueState([
        queuedItem("queue-1", "First queued prompt", "pending"),
        queuedItem("queue-2", "Second queued prompt", "pending"),
      ]),
      readOnly: false,
      canAct: true,
      onReorder: vi.fn(),
    });

    // Two rows, so reordering is possible and both handles are ENABLED - the
    // case the old `attributes` spread applied to. The disabled single-row
    // handle was already a hidden span; this is about the other branch.
    const handles = screen.getAllByTestId("queued-message-drag-handle");
    expect(handles).toHaveLength(2);
    for (const handle of handles) {
      // Falsification, and it now takes TWO steps, which is the point:
      // `useQueuedMessageRowSortable` no longer returns `attributes` at all, so
      // re-adding the defect means restoring that field to
      // `UseQueuedMessageRowSortableReturn` first, and only then threading it
      // to this handle and spreading it. dnd-kit supplies `role="button"`,
      // `tabIndex={0}`, `aria-roledescription="sortable"` and an
      // `aria-describedby` naming the space-bar gesture - four of the six
      // assertions in this loop redden, `aria-hidden` and `tagName` staying
      // green.
      //
      // Measured, and the first attempt measured ZERO: the mock above returned
      // `attributes: {}`, so the spread added no markup and this cell could not
      // fail. It reddens now because that fixture was fixed - see the comment
      // on the `useSortable` mock.
      expect(handle.getAttribute("aria-hidden")).toBe("true");
      expect(handle.getAttribute("aria-roledescription")).toBeNull();
      expect(handle.getAttribute("aria-describedby")).toBeNull();
      expect(handle.getAttribute("tabindex")).toBeNull();
      expect(handle.getAttribute("role")).toBeNull();
      expect(handle.tagName).toBe("SPAN");
    }

    // And nothing anywhere still offers it by name. `queryByRole` would not
    // see an `aria-hidden` node, so this is the assertion that would catch a
    // handle re-exposed WITHOUT the dnd-kit attributes - a plain
    // `<button aria-label="Drag to reorder…">` with no working key handler,
    // which is the same defect wearing different markup.
    expect(
      screen.queryByRole("button", { name: /Drag to reorder/ }),
    ).toBeNull();
    // The pointer affordance survives: the handle is still the tooltip's
    // trigger, so this is a change to what AT is told, not a removal of the
    // control. Asserted STRUCTURALLY rather than through `tooltipTextNear`,
    // which opens the tip by focusing the trigger - and this trigger is now
    // deliberately not focusable, so reading its text would be testing the
    // probe's reach rather than the handle.
    expect(handles[0].getAttribute("data-slot")).toBe("tooltip-trigger");
  });

  it("collapses and expands queued rows from the header", () => {
    renderPanel({
      queue: queueState([
        queuedItem("queue-1", "First queued prompt", "pending"),
        queuedItem("queue-2", "Second queued prompt", "pending"),
      ]),
      readOnly: false,
      canAct: true,
      onReorder: null,
    });

    expect(screen.getByTestId("queued-message-list")).not.toBeNull();

    fireEvent.click(screen.getByTestId("queued-message-header-toggle"));
    expect(screen.queryByTestId("queued-message-list")).toBeNull();

    fireEvent.click(screen.getByTestId("queued-message-header-toggle"));
    expect(screen.getByTestId("queued-message-list")).not.toBeNull();
  });

  it("matches pinned section card chrome and header ordering", () => {
    renderPanel({
      queue: runningQueueState([
        queuedItem("queue-1", "First queued prompt", "pending"),
        queuedItem("queue-2", "Second queued prompt", "pending"),
      ]),
      readOnly: false,
      canAct: true,
      onReorder: null,
    });

    const panel = screen.getByTestId("queued-message-rows");
    const header = screen.getByTestId("queued-message-header");
    const toggle = screen.getByTestId("queued-message-header-toggle");
    const runningDot = screen.getByLabelText("Queue running");
    const title = screen.getByText("Message queue");
    const divider = screen.getByTestId("queued-message-header-divider");
    const statusIcon = screen.getByTestId("queued-message-header-status-icon");
    const count = screen.getByText("2 messages");

    expect(panel.className).toContain("bg-muted/30");
    expect(header.className).toContain("items-stretch");
    expect(header.className).not.toContain("border-b");
    expect(toggle.className).toContain("hover:bg-muted/50");
    expect(count.hasAttribute("aria-live")).toBe(false);
    expect(screen.queryByText("Queue running")).toBeNull();
    expect(
      runningDot.compareDocumentPosition(title) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      title.compareDocumentPosition(divider) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      divider.compareDocumentPosition(statusIcon) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      statusIcon.compareDocumentPosition(count) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it.each([
    { activeTurnStatus: "running" as const, rings: true },
    { activeTurnStatus: null, rings: false },
  ])(
    "rings the Queue running dot only while a turn runs (turn: $activeTurnStatus)",
    ({ activeTurnStatus, rings }) => {
      renderPanel({
        queue: runningQueueState([
          queuedItem("queue-1", "First queued prompt", "pending"),
        ]),
        activeTurnStatus,
        readOnly: false,
        canAct: true,
        onReorder: null,
      });

      expect(screen.getByLabelText("Queue running")).not.toBeNull();
      const header = screen.getByTestId("queued-message-header");
      expect(
        tooltipTextNear(screen.getByTestId("queued-message-header-toggle")),
      ).toBe("Messages waiting to be sent");
      expect(header.querySelector(".status-ping") !== null).toBe(rings);
    },
  );

  it("offers Play only for a manually paused human backlog", () => {
    const held = queuedItem("old", "Waiting", "paused");
    renderPanel({
      queue: { status: "paused", pausedReason: "user", items: [held] },
      readOnly: false,
      canAct: true,
      onReorder: null,
    });
    fireEvent.click(screen.getByRole("button", { name: "Resume queue" }));
    expect(legacyResumeSpy).toHaveBeenCalledTimes(1);
  });

  it("keeps Play hidden when a profile refusal also has the user pause label", () => {
    const held = queuedItem("blocked", "Waiting", "paused");
    renderPanel({
      queue: {
        status: "paused",
        pausedReason: "user",
        items: [{ ...held, fallbackReason: "Account unavailable" }],
      },
      readOnly: false,
      canAct: true,
      onReorder: null,
    });
    expect(screen.queryByRole("button", { name: "Resume queue" })).toBeNull();
  });

  it.each(["paused", "pending"] as const)(
    "keeps the %s queue collapsible without manual playback controls",
    (status) => {
      renderPanel({
        queue:
          status === "pending"
            ? runningQueueState([
                queuedItem("queue-1", "First queued prompt", status),
              ])
            : queueState([
                queuedItem("queue-1", "First queued prompt", status),
              ]),
        readOnly: false,
        canAct: true,
        onReorder: null,
      });
      const header = screen.getByTestId("queued-message-header");
      expect([...header.querySelectorAll("button")]).toEqual([
        screen.getByTestId("queued-message-header-toggle"),
      ]);
    },
  );

  it("keeps row actions in a sticky corner", () => {
    renderPanel({
      queue: queueState([
        queuedItem("queue-1", "First queued prompt", "pending"),
        queuedItem("queue-2", "Second queued prompt", "pending"),
      ]),
      readOnly: false,
      canAct: true,
      onReorder: null,
    });

    expect(
      screen.getAllByRole("button", { name: "Steer queued message now" }),
    ).toHaveLength(2);
    expect(screen.queryByText(/After current turn/)).toBeNull();

    const firstRow = screen.getAllByTestId("queued-message-row")[0];
    const rowButtons = within(firstRow).getAllByRole("button");
    // The drag handle is deliberately NOT in this list. It used to lead it as
    // "Drag to reorder queued message"; AX7 took it out of the accessibility
    // tree and the tab order, because dnd-kit's `attributes` advertised a
    // space-bar gesture `PointerSensor` alone never implemented. The row's
    // three real controls are what a keyboard reaches.
    expect(
      rowButtons.map((button) => button.getAttribute("aria-label")),
    ).toEqual([
      "Edit queued message",
      "Delete queued message",
      "Steer queued message now",
    ]);

    const toolbar = within(firstRow).getByTestId("queued-message-row-toolbar");
    expect(toolbar.className).toContain("sticky");
    expect(toolbar.className).toContain("top-0");
    expect(toolbar.className).toContain("float-right");

    const editButton = within(firstRow).getByRole("button", {
      name: "Edit queued message",
    });
    const revealSlot = editButton.parentElement;
    expect(revealSlot?.className).not.toContain("absolute");
    expect(revealSlot?.className).not.toContain("opacity-0");
  });

  it("keeps external prompts deletable, steerable and movable while hiding Edit", () => {
    const external = externalQueuedItem(
      "queue-external",
      "pending",
      "next_turn",
    );
    renderPanel({
      queue: runningQueueState([
        external,
        queuedItem("queue-local", "Local follow-up", "pending"),
      ]),
      readOnly: false,
      canAct: true,
      onReorder: null,
    });

    const rows = screen.getAllByTestId("queued-message-row");
    const externalRow = rows.find(
      (row) => within(row).queryByText("External response") !== null,
    );
    const localRow = rows.find(
      (row) => within(row).queryByText("Local follow-up") !== null,
    );
    if (externalRow === undefined || localRow === undefined) {
      throw new Error("Both queued prompt rows should be rendered.");
    }

    expect(
      within(externalRow)
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(["Delete queued message", "Steer queued message now"]);
    expect(
      within(externalRow)
        .getByTestId("queued-message-drag-handle")
        .getAttribute("data-disabled"),
    ).not.toBe("true");
    expect(
      within(localRow).getByRole("button", { name: "Edit queued message" }),
    ).not.toBeNull();

    fireEvent.click(
      within(externalRow).getByRole("button", {
        name: "Delete queued message",
      }),
    );
    expect(onCancelSpy).toHaveBeenCalledWith(external);
    fireEvent.click(
      within(externalRow).getByRole("button", {
        name: "Steer queued message now",
      }),
    );
    expect(onSteerNowSpy).toHaveBeenCalledWith(external);
  });

  it("keeps Move to composer for an external same-turn prompt", () => {
    const external = externalQueuedItem(
      "queue-external-same-turn",
      "pending",
      "same_turn",
    );
    renderPanel({
      queue: runningQueueState([external]),
      readOnly: false,
      canAct: true,
      onReorder: null,
    });

    const row = screen.getByTestId("queued-message-row");
    expect(
      within(row)
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual([
      "Move queued message to composer",
      "Delete queued message",
      "Steer queued message now",
    ]);
  });

  it("offers no Edit or Steer in a chat that takes no person's message, and keeps Delete", () => {
    render(
      <QueueMessageInputContext.Provider value={false}>
        <TooltipProvider delayDuration={0}>
          <StatefulQueuePanel
            input={{
              queue: queueState([
                queuedItem("queue-1", "First queued prompt", "pending"),
              ]),
              readOnly: false,
              canAct: true,
              onReorder: null,
            }}
          />
        </TooltipProvider>
      </QueueMessageInputContext.Provider>,
    );

    const row = screen.getByTestId("queued-message-row");
    expect(
      within(row)
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(["Delete queued message"]);
  });

  it("places locked row status in the sticky row chrome", () => {
    renderPanel({
      queue: queueState([
        queuedItem("queue-1", "Frozen steering prompt", "steer_requested"),
      ]),
      readOnly: false,
      canAct: true,
      onReorder: null,
    });

    const row = screen.getByTestId("queued-message-row");
    expect(
      within(row).queryByRole("button", { name: "Edit queued message" }),
    ).toBeNull();

    const toolbar = within(row).getByTestId("queued-message-row-toolbar");
    expect(toolbar.className).toContain("sticky");
    expect(toolbar.className).toContain("float-right");
    expect(toolbar.className).not.toContain("border-border/60");
    expect(toolbar.className).not.toContain("shadow-lg");
    expect(
      within(toolbar).getByText(QUEUED_MESSAGE_STEER_LABEL),
    ).not.toBeNull();
  });

  it("offers an un-stage control for a safe-point steer still waiting", () => {
    const waiting: OpenChatQueuedItem = {
      ...queuedItem("queue-1", "Waiting prompt", "steer_requested"),
      delivery: "same_turn",
      targetTurnId: "turn-1",
      steerRequest: {
        mode: "safe_point",
        targetTurnId: "turn-1",
        requestedAt: 1,
      },
    };
    renderPanel({
      queue: runningQueueState([waiting]),
      readOnly: false,
      canAct: true,
      onReorder: null,
    });

    const row = screen.getByTestId("queued-message-row");
    // The full edit/steer toolbar stays hidden while steer-locked...
    expect(
      within(row).queryByRole("button", { name: "Edit queued message" }),
    ).toBeNull();
    // ...but a single revert affordance is now offered.
    const abort = within(row).getByRole("button", { name: "Cancel steer" });
    fireEvent.click(abort);
    expect(onAbortSteerSpy).toHaveBeenCalledTimes(1);
    expect(onAbortSteerSpy.mock.calls[0]?.[0]).toMatchObject({
      queueItemId: "queue-1",
    });
  });

  it("hides the un-stage control for an interrupt-restart steer", () => {
    const restarting: OpenChatQueuedItem = {
      ...queuedItem("queue-1", "Restart prompt", "steer_requested"),
      targetTurnId: "turn-1",
      steerRequest: {
        mode: "interrupt_restart",
        targetTurnId: "turn-1",
        requestedAt: 1,
      },
    };
    renderPanel({
      queue: runningQueueState([restarting]),
      readOnly: false,
      canAct: true,
      onReorder: null,
    });

    const row = screen.getByTestId("queued-message-row");
    expect(
      within(row).queryByRole("button", { name: "Cancel steer" }),
    ).toBeNull();
    const toolbar = within(row).getByTestId("queued-message-row-toolbar");
    expect(
      within(toolbar).getByText(QUEUED_MESSAGE_STEER_LABEL),
    ).not.toBeNull();
  });

  it("caps each queued prompt preview at three text lines", () => {
    renderPanel({
      queue: queueState([
        queuedItem(
          "queue-1",
          "First queued prompt\nSecond queued prompt\nThird queued prompt\nFourth queued prompt",
          "pending",
        ),
      ]),
      readOnly: false,
      canAct: true,
      onReorder: null,
    });

    const content = within(
      screen.getByTestId("queued-message-row"),
    ).getByTestId("queued-message-content-scroll");
    expect(content.className).toContain("max-h-[calc(3lh+--spacing(1))]");
    expect(content.className).toContain("overflow-y-auto");
  });

  it("preserves ordered-list structure in queued prompt previews", () => {
    renderPanel({
      queue: queueState([
        {
          ...queuedItem("queue-1", "ignored", "pending"),
          message: {
            kind: "user",
            content: orderedListContent(["First step", "Second step"]),
            browserAnnotations: [],
          },
        },
      ]),
      readOnly: false,
      canAct: true,
      onReorder: null,
    });

    const preview = screen.getByTestId("queued-message-content-preview");
    const orderedList = within(preview).getByRole("list");
    expect(orderedList.tagName).toBe("OL");
    expect(preview.className).not.toContain("[&_ol]:inline");
    expect(within(orderedList).getByText("First step")).not.toBeNull();
    expect(within(orderedList).getByText("Second step")).not.toBeNull();
  });

  it("keeps steer-locked rows visible but frozen", () => {
    renderPanel({
      queue: queueState([
        queuedItem("queue-1", "First queued prompt", "pending"),
        queuedItem("queue-2", "Frozen steering prompt", "steer_requested"),
        queuedItem("queue-3", "Third queued prompt", "pending"),
      ]),
      readOnly: false,
      canAct: true,
      onReorder: null,
    });

    expect(screen.getAllByTestId("queued-message-row")).toHaveLength(3);
    expect(screen.getAllByTestId("queued-message-drag-handle")).toHaveLength(3);
    expect(screen.getByText("Frozen steering prompt")).not.toBeNull();
    expect(screen.getByText(QUEUED_MESSAGE_STEER_LABEL)).not.toBeNull();

    const frozenRow = screen.getAllByTestId("queued-message-row")[1];
    expect(within(frozenRow).queryByRole("button")).toBeNull();
    const frozenHandle = within(frozenRow).getByTestId(
      "queued-message-drag-handle",
    );
    expect(frozenHandle.getAttribute("data-disabled")).toBe("true");
  });

  it("renders optimistic queued sends as locked sending rows", () => {
    renderPanel({
      queue: queueState([
        queuedItem(
          optimisticQueuedItemId("action-1"),
          "Attachment prompt",
          "pending",
        ),
      ]),
      readOnly: false,
      canAct: true,
      onReorder: null,
    });

    expect(screen.getAllByTestId("queued-message-row")).toHaveLength(1);
    expect(screen.getByText("Attachment prompt")).not.toBeNull();
    expect(screen.getByTestId("queued-message-in-flight-mark")).not.toBeNull();
    expect(
      within(screen.getByTestId("queued-message-row")).queryByRole("button"),
    ).toBeNull();
    expect(
      screen
        .getByTestId("queued-message-drag-handle")
        .getAttribute("data-disabled"),
    ).toBe("true");
  });

  it("does not render drag handles or owner actions in read-only mode", () => {
    renderPanel({
      queue: queueState([
        queuedItem("queue-1", "First queued prompt", "pending"),
        queuedItem("queue-2", "Second queued prompt", "pending"),
      ]),
      readOnly: true,
      canAct: false,
      onReorder: null,
    });

    expect(screen.queryByTestId("queued-message-drag-handle")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Edit queued message" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Delete queued message" }),
    ).toBeNull();
  });

  it("commits a dropped reorder through the queueReorder contract once", () => {
    const first = queuedItem("queue-1", "First queued prompt", "pending");
    const second = queuedItem("queue-2", "Second queued prompt", "pending");
    const onReorder = vi.fn();
    renderPanel({
      queue: queueState([first, second]),
      readOnly: false,
      canAct: true,
      onReorder,
    });

    const provider = testState.providerProps;
    expect(provider).not.toBeNull();
    if (provider === null) return;

    const orderKey = buildQueuedMessageOrderKey(["queue-1", "queue-2"]);

    act(() => {
      provider.onDragStart(
        makeDndEvent({
          sourceData: queuedDndData("queue-2", 1, orderKey),
          target: null,
        }),
      );
      // The drop math reads the pointer from the collision pass (the same
      // point that picked `over`), never from activatorEvent + delta.
      provider.collisionDetection({ pointerCoordinates: { x: 0, y: 101 } });
      provider.onDragEnd(
        makeDndEvent({
          sourceData: queuedDndData("queue-2", 1, orderKey),
          target: {
            data: queuedDndData("queue-1", 0, orderKey),
            top: 100,
            height: 40,
          },
        }),
      );
    });

    expect(onReorder).toHaveBeenCalledTimes(1);
    expect(onReorder).toHaveBeenCalledWith(second, "queue-1");
  });

  it("contains queue drags inside the queue scroll region without edge auto-scroll", () => {
    renderPanel({
      queue: queueState([
        queuedItem("queue-1", "First queued prompt", "pending"),
        queuedItem("queue-2", "Second queued prompt", "pending"),
      ]),
      readOnly: false,
      canAct: true,
      onReorder: null,
    });

    const provider = testState.providerProps;
    expect(provider).not.toBeNull();
    if (provider === null) return;

    expect(provider.autoScroll).toBe(false);
    expect(provider.modifiers).toHaveLength(1);

    const [modifier] = provider.modifiers;
    const sourceRect = makeClientRect({
      top: 100,
      left: 20,
      width: 300,
      height: 40,
    });
    const scrollRegionRect = makeClientRect({
      top: 120,
      left: 10,
      width: 320,
      height: 120,
    });

    expect(
      modifier(
        makeModifierArgs({
          transform: { x: -40, y: -120, scaleX: 1, scaleY: 1 },
          draggingNodeRect: sourceRect,
          scrollableAncestorRects: [scrollRegionRect],
        }),
      ),
    ).toEqual({ x: -10, y: 20, scaleX: 1, scaleY: 1 });

    expect(
      modifier(
        makeModifierArgs({
          transform: { x: 40, y: 200, scaleX: 1, scaleY: 1 },
          draggingNodeRect: sourceRect,
          scrollableAncestorRects: [scrollRegionRect],
        }),
      ),
    ).toEqual({ x: 10, y: 100, scaleX: 1, scaleY: 1 });
  });

  it("renders received A2A items as read-only rows with a sender badge", () => {
    renderPanel({
      queue: queueState([
        queuedItem("queue-user", "User prompt", "pending"),
        agentQueuedItem("queue-agent", "Agent response"),
      ]),
      readOnly: false,
      canAct: true,
      onReorder: null,
    });

    // Both the user-typed and the received A2A item render rows now.
    expect(screen.getAllByTestId("queued-message-row")).toHaveLength(2);
    expect(screen.getByText("Agent response")).not.toBeNull();

    const agentRow = screen.getAllByTestId("queued-message-row")[1];
    // The received row carries no owner actions...
    expect(
      within(agentRow).queryByRole("button", { name: "Edit queued message" }),
    ).toBeNull();
    expect(
      within(agentRow).queryByRole("button", { name: "Delete queued message" }),
    ).toBeNull();
    expect(
      within(agentRow).queryByRole("button", {
        name: "Steer queued message now",
      }),
    ).toBeNull();
    // ...but it is labelled as received and can still be reordered.
    expect(
      tooltipTextNear(
        within(agentRow).getByTestId("queued-message-sender-badge"),
      ),
    ).toMatch(/Response received from/);
    expect(
      within(agentRow).getByTestId("queued-message-drag-handle"),
    ).not.toBeNull();
  });

  it("names whose message a row is only where it is another person's", () => {
    useAuthStore.setState({
      status: "signed-in",
      profile: { userId: "owner-1", userName: "V", email: "v@example.com" },
      contextMetadata: { userId: "owner-1", username: "V" },
    });
    const resolveMember = (userId: string) =>
      userId === "priya"
        ? { userId, displayName: "Priya", avatarUrl: null }
        : null;
    render(
      <QueryClientProvider client={new QueryClient()}>
        <PersonMembersContext value={resolveMember}>
          <TooltipProvider delayDuration={0}>
            <StatefulQueuePanel
              input={{
                queue: queueState([
                  queuedItem("queue-mine", "My prompt", "pending"),
                  {
                    ...queuedItem("queue-hers", "Her prompt", "pending"),
                    sender: { type: "user", userId: "priya" },
                  },
                ]),
                readOnly: false,
                canAct: true,
                onReorder: null,
              }}
            />
          </TooltipProvider>
        </PersonMembersContext>
      </QueryClientProvider>,
    );

    const [mine, hers] = screen.getAllByTestId("queued-message-row");
    expect(
      within(mine).queryByTestId("queued-message-person-badge"),
    ).toBeNull();
    expect(
      within(hers).getByTestId("queued-message-person-badge").textContent,
    ).toContain("Priya");
  });

  it("renders received A2A items even when the queue holds only A2A items", () => {
    renderPanel({
      queue: queueState([agentQueuedItem("queue-agent", "Agent response")]),
      readOnly: false,
      canAct: true,
      onReorder: null,
    });

    expect(screen.getAllByTestId("queued-message-row")).toHaveLength(1);
    expect(screen.getByText("Agent response")).not.toBeNull();
  });

  it("offers cancel on a received agent prompt held for a provider sign-in", () => {
    renderPanel({
      queue: queueState([
        signInParkedAgentItem("queue-parked", "Agent prompt", true),
      ]),
      readOnly: false,
      canAct: true,
      onReorder: null,
    });

    const parkedRow = screen.getByTestId("queued-message-row");
    // Still a received row: no edit and no steer, only the cancel.
    expect(
      within(parkedRow).queryByRole("button", { name: "Edit queued message" }),
    ).toBeNull();
    expect(
      within(parkedRow).queryByRole("button", {
        name: "Steer queued message now",
      }),
    ).toBeNull();
    fireEvent.click(
      within(parkedRow).getByRole("button", {
        name: "Cancel agent message waiting for sign-in",
      }),
    );
    expect(onCancelSpy).toHaveBeenCalledTimes(1);
    expect(onCancelSpy.mock.calls[0]?.[0]).toMatchObject({
      queueItemId: "queue-parked",
      kind: "prompt",
    });
  });

  it("offers no cancel on a paused agent prompt the host does not hold for a sign-in", () => {
    renderPanel({
      queue: queueState([
        signInParkedAgentItem("queue-flag-false", "Agent prompt", false),
        signInParkedAgentItem("queue-flag-absent", "Older host", undefined),
      ]),
      readOnly: false,
      canAct: true,
      onReorder: null,
    });

    for (const row of screen.getAllByTestId("queued-message-row")) {
      expect(
        within(row).queryByRole("button", {
          name: "Cancel agent message waiting for sign-in",
        }),
      ).toBeNull();
    }
  });

  it("hides the sign-in park cancel in read-only mode", () => {
    renderPanel({
      queue: queueState([
        signInParkedAgentItem("queue-parked", "Agent prompt", true),
      ]),
      readOnly: true,
      canAct: true,
      onReorder: null,
    });

    expect(
      within(screen.getByTestId("queued-message-row")).queryByRole("button", {
        name: "Cancel agent message waiting for sign-in",
      }),
    ).toBeNull();
  });

  it("renders a managed-command item as a describable, cancellable chip", () => {
    renderPanel({
      queue: queueState([
        queuedItem("queue-user", "User prompt", "pending"),
        managedCommandQueuedItem("queue-managed", "bun test --watch"),
      ]),
      readOnly: false,
      canAct: true,
      onReorder: null,
    });

    expect(screen.getAllByTestId("queued-message-row")).toHaveLength(2);
    const managedRow = screen.getAllByTestId("queued-message-row")[1];

    // The chip names the command it will deliver output for.
    expect(within(managedRow).getByText("bun test --watch")).not.toBeNull();
    expect(
      within(managedRow).getByTestId("queued-managed-command-badge"),
    ).not.toBeNull();

    // Never editable, never hand-steerable (decision 6).
    expect(
      within(managedRow).queryByRole("button", { name: "Edit queued message" }),
    ).toBeNull();
    expect(
      within(managedRow).queryByRole("button", {
        name: "Steer queued message now",
      }),
    ).toBeNull();

    // ...but the user can cancel it.
    const cancel = within(managedRow).getByRole("button", {
      name: "Cancel queued command output",
    });
    fireEvent.click(cancel);
    expect(onCancelSpy).toHaveBeenCalledTimes(1);
    expect(onCancelSpy.mock.calls[0]?.[0]).toMatchObject({
      queueItemId: "queue-managed",
      kind: "managed-command",
    });
  });

  it("lets a managed-command item be reordered like any other row", () => {
    renderPanel({
      queue: queueState([
        queuedItem("queue-user", "User prompt", "pending"),
        managedCommandQueuedItem("queue-managed", "tail -f server.log"),
      ]),
      readOnly: false,
      canAct: true,
      onReorder: null,
    });

    const managedRow = screen.getAllByTestId("queued-message-row")[1];
    const handle = within(managedRow).getByTestId("queued-message-drag-handle");
    expect(handle.getAttribute("data-disabled")).not.toBe("true");
  });

  it("labels a paused managed-command item", () => {
    renderPanel({
      queue: queueState([
        {
          ...managedCommandQueuedItem("queue-managed", "bun test"),
          status: "paused",
        },
      ]),
      readOnly: false,
      canAct: true,
      onReorder: null,
    });

    const managedRow = screen.getByTestId("queued-message-row");
    expect(
      within(managedRow).getByText(QUEUED_MESSAGE_PAUSED_LABEL),
    ).not.toBeNull();
  });

  it("labels a pending same-turn delivery Steer and keeps its cancel lever open", () => {
    renderPanel({
      queue: queueState([
        {
          ...managedCommandQueuedItem("queue-managed", "bun test"),
          delivery: "same_turn",
          targetTurnId: "turn-1",
        },
      ]),
      readOnly: false,
      canAct: true,
      onReorder: null,
    });

    const managedRow = screen.getByTestId("queued-message-row");
    expect(
      within(managedRow).getByText(QUEUED_MESSAGE_STEER_LABEL),
    ).not.toBeNull();
    // Not yet at the handover: the cancel lever is still open.
    expect(
      within(managedRow).queryByRole("button", { name: /cancel/i }),
    ).not.toBeNull();
  });

  it("labels a next-turn delivery as Queued", () => {
    renderPanel({
      queue: queueState([
        managedCommandQueuedItem("queue-managed", "bun test"),
      ]),
      readOnly: false,
      canAct: true,
      onReorder: null,
    });

    const managedRow = screen.getByTestId("queued-message-row");
    expect(
      within(managedRow).getByText(QUEUED_MESSAGE_QUEUED_LABEL),
    ).not.toBeNull();
  });

  it("labels a steering managed-command item and closes its cancel lever", () => {
    renderPanel({
      queue: queueState([
        {
          ...managedCommandQueuedItem("queue-managed", "bun test"),
          status: "steering",
        },
      ]),
      readOnly: false,
      canAct: true,
      onReorder: null,
    });

    // The handover window: the digest is being delivered into the running
    // turn. The label is what tells the user why the controls went away -
    // without it the row locks silently.
    const managedRow = screen.getByTestId("queued-message-row");
    expect(
      within(managedRow).getByText(QUEUED_MESSAGE_STEER_LABEL),
    ).not.toBeNull();
    expect(managedRow.getAttribute("aria-busy")).toBe("true");
    expect(
      within(managedRow).queryByRole("button", { name: /cancel/i }),
    ).toBeNull();
  });

  // The next two pin `readOnly` and `canAct` one at a time: the cancel action
  // reads them independently, so a single test setting both to their hiding
  // value would still pass with either check regressed.
  it("hides the managed-command cancel action in read-only mode", () => {
    renderPanel({
      queue: queueState([
        managedCommandQueuedItem("queue-managed", "bun test"),
      ]),
      readOnly: true,
      canAct: true,
      onReorder: null,
    });

    const managedRow = screen.getByTestId("queued-message-row");
    expect(
      within(managedRow).queryByRole("button", {
        name: "Cancel queued command output",
      }),
    ).toBeNull();
  });

  it("hides the managed-command cancel action when the viewer cannot act", () => {
    renderPanel({
      queue: queueState([
        managedCommandQueuedItem("queue-managed", "bun test"),
      ]),
      readOnly: false,
      canAct: false,
      onReorder: null,
    });

    const managedRow = screen.getByTestId("queued-message-row");
    expect(
      within(managedRow).queryByRole("button", {
        name: "Cancel queued command output",
      }),
    ).toBeNull();
  });

  it("renders a port-forward item as a describable, cancellable chip whose status uses the delivery vocabulary", () => {
    renderPanel({
      queue: queueState([
        queuedItem("queue-user", "User prompt", "pending"),
        portForwardQueuedItem("queue-forward", "dev server was interrupted"),
      ]),
      readOnly: false,
      canAct: true,
      onReorder: null,
    });

    expect(screen.getAllByTestId("queued-message-row")).toHaveLength(2);
    const forwardRow = screen.getAllByTestId("queued-message-row")[1];

    // The content is the item's own description - it is content-free
    // otherwise, like the managed-command item.
    expect(
      within(forwardRow).getByText("dev server was interrupted"),
    ).not.toBeNull();
    expect(
      within(forwardRow).getByTestId("queued-port-forward-badge"),
    ).not.toBeNull();

    // Never editable, never hand-steerable - same as a managed-command row.
    expect(
      within(forwardRow).queryByRole("button", { name: "Edit queued message" }),
    ).toBeNull();
    expect(
      within(forwardRow).queryByRole("button", {
        name: "Steer queued message now",
      }),
    ).toBeNull();

    // Its own cancel aria-label, distinct from the managed-command one.
    const cancel = within(forwardRow).getByRole("button", {
      name: "Dismiss port forward notice",
    });
    fireEvent.click(cancel);
    expect(onCancelSpy).toHaveBeenCalledTimes(1);
    expect(onCancelSpy.mock.calls[0]?.[0]).toMatchObject({
      queueItemId: "queue-forward",
      kind: "port-forward",
    });
  });

  it("labels a paused port-forward item with the same status vocabulary a managed-command item uses", () => {
    renderPanel({
      queue: queueState([
        {
          ...portForwardQueuedItem("queue-forward", "interrupted"),
          status: "paused",
        },
      ]),
      readOnly: false,
      canAct: true,
      onReorder: null,
    });

    const forwardRow = screen.getByTestId("queued-message-row");
    // Same literal "Paused" the managed-command item's paused test above
    // asserts - the host-authored kinds share the delivery vocabulary.
    expect(
      within(forwardRow).getByText(QUEUED_MESSAGE_PAUSED_LABEL),
    ).not.toBeNull();
  });

  it("labels a steering port-forward item Steer and closes its cancel lever, matching the managed-command item", () => {
    renderPanel({
      queue: queueState([
        {
          ...portForwardQueuedItem("queue-forward", "interrupted"),
          status: "steering",
        },
      ]),
      readOnly: false,
      canAct: true,
      onReorder: null,
    });

    const forwardRow = screen.getByTestId("queued-message-row");
    expect(
      within(forwardRow).getByText(QUEUED_MESSAGE_STEER_LABEL),
    ).not.toBeNull();
    expect(forwardRow.getAttribute("aria-busy")).toBe("true");
    expect(
      within(forwardRow).queryByRole("button", { name: /cancel|dismiss/i }),
    ).toBeNull();
  });

  it("keeps the managed-command row's own cancel aria-label distinct from the port-forward one", () => {
    renderPanel({
      queue: queueState([
        managedCommandQueuedItem("queue-managed", "bun test --watch"),
      ]),
      readOnly: false,
      canAct: true,
      onReorder: null,
    });

    const managedRow = screen.getByTestId("queued-message-row");
    expect(
      within(managedRow).getByRole("button", {
        name: "Cancel queued command output",
      }),
    ).not.toBeNull();
    expect(
      within(managedRow).queryByRole("button", {
        name: "Dismiss port forward notice",
      }),
    ).toBeNull();
  });

  it("renders a task-checkin item as a describable, dismissable Check-in chip whose status uses the delivery vocabulary", () => {
    renderPanel({
      queue: queueState([
        queuedItem("queue-user", "User prompt", "pending"),
        taskCheckinQueuedItem("queue-checkin", "Check-in on 2 tasks"),
      ]),
      readOnly: false,
      canAct: true,
      onReorder: null,
    });

    expect(screen.getAllByTestId("queued-message-row")).toHaveLength(2);
    const checkinRow = screen.getAllByTestId("queued-message-row")[1];

    // The content is the item's own description - it is content-free
    // otherwise, like the other host-authored items.
    expect(within(checkinRow).getByText("Check-in on 2 tasks")).not.toBeNull();
    const badge = within(checkinRow).getByTestId("queued-task-checkin-badge");
    expect(badge.textContent).toBe("Check-in");

    // Never editable, never hand-steerable.
    expect(
      within(checkinRow).queryByRole("button", { name: "Edit queued message" }),
    ).toBeNull();
    expect(
      within(checkinRow).queryByRole("button", {
        name: "Steer queued message now",
      }),
    ).toBeNull();

    // Its own dismiss aria-label, distinct from the shell and forward ones.
    const dismiss = within(checkinRow).getByRole("button", {
      name: "Dismiss task check-in",
    });
    fireEvent.click(dismiss);
    expect(onCancelSpy).toHaveBeenCalledTimes(1);
    expect(onCancelSpy.mock.calls[0]?.[0]).toMatchObject({
      queueItemId: "queue-checkin",
      kind: "task-checkin",
    });
  });

  it("does not put the Check-in chip on a shell or port-forward row", () => {
    renderPanel({
      queue: queueState([
        managedCommandQueuedItem("queue-managed", "bun test"),
        portForwardQueuedItem("queue-forward", "dev server was interrupted"),
      ]),
      readOnly: false,
      canAct: true,
      onReorder: null,
    });

    expect(screen.queryByTestId("queued-task-checkin-badge")).toBeNull();
  });

  it("labels a paused task-checkin item with the same status vocabulary a managed-command item uses", () => {
    renderPanel({
      queue: queueState([
        {
          ...taskCheckinQueuedItem("queue-checkin", "Check-in on 1 task"),
          status: "paused",
        },
      ]),
      readOnly: false,
      canAct: true,
      onReorder: null,
    });

    const checkinRow = screen.getByTestId("queued-message-row");
    expect(
      within(checkinRow).getByText(QUEUED_MESSAGE_PAUSED_LABEL),
    ).not.toBeNull();
  });

  it("labels a steering task-checkin item Steer and closes its dismiss lever, matching the managed-command item", () => {
    renderPanel({
      queue: queueState([
        {
          ...taskCheckinQueuedItem("queue-checkin", "Check-in on 1 task"),
          status: "steering",
        },
      ]),
      readOnly: false,
      canAct: true,
      onReorder: null,
    });

    const checkinRow = screen.getByTestId("queued-message-row");
    expect(
      within(checkinRow).getByText(QUEUED_MESSAGE_STEER_LABEL),
    ).not.toBeNull();
    expect(checkinRow.getAttribute("aria-busy")).toBe("true");
    expect(
      within(checkinRow).queryByRole("button", { name: /cancel|dismiss/i }),
    ).toBeNull();
  });

  it("keeps the task-checkin dismiss aria-label distinct from the shell and port-forward ones", () => {
    renderPanel({
      queue: queueState([
        taskCheckinQueuedItem("queue-checkin", "Check-in on 1 task"),
      ]),
      readOnly: false,
      canAct: true,
      onReorder: null,
    });

    const checkinRow = screen.getByTestId("queued-message-row");
    expect(
      within(checkinRow).queryByRole("button", {
        name: "Cancel queued command output",
      }),
    ).toBeNull();
    expect(
      within(checkinRow).queryByRole("button", {
        name: "Dismiss port forward notice",
      }),
    ).toBeNull();
  });

  // One at a time, like the managed-command pair above: the dismiss action
  // reads `readOnly` and `canAct` independently.
  it("hides the task-checkin dismiss action in read-only mode", () => {
    renderPanel({
      queue: queueState([
        taskCheckinQueuedItem("queue-checkin", "Check-in on 1 task"),
      ]),
      readOnly: true,
      canAct: true,
      onReorder: null,
    });

    expect(
      within(screen.getByTestId("queued-message-row")).queryByRole("button", {
        name: "Dismiss task check-in",
      }),
    ).toBeNull();
  });

  it("hides the task-checkin dismiss action when the viewer cannot act", () => {
    renderPanel({
      queue: queueState([
        taskCheckinQueuedItem("queue-checkin", "Check-in on 1 task"),
      ]),
      readOnly: false,
      canAct: false,
      onReorder: null,
    });

    expect(
      within(screen.getByTestId("queued-message-row")).queryByRole("button", {
        name: "Dismiss task check-in",
      }),
    ).toBeNull();
  });

  it("renders a task-overdue item as a describable, dismissable Overdue chip whose status uses the delivery vocabulary", () => {
    renderPanel({
      queue: queueState([
        queuedItem("queue-user", "User prompt", "pending"),
        taskOverdueQueuedItem("queue-overdue", "Task overdue notice"),
      ]),
      readOnly: false,
      canAct: true,
      onReorder: null,
    });

    expect(screen.getAllByTestId("queued-message-row")).toHaveLength(2);
    const overdueRow = screen.getAllByTestId("queued-message-row")[1];

    expect(within(overdueRow).getByText("Task overdue notice")).not.toBeNull();
    const badge = within(overdueRow).getByTestId("queued-task-overdue-badge");
    expect(badge.textContent).toBe("Overdue");

    // Never editable, never hand-steerable.
    expect(
      within(overdueRow).queryByRole("button", { name: "Edit queued message" }),
    ).toBeNull();
    expect(
      within(overdueRow).queryByRole("button", {
        name: "Steer queued message now",
      }),
    ).toBeNull();

    const dismiss = within(overdueRow).getByRole("button", {
      name: "Dismiss overdue notice",
    });
    fireEvent.click(dismiss);
    expect(onCancelSpy).toHaveBeenCalledTimes(1);
    expect(onCancelSpy.mock.calls[0]?.[0]).toMatchObject({
      queueItemId: "queue-overdue",
      kind: "task-overdue",
    });
  });

  it("keeps the Overdue chip and the Check-in chip on their own rows when both wait on one trunk", () => {
    renderPanel({
      queue: queueState([
        taskCheckinQueuedItem("queue-checkin", "Check-in on 2 tasks"),
        taskOverdueQueuedItem("queue-overdue", "Task overdue notice"),
      ]),
      readOnly: false,
      canAct: true,
      onReorder: null,
    });

    const [checkinRow, overdueRow] =
      screen.getAllByTestId("queued-message-row");
    expect(
      within(checkinRow).getByTestId("queued-task-checkin-badge"),
    ).not.toBeNull();
    expect(
      within(checkinRow).queryByTestId("queued-task-overdue-badge"),
    ).toBeNull();
    expect(
      within(overdueRow).getByTestId("queued-task-overdue-badge"),
    ).not.toBeNull();
    expect(
      within(overdueRow).queryByTestId("queued-task-checkin-badge"),
    ).toBeNull();
    // Each row carries its own dismiss label.
    expect(
      within(checkinRow).queryByRole("button", {
        name: "Dismiss overdue notice",
      }),
    ).toBeNull();
    expect(
      within(overdueRow).queryByRole("button", {
        name: "Dismiss task check-in",
      }),
    ).toBeNull();
  });

  it("does not put the Overdue chip on a shell or port-forward row", () => {
    renderPanel({
      queue: queueState([
        managedCommandQueuedItem("queue-managed", "bun test"),
        portForwardQueuedItem("queue-forward", "dev server was interrupted"),
      ]),
      readOnly: false,
      canAct: true,
      onReorder: null,
    });

    expect(screen.queryByTestId("queued-task-overdue-badge")).toBeNull();
  });

  it("labels a paused task-overdue item with the same status vocabulary a managed-command item uses", () => {
    renderPanel({
      queue: queueState([
        {
          ...taskOverdueQueuedItem("queue-overdue", "Task overdue notice"),
          status: "paused",
        },
      ]),
      readOnly: false,
      canAct: true,
      onReorder: null,
    });

    expect(
      within(screen.getByTestId("queued-message-row")).getByText(
        QUEUED_MESSAGE_PAUSED_LABEL,
      ),
    ).not.toBeNull();
  });

  it("labels a steering task-overdue item Steer and closes its dismiss lever", () => {
    renderPanel({
      queue: queueState([
        {
          ...taskOverdueQueuedItem("queue-overdue", "Task overdue notice"),
          status: "steering",
        },
      ]),
      readOnly: false,
      canAct: true,
      onReorder: null,
    });

    const overdueRow = screen.getByTestId("queued-message-row");
    expect(
      within(overdueRow).getByText(QUEUED_MESSAGE_STEER_LABEL),
    ).not.toBeNull();
    expect(overdueRow.getAttribute("aria-busy")).toBe("true");
    expect(
      within(overdueRow).queryByRole("button", { name: /cancel|dismiss/i }),
    ).toBeNull();
  });

  it("hides the task-overdue dismiss action in read-only mode", () => {
    renderPanel({
      queue: queueState([
        taskOverdueQueuedItem("queue-overdue", "Task overdue notice"),
      ]),
      readOnly: true,
      canAct: true,
      onReorder: null,
    });

    expect(
      within(screen.getByTestId("queued-message-row")).queryByRole("button", {
        name: "Dismiss overdue notice",
      }),
    ).toBeNull();
  });

  it("hides the task-overdue dismiss action when the viewer cannot act", () => {
    renderPanel({
      queue: queueState([
        taskOverdueQueuedItem("queue-overdue", "Task overdue notice"),
      ]),
      readOnly: false,
      canAct: false,
      onReorder: null,
    });

    expect(
      within(screen.getByTestId("queued-message-row")).queryByRole("button", {
        name: "Dismiss overdue notice",
      }),
    ).toBeNull();
  });

  it("renders a received memory-curation item as plain text with a Dismiss notice button", () => {
    renderPanel({
      queue: queueState([
        queuedItem("queue-user", "User prompt", "pending"),
        memoryCurationQueuedItem("queue-memory", "Memory over its limit"),
      ]),
      readOnly: false,
      canAct: true,
      onReorder: null,
    });

    const noticeRow = screen.getAllByTestId("queued-message-row")[1];

    expect(within(noticeRow).getByText("Memory over its limit")).not.toBeNull();
    expect(
      within(noticeRow).queryByTestId("queued-memory-curation-badge"),
    ).toBeNull();
    expect(within(noticeRow).queryByText("Memory")).toBeNull();

    // Never editable, never hand-steerable.
    expect(
      within(noticeRow).queryByRole("button", { name: "Edit queued message" }),
    ).toBeNull();
    expect(
      within(noticeRow).queryByRole("button", {
        name: "Steer queued message now",
      }),
    ).toBeNull();

    fireEvent.click(
      within(noticeRow).getByRole("button", { name: "Dismiss notice" }),
    );
    expect(onCancelSpy).toHaveBeenCalledTimes(1);
    expect(onCancelSpy.mock.calls[0]?.[0]).toMatchObject({
      queueItemId: "queue-memory",
      kind: "memory-curation",
    });
  });

  it("renders a notification-digest item as its rows under a Notifications chip, dismissable", () => {
    renderPanel({
      queue: queueState([notificationDigestQueuedItem("queue-digest")]),
      readOnly: false,
      canAct: true,
      onReorder: null,
    });

    const digestRow = screen.getByTestId("queued-message-row");

    expect(
      within(digestRow).getByTestId("queued-notification-digest-badge")
        .textContent,
    ).toBe("Notifications");
    // The card replaces the description line: the rows are the content.
    expect(
      within(digestRow).getByText("The release run failed"),
    ).not.toBeNull();
    expect(within(digestRow).queryByText("Notification digest")).toBeNull();
    expect(
      within(digestRow).queryByRole("button", { name: "Edit queued message" }),
    ).toBeNull();

    fireEvent.click(
      within(digestRow).getByRole("button", {
        name: "Dismiss notification digest",
      }),
    );
    expect(onCancelSpy).toHaveBeenCalledTimes(1);
    expect(onCancelSpy.mock.calls[0]?.[0]).toMatchObject({
      queueItemId: "queue-digest",
      kind: "notification-digest",
    });
  });

  it("labels a steering memory-curation item Steer and closes its Dismiss notice lever", () => {
    renderPanel({
      queue: queueState([
        {
          ...memoryCurationQueuedItem("queue-memory", "Memory over its limit"),
          status: "steering",
        },
      ]),
      readOnly: false,
      canAct: true,
      onReorder: null,
    });

    const memoryRow = screen.getByTestId("queued-message-row");
    expect(
      within(memoryRow).getByText(QUEUED_MESSAGE_STEER_LABEL),
    ).not.toBeNull();
    expect(
      within(memoryRow).queryByRole("button", { name: /cancel|dismiss/i }),
    ).toBeNull();
  });

  it.each([
    ["read-only mode", { readOnly: true, canAct: true }],
    ["a viewer who cannot act", { readOnly: false, canAct: false }],
  ])(
    "hides the memory-curation Dismiss notice action in %s",
    (_name, access) => {
      renderPanel({
        queue: queueState([
          memoryCurationQueuedItem("queue-memory", "Memory over its limit"),
        ]),
        ...access,
        onReorder: null,
      });

      expect(
        within(screen.getByTestId("queued-message-row")).queryByRole("button", {
          name: "Dismiss notice",
        }),
      ).toBeNull();
    },
  );

  it("does not label a received A2A response with the user steer affordance", () => {
    renderPanel({
      queue: queueState([
        {
          ...queuedItem("queue-user", "User follow-up", "steer_requested"),
          delivery: "same_turn",
        },
        agentQueuedItem("queue-agent", "Agent response"),
      ]),
      readOnly: false,
      canAct: true,
      onReorder: null,
    });

    const userRow = screen.getAllByTestId("queued-message-row")[0];
    const agentRow = screen.getAllByTestId("queued-message-row")[1];
    expect(
      within(userRow).getByText(QUEUED_MESSAGE_STEER_LABEL),
    ).not.toBeNull();
    expect(
      within(agentRow).getByText(QUEUED_MESSAGE_STEER_LABEL),
    ).not.toBeNull();
  });

  describe("queue fallback reason and Steer now availability", () => {
    function steerRequestedItem(
      queueItemId: string,
      mode: "safe_point" | "interrupt_restart",
    ): OpenChatQueuedPromptItem {
      return {
        ...queuedItem(queueItemId, `${queueItemId} text`, "steer_requested"),
        delivery: mode === "safe_point" ? "same_turn" : "next_turn",
        targetTurnId: "turn-1",
        steerRequest: { mode, targetTurnId: "turn-1", requestedAt: 1 },
      };
    }

    function steerNowButtonForRow(rowIndex: number): HTMLButtonElement {
      const row = screen.getAllByTestId("queued-message-row").at(rowIndex);
      if (row === undefined) throw new Error(`Expected row ${rowIndex}`);
      const button = within(row).getByRole("button", {
        name: "Steer queued message now",
      });
      if (!(button instanceof HTMLButtonElement)) {
        throw new Error("Expected a button element");
      }
      return button;
    }

    it("keeps Steer now available on another row while a safe_point steer is requested", () => {
      renderPanel({
        queue: runningQueueState([
          steerRequestedItem("queue-waiting", "safe_point"),
          queuedItem("queue-other", "Other queued prompt", "pending"),
        ]),
        readOnly: false,
        canAct: true,
        onReorder: null,
      });

      expect(steerNowButtonForRow(1).disabled).toBe(false);
    });

    it("keeps Steer now available on another row while a safe_point steer is already handed off (steering)", () => {
      renderPanel({
        queue: runningQueueState([
          {
            ...steerRequestedItem("queue-handed-off", "safe_point"),
            status: "steering",
          },
          queuedItem("queue-other", "Other queued prompt", "pending"),
        ]),
        readOnly: false,
        canAct: true,
        onReorder: null,
      });

      expect(steerNowButtonForRow(1).disabled).toBe(false);
    });

    it("disables Steer now on another row while an interrupt_restart steer is staged", () => {
      renderPanel({
        queue: runningQueueState([
          steerRequestedItem("queue-restarting", "interrupt_restart"),
          queuedItem("queue-other", "Other queued prompt", "pending"),
        ]),
        readOnly: false,
        canAct: true,
        onReorder: null,
      });

      expect(steerNowButtonForRow(1).disabled).toBe(true);
    });

    it("renders a fallback item's reason inline in its row", () => {
      const reason =
        "A steer is already in flight; this message will run next.";
      renderPanel({
        queue: queueState([
          {
            ...queuedItem("queue-fallback", "Fallback prompt", "fallback"),
            fallbackReason: reason,
          },
        ]),
        readOnly: false,
        canAct: true,
        onReorder: null,
      });

      const row = screen.getByTestId("queued-message-row");
      expect(within(row).getByText("Fallback prompt")).not.toBeNull();
      expect(within(row).getByText(QUEUED_MESSAGE_QUEUED_LABEL)).not.toBeNull();
      expect(within(row).getByText(reason)).not.toBeNull();
    });

    it("renders a paused item's retained reason inline in its row", () => {
      const reason = "Paused after you pressed Stop.";
      renderPanel({
        queue: queueState([
          {
            ...queuedItem("queue-paused", "Paused prompt", "paused"),
            fallbackReason: reason,
          },
        ]),
        readOnly: false,
        canAct: true,
        onReorder: null,
      });

      const row = screen.getByTestId("queued-message-row");
      expect(within(row).getByText(reason)).not.toBeNull();
    });

    it("renders a received A2A item's retained pending reason inline in its row once the row is unfolded", () => {
      const reason = "Retained after the turn ended before it could steer.";
      renderPanel({
        queue: queueState([
          {
            ...agentQueuedItem("queue-agent", "Agent response"),
            fallbackReason: reason,
          },
        ]),
        readOnly: false,
        canAct: true,
        onReorder: null,
      });

      const row = screen.getByTestId("queued-message-row");
      expect(within(row).getByText("Agent response")).not.toBeNull();
      // A folded agent row is one line, its reason included (#2441).
      expect(within(row).queryByText(reason)).toBeNull();
      fireEvent.click(within(row).getByTestId("queued-message-agent-fold"));
      expect(within(row).getByText(reason)).not.toBeNull();
    });

    it("renders nothing extra for a null or whitespace-only fallbackReason", () => {
      renderPanel({
        queue: queueState([
          queuedItem("queue-plain", "Same preview", "pending"),
          {
            ...queuedItem("queue-blank", "Same preview", "pending"),
            fallbackReason: "   ",
          },
        ]),
        readOnly: false,
        canAct: true,
        onReorder: null,
      });

      const rows = screen.getAllByTestId("queued-message-row");
      const plain = rows.at(0);
      const blank = rows.at(1);
      if (plain === undefined || blank === undefined) {
        throw new Error("Expected two rows");
      }
      // No placeholder, label or empty element for an absent reason: the two
      // rows render identical text.
      expect(blank.textContent).toBe(plain.textContent);
      expect(blank.childElementCount).toBe(plain.childElementCount);
      expect(blank.querySelectorAll("*").length).toBe(
        plain.querySelectorAll("*").length,
      );
    });
  });
});

describe("<QueuedMessagePanel /> paused pill by pausedReason", () => {
  afterEach(cleanup);

  const TOOLTIP = "Waiting for the chat to recover after the last turn failed.";

  function pausedQueue(pausedReason: string | null | undefined) {
    const queue: ChatSessionState["queue"] = {
      status: "paused",
      items: [queuedItem("queue-held", "Held prompt", "paused")],
    };
    // `undefined` is the ABSENT key: a host that predates `pausedReason`.
    return pausedReason === undefined ? queue : { ...queue, pausedReason };
  }

  function badge(): HTMLElement {
    return within(screen.getByTestId("queued-message-row")).getByTestId(
      "queued-message-status-badge",
    );
  }

  function heldInput(
    pausedReason: string | null | undefined,
    viewer: boolean,
  ): PanelInput {
    return {
      queue: pausedQueue(pausedReason),
      readOnly: viewer,
      canAct: !viewer,
      onReorder: null,
    };
  }

  function renderHeld(pausedReason: string | null | undefined) {
    return renderPanel(heldInput(pausedReason, false));
  }

  const ERROR_LITERAL =
    "Waiting for the chat to recover after the last turn failed.";
  const ROUTING_LITERAL = "Held by routing after the last turn failed.";
  const LEGACY_HOLD =
    "Queue paused while the host tries a fallback for the failed turn.";

  it("exports the ruled tooltip sentences and no routing-liveness variants", () => {
    expect(QUEUE_PAUSED_AFTER_ERROR_TOOLTIP).toBe(ERROR_LITERAL);
    // A namespace read: a type error until production adds the export.
    expect(copy.QUEUE_PAUSED_BY_ROUTING_TOOLTIP).toBe(ROUTING_LITERAL);
    expect("QUEUE_PAUSED_FOR_ROUTING_TOOLTIP" in copy).toBe(false);
    expect("QUEUE_PAUSED_AFTER_ROUTING_TOOLTIP" in copy).toBe(false);
  });

  it("turn_error says the failed-turn sentence", () => {
    renderHeld("turn_error");

    expect(badge().textContent).toBe(QUEUED_MESSAGE_PAUSED_LABEL);
    expect(tooltipTextNear(badge())).toBe(QUEUE_PAUSED_AFTER_ERROR_TOOLTIP);
    expect(tooltipTextNear(badge())).toBe(ERROR_LITERAL);
    expect(badge().tabIndex).toBe(0);
  });

  it("routing says it is held by routing, whatever state the traversal is in", () => {
    renderHeld("routing");

    expect(badge().textContent).toBe(QUEUED_MESSAGE_PAUSED_LABEL);
    expect(tooltipTextNear(badge())).toBe(copy.QUEUE_PAUSED_BY_ROUTING_TOOLTIP);
    expect(tooltipTextNear(badge())).toBe(ROUTING_LITERAL);
    expect(badge().tabIndex).toBe(0);
  });

  it("an older host (no pausedReason key) keeps a plain 'Paused' with no tooltip", () => {
    renderHeld(undefined);

    expect(badge().textContent).toBe(QUEUED_MESSAGE_PAUSED_LABEL);
    expect(tooltipTextNear(badge())).toBeNull();
    expect(badge().hasAttribute("tabindex")).toBe(false);
  });

  it.each([
    ["routing", "routing", ROUTING_LITERAL],
    ["turn_error", "turn_error", ERROR_LITERAL],
  ])(
    "a read-only viewer sees the owner's pill and tooltip for %s",
    (_name, reason, tooltip) => {
      renderPanel(heldInput(reason, true));

      expect(badge().textContent).toBe(QUEUED_MESSAGE_PAUSED_LABEL);
      expect(tooltipTextNear(badge())).toBe(tooltip);
    },
  );

  it.each([
    ["exact", LEGACY_HOLD],
    ["padded with two spaces each side", `  ${LEGACY_HOLD}  `],
  ])(
    "the legacy routing-hold sentence (%s) is absent under a routing pill",
    (_name, reason) => {
      renderPanel({
        ...heldInput("routing", false),
        queue: {
          ...pausedQueue("routing"),
          items: [
            {
              ...queuedItem("queue-held", "Held prompt", "paused"),
              fallbackReason: reason,
            },
          ],
        },
      });

      const row = screen.getByTestId("queued-message-row");
      expect(badge().textContent).toBe(QUEUED_MESSAGE_PAUSED_LABEL);
      expect(within(row).queryByText(LEGACY_HOLD)).toBeNull();
      expect(row.textContent).not.toContain("tries a fallback");
    },
  );

  it("draws the legacy routing-hold sentence under a plain 'Paused' pill", () => {
    renderPanel({
      ...heldInput("user", false),
      queue: {
        ...pausedQueue("user"),
        items: [
          {
            ...queuedItem("queue-held", "Held prompt", "paused"),
            fallbackReason: LEGACY_HOLD,
          },
        ],
      },
    });

    expect(badge().textContent).toBe(QUEUED_MESSAGE_PAUSED_LABEL);
    expect(
      within(screen.getByTestId("queued-message-row")).getByText(LEGACY_HOLD),
    ).not.toBeNull();
  });

  it.each([
    ["another reason", "user"],
    ["a reason this build has not heard of", "some_future_reason"],
    ["a null reason", null],
    ["an absent reason (an older host)", undefined],
  ])("keeps a plain 'Paused' with no tooltip for %s", (_name, reason) => {
    renderHeld(reason);

    expect(badge().textContent).toBe(QUEUED_MESSAGE_PAUSED_LABEL);
    expect(tooltipTextNear(badge())).toBeNull();
    expect(badge().hasAttribute("tabindex")).toBe(false);
  });

  it("gives a paused managed-command row the same pill", () => {
    renderPanel({
      queue: {
        status: "paused",
        pausedReason: "turn_error",
        items: [
          {
            ...managedCommandQueuedItem("queue-managed", "bun test"),
            status: "paused",
          },
        ],
      },
      readOnly: false,
      canAct: true,
      onReorder: null,
    });

    expect(badge().textContent).toBe(QUEUED_MESSAGE_PAUSED_LABEL);
  });

  // Clutter cuts, 2026-09-27: under a Paused pill the line is
  // dropped for the host's two QUEUE-WIDE pause sentences, the errored-turn one
  // and the routing-hold one, because the pill (and its tooltip) or the routing
  // card already says them. Every row-specific reason is still drawn (a
  // restamp-rejection reason stamped while the queue is paused for "routing", a
  // leftover steer's reason kept by a "turn_error" pause), and under any other
  // pill the line is the only place the reason is said.
  describe("the row's fallbackReason line", () => {
    const REASON =
      "Queue paused because the previous turn ended with an error.";
    // The host stamps this on every held row while routing recovers the turn.
    const ROUTING_HOLD = "Queue paused while routing recovers the failed turn.";

    function renderReasonRow(
      queue: ChatSessionState["queue"],
      item: OpenChatQueuedItem,
    ): HTMLElement {
      renderPanel({
        queue: { ...queue, items: [item] },
        readOnly: false,
        canAct: true,
        onReorder: null,
      });
      return screen.getByTestId("queued-message-row");
    }

    function promptWithReason(
      status: OpenChatQueuedPromptItem["status"],
      reason: string | null,
    ): OpenChatQueuedPromptItem {
      return {
        ...queuedItem("queue-reason", "Held prompt", status),
        fallbackReason: reason,
      };
    }

    it("is absent under a Paused pill, which keeps its tooltip", () => {
      const row = renderReasonRow(
        pausedQueue("turn_error"),
        promptWithReason("paused", REASON),
      );

      expect(badge().textContent).toBe(QUEUED_MESSAGE_PAUSED_LABEL);
      expect(tooltipTextNear(badge())).toBe(TOOLTIP);
      expect(within(row).queryByText(REASON)).toBeNull();
      expect(row.textContent).not.toContain("Queue paused because");
    });

    it("is absent when the reason is the pill's sentence padded with spaces", () => {
      const row = renderReasonRow(
        pausedQueue("turn_error"),
        promptWithReason("paused", `  ${REASON}  `),
      );

      expect(badge().textContent).toBe(QUEUED_MESSAGE_PAUSED_LABEL);
      expect(within(row).queryByText(REASON)).toBeNull();
      expect(row.textContent).not.toContain("Queue paused because");
    });

    it("shows the agent label for an accepted prompt restored from an older host", () => {
      const row = renderReasonRow(
        pausedQueue("queued_prompt"),
        promptWithReason(
          "paused",
          "This message was accepted but did not start before the chat closed. Resume the queue to send it.",
        ),
      );

      expect(
        within(row).getByText(
          "This message was accepted but did not start before the agent closed.",
        ),
      ).not.toBeNull();
    });

    it.each([
      [
        "The provider did not confirm whether this follow-up was processed. Resume to retry; it may run twice.",
        "Delivery is unconfirmed. Sending this message again could run it twice.",
      ],
      [
        "Agent connection closed; resume it to send it again.",
        "Agent connection closed. Check delivery before sending again.",
      ],
    ])(
      "preserves delivery warnings from earlier hosts (%s)",
      (reason, copy) => {
        const row = renderReasonRow(
          pausedQueue("turn_error"),
          promptWithReason("paused", reason),
        );
        expect(within(row).getByText(copy)).not.toBeNull();
      },
    );

    it("is drawn under a Paused pill for a leftover steer's reason", () => {
      const steerReason =
        "The turn ended before the provider confirmed this follow-up was delivered. Resume to retry.";
      const row = renderReasonRow(
        pausedQueue("turn_error"),
        promptWithReason("paused", steerReason),
      );

      expect(badge().textContent).toBe(QUEUED_MESSAGE_PAUSED_LABEL);
      expect(
        within(row).getByText(
          "Delivery is unconfirmed. Check the conversation before sending this message again.",
        ),
      ).not.toBeNull();
    });

    it("is absent for the queue-wide routing-hold sentence under a Paused pill", () => {
      const row = renderReasonRow(
        pausedQueue("routing"),
        promptWithReason("paused", ROUTING_HOLD),
      );

      expect(badge().textContent).toBe(QUEUED_MESSAGE_PAUSED_LABEL);
      expect(within(row).queryByText(ROUTING_HOLD)).toBeNull();
      expect(row.textContent).not.toContain("routing recovers");
    });

    it("is absent for the routing-hold sentence padded with spaces", () => {
      const row = renderReasonRow(
        pausedQueue("routing"),
        promptWithReason("paused", `  ${ROUTING_HOLD}  `),
      );

      expect(badge().textContent).toBe(QUEUED_MESSAGE_PAUSED_LABEL);
      expect(within(row).queryByText(ROUTING_HOLD)).toBeNull();
      expect(row.textContent).not.toContain("routing recovers");
    });

    it("draws the routing-hold sentence under a plain 'Paused' pill: the cut applies only under the error pill", () => {
      const row = renderReasonRow(
        pausedQueue("user"),
        promptWithReason("paused", ROUTING_HOLD),
      );

      expect(badge().textContent).toBe(QUEUED_MESSAGE_PAUSED_LABEL);
      expect(within(row).getByText(ROUTING_HOLD)).not.toBeNull();
    });

    it("is drawn under a plain 'Paused' pill", () => {
      const row = renderReasonRow(
        pausedQueue("user"),
        promptWithReason("paused", REASON),
      );

      expect(badge().textContent).toBe(QUEUED_MESSAGE_PAUSED_LABEL);
      expect(within(row).getByText(REASON)).not.toBeNull();
    });

    it("is drawn under a non-paused pill such as 'After turn'", () => {
      const row = renderReasonRow(
        queueState([]),
        promptWithReason("fallback", REASON),
      );

      expect(badge().textContent).toBe(QUEUED_MESSAGE_QUEUED_LABEL);
      expect(within(row).getByText(REASON)).not.toBeNull();
    });

    it("draws no line for a row with no fallbackReason", () => {
      const row = renderReasonRow(
        pausedQueue("user"),
        promptWithReason("paused", null),
      );
      const withoutReason = row.textContent;
      cleanup();
      const rowWithReason = renderReasonRow(
        pausedQueue("user"),
        promptWithReason("paused", REASON),
      );

      // The reason line is the only thing the second row adds.
      expect(withoutReason).not.toContain(REASON);
      expect(rowWithReason.textContent).toContain(REASON);
    });
  });

  it("leaves a row that is not paused alone, whatever the queue's reason", () => {
    renderPanel({
      queue: {
        status: "paused",
        pausedReason: "turn_error",
        items: [queuedItem("queue-pending", "Pending prompt", "pending")],
      },
      readOnly: false,
      canAct: true,
      onReorder: null,
    });

    const row = screen.getByTestId("queued-message-row");
    expect(
      within(row).getByTestId("queued-message-status-badge").textContent,
    ).toBe(QUEUED_MESSAGE_QUEUED_LABEL);
  });
});

interface PanelInput {
  readonly queue: ChatSessionState["queue"];
  readonly readOnly: boolean;
  readonly canAct: boolean;
  readonly activeTurnStatus?: ChatActiveTurn["status"] | null;
  readonly onReorder:
    | ((item: OpenChatQueuedItem, beforeQueueItemId: string | null) => void)
    | null;
}

function renderPanel(input: PanelInput) {
  return render(
    <TooltipProvider delayDuration={0}>
      <StatefulQueuePanel input={input} />
    </TooltipProvider>,
  );
}

/** The dock owns the fold in production; this holds it the same way. */
function StatefulQueuePanel(props: { readonly input: PanelInput }) {
  const { input } = props;
  const [open, setOpen] = useState<boolean>(true);
  return (
    <QueuedMessagePanel
      queue={input.queue}
      activeTurnStatus={
        input.activeTurnStatus === undefined
          ? "running"
          : input.activeTurnStatus
      }
      canAct={input.canAct}
      readOnly={input.readOnly}
      editingQueueItemId={null}
      scrollRegionMaxHeightClass="max-h-96"
      separated={false}
      open={open}
      onOpenChange={setOpen}
      onEdit={vi.fn()}
      onCancel={onCancelSpy}
      onAbortSteer={onAbortSteerSpy}
      onReorder={input.onReorder ?? vi.fn()}
      onLegacyResume={legacyResumeSpy}
      onSteerNow={onSteerNowSpy}
    />
  );
}

function queueState(
  items: ReadonlyArray<OpenChatQueuedItem>,
): ChatSessionState["queue"] {
  return { status: "idle", items: [...items] };
}

function runningQueueState(
  items: ReadonlyArray<OpenChatQueuedItem>,
): ChatSessionState["queue"] {
  return { status: "running", items: [...items] };
}

function queuedItem(
  queueItemId: string,
  text: string,
  status: OpenChatQueuedItem["status"],
): OpenChatQueuedPromptItem {
  return {
    kind: "prompt",
    queueItemId,
    messageId: `${queueItemId}-message`,
    message: {
      kind: "user",
      content: content(text),
      browserAnnotations: [],
    },
    sender: { type: "user", userId: "owner-1" },
    settings: SETTINGS,
    accountContext: { type: "PERSONAL" as const },
    sentFromHostId: null,
    delivery: "next_turn",
    status,
    targetTurnId: null,
    steerRequest: null,
    fallbackReason: null,
    createdAt: 1,
    updatedAt: 1,
  };
}

function externalQueuedItem(
  queueItemId: string,
  status: OpenChatQueuedPromptItem["status"],
  delivery: OpenChatQueuedPromptItem["delivery"],
): OpenChatQueuedPromptItem {
  return {
    ...queuedItem(queueItemId, "External response", status),
    message: {
      kind: "external",
      content: content("External response"),
      sender: { displayName: "Alex", provider: "slack" },
      replyable: true,
      late: false,
    },
    delivery,
  };
}

function managedCommandQueuedItem(
  queueItemId: string,
  description: string,
): ChatQueuedManagedCommandItem {
  return {
    kind: "managed-command",
    queueItemId,
    commandId: `${queueItemId}-command`,
    hostId: null,
    description,
    monitoring: true,
    delivery: "next_turn",
    targetTurnId: null,
    status: "pending",
    createdAt: 1,
    updatedAt: 1,
  };
}

function portForwardQueuedItem(
  queueItemId: string,
  description: string,
): ChatQueuedPortForwardItem {
  return {
    kind: "port-forward",
    queueItemId,
    forwardId: `${queueItemId}-forward`,
    description,
    delivery: "next_turn",
    targetTurnId: null,
    status: "pending",
    createdAt: 1,
    updatedAt: 1,
  };
}

function taskCheckinQueuedItem(
  queueItemId: string,
  description: string,
): ChatQueuedTaskCheckinItem {
  return {
    kind: "task-checkin",
    queueItemId,
    description,
    delivery: "next_turn",
    targetTurnId: null,
    status: "pending",
    createdAt: 1,
    updatedAt: 1,
  };
}

function taskOverdueQueuedItem(
  queueItemId: string,
  description: string,
): ChatQueuedTaskOverdueItem {
  return {
    kind: "task-overdue",
    queueItemId,
    description,
    delivery: "next_turn",
    targetTurnId: null,
    status: "pending",
    createdAt: 1,
    updatedAt: 1,
  };
}

function memoryCurationQueuedItem(
  queueItemId: string,
  description: string,
): ChatQueuedMemoryCurationItem {
  return {
    kind: "memory-curation",
    queueItemId,
    description,
    delivery: "next_turn",
    targetTurnId: null,
    status: "pending",
    createdAt: 1,
    updatedAt: 1,
  };
}

function notificationDigestQueuedItem(
  queueItemId: string,
): ChatQueuedNotificationDigestItem {
  return {
    kind: "notification-digest",
    queueItemId,
    description: "Notification digest",
    delivery: "next_turn",
    targetTurnId: null,
    status: "pending",
    createdAt: 1,
    updatedAt: 1,
    window: { fromVersion: 0, throughVersion: 1, from: 1, through: 2 },
    attention: [
      {
        notificationId: "n-1",
        entity: { kind: "task", id: "task-1", title: "Ship the release" },
        severity: "error",
        operation: "failed",
        title: "The release run failed",
        at: 1,
        read: false,
      },
    ],
    recent: null,
    truncated: false,
  };
}

function agentQueuedItem(
  queueItemId: string,
  text: string,
): OpenChatQueuedPromptItem {
  return {
    ...queuedItem(queueItemId, text, "pending"),
    sender: {
      type: "agent",
      harnessId: "claude",
      agentId: "agent-1",
      displayName: null,
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    // Received A2A responses are enqueued as `same_turn` so they steer into the
    // running turn (matches the host delivery path).
    delivery: "same_turn",
  };
}

// A received agent prompt the host paused. `signInParked` is the host's mark
// that the pause waits on a provider sign-in; `undefined` is an older host
// that never sends the key.
function signInParkedAgentItem(
  queueItemId: string,
  text: string,
  signInParked: boolean | undefined,
): OpenChatQueuedPromptItem {
  return {
    ...agentQueuedItem(queueItemId, text),
    delivery: "next_turn",
    status: "paused",
    ...(signInParked === undefined ? {} : { signInParked }),
  };
}

function content(text: string): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [{ type: "text", text }],
      },
    ],
  };
}

function orderedListContent(items: ReadonlyArray<string>): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "orderedList",
        content: items.map((text) => ({
          type: "listItem",
          content: [
            {
              type: "paragraph",
              content: [{ type: "text", text }],
            },
          ],
        })),
      },
    ],
  };
}

function queuedDndData(queueItemId: string, index: number, orderKey: string) {
  return {
    kind: "queued-message",
    queueItemId,
    index,
    orderKey,
  };
}

function makeDndEvent(input: {
  readonly sourceData: unknown;
  readonly target: {
    readonly data: unknown;
    readonly top: number;
    readonly height: number;
  } | null;
}): TestDndEvent {
  return {
    active: { data: { current: input.sourceData } },
    over:
      input.target === null
        ? null
        : {
            data: { current: input.target.data },
            rect: { top: input.target.top, height: input.target.height },
          },
  };
}

function makeModifierArgs(input: {
  readonly transform: TestTransform;
  readonly draggingNodeRect: TestClientRect | null;
  readonly scrollableAncestorRects: ReadonlyArray<TestClientRect>;
}) {
  return {
    activatorEvent: null,
    active: null,
    activeNodeRect: null,
    draggingNodeRect: input.draggingNodeRect,
    containerNodeRect: null,
    over: null,
    overlayNodeRect: null,
    scrollableAncestors: [],
    scrollableAncestorRects: input.scrollableAncestorRects,
    transform: input.transform,
    windowRect: null,
  };
}

function makeClientRect(input: {
  readonly top: number;
  readonly left: number;
  readonly width: number;
  readonly height: number;
}): TestClientRect {
  return {
    width: input.width,
    height: input.height,
    top: input.top,
    bottom: input.top + input.height,
    left: input.left,
    right: input.left + input.width,
  };
}

describe("<QueuedMessagePanel /> with a carried front row from the real store", () => {
  afterEach(() => {
    cleanup();
    testState.providerProps = null;
    testState.sortableData.clear();
  });

  function carriedFrontProjection() {
    const captured: { callbacks: ChatStreamCallbacks | null } = {
      callbacks: null,
    };
    const handle: ChatSessionStoreHandle = createChatSessionStore({
      environment: CHAT_STORE_TEST_ENVIRONMENT,
      hostId: "host-carry-dnd",
      epicId: "epic-carry-dnd",
      chatId: "chat-carry-dnd",
      userId: "owner-carry-dnd",
      onAuthError: null,
      onProviderAuthError: null,
      wakeTransport: null,
      streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
      streamClientFactory: (_epicId, _chatId, nextCallbacks) => {
        captured.callbacks = nextCallbacks;
        return {
          sendAction: () => undefined,
          sameTurnSteeringProtocolSupported: () => true,
          draftBlobBridgeSupported: () => false,
          requestTranscriptRange: () => undefined,
          requestResnapshot: () => undefined,
          heldRecordsLine: () => null,
          close: () => undefined,
        };
      },
    });
    if (captured.callbacks === null) throw new Error("expected callbacks");
    const stream: ChatStreamCallbacks = captured.callbacks;
    const chat: Chat = {
      id: "chat-carry-dnd",
      parentId: null,
      userId: "owner-carry-dnd",
      hostId: "host-carry-dnd",
      title: "Chat",
      createdAt: 1,
      updatedAt: 1,
      isTitleEditedByUser: false,
      settings: null,
      activeSessionChain: null,
      claudePendingWakes: [],
      messages: [],
      events: [],
      archivedAt: null,
      pinnedUserProviderHandle: null,
    };
    stream.onConnectionStatus("open", null, null, null);
    stream.onSnapshot({
      kind: "snapshot",
      hasBinaryPayload: false,
      epicId: "epic-carry-dnd",
      chatId: "chat-carry-dnd",
      snapshot: {
        chat,
        access: {
          role: "owner",
          ownerUserId: "owner-carry-dnd",
          canAct: true,
        },
        queue: { status: "idle", items: [] },
        runStatus: "idle",
        sendWouldQueue: true,
        activeTurn: null,
        pendingApprovals: [],
        pendingInterviews: [],
        pendingRequests: [],
        worktreeBinding: null,
        missingWorktreePaths: [],
        pendingFileEditApprovals: [],
        accumulatedFileChanges: [],
        managedCommands: [],
        heldUpdates: [],
        portForwards: [],
      },
    });
    const sendOne = (): string => {
      const action = handle.store.getState().sendMessage({
        content: sendable(content("carried drag prompt")),
        sender: { type: "user", userId: "owner-carry-dnd" },
        settings: SETTINGS,
        attachments: [],
        deliveryPolicy: "auto",
        restore: {
          content: content("carried drag prompt"),
          browserAnnotations: [],
        },
      });
      if (action === null) throw new Error("sendMessage was refused");
      return action.messageId;
    };
    const ids = [sendOne(), sendOne(), sendOne()];
    const hostItem = (messageId: string): OpenChatQueuedItem => ({
      ...queuedItem(`queue-${messageId}`, "carried drag prompt", "pending"),
      messageId,
    });
    stream.onQueueChanged({
      kind: "queueChanged",
      hasBinaryPayload: false,
      epicId: "epic-carry-dnd",
      chatId: "chat-carry-dnd",
      queue: { status: "running", items: ids.map(hostItem) },
    });
    stream.onQueueChanged({
      kind: "queueChanged",
      hasBinaryPayload: false,
      epicId: "epic-carry-dnd",
      chatId: "chat-carry-dnd",
      queue: { status: "running", items: ids.slice(1).map(hostItem) },
    });
    return {
      handle,
      ids,
      queue: queueWithDrainingPrompts(handle.store.getState()),
    };
  }

  it("keeps sortable targets relative to the actionable rows and reorders the raw rows through the real drag handlers", () => {
    const { handle, ids, queue } = carriedFrontProjection();
    try {
      expect(queue.items.length).toBe(3);
      const onReorder = vi.fn();
      renderPanel({ queue, readOnly: false, canAct: true, onReorder });
      const second = `queue-${ids[1]}`;
      const third = `queue-${ids[2]}`;
      const orderKey = buildQueuedMessageOrderKey([second, third]);
      const secondData = testState.sortableData.get(second);
      const thirdData = testState.sortableData.get(third);
      expect(secondData).toEqual(queuedDndData(second, 0, orderKey));
      expect(thirdData).toEqual(queuedDndData(third, 1, orderKey));

      const provider = testState.providerProps;
      if (provider === null) throw new Error("expected the dnd provider");
      act(() => {
        provider.onDragStart(
          makeDndEvent({ sourceData: thirdData, target: null }),
        );
        provider.collisionDetection({ pointerCoordinates: { x: 0, y: 101 } });
        provider.onDragEnd(
          makeDndEvent({
            sourceData: thirdData,
            target: { data: secondData, top: 100, height: 40 },
          }),
        );
      });

      expect(onReorder).toHaveBeenCalledTimes(1);
      expect(onReorder).toHaveBeenCalledWith(
        expect.objectContaining({ queueItemId: third }),
        second,
      );
    } finally {
      handle.dispose();
    }
  });
});

describe("<QueuedMessagePanel /> received-from badge marks", () => {
  const EPIC_ID = "epic-queued-sender";

  afterEach(() => {
    cleanup();
    coolAllEpics();
  });

  function renderFromSender(agentId: string): HTMLElement {
    warmEpic(EPIC_ID, [
      chatProjection("bot-a", { chatKind: "bot", title: "Bot" }),
      chatProjection("thread-a", {
        chatKind: "thread",
        threadOf: "bot-a",
        title: "Thread",
      }),
      chatProjection("worker-a", {
        chatKind: "agent",
        parentId: "bot-a",
        title: "Worker",
      }),
    ]);
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    const base = agentQueuedItem("queue-agent", "Agent response");
    const item: OpenChatQueuedPromptItem = {
      ...base,
      sender: {
        type: "agent",
        harnessId: "claude",
        agentId,
        displayName: "Sender",
        reply: { expectsReply: false },
        inReplyTo: null,
      },
    };
    render(
      <EpicSessionContext.Provider value={handle}>
        <TooltipProvider delayDuration={0}>
          <StatefulQueuePanel
            input={{
              queue: queueState([item]),
              readOnly: false,
              canAct: true,
              onReorder: null,
            }}
          />
        </TooltipProvider>
      </EpicSessionContext.Provider>,
    );
    return screen.getByTestId("queued-message-sender-badge");
  }

  it.each([
    ["bot-a", "bot-mascot-bot-a", "data-[size=xs]:size-3"],
    ["thread-a", "thread-mark", "size-3"],
    ["worker-a", "worker-mark", "size-3"],
  ])(
    "keeps the inbox glyph and draws %s's mark before its name at the 12px slot",
    (id, testId, slotClass) => {
      const badge = renderFromSender(id);

      const inbox = badge.querySelector("svg.lucide-inbox");
      const mark = within(badge).getByTestId(testId);
      expect(mark.classList.contains(slotClass)).toBe(true);
      const name = within(badge).getByText("Sender");
      expect(inbox).not.toBeNull();
      expect(
        inbox?.compareDocumentPosition(mark) ===
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBe(true);
      expect(
        mark.compareDocumentPosition(name) === Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBe(true);
    },
  );

  it("draws only the inbox glyph and the name for a sender not in the open task", () => {
    const badge = renderFromSender("elsewhere");

    expect(badge.querySelector("svg.lucide-inbox")).not.toBeNull();
    expect(within(badge).getByText("Sender")).not.toBeNull();
    expect(badge.querySelector('[data-testid^="bot-mascot-"]')).toBeNull();
    expect(badge.querySelector('[data-testid="thread-mark"]')).toBeNull();
    expect(badge.querySelector('[data-testid="worker-mark"]')).toBeNull();
  });
});
