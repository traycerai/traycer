import { collectPanes } from "@/stores/epics/canvas/tile-tree";
// Notification payload contract consumed by `NotificationFocusBridge`.
//
// Payloads travel from the runner (desktop / mobile) as `unknown`. The GUI
// decides how to interpret them. Parsing is total - unrecognized shapes
// produce `null` instead of throwing, so a bad payload cannot break the
// mounted runtime.

import { cloudChatIdOf } from "@traycer/protocol/persistence/chat-sync/cloud-chat-id";
import { v4 as uuidv4 } from "uuid";
import type { UseNavigateResult } from "@tanstack/react-router";
import {
  hostNotificationEnvironmentJoinRequestedPayloadSchema,
  hostNotificationEnvironmentJoinAnsweredPayloadSchema,
  parseKnownHostNotificationPayloadForKind,
} from "@traycer/protocol/host/notifications/contracts";
import { botIdSchema } from "@traycer/protocol/host/bot/schemas";
import { sandboxOsSchema } from "@traycer/protocol/host/sandbox-control";
import {
  existingEpicTabIntentWithNestedFocus,
  navigateToTabIntent,
  openOrFocusEpicIntent,
  resourceEpicTabIntent,
} from "@/lib/tab-navigation";
import { ensureSettingsTab } from "@/lib/commands/actions/open-system-tab";
import {
  preservedTileAwaitsChat,
  preservedTileRecordIsLive,
} from "@/lib/commands/actions/history-navigation";
import { isOpenEpicChatPendingMove } from "@/lib/canvas/tile-open/open-tile";
import { retireStaleTerminalTiles } from "@/lib/canvas/tile-open/retire-stale-terminal-tiles";
import { isTileInstanceUnrestorable } from "@/lib/canvas/unrestorable-tile-instances";
import {
  pickForConfiguration,
  type ConfigurationId,
} from "@/lib/settings-environment-pages";
import type { SettingsSectionId } from "@/lib/settings-sections";
import {
  findOpenArtifactInTab,
  findOpenTileInTab,
  useEpicCanvasStore,
} from "@/stores/epics/canvas/store";
import { TILE_KIND_BROWSER_SESSION } from "@/stores/epics/canvas/tile-kinds";
import {
  hasConflictingChatPublicIds,
  sameChat,
  type EpicArtifactRef,
} from "@/stores/epics/canvas/types";
import { displayTitle } from "@/lib/display-title";
import {
  browserSessionTileId,
  makeBrowserSessionTileRef,
} from "@/stores/epics/canvas/tile-schema/browser-tile";
import type { ChatTranscriptJumpTarget } from "@/stores/chats/chat-transcript-jump-store";
import { jumpOnPlacement } from "@/lib/chats/request-placed-transcript-jump";
import { selectWorktreeCleanupView } from "@/stores/settings/worktree-cleanup-view-store";
import { carryViewedHostIntoSettingsScope } from "@/components/settings/host-scope/carry-viewed-host-into-settings";
import { chatLookupVerdict } from "@/lib/chats/ensure-chats-held";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { markOptionalFocusRequest } from "@/lib/optional-focus-requests";
import { openA2aReviewQueue } from "@/lib/a2a-review/open-a2a-review-queue";
import {
  requestSandboxesPageConfiguration,
  sandboxSetupBuildAnchor,
} from "@/stores/sandboxes/sandboxes-page-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { requestConnectorsPage } from "@/stores/settings/connectors-page-store";
import { useTaskMoveDialogStore } from "@/stores/task-move/task-move-dialog-store";
import { chatTitleKindForTask } from "@/lib/bots-in-tasks/chat-title-kind-for-task";

import type { JoinNotification } from "./join-notification";
export type NotificationPayloadKind =
  | JoinNotification["kind"]
  | "session"
  | "artifact"
  | "epic"
  | "approval"
  | "interview"
  | "feedbackDraft"
  | "chat"
  | "terminal"
  | "browserSession"
  | "hostSurface"
  | "a2aReviewQueue"
  | "taskMoveRequest"
  | "sandboxSetup"
  | "connectorsPage"
  | "connectors";

export interface SessionNotificationPayload {
  readonly kind: "session";
  readonly sessionId: string;
}

export interface ArtifactNotificationPayload {
  readonly kind: "artifact";
  readonly artifactId: string;
  readonly epicId: string | undefined;
  readonly threadId: string | undefined;
}

export interface EpicNotificationPayload {
  readonly kind: "epic";
  readonly epicId: string;
}

export interface ApprovalNotificationPayload {
  readonly kind: "approval";
  readonly epicId: string | undefined;
  readonly chatId: string | undefined;
  readonly approvalId: string | undefined;
  readonly sessionId: string | undefined;
  readonly artifactId: string | undefined;
}

export interface InterviewNotificationPayload {
  readonly kind: "interview";
  readonly epicId: string;
  readonly chatId: string;
  readonly interviewBlockId: string | undefined;
}

/** A feedback draft an agent wrote, waiting on its `tool_call` block. */
export interface FeedbackDraftNotificationPayload {
  readonly kind: "feedbackDraft";
  readonly epicId: string;
  readonly chatId: string;
  readonly blockId: string;
}

export interface ChatNotificationPayload {
  readonly publicId?: string | undefined;
  readonly kind: "chat";
  readonly epicId: string;
  readonly chatId: string | undefined;
  /** Durable host binding of the chat itself. This may differ from the host
   * that authored the notification feed row. */
  readonly hostId?: string;
  /** Optional transcript row associated with the notification occurrence. */
  readonly messageId?: string;
  readonly personReply?: { readonly blockId?: string };
  /** An answer the bot thought worth telling: the row is that answer. */
  readonly told?: { readonly blockId?: string };
  /** Optional durable event associated with an inline transcript occurrence. */
  readonly eventId?: string;
  /** The agent's request the row is about. Only the chat's own host serves
   * it, so the row opens the chat there, on the request's card. */
  readonly requestId?: string;
  /** The block that draws that request, when the row names it: the chat's host
   * can place it however far back it is, answered or not. */
  readonly requestBlockId?: string;
  /** Explicit current-state navigation. Final Done always supersedes an older
   * occurrence anchor and opens at the live end of the transcript. */
  readonly scrollToEnd?: true;
  /**
   * What `chatId` names, when the row says so (a review decision does):
   * `chat` for certain, so a same-id terminal tile is stale and never stands
   * in for it; `terminal` for a terminal agent, which may have become a chat
   * under the same id, routed by {@link routeTerminalAgentNotification} and
   * never to a chat tile for an id no chat holds. Absent on every other row.
   */
  readonly surface?: "chat" | "terminal";
  /**
   * What opens instead once the person can no longer open the chat, for a row
   * whose subject outlives it. Opening such a row asks for the chat first.
   */
  readonly ifGone?: SandboxSetupNotificationPayload;
}

/**
 * A team environment's review queue, where its current admins decide the
 * screened messages held for them: the grouped pending-review notice. It
 * opens on the host serving the window, the person's own (`openA2aReviewQueue`
 * with `hostId: null`): the notice comes from the cloud and names no host, and
 * the queue rechecks admin rights itself.
 */
export interface A2aReviewQueueNotificationPayload {
  readonly kind: "a2aReviewQueue";
  readonly environmentId: string;
}

/**
 * A team asks the person to take one of its tasks: opens the task with the
 * request over it, for the person to accept or decline.
 */
export interface TaskMoveRequestNotificationPayload {
  readonly kind: "taskMoveRequest";
  readonly epicId: string;
  readonly moveId: string;
}

/**
 * An environment's sandbox setup in Settings, scrolled to `anchor` in it. For a
 * notice about a setup with no chat to open, or whose chat is gone. Like the review queue it comes
 * from the cloud and names no host.
 */
export interface SandboxSetupNotificationPayload {
  readonly kind: "sandboxSetup";
  readonly environmentId: string;
  readonly anchor: string;
}

/**
 * A configuration's Connectors page in Settings. `service` is the connector
 * the notice is about, whose mark it wears. Like the review queue it comes
 * from the cloud and names no host.
 */
export interface ConnectorsPageNotificationPayload {
  readonly kind: "connectorsPage";
  readonly configurationId: ConfigurationId;
  readonly service: string;
}

/**
 * A service in an environment's Connectors, for a notice that it can now be
 * connected. It comes from the cloud and names no host.
 */
export interface ConnectorsNotificationPayload {
  readonly kind: "connectors";
  readonly environmentId: string;
  readonly catalogueId: string;
  /** With the choice of a bot for it open. Only a link asks for that. */
  readonly addToBot?: true;
}

type ConnectorsNoticePayload =
  | ConnectorsPageNotificationPayload
  | ConnectorsNotificationPayload;

export interface TerminalNotificationPayload {
  readonly kind: "terminal";
  readonly epicId: string;
  readonly terminalId: string;
  readonly tabId: string;
  readonly paneId: string;
  readonly tileInstanceId: string;
}

/**
 * A parked browser session's tile. `sessionId`/`tabId` address the tile
 * deterministically (its canvas node id is `browser-session:<sessionId>:<tabId>`),
 * and the session is host-local for life - so this routes only to a tile bound
 * to the row's origin host, never to a same-id tile on another machine.
 */
export interface BrowserSessionNotificationPayload {
  readonly kind: "browserSession";
  readonly epicId: string;
  readonly sessionId: string;
  readonly tabId: string;
  /**
   * The chat whose agent asked for the person, when the row names it: who
   * the notification is from, for its mark. Never the click's target, which
   * is the tile above.
   */
  readonly requestingChatId: string | undefined;
}

/**
 * A host-managed surface rather than a document inside an epic.
 *
 * One destination FAMILY, not one payload kind per operation: the notification
 * model is expected to grow to test boxes, development environments, and other
 * host-owned resources, and each of those would otherwise add a transport type
 * for what is really the same navigation shape. `surface` grows here in client
 * code - it is never persisted in a notification row, because a durable route
 * would freeze today's UI into data that outlives it.
 *
 * `focus` is a HINT. A surface must always be reachable without it: the
 * resource a row describes may be gone by the time the row is read (a deleted
 * worktree, by construction), and failing to resolve a focus target must never
 * turn into a dead-end activation.
 */
export type HostSurfaceNotificationPayload = {
  readonly kind: "hostSurface";
  /**
   * Which view WITHIN the surface, when the surface has more than one. Also a
   * hint, and for the same reason `focus` is: a build that does not know a view
   * must land on the surface itself rather than refuse to navigate, so this can
   * only ever narrow a destination that already works without it.
   */
  readonly view?: "cleanupHistory" | undefined;
  readonly focus: { readonly resourceId: string } | undefined;
} & (
  | {
      readonly surface: "worktreeSettings";
      /** Cleanup history names its host; manual deletion keeps the current scope. */
      readonly hostId?: string | undefined;
    }
  | {
      readonly surface: "notificationSettings";
      /** The computer whose hooks were removed. Still required on the wire; the row opens Alerts, which no host scopes. */
      readonly hostId: string;
    }
);

type EnvironmentSettingsNotice =
  | JoinNotification
  | SandboxSetupNotificationPayload
  | ConnectorsNoticePayload;

export type NotificationPayload =
  | EnvironmentSettingsNotice
  | SessionNotificationPayload
  | ArtifactNotificationPayload
  | EpicNotificationPayload
  | ApprovalNotificationPayload
  | InterviewNotificationPayload
  | FeedbackDraftNotificationPayload
  | ChatNotificationPayload
  | TerminalNotificationPayload
  | BrowserSessionNotificationPayload
  | HostSurfaceNotificationPayload
  | A2aReviewQueueNotificationPayload
  | TaskMoveRequestNotificationPayload;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}

function readString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function parseSessionPayload(
  value: Record<string, unknown>,
): SessionNotificationPayload | null {
  const sessionId = readString(value.sessionId);
  if (sessionId === null) {
    return null;
  }
  return { kind: "session", sessionId };
}

function parseArtifactPayload(
  value: Record<string, unknown>,
): ArtifactNotificationPayload | null {
  const artifactId = readString(value.artifactId);
  if (artifactId === null) {
    return null;
  }
  const epicId = readString(value.epicId);
  const threadId = readString(value.threadId);
  return {
    kind: "artifact",
    artifactId,
    epicId: epicId === null ? undefined : epicId,
    threadId: threadId === null ? undefined : threadId,
  };
}

function parseEpicPayload(
  value: Record<string, unknown>,
): EpicNotificationPayload | null {
  const epicId = readString(value.epicId);
  if (epicId === null) {
    return null;
  }
  return { kind: "epic", epicId };
}

function readChatId(value: unknown): string | null {
  const id = readString(value);
  return id === null ? null : cloudChatIdOf(id);
}

function parseChatPayload(
  value: Record<string, unknown>,
): ChatNotificationPayload | null {
  const epicId = readString(value.epicId);
  if (epicId === null) {
    return null;
  }
  const chatId =
    value.surface === "terminal"
      ? readString(value.chatId)
      : readChatId(value.chatId);
  const hostId = readString(value.hostId);
  const requestId = readString(value.requestId);
  const requestBlockId = readString(value.requestBlockId);
  return {
    kind: "chat",
    epicId,
    chatId: chatId === null ? undefined : chatId,
    ...(hostId === null ? {} : { hostId }),
    ...(requestId === null ? {} : { requestId }),
    ...(requestBlockId === null ? {} : { requestBlockId }),
    ...parseChatTranscriptAnchor(value),
    ...parseChatSurface(value.surface),
    ...parseChatIfGone(value.ifGone),
  };
}

function parseChatSurface(
  value: unknown,
): Pick<ChatNotificationPayload, "surface"> {
  return value === "chat" || value === "terminal" ? { surface: value } : {};
}

function parseChatIfGone(
  value: unknown,
): Pick<ChatNotificationPayload, "ifGone"> {
  const parsed = isRecord(value) ? parseEnvironmentPayload(value) : null;
  return parsed?.kind === "sandboxSetup" ? { ifGone: parsed } : {};
}

/**
 * Where a chat row opens its transcript: a person's reply, the live end for a
 * final Done, or else the occurrence's own message or event. A told answer is
 * found by its block where the row names it, by its message otherwise.
 */
function parseChatTranscriptAnchor(
  value: Record<string, unknown>,
): Pick<
  ChatNotificationPayload,
  "personReply" | "told" | "messageId" | "eventId" | "scrollToEnd"
> {
  const messageId = readString(value.messageId);
  const eventId = readString(value.eventId);
  const reply =
    value.outcome !== "errored" && isRecord(value.personReply)
      ? value.personReply
      : null;
  const blockId = readString(reply?.blockId);
  const scrollToEnd =
    reply === null &&
    (value.outcome === "completed" ||
      (value.outcome === undefined && value.scrollToEnd === true)) &&
    value.backgroundWorkRunning !== true;
  const includeTranscriptAnchor = !scrollToEnd;
  return {
    ...(reply === null
      ? {}
      : { personReply: blockId === null ? {} : { blockId } }),
    ...(isRecord(value.told) ? { told: parseTold(value.told) } : {}),
    messageId:
      includeTranscriptAnchor && messageId !== null ? messageId : undefined,
    eventId: includeTranscriptAnchor && eventId !== null ? eventId : undefined,
    ...(scrollToEnd ? { scrollToEnd: true as const } : {}),
  };
}

function parseTold(value: Record<string, unknown>): {
  readonly blockId?: string;
} {
  const blockId = readString(value.blockId);
  return blockId === null ? {} : { blockId };
}

/** A destination in an environment; null for any other kind. */
function parseEnvironmentPayload(
  value: Record<string, unknown>,
):
  | JoinNotification
  | A2aReviewQueueNotificationPayload
  | SandboxSetupNotificationPayload
  | ConnectorsNotificationPayload
  | null {
  const { kind } = value;
  if (kind === "environment_join_requested")
    return (
      hostNotificationEnvironmentJoinRequestedPayloadSchema.safeParse(value)
        .data ?? null
    );
  if (kind === "environment_join_answered")
    return (
      hostNotificationEnvironmentJoinAnsweredPayloadSchema.safeParse(value)
        .data ?? null
    );
  const environmentId = readString(value.environmentId);
  if (environmentId === null) return null;
  if (kind === "a2aReviewQueue") return { kind, environmentId };
  if (kind === "connectors") {
    const catalogueId = readString(value.catalogueId);
    return catalogueId === null ? null : { kind, environmentId, catalogueId };
  }
  const anchor = parseSandboxSetupAnchor(value);
  return kind === "sandboxSetup" && anchor !== null
    ? { kind, environmentId, anchor }
    : null;
}

/** A phone alert names a setup's newest build by its system alone. */
function parseSandboxSetupAnchor(
  value: Record<string, unknown>,
): string | null {
  const os = sandboxOsSchema.safeParse(value.os);
  return os.success
    ? sandboxSetupBuildAnchor(os.data)
    : readString(value.anchor);
}

function parseConnectorsPagePayload(
  value: Record<string, unknown>,
): ConnectorsPageNotificationPayload | null {
  const configurationId = readString(value.configurationId);
  const service = readString(value.service);
  return configurationId === null || service === null
    ? null
    : { kind: "connectorsPage", configurationId, service };
}

function parseTaskMoveRequestPayload(
  value: Record<string, unknown>,
): TaskMoveRequestNotificationPayload | null {
  const epicId = readString(value.epicId);
  const moveId = readString(value.moveId);
  return epicId === null || moveId === null
    ? null
    : { kind: "taskMoveRequest", epicId, moveId };
}

function parseTerminalPayload(
  value: Record<string, unknown>,
): TerminalNotificationPayload | null {
  const epicId = readString(value.epicId);
  const terminalId = readString(value.terminalId);
  const tabId = readString(value.tabId);
  const paneId = readString(value.paneId);
  const tileInstanceId = readString(value.tileInstanceId);
  if (
    epicId === null ||
    terminalId === null ||
    tabId === null ||
    paneId === null ||
    tileInstanceId === null
  ) {
    return null;
  }
  return {
    kind: "terminal",
    epicId,
    terminalId,
    tabId,
    paneId,
    tileInstanceId,
  };
}

function parseBrowserSessionPayload(
  value: Record<string, unknown>,
): BrowserSessionNotificationPayload | null {
  const parsed = parseKnownHostNotificationPayloadForKind(
    "browser.human.needed",
    value,
  );
  if (parsed === null || parsed.kind !== "browser_human_needed") {
    return null;
  }
  return {
    kind: "browserSession",
    epicId: parsed.epicId,
    sessionId: parsed.sessionId,
    tabId: parsed.tabId,
    requestingChatId: readChatId(parsed.chatId) ?? undefined,
  };
}

/**
 * The already-normalized shape, as it rides a native activation envelope's
 * `route`. `parseBrowserSessionPayload` above reads the RAW host payload
 * (`browser.human.needed`); this reads what that produced, because
 * `parseEnvelopeV1` re-parses its own route on the way back in.
 */
function parseNormalizedBrowserSessionPayload(
  value: Record<string, unknown>,
): BrowserSessionNotificationPayload | null {
  const epicId = readString(value.epicId);
  const sessionId = readString(value.sessionId);
  const tabId = readString(value.tabId);
  if (epicId === null || sessionId === null || tabId === null) {
    return null;
  }
  return {
    kind: "browserSession",
    epicId,
    sessionId,
    tabId,
    requestingChatId: readChatId(value.requestingChatId) ?? undefined,
  };
}

function parseApprovalPayload(
  value: Record<string, unknown>,
): ApprovalNotificationPayload | null {
  const epicId = readString(value.epicId);
  const chatId = readChatId(value.chatId);
  const sessionId = readString(value.sessionId);
  if (epicId === null && sessionId === null) {
    return null;
  }
  const approvalId = readString(value.approvalId);
  const artifactId = readString(value.artifactId);
  return {
    kind: "approval",
    epicId: epicId === null ? undefined : epicId,
    chatId: chatId === null ? undefined : chatId,
    approvalId: approvalId === null ? undefined : approvalId,
    sessionId: sessionId === null ? undefined : sessionId,
    artifactId: artifactId === null ? undefined : artifactId,
  };
}

function parseInterviewPayload(
  value: Record<string, unknown>,
): InterviewNotificationPayload | null {
  const epicId = readString(value.epicId);
  const chatId = readChatId(value.chatId);
  if (epicId === null || chatId === null) {
    return null;
  }
  const interviewBlockId = readString(value.interviewBlockId);
  return {
    kind: "interview",
    epicId,
    chatId,
    interviewBlockId: interviewBlockId === null ? undefined : interviewBlockId,
  };
}

function parseFeedbackDraftPayload(
  value: Record<string, unknown>,
): FeedbackDraftNotificationPayload | null {
  const epicId = readString(value.epicId);
  const chatId = readChatId(value.chatId);
  const blockId = readString(value.blockId);
  if (epicId === null || chatId === null || blockId === null) {
    return null;
  }
  return { kind: "feedbackDraft", epicId, chatId, blockId };
}

/**
 * Total parse of a host-surface destination. An unknown `surface` yields
 * `null` (degrade to opening the centre) rather than a payload the router
 * would have to guess at - a native envelope can arrive from a NEWER build
 * that knows surfaces this one does not.
 */
function parseHostSurfacePayload(
  value: Record<string, unknown>,
): HostSurfaceNotificationPayload | null {
  if (
    value.surface !== "worktreeSettings" &&
    value.surface !== "notificationSettings"
  ) {
    return null;
  }
  const focus = isRecord(value.focus)
    ? readString(value.focus.resourceId)
    : null;
  // An unknown `view` degrades to the surface's default view, exactly as an
  // unresolvable `focus` degrades to no focus. A native envelope can arrive
  // from a newer build naming views this one has never heard of.
  const view = value.view === "cleanupHistory" ? "cleanupHistory" : undefined;
  const hostId = readString(value.hostId);
  if (value.surface === "notificationSettings") {
    return hostId === null
      ? null
      : {
          kind: "hostSurface",
          surface: "notificationSettings",
          hostId,
          focus: undefined,
        };
  }
  return {
    kind: "hostSurface",
    surface: "worktreeSettings",
    view,
    hostId: hostId === null ? undefined : hostId,
    focus: focus === null ? undefined : { resourceId: focus },
  };
}

export function parseNotificationPayload(
  value: unknown,
): NotificationPayload | null {
  if (!isRecord(value)) {
    return null;
  }

  switch (value.kind) {
    case "hostSurface":
      return parseHostSurfacePayload(value);
    case "session":
      return parseSessionPayload(value);
    case "artifact":
      return parseArtifactPayload(value);
    case "epic":
      return parseEpicPayload(value);
    case "chat":
      return parseChatPayload(value);
    case "terminal":
      return parseTerminalPayload(value);
    case "browser_human_needed":
      return parseBrowserSessionPayload(value);
    case "browserSession":
      return parseNormalizedBrowserSessionPayload(value);
    case "approval":
      return parseApprovalPayload(value);
    case "interview":
      return parseInterviewPayload(value);
    case "feedback_draft":
    case "feedbackDraft":
      return parseFeedbackDraftPayload(value);
    case "taskMoveRequest":
      return parseTaskMoveRequestPayload(value);
    case "connectorsPage":
      return parseConnectorsPagePayload(value);
    default:
      return parseEnvironmentPayload(value);
  }
}

export type NotificationNavigate = UseNavigateResult<string>;

/** These notices open Settings and have no chat or task to group by. */
export function isEnvironmentSettingsNotice(
  payload: NotificationPayload,
): payload is EnvironmentSettingsNotice {
  return (
    payload.kind === "connectorsPage" ||
    payload.kind === "connectors" ||
    payload.kind === "sandboxSetup" ||
    payload.kind === "environment_join_requested" ||
    payload.kind === "environment_join_answered"
  );
}

/**
 * Pure predicate mirroring `routeNotification`'s no-op branches, without
 * navigating. Lets a caller (native click routing) decide upfront whether an
 * activation will actually go anywhere, so a non-navigable payload (a
 * `session` kind, or an `artifact`/`approval` missing the ids it needs) can
 * fall back to opening the center instead of activating silently.
 */
export function isNotificationPayloadRoutable(
  payload: NotificationPayload,
): boolean {
  if (isEnvironmentSettingsNotice(payload)) return true;
  switch (payload.kind) {
    // `hostSurface` is always routable: the surface needs no ids to resolve,
    // and its focus hint is allowed to miss.
    case "chat":
      return !isBotChat(payload);
    case "epic":
    case "interview":
    case "feedbackDraft":
    case "terminal":
    case "browserSession":
    case "hostSurface":
    case "a2aReviewQueue":
    case "taskMoveRequest":
      return true;
    case "approval":
      return payload.epicId !== undefined && payload.chatId !== undefined;
    case "artifact":
      return payload.epicId !== undefined;
    case "session":
      return false;
  }
}

/**
 * Share the routing contract across notification surfaces.
 */
export function routeNotification(
  navigate: NotificationNavigate,
  payload: NotificationPayload,
  receivedAt: number,
): void {
  // Host-agnostic legacy entry: no origin to honour, so the hostless fallback
  // is the correct destination and the origin-bound answer is not consulted.
  routeNotificationForHost(navigate, payload, receivedAt, {
    originHostId: null,
    effectiveHostId: null,
  });
}

export interface NotificationHostRouteContext {
  /** Search can identify a particular send within the payload's message. */
  readonly searchReply?:
    | Extract<ChatTranscriptJumpTarget, { kind: "person-reply" }>
    | undefined;
  readonly originHostId: string | null;
  readonly effectiveHostId: string | null;
}

/**
 * Routes a notification and answers whether it reached the required
 * host-bound target. Approval/interview rows require their feed origin;
 * chat lifecycle rows may name the chat's distinct durable host in payload.
 *
 * `false` means the route fell through to a hostless intent, which resolves
 * through the ambient effective host - fine for an epic or a plain chat, wrong
 * for an approval or interview that only its origin host can serve.
 */
export function routeNotificationForHost(
  navigate: NotificationNavigate,
  payload: NotificationPayload,
  receivedAt: number,
  context: NotificationHostRouteContext,
): boolean {
  if (isEnvironmentSettingsNotice(payload)) {
    return routeEnvironmentSettingsNotice(navigate, payload);
  }
  const { originHostId, effectiveHostId } = context;
  switch (payload.kind) {
    case "epic":
      navigateToTabIntent(
        navigate,
        openOrFocusEpicIntent({
          epicId: payload.epicId,
          focus: {
            focusedAt: receivedAt,
            focusArtifactId: undefined,
            focusAgentPublicId: undefined,
            focusThreadId: undefined,
            migrationSource: undefined,
          },
        }),
        undefined,
      );
      return true;
    case "chat":
      return routeChatNotification(navigate, payload, receivedAt, context);
    case "terminal":
      routeTerminalNotification(navigate, payload, receivedAt, originHostId);
      return true;
    case "browserSession":
      return routeBrowserSessionNotification(
        navigate,
        payload,
        receivedAt,
        originHostId,
      );
    case "approval":
      return routeApprovalNotification(navigate, payload, receivedAt, context);
    case "interview":
      return routeEpicChatNotification(
        navigate,
        {
          kind: "chat",
          epicId: payload.epicId,
          chatId: payload.chatId,
          messageId: undefined,
          eventId: undefined,
        },
        receivedAt,
        {
          targetHostId: originHostId,
          effectiveHostId,
          transcriptTarget:
            payload.interviewBlockId === undefined
              ? null
              : { kind: "block", blockId: payload.interviewBlockId },
          requiresTargetHost: true,
          confirmedChat: false,
        },
      );
    // The draft's card is the block itself: open the chat, scroll to it and
    // expand it, on the host that holds the draft.
    case "feedbackDraft":
      return routeEpicChatNotification(
        navigate,
        {
          kind: "chat",
          epicId: payload.epicId,
          chatId: payload.chatId,
          messageId: undefined,
          eventId: undefined,
        },
        receivedAt,
        {
          targetHostId: originHostId,
          effectiveHostId,
          transcriptTarget: { kind: "block", blockId: payload.blockId },
          requiresTargetHost: true,
          confirmedChat: false,
        },
      );
    case "artifact":
      return routeArtifactNotification(navigate, payload, receivedAt);
    case "hostSurface":
      routeHostSurfaceNotification(navigate, payload);
      return true;
    // The task opens with the request over it.
    case "taskMoveRequest":
      routeNotificationForHost(
        navigate,
        { kind: "epic", epicId: payload.epicId },
        receivedAt,
        context,
      );
      useTaskMoveDialogStore.getState().openAccept({
        taskId: payload.epicId,
        moveId: payload.moveId,
        taskTitle: null,
      });
      return true;
    // Opens over whatever the window shows; it navigates nowhere.
    case "a2aReviewQueue":
      openA2aReviewQueue({
        hostId: null,
        environmentId: payload.environmentId,
      });
      return true;
    case "session":
      return false;
  }
}

/** An artifact in its task, on the thread it names. `false` without a task. */
function routeArtifactNotification(
  navigate: NotificationNavigate,
  payload: ArtifactNotificationPayload,
  receivedAt: number,
): boolean {
  if (payload.epicId === undefined) return false;
  navigateToTabIntent(
    navigate,
    openOrFocusEpicIntent({
      epicId: payload.epicId,
      focus: {
        focusedAt: receivedAt,
        focusArtifactId: payload.artifactId,
        focusAgentPublicId: undefined,
        focusThreadId: payload.threadId,
        migrationSource: undefined,
      },
    }),
    undefined,
  );
  return true;
}

function routeEnvironmentSettingsNotice(
  navigate: NotificationNavigate,
  payload: EnvironmentSettingsNotice,
): boolean {
  switch (payload.kind) {
    case "connectors":
    case "connectorsPage":
      routeConnectorsNotice(navigate, payload);
      return true;
    case "environment_join_requested":
    case "environment_join_answered":
      // The activation handler resolves these against live membership.
      return false;
    case "sandboxSetup":
      requestSandboxesPageConfiguration({
        kind: "setup",
        environmentId: payload.environmentId,
        anchor: payload.anchor,
      });
      openSettingsPage(navigate, "sandboxes");
      return true;
  }
}

/** The Connectors page the notice names, on its service where it can. */
function routeConnectorsNotice(
  navigate: NotificationNavigate,
  payload: ConnectorsNoticePayload,
): void {
  if (payload.kind === "connectors") {
    requestConnectorsPage({
      environmentId: payload.environmentId,
      catalogueId: payload.catalogueId,
      addToBot: payload.addToBot,
    });
  } else {
    useSettingsEnvironmentPickStore
      .getState()
      .setPick(pickForConfiguration(payload.configurationId));
  }
  openSettingsPage(navigate, "mcp-servers");
}

function openSettingsPage(
  navigate: NotificationNavigate,
  subSection: "mcp-servers" | "sandboxes",
): void {
  navigateToTabIntent(
    navigate,
    ensureSettingsTab({ subSection, resetToGeneral: false }),
    undefined,
  );
}

/**
 * An approval prompt: its chat on the feed's origin host, the only host that
 * can answer it, scrolled to the approval. `false` for a row naming no chat.
 */
function routeApprovalNotification(
  navigate: NotificationNavigate,
  payload: ApprovalNotificationPayload,
  receivedAt: number,
  context: NotificationHostRouteContext,
): boolean {
  if (payload.epicId === undefined || payload.chatId === undefined) {
    return false;
  }
  return routeEpicChatNotification(
    navigate,
    {
      kind: "chat",
      epicId: payload.epicId,
      chatId: payload.chatId,
      messageId: undefined,
      eventId: undefined,
    },
    receivedAt,
    {
      targetHostId: context.originHostId,
      effectiveHostId: context.effectiveHostId,
      transcriptTarget:
        payload.approvalId === undefined
          ? null
          : { kind: "approval", approvalId: payload.approvalId },
      requiresTargetHost: true,
      confirmedChat: false,
    },
  );
}

/**
 * Opens the browser tab a parked session waits in, on the session's own host,
 * through the tile-open seam: a tile already on the canvas is focused (dedupe
 * matches id and host) and one that is not is placed, so the tap lands on the
 * tab whether or not its task is already in front. It is placed on the canvas
 * even where browser tabs open as picture in picture: the person came to act
 * in it, and the floating preview cannot be acted in. A browser tab is not an
 * artifact record, so it is never left to the route's `focusArtifactId`
 * auto-open, which resolves records only and would wait for it forever.
 *
 * `false` only when no host is known for the session - no origin, and no tile
 * of it on an open canvas - so its task opens through the effective host and
 * the caller can decline to credit an activation that never reached it.
 */
function routeBrowserSessionNotification(
  navigate: NotificationNavigate,
  payload: BrowserSessionNotificationPayload,
  receivedAt: number,
  originHostId: string | null,
): boolean {
  const placed = findPlacedBrowserSessionTile(payload, originHostId);
  const hostId = originHostId ?? placed?.hostId ?? null;
  const focus = {
    focusedAt: receivedAt,
    focusArtifactId: undefined,
    focusAgentPublicId: undefined,
    focusThreadId: undefined,
    migrationSource: undefined,
  };
  if (hostId === null) {
    navigateToTabIntent(
      navigate,
      openOrFocusEpicIntent({ epicId: payload.epicId, focus }),
      undefined,
    );
    return false;
  }
  navigateToTabIntent(
    navigate,
    resourceEpicTabIntent({
      epicId: payload.epicId,
      tabId: placed?.tabId ?? null,
      name: undefined,
      focus,
      preparation: {
        kind: "open-tile",
        node: makeBrowserSessionTileRef({
          hostId,
          sessionId: payload.sessionId,
          tabId: payload.tabId,
        }),
        gesture: "explicit",
        landsOnCanvas: true,
      },
      includeNestedFocus: true,
    }),
    undefined,
  );
  return true;
}

/**
 * The open header tab of the task already showing this session's tab, and the
 * host that tile is bound to. With an origin, only a tile on that host counts:
 * the session lives there for life.
 */
function findPlacedBrowserSessionTile(
  payload: BrowserSessionNotificationPayload,
  originHostId: string | null,
): { readonly tabId: string; readonly hostId: string } | null {
  const tileId = browserSessionTileId(payload);
  const state = useEpicCanvasStore.getState();
  for (const tabId of state.openTabOrder) {
    if (state.tabsById[tabId]?.epicId !== payload.epicId) continue;
    const found =
      originHostId === null
        ? findOpenArtifactInTab(tabId, tileId)
        : findOpenTileInTab(tabId, { id: tileId, hostId: originHostId });
    if (found === null) continue;
    const tile =
      state.canvasByTabId[tabId]?.tilesByInstanceId[found.instanceId];
    if (tile?.type !== TILE_KIND_BROWSER_SESSION) continue;
    return { tabId, hostId: tile.hostId };
  }
  return null;
}

/**
 * Opens the host-managed surface a row points at.
 *
 * Goes through `ensureSettingsTab` rather than navigating to the route
 * directly so the Settings tab exists, is focused, and REMEMBERS worktrees as
 * its last section - the same path the command palette and header take. Panel
 * state that lives outside the route (search text, tier filters, sort) is
 * therefore untouched: the user lands back on the list they had set up.
 *
 * Worktree deletion passes no focus hint on purpose. The row it would point at
 * has just been deleted, so the only honest destination is the list.
 *
 * The two host-scoped hints are applied BEFORE navigating, so the panel reads
 * them on its first render rather than flashing the wrong host or the wrong
 * sub-view. Both are total: a row with neither (every manual deletion row)
 * leaves the administered host alone and selects the inventory, which is the
 * destination those rows have always had.
 */
function routeHostSurfaceNotification(
  navigate: NotificationNavigate,
  payload: HostSurfaceNotificationPayload,
): void {
  if (payload.surface === "worktreeSettings") {
    carryViewedHostIntoSettingsScope(payload.hostId ?? null);
    selectWorktreeCleanupView(
      payload.view === "cleanupHistory" ? "cleanupHistory" : "settings",
      payload.focus?.resourceId ?? null,
    );
  }
  navigateToTabIntent(
    navigate,
    ensureSettingsTab({
      subSection: HOST_SURFACE_SETTINGS_SECTION[payload.surface],
      resetToGeneral: false,
    }),
    undefined,
  );
}

/**
 * The Record requires a Settings destination for every host surface.
 */
const HOST_SURFACE_SETTINGS_SECTION: Record<
  HostSurfaceNotificationPayload["surface"],
  SettingsSectionId
> = {
  worktreeSettings: "worktrees",
  // A "hooks removed" row. Notification hooks are gone from the app, and with
  // them the host page that listed them, so it opens Alerts, where what is
  // left to set about notifications lives; that page is not the host's, so
  // the row's host is not carried into the Settings scope.
  notificationSettings: "alerts",
};

function focusTileIntent(input: {
  readonly epicId: string;
  readonly receivedAt: number;
  readonly focusArtifactId: string | undefined;
  readonly match: {
    readonly tabId: string;
    readonly paneId: string;
    readonly instanceId: string;
  } | null;
}) {
  const focus = {
    focusedAt: input.receivedAt,
    focusArtifactId: input.focusArtifactId,
    focusAgentPublicId: undefined,
    focusThreadId: undefined,
    migrationSource: undefined,
  };
  if (input.match === null) {
    return openOrFocusEpicIntent({ epicId: input.epicId, focus });
  }
  return existingEpicTabIntentWithNestedFocus({
    epicId: input.epicId,
    tabId: input.match.tabId,
    focus,
    nestedFocus: useEpicCanvasStore
      .getState()
      .prepareSetActiveTileTabFocusTarget(
        input.match.tabId,
        input.match.paneId,
        input.match.instanceId,
      ),
  });
}

function routeTerminalNotification(
  navigate: NotificationNavigate,
  payload: TerminalNotificationPayload,
  receivedAt: number,
  originHostId: string | null,
): void {
  const state = useEpicCanvasStore.getState();
  const tab = state.tabsById[payload.tabId];
  const namedTile =
    state.canvasByTabId[payload.tabId]?.tilesByInstanceId[
      payload.tileInstanceId
    ];
  const terminalOpen = namedTile?.type === "terminal";
  if (
    !terminalOpen &&
    routeOpenChatNotification(
      navigate,
      { kind: "chat", epicId: payload.epicId, chatId: payload.terminalId },
      receivedAt,
      { targetHostId: originHostId, transcriptTarget: null },
    )
  ) {
    return;
  }
  // The payload names the EXACT tab that owns the terminal. Prepare THAT tab's
  // nested focus and activate it - never resolve by epic, which would pick an
  // active/MRU same-epic sibling and land on the wrong tab. A retained,
  // currently-closed tab is reopened by the controller's legacy projection
  // (`setActiveTab` reinserts it into `openTabOrder`).
  const match =
    tab?.epicId === payload.epicId
      ? {
          tabId: payload.tabId,
          paneId: payload.paneId,
          instanceId: payload.tileInstanceId,
        }
      : null;
  const focusArtifactId = terminalOpen
    ? undefined
    : convertedChatFocus(payload);
  if (focusArtifactId !== undefined) {
    markOptionalFocusRequest(
      {
        epicId: payload.epicId,
        artifactId: focusArtifactId,
        focusedAt: receivedAt,
      },
      null,
    );
  }
  navigateToTabIntent(
    navigate,
    focusTileIntent({
      epicId: payload.epicId,
      receivedAt,
      focusArtifactId,
      match,
    }),
    undefined,
  );
}

/**
 * The content a terminal row asks its landing to open. A row recorded for a
 * terminal agent names the chat it became by the same id. The landing asks for
 * that chat and waits, unless the epic's session already knows there is none.
 */
function convertedChatFocus(
  payload: TerminalNotificationPayload,
): string | undefined {
  const session = getOpenEpicRegistry().peek(payload.epicId);
  if (session === null) return payload.terminalId;
  const { chats } = session.store.getState();
  return Object.hasOwn(chats.byId, payload.terminalId) ||
    chatMayBeFound(session, payload.terminalId, session.hostId)
    ? payload.terminalId
    : undefined;
}

/**
 * Whether a chat the epic's session holds no row of on `hostId` may still be
 * found there: nothing says yet, or what was asked could not say.
 */
function chatMayBeFound(
  session: OpenEpicStoreHandle,
  chatId: string,
  hostId: string,
): boolean {
  // A list still to answer may bring the chat on the host asked about, whatever
  // row of the id is held now.
  if (!session.store.getState().chatRecordListAuthoritative) return true;
  const verdict = chatLookupVerdict(session, chatId, hostId);
  return (
    verdict === "unknown" || verdict === "undecided" || verdict === "failed"
  );
}

interface ChatNotificationRouteContext {
  readonly targetHostId: string | null;
  readonly effectiveHostId: string | null;
  readonly transcriptTarget: ChatTranscriptJumpTarget | null;
  /**
   * The row's chat host is authoritative: a prompt only that host can answer
   * (approval, agent request, feedback draft), or a chat row naming its
   * durable host. A tile of the same chat id on another host is then not
   * where the row lands; for a row naming neither, that tile is the chat.
   */
  readonly requiresTargetHost: boolean;
  /**
   * The row names a chat for certain: an explicit chat surface, or a
   * conversion confirmed on the target host. A terminal tile of the same id
   * is then stale, and is not probed for.
   */
  readonly confirmedChat: boolean;
}

function chatNotificationTranscriptTarget(
  payload: ChatNotificationPayload,
): ChatTranscriptJumpTarget | null {
  if (payload.requestBlockId !== undefined) {
    return { kind: "block", blockId: payload.requestBlockId };
  }
  if (payload.requestId !== undefined) {
    return { kind: "request", requestId: payload.requestId };
  }
  const answerBlockId = payload.personReply?.blockId ?? payload.told?.blockId;
  if (answerBlockId !== undefined) {
    return { kind: "block", blockId: answerBlockId };
  }
  if (payload.scrollToEnd === true) {
    return { kind: "end" };
  }
  if (payload.eventId !== undefined) {
    return { kind: "event", eventId: payload.eventId };
  }
  if (payload.messageId !== undefined) {
    return { kind: "message", messageId: payload.messageId };
  }
  return payload.personReply === undefined ? null : { kind: "end" };
}

/**
 * A chat row: the chat. A bot's chat opens nothing: its container id is the
 * bot id, so the epic route would open a tab named after it.
 */
function routeChatNotification(
  navigate: NotificationNavigate,
  payload: ChatNotificationPayload,
  receivedAt: number,
  context: NotificationHostRouteContext,
): boolean {
  const { originHostId, effectiveHostId } = context;
  if (isBotChat(payload)) return false;
  const chatContext: ChatNotificationRouteContext = {
    targetHostId: payload.hostId ?? originHostId,
    effectiveHostId,
    transcriptTarget:
      context.searchReply ?? chatNotificationTranscriptTarget(payload),
    requiresTargetHost:
      payload.hostId !== undefined || payload.requestId !== undefined,
    confirmedChat: payload.surface === "chat",
  };
  return payload.surface === "terminal"
    ? routeTerminalAgentNotification(navigate, payload, receivedAt, chatContext)
    : routeEpicChatNotification(navigate, payload, receivedAt, chatContext);
}

/**
 * A terminal agent on the host it is bound to, which may have become a chat
 * (a conversion keeps the id). A conversion counts only as a chat of that id
 * bound to that same host: a same-id chat on another host is not this agent.
 *
 * - the chat, when the open task's chat list holds the id on that host: the
 *   chat route, with no probe for a same-id terminal tile, which is stale;
 * - else its terminal tile open on that host, focused;
 * - else the source task, opened explicitly. A chat that may still be found
 *   there ({@link chatMayBeFound}) is asked for as an optional focus bound to
 *   that host, as a terminal row's is ({@link convertedChatFocus}), and lands
 *   on the task if none is.
 *
 * Never a chat tile for an id no chat holds: a closed terminal, or one on
 * another device, is not a chat. The task fallback is hostless, so it reports
 * `false` like the chat route's own fallback.
 */
function routeTerminalAgentNotification(
  navigate: NotificationNavigate,
  payload: ChatNotificationPayload,
  receivedAt: number,
  context: ChatNotificationRouteContext,
): boolean {
  const agentId = payload.chatId;
  if (agentId === undefined) return false;
  const session = getOpenEpicRegistry().peek(payload.epicId);
  const chatList = session?.store.getState() ?? null;
  const converted =
    chatList !== null &&
    context.targetHostId !== null &&
    Object.hasOwn(chatList.chats.byId, agentId) &&
    chatList.chats.byId[agentId].hostId === context.targetHostId;
  if (converted) {
    return routeEpicChatNotification(navigate, payload, receivedAt, {
      ...context,
      confirmedChat: true,
    });
  }
  if (
    routeLegacyTerminalNotification(
      navigate,
      payload,
      receivedAt,
      context.targetHostId,
    )
  ) {
    return true;
  }
  const focusArtifactId =
    session === null ||
    chatMayBeFound(session, agentId, context.targetHostId ?? session.hostId)
      ? agentId
      : undefined;
  if (focusArtifactId !== undefined) {
    markOptionalFocusRequest(
      {
        epicId: payload.epicId,
        artifactId: focusArtifactId,
        focusedAt: receivedAt,
      },
      context.targetHostId,
    );
  }
  navigateToTabIntent(
    navigate,
    openOrFocusEpicIntent({
      epicId: payload.epicId,
      focus: {
        focusedAt: receivedAt,
        focusArtifactId,
        focusAgentPublicId: undefined,
        focusThreadId: undefined,
        migrationSource: undefined,
      },
    }),
    undefined,
  );
  return false;
}

/** A chat that lives in a bot's container rather than a task's. */
function isBotChat(payload: ChatNotificationPayload): boolean {
  return botIdSchema.safeParse(payload.epicId).success;
}

function routeEpicChatNotification(
  navigate: NotificationNavigate,
  payload: ChatNotificationPayload,
  receivedAt: number,
  context: ChatNotificationRouteContext,
): boolean {
  if (context.confirmedChat) {
    retireStaleTerminalTiles(
      payload.epicId,
      payload.chatId,
      context.targetHostId,
    );
  } else if (
    routeLegacyTerminalNotification(
      navigate,
      payload,
      receivedAt,
      context.targetHostId,
    )
  ) {
    return true;
  }
  if (routeOpenChatNotification(navigate, payload, receivedAt, context)) {
    return true;
  }
  if (
    context.requiresTargetHost &&
    routeChatOnTargetHost(navigate, payload, receivedAt, context)
  ) {
    return true;
  }
  // A confirmed chat (a review decision's sender) keeps its host through the
  // hostless open below: its focus is bound to that host, so only that chat
  // there answers it, never a same-id record of another host.
  if (
    context.confirmedChat &&
    context.targetHostId !== null &&
    payload.chatId !== undefined
  ) {
    markOptionalFocusRequest(
      {
        epicId: payload.epicId,
        artifactId: payload.chatId,
        focusedAt: receivedAt,
      },
      context.targetHostId,
    );
  }
  // Everything above matched a target BOUND to `targetHostId`. The fallback
  // below does not: `openOrFocusEpicIntent` is hostless by construction, so it
  // resolves through whichever host is effective. Reported as `false` so an
  // ORIGIN-REQUIRED activation can decline to ACKNOWLEDGE a prompt it did not
  // open on its own host - see `useNotificationActivationWithNavigate`. The
  // navigation still happens: opening the epic is useful either way, and
  // suppressing it would strand every row whose origin cannot be established.
  const focus = {
    focusedAt: receivedAt,
    focusArtifactId: payload.chatId,
    focusAgentPublicId: undefined,
    focusThreadId: undefined,
    migrationSource: undefined,
  };
  const target =
    context.targetHostId !== null &&
    context.targetHostId === context.effectiveHostId
      ? context.transcriptTarget
      : null;
  navigateToTabIntent(
    navigate,
    target === null || payload.chatId === undefined
      ? openOrFocusEpicIntent({ epicId: payload.epicId, focus })
      : resourceEpicTabIntent({
          epicId: payload.epicId,
          tabId: null,
          name: undefined,
          focus,
          preparation: {
            kind: "await-record",
            onPlacement: jumpOnPlacement(
              { chatId: payload.chatId, publicId: payload.publicId },
              target,
            ),
          },
          includeNestedFocus: false,
        }),
    undefined,
  );
  return false;
}

/**
 * A row whose chat host is authoritative, with no tile of the chat bound to
 * that host on this device: opens the chat bound to it through the tile-open
 * seam, so the prompt lands on the host that can answer it whatever host the
 * window addresses. The record auto-open would resolve through the effective
 * host instead, and a same-id tile of another host would swallow it. That
 * tile, when one is open, lends the tab, kind and name; otherwise the chat
 * opens in its task under the untitled fallback its live title replaces.
 * Return false without a chat ID or host, or for a pending move on that host.
 */
function routeChatOnTargetHost(
  navigate: NotificationNavigate,
  payload: ChatNotificationPayload,
  receivedAt: number,
  context: ChatNotificationRouteContext,
): boolean {
  const chatId = payload.chatId;
  const { targetHostId } = context;
  if (
    chatId === undefined ||
    targetHostId === null ||
    isOpenEpicChatPendingMove(payload.epicId, chatId, targetHostId)
  )
    return false;
  const bystander = findOtherHostChatTile(payload.epicId, chatId);
  const node: EpicArtifactRef = {
    id: chatId,
    instanceId: uuidv4(),
    type: "chat",
    publicId: payload.publicId,
    name:
      bystander?.name ??
      displayTitle("", chatTitleKindForTask(payload.epicId, chatId)),
    hostId: targetHostId,
  };
  navigateToTabIntent(
    navigate,
    resourceEpicTabIntent({
      epicId: payload.epicId,
      tabId: bystander?.tabId ?? null,
      name: undefined,
      focus: {
        focusedAt: receivedAt,
        focusArtifactId: chatId,
        focusAgentPublicId: undefined,
        focusThreadId: undefined,
        migrationSource: undefined,
      },
      preparation: {
        kind: "open-tile",
        node,
        onPlacement:
          context.transcriptTarget === null
            ? undefined
            : jumpOnPlacement(
                { chatId, publicId: payload.publicId },
                context.transcriptTarget,
              ),
        gesture: "explicit",
      },
      includeNestedFocus: true,
    }),
    undefined,
  );
  return true;
}

/** An open chat or agent tile of `chatId` in this task, on any host. */
function findOtherHostChatTile(
  epicId: string,
  chatId: string,
): {
  readonly tabId: string;
  readonly name: string;
} | null {
  const state = useEpicCanvasStore.getState();
  for (const tabId of state.openTabOrder) {
    if (state.tabsById[tabId]?.epicId !== epicId) continue;
    const found = findOpenArtifactInTab(tabId, chatId);
    if (found === null) continue;
    const tile =
      state.canvasByTabId[tabId]?.tilesByInstanceId[found.instanceId];
    if (tile?.type !== "chat") continue;
    return { tabId, name: tile.name };
  }
  return null;
}

function routeOpenChatNotification(
  navigate: NotificationNavigate,
  payload: ChatNotificationPayload,
  receivedAt: number,
  {
    targetHostId,
    transcriptTarget,
  }: Pick<ChatNotificationRouteContext, "targetHostId" | "transcriptTarget">,
): boolean {
  const chatId = payload.chatId;
  if (chatId === undefined) return false;
  // A pending agent is neither restored nor focused for a jump it cannot
  // serve; the fresh-tile route this falls back to meets the shared open gate.
  if (isOpenEpicChatPendingMove(payload.epicId, chatId, targetHostId)) {
    return false;
  }
  const state = useEpicCanvasStore.getState();
  const preferredTabId = state.resolveTabIdForEpic(payload.epicId);
  const candidateTabIds = [
    ...(preferredTabId === null ? [] : [preferredTabId]),
    ...state.openTabOrder,
    ...Object.keys(state.tabsById),
  ].filter((tabId, index, tabIds) => tabIds.indexOf(tabId) === index);
  let match = candidateTabIds
    .flatMap((tabId) => {
      const tab = state.tabsById[tabId];
      if (tab?.epicId !== payload.epicId) return [];
      const canvas = state.canvasByTabId[tabId];
      if (canvas === undefined) return [];
      for (const pane of collectPanes(canvas.root)) {
        const instanceId = pane.tabInstanceIds.find((id) => {
          const tile = canvas.tilesByInstanceId[id];
          return (
            tile?.type === "chat" &&
            (targetHostId === null || tile.hostId === targetHostId) &&
            sameChat({ chatId, publicId: payload.publicId }, tile)
          );
        });
        if (instanceId !== undefined)
          return [{ tabId, paneId: pane.id, instanceId }];
      }
      return [];
    })
    .at(0);
  if (match === undefined) {
    const closedMatch = candidateTabIds
      .flatMap((tabId) => {
        const tab = state.tabsById[tabId];
        if (tab?.epicId !== payload.epicId) return [];
        const closed = Object.values(
          state.closedTilePayloadsByTabId[tabId] ?? {},
        ).find((entry) => {
          const node = entry?.node;
          if (node === undefined) return false;
          return (
            node.id === chatId &&
            node.type === "chat" &&
            !hasConflictingChatPublicIds(payload.publicId, node.publicId) &&
            (targetHostId === null || node.hostId === targetHostId) &&
            !isTileInstanceUnrestorable(node.instanceId)
          );
        });
        return closed === undefined ? [] : [{ tabId, payload: closed }];
      })
      .at(0);
    if (closedMatch === undefined) return false;
    const node = closedMatch.payload.node;
    // Whether the chat is gone is about to be known, so its closed tab is
    // neither brought back nor dropped. The chat then opens as any the task's
    // list leaves out.
    if (
      preservedTileAwaitsChat(
        closedMatch.payload,
        payload.epicId,
        state.pendingCreateArtifactIds,
      ) !== null
    ) {
      return false;
    }
    if (
      !preservedTileRecordIsLive(
        closedMatch.payload,
        payload.epicId,
        state.pendingCreateArtifactIds,
      )
    ) {
      state.discardClosedTilePayload(closedMatch.tabId, node.instanceId);
      return false;
    }
    state.restoreClosedTilePreview(closedMatch.tabId, null, node);
    const canvas =
      useEpicCanvasStore.getState().canvasByTabId[closedMatch.tabId];
    const pane = collectPanes(canvas?.root ?? null).find((pane) =>
      pane.tabInstanceIds.includes(node.instanceId),
    );
    if (pane === undefined) return false;
    match = {
      tabId: closedMatch.tabId,
      paneId: pane.id,
      instanceId: node.instanceId,
    };
  }

  navigateToTabIntent(
    navigate,
    resourceEpicTabIntent({
      epicId: payload.epicId,
      tabId: match.tabId,
      name: undefined,
      focus: {
        focusedAt: receivedAt,
        focusArtifactId: chatId,
        focusAgentPublicId: undefined,
        focusThreadId: undefined,
        migrationSource: undefined,
      },
      preparation: {
        kind: "activate-tile",
        paneId: match.paneId,
        tileTabId: match.instanceId,
        ...(transcriptTarget === null
          ? {}
          : {
              onPlacement: jumpOnPlacement(
                { chatId, publicId: payload.publicId },
                transcriptTarget,
              ),
            }),
      },
      includeNestedFocus: true,
    }),
    undefined,
  );
  return true;
}

function routeLegacyTerminalNotification(
  navigate: NotificationNavigate,
  payload: ChatNotificationPayload,
  receivedAt: number,
  originHostId: string | null,
): boolean {
  if (payload.chatId === undefined) return false;
  const terminalId = payload.chatId;
  const state = useEpicCanvasStore.getState();
  // With a host, the tile is found by id AND host, so a same-id tile of
  // another host earlier in the canvas does not hide the bound one.
  const match = Object.values(state.tabsById)
    .flatMap((tab) => {
      if (tab === undefined || tab.epicId !== payload.epicId) return [];
      const found =
        originHostId === null
          ? findOpenArtifactInTab(tab.tabId, terminalId)
          : findOpenTileInTab(tab.tabId, {
              id: terminalId,
              hostId: originHostId,
            });
      if (found === null) return [];
      const tile =
        state.canvasByTabId[tab.tabId]?.tilesByInstanceId[found.instanceId];
      return tile?.type === "terminal" ? [{ tab, found }] : [];
    })
    .at(0);
  if (match === undefined) return false;

  routeTerminalNotification(
    navigate,
    {
      kind: "terminal",
      epicId: payload.epicId,
      terminalId,
      tabId: match.tab.tabId,
      paneId: match.found.paneId,
      tileInstanceId: match.found.instanceId,
    },
    receivedAt,
    originHostId,
  );
  return true;
}
