import { ImageAttachmentWarning } from "./image-attachment-warning";
import type { ShowTabBlocked } from "./use-draft-handover";
import { ChatModelContext } from "@/components/chat/chat-model-label";
import { useUnconfirmedDraft } from "@/hooks/chats/reconnect-draft-notice";
import type { DesktopDraftAttempt } from "@/lib/persist/landing-sends-port";
import { useHoldChatPaint } from "@/components/chat/chat-first-paint";
import { PROFILE_DISABLED_HINT } from "@/components/providers/provider-profile-model";
import { recordComposerTransaction } from "@/stores/composer/composer-draft-store";
import {
  heldComposerDraft,
  holdComposerDraft,
  useHeldComposerFact,
} from "@/stores/composer/held-composer-draft";
import { useHostMethodSchemaVersion } from "@/hooks/host/use-host-supports-method";
import {
  settingsFromDerived,
  withoutDefaultAccount,
  type ComposerToolbarStore,
} from "@/stores/composer/composer-toolbar-store";
import { readStagedWorktreeIntent } from "@/stores/worktree/worktree-intent-staging-store";
import {
  prestartCatalogReady,
  useChatComposerPrestart,
} from "@/components/chat/composer/use-chat-composer-prestart";
import { useCourierChatSkin } from "@/components/courier/use-courier-chat";
import { ComposerCallContext } from "@/components/layout/voice/composer-call-context";
import type { CallTarget } from "@/stores/voice/voice-session-store";
import { useReadingWidthStyle } from "@/lib/layout-overrides";
import {
  memo,
  use,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type DragEvent,
  type HTMLAttributes,
  type ReactNode,
  type RefObject,
} from "react";
import {
  ACCOUNTS_LOADING_HINT,
  useSignedOutTerminalDefaultAccount,
} from "@/hooks/providers/use-signed-out-terminal-default-account";
import { useStore } from "zustand";
import { toast } from "sonner";
import { guardComposerEnter } from "./editor/extensions/chat-list-keymap";
import type { ProviderTerminalLoginSurface } from "@/lib/providers/provider-terminal-login-surface";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import { normalizeComposerContentWithSelection } from "@/lib/composer/composer-content-normalizer";
import { hasPendingDictation } from "@/hooks/composer/use-send-once-ready";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  GuiHarnessId,
  HostRpcRegistry,
} from "@traycer/protocol/host/index";
import type {
  ChatActiveTurn,
  ChatQueueDeliveryPolicy,
  ChatRunSettings,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { ProviderId } from "@traycer/protocol/host/provider-schemas";
import { useTileChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind-context";

import {
  composerAttachmentsHoldSend,
  useComposerFileRoute,
  useComposerHashPaste,
} from "@/hooks/composer/use-composer-paste";
import { useTypedPathsReach } from "@/hooks/composer/use-typed-paths-reach";
import { contentIsSubmittable } from "@/lib/composer/composer-content";
import { settleFileNodeInContent } from "@/lib/composer/file-attachments";
import type { SuppliedFiles } from "@/lib/composer/message-files";
import type { FileNodeSettle } from "@/lib/composer/file-attachment-upload";
import {
  EMPTY_COMPOSER_DRAFT,
  readComposerDraftSnapshot,
  selectComposerDraft,
  composerDraftRowIsForeign,
  useComposerDraftStore,
  type DraftSelection,
} from "@/stores/composer/composer-draft-store";
import { useDraftsPutFileBlob } from "@/hooks/drafts/use-drafts-put-file-blob-mutation";
import { useComposerPendingImageIngest } from "@/hooks/composer/use-composer-pending-image-ingest";
import { useComposerDictation } from "@/hooks/composer/use-composer-dictation";
import { useWorkspaceMentionRoots } from "@/hooks/composer/use-workspace-mention-roots";
import { useRunnerHost } from "@/providers/use-runner-host";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { useRegisteredEpicTitle } from "@/lib/epic-selectors";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import { ComposerShell } from "@/components/home/composer/composer-shell";
import {
  useIntroChoiceSubmit,
  type IntroSendGate,
} from "@/components/task-bots/intro-choices";
import { composerModelUnresolved } from "@/lib/chats/composer-send-gates";
import { ComposerWorkspaceRow } from "@/components/home/composer/composer-workspace-mode-row";
import type { ModelOption } from "@/components/home/data/landing-options";
import { useComposerToolbarStore } from "@/components/home/hooks/use-composer-toolbar-store";
import {
  buildChatRunSettings,
  toolbarSeedKey,
  selectedModelRejectsImageAttachments,
} from "@/lib/composer/chat-run-settings";
import type { KeptAgent } from "@/stores/composer/kept-picks-store";
import {
  authoritativeOrFallbackSeedSource,
  type ComposerSeedSource,
} from "@/lib/composer/composer-seed-source";
import {
  workspaceComposerCanStart,
  type WorkspaceComposerAvailability,
} from "@/lib/composer/workspace-composer-availability";
import type { ChatLowerSurfaceTopSpacing } from "@/components/chat/chat-pinned-stack";
import { SteerSettingsConflictDialog } from "@/components/chat/segments/steer-settings-conflict-dialog";
import { useSettingsStore } from "@/stores/settings/settings-store";
import {
  steerHintIsActive,
  type ChatComposerSubmitSource,
} from "@/lib/chats/resolve-steer-submit";
import { resolveComposerTopBannerKind } from "./chat-composer-top-banner";
import { COMPOSER_COLUMN_CLASS, composerFrame } from "./composer-frame";
import { ChatComposerFallbackBanners } from "@/components/chat/fallback/chat-composer-fallback-banners";
import {
  fallbackComposerCardVisible,
  type ChatProviderFallbackState,
} from "@/components/chat/fallback/fallback-state";
import { useComposerRateLimitAdvisory } from "@/components/chat/fallback/use-settled-routing-card-offers-switch";
import { useHeldPaneFocused } from "@/components/epic-tabs/pane-visibility-context";
import {
  SurfacePresenceContext,
  useSurfacePresence,
} from "@/components/epic-tabs/surface-presence";
import { ListsAskedApartContext } from "@/components/home/composer/surface-activity-context-internal";
import { useTabBodySelected } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { chatTileCatalogActivity } from "@/components/epic-canvas/renderers/chat-tile-surface-activity";
import type { ChatAccessWait } from "@/stores/chats/chat-access-wait";
import type { ChatSendRestore } from "@/stores/chats/chat-session-store";
import type { Attachment } from "@/lib/composer/types";
import { ComposerFocusLayoutContext } from "@/components/home/composer/composer-focus-layout-context";
import { ComposerTopJoinContext } from "@/components/home/composer/composer-top-join-context";
import {
  KEYBOARD_FOCUS_OWNER_PROPS,
  useShortKeyboardViewport,
} from "@/hooks/ui/use-keyboard-focus-layout";
import { cn } from "@/lib/utils";
import { useTabHostClient } from "@/hooks/host/use-tab-host-client";
import { useTabHostId } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { useRestingSandboxAgentGate } from "@/hooks/sandboxes/use-sandbox-agent-gate";
import { useBoundSandboxRemedies } from "@/hooks/sandboxes/use-bound-sandbox-remedies";
import type { ChatSandboxStart } from "@/hooks/sandboxes/use-chat-sandbox-start";
import type { SandboxAgentRemedies } from "@/lib/sandboxes/sandbox-agent-refusal";
import type { ChatBoxSandbox } from "@/lib/sandboxes/chat-sandbox-state";
import { AsleepSandboxContext } from "@/lib/host/asleep-sandbox-context";
import { useRemoteSessionPollReadiness } from "@/hooks/agent/use-host-reachability";
import { useChatFilesHost } from "@/hooks/sandboxes/use-chat-files-host";
import { useSandboxUploadGate } from "@/hooks/sandboxes/use-sandbox-upload-gate";
import { useFileSendHold } from "./use-file-send-hold";
import {
  hasLandingImageBytes,
  landingImageWithheld,
} from "@/lib/composer/landing-image-store";

import type { ComposerPromptEditorHandle } from "./composer-prompt-editor";
import { ChatComposerAttachmentsStrip } from "./chat-composer-attachments-strip";
import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import { takeComposerFocusHandover } from "@/lib/composer/composer-focus-handover";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import type { OpeningChatDraft } from "@/lib/composer/opening-chat-draft";
import { QUEUE_EDIT_STEER_OFF_NOTE } from "./queue-edit-draft-pill";
import { QUEUE_EDIT_FOLDERS_READ_ONLY_NOTE } from "@/components/home/host-workspace-selector/workspace-run-item";
import { ChatComposerEditorSlot } from "./chat-composer-editor-slot";
import {
  ComposerStartupTextContext,
  ComposerStartupTileContext,
  type ComposerStartupText,
} from "./composer-startup-text-context";
import { FileUploadResumeContext } from "./file-upload-resume-context";
import {
  takeStartupKeys,
  hasStartupText,
  drainStartupKeys,
  observeStartupDelivery,
  rejectLocalStartupTarget,
  subscribeStartupEditors,
  startupEditorBlocked,
} from "@/lib/composer/startup-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  ComposerSendNoticeContext,
  type ComposerSendNotice,
} from "@/components/home/composer/composer-send-notice-context";
import { ChatComposerListReads } from "./chat-composer-list-reads";
import { ChatComposerToolbarSlot } from "./chat-composer-toolbar-slot";
import { ComposerTileIdProvider } from "@/components/home/composer/composer-tile-context";
import {
  RunFolderContext,
  type RunFolder,
} from "@/components/home/composer/run-folder-context";
import {
  createComposerPickerStore,
  type ComposerPickerStore,
} from "./picker/composer-picker-store";
import { TextOnlyBoxContext } from "./text-only-box-context";
import {
  useTextOnlyAllowList,
  type TextOnlyAllowListProps,
} from "./text-only-allow-list";
import { ChatComposerBannerPortalContext } from "./chat-composer-banner-portal-context";
import { ModelStandInNotice } from "@/components/chat/composer/model-stand-in-notice";
import {
  ComposerHostNotice,
  type ComposerHostNoticeState,
} from "@/components/home/composer/composer-host-notice";
import { ProviderReauthBanner } from "./provider-reauth-banner";
import { ProfileRateLimitSwitchBanner } from "./profile-rate-limit-switch-banner";
import { ProfileDisabledBanner } from "./profile-disabled-banner";
import {
  useProfileEligibilityGate,
  type ProfileEligibilityGate,
} from "./use-profile-eligibility-gate";
import { ChatComposerBannerPortal } from "./chat-composer-banner-portal";
import { useChatComposerDraft } from "./use-chat-composer-draft";
import { useComposerReingestOnReplacement } from "./use-composer-reingest-on-replacement";
import {
  useChatComposerSubmit,
  type ChatComposerSideChatInput,
  type ComposerFilesSupply,
} from "./use-chat-composer-submit";
import { NO_LOCAL_SLASH_COMMANDS } from "@/hooks/composer/use-slash-commands";
import {
  ChatOpencodeLineContext,
  useChatOpencodeLine,
} from "@/hooks/harnesses/chat-opencode-line-context";
import {
  sideChatSlashCommands,
  startsSidePrompt,
} from "@/lib/chats/side-chat-command";
import { MISSING_PROFILE_MESSAGE } from "@traycer-clients/shared/host-transport/profile-lifecycle-rejection";
import {
  continueOnTerminalOffered,
  useProviderReauthGate,
  type ProviderReauthGate,
  type ProviderReauthReason,
} from "./use-provider-reauth-gate";
import {
  useAgentPackGate,
  type ComposerPackGate,
} from "@/components/home/hooks/use-composer-pack-gate";
import { traycerAccountHint } from "@/lib/traycer-accounts/traycer-account-hint";
import { NewBotNotice } from "@/components/epic-canvas/sidebar/new-bot-pack-failure";
import { useProfileRateLimitSwitchPrompt } from "./use-profile-rate-limit-switch-prompt";
import { useRefreshProvidersListOnTurn } from "@/hooks/providers/use-refresh-providers-list-on-turn";
import { useChatAgentSkillsScope } from "@/hooks/harnesses/use-agent-skills-query";
import { ComposerPickerItems } from "./picker/composer-picker-items";
import { commitProfileSelection } from "@/stores/composer/commit-selection";
import { useTaskProfileRateLimitSwitch } from "./use-task-profile-rate-limit-switch";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import { recordFocusedChat } from "@/stores/chat/last-focused-chat-store";
import { ComposerAttachmentDropZone } from "./composer-attachment-drop-zone";
import { useComposerDropScopeTarget } from "./composer-drop-scope";
import { toggleActiveModelPicker } from "@/lib/commands/active-model-picker-registry";
import { useFirstTaskGuideStore } from "@/stores/onboarding/first-task-guide-store";

import { FirstTaskChatGuide } from "@/components/onboarding/first-task-guide";

// The composer's Cmd/Ctrl+Enter steer confirms only a settings change; the
// host turns every other cause into a labeled next-turn send.
const SETTINGS_RESTART_REASONS = ["settings"] as const;

// Re-exported beside `ChatComposerSubmitInput` so a caller wiring both
// handlers imports them from one place.
export type { ChatComposerSideChatInput };

export interface QueueEditBox {
  readonly changedOrPending: () => boolean;
  readonly focus: () => void;
}

export interface ChatComposerProps {
  readonly queueEditBoxRef?: RefObject<QueueEditBox | null> | undefined;
  readonly taskId: string;
  /**
   * When true, this composer is the tile currently active inside
   * the epic canvas; it registers with the focused-composer-
   * controls registry so the command palette dispatches against
   * it. Otherwise registration is suppressed. Callers that never
   * render in a multi-tile context (e.g. a mobile standalone chat
   * view) should pass `true`.
   */
  readonly isActive: boolean;
  /**
   * The caller's "this surface may not dispatch against this chat" flag, and
   * therefore the chat's ACT CAPABILITY as this composer sees it: the only
   * mount (`chat-tile-lower-surfaces.tsx`) passes `!access.canAct`, which folds
   * role, chat-stream connection and sign-in exactly as the session store's
   * `canSendAction` does for the stream-side hold/release lease.
   *
   * It is read as that capability, not only as a button state — the
   * provider-fallback controls below gate on it (`fallbackControlsCanAct`). A
   * caller that sets this for a reason OTHER than the chat's act capability
   * would silence those controls too; block send from inside the composer
   * instead, the way the profile/reauth/pack gates do.
   */
  readonly sendDisabled: boolean | undefined;
  /**
   * Why `sendDisabled` is true, shown as the send button's hover/focus
   * tooltip (e.g. "Reconnecting to the host…"). Without it a blocked send
   * button is silently grey and reads as broken. `null`/absent when
   * `sendDisabled` is false or the caller has no reason to give.
   */
  readonly sendDisabledHint: string | null | undefined;
  /**
   * Where a send refused from the box, by Enter, says `sendDisabledHint`: in a
   * toast, or on Send's own tooltip, which a tap on Send then opens too.
   */
  readonly sendDisabledNotice: "toast" | "tooltip";
  /** The confirmed host-bound dock is inert while the task changes hosts. */
  readonly inertForHostChange?: boolean;
  readonly openingDraft?: OpeningChatDraft | undefined;
  readonly startupInputAllowed?: boolean;
  /**
   * The chat's host still asks whether the reader may open it. The box is drawn
   * as it will be and takes text, which stays on this device; Send is off, and
   * typing starts nothing until the answer is in.
   */
  readonly awaitsAccess?: ChatAccessWait | undefined;
  readonly mentionRoots: ReadonlyArray<string> | null;
  /**
   * The folder alias routes are read in for this chat's next run, or `null` when
   * it cannot be known before the send (see
   * `runDirectoryFromWorktreeBindingAndIntent`).
   */
  readonly runWorkingDirectory: string | null;
  readonly fallbackToGlobalMentionRoots: boolean;
  /** The task this chat is in. Its draft is kept under this task and chat. */
  readonly currentEpicId: string;
  /**
   * The view tab this composer is rendered in. Used only by the provider
   * re-auth banner's terminal sign-in, which must open the host-created
   * terminal as a tile in ITS OWN view - in a split view each pane renders
   * its own banner, and the app-wide active view is the wrong answer for at
   * least one of them. `null` where the composer is not inside an epic view
   * (the home composer), which is also where terminal sign-in is not offered.
   */
  readonly viewTabId: string | null;
  readonly previewSettings?: boolean;
  readonly settingsSeed: ChatRunSettings | null;
  readonly fallbackSettingsSeed: ChatRunSettings | null;
  readonly defaultsSignedOutAccount?: boolean;
  /**
   * This chat's provider-fallback surfaces (the grace card and the switch-back
   * offer). Unrelated to `fallbackSettingsSeed` above, which is "the settings to
   * use when there is no seed" - see `ChatProviderFallbackState` for why the
   * longer name is used everywhere this is threaded.
   */
  readonly providerFallback: ChatProviderFallbackState;
  /**
   * `true`: sent, the composer clears. `false`: refused, the text stays. A
   * promise: the tile asks the person first and settles the same way.
   */
  readonly onSubmitMessage:
    | ((input: ChatComposerSubmitInput) => boolean | Promise<boolean>)
    | null;
  /**
   * Handles a prompt that leads with `/btw` / `/side`
   * (`lib/chats/side-chat-command.ts`): fork this chat and ask the remainder
   * there. Also what makes the two names appear in this composer's `/` picker.
   * `null` where no chat exists to fork - the command is then not offered, and
   * a typed one is sent like any other text.
   */
  readonly onSideChat:
    | ((input: ChatComposerSideChatInput) => boolean | Promise<boolean>)
    | null;
  readonly onSettingsChange:
    | ((
        settings: ChatRunSettings,
        accountChosen: boolean,
        fallbackSettings: ChatRunSettings | null,
      ) => void)
    | null;
  readonly keptPicks?: ChatComposerKeptPicks;
  readonly activeTurnStatus: ChatActiveTurn["status"] | null;
  /**
   * Whether the running turn's harness supports same-turn steering, projected
   * from the host `activeTurn.sameTurnSteeringSupported` capability. A stable
   * boolean (changes only when the turn's harness changes), so it never churns
   * the memoized composer per streamed token. Gates the Cmd+Enter steer
   * behavior and the discovery hints (decisions 5, 8, 9).
   */
  readonly steerCapable: boolean;
  /**
   * Whether the tab's negotiated `chat.subscribe` protocol version understands
   * `after_safe_point` (host handshake minor >= 5). `false` degrades `Mod-Enter`
   * to plain-Enter queueing so a new renderer never steers a released <=1.4 host
   * that predates same-turn steering.
   */
  readonly steerProtocolSupported: boolean;
  /**
   * Whether this chat's negotiated `chat.subscribe` line can carry
   * `permissionMode: "auto"` (`@1.13`), or `null` while the session cannot
   * say. Threaded to the toolbar exactly as `steerProtocolSupported` is: both
   * are facts about THIS session's line that no host-wide read can answer.
   */
  readonly autoPermissionModeProtocolSupported: boolean | null;
  readonly ultracodeProtocolSupported: boolean;
  /**
   * Whether this chat's OWN live stream can materialize a hash-only draft image
   * at send (`chat.subscribe` 1.12 capability). Gates the hash-only send:
   * a bare hash on a stream that cannot resolve it is a refusal the user has to
   * read, so the flag is the chat's own, never an app-wide one.
   */
  readonly getDraftBlobBridgeSupported: () => boolean;
  readonly supplyFiles: ComposerFilesSupply;
  readonly getQueuedSteerRestartConfirmationSupported?: () => boolean;
  /** Reads the live session: a steer with other settings ends the turn. */
  readonly getSteerWithOtherSettingsEndsTurn?: () => boolean;
  /**
   * Reads the live active turn at submit time (not a reactive prop) so the
   * settings-drift comparison for a Cmd+Enter steer never re-creates the submit
   * callback per streamed token - mirrors `steerQueuedItemNow`'s live read.
   */
  readonly getActiveTurnForSteer: () => ChatActiveTurn | null;
  readonly editingQueueItemId: string | null;
  readonly onCancelQueueEdit: (() => void) | null;
  /**
   * Whether saving the queued message being edited changes its folders. Such a
   * message cannot join the running turn, so its save-and-steer only saves and
   * the editing pill says so.
   */
  readonly queueEditChangesWorkspace?: boolean;
  /**
   * The edit changes the folders and the chat's host can no longer take them,
   * so saving is refused; the pill says why. Cancelling the edit discards them.
   */
  readonly queueEditFoldersBlocked?: boolean;
  readonly hasPendingApprovals: boolean;
  readonly stopsOpening?: boolean;
  /** The opening box saves follow-ups locally until its first turn stops. */
  readonly queueWhileStopping?: boolean | undefined;
  readonly stopDisabled: boolean;
  readonly onStopTurn: (() => void) | null;
  /**
   * The workspace-controls cluster (Location / Mode+branch / Environment chips,
   * plus any trailing chip like context usage) rendered below the input. The
   * caller - typically the chat tile - owns each chip's binding source so this
   * prop stays presentation-only. `null` renders no row.
   */
  readonly workspaceControls: ReactNode | null;
  /** Availability of the workspace backing this chat turn. */
  readonly workspaceAvailability: WorkspaceComposerAvailability;
  readonly topSpacing: ChatLowerSurfaceTopSpacing;
  /**
   * Optional element rendered directly above the composer input box (within
   * the same reading column). Used by the chat tile for the
   * accumulated-changes tab, which connects to the composer's top edge.
   * `null` renders nothing.
   */
  readonly topSlot: ReactNode | null;
  /** Why nobody sends from this box now because of its sandbox. */
  readonly sandboxSendRefusal?: string | null;
  /** Lets transcript actions report a blocked send at this tile's message box. */
  readonly tabBlockedRef?: RefObject<ShowTabBlocked | null>;
  /** Starts the resting sandbox with no message to hold. */
  readonly onStartSandbox?: ChatSandboxStart["start"];
  /**
   * The sandbox this chat is bound to, while it rests and the next message
   * wakes it, or while it is on its way and nobody sends; `null` otherwise.
   * The tab's host is not where that send runs: it
   * serves the chat's published copy, or - a tab opened while the sandbox was
   * awake - it is the resting sandbox itself, which answers nothing. So the
   * run gates and the toolbar's pick answer for the sandbox.
   */
  readonly restingSandbox: ChatBoxSandbox | null;
}

/** The picks made in this box before the chat's own host could take them. */
export interface ChatComposerKeptPicks {
  readonly onExplicitPick: (
    pick: Partial<ChatRunSettings>,
    settings: ChatRunSettings,
    waitsForModels: boolean,
  ) => void;
  /** An agent to pick again in this box as if by the person, or `null`. */
  readonly repick: KeptAgent | null;
}

export interface ChatComposerSubmitInput {
  /** A folder question can delay dispatch beyond this editor's lifetime. */
  readonly queueEdit?: {
    readonly current: () => boolean;
    readonly clear: () => void;
  };
  readonly submittedAt?: number;
  readonly desktopAttempt?: DesktopDraftAttempt;
  readonly onTabBlocked?: (
    subscribe: (clear: () => void) => () => void,
  ) => void;
  readonly content: JsonContent;
  /** The files the chat's computer was given; none for a message to be held. */
  readonly files: SuppliedFiles;
  readonly contentText: string;
  readonly attachments: ReadonlyArray<Attachment>;
  readonly settings: ChatRunSettings;
  readonly deliveryPolicy: ChatQueueDeliveryPolicy;
  /**
   * Editor document without submit-only crop atoms, plus the annotation cards
   * that left with the send.
   */
  readonly restore: ChatSendRestore;
  /** Take the displayed desktop draft only once the reconnect queue admits it. */
  readonly parkReconnectDraft?: (
    message: ChatComposerSubmitInput,
  ) => ChatComposerSubmitInput | null;
  /**
   * True only when the person confirmed ending the running turn in the
   * composer's settings dialog. A queue edit's steer passes it on as its
   * restart confirmation; a settings difference alone never stands for one.
   */
  readonly restartConfirmed: boolean;
}

/** Kept out of `ChatComposerImpl` so its complexity stays inside the lint cap. */
function composerAttachmentPending(
  pastePending: boolean,
  annotationPreparationPending: boolean,
): boolean {
  return pastePending || annotationPreparationPending;
}

function ProfileDisabledRecovery(props: {
  readonly eligibility: ProfileEligibilityGate;
  readonly onChooseProfile: () => void;
}): ReactNode {
  if (!props.eligibility.disabled) return null;
  return (
    <ProfileDisabledBanner
      profileLabel={props.eligibility.profileLabel}
      enablePending={props.eligibility.enablePending}
      onEnableProfile={props.eligibility.enableProfile}
      onChooseProfile={props.onChooseProfile}
    />
  );
}

/**
 * Whether the picked agent can run on the tab's host, for Send's block.
 *
 * The managed-pack gate is scoped to the TAB's host - a tab bound to another
 * host must gate on that host's packs, never the app-wide default's. Same
 * shape as the reauth gate: block send and say why, so a doomed turn can't
 * start. The host resolver still refuses independently; this is the UX half.
 *
 * A resting sandbox's chat reads no host: `hostClient` is `null` for it (see
 * `runHostClient`), and what the client last read of that sandbox's own
 * switch decides. `refusal` is that notice, while no pack hint outranks it.
 */
function useAgentRunGate(input: {
  readonly packGate: ComposerPackGate;
  readonly harnessId: GuiHarnessId | null;
  readonly restingSandbox: ChatBoxSandbox | null;
  readonly remedies: SandboxAgentRemedies;
}): {
  readonly hint: string | null;
  readonly blocked: boolean;
  readonly refusal: ComposerHostNoticeState | null;
} {
  const { packGate, harnessId, remedies } = input;
  const restingHostId = input.restingSandbox?.sandbox.hostId ?? null;

  const restingAgentGate = useRestingSandboxAgentGate({
    ...remedies,
    resting: restingHostId !== null,
    hostId: restingHostId,
    harnessId,
  });
  return {
    hint: packGate.hint ?? restingAgentGate.hint,
    blocked: packGate.blocked || restingAgentGate.blocked,
    refusal: packGate.hint === null ? restingAgentGate.notice : null,
  };
}

function useChatComposerProviderGates(input: {
  readonly packGate: ComposerPackGate;
  readonly hostClient: HostClient<HostRpcRegistry> | null;
  readonly hostId: string;
  readonly harnessId: GuiHarnessId;
  readonly profileId: string | null;
  readonly selectedModel: ModelOption | null;
  readonly workingDirectory: string | null;
  readonly focused: boolean;
  readonly seedApplied: boolean;
  readonly preview: ChatRunSettings | null | undefined;
  readonly seedKind: ComposerSeedSource["kind"];
  readonly restingSandbox: ChatBoxSandbox | null;
  readonly remedies: SandboxAgentRemedies;
}) {
  const { hostId, harnessId, profileId, restingSandbox } = input;
  // During a restore the toolbar can still contain account defaults. Those
  // defaults must not select a provider notice or start a provider read.
  const active = input.focused;
  const client = input.hostClient;
  const { preview } = input;
  // A picker default is actionable in a new chat. During a move only
  // the chat's own provider and account can give a sign-in verdict.
  const knownSelection =
    preview === undefined ||
    (preview?.harnessId === harnessId && preview.profileId === profileId);
  const reauthGate = useProviderReauthGate(
    harnessId,
    profileId,
    active && input.seedApplied && knownSelection && restingSandbox === null,
    input.seedKind,
  );
  const eligibility = useProfileEligibilityGate(
    client,
    harnessId,
    profileId,
    active,
  );
  const agentRunGate = useAgentRunGate({
    packGate: input.packGate,
    harnessId,
    restingSandbox,
    remedies: input.remedies,
  });
  // The switch prompt only advises about a limit on the selected model.
  const rateLimitPrompt = useProfileRateLimitSwitchPrompt({
    harnessId,
    profileId,
    selectedModel: input.selectedModel,
    workingDirectory: input.workingDirectory,
    active,
    hostId,
    client,
  });
  // Keep the providers list current when a turn reports a changed limit.
  const refresh = focusedProviderRefreshInputs(active, harnessId, hostId);
  useRefreshProvidersListOnTurn(refresh.harnessId, refresh.hostId);
  return {
    reauthGate,
    profileEligibility: eligibility,
    agentRunGate,
    rateLimitPrompt,
  };
}

/**
 * The sandbox agent gate's refusal, standing above the composer while it
 * holds, with the configuration's Providers: the disabled Send's hint
 * carries no link. Dismissed, it stays away until the refusal changes, and so
 * it does once its message is cancelled (`cancelledMessages` counts them).
 */
function SandboxAgentRefusalNotice(props: {
  readonly notice: ComposerHostNoticeState | null;
  readonly cancelledMessages: number;
}): ReactNode {
  const { notice, cancelledMessages } = props;
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [seenCancels, setSeenCancels] = useState(cancelledMessages);
  if (cancelledMessages !== seenCancels) {
    setSeenCancels(cancelledMessages);
    setDismissed(notice?.message ?? null);
  }
  if (notice === null || notice.message === dismissed) return null;
  return (
    <div className="mb-3 w-full">
      <ComposerHostNotice
        notice={notice}
        onDismiss={() => setDismissed(notice.message)}
      />
    </div>
  );
}

type ChatComposerToolbarInput = Pick<
  ChatComposerProps,
  | "settingsSeed"
  | "fallbackSettingsSeed"
  | "defaultsSignedOutAccount"
  | "onSettingsChange"
  | "keptPicks"
  | "autoPermissionModeProtocolSupported"
  | "ultracodeProtocolSupported"
> & {
  readonly hostClient: HostClient<HostRpcRegistry> | null;
  readonly hostId: string | null;
  readonly focused: boolean;
  readonly restingSandbox: ChatBoxSandbox | null;
  readonly awaitsAccess: boolean;
  readonly previewSettings: boolean;
};

/** `writableSeed`: the seed the box is on, while it can write a change. */
function useToolbarKeptPicks(
  toolbarStore: ComposerToolbarStore,
  keptPicks: ChatComposerKeptPicks | undefined,
  writableSeed: string | null,
): void {
  const onExplicitPick = keptPicks?.onExplicitPick ?? null;
  useLayoutEffect(() => {
    if (onExplicitPick === null) return;
    toolbarStore.setState({
      onExplicitPick: (pick) => {
        const state = toolbarStore.getState();
        const waits = state.pendingSettingsEmit;
        onExplicitPick(
          pick,
          buildChatRunSettings(waits ? state.values : state),
          waits,
        );
      },
    });
    return () => toolbarStore.setState({ onExplicitPick: undefined });
  }, [toolbarStore, onExplicitPick]);
  const repick = keptPicks?.repick ?? null;
  useEffect(() => {
    const toolbar = toolbarStore.getState();
    if (repick === null || writableSeed === null || toolbar.pendingSettingsEmit)
      return;
    toolbar.applyComposerSelection({
      selection: {
        harnessId: repick.harnessId,
        profileId: repick.profileId,
        modelSlug: repick.model,
      },
      reasoning: repick.reasoningEffort ?? "",
      serviceTier: repick.serviceTier ?? "",
    });
  }, [toolbarStore, repick, writableSeed]);
}

/**
 * Binds this chat's toolbar to its saved settings and target host. Reauth
 * consumes the same seed source; Ultracode interaction additionally requires
 * both this chat's stream and the host's settings writer to carry the field.
 */
function useChatComposerToolbar(input: ChatComposerToolbarInput): {
  readonly seedApplied: boolean;
  readonly seedSource: ComposerSeedSource;
  readonly toolbarStore: ComposerToolbarStore;
  readonly defaultAccountReady: boolean;
  readonly prestartReady: boolean;
} {
  const hostClient = input.hostClient;
  const focused = input.focused;
  const seedSource = authoritativeOrFallbackSeedSource(
    input.settingsSeed,
    input.fallbackSettingsSeed,
    hostClient,
  );
  const settingsWriteSupported =
    useHostMethodSchemaVersion(input.hostId, "epic.updateChatRunSettings") !==
    null;
  const { onSettingsChange } = input;
  const accountReady = useRef(input.defaultsSignedOutAccount !== true);
  const deferredEdit = useRef(false);
  const handleSettingsChange = useCallback(
    (
      settings: ChatRunSettings,
      accountChosen: boolean,
      fallbackSettings: ChatRunSettings | null,
    ) => {
      if (!accountReady.current && !accountChosen) {
        deferredEdit.current = true;
        return;
      }
      deferredEdit.current = false;
      onSettingsChange?.(settings, accountChosen, fallbackSettings);
    },
    [onSettingsChange],
  );
  const toolbarStore = useComposerToolbarStore(
    // The palette's picks would not be saved before the chat may be opened.
    focused && !input.awaitsAccess ? "chat-tile" : null,
    seedSource,
    onSettingsChange === null ? null : handleSettingsChange,
    {
      hostClient,
      hostId: input.hostId,
      verifyOnPackChangeOnly: true,
      previewSettings: input.previewSettings,
      // Auto-mode's sticky clamp needs the live session's own negotiated line.
      chatLineCarriesAutoMode: input.autoPermissionModeProtocolSupported,
      ultracodeCarried:
        input.ultracodeProtocolSupported && settingsWriteSupported,
      stagedSurfaceKey: null,
      sendsToRestingSandbox: input.restingSandbox !== null,
      restingConfiguration: input.restingSandbox?.configuration,
      defaultsSignedOutAccount: input.defaultsSignedOutAccount,
    },
  );
  const defaultAccountReady = useSignedOutTerminalDefaultAccount(
    toolbarStore,
    focused && input.defaultsSignedOutAccount === true,
    hostClient,
    { hostId: input.hostId, waitFrom: "first-list" },
  );
  const confirmedSelection = useStore(toolbarStore, (state) =>
    input.defaultsSignedOutAccount === true && state.selectionCatalogConfirmed
      ? state.selection
      : null,
  );
  const seedKey = useStore(toolbarStore, (state) => state.seedKey);
  // A newly confirmed seed is applied in a layout effect. Suppress notices
  // from the previous selection even during that first live render.
  const expectedSeedKey = toolbarSeedKey(
    seedSource.kind === "none" ? null : seedSource.settings,
    input.previewSettings,
  );
  useToolbarKeptPicks(
    toolbarStore,
    input.keptPicks,
    onSettingsChange !== null && seedKey === expectedSeedKey ? seedKey : null,
  );
  const previousSeedKey = useRef(seedKey);
  // The first settings edit makes a blank chat authoritative. Wait for the
  // account and its model catalog before turning a deferred edit into settings.
  useLayoutEffect(() => {
    accountReady.current = defaultAccountReady;
    const toolbar = toolbarStore.getState();
    if (previousSeedKey.current !== toolbar.seedKey) {
      previousSeedKey.current = toolbar.seedKey;
      deferredEdit.current = false;
    }
    if (!deferredEdit.current) return;
    if (input.defaultsSignedOutAccount !== true) {
      deferredEdit.current = false;
      return;
    }
    if (!defaultAccountReady || confirmedSelection === null) return;
    if (!toolbar.selectionCatalogConfirmed || toolbar.accountChosen) return;
    deferredEdit.current = false;
    toolbar.onSettingsChange?.(
      withoutDefaultAccount(settingsFromDerived(toolbar), toolbar),
    );
  }, [
    confirmedSelection,
    defaultAccountReady,
    input.defaultsSignedOutAccount,
    seedKey,
    toolbarStore,
  ]);
  const defaultCatalogReady = useStore(toolbarStore, (state) =>
    prestartCatalogReady(state, input.hostId),
  );
  return {
    seedApplied: seedKey === expectedSeedKey,
    seedSource,
    toolbarStore,
    defaultAccountReady,
    prestartReady:
      !input.previewSettings &&
      seedKey === expectedSeedKey &&
      defaultAccountReady &&
      defaultCatalogReady,
  };
}

/**
 * The editing pill's note. While the picked folders cannot be saved, why; while
 * a save-and-steer would only save, that - said only when a Mod-Enter would
 * otherwise steer, on the conditions `resolveSubmitDeliveryPolicy` steers on.
 */
function queueEditNoteFor(input: {
  readonly queueEditChangesWorkspace: boolean | undefined;
  readonly queueEditFoldersBlocked: boolean | undefined;
  readonly steerEnabled: boolean;
  readonly steerProtocolSupported: boolean;
  readonly activeTurnStatus: ChatActiveTurn["status"] | null;
}): string | null {
  if (input.queueEditFoldersBlocked === true) {
    return QUEUE_EDIT_FOLDERS_READ_ONLY_NOTE;
  }
  return input.queueEditChangesWorkspace === true &&
    input.steerEnabled &&
    input.steerProtocolSupported &&
    input.activeTurnStatus === "running"
    ? QUEUE_EDIT_STEER_OFF_NOTE
    : null;
}

/** Starts the sandbox this box stands over, when it rests. */
function useStartAsleepSandbox(): () => void {
  const asleep = use(AsleepSandboxContext);
  return useCallback(() => asleep?.start?.(), [asleep]);
}

/**
 * What the upload of a file waits for while the chat may not take it. A new
 * task may be abandoned before its creation is adopted, and a chat's host can
 * refuse the reader. Until then the chip stays local, even when its destination
 * is another computer, and a refusal ends the pick without an upload.
 */
function useFileAdmission(
  address: ChatDraftAddress,
  openingDraft: OpeningChatDraft | undefined,
  accessWait: ChatAccessWait | undefined,
): {
  readonly uploadAdmission: (() => Promise<boolean>) | undefined;
  readonly admitFiles: () => void;
} {
  // One answer admits the chat, whichever of its sessions hears it: a box drawn
  // before the chat waits on through the session that takes the box over.
  const wait = openingDraft ?? (accessWait === undefined ? undefined : address);
  const admissionRef = useRef<{
    readonly wait: OpeningChatDraft | ChatDraftAddress;
    readonly verdict: PromiseWithResolvers<boolean>;
  } | null>(null);
  useLayoutEffect(() => {
    if (wait === undefined) return;
    const verdict = Promise.withResolvers<boolean>();
    admissionRef.current = { wait, verdict };
    return () => verdict.resolve(false);
  }, [wait]);
  const waitForAdmission = useCallback((): Promise<boolean> => {
    const admission = admissionRef.current;
    if (admission === null || admission.wait !== wait)
      return Promise.resolve(false);
    return admission.verdict.promise;
  }, [wait]);
  const admitFiles = useCallback((): void => {
    const admission = admissionRef.current;
    if (admission !== null && admission.wait === wait)
      admission.verdict.resolve(true);
  }, [wait]);
  useLayoutEffect(
    () =>
      openingDraft === undefined
        ? accessWait?.onConfirmation(admitFiles)
        : undefined,
    [accessWait, admitFiles, openingDraft],
  );
  return {
    uploadAdmission: wait === undefined ? undefined : waitForAdmission,
    admitFiles,
  };
}

// An opening follow-up goes to local storage and never dispatches a live Send.
type ComposerTurn = Pick<
  ChatComposerProps,
  "queueWhileStopping" | "activeTurnStatus"
>;

function turnForSubmit(props: ComposerTurn) {
  return props.queueWhileStopping ? null : props.activeTurnStatus;
}

// Enter saves to the opening queue. Only a phone needs a Queue button for it.
function turnControls(props: ComposerTurn, canSubmit: boolean, phone: boolean) {
  if (!props.queueWhileStopping)
    return { canSubmit, activeTurnStatus: props.activeTurnStatus };
  if (phone && canSubmit)
    return { canSubmit, activeTurnStatus: "running" as const };
  return { canSubmit: false, activeTurnStatus: props.activeTurnStatus };
}

function ChatComposerImpl(
  props: ChatComposerProps & {
    readonly sidePrompt: boolean | undefined;
    readonly sandboxSendRefusal: string | null;
  },
) {
  const awaitsAccess = props.awaitsAccess !== undefined;
  const {
    taskId,
    isActive,
    sendDisabled,
    sendDisabledHint,
    sendDisabledNotice,
    openingDraft,
    mentionRoots,
    runWorkingDirectory,
    fallbackToGlobalMentionRoots,
    currentEpicId,
    viewTabId,
    settingsSeed,
    fallbackSettingsSeed,
    providerFallback,
    onSubmitMessage,
    onSideChat,
    onSettingsChange,
    activeTurnStatus,
    steerCapable,
    steerProtocolSupported,
    autoPermissionModeProtocolSupported,
    ultracodeProtocolSupported,
    getActiveTurnForSteer,
    editingQueueItemId,
    onCancelQueueEdit,
    queueEditChangesWorkspace,
    queueEditFoldersBlocked,
    hasPendingApprovals,
    stopDisabled,
    onStopTurn,
    workspaceControls,
    workspaceAvailability,
    topSpacing,
    topSlot,
    getDraftBlobBridgeSupported,
    supplyFiles,
    getQueuedSteerRestartConfirmationSupported,
    getSteerWithOtherSettingsEndsTurn,
    restingSandbox,
    sandboxSendRefusal,
    onStartSandbox,
  } = props;
  // Where this composer's draft is kept: its chat in its task. One object per
  // pair, so every hook and callback that names it stays stable.
  const draftAddress = useMemo(
    () => ({ epicId: currentEpicId, chatId: taskId }),
    [currentEpicId, taskId],
  );
  const agentSkills = useChatAgentSkillsScope(currentEpicId, taskId);
  const readingWidth = useReadingWidthStyle();
  const focusLayout = use(ComposerFocusLayoutContext);
  const shortKeyboard = useShortKeyboardViewport();
  const topJoin = use(ComposerTopJoinContext);
  const frame = composerFrame(focusLayout, topSpacing, topJoin);
  const runnerHost = useRunnerHost();
  const hostClient = useTabHostClient();
  const tabHostId = useTabHostId();
  // The client for reads about the host this chat's turns RUN on: the tab's
  // own, except for a resting sandbox's chat, whose tab host only serves its
  // published copy and whose sandbox answers nothing until it wakes. Its
  // providers, packs, profiles and limits say nothing about that send.
  const resting = restingSandbox !== null;
  const runFolder = chatRunFolder(
    runWorkingDirectory,
    fallbackToGlobalMentionRoots,
  );
  const runHostClient = resting ? null : hostClient;
  const putFileBlob = useDraftsPutFileBlob();
  const { uploadAdmission, admitFiles } = useFileAdmission(
    draftAddress,
    openingDraft,
    props.awaitsAccess,
  );
  const settleDraftFile = useCallback<FileNodeSettle>(
    (id, settlement) => {
      const held = heldComposerDraft(draftAddress);
      const draft = held ?? readComposerDraftSnapshot(draftAddress);
      const next = settleFileNodeInContent(draft.content, id, settlement);
      if (next === null) return;
      if (held !== null) {
        const { selection, from } = held;
        holdComposerDraft(draftAddress, { content: next, selection }, from);
        return;
      }
      useComposerDraftStore
        .getState()
        .setSnapshot(draftAddress, next, draft.selection);
    },
    [draftAddress],
  );
  // A send on another host pulls a file by its hash from the cloud copy that
  // the one it went to publishes.
  const filesHost = useChatFilesHost(
    { hostId: tabHostId, client: hostClient },
    restingSandbox,
  );
  const fileRoute = useComposerFileRoute({
    hostId: filesHost.hostId,
    client: filesHost.client,
    runsElsewhere: resting,
    putFileBlob,
    settleDraft: settleDraftFile,
    uploadAdmission,
    gate: useSandboxUploadGate(filesHost.hostId),
  });
  // A typed path is read where the turn runs, which for a resting sandbox's
  // chat is the sandbox, not the tab's host.
  const pathsReachTarget = useTypedPathsReach(
    resting ? restingSandbox.sandbox.hostId : tabHostId,
  );
  const guideRef = useRef<HTMLDivElement | null>(null);
  const submitWithGuide = useFirstTaskSubmit(
    onSubmitMessage,
    tabHostId,
    taskId,
  );
  // Where the picker's setup terminal lands: this epic, in THIS view - in a
  // split view each pane's composer names its own, exactly as the reauth
  // banner does. Memoized because the toolbar and picker are memo'd.
  const terminalLoginSurface = useMemo<ProviderTerminalLoginSurface | null>(
    () =>
      viewTabId === null
        ? null
        : { kind: "epic", epicId: currentEpicId, viewTabId },
    [currentEpicId, viewTabId],
  );
  const resolvedMentionRoots = useWorkspaceMentionRoots(
    mentionRoots,
    fallbackToGlobalMentionRoots,
    tabHostId,
  );
  const workspaceBlocked = !workspaceComposerCanStart(workspaceAvailability);

  const editorRef = useRef<ComposerPromptEditorHandle | null>(null);
  const taskLoaded = useMaybeEpicStore((state) => state.snapshotLoaded, false);
  const hasPastedImageBytes = useCallback(
    (hash: string) =>
      hasLandingImageBytes(hash) ||
      (!taskLoaded && !landingImageWithheld(hash)),
    [taskLoaded],
  );
  // Counts editor-ready transitions (a counter, not a boolean, so a torn-down
  // and re-created editor re-fires). The draft-reset bridge keys its
  // handle-ready catch-up on this - a ref flip alone never re-renders us.
  const [editorReadyTick, setEditorReadyTick] = useState(0);
  const handleEditorReady = useCallback(
    () => setEditorReadyTick((tick) => tick + 1),
    [],
  );
  // "The chat I am working in" for this Task, which is what a terminal quote
  // targets by default. Focus is the signal, not message recency: an agent that
  // just finished streaming is not where the user was typing.
  const handleComposerFocus = useCallback(() => {
    recordFocusedChat(currentEpicId, taskId);
  }, [currentEpicId, taskId]);
  const [pickerStore] = useState(() => createComposerPickerStore());
  // Held while the task is behind the screen, so the box is not drawn when it
  // leaves or returns; what must stop there follows `presence`. All three
  // context signals default to `true` outside Epic surfaces.
  const paneFocused = useHeldPaneFocused();
  const tabSelected = useTabBodySelected();
  const focused = chatComposerFocused(isActive, paneFocused, tabSelected);
  const presence = useSurfacePresence(focused);
  // The mention/slash menu renders through a body portal. It belongs to the
  // one focused canvas tile, not merely every visible split member, so close
  // its logical picker state whenever the exact focused owner changes.
  useEffect(
    () =>
      presence.whileAway(() => {
        editorRef.current?.dismissActiveSuggestion();
        pickerStore.getState().close();
        return undefined;
      }),
    [pickerStore, presence],
  );
  useEffect(() => {
    const editor = editorRef.current;
    // An editor torn down before this ran is rebuilt, and that one asks.
    if (editor === null || !editor.isReady()) return;
    if (takeComposerFocusHandover(taskId) && presence.isOnScreen())
      editor.focus();
  }, [editorReadyTick, presence, taskId]);
  const textOnlyBox = useTextOnlyBox(pickerStore, editorRef, focused, guideRef);

  // Display snapshots for the drafts list, recorded on this chat's draft row
  // (they are not on the wire). Read TOLERANTLY: this composer also mounts
  // outside an `<EpicSessionProvider>` (the mobile standalone chat view),
  // where the strict `useEpicStore` read would throw.
  const selectChatTitle = useCallback(
    (state: OpenEpicState) => {
      if (!Object.hasOwn(state.chats.byId, taskId)) return null;
      const title = state.chats.byId[taskId].title;
      return title.length > 0 ? title : null;
    },
    [taskId],
  );
  const chatTitle = useMaybeEpicStore(selectChatTitle, null);
  const epicTitle = useRegisteredEpicTitle(currentEpicId);
  const {
    initialContent,
    initialSelection,
    draftHasText,
    draftHasImages,
    draftHasFiles,
    draftHasPendingFile,
    handleDocumentChange,
    handleSelectionChange,
    applyPendingDraft,
  } = useChatComposerDraft({
    address: draftAddress,
    hostId: tabHostId,
    followsStoredDraft: !textOnlyBox.textOnly,
    awaitingRestoredChat: openingDraft !== undefined,
    awaitsAccess,
    editorRef,
    editorReadyTick,
    takesMention: composerTakesMention(focused, openingDraft, sendDisabled),
    chatTitle,
    epicTitle,
  });
  const {
    editorStart,
    editorStartSelection,
    submittable: unsentSubmittable,
    noteEdit: noteUnsentEdit,
    noteSelection: noteUnsentSelection,
  } = useUnsentDraftBox(openingDraft, initialContent, initialSelection);
  const startupText = useStartupText({
    opening: openingDraft !== undefined,
    focused,
    queue: editingQueueItemId !== null,
    tabHostId,
    startupInputAllowed: props.startupInputAllowed,
    applyPendingDraft,
  });
  // A box still waiting for its chat has none to call into.
  const callable = openingDraft === undefined;
  const callTarget = useMemo<CallTarget | null>(
    () =>
      callable
        ? { epicId: currentEpicId, chatId: taskId, hostId: tabHostId }
        : null,
    [callable, currentEpicId, tabHostId, taskId],
  );

  const { dictationControl, dictationPreparing, dictationSessionOpen } =
    useComposerDictation({
      editorRef,
      isActive: textOnlyBox.controlsFocused,
    });

  // Toolbar leaves own their subscriptions; this component reads only the
  // slices its editor and gates consume. The hook also returns the identical
  // seed source for reauth, so fallback defaults never become chat pins.
  const {
    seedApplied,
    seedSource,
    toolbarStore,
    defaultAccountReady,
    prestartReady,
  } = useChatComposerToolbar({
    previewSettings: props.previewSettings === true,
    settingsSeed,
    fallbackSettingsSeed,
    defaultsSignedOutAccount: props.defaultsSignedOutAccount,
    onSettingsChange,
    keptPicks: props.keptPicks,
    autoPermissionModeProtocolSupported,
    ultracodeProtocolSupported,
    hostClient,
    hostId: tabHostId,
    focused,
    restingSandbox,
    awaitsAccess,
  });
  const { deferPrestart, handleUserInput } = useChatComposerPrestart({
    hostClient,
    hostId: tabHostId,
    epicId: currentEpicId,
    chatId: taskId,
    focused,
    resting,
    storedDraft: openingDraft === undefined,
    prestartReady,
    awaitsAccess,
    toolbarStore,
    draftHasText,
    draftHasImages,
  });
  const harnessId = useStore(toolbarStore, (s) => s.selection.harnessId);
  const profileId = useStore(toolbarStore, (s) => s.selection.profileId);
  const selectedModel = useStore(toolbarStore, (s) => s.selectedModel);
  // "Cancel the message": not sent - the refusal it answered closes, and the
  // text stays in the composer, unsent.
  const [cancelledMessages, setCancelledMessages] = useState(0);
  const cancelMessage = useCallback((): void => {
    setCancelledMessages((count) => count + 1);
  }, []);
  const boundSandboxRemedies = useBoundSandboxRemedies({
    chatId: taskId,
    epicId: currentEpicId,
    viewTabId,
    hostId: tabHostId,
    restingSandbox,
    onCancelMessage: cancelMessage,
  });
  const accountHint = useStore(toolbarStore, traycerAccountHint);
  const packGate = useAgentPackGate(
    toolbarStore,
    { hostId: tabHostId, client: runHostClient },
    harnessId,
    focused,
  );
  const { reauthGate, profileEligibility, agentRunGate, rateLimitPrompt } =
    useChatComposerProviderGates({
      packGate,
      hostClient: runHostClient,
      hostId: tabHostId,
      harnessId,
      profileId,
      selectedModel,
      workingDirectory: runWorkingDirectory,
      focused,
      seedApplied,
      preview: props.previewSettings ? settingsSeed : undefined,
      seedKind: seedSource.kind,
      restingSandbox,
      remedies: boundSandboxRemedies,
    });
  const { sendBlocked, sendBlockedHint, dispatchBlocked, fallbackCanAct } =
    resolveSendBlock({
      sandboxRefusal: sandboxSendRefusal,
      restingSandbox,
      inertForHostChange: props.inertForHostChange,
      workspaceDisabledHint: workspaceAvailability.disabledHint,
      profileMissing: reauthGate.reason === "profile_missing",
      packPreparingHint: agentRunGate.hint,
      packBlocked: agentRunGate.blocked,
      accountHint,
      profileDisabled: profileEligibility.disabled,
      defaultAccountReady,
      sendDisabled,
      sendDisabledHint,
    });
  // The return banner outranks the advisory and includes its wording for
  // the same provider and profile. Suppress both copies of the advisory
  // when a settled routing card already offers this account's switch.
  const rateLimitAdvisory = useComposerRateLimitAdvisory({
    epicId: currentEpicId,
    chatId: taskId,
    hostId: tabHostId,
    account: { harnessId, profileId },
    prompt: rateLimitPrompt,
    signedOut: reauthGate.signedOut,
  });
  const onSwitchProfile = useCallback(
    (nextProfileId: string | null) => {
      commitProfileSelection(toolbarStore, nextProfileId);
    },
    [toolbarStore],
  );
  // Task-wide extension of the rate-limit switch: sibling chats of this task
  // pinned to the same limited profile, and the action moving them together.
  const taskProfileSwitch = useTaskProfileRateLimitSwitch({
    enabled:
      rateLimitPrompt.kind === "visible" &&
      rateLimitPrompt.destinations.some(
        (destination) => destination.selectable,
      ),
    harnessId,
    profileId,
    selectedModel,
    epicId: currentEpicId,
    chatId: taskId,
  });
  const imagesUnsupported = imageAttachmentsUnsupported(
    draftHasImages,
    selectedModel,
  );
  const tileChatKind = useTileChatTitleKind();

  // The side-chat command is offered exactly where it can be honored: stamped
  // with the current harness so its chip matches a provider command's.
  const localSlashCommands = useMemo(
    () =>
      onSideChat === null
        ? NO_LOCAL_SLASH_COMMANDS
        : sideChatSlashCommands(harnessId, tileChatKind),
    [harnessId, onSideChat, tileChatKind],
  );

  const {
    onPaste,
    onDrop,
    onDragOver,
    onDragEnter,
    onDragLeave,
    attachImageFiles,
    attachFiles,
    dragOverlayVariant,
    imageJobs,
    isIngestingImages,
    isResolvingFilePaths,
    isAttachingFiles,
    runPendingImageJob,
    resumeFileUpload,
  } = useComposerHashPaste(editorRef, {
    fileDrops: runnerHost.fileDrops,
    mentionRoots: resolvedMentionRoots,
    fileRoute,
    memoryOnlyImages: openingDraft !== undefined,
    pathsReachTarget,
  });
  const frameDrop = useComposerDropScopeTarget({
    onDragEnter,
    onDragLeave,
    onDragOver,
    onDrop,
    overlayVariant: dragOverlayVariant,
  });
  // The rich-clipboard channel and the mount-time restart. A file paste is
  // already hashed before insertion; these two cover the HTML paste (whose
  // nodes must keep their positions, so they go in with bytes and flip in
  // place) and every draft that still holds inline bytes - including ones
  // written by a build that had no rewrite at all.
  const {
    ingestPastedComposerImages,
    reingestPendingImages,
    noteContentImages,
  } = useComposerPendingImageIngest({
    editorRef,
    runPendingImageJob,
    draftId: null,
    memoryOnly: openingDraft !== undefined,
  });
  // Starts the rewrite after confirmation and restarts it on editor readiness
  // or a host-document replacement; see the hook for why readiness alone left a dead end. Called
  // AFTER `useChatComposerDraft` so the reset bridge has already installed the
  // replacement by the time it runs in the same commit.
  useComposerReingestOnReplacement({
    address: draftAddress,
    editorReadyTick,
    reingestPendingImages,
    enabled: openingDraft === undefined,
  });
  const pastePending = composerAttachmentsHoldSend(
    { isIngestingImages, isResolvingFilePaths, isAttachingFiles },
    draftHasPendingFile,
  );

  useLayoutEffect(
    () =>
      openingDraft?.onConfirmation?.(() => {
        admitFiles();
        // The new task has saved this box’s held text.
        pickerStore.getState().setTextOnly(false);
      }),
    [admitFiles, pickerStore, openingDraft],
  );
  const startAsleepSandbox = useStartAsleepSandbox();
  const handleAuthoredDocumentChange = useCallback(
    (before: () => JsonContent | undefined) => {
      startAsleepSandbox();
      if (openingDraft !== undefined || awaitsAccess) return;
      recordComposerTransaction(draftAddress, before);
    },
    [awaitsAccess, draftAddress, openingDraft, startAsleepSandbox],
  );
  // A pending task doesn't have a stored draft revision yet. Count document
  // edits in this editor too, including a clear followed by the same words.
  const boxEdits = useRef(0);
  const readBoxRevision = useCallback(() => boxEdits.current, []);
  const handleDocumentChangeNotingEdit = useCallback(
    (content: JsonContent, selection: { from: number; to: number }): void => {
      if (openingDraft?.mayEdit() === false) return;
      boxEdits.current += 1;
      imageJobs?.cancelRemoved(content);
      if (openingDraft?.unsent !== undefined) {
        // This window's slot is all the box has: nothing is stored.
        noteUnsentEdit(content, selection);
        deferPrestart();
        return;
      }
      handleDocumentChange(content, selection);
      // Include nodes added after mount. The browser-preview screenshot the mention
      // extension appends asynchronously is exactly that node, and it enters
      // through no paste. Edge-triggered in the hook - a node whose job has
      // started is never looked at again this mount - so this costs one scan.
      noteContentImages(content);
    },
    [
      handleDocumentChange,
      imageJobs,
      openingDraft,
      noteContentImages,
      deferPrestart,
      noteUnsentEdit,
    ],
  );
  const saveEditorSelection = useCallback(
    (selection: { from: number; to: number }, documentChanged: boolean) => {
      if (openingDraft?.mayEdit() === false) return;
      if (openingDraft?.unsent !== undefined) {
        noteUnsentSelection(selection);
        return;
      }
      handleSelectionChange(selection, documentChanged);
    },
    [handleSelectionChange, noteUnsentSelection, openingDraft],
  );

  const steerEnabled = useSettingsStore((s) => s.steerOnModEnterEnabled);
  // A bot's or a thread's chat shown as its conversation (not in the
  // Detailed view) has no queue to choose: a send while a turn runs is
  // steered into it, from Enter as from Mod-Enter, and the stored Mod-Enter
  // preference is not read there. The Detailed view keeps the queue.
  const steerByDefault = useCourierChatSkin(taskId);
  const hasStagedWorktreeIntent = useCallback(
    () =>
      readStagedWorktreeIntent({
        surface: "owner",
        hostId: tabHostId,
        epicId: currentEpicId,
        ownerKind: "chat",
        ownerId: taskId,
      }) !== null,
    [currentEpicId, tabHostId, taskId],
  );
  const sendNotice = useSendNotice(sendDisabledNotice);
  const {
    canWaitForStop,
    hasPendingPress,
    submitDraft,
    steerConflict,
    annotationPreparationPending,
    handover,
  } = useChatComposerSubmit({
    sidePrompt: props.sidePrompt,
    taskId,
    editorReadyTick,
    activeBox: focused,
    readBoxRevision,
    draftAddress,
    draftStored: openingDraft === undefined,
    textOnly: textOnlyBox.textOnly,
    editorRef,
    pickerStore,
    toolbarStore,
    activeTurnStatus: turnForSubmit(props),
    steerCapable,
    steerEnabled,
    steerByDefault,
    hasStagedWorktreeIntent,
    steerProtocolSupported,
    getActiveTurnForSteer,
    hasPendingApprovals,
    sendDisabled: dispatchBlocked,
    sendDisabledHint: sendBlockedHint,
    sendNoticeRef: sendNotice,
    workspaceBlocked,
    imagesUnsupported,
    imageJobs,
    isIngestingImages,
    attachmentPreparationPending: pastePending,
    getDraftBlobBridgeSupported,
    supplyFiles,
    getQueuedSteerRestartConfirmationSupported,
    getSteerWithOtherSettingsEndsTurn,
    onSubmitMessage: submitWithGuide,
    onSideChat,
    targetHostId: tabHostId,
    // The queued prompt this composer is pointed at, which is also what the
    // tile's `onSubmitMessage` chooses its destination from - so it is part
    // of the submit intent a preparation has to re-check before delivering.
    queueEditTargetId: editingQueueItemId,
  });
  // The editor can accept a keystroke before its readiness effect. Compare
  // against the document it mounted with, never a later readiness snapshot.
  useImperativeHandle(props.queueEditBoxRef, () => ({
    changedOrPending: () => {
      const editor = editorRef.current;
      return (
        toolbarStore.getState().pendingSettingsEmit ||
        pastePending ||
        imageJobs?.pending === true ||
        annotationPreparationPending ||
        hasPendingDictation({ dictationControl, dictationSessionOpen }) ||
        steerConflict.open ||
        hasPendingPress() ||
        (readBoxRevision() > 0 &&
          !jsonValuesEqual(
            normalizeComposerContentWithSelection(initialContent, null).content,
            editor?.getJSON(),
          ))
      );
    },
    focus: () => {
      const editor = editorRef.current;
      if (editor && !editor.hasFocus()) editor.focus();
    },
  }));
  const { clear: clearHandover, onTabBlocked } = handover;
  useImperativeHandle(props.tabBlockedRef, () => onTabBlocked, [onTabBlocked]);
  const handleEditorInput = useCallback(
    (wasEmpty: boolean) => {
      clearHandover();
      handleUserInput(wasEmpty);
    },
    [clearHandover, handleUserInput],
  );
  const attachmentPending = composerAttachmentPending(
    pastePending,
    annotationPreparationPending,
  );
  const { startsSandboxOnly, holdsSend, uploadNoticeDue } = useFileSendHold({
    draftAddress,
    filesHostId: filesHost.hostId,
    box: restingSandbox,
    sendRefused: sandboxSendRefusal !== null,
    opening: openingDraft !== undefined,
    editsWaitingMessage: editingQueueItemId !== null,
    draftHasPendingFile,
    attachmentPending,
    preparing: [
      isIngestingImages,
      isResolvingFilePaths,
      isAttachingFiles,
      annotationPreparationPending,
    ],
  });
  // The phone sheet (`ComposerShell`'s `expansion`). The submit handlers
  // below `canSubmit` drop it back to the compact card on a send.
  const [composerExpanded, setComposerExpanded] = useState(false);
  const composerExpansion = useMemo(
    () => ({
      expanded: composerExpanded,
      onExpandedChange: setComposerExpanded,
    }),
    [composerExpanded, setComposerExpanded],
  );
  // Whether a Cmd+Enter here would steer (vs queue), gating the discovery hints
  // (decisions 8, 9). Capability comes from the host; the setting is the opt-out.
  const steerHintActive = steerHintIsActive({
    activeTurnStatus,
    steerCapable,
    steerEnabled,
    steerProtocolSupported,
    steerByDefault,
  });
  const queueEditNote = queueEditNoteFor({
    queueEditChangesWorkspace,
    queueEditFoldersBlocked,
    steerEnabled,
    steerProtocolSupported,
    activeTurnStatus,
  });
  const fallbackReturnVisible = providerFallback.pendingReturn !== undefined;
  const rateLimitVisible = rateLimitAdvisory !== null;
  const reauthBanner = resolveReauthBannerProps(
    reauthGate,
    fallbackReturnVisible,
    rateLimitVisible,
  );
  const topBannerKind = resolveComposerTopBannerKind({
    fallbackVisible: fallbackComposerCardVisible(providerFallback.pending),
    fallbackReturnVisible,
    profileDisabled: profileEligibility.disabled,
    reauthVisible: reauthBanner !== null,
    rateLimitVisible,
  });

  const removeImage = useCallback((id: string) => {
    Analytics.getInstance().track(AnalyticsEvent.AttachmentRemoved, {
      kind: "image",
      surface: "chat",
    });
    editorRef.current?.removeImageAttachmentById(id);
  }, []);
  const replaceContent = useCallback((content: JsonContent) => {
    editorRef.current?.changeAttachments(content);
  }, []);

  // Excludes the model-resolution gate: ComposerToolbarRight ANDs the
  // store-derived `modelResolved` onto the send button, and the submit hook
  // re-checks it at dispatch, so this composer never re-renders when the
  // model catalog resolves.
  const phone = useIsMobileViewport();
  const { controls, maySubmit, sendOffHint } = composerSubmitAvailability({
    queueWhileStopping: props.queueWhileStopping,
    phone,
    canWaitForStop,
    dispatchBlocked,
    awaitsAccess,
    sendBlockedHint,
    hasPendingApprovals,
    activeTurnStatus,
    editingQueueItemId,
    sendDisabled: sendBlocked,
    workspaceBlocked,
    imagesUnsupported,
    attachmentPreparationPending: holdsSend,
    draftHasText,
    draftHasImages,
    draftHasFiles,
    unsentSubmittable,
  });
  // Sending drops the phone sheet back to the compact card: an empty
  // full-screen editor over a reply that just started is the wrong thing to
  // be looking at. Gated the way the send button is, so a submit the composer
  // refuses outright leaves the draft where the user is looking at it.
  const dismissLastSignIn = use(ChatModelContext)?.dismissLastSignIn;
  const handleSubmitDraft = useCallback(
    (source: ChatComposerSubmitSource): void => {
      dismissLastSignIn?.();
      if (startsSandboxOnly && maySubmit) {
        onStartSandbox?.("send");
        return;
      }
      if (maySubmit && uploadNoticeDue?.()) {
        toast.info("Your file is still uploading. Send again when it's done.", {
          id: `chat-composer-uploading:${taskId}`,
        });
        return;
      }
      submitDraft(source);
      if (maySubmit) setComposerExpanded(false);
    },
    [
      dismissLastSignIn,
      maySubmit,
      onStartSandbox,
      setComposerExpanded,
      startsSandboxOnly,
      submitDraft,
      taskId,
      uploadNoticeDue,
    ],
  );
  const handleSubmitFromButton = useCallback((): void => {
    handleSubmitDraft("enter");
  }, [handleSubmitDraft]);
  // The model gate `canSubmit` leaves out, so a choice made while the
  // catalog loads waits for it instead of being refused at dispatch.
  const introSendGate = useMemo<IntroSendGate>(
    () => ({
      open: () =>
        !composerModelUnresolved(toolbarStore.getState().selection.modelSlug),
      subscribe: (onChange) => toolbarStore.subscribe(onChange),
    }),
    [toolbarStore],
  );
  const introPlaceholder = useIntroChoiceSubmit({
    key: taskId,
    editorRef,
    canSubmit: maySubmit && activeTurnStatus !== "stopping",
    editorReadyTick,
    sendGate: introSendGate,
    submit: handleSubmitFromButton,
  });

  return (
    <>
      <ComposerPickerItems
        pickerStore={pickerStore}
        hostClient={hostClient}
        // An agent's own commands are read by starting it.
        settingsPending={awaitsAccess}
        harnessId={harnessId}
        profileId={profileId}
        mentionRoots={resolvedMentionRoots}
        currentEpicId={currentEpicId}
        currentChatId={taskId}
        agentSkills={agentSkills}
        isActive={focused}
        localSlashCommands={localSlashCommands}
      />
      <ChatComposerFallbackBanners
        topBannerKind={topBannerKind}
        fallback={providerFallback}
        rateLimitAdvisory={rateLimitAdvisory}
        client={hostClient}
        chatId={taskId}
        epicId={currentEpicId}
        hostId={tabHostId}
        canAct={fallbackCanAct}
      />
      {topBannerKind === "rate-limit" ? (
        <ChatComposerBannerPortal>
          <div className="pointer-events-none px-4">
            <div
              className={cn(
                "pointer-events-auto mx-auto w-full bg-canvas pt-4",
                readingWidth.className,
              )}
              style={{ maxWidth: readingWidth.maxWidth }}
            >
              {rateLimitPrompt.kind === "visible" ? (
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
                  runTargetHostId={tabHostId}
                  onSwitchProfile={onSwitchProfile}
                  affectedChatCount={taskProfileSwitch.affectedChatCount}
                  onSwitchProfileForTask={
                    taskProfileSwitch.switchOtherTaskChats
                  }
                  onDismiss={rateLimitPrompt.dismiss}
                />
              ) : null}
            </div>
          </div>
        </ChatComposerBannerPortal>
      ) : null}
      <div
        ref={guideRef}
        data-chat-composer=""
        {...KEYBOARD_FOCUS_OWNER_PROPS}
        {...textOnlyBox.boxProps}
        className={cn("pointer-events-none", frame.gutter)}
      >
        <FirstTaskChatGuide
          enabled={focused}
          rootRef={guideRef}
          hostId={tabHostId}
          chatId={taskId}
        />
        <div
          // Everything the composer draws above the box: a notice here
          // stands between the box and the dock (`index.css`).
          data-composer-region=""
          className={cn(
            COMPOSER_COLUMN_CLASS,
            readingWidth.className,
            frame.block,
          )}
          style={{ maxWidth: readingWidth.maxWidth }}
        >
          <ProfileDisabledRecovery
            eligibility={profileEligibility}
            onChooseProfile={toggleActiveModelPicker}
          />
          {topBannerKind === "reauth" && reauthBanner !== null ? (
            <ProviderReauthBanner
              key={reauthGate.scope}
              onAttempt={reauthGate.onAttempt}
              providerId={reauthBanner.providerId}
              state={reauthGate.state}
              reason={reauthBanner.reason}
              profileId={reauthGate.profileId}
              profileLabel={reauthGate.profileLabel}
              epicId={currentEpicId}
              viewTabId={viewTabId}
              onContinueOnAmbient={
                continueOnTerminalOffered(reauthGate)
                  ? () => onSwitchProfile(null)
                  : null
              }
            />
          ) : null}
          <NewBotNotice
            client={runHostClient}
            hostId={tabHostId}
            harnessId={harnessId}
            pack={packGate.pack}
          />
          <ModelStandInNotice
            chatId={taskId}
            client={runHostClient}
            toolbarStore={toolbarStore}
          />
          <SandboxAgentRefusalNotice
            notice={agentRunGate.refusal}
            cancelledMessages={cancelledMessages}
          />
          {topSlot}
          <div
            data-composer-stack=""
            className="relative flex flex-col gap-3"
            onKeyDownCapture={guardComposerEnter}
          >
            <RunFolderContext value={runFolder}>
              <ComposerTileIdProvider tileId={taskId}>
                <ComposerAttachmentDropZone
                  viewTabId={viewTabId}
                  hostId={tabHostId}
                  chatId={taskId}
                  mentionRoots={resolvedMentionRoots}
                  editorRef={editorRef}
                >
                  <ComposerShell
                    pickerStore={pickerStore}
                    onDragOver={frameDrop.onDragOver}
                    onDrop={frameDrop.onDrop}
                    onDragEnter={frameDrop.onDragEnter}
                    onDragLeave={frameDrop.onDragLeave}
                    dragOverlayVariant={frameDrop.overlayVariant}
                    utilityRail={null}
                    expansion={composerExpansion}
                    attachmentsStrip={
                      <ChatComposerDraftAttachmentsStrip
                        draftAddress={draftAddress}
                        memoryOnly={openingDraft !== undefined}
                        hostId={tabHostId}
                        editingQueueItemId={editingQueueItemId}
                        onCancelQueueEdit={onCancelQueueEdit}
                        queueEditNote={queueEditNote}
                        onRemoveImage={removeImage}
                        onReplaceContent={replaceContent}
                        locked={false}
                      />
                    }
                    editor={
                      <ComposerStartupTextContext value={startupText}>
                        <FileUploadResumeContext value={resumeFileUpload}>
                          <ChatComposerEditorSlot
                            ref={editorRef}
                            epicId={currentEpicId}
                            chatId={taskId}
                            pickerStore={pickerStore}
                            initialContent={editorStart}
                            initialSelection={editorStartSelection}
                            slashProviderId={harnessId}
                            hasPastedImageBytes={hasPastedImageBytes}
                            ingestPastedComposerImages={
                              ingestPastedComposerImages
                            }
                            isActive={focused}
                            disabled={false}
                            onDocumentChange={handleDocumentChangeNotingEdit}
                            onAuthoredDocumentChange={
                              handleAuthoredDocumentChange
                            }
                            onUserInput={handleEditorInput}
                            onSelectionChange={saveEditorSelection}
                            onSubmit={handleSubmitDraft}
                            steerHintActive={steerHintActive}
                            introPlaceholder={emptyBoxWords(
                              openingDraft,
                              introPlaceholder,
                            )}
                            onPaste={onPaste}
                            onDragOver={onDragOver}
                            onDrop={onDrop}
                            onEditorReady={handleEditorReady}
                            onFocus={handleComposerFocus}
                          />
                        </FileUploadResumeContext>
                      </ComposerStartupTextContext>
                    }
                    toolbar={
                      <ComposerSendNoticeContext value={sendNotice}>
                        <ComposerCallContext value={callTarget}>
                          <ChatComposerToolbarSlot
                            sendOnly={drawsSendOnly(openingDraft)}
                            store={toolbarStore}
                            onAttachImages={attachImageFiles}
                            onAttachFiles={attachFiles}
                            canSubmit={controls.canSubmit}
                            activeTurnStatus={controls.activeTurnStatus}
                            attachmentPending={holdsSend || handover.busy}
                            onSubmit={handleSubmitFromButton}
                            stopDisabled={stopDisabled}
                            onStopTurn={onStopTurn}
                            composerDisabledHint={sendOffHint}
                            dictation={dictationControl}
                            dictationPreparing={dictationPreparing}
                            settingsLocked={false}
                            createProfileHostId={tabHostId}
                            runTargetHostId={tabHostId}
                            terminalLoginSurface={terminalLoginSurface}
                            autoPermissionModeProtocolSupported={
                              autoPermissionModeProtocolSupported
                            }
                          />
                        </ComposerCallContext>
                      </ComposerSendNoticeContext>
                    }
                  />
                </ComposerAttachmentDropZone>
                <DraftHandoverNotice
                  address={draftAddress}
                  notice={handover.notice}
                />
                {workspaceControls !== null ? (
                  <div
                    hidden={focusLayout ? shortKeyboard : false}
                    className="contents"
                  >
                    <ComposerWorkspaceRow
                      workspaceControls={workspaceControls}
                    />
                  </div>
                ) : null}
              </ComposerTileIdProvider>
            </RunFolderContext>
          </div>
          {imagesUnsupported ? <ImageAttachmentWarning /> : null}
        </div>
      </div>
      <SteerSettingsConflictDialog
        open={steerConflict.open}
        onOpenChange={steerConflict.onOpenChange}
        onRestart={steerConflict.onRestart}
        onWait={steerConflict.onWait}
        reasons={SETTINGS_RESTART_REASONS}
        changed={steerConflict.changed}
        agentSwitch={steerConflict.agentSwitch}
        runsNext={steerConflict.runsNext}
        waiting={null}
      />
      <ChatComposerListReads
        toolbarStore={toolbarStore}
        focused={focused}
        hostId={tabHostId}
        hostClient={hostClient}
        resting={resting}
        awaitsAccess={awaitsAccess}
        runWorkingDirectory={runWorkingDirectory}
        runFolder={runFolder}
        mentionRoots={resolvedMentionRoots}
        agentSkills={agentSkills}
      />
    </>
  );
}

/** A chat whose folders are not known yet still takes mentions from any. */
function chatRunFolder(
  runWorkingDirectory: string | null,
  foldersUnknown: boolean,
): RunFolder {
  return runWorkingDirectory ?? (foldersUnknown ? undefined : null);
}

function useSendNotice(where: ChatComposerProps["sendDisabledNotice"]) {
  const tooltip = useRef<ComposerSendNotice | null>(null);
  return where === "tooltip" ? tooltip : null;
}

/**
 * In `TextOnlyBoxGate`, the editor, the button that queues what the editor
 * holds, a Send that says why it is off, and the controls of an existing call
 * remain actionable (`useTextOnlyAllowList`). The editor takes plain text,
 * including from a paste, and ignores file drops and the dictation hotkey.
 */
function useTextOnlyBox(
  pickerStore: ComposerPickerStore,
  editorRef: RefObject<ComposerPromptEditorHandle | null>,
  focused: boolean,
  box: RefObject<HTMLDivElement | null>,
): {
  readonly textOnly: boolean;
  readonly controlsFocused: boolean;
  readonly boxProps: TextOnlyIntake & TextOnlyAllowListProps;
} {
  const textOnly = use(TextOnlyBoxContext);
  useLayoutEffect(() => {
    pickerStore.getState().setTextOnly(textOnly);
  }, [pickerStore, textOnly]);
  const allowList = useTextOnlyAllowList(
    textOnly,
    box,
    use(ChatComposerBannerPortalContext),
  );
  const intake = useMemo<TextOnlyIntake>(
    () =>
      textOnly
        ? {
            // Ahead of the editor and the box's own paste handling, which
            // read files, rich content, links and paths out of a clipboard.
            onPasteCapture: (event) => {
              event.preventDefault();
              event.stopPropagation();
              const transfer = event.clipboardData;
              if (transfer.types.includes("Files")) return;
              editorRef.current?.insertPlainText(
                transfer.getData("text/plain"),
              );
            },
            onDragEnterCapture: refuseDrag,
            onDragOverCapture: refuseDrag,
            onDropCapture: (event) => {
              // A drop the page does not take would open a file in its place.
              event.preventDefault();
              event.stopPropagation();
            },
          }
        : TAKE_ALL_INTAKE,
    [editorRef, textOnly],
  );
  const boxProps = useMemo(
    () => ({ ...intake, ...allowList }),
    [allowList, intake],
  );
  return { textOnly, controlsFocused: focused && !textOnly, boxProps };
}

type TextOnlyIntake = Pick<
  HTMLAttributes<HTMLDivElement>,
  | "onPasteCapture"
  | "onDragEnterCapture"
  | "onDragOverCapture"
  | "onDropCapture"
>;

function refuseDrag(event: DragEvent<HTMLDivElement>): void {
  event.stopPropagation();
  event.dataTransfer.dropEffect = "none";
}

const TAKE_ALL_INTAKE: TextOnlyIntake = {};

/** What the empty box says: an unsent chat's own words, where it has any. */
function emptyBoxWords(
  openingDraft: OpeningChatDraft | undefined,
  introPlaceholder: string | null,
): string | null {
  return openingDraft?.unsent.placeholder ?? introPlaceholder;
}

function drawsSendOnly(openingDraft: OpeningChatDraft | undefined): boolean {
  return openingDraft?.unsent.sendOnly === true;
}

/**
 * An unsent chat's box (`OpeningChatDraft.unsent`): where it starts, whether
 * it holds a message, which no stored row says for it, and where its edits
 * and its caret are kept: in this window's slot, and nowhere else.
 */
function useUnsentDraftBox(
  openingDraft: OpeningChatDraft | undefined,
  storedStart: JsonContent,
  storedSelection: DraftSelection | null,
): {
  readonly editorStart: JsonContent;
  readonly editorStartSelection: DraftSelection | null;
  readonly submittable: boolean;
  readonly noteEdit: (content: JsonContent, selection: DraftSelection) => void;
  readonly noteSelection: (selection: DraftSelection) => void;
} {
  const unsent = openingDraft?.unsent;
  const [start] = useState(() =>
    unsent === undefined
      ? null
      : { content: unsent.start, selection: unsent.startSelection },
  );
  const [submittable, setSubmittable] = useState(
    () =>
      start !== null &&
      start.content !== null &&
      contentIsSubmittable(start.content),
  );
  const noteSelection = useCallback(
    (selection: DraftSelection): void => {
      if (unsent === undefined) return;
      unsent.holdSelection(selection);
    },
    [unsent],
  );
  const noteEdit = useCallback(
    (content: JsonContent, selection: DraftSelection): void => {
      if (unsent === undefined) return;
      unsent.hold(content);
      noteSelection(selection);
      setSubmittable(contentIsSubmittable(content));
    },
    [noteSelection, unsent],
  );
  // An unsent box shows this window's text only: a draft another window
  // stored for the chat joins it above when the Send is answered.
  if (start === null)
    return {
      editorStart: storedStart,
      editorStartSelection: storedSelection,
      submittable: false,
      noteEdit,
      noteSelection,
    };
  return {
    editorStart: start.content ?? EMPTY_COMPOSER_DRAFT.content,
    editorStartSelection: start.content === null ? null : start.selection,
    submittable: unsent !== undefined && submittable,
    noteEdit,
    noteSelection,
  };
}

/**
 * Whether the box takes a chip another chat left for it: shown in front, and
 * live and open to the person's message - not a restored draft waiting for
 * its chat, and not a box whose send is closed.
 */
function composerTakesMention(
  focused: boolean,
  openingDraft: OpeningChatDraft | undefined,
  sendDisabled: boolean | undefined,
): boolean {
  return focused && openingDraft === undefined && sendDisabled !== true;
}

/**
 * The composer owns exactly what the tile it lives in owns, so it answers with
 * the tile's own predicate rather than a second, shorter one. `tabSelected` is
 * the part that is easy to lose: keep-alive leaves a background tab's body
 * mounted inside a focused pane, so pane focus plus tile-active is `true` for a
 * composer that is not on screen - which would let it hold catalog
 * subscriptions, own dictation, and mark its editor active from behind
 * whichever tab the user is actually looking at.
 */
function chatComposerFocused(
  isActive: boolean,
  paneFocused: boolean,
  tabSelected: boolean,
): boolean {
  return chatTileCatalogActivity(paneFocused, tabSelected, isActive);
}

function focusedProviderRefreshInputs(
  focused: boolean,
  harnessId: GuiHarnessId | null,
  hostId: string | null,
): { readonly harnessId: GuiHarnessId | null; readonly hostId: string | null } {
  if (!focused) return { harnessId: null, hostId: null };
  return { harnessId, hostId };
}

function useComposerLine(props: ChatComposerProps) {
  const line = useChatOpencodeLine();
  const address =
    props.onSideChat !== null && line !== null
      ? { epicId: props.currentEpicId, chatId: props.taskId }
      : undefined;
  // Crop atoms are appended to the live document on submit, even when
  // the held editor text is newer than the document saved in the store.
  const hasCrop = useComposerDraftStore(
    (state) =>
      address !== undefined &&
      selectComposerDraft(state.drafts, address)?.browserAnnotations.some(
        (record) => record.imageHash !== null && record.imageFileName !== null,
      ) === true,
  );
  const held = useHeldComposerFact(address, (content) =>
    startsSidePrompt(content, hasCrop),
  );
  const saved = useComposerDraftStore(
    (state) =>
      address !== undefined &&
      startsSidePrompt(
        selectComposerDraft(state.drafts, address)?.content ??
          EMPTY_COMPOSER_DRAFT.content,
        hasCrop,
      ),
  );
  const sidePrompt = address === undefined ? undefined : (held ?? saved);
  return { line: sidePrompt ? null : line, sidePrompt };
}

export const ChatComposer = memo(function ChatComposer(
  props: ChatComposerProps,
) {
  const tabHostId = useTabHostId();
  const { line: composerLine, sidePrompt } = useComposerLine(props);
  // Only a chat kept behind the screen has two states to tell apart.
  const listsAskedApart = use(SurfacePresenceContext) !== null;
  const { restingSandbox, onStartSandbox } = props;
  const hostId = restingSandbox?.sandbox.hostId ?? null;
  const name = restingSandbox?.sandbox.displayName ?? "";
  const rests = restingSandbox?.kind === "resting";
  const start = useMemo(
    () =>
      rests && onStartSandbox !== undefined
        ? () => onStartSandbox("use")
        : null,
    [onStartSandbox, rests],
  );
  const connected = useRemoteSessionPollReadiness(hostId ?? tabHostId);
  const answers =
    connected &&
    restingSandbox?.kind === "waiting" &&
    restingSandbox.until === "connected";
  const asleep = useMemo(
    () =>
      hostId === null || answers
        ? null
        : { hostId, name, listsFromIt: hostId === tabHostId, start },
    [hostId, answers, name, start, tabHostId],
  );
  return (
    <AsleepSandboxContext value={asleep}>
      <ListsAskedApartContext value={listsAskedApart}>
        <ChatOpencodeLineContext value={composerLine}>
          <ChatComposerImpl
            {...props}
            sidePrompt={sidePrompt}
            sandboxSendRefusal={props.sandboxSendRefusal ?? null}
          />
        </ChatOpencodeLineContext>
      </ListsAskedApartContext>
    </AsleepSandboxContext>
  );
});

type DraftAttachmentsStripProps = Omit<
  ComponentProps<typeof ChatComposerAttachmentsStrip>,
  "content" | "draftAddress" | "editedComments"
> & {
  readonly draftAddress: ChatDraftAddress;
};

/**
 * The strip over the chat's own draft; none while the box takes text only,
 * which shows nothing of the stored draft.
 */
function ChatComposerDraftAttachmentsStrip(props: DraftAttachmentsStripProps) {
  if (use(TextOnlyBoxContext)) return null;
  return <StoredDraftAttachmentsStrip {...props} />;
}

/**
 * It reads the document itself, so a keystroke re-renders the strip and not
 * the composer around it.
 */
function StoredDraftAttachmentsStrip(props: DraftAttachmentsStripProps) {
  const { draftAddress, ...strip } = props;
  const held = useHeldComposerFact(draftAddress, wholeText);
  const saved = useComposerDraftStore(
    (state) =>
      selectComposerDraft(state.drafts, draftAddress)?.content ??
      EMPTY_COMPOSER_DRAFT.content,
  );
  return (
    <ChatComposerAttachmentsStrip
      {...strip}
      draftAddress={draftAddress}
      editedComments={null}
      content={held ?? saved}
    />
  );
}

const wholeText = (content: JsonContent): JsonContent => content;

function resolveReauthBannerProps(
  gate: ProviderReauthGate & { attempt: { waiting: boolean } | null },
  switchBack: boolean,
  rateLimit: boolean,
): {
  readonly providerId: ProviderId;
  readonly reason: ProviderReauthReason;
} | null {
  const showAttempt =
    gate.attempt && (gate.attempt.waiting || !(switchBack || rateLimit));
  const reason =
    gate.reason ?? (showAttempt ? "provider_unauthenticated" : null);
  if (gate.providerId === null || reason === null) return null;
  return { providerId: gate.providerId, reason };
}

function imageAttachmentsUnsupported(
  draftHasImages: boolean,
  selectedModel: ModelOption | null,
): boolean {
  return draftHasImages && selectedModelRejectsImageAttachments(selectedModel);
}

interface CanSubmitDraftArgs {
  readonly activeTurnStatus: ChatActiveTurn["status"] | null;
  readonly editingQueueItemId: string | null;
  readonly hasPendingApprovals: boolean;
  readonly sendDisabled: boolean | undefined;
  readonly workspaceBlocked: boolean;
  readonly imagesUnsupported: boolean;
  readonly attachmentPreparationPending: boolean;
  readonly draftHasText: boolean;
  readonly draftHasImages: boolean;
  readonly draftHasFiles: boolean;
}

/**
 * Whether send is blocked, and the one hint that explains it. Returned together
 * so a reason can never block send without also supplying its copy — a silently
 * grey button reads as broken.
 */
function resolveSendBlock(args: {
  readonly sandboxRefusal: string | null;
  readonly restingSandbox: ChatBoxSandbox | null;
  readonly inertForHostChange: boolean | undefined;
  readonly workspaceDisabledHint: string | null;
  readonly profileMissing: boolean;
  readonly packPreparingHint: string | null;
  readonly packBlocked: boolean;
  readonly accountHint: string | null;
  readonly profileDisabled: boolean;
  readonly defaultAccountReady: boolean;
  readonly sendDisabled: boolean | undefined;
  readonly sendDisabledHint: string | null | undefined;
}): {
  readonly sendBlocked: boolean;
  readonly sendBlockedHint: string | null;
  readonly dispatchBlocked: boolean;
  readonly fallbackCanAct: boolean;
} {
  const sendBlocked =
    args.sandboxRefusal !== null ||
    !args.defaultAccountReady ||
    args.sendDisabled === true ||
    args.profileDisabled ||
    args.profileMissing ||
    args.packBlocked ||
    args.accountHint !== null;
  return {
    sendBlocked,
    sendBlockedHint: resolveSendBlockedHint(args),
    dispatchBlocked: sendBlocked || args.inertForHostChange === true,
    fallbackCanAct:
      args.inertForHostChange !== true &&
      args.restingSandbox?.kind !== "waiting" &&
      fallbackControlsCanAct(args.sendDisabled),
  };
}

/** The sandbox's first; workspace and profile refusals before pack or caller hints. */
function resolveSendBlockedHint(args: {
  readonly sandboxRefusal: string | null;
  readonly workspaceDisabledHint: string | null;
  readonly profileMissing: boolean;
  readonly profileDisabled: boolean;
  readonly packPreparingHint: string | null;
  readonly accountHint: string | null;
  readonly defaultAccountReady: boolean;
  readonly sendDisabled: boolean | undefined;
  readonly sendDisabledHint: string | null | undefined;
}): string | null {
  if (args.sandboxRefusal !== null) return args.sandboxRefusal;
  if (args.workspaceDisabledHint !== null) return args.workspaceDisabledHint;
  if (args.profileDisabled) {
    return PROFILE_DISABLED_HINT;
  }
  if (args.profileMissing) return MISSING_PROFILE_MESSAGE;
  if (args.packPreparingHint !== null) return args.packPreparingHint;
  if (args.sendDisabled === true) return args.sendDisabledHint ?? null;
  return (
    args.accountHint ??
    (args.defaultAccountReady ? null : ACCOUNTS_LOADING_HINT)
  );
}

/**
 * Whether the provider-fallback controls (cancel a wait, choose a different
 * destination, run a manual rung, switch back) may dispatch.
 *
 * The four verbs behind those controls are plain host RPCs
 * (`components/chat/fallback/use-fallback-actions.ts`) — unlike the choice
 * LEASE beside them, which goes through the session store and is refused by
 * `canSendAction` when `access.canAct !== true`. Nothing refuses the unary
 * verbs client-side, so this is the whole gate, and it has to be the real
 * capability.
 *
 * `sendDisabled`, not `sendBlocked`. `sendBlocked` widens the caller's flag
 * with reasons a fallback action is the ESCAPE from — the profile is disabled,
 * the provider is signed out, a managed pack is preparing — and gating on it
 * would strand a chat on a destination it is no longer allowed to leave.
 *
 * `!== true` rather than `!`: `undefined` is "the caller has no opinion", which
 * is not a refusal.
 */
function fallbackControlsCanAct(sendDisabled: boolean | undefined): boolean {
  return sendDisabled !== true;
}

function composerSubmitAvailability(
  args: CanSubmitDraftArgs & {
    readonly queueWhileStopping: boolean | undefined;
    readonly phone: boolean;
    readonly canWaitForStop: boolean;
    readonly dispatchBlocked: boolean;
    /** An unsent chat's box holds a message no stored row records. */
    readonly unsentSubmittable: boolean;
    readonly awaitsAccess: boolean;
    readonly sendBlockedHint: string | null;
  },
): {
  readonly controls: {
    readonly canSubmit: boolean;
    readonly activeTurnStatus: ChatComposerProps["activeTurnStatus"];
  };
  readonly maySubmit: boolean;
  /** Why Send is off, where it says so. */
  readonly sendOffHint: string | null;
} {
  const holdsDraft =
    args.draftHasText ||
    args.draftHasImages ||
    args.draftHasFiles ||
    args.unsentSubmittable;
  const canSubmit =
    (turnForSubmit(args) !== "stopping" || args.canWaitForStop) &&
    !args.hasPendingApprovals &&
    !args.sendDisabled &&
    !args.workspaceBlocked &&
    !args.imagesUnsupported &&
    !args.attachmentPreparationPending &&
    holdsDraft;
  return {
    controls: turnControls(args, canSubmit, args.phone),
    maySubmit: canSubmit && !args.dispatchBlocked,
    // An empty box has nothing to send before the chat may be opened as after
    // it, and its Send looks the same in both.
    sendOffHint: args.awaitsAccess && !holdsDraft ? null : args.sendBlockedHint,
  };
}

function useFirstTaskSubmit(
  onSubmit:
    | ((input: ChatComposerSubmitInput) => boolean | Promise<boolean>)
    | null,
  hostId: string | null,
  chatId: string,
): ((input: ChatComposerSubmitInput) => boolean | Promise<boolean>) | null {
  const submit = useCallback(
    (input: ChatComposerSubmitInput): boolean | Promise<boolean> => {
      const accepted = onSubmit?.(input) ?? false;
      const noteSubmitted = () =>
        useFirstTaskGuideStore.getState().messageSubmitted(hostId, chatId);
      if (accepted === true) noteSubmitted();
      else if (accepted !== false) {
        // Consent asked first: the guide moves on only once the send happens.
        void accepted.then((confirmed) => {
          if (confirmed) noteSubmitted();
        });
      }
      return accepted;
    },
    [onSubmit, hostId, chatId],
  );
  return onSubmit === null ? null : submit;
}

function useStartupText(input: {
  readonly opening: boolean;
  readonly focused: boolean;
  readonly queue: boolean;
  readonly tabHostId: string;
  readonly startupInputAllowed: boolean | undefined;
  readonly applyPendingDraft: () => boolean;
}): ComposerStartupText {
  const {
    opening,
    focused,
    queue,
    tabHostId,
    startupInputAllowed,
    applyPendingDraft,
  } = input;
  // Text typed while the window was starting, when this composer is in the
  // tile the window restored. It goes into the draft as it is now: one that
  // arrived while the editor was being built is applied first.
  const startupTile = use(ComposerStartupTileContext);
  const signedInUserId = useAuthStore((state) => state.profile?.userId ?? null);
  const awaitingClaim = useSyncExternalStore(subscribeStartupEditors, () =>
    startupEditorBlocked(startupTile, tabHostId),
  );
  const foreign = useComposerDraftStore(
    (state) =>
      awaitingClaim &&
      startupTile !== null &&
      composerDraftRowIsForeign(
        selectComposerDraft(state.drafts, startupTile) ?? EMPTY_COMPOSER_DRAFT,
        tabHostId,
      ),
  );
  useLayoutEffect(() => {
    if (foreign && startupTile) rejectLocalStartupTarget(startupTile, null);
  }, [foreign, startupTile]);
  const startupBlocked = awaitingClaim || startupInputAllowed === false;
  const pendingWords = useSyncExternalStore(subscribeStartupEditors, () =>
    hasStartupText(startupTile),
  );
  const eligible = !opening && focused && !queue;
  useHoldChatPaint(eligible && pendingWords && startupBlocked);
  return useMemo<ComposerStartupText>(
    () => ({
      // Eligibility for inserting buffered text must not suppress ordinary
      // focus on an editable draft when the startup listener has no words.
      blocked: startupBlocked && pendingWords,
      observe: () => observeStartupDelivery(startupTile),
      take: (preparing) => {
        if (startupTile === null || startupBlocked || !eligible) return null;
        if (preparing && !pendingWords) return null;
        // Leave the buffer intact until the live editor shows the latest draft.
        if (hasStartupText(startupTile) && !applyPendingDraft()) return null;
        return preparing
          ? drainStartupKeys(startupTile, signedInUserId, tabHostId)
          : takeStartupKeys(startupTile, signedInUserId, tabHostId);
      },
    }),
    [
      applyPendingDraft,
      eligible,
      signedInUserId,
      startupTile,
      startupBlocked,
      pendingWords,
      tabHostId,
    ],
  );
}

function DraftHandoverNotice({
  address,
  notice,
}: {
  readonly address: ChatDraftAddress;
  readonly notice: string | null;
}): ReactNode {
  const unconfirmed = useUnconfirmedDraft(address);
  if (notice === null && !unconfirmed) return null;
  return (
    <div role="status" className="px-3 py-1 text-xs text-muted-foreground">
      {notice ?? "This may already have been sent."}
    </div>
  );
}
