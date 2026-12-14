import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { use, useState, type ReactNode } from "react";
import type {
  HeldManagedCommandUpdate,
  ManagedCommand,
} from "@traycer/protocol/host/managed-command/unary-schemas";
import type { ChatLowerSurfaceTopSpacing } from "@/components/chat/chat-pinned-stack";

/**
 * The dock's frame is drawn flush against whatever follows it (`-mb-px`, no
 * bottom border), so the surfaces below have to agree with the dock about
 * whether the Background section is there at all. A chat whose only background
 * work is a managed command is the case where the two used to disagree: the
 * dock joined the epic's command list, the composer only ever looked at the
 * harness's own background items, and the result was an open-bottomed box with
 * a gap under it.
 */

vi.mock("@/lib/host/stream-runtime-context", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/host/stream-runtime-context")
  >()),
  useWsStreamClient: () => null,
  useStreamMethodSupport: () => "supported",
  useStreamMethodSchemaVersion: () => null,
}));

vi.mock(
  "@/hooks/managed-command/use-managed-command-lifecycle-mutations",
  () => ({
    useManagedCommandStart: () => ({ mutate: vi.fn(), isPending: false }),
    useManagedCommandStop: () => ({ mutate: vi.fn(), isPending: false }),
    useManagedCommandStopAll: () => ({ mutate: vi.fn(), isPending: false }),
    useManagedCommandDelete: () => ({ mutate: vi.fn(), isPending: false }),
    useManagedCommandConfigureIsPending: () => false,
    useManagedCommandRelaunchOnHostRestart: (
      _target: unknown,
      streamed: { relaunchOnHostRestart: boolean },
    ) => streamed.relaunchOnHostRestart,
    useManagedCommandConfigure: () => ({ mutate: vi.fn(), isPending: false }),
    useManagedCommandStopAllIsPending: () => false,
    useManagedCommandDeliverHeld: () => ({ mutate: vi.fn(), isPending: false }),
    useManagedCommandDeliverHeldIsPending: () => false,
  }),
);

// The composer's own spacing is one class off its `topSpacing` prop
// (`pt-4` for "normal", `pt-0` for "connected"), so the stub records the
// decision and spares the test the composer's whole provider stack.
// It also stands where the real composer's frame does: the focus owner around a
// text entry, and what the surfaces hand it through the focus layout context.
vi.mock("@/components/chat/composer/chat-composer", async () => {
  const { ComposerFocusLayoutContext } =
    await import("@/components/home/composer/composer-focus-layout-context");
  const { ComposerShell } =
    await import("@/components/home/composer/composer-shell");
  const { createComposerPickerStore } =
    await import("@/components/chat/composer/picker/composer-picker-store");
  const { KEYBOARD_FOCUS_OWNER_PROPS } =
    await import("@/hooks/ui/use-keyboard-focus-layout");
  return {
    ChatComposer: (props: {
      readonly topSpacing: ChatLowerSurfaceTopSpacing;
    }) => {
      const [pickerStore] = useState(() => createComposerPickerStore());
      return (
        <div
          data-testid="composer-stub"
          data-top-spacing={props.topSpacing}
          data-focus-layout={String(use(ComposerFocusLayoutContext))}
          {...KEYBOARD_FOCUS_OWNER_PROPS}
        >
          <ComposerShell
            pickerStore={pickerStore}
            onDragOver={() => undefined}
            onDrop={() => undefined}
            onDragEnter={() => undefined}
            onDragLeave={() => undefined}
            dragOverlayVariant={null}
            utilityRail={null}
            attachmentsStrip={null}
            editor={<textarea aria-label="Message" />}
            toolbar={<div />}
            expansion={null}
          />
        </div>
      );
    },
  };
});
vi.mock("@/components/chat/chat-stop-children-dialog", () => ({
  StopChildrenDialog: () => null,
}));
vi.mock("@/hooks/agent/use-agent-stop-controls", () => ({
  useAgentStopControls: () => ({ self: null, descendants: [] }),
}));
vi.mock("@/hooks/agent/use-stop-agent-mutation", () => ({
  useAgentStop: () => ({ mutate: () => undefined }),
}));
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));

import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { type EpicStreamClientFactory } from "@/stores/epics/open-epic/store";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import {
  disposeManagedCommandChatSessions,
  installManagedCommandChatSession,
  type ManagedCommandChatSessionStub,
} from "@/stores/managed-commands/test-support/managed-command-chat-session";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { TooltipProvider } from "@/components/ui/tooltip";
import { WORKSPACE_COMPOSER_READY } from "@/lib/composer/workspace-composer-availability";
import { NO_PROVIDER_FALLBACK } from "@/components/chat/fallback/fallback-state";
import type { ChatRestoreContextValue } from "@/components/chat/chat-restore-context-core";
import { setPhoneLayoutOnly } from "@/lib/mobile-app";
import {
  holdScreenLandscape,
  IPHONE_17,
  lowerNativeKeyboard,
  raiseNativeKeyboard,
  restoreKeyboardEnvironment,
} from "../../../../../__tests__/short-keyboard-viewport-harness";
import {
  ChatLowerInteractionSurfaces,
  type ChatLowerInteractionSurfacesProps,
} from "@/components/epic-canvas/renderers/chat-tile-lower-surfaces";
import {
  RestoredChatComposerOwner,
  RestoredChatComposerSnapshot,
} from "@/components/chat/composer/restored-chat-composer";
import { ComposerStartupTileContext } from "@/components/chat/composer/composer-startup-text-context";
import type { BoundRestoredChatDraft } from "@/lib/composer/restored-chat-draft";
import { SAMPLE_QUEUE } from "@/components/sample-workspace/sample-workspace-scene";
import { WithTestQueryClient } from "@/__tests__/with-test-query-client";

const EPIC_ID = "epic-1";
const TAB_ID = "tab-1";
const CHAT_ID = "chat-1";
// The host this tile is bound to: `TabHostProvider` below, the installed chat
// session, and the surfaces' own `hostId` all have to name the same one.
const HOST_ID = "host-1";

const RESTORE_CONTEXT: ChatRestoreContextValue = {
  accessRole: "owner",
  activeHostId: "host-1",
  activeTurnStatus: null,
  localSnapshotsClearedAt: null,
  restore: null,
  restoreActionPending: false,
  restoreCheckpoint: () => null,
  accumulatedFileChanges: [],
  undeliveredChangeCount: 0,
  accumulatedSetComplete: true,
  revertFileChanges: () => null,
};

const RUNNING_MONITOR: ManagedCommand = {
  id: "cmd-monitor",
  monitoring: true,
  description: "deploy watcher",
  command: "tail -f deploy.log",
  cwd: "/work/repo",
  cadence: { debounceMs: 500, maxWaitMs: 15_000, throttleMs: 5_000 },
  status: { state: "running", pid: 4410, startedAtMs: 10 },
  chatId: CHAT_ID,
  relaunchOnHostRestart: false,
  createdAtMs: 10,
  updatedAtMs: 10,
};

/** A finished shell's last output, fenced by a committed Stop. */
const HELD_UPDATE: HeldManagedCommandUpdate = {
  commandId: "cmd-migration",
  description: "db migration",
  heldAtMs: 20,
};

const noopStreamClientFactory: EpicStreamClientFactory = () => ({
  applyUpdate: () => undefined,
  awareness: () => undefined,
  applyArtifactRoomUpdate: () => undefined,
  artifactRoomAwareness: () => undefined,
  retryMigration: () => undefined,
  close: () => undefined,
});

let epicHandle: OpenedStoreForTest;

let chatSession: ManagedCommandChatSessionStub;

function surfacesProps(): ChatLowerInteractionSurfacesProps {
  return {
    epicId: EPIC_ID,
    viewTabId: TAB_ID,
    chatId: CHAT_ID,
    hostId: HOST_ID,
    runtime: { snapshotLoaded: true },
    access: {
      isViewer: false,
      sandboxesReadOnly: false,
      isCopy: false,
      canAct: true,
      readOnlyNotice: null,
      messageInput: true,
    },
    turn: {
      activeTurnStatus: null,
      steerCapable: false,
      steerProtocolSupported: true,
      autoPermissionModeProtocolSupported: null,
      ultracodeProtocolSupported: false,
      getDraftBlobBridgeSupported: () => false,
      getActiveTurnForSteer: () => null,
      // Unused by this suite - it covers background-section spacing, not Stop.
      getStopConfirmationTarget: () => ({
        turnId: null,
        revision: 0,
        connectionEpoch: 0,
      }),
      stopDisabled: true,
      onStopTurn: () => null,
    },
    interview: {
      pending: null,
      isBusy: false,
      unanswerable: [],
      unanswerableBusy: false,
      onAnswer: () => null,
      onSkip: () => null,
      onFork: null,
      highlightedBlockId: null,
    },
    approvals: {
      pendingFileEditApprovals: [],
      pendingApprovals: [],
      onFileEditDecision: () => undefined,
      onApprovalDecision: () => undefined,
      highlightedApprovalId: null,
      ruleDraftWorkspace: { remote: null, branch: null },
      onOpenSettings: () => undefined,
    },
    queue: {
      editingItem: null,
      editingItemId: null,
      editChangesWorkspace: false,
      editFoldersBlocked: false,
      value: { status: "idle", items: [] },
      resumeRequested: false,
      keepPausedRequested: false,
      onPause: () => null,
      onResume: () => null,
      onEdit: () => undefined,
      onCancel: () => undefined,
      onAbortSteer: () => undefined,
      onCancelEdit: () => undefined,
      onStopBackgroundItem: () => null,
      onStopAllBackgroundItems: () => null,
      onStopBackgroundSession: () => null,
      onReorder: () => undefined,
      onSteerNow: () => undefined,
    },
    composer: {
      sessionSettingsSeed: null,
      fallbackSettingsSeed: null,
      nodeId: CHAT_ID,
      isActive: true,
      mentionRoots: [],
      runWorkingDirectory: null,
      fallbackToGlobalMentionRoots: true,
      currentEpicId: EPIC_ID,
      onSubmitMessage: () => false,
      onSideChat: () => false,
      onSettingsChange: null,
      workspaceControls: null,
      workspaceAvailability: WORKSPACE_COMPOSER_READY,
      onClone: () => undefined,
      onContinueOnTeamHosts: () => undefined,
    },
    todo: null,
    restoreContext: RESTORE_CONTEXT,
    providerFallback: NO_PROVIDER_FALLBACK,
    // The harness session reports nothing of its own - the whole point of the
    // case: everything below the transcript comes from the chat's commands.
    backgroundItems: [],
    backgroundStopPendingTaskIds: new Set(),
    backgroundStopAllPending: false,
    backgroundSessionStopPending: false,
    onBackgroundItemClick: () => undefined,
    subagentView: null,
  };
}

function renderInChatTile(node: ReactNode): void {
  render(
    <EpicSessionContext.Provider value={epicHandle}>
      <TabHostProvider hostId={HOST_ID}>
        <TooltipProvider>{node}</TooltipProvider>
      </TabHostProvider>
    </EpicSessionContext.Provider>,
    { wrapper: WithTestQueryClient },
  );
}

function renderSurfaces(): void {
  renderInChatTile(<ChatLowerInteractionSurfaces {...surfacesProps()} />);
}

function composerTopSpacing(): string | null {
  return screen.getByTestId("composer-stub").getAttribute("data-top-spacing");
}

beforeEach(() => {
  chatSession = installManagedCommandChatSession({
    hostId: HOST_ID,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
  });
  epicHandle = openStoreForTest({
    epicId: EPIC_ID,
    userId: null,
    // The factories go to the COMPOSITION now, not the store:
    // `createOpenEpicStore` stopped constructing a runtime, so a
    // suite that used to hand it a `streamClientFactory` has nothing
    // to hand it. `handle.doc` still resolves because this harness
    // builds the runtime in THIS thread.
    factories: {
      streamClientFactory: noopStreamClientFactory,
      laneSelection: null,
    },
    // Explicit: `null` means this suite never writes, so a write in
    // one that said so fails rather than resolving quietly.
    writeCommand: null,
  });
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useEpicCanvasStore.setState({
    tabsById: { [TAB_ID]: { tabId: TAB_ID, epicId: EPIC_ID, name: "Epic 1" } },
    openTabOrder: [TAB_ID],
    activeTabId: TAB_ID,
  });
});

afterEach(() => {
  cleanup();
  disposeManagedCommandChatSessions();
  epicHandle.dispose();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
});

describe("background section and composer spacing", () => {
  it("keeps the composer flush when a managed command is the only background work", () => {
    renderSurfaces();

    act(() => {
      chatSession.setCommands([RUNNING_MONITOR]);
    });

    expect(screen.getByTestId("chat-lower-dock")).not.toBeNull();
    expect(screen.getByTestId("background-items-panel")).not.toBeNull();
    // "connected" is `pt-0`: the dock's frame has no bottom edge of its own, so
    // any gap here shows as an open box.
    expect(composerTopSpacing()).toBe("connected");
  });

  it("pays the normal top spacing when nothing is docked above the composer", () => {
    renderSurfaces();

    act(() => {
      chatSession.setCommands([]);
    });

    expect(screen.queryByTestId("chat-lower-dock")).toBeNull();
    expect(composerTopSpacing()).toBe("normal");
  });

  // The case the whole Deliver affordance exists for, and the one the gate used
  // to close: one shell ran, finished, and a committed Stop fence is holding
  // its last output. The harness reports no background work, and a hold lingers
  // only on a shell that has FINISHED - so both counts the gate used to read
  // are zero, the dock returned null, and the only button that clears a hold
  // was off screen while the hold itself survived restarts.
  //
  // Asserted from here rather than against the panel directly because every
  // panel suite mounts `BackgroundItemsPanel` itself and so never crosses the
  // gate, which is exactly why nothing caught this.
  it("opens the Background section for a hold with nothing running at all", () => {
    renderSurfaces();

    act(() => {
      chatSession.setCommands([]);
      chatSession.setHeldUpdates([HELD_UPDATE]);
    });

    expect(screen.getByTestId("chat-lower-dock")).not.toBeNull();
    expect(screen.getByTestId("background-items-panel")).not.toBeNull();
    expect(screen.getByTestId("background-deliver-held")).not.toBeNull();
    // ...and the surfaces below agree with the dock about it, or the frame the
    // dock draws flush against them is an open-bottomed box.
    expect(composerTopSpacing()).toBe("connected");
  });

  it("closes it again once the hold is delivered", () => {
    renderSurfaces();

    act(() => {
      chatSession.setCommands([]);
      chatSession.setHeldUpdates([HELD_UPDATE]);
    });
    expect(screen.getByTestId("chat-lower-dock")).not.toBeNull();

    act(() => {
      chatSession.setHeldUpdates([]);
    });

    expect(screen.queryByTestId("chat-lower-dock")).toBeNull();
    expect(composerTopSpacing()).toBe("normal");
  });
});

describe("the dock and the composer on a short viewport under the keyboard", () => {
  beforeEach(() => {
    setPhoneLayoutOnly(true);
    holdScreenLandscape();
    raiseNativeKeyboard(IPHONE_17);
  });

  afterEach(() => {
    setPhoneLayoutOnly(false);
    restoreKeyboardEnvironment();
  });

  function focusLayoutOfComposer(): string | null {
    return screen
      .getByTestId("composer-stub")
      .getAttribute("data-focus-layout");
  }

  it("spaces nothing against the dock it has given up", () => {
    renderSurfaces();
    act(() => {
      chatSession.setCommands([RUNNING_MONITOR]);
    });
    expect(composerTopSpacing()).toBe("connected");

    act(() => screen.getByLabelText("Message").focus());
    expect(composerTopSpacing()).toBe("normal");
  });

  it("gives the dock up and hands the composer the focus layout while the composer has the focus, and restores both with the keyboard down", () => {
    renderSurfaces();
    act(() => {
      chatSession.setCommands([RUNNING_MONITOR]);
    });
    const dock = screen.getByTestId("chat-lower-dock");
    expect(dock.closest("[inert]")).toBeNull();
    expect(focusLayoutOfComposer()).toBe("false");

    act(() => screen.getByLabelText("Message").focus());
    expect(dock.closest("[inert]")).not.toBeNull();
    expect(focusLayoutOfComposer()).toBe("true");

    lowerNativeKeyboard();
    expect(dock.closest("[inert]")).toBeNull();
    expect(focusLayoutOfComposer()).toBe("false");
  });
});

function composerShellClasses(): ReadonlyArray<string> {
  const el = document.querySelector("[data-composer-shell]");
  if (!(el instanceof HTMLElement)) {
    throw new Error("expected [data-composer-shell]");
  }
  return el.className.split(/\s+/);
}

describe("composer top-corner join under the dock frame", () => {
  it("squares the composer shell top corners when the dock frame holds a queued message", () => {
    const base = surfacesProps();
    renderInChatTile(
      <ChatLowerInteractionSurfaces
        {...base}
        queue={{
          ...base.queue,
          value: SAMPLE_QUEUE,
        }}
      />,
    );

    expect(composerShellClasses()).toContain("rounded-t-none");
  });

  it("keeps rounded composer shell top corners when the dock frame is empty", () => {
    renderSurfaces();

    expect(composerShellClasses()).not.toContain("rounded-t-none");
  });

  it("keeps rounded composer shell top corners when an escape hatch stands between the queued dock and composer", () => {
    const base = surfacesProps();
    renderInChatTile(
      <ChatLowerInteractionSurfaces
        {...base}
        queue={{
          ...base.queue,
          value: SAMPLE_QUEUE,
        }}
        interview={{
          ...base.interview,
          unanswerable: [{ blockId: "block-stuck", requestedAt: 100 }],
        }}
      />,
    );

    expect(composerShellClasses()).not.toContain("rounded-t-none");
  });

  it("squares the restored-draft composer shell top corners when the dock frame holds a queued message", () => {
    const base = surfacesProps();
    const tile = {
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      viewTabId: TAB_ID,
      tileInstanceId: "tile-1",
    };
    const binding: BoundRestoredChatDraft = {
      tile,
      hostId: HOST_ID,
      canRetain: () => true,
      mayConfirm: () => true,
      mayEdit: () => true,
    };

    renderInChatTile(
      <RestoredChatComposerOwner
        binding={binding}
        showPending
        liveRouteMatches
        livePresented
        maySettle
        liveReadOnly={false}
        composing={false}
      >
        <ComposerStartupTileContext value={tile}>
          <RestoredChatComposerSnapshot tile={tile} verdict="writable" />
          <ChatLowerInteractionSurfaces
            {...base}
            queue={{
              ...base.queue,
              value: SAMPLE_QUEUE,
            }}
          />
        </ComposerStartupTileContext>
      </RestoredChatComposerOwner>,
    );

    expect(composerShellClasses()).toContain("rounded-t-none");
  });
});
