import { use, useLayoutEffect } from "react";
import { PaneSurfaceActivityContext } from "@/components/epic-tabs/pane-visibility-context";
import { reportChatTileComposing } from "@/components/chat/composer/composer-composition";
import { RestoredComposerContext } from "@/components/chat/composer/restored-chat-composer-context";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { StableTileSurfaceHost } from "@/components/epic-canvas/surface-host/stable-tile-surface-host";
import {
  getTileSurfaceEnvironment,
  publishTileSurfaceEnvironment,
  retractTileSurfacePresentation,
  resetTileSurfaceEnvironmentRegistryForTesting,
} from "@/components/epic-canvas/surface-host/tile-surface-environment-registry";
import {
  getTileSurfaceMembership,
  resetTileSurfaceMembershipForTesting,
} from "@/components/epic-canvas/surface-host/tile-surface-membership";
import { actPastEvictionFrameAndTask } from "@/components/epic-canvas/surface-host/__tests__/evicted-surface-hold-fixture";
import { resetTileSurfaceGeometryCoordinatorForTesting } from "@/components/epic-canvas/surface-host/tile-surface-geometry-coordinator";
import {
  buildSyntheticTileSurfaceEnvironment,
  createSyntheticTileSurfaceBodyRenderer,
} from "@/components/epic-canvas/surface-host/__tests__/synthetic-tile-surface-fixture";
import {
  SelectedRestoredChatDraftContext,
  useClaimedRestoredChatDraft,
  type BoundRestoredChatDraft,
} from "@/lib/composer/restored-chat-draft";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useTabsStore } from "@/stores/tabs/store";
import { MAX_RETAINED_TOP_LEVEL_SURFACES } from "@/stores/tabs/top-level-surface-retention";
import { WindowsBridgeContext } from "@/providers/windows-bridge-context";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import {
  pane,
  TEST_HOST_ID,
} from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";

// A native input makes remounts observable without a host composer stack.
vi.mock("@/components/chat/composer/chat-composer", () => ({
  ChatComposer: (props: { readonly sendDisabled: boolean }) => (
    <textarea
      aria-label="Restored editor"
      data-send-disabled={String(props.sendDisabled)}
    />
  ),
}));

const CHAT_ID = "chat-1";
const VIEW_TAB_ID = "tab-1";
const parking = vi.hoisted(() => ({ parked: false }));

vi.mock("@/lib/epics/epic-parking", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/epics/epic-parking")>()),
  isEpicParked: (epicId: string) => epicId === "epic-1" && parking.parked,
}));

beforeEach(() => {
  useEpicCanvasStore.setState({
    tabsById: {
      [VIEW_TAB_ID]: { tabId: VIEW_TAB_ID, epicId: "epic-1", name: "Epic 1" },
    },
    canvasByTabId: {
      [VIEW_TAB_ID]: {
        root: pane("p1", [CHAT_ID]),
        activePaneId: "p1",
        tilesByInstanceId: {
          [CHAT_ID]: {
            id: CHAT_ID,
            instanceId: CHAT_ID,
            type: "chat",
            name: "Chat",
            hostId: TEST_HOST_ID,
          },
        },
        sizesByGroupId: {},
      },
    },
    openTabOrder: [VIEW_TAB_ID],
    activeTabId: VIEW_TAB_ID,
  });
  const ref = { kind: "epic" as const, id: VIEW_TAB_ID };
  useTabsStore.getState().ensurePresent(ref);
  useTabsStore.getState().focusRef(ref);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  parking.parked = false;
  vi.restoreAllMocks();
  reportChatTileComposing(CHAT_ID, false);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  resetTileSurfaceMembershipForTesting();
  resetTileSurfaceEnvironmentRegistryForTesting();
  resetTileSurfaceGeometryCoordinatorForTesting();
});

it("keeps the hosted body when a retired binding no longer owns an editor", () => {
  let retain = true;
  const binding: BoundRestoredChatDraft = {
    tile: {
      epicId: "tab-1",
      chatId: CHAT_ID,
      viewTabId: VIEW_TAB_ID,
      tileInstanceId: CHAT_ID,
    },
    hostId: TEST_HOST_ID,
    canRetain: () => retain,
    mayConfirm: () => true,
    mayEdit: () => true,
  };
  // A fresh record each time, as the slot republishes: that publication is
  // what makes the record re-read `canRetain`.
  const republish = () =>
    act(() =>
      publishTileSurfaceEnvironment(
        buildSyntheticTileSurfaceEnvironment(CHAT_ID, {}),
      ),
    );
  republish();
  const renderer = createSyntheticTileSurfaceBodyRenderer();
  render(
    <SelectedRestoredChatDraftContext value={binding}>
      <StableTileSurfaceHost renderRecordBody={renderer.renderRecordBody} />
    </SelectedRestoredChatDraftContext>,
  );
  const body = screen.getByTestId(`synthetic-tile-surface-body-${CHAT_ID}`);
  const dock = () => document.querySelector("[data-restored-chat-composer]");
  expect(dock()).not.toBeNull();

  retain = false;
  republish();
  expect(dock()).toBeNull();
  expect(screen.getByTestId(`synthetic-tile-surface-body-${CHAT_ID}`)).toBe(
    body,
  );

  retain = true;
  republish();
  expect(dock()).toBeNull();
  expect(screen.getByTestId(`synthetic-tile-surface-body-${CHAT_ID}`)).toBe(
    body,
  );
  expect(renderer.mountCount(CHAT_ID)).toBe(1);
  expect(renderer.unmountCount(CHAT_ID)).toBe(0);
});

function ConfirmedBody() {
  const owner = use(RestoredComposerContext);
  useLayoutEffect(() => {
    owner?.settle(true);
  }, [owner]);
  return <div data-testid="confirmed-hosted-body" />;
}

function SettlementBody(props: { readonly verdict: boolean | null }) {
  const activity = use(PaneSurfaceActivityContext);
  const owner = use(RestoredComposerContext);
  useLayoutEffect(() => {
    if (props.verdict !== null) owner?.settle(props.verdict);
  }, [owner, props.verdict]);
  return (
    <div
      data-testid="settling-hosted-body"
      data-visible={activity.visible}
      data-focused={activity.focused}
      data-restore-pending={owner?.pending}
      data-restore-refused={owner?.refused}
    />
  );
}

it.each(["confirmed", "refused", "retired", "already mounted"] as const)(
  "releases the %s restored record on MRU eviction without admitting it again",
  (outcome) => {
    vi.useFakeTimers();
    const tile = {
      epicId: "epic-1",
      chatId: CHAT_ID,
      viewTabId: VIEW_TAB_ID,
      tileInstanceId: CHAT_ID,
    };
    let retain = true;
    const binding: BoundRestoredChatDraft = {
      tile,
      hostId: TEST_HOST_ID,
      canRetain: () => retain,
      mayConfirm: () => retain,
      mayEdit: () => retain,
    };
    function publish(): void {
      act(() => {
        publishTileSurfaceEnvironment(
          buildSyntheticTileSurfaceEnvironment(CHAT_ID, {
            identity: {
              instanceId: CHAT_ID,
              tileKind: "chat",
              contentId: CHAT_ID,
              epicId: tile.epicId,
              hostId: TEST_HOST_ID,
            },
            placement: {
              epicId: tile.epicId,
              viewTabId: VIEW_TAB_ID,
              paneId: "p1",
              hostId: TEST_HOST_ID,
            },
          }),
        );
      });
    }
    const tree = (
      verdict: boolean | null,
      candidate: BoundRestoredChatDraft | null,
    ) => (
      <WindowsBridgeContext
        value={{
          bridge: null,
          hasHydrated: true,
          restoredChat: { tile, localHostId: TEST_HOST_ID },
        }}
      >
        <SelectedRestoredChatDraftContext value={candidate}>
          <StableTileSurfaceHost
            renderRecordBody={() => <SettlementBody verdict={verdict} />}
          />
        </SelectedRestoredChatDraftContext>
      </WindowsBridgeContext>
    );

    publish();
    const arrivesLate = outcome === "already mounted";
    const view = render(tree(null, arrivesLate ? null : binding));
    const recordId = `stable-tile-surface-record-${CHAT_ID}`;
    const record = screen.getByTestId(recordId);
    const body = screen.getByTestId("settling-hosted-body");
    expect(body.dataset.restorePending).toBe(arrivesLate ? undefined : "true");

    if (arrivesLate) {
      view.rerender(tree(null, binding));
      expect(body.dataset.restorePending).toBeUndefined();
    } else if (outcome === "retired") {
      retain = false;
      publish();
      expect(body.dataset.restorePending).toBeUndefined();
    } else {
      view.rerender(tree(outcome === "confirmed", binding));
      expect(body.dataset.restorePending).toBe("false");
      expect(body.dataset.restoreRefused).toBe(String(outcome === "refused"));
    }
    expect(screen.getByTestId(recordId)).toBe(record);
    expect(screen.getByTestId("settling-hosted-body")).toBe(body);
    expect(getTileSurfaceMembership().has(CHAT_ID)).toBe(true);

    act(() => {
      for (let i = 0; i < MAX_RETAINED_TOP_LEVEL_SURFACES; i++) {
        const id = useEpicCanvasStore
          .getState()
          .openEpicTab(`mru-task-${i}`, "Peer task");
        const ref = { kind: "epic" as const, id };
        useTabsStore.getState().ensurePresent(ref);
        useTabsStore.getState().focusRef(ref);
      }
    });
    expect(useEpicCanvasStore.getState().openTabOrder).toContain(VIEW_TAB_ID);
    // The press that evicted it has committed; the record goes after the
    // first frame and the task that follows it.
    expect(getTileSurfaceMembership().has(CHAT_ID)).toBe(true);
    expect(record.isConnected).toBe(true);
    expect(screen.getByTestId(recordId)).toBe(record);
    actPastEvictionFrameAndTask();
    expect(getTileSurfaceMembership().has(CHAT_ID)).toBe(false);
    expect(record.isConnected).toBe(false);
    expect(screen.queryByTestId(recordId)).toBeNull();

    retain = true;
    act(() =>
      useTabsStore.getState().focusRef({ kind: "epic", id: VIEW_TAB_ID }),
    );
    publish();
    expect(screen.getByTestId(recordId)).not.toBe(record);
    expect(
      screen.getByTestId("settling-hosted-body").dataset.restorePending,
    ).toBeUndefined();
  },
);

it("consumes a pending restore when its tab closes and returns with the same id", () => {
  const tile = {
    epicId: "epic-1",
    chatId: CHAT_ID,
    viewTabId: VIEW_TAB_ID,
    tileInstanceId: CHAT_ID,
  };
  const binding: BoundRestoredChatDraft = {
    tile,
    hostId: TEST_HOST_ID,
    canRetain: () =>
      useEpicCanvasStore.getState().openTabOrder.includes(VIEW_TAB_ID),
    mayConfirm: () => true,
    mayEdit: () => true,
  };
  function publish(): void {
    act(() => {
      publishTileSurfaceEnvironment(
        buildSyntheticTileSurfaceEnvironment(CHAT_ID, {}),
      );
    });
  }
  publish();
  render(
    <WindowsBridgeContext
      value={{
        bridge: null,
        hasHydrated: true,
        restoredChat: { tile, localHostId: TEST_HOST_ID },
      }}
    >
      <SelectedRestoredChatDraftContext value={binding}>
        <StableTileSurfaceHost
          renderRecordBody={() => <SettlementBody verdict={null} />}
        />
      </SelectedRestoredChatDraftContext>
    </WindowsBridgeContext>,
  );
  const editor = screen.getByRole("textbox");
  act(() => {
    void useEpicCanvasStore.setState({ openTabOrder: [], activeTabId: null });
  });
  expect(editor.isConnected).toBe(false);
  act(() => {
    void useEpicCanvasStore.setState({
      openTabOrder: [VIEW_TAB_ID],
      activeTabId: VIEW_TAB_ID,
    });
  });
  publish();
  expect(
    screen.getByTestId("settling-hosted-body").dataset.restorePending,
  ).toBeUndefined();
  expect(screen.queryByRole("textbox")).toBeNull();
});

function RoutedBody(props: { readonly hostId: string }) {
  const owner = use(RestoredComposerContext);
  useLayoutEffect(() => {
    // An unrelated route cannot settle the window's pending local editor.
    if (props.hostId !== TEST_HOST_ID) owner?.settle(false);
  }, [owner, props.hostId]);
  return <div data-testid="routed-body" />;
}

function ClaimedRestore(props: { readonly binding: BoundRestoredChatDraft }) {
  const claimed = useClaimedRestoredChatDraft(props.binding);
  return (
    <SelectedRestoredChatDraftContext value={claimed}>
      <StableTileSurfaceHost
        renderRecordBody={(environment) => (
          <RoutedBody hostId={environment.identity.hostId} />
        )}
      />
    </SelectedRestoredChatDraftContext>
  );
}

function addRetainedPeer(): void {
  const canvas = useEpicCanvasStore.getState();
  const peerTab = canvas.openEpicTab("peer-task", "Peer task");
  canvas.openTileInTab(peerTab, {
    id: "peer-chat",
    instanceId: "peer-chat",
    type: "chat",
    name: "Peer chat",
    hostId: TEST_HOST_ID,
  });
  const tabs = useTabsStore.getState();
  tabs.ensurePresent({ kind: "epic", id: peerTab });
  tabs.focusRef({ kind: "epic", id: VIEW_TAB_ID });
}

it.each(["reassignment", "tab close"] as const)(
  "keeps the editor through a routing gap and alternate host, then drops it on %s",
  (end) => {
    addRetainedPeer();
    const tile = {
      epicId: "epic-1",
      chatId: CHAT_ID,
      viewTabId: VIEW_TAB_ID,
      tileInstanceId: CHAT_ID,
    };
    const readTile = () =>
      useEpicCanvasStore.getState().canvasByTabId[VIEW_TAB_ID]
        ?.tilesByInstanceId[CHAT_ID];
    const ownsDraft = () => {
      const current = readTile();
      return (
        useEpicCanvasStore.getState().openTabOrder.includes(VIEW_TAB_ID) &&
        current?.type === "chat" &&
        current.ownerUserId === undefined
      );
    };
    let claimed = true;
    const controller = getEpicSessionController();
    const snapshot = controller.readTabSnapshot(tile.epicId, VIEW_TAB_ID);
    vi.spyOn(controller, "readTabSnapshot").mockImplementation(() => ({
      ...snapshot,
      desktopOwnershipClaimed: claimed,
    }));
    const claimRestoredTab = vi
      .spyOn(controller, "claimRestoredTab")
      .mockImplementation(() => undefined);
    const binding: BoundRestoredChatDraft = {
      tile,
      hostId: TEST_HOST_ID,
      canRetain: ownsDraft,
      mayConfirm: ownsDraft,
      mayEdit: ownsDraft,
    };
    function publish(hostId: string): HTMLElement {
      const environment = buildSyntheticTileSurfaceEnvironment(CHAT_ID, {
        identity: {
          instanceId: CHAT_ID,
          tileKind: "chat",
          contentId: CHAT_ID,
          epicId: tile.epicId,
          hostId,
        },
        placement: {
          epicId: tile.epicId,
          viewTabId: VIEW_TAB_ID,
          paneId: "p1",
          hostId,
        },
      });
      act(() => publishTileSurfaceEnvironment(environment));
      return environment.services.geometryAnchorElement;
    }
    const originalAnchor = publish(TEST_HOST_ID);
    const tree = () => (
      <WindowsBridgeContext
        value={{
          bridge: null,
          hasHydrated: true,
          restoredChat: { tile, localHostId: TEST_HOST_ID },
        }}
      >
        <ClaimedRestore binding={binding} />
      </WindowsBridgeContext>
    );
    const view = render(tree());
    const record = screen.getByTestId(`stable-tile-surface-record-${CHAT_ID}`);
    const peer = screen.getByTestId("stable-tile-surface-record-peer-chat");
    expect(record.nextElementSibling).toBe(peer);
    const editor = screen.getByRole<HTMLTextAreaElement>("textbox");
    editor.focus();
    fireEvent.input(editor, { target: { value: "window-local words" } });

    act(() => retractTileSurfacePresentation(CHAT_ID, originalAnchor));
    expect(screen.getByRole("textbox")).toBe(editor);
    expect(document.activeElement).toBe(editor);
    expect(editor.closest("[inert]")).toBeNull();
    fireEvent.input(editor, {
      target: { value: "window-local words, continued" },
    });

    // Registry eviction both deletes the environment and resets the claim.
    claimed = false;
    parking.parked = true;
    act(() => {
      void useEpicCanvasStore.setState({ activeTabId: VIEW_TAB_ID });
    });
    view.rerender(tree());
    expect(getTileSurfaceEnvironment(CHAT_ID)).toBeNull();
    expect(record.nextElementSibling).toBe(peer);
    expect(editor.dataset.sendDisabled).toBe("true");
    expect(screen.getByRole("textbox")).toBe(editor);
    expect(editor.value).toBe("window-local words, continued");
    expect(claimRestoredTab).toHaveBeenCalledWith(tile.epicId, VIEW_TAB_ID);
    parking.parked = false;
    claimed = true;
    act(() => {
      void useEpicCanvasStore.setState({ activeTabId: VIEW_TAB_ID });
    });
    view.rerender(tree());

    publish("provisional-cloud-host");
    expect(screen.getByRole("textbox")).toBe(editor);
    expect(editor.dataset.sendDisabled).toBe("true");
    publish("provisional-computer");
    expect(screen.getByRole("textbox")).toBe(editor);
    publish(TEST_HOST_ID);
    expect(screen.getByRole("textbox")).toBe(editor);
    expect(editor.value).toBe("window-local words, continued");

    act(() => {
      if (end === "tab close") {
        useEpicCanvasStore.setState({ openTabOrder: [], activeTabId: null });
        return;
      }
      const canvas = useEpicCanvasStore.getState().canvasByTabId[VIEW_TAB_ID];
      const previous = readTile();
      if (canvas === undefined || previous?.type !== "chat")
        throw new Error("Missing restored chat");
      useEpicCanvasStore.setState((state) => ({
        canvasByTabId: {
          ...state.canvasByTabId,
          [VIEW_TAB_ID]: {
            ...canvas,
            tilesByInstanceId: {
              ...canvas.tilesByInstanceId,
              [CHAT_ID]: { ...previous, ownerUserId: "new-owner" },
            },
          },
        },
      }));
    });
    expect(editor.isConnected).toBe(false);
    expect(screen.queryByRole("textbox")).toBeNull();
  },
);

it("lets a composing restored record and its dock finish before applying inert", () => {
  const binding: BoundRestoredChatDraft = {
    tile: {
      epicId: "tab-1",
      chatId: CHAT_ID,
      viewTabId: VIEW_TAB_ID,
      tileInstanceId: CHAT_ID,
    },
    hostId: TEST_HOST_ID,
    canRetain: () => true,
    mayConfirm: () => true,
    mayEdit: () => true,
  };
  function publish(readOnly: boolean): void {
    act(() => {
      publishTileSurfaceEnvironment(
        buildSyntheticTileSurfaceEnvironment(CHAT_ID, {
          presentation: {
            topLevelVisible: true,
            topLevelFocused: false,
            readOnly,
          },
        }),
      );
    });
  }
  publish(false);
  render(
    <SelectedRestoredChatDraftContext value={binding}>
      <StableTileSurfaceHost renderRecordBody={() => <ConfirmedBody />} />
    </SelectedRestoredChatDraftContext>,
  );
  const body = screen.getByTestId("confirmed-hosted-body");
  const dock = document.querySelector("[data-restored-chat-composer]");
  if (dock === null) throw new Error("the restored dock is missing");
  const rows = dock.firstElementChild;
  if (rows === null) throw new Error("the restored rows outlet is missing");

  act(() => reportChatTileComposing(CHAT_ID, true));
  publish(true);
  expect(dock.closest("[inert]")).toBeNull();
  expect(rows.closest("[inert]")).toBeNull();
  expect(body.closest("[inert]")).toBeNull();

  act(() => reportChatTileComposing(CHAT_ID, false));
  expect(dock.closest("[inert]")).not.toBeNull();
  expect(rows.closest("[inert]")).not.toBeNull();
  expect(body.closest("[inert]")).not.toBeNull();
  expect(screen.getByTestId("confirmed-hosted-body")).toBe(body);
});

/** Let the tab claim focus independently of the slot presenting its chat. */
function renderRestore(verdict: boolean | null, mayEdit: () => boolean) {
  const binding: BoundRestoredChatDraft = {
    tile: {
      epicId: "tab-1",
      chatId: CHAT_ID,
      viewTabId: VIEW_TAB_ID,
      tileInstanceId: CHAT_ID,
    },
    hostId: TEST_HOST_ID,
    canRetain: () => true,
    mayConfirm: () => true,
    mayEdit,
  };
  function publish(slot: "hidden" | "presented" | "failed"): void {
    act(() => {
      publishTileSurfaceEnvironment(
        buildSyntheticTileSurfaceEnvironment(CHAT_ID, {
          presentation: {
            topLevelVisible: true,
            topLevelFocused: true,
            readOnly: slot === "failed",
          },
          canvasActivity: {
            tabSelected: slot !== "hidden",
            canvasPaneActive: true,
          },
        }),
      );
    });
  }
  publish("presented");
  render(
    <SelectedRestoredChatDraftContext value={binding}>
      <StableTileSurfaceHost
        renderRecordBody={() => <SettlementBody verdict={verdict} />}
      />
    </SelectedRestoredChatDraftContext>,
  );
  const record = screen.getByTestId(`stable-tile-surface-record-${CHAT_ID}`);
  const body = screen.getByTestId("settling-hosted-body");
  const surface = body.parentElement;
  const dockPane = record.querySelector("[data-restored-chat-dock-pane]");
  if (surface === null || dockPane === null)
    throw new Error("the restored record's boxes are missing");
  return { publish, record, surface, dockPane, body };
}

it("leaves the two boxes of a restored record as they are while the record rests", () => {
  // The window hands the draft over on the first read and edits it no more,
  // so the chat, not the restore, decides whether the record is shown.
  const { publish, record, surface, dockPane } = renderRestore(
    true,
    vi.fn(() => false).mockReturnValueOnce(true),
  );
  const shown = [surface.className, dockPane.className];
  expect(dockPane.hasAttribute("aria-hidden")).toBe(false);

  publish("hidden");
  expect(record.hasAttribute("data-resting")).toBe(true);
  expect(record.getAttribute("aria-hidden")).toBe("true");
  expect(dockPane.hasAttribute("aria-hidden")).toBe(false);
  expect([surface.className, dockPane.className]).toEqual(shown);
  expect(record.querySelector("[inert]")).toBeNull();

  publish("presented");
  expect(record.hasAttribute("data-resting")).toBe(false);
  expect(
    dockPane.closest('[aria-hidden="true"], [inert], .invisible'),
  ).toBeNull();
});

it("keeps the pending editor available while protecting an unpresented transcript", () => {
  const { publish, record, surface, dockPane } = renderRestore(
    null,
    () => true,
  );
  const editor = screen.getByLabelText("Restored editor");
  publish("hidden");
  expect(record.hasAttribute("data-resting")).toBe(false);
  expect(surface.hasAttribute("inert")).toBe(true);
  expect(surface.classList.contains("invisible")).toBe(true);
  expect(dockPane.contains(editor)).toBe(true);
  expect(
    editor.closest('[aria-hidden="true"], [inert], .invisible'),
  ).toBeNull();
  editor.focus();
  expect(document.activeElement).toBe(editor);
  publish("presented");
  expect(screen.getByLabelText("Restored editor")).toBe(editor);
});

it.each([true, false])(
  "after settlement (writable %s), only the live slot wakes the transcript and dock",
  (writable) => {
    let focused = true;
    const { publish, record, surface, dockPane, body } = renderRestore(
      writable,
      () => focused,
    );
    expect(body.dataset.restorePending).toBe("false");
    expect(body.dataset.restoreRefused).toBe(String(!writable));
    const classes = [surface.className, dockPane.className];
    focused = false;
    publish("hidden");

    // The tab wins focus before the slot answers. The first return is
    // superseded by a second switch before the slot can present anything.
    for (const focus of [true, false, true]) {
      focused = focus;
      publish("hidden");
      expect(record.hasAttribute("data-resting")).toBe(true);
      expect(record.getAttribute("aria-hidden")).toBe("true");
      expect(body.dataset.visible).toBe("false");
      expect(body.dataset.focused).toBe("false");
      expect([surface.className, dockPane.className]).toEqual(classes);
      expect(record.querySelector("[inert]")).toBeNull();
    }
    publish("presented");
    expect(record.hasAttribute("data-resting")).toBe(false);
    expect(body.dataset.visible).toBe("true");
    expect(body.dataset.focused).toBe("true");
    expect(record.querySelector("[data-restored-chat-dock-pane]")).toBe(
      dockPane,
    );
  },
);

it("shows a failed session read-only and lets the returning session take over", () => {
  const { publish, record, surface, body } = renderRestore(true, () => true);
  publish("hidden");
  // A failed session still presents its slot, even with no writable chat.
  publish("failed");
  expect(record.hasAttribute("data-resting")).toBe(false);
  expect(body.dataset.visible).toBe("true");
  expect(surface.hasAttribute("inert")).toBe(true);
  publish("presented");
  expect(surface.hasAttribute("inert")).toBe(false);
  expect(screen.getByTestId("settling-hosted-body")).toBe(body);
});
