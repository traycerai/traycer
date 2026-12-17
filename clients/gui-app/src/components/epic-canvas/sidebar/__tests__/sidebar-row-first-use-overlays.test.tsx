import { createKeyedLostAnswerHost } from "@/lib/host/test-support/keyed-lost-answer-host";
/**
 * First-use overlay mounting for desktop sidebar artifact rows.
 *
 * Overlay roots must stay unmounted on a never-touched row, and the FIRST
 * gesture that needs one must still open it on that same event. The
 * context-menu cases are the coordinator's stop condition: if the first
 * `contextmenu` cannot open the menu at the pointer, C is dropped.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { DndContext } from "@dnd-kit/core";
import {
  EpicSessionHostClientContext,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { ArtifactTreePanelBody } from "@/components/epic-canvas/sidebar/epic-sidebar-artifact-tree";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import {
  answeringWorkspaceContext,
  createLaneSessionDriver,
  emptyWorkspaceContext,
  laneArtifactRecord,
  laneTask,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  openStoreForTest,
  type OpenStoreForTestOptions,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { writeFieldKey } from "@/stores/epics/open-epic/write-field-key";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { useAuthStore } from "@/stores/auth/auth-store";
import { openPoolWriteAdoptionFixture } from "@/stores/epics/open-epic/test-support/pool-write-adoption-fixture";
import { TooltipProvider } from "@/components/ui/tooltip";

const overlayMounted = vi.hoisted(() => ({
  contextMenu: 0,
  dropdownMenu: 0,
  tooltip: 0,
  tooltipWrapper: 0,
  hoverCard: 0,
  confirmDialog: 0,
}));

vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (
    await import("@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout")
  ).mockReactVirtual(importOriginal),
);

vi.mock("@/hooks/host/use-host-client-for-host-id", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/host/use-host-client-for-host-id")
    >();
  return { ...actual, useHostClientForHostId: () => null };
});

vi.mock(
  "@/hooks/notifications/use-fleet-notification-indicators",
  async (importOriginal) =>
    (await import("./chat-tree-host-mocks")).notificationIndicatorsMock(
      importOriginal,
    ),
);

vi.mock("@/components/ui/context-menu", async (importOriginal) => {
  const React = await import("react");
  const actual =
    await importOriginal<typeof import("@/components/ui/context-menu")>();
  function ContextMenu(
    props: React.ComponentProps<typeof actual.ContextMenu>,
  ): React.ReactNode {
    React.useEffect(() => {
      overlayMounted.contextMenu += 1;
      return () => {
        overlayMounted.contextMenu -= 1;
      };
    }, []);
    return React.createElement(actual.ContextMenu, props);
  }
  return { ...actual, ContextMenu };
});

vi.mock("@/components/ui/dropdown-menu", async (importOriginal) => {
  const React = await import("react");
  const actual =
    await importOriginal<typeof import("@/components/ui/dropdown-menu")>();
  function DropdownMenuRoot(
    props: React.ComponentProps<typeof actual.DropdownMenu>,
  ): React.ReactNode {
    React.useEffect(() => {
      overlayMounted.dropdownMenu += 1;
      return () => {
        overlayMounted.dropdownMenu -= 1;
      };
    }, []);
    return React.createElement(actual.DropdownMenu, props);
  }
  return { ...actual, DropdownMenu: DropdownMenuRoot };
});

vi.mock("@/components/ui/tooltip", async (importOriginal) => {
  const React = await import("react");
  const actual =
    await importOriginal<typeof import("@/components/ui/tooltip")>();
  function Tooltip(
    props: React.ComponentProps<typeof actual.Tooltip>,
  ): React.ReactNode {
    React.useEffect(() => {
      overlayMounted.tooltip += 1;
      return () => {
        overlayMounted.tooltip -= 1;
      };
    }, []);
    return React.createElement(actual.Tooltip, props);
  }
  return { ...actual, Tooltip };
});

vi.mock("@/components/ui/tooltip-wrapper", async (importOriginal) => {
  const React = await import("react");
  const actual =
    await importOriginal<typeof import("@/components/ui/tooltip-wrapper")>();
  function TooltipWrapper(
    props: React.ComponentProps<typeof actual.TooltipWrapper>,
  ): React.ReactNode {
    React.useEffect(() => {
      overlayMounted.tooltipWrapper += 1;
      return () => {
        overlayMounted.tooltipWrapper -= 1;
      };
    }, []);
    return React.createElement(actual.TooltipWrapper, props);
  }
  return { ...actual, TooltipWrapper };
});

vi.mock("@/components/ui/hover-card", async (importOriginal) => {
  const React = await import("react");
  const actual =
    await importOriginal<typeof import("@/components/ui/hover-card")>();
  function HoverCard(
    props: React.ComponentProps<typeof actual.HoverCard>,
  ): React.ReactNode {
    React.useEffect(() => {
      overlayMounted.hoverCard += 1;
      return () => {
        overlayMounted.hoverCard -= 1;
      };
    }, []);
    return React.createElement(actual.HoverCard, props);
  }
  return { ...actual, HoverCard };
});

vi.mock(
  "@/components/ui/confirm-destructive-dialog",
  async (importOriginal) => {
    const React = await import("react");
    const actual =
      await importOriginal<
        typeof import("@/components/ui/confirm-destructive-dialog")
      >();
    function ConfirmDestructiveDialog(
      props: React.ComponentProps<typeof actual.ConfirmDestructiveDialog>,
    ): React.ReactNode {
      React.useEffect(() => {
        overlayMounted.confirmDialog += 1;
        return () => {
          overlayMounted.confirmDialog -= 1;
        };
      }, []);
      return React.createElement(actual.ConfirmDestructiveDialog, props);
    }
    return { ...actual, ConfirmDestructiveDialog };
  },
);

const EPIC_ID = "epic-first-use-overlays";
const TAB_ID = "tab-first-use";
const USER_ID = "user-1";
const POINTER = { clientX: 142, clientY: 87 } as const;
const ART_A = "ticket-a";
const ART_B = "spec-b";
const TITLE_ART_A = "Alpha ticket";
const TOOLTIP_DELAY_MS = 150;

interface ContextMenuPoint {
  readonly clientX: number;
  readonly clientY: number;
}

function resetOverlayMounted(): void {
  overlayMounted.contextMenu = 0;
  overlayMounted.dropdownMenu = 0;
  overlayMounted.tooltip = 0;
  overlayMounted.tooltipWrapper = 0;
  overlayMounted.hoverCard = 0;
  overlayMounted.confirmDialog = 0;
}

function expectNoOverlayRoots(): void {
  // Row agent hover is eager (HoverCard). First-use dropdown, context-menu,
  // confirm, and leaf tooltip roots stay unmounted until a gesture.
  expect(overlayMounted.contextMenu).toBe(0);
  expect(overlayMounted.dropdownMenu).toBe(0);
  expect(overlayMounted.tooltip).toBe(0);
  expect(overlayMounted.tooltipWrapper).toBe(0);
  expect(overlayMounted.confirmDialog).toBe(0);
}

async function openSeededStore(
  ticketStatus: 0 | 1 | 2 | 3,
  writeCommand: OpenStoreForTestOptions["writeCommand"],
): Promise<OpenedStoreForTest> {
  const lanes = createLaneSessionDriver({
    onLanesOpened: null,
    unaries: answeringWorkspaceContext(
      emptyWorkspaceContext({
        epicId: EPIC_ID,
        title: "First-use overlays",
        permissionRole: "editor",
      }),
    ),
  });
  const handle = openStoreForTest({
    epicId: EPIC_ID,
    userId: USER_ID,
    factories: lanes.factories,
    writeCommand,
  });
  lanes.serve(
    laneTask({
      title: "First-use overlays",
      permissionRole: "editor",
      artifactRecords: [
        laneArtifactRecord({
          id: ART_A,
          kind: "ticket",
          title: TITLE_ART_A,
          parentId: null,
          revision: 1,
          status: ticketStatus,
        }),
        laneArtifactRecord({
          id: ART_B,
          kind: "spec",
          title: "Beta spec",
          parentId: null,
          revision: 1,
        }),
      ],
    }),
  );
  await handle.flush();
  return handle;
}

function createArtifactSession(
  ticketStatus: 0 | 1 | 2 | 3,
): Promise<OpenedStoreForTest> {
  return openSeededStore(ticketStatus, null);
}

function createArtifactSessionWithWriter(
  writeCommand: OpenStoreForTestOptions["writeCommand"],
): Promise<OpenedStoreForTest> {
  return openSeededStore(0, writeCommand);
}

function captureContextMenuPoints(): {
  readonly events: ContextMenuPoint[];
  readonly stop: () => void;
} {
  const events: ContextMenuPoint[] = [];
  const onContextMenu = (event: Event): void => {
    if (!(event instanceof MouseEvent)) return;
    events.push({ clientX: event.clientX, clientY: event.clientY });
  };
  document.addEventListener("contextmenu", onContextMenu, true);
  return {
    events,
    stop: () => {
      document.removeEventListener("contextmenu", onContextMenu, true);
    },
  };
}

async function rightClickAt(
  user: UserEvent,
  element: Element,
  point: ContextMenuPoint,
): Promise<void> {
  await user.pointer({
    keys: "[MouseRight]",
    target: element,
    coords: {
      x: point.clientX,
      y: point.clientY,
      clientX: point.clientX,
      clientY: point.clientY,
    },
  });
}

/**
 * jsdom may construct pointer events without `pointerType`. The long-press
 * path keys off that field, so stamp it (and the press point) onto whatever
 * `fireEvent` built when the native constructor is missing.
 */
function firePointer(
  element: Element,
  type: "pointerdown" | "pointermove" | "pointerup" | "pointercancel",
  pointerType: "touch" | "mouse" | "pen",
): void {
  if (typeof PointerEvent === "function") {
    fireEvent(
      element,
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerId: 1,
        pointerType,
        isPrimary: true,
        button: 0,
        clientX: POINTER.clientX,
        clientY: POINTER.clientY,
      }),
    );
    return;
  }
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "pointerType", { value: pointerType });
  Object.defineProperty(event, "clientX", { value: POINTER.clientX });
  Object.defineProperty(event, "clientY", { value: POINTER.clientY });
  fireEvent(element, event);
}

const opened: OpenedStoreForTest[] = [];

async function renderArtifactTree(
  ticketStatus: 0 | 1 | 2 | 3,
): Promise<HTMLElement> {
  return renderArtifactTreeWithSession(
    await createArtifactSession(ticketStatus),
  );
}

function renderArtifactTreeWithSession(
  handle: OpenedStoreForTest,
): HTMLElement {
  if (!opened.includes(handle)) opened.push(handle);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <EpicSessionContext.Provider value={handle}>
        <TooltipProvider delayDuration={150}>
          <DndContext>
            <ArtifactTreePanelBody epicId={EPIC_ID} tabId={TAB_ID} />
          </DndContext>
        </TooltipProvider>
      </EpicSessionContext.Provider>
    </QueryClientProvider>,
  );
  return screen.getByTestId(`epic-sidebar-item-${ART_A}`);
}

async function expectContextMenuVisible(
  nodeId: string,
  otherNodeId: string,
): Promise<void> {
  await waitFor(() => {
    expect(
      screen.getByTestId(`epic-sidebar-context-rename-${nodeId}`),
    ).toBeTruthy();
  });
  expect(screen.getByRole("menu")).toBeTruthy();
  expect(overlayMounted.contextMenu).toBe(1);
  expect(
    screen.queryByTestId(`epic-sidebar-context-rename-${otherNodeId}`),
  ).toBeNull();
}

afterEach(() => {
  cleanup();
  for (const handle of opened.splice(0)) handle.dispose();
  resetOverlayMounted();
  useNewConversationModalOpenStore.getState().close();
  useSelectionAuthorityStore.getState().reset();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("sidebar row first-use overlays", () => {
  it("mounts no overlay roots on a never-touched artifact row", async () => {
    await renderArtifactTree(0);
    expect(screen.getByTestId(`epic-sidebar-item-${ART_A}`)).toBeTruthy();
    expect(screen.getByTestId(`epic-sidebar-item-${ART_B}`)).toBeTruthy();
    expectNoOverlayRoots();
  });

  it("opens the artifact more menu on the first click", async () => {
    const user = userEvent.setup();
    await renderArtifactTree(0);
    expectNoOverlayRoots();
    await user.click(screen.getByTestId(`epic-sidebar-more-${ART_A}`));
    await waitFor(() => {
      expect(screen.getByTestId(`epic-sidebar-rename-${ART_A}`)).toBeTruthy();
    });
    expect(screen.getByRole("menu")).toBeTruthy();
    expect(overlayMounted.dropdownMenu).toBe(1);
    expect(screen.queryByTestId(`epic-sidebar-rename-${ART_B}`)).toBeNull();
  });

  it("keeps occupied artifact Rename visible-disabled while its sibling can still enter rename", async () => {
    const handle = await createArtifactSessionWithWriter(
      () => new Promise<{ readonly hostId: string }>(() => undefined),
    );
    const submission = handle.store.getState().submitWriteCommand({
      kind: "rename-artifact",
      artifactId: ART_A,
      title: "Busy artifact title",
    });
    if (submission === "busy")
      throw new Error("the artifact fixture's initial rename was refused");
    const commandId = await submission;
    if (commandId === null)
      throw new Error("expected artifact rename admission");
    await act(async () => {
      await handle.flush();
    });
    const busyKey = writeFieldKey("rename", ART_A);
    expect(handle.store.getState().occupiedWriteFields[busyKey]).toBe(true);

    renderArtifactTreeWithSession(handle);
    const user = userEvent.setup();
    await user.click(screen.getByTestId(`epic-sidebar-more-${ART_A}`));
    const occupiedRename = await screen.findByTestId(
      `epic-sidebar-rename-${ART_A}`,
    );
    expect(occupiedRename.hasAttribute("data-disabled")).toBe(true);
    expect(occupiedRename.getAttribute("aria-disabled")).toBe("true");
    fireEvent.keyDown(occupiedRename, { key: "Enter", code: "Enter" });
    expect(
      screen.queryByTestId(`epic-sidebar-rename-input-${ART_A}`),
    ).toBeNull();

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    await user.click(screen.getByTestId(`epic-sidebar-more-${ART_B}`));
    const siblingRename = await screen.findByTestId(
      `epic-sidebar-rename-${ART_B}`,
    );
    expect(siblingRename.hasAttribute("data-disabled")).toBe(false);
    await user.click(siblingRename);
    expect(
      await screen.findByTestId(`epic-sidebar-rename-input-${ART_B}`),
    ).toBeTruthy();
  });

  it("opens the artifact add-child menu on the first click of a never-touched add button", async () => {
    const user = userEvent.setup();
    await renderArtifactTree(0);
    expectNoOverlayRoots();
    await user.click(screen.getByTestId(`epic-sidebar-add-${ART_A}`));
    await waitFor(() => {
      expect(screen.getByTestId(`epic-sidebar-add-spec-${ART_A}`)).toBeTruthy();
    });
    expect(screen.getByRole("menu")).toBeTruthy();
    expect(overlayMounted.dropdownMenu).toBe(1);
    expect(screen.queryByTestId(`epic-sidebar-add-spec-${ART_B}`)).toBeNull();
  });

  it("submits the delete witness for a pool parent with an optimistically moved child", async () => {
    const predecessorReply = Promise.withResolvers<{
      readonly hostId: string;
    }>();
    const predecessorStarted = Promise.withResolvers<void>();
    let predecessorId = "";
    let deleteId = "";
    const fixture = openPoolWriteAdoptionFixture({
      epoch: "artifact-tree-confirmation",
      epicId: EPIC_ID,
      userId: USER_ID,
      artifactIds: [ART_A, ART_B, "ticket-c"],
      initialParents: { "ticket-c": ART_A },
      write: (commandId, intent) => {
        if (
          intent.kind === "reparent-artifact" &&
          intent.artifactId === "ticket-c"
        ) {
          predecessorId = commandId;
          predecessorStarted.resolve();
          return predecessorReply.promise;
        }
        return Promise.resolve({ hostId: POOL_HOST_ID });
      },
    });
    opened.push(fixture.handle);
    handleHostIds.set(fixture.handle, POOL_HOST_ID);
    useAuthStore.getState().setSignedIn(
      {
        userId: USER_ID,
        userName: "Test viewer",
        email: "viewer@example.com",
      },
      { userId: USER_ID, username: "test-viewer" },
      [],
    );

    try {
      const moveSubmission = fixture.handle.store
        .getState()
        .submitWriteCommand({
          kind: "reparent-artifact",
          artifactId: "ticket-c",
          parentId: ART_B,
        });
      if (moveSubmission === "busy")
        throw new Error("the fixture unexpectedly occupied its child move");
      predecessorId = (await moveSubmission) ?? "";
      if (predecessorId.length === 0)
        throw new Error("the fixture refused its child move");
      await predecessorStarted.promise;
      await waitFor(() => {
        expect(
          fixture.handle.store.getState().artifacts.byId["ticket-c"]?.parentId,
        ).toBe(ART_B);
      });

      const row = renderArtifactTreeWithSession(fixture.handle);
      const chevron = row.firstElementChild;
      if (!(chevron instanceof HTMLElement))
        throw new Error("the parent row did not render its tree chevron");
      fireEvent.click(chevron);
      expect(screen.getByTestId("epic-sidebar-item-ticket-c")).toBeTruthy();
      const user = userEvent.setup();
      await user.click(screen.getByTestId(`epic-sidebar-more-${ART_B}`));
      await user.click(screen.getByTestId(`epic-sidebar-delete-${ART_B}`));
      expect(
        await screen.findByTestId("confirm-destructive-dialog"),
      ).toBeTruthy();
      await user.click(screen.getByTestId("confirm-action"));

      let submittedDelete = fixture.handle.store
        .getState()
        .writeCommands.find(
          (command) => command.intent.kind === "delete-artifact",
        );
      await waitFor(() => {
        submittedDelete = fixture.handle.store
          .getState()
          .writeCommands.find(
            (command) => command.intent.kind === "delete-artifact",
          );
        expect(submittedDelete).toBeDefined();
      });
      if (
        submittedDelete === undefined ||
        submittedDelete.intent.kind !== "delete-artifact"
      ) {
        throw new Error("the confirmed delete was not submitted locally");
      }
      deleteId = submittedDelete.commandId;
      expect(submittedDelete.intent.confirmedWitness).toEqual({
        kind: "delete-artifact",
        taskId: EPIC_ID,
        artifact: { id: ART_B, kind: "spec", createdAt: 10 },
        parentId: null,
        descendants: [
          {
            artifact: { id: "ticket-c", kind: "spec", createdAt: 10 },
            parentId: ART_B,
          },
        ],
      });

      predecessorReply.resolve({ hostId: POOL_HOST_ID });
      const [moveOutcome, deleteOutcome] = await Promise.all([
        fixture.handle.store.getState().waitForWriteCommand(predecessorId),
        fixture.handle.store.getState().waitForWriteCommand(deleteId),
      ]);
      expect(moveOutcome.state).toBe("committed");
      expect(deleteOutcome.state).toBe("committed");
    } finally {
      predecessorReply.resolve({ hostId: POOL_HOST_ID });
      useAuthStore.getState().setSignedOut();
    }
  });

  it("applies two New spec menu presses while the first answer is pending", async () => {
    const user = userEvent.setup();
    const first = Promise.withResolvers<{ artifactId: string }>();
    let count = 0;
    const host = createKeyedLostAnswerHost("local", (keyed) => ({
      "epic.createArtifact": keyed("epic.createArtifact", () => {
        count++;
        return count === 1
          ? first.promise
          : Promise.resolve({ artifactId: "second" });
      }),
    }));
    const press = async () => {
      const handle = await createArtifactSession(0);
      opened.push(handle);
      const view = render(
        <QueryClientProvider client={new QueryClient()}>
          <EpicSessionContext.Provider value={handle}>
            <EpicSessionHostClientContext.Provider value={host.requester}>
              <TooltipProvider delayDuration={150}>
                <DndContext>
                  <ArtifactTreePanelBody epicId={EPIC_ID} tabId={TAB_ID} />
                </DndContext>
              </TooltipProvider>
            </EpicSessionHostClientContext.Provider>
          </EpicSessionContext.Provider>
        </QueryClientProvider>,
      );
      screen.getByTestId(`epic-sidebar-add-${ART_A}`).focus();
      await user.keyboard("{Enter}");
      await waitFor(() =>
        expect(
          screen.getByTestId(`epic-sidebar-add-spec-${ART_A}`),
        ).toBeTruthy(),
      );
      fireEvent.click(screen.getByTestId(`epic-sidebar-add-spec-${ART_A}`));
      return view;
    };
    try {
      const one = await press();
      await waitFor(() => expect(count).toBe(1));
      one.unmount();
      await press();
      first.resolve({ artifactId: "first" });
      await waitFor(() => expect(count).toBe(2));
    } finally {
      first.resolve({ artifactId: "first" });
      host.dispose();
    }
  });

  it("opens the artifact add-child menu on the first Enter of a focused add button", async () => {
    const user = userEvent.setup();
    await renderArtifactTree(0);
    expectNoOverlayRoots();
    screen.getByTestId(`epic-sidebar-add-${ART_A}`).focus();
    await user.keyboard("{Enter}");
    await waitFor(() => {
      expect(screen.getByTestId(`epic-sidebar-add-spec-${ART_A}`)).toBeTruthy();
    });
    expect(overlayMounted.dropdownMenu).toBe(1);
  });

  it("names the open add-child menu from the trigger button that is in the DOM", async () => {
    const user = userEvent.setup();
    await renderArtifactTree(0);
    await user.click(screen.getByTestId(`epic-sidebar-add-${ART_A}`));
    await waitFor(() => {
      expect(screen.getByRole("menu")).toBeTruthy();
    });
    const trigger = screen.getByTestId(`epic-sidebar-add-${ART_A}`);
    const menu = screen.getByRole("menu");
    expect(menu.getAttribute("aria-labelledby")).toBe(trigger.id);
    expect(trigger.id.length).toBeGreaterThan(0);
    const triggerName = trigger.getAttribute("aria-label");
    if (triggerName === null) throw new Error("expected the add trigger name");
    expect(screen.getByRole("menu", { name: triggerName })).toBe(menu);
  });

  it("focuses the first add-menu item on the first Enter of a never-touched add button, then activates it on the next Enter", async () => {
    const user = userEvent.setup();
    await renderArtifactTree(0);
    expectNoOverlayRoots();
    screen.getByTestId(`epic-sidebar-add-${ART_A}`).focus();
    await user.keyboard("{Enter}");
    await waitFor(() => {
      expect(screen.getByRole("menu")).toBeTruthy();
    });
    const firstItem = await waitFor(() => {
      const item = screen.getAllByRole("menuitem")[0];
      expect(document.activeElement).toBe(item);
      return item;
    });
    expect(document.activeElement).toBe(firstItem);

    // The next Enter must ACTIVATE that same focused item, not merely leave
    // it focused: the first addable kind ("ticket") queues a pending-create
    // row, which only that item's handler (`performAddChild`) produces.
    //
    // Dispatched with a plain, SYNCHRONOUS `fireEvent` inside `act`, not
    // `user.keyboard`: the pending row is a transient echo of an in-flight
    // mutation (this render has no host client, so `epic.createArtifact`
    // rejects and the pending row is cleared again on that rejection).
    // `user.keyboard` is itself async and yields to the microtask queue, so
    // by the time its promise settles the reject's `onError` has already run
    // and the row is gone again - the assertion would see nothing not
    // because the handler never ran, but because it ran AND finished. A
    // synchronous dispatch inside `act` flushes exactly the handler's own
    // synchronous state updates and returns before that microtask gets a
    // turn, so the still-pending row is what the assertion below observes.
    expect(screen.queryByTestId("epic-sidebar-pending-create")).toBeNull();
    act(() => {
      fireEvent.keyDown(firstItem, { key: "Enter", code: "Enter" });
    });
    expect(screen.getByTestId("epic-sidebar-pending-create")).toBeTruthy();
    expect(
      screen.getByTestId("epic-sidebar-pending-create").textContent,
    ).toContain("New ticket");
  });

  it("opens the artifact add-child menu on the first Space of a focused add button", async () => {
    const user = userEvent.setup();
    await renderArtifactTree(0);
    expectNoOverlayRoots();
    screen.getByTestId(`epic-sidebar-add-${ART_A}`).focus();
    await user.keyboard(" ");
    await waitFor(() => {
      expect(screen.getByTestId(`epic-sidebar-add-spec-${ART_A}`)).toBeTruthy();
    });
    expect(overlayMounted.dropdownMenu).toBe(1);
  });

  it("keeps a touch press on a never-touched artifact Add button from also arming the row's long-press context menu", async () => {
    const session = await createArtifactSession(0);
    vi.useFakeTimers();
    try {
      renderArtifactTreeWithSession(session);
      expectNoOverlayRoots();
      const add = screen.getByTestId(`epic-sidebar-add-${ART_A}`);
      firePointer(add, "pointerdown", "touch");
      expect(screen.getAllByRole("menu")).toHaveLength(1);
      act(() => {
        vi.advanceTimersByTime(700);
      });
      expect(screen.getAllByRole("menu")).toHaveLength(1);
      expect(
        screen.queryByTestId(`epic-sidebar-context-rename-${ART_A}`),
      ).toBeNull();
      expect(overlayMounted.contextMenu).toBe(0);
      expect(overlayMounted.dropdownMenu).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("opens the artifact context menu on the first right-click at that pointer", async () => {
    const user = userEvent.setup();
    const row = await renderArtifactTree(0);
    expectNoOverlayRoots();
    const captured = captureContextMenuPoints();
    try {
      await rightClickAt(user, row, POINTER);
      await expectContextMenuVisible(ART_A, ART_B);
      expect(captured.events.length).toBeGreaterThanOrEqual(2);
      expect(captured.events[0]).toEqual(POINTER);
      expect(captured.events[captured.events.length - 1]).toEqual(POINTER);
    } finally {
      captured.stop();
    }
  });

  it.each([
    { status: 0 as const, label: "Todo" },
    { status: 3 as const, label: "Cancelled" },
  ])(
    "shows the artifact status tooltip $label after the normal delay on a stationary first hover",
    async ({ status, label }) => {
      const session = await createArtifactSession(status);
      vi.useFakeTimers();
      const user = userEvent.setup({
        delay: null,
        advanceTimers: vi.advanceTimersByTimeAsync,
      });
      renderArtifactTreeWithSession(session);
      expectNoOverlayRoots();
      const dot = screen.getByTestId(`epic-sidebar-status-dot-${ART_A}`);
      const hovered = user.hover(dot);
      expect(overlayMounted.tooltipWrapper).toBe(0);
      // The lazy leaf mounts its Radix root in a 0 ms task after the pointer
      // enters; flush it in its own `act` so the mount commits before the real
      // delay advance below, rather than only once that advance's own `act`
      // scope closes (which would start Radix's delay timer too late).
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(overlayMounted.tooltipWrapper).toBe(1);
      expect(screen.queryByRole("tooltip")).toBeNull();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(TOOLTIP_DELAY_MS);
      });
      await hovered;
      expect(overlayMounted.tooltipWrapper).toBe(1);
      expect(screen.getByRole("tooltip").textContent).toBe(label);
    },
  );
});
