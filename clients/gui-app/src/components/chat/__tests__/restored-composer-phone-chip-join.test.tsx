import "../../../../__tests__/test-browser-apis";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { domAnimation, LazyMotion } from "motion/react";
import { TooltipProvider } from "@/components/ui/tooltip";
import { WithTestQueryClient } from "@/__tests__/with-test-query-client";
import { NO_PROVIDER_FALLBACK } from "@/components/chat/fallback/fallback-state";
import {
  RestoredChatComposerOwner,
  RestoredChatComposerSnapshot,
} from "@/components/chat/composer/restored-chat-composer";
import { ComposerStartupTileContext } from "@/components/chat/composer/composer-startup-text-context";
import { ComposerShell } from "@/components/home/composer/composer-shell";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import {
  ChatLowerInteractionSurfaces,
  type ChatLowerInteractionSurfacesProps,
} from "@/components/epic-canvas/renderers/chat-tile-lower-surfaces";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  SAMPLE_BACKGROUND_ITEMS,
  SAMPLE_NO_PENDING_STOPS,
  SAMPLE_RESTORE,
  SAMPLE_TODO,
  sampleNoop,
} from "@/components/sample-workspace/sample-workspace-scene";
import type { BoundRestoredChatDraft } from "@/lib/composer/restored-chat-draft";
import { WORKSPACE_COMPOSER_READY } from "@/lib/composer/workspace-composer-availability";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import { useChatDockOpenStore } from "@/stores/chats/chat-dock-open-store";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";

vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: () => true,
}));

vi.mock("@/components/chat/composer/chat-composer", () => ({
  ChatComposer: () => (
    <ComposerShell
      pickerStore={createComposerPickerStore()}
      onDragOver={() => undefined}
      onDrop={() => undefined}
      onDragEnter={() => undefined}
      onDragLeave={() => undefined}
      dragOverlayVariant={null}
      utilityRail={null}
      attachmentsStrip={null}
      editor={<div data-testid="restored-composer-editor" />}
      toolbar={<div />}
      expansion={null}
    />
  ),
}));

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

const EPIC_ID = "epic-restored-phone-chip";
const CHAT_ID = "chat-restored-phone-chip";
const HOST_ID = "host-restored-phone-chip";

function classTokens(element: Element): ReadonlyArray<string> {
  return (element.getAttribute("class") ?? "").split(/\s+/).filter(Boolean);
}

function surfaceProps(): ChatLowerInteractionSurfacesProps {
  return {
    epicId: EPIC_ID,
    viewTabId: "tab-1",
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
      accessPending: false,
      onRetryAccess: undefined,
    },
    turn: {
      activeTurnStatus: null,
      steerCapable: false,
      steerProtocolSupported: false,
      autoPermissionModeProtocolSupported: null,
      ultracodeProtocolSupported: false,
      getDraftBlobBridgeSupported: () => false,
      getActiveTurnForSteer: () => null,
      getStopConfirmationTarget: () => ({
        turnId: "turn-1",
        revision: 1,
        connectionEpoch: 1,
      }),
      stopDisabled: false,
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
      onFileEditDecision: sampleNoop,
      onApprovalDecision: sampleNoop,
      highlightedApprovalId: null,
      ruleDraftWorkspace: { remote: null, branch: null },
      onOpenSettings: sampleNoop,
    },
    queue: {
      editingItem: null,
      editingItemId: null,
      editChangesWorkspace: false,
      editFoldersBlocked: false,
      value: { status: "idle", items: [] },
      onEdit: sampleNoop,
      onCancel: sampleNoop,
      onAbortSteer: sampleNoop,
      onCancelEdit: sampleNoop,
      onStopBackgroundItem: () => null,
      onStopAllBackgroundItems: () => null,
      onStopBackgroundSession: () => null,
      onReorder: sampleNoop,
      onLegacyResume: null,
      onSteerNow: sampleNoop,
    },
    composer: {
      sessionSettingsSeed: null,
      supplyFiles: () => null,
      fallbackSettingsSeed: null,
      nodeId: CHAT_ID,
      isActive: true,
      mentionRoots: [],
      runWorkingDirectory: null,
      fallbackToGlobalMentionRoots: false,
      currentEpicId: EPIC_ID,
      onSubmitMessage: () => false,
      onSideChat: () => false,
      onSettingsChange: null,
      workspaceControls: null,
      workspaceAvailability: WORKSPACE_COMPOSER_READY,
      onClone: sampleNoop,
      onContinueOnTeamHosts: sampleNoop,
    },
    todo: SAMPLE_TODO,
    codexGoal: null,
    restoreContext: SAMPLE_RESTORE,
    providerFallback: NO_PROVIDER_FALLBACK,
    backgroundItems: SAMPLE_BACKGROUND_ITEMS,
    backgroundStopPendingTaskIds: SAMPLE_NO_PENDING_STOPS,
    backgroundStopAllPending: false,
    backgroundSessionStopPending: false,
    onBackgroundItemClick: sampleNoop,
    subagentView: null,
  };
}

describe("restored draft composer under the phone's single chip", () => {
  beforeEach(() => {
    useLayoutStore.getState().applyPreset("compact");
  });

  afterEach(() => {
    cleanup();
    coolAllEpics();
    useChatDockOpenStore.setState({ openByChat: new Map() });
    useLayoutStore.getState().replaceAll(DEFAULT_LAYOUT_SNAPSHOT);
  });

  it("squares only the end corner of a restored draft's composer under the one phone chip", () => {
    warmEpic(EPIC_ID, [
      chatProjection(CHAT_ID, {
        title: "Restored phone chat",
        chatKind: "bot",
        hostId: HOST_ID,
      }),
    ]);
    const session = __getOpenEpicRegistryForTests().peek(EPIC_ID) ?? null;
    const tile = {
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      viewTabId: "tab-1",
      tileInstanceId: "tile-1",
    };
    const binding: BoundRestoredChatDraft = {
      tile,
      hostId: HOST_ID,
      canRetain: () => true,
      mayConfirm: () => true,
      mayEdit: () => true,
    };

    render(
      <WithTestQueryClient>
        <LazyMotion features={domAnimation}>
          <TooltipProvider delayDuration={0}>
            <EpicSessionContext value={session}>
              <TabHostProvider hostId={HOST_ID}>
                <CourierSkinContext value>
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
                      <RestoredChatComposerSnapshot
                        tile={tile}
                        verdict="writable"
                      />
                      <ChatLowerInteractionSurfaces {...surfaceProps()} />
                    </ComposerStartupTileContext>
                  </RestoredChatComposerOwner>
                </CourierSkinContext>
              </TabHostProvider>
            </EpicSessionContext>
          </TooltipProvider>
        </LazyMotion>
      </WithTestQueryClient>,
    );

    const strip = screen.getByTestId("chat-dock-compact-strip");
    const chips = strip.querySelectorAll("button[data-chat-dock-chip]");
    expect(chips).toHaveLength(1);
    expect(
      strip
        .querySelector("[data-dock-phone-chip]")
        ?.getAttribute("data-dock-phone-chip"),
    ).toBe("filesChanged");

    const restoredDock = document.querySelector(
      "[data-restored-chat-composer]",
    );
    expect(restoredDock).not.toBeNull();
    const shell = restoredDock?.querySelector("[data-composer-shell]");
    if (!(shell instanceof HTMLElement)) {
      throw new Error("expected [data-composer-shell] inside restored dock");
    }
    const tokens = classTokens(shell);
    expect(tokens).toContain("rounded-se-none");
    expect(tokens).not.toContain("rounded-t-none");
  });
});
