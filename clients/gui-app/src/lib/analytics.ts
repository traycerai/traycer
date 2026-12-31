import posthog, { type CaptureResult, type PostHogConfig } from "posthog-js";
import {
  LAYOUT_SETTING_PROPERTY_KEYS,
  type LayoutDurationBucket,
  type LayoutSnapshotProperties,
} from "@/lib/layout/layout-diff";
import { LAYOUT_VALUE_ENUM_MEMBERS } from "@/lib/layout/layout-values";
import type { RegionId } from "@/lib/layout/region-id";
import { isMobileApp, isWebApp } from "@/lib/mobile-app";
import { ownValue } from "@/lib/own-value";
import type {
  VoiceEndReason,
  VoiceRefusal,
} from "@/stores/voice/voice-session-store";

export type AnalyticsSource =
  | "direct_ui"
  | "command_palette"
  | "keyboard_shortcut"
  | "native_menu"
  | "native_menu_accelerator"
  | "system_tray"
  | "os_jump_list_or_dock"
  | "window_chrome"
  | "notification"
  | "history"
  | "deep_link"
  | "restored_session"
  // A task's chip in a message's text: a bot's reply or an agent's transcript.
  | "message_task_chip"
  // An @-mention of a task in a sent message.
  | "message_mention_chip"
  // The app moved itself: the selected host stopped being dialable and the
  // directory re-homed the window (or handed it back when that host
  // returned). Distinct from every other source here because there was no
  // gesture at all behind it.
  | "host_failover";

export type AnalyticsWorkspaceSurface =
  | "landing"
  | "new-conversation"
  | "owner";

export type AnalyticsWorkspaceContextSource = "browse" | "recent";

export type AnalyticsBlocker =
  | "authentication"
  | "authorization"
  | "cancelled"
  | "conflict"
  | "host_incompatible"
  | "host_unavailable"
  | "invalid_input"
  | "migration"
  | "network"
  | "not_found"
  | "permission"
  | "provider_unavailable"
  | "rate_limit"
  | "setup"
  | "timeout"
  | "unsupported"
  /**
   * The host DECLINED the operation and said why, as data.
   *
   * Prefixed rather than folded into `setup` or `unsupported` because it is a
   * different kind of fact from every member above it: those classify a
   * FAILURE the client inferred from an error, while this one reports a
   * refusal the host stated in a typed response arm
   * (`epic.create@1.1`'s `refusal.kind`). Collapsing it would put a
   * deliberate, remediable answer in the same bucket as a transport fault, and
   * the funnel could no longer tell "we could not reach the host" from "the
   * host told us it holds no usable local store".
   *
   * The `refused:` prefix carries the refusal KIND, so a new kind is a new
   * member here rather than a silent re-use of this one - the same trade
   * `epicCreateRefusalKindSchema` makes on the wire, where an unrecognised
   * kind costs a minor.
   */
  | "refused:local-store-unavailable"
  /**
   * `epic.create@1.2` / `epic.createChat@1.2`: the host could not find bytes
   * for an image hash the request referenced, in the epic store or in the
   * requester's draft tier. Its own member rather than a re-use of the one
   * above, exactly as the rule there says: the `refused:` prefix carries the
   * KIND, so the funnel keeps telling "no usable local store" from "the bytes
   * were not where we said they were" - two refusals with different remedies
   * (a rebind the person performs, versus a re-upload the client performs).
   */
  | "refused:missing-attachment-bytes"
  | "refused:mismatch"
  | "refused:task-refused"
  | "abandoned:epoch-replaced"
  | "abandoned:create-failed"
  | "unknown";

export type AnalyticsCommand =
  | "create_task"
  | "create_chat"
  | "duplicate_tab"
  | "history_back"
  | "history_forward"
  | "open_artifact"
  | "open_bot"
  | "open_chat"
  | "open_diff"
  | "open_file"
  | "open_logs"
  | "open_settings"
  | "open_task"
  | "open_terminal"
  | "install_host_update"
  | "report_issue"
  | "restart_host"
  | "switch_task";

export type AnalyticsSettingsSection =
  | "agents"
  | "alerts"
  | "app-diagnostics"
  | "app-notifications"
  | "appearance"
  | "delete-account"
  | "dev-artifact-proof"
  | "dev-canvas-proof"
  | "devices"
  | "diagnostics"
  | "environments"
  | "fallback"
  | "general"
  | "getting-started"
  | "browser"
  | "browser-agent-access"
  | "credits"
  | "mcp-servers"
  | "members"
  | "skills"
  | "agent-definitions"
  | "machine-setup"
  | "host"
  | "keybindings"
  | "layout"
  | "link-phone"
  | "notifications"
  | "opening-behavior"
  | "permissions"
  | "message-review"
  | "providers"
  | "sandboxes"
  | "secrets"
  | "shell"
  | "storage"
  | "usage"
  | "worktrees";

export type AnalyticsArtifactKind =
  | "review"
  | "spec"
  | "story"
  | "ticket"
  | "html"
  | "canvas"
  | "file";

/** Which usage surface ran the image export. Deliberately NOT
 * `AnalyticsSource`: that union names the UI gesture that reached a feature
 * (menu, palette, shortcut), while this names the surface whose region was
 * captured - an export is always a direct button press, so the gesture axis
 * carries no signal here. */
export type AnalyticsUsageImageExportSource =
  | "epic_dialog"
  | "settings"
  | "task_dashboard";

/** The images the "share on X" dialog offers. */
export type AnalyticsShareImage = "setup" | "screen" | "usage" | "team";

/** The fixed phrase family a thank-you matched (`gratitude-match.ts`). */
export type AnalyticsShareMatchKey =
  | "thank_you"
  | "appreciate"
  | "great_job"
  | "amazing"
  | "nailed_it"
  | "perfect"
  | "love_it"
  | "legend"
  | "hype"
  | "emoji";

/** The ready-made post lines' ids (`share-on-x-lines.ts`). */
export type AnalyticsShareLineId =
  | "line_01"
  | "line_02"
  | "line_03"
  | "line_04"
  | "line_05"
  | "line_06"
  | "line_07"
  | "line_08"
  | "line_09"
  | "line_10"
  | "line_11"
  | "line_12"
  | "line_13"
  | "line_14"
  | "line_15"
  | "line_16"
  | "line_17"
  | "line_18"
  | "line_19"
  | "line_20";

const ANALYTICS_SHARE_LINE_IDS = new Set<string>(
  Array.from(
    { length: 20 },
    (_, index) => `line_${String(index + 1).padStart(2, "0")}`,
  ),
);

/**
 * Mirrors the protocol's `EditorId` registry. Spelled out rather than derived
 * so a wire-level addition is a deliberate analytics decision: the union is a
 * reported dimension, and widening it silently would put a value into the
 * warehouse that no dashboard was built to expect.
 */
export type AnalyticsEditor =
  | "code-oss"
  | "cursor"
  | "vscode"
  | "vscodium"
  | "windsurf"
  | "zed";

export type AnalyticsHarness =
  | "amp"
  | "antigravity"
  | "claude"
  | "codex"
  | "commandcode"
  | "copilot"
  | "cursor"
  | "devin"
  | "droid"
  | "grok"
  | "hermes"
  | "huggingface"
  | "kilocode"
  | "kimi"
  | "kiro"
  | "omp"
  | "opencode"
  | "openrouter"
  | "pi"
  | "qwen"
  | "reasonix"
  | "traycer";

/** Product vocabulary only - never the internal host/app-local/global source
 * seam. Callers pass `MergedNotificationRow.category`, which the projection
 * has already assigned from the row's source or, where its kind names its own
 * category, from the kind. */
export type AnalyticsNotificationCategory = "task" | "collaboration" | "system";

/** Bounded count buckets for every notification-analytics count. `unknown`
 * is legal only when an exact composite count cannot be formed (host
 * summary unavailable) - never as a generic "didn't bother computing it"
 * escape hatch. */
export type AnalyticsCountBucket =
  | "unknown"
  | "0"
  | "1"
  | "2-5"
  | "6-20"
  | "21+";

export type AnalyticsNotificationEntryPoint = Extract<
  AnalyticsSource,
  "direct_ui" | "notification"
>;

export type AnalyticsNotificationHostState = "exact" | "unknown";

export type AnalyticsNotificationFilter =
  | "unread_only"
  | "needs_action"
  | "failure"
  | "done"
  | "info"
  | AnalyticsNotificationCategory;

export type AnalyticsNotificationSection = "attention" | "recent";

export type AnalyticsNotificationSurface =
  | "center"
  | "toast"
  | "native"
  | "strip";

export type AnalyticsNotificationAcknowledgmentSource =
  | "explicit_action"
  | "activation";

export type AnalyticsNotificationOutcome = "success" | "failure";

/** Maps a count to one of the fixed buckets `0`, `1`, `2-5`, `6-20`, `21+`.
 * Pass `null` when the exact composite count cannot be formed (e.g. the host
 * summary is unavailable) to get `"unknown"` - never derive `"unknown"` from
 * the numeric value itself. */
export function analyticsCountBucket(
  count: number | null,
): AnalyticsCountBucket {
  if (count === null) return "unknown";
  if (count <= 0) return "0";
  if (count === 1) return "1";
  if (count <= 5) return "2-5";
  if (count <= 20) return "6-20";
  return "21+";
}

export type AnalyticsDraftSurface = "start_page" | "avatar_menu";
export type AnalyticsDraftInput = "keyboard" | "pointer";
export type AnalyticsDraftEntryPoint =
  | "button"
  | "shortcut"
  | "palette"
  | "menu";
export type AnalyticsDraftKind = "start_page" | "chat" | "new_agent";
export type AnalyticsDraftAge = "under_1h" | "1h_24h" | "1d_7d" | "over_7d";

/** Where Call was pressed: a conversation's message box, or a start page's. */
export type AnalyticsCallSurface = "chat" | "start_page";

/** Why a call never connected; `cancelled` is one ended while it dialled. */
export type AnalyticsCallFailure = VoiceRefusal | "cancelled";
/**
 * `app-closed`: the app quit, reloaded or crashed during the call. Reported
 * at the next start, dated when the length was last saved.
 */
export type AnalyticsCallEnd = VoiceEndReason | "app-closed";

/** Session age of the renderer process at sample time. Resource retention
 * bugs show up as heap correlating with this bucket, so it is the axis every
 * resource sample must carry. */
export type AnalyticsSessionAgeBucket =
  | "under_1h"
  | "1_to_4h"
  | "4_to_12h"
  | "over_12h";

/** Escalating JS-heap pressure bands. `critical` sits below the renderer's
 * 4 GB old-space ceiling with room to still report before an OOM. */
export type AnalyticsResourcePressureTier = "elevated" | "high" | "critical";

/** The steps of the setup, as the usage numbers name them. A step the union
 * does not carry is dropped by the allowed-values pinning below. */
export type AnalyticsOnboardingStep =
  | "providers"
  | "session-import"
  | "welcome";

/** Which surface opened the import wizard - onboarding act or Settings. */
export type AnalyticsSessionImportSurface = "dialog" | "onboarding";

export type AnalyticsProviderOperation =
  | "api_key"
  | "custom_path"
  | "enabled"
  | "env_override"
  | "profile"
  | "selection";

export type AnalyticsProvider =
  | "amp"
  | "antigravity"
  | "claude-code"
  | "codex"
  | "commandcode"
  | "copilot"
  | "cursor"
  | "devin"
  | "droid"
  | "grok"
  | "hermes"
  | "huggingface"
  | "kilocode"
  | "kimi"
  | "kiro"
  | "omp"
  | "opencode"
  | "openrouter"
  | "pi"
  | "qwen"
  | "reasonix"
  | "traycer";

/**
 * A role a share event reports. The retired view-only role is absent: no
 * share can name it, so no event can carry it.
 */
export type AnalyticsRole = "editor" | "owner";

export type AnalyticsSetting =
  | "allowPrereleaseUpdates"
  | "agentBrowserAccess"
  | "agentOfficeDefaultView"
  | "useTraycerMemories"
  | "agentTabSurfacing"
  | "agentWorktreeCreate"
  | "worktreeRecoverMissing"
  | "artifactIconColorMode"
  | "artifactIconColors"
  | "catalogProbeTimeout"
  | "catalogProbeTimeoutSameForAll"
  | "claudeSessionName"
  | "closeMigrationWindowWhenDone"
  | "codeFontFamily"
  | "codeFontSize"
  | "contextIndicatorStyle"
  | "defaultChatView"
  | "defaultEditor"
  | "defaultPermission"
  | "defaultReasoning"
  | "defaultSelection"
  | "defaultServiceTier"
  | "diffViewerPreferences"
  | "linkOpen"
  | "browserSearchEngine"
  | "callVoice"
  | "pinnedContextBreakdownFields"
  // The ORDER of the pinned breakdown rows, which is a complete order over
  // every field and not the selected subset `pinnedContextBreakdownFields`
  // carries.
  | "pinnedContextBreakdownOrder"
  | "pointerCursors"
  | "preventSleepWhileRunning"
  | "quoteReplyEnabled"
  | "showGreeting"
  | "showRecentHistory"
  | "startPageWallpaper"
  | "startPageWallpaperCurated"
  | "startPageWallpaperTint"
  | "steerOnModEnterEnabled"
  | "askBeforeArchivingBot"
  | "askBeforeDeletingBot"
  | "askBeforeEndingTurn"
  | "storageArchivedChats"
  | "storageChats"
  | "storageFileEditSnapshots"
  | "storageIdleTasks"
  | "summonHotkeyChord"
  | "summonHotkeyEnabled"
  | "terminalCursorBlink"
  | "terminalCursorStyle"
  | "terminalFontFamily"
  | "terminalFontSize"
  | "theme"
  | "tilePlacement"
  | "themePreset"
  | "tracyEnabled"
  | "uiFontFamily"
  | "uiFontSize"
  | "voiceInputEnabled"
  | "voiceLanguage";

/**
 * The five host lifecycle modes (`HostLifecycleMode`), restated here because
 * the protocol module that owns them also imports `node:path`, so the renderer
 * can only import it as a type.
 */
export type AnalyticsHostLifecycleMode =
  | "background"
  | "ask"
  | "stop-if-idle"
  | "linked"
  | "none";

/**
 * Who wrote a lifecycle mode: a renderer surface, or `cli` for a
 * `traycer host lifecycle set` the desktop observed.
 */
export type AnalyticsHostLifecycleSource =
  | "settings"
  | "quit-modal"
  | "no-host-card"
  | "cli";

export type AnalyticsTheme =
  | "mode:dark"
  | "mode:light"
  | "mode:system"
  | "preset:amoled"
  | "preset:ayu"
  | "preset:blue"
  | "preset:catppuccin"
  | "preset:dracula"
  | "preset:everforest"
  | "preset:github"
  | "preset:green"
  | "preset:gruvbox"
  | "preset:neutral"
  | "preset:nord"
  | "preset:orange"
  | "preset:pink"
  | "preset:rose"
  | "preset:tokyo-night"
  | "preset:traycer-green"
  | "preset:violet";

export enum AnalyticsEvent {
  AppOpened = "app_opened",
  SignInStarted = "sign_in_started",
  SignInApprovalOpened = "sign_in_approval_opened",
  SignInSucceeded = "sign_in_succeeded",
  SignInFailed = "sign_in_failed",
  SignOutRequested = "sign_out_requested",
  HostSetupStarted = "host_setup_started",
  HostSetupSucceeded = "host_setup_succeeded",
  HostSetupFailed = "host_setup_failed",
  HostFailover = "host_failover_moved",
  HostRecovered = "host_recovered",
  HostUpdateStarted = "host_update_started",
  HostUpdateSucceeded = "host_update_succeeded",
  HostUpdateFailed = "host_update_failed",
  HostUpdateSnoozed = "host_update_snoozed",
  OnboardingStarted = "onboarding_started",
  OnboardingNavigated = "onboarding_navigated",
  OnboardingCompleted = "onboarding_completed",
  OnboardingSkipped = "onboarding_skipped",
  OnboardingThemeChanged = "onboarding_theme_changed",
  SessionImportStarted = "session_import_started",
  AgentGuideSaved = "agent_guide_saved",
  ProviderProfileLinkStarted = "provider_profile_link_started",
  ProviderProfileLinkSucceeded = "provider_profile_link_succeeded",
  ProviderProfileLinkFailed = "provider_profile_link_failed",
  ProviderProfileLinkCancelled = "provider_profile_link_cancelled",
  ProviderConfigurationChanged = "provider_configuration_changed",
  AccountContextChanged = "account_context_changed",
  SubscriptionRefreshed = "subscription_refreshed",
  SubscriptionManagementOpened = "subscription_management_opened",
  TaskCreationStarted = "task_creation_started",
  TaskCreated = "task_created",
  TaskCreationFailed = "task_creation_failed",
  TaskOpened = "task_opened",
  TaskRenamed = "task_renamed",
  TaskDeleted = "task_deleted",
  TaskShared = "task_shared",
  AttachmentAdded = "attachment_added",
  AttachmentRemoved = "attachment_removed",
  AttachmentRejected = "attachment_rejected",
  WorkspaceFolderAdded = "workspace_folder_added",
  WorkspaceFolderRemoved = "workspace_folder_removed",
  WorkspacePrimaryChanged = "workspace_primary_changed",
  WorkspaceContextAdded = "workspace_context_added",
  WorkspaceMovedToRecent = "workspace_moved_to_recent",
  WorkspaceRecentForgotten = "workspace_recent_forgotten",
  WorkspaceFileOpened = "workspace_file_opened",
  WorkspaceOpenedInEditor = "workspace_opened_in_editor",
  // A PDF hit the 20 MiB asset-stream cap and fell back to "Open
  // Externally" - the metric that decides whether the cap needs a
  // per-type raise or range streaming (PDF preview design, Q6).
  PdfPreviewTooLarge = "pdf_preview_too_large",
  // The Word-document counterpart, recorded on the same failure path.
  DocxPreviewTooLarge = "docx_preview_too_large",
  WorktreeCreated = "worktree_created",
  WorktreeImported = "worktree_imported",
  WorktreeSelected = "worktree_selected",
  WorktreeDeleted = "worktree_deleted",
  WorktreesBulkDeleted = "worktrees_bulk_deleted",
  SetupScriptsOpened = "setup_scripts_opened",
  SetupScriptsSaved = "setup_scripts_saved",
  SetupScriptsRetryStarted = "setup_scripts_retry_started",
  ChatOpened = "chat_opened",
  ChatMessageSent = "chat_message_sent",
  ChatMessageEdited = "chat_message_edited",
  ChatMessageSuffixDeleted = "chat_message_suffix_deleted",
  ChatForked = "chat_forked",
  ChatStopped = "chat_stopped",
  ChatBackgroundItemStopped = "chat_background_item_stopped",
  ChatQueuePaused = "chat_queue_paused",
  ChatQueueResumed = "chat_queue_resumed",
  ChatQueueItemEdited = "chat_queue_item_edited",
  ChatQueueItemReordered = "chat_queue_item_reordered",
  ChatQueueItemCancelled = "chat_queue_item_cancelled",
  ChatQueueItemSteered = "chat_queue_item_steered",
  ApprovalDecided = "approval_decided",
  FileEditApprovalDecided = "file_edit_approval_decided",
  CheckpointRestored = "checkpoint_restored",
  InterviewAnswered = "interview_answered",
  FileChangesReverted = "file_changes_reverted",
  DiffOpened = "diff_opened",
  HarnessChanged = "harness_changed",
  CommandPaletteOpened = "command_palette_opened",
  CommandExecuted = "command_executed",
  HistoryNavigationUsed = "history_navigation_used",
  TabCreated = "tab_created",
  TabDuplicated = "tab_duplicated",
  TabSplit = "tab_split",
  AgentTabSurfaced = "agent_tab_surfaced",
  TabMoved = "tab_moved",
  TabClosed = "tab_closed",
  ArtifactCreated = "artifact_created",
  ArtifactOpened = "artifact_opened",
  ArtifactRenamed = "artifact_renamed",
  ArtifactStatusChanged = "artifact_status_changed",
  ArtifactDeleted = "artifact_deleted",
  ArtifactExported = "artifact_exported",
  UsageImageExported = "usage_image_exported",
  SharePromptShown = "share_prompt_shown",
  SharePromptDismissed = "share_prompt_dismissed",
  ShareOptedOut = "share_opted_out",
  ShareDialogOpened = "share_dialog_opened",
  ShareLineSelected = "share_line_selected",
  ShareTextCopied = "share_text_copied",
  ShareImageCopied = "share_image_copied",
  ShareXOpened = "share_x_opened",
  CommentCreated = "comment_created",
  CommentReplied = "comment_replied",
  CommentEdited = "comment_edited",
  CommentResolved = "comment_resolved",
  CommentReopened = "comment_reopened",
  CommentDeleted = "comment_deleted",
  ShareInviteSent = "share_invite_sent",
  ShareRoleChanged = "share_role_changed",
  ShareAccessRevoked = "share_access_revoked",
  DraftsListOpened = "drafts_list_opened",
  DraftOpened = "draft_opened",
  DraftsFilterChanged = "drafts_filter_changed",
  DraftCopied = "draft_copied",
  DraftDeleted = "draft_deleted",
  DraftDeleteUndone = "draft_delete_undone",
  McpAppCall = "mcp_app_call",
  NotificationCenterOpened = "notification_center_opened",
  NotificationFilterChanged = "notification_filter_changed",
  NotificationActivationCompleted = "notification_activation_completed",
  NotificationMarkedRead = "notification_marked_read",
  NotificationsMarkedAllRead = "notifications_marked_all_read",
  NotificationPageLoaded = "notification_page_loaded",
  NotificationNewRevealed = "notification_new_revealed",
  TerminalOpened = "terminal_opened",
  TerminalRenamed = "terminal_renamed",
  TerminalKilled = "terminal_killed",
  AgentStopped = "agent_stopped",
  VoiceEnabled = "voice_enabled",
  VoiceDisabled = "voice_disabled",
  VoiceDictationStarted = "voice_dictation_started",
  VoiceDictationStopped = "voice_dictation_stopped",
  VoiceDictationCancelled = "voice_dictation_cancelled",
  VoicePermissionResolved = "voice_permission_resolved",
  VoiceCaptureFailed = "voice_capture_failed",
  VoiceTranscriptionSucceeded = "voice_transcription_succeeded",
  VoiceTranscriptionFailed = "voice_transcription_failed",
  CallStarted = "call_started",
  CallConnected = "call_connected",
  CallFailed = "call_failed",
  CallEnded = "call_ended",
  SettingsOpened = "settings_opened",
  SettingChanged = "setting_changed",
  // Layout is deliberately the one Settings section that fires no
  // per-control `setting_changed`: these three replace it (L-46, L-54).
  LayoutSnapshot = "layout_snapshot",
  LayoutEditorSession = "layout_editor_session",
  LayoutQuickVerb = "layout_quick_verb",
  UpdateDownloadStarted = "update_download_started",
  UpdateDownloadSucceeded = "update_download_succeeded",
  UpdateRestartRequested = "update_restart_requested",
  UpdateInstallGuidanceOpened = "update_install_guidance_opened",
  UpdateFailed = "update_failed",
  ReportIssueOpened = "report_issue_opened",
  ReportIssueBlocked = "report_issue_blocked",
  ReportIssuePrivateSubmit = "report_issue_private_submit",
  ReportIssuePublicOpenAttempted = "report_issue_public_open_attempted",
  AppQuitRequested = "app_quit_requested",
  TabCloseBlocked = "tab_close_blocked",
  AppResourceSample = "app_resource_sample",
  AppResourcePressure = "app_resource_pressure",
  HostLifecycleModeSet = "host_lifecycle_mode_set",
  HostQuitDecision = "host_quit_decision",
}

type SourceProperties = { readonly source: AnalyticsSource };
type BlockedProperties = SourceProperties & {
  readonly blocker: AnalyticsBlocker;
};
/**
 * Shared body of both resource events, so a periodic sample and a pressure
 * crossing are directly comparable in one query. A `null` measurement means
 * the runtime cannot report it (no desktop bridge, or a build without
 * `performance.memory`) - never "we skipped computing it".
 */
type ResourceMeasurementProperties = {
  readonly js_heap_mb: number;
  readonly js_heap_limit_mb: number | null;
  readonly heap_slope_mb_per_h: number | null;
  readonly session_age_bucket: AnalyticsSessionAgeBucket;
  readonly open_tabs: number;
};
type WorkspaceKind = "local" | "unknown" | "worktree";
export type AnalyticsTargetKind =
  | "artifact"
  | "chat"
  | "diff"
  | "file"
  | "task"
  | "terminal";

export function analyticsTargetForCanvasTileType(
  tileType: string,
): AnalyticsTargetKind | null {
  switch (tileType) {
    case "chat":
      return "chat";
    case "terminal":
      return "terminal";
    case "workspace-file":
      return "file";
    case "git-diff":
    case "snapshot-diff":
      return "diff";
    case "spec":
    case "ticket":
    case "story":
    case "review":
    case "html":
    case "canvas":
    case "file":
      return "artifact";
    default:
      return null;
  }
}

export function analyticsArtifactKindForCanvasTileType(
  tileType: string,
): AnalyticsArtifactKind | null {
  switch (tileType) {
    case "review":
    case "spec":
    case "story":
    case "ticket":
    case "html":
    case "canvas":
    case "file":
      return tileType;
    default:
      return null;
  }
}

export interface AnalyticsEventProperties {
  readonly [AnalyticsEvent.AppOpened]: SourceProperties & {
    readonly launch_reason: "normal" | "update_restart";
    readonly restored_tabs: boolean;
  };
  readonly [AnalyticsEvent.SignInStarted]: SourceProperties;
  readonly [AnalyticsEvent.SignInApprovalOpened]: SourceProperties;
  readonly [AnalyticsEvent.SignInSucceeded]: null;
  // Deliberately source-less: success/failure are emitted from the terminal
  // auth transition inside AuthService, where the originating UI gesture is
  // unknown; funnels take `source` from `sign_in_started`.
  readonly [AnalyticsEvent.SignInFailed]: {
    readonly blocker: AnalyticsBlocker;
  };
  readonly [AnalyticsEvent.SignOutRequested]: SourceProperties;
  readonly [AnalyticsEvent.HostSetupStarted]: {
    readonly reason: "launch" | "recovery" | "reinstall" | "update";
  };
  readonly [AnalyticsEvent.HostSetupSucceeded]: {
    readonly reason: "launch" | "recovery" | "reinstall" | "update";
  };
  readonly [AnalyticsEvent.HostSetupFailed]: BlockedProperties;
  /**
   * The DERIVATION moved the app, with no gesture behind it - the selection
   * authority's `failover` / `recovery` cause. Property-less
   * on purpose: what happened is the whole event, and a host id here would be
   * an identifier for a machine, attached to a signal nobody segments by.
   */
  readonly [AnalyticsEvent.HostFailover]: null;
  readonly [AnalyticsEvent.HostRecovered]: null;
  readonly [AnalyticsEvent.HostUpdateStarted]: SourceProperties;
  readonly [AnalyticsEvent.HostUpdateSucceeded]: null;
  readonly [AnalyticsEvent.HostUpdateFailed]: {
    readonly blocker: AnalyticsBlocker;
  };
  readonly [AnalyticsEvent.HostUpdateSnoozed]: SourceProperties;
  readonly [AnalyticsEvent.OnboardingStarted]: {
    readonly mode: "first_run";
  };
  readonly [AnalyticsEvent.OnboardingNavigated]: {
    readonly direction: "back" | "continue";
    readonly step: AnalyticsOnboardingStep;
  };
  readonly [AnalyticsEvent.OnboardingCompleted]: {
    readonly last_step: AnalyticsOnboardingStep;
  };
  readonly [AnalyticsEvent.OnboardingSkipped]: {
    readonly last_step: AnalyticsOnboardingStep;
  };
  readonly [AnalyticsEvent.OnboardingThemeChanged]: {
    readonly theme: AnalyticsTheme;
  };
  /**
   * A user submitted the session-import wizard. The counts are what the
   * feature is judged on - how much work people actually bring over, and from
   * how many repos - and `surface` separates first-run adoption from the
   * later Settings path.
   */
  readonly [AnalyticsEvent.SessionImportStarted]: {
    readonly surface: AnalyticsSessionImportSurface;
    readonly session_count: number;
    readonly group_count: number;
  };
  readonly [AnalyticsEvent.AgentGuideSaved]: { readonly customized: boolean };
  readonly [AnalyticsEvent.ProviderProfileLinkStarted]: SourceProperties & {
    readonly provider: AnalyticsProvider;
    readonly mode: "create" | "reauth";
  };
  readonly [AnalyticsEvent.ProviderProfileLinkSucceeded]: {
    readonly provider: AnalyticsProvider;
    readonly mode: "create" | "reauth";
  };
  readonly [AnalyticsEvent.ProviderProfileLinkFailed]: {
    readonly provider: AnalyticsProvider;
    readonly mode: "create" | "reauth";
    readonly blocker: AnalyticsBlocker;
  };
  readonly [AnalyticsEvent.ProviderProfileLinkCancelled]: {
    readonly provider: AnalyticsProvider;
    readonly mode: "create" | "reauth";
  };
  readonly [AnalyticsEvent.ProviderConfigurationChanged]: {
    readonly operation: AnalyticsProviderOperation;
  };
  readonly [AnalyticsEvent.AccountContextChanged]: {
    readonly context: "personal" | "team";
  };
  readonly [AnalyticsEvent.SubscriptionRefreshed]: SourceProperties;
  readonly [AnalyticsEvent.SubscriptionManagementOpened]: SourceProperties;
  readonly [AnalyticsEvent.TaskCreationStarted]: SourceProperties & {
    readonly mode: "chat";
    readonly workspace_count: number;
  };
  readonly [AnalyticsEvent.TaskCreated]: {
    readonly mode: "chat";
  };
  readonly [AnalyticsEvent.TaskCreationFailed]: BlockedProperties & {
    readonly mode: "chat";
  };
  readonly [AnalyticsEvent.TaskOpened]: SourceProperties;
  readonly [AnalyticsEvent.TaskRenamed]: SourceProperties;
  readonly [AnalyticsEvent.TaskDeleted]: SourceProperties & {
    readonly cleanup_worktrees: boolean;
  };
  readonly [AnalyticsEvent.TaskShared]: null;
  readonly [AnalyticsEvent.AttachmentAdded]: {
    readonly kind: "image";
    readonly surface: "draft" | "chat";
  };
  readonly [AnalyticsEvent.AttachmentRemoved]: {
    readonly kind: "image";
    readonly surface: "draft" | "chat";
  };
  readonly [AnalyticsEvent.AttachmentRejected]: {
    readonly kind: "image";
    readonly surface: "draft" | "chat";
    readonly blocker: AnalyticsBlocker;
  };
  readonly [AnalyticsEvent.WorkspaceFolderAdded]: SourceProperties & {
    readonly workspace_kind: WorkspaceKind;
  };
  readonly [AnalyticsEvent.WorkspaceFolderRemoved]: SourceProperties & {
    readonly workspace_kind: WorkspaceKind;
  };
  readonly [AnalyticsEvent.WorkspacePrimaryChanged]: SourceProperties;
  readonly [AnalyticsEvent.WorkspaceContextAdded]: {
    readonly source: AnalyticsWorkspaceContextSource;
    readonly outcome: "succeeded" | "failed";
    readonly surface: AnalyticsWorkspaceSurface;
  };
  readonly [AnalyticsEvent.WorkspaceMovedToRecent]: {
    readonly surface: AnalyticsWorkspaceSurface;
  };
  readonly [AnalyticsEvent.WorkspaceRecentForgotten]: {
    readonly surface: AnalyticsWorkspaceSurface;
  };
  readonly [AnalyticsEvent.WorkspaceFileOpened]: SourceProperties;
  readonly [AnalyticsEvent.PdfPreviewTooLarge]: {
    /** Which asset-stream surface the over-cap PDF was requested from. */
    readonly surface: "workspace" | "git-old" | "git-new";
  };
  readonly [AnalyticsEvent.DocxPreviewTooLarge]: {
    readonly surface: "workspace" | "git-old" | "git-new";
  };
  readonly [AnalyticsEvent.WorkspaceOpenedInEditor]: SourceProperties & {
    readonly editor: AnalyticsEditor;
  };
  readonly [AnalyticsEvent.WorktreeCreated]: SourceProperties;
  readonly [AnalyticsEvent.WorktreeImported]: SourceProperties;
  readonly [AnalyticsEvent.WorktreeSelected]: SourceProperties;
  readonly [AnalyticsEvent.WorktreeDeleted]:
    | { readonly outcome: "failed"; readonly blocker: AnalyticsBlocker }
    | { readonly outcome: "succeeded"; readonly blocker: null };
  readonly [AnalyticsEvent.WorktreesBulkDeleted]: {
    readonly requested_count: number;
    readonly succeeded_count: number;
    readonly failed_count: number;
  };
  readonly [AnalyticsEvent.SetupScriptsOpened]: SourceProperties;
  readonly [AnalyticsEvent.SetupScriptsSaved]: {
    readonly script_count: number;
  };
  readonly [AnalyticsEvent.SetupScriptsRetryStarted]: SourceProperties;
  readonly [AnalyticsEvent.ChatOpened]: SourceProperties;
  readonly [AnalyticsEvent.ChatMessageSent]: {
    readonly harness: AnalyticsHarness;
  };
  readonly [AnalyticsEvent.ChatMessageEdited]: null;
  readonly [AnalyticsEvent.ChatMessageSuffixDeleted]: null;
  readonly [AnalyticsEvent.ChatForked]: SourceProperties & {
    readonly include_history: boolean;
  };
  readonly [AnalyticsEvent.ChatStopped]: {
    readonly scope: "current" | "with_children";
  };
  readonly [AnalyticsEvent.ChatBackgroundItemStopped]: {
    readonly scope: "one" | "all" | "session";
  };
  readonly [AnalyticsEvent.ChatQueuePaused]: null;
  readonly [AnalyticsEvent.ChatQueueResumed]: null;
  readonly [AnalyticsEvent.ChatQueueItemEdited]: null;
  readonly [AnalyticsEvent.ChatQueueItemReordered]: null;
  readonly [AnalyticsEvent.ChatQueueItemCancelled]: null;
  readonly [AnalyticsEvent.ChatQueueItemSteered]: {
    readonly settings_changed: boolean;
  };
  readonly [AnalyticsEvent.ApprovalDecided]: {
    readonly decision: "approved" | "denied";
  };
  readonly [AnalyticsEvent.FileEditApprovalDecided]: {
    readonly decision: "approved" | "denied";
  };
  readonly [AnalyticsEvent.CheckpointRestored]: {
    readonly revert_artifacts: boolean;
  };
  readonly [AnalyticsEvent.InterviewAnswered]: {
    readonly answer_count: number;
  };
  readonly [AnalyticsEvent.FileChangesReverted]: {
    readonly file_count: number;
    readonly revert_artifacts: boolean;
  };
  readonly [AnalyticsEvent.DiffOpened]: SourceProperties & {
    readonly scope: "all" | "file";
  };
  readonly [AnalyticsEvent.HarnessChanged]: {
    readonly from: AnalyticsHarness;
    readonly to: AnalyticsHarness;
  };
  readonly [AnalyticsEvent.CommandPaletteOpened]: null;
  readonly [AnalyticsEvent.CommandExecuted]: SourceProperties & {
    readonly command: AnalyticsCommand;
  };
  readonly [AnalyticsEvent.HistoryNavigationUsed]: {
    readonly direction: "back" | "forward";
  };
  readonly [AnalyticsEvent.TabCreated]: {
    readonly target: AnalyticsTargetKind;
  };
  readonly [AnalyticsEvent.TabDuplicated]: {
    readonly target: AnalyticsTargetKind;
  };
  readonly [AnalyticsEvent.TabSplit]: { readonly target: AnalyticsTargetKind };
  readonly [AnalyticsEvent.AgentTabSurfaced]: {
    readonly disposition: "float" | "tile" | "suppress";
    readonly disposition_reason:
      | "mode-off"
      | "manual-pip-active"
      | "pip-epic-hidden"
      | null;
  };
  readonly [AnalyticsEvent.TabMoved]: { readonly target: AnalyticsTargetKind };
  readonly [AnalyticsEvent.TabClosed]: { readonly target: AnalyticsTargetKind };
  readonly [AnalyticsEvent.ArtifactCreated]: {
    readonly kind: AnalyticsArtifactKind;
  };
  readonly [AnalyticsEvent.ArtifactOpened]: SourceProperties & {
    readonly kind: AnalyticsArtifactKind;
  };
  readonly [AnalyticsEvent.ArtifactRenamed]: null;
  readonly [AnalyticsEvent.ArtifactStatusChanged]: {
    readonly kind: AnalyticsArtifactKind;
    readonly status: 0 | 1 | 2;
  };
  readonly [AnalyticsEvent.ArtifactDeleted]: null;
  readonly [AnalyticsEvent.ArtifactExported]: {
    readonly format: "markdown" | "pdf";
    readonly artifact_count: number;
    readonly include_nested: boolean;
  };
  readonly [AnalyticsEvent.UsageImageExported]: {
    readonly action: "copy" | "download" | "share";
    readonly source: AnalyticsUsageImageExportSource;
  };
  readonly [AnalyticsEvent.SharePromptShown]: {
    readonly trigger: "gratitude";
    readonly match_key: AnalyticsShareMatchKey;
    readonly showing: number;
  };
  readonly [AnalyticsEvent.SharePromptDismissed]: {
    readonly via: "timeout" | "remind_later" | "close";
  };
  readonly [AnalyticsEvent.ShareOptedOut]: {
    readonly from: "toast" | "dialog";
  };
  readonly [AnalyticsEvent.ShareDialogOpened]: {
    readonly source: "toast";
    readonly screen_captured: boolean;
  };
  readonly [AnalyticsEvent.ShareLineSelected]: {
    readonly line_id: AnalyticsShareLineId;
    readonly position: number;
  };
  readonly [AnalyticsEvent.ShareTextCopied]: {
    readonly line_id: AnalyticsShareLineId;
    readonly edited: boolean;
  };
  readonly [AnalyticsEvent.ShareImageCopied]: {
    readonly image: AnalyticsShareImage;
  };
  readonly [AnalyticsEvent.ShareXOpened]: {
    readonly line_id: AnalyticsShareLineId;
    readonly edited: boolean;
    readonly image: AnalyticsShareImage | "none";
    readonly char_count: number;
  };
  readonly [AnalyticsEvent.CommentCreated]: {
    readonly has_mention: boolean;
    /** Both `null` for a comment that shows only once it is saved. */
    readonly press_to_pin_ms: number | null;
    readonly press_to_saved_ms: number | null;
  };
  readonly [AnalyticsEvent.CommentReplied]: { readonly has_mention: boolean };
  readonly [AnalyticsEvent.CommentEdited]: null;
  readonly [AnalyticsEvent.CommentResolved]: null;
  readonly [AnalyticsEvent.CommentReopened]: null;
  readonly [AnalyticsEvent.CommentDeleted]: null;
  readonly [AnalyticsEvent.ShareInviteSent]: {
    readonly target: "person" | "team";
    readonly role: AnalyticsRole;
  };
  readonly [AnalyticsEvent.ShareRoleChanged]: {
    readonly target: "person" | "team";
    readonly role: AnalyticsRole;
  };
  readonly [AnalyticsEvent.ShareAccessRevoked]: {
    readonly target: "person" | "team";
  };
  readonly [AnalyticsEvent.DraftsListOpened]: {
    readonly surface: AnalyticsDraftSurface;
    readonly entry_point: AnalyticsDraftEntryPoint;
    readonly draft_count: AnalyticsCountBucket;
  };
  readonly [AnalyticsEvent.DraftOpened]: {
    readonly surface: AnalyticsDraftSurface;
    readonly draft_kind: AnalyticsDraftKind;
    readonly input: AnalyticsDraftInput;
    readonly already_open: boolean;
    readonly draft_age: AnalyticsDraftAge;
    /** Whether the search box held text; never the text itself. */
    readonly used_search: boolean;
  };
  readonly [AnalyticsEvent.DraftsFilterChanged]: {
    readonly surface: "avatar_menu";
    /** `null` when the box is not offered (the dialog is not inside a task). */
    readonly this_task: boolean | null;
    readonly other_tasks: boolean;
    readonly start_pages: boolean;
  };
  readonly [AnalyticsEvent.DraftCopied]: {
    readonly surface: AnalyticsDraftSurface;
    readonly draft_kind: AnalyticsDraftKind;
    readonly input: AnalyticsDraftInput;
  };
  readonly [AnalyticsEvent.DraftDeleted]: {
    readonly surface: AnalyticsDraftSurface;
    readonly draft_kind: AnalyticsDraftKind;
    readonly input: AnalyticsDraftInput;
    readonly undo_offered: boolean;
    readonly draft_age: AnalyticsDraftAge;
  };
  readonly [AnalyticsEvent.DraftDeleteUndone]: {
    readonly surface: AnalyticsDraftSurface;
    readonly draft_kind: AnalyticsDraftKind;
  };
  /**
   * How an MCP App's tool call ended: `approved` when the host ran it (with or
   * without asking), `denied` when the reader declined, `refused` when the
   * host refused it. Never the server, tool or arguments.
   */
  readonly [AnalyticsEvent.McpAppCall]: {
    readonly outcome: "approved" | "denied" | "refused";
  };
  readonly [AnalyticsEvent.NotificationCenterOpened]: {
    readonly entry_point: AnalyticsNotificationEntryPoint;
    readonly host_state: AnalyticsNotificationHostState;
    readonly attention_bucket: AnalyticsCountBucket;
    readonly unread_bucket: AnalyticsCountBucket;
  };
  readonly [AnalyticsEvent.NotificationFilterChanged]: {
    readonly filter: AnalyticsNotificationFilter;
    readonly enabled: boolean;
  };
  readonly [AnalyticsEvent.NotificationActivationCompleted]: {
    readonly category: AnalyticsNotificationCategory;
    readonly section: AnalyticsNotificationSection;
    readonly surface: AnalyticsNotificationSurface;
    readonly outcome: AnalyticsNotificationOutcome;
  };
  readonly [AnalyticsEvent.NotificationMarkedRead]: {
    readonly category: AnalyticsNotificationCategory;
    readonly acknowledgment_source: AnalyticsNotificationAcknowledgmentSource;
  };
  readonly [AnalyticsEvent.NotificationsMarkedAllRead]: {
    readonly affected_count_bucket: AnalyticsCountBucket;
  };
  readonly [AnalyticsEvent.NotificationPageLoaded]:
    | {
        readonly section: AnalyticsNotificationSection;
        readonly outcome: "success";
        readonly result_count_bucket: AnalyticsCountBucket;
        readonly has_more: boolean;
      }
    | {
        readonly section: AnalyticsNotificationSection;
        readonly outcome: "failure";
        readonly result_count_bucket: null;
        readonly has_more: null;
      };
  readonly [AnalyticsEvent.NotificationNewRevealed]: {
    readonly count_bucket: AnalyticsCountBucket;
  };
  readonly [AnalyticsEvent.TerminalOpened]: SourceProperties & {
    readonly kind: "agent" | "shell";
  };
  readonly [AnalyticsEvent.TerminalRenamed]: {
    readonly kind: "agent" | "shell";
  };
  readonly [AnalyticsEvent.TerminalKilled]: {
    readonly kind: "agent" | "shell";
  };
  readonly [AnalyticsEvent.AgentStopped]: SourceProperties & {
    readonly cascade: boolean;
  };
  readonly [AnalyticsEvent.VoiceEnabled]: SourceProperties;
  readonly [AnalyticsEvent.VoiceDisabled]: SourceProperties;
  readonly [AnalyticsEvent.VoiceDictationStarted]: SourceProperties;
  readonly [AnalyticsEvent.VoiceDictationStopped]: {
    readonly duration_bucket: "under_10s" | "10_to_30s" | "over_30s";
  };
  readonly [AnalyticsEvent.VoiceDictationCancelled]: null;
  readonly [AnalyticsEvent.VoicePermissionResolved]: {
    readonly permission: "granted" | "denied" | "unavailable";
  };
  readonly [AnalyticsEvent.VoiceCaptureFailed]: BlockedProperties;
  readonly [AnalyticsEvent.VoiceTranscriptionSucceeded]: {
    readonly duration_bucket: "under_10s" | "10_to_30s" | "over_30s";
    // Whether any transcript text reached the composer: the event fires on
    // the host's `flushed`, which is sent even when the decode produced
    // nothing, so without this the funnel cannot tell "transcribed" from
    // "flushed with no text".
    readonly had_text: boolean;
    // Mic stop to `flushed`: the wait the person feels.
    readonly decode_bucket: "under_1s" | "1_to_5s" | "over_5s";
  };
  readonly [AnalyticsEvent.VoiceTranscriptionFailed]: {
    readonly blocker: AnalyticsBlocker;
  };
  readonly [AnalyticsEvent.CallStarted]: {
    readonly surface: AnalyticsCallSurface;
  };
  readonly [AnalyticsEvent.CallConnected]: null;
  readonly [AnalyticsEvent.CallFailed]: {
    readonly reason: AnalyticsCallFailure;
  };
  readonly [AnalyticsEvent.CallEnded]: {
    readonly reason: AnalyticsCallEnd;
    // From connected to ended, in whole seconds.
    readonly duration_seconds: number;
  };
  readonly [AnalyticsEvent.SettingsOpened]: SourceProperties & {
    readonly section: AnalyticsSettingsSection;
  };
  readonly [AnalyticsEvent.SettingChanged]: SourceProperties & {
    readonly section: AnalyticsSettingsSection;
    readonly setting: AnalyticsSetting;
  };
  /**
   * At most once per 24h per device, on app launch, for every user including
   * an untouched layout (the denominator) - L-46, L-54, L-55. One statically
   * declared `layout_<region>_<key>` property per `LayoutValues` setting,
   * ALWAYS present (`"default"` at the shipped Default) so `STRICT_EVENTS`
   * never drops the event for a missing declared key, plus the base preset,
   * how many settings differ from it, three arrangement enums and five
   * reorder booleans. Built by `layoutSnapshotProperties` so the declared
   * property set and the registry it is built from cannot drift.
   */
  readonly [AnalyticsEvent.LayoutSnapshot]: LayoutSnapshotProperties;
  /**
   * Once on Customize layout exit (L-46, L-54). `source` is the gesture that
   * opened the session and `entry` is the one extra property L-54 adds,
   * because it measures L-30's own gate. There is no `scene`: every session
   * edits the sample workspace (L-87), and a property with one possible value
   * is noise. The rest is the
   * session's change summary: `changed_count` is the value delta against the
   * last-applied preset at exit (the Styles lines on the change list),
   * `regions_touched_count` is the distinct regions that moved between entry
   * and exit, and `discarded` is whether the session ended in Discard rather
   * than a separate exit-reason property.
   */
  readonly [AnalyticsEvent.LayoutEditorSession]: SourceProperties & {
    readonly entry: "pointer" | "keyboard";
    readonly session_duration_bucket: LayoutDurationBucket;
    readonly first_change_bucket: LayoutDurationBucket | null;
    readonly changed_count: number;
    readonly undo_count: number;
    readonly regions_touched_count: number;
    readonly discarded: boolean;
  };
  /**
   * One right-click quick verb (L-19, L-46), sent when its toast resolves -
   * undone, dismissed or left to expire - rather than as a second event, so a
   * verb a user takes back costs no extra noise over one that stands.
   */
  readonly [AnalyticsEvent.LayoutQuickVerb]: {
    readonly region: RegionId;
    readonly verb: "hide" | "show" | "chip" | "full";
    readonly undone: boolean;
  };
  readonly [AnalyticsEvent.UpdateDownloadStarted]: SourceProperties;
  readonly [AnalyticsEvent.UpdateDownloadSucceeded]: null;
  readonly [AnalyticsEvent.UpdateRestartRequested]: SourceProperties;
  readonly [AnalyticsEvent.UpdateInstallGuidanceOpened]: SourceProperties;
  readonly [AnalyticsEvent.UpdateFailed]: {
    readonly blocker: AnalyticsBlocker;
  };
  /**
   * `source` is the ENTRY POINT (which affordance was used); `surface` is
   * WHICH in-app button, from the report context's own fixed vocabulary
   * ("Host startup", "App update", "Git changes"…).
   *
   * The two are separate on purpose. Every in-app Report button files under
   * `source: "direct_ui"`, so the moment one of them is gated - and
   * `18aef324` now suppresses the app-update toast while a window narration
   * owns the frame - that series cannot distinguish "people used the other
   * button" from "people stopped reporting". Re-valuing `direct_ui` per
   * surface would have answered it by breaking the entry-point series
   * instead, and `AnalyticsSource` is shared with a dozen unrelated events.
   * A new dimension costs nothing; a re-valued one costs the history.
   *
   * `null` where there is no in-app surface (the native menu). Safe to send:
   * `host-failure-report.ts` states the contract these values are built to -
   * categorical phase names, "never paths, error text or anything the user
   * has to redact" - and all 145 `createReportIssueContext` call sites pass a
   * string literal.
   */
  readonly [AnalyticsEvent.ReportIssueOpened]: SourceProperties & {
    readonly surface: string | null;
  };
  // Which report type's gate blocked the attempt (the evidence gate,
  // manual opens only) - downstream funnels join this against a later
  // `ReportIssuePrivateSubmit` (or its absence) to compute abandon-after-block.
  // `blocked_action` - the gate guards every report-
  // producing action, not just Send, so this says which one the user hit.
  readonly [AnalyticsEvent.ReportIssueBlocked]: {
    readonly report_type: "bug" | "idea" | "other";
    readonly blocked_action:
      | "send"
      | "open_github_issue"
      | "report_on_github"
      | "save_bundle";
  };
  readonly [AnalyticsEvent.ReportIssuePrivateSubmit]:
    | {
        readonly outcome: "confirmed";
        readonly blocker: null;
        readonly attachment_count: number;
      }
    | {
        readonly outcome: "unconfirmed";
        readonly blocker: null;
        readonly attachment_count: number;
      }
    | {
        readonly outcome: "failed";
        readonly blocker: AnalyticsBlocker;
        readonly attachment_count: number;
      }
    | {
        readonly outcome: "unavailable";
        readonly blocker: null;
        readonly attachment_count: number;
      };
  readonly [AnalyticsEvent.ReportIssuePublicOpenAttempted]: null;
  readonly [AnalyticsEvent.AppQuitRequested]: SourceProperties;
  readonly [AnalyticsEvent.TabCloseBlocked]: {
    readonly decision: "cancel" | "discard";
  };
  readonly [AnalyticsEvent.AppResourceSample]: ResourceMeasurementProperties;
  readonly [AnalyticsEvent.AppResourcePressure]: ResourceMeasurementProperties & {
    readonly pressure_tier: AnalyticsResourcePressureTier;
  };
  readonly [AnalyticsEvent.HostLifecycleModeSet]: {
    readonly mode: AnalyticsHostLifecycleMode;
    readonly source: AnalyticsHostLifecycleSource;
  };
  /**
   * One answer the quit modal gave main. `verdict` is the list state the modal
   * DISPLAYED when the person chose (a busy or busy-retry round counts as busy;
   * `unknown` is a list it could not read). `forced` is the stop's `force`,
   * `false` for keep and cancel.
   */
  readonly [AnalyticsEvent.HostQuitDecision]: {
    readonly mode: "ask" | "stop-if-idle";
    readonly verdict: "idle" | "busy" | "unknown";
    readonly choice: "keep" | "stop" | "cancel";
    readonly forced: boolean;
    readonly remembered: boolean;
  };
}

export const POSTHOG_CONFIG = {
  api_host: "https://us.i.posthog.com",
  autocapture: false,
  rageclick: false,
  capture_pageview: false,
  capture_pageleave: false,
  capture_heatmaps: false,
  capture_dead_clicks: false,
  capture_exceptions: false,
  capture_performance: false,
  disable_session_recording: true,
  disable_surveys: true,
  disable_surveys_automatic_display: true,
  disable_web_experiments: true,
  advanced_disable_flags: true,
  advanced_disable_feature_flags: true,
  person_profiles: "identified_only",
  save_campaign_params: false,
  save_referrer: false,
  before_send: sanitizePostHogCaptureResult,
  property_denylist: [
    "$current_url",
    "$host",
    "$pathname",
    "$referrer",
    "$referring_domain",
    "$initial_current_url",
    "$initial_referrer",
    "$initial_referring_domain",
    "$session_entry_url",
  ],
} satisfies Partial<PostHogConfig>;

/**
 * The website shares its address with the account pages and its domain with the
 * public site, which use the same library. No cookie, so the public site picks
 * up no mark of the app; and a storage name without the project key, so the
 * account pages' cookie banner, which deletes `ph_<project key>_*`, leaves the
 * app's record alone.
 */
const WEB_POSTHOG_CONFIG = {
  ...POSTHOG_CONFIG,
  persistence: "localStorage",
  persistence_name: "traycer-web-app",
} satisfies Partial<PostHogConfig>;

type AnalyticsPropertyValue = boolean | number | string | null;

const ANALYTICS_SOURCES = new Set<string>([
  "command_palette",
  "deep_link",
  "direct_ui",
  "history",
  "keyboard_shortcut",
  "message_mention_chip",
  "message_task_chip",
  "native_menu",
  "native_menu_accelerator",
  "notification",
  "os_jump_list_or_dock",
  "restored_session",
  "system_tray",
  "window_chrome",
]);

const ANALYTICS_BLOCKERS = new Set<string>([
  "authentication",
  "authorization",
  "cancelled",
  "conflict",
  "host_incompatible",
  "host_unavailable",
  "invalid_input",
  "migration",
  "network",
  "not_found",
  "permission",
  "provider_unavailable",
  "rate_limit",
  "setup",
  "timeout",
  "unknown",
  "unsupported",
]);

const ANALYTICS_COMMANDS = new Set<string>([
  "create_chat",
  "create_task",
  "duplicate_tab",
  "history_back",
  "history_forward",
  "install_host_update",
  "open_artifact",
  "open_bot",
  "open_chat",
  "open_diff",
  "open_file",
  "open_logs",
  "open_settings",
  "open_task",
  "open_terminal",
  "report_issue",
  "restart_host",
  "switch_task",
]);

const ANALYTICS_HARNESSES = new Set<string>([
  "amp",
  "antigravity",
  "claude",
  "codex",
  "commandcode",
  "copilot",
  "cursor",
  "devin",
  "droid",
  "grok",
  "hermes",
  "huggingface",
  "kilocode",
  "kimi",
  "kiro",
  "omp",
  "opencode",
  "openrouter",
  "pi",
  "qwen",
  "reasonix",
  "traycer",
]);

/**
 * Every `RegionId`, built from a `satisfies Record<RegionId, true>` for the
 * same reason `ANALYTICS_SETTINGS_SECTIONS` is: this is what validates
 * `layout_quick_verb`'s `region` property, so a `RegionId` missing here would
 * drop that verb's event silently, and the `satisfies` makes the omission a
 * compile error instead.
 */
const ANALYTICS_LAYOUT_REGIONS = new Set<string>(
  Object.keys({
    tracyTab: true,
    usageLimits: true,
    resourceMonitor: true,
    minimap: true,
    contextUsage: true,
    toolActivity: true,
    thinking: true,
    timestamps: true,
    messageButtons: true,
    messageQueue: true,
    runningAgents: true,
    changedFiles: true,
    background: true,
    sandboxes: true,
    todo: true,
    goal: true,
    attachImage: true,
    access: true,
    model: true,
    mic: true,
    call: true,
    railBots: true,
    railTerminals: true,
    railBrowsers: true,
    railSimulators: true,
    railArtifacts: true,
    railGitDiff: true,
    railPullRequests: true,
    railFileTree: true,
    railSharing: true,
    railComments: true,
  } satisfies Record<RegionId, true>),
);

const ANALYTICS_PROVIDERS = new Set<string>([
  "amp",
  "antigravity",
  "claude-code",
  "codex",
  "commandcode",
  "copilot",
  "cursor",
  "devin",
  "droid",
  "grok",
  "hermes",
  "huggingface",
  "kilocode",
  "kimi",
  "kiro",
  "omp",
  "opencode",
  "openrouter",
  "pi",
  "qwen",
  "reasonix",
  "traycer",
]);

/**
 * Built from a `satisfies Record<AnalyticsSettingsSection, true>` rather than
 * a bare string list, because the bare list is a seam that fails SILENTLY:
 * this set is what `sanitizeAnalyticsProperties` validates `section` against,
 * and a value in the union but missing here makes `Analytics.track` return
 * `false` and drop the event — no type error, no runtime error, just a
 * section whose navigation is never recorded. Both `devices` and `usage` had
 * already gone missing that way. The `satisfies` makes adding a section to
 * the union without listing it here a COMPILE error instead.
 */
const ANALYTICS_SETTINGS_SECTIONS = new Set<string>(
  Object.keys({
    agents: true,
    alerts: true,
    "app-diagnostics": true,
    "app-notifications": true,
    appearance: true,
    "delete-account": true,
    "dev-artifact-proof": true,
    "dev-canvas-proof": true,
    devices: true,
    diagnostics: true,
    environments: true,
    fallback: true,
    general: true,
    "getting-started": true,
    browser: true,
    "browser-agent-access": true,
    "mcp-servers": true,
    skills: true,
    "agent-definitions": true,
    "machine-setup": true,
    host: true,
    keybindings: true,
    layout: true,
    "link-phone": true,
    notifications: true,
    "opening-behavior": true,
    permissions: true,
    "message-review": true,
    providers: true,
    sandboxes: true,
    members: true,
    secrets: true,
    shell: true,
    storage: true,
    usage: true,
    credits: true,
    worktrees: true,
  } satisfies Record<AnalyticsSettingsSection, true>),
);

/**
 * Built from a `satisfies Record<AnalyticsSetting, true>` for the same reason
 * `ANALYTICS_SETTINGS_SECTIONS` is: this set is what
 * `sanitizeAnalyticsProperties` validates `setting` against, so a union member
 * missing here drops every one of its `setting_changed` events silently.
 * `steerOnModEnterEnabled`, `summonHotkeyChord` and `summonHotkeyEnabled` all
 * went missing that way from the day their controls shipped. The `satisfies`
 * makes the next such omission a COMPILE error.
 */
const ANALYTICS_SETTINGS = new Set<string>(
  Object.keys({
    agentBrowserAccess: true,
    agentOfficeDefaultView: true,
    agentTabSurfacing: true,
    agentWorktreeCreate: true,
    worktreeRecoverMissing: true,
    allowPrereleaseUpdates: true,
    useTraycerMemories: true,
    artifactIconColorMode: true,
    artifactIconColors: true,
    catalogProbeTimeout: true,
    catalogProbeTimeoutSameForAll: true,
    claudeSessionName: true,
    closeMigrationWindowWhenDone: true,
    codeFontFamily: true,
    codeFontSize: true,
    contextIndicatorStyle: true,
    defaultChatView: true,
    defaultEditor: true,
    defaultPermission: true,
    defaultReasoning: true,
    defaultSelection: true,
    defaultServiceTier: true,
    diffViewerPreferences: true,
    linkOpen: true,
    browserSearchEngine: true,
    callVoice: true,
    pinnedContextBreakdownFields: true,
    pinnedContextBreakdownOrder: true,
    pointerCursors: true,
    preventSleepWhileRunning: true,
    quoteReplyEnabled: true,
    showGreeting: true,
    showRecentHistory: true,
    startPageWallpaper: true,
    startPageWallpaperCurated: true,
    startPageWallpaperTint: true,
    steerOnModEnterEnabled: true,
    askBeforeArchivingBot: true,
    askBeforeDeletingBot: true,
    askBeforeEndingTurn: true,
    storageArchivedChats: true,
    storageChats: true,
    storageFileEditSnapshots: true,
    storageIdleTasks: true,
    summonHotkeyChord: true,
    summonHotkeyEnabled: true,
    terminalCursorBlink: true,
    terminalCursorStyle: true,
    terminalFontFamily: true,
    terminalFontSize: true,
    theme: true,
    themePreset: true,
    tilePlacement: true,
    tracyEnabled: true,
    uiFontFamily: true,
    uiFontSize: true,
    voiceInputEnabled: true,
    voiceLanguage: true,
  } satisfies Record<AnalyticsSetting, true>),
);

const ANALYTICS_THEMES = new Set<string>([
  "mode:dark",
  "mode:light",
  "mode:system",
  "preset:amoled",
  "preset:ayu",
  "preset:blue",
  "preset:catppuccin",
  "preset:dracula",
  "preset:everforest",
  "preset:github",
  "preset:green",
  "preset:gruvbox",
  "preset:neutral",
  "preset:nord",
  "preset:orange",
  "preset:pink",
  "preset:rose",
  "preset:tokyo-night",
  "preset:traycer-green",
  "preset:violet",
]);

const ANALYTICS_ONBOARDING_STEPS = new Set<string>([
  "providers",
  "session-import",
  "welcome",
]);

const ANALYTICS_TARGETS = new Set<string>([
  "artifact",
  "chat",
  "diff",
  "file",
  "task",
  "terminal",
]);

const ANALYTICS_COUNT_BUCKETS = new Set<string>([
  "unknown",
  "0",
  "1",
  "2-5",
  "6-20",
  "21+",
]);

/** `unknown` is reserved for a composite count that genuinely cannot be
 * formed (e.g. the host summary is unavailable). A completed page load and a
 * revealed arrival count are always derived from local, exact data, so
 * neither may report `unknown`. */
const ANALYTICS_EXACT_COUNT_BUCKETS = new Set<string>(
  [...ANALYTICS_COUNT_BUCKETS].filter((bucket) => bucket !== "unknown"),
);

const ANALYTICS_NOTIFICATION_CATEGORIES = new Set<string>([
  "task",
  "collaboration",
  "system",
]);

const ANALYTICS_NOTIFICATION_ENTRY_POINTS = new Set<string>([
  "direct_ui",
  "notification",
]);

const ANALYTICS_NOTIFICATION_HOST_STATES = new Set<string>([
  "exact",
  "unknown",
]);

const ANALYTICS_NOTIFICATION_FILTERS = new Set<string>([
  "unread_only",
  "needs_action",
  "failure",
  "done",
  "info",
  "task",
  "collaboration",
  "system",
]);

const ANALYTICS_NOTIFICATION_ACKNOWLEDGMENT_SOURCES = new Set<string>([
  "explicit_action",
  "activation",
]);

const ANALYTICS_SESSION_AGE_BUCKETS = new Set<string>([
  "under_1h",
  "1_to_4h",
  "4_to_12h",
  "over_12h",
]);

const ANALYTICS_RESOURCE_PRESSURE_TIERS = new Set<string>([
  "elevated",
  "high",
  "critical",
]);

/** {@link LayoutDurationBucket}'s runtime allowlist, shared by
 * `layout_editor_session`'s `session_duration_bucket` and
 * `first_change_bucket` - distinct property names, the same scale. */
const ANALYTICS_LAYOUT_DURATION_BUCKETS = new Set<string>([
  "under_10s",
  "10s_to_1m",
  "1m_to_5m",
  "over_5m",
]);

/**
 * Every value a `layout_<region>_<key>` property can carry: the "default"
 * and "changed" sentinels, the boolean spelling, and the union of every enum
 * value across every `LayoutValues` leaf. Shared by all ~40 property names
 * rather than one set per key, the same way `ANALYTICS_HARNESSES` backs
 * `from`/`to`/`harness` - the values are only ever produced by
 * `layoutSnapshotProperties`, so this validates structure (a stray
 * identifier), not per-key semantics.
 */
const ANALYTICS_LAYOUT_SETTING_VALUES = new Set<string>([
  // The three spellings `settingPropertyValue` produces itself, then every
  // enum member a leaf can hold - derived, so an enum this file has never
  // heard of cannot silently fail its own validator.
  "default",
  "changed",
  "true",
  "false",
  ...LAYOUT_VALUE_ENUM_MEMBERS,
]);

const ANALYTICS_CALL_FAILURES = new Set<string>(
  Object.keys({
    cancelled: true,
    "calls-unavailable": true,
    credits: true,
    microphone: true,
    "microphone-denied": true,
    playback: true,
    "session-changed": true,
    unavailable: true,
    "voice-unconfirmed": true,
  } satisfies Record<AnalyticsCallFailure, true>),
);

const ANALYTICS_CALL_END_REASONS = new Set<string>(
  Object.keys({
    account: true,
    "app-closed": true,
    background: true,
    connection: true,
    credits: true,
    ended: true,
    interrupted: true,
    locked: true,
    playback: true,
    "session-changed": true,
    unreachable: true,
    "voice-unavailable": true,
    "voice-unconfirmed": true,
  } satisfies Record<AnalyticsCallEnd, true>),
);

const ANALYTICS_EVENTS = new Set<string>(Object.values(AnalyticsEvent));

function isAnalyticsEvent(event: string): event is AnalyticsEvent {
  return ANALYTICS_EVENTS.has(event);
}

function eventKeyEntries(
  events: ReadonlyArray<AnalyticsEvent>,
  keys: ReadonlyArray<string>,
): ReadonlyArray<readonly [AnalyticsEvent, ReadonlyArray<string>]> {
  return events.map((event) => [event, keys]);
}

const EVENT_PROPERTY_KEYS = new Map<AnalyticsEvent, ReadonlyArray<string>>([
  ...eventKeyEntries(
    [AnalyticsEvent.AppOpened],
    ["source", "launch_reason", "restored_tabs"],
  ),
  ...eventKeyEntries(
    [
      AnalyticsEvent.SignInStarted,
      AnalyticsEvent.SignInApprovalOpened,
      AnalyticsEvent.SignOutRequested,
      AnalyticsEvent.HostUpdateStarted,
      AnalyticsEvent.HostUpdateSnoozed,
      AnalyticsEvent.SubscriptionRefreshed,
      AnalyticsEvent.SubscriptionManagementOpened,
      AnalyticsEvent.TaskOpened,
      AnalyticsEvent.TaskRenamed,
      AnalyticsEvent.WorkspacePrimaryChanged,
      AnalyticsEvent.WorkspaceFileOpened,
      AnalyticsEvent.WorktreeCreated,
      AnalyticsEvent.WorktreeImported,
      AnalyticsEvent.WorktreeSelected,
      AnalyticsEvent.SetupScriptsOpened,
      AnalyticsEvent.SetupScriptsRetryStarted,
      AnalyticsEvent.ChatOpened,
      AnalyticsEvent.VoiceEnabled,
      AnalyticsEvent.VoiceDisabled,
      AnalyticsEvent.VoiceDictationStarted,
      AnalyticsEvent.UpdateDownloadStarted,
      AnalyticsEvent.UpdateRestartRequested,
      AnalyticsEvent.UpdateInstallGuidanceOpened,
      AnalyticsEvent.ReportIssueOpened,
      AnalyticsEvent.AppQuitRequested,
    ],
    ["source"],
  ),
  ...eventKeyEntries(
    [AnalyticsEvent.HostSetupFailed, AnalyticsEvent.VoiceCaptureFailed],
    ["source", "blocker"],
  ),
  ...eventKeyEntries(
    [AnalyticsEvent.TaskCreationFailed],
    ["source", "blocker", "mode"],
  ),
  ...eventKeyEntries(
    [
      AnalyticsEvent.PdfPreviewTooLarge,
      AnalyticsEvent.DocxPreviewTooLarge,
      AnalyticsEvent.CallStarted,
    ],
    ["surface"],
  ),
  ...eventKeyEntries(
    [AnalyticsEvent.HostSetupStarted, AnalyticsEvent.HostSetupSucceeded],
    ["reason"],
  ),
  ...eventKeyEntries(
    [
      AnalyticsEvent.SignInFailed,
      AnalyticsEvent.HostUpdateFailed,
      AnalyticsEvent.VoiceTranscriptionFailed,
      AnalyticsEvent.UpdateFailed,
    ],
    ["blocker"],
  ),
  ...eventKeyEntries(
    [AnalyticsEvent.OnboardingStarted, AnalyticsEvent.TaskCreated],
    ["mode"],
  ),
  ...eventKeyEntries(
    [AnalyticsEvent.OnboardingNavigated],
    ["direction", "step"],
  ),
  ...eventKeyEntries(
    [AnalyticsEvent.OnboardingCompleted, AnalyticsEvent.OnboardingSkipped],
    ["last_step"],
  ),
  ...eventKeyEntries([AnalyticsEvent.OnboardingThemeChanged], ["theme"]),
  ...eventKeyEntries(
    [AnalyticsEvent.SessionImportStarted],
    ["surface", "session_count", "group_count"],
  ),
  ...eventKeyEntries([AnalyticsEvent.AgentGuideSaved], ["customized"]),
  ...eventKeyEntries(
    [AnalyticsEvent.ProviderProfileLinkStarted],
    ["source", "provider", "mode"],
  ),
  ...eventKeyEntries(
    [
      AnalyticsEvent.ProviderProfileLinkSucceeded,
      AnalyticsEvent.ProviderProfileLinkCancelled,
    ],
    ["provider", "mode"],
  ),
  ...eventKeyEntries(
    [AnalyticsEvent.ProviderProfileLinkFailed],
    ["provider", "mode", "blocker"],
  ),
  ...eventKeyEntries(
    [AnalyticsEvent.ProviderConfigurationChanged],
    ["operation"],
  ),
  ...eventKeyEntries([AnalyticsEvent.AccountContextChanged], ["context"]),
  ...eventKeyEntries(
    [AnalyticsEvent.TaskCreationStarted],
    ["source", "mode", "workspace_count"],
  ),
  ...eventKeyEntries(
    [AnalyticsEvent.TaskDeleted],
    ["source", "cleanup_worktrees"],
  ),
  ...eventKeyEntries(
    [AnalyticsEvent.AttachmentAdded, AnalyticsEvent.AttachmentRemoved],
    ["kind", "surface"],
  ),
  ...eventKeyEntries(
    [AnalyticsEvent.AttachmentRejected],
    ["kind", "surface", "blocker"],
  ),
  ...eventKeyEntries(
    [
      AnalyticsEvent.WorkspaceFolderAdded,
      AnalyticsEvent.WorkspaceFolderRemoved,
    ],
    ["source", "workspace_kind"],
  ),
  ...eventKeyEntries(
    [AnalyticsEvent.WorkspaceOpenedInEditor],
    ["source", "editor"],
  ),
  ...eventKeyEntries(
    [AnalyticsEvent.WorkspaceContextAdded],
    ["source", "outcome", "surface"],
  ),
  ...eventKeyEntries(
    [
      AnalyticsEvent.WorkspaceMovedToRecent,
      AnalyticsEvent.WorkspaceRecentForgotten,
    ],
    ["surface"],
  ),
  ...eventKeyEntries([AnalyticsEvent.WorktreeDeleted], ["outcome", "blocker"]),
  ...eventKeyEntries(
    [AnalyticsEvent.WorktreesBulkDeleted],
    ["requested_count", "succeeded_count", "failed_count"],
  ),
  ...eventKeyEntries([AnalyticsEvent.SetupScriptsSaved], ["script_count"]),
  ...eventKeyEntries([AnalyticsEvent.ChatMessageSent], ["harness"]),
  ...eventKeyEntries(
    [AnalyticsEvent.ChatForked],
    ["source", "include_history"],
  ),
  ...eventKeyEntries(
    [AnalyticsEvent.ChatStopped, AnalyticsEvent.ChatBackgroundItemStopped],
    ["scope"],
  ),
  ...eventKeyEntries(
    [AnalyticsEvent.ChatQueueItemSteered],
    ["settings_changed"],
  ),
  ...eventKeyEntries(
    [AnalyticsEvent.ApprovalDecided, AnalyticsEvent.FileEditApprovalDecided],
    ["decision"],
  ),
  ...eventKeyEntries([AnalyticsEvent.CheckpointRestored], ["revert_artifacts"]),
  ...eventKeyEntries([AnalyticsEvent.InterviewAnswered], ["answer_count"]),
  ...eventKeyEntries(
    [AnalyticsEvent.FileChangesReverted],
    ["file_count", "revert_artifacts"],
  ),
  ...eventKeyEntries([AnalyticsEvent.DiffOpened], ["source", "scope"]),
  ...eventKeyEntries([AnalyticsEvent.HarnessChanged], ["from", "to"]),
  ...eventKeyEntries([AnalyticsEvent.CommandExecuted], ["source", "command"]),
  ...eventKeyEntries([AnalyticsEvent.HistoryNavigationUsed], ["direction"]),
  ...eventKeyEntries(
    [
      AnalyticsEvent.TabCreated,
      AnalyticsEvent.TabDuplicated,
      AnalyticsEvent.TabSplit,
      AnalyticsEvent.TabMoved,
      AnalyticsEvent.TabClosed,
      AnalyticsEvent.ShareAccessRevoked,
    ],
    ["target"],
  ),
  ...eventKeyEntries([AnalyticsEvent.ArtifactCreated], ["kind"]),
  ...eventKeyEntries(
    [AnalyticsEvent.AgentTabSurfaced],
    ["disposition", "disposition_reason"],
  ),
  ...eventKeyEntries([AnalyticsEvent.ArtifactOpened], ["source", "kind"]),
  ...eventKeyEntries(
    [AnalyticsEvent.ArtifactStatusChanged],
    ["kind", "status"],
  ),
  ...eventKeyEntries(
    [AnalyticsEvent.ArtifactExported],
    ["format", "artifact_count", "include_nested"],
  ),
  ...eventKeyEntries([AnalyticsEvent.UsageImageExported], ["action", "source"]),
  ...eventKeyEntries(
    [AnalyticsEvent.SharePromptShown],
    ["trigger", "match_key", "showing"],
  ),
  ...eventKeyEntries([AnalyticsEvent.SharePromptDismissed], ["via"]),
  ...eventKeyEntries([AnalyticsEvent.ShareOptedOut], ["from"]),
  ...eventKeyEntries(
    [AnalyticsEvent.ShareDialogOpened],
    ["source", "screen_captured"],
  ),
  ...eventKeyEntries(
    [AnalyticsEvent.ShareLineSelected],
    ["line_id", "position"],
  ),
  ...eventKeyEntries([AnalyticsEvent.ShareTextCopied], ["line_id", "edited"]),
  ...eventKeyEntries([AnalyticsEvent.ShareImageCopied], ["image"]),
  ...eventKeyEntries(
    [AnalyticsEvent.ShareXOpened],
    ["line_id", "edited", "image", "char_count"],
  ),
  ...eventKeyEntries(
    [AnalyticsEvent.CommentCreated],
    ["has_mention", "press_to_pin_ms", "press_to_saved_ms"],
  ),
  ...eventKeyEntries([AnalyticsEvent.CommentReplied], ["has_mention"]),
  ...eventKeyEntries(
    [AnalyticsEvent.ShareInviteSent, AnalyticsEvent.ShareRoleChanged],
    ["target", "role"],
  ),
  ...eventKeyEntries(
    [AnalyticsEvent.DraftsListOpened],
    ["surface", "entry_point", "draft_count"],
  ),
  ...eventKeyEntries(
    [AnalyticsEvent.DraftOpened],
    [
      "surface",
      "draft_kind",
      "input",
      "already_open",
      "draft_age",
      "used_search",
    ],
  ),
  ...eventKeyEntries(
    [AnalyticsEvent.DraftsFilterChanged],
    ["surface", "this_task", "other_tasks", "start_pages"],
  ),
  ...eventKeyEntries(
    [AnalyticsEvent.DraftCopied],
    ["surface", "draft_kind", "input"],
  ),
  ...eventKeyEntries(
    [AnalyticsEvent.DraftDeleted],
    ["surface", "draft_kind", "input", "undo_offered", "draft_age"],
  ),
  ...eventKeyEntries(
    [AnalyticsEvent.DraftDeleteUndone],
    ["surface", "draft_kind"],
  ),
  ...eventKeyEntries([AnalyticsEvent.McpAppCall], ["outcome"]),
  ...eventKeyEntries(
    [AnalyticsEvent.NotificationCenterOpened],
    ["entry_point", "host_state", "attention_bucket", "unread_bucket"],
  ),
  ...eventKeyEntries(
    [AnalyticsEvent.NotificationFilterChanged],
    ["filter", "enabled"],
  ),
  ...eventKeyEntries(
    [AnalyticsEvent.NotificationActivationCompleted],
    ["category", "section", "surface", "outcome"],
  ),
  ...eventKeyEntries(
    [AnalyticsEvent.NotificationMarkedRead],
    ["category", "acknowledgment_source"],
  ),
  ...eventKeyEntries(
    [AnalyticsEvent.NotificationsMarkedAllRead],
    ["affected_count_bucket"],
  ),
  ...eventKeyEntries(
    [AnalyticsEvent.NotificationPageLoaded],
    ["section", "outcome", "result_count_bucket", "has_more"],
  ),
  ...eventKeyEntries(
    [AnalyticsEvent.NotificationNewRevealed],
    ["count_bucket"],
  ),
  ...eventKeyEntries([AnalyticsEvent.TerminalOpened], ["source", "kind"]),
  ...eventKeyEntries(
    [AnalyticsEvent.TerminalRenamed, AnalyticsEvent.TerminalKilled],
    ["kind"],
  ),
  ...eventKeyEntries([AnalyticsEvent.AgentStopped], ["source", "cascade"]),
  ...eventKeyEntries(
    [AnalyticsEvent.VoiceDictationStopped],
    ["duration_bucket"],
  ),
  ...eventKeyEntries(
    [AnalyticsEvent.VoiceTranscriptionSucceeded],
    ["duration_bucket", "had_text", "decode_bucket"],
  ),
  ...eventKeyEntries([AnalyticsEvent.VoicePermissionResolved], ["permission"]),
  ...eventKeyEntries([AnalyticsEvent.CallFailed], ["reason"]),
  ...eventKeyEntries(
    [AnalyticsEvent.CallEnded],
    ["reason", "duration_seconds"],
  ),
  ...eventKeyEntries([AnalyticsEvent.SettingsOpened], ["source", "section"]),
  ...eventKeyEntries(
    [AnalyticsEvent.SettingChanged],
    ["source", "section", "setting"],
  ),
  ...eventKeyEntries(
    [AnalyticsEvent.LayoutSnapshot],
    [
      "base_preset",
      "changed_from_default_count",
      "layout_usage_host",
      "layout_usage_side",
      "layout_minimap_side",
      "layout_resource_host",
      "layout_resource_side",
      "layout_tab_strip_placement",
      "layout_sidebar_side",
      "layout_dock_reordered",
      "layout_toolbar_left_reordered",
      "layout_toolbar_right_reordered",
      "layout_rail_reordered",
      "layout_usage_providers_reordered",
      ...LAYOUT_SETTING_PROPERTY_KEYS,
    ],
  ),
  ...eventKeyEntries(
    [AnalyticsEvent.LayoutEditorSession],
    [
      "source",
      "entry",
      "session_duration_bucket",
      "first_change_bucket",
      "changed_count",
      "undo_count",
      "regions_touched_count",
      "discarded",
    ],
  ),
  ...eventKeyEntries(
    [AnalyticsEvent.LayoutQuickVerb],
    ["region", "verb", "undone"],
  ),
  ...eventKeyEntries(
    [AnalyticsEvent.ReportIssueBlocked],
    ["report_type", "blocked_action"],
  ),
  ...eventKeyEntries(
    [AnalyticsEvent.ReportIssuePrivateSubmit],
    ["outcome", "blocker", "attachment_count"],
  ),
  ...eventKeyEntries([AnalyticsEvent.TabCloseBlocked], ["decision"]),
  ...eventKeyEntries([AnalyticsEvent.HostLifecycleModeSet], ["mode", "source"]),
  ...eventKeyEntries(
    [AnalyticsEvent.HostQuitDecision],
    ["mode", "verdict", "choice", "forced", "remembered"],
  ),
  ...eventKeyEntries(
    [AnalyticsEvent.AppResourceSample],
    [
      "js_heap_mb",
      "js_heap_limit_mb",
      "heap_slope_mb_per_h",
      "session_age_bucket",
      "open_tabs",
    ],
  ),
  ...eventKeyEntries(
    [AnalyticsEvent.AppResourcePressure],
    [
      "pressure_tier",
      "js_heap_mb",
      "js_heap_limit_mb",
      "heap_slope_mb_per_h",
      "session_age_bucket",
      "open_tabs",
    ],
  ),
]);

const EVENTS_WITHOUT_PROPERTIES = new Set<AnalyticsEvent>([
  AnalyticsEvent.SignInSucceeded,
  AnalyticsEvent.HostFailover,
  AnalyticsEvent.HostRecovered,
  AnalyticsEvent.HostUpdateSucceeded,
  AnalyticsEvent.TaskShared,
  AnalyticsEvent.ChatMessageEdited,
  AnalyticsEvent.ChatMessageSuffixDeleted,
  AnalyticsEvent.ChatQueuePaused,
  AnalyticsEvent.ChatQueueResumed,
  AnalyticsEvent.ChatQueueItemEdited,
  AnalyticsEvent.ChatQueueItemReordered,
  AnalyticsEvent.ChatQueueItemCancelled,
  AnalyticsEvent.CommandPaletteOpened,
  AnalyticsEvent.ArtifactRenamed,
  AnalyticsEvent.ArtifactDeleted,
  AnalyticsEvent.CommentEdited,
  AnalyticsEvent.CommentResolved,
  AnalyticsEvent.CommentReopened,
  AnalyticsEvent.CommentDeleted,
  AnalyticsEvent.VoiceDictationCancelled,
  AnalyticsEvent.CallConnected,
  AnalyticsEvent.UpdateDownloadSucceeded,
  AnalyticsEvent.ReportIssuePublicOpenAttempted,
]);

function eventPropertyKeys(
  event: AnalyticsEvent,
): ReadonlyArray<string> | null {
  const keys = EVENT_PROPERTY_KEYS.get(event);
  if (keys !== undefined) return keys;
  return EVENTS_WITHOUT_PROPERTIES.has(event) ? [] : null;
}

export function analyticsEventContractIsComplete(): boolean {
  return Object.values(AnalyticsEvent).every((event) => {
    const hasProperties = EVENT_PROPERTY_KEYS.has(event);
    const hasNoProperties = EVENTS_WITHOUT_PROPERTIES.has(event);
    const keys = eventPropertyKeys(event);
    return (
      hasProperties !== hasNoProperties &&
      keys !== null &&
      keys.every((key) => analyticsPropertyHasValidator(event, key))
    );
  });
}

const EXACT_PROPERTY_VALUES: {
  readonly [key: string]: ReadonlySet<string> | undefined;
} = {
  acknowledgment_source: ANALYTICS_NOTIFICATION_ACKNOWLEDGMENT_SOURCES,
  affected_count_bucket: ANALYTICS_COUNT_BUCKETS,
  attention_bucket: ANALYTICS_COUNT_BUCKETS,
  category: ANALYTICS_NOTIFICATION_CATEGORIES,
  command: ANALYTICS_COMMANDS,
  context: new Set(["personal", "team"]),
  count_bucket: ANALYTICS_COUNT_BUCKETS,
  draft_count: ANALYTICS_COUNT_BUCKETS,
  draft_kind: new Set(["start_page", "chat", "new_agent"]),
  draft_age: new Set(["under_1h", "1h_24h", "1d_7d", "over_7d"]),
  input: new Set(["keyboard", "pointer"]),
  entry_point: ANALYTICS_NOTIFICATION_ENTRY_POINTS,
  filter: ANALYTICS_NOTIFICATION_FILTERS,
  host_state: ANALYTICS_NOTIFICATION_HOST_STATES,
  operation: new Set([
    "api_key",
    "custom_path",
    "enabled",
    "env_override",
    "profile",
    "selection",
  ]),
  decode_bucket: new Set(["1_to_5s", "over_5s", "under_1s"]),
  duration_bucket: new Set(["10_to_30s", "over_30s", "under_10s"]),
  editor: new Set(["cursor", "vscode", "windsurf", "zed"]),
  entry: new Set(["pointer", "keyboard"]),
  format: new Set(["markdown", "pdf"]),
  from: ANALYTICS_HARNESSES,
  harness: ANALYTICS_HARNESSES,
  launch_reason: new Set(["normal", "update_restart"]),
  last_step: ANALYTICS_ONBOARDING_STEPS,
  base_preset: new Set(["default", "compact", "detailed"]),
  layout_usage_host: new Set(["status-bar", "header"]),
  layout_usage_side: new Set(["left", "right"]),
  layout_minimap_side: new Set(["left", "right"]),
  layout_resource_host: new Set(["status-bar", "header"]),
  layout_resource_side: new Set(["left", "right"]),
  layout_tab_strip_placement: new Set(["top", "left", "right"]),
  layout_sidebar_side: new Set(["left", "right"]),
  permission: new Set(["denied", "granted", "unavailable"]),
  pressure_tier: ANALYTICS_RESOURCE_PRESSURE_TIERS,
  provider: ANALYTICS_PROVIDERS,
  source_kind: new Set(["managed", "ambient"]),
  region: ANALYTICS_LAYOUT_REGIONS,
  role: new Set(["editor", "owner"]),
  session_duration_bucket: ANALYTICS_LAYOUT_DURATION_BUCKETS,
  section: ANALYTICS_SETTINGS_SECTIONS,
  session_age_bucket: ANALYTICS_SESSION_AGE_BUCKETS,
  setting: ANALYTICS_SETTINGS,
  source: ANALYTICS_SOURCES,
  step: ANALYTICS_ONBOARDING_STEPS,
  surface: new Set(["chat", "draft"]),
  theme: ANALYTICS_THEMES,
  to: ANALYTICS_HARNESSES,
  unread_bucket: ANALYTICS_COUNT_BUCKETS,
  verb: new Set(["hide", "show", "chip", "full"]),
  workspace_kind: new Set(["local", "unknown", "worktree"]),
  // Every `layout_<region>_<key>` property name shares one value set: see
  // `ANALYTICS_LAYOUT_SETTING_VALUES`.
  ...Object.fromEntries(
    LAYOUT_SETTING_PROPERTY_KEYS.map(
      (key) => [key, ANALYTICS_LAYOUT_SETTING_VALUES] as const,
    ),
  ),
};

function eventValueEntries(
  events: ReadonlyArray<AnalyticsEvent>,
  key: string,
  values: ReadonlySet<string>,
): ReadonlyArray<readonly [string, ReadonlySet<string>]> {
  return events.map((event) => [`${event}:${key}`, values]);
}

const EVENT_EXACT_PROPERTY_VALUES = new Map<string, ReadonlySet<string>>([
  ...eventValueEntries(
    [AnalyticsEvent.McpAppCall],
    "outcome",
    new Set(["approved", "denied", "refused"]),
  ),
  ...eventValueEntries(
    [
      AnalyticsEvent.DraftsListOpened,
      AnalyticsEvent.DraftOpened,
      AnalyticsEvent.DraftCopied,
      AnalyticsEvent.DraftDeleted,
      AnalyticsEvent.DraftDeleteUndone,
    ],
    "surface",
    new Set(["start_page", "avatar_menu"]),
  ),
  // The filter only exists in the avatar dialog.
  ...eventValueEntries(
    [AnalyticsEvent.DraftsFilterChanged],
    "surface",
    new Set(["avatar_menu"]),
  ),
  ...eventValueEntries(
    [AnalyticsEvent.DraftsListOpened],
    "entry_point",
    new Set(["button", "shortcut", "palette", "menu"]),
  ),
  ...eventValueEntries(
    [AnalyticsEvent.NotificationNewRevealed],
    "count_bucket",
    ANALYTICS_EXACT_COUNT_BUCKETS,
  ),
  ...eventValueEntries(
    [AnalyticsEvent.OnboardingStarted],
    "mode",
    new Set(["first_run"]),
  ),
  ...eventValueEntries(
    [
      AnalyticsEvent.ProviderProfileLinkStarted,
      AnalyticsEvent.ProviderProfileLinkSucceeded,
      AnalyticsEvent.ProviderProfileLinkFailed,
      AnalyticsEvent.ProviderProfileLinkCancelled,
    ],
    "mode",
    new Set(["create", "reauth"]),
  ),
  ...eventValueEntries(
    [
      AnalyticsEvent.TaskCreationStarted,
      AnalyticsEvent.TaskCreated,
      AnalyticsEvent.TaskCreationFailed,
    ],
    "mode",
    new Set(["chat"]),
  ),
  ...eventValueEntries(
    [AnalyticsEvent.HostSetupStarted, AnalyticsEvent.HostSetupSucceeded],
    "reason",
    new Set(["launch", "recovery", "reinstall", "update"]),
  ),
  ...eventValueEntries(
    [AnalyticsEvent.CallStarted],
    "surface",
    new Set(["chat", "start_page"]),
  ),
  ...eventValueEntries(
    [AnalyticsEvent.CallFailed],
    "reason",
    ANALYTICS_CALL_FAILURES,
  ),
  ...eventValueEntries(
    [AnalyticsEvent.CallEnded],
    "reason",
    ANALYTICS_CALL_END_REASONS,
  ),
  ...eventValueEntries(
    [AnalyticsEvent.ApprovalDecided, AnalyticsEvent.FileEditApprovalDecided],
    "decision",
    new Set(["approved", "denied"]),
  ),
  ...eventValueEntries(
    [AnalyticsEvent.TabCloseBlocked],
    "decision",
    new Set(["cancel", "discard"]),
  ),
  ...eventValueEntries(
    [AnalyticsEvent.OnboardingNavigated],
    "direction",
    new Set(["back", "continue"]),
  ),
  ...eventValueEntries(
    [AnalyticsEvent.HistoryNavigationUsed],
    "direction",
    new Set(["back", "forward"]),
  ),
  ...eventValueEntries(
    [AnalyticsEvent.ChatStopped],
    "scope",
    new Set(["current", "with_children"]),
  ),
  ...eventValueEntries(
    [AnalyticsEvent.ChatBackgroundItemStopped],
    "scope",
    new Set(["all", "one"]),
  ),
  ...eventValueEntries(
    [AnalyticsEvent.DiffOpened],
    "scope",
    new Set(["all", "file"]),
  ),
  ...eventValueEntries(
    [
      AnalyticsEvent.NotificationActivationCompleted,
      AnalyticsEvent.NotificationPageLoaded,
    ],
    "section",
    new Set(["attention", "recent"]),
  ),
  ...eventValueEntries(
    [AnalyticsEvent.NotificationActivationCompleted],
    "surface",
    new Set(["center", "toast", "native", "strip"]),
  ),
  ...eventValueEntries(
    [AnalyticsEvent.SessionImportStarted],
    "surface",
    new Set(["dialog", "onboarding"]),
  ),
  ...eventValueEntries(
    [
      AnalyticsEvent.NotificationActivationCompleted,
      AnalyticsEvent.NotificationPageLoaded,
    ],
    "outcome",
    new Set(["success", "failure"]),
  ),
  ...eventValueEntries(
    [
      AnalyticsEvent.AttachmentAdded,
      AnalyticsEvent.AttachmentRemoved,
      AnalyticsEvent.AttachmentRejected,
    ],
    "kind",
    new Set(["image"]),
  ),
  ...eventValueEntries(
    [
      AnalyticsEvent.ArtifactCreated,
      AnalyticsEvent.ArtifactOpened,
      AnalyticsEvent.ArtifactStatusChanged,
    ],
    "kind",
    new Set(["review", "spec", "story", "ticket"]),
  ),
  ...eventValueEntries(
    [
      AnalyticsEvent.TerminalOpened,
      AnalyticsEvent.TerminalRenamed,
      AnalyticsEvent.TerminalKilled,
    ],
    "kind",
    new Set(["agent", "shell"]),
  ),
  ...eventValueEntries(
    [AnalyticsEvent.UsageImageExported],
    "action",
    new Set(["copy", "download", "share"]),
  ),
  // Event-scoped so this `source` validates against the export surfaces, not
  // the global gesture-origin `ANALYTICS_SOURCES` fallback.
  ...eventValueEntries(
    [AnalyticsEvent.UsageImageExported],
    "source",
    new Set(["epic_dialog", "settings", "task_dashboard"]),
  ),
  ...eventValueEntries(
    [AnalyticsEvent.SharePromptShown],
    "trigger",
    new Set(["gratitude"]),
  ),
  ...eventValueEntries(
    [AnalyticsEvent.SharePromptShown],
    "match_key",
    new Set([
      "thank_you",
      "appreciate",
      "great_job",
      "amazing",
      "nailed_it",
      "perfect",
      "love_it",
      "legend",
      "hype",
      "emoji",
    ]),
  ),
  ...eventValueEntries(
    [AnalyticsEvent.SharePromptDismissed],
    "via",
    new Set(["timeout", "remind_later", "close"]),
  ),
  ...eventValueEntries(
    [AnalyticsEvent.ShareOptedOut],
    "from",
    new Set(["toast", "dialog"]),
  ),
  // Event-scoped, like the usage export's `source` above.
  ...eventValueEntries(
    [AnalyticsEvent.ShareDialogOpened],
    "source",
    new Set(["toast"]),
  ),
  ...eventValueEntries(
    [
      AnalyticsEvent.ShareLineSelected,
      AnalyticsEvent.ShareTextCopied,
      AnalyticsEvent.ShareXOpened,
    ],
    "line_id",
    ANALYTICS_SHARE_LINE_IDS,
  ),
  ...eventValueEntries(
    [AnalyticsEvent.ShareImageCopied],
    "image",
    new Set(["setup", "screen", "usage", "team"]),
  ),
  ...eventValueEntries(
    [AnalyticsEvent.ShareXOpened],
    "image",
    new Set(["setup", "screen", "usage", "team", "none"]),
  ),
  ...eventValueEntries(
    [
      AnalyticsEvent.TabCreated,
      AnalyticsEvent.TabDuplicated,
      AnalyticsEvent.TabSplit,
      AnalyticsEvent.TabMoved,
      AnalyticsEvent.TabClosed,
    ],
    "target",
    ANALYTICS_TARGETS,
  ),
  ...eventValueEntries(
    [AnalyticsEvent.AgentTabSurfaced],
    "disposition",
    new Set(["float", "tile", "suppress"]),
  ),
  ...eventValueEntries(
    [
      AnalyticsEvent.ShareInviteSent,
      AnalyticsEvent.ShareRoleChanged,
      AnalyticsEvent.ShareAccessRevoked,
    ],
    "target",
    new Set(["person", "team"]),
  ),
  ...eventValueEntries(
    [AnalyticsEvent.WorktreeDeleted],
    "outcome",
    new Set(["failed", "succeeded"]),
  ),
  ...eventValueEntries(
    [AnalyticsEvent.WorkspaceContextAdded],
    "source",
    new Set(["browse", "recent"]),
  ),
  ...eventValueEntries(
    [
      AnalyticsEvent.WorkspaceContextAdded,
      AnalyticsEvent.WorkspaceMovedToRecent,
      AnalyticsEvent.WorkspaceRecentForgotten,
    ],
    "surface",
    new Set(["landing", "new-conversation", "owner"]),
  ),
  ...eventValueEntries(
    [AnalyticsEvent.WorkspaceContextAdded],
    "outcome",
    new Set(["failed", "succeeded"]),
  ),
  ...eventValueEntries(
    [AnalyticsEvent.ReportIssuePrivateSubmit],
    "outcome",
    new Set(["confirmed", "unconfirmed", "failed", "unavailable"]),
  ),
  ...eventValueEntries(
    [AnalyticsEvent.ReportIssueBlocked],
    "report_type",
    new Set(["bug", "idea", "other"]),
  ),
  ...eventValueEntries(
    [AnalyticsEvent.ReportIssueBlocked],
    "blocked_action",
    new Set(["send", "open_github_issue", "report_on_github", "save_bundle"]),
  ),
  ...eventValueEntries(
    [AnalyticsEvent.HostLifecycleModeSet],
    "mode",
    new Set(["background", "ask", "stop-if-idle", "linked", "none"]),
  ),
  ...eventValueEntries(
    [AnalyticsEvent.HostLifecycleModeSet],
    "source",
    new Set(["settings", "quit-modal", "no-host-card", "cli"]),
  ),
  ...eventValueEntries(
    [AnalyticsEvent.HostQuitDecision],
    "mode",
    new Set(["ask", "stop-if-idle"]),
  ),
  ...eventValueEntries(
    [AnalyticsEvent.HostQuitDecision],
    "verdict",
    new Set(["idle", "busy", "unknown"]),
  ),
  ...eventValueEntries(
    [AnalyticsEvent.HostQuitDecision],
    "choice",
    new Set(["keep", "stop", "cancel"]),
  ),
]);

const BOOLEAN_PROPERTY_KEYS = new Set<string>([
  "edited",
  "screen_captured",
  "already_open",
  "other_tasks",
  "start_pages",
  "undo_offered",
  "used_search",
  "cascade",
  "cleanup_worktrees",
  "customized",
  "discarded",
  "enabled",
  "had_text",
  "has_mention",
  "include_history",
  "include_nested",
  "layout_dock_reordered",
  "layout_toolbar_left_reordered",
  "layout_toolbar_right_reordered",
  "layout_rail_reordered",
  "layout_usage_providers_reordered",
  "restored_tabs",
  "revert_artifacts",
  "settings_changed",
  "forced",
  "remembered",
  "undone",
]);

const COUNT_PROPERTY_KEYS = new Set<string>([
  "char_count",
  "position",
  "showing",
  "answer_count",
  "artifact_count",
  "attachment_count",
  "changed_count",
  "changed_from_default_count",
  "destination_count",
  "failed_count",
  "file_count",
  "group_count",
  "open_tabs",
  "regions_touched_count",
  "requested_count",
  "script_count",
  "session_count",
  "succeeded_count",
  "undo_count",
  "workspace_count",
]);

/**
 * Resource gauges, as distinct from `COUNT_PROPERTY_KEYS`. A count is a
 * non-negative integer tally; a measure is a sampled magnitude that is
 * legitimately fractional (CPU percent), legitimately negative (a heap slope
 * while memory is being released), and legitimately absent (`null` when the
 * runtime cannot report it).
 */
const MEASURE_PROPERTY_KEYS = new Set<string>([
  "heap_slope_mb_per_h",
  "js_heap_limit_mb",
  "js_heap_mb",
  "press_to_pin_ms",
  "press_to_saved_ms",
]);

function analyticsPropertyHasValidator(
  event: AnalyticsEvent,
  key: string,
): boolean {
  return (
    EVENT_SCOPED_PROPERTY_KEYS.has(key) ||
    BOOLEAN_PROPERTY_KEYS.has(key) ||
    COUNT_PROPERTY_KEYS.has(key) ||
    MEASURE_PROPERTY_KEYS.has(key) ||
    EVENT_EXACT_PROPERTY_VALUES.has(`${event}:${key}`) ||
    EXACT_PROPERTY_VALUES[key] !== undefined
  );
}

function isAnalyticsStatus(value: unknown): boolean {
  return value === 0 || value === 1 || value === 2;
}

function isAnalyticsCount(value: unknown): boolean {
  if (!Number.isInteger(value)) return false;
  const count = Number(value);
  return count >= 0 && count <= 10_000;
}

/** `null` is a first-class value here: it records "this runtime cannot
 * measure it", which is different from a zero reading. Non-finite values are
 * a sampling bug and are rejected rather than shipped as `NaN`. */
function isAnalyticsMeasure(value: unknown): boolean {
  if (value === null) return true;
  if (typeof value !== "number" || !Number.isFinite(value)) return false;
  return Math.abs(value) <= 1_000_000;
}

/**
 * Keys whose validity depends on which event carries them - each admits
 * `null` only for the specific events where the absence is meaningful. Held
 * as one set so the validator and `analyticsPropertyHasValidator` cannot
 * drift apart on which keys are event-scoped.
 */
const EVENT_SCOPED_PROPERTY_KEYS = new Set<string>([
  "blocker",
  "disposition_reason",
  "duration_seconds",
  "first_change_bucket",
  "has_more",
  "result_count_bucket",
  "status",
  "this_task",
]);

/**
 * One validator per {@link EVENT_SCOPED_PROPERTY_KEYS} entry, dispatched by
 * key rather than chained through one big `if` ladder - the ladder's
 * cyclomatic complexity grew past the lint ceiling the moment
 * `first_change_bucket` (L-46, L-54) joined `blocker` and friends, and a
 * table keeps each key's rule (and its own complexity) independent of how
 * many other keys exist.
 */
const EVENT_SCOPED_PROPERTY_VALIDATORS = new Map<
  string,
  (event: AnalyticsEvent, value: unknown) => boolean
>([
  [
    "blocker",
    (event, value) => {
      if (value === null) {
        return (
          event === AnalyticsEvent.WorktreeDeleted ||
          event === AnalyticsEvent.ReportIssuePrivateSubmit
        );
      }
      return typeof value === "string" && ANALYTICS_BLOCKERS.has(value);
    },
  ],
  [
    "disposition_reason",
    (event, value) => {
      if (value === null) return event === AnalyticsEvent.AgentTabSurfaced;
      return (
        typeof value === "string" &&
        new Set(["mode-off", "manual-pip-active", "pip-epic-hidden"]).has(value)
      );
    },
  ],
  [
    "first_change_bucket",
    // `null` means the session ended with no change made - a legitimate
    // outcome (completion-vs-regret is exactly what this measures), not a
    // missing reading.
    (event, value) => {
      if (value === null) return event === AnalyticsEvent.LayoutEditorSession;
      return (
        typeof value === "string" &&
        ANALYTICS_LAYOUT_DURATION_BUCKETS.has(value)
      );
    },
  ],
  [
    "result_count_bucket",
    (event, value) => {
      if (value === null) {
        return event === AnalyticsEvent.NotificationPageLoaded;
      }
      return typeof value === "string" && ANALYTICS_COUNT_BUCKETS.has(value);
    },
  ],
  [
    "has_more",
    (event, value) => {
      if (value === null) {
        return event === AnalyticsEvent.NotificationPageLoaded;
      }
      return typeof value === "boolean";
    },
  ],
  [
    "this_task",
    (event, value) => {
      if (value === null) return event === AnalyticsEvent.DraftsFilterChanged;
      return typeof value === "boolean";
    },
  ],
  [
    // Whole seconds. A long call has more than a count may be.
    "duration_seconds",
    (_event, value) => Number.isInteger(value) && Number(value) >= 0,
  ],
  ["status", (_event, value) => isAnalyticsStatus(value)],
]);

function isEventScopedPropertyValue(
  event: AnalyticsEvent,
  key: string,
  value: unknown,
): boolean {
  const validator = EVENT_SCOPED_PROPERTY_VALIDATORS.get(key);
  return validator === undefined ? false : validator(event, value);
}

function isAnalyticsPropertyValue(
  event: AnalyticsEvent,
  key: string,
  value: unknown,
): value is AnalyticsPropertyValue {
  if (EVENT_SCOPED_PROPERTY_KEYS.has(key)) {
    return isEventScopedPropertyValue(event, key, value);
  }
  if (BOOLEAN_PROPERTY_KEYS.has(key)) return typeof value === "boolean";
  if (COUNT_PROPERTY_KEYS.has(key)) return isAnalyticsCount(value);
  if (MEASURE_PROPERTY_KEYS.has(key)) return isAnalyticsMeasure(value);
  const allowed =
    EVENT_EXACT_PROPERTY_VALUES.get(`${event}:${key}`) ??
    EXACT_PROPERTY_VALUES[key];
  return (
    typeof value === "string" && allowed !== undefined && allowed.has(value)
  );
}

function analyticsOutcomeBlockerPairIsValid(
  properties: Record<string, unknown>,
  successOutcomes: ReadonlySet<string>,
): boolean {
  if (
    typeof properties.outcome === "string" &&
    successOutcomes.has(properties.outcome)
  ) {
    return properties.blocker === null;
  }
  return (
    properties.outcome === "failed" &&
    typeof properties.blocker === "string" &&
    ANALYTICS_BLOCKERS.has(properties.blocker)
  );
}

const DRAFTS_LIST_ENTRY_POINTS_BY_SURFACE = new Map<
  string,
  ReadonlySet<string>
>([
  ["start_page", new Set(["button", "shortcut", "palette"])],
  ["avatar_menu", new Set(["menu", "palette"])],
]);

function analyticsDraftsListOpenedPairIsValid(
  properties: Record<string, unknown>,
): boolean {
  const surface = properties.surface;
  const entryPoint = properties.entry_point;
  return (
    typeof surface === "string" &&
    typeof entryPoint === "string" &&
    (DRAFTS_LIST_ENTRY_POINTS_BY_SURFACE.get(surface)?.has(entryPoint) ?? false)
  );
}

function analyticsPropertiesAreRelationallyValid(
  event: AnalyticsEvent,
  properties: Record<string, unknown>,
): boolean {
  if (event === AnalyticsEvent.WorktreeDeleted) {
    return analyticsOutcomeBlockerPairIsValid(
      properties,
      new Set(["succeeded"]),
    );
  }
  if (event === AnalyticsEvent.ReportIssuePrivateSubmit) {
    return analyticsOutcomeBlockerPairIsValid(
      properties,
      new Set(["confirmed", "unconfirmed", "unavailable"]),
    );
  }
  if (event === AnalyticsEvent.WorktreesBulkDeleted) {
    return (
      Number(properties.requested_count) ===
      Number(properties.succeeded_count) + Number(properties.failed_count)
    );
  }
  if (event === AnalyticsEvent.NotificationPageLoaded) {
    return (
      (properties.outcome === "success" &&
        typeof properties.result_count_bucket === "string" &&
        ANALYTICS_EXACT_COUNT_BUCKETS.has(properties.result_count_bucket) &&
        typeof properties.has_more === "boolean") ||
      (properties.outcome === "failure" &&
        properties.result_count_bucket === null &&
        properties.has_more === null)
    );
  }
  if (event === AnalyticsEvent.DraftsListOpened) {
    return analyticsDraftsListOpenedPairIsValid(properties);
  }
  return true;
}

const STRICT_EVENTS = new Set<AnalyticsEvent>([
  AnalyticsEvent.DraftsListOpened,
  AnalyticsEvent.DraftOpened,
  AnalyticsEvent.DraftsFilterChanged,
  AnalyticsEvent.DraftCopied,
  AnalyticsEvent.DraftDeleted,
  AnalyticsEvent.DraftDeleteUndone,
  AnalyticsEvent.NotificationCenterOpened,
  AnalyticsEvent.NotificationFilterChanged,
  AnalyticsEvent.NotificationActivationCompleted,
  AnalyticsEvent.NotificationMarkedRead,
  AnalyticsEvent.NotificationsMarkedAllRead,
  AnalyticsEvent.NotificationPageLoaded,
  AnalyticsEvent.NotificationNewRevealed,
  // Enums and booleans only, by contract: an extra key (a host id, a path)
  // is a caller bug to reject, not data to strip.
  AnalyticsEvent.HostLifecycleModeSet,
  AnalyticsEvent.HostQuitDecision,
  // A stray identifier here must fail loudly rather than be silently
  // trimmed: the ~40 declared properties are what keeps the denominator
  // exact.
  AnalyticsEvent.LayoutSnapshot,
]);

export function sanitizeAnalyticsProperties(
  event: AnalyticsEvent,
  properties: object | null,
): Record<string, AnalyticsPropertyValue> | null {
  const record: Record<string, unknown> = { ...properties };
  const expectedKeys = eventPropertyKeys(event);
  if (expectedKeys === null) return null;
  // The notification and draft families reject rather than silently strip: a
  // property outside its exact allowlist is a caller bug (e.g. an
  // accidentally attached feed/host identifier), not extra data to discard
  // quietly. Other events keep the historical strip-only behavior other call
  // sites already rely on (see "strips identifiers, paths, content, queries,
  // and raw errors at runtime").
  if (
    STRICT_EVENTS.has(event) &&
    Object.keys(record).length !== expectedKeys.length
  ) {
    return null;
  }
  if (
    expectedKeys.some(
      (key) =>
        !(key in record) || !isAnalyticsPropertyValue(event, key, record[key]),
    )
  ) {
    return null;
  }
  if (!analyticsPropertiesAreRelationallyValid(event, record)) return null;
  return expectedKeys.reduce<Record<string, AnalyticsPropertyValue>>(
    (sanitized, key) => {
      const value = record[key];
      return isAnalyticsPropertyValue(event, key, value)
        ? { ...sanitized, [key]: value }
        : sanitized;
    },
    {},
  );
}

function isSafeIngestionToken(value: unknown): value is string {
  return typeof value === "string" && /^phc_[a-zA-Z0-9_-]{1,252}$/.test(value);
}

function isSafeOpaqueIdentity(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    )
  );
}

function safeIngestionProperties(
  properties: Record<string, unknown>,
  includeAnonymousId: boolean,
): Record<string, string> | null {
  if (
    !isSafeIngestionToken(properties.token) ||
    !isSafeOpaqueIdentity(properties.distinct_id)
  ) {
    return null;
  }
  if (includeAnonymousId) {
    if (!isSafeOpaqueIdentity(properties.$anon_distinct_id)) return null;
    return {
      token: properties.token,
      distinct_id: properties.distinct_id,
      $anon_distinct_id: properties.$anon_distinct_id,
    };
  }
  return { token: properties.token, distinct_id: properties.distinct_id };
}

function safeAppGlobals(
  properties: Record<string, unknown>,
): Record<string, AnalyticsPropertyValue> | null {
  const appVersion = properties.app_version;
  if (
    properties.app !== "gui-app" ||
    (appVersion !== null &&
      (typeof appVersion !== "string" ||
        !/^[a-zA-Z0-9][a-zA-Z0-9.+_-]{0,63}$/.test(appVersion))) ||
    typeof properties.app_surface !== "string" ||
    !new Set(["desktop", "mobile", "web"]).has(properties.app_surface) ||
    typeof properties.platform !== "string" ||
    !new Set(["android", "ios", "linux", "macos", "other", "windows"]).has(
      properties.platform,
    ) ||
    typeof properties.release_channel !== "string" ||
    !new Set(["development", "other", "production", "staging"]).has(
      properties.release_channel,
    )
  ) {
    return null;
  }
  return {
    app: "gui-app",
    app_surface: String(properties.app_surface),
    app_version: appVersion,
    platform: String(properties.platform),
    release_channel: String(properties.release_channel),
  };
}

/**
 * PostHog session/window ids are SDK-generated opaque UUIDs. Passing them
 * through keeps session-based analyses (paths, session funnels, duration)
 * working without exposing any user content.
 */
function safeSessionProperties(
  properties: Record<string, unknown>,
): Record<string, string> {
  const sessionId = properties.$session_id;
  const windowId = properties.$window_id;
  return {
    ...(isSafeOpaqueIdentity(sessionId) ? { $session_id: sessionId } : {}),
    ...(isSafeOpaqueIdentity(windowId) ? { $window_id: windowId } : {}),
  };
}

function captureResult(
  event: string,
  properties: Record<string, AnalyticsPropertyValue>,
  timestamp: CaptureResult["timestamp"],
): CaptureResult {
  const uuid: string = crypto.randomUUID();
  if (timestamp === undefined) return { uuid, event, properties };
  return { uuid, event, properties, timestamp };
}

/**
 * Person properties are limited to the user's email, deliberately sent so
 * PostHog dashboards can look a user up. Everything else the SDK stages in
 * `$set`/`$set_once` (referrer, campaign, URL data) is dropped.
 */
function safePersonProperties(
  setProperties: Record<string, unknown> | undefined,
): Record<string, string> | null {
  const email = setProperties === undefined ? undefined : setProperties.email;
  return typeof email === "string" && /^[^\s@]{1,64}@[^\s@]{1,254}$/.test(email)
    ? { email }
    : null;
}

/**
 * A repeat `identify()` for an already-identified distinct id makes the SDK
 * emit a `$set` event instead of `$identify`; the staged person properties
 * then live in the event's `properties.$set` rather than the result's
 * top-level `$set`. Read both so email refreshes survive either shape.
 */
function stagedPersonProperties(
  result: CaptureResult,
  rawProperties: Record<string, unknown>,
): Record<string, unknown> | undefined {
  if (result.$set !== undefined) return result.$set;
  const inProperties = rawProperties.$set;
  return inProperties !== null && typeof inProperties === "object"
    ? Object.fromEntries(Object.entries(inProperties))
    : undefined;
}

/** The date of the event `trackAt` is capturing: the SDK captures at once. */
let happenedAt: Date | null = null;

export function sanitizePostHogCaptureResult(
  result: CaptureResult | null,
): CaptureResult | null {
  if (result === null) return null;
  const rawProperties: Record<string, unknown> = { ...result.properties };
  if (result.event === "$identify") {
    // The identity events carry the same app globals as declared events -
    // "which surface emitted this" holds for a sign-in exactly as it does
    // for a click, and the globals allowlist bounds what passes.
    const identity = safeIngestionProperties(rawProperties, true);
    const identifyGlobals = safeAppGlobals(rawProperties);
    if (identity === null || identifyGlobals === null) return null;
    const sanitized = captureResult(
      "$identify",
      { ...identity, ...identifyGlobals },
      result.timestamp,
    );
    const personProperties = safePersonProperties(
      stagedPersonProperties(result, rawProperties),
    );
    return personProperties === null
      ? sanitized
      : { ...sanitized, $set: personProperties };
  }
  if (result.event === "$set") {
    const identity = safeIngestionProperties(rawProperties, false);
    const setGlobals = safeAppGlobals(rawProperties);
    const personProperties = safePersonProperties(
      stagedPersonProperties(result, rawProperties),
    );
    if (identity === null || setGlobals === null || personProperties === null) {
      return null;
    }
    return {
      ...captureResult(
        "$set",
        { ...identity, ...setGlobals },
        result.timestamp,
      ),
      $set: personProperties,
    };
  }
  if (!isAnalyticsEvent(result.event)) return null;
  const identity = safeIngestionProperties(rawProperties, false);
  const globals = safeAppGlobals(rawProperties);
  // An event from before now belongs to no current session.
  const session =
    happenedAt === null ? safeSessionProperties(rawProperties) : {};
  const eventProperties = sanitizeAnalyticsProperties(
    result.event,
    rawProperties,
  );
  if (identity === null || globals === null || eventProperties === null) {
    return null;
  }
  return captureResult(
    result.event,
    { ...identity, ...globals, ...session, ...eventProperties },
    happenedAt ?? result.timestamp,
  );
}

function analyticsErrorText(error: unknown): string {
  if (error instanceof Error) {
    return `${error.name} ${error.message}`.toLowerCase();
  }
  if (typeof error === "string") return error.toLowerCase();
  if (error === null || typeof error !== "object") return "";
  const record: Record<string, unknown> = { ...error };
  return [record.name, record.code, record.message]
    .filter((value): value is string => typeof value === "string")
    .join(" ")
    .toLowerCase();
}

const ANALYTICS_BLOCKER_PATTERNS: ReadonlyArray<{
  readonly blocker: AnalyticsBlocker;
  readonly pattern: RegExp;
}> = [
  { blocker: "cancelled", pattern: /cancel|abort/ },
  { blocker: "rate_limit", pattern: /rate.?limit|too many requests|quota/ },
  { blocker: "authentication", pattern: /unauth|sign.?in|login|token|401/ },
  {
    blocker: "authorization",
    pattern: /forbidden|not allowed|access denied|403/,
  },
  {
    blocker: "permission",
    pattern: /permission|microphone access|eacces|eperm/,
  },
  { blocker: "timeout", pattern: /timeout|timed out/ },
  {
    blocker: "host_unavailable",
    pattern: /host.*unavailable|host.*unreachable/,
  },
  {
    blocker: "network",
    pattern:
      /offline|network|not connected|econn|socket|fetch failed|connection/,
  },
  {
    blocker: "provider_unavailable",
    pattern: /provider.*unavailable|provider.*missing/,
  },
  { blocker: "not_found", pattern: /not found|enoent|404/ },
  { blocker: "conflict", pattern: /conflict|already exists|409/ },
  { blocker: "invalid_input", pattern: /invalid|validation|bad request|400/ },
  { blocker: "migration", pattern: /migration|upgrade required/ },
  { blocker: "setup", pattern: /setup|bootstrap/ },
  { blocker: "unsupported", pattern: /unsupported|not supported/ },
];

const RPC_ERROR_BLOCKERS: Readonly<Record<string, AnalyticsBlocker>> = {
  DOWNGRADE_UNSUPPORTED: "host_incompatible",
  E_HOST_UNSUPPORTED: "unsupported",
  E_COMPUTER_NEEDED: "unsupported",
  FORBIDDEN: "authorization",
  INCOMPATIBLE: "host_incompatible",
  PROVIDER_DISABLED: "provider_unavailable",
  RPC_ERROR: "host_unavailable",
  SENDER_TUI_UNSUPPORTED: "unsupported",
  TERMINAL_ID_TAKEN: "conflict",
  TERMINAL_DELETING: "conflict",
  UNAUTHORIZED: "authentication",
  WORKSPACE_BINDING_REQUIRED: "invalid_input",
  WORKTREE_BUSY: "conflict",
  WORKTREE_MISSING: "not_found",
  WORKTREE_REBIND_BLOCKED: "conflict",
  WORKTREE_REMOVE_LAST_ENTRY: "conflict",
  WORKTREE_SETUP_CANCELLED: "cancelled",
  WORKTREE_SETUP_FAILED: "setup",
};

function typedAnalyticsBlocker(error: unknown): AnalyticsBlocker | null {
  if (error === null || typeof error !== "object" || !("code" in error)) {
    return null;
  }
  const code = error.code;
  return typeof code === "string"
    ? (ownValue(RPC_ERROR_BLOCKERS, code) ?? null)
    : null;
}

export function analyticsBlockerFromError(error: unknown): AnalyticsBlocker {
  const typedBlocker = typedAnalyticsBlocker(error);
  if (typedBlocker !== null) return typedBlocker;
  const text = analyticsErrorText(error);
  return (
    ANALYTICS_BLOCKER_PATTERNS.find(({ pattern }) => pattern.test(text))
      ?.blocker ?? "unknown"
  );
}

/**
 * Maps the four-state delivery result onto private-submit analytics
 * outcomes. `unconfirmed` never claims failure and never claims delivery -
 * it gets its own outcome rather than collapsing onto `confirmed` or
 * `failed`. A structured `failed` result (capture threw, DSN rejected) has no
 * `Error` to classify, so it gets a fixed `unknown` blocker; a thrown
 * exception from the mutation itself still goes through
 * `analyticsBlockerFromError` on the `onError` path.
 *
 * `attachmentCount` is the number of images on the request
 * that produced `result` - a low-cardinality integer the count-property
 * validator already accepts, so it rides along on every outcome rather than
 * needing its own event.
 */
export function reportIssuePrivateSubmitPropertiesFromResult(
  result:
    | { readonly status: "delivered" }
    | { readonly status: "queued" }
    | { readonly status: "unconfirmed" }
    | { readonly status: "unavailable" }
    | { readonly status: "failed" },
  attachmentCount: number,
):
  | {
      readonly outcome: "confirmed";
      readonly blocker: null;
      readonly attachment_count: number;
    }
  | {
      readonly outcome: "unconfirmed";
      readonly blocker: null;
      readonly attachment_count: number;
    }
  | {
      readonly outcome: "unavailable";
      readonly blocker: null;
      readonly attachment_count: number;
    }
  | {
      readonly outcome: "failed";
      readonly blocker: AnalyticsBlocker;
      readonly attachment_count: number;
    } {
  switch (result.status) {
    case "delivered":
      return {
        outcome: "confirmed",
        blocker: null,
        attachment_count: attachmentCount,
      };
    // An offline-queued report reports as `unconfirmed` rather than earning
    // its own analytics value: delivery genuinely has not happened yet, and
    // a new `outcome` literal is a change to every dashboard that reads this
    // event - not something to add as a side effect of a delivery fix.
    case "queued":
    case "unconfirmed":
      return {
        outcome: "unconfirmed",
        blocker: null,
        attachment_count: attachmentCount,
      };
    case "unavailable":
      return {
        outcome: "unavailable",
        blocker: null,
        attachment_count: attachmentCount,
      };
    case "failed":
      return {
        outcome: "failed",
        blocker: "unknown",
        attachment_count: attachmentCount,
      };
  }
}

/**
 * Host-update analytics trio shared by every install/update surface
 * (the in-app banner and the system-tray listener): `host_update_started`
 * on mutate, `host_update_succeeded` on success, `host_update_failed` on
 * error - differing only by `source`.
 */
export function hostUpdateAnalyticsCallbacks(source: AnalyticsSource): {
  readonly onStarted: () => void;
  readonly onSucceeded: () => void;
  readonly onFailed: (error: unknown) => void;
} {
  return {
    onStarted: () => {
      Analytics.getInstance().track(AnalyticsEvent.HostUpdateStarted, {
        source,
      });
    },
    onSucceeded: () => {
      Analytics.getInstance().track(AnalyticsEvent.HostUpdateSucceeded, null);
    },
    onFailed: (error) => {
      Analytics.getInstance().track(AnalyticsEvent.HostUpdateFailed, {
        blocker: analyticsBlockerFromError(error),
      });
    },
  };
}

/** Fires `setting_changed` for the given Settings section/setting pair. */
export function trackSettingChanged(
  section: AnalyticsSettingsSection,
  setting: AnalyticsSetting,
): void {
  Analytics.getInstance().track(AnalyticsEvent.SettingChanged, {
    source: "direct_ui",
    section,
    setting,
  });
}

/**
 * Wraps a settings-store setter so every call tracks `setting_changed` for
 * the given section before writing through. Shared by the Appearance and
 * General settings panels so both stay on one tracking contract.
 */
export function trackedSettingSetter<Value>(
  section: AnalyticsSettingsSection,
  setting: AnalyticsSetting,
  setter: (value: Value) => void,
): (value: Value) => void {
  return (value) => {
    trackSettingChanged(section, setting);
    setter(value);
  };
}

/**
 * Which product shell is emitting events. A phone-narrow desktop window is
 * still `desktop`: this is the install target, not the viewport.
 */
export function analyticsAppSurface(): "desktop" | "mobile" | "web" {
  if (isMobileApp()) return "mobile";
  return isWebApp() ? "web" : "desktop";
}

export function analyticsPlatform():
  | "android"
  | "ios"
  | "linux"
  | "macos"
  | "other"
  | "windows" {
  if (isMobileApp() || isWebApp()) {
    // `navigator.platform` reads "iPhone"/"Linux armv8l" on a phone, in a
    // WebView and a browser alike, which the desktop branches below would
    // misfile as other or linux; the user agent names the OS directly.
    if (/iphone|ipad|ipod/i.test(navigator.userAgent)) return "ios";
    if (/android/i.test(navigator.userAgent)) return "android";
    if (isMobileApp()) return "other";
  }
  const platform = navigator.platform.toLowerCase();
  if (platform.includes("mac")) return "macos";
  if (platform.includes("win")) return "windows";
  if (platform.includes("linux")) return "linux";
  return "other";
}

let phoneStagingBuild = false;

/**
 * Called once by the phone app's entry, before the first render. Its staging
 * build is a production bundle like the released one, so `MODE` cannot tell
 * them apart, and its version has no staging mark either.
 */
export function setPhoneStagingBuild(value: boolean): void {
  phoneStagingBuild = value;
}

function analyticsReleaseChannel():
  | "development"
  | "other"
  | "production"
  | "staging" {
  if (phoneStagingBuild) return "staging";
  if (import.meta.env.MODE === "development") return "development";
  if (import.meta.env.MODE === "production") return "production";
  return "other";
}

export class Analytics {
  private static instance: Analytics | null = null;
  private enabled: boolean;
  private readonly key: string | undefined;
  private identifiedUserId: string | null = null;

  private constructor() {
    this.key = import.meta.env.VITE_POSTHOG_KEY;
    this.enabled = !!this.key && import.meta.env.MODE !== "test";

    if (!this.enabled || this.key === undefined) return;

    const key = this.key;
    const config = isWebApp() ? WEB_POSTHOG_CONFIG : POSTHOG_CONFIG;
    if (this.guarded(() => posthog.init(key, config)) === null) {
      // A storage/security failure at init permanently disables analytics for
      // this process; the app must never pay for telemetry.
      this.enabled = false;
      return;
    }
    this.registerGlobals();
  }

  /**
   * Telemetry is best-effort and many call sites run product-critical work
   * after a capture, so no SDK exception may escape this adapter.
   */
  private guarded<Result>(operation: () => Result): Result | null {
    if (!this.enabled) return null;
    try {
      return operation();
    } catch {
      return null;
    }
  }

  private registerGlobals(): void {
    this.guarded(() =>
      posthog.register({
        app: "gui-app",
        app_surface: analyticsAppSurface(),
        app_version: import.meta.env.VITE_APP_VERSION ?? null,
        platform: analyticsPlatform(),
        release_channel: analyticsReleaseChannel(),
      }),
    );
  }

  static getInstance(): Analytics {
    if (Analytics.instance === null) Analytics.instance = new Analytics();
    return Analytics.instance;
  }

  /**
   * The SDK persists identity across renderer restarts, so the in-memory id
   * alone cannot see a cross-account transition on a cold start. Anonymous
   * state is `distinct_id === $device_id` (the SDK's own proxy for it).
   */
  private persistedIdentifiedUserId(): string | null {
    const distinctId = this.guarded(() => posthog.get_distinct_id());
    if (typeof distinctId !== "string") return null;
    const deviceId = this.guarded((): string | null => {
      const value: unknown = posthog.get_property("$device_id");
      return typeof value === "string" ? value : null;
    });
    return distinctId === deviceId ? null : distinctId;
  }

  identify(userId: string, email: string | null): boolean {
    if (!isSafeOpaqueIdentity(userId)) {
      this.identifiedUserId = null;
      this.guarded(() => posthog.reset());
      this.registerGlobals();
      return false;
    }
    const knownUserId =
      this.identifiedUserId ?? this.persistedIdentifiedUserId();
    if (knownUserId !== null && knownUserId !== userId) {
      // Cross-account transition (including a cold start on another account's
      // persisted state): drop the previous identity and session before the
      // new identify so the two accounts' streams cannot blend.
      this.guarded(() => posthog.reset());
      this.registerGlobals();
    }
    this.guarded(() =>
      posthog.identify(userId, email === null ? undefined : { email }),
    );
    this.identifiedUserId = userId;
    return true;
  }

  reset(): void {
    this.identifiedUserId = null;
    this.guarded(() => posthog.reset());
    this.registerGlobals();
  }

  track<Event extends AnalyticsEvent>(
    event: Event,
    properties: AnalyticsEventProperties[Event],
  ): boolean {
    const safeProperties = sanitizeAnalyticsProperties(event, properties);
    if (safeProperties === null) return false;
    this.guarded(() => posthog.capture(event, safeProperties));
    return true;
  }

  /**
   * {@link track}, past the SDK's batch queue. The SDK empties that queue as
   * the page goes away, but before later `pagehide` listeners run, and again
   * only if the window was on screen. An event one of those listeners queues
   * is lost with a window that was not; one sent at once still leaves.
   */
  trackNow<Event extends AnalyticsEvent>(
    event: Event,
    properties: AnalyticsEventProperties[Event],
  ): boolean {
    const safeProperties = sanitizeAnalyticsProperties(event, properties);
    if (safeProperties === null) return false;
    this.guarded(() =>
      posthog.capture(event, safeProperties, { send_instantly: true }),
    );
    return true;
  }

  /** Whom reports go to now, by the SDK's own id; `null` when none go out. */
  reporter(): string | null {
    return this.guarded(() => posthog.get_distinct_id());
  }

  /**
   * {@link trackNow}, for something that happened at `at`, before now. The SDK is
   * not given that date: it would end the current session and start another.
   */
  trackAt<Event extends AnalyticsEvent>(
    event: Event,
    properties: AnalyticsEventProperties[Event],
    at: Date,
  ): boolean {
    const safeProperties = sanitizeAnalyticsProperties(event, properties);
    if (safeProperties === null) return false;
    happenedAt = at;
    this.guarded(() =>
      posthog.capture(event, safeProperties, { send_instantly: true }),
    );
    happenedAt = null;
    return true;
  }
}
