import { stillReadyAfterCapture } from "@/stores/composer/composer-toolbar-store";
import { NewBotNotice } from "./new-bot-pack-failure";
import {
  useComposerPackGate,
  type ComposerPackGate,
} from "@/components/home/hooks/use-composer-pack-gate";
import { useEpicSurfaceActive } from "@/components/epic-tabs/epic-surface-route-context";
import { useHostOptions } from "@/components/settings/host-scope/use-host-options";
import {
  blobClientOnPress,
  useWritePress,
  writePressEnded,
  type WritePress,
} from "@/hooks/use-write-press";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { hostWriteFailureOutcome } from "@/lib/host/host-write-outcome";
import {
  newChatDraftTakeSource,
  recordNewChatAuthoredEdit,
  readNewConversationAnnotations,
  setNewConversationAnnotations,
  useNewConversationAnnotations,
} from "@/stores/epics/new-conversation-modal-store";
import {
  accountWriteLifetimeCurrent,
  applyAccountWrite,
  captureAccountWriteLifetime,
  type AccountWriteLifetime,
} from "@/lib/persist/preference-storage";
import {
  usePoolSandboxDefault,
  composerDraftReadyToSend,
} from "@/components/composer/use-pool-sandbox-default";
import {
  usePendingSandboxPlacement,
  useTaskSandboxOnItsWay,
} from "@/components/composer/use-pending-sandbox-placement";
import { PoolComposerActions } from "@/components/composer/pool-composer-actions";
import {
  readPoolComputerUnavailable,
  useNewBotHostUnavailable,
  usePoolComputerUnavailable,
} from "@/hooks/host/use-pool-computer-unavailable";
import type { NestedFocusProvenance } from "@/lib/epic-nested-focus-navigation";
import { useEnvironmentCloud } from "@/hooks/environment/use-environment-cloud";
import { useUltracodeCarrierSupported } from "@/components/home/data/model-ultracode";
import { closeNewConversationSandboxStage } from "@/lib/sandboxes/staged-sandbox-close";
import { signedInUserId } from "@/lib/sandboxes/sandbox-account-fence";
import {
  transitionPendingSend,
  UNKNOWN_PENDING_SEND_FACTS,
} from "@/lib/sandboxes/pending-sandbox-send-transition";
import {
  use,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import {
  useMutationStateOf,
  selectMutationVariables,
} from "@/hooks/use-mutation-state-of";
import {
  mintNewEpicTerminalTile,
  type TerminalLaunchTarget,
} from "@/components/epic-canvas/sidebar/new-terminal-tile-ref";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { v4 as uuidv4 } from "uuid";
import { Plus, XIcon } from "lucide-react";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { CreateChatInitialMessageV15 } from "@traycer/protocol/host/epic/unary-schemas";
import type { GuiHarnessId } from "@traycer/protocol/host/index";
import type { WorktreeIntent } from "@traycer/protocol/host/worktree-schemas";

import { AttachmentStrip } from "@/components/chat/composer/attachments/attachment-strip";
import { useEpicImageFetcher } from "@/lib/attachments/use-attachment-blob-src";
import { useDraftFirstImageFetcher } from "@/lib/attachments/use-draft-image-fetcher";
import { draftImageByteTargetForHost } from "@/lib/drafts/draft-image-byte-target";
import { hasLandingImageBytes } from "@/lib/composer/landing-image-store";
import {
  draftImageInliningNeeded,
  prepareDraftImageInlining,
} from "@/lib/drafts/draft-image-inlining";
import {
  hashOnlyImageHashes,
  inlineHashOnlyImageBytes,
  stripInlineImageHashes,
} from "@/lib/composer/image-atoms";
import {
  captureComposerSubmitGeneration,
  submitAccountChangedOnHost,
  type ComposerSubmitAccount,
} from "@/lib/composer/composer-submit-generation";
import { NO_HOST_HELD_HASHES } from "@/lib/composer/host-held-image-hashes";
import { withHeldComposerContentImageRoots } from "@/lib/composer/composer-content-image-roots";
import { appLogger } from "@/lib/logger";
import { DialogOverlayBoundaryContext } from "@/providers/dialog-overlay-boundary-context";
import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import {
  NewConversationTransientContext,
  useNewConversationTransient,
  type NewConversationTransientState,
} from "./new-conversation-transient-context";
import { useComposerPickerItems } from "@/components/chat/composer/picker/use-composer-picker-items";
import { NO_LOCAL_SLASH_COMMANDS } from "@/hooks/composer/use-slash-commands";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  PortalConcealmentProvider,
  usePortalConcealed,
} from "@/components/ui/portal-concealment-context";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useComposerDictation } from "@/hooks/composer/use-composer-dictation";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { useLeaderScopeAbsorber } from "@/hooks/keybindings/use-leader-scope-absorber";
import {
  KeyboardOwnerContext,
  usePrimaryActionShortcut,
} from "@/hooks/use-primary-action-shortcut";
import {
  composerAttachmentsHoldSend,
  useComposerFileRoute,
  useComposerHashPaste,
} from "@/hooks/composer/use-composer-paste";
import { useStagedTypedPathsReach } from "@/hooks/composer/use-typed-paths-reach";
import { useKeptRunSettings } from "@/hooks/composer/use-kept-run-settings";
import {
  containsPendingFileAttachment,
  settleFileNodeInContent,
} from "@/lib/composer/file-attachments";
import type { FileNodeSettle } from "@/lib/composer/file-attachment-upload";
import { useDraftsPutFileBlob } from "@/hooks/drafts/use-drafts-put-file-blob-mutation";
import { useSupplyMessageFiles } from "@/hooks/composer/use-supply-message-files";
import {
  messageFiles,
  NO_FILES,
  sendableOrTold,
  suppliedOrTold,
  type SendableContent,
  type SendableMessage,
  type SuppliedFiles,
} from "@/lib/composer/message-files";
import { useComposerPendingImageIngest } from "@/hooks/composer/use-composer-pending-image-ingest";
import { useEditorEmptiesOnClear } from "@/hooks/composer/use-editor-empties-on-clear";
import {
  mentionRootsFromWorktreeIntent,
  useWorkspaceMentionRoots,
} from "@/hooks/composer/use-workspace-mention-roots";
import { useRunnerHost } from "@/providers/use-runner-host";
import {
  useEpicCreateChatForHostClient,
  type ModalDraftIdentity,
} from "@/hooks/epic/use-epic-chat-mutations";
import {
  pressedSignInCurrent,
  isAttachEnvironmentUnsupported,
  toastAttachEnvironmentNeedsOwnHost,
  useEpicAttachmentClient,
  useEpicAttachEnvironment,
} from "@/hooks/epic/use-epic-attach-environment-mutation";
import { useSandboxDefaultAgent } from "@/hooks/sandboxes/use-sandbox-default-agent";
import { useStageFallbackHostLine } from "@/hooks/sandboxes/use-stage-fallback-host-line";
import { useHostOwnerTeamId } from "@/hooks/sandboxes/use-on-team-sandbox";
import { useResolvedWorkspaceFolders } from "@/hooks/workspace/use-resolved-workspace-folders-query";
import {
  latestCreatedConversationOwner,
  useLatestConversationWorkspaceSeed,
  type LatestConversationWorkspaceSeed,
} from "@/hooks/worktree/use-latest-conversation-workspace-seed";
import { useOwnerWorkspaceInheritanceSeed } from "@/hooks/worktree/use-owner-workspace-inheritance-seed";
import { takeNewChatLaunchIds } from "@/lib/epics/new-chat-prestart";
import {
  newConversationLaunch,
  newConversationPrestartKey,
  useNewConversationPrestart,
} from "@/components/epic-canvas/sidebar/use-new-conversation-prestart";
import { useEpicStore, useMaybeEpicStore } from "@/hooks/use-epic-store";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@/lib/host";
import {
  useEpicConversationPlacement,
  type EpicConversationPlacement,
} from "@/hooks/host/use-composer-placement";
import { useStagingResetOnMove } from "@/hooks/composer/use-staging-reset-on-move";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useChatTargetAttachment } from "@/hooks/epic/use-chat-target-attachment";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useNewBotHandoffPending } from "@/hooks/sandboxes/use-new-bot-handoff-pending";
import { useAskedModelPicker } from "@/hooks/epic/use-asked-model-picker";
import { useNewChatDraftHost } from "@/hooks/epic/use-new-chat-draft-host";
import { useEndedChatInTab } from "@/components/epic-canvas/hooks/use-tab-openings";
import { openNewBotInTile } from "@/lib/sandboxes/opening-send-ending";
import { captureMirroredDraftDelivery } from "@/lib/drafts/draft-mirror-coordinator";
import { isProjectingDraftRecord } from "@/lib/persist/preference-storage";
import { sameDraftHostContent } from "@/stores/home/landing-draft-content";
import {
  settleDesktopChatDraftSend,
  trackDesktopChatDraftSend,
} from "@/lib/persist/landing-sends-port";
import type { ChatDraftSendScope } from "@traycer-clients/shared/landing-send-operations";
import { returnRefusedNewBotMessage } from "@/lib/epics/returned-new-bot-message";
import { resolveLandingPlacement } from "@/lib/composer/landing-placement";
import {
  capturedNewBotPin,
  dropEmptyNewBotPick,
  letGoOfStagedNewBotHost,
  releaseNewBotHost,
} from "@/lib/composer/new-bot-pick";
import {
  announceSurfaceHostPick,
  newBotSurfaceKey,
  newConversationSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import { type ComposerHostNoticeState } from "@/components/home/composer/composer-host-notice";
import { useComposerHostNotice } from "@/hooks/composer/use-composer-host-notice";
import { composerTopNotice } from "@/components/home/composer/composer-mirror-line-model";
import { useComposerMirrorLine } from "@/hooks/composer/use-composer-mirror-line";
import { readLocalHostIdSnapshot } from "@/lib/host/local-host-id-snapshot";
import { LEADER_SCOPE_NEW_CONVERSATION_MODAL } from "@/lib/keybindings/leader-scope";
import {
  useEpicConnectionStatus,
  useEpicNodeOwnerKind,
  useEpicPermissionRole,
  useEpicTitle,
} from "@/lib/epic-selectors";
import { isEditableRole, mutationDisabledHint } from "@/lib/epic-permissions";
import {
  ARIA_DISABLED_TRIGGER_CLASS,
  resolveDisabledPresentation,
} from "@/lib/disabled-presentation";
import { buildChatRunSettings } from "@/lib/composer/chat-run-settings";
import { contentIsSubmittable } from "@/lib/composer/composer-content";
import { sessionObjectUrl } from "@/lib/composer/landing-image-store";
import { appendImageAttachmentAtoms } from "@/lib/composer/image-atoms";
import {
  sessionAnnotationImageAtoms,
  resolveAnnotationImageAtoms,
} from "@/lib/composer/annotation-image-atoms";
import type { BrowserAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";
import { hostCreatesChatWithAnnotations } from "@/lib/host/read-negotiated-method-version";
import { BrowserAnnotationCard } from "@/components/chat/composer/browser-annotation-card";
import { useLandingImageFetcher } from "@/hooks/composer/use-landing-image-fetcher";
import { currentDraftBlobOwnerId } from "@/lib/drafts/draft-blob-transport";
import {
  confirmAttachmentsByHash,
  createAttachmentsByHashSupported,
  exceedsCreateAttachmentHashCap,
  planAttachmentsByHash,
  reportCreateAttachmentHashCapExceeded,
  type AttachmentsByHashPlan,
} from "@/lib/composer/attachments-by-hash";
import { buildSubmittedChatJSONContent } from "@/lib/composer/tiptap-json-content";
import { deriveFolderlessAllowedWorkspaceAvailability } from "@/lib/composer/workspace-composer-availability";
import { effectiveWorktreeIntent } from "@/lib/worktree/effective-worktree-intent";
import { shouldDeferWorktreeProvisioning } from "@/lib/worktree/defer-worktree-provisioning";
import { markEpicCreateSeedPending } from "@/lib/worktree/pending-epic-create-seeds";
import { epicMutationKeys, hostQueryKeys } from "@/lib/query-keys";
import { deriveWorkspaceMode } from "@/lib/worktree/workspace-mode";
import { cn } from "@/lib/utils";
import { ActiveHostWorkspaceControls } from "@/components/home/host-workspace-selector/host-workspace-selector";
import {
  stagingSurfaceKey,
  useInTaskSandboxStagingSurface,
} from "@/components/composer/use-sandbox-staging";
import {
  useStagedSandboxHandoff,
  useStagedSandboxSend,
  type StagedResubmit,
} from "@/components/composer/use-staged-sandbox-send";
import { useStagedWorkspaceGate } from "@/components/composer/use-staged-workspace-gate";
import {
  canPrepareDraftSandbox,
  useDraftSandboxStart,
} from "@/components/composer/use-draft-sandbox-start";
import {
  ownerGoneOnUnmount,
  captureStagedSend,
  withDraftSendCheck,
  preparingDraft,
  readStagedSandbox,
  useSandboxPicked,
  useStagedSandbox,
  useStagedSandboxStore,
  type StagedSandbox,
} from "@/stores/composer/staged-sandbox-store";
import {
  handPendingSandboxSend,
  pickedRunSettings,
} from "@/lib/sandboxes/pending-sandbox-send";
import {
  ACCOUNTS_LOADING_HINT,
  accountPrestartHostId,
  useSignedOutTerminalDefaultAccount,
} from "@/hooks/providers/use-signed-out-terminal-default-account";
import { useProfilePinRemoved } from "@/hooks/providers/use-profile-pin-removed";
import { useSurfaceActivity } from "@/components/home/composer/surface-activity-hooks";

import { ComposerStagedSurfaceKeyProvider } from "@/components/composer/composer-staged-sandbox-context";
import {
  useStagedSendSignInCheck,
  type StagedSendSignInCheck,
} from "@/hooks/sandboxes/use-staged-send-sign-in-check";
import { composerDisplayPlainText } from "@/lib/composer/composer-clipboard";
import { isHostSwitcherListInteraction } from "@/components/settings/host-scope/host-switcher-portal";
import type { HostWorkspaceControlsHostScope } from "@/components/home/host-workspace-selector/host-workspace-controls-scope";
import { modalWorkspaceHostScope } from "./new-conversation-modal-host-scope";
import { CHAT_FORK_NEEDS_UPDATE_WORD } from "@/components/chat/chat-fork-target";
import type { AgentSkillsScope } from "@/hooks/harnesses/use-agent-skills-query";
import { useHostDirectoryList } from "@/hooks/host/use-host-directory-list-query";
import { useOlderTraycerHostIds } from "@/lib/bots-in-tasks/older-computer";
import { CHAT_EDITOR_CLASS } from "@/components/chat/composer/composer-frame";
import {
  ComposerBody,
  type ComposerBodyProps,
} from "@/components/home/composer/composer-body";
import { VisibleDraftImagePrefetch } from "@/components/home/visible-draft-image-prefetch";
import { COMPOSER_EDITOR_CLASSNAME } from "@/components/home/composer/composer-editor-classnames";
import { SurfaceActivityProvider } from "@/components/home/composer/surface-activity-context";
import { useComposerToolbarStore } from "@/components/home/hooks/use-composer-toolbar-store";
import {
  catalogSettledFor,
  chipModelName,
  showsAnotherPick,
  withoutDefaultAccount,
} from "@/stores/composer/composer-toolbar-store";
import { fallbackSeedSource } from "@/lib/composer/composer-seed-source";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useAccountContextStore } from "@/stores/auth/account-context-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  registerInitialChatHandoff,
  type RegisterInitialChatHandoffInput,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";
import {
  createEmptyNewConversationContent,
  NEW_CONVERSATION_DRAFTS_KEY,
  useNewConversationModalStore,
  type NewConversationModalDraftPatch,
  type NewConversationModalSeed,
} from "@/stores/epics/new-conversation-modal-store";
import {
  useNewConversationModalOpenStore,
  type NewConversationModalOpenRequest,
} from "@/stores/epics/new-conversation-modal-open-store";
import {
  tileIntent,
  type ExplicitTilePlacement,
} from "@/lib/canvas/tile-open/intent";
import type { LandingDraftWorkspaceSnapshot } from "@/stores/home/landing-draft-store";
import { recordAccountLastPick } from "@/stores/composer/account-last-pick-store";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import {
  selectWorkspaceFoldersBucket,
  useWorkspaceFoldersStore,
} from "@/stores/workspace/workspace-folders-store";
import {
  newConversationModalStagingKey,
  readStagedWorktreeIntent,
  applyWorktreeStagingWrite,
  useWorktreeIntentStagingStore,
  worktreeStagingKeyString,
} from "@/stores/worktree/worktree-intent-staging-store";
import { useWorktreeIntentMemoryStore } from "@/stores/worktree/worktree-intent-memory-store";
import { useNewConversationReturnedSandbox } from "@/hooks/sandboxes/use-returned-sandbox-stage";
import { useStageRestingHost } from "@/hooks/sandboxes/use-task-sandbox-placement";

/** Nothing confirmed: below `epic.createChat@1.2`, or an upload that failed. */
const NO_CONFIRMED_HASHES: ReadonlySet<string> = new Set<string>();

/**
 * Put this window's image bytes into the target host's draft-blob tier and
 * answer which digests the host CONFIRMED holding.
 *
 * ## Why this is not a second submit arm
 *
 * The confirmed set is handed to `draftImageInliningNeeded` as its host-held
 * set, and the preparation below then does the rest unchanged: a node whose
 * digest the host confirmed is subtracted, so it stays hash-only and travels
 * once as a blob; every other node is inlined by the path that has always
 * inlined it. There is no by-hash branch to keep in step with the inlining
 * branch, because there is only one branch - `epic.createChat@1.2` is expressed
 * entirely as a wider host-held set. Same shape as the inline-edit surface,
 * deliberately: one idea at both surfaces rather than two that can disagree.
 *
 * ## Why a failed upload is not a refusal
 *
 * An unconfirmed digest is simply not host-held, so it is inlined - which is
 * exactly what this surface did before `@1.2` existed. That is what makes it
 * safe to run this unconditionally whenever the host supports it: the worst
 * outcome is the status quo, never a create the user cannot complete.
 *
 * ## What this does NOT decide
 *
 * `attachmentsByHash`. That is read off the document actually dispatched, in
 * `commit` below, so the flag and the document cannot disagree - a flag set
 * from the confirmed set would claim hash-only nodes for a document that,
 * after a late paste and its inlining, no longer has any.
 */
async function confirmCreateAttachmentHashes(input: {
  readonly hostId: string;
  readonly client: HostClient<HostRpcRegistry>;
  readonly plan: AttachmentsByHashPlan;
  /**
   * The account the confirmations are recorded and read under. `null` confirms
   * NOTHING, which is correct signed out and is why it is threaded rather than
   * defaulted: a wrong or absent owner here does not fail, it silently returns
   * an empty set and the whole surface falls back to inlining.
   */
  readonly ownerUserId: string | null;
  readonly press: WritePress;
}): Promise<ReadonlySet<string>> {
  // No progress surface here: the modal disables its own Send and shows the
  // attachment strip, and a create from it carries far fewer images than a
  // landing submit does.
  const confirmed = await confirmAttachmentsByHash({
    ...input,
    client: blobClientOnPress(input.press, input.client),
    onProgress: null,
  });
  return confirmed.byHash;
}

type PendingHostDraftProjection = {
  readonly draftId: string;
  readonly revision: number;
  readonly bodyChanged: boolean;
  readonly selectionChanged: boolean;
  readonly independentSelectionChanged: boolean;
  readonly resetHistory: boolean;
};

function sameDraftSelection(
  left: NewConversationModalDraftPatch["selection"] | undefined,
  right: NewConversationModalDraftPatch["selection"],
): boolean {
  return left?.from === right?.from && left?.to === right?.to;
}

type HostSelectionIntent = {
  readonly selectionNeedsProjection: boolean;
  readonly independentSelectionNeedsProjection: boolean;
};

/** Carry selection work across a draft identity change. */
function carriedHostSelection(
  before: NewConversationModalDraftPatch | undefined,
  pending: PendingHostDraftProjection | null,
  identityChanged: boolean,
): HostSelectionIntent {
  const firstIdentity = before === undefined || before.draftId === null;
  return {
    selectionNeedsProjection:
      identityChanged &&
      (firstIdentity ||
        pending?.bodyChanged === true ||
        pending?.selectionChanged === true),
    independentSelectionNeedsProjection:
      identityChanged &&
      (firstIdentity || pending?.independentSelectionChanged === true),
  };
}

/** Merge a host selection change with work that has not reached the editor. */
function mergedHostSelection(
  before: NewConversationModalDraftPatch["selection"] | undefined,
  after: NewConversationModalDraftPatch["selection"],
  options: HostSelectionIntent & {
    readonly pending: PendingHostDraftProjection | null;
  },
): {
  readonly selectionChanged: boolean;
  readonly independentSelectionChanged: boolean;
} {
  const selectionDiffers = !sameDraftSelection(before, after);
  return {
    selectionChanged:
      options.selectionNeedsProjection ||
      selectionDiffers ||
      options.pending?.selectionChanged === true,
    independentSelectionChanged:
      options.independentSelectionNeedsProjection ||
      selectionDiffers ||
      options.pending?.independentSelectionChanged === true,
  };
}

/** Keep a pending host body through metadata edits, but not a local body edit. */
function pendingAfterLocalDraftChange(
  pending: PendingHostDraftProjection | null,
  before: NewConversationModalDraftPatch,
  after: NewConversationModalDraftPatch,
): PendingHostDraftProjection | null {
  if (pending === null || before.generation === after.generation)
    return pending;
  if (before.content !== after.content) return null;
  return { ...pending, revision: after.revision };
}

function isAcceptedHostDraftTransition(
  before: NewConversationModalDraftPatch | undefined,
  after: NewConversationModalDraftPatch,
): after is NewConversationModalDraftPatch & {
  readonly draftId: string;
  readonly content: JsonContent;
} {
  return (
    after.draftId !== null &&
    after.content !== null &&
    after.generation === (before?.generation ?? 0) &&
    after.generation <= after.syncedGeneration &&
    (after.draftId !== before?.draftId || after.revision !== before.revision)
  );
}

function acceptedHostDraftProjection(
  before: NewConversationModalDraftPatch | undefined,
  after: NewConversationModalDraftPatch,
  fallbackContent: () => JsonContent,
  options: HostSelectionIntent & {
    readonly pending: PendingHostDraftProjection | null;
    readonly identityChanged: boolean;
  },
): PendingHostDraftProjection | null {
  if (!isAcceptedHostDraftTransition(before, after)) return null;
  const { pending, identityChanged } = options;
  const previousContent =
    before?.draftId !== after.draftId
      ? fallbackContent()
      : (before.content ?? fallbackContent());
  const bodyChanged =
    !sameDraftHostContent(previousContent, after.content) ||
    pending?.bodyChanged === true;
  const { selectionChanged, independentSelectionChanged } = mergedHostSelection(
    before?.selection,
    after.selection,
    options,
  );
  const resetHistory = identityChanged || pending?.resetHistory === true;
  if (!bodyChanged && !selectionChanged && !resetHistory) return null;
  return {
    draftId: after.draftId,
    revision: after.revision,
    bodyChanged,
    selectionChanged,
    independentSelectionChanged,
    resetHistory,
  };
}

function captureReadyForPress<T>(
  capture: T | null,
  press: WritePress,
  ready: boolean,
): capture is T {
  return capture !== null && !writePressEnded(press) && ready;
}

/**
 * The Epic remembers the workspace its new agent was created in, so the next
 * one opens there; a create with no workspace intent leaves the memory alone.
 */
function rememberCreatedEpicIntent(
  lifetime: AccountWriteLifetime,
  intent: WorktreeIntent | null,
  remember: (intent: WorktreeIntent) => void,
): void {
  if (intent === null) return;
  applyAccountWrite(lifetime, () => remember(intent));
}

function captureNewConversationDraft(epicId: string, hostId: string | null) {
  const patch =
    useNewConversationModalStore.getState().draftPatchesByEpicId[epicId];
  const delivery = captureMirroredDraftDelivery(
    patch?.draftId ?? null,
    patch?.ownerHostId ?? hostId,
  );
  return {
    patch,
    delivery:
      delivery === null || patch === undefined
        ? delivery
        : { ...delivery, source: newChatDraftTakeSource(epicId, patch) },
  };
}

type ModalFirstMessageHandoff = RegisterInitialChatHandoffInput &
  Required<Pick<RegisterInitialChatHandoffInput, "accountContext">>;

function registerModalFirstMessage(handoff: ModalFirstMessageHandoff) {
  const { hostId, userId, epicId, chatId, messageId, draftDeliveries } =
    handoff;
  const scope =
    hostId === null || userId === null || draftDeliveries === undefined
      ? null
      : { hostId, accountId: userId, epicId, chatId };
  const saved = registerInitialChatHandoff(handoff);
  const registered =
    saved &&
    trackDesktopChatDraftSend(scope, messageId, draftDeliveries, handoff);
  if (saved && !registered)
    useInitialChatHandoffStore.getState().consume(handoff);
  return { scope, registered };
}

function failModalHandoff(handoff: ModalFirstMessageHandoff): void {
  const { chatId, clientActionId } = handoff;
  useEpicCanvasStore.getState().clearChatTitlePending(chatId);
  // `markFailedByAction`, not `markFailed`: the handoff key is
  // {user, epic} only, so a SECOND create in this epic replaces the
  // entry while the first is still in flight - and an unguarded `markFailed`
  // would close the second agent's tab when the first one's rejection landed.
  // The by-action variant fails only the handoff still carrying these exact ids.
  useInitialChatHandoffStore
    .getState()
    .markFailedByAction(
      handoff,
      chatId,
      clientActionId,
      "Couldn't create the bot.",
    );
}

/** The host answered that it made no bot: its message goes back, its tab goes. */
function refuseModalCreate(
  scope: ChatDraftSendScope | null,
  handoff: ModalFirstMessageHandoff,
  sent: NewConversationModalDraftPatch | undefined,
  accountChosen: boolean,
): void {
  if (scope !== null)
    returnRefusedNewBotMessage(
      scope,
      {
        ...handoff,
        content: sent?.content ?? handoff.content,
        browserAnnotations: handoff.browserAnnotations ?? [],
        workspace: sent?.workspace ?? null,
        ...(accountChosen ? {} : { accountFollowsDefault: true as const }),
      },
      sent?.draftId ?? null,
    );
  failModalHandoff(handoff);
  // The sweep of tabs without a bot leaves those of another computer alone.
  const { hostId, epicId, chatId } = handoff;
  if (hostId !== null)
    useEpicCanvasStore
      .getState()
      .closeConfirmedDeletedAgentTiles(epicId, chatId, hostId, null);
}

/** What the preparation of a document settled for the create it goes out in. */
interface SuppliedDraftBytes {
  /**
   * Whether the document still carries hash-only image nodes for the host to
   * materialize out of this account's draft-blob tier -
   * `epic.createChat@1.2`'s `attachmentsByHash`.
   *
   * Handed over rather than re-derived by the create, because only the
   * preparation knows the remaining hash-only nodes are host-CONFIRMED rather
   * than simply unresolved, and the two look identical in the document.
   */
  readonly attachmentsByHash: boolean;
  readonly files: SuppliedFiles;
}

function createContentOrTold(
  content: JsonContent,
  supplied: SuppliedDraftBytes,
): SendableContent | null {
  return sendableOrTold(
    supplied.attachmentsByHash ? stripInlineImageHashes(content) : content,
    supplied.files,
  );
}

/** `epic.createChat@1.5`: the first message carries the annotation sidecar. */
function modalInitialMessage(
  handoff: ModalFirstMessageHandoff,
  content: SendableContent,
  attachmentsByHash: boolean,
  browserAnnotations: readonly BrowserAnnotationRecord[],
): (CreateChatInitialMessageV15 & SendableMessage) | null {
  if (handoff.userId === null) return null;
  return {
    messageId: handoff.messageId,
    clientActionId: handoff.clientActionId,
    content,
    sender: { type: "user", userId: handoff.userId },
    settings: handoff.settings,
    accountContext: handoff.accountContext,
    sentFromHostId: readLocalHostIdSnapshot(),
    ...(attachmentsByHash ? { attachmentsByHash: true } : {}),
    ...(browserAnnotations.length > 0
      ? { browserAnnotations: [...browserAnnotations] }
      : {}),
  };
}

function modalDraftIdentity(
  userId: string | null,
  draft: NewConversationModalDraftPatch | undefined,
) {
  return {
    userId,
    draftId: draft?.draftId ?? null,
    revision: draft?.revision ?? 0,
  };
}

/** A remount loses the mutation observer, but the submitted revision and
 * any capture still being sent remain in the mutation cache. */
function createCarriesDraft(
  variables: unknown,
  epicId: string,
  identity: ModalDraftIdentity,
  capture: readonly BrowserAnnotationRecord[],
): boolean {
  if (
    typeof variables !== "object" ||
    variables === null ||
    !("epicId" in variables) ||
    variables.epicId !== epicId ||
    !("modalDraft" in variables)
  )
    return false;
  const submitted = variables.modalDraft;
  if (
    typeof submitted !== "object" ||
    submitted === null ||
    !("userId" in submitted) ||
    submitted.userId !== identity.userId
  )
    return false;
  if (
    "draftId" in submitted &&
    submitted.draftId === identity.draftId &&
    "revision" in submitted &&
    submitted.revision === identity.revision
  )
    return true;
  return (
    "initialMessage" in variables &&
    sharesCapture(variables.initialMessage, capture)
  );
}

function sharesCapture(
  message: unknown,
  capture: readonly BrowserAnnotationRecord[],
): boolean {
  if (
    typeof message !== "object" ||
    message === null ||
    !("browserAnnotations" in message) ||
    !Array.isArray(message.browserAnnotations)
  )
    return false;
  const sent: readonly unknown[] = message.browserAnnotations;
  return sent.some(
    (record) =>
      typeof record === "object" &&
      record !== null &&
      "annotationId" in record &&
      capture.some(({ annotationId }) => annotationId === record.annotationId),
  );
}

function registerDeferredChatWorkspace(input: {
  readonly deferred: boolean;
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
  readonly messageId: string;
  readonly queryClient: QueryClient;
}): void {
  const { deferred, epicId, chatId, hostId, messageId, queryClient } = input;
  if (!deferred) return;
  // The tile may open before the deferred create publishes its workspace.
  markEpicCreateSeedPending(epicId, chatId, {
    hostId,
    seededMessageId: messageId,
    seedRows: false,
    heldForDeferredCreate: false,
    release: () => {
      void queryClient.invalidateQueries({
        queryKey: hostQueryKeys.method<
          HostRpcRegistry,
          "worktree.listBindingsForEpic"
        >(hostId, "worktree.listBindingsForEpic", { epicId }),
      });
    },
  });
}

/** A card alone is a message, as it is in a chat composer. */
function useHasSubmittableContent(
  epicId: string,
  seed: NewConversationModalSeed,
): boolean {
  const hasText = useNewConversationModalStore((state) =>
    contentIsSubmittable(
      state.draftPatchesByEpicId[epicId]?.content ?? seed.content,
    ),
  );
  const hasCards = useNewConversationAnnotations(epicId).length > 0;
  return hasText || hasCards;
}

/** A file still uploading holds send, as an image still preparing does. */
function useHasPendingFileAttachment(
  epicId: string,
  seed: NewConversationModalSeed,
): boolean {
  return useNewConversationModalStore((state) =>
    containsPendingFileAttachment(
      state.draftPatchesByEpicId[epicId]?.content ?? seed.content,
    ),
  );
}

/**
 * Isolated subscriber for the live draft content. The editor rewrites content
 * on every keystroke; keeping that subscription here (rather than in
 * `NewConversationModalBody`) means only the attachment strip re-renders while
 * typing - the toolbar / workspace controls / editor wrapper stay put.
 */
function NewConversationModalAttachmentStrip(props: {
  readonly epicId: string;
  readonly tabId: string;
  readonly hostId: string | null;
  readonly seedContent: JsonContent;
  readonly onRemoveImage: (id: string) => void;
}) {
  const content = useNewConversationModalStore(
    (state) =>
      state.draftPatchesByEpicId[props.epicId]?.content ?? props.seedContent,
  );
  // Draft custody FIRST, the epic replica behind it. Everything in this strip
  // is a draft the user has not sent yet, and `useEpicImageFetcher` has no
  // local-store leg - so a hash-only chip whose bytes are sitting in this very
  // window's image partition renders blank through it. The epic leg stays
  // because a draft opened here can carry a hash this epic genuinely holds.
  const fetcher = useDraftFirstImageFetcher(
    useEpicImageFetcher(),
    props.hostId,
  );
  // The cards a selection sent to "New chat" brought along, beside the images.
  const annotations = useNewConversationAnnotations(props.epicId);
  const annotationImageFetcher = useLandingImageFetcher();
  return (
    <>
      <VisibleDraftImagePrefetch content={content} active />
      <AttachmentStrip
        content={content}
        onRemoveImage={props.onRemoveImage}
        fetcher={fetcher}
        leadingAttachments={
          annotations.length > 0 ? (
            <div data-testid="browser-annotation-cards" className="contents">
              {annotations.map((record) => (
                <BrowserAnnotationCard
                  key={record.annotationId}
                  record={record}
                  onRemove={(annotationId) => {
                    const viewer = signedInUserId();
                    if (viewer === null) return;
                    setNewConversationAnnotations(
                      props.epicId,
                      viewer,
                      readNewConversationAnnotations(props.epicId).filter(
                        (capture) => capture.annotationId !== annotationId,
                      ),
                    );
                  }}
                  imageFetcher={annotationImageFetcher}
                  sessionObjectUrl={sessionObjectUrl}
                  opensIn={{
                    epicId: props.epicId,
                    // The dialog covers what opens, and keeps its draft.
                    onOpen: () =>
                      closeRequestOwnedBy(props.epicId, props.tabId, true),
                  }}
                />
              ))}
            </div>
          ) : undefined
        }
        // This composer is hash-first now, so a just-pasted chip has no epic
        // attachment to fetch - its bytes are in this window's composer store,
        // and the session object-URL is what paints it without a placeholder
        // frame. It also covers a restored draft, because pulling the blobs back
        // off the host (`readDraftBlobsIntoLocalStore`) seeds the same session
        // entry. The epic fetcher still answers for hashes that came from a quote
        // seed, which address the epic store and were never local.
        sessionObjectUrl={sessionObjectUrl}
      />
    </>
  );
}

interface NewConversationModalActionProps {
  readonly epicId: string;
  readonly tabId: string;
  // `null` for a top-level conversation (chats-panel `+`, ⌘K); a chat id when
  // adding a CHILD (per-row `+` in the chats tree). Both use this one trigger.
  readonly parentId: string | null;
  readonly size: "icon-xs" | "icon-sm";
  readonly disabled: boolean;
  readonly disabledTooltip: string | null;
  readonly triggerLabel: string;
  readonly triggerTestId: string;
  readonly actionRevealClassName: string;
}

/**
 * The single "+" trigger for the New Conversation modal, shared by the chats
 * panel header (top-level) and each chat row (child).
 */
export function NewConversationModalAction(
  props: NewConversationModalActionProps,
) {
  const { disabled, epicId, parentId, tabId } = props;
  const openModal = useNewConversationModalOpenStore((state) => state.open);
  const handleOpen = useCallback((): void => {
    if (disabled) return;
    openModal({
      epicId,
      tabId,
      placement: null,
      parentId,
      // Names no host: the modal resolves its own placement
      // (`useEpicConversationPlacement`), with the picker live. Naming one
      // here would freeze the picker for a trigger that has no machine in
      // mind.
      hostId: null,
    });
  }, [disabled, epicId, openModal, parentId, tabId]);
  // Activation while aria-disabled stays blocked via `handleOpen`'s early
  // return; see `disabled-presentation.ts` for why native `disabled` can't
  // carry the tooltip.
  const { ariaDisabled, nativeDisabled } = resolveDisabledPresentation(
    props.disabled,
    props.disabledTooltip,
  );
  const trigger = (
    <Button
      type="button"
      variant="muted"
      size={props.size}
      aria-label={props.triggerLabel}
      aria-disabled={ariaDisabled ? true : undefined}
      data-testid={props.triggerTestId}
      className={cn(ARIA_DISABLED_TRIGGER_CLASS, props.actionRevealClassName)}
      disabled={nativeDisabled}
      onClick={handleOpen}
    >
      <Plus className={props.size === "icon-xs" ? "size-3" : "size-4"} />
    </Button>
  );

  if (props.disabled) {
    return (
      <TooltipWrapper
        label={props.disabledTooltip}
        side="top"
        sideOffset={undefined}
        align={undefined}
      >
        {trigger}
      </TooltipWrapper>
    );
  }

  return trigger;
}

function closeRequestOwnedBy(
  epicId: string,
  tabId: string,
  dismiss: boolean,
): void {
  const current = useNewConversationModalOpenStore.getState().request;
  if (
    current !== null &&
    current.epicId === epicId &&
    current.tabId === tabId
  ) {
    if (dismiss) closeNewConversationSandboxStage(epicId, tabId);
    useNewConversationModalOpenStore.getState().close();
    dropEmptyNewBotPick(epicId);
  }
}

/** A send hands its message to the task, so the modal resubmits nothing. */
function refuseSandboxResubmit(): StagedResubmit {
  return false;
}

/**
 * Per-tab host for the shared New Conversation modal. Mounted inside the epic
 * surface (so the modal's permission/connection gating and per-epic draft
 * store resolve to this epic) for as long as the tab is retained, and shows
 * the modal whenever the open-request store targets this epic + tab while
 * the tab is in front; every creation trigger - sidebar `+`, in-pane
 * PaneOpener, ⌘K palette - funnels through that one request.
 *
 * The body is one instance for its whole life: rendered here, through a
 * portal into a container this host owns, which the dialog attaches while it
 * is open and detaches when it closes. A send handed to a staged sandbox keeps
 * that instance mounted, detached and owning no keyboard, until the stage
 * settles, so the send happens though the modal closed or the tab went to
 * the background; reopening attaches the same instance again.
 */
function releaseNamedHostFor(
  request: NewConversationModalOpenRequest,
): (() => boolean) | undefined {
  const { hostId, requiresNamedHost } = request;
  if (hostId === null || requiresNamedHost === true) return undefined;
  return () => {
    if (
      !readPoolComputerUnavailable(hostId) ||
      !useNewConversationModalOpenStore.getState().releaseNamedHost(request)
    )
      return false;
    useNewConversationModalStore.getState().setPlacedHost(request.epicId, null);
    return true;
  };
}

export function NewConversationModalHost(props: {
  readonly epicId: string;
  readonly tabId: string;
}) {
  const { epicId, tabId } = props;
  const active = useEpicSurfaceActive();
  const request = useNewConversationModalOpenStore((state) => state.request);
  const ownedRequest =
    request !== null && request.epicId === epicId && request.tabId === tabId
      ? request
      : null;
  // One box for one draft: two do not follow each other, and could both send.
  const endedChatId = useEndedChatInTab(epicId, tabId);
  const isOpen = active && ownedRequest !== null && endedChatId === null;
  useEffect(() => {
    if (ownedRequest === null || endedChatId === null) return;
    useNewConversationModalOpenStore.getState().close();
    openNewBotInTile(endedChatId, ownedRequest);
  }, [endedChatId, ownedRequest]);
  // The modal belongs to the tab in front. A tab that goes to the background,
  // or unmounts, while it owns the open request clears it - otherwise the
  // global request lingers with no live dialog to dismiss it and the modal
  // re-pops when the user returns to this tab. Only on leaving the front: a
  // request filed for a tab before it comes to the front is shown once it does.
  const wasActiveRef = useRef(active);
  useEffect(() => {
    const wasActive = wasActiveRef.current;
    wasActiveRef.current = active;
    if (wasActive && !active) closeRequestOwnedBy(epicId, tabId, false);
  }, [active, epicId, tabId]);
  useEffect(
    () => () => closeRequestOwnedBy(epicId, tabId, false),
    [epicId, tabId],
  );
  const handingOff = useNewBotHandoffPending(epicId, tabId);
  // The request the body was opened with, kept while its send is handed off,
  // hidden or reopened from another trigger: the send still lands where it
  // was asked to. A request filed meanwhile is held, and becomes the body's
  // once the handoff settles.
  const [bodyRequest, setBodyRequest] = useState(isOpen ? ownedRequest : null);
  if (isOpen && !handingOff && ownedRequest !== bodyRequest) {
    setBodyRequest(ownedRequest);
  }
  const mountBody = (isOpen || handingOff) && bodyRequest !== null;
  const [bodyContainer] = useState(() => {
    const element = document.createElement("div");
    element.style.display = "contents";
    return element;
  });
  const attachBody = useCallback(
    (slot: HTMLDivElement | null) => {
      if (slot === null) bodyContainer.remove();
      else slot.appendChild(bodyContainer);
    },
    [bodyContainer],
  );
  // See `NewConversationModalDialog`: published by the open dialog's content.
  const dismissPickerRef = useRef<(() => boolean) | null>(null);
  // The body is a React SIBLING of the dialog (the portal below), so Radix's
  // own "was this pointer-down inside my React tree" check on the dialog never
  // sees the body's events. React still routes events from the body's DOM
  // (nested inside the dialog's node) through the dialog's React capture, so
  // plain clicks in the body are fine - but an overlay the body opens that
  // portals to `document.body`, such as the @/slash menu and the GitHub filter
  // it opens, is neither in the dialog's DOM nor in its React tree, and the
  // dialog dismissed itself on every click in it. The body's React capture
  // sees those (React capture follows portals), so it records the pointer-down
  // here and the dialog declines to treat that same event as an outside
  // interaction.
  const bodyPointerDownRef = useRef<Event | null>(null);
  const [overlayBoundaryEl, setOverlayBoundaryEl] =
    useState<HTMLElement | null>(null);
  // The composer picker store outlives the body's focus-driven unmount. A fresh
  // store is minted each time the modal opens, so a reopened modal starts
  // clean, while it survives focus toggles within one open session.
  const [transientSession, setTransientSession] = useState<
    NewConversationTransientState & { readonly open: boolean }
  >(() => ({ open: isOpen, pickerStore: createComposerPickerStore() }));
  if (isOpen !== transientSession.open) {
    setTransientSession((prev) =>
      isOpen
        ? { open: true, pickerStore: createComposerPickerStore() }
        : { ...prev, open: false },
    );
  }
  const transient = useMemo<NewConversationTransientState>(
    () => ({ pickerStore: transientSession.pickerStore }),
    [transientSession.pickerStore],
  );
  // Hidden, the body's own overlays (a toolbar popover left open, a menu)
  // un-present with it, and re-present intact when it is shown again: a tab
  // can be activated from outside the page, with no input that would have
  // dismissed them.
  const concealed = usePortalConcealed() || !isOpen;
  // Closes the request the send was made from, never one filed after it was
  // handed off.
  const onSubmitted = useCallback(() => {
    const store = useNewConversationModalOpenStore.getState();
    if (bodyRequest !== null && store.request === bodyRequest) store.close();
  }, [bodyRequest]);
  return (
    <>
      <NewConversationModalDialog
        open={isOpen}
        onOpenChange={(next) => {
          if (!next) closeRequestOwnedBy(epicId, tabId, true);
        }}
        dismissPickerRef={dismissPickerRef}
        bodyPointerDownRef={bodyPointerDownRef}
        onOverlayBoundary={setOverlayBoundaryEl}
        attachBody={attachBody}
      />
      {mountBody
        ? createPortal(
            <div
              className="contents"
              onPointerDownCapture={(event) => {
                bodyPointerDownRef.current = event.nativeEvent;
              }}
            >
              <DialogOverlayBoundaryContext.Provider value={overlayBoundaryEl}>
                <PortalConcealmentProvider value={concealed}>
                  <SurfaceActivityProvider active>
                    <KeyboardOwnerContext value={isOpen}>
                      <NewConversationTransientContext.Provider
                        value={transient}
                      >
                        <NewConversationModalBody
                          key={bodyRequest.box}
                          epicId={epicId}
                          tabId={tabId}
                          placement={bodyRequest.placement}
                          parentId={bodyRequest.parentId}
                          hostId={bodyRequest.hostId}
                          releaseNamedHost={releaseNamedHostFor(bodyRequest)}
                          modelPickerHarnessId={
                            bodyRequest.modelPickerHarnessId
                          }
                          dismissPickerRef={dismissPickerRef}
                          inTile={false}
                          onSubmitted={onSubmitted}
                        />
                      </NewConversationTransientContext.Provider>
                    </KeyboardOwnerContext>
                  </SurfaceActivityProvider>
                </PortalConcealmentProvider>
              </DialogOverlayBoundaryContext.Provider>
            </div>,
            bodyContainer,
          )
        : null}
    </>
  );
}

function NewConversationModalDialog(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly dismissPickerRef: RefObject<(() => boolean) | null>;
  /** The last pointer-down inside the body's React tree; see the host. */
  readonly bodyPointerDownRef: RefObject<Event | null>;
  readonly onOverlayBoundary: (element: HTMLElement | null) => void;
  /** Attaches the host's body container to the open dialog's body slot. */
  readonly attachBody: (slot: HTMLDivElement | null) => void;
}) {
  const {
    open,
    onOpenChange,
    dismissPickerRef,
    bodyPointerDownRef,
    onOverlayBoundary,
    attachBody,
  } = props;
  // Opt this modal out of the keybinding provider's dialog block so the nested
  // model picker's ⌘/⌥ leader-digit shortcuts and hints fire while it's open
  // (see `isAnyDialogOpen` in keybinding-provider.tsx). The modal owns no leader
  // shortcuts itself, so an absorber scope claims both leaders while open -
  // closed-picker leader digits are swallowed here instead of switching the
  // tabs behind the modal, and the picker's own scope layers on top when open.
  useLeaderScopeAbsorber(open, LEADER_SCOPE_NEW_CONVERSATION_MODAL);
  // The composer's @/slash picker (see `ComposerMenu`) is a plain portalled
  // floating menu, not a Radix dismissable layer, so Radix can't coordinate
  // Escape with it. Radix's escape listener runs first (document, capture) and
  // dismisses the dialog; preventing that needs `preventDefault`, but that also
  // suppresses ProseMirror's keydown (it ignores defaultPrevented events), so
  // the picker's own Escape-close never fires. The body publishes an imperative
  // dismiss here: while a picker is open we close it ourselves and preventDefault
  // (first Escape closes only the picker); once it's closed the call returns
  // false and Escape falls through to dismiss the dialog (second Escape).
  //
  // The body's popovers (the model picker, the workspace controls) run no
  // scroll-lock of their own. Portalled to `document.body` they land as a DOM
  // sibling of this dialog, and the dialog's scroll-lock swallows wheel input
  // over their lists (see `DialogOverlayBoundaryContext`). Publishing this
  // dialog's own content node lets them portal inside it instead, so the lock
  // recognizes their content as its own.
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        ref={onOverlayBoundary}
        // Capped to the band `top-safe-center-y` centres it in - that token and
        // `--spacing-safe-dvh` measure the same region, so the two agree by
        // construction - less a 1rem gutter at each end. Without a cap the card
        // grew with the draft and, being `-translate-y-1/2`, spilled off BOTH
        // edges of the screen with nothing to scroll: on a phone the first
        // typed lines simply left the box. The scroll lives on the body
        // wrapper below rather than here, because the body's popovers portal
        // into THIS node (see `DialogOverlayBoundaryContext`)
        // and an overflow container that is also their containing block - this
        // one is, it carries a transform - would clip them.
        className="flex max-h-[calc(var(--spacing-safe-dvh)-2rem)] w-[min(92vw,48rem)] max-w-[min(92vw,48rem,var(--safe-area-width))] flex-col overflow-visible sm:max-w-[min(92vw,48rem)]"
        data-testid="epic-sidebar-new-conversation-modal"
        data-leader-scope={LEADER_SCOPE_NEW_CONVERSATION_MODAL}
        // A pointer-down the body's React tree already saw is the body's own
        // (the body's menus portal to `document.body` and would otherwise read
        // as outside; see `bodyPointerDownRef`). The host switcher's list
        // carries its own marker, so it reads as inside wherever it portalled
        // (see `host-switcher-portal.ts`). Dismissing on either would throw
        // away the form someone is in the middle of filling, for the crime of
        // choosing a model or a host in it.
        onInteractOutside={(event) => {
          if (
            event.detail.originalEvent === bodyPointerDownRef.current ||
            isHostSwitcherListInteraction(event.target)
          ) {
            event.preventDefault();
          }
        }}
        showCloseButton={false}
        onEscapeKeyDown={(event) => {
          if (dismissPickerRef.current?.() === true) {
            event.preventDefault();
          }
        }}
      >
        <DialogClose asChild>
          <Button
            type="button"
            variant="muted"
            size="icon-sm"
            aria-label="Close"
            className="absolute right-0 top-0 z-10 size-6 -translate-y-1/2 translate-x-1/2 rounded-full border-border/70 bg-popover opacity-70 shadow-sm transition-opacity hover:opacity-100 focus-visible:opacity-100"
          >
            <XIcon className="size-3.5" />
          </Button>
        </DialogClose>
        <DialogTitle className="sr-only">New bot</DialogTitle>
        {open ? (
          <div
            ref={attachBody}
            className="-m-1 min-h-0 flex-1 overflow-y-auto p-1"
            data-testid="epic-sidebar-new-conversation-modal-body"
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function NewConversationModalHeader(props: { readonly inTile: boolean }) {
  if (props.inTile) return null;
  return (
    <div className="text-sm font-medium text-foreground">Start a new bot</div>
  );
}

interface SubmitReentry {
  readonly account: ComposerSubmitAccount;
  readonly draftId: string | null;
  readonly press: WritePress;
}

/** What a send from the box became. */
export type NewBotSent =
  | {
      readonly kind: "chat";
      readonly chatId: string;
      readonly hostId: string;
    }
  /** A message held until its sandbox takes it. */
  | { readonly kind: "held"; readonly sendId: string }
  /** `Open terminal instead`: the box keeps its draft. */
  | { readonly kind: "terminal" };

interface NewConversationModalBodyProps {
  readonly epicId: string;
  readonly tabId: string;
  readonly placement: ExplicitTilePlacement | null;
  readonly parentId: string | null;
  /** Caller-named host to create on; `null` lets this Epic own placement. */
  readonly hostId: string | null;
  readonly releaseNamedHost?: () => boolean;
  readonly modelPickerHarnessId?: GuiHarnessId;
  readonly dismissPickerRef: RefObject<(() => boolean) | null>;
  /**
   * Drawn in a chat's tile and not in the dialog: with no title, and focused
   * by the tile's activation.
   */
  readonly inTile: boolean;
  readonly onSubmitted: (sent: NewBotSent) => void;
}

export function NewConversationModalBody(props: NewConversationModalBodyProps) {
  const { epicId, hostId } = props;
  // A named request releases its host at the start of a manual choice.
  // That transition must not offer a second sandbox while the first starts.
  const [openedForHost] = useState(hostId);
  const composerPlacement = useEpicConversationPlacement({
    epicId,
    overrideHostId: hostId,
  });
  const namedUnavailable = usePoolComputerUnavailable(hostId);
  const nothingTakesIt = useNewBotHostUnavailable(
    composerPlacement.target.resolvedHostId,
  );
  // The stage outlives the sandbox's resting state: it holds the composer in
  // place from the wake until its computer is ready.
  const wakesSandbox =
    useStagedSandbox(newConversationSurfaceKey(epicId))?.target.kind ===
    "existing";
  const sandboxOnItsWay = useTaskSandboxOnItsWay(epicId);
  if (
    namedUnavailable &&
    hostId !== null &&
    props.releaseNamedHost !== undefined
  ) {
    return (
      <>
        <NewConversationModalHeader inTile={props.inTile} />
        <PoolComposerActions
          epicId={epicId}
          surfaceKey={newConversationSurfaceKey(epicId)}
          releaseNamedHost={props.releaseNamedHost}
          releaseNamedHostOnConnect={props.releaseNamedHost ?? null}
          afterSandboxReady={null}
          place={(selectedHostId) => {
            const tabs = useEpicCanvasStore.getState();
            if (
              tabs.openTabOrder.includes(props.tabId) &&
              tabs.tabsById[props.tabId]?.epicId === epicId
            ) {
              useSurfaceHostSelectionStore
                .getState()
                .setSelection(newBotSurfaceKey(epicId), selectedHostId);
            }
          }}
          watchPlacement={(onSuperseded) =>
            useNewConversationModalOpenStore.subscribe(({ request }) => {
              if (
                request?.epicId === epicId &&
                (request.tabId !== props.tabId ||
                  request.parentId !== props.parentId ||
                  request.hostId !== null)
              ) {
                onSuperseded();
              }
            })
          }
        />
      </>
    );
  }
  const poolUnavailable = hostId === null && nothingTakesIt && !wakesSandbox;
  const needsSandbox =
    composerPlacement.nothingCanTake && !wakesSandbox && !sandboxOnItsWay;
  return (
    <ComputerNewConversationModalBody
      {...props}
      composerPlacement={composerPlacement}
      poolUnavailable={poolUnavailable}
      sendHeld={poolUnavailable || composerPlacement.ownerPending}
      allowSandboxDefault={openedForHost === null}
      needsSandbox={needsSandbox}
    />
  );
}

/** In a tile the box has a chat composer's room, not the dialog's. */
function newBotEditorClass(inTile: boolean): string {
  return inTile ? CHAT_EDITOR_CLASS : COMPOSER_EDITOR_CLASSNAME;
}

/** Show Send as pending while attaching a computer or uploading files. */
function SupplyingComposerBody({
  preparingSend,
  ...props
}: ComposerBodyProps & { readonly preparingSend: boolean }): ReactNode {
  return (
    <ComposerBody
      {...props}
      canSubmit={preparingSend ? false : props.canSubmit}
      attachmentPending={props.attachmentPending || preparingSend}
    />
  );
}

function ComputerNewConversationModalBody(
  props: NewConversationModalBodyProps & {
    readonly composerPlacement: EpicConversationPlacement;
    readonly poolUnavailable: boolean;
    /** No host can take the bot, or this machine's owner is still being read. */
    readonly sendHeld: boolean;
    readonly allowSandboxDefault: boolean;
    /** Nothing can take the bot, and no sandbox is on its way to. */
    readonly needsSandbox: boolean;
  },
) {
  const takeWritePress = useWritePress();
  const supplyMessageFiles = useSupplyMessageFiles();
  const {
    epicId,
    tabId,
    placement,
    parentId,
    hostId,
    dismissPickerRef,
    inTile,
    onSubmitted,
  } = props;
  const isMobile = useIsMobileViewport();
  useAskedModelPicker(
    newConversationSurfaceKey(epicId),
    props.modelPickerHarnessId,
    null,
  );
  const permissionRole = useEpicPermissionRole();
  const connectionStatus = useEpicConnectionStatus();
  const isDisconnected = connectionStatus === "closed";
  const canMutate = isEditableRole(permissionRole) && !isDisconnected;
  const editorRef = useRef<ComposerPromptEditorHandle | null>(null);
  // Shown again after finishing a staged send hidden (`NewConversationModalHost`):
  // the editor took focus once, when it mounted, so it takes it back here.
  // Hidden, it closes its @/slash menu, which portals to the page and holds a
  // scroll lock rather than leaving with the dialog.
  const ownsKeyboard = use(KeyboardOwnerContext);
  const ownedKeyboardRef = useRef(ownsKeyboard);
  useEffect(() => {
    const owned = ownedKeyboardRef.current;
    ownedKeyboardRef.current = ownsKeyboard;
    if (ownsKeyboard && !owned && !inTile)
      editorRef.current?.focusAtEnd("reveal-caret");
    if (!ownsKeyboard && owned) editorRef.current?.dismissActiveSuggestion();
  }, [inTile, ownsKeyboard]);
  // A ref, not state: it has to stop a second Enter at once from starting a
  // second create for the same draft.
  const draftImagePrepFlight = useRef(false);
  // Only the button shows preparation. The press rechecks `canSubmit` before
  // creating the chat, so that check must stay independent.
  const [preparingSend, setPreparingSend] = useState(false);
  // Closing the dialog ends the upload of a Send that has not gone out.
  const supplyEndRef = useRef<AbortController | null>(null);
  useEffect(() => () => supplyEndRef.current?.abort(), []);
  const captureImagePrepFlight = useRef(false);
  // Retry preparation once if the draft changed. Further edits keep the
  // draft intact until the person presses Send again.
  const submitReentryRequested = useRef(false);
  const submitReentryAttempt = useRef(0);
  // Consume each tick once in a layout effect so the retry uses the current
  // host and draft before another press of Send can interleave.
  const [submitReentryTick, setSubmitReentryTick] = useState(0);
  const handledSubmitReentryTick = useRef(0);
  const queuedSubmitReentry = useRef<SubmitReentry | null>(null);
  const startingReentry = useRef<SubmitReentry | null>(null);
  // The picker store is lifted onto the always-mounted dialog so it survives
  // this body's focus-driven unmount (see the transient context); the hook falls
  // back to a local store when rendered outside the dialog.
  const { pickerStore } = useNewConversationTransient();
  // Bridge the editor's imperative picker dismiss up to the dialog's Escape
  // handler (see `NewConversationModalDialog`). Returns true when a picker was
  // open and got closed, so the dialog keeps itself open for that Escape.
  // Cleared on unmount so a stale closure can never block dismissing the dialog.
  useEffect(() => {
    dismissPickerRef.current = () =>
      editorRef.current?.dismissActiveSuggestion() ?? false;
    return () => {
      dismissPickerRef.current = null;
    };
  }, [dismissPickerRef]);
  // Machine reads follow this epic's placement. Creates use the requester
  // captured for the same host, even if the window moves during a send.
  const { composerPlacement } = props;
  const sessionHostId = useEpicSessionHostId();
  const sessionHostClient = useEpicSessionHostClient();
  useNewChatDraftHost(epicId, sessionHostId);
  const resolvedHostId = composerPlacement.target.resolvedHostId;
  const hostClient = props.poolUnavailable
    ? null
    : composerPlacement.target.client;
  const submitTarget = composerPlacement.submitTarget;
  // Preparation can resume between a destination change and its passive
  // effects. Publish the latest host in the layout phase.
  const submitTargetRef = useRef(submitTarget);
  useLayoutEffect(() => {
    submitTargetRef.current = submitTarget;
  }, [submitTarget]);
  const hostLabelFor = composerPlacement.hostLabelFor;
  // A computer that runs an older Traycer takes no new chat from here: its
  // row needs an update, and a create aimed at it is refused before it is sent.
  const directoryList = useHostDirectoryList();
  const directoryHostIds = useMemo(
    () => (directoryList.data ?? []).map((entry) => entry.hostId),
    [directoryList.data],
  );
  const olderHostIds = useOlderTraycerHostIds(directoryHostIds);
  const olderHostRefusals = useMemo(
    () =>
      new Map(
        [...olderHostIds].map(
          (olderHostId) => [olderHostId, CHAT_FORK_NEEDS_UPDATE_WORD] as const,
        ),
      ),
    [olderHostIds],
  );
  const { seed: latestWorkspaceSeed, settled: workspaceSeedSettled } =
    useModalWorkspaceSeed({
      epicId,
      parentId,
      resolvedHostId,
      hostClient,
    });
  const seed = useNewConversationModalSeed(
    epicId,
    resolvedHostId,
    latestWorkspaceSeed,
  );
  const { settings: draftSettings, workspace: draftWorkspace } =
    useNewConversationDraftFields(epicId, seed);
  const hasSubmittableContent = useHasSubmittableContent(epicId, seed);
  const hasPendingFileAttachment = useHasPendingFileAttachment(epicId, seed);
  const [initialContent] = useState<JsonContent>(
    () =>
      useNewConversationModalStore.getState().draftPatchesByEpicId[epicId]
        ?.content ?? seed.content,
  );
  // Reseed the caret from the draft store on every (re)mount, so a focus
  // round-trip that unmounts this body restores the selection, not just bytes.
  const [initialSelection] = useState<{ from: number; to: number } | null>(
    () =>
      useNewConversationModalStore.getState().draftPatchesByEpicId[epicId]
        ?.selection ?? null,
  );
  const stagingKey = useMemo(
    () => newConversationModalStagingKey(resolvedHostId, epicId, parentId),
    [epicId, resolvedHostId, parentId],
  );
  const stagingKeyId = worktreeStagingKeyString(stagingKey);
  const stagedIntent = useWorktreeIntentStagingStore(
    (state) => state.intentByKey[stagingKeyId] ?? null,
  );
  const setContent = useNewConversationModalStore((state) => state.setContent);
  const setSelection = useNewConversationModalStore(
    (state) => state.setSelection,
  );
  const setSettings = useNewConversationModalStore(
    (state) => state.setSettings,
  );
  const clearDraft = useNewConversationModalStore((state) => state.clearDraft);
  // Record this epic's name on the draft patch so the drafts list can name
  // the row once no modal for this epic is mounted (the title comes from the
  // open-epic projector, which only exists while the epic is open). Keyed on
  // `draftId` as well as the title: the setter is a no-op until the patch
  // exists, which is the first keystroke, not this mount.
  const liveEpicTitle = useEpicTitle();
  const epicTitle = liveEpicTitle.length > 0 ? liveEpicTitle : null;
  const setNewChatEpicTitle = useNewConversationModalStore(
    (state) => state.setNewChatEpicTitle,
  );
  const draftId = useNewConversationModalStore(
    (state) => state.draftPatchesByEpicId[epicId]?.draftId ?? null,
  );
  useEffect(() => {
    if (draftId === null) return;
    setNewChatEpicTitle(epicId, epicTitle);
  }, [draftId, epicId, epicTitle, setNewChatEpicTitle]);
  const rememberEpicIntent = useWorktreeIntentMemoryStore(
    (state) => state.setEpicIntent,
  );
  const setGlobalRunSettings = useComposerRunSettingsStore(
    (state) => state.setGlobalRunSettings,
  );
  const setEpicRunSettings = useComposerRunSettingsStore(
    (state) => state.setEpicRunSettings,
  );
  const setAccountFollowsDefault = useNewConversationModalStore(
    (state) => state.setAccountFollowsDefault,
  );
  const handleToolbarSettingsChange = useCallback(
    (settings: ChatRunSettings, accountChosen: boolean): void => {
      setSettings(epicId, settings);
      setAccountFollowsDefault(epicId, !accountChosen);
    },
    [epicId, setAccountFollowsDefault, setSettings],
  );
  // Recheck a remembered account against the placement host. The draft
  // and last-run settings can outlive a profile.
  const ultracodeCarried = useUltracodeCarrierSupported(
    resolvedHostId,
    "epic.createChat",
  );
  // The key `useInTaskSandboxStagingSurface` stages under below; a named host
  // stages nothing.
  const stagedSurfaceKey =
    hostId === null ? newConversationSurfaceKey(epicId) : null;
  const startPick = useSandboxDefaultAgent({
    settingsSeed: draftSettings,
    hostId: resolvedHostId,
    stagedSurfaceKey,
  });
  const toolbarStore = useComposerToolbarStore(
    null,
    fallbackSeedSource(draftSettings, hostClient),
    handleToolbarSettingsChange,
    {
      hostClient,
      hostId: resolvedHostId,
      chatLineCarriesAutoMode: null,
      ultracodeCarried,
      stagedSurfaceKey,
      sendsToRestingSandbox: false,
      startPick,
      defaultsSignedOutAccount: true,
    },
  );
  // A stage's kept pick goes to this modal's draft, as its own emit does,
  // and skips the harness memory the emit also records. A layout effect: the
  // toolbar's catalog push that keeps the pick is a passive effect of the same
  // commit, and must find this installed.
  useLayoutEffect(() => {
    toolbarStore.setState({
      onShownPickKept: (settings) =>
        handleToolbarSettingsChange(
          settings,
          toolbarStore.getState().accountChosen,
        ),
    });
  }, [handleToolbarSettingsChange, toolbarStore]);
  // A draft whose account a person chose keeps it; otherwise its Terminal login
  // starts on the default account.
  const draftAccountFollowsDefault = useNewConversationModalStore((state) => {
    const patch = state.draftPatchesByEpicId[epicId];
    return (
      patch === undefined ||
      patch.settings === null ||
      patch.accountFollowsDefault === true
    );
  });
  useLayoutEffect(() => {
    toolbarStore.getState().setAccountChosen(!draftAccountFollowsDefault);
  }, [draftAccountFollowsDefault, toolbarStore]);
  const surfaceActive = useSurfaceActivity();
  const defaultAccountReady = useSignedOutTerminalDefaultAccount(
    toolbarStore,
    surfaceActive,
    hostClient,
    { hostId: resolvedHostId, waitFrom: "first-list" },
  );
  const harnessId = useStore(
    toolbarStore,
    (state) => state.selection.harnessId,
  );
  const profileId = useStore(
    toolbarStore,
    (state) => state.selection.profileId,
  );
  const profileRemoved = useProfilePinRemoved(
    hostClient,
    harnessId,
    profileId,
    surfaceActive,
  );
  const mentionIntent = useMemo(
    () =>
      effectiveWorktreeIntent({
        workspace: draftWorkspace,
        seedIntent: latestWorkspaceSeed?.intent ?? null,
        stagedIntent,
      }),
    [draftWorkspace, latestWorkspaceSeed, stagedIntent],
  );
  const rawMentionRoots = useMemo(
    () => mentionRootsFromWorktreeIntent(draftWorkspace.folders, mentionIntent),
    [draftWorkspace.folders, mentionIntent],
  );
  const mentionRoots = useWorkspaceMentionRoots(
    rawMentionRoots,
    false,
    resolvedHostId,
  );
  // A child belongs to the bot of the chat it is started under.
  const agentSkills = useMemo<AgentSkillsScope>(
    () => ({
      epicId,
      chat:
        parentId === null
          ? { kind: "new", botChatId: null }
          : { kind: "existing", chatId: parentId },
    }),
    [epicId, parentId],
  );
  useComposerPickerItems({
    pickerStore,
    stagedSurfaceKey: newConversationSurfaceKey(epicId),
    hostClient,
    settingsPending: false,
    harnessId,
    profileId,
    mentionRoots,
    currentEpicId: epicId,
    // The conversation is not created yet: it has no bot to leave out.
    currentChatId: null,
    agentSkills,
    isActive: true,
    // No chat exists yet, so there is nothing a `/btw` could fork.
    localSlashCommands: NO_LOCAL_SLASH_COMMANDS,
  });

  // Creates bind to the SUBMIT client: host-frozen for the resolved host, so a
  // derivation move between two awaits cannot re-point later RPCs. Reads above stay on the mutable read client on purpose.
  const createChat = useEpicCreateChatForHostClient(submitTarget.client);
  const draftCapture = useNewConversationAnnotations(epicId);
  const draftOwner = useAuthStore((state) => state.profile?.userId ?? null);
  const pendingCreates = useMutationStateOf(
    { mutationKey: epicMutationKeys.createChat(), status: "pending" },
    selectMutationVariables,
  );
  const draftCreatePending = useNewConversationModalStore((state) =>
    pendingCreates.some((variables) =>
      createCarriesDraft(
        variables,
        epicId,
        modalDraftIdentity(draftOwner, state.draftPatchesByEpicId[epicId]),
        draftCapture,
      ),
    ),
  );
  // Only for the deferred create's seed-hold release closure - this surface has
  // no query of its own. Captured here rather than inside the submit so the
  // closure the marker holds outlives this modal, which closes synchronously on
  // submit while the create is still in flight.
  const queryClient = useQueryClient();
  const attachTarget = useChatTargetAttachment(epicId, resolvedHostId, "modal");
  const attachmentNeeded = useRef(attachTarget !== null);
  useLayoutEffect(() => {
    attachmentNeeded.current = attachTarget !== null;
  }, [attachTarget]);
  const { isSubmitting, handStagedSandbox } = useStagedTaskAttachment({
    epicId,
    sessionHostId,
    placementHostId: resolvedHostId,
    sessionClient: sessionHostClient,
    placementClient: submitTarget.client,
    otherCreatePending: createChat.isPending || draftCreatePending,
  });
  const resolvedWorkspace = useResolvedWorkspaceFolders(
    draftWorkspace,
    hostClient,
    resolvedHostId,
  );
  const workspaceAvailability = useMemo(
    () =>
      deriveFolderlessAllowedWorkspaceAvailability(
        resolvedWorkspace.folders,
        resolvedWorkspace.isLoading,
        resolvedWorkspace.isError,
      ),
    [
      resolvedWorkspace.folders,
      resolvedWorkspace.isLoading,
      resolvedWorkspace.isError,
    ],
  );
  // A request that names its host stages nothing: naming the machine IS the
  // request. Otherwise the picker offers New sandbox rows keyed by this Epic's
  // placement pin.
  // `Open terminal instead`: the staged sandbox opens a terminal in this
  // task in place of an agent, and the modal closes with the draft kept.
  const openTerminalInstead = useCallback((): void => {
    const surfaceKey = newConversationSurfaceKey(epicId);
    const staged = readStagedSandbox(surfaceKey);
    if (staged === null) return;
    const settings = pickedRunSettings(toolbarStore.getState());
    void handStagedSandbox(
      surfaceKey,
      staged,
      () => {
        const handed = handPendingSandboxSend({
          fromSurfaceKey: surfaceKey,
          epicId,
          request: { kind: "terminal" },
          content: createEmptyNewConversationContent(),
          text: "",
          settings,
          epicConfirmed: true,
          now: Date.now(),
        });
        if (handed !== null) onSubmitted({ kind: "terminal" });
      },
      null,
    );
  }, [epicId, handStagedSandbox, onSubmitted, toolbarStore]);
  const sandboxStaging = useInTaskSandboxStagingSurface(
    epicId,
    newConversationSurfaceKey(epicId),
    hostId,
    "send",
  );
  useNewConversationReturnedSandbox(epicId, hostId);
  const { hosts } = useHostOptions();
  useStageRestingHost({
    surfaceKey: newConversationSurfaceKey(epicId),
    pickedHostId: composerPlacement.pin.selection,
    hosts,
    active: surfaceActive && hostId === null,
  });
  const canSuggestSandbox = surfaceActive && props.allowSandboxDefault;
  usePendingSandboxPlacement({
    epicId,
    hosts,
    active: canSuggestSandbox,
    hasDraft: hasSubmittableContent,
    pin: composerPlacement.pin,
  });
  usePoolSandboxDefault({
    hosts,
    surfaceKey: stagingSurfaceKey(sandboxStaging),
    landingDraftId: null,
    active: canSuggestSandbox,
    pinnedHostId: composerPlacement.pin.honoredSelection,
    unavailable: props.needsSandbox,
    thisComputerAllowed: composerPlacement.thisComputerAllowed,
    hasDraft: hasSubmittableContent,
  });
  const prestart = useNewConversationPrestart({
    epicId,
    hostId: accountPrestartHostId(
      props.sendHeld ? null : submitTarget.resolvedHostId,
      defaultAccountReady,
    ),
    hasSubmittableContent,
    stagedSurfaceKey: stagingSurfaceKey(sandboxStaging),
    toolbarStore,
    workspace: draftWorkspace,
    workspaceSeed: latestWorkspaceSeed,
    stagedIntent,
    workspaceSeedSettled,
  });
  const workspaceGate = useStagedWorkspaceGate(
    stagingSurfaceKey(sandboxStaging),
    workspaceAvailability,
    tabId,
  );
  const draftWorkspaceFolderCount = draftWorkspace.folders.length;
  const runnerHost = useRunnerHost();
  // The draft's files wait on the placement host when a person owns it. The
  // message brings them to any other computer the chat is created on.
  const putFileBlob = useDraftsPutFileBlob();
  const settleDraftFile = useCallback<FileNodeSettle>(
    (id, settlement) => {
      const store = useNewConversationModalStore.getState();
      const content =
        store.draftPatchesByEpicId[epicId]?.content ?? seed.content;
      const next = settleFileNodeInContent(content, id, settlement);
      if (next !== null) store.setContent(epicId, next);
    },
    [epicId, seed.content],
  );
  const fileRoute = useComposerFileRoute({
    hostId: resolvedHostId,
    client: hostClient,
    runsElsewhere: useSandboxPicked(stagingSurfaceKey(sandboxStaging)),
    putFileBlob,
    settleDraft: settleDraftFile,
  });
  const pathsReachTarget = useStagedTypedPathsReach(
    stagingSurfaceKey(sandboxStaging),
    resolvedHostId,
  );
  const paste = useComposerHashPaste(editorRef, {
    fileDrops: runnerHost.fileDrops,
    mentionRoots,
    fileRoute,
    pathsReachTarget,
  });
  const {
    ingestPastedComposerImages,
    reingestPendingImages,
    noteContentImages,
  } = useComposerPendingImageIngest({
    editorRef,
    runPendingImageJob: paste.runPendingImageJob,
    draftId: null,
  });
  const catchUpOnClear = useEditorEmptiesOnClear(editorRef, () => {
    const patch =
      useNewConversationModalStore.getState().draftPatchesByEpicId[epicId];
    return {
      content: patch?.content ?? seed.content,
      selection: patch?.selection ?? null,
    };
  });
  const projectedDraftChanged = useRef(false);
  const hostDraftChanged = useRef<PendingHostDraftProjection | null>(null);
  const syncProjectedDraft = useCallback(() => {
    const editor = editorRef.current;
    if (!projectedDraftChanged.current || editor === null || !editor.isReady())
      return;
    projectedDraftChanged.current = false;
    hostDraftChanged.current = null;
    const patch =
      useNewConversationModalStore.getState().draftPatchesByEpicId[epicId];
    editor.resetContent(
      patch?.content ?? seed.content,
      patch?.selection ?? null,
    );
  }, [epicId, seed.content]);
  const syncHostDraft = useCallback(() => {
    const editor = editorRef.current;
    const pending = hostDraftChanged.current;
    if (pending === null || editor === null || !editor.isReady()) return;
    const patch =
      useNewConversationModalStore.getState().draftPatchesByEpicId[epicId];
    if (
      patch?.draftId !== pending.draftId ||
      patch.content === null ||
      patch.revision !== pending.revision
    ) {
      hostDraftChanged.current = null;
      return;
    }
    if (
      editor.projectHostDraft(
        patch.content,
        patch.selection,
        pending.bodyChanged,
        {
          resetHistory: pending.resetHistory,
          applySelection: pending.selectionChanged,
          applySelectionIfEquivalent: pending.independentSelectionChanged,
        },
      ) &&
      hostDraftChanged.current === pending
    )
      hostDraftChanged.current = null;
  }, [epicId]);
  const syncRetiredDraft = useEffectEvent(syncProjectedDraft);
  const syncAcceptedHostDraft = useEffectEvent(syncHostDraft);
  useLayoutEffect(
    () =>
      useNewConversationModalStore.subscribe((state, previous) => {
        const before = previous.draftPatchesByEpicId[epicId];
        const after = state.draftPatchesByEpicId[epicId];
        if (before === after) return;
        if (isProjectingDraftRecord(NEW_CONVERSATION_DRAFTS_KEY)) {
          projectedDraftChanged.current = true;
          syncRetiredDraft();
          return;
        }
        const identityChanged = before?.draftId !== after?.draftId;
        const selectionIntent = carriedHostSelection(
          before,
          hostDraftChanged.current,
          identityChanged,
        );
        if (identityChanged) hostDraftChanged.current = null;
        if (after === undefined) return;
        if (before !== undefined)
          hostDraftChanged.current = pendingAfterLocalDraftChange(
            hostDraftChanged.current,
            before,
            after,
          );
        const projection = acceptedHostDraftProjection(
          before,
          after,
          () =>
            before?.draftId !== after.draftId
              ? (editorRef.current?.getJSON() ?? initialContent)
              : initialContent,
          {
            pending: hostDraftChanged.current,
            ...selectionIntent,
            identityChanged,
          },
        );
        if (projection === null) return;
        hostDraftChanged.current = projection;
        syncAcceptedHostDraft();
      }),
    [epicId, initialContent],
  );
  // A clear applied while the editor was being created removed the draft it
  // was created from: it starts afresh before its pending images are read.
  const handleEditorReady = useCallback(() => {
    catchUpOnClear();
    syncProjectedDraft();
    syncHostDraft();
    reingestPendingImages();
  }, [
    catchUpOnClear,
    reingestPendingImages,
    syncHostDraft,
    syncProjectedDraft,
  ]);
  const attachmentPending = composerAttachmentsHoldSend(
    paste,
    hasPendingFileAttachment,
  );
  const modelSlug = useStore(
    toolbarStore,
    (state) => state.selection.modelSlug,
  );
  const chipModel = useStore(toolbarStore, chipModelName);
  const packGate = useComposerPackGate(
    toolbarStore,
    { hostId: resolvedHostId, client: hostClient },
    harnessId,
    true,
  );
  const chooseAnotherHostLabel = useStageFallbackHostLine(resolvedHostId);
  const {
    hint: agentHint,
    blocked: agentBlocked,
    sendRefusal,
    stagedSignInCheck,
    checking: stagedCatalogueNotice,
  } = usePlacementAgentGates({
    packGate,
    harnessId,
    modelSlug,
    chipModel,
    chooseAnotherHostLabel,
    active: true,
    stagedAhead: workspaceGate.stagedAhead,
    defaultAccountReady,
    profileRemoved,
    stagedSurfaceKey: stagingSurfaceKey(sandboxStaging),
    onOpenTerminalInstead: openTerminalInstead,
    onChooseAnotherHost: () => {
      const stageKey = newConversationSurfaceKey(epicId);
      letGoOfStagedNewBotHost(stageKey);
      void useStagedSandboxStore
        .getState()
        .pick(stageKey, null, resolvedHostId);
      dismissHostNotice();
    },
  });
  const canSubmit =
    !agentBlocked &&
    composerDraftReadyToSend({
      canMutate,
      isSubmitting,
      attachmentPending,
      workspaceGate,
      poolUnavailable: props.sendHeld,
      hasSubmittableContent,
    });
  // The staged sandbox's send (the sandboxes plan). Its phase 2 resubmits from
  // this body, which `NewConversationModalHost` keeps mounted until the stage
  // settles, though the modal closes. `handleSubmit` is declared below and
  // reads this hook, hence the ref.
  const { openTile } = useEpicTileNavigation();
  const stagedTerminal = useMemo(
    () => ({
      epicId,
      open: (
        target: TerminalLaunchTarget,
        provenance: NestedFocusProvenance,
      ) => {
        openTile(
          tileIntent(
            mintNewEpicTerminalTile({ ...target, epicId }),
            { tabId },
            "explicit",
            "direct_ui",
          ),
          provenance,
        );
      },
    }),
    [epicId, openTile, tabId],
  );
  // Phase 2 settles once the new host's catalog has answered, so the line says
  // the sandbox is awake and what it can run.
  const catalogSettled = useStore(toolbarStore, (s) =>
    catalogSettledFor(s, resolvedHostId),
  );
  // Folders picked on the old host are not the new one's: the draft takes the
  // new host's workspace, which starts empty, before the resubmit.
  const prepareSandboxHandoff = useCallback((): void => {
    useNewConversationModalStore.getState().setWorkspace(epicId, null);
  }, [epicId]);
  useStagedSandboxHandoff({
    surfaceKey: stagingSurfaceKey(sandboxStaging),
    resolvedHostId,
    canSubmit: catalogSettled && canSubmit,
    submit: refuseSandboxResubmit,
    prepareHandoff: prepareSandboxHandoff,
    // The epic's tabs share its stage; the handoff is the sending tab's,
    // gone with its host (the tab closed).
    ownerId: tabId,
    watchOwner: ownerGoneOnUnmount,
  });
  const stagedSend = useStagedSandboxSend({
    surfaceKey: stagingSurfaceKey(sandboxStaging),
    terminal: stagedTerminal,
    taskId: epicId,
    ownerId: tabId,
    // The draft is the epic's, so any tab's body holds the one that sent.
    claimsSend: true,
    chooseAnotherHostLabel,
    onChooseModel: undefined,
  });
  // §54 refusal copy, as on the landing composer. The G4 re-point used to
  // share this slot; it narrates as a toast now, and only when it actually
  // reset staged intent.
  const {
    notice: hostNotice,
    raise: raiseHostNotice,
    raiseSendRefusal,
    dismiss: dismissHostNotice,
  } = useComposerHostNotice(resolvedHostId, sendRefusal);
  const {
    beforeSubmit: takeDraftStart,
    noteEdit: noteSandboxEdit,
    line: sandboxChoice,
    picker: sandboxPicker,
  } = useDraftSandboxStart({
    surfaceKey: stagingSurfaceKey(sandboxStaging),
    ownerId: tabId,
    eligible: canPrepareDraftSandbox({
      active: surfaceActive,
      canMutate,
      isSubmitting,
      hostStarting: false,
    }),
    signIn: stagedSignInCheck,
    refused: raiseSendRefusal,
    hasDraft: hasSubmittableContent,
    preparation: stagedSend.preparation,
  });
  const composerDisabledHint =
    mutationDisabledHint(permissionRole, isDisconnected) ??
    workspaceGate.disabledHint ??
    agentHint;
  const taskLoaded = useMaybeEpicStore((state) => state.snapshotLoaded, false);
  // The PASTE filter drops a hash-only node whose bytes are nowhere: it keeps
  // one this window's image store holds, and every one before the task loads.
  const hasPastedImageBytes = useCallback(
    (hash: string) => hasLandingImageBytes(hash) || !taskLoaded,
    [taskLoaded],
  );
  const { dictationControl, dictationPreparing } = useComposerDictation({
    editorRef,
    isActive: true,
  });
  // The workspace picker browses the host the chat will be CREATED on - the
  // placement's resolved host, whichever tier answered. Keying this on the raw
  // request field would leave every unnamed request on the app-wide host while
  // the create went to the Epic's: the user could pick a folder that does not
  // exist over there, and the latest-workspace seed below would be skipped.
  // Only a CALLER-NAMED host is fixed. An ordinary new-chat request owns its
  // placement, so the selected scope keeps the picker live and keeps a pick
  // for this task's draft rather than moving the window.
  const workspaceHostScope: HostWorkspaceControlsHostScope =
    modalWorkspaceHostScope({
      resolvedHostId,
      hostClient,
      callerNamedHost: hostId !== null,
      onSelect: composerPlacement.pin.setSelection,
      refusalByHostId: olderHostRefusals,
    });
  const workspaceControls = (
    <ActiveHostWorkspaceControls
      sandboxStaging={sandboxStaging}
      folderless={false}
      disabled={false}
      stagingKey={stagingKey}
      layout="inline"
      workspaceSeed={draftWorkspace}
      seedIntent={latestWorkspaceSeed?.intent ?? null}
      hostScope={workspaceHostScope}
    />
  );
  // The mirror line, once per task: the start host has another owner than a
  // host already working here. A refusal outranks it in the one slot; it is
  // marked seen when dismissed or when the agent starts.
  const mirrorLine = useComposerMirrorLine(epicId, resolvedHostId);
  const topNotice = composerTopNotice(
    hostNotice,
    dismissHostNotice,
    mirrorLine,
  );
  useStagingResetOnMove({
    stagingKey,
    hostLabelFor,
    named: hostId !== null,
    selection: composerPlacement.pin.selection,
    resolvedHostId,
    stagedAhead: workspaceGate.stagedAhead,
  });
  const mirrorLineShown = mirrorLine.notice !== null;
  const markMirrorLineSeen = mirrorLine.markSeen;
  const clearSubmittedState = useCallback(
    (lifetime: AccountWriteLifetime): void => {
      if (mirrorLineShown) markMirrorLineSeen();
      applyWorktreeStagingWrite(lifetime, (staging) => {
        staging.clearForAllHosts(stagingKey);
      });
    },
    [markMirrorLineSeen, mirrorLineShown, stagingKey],
  );
  const cleanupAfterSubmit = useCallback(
    (
      lifetime: AccountWriteLifetime,
      press: WritePress,
      sent: NewBotSent,
    ): void => {
      clearDraft(epicId, press);
      clearSubmittedState(lifetime);
      editorRef.current?.clear();
      onSubmitted(sent);
    },
    [clearDraft, clearSubmittedState, epicId, onSubmitted],
  );
  const worktreeIntentForSubmit = useCallback(
    (): WorktreeIntent | null =>
      effectiveWorktreeIntent({
        workspace: draftWorkspace,
        seedIntent: latestWorkspaceSeed?.intent ?? null,
        stagedIntent: readStagedWorktreeIntent(stagingKey),
      }),
    [draftWorkspace, latestWorkspaceSeed, stagingKey],
  );
  const placementOrTold = useCallback((): string | null => {
    const verdict = resolveLandingPlacement(submitTargetRef.current);
    if (verdict.kind === "ready") return verdict.hostId;
    raiseHostNotice({
      kind: "refused",
      message: verdict.message,
      action: null,
    });
    return null;
  }, [raiseHostNotice]);
  /** The host a create may go to, or `null` once the person was told why not. */
  const placedHostOrTold = useCallback((): string | null => {
    const hostId = placementOrTold();
    if (hostId === null) return null;
    if (
      readNewConversationAnnotations(epicId).length === 0 ||
      hostCreatesChatWithAnnotations(hostId)
    )
      return hostId;
    raiseHostNotice({
      kind: "refused",
      message: "Update the host to start a bot with this capture.",
      action: null,
    });
    return null;
  }, [epicId, placementOrTold, raiseHostNotice]);
  const preparePlacedCapture = useCallback(
    (
      editor: ComposerPromptEditorHandle,
      lifetime: AccountWriteLifetime,
      press: WritePress,
    ) => {
      if (writePressEnded(press)) return null;
      const hostId = placedHostOrTold();
      if (hostId === null) return null;
      const records = readNewConversationAnnotations(epicId);
      const crops = sessionAnnotationImageAtoms(records);
      if (crops !== null) return { hostId, records, crops };
      if (captureImagePrepFlight.current) return null;
      captureImagePrepFlight.current = true;
      const draft =
        useNewConversationModalStore.getState().draftPatchesByEpicId[epicId];
      return resolveAnnotationImageAtoms(records)
        .then((resolved) => {
          if (
            writePressEnded(press) ||
            !accountWriteLifetimeCurrent(lifetime) ||
            readNewConversationAnnotations(epicId) !== records ||
            useNewConversationModalStore.getState().draftPatchesByEpicId[
              epicId
            ] !== draft ||
            submitTargetRef.current.resolvedHostId !== hostId ||
            editorRef.current !== editor
          )
            return null;
          if (placementOrTold() === null) return null;
          if (resolved !== null && resolved !== "timed-out")
            return { hostId, records, crops: resolved };
          raiseHostNotice({
            kind: "refused",
            message:
              resolved === "timed-out"
                ? "The capture's image didn't load in time. The capture is kept. Try sending again."
                : "The capture's image is missing. Send it from the artifact again.",
            action: null,
          });
          return null;
        })
        .finally(() => {
          captureImagePrepFlight.current = false;
        });
    },
    [epicId, placedHostOrTold, placementOrTold, raiseHostNotice],
  );

  /**
   * The create itself, over the document that is actually going to be sent.
   *
   * `liveContent` is a parameter rather than a read off `editorRef` because
   * the byte-resolution branch below re-reads the live document AFTER its
   * await and hands that re-read in - so every guard from here down, the
   * §54 placement re-validation included, runs against the same document the
   * create carries, and a keystroke typed during resolution rides along
   * instead of being cleared unsent. Its ids are minted here, so the request
   * the host is asked to freeze is the one actually sent.
   */
  const submitPreparedDraft = useCallback(
    async (
      liveContent: JsonContent,
      supplied: SuppliedDraftBytes,
      lifetime: AccountWriteLifetime,
      press: WritePress,
    ) => {
      if (!canSubmit) return;
      // The document arrives as an argument now, but a surface with no editor
      // still has nothing to create from - and `cleanupAfterSubmit` below
      // reaches for the handle to clear it.
      const submittedEditor = editorRef.current;
      if (submittedEditor === null) return;
      const toolbar = toolbarStore.getState();
      const settings = buildChatRunSettings(toolbar);
      if (settings.model.length === 0) return;
      // Recheck placement after a capture read, before recording it or
      // taking custody of the draft.
      const capture = preparePlacedCapture(submittedEditor, lifetime, press);
      const prepared = capture instanceof Promise ? await capture : capture;
      if (
        !captureReadyForPress(
          prepared,
          press,
          stillReadyAfterCapture(toolbar, toolbarStore.getState()),
        )
      )
        return;
      const {
        hostId: activeHostId,
        records: browserAnnotations,
        crops,
      } = prepared;
      const content = buildSubmittedChatJSONContent(
        appendImageAttachmentAtoms(liveContent, crops),
        pickerStore.getState().knownSlashCommands,
      );
      const sentContent = createContentOrTold(content, supplied);
      if (sentContent === null) return;
      const messageId = uuidv4();
      const clientActionId = uuidv4();
      const now = Date.now();
      const profile = useAuthStore.getState().profile;
      const userId = profile?.userId ?? null;
      // Two presses can reach this point before the mutation observer renders.
      if (
        queryClient.isMutating({
          mutationKey: epicMutationKeys.createChat(),
          predicate: (mutation) =>
            createCarriesDraft(
              mutation.state.variables,
              epicId,
              modalDraftIdentity(
                userId,
                useNewConversationModalStore.getState().draftPatchesByEpicId[
                  epicId
                ],
              ),
              browserAnnotations,
            ),
        }) > 0
      )
        return;
      const worktreeIntent = worktreeIntentForSubmit();
      const workspaceMode = deriveWorkspaceMode(
        draftWorkspaceFolderCount,
        worktreeIntent,
      );
      // The chat id of the agent this modal started while the message was
      // written, when it was started for exactly this launch, else a fresh
      // one. Taking it takes its stream, which is this Send's until the create
      // below is dispatched and closes it once settled: every other way out, a
      // return or a throw, closes it in the `finally`. Not the draft's: on the
      // desktop the draft outlives this Send.
      const launchIds = takeNewChatLaunchIds(
        newConversationPrestartKey(epicId),
        activeHostId,
        newConversationLaunch({
          epicId,
          settings,
          workspace: draftWorkspace,
          worktreeIntent,
        }),
      );
      const { chatId } = launchIds;
      let createDispatched = false;
      try {
        const { patch: submittedDraft, delivery } = captureNewConversationDraft(
          epicId,
          activeHostId,
        );
        const handoff: ModalFirstMessageHandoff = {
          hostId: activeHostId,
          userId,
          epicId,
          chatId,
          content,
          browserAnnotations,
          accountContext: useAccountContextStore.getState().accountContext,
          settings,
          worktreeIntent,
          placement,
          opensNewTask: false,
          messageId,
          clientActionId,
          createdAt: now,
          ...(delivery === null ? {} : { draftDeliveries: [delivery] }),
        };
        // A message this device did not save is not sent; the draft stays.
        const { scope: draftScope, registered } =
          registerModalFirstMessage(handoff);
        if (!registered) {
          raiseHostNotice({
            kind: "refused",
            message: "Your message couldn't be saved. Try again.",
            action: null,
          });
          return;
        }
        // A sandbox start still running for this task must not move its next
        // bot after this one.
        announceSurfaceHostPick(newBotSurfaceKey(epicId));
        const releasePin = capturedNewBotPin(epicId);
        // Remember last-run settings on the host where the chat was created.
        // A default account is nobody's last choice, so it is not remembered.
        const lastRunSettings = withoutDefaultAccount(settings, toolbar);
        applyAccountWrite(lifetime, () => {
          setGlobalRunSettings(activeHostId, lastRunSettings, now);
          setEpicRunSettings(epicId, activeHostId, lastRunSettings, now);
        });
        rememberCreatedEpicIntent(lifetime, worktreeIntent, (intent) =>
          rememberEpicIntent(epicId, activeHostId, intent, now),
        );
        const initialMessage = modalInitialMessage(
          handoff,
          sentContent,
          supplied.attachmentsByHash,
          browserAnnotations,
        );
        if (initialMessage !== null) {
          useEpicCanvasStore.getState().markChatTitlePending(chatId, "");
        }
        // The opt-in, on the same four facts as the landing composer (shared
        // predicate, so the two surfaces cannot drift).
        const deferWorktreeProvisioning = shouldDeferWorktreeProvisioning({
          hostId: activeHostId,
          method: "epic.createChat",
          hasInitialMessage: initialMessage !== null,
          workspaceMode,
          worktreeIntent,
        });
        registerDeferredChatWorkspace({
          deferred: deferWorktreeProvisioning,
          epicId,
          chatId,
          hostId: activeHostId,
          messageId,
          queryClient,
        });
        // `mutateAsync` + a promise chain, NOT `mutate`'s per-call callbacks, for
        // the reason `use-epic-route-synchronization.ts` records for the sidebar's
        // delete: TanStack Query v5 gates `mutateOptions` on the observer still
        // having listeners, and the submit below closes this modal
        // SYNCHRONOUSLY - the dialog renders its body behind `props.open`, so the
        // component holding this mutation is gone before any answer arrives. Both
        // callbacks were therefore dead code, and the failure one is what took the
        // eager-opened tab back down: without `markFailed` the handoff stayed
        // non-terminal, `pendingCreateArtifactIds` kept the tile exempt from the
        // record sweep, and a create the host had DEFINITIVELY rejected left an
        // "Untitled agent" tab that spun for 15s and then told the user "that host
        // hasn't answered" - about a host that had answered, with a refusal. Only
        // `useInitialChatHandoff`'s 60s orphan deadline eventually cleared it, a
        // backstop written for a host that says NOTHING.
        //
        // The landing composer already submits this way (`use-landing-composer-
        // actions.ts`), and for the same reason: a surface that closes itself on
        // submit cannot own its own completion through the observer.
        const created = createChat.mutateAsync({
          modalDraft: modalDraftIdentity(userId, submittedDraft),
          epicId,
          hostId: activeHostId,
          parentId,
          title: "",
          chatId,
          settings,
          workspaceMode,
          worktreeIntent,
          initialMessage,
          // Spread rather than a `false` literal - see the landing composer's
          // copy: absent and `false` read identically on the host, and a request
          // that names the key only when it is asking for something keeps the
          // wire honest about which creates opted in.
          ...(deferWorktreeProvisioning
            ? { deferWorktreeProvisioning: true }
            : {}),
        });
        // Once the create has reached the host, closing the stream releases
        // nothing the chat uses: the host claimed its early agent, or refuses
        // its late open.
        createDispatched = true;
        void created.then(launchIds.close, launchIds.close);
        void created
          .then((response) => {
            // A REFUSAL RESOLVES. `epic.createChat@1.2` answers it as an optional
            // key on the ordinary response, so this arm runs for a create that
            // did not happen - and its `chatId` names a chat the host never made.
            // The teardown is the rejection arm's, and for the same reason: this
            // modal opened a tab eagerly off the handoff and closed itself
            // synchronously, so without it the tile spins on a chat that will
            // never project and only the handoff's 60s orphan deadline - written
            // for a host that says NOTHING - would clear it. The toast is the
            // mutation's, which reads the host's own two sentences.
            if (response.refusal !== undefined) {
              refuseModalCreate(
                draftScope,
                handoff,
                submittedDraft,
                toolbar.accountChosen,
              );
              return;
            }
            applyAccountWrite(lifetime, () => {
              if (!showsAnotherPick(toolbar))
                recordAccountLastPick(lastRunSettings);
            });
            applyAccountWrite(lifetime, releasePin);
            if (initialMessage !== null) {
              applyAccountWrite(lifetime, () => {
                const current =
                  useNewConversationModalStore.getState().draftPatchesByEpicId[
                    epicId
                  ];
                if (
                  writePressEnded(press) ||
                  current?.draftId !== submittedDraft?.draftId ||
                  current?.revision !== submittedDraft?.revision ||
                  current?.generation !== submittedDraft?.generation ||
                  readNewConversationAnnotations(epicId) !== browserAnnotations
                )
                  return;
                if (delivery === null) clearDraft(epicId, press);
                clearSubmittedState(lifetime);
              });
            }
            if (response.initialTurnStarted === true) {
              settleDesktopChatDraftSend(draftScope, messageId, true);
              useInitialChatHandoffStore
                .getState()
                .markInitialTurnStarted(
                  { hostId: activeHostId, userId, epicId },
                  chatId,
                );
            }
          })
          .catch((error: unknown) => {
            if (
              error instanceof HostRpcError &&
              hostWriteFailureOutcome(error, activeHostId) !== "unknown"
            )
              refuseModalCreate(
                draftScope,
                handoff,
                submittedDraft,
                toolbar.accountChosen,
              );
            else failModalHandoff(handoff);
          });
        // The toast (with the host's reason) is the shared create hook's, which
        // is mutation-level and so survives this close.
        const sent = { kind: "chat", chatId, hostId: activeHostId } as const;
        if (initialMessage === null) cleanupAfterSubmit(lifetime, press, sent);
        else onSubmitted(sent);
      } finally {
        if (!createDispatched) launchIds.close();
      }
    },
    [
      canSubmit,
      cleanupAfterSubmit,
      clearDraft,
      clearSubmittedState,
      createChat,
      pickerStore,
      draftWorkspace,
      draftWorkspaceFolderCount,
      epicId,
      onSubmitted,
      parentId,
      placement,
      // Read by the deferred create's binding-seed release closure.
      queryClient,
      preparePlacedCapture,
      raiseHostNotice,
      rememberEpicIntent,
      setEpicRunSettings,
      setGlobalRunSettings,
      toolbarStore,
      worktreeIntentForSubmit,
    ],
  );
  // The LATEST submit, for the continuation below to call. Its closure carries
  // `canSubmit` and the placement it re-validates, and both can move while the
  // byte read is in flight - a verdict captured before the await is stale by
  // construction. Same shape the composer editor uses for its presence getter.
  //
  // LAYOUT-timed: a passive effect can run after the byte read resumes in the
  // post-commit microtask, so the continuation would call the submit from the
  // render BEFORE the change - carrying the stale `canSubmit` and placement
  // this ref exists to refresh.
  const submitPreparedDraftRef = useRef(submitPreparedDraft);
  useLayoutEffect(() => {
    submitPreparedDraftRef.current = submitPreparedDraft;
  }, [submitPreparedDraft]);
  const stagedSubmitAttempt = useRef<symbol | null>(null);
  useEffect(
    () => () => {
      stagedSubmitAttempt.current = null;
    },
    [],
  );

  const submitStagedSandbox = useCallback(
    (
      stagedKey: string,
      staged: StagedSandbox,
      captured: JsonContent,
      press: WritePress,
    ): Promise<void> => {
      if (stagedSubmitAttempt.current !== null) return Promise.resolve();
      takeDraftStart();
      const attempt = Symbol();
      const lifetime = captureAccountWriteLifetime();
      stagedSubmitAttempt.current = attempt;
      const account = signedInUserId();
      const toolbar = toolbarStore.getState();
      const settings = buildChatRunSettings(toolbar);
      const settingsKey = JSON.stringify(toolbar.values);
      const revision =
        useNewConversationModalStore.getState().draftPatchesByEpicId[epicId]
          ?.revision ?? 0;

      const stageCurrent = captureStagedSend(stagedKey, staged);
      const startChanged = (): void => {
        if (preparingDraft(staged) && signedInUserId() === account)
          raiseHostNotice({
            kind: "refused",
            message: "Message not sent. Try again.",
            action: null,
          });
      };
      // Check the selected model and credits before creating or waking the sandbox.
      const submit = () =>
        stagedSignInCheck.beforeSend(staged).then((signedOut) => {
          if (
            writePressEnded(press) ||
            stagedSubmitAttempt.current !== attempt ||
            !stageCurrent() ||
            signedInUserId() !== account ||
            JSON.stringify(toolbarStore.getState().values) !== settingsKey ||
            (useNewConversationModalStore.getState().draftPatchesByEpicId[
              epicId
            ]?.revision ?? 0) !== revision
          ) {
            startChanged();
            return;
          }
          if (signedOut !== null) {
            raiseSendRefusal();
            return;
          }
          const content = buildSubmittedChatJSONContent(
            captured,
            pickerStore.getState().knownSlashCommands,
          );
          const { patch: sentDraft, delivery } = captureNewConversationDraft(
            epicId,
            submitTargetRef.current.resolvedHostId,
          );
          const sentFrom =
            typeof sentDraft?.draftId === "string"
              ? { draft: { draftId: sentDraft.draftId, taskId: epicId } }
              : {};
          return handStagedSandbox(
            stagedKey,
            readStagedSandbox(stagedKey) ?? staged,
            () => {
              if (
                preparingDraft(staged) &&
                (!stageCurrent() ||
                  writePressEnded(press) ||
                  signedInUserId() !== account ||
                  JSON.stringify(toolbarStore.getState().values) !==
                    settingsKey)
              ) {
                startChanged();
                return;
              }
              const browserAnnotations = readNewConversationAnnotations(epicId);
              const handed = handPendingSandboxSend({
                fromSurfaceKey: stagedKey,
                stageCurrent,
                epicId,
                // The pane this modal was opened for, as the ordinary create takes it.
                request: {
                  kind: "chat",
                  parentId,
                  placement,
                  ...(browserAnnotations.length > 0
                    ? { browserAnnotations }
                    : {}),
                },
                content,
                ...(browserAnnotations.length > 0
                  ? { restoreContent: captured }
                  : {}),
                ...sentFrom,
                ...(delivery === null ? {} : { draftDeliveries: [delivery] }),
                text: composerDisplayPlainText(content),
                settings,
                ...(!toolbar.accountChosen
                  ? { accountFollowsDefault: true as const }
                  : {}),
                epicConfirmed: true,
                now: Date.now(),
              });
              if (handed === null) startChanged();
              else {
                // Sending to New replaces the previous placement. A pin set
                // after this handoff belongs to a later pick, even if it dies.
                if (staged.target.kind === "new") releaseNewBotHost(epicId);
                const sent = { kind: "held", sendId: handed } as const;
                if (delivery === null)
                  cleanupAfterSubmit(lifetime, press, sent);
                else {
                  const owner = signedInUserId();
                  if (
                    owner !== null &&
                    readNewConversationAnnotations(epicId) ===
                      browserAnnotations
                  )
                    setNewConversationAnnotations(epicId, owner, []);
                  onSubmitted(sent);
                }
              }
            },
            startChanged,
          );
        });
      return withDraftSendCheck(staged, submit).finally(() => {
        if (stagedSubmitAttempt.current === attempt)
          stagedSubmitAttempt.current = null;
      });
    },
    [
      cleanupAfterSubmit,
      epicId,
      handStagedSandbox,
      takeDraftStart,
      onSubmitted,
      parentId,
      pickerStore,
      placement,
      raiseSendRefusal,
      raiseHostNotice,
      stagedSignInCheck,
      toolbarStore,
    ],
  );

  /**
   * Submit, with the byte-resolution step in front of it.
   *
   * THE CREATE LINE NEGOTIATES ITS OWN MINOR, and that is the distinction this
   * comment exists to keep. `epic.createChat` is UNARY and precedes any chat
   * stream, so there is no negotiated SESSION here and `chat.subscribe`'s
   * `draftBlobBridgeSupported()` is not a question this surface may ask - a
   * sibling tab's stream proves nothing about this call. What the absence of a
   * stream rules out is the STREAM's gate; it never ruled out a gate. The unary
   * method carries its own `{major, minor}`, so `epic.createChat@1.2` answers
   * for exactly this call, and `createAttachmentsByHashSupported` is the only
   * capability read on this path.
   *
   * So the prompt does NOT always travel inline any more. At `@1.2` the block
   * below uploads this window's eligible bytes to the target host's draft-blob
   * tier first; whatever that host CONFIRMS holding is subtracted from the set
   * still owed bytes, stays hash-only, and `attachmentsByHash` is read off the
   * document actually dispatched. Below `@1.2`, and for anything the host does
   * not confirm, the inline path is unchanged - a failed upload is not a
   * refusal, it is simply not host-held.
   *
   * A document with nothing to resolve still takes the synchronous path
   * verbatim. The await below exists only for a hash-only node, and everything
   * it changes about ordering is confined to the branch that has one.
   */
  const handleSubmit = useCallback(
    async (press: WritePress): Promise<void> => {
      const lifetime = captureAccountWriteLifetime();
      if (draftImagePrepFlight.current) return;
      // THE ATTEMPT COUNT BELONGS TO ONE PRESS OF SEND, so it is reset here
      // rather than on the way out.
      //
      // `attempt` is decremented by nothing and cleared only by the latch owner,
      // which runs exclusively when the async arm ran. Every other way out of
      // this function - `canSubmit` false, no editor, and the synchronous fast
      // path below - leaves it standing. A re-entry that lands on any of those
      // therefore left `attempt` at 1 for the life of this component, and the
      // NEXT submit that genuinely needed a re-entry was refused one and
      // abandoned: no create, no toast, nothing to see.
      //
      // Reset at the single ENTRY instead of at each of those three exits: the
      // exits are a set that grows, and a guard placed on today's members is one
      // the next early return is added beside rather than into. ("The modal
      // unmounts between uses" would also bound it, but that is a fact about a
      // Dialog someone can make persistent without ever reading this file.)
      const reentry = startingReentry.current;
      startingReentry.current = null;
      if (reentry === null) submitReentryAttempt.current = 0;
      const readDraftId = (): string | null =>
        useNewConversationModalStore.getState().draftPatchesByEpicId[epicId]
          ?.draftId ?? null;
      const pressedDraftId = readDraftId();
      const refuseImagePrep = (message: string): void => {
        raiseHostNotice({ kind: "refused", message, action: null });
      };
      const draftChangedNotice = "The draft changed. Review it and send again.";
      const accountChangedNotice =
        "Your account changed while images were being prepared. Review it, then press Send again. The draft is kept.";
      if (reentry !== null && reentry.draftId !== pressedDraftId) {
        refuseImagePrep(draftChangedNotice);
        return;
      }
      // The ENTRY gate, restored. `submitPreparedDraft` re-checks `canSubmit`
      // live at the end, which is the check that matters for a condition that
      // arrives DURING the read - but without one here, a Cmd/Ctrl+Enter pressed
      // while the host is disconnected or ingestion is pending still started the
      // flight (`usePrimaryActionShortcut` invokes the callback so it can claim
      // the shortcut, unlike a disabled button). If the condition then cleared
      // before resolution finished, the live check passed and the chat was
      // created from a keystroke the user had every reason to read as a no-op.
      if (!canSubmit) return;
      const submittedAccount: ComposerSubmitAccount = {
        ...toolbarStore.getState().selection,
        hostId: resolvedHostId,
      };
      if (
        reentry !== null &&
        submitAccountChangedOnHost(reentry.account, submittedAccount)
      ) {
        refuseImagePrep(accountChangedNotice);
        return;
      }
      const editor = editorRef.current;
      if (editor === null) return;
      const editorContent = editor.getJSON();
      const browserAnnotations = readNewConversationAnnotations(epicId);
      // PLANNED over the document the create will carry, never SENT:
      // `submitPreparedDraft` appends the sidecar's crops itself, to whichever
      // document reaches it, so handing it this one would carry every crop
      // twice. Cached crops can take the inline path without staging ordinary
      // images. Crops restored after planning are serialized without their
      // inline hashes when ordinary images still need by-hash resolution.
      const captured = appendImageAttachmentAtoms(
        editorContent,
        sessionAnnotationImageAtoms(browserAnnotations) ?? [],
      );
      // A staged sandbox takes the send: the
      // message waits in this task, behind the setup line, until the agent the
      // person picked is ready on the sandbox, and the modal closes at once. It
      // runs on that agent and model, never one this host would swap in.
      const pendingSandbox = () => {
        const key = stagingSurfaceKey(sandboxStaging);
        if (key === null) return null;
        const staged = readStagedSandbox(key);
        return staged !== null && staged.phase !== "handoff"
          ? { key, staged }
          : null;
      };
      const pendingStage = pendingSandbox();
      if (pendingStage !== null) {
        void submitStagedSandbox(
          pendingStage.key,
          pendingStage.staged,
          editorContent,
          press,
        );
        return;
      }

      // Content and capture edits bump the revision. A caret move does not.
      const generation = captureComposerSubmitGeneration(
        () =>
          useNewConversationModalStore.getState().draftPatchesByEpicId[epicId]
            ?.revision ?? 0,
      );
      const prepareTarget = async (
        attach: NonNullable<typeof attachTarget>,
      ) => {
        if (placedHostOrTold() !== resolvedHostId) return false;
        draftImagePrepFlight.current = true;
        setPreparingSend(true);
        const current = () =>
          !writePressEnded(press) && accountWriteLifetimeCurrent(lifetime);
        const attached = await attach(current).finally(() => {
          draftImagePrepFlight.current = false;
          setPreparingSend(false);
        });
        if (!attached || !current()) return false;
        if (
          placedHostOrTold() !== resolvedHostId ||
          readDraftId() !== pressedDraftId ||
          editorRef.current !== editor ||
          !generation.stillCurrent() ||
          pendingSandbox() !== null ||
          submitAccountChangedOnHost(submittedAccount, {
            ...toolbarStore.getState().selection,
            hostId: resolvedHostId,
          })
        ) {
          refuseImagePrep(draftChangedNotice);
          return false;
        }
        return true;
      };
      if (attachTarget !== null && !(await prepareTarget(attachTarget))) return;
      // Nothing this surface INHERITS from the host, so the host-held set starts
      // empty: a new chat has no sent message and no queued prompt to re-open.
      // `epic.createChat@1.2` is what can WIDEN it - see the upload below - and
      // the widened set is read live at every call rather than captured, because
      // it grows when the upload confirms, mid-flight and after this line.
      const hostHeldRef = { current: NO_CONFIRMED_HASHES };
      // The machine those confirmations are ABOUT. A digest confirmed on host A
      // is NOT host-held on host B, and the picker stays live through the upload,
      // so a switch has to retract the whole set rather than carry it across.
      //
      // Retracting is enough to make the switch land correctly, and the
      // reconcile loop is why: `readRequiredHashes` is consulted after every
      // pass, so digests that stop being host-held come back as REQUIRED, are
      // resolved on the next pass, and are inlined at commit. The create then
      // goes to the new host carrying bytes instead of references that host never
      // received - one create, on the new host, inline.
      const flightHostId = resolvedHostId;
      const liveHostHeld = (): ReadonlySet<string> =>
        submitTargetRef.current.resolvedHostId === flightHostId
          ? hostHeldRef.current
          : NO_CONFIRMED_HASHES;
      const pending = draftImageInliningNeeded(captured, NO_HOST_HELD_HASHES);
      const readRequiredHashes = (): ReadonlyArray<string> => {
        if (readDraftId() !== pressedDraftId) return [];
        const live = editorRef.current;
        if (live === null) return [];
        return draftImageInliningNeeded(live.getJSON(), liveHostHeld());
      };
      if (pending.length === 0 && messageFiles(captured).length === 0) {
        void submitPreparedDraftRef.current(
          editorContent,
          { attachmentsByHash: false, files: NO_FILES },
          lifetime,
          press,
        );
        return;
      }
      draftImagePrepFlight.current = true;
      setPreparingSend(messageFiles(captured).length > 0);
      const supplyEnd = new AbortController();
      supplyEndRef.current = supplyEnd;
      const incarnation = editor.getEditorIncarnation();
      const holderId = `new-conversation-submit:${epicId}`;
      // The captured document is the only thing that still names these bytes if
      // the draft row is replaced while the read is in flight, so it is a GC root
      // for exactly as long as the preparation runs.
      // Resolved inside the continuation, not captured here: a draft mirror is
      // acquired and released as tiles mount, and the live session is the one
      // that can answer. The hold/release try/finally lives in the helper: a
      // `try` without a `catch` in a hook body defeats the React Compiler's
      // memoization.
      void withHeldComposerContentImageRoots(
        holderId,
        captured,
        async () => {
          // Nothing goes out without a model, so nothing is uploaded for it.
          if (buildChatRunSettings(toolbarStore.getState()).model.length === 0)
            return;
          if (messageFiles(captured).length > 0 && placedHostOrTold() === null)
            return;
          // `epic.createChat@1.2` MATERIALIZES from the host's own draft-blob
          // tier, so a digest this host confirms need not be inlined at all.
          // Uploaded first, before `prepareDraftImageInlining`, because the
          // preparation's contract is that the caller has finished all its other
          // awaiting - an await left running beside it is another window for an
          // image to arrive unattended.
          //
          // Best effort by construction: what the host does not confirm is simply
          // not host-held, and is inlined by the pass below exactly as it was
          // before `@1.2` existed.
          const byHashClient = submitTarget.client;
          // NARROWED here rather than asserted. A modal with no resolved host has
          // no machine to confirm against, and the honest answer is the one this
          // surface gave before `@1.2` existed: leave the set empty and let the
          // pass below inline everything.
          //
          // `flightHostId` and not `resolvedHostId`, though they hold the same
          // value: it is the id `liveHostHeld` compares against, and recording
          // confirmations under one id while validating them under another is the
          // one way this arm could hand the host a digest it never received.
          const byHashHostId = flightHostId;
          const plan = planAttachmentsByHash(captured);
          // THE SAME FOUR CONDITIONS THE LANDING COMPOSER GATES ON, and they are
          // spelled out here rather than inherited because the two create
          // surfaces must not drift: any failure lands on the inline path below,
          // the one that has always worked.
          //  - a client to upload on, and a host to upload to;
          //  - no planned inline node with both bytes and a hash;
          //  - at least one node the preparer marked eligible, so there is
          //    something to gain from a round trip at all;
          //  - the negotiated minor of the method this create actually
          //    dispatches on, read at dispatch and failing closed.
          if (
            byHashClient !== null &&
            byHashHostId !== null &&
            !plan.hasInlineHashedNode &&
            plan.eligible.length > 0 &&
            createAttachmentsByHashSupported(byHashHostId, "epic.createChat")
          ) {
            // BEFORE the upload: an eligible set already over the cap can never
            // come back under it, so uploading its blobs would be work for a
            // create that cannot succeed. A REFUSAL and not a silent empty set -
            // narrating it here is the only chance the user gets, because the
            // post-inlining check below counts a different population (it also
            // counts hashes this window never owned bytes for) and an eligible
            // set of 33 that all inline cleanly would reach it as zero.
            if (exceedsCreateAttachmentHashCap(plan.eligible)) {
              reportCreateAttachmentHashCapExceeded();
              return;
            }
            hostHeldRef.current = await confirmCreateAttachmentHashes({
              hostId: byHashHostId,
              client: byHashClient,
              press,
              plan,
              ownerUserId: currentDraftBlobOwnerId(),
            });
          }
          // After every check that can refuse the Send, so a refused one leaves
          // no file on the computer.
          const files = suppliedOrTold(
            await supplyMessageFiles({
              content: captured,
              target:
                submitTarget.client === null || flightHostId === null
                  ? null
                  : {
                      hostId: flightHostId,
                      client: submitTarget.client,
                      epicId,
                      chatId: null,
                    },
              press,
              signal: supplyEnd.signal,
              readKept: null,
            }),
            "message",
          );
          if (files === null) return;
          await prepareDraftImageInlining({
            // Recomputed against the widened set: a digest the host just
            // confirmed is no longer owed bytes by this client.
            initialHashes: draftImageInliningNeeded(captured, liveHostHeld()),
            target: draftImageByteTargetForHost(resolvedHostId),
            // An image pasted while the read ran would otherwise be sent bare
            // with its bytes sitting right here, and an initial create's epic has
            // never seen it - so a send this could have completed is refused.
            readRequiredHashes,
            // Synchronous with the final required-set read above it: nothing can
            // arrive between that check and this send.
            commit: (base64ByHash) => {
              if (writePressEnded(press)) return;
              if (readDraftId() !== pressedDraftId) {
                refuseImagePrep(draftChangedNotice);
                return;
              }
              const live = editorRef.current;
              if (live === null) return;
              // Within the same draft, re-plan from the current editor once
              // so the attachment checks and the text sent agree. The files
              // went to the computer picked then, so another one needs them too.
              if (
                live.getEditorIncarnation() !== incarnation ||
                !generation.stillCurrent() ||
                ((messageFiles(captured).length > 0 ||
                  attachmentNeeded.current) &&
                  submitTargetRef.current.resolvedHostId !== flightHostId)
              ) {
                if (submitReentryAttempt.current === 0) {
                  submitReentryRequested.current = true;
                } else {
                  refuseImagePrep(
                    "Your text changed while images were being prepared. Review it, then press Send again. The draft is kept.",
                  );
                }
                return;
              }
              const inlined = inlineHashOnlyImageBytes(
                live.getJSON(),
                base64ByHash,
              );
              // A copied image may live only in the task's attachment store.
              // Keep its hash for the host to resolve and count toward the cap.
              const wireHashes = hashOnlyImageHashes(inlined);
              // The cap is the HOST's, counted over the whole request, so it is
              // decided here rather than on the eligible set: a single uploaded
              // image beside thirty-two copied out of the epic clears the
              // pre-upload check and is still refused by the host - with an
              // `InvalidArgumentError` no surface renders, after the modal has
              // closed and cleared the draft.
              if (exceedsCreateAttachmentHashCap(wireHashes)) {
                reportCreateAttachmentHashCapExceeded();
                return;
              }
              // Derived from the document, never decided beside it: the flag
              // means "this request carries hash-only nodes the host must
              // resolve", and reading it off `inlined` makes it impossible to
              // claim that of a document a late paste left fully inline.
              // Keep the draft if a provider update changed this host's account
              // while its attachments were being prepared.
              if (
                submitAccountChangedOnHost(submittedAccount, {
                  ...toolbarStore.getState().selection,
                  hostId: submitTargetRef.current.resolvedHostId,
                })
              ) {
                refuseImagePrep(accountChangedNotice);
                return;
              }
              void submitPreparedDraftRef.current(
                inlined,
                { attachmentsByHash: wireHashes.length > 0, files },
                lifetime,
                press,
              );
            },
          });
        },
        () => {
          // The single exit. The latch is released FIRST so the re-entry below is
          // not turned away by its own predecessor's flight, and the re-entry runs
          // from here rather than from `commit` for exactly that reason: `commit`
          // is still inside the preparation, and the helper's own release would
          // land after a nested flight had claimed the latch.
          draftImagePrepFlight.current = false;
          setPreparingSend(false);
          if (!submitReentryRequested.current) {
            // Only when nothing is QUEUED. The tick below is delivered on a
            // macrotask, so between it and the layout effect a second chain can
            // start and settle here - and resetting the count then would wipe the
            // bound belonging to a re-entry that has not run yet. Unreachable
            // today (a second chain with images cannot settle first, and one
            // without sends and empties the draft, so the queued re-entry dies on
            // the empty-draft guard), which is exactly why it is written down: it
            // holds by ARGUMENT about today's control flow, not by construction,
            // and the argument dies the day someone adds an await to the fast
            // path.
            if (queuedSubmitReentry.current === null)
              submitReentryAttempt.current = 0;
            return;
          }
          submitReentryRequested.current = false;
          submitReentryAttempt.current += 1;
          // The scheduled render can yield to another explicit Send. Only the
          // layout effect consumes this automatic retry's account.
          queuedSubmitReentry.current = {
            account: submittedAccount,
            draftId: pressedDraftId,
            press,
          };
          setSubmitReentryTick((tick) => tick + 1);
        },
      ).catch((error: unknown) => {
        if (writePressEnded(press)) return;
        // The third call site of this helper, and the same rule as the other
        // two: it propagates deliberately rather than swallowing, so `void`
        // alone left a rejection unhandled. The flight flag is cleared by the
        // helper's `finally` either way, and the draft is untouched.
        //
        // But untouched is not the same as EXPLAINED. This modal has a visible
        // notice channel and the two refusals beside it already use it, so a
        // failure that only reached the log left the user pressing Send and
        // watching nothing happen.
        appLogger.error(
          "[new-conversation] submit image preparation failed",
          { epicId },
          error,
        );
        raiseHostNotice({
          kind: "refused",
          message:
            "The images in this prompt could not be prepared. The draft has been kept - try again.",
          action: null,
        });
      });
    },
    [
      canSubmit,
      epicId,
      raiseHostNotice,
      resolvedHostId,
      sandboxStaging,
      // The client the by-hash upload dispatches on, and it must be the CURRENT
      // one: the host picker stays live while the upload runs, and bytes put on
      // the machine the chip stopped showing are bytes the create's host never
      // received.
      submitTarget,
      setSubmitReentryTick,
      setPreparingSend,
      submitStagedSandbox,
      attachTarget,
      placedHostOrTold,
      supplyMessageFiles,
      toolbarStore,
    ],
  );
  // The re-entry itself. Declared AFTER `handleSubmit` so it can name it
  // directly - that is the whole point of routing through state instead of a
  // ref.
  //
  // RECORDING THE TICK BEFORE CALLING IS WHAT MAKES THIS STRICTMODE-SAFE, and
  // it is not a stylistic ordering. Dev double-invokes effects on the same
  // component instance, and refs survive that simulated remount - so the second
  // invoke reads its own write and early-returns. The naive
  // `useLayoutEffect(() => handleSubmit(), [tick])` would submit TWICE in dev
  // and once in prod, which is the worst shape that bug can take.
  //
  // LAYOUT-timed so the re-entry lands before paint, ahead of any input the
  // macrotask window queued. Unlike the composer's copy there is no
  // intermediate visible frame to suppress here: this surface's flight flag is
  // a ref (`draftImagePrepFlight`), so clearing it commits nothing,
  // `preparingSend` changes only the Send button, and `isSubmitting` tracks
  // the create mutation rather than the preparation.
  useLayoutEffect(() => {
    if (submitReentryTick === handledSubmitReentryTick.current) return;
    handledSubmitReentryTick.current = submitReentryTick;
    const reentry = queuedSubmitReentry.current;
    queuedSubmitReentry.current = null;
    if (reentry === null) return;
    if (writePressEnded(reentry.press)) return;
    startingReentry.current = reentry;
    void handleSubmit(reentry.press);
  }, [submitReentryTick, handleSubmit]);
  const submitFromComposer = useCallback(() => {
    queuedSubmitReentry.current = null;
    void handleSubmit(takeWritePress());
  }, [handleSubmit, takeWritePress]);
  usePrimaryActionShortcut(true, submitFromComposer);
  const notePrestartEdit = prestart.noteEdit;
  const handleAuthoredDocumentChange = useCallback(() => {
    recordNewChatAuthoredEdit(epicId);
    noteSandboxEdit();
    notePrestartEdit();
  }, [epicId, notePrestartEdit, noteSandboxEdit]);
  const handleDocumentChange = useCallback(
    (content: JsonContent, selection: { from: number; to: number }) => {
      setContent(epicId, content);
      // Persist the caret alongside the bytes so a focus round-trip that
      // unmounts + remounts the editor restores it (see `initialSelection`).
      setSelection(epicId, selection);
      // See `chat-composer.tsx` for why an on-change caller is needed at all:
      // a b64 node can enter long after mount without going through a paste.
      noteContentImages(content);
    },
    [epicId, noteContentImages, setContent, setSelection],
  );

  const handleSelectionChange = useCallback(
    (selection: { from: number; to: number }) => {
      setSelection(epicId, selection);
    },
    [epicId, setSelection],
  );
  const handleRemoveImage = useCallback((id: string) => {
    editorRef.current?.removeImageAttachmentById(id);
  }, []);
  return (
    <ComposerStagedSurfaceKeyProvider
      surfaceKey={stagingSurfaceKey(sandboxStaging)}
      sandboxPicker={sandboxPicker}
    >
      {prestart.connection}
      <SupplyingComposerBody
        preparingSend={preparingSend}
        pickerStore={pickerStore}
        editorRef={editorRef}
        toolbarStore={toolbarStore}
        chatEditorIsActive={ownsKeyboard}
        editorClassName={newBotEditorClass(inTile)}
        initialContent={initialContent}
        initialSelection={initialSelection}
        canSubmit={canSubmit}
        isSubmitting={isSubmitting}
        editorReadOnly={false}
        attachmentPending={attachmentPending}
        workspaceDisabledHint={composerDisabledHint}
        placeholder={null}
        turnStarting={false}
        settingsLocked={false}
        header={<NewConversationModalHeader inTile={inTile} />}
        topBanner={
          <>
            {stagedSend.line}
            <NewBotNotice
              client={hostClient}
              hostId={resolvedHostId}
              harnessId={harnessId}
              pack={packGate.pack}
              notice={topNotice.notice}
              pendingNotice={stagedCatalogueNotice}
              onDismiss={topNotice.dismiss}
            />
          </>
        }
        // Same rule as the landing composer's row (`landing-composer.tsx`): six
        // pills do not fit a phone-width row, so below `md` the agent-mode pill
        // moves into the options sheet behind the permission pill. This modal
        // used to opt out and render the desktop row at any width, which made
        // one composer look like two depending on where it was opened from.
        toolbarLayout={isMobile ? "collapsed" : "full"}
        // Already a sheet of its own; a second one over it would fight the
        // dialog for the screen.
        expansion={null}
        draftsControl={null}
        attachmentsStrip={
          <NewConversationModalAttachmentStrip
            epicId={epicId}
            tabId={tabId}
            hostId={resolvedHostId}
            seedContent={seed.content}
            onRemoveImage={handleRemoveImage}
          />
        }
        workspaceControls={workspaceControls}
        dictationControl={dictationControl}
        dictationPreparing={dictationPreparing}
        paste={paste}
        hasPastedImageBytes={hasPastedImageBytes}
        ingestPastedComposerImages={ingestPastedComposerImages}
        // A draft restored into this modal can already carry a pending b64 node
        // (the editor is created with `initialContent` and fires no document
        // change for it), so the sweep runs once the handle exists as well.
        onEditorReady={handleEditorReady}
        // No terminal surface: a sign-in terminal tile is bound to the TAB's
        // host, while this composer creates on a placement-resolved host that
        // may be another machine, and this modal sits above the canvas the tile
        // would open on. The picker's setup CTA shows its steps and names the
        // chat picker instead.
        terminalLoginSurface={null}
        // The pinned host, else this composer's surface-pin resolution - the
        // same id `hostClient` above resolves, so the toolbar's picker
        // offers this host's harnesses/models/profiles and creates profiles on it.
        hostId={resolvedHostId}
        onSubmit={submitFromComposer}
        onDocumentChange={handleDocumentChange}
        onAuthoredDocumentChange={handleAuthoredDocumentChange}
        onSelectionChange={handleSelectionChange}
      />
      {sandboxChoice}
    </ComposerStagedSurfaceKeyProvider>
  );
}

/** Attaches a staged task before handing its current draft to the sandbox. */
function useStagedTaskAttachment(input: {
  readonly epicId: string;
  readonly sessionHostId: string | null;
  readonly placementHostId: string | null;
  readonly sessionClient: HostClient<HostRpcRegistry> | null;
  readonly placementClient: HostClient<HostRpcRegistry> | null;
  readonly otherCreatePending: boolean;
}): {
  readonly isSubmitting: boolean;
  readonly handStagedSandbox: (
    surfaceKey: string,
    staged: StagedSandbox,
    hand: () => void,
    stale: (() => void) | null,
  ) => Promise<void>;
} {
  const { epicId } = input;
  const taskHostTeamId = useHostOwnerTeamId(
    input.sessionHostId ?? input.placementHostId,
  );
  const attachClient = useEpicAttachmentClient(
    input.sessionClient ?? input.placementClient,
  );
  const attachEnvironment = useEpicAttachEnvironment(attachClient, "modal");
  const takeOperation = useEnvironmentCloud();
  const attachEnvironmentAsync = attachEnvironment.mutateAsync;
  const stageAttachmentRef = useRef<StagedSandbox | null>(null);
  // A team's sandbox can serve this task only after the person's own host
  // attached it. Keep the stage and draft until that step succeeds.
  const handStagedSandbox = useCallback(
    async (
      surfaceKey: string,
      staged: StagedSandbox,
      hand: () => void,
      stale: (() => void) | null,
    ): Promise<void> => {
      if (stageAttachmentRef.current !== null) return;
      const configuration = staged.target.configuration;
      if (
        configuration.kind !== "team" ||
        configuration.teamId === taskHostTeamId
      ) {
        hand();
        return;
      }
      if (attachClient === null) {
        toastAttachEnvironmentNeedsOwnHost();
        return;
      }
      const userId = useAuthStore.getState().profile?.userId ?? null;
      // The sign-in taken at the press.
      const operation = takeOperation === null ? null : takeOperation();
      const generation = captureComposerSubmitGeneration(
        () =>
          useNewConversationModalStore.getState().draftPatchesByEpicId[epicId]
            ?.revision ?? 0,
      );
      const stageCurrent = captureStagedSend(surfaceKey, staged);
      const stillCurrent = (): boolean =>
        transitionPendingSend(
          { kind: "chat", phase: "staged", blocker: "none" },
          "handoff",
          {
            ...UNKNOWN_PENDING_SEND_FACTS,
            current: generation.stillCurrent(),
            owns: true,
            epicConfirmed: true,
            accountActive: pressedSignInCurrent(operation, userId),
            stageCurrent: stageCurrent(),
          },
        ).effects.includes("handoff");
      stageAttachmentRef.current = staged;
      await attachEnvironmentAsync({
        epicId,
        teamId: configuration.teamId,
        operation,
      })
        .then(() => {
          if (stillCurrent()) hand();
          else stale?.();
        })
        .catch((error: unknown) => {
          if (isAttachEnvironmentUnsupported(error)) {
            if (stillCurrent()) hand();
            else stale?.();
          }
        })
        .finally(() => {
          if (stageAttachmentRef.current === staged) {
            stageAttachmentRef.current = null;
          }
        });
    },
    [
      attachClient,
      attachEnvironmentAsync,
      epicId,
      takeOperation,
      taskHostTeamId,
    ],
  );
  return {
    isSubmitting: input.otherCreatePending || attachEnvironment.isPending,
    handStagedSandbox,
  };
}

/**
 * Workspace seed that drives the modal's workspace controls + submit intent.
 * For a child (per-row `+`, `parentId !== null`) it inherits the PARENT's
 * binding on the placement host. A parent with no binding there starts
 * with an empty workspace the user can
 * adjust via the controls. For a top-level chat it uses the latest-conversation
 * seed.
 */
function useModalWorkspaceSeed(args: {
  readonly epicId: string;
  readonly parentId: string | null;
  // The placement's RESOLVED host - the host `hostClient` actually speaks to
  // and the chat is created on, whichever tier answered. Both seeds below key
  // on it: the parent's pending intent is staged under its CONCRETE host, and
  // the latest-conversation seed is read from (and about) that same host.
  // Neither reads the nullable request field any more - an unnamed request
  // used to skip the latest seed and read the intent slot for the app-wide
  // host while the create went to the Epic's.
  readonly resolvedHostId: string | null;
  readonly hostClient: HostClient<HostRpcRegistry> | null;
}): {
  readonly seed: LatestConversationWorkspaceSeed | null;
  /** False while the binding the seed is built from is loading. */
  readonly settled: boolean;
} {
  const { epicId, parentId, resolvedHostId, hostClient } = args;
  // Only read the latest-conversation seed for a top-level chat; a child must
  // never inherit an unrelated conversation's worktree (see below), so skip the
  // binding read entirely when adding a child. Read from (and about) the
  // resolved host, matching the create and the picker; `null` only while no
  // host has resolved at all.
  const latestConversation = useLatestConversationWorkspaceSeed(
    parentId === null ? epicId : null,
    resolvedHostId === null ? null : { hostId: resolvedHostId, hostClient },
  );
  // `null` while the parent's record has not projected, which holds the
  // binding read.
  const parentOwnerKind = useEpicNodeOwnerKind(parentId ?? "");
  const parentInheritance = useOwnerWorkspaceInheritanceSeed({
    client: hostClient,
    hostId: resolvedHostId,
    epicId,
    ownerId: parentId ?? "",
    ownerKind: parentOwnerKind,
    enabled: parentId !== null,
  });
  const seed = useMemo<LatestConversationWorkspaceSeed | null>(() => {
    // Top-level: seed from the latest conversation.
    if (parentId === null) return latestConversation.seed;
    // Child: inherit ONLY from the parent's binding. When that resolves empty
    // (an unbound parent) return null so the modal falls back to the
    // empty/global workspace the user can adjust - never the latest-conversation
    // seed, which would drop the child into an unrelated worktree.
    if (parentInheritance.seed === null) return null;
    return {
      ...parentInheritance.seed,
      sourceOwnerId: parentId,
      sourceOwnerKind: parentOwnerKind ?? "chat",
    };
  }, [
    latestConversation.seed,
    parentId,
    parentInheritance.seed,
    parentOwnerKind,
  ]);
  const settled =
    parentId === null
      ? !latestConversation.pending
      : !parentInheritance.pending;
  return { seed, settled };
}

/**
 * The draft's NON-content fields, over the seed. `content` is rewritten on
 * every keystroke (see `handleDocumentChange`); subscribing to the whole
 * patch here would re-render the entire modal body per character. Live
 * content is routed to an isolated subscriber
 * (`NewConversationModalAttachmentStrip`) plus a boolean submit gate,
 * mirroring the landing composer's isolation.
 */
function useNewConversationDraftFields(
  epicId: string,
  seed: NewConversationModalSeed,
): Pick<NewConversationModalSeed, "settings" | "workspace"> {
  const draftFields = useNewConversationModalStore(
    useShallow((state) => {
      const patch = state.draftPatchesByEpicId[epicId];
      return {
        settings: patch?.settings ?? null,
        workspace: patch?.workspace ?? null,
      };
    }),
  );
  return {
    settings: draftFields.settings ?? seed.settings,
    workspace: draftFields.workspace ?? seed.workspace,
  };
}

/**
 * The placement host's own gates for an agent's first message, as the
 * landing composer's: a managed pack still installing holds the send with
 * its hint. A staged sandbox's send (`stagedAhead`) waits for its own agent
 * on the sandbox instead, checked by `stagedSignInCheck`. `sendRefusal` is
 * what Send would be refused for now by that check.
 */
function usePlacementAgentGates(input: {
  readonly packGate: ComposerPackGate;
  readonly harnessId: GuiHarnessId | null;
  readonly modelSlug: string;
  readonly chipModel: string;
  readonly chooseAnotherHostLabel: string;
  readonly active: boolean;
  readonly stagedAhead: boolean;
  readonly defaultAccountReady: boolean;
  readonly profileRemoved: boolean;
  readonly stagedSurfaceKey: string | null;
  readonly onOpenTerminalInstead: () => void;
  readonly onChooseAnotherHost: () => void;
}): {
  readonly hint: string | null;
  readonly blocked: boolean;
  readonly sendRefusal: ComposerHostNoticeState | null;
  readonly checking: ComposerHostNoticeState | null;
  readonly stagedSignInCheck: StagedSendSignInCheck;
} {
  const { active, stagedAhead, packGate: gate } = input;
  const stagedSignInCheck = useStagedSendSignInCheck({
    harnessId: input.harnessId,
    modelSlug: input.modelSlug,
    modelName: input.chipModel,
    active: active && stagedAhead,
    chooseAnotherHostLabel: input.chooseAnotherHostLabel,
    onOpenTerminalInstead: input.onOpenTerminalInstead,
    onChooseAnotherHost: input.onChooseAnotherHost,
  });
  const { stagedSurfaceKey } = input;
  // Subscribed: a sandbox picked or replaced on this surface is checked at once.
  const stage = useStagedSandboxStore((state) =>
    stagedSurfaceKey === null
      ? null
      : (state.bySurface[stagedSurfaceKey] ?? null),
  );
  const stagedCheck = stage === null ? null : stagedSignInCheck.check(stage);
  const checking = stagedCheck?.pending === true ? stagedCheck : null;
  const accountHint = input.defaultAccountReady ? null : ACCOUNTS_LOADING_HINT;
  if (!active || stagedAhead) {
    const hint = checking?.message ?? (active ? accountHint : null);
    return {
      hint,
      blocked: hint !== null,
      sendRefusal: stagedCheck,
      stagedSignInCheck,
      checking,
    };
  }

  return {
    hint: gate.hint ?? accountHint,
    blocked: gate.blocked || !input.defaultAccountReady || input.profileRemoved,
    sendRefusal: null,
    stagedSignInCheck,
    checking,
  };
}

function useNewConversationModalSeed(
  epicId: string,
  hostId: string | null,
  latestWorkspaceSeed: LatestConversationWorkspaceSeed | null,
): NewConversationModalSeed {
  const latestSettingsSeed = useLatestConversationSettingsSeed();
  const globalWorkspace = useGlobalWorkspaceSnapshot(hostId);
  // Carry forward the last settings used on this epic ON THIS HOST (the
  // chat-tile composer writes `setEpicRunSettings` on send), then the same
  // host's cross-epic last-run, then what the dialog showed on the host
  // before, then the projected latest-conversation settings as a final
  // fallback.
  const { settings: storedSettings, keep } = useKeptRunSettings(epicId, hostId);
  const settings = storedSettings ?? latestSettingsSeed;
  keep(settings);
  return useMemo(
    () => ({
      content: createEmptyNewConversationContent(),
      settings,
      workspace: latestWorkspaceSeed?.workspace ?? globalWorkspace,
    }),
    [globalWorkspace, latestWorkspaceSeed, settings],
  );
}

function useLatestConversationSettingsSeed(): ChatRunSettings | null {
  const chats = useEpicStore((state) => state.chats);
  return useMemo(() => {
    const latest = latestCreatedConversationOwner({ chats });
    if (latest === null) return null;
    const settings = chats.byId[latest.id].settings ?? null;
    return settings === null ? null : { ...settings, ultracode: false };
  }, [chats]);
}

function useGlobalWorkspaceSnapshot(
  hostId: string | null,
): LandingDraftWorkspaceSnapshot {
  return useWorkspaceFoldersStore(
    useShallow((state) => {
      const bucket = selectWorkspaceFoldersBucket(state, hostId);
      return {
        folders: bucket.folders,
        folderInfoByPath: bucket.folderInfoByPath,
        primaryPath: bucket.primaryPath,
      };
    }),
  );
}
