import { RunFolderContext } from "@/components/home/composer/run-folder-context";
import { currentDraftPreview } from "@/hooks/environment/draft-preview";
import { canStartQuotedSandbox } from "@/lib/sandboxes/scoped-sandbox";
import {
  useDraftTarget,
  CurrentDraftTarget,
} from "@/components/environments/draft-destination";
import { toast } from "sonner";
import { CommandPaletteRouterContext } from "@/components/command-palette/command-palette-context";
import { draftTabIntent } from "@/lib/tab-navigation/intents";
import type { NewBotPack } from "@/components/providers/provider-pack-readiness";
import { WORKTREE_WAIT_HINT } from "../hooks/landing-workspace-context";
import {
  currentLandingDeadline,
  phoneLandingPress,
} from "@/lib/composer/phone-stop-hold";
import { CHAT_SUBSCRIBE_SPOKEN_SEND_MINOR } from "@traycer/protocol/host/agent/gui/chat-subscribe-connector-minors";
import { LandingComposerCallContext } from "@/components/layout/voice/composer-call-context";
import {
  getNegotiatedStreamMethodVersions,
  subscribeNegotiatedStreamVersions,
} from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import {
  useVoiceSessionStore,
  type LandingCallSubmission,
} from "@/stores/voice/voice-session-store";
import { useMovingHost } from "@/stores/settings/move-activity";
import { useAccountContextStore } from "@/stores/auth/account-context-store";
import {
  namedTraycerAccount,
  readMessageAccount,
} from "@/lib/traycer-accounts/traycer-accounts";
import {
  decideFirstSend,
  type FirstSend,
  type FirstSendIntent,
} from "./first-sandbox-send";
import {
  type NoticeInputs,
  type PressAnswer,
  useSendAnswer,
  type UnsentToast,
  useSendNotice,
  MESSAGE_NOT_SENT_NOTICE,
  keepStagedAttempt,
  type StagedAttempt,
  type SettlePress,
} from "./landing-send-answer";
import { shallow } from "zustand/vanilla/shallow";
import { composerModelUnresolved } from "@/lib/chats/composer-send-gates";
import {
  captureReadyRemoteSession,
  subscribeRemoteSessionReadiness,
} from "@traycer-clients/shared/host-transport/remote/index";
import {
  CancelAccountWaitContext,
  ComposerSendNoticeContext,
  BlockedSendContext,
  type ComposerSendNotice,
} from "./composer-send-notice-context";
import { providerCliIdForHarness } from "@/lib/provider-ordering";
import {
  isProviderAmbientAuthenticated,
  usableNamedProfileId,
} from "@traycer-clients/shared/providers/provider-ambient-auth";
import type { SentStartPage } from "@/hooks/sandboxes/use-start-page-opening";
import { useHostOptions } from "@/components/settings/host-scope/use-host-options";
import { PROFILE_DISABLED_HINT } from "@/components/providers/provider-profile-model";
import { allocateLandingDraftId } from "@/lib/persist/landing-sends-port";
import { letGoOfPickedSandbox } from "@/lib/composer/composer-host-snapshot";
import {
  accountPreferencesServedByMainProcess,
  accountWriteLifetimeCurrent,
  captureAccountWriteLifetime,
  captureStagedHandoffLifetime,
  type AccountWriteLifetime,
  boundAccountPreferences,
  installedAccountPreferences,
  subscribeAccountPreferences,
  isPreferenceServed,
  preferenceStorage,
} from "@/lib/persist/preference-storage";
import {
  selectDraftOpening,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useHostReadinessController } from "@/components/layout/host-readiness-controller-context";
import { useTabSurfaceActivity } from "@/components/layout/tab-surface-activity-hooks";
import { HOST_PROGRESS_IDLE_HEADING } from "@/lib/host/host-progress-copy";
import {
  usePoolSandboxDefault,
  composerDraftReadyToSend,
} from "@/components/composer/use-pool-sandbox-default";
import { PoolComposerActions } from "@/components/composer/pool-composer-actions";
import { landingDraftIsRetired } from "@/lib/drafts/landing-draft-retirement";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { usePoolComputerUnavailable } from "@/hooks/host/use-pool-computer-unavailable";
import { useUltracodeCarrierSupported } from "@/components/home/data/model-ultracode";
import {
  SupersededAuthEraError,
  type AuthService,
  type LocalCredentialRemovalFact,
} from "@/lib/auth/auth-service";
import {
  useWritePress,
  writePressEnded,
  type WritePress,
} from "@/hooks/use-write-press";
import { useHostBinding as useWriteHostBinding } from "@/lib/host/runtime";
import { captureComposerSubmitGeneration } from "@/lib/composer/composer-submit-generation";
import { signedInUserId } from "@/lib/sandboxes/sandbox-account-fence";
import {
  use,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type { ProviderTerminalLoginSurface } from "@/lib/providers/provider-terminal-login-surface";
import { createStore } from "zustand/vanilla";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@/lib/host";

import { AttachmentStrip } from "@/components/chat/composer/attachments/attachment-strip";
import { useLandingImageFetcher } from "@/hooks/composer/use-landing-image-fetcher";
import { useComposerPendingImageIngest } from "@/hooks/composer/use-composer-pending-image-ingest";
import {
  hasLandingImageBytes,
  sessionObjectUrl,
} from "@/lib/composer/landing-image-store";
import { useDraftFirstImageFetcher } from "@/lib/attachments/use-draft-image-fetcher";
import { markLandingEditorMounted } from "@/lib/composer/landing-image-gc";
import type { DraftSelection } from "@/stores/composer/composer-draft-store";
import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import { useComposerPickerItems } from "@/components/chat/composer/picker/use-composer-picker-items";
import { NO_LOCAL_SLASH_COMMANDS } from "@/hooks/composer/use-slash-commands";
import { useProfileRateLimitSwitchPrompt } from "@/components/chat/composer/use-profile-rate-limit-switch-prompt";
import { ProfileRateLimitSwitchBanner } from "@/components/chat/composer/profile-rate-limit-switch-banner";
import { ProfileDisabledBanner } from "@/components/chat/composer/profile-disabled-banner";
import { useProfileEligibilityGate } from "@/components/chat/composer/use-profile-eligibility-gate";
import { ProviderReauthBanner } from "@/components/chat/composer/provider-reauth-banner";
import { MISSING_PROFILE_MESSAGE } from "@traycer-clients/shared/host-transport/profile-lifecycle-rejection";
import {
  SIGNED_OUT_SEND_HINT,
  continueOnTerminalOffered,
  useLandingProviderReauthGate,
  type ProviderReauthGate,
} from "@/components/chat/composer/use-provider-reauth-gate";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { useRefreshProvidersListOnTurn } from "@/hooks/providers/use-refresh-providers-list-on-turn";
import { commitProfileSelection } from "@/stores/composer/commit-selection";
import { ComposerBody } from "@/components/home/composer/composer-body";
import { LANDING_COMPOSER_EDITOR_CLASSNAME } from "@/components/home/composer/composer-editor-classnames";
import { SurfaceActivityProvider } from "@/components/home/composer/surface-activity-context";
import { useSurfaceActivity } from "@/components/home/composer/surface-activity-hooks";
import { LandingComposerPlace } from "@/components/home/composer/start-page-chat";
import { useStartPageStage } from "@/components/home/composer/use-start-page-stage";
import {
  forkWithStartPageOpening,
  openStartPageChat,
} from "@/lib/sandboxes/start-page-opening";
import { useComposerDictation } from "@/hooks/composer/use-composer-dictation";
import { useLandingComposerPaste } from "@/hooks/composer/use-landing-composer-paste";
import {
  forgetAskedSend,
  hasPendingDictation,
  useSendOnceReady,
} from "@/hooks/composer/use-send-once-ready";
import { useStagedTypedPathsReach } from "@/hooks/composer/use-typed-paths-reach";
import { useKeptRunSettings } from "@/hooks/composer/use-kept-run-settings";
import { useAccountLastPickStore } from "@/stores/composer/account-last-pick-store";
import {
  composerAttachmentsHoldSend,
  isAttachmentIngestPending,
  useComposerFileRoute,
} from "@/hooks/composer/use-composer-paste";
import { containsPendingFileAttachment } from "@/lib/composer/file-attachments";
import type { FileNodeSettle } from "@/lib/composer/file-attachment-upload";
import { useDraftsPutFileBlob } from "@/hooks/drafts/use-drafts-put-file-blob-mutation";
import { settleFileNodeInLandingDraft } from "@/components/home/composer/landing-file-attachments";
import {
  useLandingComposerMentionRoots,
  useLandingRunWorkingDirectory,
} from "@/hooks/composer/use-workspace-mention-roots";
import { useRunnerHost } from "@/providers/use-runner-host";
import { useComposerToolbarStore } from "@/components/home/hooks/use-composer-toolbar-store";
import {
  catalogMatchesSelection,
  catalogSettledFor,
  chipModelName,
  runHistoryOverride,
  type ComposerToolbarState,
  type ComposerToolbarStore,
} from "@/stores/composer/composer-toolbar-store";
import { useComposerPackGate } from "@/components/home/hooks/use-composer-pack-gate";
import { Button } from "@/components/ui/button";
import { NewBotNotice } from "@/components/epic-canvas/sidebar/new-bot-pack-failure";
import { ComposerStagedSurfaceKeyProvider } from "@/components/composer/composer-staged-sandbox-context";
import { useSandboxDefaultAgent } from "@/hooks/sandboxes/use-sandbox-default-agent";
import { useStartPageOpening } from "@/hooks/sandboxes/use-start-page-opening";
import { useStageFallbackHostLine } from "@/hooks/sandboxes/use-stage-fallback-host-line";
import {
  useStagedSendSignInCheck,
  type StagedSendSignInCheck,
} from "@/hooks/sandboxes/use-staged-send-sign-in-check";
import { stagedSandboxCheckingNotice } from "@/lib/sandboxes/sandbox-agent-refusal";
import { useRecordSandboxSetupTask } from "@/hooks/sandbox-setup/use-record-sandbox-setup-task";
import { fallbackSeedSource } from "@/lib/composer/composer-seed-source";
import {
  selectHostRunSettings,
  useComposerRunSettingsStore,
} from "@/stores/composer/composer-run-settings-store";
import {
  selectWorkspaceFoldersBucket,
  useWorkspaceFoldersStore,
  WORKSPACE_FOLDERS_KEY,
} from "@/stores/workspace/workspace-folders-store";
import {
  landingDraftEditTakenIn,
  landingRowIsForeign,
  useLandingDraftNamedHostId,
  useLandingDraftRunSelection,
  isOpenLandingDraft,
  landingSiblingPending,
  useLandingSiblingPending,
  useLandingDraftStore,
  type LandingDraftTab,
} from "@/stores/home/landing-draft-store";
import { useReopenedLandingDraftsStore } from "@/stores/home/reopened-landing-drafts-store";
import {
  landingDraftOpen,
  watchLandingDraftOpen,
} from "@/stores/home/landing-draft-owner-watch";
import {
  stagedWorktreeIntentIsSuspended,
  stagedWorktreeIntentRevision,
  useWorktreeIntentStagingStore,
} from "@/stores/worktree/worktree-intent-staging-store";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useOnAutomaticHostMove } from "@/hooks/composer/use-staging-reset-on-move";
import { toastRepointedStagingReset } from "@/lib/composer/repointed-staging-toast";
import {
  draftRuntimeRegistry,
  EMPTY_DRAFT_RUNTIME_CONTENT,
  imageHashes,
  type DraftRuntime,
  type DraftRuntimeState,
} from "@/stores/home/draft-runtime-registry";
import { useResolvedWorkspaceFolders } from "@/hooks/workspace/use-resolved-workspace-folders-query";
import { deriveFolderlessAllowedWorkspaceAvailability } from "@/lib/composer/workspace-composer-availability";
import {
  useLandingComposerActions,
  type LandingComposerActions,
  type LandingComposerSubmitArgs,
  type LandingPlacementRefusal,
  type LandingStagedSandboxResult,
} from "@/components/home/hooks/use-landing-composer-actions";
import { useLandingNewChatPrestart } from "@/components/home/hooks/use-landing-new-chat-prestart";
import {
  landingComposerSettingsSeedForDraft,
  landingMintedDraftSettings,
} from "@/components/home/composer/landing-composer-settings-seed";
import { contentIsSubmittable } from "@/lib/composer/composer-content";
import type { LandingPlacementTarget } from "@/lib/composer/landing-placement";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import {
  useComposerPlacement,
  type LandingComposerPlacement,
} from "@/hooks/host/use-composer-placement";
import { useComposerSurfaceHostKey } from "@/hooks/host/use-composer-surface-host-pin";
import { useSurfaceHostSelectionStore } from "@/stores/host/surface-host-selection-store";
import { useLandingDraftSandboxSurfaceKey } from "@/hooks/sandboxes/use-landing-draft-sandbox-surface-key";
import {
  useStagedSandboxHandoff,
  useStagedSandboxSend,
  useOpenLandingStagedTerminal,
  stagedHandoffRetryBusy,
  stagedScopeRetryCurrent,
  type StagedResubmit,
  type StagedRetryAuthority,
  type StagedSendScope,
} from "@/components/composer/use-staged-sandbox-send";
import { useStagedWorkspaceGate } from "@/components/composer/use-staged-workspace-gate";
import {
  canPrepareDraftSandbox,
  useDraftSandboxStart,
} from "@/components/composer/use-draft-sandbox-start";
import {
  handoffOwnerLive,
  preparingDraft,
  captureStagedSend,
  withDraftSendCheck,
  pressedCreateAccount,
  readStagedSandbox,
  stagedSandboxMoveInFlight,
  stagedSandboxLineage,
  captureStageCancellation,
  stagedSandboxLaunchToken,
  useStagedSandbox,
  useStagedSandboxStore,
  useSandboxPicked,
  type HandoffOwnerWatch,
  type StagedSandbox,
  type StagedSandboxLineage,
  type StagedChatLaunch,
} from "@/stores/composer/staged-sandbox-store";
import { useLandingPanelStore } from "@/stores/home/landing-panel-store";
import { useProvidersListForClient } from "@/hooks/providers/use-providers-list-query";
import { useGuiHarnessesQueryForClient } from "@/hooks/harnesses/use-gui-harness-catalog";
import { useFirstMessageDefaultProfileId } from "@/hooks/providers/use-first-message-default-profile-id";
import {
  ACCOUNTS_LOADING_HINT,
  ACCOUNT_PROBE_WAIT_MS,
  accountPrestartHostId,
  useSignedOutTerminalDefaultAccount,
} from "@/hooks/providers/use-signed-out-terminal-default-account";
import { startVisibleInterval } from "@/lib/dom/visible-interval";
import type { GuiHarnessOption } from "@traycer/protocol/host/index";
import type { ProvidersListResponse } from "@traycer/protocol/host/provider-schemas";
import { composerDisplayPlainText } from "@/lib/composer/composer-clipboard";
import { startLandingSendDeadline } from "@/lib/epics/held-landing-sends";
import { captureSubmittedChatJSONContent } from "@/lib/composer/tiptap-json-content";
import { resolveDesktopPlatform } from "@/lib/windows/desktop-capabilities";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import { landingDraftHeldBySend } from "@/lib/sandboxes/pending-landing-source-ref";
import { prepareDesktopLandingSource } from "@/components/home/hooks/prepare-desktop-landing-source";
import type { PreparedDesktopLandingSource } from "@/components/home/hooks/desktop-landing-handoff";
import type { GuardedDraftSnapshotLease } from "@/lib/drafts/guarded-draft-snapshot-lease";
import type { ComposerEditorIncarnation } from "@/lib/composer/composer-editor-incarnation";
import {
  pendingSendLosesDisplayText,
  pendingSendLosesInlineImage,
  pickedRunSettings,
  stagedChatAgentReadiness,
} from "@/lib/sandboxes/pending-sandbox-send";
import {
  captureDesktopStagedLandingRemovalCapability,
  desktopPendingLandingReturn,
  desktopUndeliveredSends,
} from "@/lib/persist/undelivered-sends-port";
import {
  buildChatRunSettings,
  permissionFromChatRunSettings,
  reasoningFromChatRunSettings,
  selectionFromChatRunSettings,
  serviceTierFromChatRunSettings,
} from "@/lib/composer/chat-run-settings";
import { useSandboxDefaultModel } from "@/hooks/sandboxes/use-sandbox-default-model";
import { handLandingSandboxSend } from "@/components/home/hooks/landing-sandbox-send-handoff";
import {
  beginSandboxCreateTiming,
  sandboxTimingNow,
} from "@/lib/sandboxes/sandbox-delivery-timing";
import {
  landingDraftOwnSurfaceKey,
  stagedSandboxPinSurfaceKey,
} from "@/stores/host/surface-host-selection-store";
import {
  ComposerHostNotice,
  type ComposerHostNoticeState,
} from "@/components/home/composer/composer-host-notice";
import { LandingTeamChatLine } from "@/components/home/composer/landing-team-chat-line";
import { usePendingTaskFailure } from "@/stores/home/pending-task";
import { measureSentBox, startTaskEntrance } from "@/stores/home/task-entrance";
import { NewTaskIdeas } from "@/components/home/new-task-ideas";
import { useLandingOwner } from "@/hooks/home/use-landing-owner";
import {
  resolveLandingOwner,
  type LandingOwnerTeam,
} from "@/components/home/composer/landing-owner-model";
import type { StageConfiguration } from "@/lib/sandboxes/sandbox-stage-model";
import type { LandingDraftIntro } from "@/stores/home/landing-draft-intro";
import { introDraftMarker } from "@/components/task-bots/intro-drafts";
import { useLandingReturnedSandbox } from "@/hooks/sandboxes/use-returned-sandbox-stage";
import { useStageRestingPick } from "@/hooks/sandboxes/use-task-sandbox-placement";
import { useStageDraftImages } from "../hooks/use-stage-draft-images";
import { useAwayComputerNotice } from "@/hooks/composer/use-away-computer-notice";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import { ComposerDraftsControl } from "@/components/composer/drafts/composer-drafts-control";
import { forkLandingDraftInPlace } from "@/lib/drafts/landing-draft-fork";
import { useDraftAuthorityControl } from "@/hooks/drafts/use-draft-authority";

interface LandingComposerProps {
  readonly draftId: string | null;
  /**
   * Pre-minted draft id used as the React mount key while `draftId` is null.
   * Threaded into `setSnapshot`'s create branch so the first substantive edit
   * creates the draft under that same id (no editor remount). Null when bound.
   */
  readonly pendingCreateId: string | null;
  readonly initialSettings: ChatRunSettings | null;
  readonly workspaceControls: (disabled: boolean) => ReactNode;
}

type LandingSubmitToolbar = LandingComposerSubmitArgs["toolbar"];

type LandingSubmit = (
  call: LandingCallSubmission | undefined,
  authority: ManualSendAuthority | undefined,
) => boolean | Promise<boolean>;

/** What a Send made now would run with. */
function liveSubmitToolbar(store: ComposerToolbarStore): LandingSubmitToolbar {
  const toolbar = store.getState();
  return {
    selection: toolbar.selection,
    reasoning: toolbar.reasoning,
    serviceTier: toolbar.serviceTier,
    permission: toolbar.permission,
    ultracode: toolbar.ultracode,
    accountChosen: toolbar.accountChosen,
    historyOverride: runHistoryOverride(toolbar),
  };
}

/** A retry in the transcript has its own line. Otherwise the retry
 * joins the other outcomes under the message box. */
function useSendFailureNotice(
  actions: LandingComposerActions,
  runtime: DraftRuntime | null,
  isSubmitting: boolean,
  chat: SentStartPage | null,
) {
  const failure = usePendingTaskFailure(runtime?.pendingTask ?? null);
  const userId = useAuthStore((state) => state.profile?.userId ?? null);
  const opening = useInitialChatHandoffStore((state) =>
    runtime === null
      ? null
      : selectDraftOpening(state, runtime.draftId, userId),
  );
  if (opening) {
    if (isSubmitting && actions.retryingActionId !== opening.clientActionId)
      return null;
    const retry = {
      kind: "refused",
      pending: actions.isPending,
      message:
        failure?.message ?? "Couldn’t confirm task creation. Retry to check.",
      action: {
        label: "Retry",
        onAction: () => {
          void actions.retryOpening(opening);
        },
      },
    } satisfies ComposerHostNoticeState;
    return {
      key: opening.clientActionId ?? opening.key,
      notice: retry,
      transcript: chat?.phase.kind === "unanswered",
      task: null,
    };
  }
  if (!failure || !runtime) return null;
  const task = runtime.pendingTask;
  const notice: ComposerHostNoticeState = {
    kind: "refused",
    message: failure.message,
    action: { label: failure.retryLabel, onAction: () => task.retry() },
  };
  return { key: failure, notice, transcript: false, task };
}

function failedPackKey(
  pack: NewBotPack | null,
  hostId: string | null,
  harnessId: string | null,
) {
  return pack?.pending && pack.preparing?.kind === "error" && pack.pack !== null
    ? JSON.stringify([
        hostId,
        harnessId,
        pack.pack,
        pack.preparing.reason,
        pack.preparing.retryAtMs,
      ])
    : null;
}

/**
 * A pack's failure, a first send and a create still unconfirmed each say their
 * own piece, outside the notice slot. A first send that ended with no line says
 * nothing, though the draft still remembers it.
 */
function speaksOutsideNotice(
  source: string | undefined,
  failure: object | null,
  chat: SentStartPage | null,
): boolean {
  const silent =
    chat === null || (chat.phase.kind === "ended" && chat.phase.line === null);
  return source === "pack" || failure !== null || !silent;
}

function useLandingNotices(input: {
  readonly actions: LandingComposerActions;
  readonly runtime: DraftRuntime | null;
  readonly isSubmitting: boolean;
  readonly chat: SentStartPage | null;
  readonly line: ReactNode;
  readonly pack: NewBotPack | null;
  readonly hostId: string | null;
  readonly harnessId: string | null;
  readonly heldAtMount: string | null;
  readonly advice: Pick<NoticeInputs, "selection" | "live" | "restore">;
  readonly waiting: boolean;
  readonly packBlocked: boolean;
  readonly stagedAhead: boolean;
  readonly catalogue: ComposerHostNoticeState | null;
}) {
  const { actions, runtime, isSubmitting, chat, pack, hostId, harnessId } =
    input;
  const failure = useSendFailureNotice(actions, runtime, isSubmitting, chat);
  const accountId = useAuthStore((state) => state.profile?.userId ?? null);
  const packKey = failedPackKey(pack, hostId, harnessId);
  const order = useSendNotice({
    ...input.advice,
    ...input,
    accountId,
    packKey,
    retryKey: failure && !failure.transcript ? failure.key : null,
    retry: failure?.notice ?? null,
  });
  // An unconfirmed create can outlive its notice. Send must never replay it.
  const opening = failure?.task === null ? failure : null;
  const [hidden, hide] = useState<string | null>(null);
  const transcript = opening?.transcript && opening.key !== hidden;
  const { recover } = order;
  const hasOpening = opening?.transcript === false;
  const recoverOpening = useCallback(
    (call: LandingCallSubmission | undefined) => {
      if (call || !hasOpening) return false;
      recover("retry");
      return true;
    },
    [hasOpening, recover],
  );
  const recoverSend = useCallback(() => {
    if (!input.stagedAhead && input.packBlocked && packKey !== null)
      recover("pack");
    else recoverOpening(undefined);
  }, [input.stagedAhead, input.packBlocked, packKey, recover, recoverOpening]);
  return {
    ...order,
    recoverOpening,
    recoverSend,
    blockedSend: input.waiting ? null : recoverSend,
    recovery:
      opening && !transcript && order.source !== "retry" ? (
        <Button
          type="button"
          size="sm"
          variant="link"
          className="self-start"
          disabled={opening.notice.pending}
          onClick={opening.notice.action.onAction}
        >
          Retry previous task
        </Button>
      ) : null,
    pack: order.source === "pack" ? pack : null,
    anotherSpeaks: speaksOutsideNotice(order.source, failure, input.chat),
    line: transcript ? (
      <ComposerHostNotice
        notice={opening.notice}
        onDismiss={() => hide(opening.key)}
      />
    ) : (
      input.line
    ),
    onDismiss: () => {
      if (order.source === "retry") failure?.task?.dismiss();
      order.dismiss();
    },
  };
}

/**
 * Where the composer's actions go. A create without an answer may have made its
 * task, so its Retry asks the computer it went to, whichever one the page, or
 * another Start page that shares its pick, has picked since.
 */
function useActionsTarget(
  draftId: string | null,
  submitTarget: LandingPlacementTarget,
): LandingPlacementTarget {
  const phase = useStartPageOpening(draftId)?.phase;
  const askedHostId = phase?.kind === "unanswered" ? phase.task.hostId : null;
  const client = useHostClientForHostId(askedHostId);
  return useMemo(
    () =>
      askedHostId === null
        ? submitTarget
        : { ...submitTarget, resolvedHostId: askedHostId, client },
    [askedHostId, client, submitTarget],
  );
}

/** Both preparation and the create itself hold this window's Send. */
function landingSubmissionInFlight(
  runtime: DraftRuntimeState,
  createPending: boolean,
): boolean {
  return runtime.isSubmitting || createPending;
}

/**
 * What Send would be refused for now: the stage's check while a stage takes
 * the send. Read on every render, so a refusal already shown follows the pick
 * and the placement.
 */
function landingAdvice(
  stage: StagedSandbox | null,
  signIn: StagedSendSignInCheck,
  harnessId: string | null,
  modelSlug: string,
) {
  return {
    selection: JSON.stringify([stage?.target, harnessId, modelSlug]),
    live: landingSendRefusal(stage, signIn),
    restore:
      stage && signIn.restore ? signIn.restore.bind(null, stage) : undefined,
  };
}

function landingSendRefusal(
  stage: StagedSandbox | null,
  signIn: StagedSendSignInCheck,
): NoticeInputs["live"] {
  if (stage === null || stage.phase === "handoff") return null;
  const notice = signIn.check(stage);
  if (notice?.pending) return undefined;
  if (notice) return notice;
  return signIn.canClear?.(stage) ? null : undefined;
}

interface LandingDraftRunOwner {
  readonly accountId: string | null | undefined;
  readonly followsDefault: boolean;
  readonly authProfile: object | null;
  readonly authStatus: string;
}

function useLandingDraftRunOwner(draftId: string | null): LandingDraftRunOwner {
  const desktop = accountPreferencesServedByMainProcess();
  const authProfile = useAuthStore((state) => state.profile);
  const authStatus = useAuthStore((state) => state.status);
  const accountId = authProfile?.userId ?? null;
  const scoped = useLandingDraftRunSelection(draftId);
  const legacyFollowsDefault = useLandingDraftStore(
    (state) =>
      draftId === null ||
      state.drafts.find((entry) => entry.id === draftId)
        ?.accountFollowsDefault === true,
  );
  return {
    authProfile,
    authStatus,
    accountId: desktop ? accountId : undefined,
    followsDefault: desktop
      ? (scoped?.followsDefault ?? true)
      : legacyFollowsDefault,
  };
}

function landingRunOwnerIsCurrent(
  accountId: string | null | undefined,
): boolean {
  return (
    accountId === undefined ||
    (boundAccountPreferences()?.accountId ?? null) === accountId
  );
}

interface DraftSettingsEdit {
  readonly hostId: string | null;
  readonly seed: ChatRunSettings | null;
  readonly unresolvedBox: symbol | null;
  readonly draftId: string;
  readonly fork: "source" | "transferring" | "claimed";
  readonly key: string;
  readonly owner: string;
  readonly lifetime: AccountWriteLifetime;
}

// The runtime and its in-place fork keep the exact edited document across
// a remount. A restored or mirrored copy has no pending save in this window.
const draftSettingsEdits = new WeakMap<JsonContent, DraftSettingsEdit>();

// The ordinary gate can open on probe expiry. A deferred press also needs
// a positive answer for the account that ordinary Send actually selected.
function confirmedGuestProfile(
  state: ComposerToolbarState,
  list: ProvidersListResponse | undefined,
) {
  const { selection, defaultAccount: account, catalog } = state;
  const { profileId, harnessId } = selection;
  const cli = providerCliIdForHarness(harnessId);
  const row = list?.providers.find((entry) => entry.providerId === cli);
  if (
    !row?.enabled ||
    account?.hostId !== catalog.hostId ||
    account.harnessId !== harnessId ||
    account.profileId !== profileId
  )
    return undefined;
  const usable =
    profileId === null
      ? isProviderAmbientAuthenticated(row)
      : usableNamedProfileId(row, profileId) === profileId;
  return usable ? profileId : undefined;
}

function providerEnvironment(list: ProvidersListResponse | undefined) {
  return list && (list.profileRecordsEnvironmentId ?? null);
}

function confirmedDraftModel(
  state: ComposerToolbarState,
  hostId: string | null,
) {
  return (
    catalogSettledFor(state, hostId) &&
    state.selectionCatalogConfirmed &&
    state.values.selection.harnessId === state.selection.harnessId &&
    !state.pendingSettingsEmit &&
    state.sandboxRunTarget === null
  );
}

function pendingDraftEdit(
  content: JsonContent,
  draftId: string | null,
  key: string | null,
  owner: string | null | undefined,
) {
  const edit = draftSettingsEdits.get(content);
  return edit &&
    edit.draftId === draftId &&
    edit.key === key &&
    edit.owner === owner &&
    accountWriteLifetimeCurrent(edit.lifetime)
    ? edit
    : null;
}

function draftSettingsAfterAccount(
  edit: DraftSettingsEdit,
  toolbar: ComposerToolbarState,
): ChatRunSettings | null {
  if (edit.unresolvedBox || !edit.seed) return buildChatRunSettings(toolbar);
  if (edit.seed.harnessId !== toolbar.selection.harnessId) return null;
  return { ...edit.seed, profileId: toolbar.selection.profileId };
}

function forkWithDraftSettings(sourceId: string): string | null {
  const nextId = forkLandingDraftInPlace(sourceId);
  const row = findLandingDraft(nextId);
  if (row) {
    const edit = draftSettingsEdits.get(row.content);
    if (edit?.draftId === sourceId && edit.fork === "source")
      draftSettingsEdits.set(row.content, {
        ...edit,
        draftId: row.id,
        fork: "transferring",
      });
  }
  return nextId;
}

/** Only this window's edit can seed a desktop draft. Opening a replica,
 * the terminal, or a draft in another window never starts a write. */
function useRememberDraftSettings(input: {
  readonly settingsSeed: ChatRunSettings | null;
  readonly toolbarStore: ComposerToolbarStore;
  readonly draftId: string | null;
  readonly accountId: string | null | undefined;
  readonly hostId: string | null;
  readonly active: boolean;
  readonly content: JsonContent;
  readonly accountReady: boolean;
}) {
  const { toolbarStore, draftId, accountId, hostId } = input;
  const ready = input.active && input.accountReady;
  const installed = useSyncExternalStore(
    subscribeAccountPreferences,
    installedAccountPreferences,
  );
  const settled = useStore(
    toolbarStore,
    (state) =>
      confirmedDraftModel(state, hostId) && !state.accountValidationPending,
  );
  const save = useCallback(
    (pending: DraftSettingsEdit, content: JsonContent) => {
      if (
        !ready ||
        !settled ||
        hostId === null ||
        pending.owner !== accountId ||
        installed !== accountId ||
        !accountWriteLifetimeCurrent(pending.lifetime)
      )
        return;
      const toolbar = toolbarStore.getState();
      if (toolbar.accountChosen || !confirmedDraftModel(toolbar, hostId))
        return;
      const settings = draftSettingsAfterAccount(pending, toolbar);
      if (!settings) return;
      const row = findLandingDraft(pending.draftId);
      if (!row || row.closed || (row.runSettingsKey ?? row.id) !== pending.key)
        return;
      if (!landingRunOwnerIsCurrent(accountId)) return;
      draftSettingsEdits.delete(content);
      useComposerRunSettingsStore
        .getState()
        .setLandingDraftRunSelection(pending.key, {
          settings,
          followsDefault: true,
          onlyIfMissing: true,
        });
    },
    [ready, settled, installed, hostId, accountId, toolbarStore],
  );

  // Only an immediate fork may take over an unsettled model. Its layout
  // effect runs before the old box's passive cleanup. If the person left
  // instead, nothing claims the edit and the old box discards it.
  const [box] = useState(() => Symbol());
  const unresolved = useRef<JsonContent | null>(null);
  useEffect(
    () => () => {
      const held = unresolved.current;
      if (held && draftSettingsEdits.get(held)?.unresolvedBox === box)
        draftSettingsEdits.delete(held);
    },
    [box],
  );

  const { content, settingsSeed } = input;
  useLayoutEffect(() => {
    const edit = draftSettingsEdits.get(content);
    if (!edit || edit.draftId !== draftId) return;
    if (edit.unresolvedBox && edit.unresolvedBox !== box) {
      if (edit.fork !== "transferring") return;
      unresolved.current = content;
      draftSettingsEdits.set(content, {
        ...edit,
        fork: "claimed",
        unresolvedBox: box,
      });
    }
    save(edit, content);
  }, [box, content, draftId, save]);

  return useCallback(
    (id: string, content: JsonContent) => {
      if (accountId === undefined || accountId === null) return;
      const row = findLandingDraft(id);
      if (!row) return;
      // An early edit can precede the account's first admission.
      const lifetime =
        installedAccountPreferences() === null
          ? captureStagedHandoffLifetime()
          : captureAccountWriteLifetime();
      const toolbar = toolbarStore.getState();
      const confirmed = confirmedDraftModel(toolbar, hostId);
      const pending: DraftSettingsEdit = {
        // Freeze the visible choices now. Only the account may arrive later.
        seed: confirmed ? buildChatRunSettings(toolbar) : settingsSeed,
        unresolvedBox: confirmed ? null : box,
        hostId,
        draftId: id,
        fork: "source",
        key: row.runSettingsKey ?? id,
        owner: accountId,
        lifetime,
      };
      // A foreign draft forks and can remount synchronously in noteEdit.
      // Save the displayed selection before losing this toolbar.
      unresolved.current = confirmed ? null : content;
      draftSettingsEdits.set(content, pending);
      if (landingRowIsForeign(row)) save(pending, content);
    },
    [accountId, box, save, toolbarStore, hostId, settingsSeed],
  );
}

interface PendingLandingPick {
  readonly settings: ChatRunSettings;
  readonly followsDefault: boolean;
  readonly lifetime: AccountWriteLifetime;
}

/** The pick, unless its account has left since. */
function currentPick(
  pick: PendingLandingPick | null,
): PendingLandingPick | null {
  return pick !== null && accountWriteLifetimeCurrent(pick.lifetime)
    ? pick
    : null;
}

/** A pick made before the page has a draft: it stays when the computer changes. */
function useUnboundRunPick(draftId: string | null) {
  const [unboundRunPick, setUnboundRunPick] =
    useState<PendingLandingPick | null>(null);
  return {
    unboundRunPick,
    setUnboundRunPick,
    unboundSettings:
      draftId === null ? currentPick(unboundRunPick)?.settings : undefined,
  };
}

function capturedChatSendPending(
  stage: StagedSandbox | null,
  ownerId: string | null,
): boolean {
  return (
    stage !== null &&
    stage.phase !== "staged" &&
    stage.ownerId === ownerId &&
    stage.failure === null &&
    stage.sendTaken &&
    (stage.chatLaunch ?? null) !== null
  );
}

const STAGED_DEFAULT_ACCOUNT_POLL_MS = 2_000;

interface StagedLandingModelReadiness {
  readonly settled: boolean;
  readonly model: string | null;
  readonly profileId: string | null;
  readonly canRetryModel: boolean;
  readonly retryHandoff: () => Promise<void> | null;
  readonly retryReadIdentity: string;
}

function stagedChatLaunchToolbar(
  launch: StagedChatLaunch | null,
  model: string | null,
  profileId: string | null,
): LandingSubmitToolbar | null {
  if (launch === null || model === null) return null;
  const settings = { ...launch.settings, model, profileId };
  const historyOverride =
    launch.historyOverride ??
    (!launch.accountChosen && profileId !== launch.settings.profileId
      ? { profileId: launch.settings.profileId }
      : undefined);
  return {
    selection: selectionFromChatRunSettings(settings),
    reasoning: reasoningFromChatRunSettings(settings),
    serviceTier: serviceTierFromChatRunSettings(settings),
    permission: permissionFromChatRunSettings(settings),
    ultracode: settings.ultracode,
    accountChosen: launch.accountChosen,
    historyOverride,
  };
}

function useStagedLaunchAccount(input: {
  readonly launch: StagedChatLaunch | null;
  readonly requestId: string | null;
  readonly ready: boolean;
  readonly hostId: string | null;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly harnesses: ReadonlyArray<GuiHarnessOption> | undefined;
  readonly providers: ProvidersListResponse | undefined;
  readonly providerUpdatedAt: number;
  readonly refetchProviders: () => Promise<unknown>;
}): { readonly profileId: string | null; readonly waiting: boolean } {
  const {
    launch,
    requestId,
    ready,
    hostId,
    client,
    harnesses,
    providers,
    providerUpdatedAt,
    refetchProviders,
  } = input;
  const catalog = useGuiHarnessesQueryForClient(client, {
    enabled: false,
    subscribed: launch !== null,
  });
  const defaultAccount = useFirstMessageDefaultProfileId({
    client,
    requestId,
    active: launch !== null && ready,
    hostId,
    harnessId: launch?.settings.harnessId ?? "traycer",
    profileId: launch?.settings.profileId ?? null,
    accountFollowsDefault: launch !== null && !launch.accountChosen,
    providers,
    providerUpdatedAt,
    harnesses: catalog.data?.harnesses ?? harnesses,
    catalogUpdatedAt: catalog.dataUpdatedAt,
  });
  const { refetchScopedProvider } = defaultAccount;
  useEffect(() => {
    if (!defaultAccount.waiting) return;
    return startVisibleInterval({
      tick: () => {
        void refetchProviders();
        void refetchScopedProvider?.({ cancelRefetch: false });
      },
      intervalMs: STAGED_DEFAULT_ACCOUNT_POLL_MS,
      fireOnShow: true,
    });
  }, [defaultAccount.waiting, refetchProviders, refetchScopedProvider]);
  return {
    profileId: launch === null ? null : defaultAccount.profileId,
    waiting: defaultAccount.waiting,
  };
}

/** Executable and model readiness for a captured Start Page send. */
function useStagedLandingChatReadiness(input: {
  readonly launch: StagedChatLaunch | null;
  readonly requestId: string | null;
  readonly toolbarStore: ComposerToolbarStore;
  readonly hostId: string | null;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly providers: ProvidersListResponse | undefined;
  readonly providerUpdatedAt: number;
  readonly refetchProviders: () => Promise<unknown>;
}): StagedLandingModelReadiness {
  const {
    launch,
    requestId,
    toolbarStore,
    hostId,
    client,
    providers,
    providerUpdatedAt,
    refetchProviders,
  } = input;
  const harnesses = useStore(toolbarStore, (state) =>
    launch !== null && state.catalog.hostId === hostId
      ? state.catalog.harnesses
      : undefined,
  );
  const baseReadiness =
    launch === null
      ? "waiting"
      : stagedChatAgentReadiness(
          launch.settings.harnessId,
          harnesses,
          providers?.providers,
          null,
        ).kind;
  const account = useStagedLaunchAccount({
    launch,
    requestId,
    ready: baseReadiness === "ready",
    hostId,
    client,
    harnesses,
    providers,
    providerUpdatedAt,
    refetchProviders,
  });
  const readiness = account.waiting ? "waiting" : baseReadiness;
  const needsModel = launch?.settings.model === "" && readiness === "ready";
  const defaultModel = useSandboxDefaultModel({
    client: needsModel ? client : null,
    hostId,
    requestId,
    harnessId: launch?.settings.harnessId ?? "traycer",
    profileId: account.profileId,
    automatic: true,
  });
  const model =
    readiness === "ready" ? launch?.settings.model || defaultModel.model : null;
  const canRetryModel = needsModel && defaultModel.unavailable;
  const { refetch } = defaultModel;
  const retryHandoff = useCallback(
    () => (canRetryModel ? refetch() : null),
    [canRetryModel, refetch],
  );
  return {
    settled:
      readiness !== "waiting" &&
      (!needsModel || model !== null || canRetryModel),
    model,
    profileId: account.profileId,
    canRetryModel,
    retryHandoff,
    retryReadIdentity: defaultModel.readIdentity,
  };
}

function useLandingStagedHandoffReadiness(input: {
  readonly waiting: boolean;
  readonly defaultAccountReady: boolean;
  readonly surfaceKey: string;
  readonly ownerId: string | null;
  readonly hostId: string | null;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly toolbarStore: ComposerToolbarStore;
  readonly canSubmit: boolean;
  readonly canSubmitCaptured: boolean;
  /** The picked sign-in is switched off, or is being switched on. */
  readonly profileDisabled: boolean;
}): {
  readonly guestProviders: ProvidersListResponse | undefined;
  readonly providerError: boolean;
  readonly chatLaunch: StagedChatLaunch | null;
  readonly model: string | null;
  readonly profileId: string | null;
  readonly canSubmit: boolean;
  readonly canRetryModel: boolean;
  readonly retryHandoff: () => Promise<void> | null;
  readonly retryReadIdentity: string;
} {
  const { surfaceKey, ownerId, hostId, client, toolbarStore } = input;
  const handoff = useStagedSandboxStore((state) => {
    const stage = state.bySurface[surfaceKey];
    return stage?.phase === "handoff" &&
      stage.createdHostId === hostId &&
      stage.ownerId === ownerId
      ? stage
      : null;
  });
  const chatLaunch = handoff?.chatLaunch ?? null;
  const checkProviders = chatLaunch !== null;
  // A first press can outlive the handoff label. The last answer may
  // change only harness availability, leaving the displayed pick intact.
  const { catalog } = useStore(
    toolbarStore,
    useShallow((s) =>
      input.waiting
        ? {
            catalog: s.catalog,
            account: s.defaultAccount,
            confirmed: confirmedDraftModel(s, hostId),
            ...buildChatRunSettings(s),
          }
        : { catalog: s.handoffLabel && s.catalog },
    ),
  );
  const providers = useProvidersListForClient(client, {
    enabled: checkProviders,
    subscribed: checkProviders || catalog !== null,
  });
  const guest =
    handoff?.draftStart && !handoff.sendTaken && handoff.target.kind === "new"
      ? handoff.createdHostId
      : null;
  useLayoutEffect(() => {
    if (!guest) return;
    const state = toolbarStore.getState();
    const { harnessId, modelSlug } = state.selection;
    toolbarStore.setState({
      handoffLabel: {
        hostId: guest,
        harnessId,
        modelSlug,
        name: chipModelName(state),
      },
    });
  }, [toolbarStore, guest]);

  // A default login can change in layout when both lists answer together.
  // Only the query for the resulting selection can retire the staged name.
  const settled =
    input.defaultAccountReady || (providers.isError && !providers.data);
  useLayoutEffect(() => {
    if (!catalog || guest) return;
    const { handoffLabel, selection } = toolbarStore.getState();
    if (
      handoffLabel &&
      (hostId !== handoffLabel.hostId ||
        (settled &&
          catalog.hostId === hostId &&
          catalog.guestModelsAnswered &&
          catalogMatchesSelection(catalog, selection)))
    )
      toolbarStore.setState({ handoffLabel: null });
  }, [catalog, guest, hostId, settled, toolbarStore]);
  const catalogSettled = useStore(
    toolbarStore,
    (state) => input.defaultAccountReady && catalogSettledFor(state, hostId),
  );
  const chat = useStagedLandingChatReadiness({
    launch: chatLaunch,
    requestId: handoff?.clientRequestId ?? null,
    toolbarStore,
    hostId,
    client,
    providers: providers.data,
    providerUpdatedAt: providers.dataUpdatedAt,
    refetchProviders: providers.refetch,
  });

  return {
    guestProviders: providers.data,
    providerError: providers.isError,
    chatLaunch,
    model: chat.model,
    profileId: chat.profileId,
    canRetryModel: chat.canRetryModel,
    retryHandoff: chat.retryHandoff,
    retryReadIdentity: chat.retryReadIdentity,
    canSubmit:
      chatLaunch === null
        ? catalogSettled && input.canSubmit
        : input.canSubmitCaptured && !input.profileDisabled && chat.settled,
  };
}

export function LandingComposer(props: LandingComposerProps) {
  const namedHostId = useLandingDraftNamedHostId(props.draftId);
  // A draft opened for one machine stages separately from the window's pin.
  const composerSurfaceKey = useLandingDraftSandboxSurfaceKey(
    props.draftId ?? props.pendingCreateId,
    namedHostId,
  );
  const placement = useComposerPlacement(
    namedHostId,
    props.draftId ?? props.pendingCreateId,
  );
  const unavailable = usePoolComputerUnavailable(
    placement.target.resolvedHostId,
  );
  const reopened = useReopenedLandingDraftsStore(
    (state) => props.draftId !== null && state.ids.has(props.draftId),
  );
  // A Start page waiting for this machine's host keeps its composer whatever
  // serves the window meanwhile: the person is typing in it, and its Send
  // waits for that host. A draft named for one machine keeps that machine's
  // box at its first open; reopened from Drafts while the machine is away,
  // either button releases it to the computer or sandbox the person chooses.
  if (unavailable && namedHostId !== null && reopened) {
    const { draftId } = props;
    return (
      <PoolComposerActions
        epicId={null}
        surfaceKey={composerSurfaceKey}
        chatAccount={namedTraycerAccount(props.initialSettings)}
        watchPlacement={null}
        releaseNamedHostOnConnect={
          draftId === null
            ? null
            : () => {
                useLandingDraftStore.getState().releaseDraftNamedHost(draftId);
                return true;
              }
        }
        place={(hostId) => {
          if (
            draftId !== null &&
            (landingDraftIsRetired(draftId) ||
              !useLandingDraftStore
                .getState()
                .drafts.some((draft) => draft.id === draftId))
          ) {
            return;
          }
          placement.pin.setSelection(hostId);
        }}
        // Released only once the sandbox serves, Personal or a team's: the
        // named draft's staging surface is keyed by its machine, so
        // releasing at the start's claim would move the surface under the
        // start.
        afterSandboxReady={
          draftId === null
            ? null
            : () =>
                useLandingDraftStore.getState().releaseDraftNamedHost(draftId)
        }
      />
    );
  }
  const poolUnavailable = unavailable && namedHostId === null;
  return (
    <ComputerLandingComposer
      {...props}
      composerSurfaceKey={composerSurfaceKey}
      placement={placement}
      namedHostId={namedHostId}
      poolUnavailable={poolUnavailable}
    />
  );
}

interface LandingEditMark {
  readonly settingsKey: string | null;
  readonly generation: number;
  readonly content: LandingDraftTab["content"] | null;
  readonly settings: LandingDraftTab["settings"] | null;
  readonly workspace: LandingDraftTab["workspace"] | null;
  readonly closed: boolean | null;
}

function landingEditMarkOf(
  drafts: ReadonlyArray<LandingDraftTab>,
  draftId: string | null,
): LandingEditMark {
  const draft =
    draftId === null ? undefined : drafts.find((entry) => entry.id === draftId);
  return {
    settingsKey: draft?.runSettingsKey ?? draftId,
    generation: draft?.generation ?? 0,
    content: draft?.content ?? null,
    settings: draft?.settings ?? null,
    workspace: draft?.workspace ?? null,
    closed: draft?.closed ?? null,
  };
}

/** Only a check that went stale before placement may run a second time. */
interface CreatingAdmission {
  readonly authority: ManualSendAuthority;
  /** Whether this composer still answers for the press, so nothing else need say so. */
  readonly reports: () => boolean;
  outcome: "intro" | "checking" | "changed" | "placing";
  /** When the person pressed, for the create's timing line. */
  readonly pressedAt: number;
}

interface ManualSendAuthority extends StagedSendScope {
  readonly taskRetry?: true;
  readonly answer?: PressAnswer | undefined;
  readonly stopDeadline?: number | null;
  readonly press: WritePress;
  readonly current: () => boolean;
  readonly draftCurrent?: (() => boolean) | undefined;
  readonly stagedSource?:
    | {
        readonly draftId: string;
        readonly runtime: DraftRuntime;
        readonly revision: number;
        readonly editor: ComposerEditorIncarnation;
        readonly token: symbol | null;
      }
    | null
    | undefined;
  readonly issueCurrent: () => boolean;
  readonly freshStagedSend: boolean;
}

function removalBlocksStagedSend(
  fact: LocalCredentialRemovalFact | null,
): boolean {
  return (
    fact !== null &&
    (fact.pending !== null ||
      fact.outcome === "removed" ||
      fact.outcome === "revoked")
  );
}

function landingCallSupport(
  hostId: string | null,
): "pending" | "supported" | "unsupported" {
  const versions =
    hostId === null ? null : getNegotiatedStreamMethodVersions(hostId);
  if (versions === null) return "pending";
  const version = versions.get("chat.subscribe");
  return version?.major === 1 &&
    version.minor >= CHAT_SUBSCRIBE_SPOKEN_SEND_MINOR
    ? "supported"
    : "unsupported";
}

function landingPressAvailability(input: {
  readonly limited: boolean;
  readonly accountPressEnabled: boolean;
  readonly accountPressReady: boolean;
  readonly hasContent: boolean;
  readonly hostId: string | null;
  readonly sandboxOpening: boolean;
  readonly callSupported: boolean;
}) {
  return {
    enabled: !input.limited && input.accountPressEnabled && input.hasContent,
    canSubmit: !input.limited && input.accountPressReady && input.hasContent,
    callAvailable:
      !input.limited &&
      input.accountPressEnabled &&
      input.hostId !== null &&
      !input.sandboxOpening &&
      input.callSupported,
  };
}

function reportLandingCallFailure(
  result: boolean | Promise<boolean>,
  call: LandingCallSubmission | undefined,
): void {
  if (call === undefined) return;
  void Promise.resolve(result).then(
    (sent) => {
      if (!sent) call.opened(null);
    },
    () => call.opened(null),
  );
}

function LandingCallScope(props: {
  readonly draftId: string | null;
  readonly supported: boolean;
  readonly enabled: boolean;
  readonly press: () => void;
  readonly children: ReactNode;
}) {
  const { draftId, supported, enabled, press, children } = props;
  const call = useMemo(
    () => (draftId !== null && supported ? { draftId, enabled, press } : null),
    [draftId, supported, enabled, press],
  );
  return (
    <LandingComposerCallContext value={call}>
      {children}
    </LandingComposerCallContext>
  );
}

/** A press or staged resend that submits the draft. */
interface LandingDraftSubmitRequest {
  /** The resend's own toolbar; `null` sends with the composer's live one. */
  readonly capturedToolbar: LandingSubmitToolbar | null;
  readonly settled: ((dispatched: boolean) => void) | null;
  readonly current: () => boolean;
  readonly scope: ManualSendAuthority | null;
  readonly call?: LandingCallSubmission | undefined;
}

/**
 * Whether the model, permission and account the person pressed Send with still
 * stand. The raw picks are compared, so a catalog correction of what is shown
 * is not a change. A pick written as what the press already showed is not one
 * either.
 */
function samePressedPicks(
  pressed: ComposerToolbarState,
  now: ComposerToolbarState,
): boolean {
  const before = pressed.values;
  const after = now.values;
  const kept = <Value,>(value: Value, raw: Value, shown: Value): boolean =>
    value === raw || value === shown;
  return (
    after.selection.harnessId === before.selection.harnessId &&
    kept(
      after.selection.modelSlug,
      before.selection.modelSlug,
      pressed.selection.modelSlug,
    ) &&
    kept(
      after.selection.profileId,
      before.selection.profileId,
      pressed.selection.profileId,
    ) &&
    kept(after.permission, before.permission, pressed.permission) &&
    kept(after.reasoning, before.reasoning, pressed.reasoning) &&
    kept(after.serviceTier, before.serviceTier, pressed.serviceTier) &&
    after.ultracode === before.ultracode
  );
}

function selectedLineage(stage: StagedSandbox | null) {
  return stage === null || stage.phase === "handoff"
    ? null
    : stagedSandboxLineage(stage);
}

function startsCreatingCheck(stage: StagedSandbox | null): boolean {
  return (
    stage !== null &&
    stage.phase === "creating" &&
    stage.failure === null &&
    preparingDraft(stage)
  );
}

function settleResult(result: boolean | Promise<boolean>, settle: SettlePress) {
  // A refusal known now is said now, in the press's own turn.
  if (typeof result === "boolean") settle(result);
  else void result.then(settle, () => settle(false));
}

function useUnsentToast() {
  const router = use(CommandPaletteRouterContext);
  return useCallback(
    (draftId: string, claim: UnsentToast) => {
      const foreground =
        useLandingDraftStore.getState().activeDraftId === draftId;
      return toast.error(MESSAGE_NOT_SENT_NOTICE.message, {
        onDismiss: claim.done,
        onAutoClose: claim.done,
        action: foreground
          ? null
          : {
              label: "Open draft",
              onClick: () => {
                if (!claim.current()) return;
                claim.done();
                if (!landingDraftOpen(draftId)) return;
                useLandingDraftStore.getState().openDraft(draftId);
                router?.navigateToTabIntent(draftTabIntent(draftId));
              },
            },
      });
    },
    [router],
  );
}

/** The inline notice for a send's refusal; `null` clears it. */
function refusalNotice(refusal: LandingPlacementRefusal | null) {
  return refusal === null
    ? null
    : {
        kind: "refused" as const,
        message: refusal.message,
        action: null,
        placement: true as const,
      };
}

const stagedLaunchScopes = new WeakMap<object, StagedSendScope>();

function readStagedLaunchScope(
  launch: StagedChatLaunch,
): StagedSendScope | null {
  return stagedLaunchScopes.get(stagedSandboxLaunchToken(launch)) ?? null;
}

/** The scope a stage's launch was sent under: `null` with no launch, `undefined` when its scope is gone. */
function stagedLaunchScopeOf(
  stage: StagedSandbox,
): StagedSendScope | null | undefined {
  const chatLaunch = stage.chatLaunch ?? null;
  if (chatLaunch === null) return null;
  return readStagedLaunchScope(chatLaunch) ?? undefined;
}

function findLandingDraft(draftId: string | null): LandingDraftTab | undefined {
  if (draftId === null) return undefined;
  return useLandingDraftStore
    .getState()
    .drafts.find((draft) => draft.id === draftId);
}

// Opening another draft hides this one locally. Its unstarted choice
// belongs in Drafts until the draft is actually closed or removed.
function watchLandingStageOwner(
  surfaceKey: string,
  draftId: string | null,
): HandoffOwnerWatch {
  const watchOpen = watchLandingDraftOpen(draftId);
  if (draftId === null || surfaceKey !== landingDraftOwnSurfaceKey(draftId))
    return watchOpen;
  return (onGone) => {
    const stage = readStagedSandbox(surfaceKey);
    if (
      stage?.phase !== "staged" ||
      stage.clientRequestId !== null ||
      stage.sendTaken ||
      findLandingDraft(draftId)?.sandboxSetupStage !== undefined
    )
      return watchOpen(onGone);
    const check = () => {
      const draft = findLandingDraft(draftId);
      if (
        !draft ||
        !isOpenLandingDraft({ ...draft, closedOnThisDevice: undefined })
      )
        onGone();
    };
    check();
    return useLandingDraftStore.subscribe(check);
  };
}

function surfaceSelection(surfaceKey: string): string | null {
  return useSurfaceHostSelectionStore.getState().selections[surfaceKey] ?? null;
}

/** The draft a send was pressed on, as later currency checks compare it. */
interface PressedDraft {
  readonly draftId: string | null;
  readonly draft: LandingDraftTab | undefined;
  readonly ownershipEpoch: string | null;
}

/**
 * Whether the live draft is still the pressed one: unbound, none or the draft
 * minted for it; bound, the same id under the same ownership epoch.
 */
function draftStillPressed(
  pressed: PressedDraft,
  liveDraftId: string | null,
  liveDraft: LandingDraftTab | undefined,
  unboundDraftId: string | null,
): boolean {
  if (pressed.draftId === null)
    return liveDraftId === null || liveDraftId === unboundDraftId;
  return (
    liveDraftId === pressed.draftId &&
    (pressed.draft === undefined ||
      (liveDraft !== undefined &&
        (liveDraft.ownershipEpoch ?? null) === pressed.ownershipEpoch))
  );
}

/** Whether a retry's draft, if it has one, is still open under the pressed ownership epoch. */
function retryDraftStillOpen(
  pressed: PressedDraft,
  liveDraft: LandingDraftTab | undefined,
): boolean {
  if (pressed.draftId === null) return true;
  return (
    liveDraft !== undefined &&
    (liveDraft.ownershipEpoch ?? null) === pressed.ownershipEpoch &&
    landingDraftOpen(pressed.draftId)
  );
}

/** The draft a retry of `ownerId`'s handoff is pressed on; `null` once that draft is gone. */
function retryPressedDraft(ownerId: string | null): PressedDraft | null {
  const draft = findLandingDraft(ownerId);
  if (ownerId !== null && draft === undefined) return null;
  return {
    draftId: ownerId,
    draft,
    ownershipEpoch: draft?.ownershipEpoch ?? null,
  };
}

/** Whether the stage is the pressed lineage at the pressed retry epoch, or still absent when none was. */
function stageLineageHolds(
  lineage: StagedSandboxLineage | null,
  retryEpoch: StagedSandboxLineage["retryEpoch"] | null,
  liveStage: StagedSandbox | null,
): boolean {
  if (lineage === null) return liveStage === null;
  return (
    liveStage !== null &&
    stagedSandboxLineage(liveStage) === lineage &&
    lineage.retryEpoch === retryEpoch
  );
}

function handoffStageHolds(
  stage: StagedSandbox | null,
  ownerId: string | null,
  lineage: StagedSandboxLineage,
): boolean {
  return (
    stage !== null &&
    stage.phase === "handoff" &&
    stage.ownerId === ownerId &&
    stagedSandboxLineage(stage) === lineage
  );
}

/** The signed-in identity a handoff retry issues under; `null` when it is not admitted to issue. */
function captureRetryIssue(auth: AuthService | null, account: string | null) {
  const lifetime = captureStagedHandoffLifetime();
  const fact = auth?.captureLocalCredentialRemoval() ?? null;
  if (
    auth === null ||
    account === null ||
    lifetime.accountId !== account ||
    fact === null ||
    !auth.isCommittedLocalIdentityAdmitted(account)
  )
    return null;
  return { auth, account, lifetime, fact };
}

/** The auth this composer's writes are admitted under; `null` with no write binding. */
function useWriteAdmissionAuth() {
  return useWriteHostBinding()?.auth ?? null;
}

/**
 * Tells the draft which host its composer resolved to, once that host is
 * listed. A staged sandbox takes the send, so the host shown under it is not
 * where the draft is.
 */
function useSettleDraftPlacement(
  draftId: string | null,
  placement: LandingComposerPlacement,
  surfaceKey: string,
): void {
  const { named, placedByRule } = placement;
  const { resolvedHostId } = placement.target;
  const listed = useHostDirectoryEntry(resolvedHostId) !== null;
  const stage = useStagedSandbox(surfaceKey);
  const stagedAhead = stage !== null && stage.phase !== "handoff";
  useEffect(() => {
    if (draftId === null || named || resolvedHostId === null) return;
    if (!listed || stagedAhead) return;
    useLandingDraftStore.getState().settleDraftPlacement(draftId, {
      hostId: resolvedHostId,
      byRule: placedByRule,
    });
  }, [draftId, listed, named, placedByRule, resolvedHostId, stagedAhead]);
}

/**
 * Whether a task created here is owned as its staged sandbox is. A person's own
 * computer creates a team's task too; any other mismatch is created on the
 * sandbox itself.
 */
function createsSandboxTask(
  configuration: StageConfiguration,
  sandboxOwner: LandingOwnerTeam | null,
  createOwner: LandingOwnerTeam | null,
): boolean {
  if (configuration.kind === "personal") return createOwner === null;
  if (sandboxOwner === null) return false;
  return createOwner === null || createOwner.teamId === sandboxOwner.teamId;
}

function useDraftSendWait(
  draftId: string | null,
  ownerReadPending: boolean,
  hostId: string | null,
  stagedAhead: boolean,
) {
  const suspended = useSyncExternalStore(
    useWorktreeIntentStagingStore.subscribe,
    () =>
      !stagedAhead &&
      stagedWorktreeIntentIsSuspended({ surface: "landing", hostId, draftId }),
  );
  const held = useLandingSiblingPending(draftId);
  const moving = useMovingHost(hostId);
  if (moving !== null) return "Moving this computer…";
  if (held) return "Saving the draft…";
  if (suspended) return WORKTREE_WAIT_HINT;
  return ownerReadPending ? "Still checking who owns this computer." : null;
}

function waitingPressCurrent(press: WaitingPress) {
  return (
    Date.now() < press.waitUntil &&
    press.current() &&
    press.draftCurrent?.() &&
    press.issueCurrent()
  );
}

interface WaitingPress extends FirstSend, ManualSendAuthority {
  readonly settle: SettlePress;
  readonly call: LandingCallSubmission | undefined;
  readonly waitUntil: number;
  readonly read: (team: string | undefined) => FirstSendIntent;
}

function useFirstAccountPress({
  waiting,
  setWaiting,
  toolbarStore,
  gate,
  canCreateTask,
  submitBlocked,
  providerError,
}: {
  readonly waiting: boolean;
  readonly setWaiting: (waiting: boolean) => void;
  readonly toolbarStore: ComposerToolbarStore;
  readonly gate: ComposerToolbarState["handoffLabel"] | "ready";
  readonly canCreateTask: boolean;
  readonly submitBlocked: boolean;
  readonly providerError: boolean;
}) {
  const pressRef = useRef<WaitingPress | null>(null);

  const clearWait = useCallback(() => {
    pressRef.current = null;
    setWaiting(false);
  }, [setWaiting]);
  /** Ends the wait, answering its press unless it was sent. */
  const endWait = useCallback(
    (accepted: boolean) => {
      const press = pressRef.current;
      clearWait();
      press?.call?.opened(null);
      press?.settle(accepted);
    },
    [clearWait],
  );
  // The person's own Cancel is its answer.
  const cancelWait = useCallback(() => endWait(true), [endWait]);
  /** A wait that ends without that. */
  const dropWait = useCallback(() => endWait(false), [endWait]);
  useLayoutEffect(() => {
    if (!waiting) return;
    const timer = window.setTimeout(dropWait, ACCOUNT_PROBE_WAIT_MS);
    const check = () => {
      const press = pressRef.current;
      if (!press) return;
      const login = toolbarStore.getState().defaultAccount?.profileId;
      if (
        !press.current() ||
        (press.profile !== undefined && press.profile !== login)
      )
        dropWait();
    };
    const disconnect = subscribeRemoteSessionReadiness(check);
    const payer = useAccountContextStore.subscribe(check);
    const folders = useWorktreeIntentStagingStore.subscribe(check);
    const picks = toolbarStore.subscribe(check);
    return () => {
      window.clearTimeout(timer);
      disconnect();
      payer();
      folders();
      picks();
    };
  }, [waiting, dropWait, toolbarStore]);

  const pressAllowed = canCreateTask && !submitBlocked;
  const heldPick =
    pressAllowed && !providerError && gate !== "ready" ? gate : null;
  return {
    pressRef,
    heldPick,
    cancel: waiting ? cancelWait : null,
    drop: dropWait,
    clearWait,
    canSubmit: pressAllowed && gate === "ready",
    enabled: pressAllowed && (gate === "ready" || heldPick !== null),
  };
}

function ComputerLandingComposer(
  props: LandingComposerProps & {
    readonly composerSurfaceKey: string;
    readonly placement: LandingComposerPlacement;
    readonly namedHostId: string | null;
    readonly poolUnavailable: boolean;
  },
) {
  const editorRef = useRef<ComposerPromptEditorHandle | null>(null);
  const createdUnboundDraftIdRef = useRef<string | null>(null);
  const [pickerStore] = useState(() => createComposerPickerStore());
  const { placement } = props;
  const admissionAuth = useWriteAdmissionAuth();
  // READ target for this surface's queries; SUBMIT target (host-frozen client)
  // for anything that creates - see `useComposerPlacement`.
  const placementTarget = placement.target;
  const submitTarget = placement.submitTarget;
  const hostLabelFromDirectory = placement.hostLabelFor;
  const resolvedHostId = placementTarget.resolvedHostId;
  // Who the task belongs to, read at submit: whoever owns the composer's
  // computer, so a new task follows the computer picked for it.
  const owner = useLandingOwner(resolvedHostId);
  const hostClient = props.poolUnavailable ? null : placementTarget.client;
  const activityEnabled = useSurfaceActivity();
  const runtime = draftRuntimeRegistry.getOrHydrate(props.draftId);
  const [unboundRuntime] = useState(() =>
    createStore<DraftRuntimeState>(() => ({
      content: EMPTY_DRAFT_RUNTIME_CONTENT,
      selection: null,
      contentRevision: 0,
      attachmentRoots: new Set<string>(),
      isSubmitting: false,
    })),
  );
  const runtimeStore = runtime?.store ?? unboundRuntime;
  const runtimeState = useStore(runtimeStore);
  const [initialContent] = useState<JsonContent>(() => runtimeState.content);
  // Each keyed draft mounts fresh, so read the persisted caret once for the
  // editor's initial selection.
  const [initialSelection] = useState<DraftSelection | null>(
    () => runtimeState.selection,
  );
  const initialContentRevision = useRef(runtimeState.contentRevision);
  const draftId = props.draftId;
  // Phones collapse the composer toolbar into a single options-sheet trigger.
  // Only the toolbar slot swaps, so the editor keeps its position in the tree
  // and never remounts when the viewport crosses the breakpoint.
  const isMobile = useIsMobileViewport();
  // The phone sheet (`ComposerShell`'s `expansion`); a sent draft drops it
  // back to the compact card.
  const [composerExpanded, setComposerExpanded] = useState(false);
  const composerExpansion = useMemo(
    () => ({
      expanded: composerExpanded,
      onExpandedChange: setComposerExpanded,
    }),
    [composerExpanded, setComposerExpanded],
  );

  useEffect(() => {
    return () => {
      draftRuntimeRegistry.flushRuntime(runtime);
    };
  }, [runtime]);

  // The landing surface is gated on windows-bridge hydration, so its mount
  // means the authoritative draft snapshot is in and the live-editor + draft
  // roots are trustworthy. This unblocks the landing image GC's deleting sweep,
  // which is otherwise deferred so a cold-start reconcile (empty session cache,
  // possibly stale-empty projected roots) can't reap freshly-restored bytes.
  useEffect(() => {
    markLandingEditorMounted();
  }, []);

  // Run settings follow this composer’s resolved host.
  const activeHostId = resolvedHostId;
  const draftRunOwner = useLandingDraftRunOwner(draftId);
  const { unboundRunPick, setUnboundRunPick, unboundSettings } =
    useUnboundRunPick(draftId);
  const seedAccountId = draftRunOwner.accountId;
  const { settings: globalLastRunSettings, keep: keepRunSettings } =
    useKeptRunSettings(null, activeHostId);
  keepRunSettings(globalLastRunSettings);
  const setGlobalRunSettings = useComposerRunSettingsStore(
    (state) => state.setGlobalRunSettings,
  );
  const setDraftSettings = useLandingDraftStore(
    (state) => state.setDraftSettings,
  );
  // Keep noteEdit available to the editor and run-settings toolbar. A
  // substantive edit to a foreign draft forks it onto the placement host,
  // preserving the content and caret across the remount.
  // Foreignness is read at the edit (`landingRowIsForeign` against the
  // placement), never from a render.
  const isForeignDraft = useCallback((): boolean => {
    if (draftId === null) return false;
    const row = useLandingDraftStore
      .getState()
      .drafts.find((entry) => entry.id === draftId);
    return row !== undefined && landingRowIsForeign(row);
  }, [draftId]);
  const forkDraft = useCallback((): void => {
    if (draftId === null) return;
    forkWithStartPageOpening(draftId, () => forkWithDraftSettings(draftId));
  }, [draftId]);
  const { noteEdit } = useDraftAuthorityControl({
    isForeign: isForeignDraft,
    fork: forkDraft,
  });
  // Every local edit of the draft row bumps `generation`, including the
  // workspace controls, whose handlers write the store without passing
  // through this component. A bump past the one seen at mount counts as an
  // edit only when a substantive field moved with it, so merely looking at a
  // draft never forks it. A caret move does not bump `generation`, and a host
  // echo changes fields without bumping it, so neither counts. An edit made in
  // another browser tab bumps it, and is that tab's.
  const landingEditMark = useLandingDraftStore(
    useShallow((state) => landingEditMarkOf(state.drafts, draftId)),
  );
  const seenEditMark = useRef<LandingEditMark | null>(null);
  useEffect(() => {
    const seen = seenEditMark.current;
    seenEditMark.current = landingEditMark;
    if (seen === null) return;
    if (landingEditMark.generation <= seen.generation) return;
    if (
      draftId !== null &&
      landingDraftEditTakenIn(draftId, landingEditMark.generation)
    )
      return;
    const substantive =
      landingEditMark.content !== seen.content ||
      landingEditMark.settings !== seen.settings ||
      landingEditMark.workspace !== seen.workspace ||
      landingEditMark.closed !== seen.closed;
    if (substantive) noteEdit();
  }, [draftId, landingEditMark, noteEdit]);
  // Before the draft is seeded and before a staged branch is let go: both go
  // by where the draft is now.
  useSettleDraftPlacement(draftId, placement, props.composerSurfaceKey);
  // The target, account settings and device folders can arrive independently.
  // The draft store stops seeding a workspace after the first folder choice.
  const seedUnseededDraft = useLandingDraftStore(
    (state) => state.seedUnseededDraft,
  );
  const rememberedFolders = useWorkspaceFoldersStore(
    (state) => selectWorkspaceFoldersBucket(state, resolvedHostId).folders,
  );
  useEffect(() => {
    if (draftId !== null) seedUnseededDraft(draftId, resolvedHostId);
  }, [
    draftId,
    globalLastRunSettings,
    rememberedFolders,
    resolvedHostId,
    seedUnseededDraft,
  ]);
  useEffect(() => {
    if (
      draftId === null ||
      resolvedHostId === null ||
      isPreferenceServed(WORKSPACE_FOLDERS_KEY)
    ) {
      return;
    }
    let active = true;
    void preferenceStorage.whenServed(WORKSPACE_FOLDERS_KEY).then(() => {
      if (active) seedUnseededDraft(draftId, resolvedHostId);
    });
    return () => {
      active = false;
    };
  }, [draftId, resolvedHostId, seedUnseededDraft]);
  const setDraftRunSelection = useLandingDraftStore(
    (state) => state.setDraftRunSelection,
  );
  const handleToolbarSettingsChange = useCallback(
    (settings: ChatRunSettings, accountChosen: boolean) => {
      setGlobalRunSettings(activeHostId, settings, Date.now());
      if (draftId !== null) {
        setDraftRunSelection(draftId, settings, !accountChosen);
      } else {
        setUnboundRunPick({
          settings,
          followsDefault: !accountChosen,
          lifetime: captureAccountWriteLifetime(),
        });
      }
      if (seedAccountId === undefined) noteEdit();
    },
    [
      activeHostId,
      seedAccountId,
      noteEdit,
      draftId,
      setDraftRunSelection,
      setGlobalRunSettings,
      setUnboundRunPick,
    ],
  );
  const { composerSurfaceKey } = props;
  const windowSurfaceKey = useComposerSurfaceHostKey();
  useLandingReturnedSandbox(composerSurfaceKey, draftId, activityEnabled);
  const pendingEdit = pendingDraftEdit(
    runtimeState.content,
    draftId,
    landingEditMark.settingsKey,
    seedAccountId,
  );
  const settingsSeed = useMemo(() => {
    if (unboundSettings) return unboundSettings;
    if (pendingEdit && !props.initialSettings) {
      // A different computer supplies its own default account.
      const { seed } = pendingEdit;
      return seed && pendingEdit.hostId !== activeHostId
        ? { ...seed, profileId: null }
        : seed;
    }
    return landingComposerSettingsSeedForDraft(
      draftId,
      props.initialSettings,
      globalLastRunSettings,
    );
  }, [
    activeHostId,
    draftId,
    globalLastRunSettings,
    pendingEdit,
    props.initialSettings,
    unboundSettings,
  ]);
  // A draft's saved profile can outlive that account. Validate the fallback
  // against the placement host once its catalogue is available.
  const ultracodeCarried = useUltracodeCarrierSupported(
    activeHostId,
    "epic.create",
  );
  const startPick = useSandboxDefaultAgent({
    settingsSeed,
    hostId: activeHostId,
    stagedSurfaceKey: composerSurfaceKey,
  });
  const toolbarStore = useComposerToolbarStore(
    "landing",
    fallbackSeedSource(settingsSeed, hostClient),
    handleToolbarSettingsChange,
    {
      hostClient,
      hostId: activeHostId,
      // The landing composer has no chat yet - see `ComposerBody`.
      chatLineCarriesAutoMode: null,
      ultracodeCarried,
      stagedSurfaceKey: composerSurfaceKey,
      sendsToRestingSandbox: false,
      seedAccountId,
      startPick,
      defaultsSignedOutAccount: true,
    },
  );
  // A stage's kept pick goes to this draft only, never to the host's
  // last-run settings that seed every other draft. A layout effect: the
  // toolbar's catalog push that keeps the pick is a passive effect of the same
  // commit, and must find this installed.
  useLayoutEffect(() => {
    toolbarStore.setState({
      onShownPickKept:
        draftId === null
          ? null
          : (settings) => {
              if (!landingRunOwnerIsCurrent(seedAccountId)) return;
              setDraftSettings(draftId, settings);
              if (seedAccountId === undefined) noteEdit();
            },
    });
  }, [draftId, noteEdit, seedAccountId, setDraftSettings, toolbarStore]);
  // A draft whose account a person chose keeps it; otherwise its Terminal login
  // starts on the default account.
  const { followsDefault } = draftRunOwner;
  useLayoutEffect(() => {
    toolbarStore.getState().setAccountChosen(!followsDefault);
  }, [followsDefault, toolbarStore]);
  const readinessController = useHostReadinessController();
  const defaultAccountReady = useSignedOutTerminalDefaultAccount(
    toolbarStore,
    activityEnabled,
    hostClient,
    { hostId: activeHostId, waitFrom: "first-list" },
  );
  const harnessId = useStore(toolbarStore, (s) => s.selection.harnessId);
  const profileId = useStore(toolbarStore, (s) => s.selection.profileId);
  const selectedModel = useStore(toolbarStore, (s) => s.selectedModel);
  const profileEligibility = useProfileEligibilityGate(
    hostClient,
    harnessId,
    profileId,
    activityEnabled,
  );
  const mentionRoots = useLandingComposerMentionRoots(draftId);
  useComposerPickerItems({
    pickerStore,
    stagedSurfaceKey: composerSurfaceKey,
    hostClient,
    settingsPending: false,
    harnessId,
    profileId,
    mentionRoots,
    currentEpicId: null,
    currentChatId: null,
    agentSkills: null,
    // Mirror the chat editor's activity (see `isActive` below): skip the eager
    // catalog fetch when the landing surface is occluded.
    isActive: activityEnabled,
    // No chat exists yet, so there is nothing a `/btw` could fork.
    localSlashCommands: NO_LOCAL_SLASH_COMMANDS,
  });

  const stagedOwnerId = draftId ?? props.pendingCreateId;
  // Read pending state from the actions that run the create. A separate
  // mutation observer would never see their submission.
  const actions = useLandingComposerActions(
    useActionsTarget(stagedOwnerId, submitTarget),
  );
  const isSubmitting = landingSubmissionInFlight(
    runtimeState,
    actions.isPending,
  );
  const mutationsDisabled = isSubmitting;

  const hasSubmittableContent = contentIsSubmittable(runtimeState.content);
  const rememberOnEdit = useRememberDraftSettings({
    settingsSeed,
    toolbarStore,
    draftId,
    accountId: seedAccountId,
    hostId: activeHostId,
    active: activityEnabled,
    content: runtimeState.content,
    accountReady: defaultAccountReady,
  });
  // Its message is out: the page draws the chat it starts, and this composer
  // goes on unseen. The start's own actions and the send run from here.
  const startPage = useStartPageStage({
    ownerId: stagedOwnerId,
    surfaceKey: composerSurfaceKey,
    editorRef,
    activityEnabled,
    harnessId,
  });
  // A second blank page cannot initiate a duplicate while the first
  // draft is still waiting for its sandbox.
  const canSuggest = useStagedSandboxStore(
    (state) =>
      props.poolUnavailable &&
      placement.nothingCanTake &&
      !Object.entries(state.bySurface).some(
        ([key, stage]) =>
          stage?.phase === "creating" &&
          stage.target.kind === "new" &&
          stage.ownerId !== null &&
          key === landingDraftOwnSurfaceKey(stage.ownerId) &&
          (capturedChatSendPending(stage, stage.ownerId) ||
            (key !== composerSurfaceKey &&
              preparingDraft(stage) &&
              stage.failure === null)),
      ),
  );
  const { hosts: hostOptions } = useHostOptions();
  useStageRestingPick({
    surfaceKey: windowSurfaceKey,
    hosts: hostOptions,
    active: activityEnabled,
  });
  usePoolSandboxDefault({
    hosts: hostOptions,
    surfaceKey: composerSurfaceKey,
    landingDraftId: stagedOwnerId,
    active: activityEnabled && !readinessController.startPageAwaitingHost,
    pinnedHostId: placement.pin.honoredSelection,
    unavailable: canSuggest,
    // Whichever way it is owned, a new task can start on this machine once
    // it serves the app.
    thisComputerAllowed: true,
    hasDraft: hasSubmittableContent,
  });
  // An idea fills the box only while it is empty and free to edit - no send
  // in flight - as the person's own edit,
  // and leaves the caret after it so they can add to it. Checked
  // again on the press, so a stale row never writes into a box that changed.
  const pickIdea = useCallback(
    (text: string): void => {
      const editor = editorRef.current;
      if (
        editor === null ||
        !editor.isReady() ||
        boxHoldsAnything(editor.getJSON()) ||
        mutationsDisabled
      ) {
        return;
      }
      editor.insertDictatedText(text);
      editor.focusAtEnd("reveal-caret");
    },
    [mutationsDisabled],
  );
  const prestart = useLandingNewChatPrestart({
    // The id the first edit creates the draft under (`ensureBoundDraftId`).
    draftKey: draftId ?? props.pendingCreateId,
    hostId: accountPrestartHostId(resolvedHostId, defaultAccountReady),
    surfaceKey: composerSurfaceKey,
    hasSubmittableContent,
    closed: landingEditMark.closed === true,
    toolbarStore,
  });
  const draftWorkspace = useLandingDraftStore((state) => {
    if (draftId === null) return null;
    return (
      state.drafts.find((draft) => draft.id === draftId)?.workspace ?? null
    );
  });
  const runWorkingDirectory = useLandingRunWorkingDirectory(draftId);
  // The rate-limit prompt is informational and never blocks creation.
  const rateLimitPrompt = useProfileRateLimitSwitchPrompt({
    harnessId,
    profileId,
    selectedModel,
    workingDirectory: runWorkingDirectory,
    active: activityEnabled,
    hostId: resolvedHostId,
    client: hostClient,
  });
  // Invalidate the resolved host's providers.list on matching turns, subject to
  // the cooldown. A pinned composer may never read the default host's cache.
  useRefreshProvidersListOnTurn(harnessId, resolvedHostId);
  const onSwitchRateLimitedProfile = useCallback(
    (nextProfileId: string | null) => {
      commitProfileSelection(toolbarStore, nextProfileId);
    },
    [toolbarStore],
  );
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
  const workspaceGate = useStagedWorkspaceGate(
    composerSurfaceKey,
    workspaceAvailability,
    stagedOwnerId,
  );
  // A staged send uses the sandbox's sign-in, so this host owes no sign-in banner.
  const reauthGate = useLandingProviderReauthGate(
    hostClient,
    harnessId,
    profileId,
    activityEnabled && !workspaceGate.stagedAhead,
  );
  const runnerHost = useRunnerHost();
  const desktopShell = useRef(
    resolveDesktopPlatform(runnerHost) !== null,
  ).current;
  const putFileBlob = useDraftsPutFileBlob();
  // The draft the node went into: this page's, or the one the first edit of
  // an unbound page minted.
  const settleDraftFile = useCallback<FileNodeSettle>(
    (id, settlement) => {
      settleFileNodeInLandingDraft(
        draftId ?? createdUnboundDraftIdRef.current,
        id,
        settlement,
      );
    },
    [draftId],
  );
  const fileRoute = useComposerFileRoute({
    hostId: resolvedHostId,
    client: hostClient,
    runsElsewhere: useSandboxPicked(composerSurfaceKey),
    putFileBlob,
    settleDraft: settleDraftFile,
  });
  const pathsReachTarget = useStagedTypedPathsReach(
    composerSurfaceKey,
    resolvedHostId,
  );
  const paste = useLandingComposerPaste({
    editorRef,
    draftId,
    disabled: isSubmitting || startPage.waiting,
    fileDrops: runnerHost.fileDrops,
    mentionRoots,
    fileRoute,
    pathsReachTarget,
  });
  // `draftId` names the budget toast's wording, and is non-null only here: this
  // is the one composer whose draft a user could close to free capacity.
  const { ingestPastedComposerImages, reingestPendingImages } =
    useComposerPendingImageIngest({
      editorRef,
      runPendingImageJob: paste.runPendingImageJob,
      draftId,
    });
  const appliedRecoveryRevision = useRef<number | undefined>(undefined);
  const syncRecoveredContent = useCallback(() => {
    const snapshot = runtimeStore.getState();
    const editor = editorRef.current;
    if (
      snapshot.recoveryRevision === undefined ||
      snapshot.recoveryRevision === appliedRecoveryRevision.current ||
      snapshot.recoveryRevision !== snapshot.contentRevision ||
      editor?.isReady() !== true
    )
      return;
    appliedRecoveryRevision.current = snapshot.recoveryRevision;
    editor.syncContent(snapshot.content, snapshot.selection);
    runtime?.confirmRecoveryUpgrade(snapshot.recoveryRevision);
  }, [runtime, runtimeStore]);
  const syncHostProjection = useCallback(() => {
    const pending = runtime?.pendingHostProjection() ?? null;
    const editor = editorRef.current;
    if (pending === null || editor?.isReady() !== true) return;
    const snapshot = runtimeStore.getState();
    const recoveryRevision =
      runtime?.hasPendingRecovery() === true &&
      snapshot.recoveryRevision === snapshot.contentRevision
        ? snapshot.recoveryRevision
        : undefined;
    if (
      !editor.projectHostDraft(
        snapshot.content,
        snapshot.selection,
        pending.bodyChanged || recoveryRevision !== undefined,
        {
          resetHistory: false,
          applySelection: true,
          applySelectionIfEquivalent: true,
        },
      )
    )
      return;
    if (runtime?.consumeHostProjection(pending) !== true) return;
    if (recoveryRevision !== undefined) {
      appliedRecoveryRevision.current = recoveryRevision;
      runtime.confirmRecoveryUpgrade(recoveryRevision);
    }
  }, [runtime, runtimeStore]);
  useLayoutEffect(() => {
    if (runtime === null) return;
    const stop = runtime.store.subscribe(() => {
      if (runtime.isApplyingHostDocument()) syncHostProjection();
    });
    const current = runtime.store.getState();
    const sameSelection =
      current.selection === initialSelection ||
      (current.selection !== null &&
        initialSelection !== null &&
        current.selection.from === initialSelection.from &&
        current.selection.to === initialSelection.to);
    if (runtime.pendingHostProjection() !== null) {
      syncHostProjection();
    } else if (
      !runtime.hasPendingRecovery() &&
      appliedRecoveryRevision.current !== current.contentRevision &&
      (current.contentRevision !== initialContentRevision.current ||
        !sameSelection)
    ) {
      runtime.queueHostProjection(
        current.contentRevision !== initialContentRevision.current,
      );
      syncHostProjection();
    }
    return stop;
  }, [initialSelection, runtime, syncHostProjection]);
  useLayoutEffect(() => {
    if (runtime === null || runtime.pendingHostProjection() === null)
      syncRecoveredContent();
  }, [runtime, syncRecoveredContent, runtimeState.recoveryRevision]);
  const handleEditorReady = useCallback((): void => {
    syncHostProjection();
    if (runtime === null || runtime.pendingHostProjection() === null)
      syncRecoveredContent();
    reingestPendingImages();
  }, [
    runtime,
    syncRecoveredContent,
    syncHostProjection,
    reingestPendingImages,
  ]);
  const attachmentPending = composerAttachmentsHoldSend(
    paste,
    containsPendingFileAttachment(runtimeState.content),
  );
  // Keep the button and hint in sync. Missing `providers.list` data alone
  // does not block a send because the host resolver enforces readiness.
  // On the composer's own host, the one the turn runs on, never the app-wide
  // one: a placement on another machine is gated by that machine's pack.
  const packGate = useComposerPackGate(
    toolbarStore,
    { hostId: resolvedHostId, client: hostClient },
    harnessId,
    activityEnabled,
  );
  const openStagedTerminal = useOpenLandingStagedTerminal(composerSurfaceKey);
  const modelSlug = useStore(toolbarStore, (s) => s.selection.modelSlug);
  const chipModel = useStore(toolbarStore, chipModelName);
  const chooseAnotherHostLabel = useStageFallbackHostLine(resolvedHostId);
  const stagedSignInCheck = useStagedSendSignInCheck({
    harnessId,
    modelSlug,
    modelName: chipModel,
    active: activityEnabled && workspaceGate.stagedAhead,
    chooseAnotherHostLabel,
    onOpenTerminalInstead: openStagedTerminal,
    onChooseAnotherHost: () => {
      letGoOfPickedSandbox(composerSurfaceKey, null);
      void useStagedSandboxStore
        .getState()
        .pick(composerSurfaceKey, null, resolvedHostId);
      dismissNotice();
    },
  });
  const stagedNow = readStagedSandbox(composerSurfaceKey);
  const intro = useLandingDraftStore(
    (state) => state.drafts.find((row) => row.id === draftId)?.intro,
  );
  useStageDraftImages({
    draftId,
    intro,
    target: submitTarget,
    content: runtimeState.content,
    staged: stagedNow !== null,
    active: activityEnabled,
    admit: actions.admitIntroDraft,
  });
  const stagedCatalogueNotice = stagedSandboxCheckingNotice(
    stagedNow,
    stagedSignInCheck.check,
  );
  const accountGate = useStore(toolbarStore, (state) => {
    if (defaultAccountReady) return "ready" as const;
    if (stagedNow || !hostClient || !followsDefault || !runtime) return null;
    return state.handoffLabel?.hostId === resolvedHostId &&
      state.handoffLabel.modelSlug === state.selection.modelSlug &&
      state.handoffLabel.harnessId === state.selection.harnessId
      ? state.handoffLabel
      : null;
  });
  const { submitBlocked, submitBlockedHint } = resolveLandingSubmitBlock({
    hostWait: landingHostWait(
      placement,
      readinessController.startPageAwaitingHost,
      workspaceGate.stagedAhead,
    ),
    workspaceDisabledHint: workspaceGate.disabledHint,
    signedOut: reauthGate.signedOut,
    profileMissing: reauthGate.reason === "profile_missing",
    packPreparingHint: packGate.hint,
    packBlocked: packGate.blocked,
    profileDisabled: profileEligibility.disabled,
    stagedAhead: workspaceGate.stagedAhead,
    catalogue: stagedCatalogueNotice,
    sendPending: capturedChatSendPending(stagedNow, stagedOwnerId),
    defaultAccountReady: accountGate !== null,
  });
  const draftWait = useDraftSendWait(
    draftId,
    actions.ownerReadPending,
    resolvedHostId,
    workspaceGate.stagedAhead,
  );
  const { target, sendAvailable, limited, sandboxAvailable } = useDraftTarget({
    draftId,
    draftWait,
    ownerReadPending: actions.ownerReadPending,
    placement,
    staged: stagedNow,
  });
  const draftReadiness = {
    canMutate: sendAvailable,
    isSubmitting,
    attachmentPending,
    workspaceGate,
    poolUnavailable: props.poolUnavailable,
    hasSubmittableContent,
  };
  const canSubmitCaptured = composerDraftReadyToSend(draftReadiness);
  const canCreateTask = composerDraftReadyToSend({
    ...draftReadiness,
    hasSubmittableContent: true,
  });
  const pressAllowed = canSubmitCaptured && !submitBlocked;

  // The staged send hook needs the latest resubmit callback, which in turn
  // reads the hook's result.
  const stagedSubmitRef = useRef<
    (
      retry: StagedRetryAuthority | null,
      current: () => boolean,
      issueCurrent: () => boolean,
    ) => StagedResubmit
  >(() => false);
  const retryAuthorityRef = useRef<
    (ownerId: string | null) => StagedRetryAuthority | null
  >(() => null);
  const prepareSandboxHandoff = useCallback(
    (hostId: string): boolean => {
      // A terminal asked for on the stage (a row's Open terminal, the
      // panel's `+`) besides this send, now that its sandbox is awake. Asked
      // once, so the mark is cleared: a composer that remounts mid-handoff
      // prepares again.
      if (readStagedSandbox(composerSurfaceKey)?.openTerminal === true) {
        useLandingPanelStore
          .getState()
          .requestTerminal(
            stagedSandboxPinSurfaceKey(composerSurfaceKey, windowSurfaceKey),
            hostId,
          );
        useStagedSandboxStore
          .getState()
          .report(composerSurfaceKey, { openTerminal: false });
      }
      const id = draftId ?? createdUnboundDraftIdRef.current;
      if (id === null) return false;
      const draft = useLandingDraftStore
        .getState()
        .drafts.find((entry) => entry.id === id);
      if (draft === undefined || !isOpenLandingDraft(draft)) return false;
      useLandingDraftStore.getState().restoreDraftWorkspaceForHost(id, hostId);
      const { drafts } = useLandingDraftStore.getState();
      // Not the person's edit: it would fork a draft of another computer, and
      // the send would end with nothing said.
      seenEditMark.current = landingEditMarkOf(drafts, id);
      const prepared = drafts.find((entry) => entry.id === id);
      return (
        prepared !== undefined &&
        isOpenLandingDraft(prepared) &&
        (prepared.ownershipEpoch ?? null) === (draft.ownershipEpoch ?? null)
      );
    },
    [composerSurfaceKey, draftId, windowSurfaceKey],
  );
  const submitOnSandbox = useCallback(
    (
      retry: StagedRetryAuthority | null,
      current: () => boolean,
      issueCurrent: () => boolean,
    ): StagedResubmit => stagedSubmitRef.current(retry, current, issueCurrent),
    [],
  );
  const [waiting, setWaiting] = useState(false);
  const {
    guestProviders,
    providerError,
    chatLaunch: stagedChatLaunch,
    model: stagedModel,
    profileId: stagedProfileId,
    canSubmit: canSubmitOnSandbox,
    canRetryModel: canRetryStagedModel,
    retryHandoff,
    retryReadIdentity,
  } = useLandingStagedHandoffReadiness({
    waiting,
    defaultAccountReady,
    surfaceKey: composerSurfaceKey,
    ownerId: stagedOwnerId,
    hostId: resolvedHostId,
    client: hostClient,
    toolbarStore,
    canSubmit: pressAllowed,
    canSubmitCaptured,
    profileDisabled: profileEligibility.disabled,
  });
  const {
    pressRef,
    heldPick,
    cancel,
    drop,
    clearWait,
    enabled: accountPressEnabled,
    canSubmit: accountPressReady,
  } = useFirstAccountPress({
    waiting,
    setWaiting,
    toolbarStore,
    gate: accountGate,
    canCreateTask,
    submitBlocked,
    providerError,
  });
  const callSupport = useSyncExternalStore(
    subscribeNegotiatedStreamVersions,
    () => landingCallSupport(resolvedHostId),
  );
  const { enabled, canSubmit, callAvailable } = landingPressAvailability({
    limited,
    accountPressEnabled,
    accountPressReady,
    hasContent: hasSubmittableContent,
    hostId: resolvedHostId,
    sandboxOpening: workspaceGate.stagedAhead,
    callSupported: callSupport === "supported",
  });
  const sendHint = landingSendHint({
    submitBlockedHint,
    draftWait,
    modelSlug,
    staged: workspaceGate.stagedAhead,
    holdingAccount: heldPick !== null,
    attachmentPending,
    enabled,
    hasSubmittableContent,
    isSubmitting,
  });
  const watchStagedOwner = useMemo(
    () => watchLandingStageOwner(composerSurfaceKey, stagedOwnerId),
    [composerSurfaceKey, stagedOwnerId],
  );
  useStagedSandboxHandoff({
    surfaceKey: composerSurfaceKey,
    resolvedHostId,
    canSubmit: canSubmitOnSandbox,
    submit: submitOnSandbox,
    admissionWake: draftRunOwner.authProfile,
    admissionStatus: draftRunOwner.authStatus,
    admissionAuth,
    readLaunchScope: readStagedLaunchScope,
    retryHandoff,
    retryReadIdentity,
    prepareHandoff: prepareSandboxHandoff,
    ownerId: stagedOwnerId,
    watchOwner: watchStagedOwner,
  });
  const stagedSend = useStagedSandboxSend({
    surfaceKey: composerSurfaceKey,
    // No epic before the send: the landing panel's terminals follow the
    // composer's host, which phase 2 pins to the new one.
    terminal: null,
    taskId: null,
    ownerId: stagedOwnerId,
    // Each draft is its own: a line action here never sends another's.
    claimsSend: false,
    retryHandoff,
    captureRetryAuthority: (ownerId) => retryAuthorityRef.current(ownerId),
    chooseAnotherHostLabel,
    onChooseModel: startPage.onChooseModel,
  });
  // A remount loses the press, but not its pending delivery. Restore the
  // status and guard together. A later refused handoff on this mount may
  // still retire its own resting record in the desktop preflight.
  const [heldAtMount] = useState(() =>
    draftId !== null && landingDraftHeldBySend(draftId) ? draftId : null,
  );
  const {
    notice: shown,
    recovery,
    recoverOpening,
    recoverSend,
    blockedSend,
    pack,
    line,
    anotherSpeaks,
    dismiss: dismissNotice,
    onDismiss,
    raise: raiseHostNotice,
    raiseSendRefusal,
    showRefusal,
    showFor: showRecoveryNotice,
    retire,
  } = useLandingNotices({
    actions,
    runtime,
    isSubmitting,
    chat: startPage.opening,
    line: stagedSend.line,
    pack: packGate.pack,
    packBlocked: packGate.blocked,
    stagedAhead: workspaceGate.stagedAhead,
    hostId: resolvedHostId,
    harnessId,
    heldAtMount,
    advice: landingAdvice(stagedNow, stagedSignInCheck, harnessId, modelSlug),
    waiting: startPage.waiting,
    catalogue: stagedCatalogueNotice,
  });
  // A Send decides what to show once the handoff has settled.
  // An earlier generic notice must never cover a pending delivery.
  const report = useCallback(
    (
      scope: ManualSendAuthority | null,
      reason: ComposerHostNoticeState | null,
    ) => {
      if (reason === null || !scope?.answer) raiseHostNotice(reason);
      else if (reason !== MESSAGE_NOT_SENT_NOTICE) scope.answer.refuse(reason);
    },
    [raiseHostNotice],
  );
  const {
    beforeSubmit: takeDraftStart,
    noteEdit: noteSandboxEdit,
    line: sandboxChoice,
    picker: sandboxPicker,
  } = useDraftSandboxStart({
    surfaceKey: composerSurfaceKey,
    ownerId: stagedOwnerId,
    eligible: canPrepareDraftSandbox({
      active: activityEnabled,
      canMutate: sandboxAvailable,
      isSubmitting,
      hostStarting: readinessController.startPageAwaitingHost,
    }),
    signIn: stagedSignInCheck,
    covered: !activityEnabled,
    refused: raiseSendRefusal,
    hasDraft: hasSubmittableContent,
    preparation: stagedSend.preparation,
  });

  // The website alone adds its away-computer notice where nothing else speaks.
  const notice = useAwayComputerNotice(
    { shown, dismiss: onDismiss, anotherSpeaks },
    placement,
    { id: draftId, namedHostId: props.namedHostId },
    hostOptions,
  );
  // The staged worktree and branch choices name paths and refs of the machine
  // they were picked on, so a move this composer makes by itself lets go of
  // them there, and says so only if there were any. A pick keeps them. The
  // draft keeps its computer through an outage. If it loses access to that
  // computer, folders resolve again on the next one.
  const releaseStagedOnMove = useCallback(
    (previousHostId: string, nextHostId: string): void => {
      useWorktreeIntentStagingStore
        .getState()
        .releaseRepointedLandingDraft(
          { surface: "landing", hostId: previousHostId, draftId },
          () => toastRepointedStagingReset(hostLabelFromDirectory(nextHostId)),
        );
    },
    [draftId, hostLabelFromDirectory],
  );
  useOnAutomaticHostMove({
    named: placement.named,
    selection: placement.pin.selection,
    resolvedHostId,
    stagedAhead: workspaceGate.stagedAhead,
    onMove: releaseStagedOnMove,
  });
  const dictation = useComposerDictation({
    editorRef,
    isActive: startPage.composerActive,
  });
  const { cancelDictation, dictationControl, dictationPreparing } = dictation;
  // Work that will land in this draft but is not in it yet - an image or
  // file still being read, stored or uploaded, a dropped path resolving, a
  // dictation whose session can still deliver a transcript - keeps the draft
  // open on this device: a close here would unmount the editor and cut the
  // work short. A dictation's idle look is not its end: a late final can
  // land after the button settles, so the session itself decides.
  const attachmentWork = isAttachmentIngestPending(paste);
  const dictating = hasPendingDictation(dictation);
  useLayoutEffect(() => {
    if (runtime === null || !(attachmentWork || dictating)) return undefined;
    return runtime.beginWork();
  }, [attachmentWork, dictating, runtime]);
  // The hidden box still holds the message its send will read: words that come
  // late would go out with it, unseen.
  useLayoutEffect(() => {
    if (startPage.waiting && dictating) cancelDictation();
  }, [cancelDictation, dictating, startPage.waiting]);

  /**
   * The id of this start page's draft, minting it when the page is still
   * unbound. The ONE mint path for an unbound landing composer: the first
   * substantive edit calls it, and so does the picker's sign-in button, whose
   * terminal panel does not exist until a draft anchors it.
   *
   * Idempotent per composer - a second call returns the id the first minted -
   * so pressing the button and then typing does not create two drafts.
   */
  const ensureBoundDraftId = useCallback((): string => {
    // The sign-in button can call this with or without a bound draft.
    if (draftId !== null) return draftId;
    const existingDraftId = createdUnboundDraftIdRef.current;
    if (existingDraftId !== null) return existingDraftId;
    // Reuse the parent-pre-minted mount key (props.pendingCreateId) as the
    // new draft's id so activeDraftId's null -> id flip lines up with the
    // key the parent already mounted under (no editor remount). Falls back
    // to a fresh id when the caller has not pre-minted one.
    const toolbar = toolbarStore.getState();
    const store = useLandingDraftStore.getState();
    const id = props.pendingCreateId ?? allocateLandingDraftId();
    const desktop = accountPreferencesServedByMainProcess();
    const pick = currentPick(unboundRunPick);
    const accountDefault = useAccountLastPickStore.getState().pick;
    const accountShown =
      accountDefault !== null &&
      toolbar.selectionCatalogConfirmed &&
      toolbar.selection.harnessId === accountDefault.harnessId &&
      toolbar.selection.modelSlug === accountDefault.model;
    const runSettings = useComposerRunSettingsStore.getState();
    const createdDraftId = store.createDraftWithId(
      id,
      desktop
        ? null
        : landingMintedDraftSettings(
            toolbar,
            // A pick made in this same event is in the store before React
            // draws it.
            pick?.settings ??
              selectHostRunSettings(runSettings, null, activeHostId) ??
              (accountShown
                ? pickedRunSettings(toolbar)
                : (globalLastRunSettings ??
                  runSettings.getGlobalRunSettings(activeHostId))),
          ),
    );
    if (desktop) {
      if (pick !== null)
        store.setDraftRunSelection(
          createdDraftId,
          pick.settings,
          pick.followsDefault,
        );
    } else {
      store.setDraftAccountFollowsDefault(
        createdDraftId,
        !toolbar.accountChosen,
      );
    }
    // Keep the workspace aligned with the caller's captured placement, which
    // supplied the settings above, before accepting a submit.
    useLandingDraftStore
      .getState()
      .restoreDraftWorkspaceForHost(createdDraftId, activeHostId);
    createdUnboundDraftIdRef.current = createdDraftId;
    // The workspace picker's staging key is keyed by this draft id
    // (`{surface:"landing", draftId}`), so minting it here flips that key
    // from `landing:` to `landing:<id>` the instant this commits. Carry any
    // staged worktree intent over synchronously, before React re-renders
    // the picker on the new key - otherwise it briefly reads as unstaged
    // and the Environment dialog (keyed off the resolved target's kind)
    // remounts and drops an in-progress edit.
    useWorktreeIntentStagingStore
      .getState()
      .migrateKeyForAllHosts(
        { surface: "landing", hostId: activeHostId, draftId: null },
        { surface: "landing", hostId: activeHostId, draftId: createdDraftId },
      );
    return createdDraftId;
  }, [
    activeHostId,
    draftId,
    globalLastRunSettings,
    props.pendingCreateId,
    toolbarStore,
    unboundRunPick,
  ]);

  // The start page whose terminal panel a picker-started setup terminal opens
  // in, keyed exactly as the panel keys its layouts. It BINDS the page rather
  // than naming it: an unbound start page renders no pane anchor, so its panel
  // has nowhere to mount and the sign-in terminal would exist unseen. Memoized
  // because the toolbar and picker are memo'd.
  const terminalLoginSurface = useMemo<ProviderTerminalLoginSurface>(
    () => ({ kind: "landing", resolveLandingPageId: ensureBoundDraftId }),
    [ensureBoundDraftId],
  );

  const handleDocumentChange = useCallback(
    (content: JsonContent, selection: { from: number; to: number }) => {
      if (runtime !== null) {
        if (!runtime.acceptsEdits()) return;
        runtime.setSnapshot(content, selection);
        if (
          draftId !== null &&
          props.initialSettings === null &&
          contentIsSubmittable(content)
        )
          rememberOnEdit(draftId, content);
        if (!runtime.acceptsEdits()) return;
        // After the write, in the same handler: a fork flushes the runtime
        // first, so the copy carries this keystroke, and the old row (never
        // written through - it is foreign) is retired locally underneath.
        noteEdit();
        return;
      }
      if (draftId !== null) return;
      unboundRuntime.setState((current) => ({
        content,
        selection,
        contentRevision: current.contentRevision + 1,
        attachmentRoots: imageHashes(content),
      }));
      if (!contentIsSubmittable(content)) return;
      const id = ensureBoundDraftId();
      rememberOnEdit(id, content);
      useLandingDraftStore.getState().setDraftContent(id, content, selection);
    },
    [
      draftId,
      ensureBoundDraftId,
      noteEdit,
      props.initialSettings,
      rememberOnEdit,
      runtime,
      unboundRuntime,
    ],
  );

  const notePrestartEdit = prestart.noteEdit;
  const handleAuthoredDocumentChange = useCallback(() => {
    if (runtime === null ? draftId !== null : !runtime.acceptsEdits()) return;
    if (draftId !== null) forgetAskedSend(draftId);
    noteSandboxEdit();
    notePrestartEdit();
  }, [draftId, notePrestartEdit, noteSandboxEdit, runtime]);

  const handleSelectionChange = useCallback(
    (selection: { from: number; to: number }) => {
      if (runtime !== null) {
        runtime.setSelection(selection);
        return;
      }
      if (draftId !== null) return;
      unboundRuntime.setState({ selection });
      const existingDraftId = createdUnboundDraftIdRef.current;
      if (existingDraftId === null) return;
      useLandingDraftStore
        .getState()
        .setDraftSelection(existingDraftId, selection);
    },
    [draftId, runtime, unboundRuntime],
  );

  const recoveringSource = useRef(heldAtMount);
  const creatingAdmission = useRef<CreatingAdmission | null>(null);
  const answeringRef = useRef<PressAnswer | null>(null);
  const stagedSubmitAttempt = useRef<StagedAttempt | null>(null);
  const stagedIssueOwners = useRef(new WeakMap<DraftRuntime, symbol>());
  const takeStagedWritePress = useWritePress();
  const captureSetupTaskOrigin = useRecordSandboxSetupTask(draftId);
  useEffect(
    () => () => {
      stagedSubmitAttempt.current = null;
    },
    [],
  );

  /** Hands this draft to its task, preserving the staged sandbox and owner. */
  const submitStagedSandbox = useCallback(
    (
      staged: StagedSandbox,
      current: () => boolean,
      scope: ManualSendAuthority | null,
    ): Promise<boolean> => {
      if (stagedSubmitAttempt.current !== null) return Promise.resolve(false);
      const toolbar = toolbarStore.getState();
      const attempt: StagedAttempt = {
        answer: scope?.answer,
        lineage: stagedSandboxLineage(staged),
        cancelled: captureStageCancellation(staged),
        samePicks: () => samePressedPicks(toolbar, toolbarStore.getState()),
      };
      stagedSubmitAttempt.current = attempt;
      const admission =
        creatingAdmission.current?.authority === scope
          ? creatingAdmission.current
          : null;
      const record = (outcome: CreatingAdmission["outcome"]) => {
        if (admission) admission.outcome = outcome;
      };
      const changed = (): false => {
        record("changed");
        return false;
      };
      const leases: GuardedDraftSnapshotLease[] = [];
      const press = takeStagedWritePress();
      const stagedDesktop =
        desktopShell ||
        accountPreferencesServedByMainProcess() ||
        desktopUndeliveredSends();
      const pressedSource = scope?.stagedSource ?? null;
      // The press whose attempt runs owns the issue. One made while an earlier
      // attempt held it could not claim its token then (`claimIssueToken`).
      if (pressedSource !== null && pressedSource.token !== null)
        stagedIssueOwners.current.set(
          pressedSource.runtime,
          pressedSource.token,
        );
      const sourceAtPressCurrent = (): boolean =>
        pressedSource !== null &&
        editorRef.current?.getEditorIncarnation() === pressedSource.editor &&
        draftRuntimeRegistry.isCurrentRuntime(pressedSource.runtime) &&
        pressedSource.runtime.store.getState().contentRevision ===
          pressedSource.revision;
      const account = signedInUserId();
      const settings = buildChatRunSettings(toolbar);
      // A later automatic account update leaves this Send's account intact.
      // A change to the draft or to the picked values ends this preparation.
      const settingsKey = JSON.stringify(toolbar.values);
      const generation = captureComposerSubmitGeneration(
        () => runtimeStore.getState().contentRevision,
      );
      const { content, command } = captureSubmittedChatJSONContent(
        editorRef.current?.getJSON() ?? EMPTY_DRAFT_RUNTIME_CONTENT,
        pickerStore.getState().knownSlashCommands,
      );
      const stageCurrent = captureStagedSend(composerSurfaceKey, staged);
      const pressedAccount = pressedCreateAccount(staged);
      const stillCurrent = (): boolean =>
        stagedSubmitAttempt.current === attempt &&
        current() &&
        !writePressEnded(press) &&
        stageCurrent() &&
        signedInUserId() === account &&
        JSON.stringify(toolbarStore.getState().values) === settingsKey &&
        generation.stillCurrent() &&
        (!stagedDesktop || sourceAtPressCurrent());

      const scopeRemovalRefuses = (): boolean =>
        scope !== null &&
        (removalBlocksStagedSend(scope.removal) ||
          removalBlocksStagedSend(
            scope.auth?.captureLocalCredentialRemoval() ?? null,
          ));
      // No host here can take the task (none at all, or only a resting
      // sandbox): the sandbox the stage provides comes up first, and this
      // draft is sent on it then, as the person left it.
      const interceptOnStagedSandbox = (): false => {
        const launch: StagedChatLaunch = {
          settings,
          accountChosen: toolbar.accountChosen,
          historyOverride: runHistoryOverride(toolbar),
        };
        if (scope !== null) {
          const { auth, signIn, accountId, lifetime } = scope;
          const takesLaunch =
            !stagedSandboxMoveInFlight(composerSurfaceKey) &&
            (staged.phase === "staged" ||
              staged.failure !== null ||
              !staged.sendTaken);
          const removal =
            scope.freshStagedSend &&
            takesLaunch &&
            auth !== null &&
            accountId !== null &&
            lifetime.accountId === accountId &&
            accountWriteLifetimeCurrent(lifetime)
              ? auth.beginLocalCredentialRemovalInterval(accountId)
              : scope.removal;
          if (takesLaunch && removalBlocksStagedSend(removal)) return false;
          stagedLaunchScopes.set(stagedSandboxLaunchToken(launch), {
            auth,
            signIn,
            accountId,
            lifetime,
            removal,
          });
        }
        if (
          stagedSend.intercept(launch, pressedAccount) &&
          stagedOwnerId !== null
        ) {
          report(scope, null);
          openStartPageChat({
            draftId: stagedOwnerId,
            content,
            settings,
            ...(toolbar.accountChosen
              ? {}
              : { accountFollowsDefault: true as const }),
          });
          setComposerExpanded(false);
        }
        return false;
      };
      /** Whether a desktop send would lose part of the message; raises why. */
      const desktopPreparationRefused = (text: string): boolean => {
        if (pendingSendLosesInlineImage(content)) {
          report(scope, {
            kind: "refused",
            message:
              "Wait for the image to finish preparing, or remove or replace it, then try again.",
            action: null,
          });
          return true;
        }
        if (
          pendingSendLosesDisplayText(
            content,
            text,
            introDraftMarker(draftId) !== null,
          )
        ) {
          report(scope, {
            kind: "refused",
            message:
              "Your message couldn't be prepared. Check it and try again.",
            action: null,
          });
          return true;
        }
        return false;
      };
      /** The issue check for this send, under the credential fact read now. */
      const captureIssueCurrent = (): (() => boolean) => {
        const issuingAuth = scope?.auth ?? null;
        const issuingFact =
          issuingAuth?.captureLocalCredentialRemoval() ?? null;
        return () =>
          !writePressEnded(press) &&
          (scope?.issueCurrent() ?? true) &&
          (issuingAuth === null ||
            (issuingFact !== null &&
              issuingAuth.localCredentialIssueCurrent(issuingFact)));
      };
      /** The desktop source this send removes once its task exists; refused when the press no longer owns it. */
      const prepareDesktopSource = (
        issueCurrent: () => boolean,
      ): {
        readonly refused: boolean;
        readonly source: PreparedDesktopLandingSource | null;
      } => {
        if (!stagedDesktop) return { refused: false, source: null };
        const sourceId = draftId ?? createdUnboundDraftIdRef.current;
        if (
          sourceId === null ||
          account === null ||
          scope === null ||
          pressedSource === null ||
          pressedSource.token === null ||
          pressedSource.draftId !== sourceId ||
          !sourceAtPressCurrent() ||
          stagedIssueOwners.current.get(pressedSource.runtime) !==
            pressedSource.token
        )
          return { refused: true, source: null };
        // Without main's source removal the handoff cannot take the
        // message; say so rather than leave the press with no answer.
        if (
          captureDesktopStagedLandingRemovalCapability()?.() !== true ||
          desktopPendingLandingReturn() === null
        ) {
          if (admission === null && stillCurrent())
            report(scope, MESSAGE_NOT_SENT_NOTICE);
          return { refused: true, source: null };
        }
        const source = prepareDesktopLandingSource({
          draftId: sourceId,
          runtime: pressedSource.runtime,
          accountId: account,
          command,
          prepareCurrent: () => stillCurrent() && issueCurrent(),
          consumeCurrent: () =>
            scope.draftCurrent?.() === true &&
            generation.stillCurrent() &&
            sourceAtPressCurrent() &&
            issueCurrent(),
          postCurrent: () =>
            issueCurrent() &&
            stagedScopeRetryCurrent(scope, scope.auth, signedInUserId()),
          operationCurrent: () => stagedSubmitAttempt.current === attempt,
          ownLease: (lease) => {
            leases.push(lease);
          },
        });
        return { refused: source === null, source };
      };
      const settlePlacement = (
        placement: LandingStagedSandboxResult,
        handed: boolean,
        handRefused: boolean,
      ): boolean => {
        // The handoff owns the message independently of this editor. A slow
        // launch must not keep the next draft's submit gate closed.
        if (placement instanceof Promise) void placement.catch(() => undefined);
        const refusal = placement instanceof Promise ? null : placement;
        // A handoff refused once it began leaves the message here; the
        // press holds only while its stage has come back.
        if (
          admission === null &&
          !handed &&
          handRefused &&
          refusal === null &&
          stillCurrent()
        ) {
          if (scope?.answer) scope.answer.withdrawn();
          else report(scope, MESSAGE_NOT_SENT_NOTICE);
        }
        if (!handed && (refusal === null || !stillCurrent())) return false;
        report(scope, refusalNotice(refusal));
        if (refusal === null) setComposerExpanded(false);
        return refusal === null;
      };
      const { configuration } = staged.target;
      const sandboxOwner = resolveLandingOwner({
        resolvedHostTeamId:
          configuration.kind === "team" ? configuration.teamId : null,
        teams: useAuthStore.getState().shareableTeams,
      });

      const refuseLive = (): false => {
        if (scope?.answer) scope.answer.refuse("live");
        else raiseSendRefusal();
        return false;
      };
      // Check the selected model and credits before creating or waking the sandbox.
      const pressedAt = admission?.pressedAt ?? sandboxTimingNow();
      const quote = sandboxAtPress(
        staged,
        draftId,
        createdUnboundDraftIdRef.current,
      );
      const run = async (): Promise<boolean> => {
        try {
          if (!stillCurrent()) return changed();
          // The stage names the payer independently of the computer's owner.
          let resolvedOwner = actions.resolveOwnerForCreate(owner);
          const signInCheck = stagedSignInCheck.beforeSend(staged);
          if (resolvedOwner instanceof Promise) {
            // A superseded owner can end the press before we await the check.
            void signInCheck.catch(() => undefined);
            resolvedOwner = await resolvedOwner;
            if (!stillCurrent()) return changed();
          }
          const signedOut = await signInCheck;
          if (!stillCurrent()) return changed();
          if (signedOut !== null) return refuseLive();
          if (scopeRemovalRefuses()) return false;
          const text = composerDisplayPlainText(content);
          if (
            props.poolUnavailable ||
            !createsSandboxTask(configuration, sandboxOwner, resolvedOwner) ||
            !actions.placementAdmitsTask()
          )
            return interceptOnStagedSandbox();
          if (stagedDesktop && desktopPreparationRefused(text)) return false;
          if (!quote.current()) return refuseLive();
          const handoff = { handed: false, refused: false };
          const issueCurrent = captureIssueCurrent();
          const desktop = prepareDesktopSource(issueCurrent);
          if (desktop.refused) return false;
          const desktopSource = desktop.source;
          record("placing");
          const placement = actions.startTaskOnStagedSandbox({
            stagedDesktop,
            stagedCurrent: () => stillCurrent() && issueCurrent(),
            stagedIssueCurrent: issueCurrent,
            stagedConsumeCurrent: () =>
              scope?.draftCurrent?.() === true &&
              generation.stillCurrent() &&
              (!stagedDesktop || sourceAtPressCurrent()),
            onTransferStopped: () => {
              handoff.handed = false;
            },
            stagedRecoveryCurrent: () =>
              scope !== null &&
              stagedScopeRetryCurrent(scope, scope.auth, signedInUserId()),
            draftId: quote.draftId,
            onCreated: captureSetupTaskOrigin(staged),
            owner: sandboxOwner,
            text,
            hand: (epicId, taskHostId) => {
              const sentDraftId = draftId ?? createdUnboundDraftIdRef.current;
              const result = handLandingSandboxSend({
                ...quote.fields,
                landingMode: stagedDesktop ? "desktop" : "browser",
                desktopSource,
                fromSurfaceKey: composerSurfaceKey,
                expectedStage: readStagedSandbox(composerSurfaceKey) ?? staged,
                pressedAccount,
                stageCurrent: () => stillCurrent() && issueCurrent(),
                unwindCurrent: () =>
                  scope !== null &&
                  scope.draftCurrent?.() === true &&
                  generation.stillCurrent() &&
                  stagedScopeRetryCurrent(scope, scope.auth, signedInUserId()),
                recoveryCurrent: () =>
                  scope !== null &&
                  issueCurrent() &&
                  stagedScopeRetryCurrent(scope, scope.auth, signedInUserId()),
                epicId,
                taskHostId,
                content,
                ...(sentDraftId === null
                  ? {}
                  : { draft: { draftId: sentDraftId, taskId: null } }),
                ...landingDraftSetupFields(draftId),
                // The send carries its draft's marker, so whoever gives the
                // message back makes the same New task or factory of it.
                ...markerField(introDraftMarker(draftId)),
                text,
                settings,
                ...(!toolbar.accountChosen
                  ? { accountFollowsDefault: true as const }
                  : {}),
                now: Date.now(),
                reportsRecovery: () =>
                  admission?.reports() ??
                  (scope !== null &&
                    scope.answer !== undefined &&
                    answeringRef.current === scope.answer &&
                    scope.draftCurrent?.() === true),
                refused: () => {
                  handoff.refused = true;
                },
              });
              handoff.handed = result !== null;
              if (result !== null)
                beginSandboxCreateTiming(result.sendId, pressedAt);
              return result;
            },
          });
          return settlePlacement(placement, handoff.handed, handoff.refused);
        } catch (error) {
          if (error instanceof SupersededAuthEraError) return false;
          throw error;
        }
      };
      return run().finally(() => {
        if (stagedSubmitAttempt.current === attempt)
          stagedSubmitAttempt.current = null;
        for (const lease of leases) lease.releaseOperation();
      });
    },
    [
      actions,
      captureSetupTaskOrigin,
      composerSurfaceKey,
      desktopShell,
      draftId,
      owner,
      props.poolUnavailable,
      pickerStore,
      report,
      raiseSendRefusal,
      runtimeStore,
      setComposerExpanded,
      stagedOwnerId,
      stagedSend,
      stagedSignInCheck,
      takeStagedWritePress,
      toolbarStore,
    ],
  );

  /** Whether the submit went ahead. */
  const submitDraft = useCallback(
    ({
      capturedToolbar,
      settled,
      current,
      scope,
      call,
    }: LandingDraftSubmitRequest) => {
      if (!current() || (call?.empty === true && !call.current())) return false;
      const staged = readStagedSandbox(composerSurfaceKey);
      if (
        capturedToolbar === null &&
        (!(call?.empty === true ? accountPressReady : canSubmit) ||
          capturedChatSendPending(staged, stagedOwnerId))
      ) {
        return false;
      }
      // A staged sandbox takes the send: the task
      // opens at once and the message waits in it, behind the setup line,
      // until the agent the person picked is ready on the sandbox. It runs
      // on that agent and model, never one this host would swap in.
      if (staged !== null && staged.phase !== "handoff") {
        return (
          call === undefined &&
          capturedToolbar === null &&
          submitStagedSandbox(staged, current, scope)
        );
      }
      const submitOnHost = (handoffStage: StagedSandbox | null): boolean => {
        const toolbar = capturedToolbar ?? liveSubmitToolbar(toolbarStore);
        if (toolbar.selection.modelSlug.length === 0) return false;
        // Submit is "delete the draft here, create the chat". A draft this host
        // does not own is sent as it is: its retirement receipt keeps the row
        // from being ingested back here, and its cloud row is retracted on the
        // user's authority underneath. Nothing waits on ownership.
        const refusal = actions.submit({
          // `handleDocumentChange` mints the unbound draft the moment the first
          // edit becomes submittable, but `props.draftId` only catches up on the
          // parent's next render - so a type-then-Enter still reads `null` here.
          // Without this fallback `ensureSubmissionDraft` would mint a SECOND
          // draft and strand the one already holding the user's content.
          draftId:
            call?.empty === true
              ? ensureBoundDraftId()
              : (draftId ?? createdUnboundDraftIdRef.current),
          ...(call === undefined ? {} : { call }),
          ...(handoffStage?.phase === "handoff"
            ? {
                onCreated: captureSetupTaskOrigin(handoffStage),
                stagedCurrent: current,
                stagedIssueCurrent: scope?.issueCurrent,
              }
            : {}),
          editor: editorRef.current,
          slashCatalog: pickerStore.getState().knownSlashCommands,
          toolbar,
          owner,
          settled,
          worktreeWait: scope?.answer?.worktreeWait,
          said: scope?.answer?.said,
        });
        // Nothing was created when a refusal comes back - the draft, its content
        // and its staged workspace are exactly as the user left them, and the
        // reason is stated inline above the composer rather than as a toast.
        report(scope, refusalNotice(refusal));
        if (refusal === null) setComposerExpanded(false);
        return refusal === null;
      };
      return submitOnHost(staged);
    },
    [
      accountPressReady,
      actions,
      captureSetupTaskOrigin,
      canSubmit,
      draftId,
      ensureBoundDraftId,
      owner,
      pickerStore,
      composerSurfaceKey,
      report,
      setComposerExpanded,
      stagedOwnerId,
      submitStagedSandbox,
      toolbarStore,
    ],
  );
  /**
   * `send`, once a new task is admitted: checked first, on the computer and
   * sandbox this send would use, every time its text is sent.
   */
  const admitThenSend = useCallback(
    (
      scope: ManualSendAuthority | null,
      send: () => boolean | Promise<boolean>,
      signal: AbortSignal | null,
      current: () => boolean,
    ): boolean | Promise<boolean> => {
      if (!current()) return false;
      const sendingDraftId = draftId ?? createdUnboundDraftIdRef.current;
      const openBeforeAdmission =
        sendingDraftId !== null && landingDraftOpen(sendingDraftId);
      const staged = readStagedSandbox(composerSurfaceKey);
      const admission = actions.admitIntroDraft(
        sendingDraftId,
        staged !== null && staged.phase !== "handoff"
          ? {
              teamId:
                staged.target.configuration.kind === "team"
                  ? staged.target.configuration.teamId
                  : null,
            }
          : null,
      );
      const admitted = (
        refusal: LandingPlacementRefusal | null,
      ): boolean | Promise<boolean> => {
        if (
          !current() ||
          signal?.aborted === true ||
          (admission instanceof Promise &&
            openBeforeAdmission &&
            !landingDraftOpen(sendingDraftId))
        )
          return false;
        if (refusal === null) return send();
        report(scope, {
          kind: "refused",
          message: refusal.message,
          action: null,
        });
        return false;
      };
      return admission instanceof Promise
        ? admission.then(admitted)
        : admitted(admission);
    },
    [actions, composerSurfaceKey, draftId, report],
  );
  /** Whether this composer is mounted: a held send goes on only while it is. */
  const composerMountedRef = useRef(false);
  const noticePlacement = useRef({ hostId: resolvedHostId });
  const currentDraftId = useRef(draftId);
  useLayoutEffect(() => {
    currentDraftId.current = draftId;
  }, [draftId]);
  useLayoutEffect(() => {
    noticePlacement.current = { hostId: resolvedHostId };
  }, [resolvedHostId]);
  useEffect(() => {
    composerMountedRef.current = true;
    return () => {
      composerMountedRef.current = false;
      // The timer and subscriptions stop on unmount. Finish any account
      // wait here while its press still knows which draft was open.
      const held = pressRef.current;
      pressRef.current = null;
      held?.settle(false);
    };
  }, [pressRef]);
  const placementPin = placement.pin;
  const captureManualAuthority = useCallback(
    (freshStagedSend: boolean): ManualSendAuthority => {
      const press = takeStagedWritePress();
      const account = signedInUserId();
      const issuingFact =
        admissionAuth?.captureLocalCredentialRemoval() ?? null;
      const lifetime = captureStagedHandoffLifetime();
      const placement = noticePlacement.current;
      const pressedDraftId = draftId ?? createdUnboundDraftIdRef.current;
      const pressedDraft = findLandingDraft(pressedDraftId);
      const captureStagedSource = (
        token: symbol | null,
      ): NonNullable<ManualSendAuthority["stagedSource"]> | null => {
        const sourceRuntime =
          pressedDraftId !== null &&
          pressedDraft !== undefined &&
          (desktopShell ||
            accountPreferencesServedByMainProcess() ||
            desktopUndeliveredSends())
            ? (runtime ?? draftRuntimeRegistry.getOrHydrate(pressedDraftId))
            : null;
        const editor = editorRef.current?.getEditorIncarnation() ?? null;
        return sourceRuntime !== null &&
          sourceRuntime.draftId === pressedDraftId &&
          draftRuntimeRegistry.isCurrentRuntime(sourceRuntime) &&
          editor !== null
          ? {
              draftId: sourceRuntime.draftId,
              runtime: sourceRuntime,
              revision: sourceRuntime.store.getState().contentRevision,
              editor,
              token,
            }
          : null;
      };
      const claimIssueToken = (
        source: NonNullable<ManualSendAuthority["stagedSource"]> | null,
        token: symbol | null,
      ): void => {
        // A press the in-flight staged attempt will refuse must not take that attempt's issue token.
        if (
          source !== null &&
          token !== null &&
          stagedSubmitAttempt.current === null
        )
          stagedIssueOwners.current.set(source.runtime, token);
      };
      const token = freshStagedSend ? Symbol() : null;
      const stagedSource = captureStagedSource(token);
      claimIssueToken(stagedSource, token);
      const pressed: PressedDraft = {
        draftId: pressedDraftId,
        draft: pressedDraft,
        ownershipEpoch: pressedDraft?.ownershipEpoch ?? null,
      };
      const pressedNamedHostId = pressedDraft?.namedHostId ?? null;
      const pressedSelection = surfaceSelection(windowSurfaceKey);
      const pressedStage = readStagedSandbox(composerSurfaceKey);
      const lineage =
        pressedStage === null ? null : stagedSandboxLineage(pressedStage);
      const retryEpoch = lineage?.retryEpoch ?? null;
      const draftCurrent = (): boolean => {
        const liveDraftId =
          currentDraftId.current ?? createdUnboundDraftIdRef.current;
        return (
          composerMountedRef.current &&
          !landingSiblingPending(pressedDraftId) &&
          draftStillPressed(
            pressed,
            liveDraftId,
            findLandingDraft(liveDraftId),
            createdUnboundDraftIdRef.current,
          ) &&
          (pressedDraftId === null ||
            pressedDraft === undefined ||
            landingDraftOpen(pressedDraftId))
        );
      };
      return {
        press,
        stopDeadline: currentLandingDeadline(),
        stagedSource,
        auth: admissionAuth,
        signIn: press.signIn,
        accountId: account,
        lifetime,
        removal: admissionAuth?.captureLocalCredentialRemoval() ?? null,
        issueCurrent: () =>
          !writePressEnded(press) &&
          signedInUserId() === account &&
          (stagedSource === null ||
            stagedSource.token === null ||
            stagedIssueOwners.current.get(stagedSource.runtime) ===
              stagedSource.token) &&
          accountWriteLifetimeCurrent(lifetime) &&
          (account === null || lifetime.accountId === account) &&
          (admissionAuth === null ||
            account === null ||
            (issuingFact !== null &&
              admissionAuth.localCredentialIssueCurrent(issuingFact))),
        freshStagedSend,
        draftCurrent,
        current: () => {
          const liveDraftId =
            currentDraftId.current ?? createdUnboundDraftIdRef.current;
          const liveDraft = findLandingDraft(liveDraftId);
          const liveNamedHostId = liveDraft?.namedHostId ?? null;
          return (
            composerMountedRef.current &&
            !stagedHandoffRetryBusy(composerSurfaceKey) &&
            !writePressEnded(press) &&
            signedInUserId() === account &&
            noticePlacement.current === placement &&
            liveNamedHostId === pressedNamedHostId &&
            (liveNamedHostId ?? placementPin.readResolvedHostId()) ===
              placement.hostId &&
            (pressedNamedHostId !== null ||
              surfaceSelection(windowSurfaceKey) === pressedSelection) &&
            draftStillPressed(
              pressed,
              liveDraftId,
              liveDraft,
              createdUnboundDraftIdRef.current,
            ) &&
            stageLineageHolds(
              lineage,
              retryEpoch,
              readStagedSandbox(composerSurfaceKey),
            )
          );
        },
      };
    },
    [
      admissionAuth,
      composerSurfaceKey,
      desktopShell,
      draftId,
      placementPin,
      runtime,
      takeStagedWritePress,
      windowSurfaceKey,
    ],
  );
  const captureRetryAuthority = useCallback(
    (ownerId: string | null): StagedRetryAuthority | null => {
      const stage = readStagedSandbox(composerSurfaceKey);
      if (
        stage === null ||
        stage.phase !== "handoff" ||
        stage.ownerId !== ownerId
      )
        return null;
      const press = takeStagedWritePress();
      const account = signedInUserId();
      const original = stagedLaunchScopeOf(stage);
      if (original === undefined) return null;
      const originalCurrent = (): boolean =>
        original === null ||
        stagedScopeRetryCurrent(original, admissionAuth, account);
      if (!originalCurrent()) return null;
      const retry = captureRetryIssue(admissionAuth, account);
      if (retry === null) return null;
      const lineage = stagedSandboxLineage(stage);
      const pressed = retryPressedDraft(ownerId);
      if (pressed === null) return null;
      const namedHost = pressed.draft?.namedHostId ?? null;
      const pressedHost = namedHost ?? placementPin.readResolvedHostId();
      const selection = surfaceSelection(windowSurfaceKey);
      return {
        press,
        auth: retry.auth,
        signIn: press.signIn,
        accountId: retry.account,
        lifetime: original?.lifetime ?? retry.lifetime,
        removal:
          original?.removal ?? retry.auth.captureLocalCredentialRemoval(),
        issueCurrent: () =>
          !writePressEnded(press) &&
          signedInUserId() === retry.account &&
          accountWriteLifetimeCurrent(retry.lifetime) &&
          retry.auth.localCredentialIssueCurrent(retry.fact),
        current: () => {
          const liveStage = readStagedSandbox(composerSurfaceKey);
          const liveDraft = findLandingDraft(ownerId);
          const liveNamedHost = liveDraft?.namedHostId ?? null;
          return (
            !writePressEnded(press) &&
            signedInUserId() === retry.account &&
            accountWriteLifetimeCurrent(retry.lifetime) &&
            originalCurrent() &&
            handoffStageHolds(liveStage, ownerId, lineage) &&
            handoffOwnerLive(composerSurfaceKey, ownerId) &&
            retryDraftStillOpen(pressed, liveDraft) &&
            liveNamedHost === namedHost &&
            (liveNamedHost ?? placementPin.readResolvedHostId()) ===
              pressedHost &&
            (namedHost !== null ||
              surfaceSelection(windowSurfaceKey) === selection)
          );
        },
      };
    },
    [
      admissionAuth,
      composerSurfaceKey,
      placementPin,
      takeStagedWritePress,
      windowSurfaceKey,
    ],
  );
  useLayoutEffect(() => {
    retryAuthorityRef.current = captureRetryAuthority;
  }, [captureRetryAuthority]);
  const sendWithDeadline = useCallback(
    (
      toolbar: LandingSubmitToolbar | null,
      showTimeout: boolean,
      authority: ManualSendAuthority | null,
      call: LandingCallSubmission | undefined,
    ): Promise<boolean> => {
      // The press's deadline covers only its admission. Once the submission
      // begins, its upload is not timed: the create starts its own deadline
      // when its content is final.
      const deadline = startLandingSendDeadline(Date.now());
      const pressedPlacement = noticePlacement.current;
      const noticePress = showTimeout
        ? (authority?.press ?? takeStagedWritePress())
        : null;
      const account = signedInUserId();
      let submitting = false;
      return new Promise<boolean>((resolve) => {
        const disarm = (): void => {
          deadline.signal.removeEventListener("abort", expired);
          deadline.stop();
        };
        const finish = (accepted: boolean): void => {
          if (
            !submitting &&
            !accepted &&
            !deadline.signal.aborted &&
            deadline.pastDeadline()
          ) {
            deadline.expire();
            return;
          }
          disarm();
          resolve(accepted);
        };
        const expired = (): void => {
          if (
            showTimeout &&
            composerMountedRef.current &&
            noticePlacement.current === pressedPlacement &&
            noticePress !== null &&
            !writePressEnded(noticePress) &&
            (authority === null || authority.current()) &&
            signedInUserId() === account
          ) {
            report(authority, MESSAGE_NOT_SENT_NOTICE);
          }
          finish(false);
        };
        deadline.signal.addEventListener("abort", expired, { once: true });
        try {
          const outcome = admitThenSend(
            authority,
            () =>
              new Promise<boolean>((settle, reject) => {
                submitting = true;
                disarm();
                const submitted = submitDraft({
                  capturedToolbar: toolbar,
                  settled: settle,
                  current: () => authority === null || authority.current(),
                  scope: authority,
                  call,
                });
                if (submitted instanceof Promise) {
                  void submitted.then(settle, reject);
                } else if (!submitted) settle(false);
              }),
            deadline.signal,
            () =>
              (authority === null || authority.current()) &&
              !deadline.pastDeadline(),
          );
          void Promise.resolve(outcome).then(finish, () => finish(false));
        } catch {
          finish(false);
        }
      });
    },
    [admitThenSend, report, submitDraft, takeStagedWritePress],
  );
  const sendBoundDraft = useCallback(
    (
      authority: ManualSendAuthority,
      call: LandingCallSubmission | undefined,
    ) => {
      if (resolvedHostId === null) return false;
      if (call?.empty === true)
        return sendWithDeadline(null, true, authority, call);
      const source =
        runtime ??
        draftRuntimeRegistry.getOrHydrate(createdUnboundDraftIdRef.current);
      if (source !== null && editorRef.current !== null) {
        const task = source.pendingTask;
        if (task.view.getState()?.failed === false) return false;
        const sentBox = measureSentBox(source.draftId);
        if (
          !actions.beginTask({
            stopDeadline: authority.stopDeadline,
            runtime: source,
            content: editorRef.current.getJSON(),
            hostId: resolvedHostId,
            toolbar: liveSubmitToolbar(toolbarStore),
            slashCatalog: pickerStore.getState().knownSlashCommands,
            worktreeWait: authority.answer?.worktreeWait,
            said: authority.answer?.said,
          })
        )
          return false;
        startTaskEntrance(source.draftId, sentBox);
        const release = source.beginWork();
        return sendWithDeadline(null, true, authority, call).finally(() => {
          task.cancelAdmission();
          release();
        });
      }
      return sendWithDeadline(null, true, authority, call);
    },
    [
      actions,
      pickerStore,
      resolvedHostId,
      runtime,
      sendWithDeadline,
      toolbarStore,
    ],
  );

  const showChecking = useCallback(
    (id: string, startup: boolean) => {
      // Ordinary desktop placement checks the resting record under its
      // reservation on the next Send. Only startup needs a separate guard.
      if (startup) recoveringSource.current = id;
      showRecoveryNotice(id);
    },
    [showRecoveryNotice],
  );
  const toastUnsent = useUnsentToast();
  const beginAnswer = useSendAnswer({
    answeringRef,
    surfaceKey: composerSurfaceKey,
    ownerId: stagedOwnerId,
    currentDraftId,
    createdDraftId: createdUnboundDraftIdRef,
    mounted: composerMountedRef,
    showRefusal,
    showChecking,
    toastUnsent,
  });

  // Revoke both claims together. An older read cannot issue, clear a
  // newer attempt, or answer for the draft after this point.
  const beginPress = useCallback(
    (
      authority: ManualSendAuthority,
      call: LandingCallSubmission | undefined,
      stage: StagedSandbox | null,
    ): { authority: ManualSendAuthority; settle: SettlePress } => {
      retire();
      const older = creatingAdmission.current;
      answeringRef.current = null;
      creatingAdmission.current = null;
      stagedSubmitAttempt.current = null;
      if (call !== undefined) return { authority, settle: () => undefined };
      const host = stage === null || stage.phase === "handoff";
      const route = host ? "host" : "staged";
      const { answer, settle } = beginAnswer(
        older !== null || startsCreatingCheck(stage) ? "startup" : route,
        authority.taskRetry === true,
      );
      return { authority: { ...authority, answer }, settle };
    },
    [beginAnswer, retire],
  );

  // A press refused before admission cannot take another Send's answer.
  const refusePress = useCallback(() => {
    if (answeringRef.current === null) beginAnswer("host", false).settle(false);
  }, [beginAnswer]);

  const holdAccountPress = useCallback(
    (
      hostId: string,
      authority: ManualSendAuthority,
      call: LandingCallSubmission | undefined,
      stage: StagedSandbox | null,
    ): boolean => {
      if (stage !== null || runtime === null || !editorRef.current) {
        if (call === undefined && !authority.taskRetry) refusePress();
        return false;
      }
      const source = runtime;
      const slot = {
        surface: "landing",
        draftId: source.draftId,
        hostId,
      } as const;
      const read = (team: string | undefined): FirstSendIntent => {
        const toolbar = toolbarStore.getState();
        const { accountChosen, values } = toolbar;
        const payer = readMessageAccount(
          buildChatRunSettings(toolbar),
          slot.hostId,
        );
        return {
          person: signedInUserId(),
          payer: payer.type === "TEAM" ? payer.teamId : null,
          team,
          hostId: noticePlacement.current.hostId,
          revision: source.store.getState().contentRevision,
          folder: stagedWorktreeIntentRevision(slot),
          chosen: accountChosen,
          values,
        };
      };
      const intent = read(owner?.teamId);
      const connected = captureReadyRemoteSession(slot.hostId, intent.person);
      const editor = editorRef.current.getEditorIncarnation();
      const current = () =>
        authority.current() &&
        connected() &&
        editorRef.current?.getEditorIncarnation() === editor &&
        findLandingDraft(source.draftId)?.workspace === draftWorkspace &&
        shallow(intent, read(intent.team));
      const next = beginPress(authority, call, stage);
      pressRef.current = {
        ...next.authority,
        call,
        settle: next.settle,
        waitUntil: Date.now() + ACCOUNT_PROBE_WAIT_MS,
        current,
        intent,
        read,
        environment: providerEnvironment(guestProviders),
        settings: buildChatRunSettings(toolbarStore.getState()),
        profile: confirmedGuestProfile(toolbarStore.getState(), guestProviders),
      };
      setWaiting(true);
      return true;
    },
    [
      draftWorkspace,
      guestProviders,
      owner,
      pressRef,
      beginPress,
      refusePress,
      runtime,
      setWaiting,
      toolbarStore,
    ],
  );

  // Admission can span several renders. A second pass uses the latest committed
  // editor, placement and callbacks, and takes its own source and write tokens.
  const liveAdmission = useRef({
    captureManualAuthority,
    admitThenSend,
    submitDraft,
    placementPin,
  });
  useLayoutEffect(() => {
    liveAdmission.current = {
      captureManualAuthority,
      admitThenSend,
      submitDraft,
      placementPin,
    };
  }, [captureManualAuthority, admitThenSend, submitDraft, placementPin]);

  const sendWhileCreating = useCallback(
    (
      stage: StagedSandbox,
      original: ManualSendAuthority,
      early: () => boolean,
    ) => {
      const pressedSource = original.stagedSource ?? null;
      if (
        pressedSource !== null &&
        pressedSource.token !== null &&
        stagedSubmitAttempt.current === null
      )
        stagedIssueOwners.current.set(
          pressedSource.runtime,
          pressedSource.token,
        );
      const sourceId =
        currentDraftId.current ?? createdUnboundDraftIdRef.current;
      const content = editorRef.current?.getJSON();
      const sameContent = () =>
        content !== undefined &&
        jsonValuesEqual(content, editorRef.current?.getJSON());
      const hostId = noticePlacement.current.hostId;
      const sameDestination = () =>
        noticePlacement.current.hostId === hostId &&
        (findLandingDraft(sourceId)?.namedHostId ??
          liveAdmission.current.placementPin.readResolvedHostId()) === hostId;
      const held = () => sourceId !== null && landingDraftHeldBySend(sourceId);
      const pressedToolbar = toolbarStore.getState();
      const samePicks = () =>
        samePressedPicks(pressedToolbar, toolbarStore.getState());
      const sameDraft = () =>
        original.draftCurrent?.() === true &&
        signedInUserId() === original.accountId &&
        !writePressEnded(original.press);
      const unchanged = () =>
        sameContent() &&
        sameDestination() &&
        sameDraft() &&
        samePicks() &&
        // A second check reads the toolbar anew: an account that moved by
        // itself would go out on it.
        toolbarStore.getState().selection.profileId ===
          pressedToolbar.selection.profileId &&
        early() &&
        !held();
      const pressedAt = sandboxTimingNow();
      const attempt = (authority: ManualSendAuthority): CreatingAdmission => {
        const pass: CreatingAdmission = {
          authority,
          pressedAt,
          outcome: "intro",
          reports: () => creatingAdmission.current === pass && sameDraft(),
        };
        return pass;
      };
      let check = attempt(original);
      const run = (pass: CreatingAdmission, again: boolean) => {
        creatingAdmission.current = pass;
        const { authority } = pass;
        const current = () => {
          const valid =
            creatingAdmission.current === pass &&
            early() &&
            samePicks() &&
            authority.current();
          if (!valid && pass.outcome === "intro") pass.outcome = "changed";
          return valid;
        };
        return liveAdmission.current.admitThenSend(
          authority,
          () => {
            pass.outcome = "checking";
            // Either pass can wait for the owner before reading the
            // editor. A later edit needs a fresh Send.
            if (!sameContent() || (again && held())) return false;
            return liveAdmission.current.submitDraft({
              capturedToolbar: null,
              settled: null,
              current,
              scope: authority,
            });
          },
          null,
          current,
        );
      };
      // A promise chain, not try/finally: React Compiler skips a component
      // holding a `try` without a `catch`.
      const send = async (): Promise<boolean> => {
        let accepted = await run(check, false);
        if (
          !accepted &&
          check.outcome === "changed" &&
          creatingAdmission.current === check &&
          original.issueCurrent() &&
          unchanged()
        ) {
          check = attempt({
            ...liveAdmission.current.captureManualAuthority(true),
            answer: original.answer,
          });
          accepted = await run(check, true);
        }
        return accepted;
      };
      return withDraftSendCheck(stage, () =>
        send().finally(() => {
          if (creatingAdmission.current === check)
            creatingAdmission.current = null;
        }),
      );
    },
    [toolbarStore],
  );

  // After an uncertain transfer the stage may already be gone. The same
  // visible draft must not start a second send while the first owns it.
  const draftSendPending = useCallback(() => {
    if (landingSiblingPending(currentDraftId.current)) return true;
    const id = recoveringSource.current;
    if (id === null) return false;
    if (
      id === (currentDraftId.current ?? createdUnboundDraftIdRef.current) &&
      landingDraftHeldBySend(id)
    ) {
      showRecoveryNotice(id);
      return true;
    }
    recoveringSource.current = null;
    return false;
  }, [showRecoveryNotice]);

  /** Sends a press that goes on down the route its stage gives it. */
  const routeSend = useCallback(
    (
      call: LandingCallSubmission | undefined,
      authority: ManualSendAuthority,
      stage: StagedSandbox | null,
    ): boolean | Promise<boolean> => {
      if (stage === null)
        return resolvedHostId === null
          ? sendWithDeadline(null, true, authority, call)
          : sendBoundDraft(authority, call);
      if (stage.phase === "handoff")
        return sendWithDeadline(null, true, authority, call);
      const early = preparingDraft(stage)
        ? captureStagedSend(composerSurfaceKey, stage)
        : null;
      const pressed = () =>
        answeringRef.current === authority.answer &&
        authority.current() &&
        (early === null || early());
      const submit = () =>
        admitThenSend(
          authority,
          () => {
            const current = readStagedSandbox(composerSurfaceKey);
            return current === null || current.phase === "handoff"
              ? sendWithDeadline(null, true, authority, undefined)
              : submitDraft({
                  capturedToolbar: null,
                  settled: null,
                  current: pressed,
                  scope: authority,
                });
          },
          null,
          pressed,
        );
      if (early === null) return submit();
      if (startsCreatingCheck(stage))
        return sendWhileCreating(stage, authority, early);
      return withDraftSendCheck(stage, submit).then((accepted) => {
        if (
          !accepted &&
          !early() &&
          authority.draftCurrent?.() === true &&
          signedInUserId() === authority.accountId &&
          !capturedChatSendPending(
            readStagedSandbox(composerSurfaceKey),
            stagedOwnerId,
          )
        )
          report(authority, MESSAGE_NOT_SENT_NOTICE);
        return accepted;
      });
    },
    [
      report,
      stagedOwnerId,
      sendBoundDraft,
      sendWhileCreating,
      admitThenSend,
      composerSurfaceKey,
      resolvedHostId,
      sendWithDeadline,
      submitDraft,
    ],
  );

  const handleSubmit = useCallback<LandingSubmit>(
    (call, pressedAuthority) => {
      if (pressRef.current || !(call === undefined ? enabled : callAvailable))
        return false;
      if (draftSendPending()) return false;
      if (recoverOpening(call)) return false;
      if (stagedHandoffRetryBusy(composerSurfaceKey)) {
        if (call === undefined) toast.info("Retry is still in progress.");
        return false;
      }
      takeDraftStart();
      const authority = pressedAuthority ?? captureManualAuthority(true);
      const stage = readStagedSandbox(composerSurfaceKey);
      if (
        keepStagedAttempt(stagedSubmitAttempt.current, answeringRef.current, {
          lineage: selectedLineage(stage),
          creating: creatingAdmission.current !== null,
          placing: creatingAdmission.current?.outcome === "placing",
        })
      )
        return false;
      if (heldPick !== null) {
        const held = holdAccountPress(heldPick.hostId, authority, call, stage);
        return call === undefined ? false : held;
      }
      // A Call starts nothing on a staged sandbox, so it takes over nothing.
      if (call !== undefined && stage !== null && stage.phase !== "handoff")
        return false;
      const { authority: next, settle } = beginPress(authority, call, stage);
      const result = routeSend(call, next, stage);
      settleResult(result, settle);
      return result;
    },
    [
      enabled,
      callAvailable,
      heldPick,
      holdAccountPress,
      pressRef,
      draftSendPending,
      recoverOpening,
      beginPress,
      routeSend,
      captureManualAuthority,
      composerSurfaceKey,
      takeDraftStart,
    ],
  );

  useLayoutEffect(() => {
    const press = pressRef.current;
    if (!cancel || !press) return;
    const state = toolbarStore.getState();
    const { catalog, selection } = state;
    const readiness =
      press.call?.empty === true
        ? { captured: canCreateTask, confirmed: accountPressReady }
        : { captured: canSubmitCaptured, confirmed: canSubmit };
    const next = decideFirstSend(press, {
      intent: press.read(owner?.teamId),
      valid: Boolean(
        waitingPressCurrent(press) &&
        hostClient &&
        !placementTarget.namedHostDead &&
        activityEnabled &&
        !providerError &&
        readiness.captured,
      ),
      ready: defaultAccountReady,
      environment: providerEnvironment(guestProviders),
      settings: buildChatRunSettings(state),
      profile: confirmedGuestProfile(state, guestProviders),
      models:
        catalog.guestModelsAnswered === true &&
        catalogMatchesSelection(catalog, selection),
      harnesses: catalog.harnesses,
      confirmed:
        readiness.confirmed && confirmedDraftModel(state, resolvedHostId),
    });
    if (!next) return drop();
    if (!next.send) {
      pressRef.current = {
        ...press,
        profile: next.profile,
        environment: next.environment,
      };
      return;
    }
    clearWait();
    const dispatched = sendBoundDraft(
      {
        ...press,
        current: () =>
          press.current() &&
          shallow(buildChatRunSettings(toolbarStore.getState()), {
            ...press.settings,
            profileId: next.profile,
          }),
      },
      press.call,
    );
    reportLandingCallFailure(dispatched, press.call);
    if (typeof dispatched === "boolean") press.settle(dispatched);
    else
      void dispatched.then(press.settle, () => {
        press.settle(false);
      });
  });

  const handleCall = useCallback((): void => {
    const editor = editorRef.current;
    const driver = useVoiceSessionStore.getState().driver;
    if (stagedOwnerId === null || editor === null || !callAvailable) return;
    const empty = !contentIsSubmittable(editor.getJSON());
    const authority = captureManualAuthority(true);
    const picks = buildChatRunSettings(toolbarStore.getState());
    driver?.startLanding(stagedOwnerId, empty, (call) => {
      if (
        !authority.current() ||
        (empty &&
          !shallow(picks, buildChatRunSettings(toolbarStore.getState())))
      ) {
        call.opened(null);
        return;
      }
      reportLandingCallFailure(handleSubmit(call, authority), call);
    });
  }, [
    callAvailable,
    captureManualAuthority,
    handleSubmit,
    stagedOwnerId,
    toolbarStore,
  ]);

  // The toolbar and Call context keep the same handlers through unrelated
  // renders. A press still uses the values from the latest committed box.
  const toolbarActions = useRef({ call: handleCall });
  useLayoutEffect(() => {
    toolbarActions.current = { call: handleCall };
  }, [handleCall]);
  const pressCall = useCallback(() => toolbarActions.current.call(), []);
  const sendNotice = useRef<ComposerSendNotice | null>(null);
  // The tooltip mounts with the reason. Ask once after that render, and
  // never replay a refusal when switching back to this computer.
  const showWorktreeWait = useEffectEvent(() => {
    const refusal = actions.worktreeRefusal;
    if (!refusal) return;
    const hint =
      refusal.hostId === resolvedHostId &&
      refusal.draftId === draftId &&
      sendHint === WORKTREE_WAIT_HINT
        ? sendNotice.current
        : null;
    hint?.open();
    refusal.answered?.(hint !== null);
  });
  useLayoutEffect(() => {
    if (actions.worktreeRefusal) showWorktreeWait();
  }, [actions.worktreeRefusal]);
  const pressTask = useCallback(
    (source: "send" | "retry") => {
      if (sendHint !== null && hasSubmittableContent) {
        recoverSend();
        sendNotice.current?.open();
        return false;
      }
      return handleSubmit(
        undefined,
        source === "retry"
          ? { ...captureManualAuthority(true), taskRetry: true }
          : undefined,
      );
    },
    [
      sendHint,
      hasSubmittableContent,
      handleSubmit,
      recoverSend,
      captureManualAuthority,
    ],
  );

  const pressSend = useCallback(() => pressTask("send"), [pressTask]);

  useSendOnceReady({
    draftId,
    toolbarStore,
    ready: canSubmit,
    dictating,
    send: () => void handleSubmit(undefined, undefined),
  });

  useLayoutEffect(() => {
    if (runtime === null) return;
    const task = runtime.pendingTask;
    return task.registerRetry(() => {
      if (task.view.getState()?.hostId !== resolvedHostId) {
        toast.error("Switch back to the previous computer to retry.");
        return;
      }
      if (!canSubmit) {
        if (sendHint !== null && sendNotice.current) sendNotice.current.open();
        else toast.error(MESSAGE_NOT_SENT_NOTICE.message);
        return;
      }
      if (isMobile) phoneLandingPress(() => void pressTask("retry"));
      else void pressTask("retry");
    });
  }, [runtime, pressTask, canSubmit, resolvedHostId, isMobile, sendHint]);

  // A layout effect, so the staged handoff's effect (a passive one, declared
  // earlier) reads this render's submit, not the last one's. A send no host
  // here could take a task for is resubmitted on the sandbox; any other send
  // handed its message to its task (`startTaskOnStagedSandbox`).
  useLayoutEffect(() => {
    stagedSubmitRef.current = (retry, current, issueCurrent) => {
      const stage = readStagedSandbox(composerSurfaceKey);
      if (
        stage?.phase !== "handoff" ||
        !stage.sendTaken ||
        (stage.chatLaunch ?? null) !== stagedChatLaunch
      ) {
        return false;
      }
      if (stagedChatLaunch !== null && stagedModel === null) {
        return canRetryStagedModel ? "not-sent" : false;
      }
      if (stagedChatLaunch === null && !canSubmit) return false;
      const toolbar = stagedChatLaunchToolbar(
        stagedChatLaunch,
        stagedModel,
        stagedProfileId,
      );
      const captured = retry ?? captureManualAuthority(false);
      const issueSignIn = captured.press.signIn;
      const authority = {
        ...captured,
        freshStagedSend: false,
        current: () => current() && captured.current(),
        issueCurrent: () =>
          issueCurrent() && (issueSignIn === null || issueSignIn.isCurrent()),
      };
      return sendWithDeadline(toolbar, false, authority, undefined).then(
        (accepted): boolean | "stale" =>
          accepted || authority.current() ? accepted : "stale",
      );
    };
  }, [
    captureManualAuthority,
    canSubmit,
    canRetryStagedModel,
    composerSurfaceKey,
    stagedChatLaunch,
    stagedModel,
    stagedProfileId,
    sendWithDeadline,
  ]);

  const handleRemoveImage = useCallback(
    (id: string) => {
      if (mutationsDisabled) return;
      Analytics.getInstance().track(AnalyticsEvent.AttachmentRemoved, {
        kind: "image",
        surface: "draft",
      });
      editorRef.current?.removeImageAttachmentById(id);
    },
    [mutationsDisabled],
  );

  const replaceContent = useCallback((content: JsonContent) => {
    editorRef.current?.changeAttachments(content);
  }, []);

  const notices = (
    <>
      <NewBotNotice
        client={hostClient}
        hostId={resolvedHostId}
        harnessId={harnessId}
        pack={pack}
        onPackDismiss={dismissNotice}
        notice={notice.shown}
        onDismiss={notice.dismiss}
      />
      {recovery}
      <LandingTeamChatLine
        owner={owner}
        hostId={resolvedHostId}
        pending={actions.ownerReadPending}
      />
      {profileEligibility.disabled ? (
        <ProfileDisabledBanner
          profileLabel={profileEligibility.profileLabel}
          enablePending={profileEligibility.enablePending}
          onEnableProfile={profileEligibility.enableProfile}
          onChooseProfile={startPage.onChooseProfile}
        />
      ) : (
        <LandingReauthBanner
          gate={reauthGate}
          hostId={resolvedHostId}
          onContinueOnAmbient={() => commitProfileSelection(toolbarStore, null)}
        />
      )}
      {!profileEligibility.disabled &&
      !reauthGate.signedOut &&
      rateLimitPrompt.kind === "visible" ? (
        <ProfileRateLimitSwitchBanner
          key={rateLimitPrompt.warningKey}
          harnessId={harnessId}
          providerId={rateLimitPrompt.providerId}
          severity={rateLimitPrompt.severity}
          limitedFamilies={rateLimitPrompt.limitedFamilies}
          current={rateLimitPrompt.current}
          profiles={rateLimitPrompt.profiles}
          destinations={rateLimitPrompt.destinations}
          primaryTarget={rateLimitPrompt.primaryTarget}
          probeTarget={rateLimitPrompt.probeTarget}
          // The composer's resolved host (pin, else effective), matching
          // the `hostId` this surface hands `ComposerBody` below - so the
          // usage sidecar / R-key refresh reads the machine the turn will
          // actually run on.
          runTargetHostId={resolvedHostId}
          onSwitchProfile={onSwitchRateLimitedProfile}
          affectedChatCount={0}
          onSwitchProfileForTask={noopSwitchProfileForTask}
          onDismiss={rateLimitPrompt.dismiss}
        />
      ) : null}
    </>
  );
  const page = (
    <ComposerStagedSurfaceKeyProvider
      surfaceKey={composerSurfaceKey}
      sandboxPicker={sandboxPicker}
    >
      {prestart.connection}
      <LandingComposerPlace
        opening={startPage.opening}
        surfaceKey={composerSurfaceKey}
        isActive={activityEnabled}
        line={line}
        notices={notices}
      >
        <SurfaceActivityProvider active={!startPage.waiting}>
          <RunFolderContext value={runWorkingDirectory}>
            <ComposerBody
              draftId={draftId}
              pickerStore={pickerStore}
              editorRef={editorRef}
              toolbarStore={toolbarStore}
              chatEditorIsActive={startPage.composerActive}
              // Long prompts scroll inside the shared editor cap, min(50vh, 15rem).
              editorClassName={LANDING_COMPOSER_EDITOR_CLASSNAME}
              initialContent={initialContent}
              initialSelection={initialSelection}
              canSubmit={enabled}
              isSubmitting={isSubmitting}
              editorReadOnly={false}
              attachmentPending={attachmentPending}
              workspaceDisabledHint={sendHint}
              placeholder={null}
              turnStarting={false}
              settingsLocked={false}
              header={
                <NewTaskIdeas
                  boxHoldsAnything={boxHoldsAnything(runtimeState.content)}
                  editorBusy={mutationsDisabled}
                  onPick={pickIdea}
                />
              }
              toolbarLayout={isMobile ? "collapsed" : "full"}
              expansion={composerExpansion}
              topBanner={
                <LandingTopBanner
                  waiting={startPage.waiting}
                  line={stagedSend.line}
                  notices={notices}
                />
              }
              draftsControl={
                <ComposerDraftsControl
                  scope={{ surface: "landing", activeDraftId: draftId }}
                  hostId={resolvedHostId}
                  pickerStore={pickerStore}
                  editorRef={editorRef}
                  // The active editing surface owns Cmd+S in either mode.
                  active={startPage.composerActive}
                />
              }
              attachmentsStrip={
                <LandingComposerAttachmentStrip
                  content={runtimeState.content}
                  onRemoveImage={handleRemoveImage}
                  onReplaceContent={replaceContent}
                  locked={mutationsDisabled}
                  hostId={resolvedHostId}
                />
              }
              workspaceControls={props.workspaceControls(mutationsDisabled)}
              dictationControl={dictationControl}
              dictationPreparing={dictationPreparing}
              paste={paste}
              hasPastedImageBytes={hasLandingImageBytes}
              ingestPastedComposerImages={ingestPastedComposerImages}
              onEditorReady={handleEditorReady}
              // A staged sandbox can take the send before its host exists.
              hostId={resolvedHostId}
              terminalLoginSurface={terminalLoginSurface}
              onSubmit={pressSend}
              onDocumentChange={handleDocumentChange}
              onAuthoredDocumentChange={handleAuthoredDocumentChange}
              onSelectionChange={handleSelectionChange}
            />
          </RunFolderContext>
        </SurfaceActivityProvider>
        {sandboxChoice}
      </LandingComposerPlace>
    </ComposerStagedSurfaceKeyProvider>
  );
  return (
    <LandingCallScope
      draftId={stagedOwnerId}
      supported={callSupport !== "unsupported"}
      enabled={callAvailable}
      press={pressCall}
    >
      <CancelAccountWaitContext value={cancel}>
        <ComposerSendNoticeContext value={sendNotice}>
          <BlockedSendContext value={blockedSend}>
            <CurrentDraftTarget value={target}>{page}</CurrentDraftTarget>
          </BlockedSendContext>
        </ComposerSendNoticeContext>
      </CancelAccountWaitContext>
    </LandingCallScope>
  );
}

/** What stands above the box; above the chat's box while that is shown. */
function LandingTopBanner(props: {
  readonly waiting: boolean;
  readonly line: ReactNode;
  readonly notices: ReactNode;
}): ReactNode {
  if (props.waiting) return null;
  return (
    <>
      {props.line}
      {props.notices}
    </>
  );
}

/**
 * The sign-in banner over the landing composer while its gate refuses a send.
 * The banner reads the host it signs in on as a tab's; this composer has no
 * tab, so its placement stands in, and a move to another host remounts the
 * banner rather than carrying a sign-in across.
 */
function LandingReauthBanner(props: {
  readonly gate: ProviderReauthGate;
  readonly hostId: string | null;
  readonly onContinueOnAmbient: () => void;
}): ReactNode {
  const { gate, hostId } = props;
  if (gate.providerId === null || gate.reason === null || hostId === null) {
    return null;
  }
  return (
    <TabHostContext.Provider key={hostId} value={hostId}>
      <ProviderReauthBanner
        providerId={gate.providerId}
        state={gate.state}
        reason={gate.reason}
        profileId={gate.profileId}
        profileLabel={gate.profileLabel}
        epicId={null}
        viewTabId={null}
        onContinueOnAmbient={
          continueOnTerminalOffered(gate) ? props.onContinueOnAmbient : null
        }
      />
    </TabHostContext.Provider>
  );
}

function landingHostWait(
  placement: LandingComposerPlacement,
  starting: boolean,
  staged: boolean,
): string | null {
  if (placement.connecting && !staged)
    return `Connecting to ${placement.target.hostLabel}…`;
  return starting ? HOST_PROGRESS_IDLE_HEADING : null;
}

/**
 * Pair actionable blockers with hints so the disabled button explains why.
 * For ordinary sends after startup, show workspace issues first, then profile
 * or sign-in issues, ahead of pack progress so users can act during download.
 *
 * A staged sandbox ahead of its handoff drops the profile, sign-in and pack
 * gates: they are this host's, and the send runs again on the sandbox under
 * its own.
 *
 * Ahead of all of them, a Start page that opened before this machine's host
 * was ever ready (`HostReadinessController.startPageAwaitingHost`): nothing can be
 * sent until the host answers, and the reason is that it is starting, whatever
 * the reads the host has not answered yet would say.
 */
function resolveLandingSubmitBlock(args: {
  readonly hostWait: string | null;
  readonly workspaceDisabledHint: string | null;
  readonly signedOut: boolean;
  /** The gate refuses because the chosen account was removed: named as removed, never as a sign-in. */
  readonly profileMissing: boolean;
  readonly packPreparingHint: string | null;
  readonly packBlocked: boolean;
  readonly profileDisabled: boolean;
  readonly stagedAhead: boolean;
  readonly catalogue: ComposerHostNoticeState | null;
  readonly sendPending: boolean;
  readonly defaultAccountReady: boolean;
}): {
  readonly submitBlocked: boolean;
  readonly submitBlockedHint: string | null;
} {
  if (args.hostWait !== null) {
    return {
      submitBlocked: true,
      submitBlockedHint: args.hostWait,
    };
  }
  const stageHint = sandboxWaitHint(args.sendPending, args.catalogue);
  const accountHint = args.defaultAccountReady ? null : ACCOUNTS_LOADING_HINT;
  if (args.stagedAhead) {
    const hint = args.workspaceDisabledHint ?? stageHint ?? accountHint;
    return { submitBlocked: hint !== null, submitBlockedHint: hint };
  }
  let reasonHint = args.packPreparingHint;
  if (args.profileDisabled) {
    reasonHint = PROFILE_DISABLED_HINT;
  } else if (args.profileMissing) {
    reasonHint = MISSING_PROFILE_MESSAGE;
  } else if (args.signedOut) {
    reasonHint = SIGNED_OUT_SEND_HINT;
  }
  return {
    submitBlocked:
      stageHint !== null ||
      !args.defaultAccountReady ||
      args.profileDisabled ||
      args.signedOut ||
      args.packBlocked,
    submitBlockedHint:
      stageHint ?? args.workspaceDisabledHint ?? reasonHint ?? accountHint,
  };
}

function sandboxWaitHint(
  pending: boolean,
  catalogue: ComposerHostNoticeState | null,
) {
  return pending ? "Sending to the sandbox…" : (catalogue?.message ?? null);
}

function landingSendHint(input: {
  readonly submitBlockedHint: string | null;
  readonly draftWait: string | null;
  readonly modelSlug: string;
  readonly staged: boolean;
  readonly holdingAccount: boolean;
  readonly attachmentPending: boolean;
  readonly enabled: boolean;
  readonly hasSubmittableContent: boolean;
  readonly isSubmitting: boolean;
}): string | null {
  if (input.submitBlockedHint !== null) return input.submitBlockedHint;
  if (input.draftWait !== null) return input.draftWait;
  if (
    !input.staged &&
    !input.holdingAccount &&
    composerModelUnresolved(input.modelSlug)
  )
    return "Loading models…";
  if (input.attachmentPending) return "Preparing attachments…";
  if (!input.enabled && input.hasSubmittableContent && !input.isSubmitting)
    return MESSAGE_NOT_SENT_NOTICE.message;
  return null;
}

function noopSwitchProfileForTask(): void {}

/**
 * What a setup draft's send carries, so the draft a given-back message
 * returns to is the same setup draft: its fix file, offer and sandbox.
 */
function landingDraftSetupFields(
  draftId: string | null,
): Pick<
  LandingDraftTab,
  "sandboxSetupFixFile" | "sandboxSetupOrigin" | "sandboxSetupStage"
> {
  const draft = useLandingDraftStore
    .getState()
    .drafts.find((entry) => entry.id === draftId);
  return {
    ...(draft?.sandboxSetupFixFile === undefined
      ? {}
      : { sandboxSetupFixFile: draft.sandboxSetupFixFile }),
    ...(draft?.sandboxSetupOrigin === undefined
      ? {}
      : { sandboxSetupOrigin: draft.sandboxSetupOrigin }),
    ...(draft?.sandboxSetupStage === undefined
      ? {}
      : { sandboxSetupStage: draft.sandboxSetupStage }),
  };
}

/**
 * Exported for its test only. The byte source below is the whole subject of
 * that test, and a test that rebuilt this composition itself would keep passing
 * after someone put the local-only fetcher back - which is the regression it
 * exists to catch.
 */
export function LandingComposerAttachmentStrip(props: {
  readonly locked: boolean;
  readonly content: JsonContent;
  readonly onRemoveImage: (id: string) => void;
  readonly onReplaceContent: (content: JsonContent) => void;
  readonly hostId: string | null;
}): ReactNode {
  const { visible } = useTabSurfaceActivity();
  // Local reads alone can exhaust four attempts (1.75 s of backoff) before
  // cloud recovery finishes, leaving the image unavailable until remount.
  // Fetch through the draft so the chip itself can request cloud bytes.
  // Keep the local fallback's throw so poisoned entries still retry.
  const fetcher = useDraftFirstImageFetcher(
    useLandingImageFetcher(),
    props.hostId,
  );
  // The tab host can retain this composer after hiding its surface. Drop the
  // image leases so only visible consumers keep a shared fetch foreground.
  if (!visible) return null;
  return (
    <AttachmentStrip
      content={props.content}
      onRemoveImage={props.onRemoveImage}
      onReplaceContent={props.onReplaceContent}
      locked={props.locked}
      fetcher={fetcher}
      sessionObjectUrl={sessionObjectUrl}
      comments={null}
    />
  );
}

function markerField(intro: LandingDraftIntro | null): {
  readonly intro?: LandingDraftIntro;
} {
  return intro === null ? {} : { intro };
}

/**
 * Whether the box holds anything at all - spaces and line breaks included -
 * as the editor's own emptiness reads it: blank is one empty paragraph.
 */
function boxHoldsAnything(content: JsonContent): boolean {
  const blocks = content.content ?? [];
  if (blocks.length === 0) return false;
  if (blocks.length > 1) return true;
  const [only] = blocks;
  return only.type !== "paragraph" || (only.content ?? []).length > 0;
}

function sandboxAtPress(
  staged: StagedSandbox,
  bound: string | null,
  created: string | null,
) {
  const draftId = bound ?? created;
  const preview = currentDraftPreview(draftId);
  const metadata = useAuthStore.getState().contextMetadata;
  const directory = metadata?.directory;
  const needsQuote =
    directory &&
    (staged.target.kind === "new" ||
      directory.owners.some((owner) => owner.total > 1));
  return {
    draftId,
    fields:
      staged.target.kind === "new" && preview
        ? { sandboxPreview: preview }
        : {},
    current: () => {
      const latest = useAuthStore.getState().contextMetadata;
      if (
        metadata?.directoryIncomplete ||
        latest?.directoryIncomplete ||
        directory !== latest?.directory ||
        currentDraftPreview(draftId) !== preview
      )
        return false;
      if (!preview) return !needsQuote;
      return (
        staged.target.kind !== "new" || canStartQuotedSandbox(staged, preview)
      );
    },
  };
}
