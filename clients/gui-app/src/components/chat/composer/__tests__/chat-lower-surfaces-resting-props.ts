import { NO_PROVIDER_FALLBACK } from "@/components/chat/fallback/fallback-state";
import type { ChatLowerInteractionSurfacesProps } from "@/components/epic-canvas/renderers/chat-tile-lower-surfaces";
import { WORKSPACE_COMPOSER_READY } from "@/lib/composer/workspace-composer-availability";

/**
 * A chat's lower surface at rest: its snapshot read, its owner writing, no
 * turn, question, approval, queued message or background work.
 */
export function restingSurfaceProps(address: {
  readonly epicId: string;
  readonly viewTabId: string;
  readonly chatId: string;
  readonly hostId: string;
}): ChatLowerInteractionSurfacesProps {
  return {
    ...address,
    runtime: { snapshotLoaded: true },
    access: {
      isCopy: false,
      isViewer: false,
      canAct: true,
      readOnlyNotice: null,
      messageInput: true,
      sandboxesReadOnly: false,
      accessPending: false,
      onRetryAccess: undefined,
    },
    turn: {
      activeTurnStatus: null,
      stopDisabled: true,
      onStopTurn: () => null,
      steerCapable: false,
      steerProtocolSupported: true,
      autoPermissionModeProtocolSupported: null,
      ultracodeProtocolSupported: false,
      getDraftBlobBridgeSupported: () => false,
      getActiveTurnForSteer: () => null,
      getStopConfirmationTarget: () => ({
        turnId: null,
        revision: 0,
        connectionEpoch: 0,
      }),
    },
    interview: {
      pending: null,
      isBusy: false,
      unanswerable: [],
      unanswerableBusy: false,
      onAnswer: () => null,
      onSkip: () => null,
      highlightedBlockId: null,
    },
    composer: {
      sessionSettingsSeed: null,
      supplyFiles: () => null,
      fallbackSettingsSeed: null,
      nodeId: address.chatId,
      isActive: true,
      mentionRoots: [],
      runWorkingDirectory: null,
      fallbackToGlobalMentionRoots: false,
      currentEpicId: address.epicId,
      onSubmitMessage: () => true,
      onSideChat: () => false,
      onSettingsChange: null,
      workspaceControls: null,
      workspaceAvailability: WORKSPACE_COMPOSER_READY,
      onClone: () => undefined,
      onContinueOnTeamHosts: () => undefined,
    },
    providerFallback: NO_PROVIDER_FALLBACK,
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
      onEdit: () => undefined,
      onCancel: () => undefined,
      onAbortSteer: () => undefined,
      onCancelEdit: () => undefined,
      onStopBackgroundItem: () => null,
      onStopAllBackgroundItems: () => null,
      onStopBackgroundSession: () => null,
      onReorder: () => undefined,
      onLegacyResume: null,
      onSteerNow: () => undefined,
    },
    todo: null,
    codexGoal: null,
    restoreContext: {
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
    },
    backgroundItems: undefined,
    backgroundStopPendingTaskIds: new Set(),
    backgroundStopAllPending: false,
    backgroundSessionStopPending: false,
    onBackgroundItemClick: () => undefined,
    subagentView: null,
  };
}
