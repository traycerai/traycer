import {
  HOST_OWNER_CHANGED_MESSAGE,
  hostOwnerChanged,
  pressedHost,
  pressedHostOwner,
  type PressedHost,
  type HostOwnerRead,
} from "@/lib/host/host-owner";
import { heldBackForNewOwner } from "@/lib/host/host-owner-notice";
import {
  currentLandingDeadline,
  holdReservedChat,
  phoneLandingPress,
} from "@/lib/composer/phone-stop-hold";
import { stillReadyAfterCapture } from "@/stores/composer/composer-toolbar-store";
import { sessionObjectUrl } from "@/lib/composer/landing-image-store";
import { toast } from "sonner";
import { useCourierChatSkin } from "@/components/courier/use-courier-chat";
import { withChatLock } from "./chat-operation-lock";
import { useChatTargetAttachment } from "@/hooks/epic/use-chat-target-attachment";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { traycerProfileIdForAccount } from "@traycer/protocol/host/traycer-account-profile";
import { CHAT_SETTINGS_OVERRIDE_MASK_KEYS } from "@traycer/protocol/host/epic/unary-schemas";
import type {
  WorktreeBindingWorkspaceMode,
  WorktreeIntent,
} from "@traycer/protocol/host/worktree-schemas";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { CHAT_FORK_NEEDS_UPDATE_WORD } from "@/components/chat/chat-fork-target";
import {
  appendBlocks,
  buildQuoteBlockquote,
  type QuoteTextSnapshot,
} from "@/components/chat/quote/append-quote-to-draft";
import { CourierThreadDraftMessage } from "@/components/courier/courier-thread-draft-message";
import { AttachmentStrip } from "@/components/chat/composer/attachments/attachment-strip";
import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import { useComposerPickerItems } from "@/components/chat/composer/picker/use-composer-picker-items";
import {
  CHAT_EDITOR_CLASS,
  CHAT_PLACEHOLDER,
} from "@/components/chat/composer/composer-frame";
import {
  NARROW_BOT_PLACEHOLDER,
  NARROW_THREAD_PLACEHOLDER,
} from "@/components/courier/use-courier-chat";
import { ChatDraftFrame } from "@/components/epic-canvas/renderers/chat-draft-frame";
import {
  enqueueFollowUp,
  useOpeningPress,
  type OpeningChat,
} from "@/components/epic-canvas/renderers/chat-tile-opening";
import { OpeningWorkspaceControls } from "@/components/epic-canvas/renderers/chat-tile-opening-body";
import { ChatSandboxFooter } from "@/components/chat/chat-sandbox-footer";
import { chatSandboxStateLine } from "@/components/epic-canvas/renderers/chat-sandbox-state-line";
import {
  useDraftSandbox,
  type DraftSandbox,
} from "@/components/epic-canvas/renderers/use-draft-sandbox";
import type { ChatSandboxLine } from "@/lib/sandboxes/chat-sandbox-state";
import { NewBotTabHostNotice } from "@/components/epic-canvas/renderers/new-bot-tab-host-notice";
import { useChatDraftPrestart } from "@/components/epic-canvas/renderers/use-chat-draft-prestart";
import { useEpicViewTabId } from "@/components/epic-canvas/view-tab-context";
import { useTabHostId } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { OpeningContextUsage } from "@/components/chat/context-usage-chip";
import { OpeningBotBoxContext } from "@/components/layout/voice/composer-call-context";
import { useHostRunsOlderTraycer } from "@/lib/bots-in-tasks/older-computer";
import { ComposerBody } from "@/components/home/composer/composer-body";
import type { HostWorkspaceControlsHostScope } from "@/components/home/host-workspace-selector/host-workspace-controls-scope";
import { ActiveHostWorkspaceControls } from "@/components/home/host-workspace-selector/host-workspace-selector";
import { useComposerDictation } from "@/hooks/composer/use-composer-dictation";
import { useTypedPathsReach } from "@/hooks/composer/use-typed-paths-reach";
import { useKeptRunSettings } from "@/hooks/composer/use-kept-run-settings";
import {
  mentionRootsFromWorktreeIntent,
  useWorkspaceMentionRoots,
} from "@/hooks/composer/use-workspace-mention-roots";
import { useUltracodeCarrierSupported } from "@/components/home/data/model-ultracode";
import { useComposerToolbarStore } from "@/components/home/hooks/use-composer-toolbar-store";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import {
  findHostOption,
  type HostScopeOption,
} from "@/components/settings/host-scope/host-scope-model";
import { Button } from "@/components/ui/button";
import { useChatRunSettings } from "@/hooks/chats/use-chat-run-settings-query";
import { invalidateEpicChatRecords } from "@/hooks/chats/use-epic-chat-records";
import {
  useComposerHashPaste,
  useComposerFileRoute,
  type ComposerFileRoute,
  composerAttachmentsHoldSend,
  isAttachmentIngestPending,
} from "@/hooks/composer/use-composer-paste";
import { useComposerPendingImageIngest } from "@/hooks/composer/use-composer-pending-image-ingest";
import {
  forgetAskedSend,
  hasPendingDictation,
  useSendOnceReady,
} from "@/hooks/composer/use-send-once-ready";
import { base64ToBytes } from "@/lib/composer/image-base64";
import type { ScopedImageBytesFetcher } from "@/lib/attachments/image-blob-cache";
import { readHostOwner } from "@/lib/host/host-owner";
import { sendsAsQueueOwner } from "@/lib/auth/queued-write-owner";
import { readFileBytes } from "@/lib/composer/file-attachment-upload";
import { sendableContent, suppliedOrTold } from "@/lib/composer/message-files";
import {
  useSupplyMessageFiles,
  type SupplyFilesInput,
} from "@/hooks/composer/use-supply-message-files";
import { reinlineRefusedSendContent } from "@/lib/drafts/draft-image-retry-content";
import { openLocalStoreRepair } from "@/stores/local-store/local-store-repair-store";
import { reportableErrorToast } from "@/lib/reportable-error-toast";
import { v4 as uuidv4 } from "uuid";
import { appLogger, describeLogError } from "@/lib/logger";
import { ComposerCompositionContext } from "@/components/chat/composer/composer-composition";
import { NO_LOCAL_SLASH_COMMANDS } from "@/hooks/composer/use-slash-commands";
import { useDraftsPutFileBlob } from "@/hooks/drafts/use-drafts-put-file-blob-mutation";
import { useEpicSendChatDraft } from "@/hooks/epic/use-epic-chat-mutations";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import type { AgentSkillsScope } from "@/hooks/harnesses/use-agent-skills-query";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useHostDirectoryListQuery } from "@/hooks/host/use-host-directory-list-query";
import { useHostNegotiatedMethodVersions } from "@/hooks/host/use-host-negotiated-method-version";
import {
  draftHostHold,
  useFollowNewBotHost,
  useNewBotTabHost,
  type NewBotTabHost,
} from "@/hooks/host/use-new-bot-tab-host";
import {
  useNewBotHostUnavailable,
  usePoolComputerUnavailable,
} from "@/hooks/host/use-pool-computer-unavailable";
import { useComposerPackGate } from "@/components/home/hooks/use-composer-pack-gate";
import { NewBotNotice } from "@/components/epic-canvas/sidebar/new-bot-pack-failure";
import {
  ACCOUNTS_LOADING_HINT,
  useSignedOutTerminalDefaultAccount,
} from "@/hooks/providers/use-signed-out-terminal-default-account";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { useNamesTraycerAccounts } from "@/hooks/traycer-accounts/use-traycer-accounts";
import { useEpicStore } from "@/hooks/use-epic-store";
import {
  useWritePress,
  writePressEnded,
  type WritePress,
} from "@/hooks/use-write-press";
import { useWriteSlot } from "@/hooks/use-write-slot";
import {
  useResolvedWorkspaceFolders,
  type WorkspaceFoldersSource,
} from "@/hooks/workspace/use-resolved-workspace-folders-query";
import {
  latestCreatedConversationOwner,
  latestCreatedConversationOwnerForHost,
  useLatestConversationWorkspaceSeed,
} from "@/hooks/worktree/use-latest-conversation-workspace-seed";
import { useWorktreeGetBinding } from "@/hooks/worktree/use-worktree-get-binding-query";
import { useWorktreeListBindingsForEpicForClient } from "@/hooks/worktree/use-worktree-list-bindings-for-epic-query";
import {
  canRecoverChatDraft,
  firstMessageContent,
  FirstSendValidationError,
  recoverChatDraft,
  sendChatDraft,
  type PendingLocalDraftEdit,
} from "@/lib/bots-in-tasks/first-send";
import {
  useNeedsUpdateToStartNotice,
  useOlderTraycerHostIds,
} from "@/lib/bots-in-tasks/older-computer";
import {
  finishClosedDraft,
  finishSentDraft,
  handOverLaterText,
  textToHandOver,
} from "@/lib/bots-in-tasks/finish-closed-draft";
import {
  EMPTY_BOX,
  forgetSentText,
  handedOver,
  laterEdit,
  laterText,
  laterTextAfterRemoval,
  laterTextReader,
  laterTextToSave,
  noteSavedText,
  openedText,
  restoredText,
  restoreSentText,
  sentBoxText,
  sentRevision,
  takeSentText,
  withUnsentLaterText,
  writeLaterText,
} from "@/lib/bots-in-tasks/sent-draft-box";
import { retireSentDraftAfterTurn } from "@/lib/bots-in-tasks/retire-sent-draft";
import { placesThreads } from "@/lib/bots-in-tasks/start-thread";
import { makeChatOpenTileRef } from "@/lib/chats/chat-open-tile-ref";
import { beginPendingChatCreation } from "@/lib/chats/pending-chat-creations";
import {
  buildChatRunSettings,
  chatRunSettingsSeedKey,
} from "@/lib/composer/chat-run-settings";
import { contentIsSubmittable } from "@/lib/composer/composer-content";
import {
  fallbackSeedSource,
  type ComposerSeedSource,
} from "@/lib/composer/composer-seed-source";
import {
  containsFileAttachments,
  containsPendingFileAttachment,
} from "@/lib/composer/file-attachments";
import { isEmptyLandingDraftContent } from "@/lib/composer/landing-draft-empty";
import { capturedTaskPin } from "@/lib/composer/new-bot-pick";
import { toastRepointedStagingReset } from "@/lib/composer/repointed-staging-toast";
import { buildSubmittedChatJSONContent } from "@/lib/composer/tiptap-json-content";
import {
  CHECKING_WORKSPACE_FOLDER_HINT,
  WORKSPACE_COMPOSER_READY,
  WORKSPACE_COMPOSER_RESOLUTION_ERROR,
  deriveFolderlessAllowedWorkspaceAvailability,
  workspaceComposerCanStart,
  type WorkspaceComposerAvailability,
} from "@/lib/composer/workspace-composer-availability";
import { displayTitle } from "@/lib/display-title";
import type { HostRpcRegistry } from "@/lib/host";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import {
  applyAccountWrite,
  captureAccountWriteLifetime,
  type AccountWriteLifetime,
} from "@/lib/persist/preference-storage";
import { hostQueryKeys } from "@/lib/query-keys";
import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { shouldDeferWorktreeProvisioning } from "@/lib/worktree/defer-worktree-provisioning";
import { effectiveWorktreeIntent } from "@/lib/worktree/effective-worktree-intent";
import {
  buildForkWorkspaceSeed,
  type ForkWorkspaceSeed,
} from "@/lib/worktree/fork-workspace-seed";
import {
  armEpicCreateSeedHoldTimer,
  clearEpicCreateSeedPending,
  invalidateBindingListingsExceptHeld,
  markEpicCreateSeedPending,
} from "@/lib/worktree/pending-epic-create-seeds";
import { buildOptimisticWorkspaceBindingRows } from "@/lib/worktree/optimistic-binding-rows";
import { readSeededLaunchWorkspace } from "@/lib/worktree/seeded-launch-worktree-intent";
import { deriveWorkspaceMode } from "@/lib/worktree/workspace-mode";
import { useRunnerHost } from "@/providers/use-runner-host";
import { traycerAccountLabel } from "@/lib/traycer-accounts/traycer-accounts";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  selectComposerDraft,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { useSandboxDefaultAgent } from "@/hooks/sandboxes/use-sandbox-default-agent";
import { recordAccountLastPick } from "@/stores/composer/account-last-pick-store";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import {
  launchSettingsPending,
  payerShownByDefault,
  runHistoryOverride,
  showsAnotherPick,
  withoutDefaultAccount,
  type ComposerToolbarStore,
  type ComposerToolbarStoreState,
} from "@/stores/composer/composer-toolbar-store";
import { recordModelStandIn } from "@/stores/composer/model-stand-in-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import type { ChatDraftTileRef } from "@/stores/epics/canvas/types";
import {
  openingStopFor,
  requestDraftStop,
  releaseDraftStop,
  closeSentDraft,
  markSentDraftDelivered,
  showSentDraft,
  selectInitialChatHandoff,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";
import {
  emptyLandingDraftWorkspaceSnapshot,
  type LandingDraftWorkspaceSnapshot,
} from "@/stores/home/landing-draft-store";
import {
  announceSurfaceHostPick,
  newBotSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import {
  endHandOverTurn,
  takeHandOverTurn,
} from "@/lib/bots-in-tasks/hand-over-turn";
import { isWebApp } from "@/lib/mobile-app";
import {
  adoptReleasedChatDraft,
  awaitsHandOver,
  knownUnsentDraft,
  changeChatDraft,
  choosesPlace,
  editChatDraft,
  editedDraft,
  readChatDraft,
  picksTraycerPayer,
  sentTraycerPayer,
  recordDraftPick,
  saveChatDraftLater,
  setChatDraftChatId,
  setChatDraftHost,
  setChatDraftWorkspace,
  useChatDrafts,
  type ChatDraft,
  type DraftHostChooser,
} from "@/stores/task-bots/chat-draft-store";
import {
  selectWorkspaceFoldersBucket,
  useWorkspaceFoldersStore,
} from "@/stores/workspace/workspace-folders-store";
import { useSeededWorkspaceSnapshotStore } from "@/stores/worktree/seeded-workspace-snapshot-store";
import { useWorktreeIntentMemoryStore } from "@/stores/worktree/worktree-intent-memory-store";
import {
  readStagedWorktreeIntent,
  anyHostHasStagedWorktreeIntent,
  useWorktreeIntentStagingStore,
  worktreeStagingKeyString,
  type WorktreeStagingKey,
} from "@/stores/worktree/worktree-intent-staging-store";

const EMPTY_STRINGS: ReadonlyArray<string> = [];
const THREAD_FOLDERS_NEED_UPDATE_HINT =
  "Update Traycer on this computer to start a thread in other folders than its bot's.";
const LOADING_MODELS_HINT = "Loading models…";
/** What a thread's picker holds until its bot's folders are read. */
const UNREAD_BOT_WORKSPACE = emptyLandingDraftWorkspaceSnapshot();
const EMPTY_WORKSPACE_SOURCE: WorkspaceFoldersSource = {
  folders: EMPTY_STRINGS,
  folderInfoByPath: {},
};

/** A retry's first attempt may have gone out, so it is still unconfirmed. */
function heldBackProblem(draft: ChatDraft): string {
  return draft.submission === null
    ? HOST_OWNER_CHANGED_MESSAGE
    : "Couldn't confirm the send. Try again.";
}

function draftStagingKey(
  hostId: string,
  epicId: string,
  draftId: string,
): WorktreeStagingKey {
  return {
    surface: "owner",
    hostId,
    epicId,
    ownerKind: "chat",
    ownerId: draftId,
  };
}

interface TileProps {
  node: ChatDraftTileRef;
  epicId: string;
  isActive: boolean;
}

export function ChatDraftTile(props: TileProps) {
  const userId = useAuthStore((s) => s.profile?.userId);
  const hostId = useTabHostId();
  const { id } = props.node;
  const draft = useChatDrafts((s) => s.get(id));
  const showsSent = useInitialChatHandoffStore((s) => s.sentDrafts.has(id));
  const [problem, setProblem] = useState<"missing" | "unreadable" | null>(null);
  const [opened, setOpened] = useState(false);
  const load = useCallback(() => {
    if (!userId) return;
    void readChatDraft(userId, id)
      .then((value) => {
        setProblem(value ? null : "missing");
        setOpened(value !== undefined);
      })
      .catch(() => setProblem("unreadable"));
  }, [id, userId]);
  // Another browser tab can clear the drafts this one shows.
  const cleared = isWebApp() && opened && draft === undefined;
  useEffect(load, [load]);
  if (
    !draft ||
    draft.userId !== userId ||
    (draft.fork !== null && draft.hostId !== hostId) ||
    draft.epicId !== props.epicId
  ) {
    return (
      <div className="p-4">
        <UnopenedDraft problem={cleared ? "missing" : problem} retry={load} />
      </div>
    );
  }
  const { destination } = draft;
  // The first message this window just sent stays drawn until the tab turns
  // into the chat that has it.
  if (destination === null || (showsSent && destination === draft.chatId)) {
    return draft.thread === null && draft.fork === null ? (
      <NewBotDraftEditor key={draft.id} draft={draft} active={props.isActive} />
    ) : (
      <DraftEditor
        key={draft.id}
        draft={draft}
        active={props.isActive}
        rule={null}
      />
    );
  }
  return <ConfirmedDraft draft={draft} chatId={destination} />;
}

function UnopenedDraft({
  problem,
  retry,
}: {
  problem: "missing" | "unreadable" | null;
  retry: () => void;
}) {
  if (problem === "missing")
    return "This draft is no longer saved on this device. Close this tab.";
  if (problem === "unreadable")
    return (
      <>
        Couldn't open this draft. <Button onClick={retry}>Retry</Button>
      </>
    );
  return "Opening draft…";
}

/** Replacing this editor aborts its paste. Let the picture land and the
 * opening queue take any waiting Enter before moving the box's text. */
function sentDraftAdoption(
  draft: ChatDraft,
  preparingPicture: boolean,
  sendingFollowUps: number,
): ReactNode {
  if (draft.destination === null || preparingPicture || sendingFollowUps > 0)
    return null;
  return <SentDraftAdoption draft={draft} chatId={draft.destination} />;
}

/** Turns a sent draft's tab into its chat, or stops drawing it as sent when it cannot. */
function SentDraftAdoption(props: {
  readonly draft: ChatDraft;
  readonly chatId: string;
}): null {
  const { draft } = props;
  const { row, adoptable } = useDraftAdoption(props);
  const stuck = row !== null && !adoptable;
  useEffect(() => {
    if (stuck) closeSentDraft(draft.id);
  }, [draft.id, stuck]);
  return null;
}

/** Moves the tab to the chat its message reached, once that chat's row is here. */
function useDraftAdoption({
  draft,
  chatId,
}: {
  readonly draft: ChatDraft;
  readonly chatId: string;
}) {
  // An image paste may start while adoption reads the saved draft.
  const mounted = useRef(true);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const queryClient = useQueryClient();
  const sessionHostId = useEpicSessionHostId();
  const row = useEpicStore((s) =>
    Object.hasOwn(s.chats.byId, chatId) ? s.chats.byId[chatId] : null,
  );
  const refresh = useCallback(() => {
    invalidateEpicChatRecords(queryClient, draft.hostId);
    if (sessionHostId !== null && sessionHostId !== draft.hostId) {
      invalidateEpicChatRecords(queryClient, sessionHostId);
    }
    invalidateBindingListingsExceptHeld(queryClient, draft.hostId);
  }, [draft.hostId, queryClient, sessionHostId]);
  useEffect(refresh, [refresh]);
  useEffect(() => {
    if (
      draft.thread !== null ||
      draft.issue !== null ||
      row !== null ||
      draft.submission === null ||
      useAuthStore.getState().profile?.userId !== draft.userId
    )
      return;
    const { request } = draft.submission;
    beginPendingChatCreation(draft.epicId, {
      chatId,
      hostId: draft.hostId,
      parentChatId: null,
      title: request.title,
      ownerUserId: draft.userId,
      harnessId:
        request.initialMessage?.settings?.harnessId ??
        request.settings?.harnessId,
    });
  }, [chatId, draft, row]);
  const adoptable =
    row !== null &&
    row.ownedByViewer &&
    row.hostId === draft.hostId &&
    row.archivedAt === null &&
    !row.pendingMove;
  useEffect(() => {
    if (
      draft.issue !== null ||
      row === null ||
      !adoptable ||
      useAuthStore.getState().profile?.userId !== draft.userId
    )
      return;
    void adoptChat({
      stillMounted: () => mounted.current,
      draft,
      chatId,
      title: row.title,
      ownerUserId: row.userId,
      sessionHostId,
    });
  }, [adoptable, row, chatId, draft, sessionHostId]);
  return { row, adoptable, refresh };
}

function ConfirmedDraft(props: { draft: ChatDraft; chatId: string }) {
  const { draft } = props;
  const { adoptable, refresh } = useDraftAdoption(props);
  if (draft.issue?.code === "unsent" && adoptable) {
    return <UnsentEdit draft={draft} />;
  }
  return (
    <div className="p-4">
      {draft.issue?.message ?? "Opening conversation…"}{" "}
      <Button onClick={refresh}>Refresh</Button>
    </div>
  );
}

interface LocalDraftSync {
  readonly flush: () => Promise<void>;
  readonly readPendingEdit: () => PendingLocalDraftEdit | null;
}

function hasPendingRecovery(draft: ChatDraft): boolean {
  return (
    draft.transfer !== null ||
    (draft.destination !== null && draft.issue?.code === "unsent")
  );
}

function useDestinationComposerEmpty(
  address: ChatDraftAddress | null,
): boolean {
  return useComposerDraftStore((s) => {
    if (!address) return false;
    const prior = selectComposerDraft(s.drafts, address);
    return (
      prior === undefined ||
      (prior.draftId === null &&
        prior.browserAnnotations.length === 0 &&
        isEmptyLandingDraftContent(prior.content))
    );
  });
}

function useTransferTargetReady(draft: ChatDraft): boolean {
  const transferEpicId = draft.transfer?.epicId ?? null;
  const transferChatId = draft.transfer?.chatId ?? null;
  const { userId, hostId } = draft;
  const subscribe = useCallback(
    (listener: () => void): (() => void) => {
      if (transferEpicId === null) return () => undefined;
      const registry = getOpenEpicRegistry();
      let unsubscribeStore: (() => void) | null = null;
      const bindStore = () => {
        unsubscribeStore?.();
        const handle = registry.peek(transferEpicId);
        unsubscribeStore = handle ? handle.store.subscribe(listener) : null;
      };
      bindStore();
      const unsubscribeRegistry = registry.subscribe(() => {
        bindStore();
        listener();
      });
      const unsubscribeAuth = useAuthStore.subscribe(listener);
      return () => {
        unsubscribeAuth();
        unsubscribeRegistry();
        unsubscribeStore?.();
      };
    },
    [transferEpicId],
  );
  const getSnapshot = useCallback((): boolean => {
    if (transferEpicId === null || transferChatId === null) return false;
    return canRecoverChatDraft(
      { userId, hostId },
      { epicId: transferEpicId, chatId: transferChatId },
    );
  }, [hostId, transferChatId, transferEpicId, userId]);
  return useSyncExternalStore(subscribe, getSnapshot, () => false);
}

function useRecoverDraft(draft: ChatDraft, localSync: LocalDraftSync | null) {
  const { take, holder } = useWriteSlot<"move">();
  const draftRef = useRef(draft);
  const localSyncRef = useRef(localSync);
  const activeRevisionRef = useRef<number | null>(null);
  const queuedRetryRef = useRef(false);
  const mountedRef = useRef(true);
  useLayoutEffect(() => {
    draftRef.current = draft;
    localSyncRef.current = localSync;
  });
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const move = useCallback(
    function runMove() {
      const targetDraft =
        useChatDrafts.getState().get(draftRef.current.id) ?? draftRef.current;
      const release = take("move");
      if (!release) {
        if (
          activeRevisionRef.current !== null &&
          targetDraft.revision !== activeRevisionRef.current
        ) {
          queuedRetryRef.current = true;
        }
        return;
      }
      const movedRevision = targetDraft.revision;
      activeRevisionRef.current = movedRevision;
      queuedRetryRef.current = false;
      const sync = localSyncRef.current;
      void recoverChatDraft(targetDraft, {
        flushLocalDraft: sync ? sync.flush : null,
        readPendingEdit: sync ? sync.readPendingEdit : null,
      }).finally(() => {
        activeRevisionRef.current = null;
        release();
        if (!mountedRef.current) return;
        const latest =
          useChatDrafts.getState().get(draftRef.current.id) ?? draftRef.current;
        const shouldRetry =
          (queuedRetryRef.current || latest.revision !== movedRevision) &&
          hasPendingRecovery(latest);
        queuedRetryRef.current = false;
        if (shouldRetry) runMove();
      });
    },
    [take],
  );
  return { move, holder };
}

function usePendingTransfer(draft: ChatDraft, localSync: LocalDraftSync) {
  const queryClient = useQueryClient();
  const transfer = draft.transfer;
  const transferEpicId = transfer?.epicId ?? null;
  const transferChatId = transfer?.chatId ?? null;
  const { move, holder } = useRecoverDraft(draft, localSync);
  const targetReady = useTransferTargetReady(draft);
  const destinationEmpty = useDestinationComposerEmpty(transfer);
  const eligible = targetReady && destinationEmpty;
  const eligibleRevision = eligible ? draft.revision : -1;
  useEffect(() => {
    if (transferEpicId === null || transferChatId === null) return;
    invalidateEpicChatRecords(queryClient, draft.hostId);
  }, [draft.hostId, queryClient, transferChatId, transferEpicId]);
  useEffect(() => {
    if (!eligible || transferEpicId === null || transferChatId === null) return;
    move();
  }, [eligible, eligibleRevision, move, transferChatId, transferEpicId]);
  return { move, holder };
}

function UnsentEdit({ draft }: { draft: ChatDraft }) {
  const { move, holder } = useRecoverDraft(draft, null);
  const destinationEmpty = useDestinationComposerEmpty(
    draft.destination
      ? { epicId: draft.epicId, chatId: draft.destination }
      : null,
  );
  // On the website the edit goes after what the box holds.
  const eligible = isWebApp() || destinationEmpty;
  const eligibleRevision = eligible ? draft.revision : -1;
  useEffect(() => {
    if (!eligible) return;
    move();
  }, [eligible, eligibleRevision, move]);
  return (
    <div className="p-4">
      {draft.issue?.message}{" "}
      <Button disabled={holder !== null} onClick={move}>
        {holder !== null ? (
          <AgentSpinningDots
            className={undefined}
            testId={undefined}
            variant={undefined}
          />
        ) : null}
        Retry moving edit
      </Button>
    </div>
  );
}

function hasDraftTile(draft: ChatDraft): boolean {
  const canvasStore = useEpicCanvasStore.getState();
  for (const [tabId, canvas] of Object.entries(canvasStore.canvasByTabId)) {
    if (!canvas || canvasStore.tabsById[tabId]?.epicId !== draft.epicId)
      continue;
    for (const pane of collectPanes(canvas.root)) {
      for (const instanceId of pane.tabInstanceIds) {
        if (canvas.tilesByInstanceId[instanceId]?.id === draft.id) return true;
      }
    }
  }
  return false;
}

interface AdoptChatInput {
  readonly stillMounted: () => boolean;
  readonly draft: ChatDraft;
  readonly chatId: string;
  readonly title: string;
  readonly ownerUserId: string | null;
  readonly sessionHostId: string | null;
}

function stillOwnsDraft(input: AdoptChatInput, current: ChatDraft): boolean {
  return (
    input.stillMounted() &&
    hasDraftTile(input.draft) &&
    current.destination === input.chatId &&
    useAuthStore.getState().profile?.userId === input.draft.userId
  );
}

function canFollowSendingTab(current: ChatDraft): boolean {
  return (
    isWebApp() &&
    sentBoxText(current.id) === null &&
    awaitsHandOver(current) &&
    // An upload needs the draft's tab.
    !containsFileAttachments(current.later ?? EMPTY_BOX)
  );
}

/**
 * Turns the draft's tabs into its chat and gives the chat's box what was typed
 * after Send. All of it happens in the step that removes the draft, so nothing
 * can be typed or attached in between. A browser tab that did not send only
 * turns into the chat, whose box follows the one of the tab that did.
 */
async function adoptChat(input: AdoptChatInput): Promise<void> {
  const { draft, chatId } = input;
  if (!hasDraftTile(draft)) return;
  const adoption = { handled: false, adopted: false };
  const remaining = await changeChatDraft(draft, {
    includingMissing(saved) {
      const current = saved ?? draft;
      if (!stillOwnsDraft(input, current)) return saved ?? null;
      // Unmounting the box may have saved an unsent edit since render.
      if (saved !== undefined && canFollowSendingTab(saved)) {
        openChatInDraftTabs(input);
        adoption.adopted = true;
        return saved;
      }
      const later =
        saved === undefined
          ? laterTextAfterRemoval(draft, laterText(draft.id))
          : textToHandOver(saved);
      adoption.handled = true;
      if (
        current.issue === null &&
        current.revision === draft.revision &&
        (later === null || handOverLaterText(draft, chatId, later))
      ) {
        openChatInDraftTabs(input);
        if (!isWebApp() || saved === undefined) return null;
        adoption.adopted = true;
        // Keep the draft until the new chat's box has been saved.
        return { ...saved, later: handedOver(draft.id)?.text ?? null };
      }
      closeSentDraft(draft.id);
      return later === null
        ? current
        : editedDraft(current, {
            ...withUnsentLaterText(draft, current, later),
            later: null,
            selection: null,
          });
    },
  });
  if (adoption.adopted && remaining !== undefined) {
    await finishSentDraft(remaining);
    return;
  }
  if (adoption.handled) forgetSentText(draft.id);
  if (remaining !== undefined && remaining.issue !== null)
    endHandOverTurn(draft.id);
}

/** Puts the chat in place of every tab that shows the draft. */
function openChatInDraftTabs(input: AdoptChatInput): void {
  const { draft, chatId, title, ownerUserId, sessionHostId } = input;
  // A fork's chat opens on its source's messages, not on this one alone.
  if (draft.fork !== null) closeSentDraft(draft.id);
  const canvasStore = useEpicCanvasStore.getState();
  for (const [tabId, canvas] of Object.entries(canvasStore.canvasByTabId)) {
    if (!canvas || canvasStore.tabsById[tabId]?.epicId !== draft.epicId)
      continue;
    for (const pane of collectPanes(canvas.root)) {
      for (const instanceId of pane.tabInstanceIds) {
        if (canvas.tilesByInstanceId[instanceId]?.id !== draft.id) continue;
        const live = makeChatOpenTileRef({
          taskId: draft.epicId,
          chatId,
          name: displayTitle(title, draft.thread ? "thread" : "bot"),
          ownerUserId,
          ownerHostId: draft.hostId,
          sessionHostId: sessionHostId ?? draft.hostId,
          ownerIsUnreachable: false,
          ownerRefusesStore: false,
        });
        canvasStore.replacePublishedChatTileInTab(
          tabId,
          pane.id,
          instanceId,
          live,
        );
      }
    }
  }
}

/** The computer of a thread draft's bot; `null` for a new bot. */
function useBotHostId(draft: ChatDraft): string | null {
  const botChatId = draft.thread?.botChatId ?? null;
  const listed = useEpicStore((s) =>
    botChatId !== null && Object.hasOwn(s.chats.byId, botChatId)
      ? s.chats.byId[botChatId].hostId
      : null,
  );
  if (botChatId === null) return null;
  // A thread draft starts on its bot's computer.
  return listed ?? draft.botHostId ?? draft.hostId;
}

interface ThreadPlace {
  readonly botHostId: string | null;
  /** Whether the draft is a thread on another computer than its bot's. A fork never is. */
  readonly away: boolean;
}

function threadPlace(
  draft: ChatDraft,
  botHostId: string | null,
  hostId: string,
): ThreadPlace {
  return {
    botHostId,
    away: choosesPlace(draft) && botHostId !== null && botHostId !== hostId,
  };
}

/** Which of `hostIds` cannot take the draft, and why. */
function useDraftHostRefusals(
  hostIds: ReadonlyArray<string>,
  botHostId: string | null,
): ReadonlyMap<string, string> {
  const olderHostIds = useOlderTraycerHostIds(hostIds);
  const versions = useHostNegotiatedMethodVersions(hostIds, "epic.createChat");
  return useMemo(
    () =>
      new Map(
        hostIds
          .filter(
            (hostId) =>
              olderHostIds.has(hostId) ||
              (botHostId !== null &&
                hostId !== botHostId &&
                !placesThreads(versions.get(hostId) ?? null)),
          )
          .map((hostId) => [hostId, CHAT_FORK_NEEDS_UPDATE_WORD] as const),
      ),
    [botHostId, hostIds, olderHostIds, versions],
  );
}

/** Clears what was staged for a computer the draft is leaving by itself. */
function dropStagedOnMove(
  stagingKey: WorktreeStagingKey,
  hosts: readonly HostScopeOption[],
  nextHostId: string,
): void {
  const hadStagedIntent = anyHostHasStagedWorktreeIntent(stagingKey);
  useWorktreeIntentStagingStore.getState().clearForAllHosts(stagingKey);
  const next = findHostOption(hosts, nextHostId);
  if (hadStagedIntent && next !== null) toastRepointedStagingReset(next.name);
}

interface PendingDraftHost {
  readonly seq: number;
  readonly hostId: string;
  readonly chosenBy: DraftHostChooser;
}

function useDraftHostSelection(
  draft: ChatDraft,
  rule: NewBotTabHost | null,
  change: ChangeBox,
  saveFailed: () => void,
): {
  readonly place: ThreadPlace;
  readonly activeHostId: string;
  readonly chosenBy: DraftHostChooser;
  readonly hostClient: HostClient<HostRpcRegistry> | null;
  readonly poolUnavailable: boolean;
  readonly hostScope: HostWorkspaceControlsHostScope;
  readonly hostSwitchCount: number;
  readonly readHostSwitchSeq: () => number;
  readonly flushHostSwitch: () => Promise<void>;
  /** Moves the draft, or only records who chose the host it is on. */
  readonly moveHost: (hostId: string, chosenBy: DraftHostChooser) => void;
  readonly pickHost: (hostId: string) => void;
} {
  const canChoosePlace = choosesPlace(draft);
  const botHostId = useBotHostId(draft);
  const [pendingHost, setPendingHost] = useState<PendingDraftHost | null>(null);
  const [hostSwitchCount, setHostSwitchCount] = useState(0);
  const hostSwitchSeqRef = useRef(0);
  const placeSeqRef = useRef(0);
  const hostWriteRef = useRef<Promise<void> | null>(null);
  const placed =
    canChoosePlace && draft.submission === null && pendingHost !== null
      ? pendingHost
      : { hostId: draft.hostId, chosenBy: draft.hostChosenBy ?? "person" };
  const activeHostId = placed.hostId;
  const rawHostClient = useHostClientForHostId(activeHostId);
  const newBotUnavailable = useNewBotHostUnavailable(activeHostId);
  const poolHostUnavailable = usePoolComputerUnavailable(activeHostId);
  const place = threadPlace(draft, botHostId, activeHostId);
  const poolUnavailable =
    rule === null
      ? (draft.thread === null || place.away) && poolHostUnavailable
      : activeHostId === POOL_HOST_ID || newBotUnavailable;
  const hostClient = poolUnavailable ? null : rawHostClient;
  const directoryList = useHostDirectoryListQuery(canChoosePlace);
  const directoryHostIds = useMemo(
    () =>
      canChoosePlace
        ? (directoryList.data ?? []).map((entry) => entry.hostId)
        : EMPTY_STRINGS,
    [canChoosePlace, directoryList.data],
  );
  const hostRefusals = useDraftHostRefusals(directoryHostIds, botHostId);
  const { epicId, id: draftId } = draft;
  // A sandbox can finish starting after this tab was drawn last, so a move
  // reads what it leaves when it is made.
  const leavesRef = useRef({ draft, activeHostId, hosts: rule?.hosts ?? [] });
  useLayoutEffect(() => {
    leavesRef.current = { draft, activeHostId, hosts: rule?.hosts ?? [] };
  });
  const moveHost = useCallback(
    (nextHostId: string, chosenBy: DraftHostChooser): void => {
      const { draft: from, activeHostId: fromHostId } = leavesRef.current;
      if (!choosesPlace(from) || from.submission !== null) return;
      const seq = placeSeqRef.current + 1;
      placeSeqRef.current = seq;
      setPendingHost({ seq, hostId: nextHostId, chosenBy });
      if (nextHostId !== fromHostId) {
        hostSwitchSeqRef.current += 1;
        setHostSwitchCount(hostSwitchSeqRef.current);
        const stagingKey = draftStagingKey(fromHostId, epicId, draftId);
        useSeededWorkspaceSnapshotStore.getState().clear(stagingKey);
        if (chosenBy === "person")
          useWorktreeIntentStagingStore.getState().clear(stagingKey);
        else dropStagedOnMove(stagingKey, leavesRef.current.hosts, nextHostId);
        useEpicCanvasStore
          .getState()
          .updateChatDraftTileHost(epicId, draftId, nextHostId);
      }
      const previousWrite = hostWriteRef.current;
      const nextWrite = (
        previousWrite === null
          ? Promise.resolve()
          : previousWrite.catch(() => undefined)
      )
        .then(async () => {
          const updated = await change((to) =>
            setChatDraftHost(to, nextHostId, chosenBy),
          );
          if (placeSeqRef.current !== seq) return;
          if (updated !== undefined && updated.hostId !== nextHostId) {
            useEpicCanvasStore
              .getState()
              .updateChatDraftTileHost(epicId, draftId, updated.hostId);
          }
          setPendingHost((current) => (current?.seq === seq ? null : current));
        })
        .catch(() => {
          if (placeSeqRef.current !== seq) return;
          const liveHostId =
            useChatDrafts.getState().get(draftId)?.hostId ?? fromHostId;
          useEpicCanvasStore
            .getState()
            .updateChatDraftTileHost(epicId, draftId, liveHostId);
          setPendingHost((current) => (current?.seq === seq ? null : current));
          saveFailed();
        });
      hostWriteRef.current = nextWrite;
    },
    [change, draftId, epicId, saveFailed],
  );
  const followsRule = rule !== null;
  const followsTask = placed.chosenBy === "rule";
  const pickHost = useCallback(
    (nextHostId: string): void => {
      if (followsRule) {
        const pinKey = newBotSurfaceKey(epicId);
        // A draft with a host of its own never took the task's pin, which is
        // then for a later bot.
        if (followsTask)
          useSurfaceHostSelectionStore.getState().setSelection(pinKey, null);
        // Ends a sandbox start that would place its sandbox here later.
        announceSurfaceHostPick(pinKey);
        announceSurfaceHostPick(draftId);
      } else if (nextHostId === leavesRef.current.activeHostId) return;
      moveHost(nextHostId, "person");
    },
    [draftId, epicId, followsRule, followsTask, moveHost],
  );
  const readHostSwitchSeq = useCallback(
    (): number => hostSwitchSeqRef.current,
    [],
  );
  const flushHostSwitch = useCallback(
    (): Promise<void> =>
      hostWriteRef.current === null
        ? Promise.resolve()
        : hostWriteRef.current.catch(() => undefined),
    [],
  );
  const hostScope = useMemo<HostWorkspaceControlsHostScope>(
    () => ({
      kind: "selected",
      hostId: activeHostId,
      hostClient,
      onSelect: pickHost,
      refusalByHostId: hostRefusals,
      unselectableExceptHostId: null,
      onlyHostIds: null,
    }),
    [activeHostId, hostClient, hostRefusals, pickHost],
  );
  return {
    place,
    activeHostId,
    chosenBy: placed.chosenBy,
    hostClient,
    poolUnavailable,
    hostScope,
    hostSwitchCount,
    readHostSwitchSeq,
    flushHostSwitch,
    moveHost,
    pickHost,
  };
}

interface PendingDraftWorkspace {
  readonly seq: number;
  readonly hostId: string;
  readonly hostSwitchCount: number;
  readonly workspace: LandingDraftWorkspaceSnapshot;
}

function persistedDraftWorkspace(input: {
  readonly draft: ChatDraft;
  readonly activeHostId: string;
  readonly hostSwitchCount: number;
  readonly pendingWorkspace: PendingDraftWorkspace | null;
}): LandingDraftWorkspaceSnapshot | null {
  const { draft, activeHostId, hostSwitchCount, pendingWorkspace } = input;
  if (
    pendingWorkspace !== null &&
    pendingWorkspace.hostId === activeHostId &&
    pendingWorkspace.hostSwitchCount === hostSwitchCount
  ) {
    return pendingWorkspace.workspace;
  }
  if (activeHostId !== draft.hostId) return null;
  return draft.workspace ?? null;
}

function useDraftWorkspacePersistence(input: {
  readonly draft: ChatDraft;
  readonly change: ChangeBox;
  readonly activeHostId: string;
  readonly hostSwitchCount: number;
  readonly readHostSwitchSeq: () => number;
  readonly flushHostSwitch: () => Promise<void>;
  readonly enabled: boolean;
  readonly saveFailed: () => void;
}) {
  const {
    draft,
    change,
    activeHostId,
    hostSwitchCount,
    readHostSwitchSeq,
    flushHostSwitch,
    enabled,
    saveFailed,
  } = input;
  const { submission } = draft;
  const [pendingWorkspace, setPendingWorkspace] =
    useState<PendingDraftWorkspace | null>(null);
  const workspaceEditSeqRef = useRef(0);
  const workspaceWriteRef = useRef<Promise<void> | null>(null);
  const failedWorkspaceRef = useRef<{
    readonly hostId: string;
    readonly hostSwitchCount: number;
    readonly workspace: LandingDraftWorkspaceSnapshot;
  } | null>(null);
  const persistedWorkspace = enabled
    ? persistedDraftWorkspace({
        draft,
        activeHostId,
        hostSwitchCount,
        pendingWorkspace,
      })
    : null;
  const handleWorkspaceEdit = useCallback(
    (nextWorkspace: LandingDraftWorkspaceSnapshot): void => {
      if (!enabled || submission !== null) return;
      const seq = workspaceEditSeqRef.current + 1;
      workspaceEditSeqRef.current = seq;
      const editHostId = activeHostId;
      const editHostSeq = readHostSwitchSeq();
      const priorHostWrite = flushHostSwitch();
      failedWorkspaceRef.current = null;
      setPendingWorkspace({
        seq,
        hostId: editHostId,
        hostSwitchCount,
        workspace: nextWorkspace,
      });
      const previousWrite = workspaceWriteRef.current;
      const nextWrite = (
        previousWrite === null
          ? Promise.resolve()
          : previousWrite.catch(() => undefined)
      )
        .then(async () => {
          await priorHostWrite;
          if (readHostSwitchSeq() !== editHostSeq) return;
          await change((to) =>
            setChatDraftWorkspace(to, editHostId, nextWorkspace),
          );
          if (workspaceEditSeqRef.current !== seq) return;
          failedWorkspaceRef.current = null;
          setPendingWorkspace((current) =>
            current?.seq === seq ? null : current,
          );
        })
        .catch(() => {
          if (workspaceEditSeqRef.current !== seq) return;
          failedWorkspaceRef.current = {
            hostId: editHostId,
            hostSwitchCount,
            workspace: nextWorkspace,
          };
          saveFailed();
        });
      workspaceWriteRef.current = nextWrite;
    },
    [
      activeHostId,
      change,
      enabled,
      flushHostSwitch,
      hostSwitchCount,
      readHostSwitchSeq,
      saveFailed,
      submission,
    ],
  );
  const flushWorkspaceEdit = useCallback(
    (): Promise<void> =>
      workspaceWriteRef.current === null
        ? Promise.resolve()
        : workspaceWriteRef.current.catch(() => undefined),
    [],
  );
  const retryWorkspaceEdit = useCallback((): void => {
    const failed = failedWorkspaceRef.current;
    if (
      failed === null ||
      failed.hostId !== activeHostId ||
      failed.hostSwitchCount !== hostSwitchCount
    ) {
      return;
    }
    handleWorkspaceEdit(failed.workspace);
  }, [activeHostId, handleWorkspaceEdit, hostSwitchCount]);
  return {
    persistedWorkspace,
    handleWorkspaceEdit,
    flushWorkspaceEdit,
    retryWorkspaceEdit,
  };
}

/** Whether the folders let the chat start, and what holds it when they do not. */
function chosenWorkspaceGate(input: {
  readonly ownsWorkspace: boolean;
  readonly seedPending: boolean;
  readonly seedFailed: boolean;
  readonly availability: WorkspaceComposerAvailability;
}): {
  readonly workspaceCanStart: boolean;
  readonly workspaceDisabledHint: string | null;
} {
  const { ownsWorkspace, seedPending, seedFailed, availability } = input;
  if (!ownsWorkspace)
    return { workspaceCanStart: true, workspaceDisabledHint: null };
  if (seedFailed)
    return {
      workspaceCanStart: false,
      workspaceDisabledHint: WORKSPACE_COMPOSER_RESOLUTION_ERROR.disabledHint,
    };
  if (seedPending)
    return {
      workspaceCanStart: false,
      workspaceDisabledHint: CHECKING_WORKSPACE_FOLDER_HINT,
    };
  return {
    workspaceCanStart: workspaceComposerCanStart(availability),
    workspaceDisabledHint: availability.disabledHint,
  };
}

/** The working directories of the chat a thread takes its folders from. */
function useSourceRoots(input: {
  readonly draft: ChatDraft;
  readonly activeHostId: string;
  readonly hostClient: HostClient<HostRpcRegistry> | null;
  readonly enabled: boolean;
}) {
  const { draft, activeHostId, hostClient, enabled } = input;
  const { epicId, thread, fork } = draft;
  const bindings = useWorktreeListBindingsForEpicForClient({
    client: hostClient,
    epicId,
    enabled: enabled && draft.submission === null,
  });
  const sourceId = fork?.forkSource.sourceChatId ?? thread?.botChatId;
  const sourceRoots = useMemo(() => {
    const rows = enabled
      ? bindings.data?.rows.filter(
          (row) =>
            row.hostId === activeHostId &&
            row.sources.some(
              (source) =>
                source.ownerKind === "chat" && source.ownerId === sourceId,
            ),
        )
      : undefined;
    if (!rows) return EMPTY_STRINGS;
    const folders = Array.from(new Set(rows.map((row) => row.workspacePath)));
    return fork?.worktreeIntent
      ? mentionRootsFromWorktreeIntent(folders, fork.worktreeIntent)
      : rows.map((row) => row.runningDir);
  }, [activeHostId, bindings.data, enabled, fork, sourceId]);
  return { bindings, sourceRoots };
}

/**
 * The folders of the bot a thread starts in, as first read on its computer.
 * A later answer would make the folders already shown look like a choice.
 */
function useInheritedWorkspaceSeed(input: {
  readonly draft: ChatDraft;
  readonly activeHostId: string;
  readonly hostClient: HostClient<HostRpcRegistry> | null;
  readonly botChatId: string | null;
}): {
  readonly inherited: ForkWorkspaceSeed | null;
  /** Reads the folders again after a read that failed, else `null`. */
  readonly retry: (() => void) | null;
} {
  const { draft, activeHostId, hostClient, botChatId } = input;
  const { data, isError, refetch } = useWorktreeGetBinding({
    client: hostClient,
    epicId: draft.epicId,
    ownerId: botChatId ?? "",
    ownerKind: "chat",
    enabled: botChatId !== null && draft.submission === null,
    staleTime: 0,
    refetchOnWindowFocus: false,
    poll: false,
  });
  const [first, setFirst] = useState<{
    readonly hostId: string;
    readonly seed: ForkWorkspaceSeed;
  } | null>(null);
  if (
    botChatId !== null &&
    data !== undefined &&
    first?.hostId !== activeHostId
  ) {
    setFirst({
      hostId: activeHostId,
      seed: buildForkWorkspaceSeed({
        binding: data.binding,
        stagedIntent: null,
        hostId: activeHostId,
      }),
    });
  }
  const inherited =
    botChatId !== null && first?.hostId === activeHostId ? first.seed : null;
  return {
    inherited,
    retry:
      botChatId !== null && inherited === null && isError
        ? () => void refetch()
        : null,
  };
}

/** Whether a thread's folders are still its bot's, with no choice made. */
function keepsBotFolders(input: {
  readonly inherited: ForkWorkspaceSeed | null;
  readonly persistedWorkspace: LandingDraftWorkspaceSnapshot | null;
  readonly liveWorkspace: LandingDraftWorkspaceSnapshot;
  readonly stagedIntent: WorktreeIntent | null;
}): boolean {
  const { inherited, persistedWorkspace, liveWorkspace, stagedIntent } = input;
  if (persistedWorkspace !== null) return false;
  if (inherited === null) return stagedIntent === null;
  return jsonValuesEqual(
    effectiveWorktreeIntent({
      workspace: liveWorkspace,
      seedIntent: inherited.intent,
      stagedIntent,
    }),
    effectiveWorktreeIntent({
      workspace: inherited.workspace,
      seedIntent: inherited.intent,
      stagedIntent: null,
    }),
  );
}

function useChosenWorkspaceAvailability(input: {
  readonly workspace: LandingDraftWorkspaceSnapshot;
  readonly activeHostId: string;
  readonly hostClient: HostClient<HostRpcRegistry> | null;
  readonly enabled: boolean;
}): WorkspaceComposerAvailability {
  const { workspace, activeHostId, hostClient, enabled } = input;
  const { folders, isLoading, isError } = useResolvedWorkspaceFolders(
    enabled ? workspace : EMPTY_WORKSPACE_SOURCE,
    enabled ? hostClient : null,
    activeHostId,
  );
  return useMemo(
    () =>
      enabled
        ? deriveFolderlessAllowedWorkspaceAvailability(
            folders,
            isLoading,
            isError,
          )
        : WORKSPACE_COMPOSER_READY,
    [enabled, folders, isError, isLoading],
  );
}

function useChosenDraftWorkspace(input: {
  readonly draft: ChatDraft;
  readonly activeHostId: string;
  readonly hostClient: HostClient<HostRpcRegistry> | null;
  readonly stagingKey: WorktreeStagingKey;
  readonly persistedWorkspace: LandingDraftWorkspaceSnapshot | null;
  /** The bot whose folders a thread on its computer starts in, else `null`. */
  readonly inheritsFrom: string | null;
  readonly enabled: boolean;
}) {
  const {
    draft,
    activeHostId,
    hostClient,
    stagingKey,
    persistedWorkspace,
    inheritsFrom,
    enabled,
  } = input;
  const stagingKeyId = worktreeStagingKeyString(stagingKey);
  const { inherited, retry: retryBotFolders } = useInheritedWorkspaceSeed({
    draft,
    activeHostId,
    hostClient,
    botChatId: inheritsFrom,
  });
  const seedsFromLatest = enabled && inheritsFrom === null;
  const latestConversation = useLatestConversationWorkspaceSeed(
    seedsFromLatest && draft.submission === null ? draft.epicId : null,
    seedsFromLatest && hostClient !== null
      ? { hostId: activeHostId, hostClient }
      : null,
  );
  const globalWorkspace = useWorkspaceFoldersStore(
    useShallow((state) => {
      const bucket = selectWorkspaceFoldersBucket(state, activeHostId);
      return {
        hostId: activeHostId,
        folders: bucket.folders,
        folderInfoByPath: bucket.folderInfoByPath,
        primaryPath: bucket.primaryPath,
      };
    }),
  );
  const baseWorkspaceSeed = useMemo<LandingDraftWorkspaceSnapshot>(() => {
    if (persistedWorkspace !== null) return persistedWorkspace;
    if (inheritsFrom !== null)
      return inherited?.workspace ?? UNREAD_BOT_WORKSPACE;
    const seeded = latestConversation.seed?.workspace ?? globalWorkspace;
    return {
      folders: seeded.folders,
      folderInfoByPath: seeded.folderInfoByPath,
      primaryPath: seeded.primaryPath,
    };
  }, [
    globalWorkspace,
    inherited,
    inheritsFrom,
    latestConversation.seed,
    persistedWorkspace,
  ]);
  const retainedWorkspace = useSeededWorkspaceSnapshotStore(
    (state) => state.snapshotByKey[stagingKeyId] ?? null,
  );
  const liveWorkspace = retainedWorkspace ?? baseWorkspaceSeed;
  const stagedIntent = useWorktreeIntentStagingStore(
    (state) => state.intentByKey[stagingKeyId] ?? null,
  );
  const seedIntent =
    (inheritsFrom === null ? latestConversation.seed : inherited)?.intent ??
    null;
  const chosenRoots = useMemo(() => {
    if (!enabled) return EMPTY_STRINGS;
    const intent = effectiveWorktreeIntent({
      workspace: liveWorkspace,
      seedIntent,
      stagedIntent,
    });
    return mentionRootsFromWorktreeIntent(liveWorkspace.folders, intent);
  }, [enabled, liveWorkspace, seedIntent, stagedIntent]);
  const workspaceAvailability = useChosenWorkspaceAvailability({
    workspace: liveWorkspace,
    activeHostId,
    hostClient,
    enabled,
  });
  // Until the person picks its folders, a thread takes its source's as they are
  // when it is created.
  const ownsWorkspace =
    enabled &&
    (inheritsFrom === null ||
      !keepsBotFolders({
        inherited,
        persistedWorkspace,
        liveWorkspace,
        stagedIntent,
      }));
  const seedPending =
    inheritsFrom === null ? latestConversation.pending : inherited === null;
  return {
    baseWorkspaceSeed,
    liveWorkspace,
    stagedIntent,
    seedIntent,
    retryBotFolders,
    chosenRoots,
    ownsWorkspace,
    ...chosenWorkspaceGate({
      ownsWorkspace,
      seedPending,
      seedFailed: retryBotFolders !== null,
      availability: workspaceAvailability,
    }),
  };
}

/**
 * Why the Traycer on `hostId` can't start the chat, or `null` when it can. An
 * older one can't start any, or gives a thread only its bot's folders.
 */
function useOlderTraycerHint(
  hostId: string,
  choosesThreadFolders: boolean,
): string | null {
  const needsUpdateNotice = useNeedsUpdateToStartNotice(hostId);
  const hostIds = useMemo(
    () => (choosesThreadFolders ? [hostId] : EMPTY_STRINGS),
    [choosesThreadFolders, hostId],
  );
  const versions = useHostNegotiatedMethodVersions(hostIds, "epic.createChat");
  if (needsUpdateNotice !== null) return needsUpdateNotice;
  return choosesThreadFolders && !placesThreads(versions.get(hostId) ?? null)
    ? THREAD_FOLDERS_NEED_UPDATE_HINT
    : null;
}

function useDraftWorkspace(input: {
  readonly draft: ChatDraft;
  readonly change: ChangeBox;
  readonly place: ThreadPlace;
  readonly activeHostId: string;
  readonly hostClient: HostClient<HostRpcRegistry> | null;
  readonly hostScope: HostWorkspaceControlsHostScope;
  readonly hostSwitchCount: number;
  readonly readHostSwitchSeq: () => number;
  readonly flushHostSwitch: () => Promise<void>;
  /** The chat the first message is on its way to, or `null` before Send. */
  readonly sentTo: OpeningChat | null;
  readonly sending: boolean;
  readonly saveFailed: () => void;
}) {
  const viewTabId = useEpicViewTabId();
  const {
    draft,
    change,
    place,
    activeHostId,
    hostClient,
    hostScope,
    hostSwitchCount,
    readHostSwitchSeq,
    flushHostSwitch,
    sentTo,
    sending,
    saveFailed,
  } = input;
  const canChoosePlace = choosesPlace(draft);
  const stagingKey = useMemo<WorktreeStagingKey>(
    () => draftStagingKey(activeHostId, draft.epicId, draft.id),
    [activeHostId, draft.epicId, draft.id],
  );
  const { bindings, sourceRoots } = useSourceRoots({
    draft,
    activeHostId,
    hostClient,
    enabled: draft.thread !== null && !place.away,
  });
  const {
    persistedWorkspace,
    handleWorkspaceEdit,
    flushWorkspaceEdit,
    retryWorkspaceEdit,
  } = useDraftWorkspacePersistence({
    draft,
    change,
    activeHostId,
    hostSwitchCount,
    readHostSwitchSeq,
    flushHostSwitch,
    enabled: canChoosePlace,
    saveFailed,
  });
  const {
    baseWorkspaceSeed,
    liveWorkspace,
    stagedIntent,
    seedIntent,
    retryBotFolders,
    chosenRoots,
    ownsWorkspace,
    workspaceCanStart,
    workspaceDisabledHint,
  } = useChosenDraftWorkspace({
    draft,
    activeHostId,
    hostClient,
    stagingKey,
    persistedWorkspace,
    inheritsFrom:
      canChoosePlace && !place.away ? (draft.thread?.botChatId ?? null) : null,
    enabled: canChoosePlace,
  });
  const olderTraycerHint = useOlderTraycerHint(
    activeHostId,
    draft.thread !== null && ownsWorkspace,
  );
  const mentionRoots = useWorkspaceMentionRoots(
    ownsWorkspace ? chosenRoots : sourceRoots,
    false,
    activeHostId,
  );
  const pickers = canChoosePlace ? (
    <ActiveHostWorkspaceControls
      disabled={sending || draft.submission !== null}
      layout="inline"
      sandboxStaging={null}
      folderless={false}
      hostScope={hostScope}
      stagingKey={stagingKey}
      workspaceSeed={baseWorkspaceSeed}
      onSeededWorkspaceEdit={handleWorkspaceEdit}
      seedIntent={seedIntent}
    />
  ) : null;
  // Once sent, the folders the message went with, as its chat shows them.
  const controls =
    sentTo !== null && ownsWorkspace ? (
      <OpeningWorkspaceControls
        usageChip={null}
        chat={sentTo}
        viewTabId={viewTabId ?? ""}
      />
    ) : (
      pickers
    );
  return {
    bindings,
    mentionRoots,
    controls,
    stagingKey,
    baseWorkspaceSeed,
    liveWorkspace,
    stagedIntent,
    seedIntent,
    retryBotFolders,
    ownsWorkspace,
    workspaceCanStart: workspaceCanStart && olderTraycerHint === null,
    workspaceDisabledHint: olderTraycerHint ?? workspaceDisabledHint,
    flushWorkspaceEdit,
    retryWorkspaceEdit,
  };
}

/** Puts text a send left apart from its message back under it. */
async function foldLaterText(draft: ChatDraft): Promise<void> {
  await changeChatDraft(draft, (current) =>
    current.destination !== null || (current.later ?? null) === null
      ? current
      : {
          ...current,
          content: openedText(current),
          selection: null,
          later: null,
          revision: current.revision + 1,
        },
  );
}

/**
 * Saves a change of this box, whatever it is of, in the draft that holds the box
 * by then.
 */
type ChangeBox = <T>(write: (to: ChatDraft) => Promise<T>) => Promise<T>;

/** Cursor movement alone never rewrites a document and its attachments. The
 * editor stays live while persistence coalesces a burst of keystrokes. */
function useLocalDocument(initial: ChatDraft, saveFailed: () => void) {
  const [content, setContent] = useState(
    () => sentBoxText(initial.id) ?? openedText(initial),
  );
  const latest = useRef(content);
  const read = useCallback(() => latest.current, []);
  /** The saved text that what the box holds was made on. */
  const seen = useRef(content);
  const show = useCallback((next: JsonContent) => {
    latest.current = next;
    seen.current = next;
    setContent(next);
  }, []);
  /** The draft this box is saved in: another one once it split off. */
  const target = useRef(initial);
  /** Set anew after each save of a box that split off, for its tab to follow. */
  const [split, setSplit] = useState<{ readonly draft: ChatDraft } | null>(
    null,
  );
  const savedIn = useCallback(() => target.current, []);
  const dirty = useRef<JsonContent | null>(null);
  const saving = useRef<Promise<void> | null>(null);
  /** Whether nothing typed here waits to be saved. */
  const allSaved = useCallback(
    () => dirty.current === null && saving.current === null,
    [],
  );
  const changing = useRef(0);
  const change = useCallback<ChangeBox>(
    async (write) => {
      changing.current += 1;
      try {
        // A save of the text can be starting a draft of its own.
        while (isWebApp() && saving.current !== null)
          await saving.current.catch(() => undefined);
        return await write(target.current);
      } finally {
        changing.current -= 1;
        if (target.current.id !== initial.id)
          setSplit({ draft: target.current });
      }
    },
    [initial.id],
  );
  /** Whether nothing of this box waits to be saved. */
  const settled = useCallback(
    () => allSaved() && changing.current === 0,
    [allSaved],
  );
  const caret = useRef(initial.selection);
  const timer = useRef<number | null>(null);
  const laterTimer = useRef<number | null>(null);
  const saveOnLeave = useRef<() => void>(() => undefined);
  const leave = useCallback(() => {
    saveOnLeave.current();
  }, []);
  // Only while something waits: a page that always listens is not brought back
  // quickly by the browser's Back button.
  const stopWaiting = useCallback(() => {
    if (dirty.current === null && laterTimer.current === null)
      window.removeEventListener("beforeunload", leave);
  }, [leave]);
  const flush = useCallback(() => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
    if (!dirty.current) return saving.current ?? Promise.resolve();
    const restoreUnsaved = (document: JsonContent) => {
      if (dirty.current === null) dirty.current = document;
    };
    const drain = async (): Promise<void> => {
      if (saving.current !== null) {
        await saving.current.catch(() => undefined);
      }
      while (dirty.current !== null) {
        if (timer.current !== null) window.clearTimeout(timer.current);
        timer.current = null;
        const document = dirty.current;
        const selection = caret.current;
        dirty.current = null;
        try {
          const saved = await editChatDraft(target.current, {
            content: document,
            selection,
            later: null,
            seen: seen.current,
          });
          seen.current = document;
          if (saved !== undefined) target.current = saved;
        } catch (error) {
          restoreUnsaved(document);
          throw error;
        }
      }
    };
    let write: Promise<void> | null = null;
    const tracked = drain().finally(() => {
      if (saving.current === write) saving.current = null;
      stopWaiting();
      if (target.current.id !== initial.id) setSplit({ draft: target.current });
    });
    write = tracked;
    saving.current = tracked;
    return tracked;
  }, [initial, stopWaiting]);
  const readPendingEdit = useCallback((): PendingLocalDraftEdit | null => {
    const document = dirty.current;
    if (document === null) return null;
    const selection = caret.current;
    return {
      content: document,
      selection,
      markSaved: () => {
        if (dirty.current !== document) return;
        dirty.current = null;
        seen.current = document;
        if (timer.current !== null) window.clearTimeout(timer.current);
        timer.current = null;
      },
    };
  }, []);
  const saveLater = useCallback(() => {
    if (laterTimer.current === null) return;
    window.clearTimeout(laterTimer.current);
    laterTimer.current = null;
    void change((to) =>
      saveChatDraftLater(to, () => laterTextToSave(initial.id)),
    ).catch(saveFailed);
    stopWaiting();
  }, [change, initial.id, saveFailed, stopWaiting]);
  const save = useCallback(() => {
    void flush().catch(saveFailed);
    saveLater();
  }, [flush, saveFailed, saveLater]);
  useEffect(() => {
    saveOnLeave.current = save;
    window.addEventListener("pagehide", save);
    return () => {
      window.removeEventListener("pagehide", save);
      window.removeEventListener("beforeunload", leave);
      save();
    };
  }, [leave, save]);
  /**
   * On the website a reload is an everyday thing, and a page that goes away has
   * no time left for a save. So one starts while the person types on, and
   * another when the page is asked to leave, which it does a moment later.
   */
  const saveSoon = useCallback(
    (waiting: RefObject<number | null>, run: () => void) => {
      if (isWebApp()) {
        window.addEventListener("beforeunload", leave);
        if (waiting.current !== null) return;
      }
      if (waiting.current !== null) window.clearTimeout(waiting.current);
      waiting.current = window.setTimeout(run, 150);
    },
    [leave],
  );
  const edit = useCallback(
    (next: JsonContent, selection: ChatDraft["selection"]) => {
      latest.current = next;
      setContent(next);
      // The saved draft keeps the message until its send has an answer.
      if (sentBoxText(initial.id) !== null) {
        writeLaterText(initial.id, next);
        saveSoon(laterTimer, saveLater);
        return;
      }
      dirty.current = next;
      caret.current = selection;
      saveSoon(timer, save);
    },
    [initial.id, save, saveLater, saveSoon],
  );
  useEffect(() => {
    // A send this window no longer has left text apart from its message.
    if (sentBoxText(initial.id) !== null || (initial.later ?? null) === null)
      return;
    // Another window may still be sending the message, and holds the draft
    // until its send has an answer.
    const waiting = new AbortController();
    void withChatLock(initial.id, { signal: waiting.signal }, async () => {
      await foldLaterText(initial);
    }).catch(() => {
      if (!waiting.signal.aborted) saveFailed();
    });
    return () => waiting.abort();
  }, [initial, saveFailed]);
  return {
    content,
    /** The document as last typed, ahead of the render that shows it. */
    read,
    show,
    flush,
    readPendingEdit,
    split,
    savedIn,
    change,
    allSaved,
    settled,
    onDocumentChange: edit,
    onSelectionChange: (selection: ChatDraft["selection"]) => {
      if (sentBoxText(initial.id) === null) caret.current = selection;
    },
  };
}

interface LocalDocument {
  readonly allSaved: () => boolean;
  readonly settled: () => boolean;
  readonly read: () => JsonContent;
  readonly show: (content: JsonContent) => void;
  readonly split: { readonly draft: ChatDraft } | null;
}

/**
 * On the website another browser tab can show the same box. What it saves is
 * shown here while this box is idle: nothing typed waits to be saved, and
 * nothing is being composed, read or sent, which a new text would drop. A box
 * that split off from it moves this tab to its own draft, idle too.
 */
function useSharedBox(input: {
  readonly draft: ChatDraft;
  readonly local: LocalDocument;
  readonly editorRef: RefObject<ComposerPromptEditorHandle | null>;
  readonly idle: boolean;
}): void {
  const { draft, editorRef, idle } = input;
  const { allSaved, read, settled, show, split } = input.local;
  const { id, content: saved, later } = draft;
  useEffect(() => {
    if (!isWebApp() || !idle || split !== null || !allSaved()) return;
    const next = openedText({ content: saved, later });
    if (!jsonValuesEqual(next, read()))
      editorRef.current?.syncContent(next, null);
    show(next);
  }, [allSaved, editorRef, idle, later, read, saved, show, split]);
  useEffect(() => {
    if (split !== null && idle && settled()) moveDraftTabs(id, split.draft);
  }, [id, idle, settled, split]);
}

/**
 * The draft as this box shows it: what is saved in the one it split off to,
 * under the id its tab still has.
 */
function useShownDraft(
  draft: ChatDraft,
  split: LocalDocument["split"],
): ChatDraft {
  const own = useChatDrafts((drafts) =>
    split === null ? undefined : drafts.get(split.draft.id),
  );
  return useMemo(
    () => (own === undefined ? draft : { ...own, id: draft.id }),
    [draft, own],
  );
}

/** Whether a word is being composed, asked for only where a box is shared. */
function useSharedBoxComposition(): {
  readonly composing: boolean;
  readonly report: ((composing: boolean) => void) | null;
} {
  const [composing, setComposing] = useState(false);
  return { composing, report: isWebApp() ? setComposing : null };
}

/** Shows `next` in this window's tabs of the draft `id` it split off from. */
function moveDraftTabs(id: string, split: ChatDraft): void {
  const next = useChatDrafts.getState().get(split.id) ?? split;
  const staged = readStagedWorktreeIntent(
    draftStagingKey(next.hostId, next.epicId, id),
  );
  if (staged !== null)
    useWorktreeIntentStagingStore
      .getState()
      .setIntent(draftStagingKey(next.hostId, next.epicId, next.id), staged);
  const canvasStore = useEpicCanvasStore.getState();
  for (const [tabId, canvas] of Object.entries(canvasStore.canvasByTabId)) {
    if (!canvas || canvasStore.tabsById[tabId]?.epicId !== next.epicId)
      continue;
    for (const pane of collectPanes(canvas.root)) {
      for (const instanceId of pane.tabInstanceIds) {
        const tile = canvas.tilesByInstanceId[instanceId];
        if (tile?.type !== "chat-draft" || tile.id !== id) continue;
        canvasStore.replacePublishedChatTileInTab(tabId, pane.id, instanceId, {
          ...tile,
          id: next.id,
          instanceId: uuidv4(),
        });
      }
    }
  }
  void adoptReleasedChatDraft(next).catch((error: unknown) => {
    appLogger.warn("[chat-draft] a split draft was not marked as open", {
      error: describeLogError(error),
    });
  });
}

function explicitOverrides(
  draft: ChatDraft,
  picked: Partial<ChatRunSettings>,
): Partial<ChatRunSettings> {
  const overrides: Partial<ChatRunSettings> = {};
  for (const key of CHAT_SETTINGS_OVERRIDE_MASK_KEYS) {
    if (draft.overrideMask[key] && draft.overrides[key] !== undefined) {
      Object.assign(overrides, { [key]: draft.overrides[key] });
    }
  }
  return { ...overrides, ...picked };
}

function draftSeedSource(input: {
  readonly isTopLevelBot: boolean;
  readonly away: boolean;
  readonly threadSeed: ChatRunSettings | null;
  readonly botSeed: ChatRunSettings | null;
  readonly hostClient: HostClient<HostRpcRegistry> | null;
}): ComposerSeedSource {
  if (input.isTopLevelBot) {
    return fallbackSeedSource(input.botSeed, input.hostClient);
  }
  // An account belongs to one computer, so it is checked against this one.
  if (input.away) return fallbackSeedSource(input.threadSeed, input.hostClient);
  return input.threadSeed !== null
    ? { kind: "authoritative", settings: input.threadSeed }
    : { kind: "none" };
}

function useLatestConversationSettingsSeed(input: {
  readonly epicId: string;
  readonly activeHostId: string;
  readonly enabled: boolean;
  readonly allowRemoteRead: boolean;
}): { readonly seed: ChatRunSettings | null; readonly pending: boolean } {
  const { epicId, activeHostId, enabled, allowRemoteRead } = input;
  const chats = useEpicStore((state) => state.chats);
  const latestOwner = useMemo(() => {
    if (!enabled) return null;
    return (
      latestCreatedConversationOwnerForHost({ chats }, activeHostId) ??
      latestCreatedConversationOwner({ chats })
    );
  }, [activeHostId, chats, enabled]);
  const projectedSettings =
    latestOwner === null ? null : (chats.byId[latestOwner.id].settings ?? null);
  const needsRemoteSettings =
    enabled &&
    allowRemoteRead &&
    latestOwner !== null &&
    projectedSettings === null;
  const latestOwnerClient = useHostClientForHostId(
    needsRemoteSettings ? (latestOwner.hostId ?? activeHostId) : null,
  );
  const fetchedLatest = useChatRunSettings({
    client: latestOwnerClient,
    epicId,
    chatId: latestOwner?.id ?? "",
    enabled: needsRemoteSettings,
  });
  const latestSettings =
    projectedSettings ?? fetchedLatest.data?.settings ?? null;
  const seed = useMemo<ChatRunSettings | null>(
    () =>
      latestSettings === null ? null : { ...latestSettings, ultracode: false },
    [latestSettings],
  );
  return { seed, pending: needsRemoteSettings && fetchedLatest.isLoading };
}

function useCarriedBotSettingsSeed(input: {
  readonly epicId: string;
  readonly activeHostId: string;
  readonly enabled: boolean;
  readonly allowRemoteRead: boolean;
}): { readonly seed: ChatRunSettings | null; readonly pending: boolean } {
  const { epicId, activeHostId, enabled, allowRemoteRead } = input;
  const { settings: storedRunSeed, keep } = useKeptRunSettings(
    epicId,
    activeHostId,
  );
  const latestSettings = useLatestConversationSettingsSeed({
    epicId,
    activeHostId,
    enabled: enabled && storedRunSeed === null,
    allowRemoteRead: allowRemoteRead && storedRunSeed === null,
  });
  const seed = storedRunSeed ?? latestSettings.seed;
  keep(seed);
  if (!enabled) return { seed: null, pending: false };
  return {
    seed,
    pending: storedRunSeed === null && latestSettings.pending,
  };
}

/** The settings of the chat a thread starts from; not asked for a new bot. */
function useSourceSettings(input: {
  readonly draft: ChatDraft;
  readonly activeHostId: string;
  readonly place: ThreadPlace;
}) {
  const { draft, activeHostId, place } = input;
  const { epicId, thread, fork } = draft;
  // Only the chat's own computer has its settings.
  const client = useHostClientForHostId(
    fork === null ? (place.botHostId ?? activeHostId) : activeHostId,
  );
  const bot = useChatRunSettings({
    client,
    epicId,
    chatId: fork?.forkSource.sourceChatId ?? thread?.botChatId ?? "",
    enabled: thread !== null && draft.submission === null,
  });
  const preview = bot.data?.settings ?? null;
  // A thread away from its bot is sent with its own settings, so it does not
  // need the bot's: not from a computer that is off, nor one that has none.
  const unavailable = !bot.isPending || bot.fetchStatus === "idle";
  const settingsPending =
    thread !== null && preview === null && !(place.away && unavailable);
  return { bot, preview, settingsPending };
}

/** What a thread's toolbar starts from: its source's settings under the picks. */
function useThreadSeed(
  draft: ChatDraft,
  preview: ChatRunSettings | null,
  away: boolean,
) {
  const { hostId } = draft;
  const [picked, setPicked] = useState<{
    readonly hostId: string;
    readonly settings: Partial<ChatRunSettings>;
  }>({ hostId, settings: {} });
  // With no settings to read from the bot, the last picks stand in for them.
  const unseeded = away ? draft.settings : null;
  const seedFor = (picks: Partial<ChatRunSettings>) =>
    preview ? { ...preview, ...explicitOverrides(draft, picks) } : unseeded;
  const key = JSON.stringify([hostId, chatRunSettingsSeedKey(preview), away]);
  const [seeded, setSeeded] = useState(() => ({ key, settings: seedFor({}) }));
  if (seeded.key !== key) {
    // On another computer the draft keeps what of the picks still holds.
    const kept = picked.hostId === hostId ? picked : { hostId, settings: {} };
    setPicked(kept);
    setSeeded({ key, settings: seedFor(kept.settings) });
  }
  const pickSettings = useCallback((pick: Partial<ChatRunSettings>) => {
    setPicked((prev) => ({
      ...prev,
      settings: { ...prev.settings, ...pick },
    }));
  }, []);
  return { threadSeed: seeded.settings, pickSettings };
}

function useDraftToolbar(input: {
  readonly change: ChangeBox;
  readonly savedIn: () => ChatDraft;
  readonly draft: ChatDraft;
  readonly place: ThreadPlace;
  readonly activeHostId: string;
  readonly hostClient: HostClient<HostRpcRegistry> | null;
  readonly active: boolean;
  readonly saveFailed: () => void;
}) {
  const { draft, place, activeHostId, hostClient, active } = input;
  const { change, savedIn, saveFailed } = input;
  const { epicId, thread } = draft;
  const isTopLevelBot = thread === null;
  const defaultsAccount = isTopLevelBot || place.away;
  const { bot, preview, settingsPending } = useSourceSettings({
    draft,
    activeHostId,
    place,
  });
  const { threadSeed, pickSettings } = useThreadSeed(
    draft,
    preview,
    place.away,
  );
  const [pendingBotSettings, setPendingBotSettings] =
    useState<ChatRunSettings | null>(null);
  const [explicitBotPick, setExplicitBotPick] = useState<{
    readonly seedAtPick: ChatRunSettings | null;
  } | null>(null);
  const explicitBotSettings = pendingBotSettings ?? draft.settings;
  const carriedBot = useCarriedBotSettingsSeed({
    epicId,
    activeHostId,
    enabled: isTopLevelBot,
    allowRemoteRead:
      isTopLevelBot &&
      draft.submission === null &&
      explicitBotSettings === null &&
      explicitBotPick === null,
  });
  const carriedBotSeed = carriedBot.seed;
  const carriedSettingsPending = isTopLevelBot && carriedBot.pending;
  const carriedBotSeedRef = useRef<ChatRunSettings | null>(carriedBotSeed);
  useLayoutEffect(() => {
    carriedBotSeedRef.current = carriedBotSeed;
  }, [carriedBotSeed]);
  const effectiveCarriedBotSeed =
    explicitBotPick !== null ? explicitBotPick.seedAtPick : carriedBotSeed;
  const botSeed = explicitBotSettings ?? effectiveCarriedBotSeed;
  const seedSource = draftSeedSource({
    isTopLevelBot,
    away: place.away,
    threadSeed,
    botSeed,
    hostClient,
  });
  const startPick = useSandboxDefaultAgent({
    settingsSeed: botSeed,
    hostId: activeHostId,
    stagedSurfaceKey: null,
  });
  const handleBotSettingsChange = useCallback(
    (settings: ChatRunSettings, accountPicked: boolean): void => {
      const latest = useChatDrafts.getState().get(savedIn().id);
      if (
        latest !== undefined &&
        (latest.submission !== null || latest.destination !== null)
      ) {
        return;
      }
      setPendingBotSettings(settings);
      void change((to) =>
        recordDraftPick(to, {}, settings, accountPicked),
      ).catch(saveFailed);
    },
    [change, saveFailed, savedIn],
  );
  const sentPayer = sentTraycerPayer(draft);
  const toolbarStore = useComposerToolbarStore(
    null,
    seedSource,
    isTopLevelBot ? handleBotSettingsChange : null,
    {
      hostId: activeHostId,
      hostClient,
      chatLineCarriesAutoMode: null,
      ultracodeCarried: useUltracodeCarrierSupported(
        activeHostId,
        "epic.createChat",
      ),
      stagedSurfaceKey: null,
      sendsToRestingSandbox: false,
      startPick:
        isTopLevelBot && !carriedSettingsPending ? startPick : undefined,
      defaultsSignedOutAccount: defaultsAccount,
      sentPayer:
        sentPayer === null ? null : traycerProfileIdForAccount(sentPayer),
    },
  );
  // A payer the person picked is asked about when it is gone, never replaced.
  const payerPicked = picksTraycerPayer(draft);
  useLayoutEffect(() => {
    if (payerPicked) toolbarStore.getState().setAccountChosen(true);
  }, [payerPicked, toolbarStore]);
  const defaultAccountReady = useSignedOutTerminalDefaultAccount(
    toolbarStore,
    defaultsAccount && active,
    hostClient,
    { hostId: activeHostId, waitFrom: "placement" },
  );
  useLayoutEffect(() => {
    if (isTopLevelBot) {
      toolbarStore.setState({
        onExplicitPick: () => {
          setExplicitBotPick(
            (current) => current ?? { seedAtPick: carriedBotSeedRef.current },
          );
        },
      });
      return () => toolbarStore.setState({ onExplicitPick: undefined });
    }
    toolbarStore.setState({
      onExplicitPick: (pick: Partial<ChatRunSettings>) => {
        pickSettings(pick);
        // The person's own pick, never the agent shown in its place.
        const toolbar = toolbarStore.getState();
        const settings = withoutDefaultAccount(
          buildChatRunSettings(toolbar),
          toolbar,
        );
        const { accountChosen } = toolbar;
        void change((to) =>
          recordDraftPick(to, pick, settings, accountChosen),
        ).catch(saveFailed);
      },
    });
    return () => toolbarStore.setState({ onExplicitPick: undefined });
  }, [change, isTopLevelBot, pickSettings, saveFailed, toolbarStore]);
  return {
    toolbarStore,
    bot,
    settingsPending,
    carriedSettingsPending,
    defaultAccountReady,
  };
}

/** Whether the computer has the chat: one started with settings keeps them. */
async function holdsChat(
  client: HostClient<HostRpcRegistry>,
  chat: { readonly epicId: string; readonly chatId: string },
): Promise<boolean> {
  const { settings } = await client.request("epic.getChatRunSettings", chat);
  return settings !== null;
}

/** Who pays can be known only from the bot's settings, where a chat names it. */
function useWaitsForBot(hostId: string | null, away: boolean): boolean {
  return useNamesTraycerAccounts(hostId) !== false || away;
}

/** What of the agent shown holds Send, and the reason to say. */
function useShownAgentGate(input: {
  readonly hostId: string | null;
  readonly draft: ChatDraft;
  readonly toolbarStore: ComposerToolbarStore;
  readonly hostClient: HostClient<HostRpcRegistry> | null;
  readonly settingsPending: boolean;
  readonly defaultAccountReady: boolean;
  readonly active: boolean;
}) {
  const { draft, toolbarStore, hostClient, settingsPending, active } = input;
  const harnessId = useStore(toolbarStore, (s) => s.selection.harnessId);
  const listPending = useStore(toolbarStore, (s) =>
    launchSettingsPending(s, !settingsPending),
  );
  // A message that already went out is sent again as it was.
  const modelsPending = listPending && draft.submission === null;
  const accountPending =
    draft.submission === null && !input.defaultAccountReady;
  const packGate = useComposerPackGate(
    toolbarStore,
    { hostId: input.hostId, client: hostClient },
    settingsPending || draft.submission !== null ? null : harnessId,
    active,
  );
  const modelHint = modelsPending ? LOADING_MODELS_HINT : null;
  return {
    modelsPending,
    accountPending,
    pack: packGate.pack,
    packBlocked: packGate.blocked,
    hint: packGate.hint ?? (accountPending ? ACCOUNTS_LOADING_HINT : modelHint),
  };
}

interface PreparedWorkspaceSend {
  readonly workspaceMode: WorktreeBindingWorkspaceMode;
  readonly worktreeIntent: WorktreeIntent | null;
  readonly deferWorktreeProvisioning: boolean;
}

function registerDeferredWorkspaceSeed(input: {
  readonly epicId: string;
  readonly chatId: string;
  readonly messageId: string;
  readonly submitHostId: string;
  readonly queryClient: QueryClient;
}): void {
  const { epicId, chatId, messageId, submitHostId, queryClient } = input;
  markEpicCreateSeedPending(epicId, chatId, {
    hostId: submitHostId,
    seededMessageId: messageId,
    seedRows: false,
    heldForDeferredCreate: false,
    release: () => {
      void queryClient.invalidateQueries({
        queryKey: hostQueryKeys.method<
          HostRpcRegistry,
          "worktree.listBindingsForEpic"
        >(submitHostId, "worktree.listBindingsForEpic", { epicId }),
      });
    },
  });
}

/** How the task's next new bot starts on this computer. */
function rememberNewBotRun(input: {
  readonly epicId: string;
  readonly submitHostId: string;
  readonly lastRunSettings: ChatRunSettings;
  readonly worktreeIntent: WorktreeIntent | null;
}): void {
  const { epicId, submitHostId, lastRunSettings, worktreeIntent } = input;
  const now = Date.now();
  const lifetime = captureAccountWriteLifetime();
  applyAccountWrite(lifetime, () => {
    const runSettings = useComposerRunSettingsStore.getState();
    runSettings.setGlobalRunSettings(submitHostId, lastRunSettings, now);
    runSettings.setEpicRunSettings(epicId, submitHostId, lastRunSettings, now);
    if (worktreeIntent !== null) {
      useWorktreeIntentMemoryStore
        .getState()
        .setEpicIntent(epicId, submitHostId, worktreeIntent, now);
    }
  });
}

function prepareWorkspaceSend(input: {
  readonly epicId: string;
  readonly current: ChatDraft;
  readonly submitHostId: string;
  readonly settings: ChatRunSettings;
  readonly toolbarState: ComposerToolbarStoreState;
  readonly stagingKey: WorktreeStagingKey;
  readonly seedIntent: WorktreeIntent | null;
  readonly baseWorkspaceSeed: LandingDraftWorkspaceSnapshot;
  readonly queryClient: QueryClient;
}): PreparedWorkspaceSend {
  const {
    epicId,
    current,
    submitHostId,
    settings,
    toolbarState,
    stagingKey,
    seedIntent,
    baseWorkspaceSeed,
    queryClient,
  } = input;
  const launched = readSeededLaunchWorkspace({
    stagingKey,
    seedIntent,
    fallbackWorkspace: baseWorkspaceSeed,
    hostId: submitHostId,
  });
  const worktreeIntent = launched.worktreeIntent;
  const workspaceMode = deriveWorkspaceMode(
    launched.folderCount,
    worktreeIntent,
  );
  const deferWorktreeProvisioning = shouldDeferWorktreeProvisioning({
    hostId: submitHostId,
    method: "epic.createChat",
    hasInitialMessage: true,
    workspaceMode,
    worktreeIntent,
  });
  if (current.thread === null) {
    rememberNewBotRun({
      epicId,
      submitHostId,
      lastRunSettings: withoutDefaultAccount(settings, toolbarState),
      worktreeIntent,
    });
  }
  if (deferWorktreeProvisioning) {
    registerDeferredWorkspaceSeed({
      epicId,
      chatId: current.chatId,
      messageId: current.messageId,
      submitHostId,
      queryClient,
    });
  }
  return {
    workspaceMode,
    worktreeIntent,
    deferWorktreeProvisioning,
  };
}

function firstMessageArrived(draftId: string): boolean {
  return (useChatDrafts.getState().get(draftId)?.destination ?? null) !== null;
}

function rememberArrivedPick(
  draftId: string,
  lifetime: AccountWriteLifetime,
): void {
  const pick = useChatDrafts.getState().get(draftId)?.submission?.pick ?? null;
  if (pick !== null && firstMessageArrived(draftId))
    applyAccountWrite(lifetime, () => recordAccountLastPick(pick));
}

/** Whether the draft was already sent with its folders still to be set up. */
function leavesFoldersToLater(draft: ChatDraft): boolean {
  return draft.submission?.request.deferWorktreeProvisioning === true;
}

/**
 * A retry sends the request it saved, with that request's files. Its first try
 * may have made the chat, so the computer looks among that chat's files too.
 */
function draftFilesToSupply(input: {
  readonly current: ChatDraft;
  readonly written: JsonContent;
  readonly hostClient: HostClient<HostRpcRegistry> | null;
  readonly epicId: string;
  readonly press: WritePress;
  readonly hostOwner: HostOwnerRead | null;
}): SupplyFilesInput {
  const { current, written, hostClient, epicId, press, hostOwner } = input;
  const { submission } = current;
  const attached = submission?.files ?? current.files;
  return {
    content: submission?.request.initialMessage?.content ?? written,
    target:
      hostClient === null
        ? null
        : {
            hostId: current.hostId,
            client: hostClient,
            epicId,
            chatId: submission === null ? null : current.chatId,
            hostOwner,
          },
    press,
    signal: null,
    readKept: async (hash) => {
      const kept = attached.find((file) => file.hash === hash);
      return kept === undefined ? undefined : readFileBytes(kept.file);
    },
  };
}

function finishWorkspaceSend(input: {
  readonly epicId: string;
  readonly draftId: string;
  readonly chatId: string;
  /** Drops the task's pin the draft still followed at Send, if it did. */
  readonly releaseTaskPin: (() => void) | null;
  readonly stagingKey: WorktreeStagingKey;
  readonly deferWorktreeProvisioning: boolean;
}): void {
  if (firstMessageArrived(input.draftId)) {
    input.releaseTaskPin?.();
    useWorktreeIntentStagingStore.getState().clearForAllHosts(input.stagingKey);
    useSeededWorkspaceSnapshotStore.getState().clear(input.stagingKey);
    if (input.deferWorktreeProvisioning) {
      armEpicCreateSeedHoldTimer(input.epicId, input.chatId);
    }
  } else if (input.deferWorktreeProvisioning) {
    clearEpicCreateSeedPending(input.epicId, input.chatId);
  }
}

function NewBotDraftEditor(props: {
  readonly draft: ChatDraft;
  readonly active: boolean;
}) {
  return <DraftEditor {...props} rule={useNewBotTabHost(props.draft.epicId)} />;
}

/** The opening draft owns its files until create. Messages after that
 * use the chat's upload route and stay readable after the draft is gone. */
function draftFileRoute(
  sent: boolean,
  route: ComposerFileRoute,
  change: ChangeBox,
): ComposerFileRoute {
  if (sent) return route;
  return {
    target: null,
    awaitsUpload: false,
    put: route.put,
    settleDraft: () => undefined,
    saveLocal: async (file) => {
      await change((to) =>
        changeChatDraft(to, (current) => ({
          ...current,
          files: [
            ...current.files.filter(
              (f) => f.hash !== file.hash || f.fileName !== file.fileName,
            ),
            file,
          ],
        })),
      );
    },
  };
}

/** A thread's box lists its bot's skills before the thread exists. */
function useDraftAgentSkills(draft: ChatDraft): AgentSkillsScope {
  const { epicId, thread } = draft;
  const botChatId = thread?.botChatId ?? null;
  return useMemo(
    () => ({ epicId, chat: { kind: "new", botChatId } }),
    [epicId, botChatId],
  );
}

function useDraftSteering(sentTo: OpeningChat | null, chatId: string) {
  return useCourierChatSkin(sentTo?.chatId ?? chatId);
}

function canSendFromBox(
  sent: boolean,
  held: boolean,
  content: JsonContent,
  canSendOpening: boolean,
) {
  return sent ? !held && contentIsSubmittable(content) : canSendOpening;
}

/**
 * What says how the draft's sandbox is doing. The computer picker names its
 * state, so the line under the box stays away while there is nothing to add:
 * the sandbox is on its way, or typing in the empty box wakes it. The host
 * notice is for a host that is no sandbox at rest or on its way.
 */
function draftHostSays(
  sandbox: DraftSandbox,
  draft: ChatDraft,
  content: JsonContent,
  unavailable: boolean,
): {
  readonly notice: boolean;
  readonly line: ChatSandboxLine | null;
  readonly typingStarts: boolean;
} {
  const typingStarts = sandbox.canWake && !hasSomethingToSend(draft, content);
  const quiet = choosesPlace(draft) && (sandbox.pickerSays || typingStarts);
  return {
    notice: unavailable && sandbox.line === null,
    line: quiet ? null : sandbox.line,
    typingStarts,
  };
}

/** The sandbox's line under the box, also while whose credits it uses is unknown. */
function DraftSandboxLine(props: {
  readonly line: ChatSandboxLine | null;
  readonly typingStarts: boolean;
}): ReactNode {
  const unbilled = chatSandboxStateLine(props.line, null);
  if (unbilled === null)
    return <ChatSandboxFooter {...props} changeHost={null} />;
  return (
    <div
      data-chat-sandbox-footer=""
      className="flex shrink-0 flex-wrap items-center gap-2 border-t border-border px-4 py-2 text-ui-sm text-muted-foreground"
    >
      <p className="min-w-0 flex-1">{unbilled.line}</p>
      {unbilled.actions}
    </div>
  );
}

/** What the draft's first Send runs on, and what that replaces. */
function firstSendRun(
  toolbar: ComposerToolbarStoreState,
  settingsPending: boolean,
) {
  // Until the bot's settings are read, the agent shown is a default's.
  if (settingsPending) return { showsAnotherPick: false, shownPayer: null };
  return {
    showsAnotherPick: showsAnotherPick(toolbar),
    shownPayer: payerShownByDefault(toolbar),
    run: {
      sent: buildChatRunSettings(toolbar),
      picked: runHistoryOverride(toolbar),
    },
  };
}

function DraftEditor(props: {
  readonly draft: ChatDraft;
  readonly active: boolean;
  /** `null` for a thread or a fork. */
  readonly rule: NewBotTabHost | null;
}) {
  const { draft, active, rule } = props;
  const isMobile = useIsMobileViewport();
  const queryClient = useQueryClient();
  const { epicId, userId, thread } = draft;
  const [pickerStore] = useState(createComposerPickerStore);
  const editorRef = useRef<ComposerPromptEditorHandle | null>(null);
  const [initial] = useState(draft);
  const [problem, setProblem] = useState<string | null>(null);
  const [editorReady, setEditorReady] = useState(false);
  const onEditorReady = useCallback(() => setEditorReady(true), []);
  const saveFailed = useCallback(
    () => setProblem("Couldn't save this draft on this device."),
    [],
  );
  const local = useLocalDocument(initial, saveFailed);
  const shown = useShownDraft(draft, local.split);
  const {
    place,
    activeHostId,
    chosenBy,
    hostClient,
    poolUnavailable,
    hostScope,
    hostSwitchCount,
    readHostSwitchSeq,
    flushHostSwitch,
    moveHost,
    pickHost,
  } = useDraftHostSelection(shown, rule, local.change, saveFailed);
  const sentTo = useSentTo(draft, activeHostId);
  const sent = sentTo !== null;
  const openingStop = useDraftStop(sentTo, draft, activeHostId, isMobile);
  const captureOpeningPress = useOpeningPress(sentTo, active);
  const steerFollowUps = useDraftSteering(sentTo, draft.chatId);
  const slot = useWriteSlot<"send">();
  const pending = slot.holder !== null;
  useFollowNewBotHost({
    draft,
    content: local.content,
    rule,
    current: { hostId: activeHostId, chosenBy },
    paused: [sent, pending, problem !== null].some(Boolean),
    place: moveHost,
  });
  const hostHold = draftHostHold(
    rule,
    { hostId: activeHostId, chosenBy },
    poolUnavailable,
  );
  const sandbox = useDraftSandbox(draft, activeHostId);
  const hostSays = draftHostSays(
    sandbox,
    draft,
    local.content,
    poolUnavailable,
  );
  const [start] = useState(() => editorStart(initial, local.content));
  const {
    bindings,
    mentionRoots,
    controls,
    stagingKey,
    baseWorkspaceSeed,
    liveWorkspace,
    stagedIntent,
    seedIntent,
    retryBotFolders,
    ownsWorkspace,
    workspaceCanStart,
    workspaceDisabledHint,
    flushWorkspaceEdit,
    retryWorkspaceEdit,
  } = useDraftWorkspace({
    draft: shown,
    change: local.change,
    place,
    activeHostId,
    hostClient,
    hostScope,
    hostSwitchCount,
    readHostSwitchSeq,
    flushHostSwitch,
    sentTo,
    sending: pending || sent,
    saveFailed,
  });
  const dictation = useComposerDictation({
    editorRef,
    isActive: active,
  });
  const { dictationControl, dictationPreparing } = dictation;
  const {
    toolbarStore,
    bot,
    settingsPending,
    carriedSettingsPending,
    defaultAccountReady,
  } = useDraftToolbar({
    change: local.change,
    savedIn: local.savedIn,
    draft: shown,
    place,
    activeHostId,
    hostClient,
    active,
    saveFailed,
  });
  const transferRecovery = usePendingTransfer(draft, {
    flush: local.flush,
    readPendingEdit: local.readPendingEdit,
  });
  const selection = useStore(toolbarStore, (s) => s.selection);
  const agentGate = useShownAgentGate({
    hostId: activeHostId,
    draft,
    toolbarStore,
    hostClient,
    settingsPending,
    defaultAccountReady,
    active,
  });
  const agentSkills = useDraftAgentSkills(draft);
  useComposerPickerItems({
    pickerStore,
    hostClient,
    settingsPending,
    harnessId: selection.harnessId,
    profileId: selection.profileId,
    mentionRoots,
    currentEpicId: epicId,
    currentChatId: null,
    agentSkills,
    isActive: active,
    localSlashCommands: NO_LOCAL_SLASH_COMMANDS,
  });
  const putFileBlob = useDraftsPutFileBlob();
  const followUpRoute = useComposerFileRoute({
    hostId: activeHostId,
    client: hostClient,
    runsElsewhere: false,
    putFileBlob,
    settleDraft: () => {
      void local.flush().catch(saveFailed);
    },
  });

  const paste = useComposerHashPaste(editorRef, {
    fileDrops: useRunnerHost().fileDrops,
    mentionRoots,
    pathsReachTarget: useTypedPathsReach(activeHostId),
    memoryOnlyImages: !sent,
    fileRoute: draftFileRoute(sent, followUpRoute, local.change),
  });
  const images = useComposerPendingImageIngest({
    editorRef,
    runPendingImageJob: paste.runPendingImageJob,
    draftId: null,
    memoryOnly: !sent,
  });
  const supplyMessageFiles = useSupplyMessageFiles();
  const create = useEpicSendChatDraft(hostClient, userId);
  const attachTarget = useChatTargetAttachment(
    epicId,
    choosesPlace(draft) ? activeHostId : null,
    "modal",
  );
  const takePress = useWritePress();
  const held = composerAttachmentsHoldSend(
    paste,
    containsPendingFileAttachment(local.content),
  );
  const [expanded, setExpanded] = useState(false);
  const expansion = useMemo(
    () => ({ expanded, onExpandedChange: setExpanded }),
    [expanded, setExpanded],
  );
  useSentBox(draft.id, sent, editorRef, local);
  const composition = useSharedBoxComposition();
  useSharedBox({
    draft,
    local,
    editorRef,
    idle: [
      editorReady,
      !composition.composing,
      !sent,
      !pending,
      !isAttachmentIngestPending(paste),
    ].every(Boolean),
  });
  const waitsForBot = useWaitsForBot(activeHostId, place.away);
  // What Send would start the chat with is known, and may start it.
  const launchReady = [
    !agentGate.accountPending,
    !agentGate.modelsPending,
    !carriedSettingsPending,
    !hostHold.held,
    sandbox.sendHint === null,
    workspaceCanStart,
  ].every(Boolean);
  const mayLaunch = [
    launchReady,
    !agentGate.packBlocked,
    !(waitsForBot && settingsPending),
  ].every(Boolean);
  const canSubmit = readyToSend({
    draft,
    content: local.content,
    held: [held, pending, sandbox.sendHint !== null].some(Boolean),
    problem,
    mayLaunch,
  });
  const canSendOpening = canSubmit && draft.submission === null;
  const prestart = useChatDraftPrestart({
    draft,
    hostId: activeHostId,
    sent,
    content: local.content,
    settled: launchReady,
    toolbarStore,
    workspace: liveWorkspace,
    seedIntent,
    stagedIntent,
  });
  /** Draws the message as sent, and leaves the box to the next one. */
  const showAsSent = (chatId: string) => {
    const typed = local.read();
    const next = takeSentText(draft, typed);
    holdReservedChat(draft.id, currentLandingDeadline());
    showSentDraft({
      draftId: draft.id,
      userId,
      hostId: activeHostId,
      epicId,
      chatId,
      messageId: draft.messageId,
      clientActionId: draft.clientActionId,
      content:
        draft.submission?.request.initialMessage?.content ??
        firstMessageContent(
          draft,
          buildSubmittedChatJSONContent(
            typed,
            pickerStore.getState().knownSlashCommands,
          ),
          place.away,
        ),
      browserAnnotations: draft.browserAnnotations,
      settings: buildChatRunSettings(toolbarStore.getState()),
      ...(ownsWorkspace
        ? {
            worktreeIntent: effectiveWorktreeIntent({
              workspace: liveWorkspace,
              seedIntent,
              stagedIntent,
            }),
            workspaceBindings: buildOptimisticWorkspaceBindingRows(
              liveWorkspace.folders,
              liveWorkspace.folderInfoByPath,
              activeHostId,
            ),
          }
        : { worktreeIntent: null }),
    });
    editorRef.current?.resetContent(next, null);
    local.show(next);
    setExpanded(false);
  };
  const submit = (pressedFor: PressedHost) => {
    if (!canSubmit) return;
    const release = slot.take("send");
    if (!release) return;
    const press = takePress();
    // A retry goes to its first press's host: a pin on another is for a later bot.
    const usesTaskPin = chosenBy === "rule" && rule?.taskPin === activeHostId;
    const releaseTaskPin = usesTaskPin ? capturedTaskPin(epicId) : null;
    if (rule !== null) {
      // Ends a sandbox start that would still place its sandbox here.
      announceSurfaceHostPick(newBotSurfaceKey(epicId));
      announceSurfaceHostPick(draft.id);
    }
    // A retry sends its first press's chat id again.
    const pressed = toolbarStore.getState();
    const stillReady = () =>
      draft.submission !== null ||
      settingsPending ||
      stillReadyAfterCapture(pressed, toolbarStore.getState());
    const started = draft.submission === null ? prestart.take() : null;
    const pressedDocument = {
      content: local.read(),
      browserAnnotations: draft.browserAnnotations,
    };
    const saving = local.flush();
    // Heard again below, unless another window holds the draft.
    saving.catch(() => undefined);
    showAsSent(started?.chatId ?? draft.chatId);
    const currentTarget = (targetHostId: string) =>
      !writePressEnded(press) &&
      hostClient?.getActiveHostId() === targetHostId &&
      sendsAsQueueOwner(hostClient, userId);
    let preparing: ChatDraft | null = null;
    const readyToSend = (
      current: ChatDraft | undefined,
    ): current is ChatDraft => {
      if (
        !current ||
        [writePressEnded(press), current.attempt !== draft.attempt].some(
          Boolean,
        )
      ) {
        setProblem("Couldn't confirm the send. Try again.");
        return false;
      }
      const changed = changedSincePress(current, pressedDocument, activeHostId);
      if (changed !== null || (!current.submission && !stillReady())) {
        setProblem(
          changed ?? "Check the model and task folders before sending.",
        );
        return false;
      }
      return true;
    };

    const submitDraft = async () => {
      await saving;
      if (local.savedIn().id !== draft.id) {
        toast.error(DRAFT_CHANGED);
        return;
      }
      await flushHostSwitch();
      await flushWorkspaceEdit();
      const current =
        started === null
          ? await readChatDraft(userId, draft.id)
          : await setChatDraftChatId(draft, started.chatId);
      noteSavedText(current);
      if (!readyToSend(current)) return;
      const submitHostId = current.hostId;
      const toolbarState = toolbarStore.getState();
      const settings = buildChatRunSettings(toolbarState);
      let sendWorkspaceMode: WorktreeBindingWorkspaceMode | null = null;
      let sendWorktreeIntent: WorktreeIntent | null = null;
      let deferWorktreeProvisioning = false;
      const lifetime = captureAccountWriteLifetime();
      const preparesWorkspace = [!current.submission, ownsWorkspace].every(
        Boolean,
      );
      if (preparesWorkspace && (!settings.model || !launchReady)) {
        setProblem("Check the model and task folders before sending.");
        return;
      }
      const hostOwner = pressedHostOwner(pressedFor, submitHostId);
      // A refused attachment must leave a draft, without sending its files
      // or recording a first-send attempt.
      const prepareTarget = async (
        attach: NonNullable<typeof attachTarget>,
      ) => {
        preparing = current;
        const team = readHostOwner(submitHostId);
        const stillSelected = () =>
          currentTarget(submitHostId) &&
          !hostOwnerChanged(hostOwner, submitHostId) &&
          team?.kind === "team" &&
          readHostOwner(submitHostId)?.id === team.id;
        const attached = await attach(stillSelected, hostOwner);
        if (!stillSelected()) {
          if (!writePressEnded(press))
            setProblem(
              hostOwnerChanged(hostOwner, submitHostId)
                ? heldBackProblem(current)
                : "Reconnect to this computer and retry.",
            );
          return false;
        }
        return attached;
      };
      if (attachTarget !== null && !(await prepareTarget(attachTarget))) return;
      const written = buildSubmittedChatJSONContent(
        current.content,
        pickerStore.getState().knownSlashCommands,
      );
      const supplied = await supplyMessageFiles(
        draftFilesToSupply({
          current,
          written,
          hostClient,
          epicId,
          press,
          hostOwner,
        }),
      );
      if (hostOwnerChanged(hostOwner, submitHostId)) {
        setProblem(heldBackProblem(current));
        return;
      }
      const files = suppliedOrTold(supplied, "message");
      if (files === null) return;
      if (!stillReady()) {
        setProblem("Check the model before sending.");
        return;
      }
      if (preparesWorkspace) {
        const prepared = prepareWorkspaceSend({
          epicId,
          current,
          submitHostId,
          settings,
          toolbarState,
          stagingKey,
          seedIntent,
          baseWorkspaceSeed,
          queryClient,
        });
        sendWorkspaceMode = prepared.workspaceMode;
        sendWorktreeIntent = prepared.worktreeIntent;
        deferWorktreeProvisioning = prepared.deferWorktreeProvisioning;
      } else if (leavesFoldersToLater(current)) {
        deferWorktreeProvisioning = true;
        registerDeferredWorkspaceSeed({
          epicId,
          chatId: current.chatId,
          messageId: current.messageId,
          submitHostId,
          queryClient,
        });
      }
      preparing = null;
      const dispatch = { started: false };
      await sendChatDraft(current, {
        content: written,
        settings,
        ...firstSendRun(toolbarState, settingsPending),
        threadIsAway: place.away,
        workspaceMode: sendWorkspaceMode,
        worktreeIntent: sendWorktreeIntent,
        deferWorktreeProvisioning,
        flushLocalDraft: local.flush,
        readPendingEdit: (latest, destination) =>
          laterEdit(current, latest, destination),
        readLaterText: laterTextReader(current.id),
        onFlushError: saveFailed,
        chatWasMade: (chatId) => {
          if (!hostClient || !currentTarget(submitHostId))
            throw new Error("the computer is not connected");
          return holdsChat(hostClient, { epicId, chatId });
        },
        dispatch: async (request) => {
          dispatch.started = true;
          const targetHostId = request.hostId;
          if (!hostClient || !currentTarget(targetHostId))
            throw new FirstSendValidationError(
              "Reconnect to this computer and retry.",
            );
          if (!request.initialMessage)
            throw new FirstSendValidationError(
              "The draft has no opening message.",
            );
          const resent = await reinlineRefusedSendContent({
            content: request.initialMessage.content,
            hostId: targetHostId,
          });
          const content = sendableContent(resent.content, files);
          if (resent.unresolved.length > 0 || content === null) {
            const message = "An attachment isn't available. Try again.";
            if (!current.submission) toast.error(message);
            throw new FirstSendValidationError(message);
          }
          if (!currentTarget(targetHostId))
            throw new FirstSendValidationError(
              "Reconnect to the computer and account that started this draft.",
            );
          if (!stillReady())
            throw new FirstSendValidationError(
              "Check the model before sending.",
            );
          return create
            .mutateAsync({
              ...request,
              hostOwner,
              initialMessage: { ...request.initialMessage, content },
            })
            .catch((error: unknown) => {
              // A retry's first attempt may have gone out: still unconfirmed.
              if (
                current.submission !== null ||
                !heldBackForNewOwner(error, hostOwner, targetHostId)
              )
                throw error;
              throw new FirstSendValidationError(HOST_OWNER_CHANGED_MESSAGE);
            });
        },
      }).finally(() => {
        if (draft.fork === null) {
          finishWorkspaceSend({
            epicId,
            draftId: draft.id,
            chatId: current.chatId,
            releaseTaskPin,
            stagingKey,
            deferWorktreeProvisioning,
          });
        }
      });
      rememberArrivedPick(draft.id, lifetime);
      if (!dispatch.started)
        setProblem("Couldn't confirm the send. Try again.");
    };
    const sendFailed = (error: unknown) =>
      setProblem(
        error instanceof FirstSendValidationError
          ? error.message
          : "Couldn't confirm the send. Try again.",
      );
    let held = false;
    void withChatLock(draft.id, { ifAvailable: true }, async (granted) => {
      held = granted;
      if (!held) {
        setProblem("This draft is already being sent.");
        return;
      }
      await takeHandOverTurn(draft.id);
      await submitDraft().catch(sendFailed);
      if (preparing !== null)
        await restoreUnsentDraft(preparing).catch(saveFailed);
    })
      .catch(sendFailed)
      .finally(() => {
        started?.close();
        if (held && preparing === null)
          settleSentDraft(draft, local.savedIn(), saveFailed);
        else {
          returnSentText(draft.id);
          // Held through a computer's attach that failed: the box is free again.
          if (held) endHandOverTurn(draft.id);
        }
        release();
      });
  };
  const pressSubmit = () => submit(pressedHost(activeHostId));
  useSendOnceReady({
    draftId: draft.id,
    toolbarStore,
    ready: canSendOpening,
    dictating: hasPendingDictation(dictation),
    send: submit,
  });
  const [sendingFollowUps, setSendingFollowUps] = useState(0);
  const sendFromBox = async () => {
    if (sentTo === null) return;
    const typed = local.read();
    if (!contentIsSubmittable(typed)) return;
    const content = buildSubmittedChatJSONContent(
      typed,
      pickerStore.getState().knownSlashCommands,
    );
    const current = captureOpeningPress(null);
    const toolbar = toolbarStore.getState();
    const settings = buildChatRunSettings(toolbar);
    const accepted =
      !held &&
      sendsAsQueueOwner(hostClient, userId) &&
      (await enqueueFollowUp(
        sentTo,
        {
          content,
          attachments: [],
          settings,
          deliveryPolicy: "after_turn",
          restore: { content: typed, browserAnnotations: [] },
          restartConfirmed: false,
        },
        steerFollowUps,
        () =>
          current() &&
          sentBoxText(draft.id) === typed &&
          local.read() === typed,
      ));
    if (!accepted) {
      if (!current()) return;
      toast.info("You can send once your first message is delivered");
      return;
    }
    recordModelStandIn(sentTo.chatId, settings, runHistoryOverride(toolbar));
    if (local.read() !== typed) return;
    writeLaterText(draft.id, EMPTY_BOX);
    editorRef.current?.resetContent(EMPTY_BOX, null);
    local.show(EMPTY_BOX);
    void saveChatDraftLater(draft, () => laterTextToSave(draft.id)).catch(
      saveFailed,
    );
  };
  const banner = (
    <DraftNotice
      draft={draft}
      settingsPending={settingsPending}
      problem={problem}
      retry={isMobile ? () => phoneLandingPress(pressSubmit) : pressSubmit}
      canRetry={canSubmit}
      pending={pending}
      retryMove={draft.transfer !== null ? transferRecovery.move : null}
      moving={transferRecovery.holder !== null}
      retrySave={() => {
        setProblem(null);
        retryWorkspaceEdit();
        void local.flush().catch(saveFailed);
        if (bindings.isError) void bindings.refetch();
      }}
    />
  );
  const frame = (
    <ChatDraftFrame
      draft={draft}
      sentTo={sentTo}
      startMessage={
        <DraftStartMessage
          draft={draft}
          editorRef={editorRef}
          active={active}
          editorReady={editorReady}
          sending={pending}
        />
      }
      footer={
        <DraftSandboxLine
          line={hostSays.line}
          typingStarts={hostSays.typingStarts}
        />
      }
    >
      {prestart.connection}
      <ComposerCompositionContext value={composition.report}>
        <ComposerBody
          draftId={draft.id}
          pickerStore={pickerStore}
          editorRef={editorRef}
          toolbarStore={toolbarStore}
          chatEditorIsActive={active}
          editorClassName={CHAT_EDITOR_CLASS}
          initialContent={start.content}
          initialSelection={start.selection}
          canSubmit={canSendFromBox(sent, held, local.content, canSendOpening)}
          isSubmitting={false}
          settingsPending={settingsPending}
          editorReadOnly={false}
          attachmentPending={held}
          workspaceDisabledHint={
            [sandbox.sendHint, hostHold.hint, workspaceDisabledHint].find(
              (hint) => hint !== null,
            ) ?? agentGate.hint
          }
          placeholder={thread === null ? BOT_PLACEHOLDER : THREAD_PLACEHOLDER}
          turnStarting={sent}
          openingStop={openingStop}
          // A retry sends the first press's message again, as it was set then.
          settingsLocked={sent || draft.submission !== null}
          header={null}
          topBanner={
            sent ? null : (
              <>
                <NewBotTabHostNotice
                  draft={draft}
                  rule={rule}
                  hostId={activeHostId}
                  follows={chosenBy === "rule" && rule?.taskPin === null}
                  unavailable={hostSays.notice}
                  onPick={pickHost}
                  onSandboxReady={(hostId) => {
                    if (hasDraftTile(draft)) moveHost(hostId, "person");
                  }}
                />
                <NewBotNotice
                  client={hostClient}
                  hostId={activeHostId}
                  harnessId={selection.harnessId}
                  pack={agentGate.pack}
                />
                <NeedsUpdateNotice draft={draft} hostId={activeHostId} />
                <BotSettingsNotice
                  shown={settingsPending ? bot.isError : false}
                  draft={draft}
                  retry={() => void bot.refetch()}
                />
                <BotFoldersNotice retry={retryBotFolders} />
                {banner}
              </>
            )
          }
          toolbarLayout={isMobile ? "collapsed" : "full"}
          expansion={expansion}
          draftsControl={null}
          attachmentsStrip={
            <DraftAttachments
              draft={shown}
              change={local.change}
              // The message drawn above the box has its captures.
              captures={sent ? NO_CAPTURES : shown.browserAnnotations}
              content={local.content}
              remove={(id) => editorRef.current?.removeImageAttachmentById(id)}
              replaceContent={(content) =>
                editorRef.current?.changeAttachments(content)
              }
              saveFailed={saveFailed}
            />
          }
          workspaceControls={draftControlsRow({
            controls,
            newBot: rule !== null,
            harnessId: selection.harnessId,
          })}
          dictationControl={dictationControl}
          dictationPreparing={dictationPreparing}
          paste={paste}
          hasPastedImageBytes={null}
          ingestPastedComposerImages={images.ingestPastedComposerImages}
          onEditorReady={onEditorReady}
          hostId={activeHostId}
          terminalLoginSurface={null}
          onSubmit={() => {
            if (!sent) {
              if (canSendOpening) pressSubmit();
              return;
            }
            setSendingFollowUps((count) => count + 1);
            void sendFromBox().finally(() =>
              setSendingFollowUps((count) => count - 1),
            );
          }}
          onDocumentChange={local.onDocumentChange}
          onAuthoredDocumentChange={() => {
            forgetAskedSend(draft.id);
            prestart.noteEdit();
            if (sandbox.canWake) sandbox.startOnUse();
          }}
          onSelectionChange={local.onSelectionChange}
        />
      </ComposerCompositionContext>
    </ChatDraftFrame>
  );
  return (
    <DraftBoxScope hostId={activeHostId} newBot={rule !== null}>
      {frame}
      {sentDraftAdoption(draft, paste.isIngestingImages, sendingFollowUps)}
    </DraftBoxScope>
  );
}

/** What the message box's controls row shows, or `null` when that is nothing. */
function draftControlsRow(input: {
  readonly controls: ReactNode;
  readonly newBot: boolean;
  readonly harnessId: string | null;
}): ReactNode {
  const { controls, newBot, harnessId } = input;
  if (controls === null && !newBot) return null;
  return (
    <>
      {controls}
      {newBot ? <OpeningContextUsage harnessId={harnessId} /> : null}
    </>
  );
}

function DraftBoxScope(props: {
  readonly hostId: string;
  readonly newBot: boolean;
  readonly children: ReactNode;
}) {
  const older = useHostRunsOlderTraycer(props.hostId);
  return (
    <OpeningBotBoxContext value={props.newBot && !older ? "draft" : null}>
      {props.children}
    </OpeningBotBoxContext>
  );
}

/** The chat the draft's first message is on its way to, or `null` before Send. */
function useSentTo(draft: ChatDraft, hostId: string): OpeningChat | null {
  const { userId, epicId } = draft;
  const chatId = useInitialChatHandoffStore(
    (s) => s.sentDrafts.get(draft.id)?.chatId ?? null,
  );
  return useMemo(
    () =>
      chatId === null
        ? null
        : { userId, hostId, epicId, chatId, sentDraftId: draft.id },
    [chatId, epicId, hostId, userId, draft.id],
  );
}

/** Where the editor starts; a tab moved to another pane mid-send keeps its later text. */
function editorStart(
  draft: ChatDraft,
  content: JsonContent,
): Pick<ChatDraft, "content" | "selection"> {
  return {
    content,
    selection: content === draft.content ? draft.selection : null,
  };
}

const NO_CAPTURES: ChatDraft["browserAnnotations"] = [];
const BOT_PLACEHOLDER = {
  wide: CHAT_PLACEHOLDER,
  narrow: NARROW_BOT_PLACEHOLDER,
};
const THREAD_PLACEHOLDER = {
  wide: CHAT_PLACEHOLDER,
  narrow: NARROW_THREAD_PLACEHOLDER,
};

const DRAFT_CHANGED = "This draft changed. Check it, then send.";

/**
 * Why a first send would start something else than the box showed at the press,
 * or `null`. A retry sends the first press's message, whatever was edited since.
 */
function changedSincePress(
  saved: ChatDraft,
  pressed: Pick<ChatDraft, "content" | "browserAnnotations">,
  hostId: string,
): string | null {
  if (saved.submission !== null) return null;
  if (
    isWebApp() &&
    !(
      jsonValuesEqual(saved.content, pressed.content) &&
      jsonValuesEqual(saved.browserAnnotations, pressed.browserAnnotations)
    )
  )
    return DRAFT_CHANGED;
  return saved.hostId === hostId
    ? null
    : "Check the model and task folders before sending.";
}

// Attachment can end before sendChatDraft folds pending edits. Another
// window can still edit under the Send lock, so merge in the write transaction.
async function restoreUnsentDraft(pressed: ChatDraft): Promise<void> {
  const folded: { edit: PendingLocalDraftEdit | null } = { edit: null };
  const saved = await changeChatDraft(pressed, (current) => {
    if (current.destination !== null || current.attempt !== pressed.attempt)
      return current;
    folded.edit = laterEdit(pressed, current, null);
    if (folded.edit === null) return current;
    return {
      ...current,
      content: folded.edit.content,
      selection: folded.edit.selection,
      later: null,
      revision: current.revision + 1,
    };
  });
  if (saved !== undefined) folded.edit?.markSaved(saved);
}

/** Puts a message that did not go back in the box, and says what it now holds. */
function returnSentText(draftId: string): JsonContent | null {
  const draft = useChatDrafts.getState().get(draftId);
  if (draft && knownUnsentDraft(draft)) releaseDraftStop(draft);
  const content = restoreSentText(draftId);
  closeSentDraft(draftId);
  return content;
}

/**
 * Ends a send's press: a message its chat now has is left drawn for the chat
 * to take over, and any other goes back in the box.
 */
function settleSentDraft(
  { id }: Pick<ChatDraft, "id">,
  savedIn: Pick<ChatDraft, "id" | "userId">,
  saveFailed: () => void,
): void {
  const draft = useChatDrafts.getState().get(id);
  // A tab that already turned into its chat has neither draft nor box left.
  if (draft === undefined ? sentBoxText(id) === null : awaitsHandOver(draft)) {
    markSentDraftDelivered(id);
    retireSentDraftAfterTurn(id);
    if (draft === undefined) endHandOverTurn(id);
    else if (!hasDraftTile(draft))
      void finishClosedDraft(draft).catch(saveFailed);
    return;
  }
  endHandOverTurn(id);
  if (draft === undefined || draft.destination !== null) {
    forgetSentText(id);
    closeSentDraft(id);
    return;
  }
  const madeOn = sentRevision(id);
  const later = laterText(id);
  const content = returnSentText(id);
  if (content === null) return;
  void changeChatDraft(savedIn, (current) => {
    if (
      current.destination !== null ||
      (jsonValuesEqual(current.content, content) &&
        (current.later ?? null) === null)
    )
      return current;
    // Another tab saved it since it was read here, or can have, when it never
    // was: its text stays.
    const moved = isWebApp() && madeOn !== current.revision;
    if (moved && later === null) return current;
    return {
      ...current,
      content: moved ? openedText({ ...current, later }) : content,
      selection: null,
      later: null,
      revision: current.revision + 1,
    };
  }).catch(saveFailed);
}

/**
 * Shows what a send leaves in the box, and what a failed one puts back, in
 * every tab of this window that has the draft.
 */
function useSentBox(
  draftId: string,
  sent: boolean,
  editorRef: RefObject<ComposerPromptEditorHandle | null>,
  local: {
    readonly read: () => JsonContent;
    readonly show: (content: JsonContent) => void;
  },
): void {
  const { read, show } = local;
  const drawnSent = useRef(sent);
  useLayoutEffect(() => {
    if (drawnSent.current === sent) return;
    drawnSent.current = sent;
    const content = sent ? sentBoxText(draftId) : restoredText(draftId);
    if (content === null) return;
    if (!jsonValuesEqual(content, read()))
      editorRef.current?.syncContent(content, null);
    show(content);
  }, [draftId, editorRef, read, sent, show]);
}

function BotSettingsNotice(props: {
  readonly shown: boolean;
  readonly draft: ChatDraft;
  readonly retry: () => void;
}) {
  if (!props.shown || props.draft.submission !== null) return null;
  return (
    <div>
      Bot settings are unavailable. <Button onClick={props.retry}>Retry</Button>
    </div>
  );
}

/** Says that the computer an unsent draft starts on needs an update. */
function NeedsUpdateNotice(props: {
  readonly draft: ChatDraft;
  readonly hostId: string;
}) {
  const notice = useNeedsUpdateToStartNotice(props.hostId);
  if (notice === null || props.draft.submission !== null) return null;
  return <div role="status">{notice}</div>;
}

/** The message a thread draft was started on, whose quotes go in its box. */
function DraftStartMessage(props: {
  readonly draft: ChatDraft;
  readonly editorRef: RefObject<ComposerPromptEditorHandle | null>;
  readonly active: boolean;
  /** Whether the box has shown its editor, which a quote goes into. */
  readonly editorReady: boolean;
  readonly sending: boolean;
}) {
  const { draft, editorRef, active, editorReady, sending } = props;
  const canQuote = active && editorReady && !sending;
  const quoteIntoBox = useCallback(
    (quote: QuoteTextSnapshot): boolean => {
      const editor = editorRef.current;
      if (editor === null || !editor.isReady()) return false;
      editor.setContent(
        appendBlocks(editor.getJSON(), [
          buildQuoteBlockquote(quote),
          { type: "paragraph" },
        ]),
        null,
      );
      return true;
    },
    [editorRef],
  );
  if (!draft.startMessage) return null;
  return (
    <CourierThreadDraftMessage
      epicId={draft.epicId}
      draftId={draft.id}
      message={draft.startMessage}
      active={canQuote}
      onQuote={quoteIntoBox}
    />
  );
}

function BotFoldersNotice(props: { readonly retry: (() => void) | null }) {
  if (props.retry === null) return null;
  return (
    <div>
      Couldn't read the bot's folders.{" "}
      <Button onClick={props.retry}>Retry</Button>
    </div>
  );
}

/** Whether the message may go out, from Send or from Retry. */
function readyToSend({
  draft,
  content,
  held,
  problem,
  mayLaunch,
}: {
  draft: ChatDraft;
  content: JsonContent;
  held: boolean;
  problem: string | null;
  mayLaunch: boolean;
}): boolean {
  if (held || problem) return false;
  // One that already went out is sent again as it was, so what the box would
  // start a chat with doesn't hold it.
  if (draft.submission === null && !mayLaunch) return false;
  if (draft.issue) return draft.issue.retryable;
  return hasSomethingToSend(draft, content);
}

function hasSomethingToSend(draft: ChatDraft, content: JsonContent): boolean {
  return contentIsSubmittable(content) || draft.browserAnnotations.length > 0;
}

function DraftAttachments({
  draft,
  captures,
  content,
  change,
  remove,
  replaceContent,
  saveFailed,
}: {
  draft: ChatDraft;
  change: ChangeBox;
  captures: ChatDraft["browserAnnotations"];
  content: JsonContent;
  remove: (id: string) => void;
  replaceContent: (content: JsonContent) => void;
  saveFailed: () => void;
}) {
  const fetcher = useMemo<ScopedImageBytesFetcher>(
    () => ({
      scopeKey: JSON.stringify([draft.userId, draft.id]),
      fetch: (hash) => {
        const crop = draft.crops.find((item) => item.hash === hash);
        const bytes = crop && base64ToBytes(crop.b64content);
        if (!bytes)
          return Promise.reject(
            new Error("The attachment isn't available on this device."),
          );
        return Promise.resolve({ bytes, mediaType: crop.mimeType });
      },
    }),
    [draft.userId, draft.id, draft.crops],
  );
  const changeCaptures = (
    patch: (
      current: ChatDraft,
    ) => Pick<ChatDraft, "browserAnnotations" | "crops">,
  ) => {
    void change((to) =>
      changeChatDraft(to, (current) => ({
        ...current,
        ...patch(current),
        revision: current.revision + 1,
      })),
    ).catch(saveFailed);
  };
  const removeCaptures = (ids: ReadonlySet<string>) => {
    changeCaptures((current) => ({
      browserAnnotations: current.browserAnnotations.filter(
        (item) => !ids.has(item.annotationId),
      ),
      crops: current.crops.filter((item) => !ids.has(item.id)),
    }));
    const { browserAnnotations, crops } = draft;
    return () => changeCaptures(() => ({ browserAnnotations, crops }));
  };
  return (
    <AttachmentStrip
      content={content}
      fetcher={fetcher}
      sessionObjectUrl={sessionObjectUrl}
      onRemoveImage={remove}
      onReplaceContent={replaceContent}
      // Once the draft is sent, the box holds the next message.
      locked={false}
      comments={{
        records: captures,
        remove: removeCaptures,
        imageFetcher: fetcher,
        sessionObjectUrl,
        opensIn: { epicId: draft.epicId, covers: [] },
      }}
    />
  );
}

function SentPayer(props: { readonly draft: ChatDraft }) {
  const teams = useAuthStore((state) => state.shareableTeams);
  const payer = sentTraycerPayer(props.draft);
  return payer === null ? null : (
    <>Paid by {traycerAccountLabel(payer, teams)}. </>
  );
}

function DraftNotice({
  draft,
  settingsPending,
  problem,
  retry,
  canRetry,
  pending,
  retrySave,
  retryMove,
  moving,
}: {
  draft: ChatDraft;
  settingsPending: boolean;
  problem: string | null;
  retry: () => void;
  canRetry: boolean;
  pending: boolean;
  retrySave: () => void;
  retryMove: (() => void) | null;
  moving: boolean;
}) {
  const waiting = useInitialChatHandoffStore(
    (state) =>
      selectInitialChatHandoff(state, { ...draft, sentDraftId: draft.id })
        ?.followUps,
  );
  if (problem)
    return (
      <div role="alert">
        {problem} <Button onClick={retrySave}>Try again</Button>
      </div>
    );
  if ((!draft.issue && retryMove === null) || pending) return null;
  const issue = draft.issue;
  let issueAction = null;
  if (issue) {
    issueAction = issue.retryable ? (
      <Button disabled={!canRetry} onClick={retry}>
        Retry
      </Button>
    ) : (
      <Button
        onClick={() =>
          reportableErrorToast(issue.message, undefined, {
            title: "Couldn't send the opening message",
            message: null,
            code: issue.code ?? null,
            source: "Composer",
          })
        }
      >
        Report
      </Button>
    );
  }
  return (
    <div role="alert">
      {waiting?.map((item) => (
        <div key={item.messageId} className="whitespace-pre-wrap wrap-anywhere">
          {item.text}
        </div>
      ))}
      {issue ? <>{issue.message} </> : null}
      {/* The box says who pays, once it has settings to show. */}
      {issue?.retryable === true && settingsPending ? (
        <SentPayer draft={draft} />
      ) : null}
      {issue?.code === "local-store-unavailable" ? (
        <Button
          onClick={() =>
            openLocalStoreRepair({
              hostId: draft.hostId,
              refusal: {
                kind: "local-store-unavailable",
                message: "Chat storage is unavailable.",
                remedy: "Repair it on the selected computer, then retry.",
              },
            })
          }
        >
          Repair
        </Button>
      ) : null}
      {retryMove !== null ? (
        <Button disabled={moving} onClick={retryMove}>
          {moving ? (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
            />
          ) : null}
          Retry moving edit
        </Button>
      ) : null}
      {issueAction}
    </div>
  );
}

function useDraftStop(
  sentTo: OpeningChat | null,
  draft: ChatDraft,
  hostId: string,
  phone: boolean,
) {
  const stopping = useInitialChatHandoffStore(
    (state) =>
      sentTo !== null &&
      openingStopFor(state, sentTo)?.target.clientActionId ===
        draft.clientActionId,
  );
  return sentTo
    ? { stopping, request: () => requestDraftStop({ ...draft, hostId }, phone) }
    : null;
}
