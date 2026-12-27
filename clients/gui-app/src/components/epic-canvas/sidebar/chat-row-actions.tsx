/**
 * A chat row's own actions, shared by every list that manages one chat: the
 * menu entries for Rename, Archive or Unarchive, Share with task or Make
 * private and Delete, the archive gate that reads the row's own status, and
 * the per-task sharing facts the sharing entry reads.
 */
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";

import { chatNoun } from "@/lib/display-title";
import type { CloudChatSummaryV16 } from "@traycer/protocol/host/epic/cloud-chat-kind";

import {
  CHAT_NOT_ADOPTED_COPY,
  type ChatWriteRoute,
} from "@/stores/epics/open-epic/chat-write-routing";
import {
  useChatPrivacyHierarchyHost,
  type CloudChatVisibilitySupport,
} from "@/hooks/epic/use-chat-sharing-support";
import { useEpicSetCloudChatVisibility } from "@/hooks/epic/use-epic-chat-visibility-mutations";

import { useChatSharingInFlight } from "@/lib/chats/chat-sharing-inflight";

import { type EpicNodeKind } from "@/lib/artifacts/node-display";

import { useSurfaceNotificationIndicatorState } from "@/components/notifications/notification-indicator-context";
import {
  APPROVAL_TONE,
  attentionTone,
  FAILURE_TONE,
  INTERVIEW_TONE,
  terminalFailureTone,
} from "@/components/notifications/notification-indicator-tones";

import { type NotificationIndicatorState } from "@/stores/notifications/notification-indicator-state";

import { useEpicAgentActivityTiers } from "@/lib/epic-selectors";

import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import {
  decideChatSharingMenuEntry,
  shouldShowSharedWithTaskIndicator,
  taskHasCollaborators,
  taskSharesOnlyWithTeam,
  type ChatSharingMenuDecision,
} from "@/lib/chats/chat-sharing-ux";

import {
  Archive,
  ArchiveRestore,
  EyeOff,
  Pencil,
  Trash2,
  Users,
} from "lucide-react";
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { useShallow } from "zustand/react/shallow";
import {
  useMaybeOpenEpicHandle,
  useOpenEpicHandle,
} from "@/providers/use-open-epic-handle";
import {
  useEpicArchiveChat,
  useEpicDeleteChat,
  useEpicRenameChat,
} from "@/hooks/epic/use-epic-chat-mutations";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useEpicStore } from "@/hooks/use-epic-store";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import {
  describeTreeDeleteDisclosure,
  selectNestedAgentsKnown,
  type TreeDeleteDisclosure,
} from "@/lib/epic-tree-cascade";
import { useEpicNodeArchived, useEpicNodeHostId } from "@/lib/epic-selectors";
import { useIsAssistantTask } from "@/hooks/epic/use-is-assistant-task";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useRecordWriteServingHostId } from "@/hooks/epic/use-epic-record-mutation-client";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { SET_CHAT_ARCHIVED_METHOD } from "@/hooks/epic/use-chat-archive-support";
import { useChatWriteRoute } from "@/hooks/epic/use-chat-write-route";
import { useBotRowDeleteReason } from "@/hooks/epic/use-bot-delete-refusal";
import { isProvisionalRecordRow } from "@/stores/epics/open-epic/record-stand-ins";
import { settleDetachedEpicMutation } from "@/lib/artifacts/detached-epic-mutation";
import { beginBotsDelete, settleBotDelete } from "@/lib/task-bots/bot-leaving";
import { botDeleteBlock } from "@/lib/task-bots/bot-delete-guard";
import { prepareAgentDelete } from "@/lib/epics/prepare-agent-delete";
import { useCloudChatVisibilitySupport } from "@/hooks/epic/use-chat-sharing-support";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useEpicCollaboratorsQuery } from "@/hooks/epics/use-epic-collaborators-query";

import {
  useEpicChatIds,
  useEpicChatPublicationRedirectRevision,
  useEpicChatPublicationRedirectRevisionSupported,
  useEpicChatRecordListAuthoritative,
  useEpicChatRecordListFailed,
} from "@/lib/epic-selectors";
import { useCloudChatList } from "@/hooks/chats/use-cloud-chat-queries";
import {
  publicationTargetMap,
  useChatPublicationTargets,
} from "@/hooks/chats/use-chat-publication-targets";
import {
  cloudRowIsViewersOwn,
  indexOwnCloudChatsByLocalId,
  publishedIdOfListedChat,
} from "@/lib/chats/unified-chat-list";

import { type SidebarRowMenuEntry } from "@/components/epic-canvas/sidebar/sidebar-row-menu-items";

import { useExistingChatSessionHandle } from "@/lib/registries/chat-session-registry";
import { chatActivityIndicator } from "@/components/epic-canvas/renderers/chat-tile-session-state";
import type { IndicatorRunningKind } from "@/components/notifications/notification-indicator-icon";

export interface SidebarChatSharingValue {
  readonly visibilitySupport: CloudChatVisibilitySupport;
  readonly ownCloudChatByLocalId: ReadonlyMap<string, CloudChatSummaryV16>;
  /** The same rows keyed by cloud chat id so ancestry links resolve to the right publication. */
  readonly ownCloudChatByCloudId: ReadonlyMap<string, CloudChatSummaryV16>;
  /**
   * Whether privacy runs down a bot's chats on this task: the session's host
   * passes it through and the list states the task's sharing default, which
   * only a server that keeps the hierarchy does, and only for a personal
   * task. A row's own controls also need the row's `ownVisibility`.
   */
  readonly privacyHierarchy: boolean;
  readonly hasCollaborators: boolean;
  /** The id a row's chat is published under, where that is known. */
  readonly publishedIdOf: (chat: PublishingChat) => string | undefined;
}

type PublishingChat = Pick<ChatProjection, "id" | "hostId" | "ownedByViewer">;

const EMPTY_OWN_CLOUD_CHATS: ReadonlyMap<string, CloudChatSummaryV16> =
  new Map();

/**
 * Per-chat sharing facts that are identical for every row (capability, the
 * fold of local ids onto cloud rows, whether this task has an audience).
 * Resolved once in `ChatTreePanelBody` and read by the rows.
 */
export const SidebarChatSharingContext = createContext<SidebarChatSharingValue>(
  {
    visibilitySupport: "hidden",
    ownCloudChatByLocalId: EMPTY_OWN_CLOUD_CHATS,
    ownCloudChatByCloudId: EMPTY_OWN_CLOUD_CHATS,
    privacyHierarchy: false,
    hasCollaborators: false,
    publishedIdOf: () => undefined,
  },
);

const NO_CLOUD_CHATS: readonly CloudChatSummaryV16[] = [];

/**
 * The task's sharing facts for its chat rows: whether the host can change a
 * chat's visibility, the person's own chats' cloud rows by local id, and
 * whether anyone else is in the task. Read on the Epic session's client, as
 * every other sharing fact is, so the cloud reads are the ones the canvas
 * already holds.
 */
export function useChatSharingValue(epicId: string): SidebarChatSharingValue {
  const hostVisibilitySupport = useCloudChatVisibilitySupport();
  const sessionHostClient = useEpicSessionHostClient();
  const sessionHostId = useEpicSessionHostId();
  // A cloud read waits on a verdict; while there is none the task reads as
  // solo, so the shared glyph stays hidden rather than claiming anything.
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const collaboratorsQuery = useEpicCollaboratorsQuery(epicId, {
    client: sessionHostClient,
    enabled: cloudAuthorized,
    poll: undefined,
    staleTime: undefined,
  });
  const teamOnly = taskSharesOnlyWithTeam(collaboratorsQuery.data);
  // The assistant task is never shared, so its chats have no one to share with.
  const assistantTask = useIsAssistantTask(epicId);
  const visibilitySupport =
    teamOnly || assistantTask ? "hidden" : hostVisibilitySupport;
  const hierarchyHost = useChatPrivacyHierarchyHost(sessionHostClient);
  const hasCollaborators =
    !teamOnly && taskHasCollaborators(collaboratorsQuery.data);
  const localChatIds = useEpicChatIds();
  const recordListStore = useMaybeOpenEpicHandle()?.store ?? null;
  const publicationRedirectRevision = useEpicChatPublicationRedirectRevision();
  const publicationRedirectRevisionSupported =
    useEpicChatPublicationRedirectRevisionSupported();
  const chatIdsAuthoritative = useEpicChatRecordListAuthoritative();
  const chatRecordListFailed = useEpicChatRecordListFailed();
  const cloudChats = useCloudChatList({
    client: sessionHostClient,
    taskId: epicId,
    enabled: epicId.length > 0,
  });
  const publicationTargets = useChatPublicationTargets({
    client: sessionHostClient,
    epicId,
    chatIds: localChatIds,
    publicationRedirectRevision,
    publicationRedirectRevisionSupported,
    recordListStore,
    chatIdsAuthoritative,
    chatRecordListFailed,
    enabled: epicId.length > 0,
  });
  // The redirect map is host-local (only the epic's host knows C1→C2), so the
  // session host's pair of reads is the only identity-safe source for a local
  // row's cloud facts.
  const publicationChatIdByChatId = useMemo(
    () => publicationTargetMap(publicationTargets.data),
    [publicationTargets.data],
  );
  const publishedIdOf = useCallback(
    (chat: PublishingChat) =>
      publishedIdOfListedChat(
        chat,
        sessionHostId,
        publicationChatIdByChatId.get(chat.id),
      ),
    [publicationChatIdByChatId, sessionHostId],
  );
  const ownCloudChatByLocalId = useMemo(
    () =>
      indexOwnCloudChatsByLocalId({
        chats: cloudChats.data?.chats ?? NO_CLOUD_CHATS,
        localChatIds,
        publicationChatIdByChatId,
      }),
    [cloudChats.data, localChatIds, publicationChatIdByChatId],
  );
  const privacyHierarchy =
    visibilitySupport === "available" &&
    hierarchyHost &&
    cloudChats.data?.sharingDefault !== undefined;
  const ownCloudChatByCloudId = useMemo(
    () =>
      new Map(
        (cloudChats.data?.chats ?? NO_CLOUD_CHATS)
          .filter(cloudRowIsViewersOwn)
          .map((chat) => [chat.identity.chatId, chat]),
      ),
    [cloudChats.data],
  );
  return useMemo(
    () => ({
      visibilitySupport,
      ownCloudChatByLocalId,
      ownCloudChatByCloudId,
      privacyHierarchy,
      hasCollaborators,
      publishedIdOf,
    }),
    [
      hasCollaborators,
      ownCloudChatByCloudId,
      ownCloudChatByLocalId,
      privacyHierarchy,
      publishedIdOf,
      visibilitySupport,
    ],
  );
}

/**
 * A row's own cloud row when it states its own choice on a host that passes
 * the hierarchy through, else `null`: privacy controls and marks show only
 * where both the host and the server keep privacy down a bot's chats.
 */
export function hierarchyCloudChat(
  sharing: SidebarChatSharingValue,
  chat: CloudChatSummaryV16 | undefined,
): CloudChatSummaryV16 | null {
  if (!sharing.privacyHierarchy || chat?.ownVisibility === undefined) {
    return null;
  }
  return chat;
}

/**
 * Whether an own bot or thread row shows its Private mark: a private bot, or a
 * thread made private on its own under a shared bot. A thread under a private
 * bot needs no mark of its own, and a task nobody else is in shows none.
 */
export function useOwnChatPrivateMark(
  chatId: string,
  role: "bot" | "thread",
): boolean {
  const sharing = useContext(SidebarChatSharingContext);
  if (!sharing.hasCollaborators) return false;
  const chat = hierarchyCloudChat(
    sharing,
    sharing.ownCloudChatByLocalId.get(chatId),
  );
  if (chat === null) return false;
  if (role === "bot") return chat.visibility === "private";
  const bot =
    chat.threadOf === undefined
      ? undefined
      : sharing.ownCloudChatByCloudId.get(chat.threadOf);
  return chat.ownVisibility === "private" && bot?.visibility === "task";
}

/**
 * The row's own status kind. `idle` means nothing notable - the leading icon
 * falls back to the plain glyph and the trailing slot to a relative time.
 */
type ChatOwnStatusKind =
  | "failure"
  | "interview"
  | "approval"
  | "working"
  | "background"
  | "done"
  | "terminal-failure"
  | "read-only"
  | "idle";

/**
 * The precedence lattice, reused unchanged from the per-row notification icon
 * (`NotificationIndicatorIcon`): attention tone (failure > interview >
 * approval) > running turn > background > unread-done > terminal failure >
 * default.
 *
 * `read-only` sits in the DEFAULT slot, not above it - the pre-refactor icon
 * rendered the lock as `NotificationIndicatorIcon`'s `defaultIcon`, i.e. only
 * once no tone, no running state and no unread completion claimed the slot. So
 * a reader still sees "Needs attention" / "Working" on a row that has them, and
 * the lock only replaces the idle relative time.
 */
function chatOwnStatusKind(
  state: NotificationIndicatorState,
  running: IndicatorRunningKind,
  isReadOnly: boolean,
): ChatOwnStatusKind {
  const tone = attentionTone(state);
  if (tone === FAILURE_TONE) return "failure";
  if (tone === INTERVIEW_TONE) return "interview";
  if (tone === APPROVAL_TONE) return "approval";
  if (running === "turn") return "working";
  if (running === "background") return "background";
  if (state.unreadDone) return "done";
  if (terminalFailureTone(state, "gui") !== null) return "terminal-failure";
  if (isReadOnly) return "read-only";
  return "idle";
}

/**
 * A row's resolved status: the folded lattice kind the icon renders from, PLUS
 * the raw running tier it was folded out of.
 *
 * Both are carried because `chatOwnStatusKind` is lossy in a way that matters
 * here. Its attention arms (`failure` / `interview` / `approval`) return BEFORE
 * it ever tests `running`, so a chat that is genuinely mid-turn while blocked on
 * a tool approval folds to `"approval"` and its turn becomes invisible to any
 * consumer reading `kind` alone. That is correct for the ICON - one glyph, and
 * "needs you" outranks "working" - but it is wrong for an availability gate:
 * a pending approval is raised from INSIDE a running turn, so it is the single
 * most likely moment for a human to be looking at the row and reaching for
 * Archive.
 */
interface ChatRowStatus {
  readonly kind: ChatOwnStatusKind;
  readonly running: IndicatorRunningKind;
}

/**
 * The row's archive menu state, or `null` on a host that lacks
 * `epic.setChatArchived` - in which case the entry is absent from both menus
 * rather than present-but-disabled.
 */
interface ChatRowArchiveEntry {
  readonly isArchived: boolean;
  readonly disabled: boolean;
  /** Populated only for the busy arm; `null` whenever `disabled` is false. */
  readonly disabledTooltip: string | null;
}

/**
 * A row's archive INPUTS, grouped because they are one concept and always
 * travel together: whether the host can archive at all, whether this row
 * already is, whether a toggle is in flight, and how to toggle it. Passing
 * them as four loose props made the row's prop list four booleans wider for
 * one feature.
 *
 * Distinct from {@link ChatRowArchiveDecision}, which is what the row renders
 * from once those inputs plus the resolved status kind have been folded.
 */
interface ChatRowArchiveInputs {
  readonly supported: boolean;
  readonly isArchived: boolean;
  readonly pending: boolean;
  readonly onToggle: () => void;
}

interface ChatRowArchiveDecision {
  readonly entry: ChatRowArchiveEntry | null;
  readonly showButton: boolean;
}

/**
 * Copy for a refused archive, matched to the tier so the row explains the
 * ACTUAL reason - "working" and "has background items running" are different
 * things to wait on, and a single generic string would misdescribe one of them.
 *
 * This tooltip is the ONLY message these rows get. The entry is soft-disabled,
 * which prevents `onSelect`, so the host's own refusal - and the toast that
 * rewrites it into user-facing copy - never fire from here. Advice that is
 * wrong in this string is wrong with nothing behind it to correct it.
 *
 * So the background arm must not say "stop it". Every stop affordance routes
 * into `ChatSession.stopActiveTurn()`, which early-returns when no turn is
 * running, so an agent held only by a detached subagent, a workflow or a
 * scheduled wake cannot be stopped into an archivable state - the user would
 * press Stop, see nothing change, and be told the same thing again. It names
 * the per-item controls in the chat instead, which is the affordance that
 * actually clears them.
 *
 * The host's `archiveBlockedMessage` splits on exactly this distinction and
 * keeps its two arms disjoint under test; this is the same split one surface
 * earlier, where the user actually is.
 */
function archiveBlockedReason(
  // Excludes the idle tier rather than trusting the caller's `running !== false`
  // guard. Without it a future caller could pass an idle row and silently get
  // the background-items copy, which describes a state that is not blocked at
  // all - a wrong explanation, not a missing one.
  running: Exclude<IndicatorRunningKind, false>,
  chatKind: ChatTitleKind,
): string {
  const noun = chatNoun(chatKind);
  if (running === "turn") {
    // Hedged, because this tier is NOT "a turn is running". `chatActivityIndicator`
    // deliberately maps a detached subagent or workflow fleet outliving its turn
    // into `"turn"` - it is the agent working, so it earns the busy spinner
    // rather than the muted background glyph - while `resolvedTurnStatus`
    // reports no active turn for that same state, precisely so a Stop-turn
    // affordance does not surface. Promising a stop here would contradict that
    // and send the user after an action the host early-returns from.
    return `Can't archive while this ${noun} is working. Stopping it ends a turn, but not a detached subagent or workflow. Wait for it to go idle, or stop it, then archive.`;
  }
  return `Can't archive while this ${noun} has background items running. Stopping the ${noun} won't clear them — wait for them to finish, or stop them in its conversation.`;
}

/**
 * Both archive affordances for a row, decided together. Only called for rows
 * whose host supports the method.
 *
 * They are deliberately gated differently, and the MENU entry is the surface
 * that must always work: present on every row, and merely SOFT-disabled while
 * the row is busy (`aria-disabled`, not Radix's `disabled`) so it stays in the
 * arrow-key order and can still announce its reason - see `softDisabledProps`
 * in `sidebar-row-menu-items`. The hover BUTTON is a pointer shortcut that
 * TAKES OVER the trailing status slot, so it may only appear when that slot is
 * showing the idle time and nothing else.
 *
 * The two therefore DO diverge, by design rather than by accident: on a busy
 * row - archived or not - the button is hidden while the entry remains. That
 * is why the entry, not the button, carries the explanation.
 *
 * That last condition is stricter than "my own status is idle", which is why
 * `hasChildren`/`expanded` are inputs. A COLLAPSED PARENT's leading slot renders
 * `ChatRowLeadingIconWithNestedRollup`, which may show a muted rollup glyph
 * standing in for a hidden descendant that needs attention - the only signal
 * those descendants have. Showing the button there would blank the trailing
 * time on hover while that glyph stands for a failure, and offer to archive the
 * whole subtree, failure included. The shell cannot
 * tell which way the rollup resolved without duplicating its subscription, so
 * every collapsed parent is excluded; the menu entry stays the archive path for
 * those rows.
 *
 * Busy is read off `status.running`, NOT off the folded `status.kind`. Folding
 * loses exactly the case this gate exists for - see {@link ChatRowStatus} - so
 * gating on `kind === "working" | "background"` left Archive ENABLED on any
 * running chat that also had a pending approval or interview, which is most of
 * them at the moment a human is looking. The host refuses such an archive
 * anyway; matching it here is what keeps the affordance honest instead of
 * offering an action that will only come back as a toast.
 *
 * "Busy" here means everything the host counts, which includes a chat owning a
 * running shell - not just an in-flight turn. Narrowing this read to exclude
 * shells is what once left Archive offered on a chat the host would bounce, so
 * it must stay whatever {@link chatActivityIndicator} reports.
 *
 * That "the host refuses it anyway" backstop holds only for an agent on the
 * host this RPC goes to. `AgentActivityTracker` is host-LOCAL, while this
 * predicate unions every host's awareness entry, so for a row running on
 * another host the UI gate is the only one that fires on busy-ness. The host
 * refuses those outright (`TARGET_NOT_LOCAL`) rather than guessing, so the
 * failure mode is an explanatory toast, not a bad archive - but the row is
 * still offered, which is a known gap.
 *
 * UNARCHIVING is never gated on busy - the host allows it, and an archived row
 * can be working (an inbound message auto-unarchives and wakes it, so the flag
 * and the run legitimately overlap). Only `archivePending` disables that
 * direction, to stop a double-submit.
 */
export function chatRowArchiveState(args: {
  /** The row's kind, which the blocked-archive reason names it by. */
  readonly chatKind: ChatTitleKind;
  readonly canMutate: boolean;
  readonly isArchived: boolean;
  readonly archivePending: boolean;
  readonly status: ChatRowStatus;
  readonly selectionMode: boolean;
  readonly isRenaming: boolean;
  readonly hasChildren: boolean;
  readonly expanded: boolean;
}): ChatRowArchiveDecision {
  // The tier that BLOCKS, or `false` for none. Carrying the narrowed value
  // rather than a separate boolean is what lets `archiveBlockedReason` refuse
  // the idle tier by type: a bare `blocksArchive` flag proves nothing to the
  // compiler about `status.running` at the call below.
  const blockingRun: IndicatorRunningKind = args.isArchived
    ? false
    : args.status.running;
  const slotMayShowRollup = args.hasChildren && !args.expanded;
  return {
    entry: {
      isArchived: args.isArchived,
      disabled: blockingRun !== false || args.archivePending,
      disabledTooltip:
        blockingRun === false
          ? null
          : archiveBlockedReason(blockingRun, args.chatKind),
    },
    showButton:
      args.canMutate &&
      args.status.kind === "idle" &&
      !slotMayShowRollup &&
      !args.selectionMode &&
      !args.isRenaming,
  };
}

/** A chat row's write gates, one per control, each on the host it is sent to. */
interface ChatRowWriteRoutes {
  readonly rename: ChatWriteRoute;
  readonly archive: ChatWriteRoute;
  readonly delete: ChatWriteRoute;
}

interface ChatRowManageEntriesProps {
  readonly nodeId: string;
  readonly canMutate: boolean;
  /**
   * Whether each of this row's registry-backed mutations can be sent. Anything
   * but `"registry-rpc"` disables that entry: `"unavailable"` with
   * {@link CHAT_NOT_ADOPTED_COPY}, `"computer-needed"` (the computer it would
   * be sent to cannot take it: on Traycer cloud by the cloud's rule, and on a
   * computer when that computer's lease is dead) with no copy.
   *
   * Never a doc write: on a host with a record plane the doc is not the
   * authority, so a local edit loses to record-wins on the next answer and the
   * affordance reads as working while changing nothing. "Not yet" is a thing
   * the UI can say. Always `"registry-rpc"` for a non-chat row.
   */
  readonly writeRoutes: ChatRowWriteRoutes;
  /** Why Delete would take a bot the task cannot lose; `null` when it would not. */
  readonly botDeleteReason: string | null;
  readonly archiveEntry: ChatRowArchiveEntry | null;
  readonly sharingEntry: ChatSharingMenuDecision;
  readonly onStartRename: () => void;
  readonly onToggleArchive: () => void;
  readonly onToggleSharing: () => void;
  readonly onPerformDelete: () => void;
}

/**
 * The disabled-tooltip for a registry-backed entry, or `null` when it is not
 * this gate that is blocking.
 *
 * `!canMutate` greys out the whole menu at once, so a per-entry tooltip there
 * would be noise - the same rule {@link archiveMenuEntries} already follows for
 * its busy arm.
 */
function chatWriteBlockedTooltip(
  props: Pick<ChatRowManageEntriesProps, "canMutate">,
  route: ChatWriteRoute,
): string | null {
  if (!props.canMutate) return null;
  return route === "unavailable" ? CHAT_NOT_ADOPTED_COPY : null;
}

/**
 * The Archive / Unarchive entry, or nothing at all. Kept as a spreadable list
 * so `chatRowMenuEntries` stays one flat literal - the ⋯ and right-click menus
 * both render from it, so a single definition covers both surfaces.
 *
 * The label is the ACTION, not the state: an archived row offers "Unarchive".
 */
export function archiveMenuEntries(
  props: Pick<
    ChatRowManageEntriesProps,
    "nodeId" | "canMutate" | "archiveEntry" | "onToggleArchive"
  > & { readonly writeRoutes: Pick<ChatRowWriteRoutes, "archive"> },
): ReadonlyArray<SidebarRowMenuEntry> {
  const { archiveEntry } = props;
  if (archiveEntry === null) return [];
  return [
    {
      kind: "item",
      id: "archive",
      label: archiveEntry.isArchived ? "Unarchive" : "Archive",
      icon: archiveEntry.isArchived ? (
        <ArchiveRestore className="size-3.5" />
      ) : (
        <Archive className="size-3.5" />
      ),
      disabled:
        !props.canMutate ||
        archiveEntry.disabled ||
        props.writeRoutes.archive !== "registry-rpc",
      // Only the busy arm explains itself. `!canMutate` greys out every entry
      // in the menu at once, so a per-entry tooltip there would be noise. The
      // unadopted arm outranks busy: a row the writer cannot address stays
      // unaddressable however idle it goes.
      disabledTooltip:
        chatWriteBlockedTooltip(props, props.writeRoutes.archive) ??
        (props.canMutate ? archiveEntry.disabledTooltip : null),
      variant: "default",
      testIds: {
        dropdown: `epic-sidebar-archive-item-${props.nodeId}`,
        context: `epic-sidebar-context-archive-${props.nodeId}`,
      },
      onSelect: props.onToggleArchive,
    },
  ];
}

/**
 * The Share with task / Make private entry, or nothing at all. Same spread
 * shape as {@link archiveMenuEntries} so both the ⋯ and right-click menus
 * pick it up from one definition.
 *
 * The label is the ACTION, not the state: a task-visible row offers
 * "Make private".
 */
function sharingMenuEntries(
  props: ChatRowManageEntriesProps,
): ReadonlyArray<SidebarRowMenuEntry> {
  const { sharingEntry } = props;
  if (sharingEntry.kind === "hidden") return [];
  const makePrivate = sharingEntry.action === "make-private";
  return [
    {
      kind: "item",
      id: "share",
      label: makePrivate ? "Make private" : "Share with task",
      icon: makePrivate ? (
        <EyeOff className="size-3.5" />
      ) : (
        <Users className="size-3.5" />
      ),
      disabled: !props.canMutate || sharingEntry.disabled,
      disabledTooltip: props.canMutate ? sharingEntry.disabledTooltip : null,
      variant: "default",
      testIds: {
        dropdown: `epic-sidebar-share-item-${props.nodeId}`,
        context: `epic-sidebar-context-share-${props.nodeId}`,
      },
      onSelect: props.onToggleSharing,
    },
  ];
}

export function useChatRowSharing(
  epicId: string,
  nodeId: string,
  artifactType: EpicNodeKind,
  canMutate: boolean,
): {
  readonly entry: ChatSharingMenuDecision;
  readonly onToggle: () => void;
  readonly showIndicator: boolean;
} {
  const sharing = useContext(SidebarChatSharingContext);
  const setVisibility = useEpicSetCloudChatVisibility();
  const sharingInFlight = useChatSharingInFlight(epicId);
  const cloudChat = sharing.ownCloudChatByLocalId.get(nodeId);
  const visibility = cloudChat?.visibility ?? null;
  // A thread cannot be shared on its own while its bot is private: the server
  // refuses it, so the entry says so instead.
  const hierarchyChat = hierarchyCloudChat(sharing, cloudChat);
  const parentBot =
    hierarchyChat?.threadOf === undefined
      ? null
      : hierarchyCloudChat(
          sharing,
          sharing.ownCloudChatByCloudId.get(hierarchyChat.threadOf),
        );
  const parentBotPrivate = parentBot?.visibility === "private";
  // A visibility flip is a CLOUD write. The cached cloud-chat rows survive a
  // demotion to `unverified` (TanStack retains the last success), so the
  // row's own verdict has to gate the control - the retained data is not
  // permission to spend. The mutation re-reads the verdict at dispatch too.
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const mayMutate = canMutate && cloudAuthorized;
  return {
    entry: decideChatSharingMenuEntry({
      support: sharing.visibilitySupport,
      isChat: artifactType === "chat",
      canMutate: mayMutate,
      visibility,
      pending: sharingInFlight,
      parentBotPrivate,
    }),
    onToggle: () => {
      if (
        !mayMutate ||
        sharing.visibilitySupport !== "available" ||
        sharingInFlight ||
        parentBotPrivate ||
        cloudChat === undefined
      ) {
        return;
      }
      setVisibility.mutate({
        taskId: cloudChat.identity.taskId,
        chatId: cloudChat.identity.chatId,
        visibility: cloudChat.visibility === "task" ? "private" : "task",
      });
    },
    showIndicator: shouldShowSharedWithTaskIndicator({
      visibility,
      hasCollaborators: sharing.hasCollaborators,
    }),
  };
}

/**
 * A chat row's management entries, in the order every chat menu shows them:
 * `first`, Rename, Archive or Unarchive, Share with task or Make private,
 * `beforeDelete`, then Delete after a separator. One definition, so each list
 * that manages a chat offers the same items, wording and gates.
 */
export function chatRowManageEntries(
  props: ChatRowManageEntriesProps,
  slots: {
    readonly first: ReadonlyArray<SidebarRowMenuEntry>;
    readonly beforeDelete: ReadonlyArray<SidebarRowMenuEntry>;
  },
): ReadonlyArray<SidebarRowMenuEntry> {
  return [
    ...slots.first,
    {
      kind: "item",
      id: "rename",
      label: "Rename",
      icon: <Pencil className="size-3.5" />,
      disabled: !props.canMutate || props.writeRoutes.rename !== "registry-rpc",
      disabledTooltip: chatWriteBlockedTooltip(props, props.writeRoutes.rename),
      variant: "default",
      testIds: {
        dropdown: `epic-sidebar-rename-${props.nodeId}`,
        context: `epic-sidebar-context-rename-${props.nodeId}`,
      },
      onSelect: props.onStartRename,
    },
    ...archiveMenuEntries(props),
    ...sharingMenuEntries(props),
    ...slots.beforeDelete,
    { kind: "separator", id: "before-delete" },
    {
      kind: "item",
      id: "delete",
      label: "Delete",
      icon: <Trash2 className="size-3.5" />,
      disabled:
        !props.canMutate ||
        props.writeRoutes.delete !== "registry-rpc" ||
        props.botDeleteReason !== null,
      disabledTooltip:
        props.canMutate && props.botDeleteReason !== null
          ? props.botDeleteReason
          : chatWriteBlockedTooltip(props, props.writeRoutes.delete),
      variant: "destructive",
      testIds: {
        dropdown: `epic-sidebar-delete-${props.nodeId}`,
        context: `epic-sidebar-context-delete-${props.nodeId}`,
      },
      onSelect: props.onPerformDelete,
    },
  ];
}

/**
 * The row's resolved own status kind for the archive affordances, which must
 * appear only on an idle row and stay disabled while one is working.
 *
 * Resolves through the same `chatOwnStatusKind` lattice the leading status icon
 * renders from, so the two can never disagree, but reads an open chat's session
 * through `useSyncExternalStore` rather than the icon's parent/child split.
 * A hook cannot use that split - `useStore` can't be called conditionally on a
 * nullable handle - and the snapshots here are deliberately PRIMITIVES, so this
 * re-renders its caller only when the kind actually flips rather than on every
 * queue or background-item tick of an open chat.
 *
 * Same authority order as the icon: an open chat's session tri-state wins,
 * epic awareness backfills the subscription-gap window and covers unopened
 * rows, and a session's own access snapshot overrides the epic-level viewer
 * role.
 */
export function useChatRowOwnStatusKind(args: {
  readonly epicId: string;
  readonly nodeId: string;
  /** The row's OWN owner host - same rule and same reason as
   *  {@link ChatRowOwnLeadingIcon}'s, so the archive affordances and the
   *  leading icon resolve the SAME session and cannot disagree. */
  readonly ownerHostId: string | null;
  readonly artifactType: EpicNodeKind;
}): ChatRowStatus {
  const { epicId, nodeId, ownerHostId, artifactType } = args;
  const indicatorState = useSurfaceNotificationIndicatorState(
    { epicId, chatId: nodeId },
    ownerHostId,
  );
  const awarenessTier = useEpicAgentActivityTiers().get(nodeId);
  const isChat = artifactType === "chat";
  const sessionHandle = useExistingChatSessionHandle(
    epicId,
    nodeId,
    ownerHostId,
  );
  const subscribeSession = useMemo(
    () => (onChange: () => void) => {
      if (sessionHandle === null) return () => undefined;
      return sessionHandle.store.subscribe(onChange);
    },
    [sessionHandle],
  );
  const sessionActivity = useSyncExternalStore(subscribeSession, () =>
    sessionHandle === null
      ? null
      : chatActivityIndicator(sessionHandle.store.getState()),
  );
  const sessionRole = useSyncExternalStore(subscribeSession, () =>
    sessionHandle === null
      ? null
      : (sessionHandle.store.getState().access?.role ?? null),
  );
  if (sessionHandle === null || !isChat) {
    const running = awarenessTier ?? false;
    return {
      // No session, so no access snapshot: the row claims no lock rather
      // than guessing one from the task's role, which every member may write.
      kind: chatOwnStatusKind(indicatorState, running, false),
      running,
    };
  }
  const running = sessionActivity ?? awarenessTier ?? false;
  return {
    kind: chatOwnStatusKind(
      indicatorState,
      running,
      // Stay neutral while the access snapshot is unknown so an owner never
      // sees a read-only row flash before it arrives.
      sessionRole !== null && sessionRole !== "owner",
    ),
    running,
  };
}

/** A chat row's own writes and the state its menu, rename and delete read. */
export interface ChatRowManage {
  readonly ownerHostId: string | null;
  readonly sessionHostId: string | null;
  /** The host the row's writes go to: its owner's, else the session's. */
  readonly mutationHostId: string | null;
  readonly archive: ChatRowArchiveInputs;
  readonly writeRoutes: ChatRowWriteRoutes;
  /** Why Delete would take a bot the task cannot lose; `null` when it would not. */
  readonly botDeleteReason: string | null;
  readonly rename: {
    readonly isRenaming: boolean;
    readonly value: string;
    readonly setValue: (value: string) => void;
    readonly inputRef: RefObject<HTMLInputElement | null>;
    /** Enters edit mode, unless the rename cannot be sent. */
    readonly start: () => void;
    readonly commit: () => Promise<void>;
    readonly onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
  };
  readonly deletion: {
    readonly open: boolean;
    readonly setOpen: (open: boolean) => void;
    /** Opens the confirmation, unless the row may not be deleted. */
    readonly perform: () => void;
    readonly confirm: () => void;
    readonly pending: boolean;
    readonly disclosure: TreeDeleteDisclosure;
  };
}

/**
 * A chat row's Rename, Archive or Unarchive and Delete, each sent to the host
 * that owns the chat and gated on what that host can take. Shared by every
 * list that manages one chat, so each row writes the same way.
 */
export function useChatRowManage(args: {
  readonly epicId: string;
  /** The view tab whose saved tab titles a landed rename updates. */
  readonly tabId: string;
  readonly nodeId: string;
  readonly nodeName: string;
  readonly artifactType: EpicNodeKind;
  readonly canMutate: boolean;
  readonly holdArchive: (() => () => void) | null;
}): ChatRowManage {
  const {
    epicId,
    tabId,
    nodeId,
    nodeName,
    artifactType,
    canMutate,
    holdArchive,
  } = args;
  const epicHandle = useOpenEpicHandle();

  const deleteChat = useEpicDeleteChat();
  const renameChat = useEpicRenameChat();
  const renameArtifactInTab = useEpicCanvasStore((s) => s.renameArtifactInTab);

  // What this row's default delete dialog says about agents nested under it (they
  // are kept and move to the top level), subscribed to its ANSWER rather than
  // to the record list it is computed from.
  //
  // `useEpicArtifactRecords()` hands back an array whose identity moves whenever
  // ANY record in the epic changes - a body write, a chat token, a timestamp
  // stamp - so every one of these rows re-rendered on every one of those, for a
  // sentence that almost never moves. Measured on the field's shape (40 rows, 12
  // bursted): 40 of 40 re-rendered per burst, bystanders included. `memo` is no
  // defence, because this is the row's OWN subscription rather than a prop.
  //
  // `childrenByParent` and `nodeById` are the normalised structure this sidebar
  // already renders, so the sentence agrees with what the user sees.
  //
  // `useShallow` is required, not decorative: the selector mints a fresh
  // object each call, so without it `useSyncExternalStore` sees a change on
  // every notification and loops. Its fields are a string, a string-or-null
  // and a string, so a shallow compare settles.
  const deleteDisclosure = useEpicStore(
    useShallow((state: OpenEpicState) =>
      describeTreeDeleteDisclosure({
        tree: state.tree,
        kind: "agent",
        includeNestedAgents: false,
        nodeIds: [nodeId],
        nestedAgentsKnown: selectNestedAgentsKnown(state),
      }),
    ),
  );

  const [isRenaming, setIsRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState("");
  const renameInputRef = useRef<HTMLInputElement>(null);

  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  // The confirmation is this row's own state. A list that virtualizes its
  // rows pins the row while it is open (`deletion.open`). One that loses the
  // right to delete while it is open (a demotion, a lost connection) closes.
  if (confirmDeleteOpen && !canMutate) setConfirmDeleteOpen(false);
  const deletePending = deleteChat.isPending;

  const ownerHostId = useEpicNodeHostId(nodeId);
  const sessionHostId = useEpicSessionHostId();
  const mutationHostId = ownerHostId ?? sessionHostId;
  // Gated on the host the archive will be SENT to: a live stand-in when the
  // owner is down, whose manifest this renderer has, rather than an owner that
  // may never have handshaken with it.
  const archiveServingHostId = useRecordWriteServingHostId(
    mutationHostId,
    "epic.setChatArchived",
  );
  const archiveSupported = useHostSupportsMethod(
    archiveServingHostId,
    SET_CHAT_ARCHIVED_METHOD,
  );
  const isArchived = useEpicNodeArchived(nodeId);
  const archiveChat = useEpicArchiveChat();
  const toggleArchive = useCallback(() => {
    if (!canMutate || !archiveSupported) return;
    const input = {
      epicId,
      chatId: nodeId,
      hostId: mutationHostId,
      archived: !isArchived,
    };
    if (holdArchive === null) {
      archiveChat.mutate(input);
    } else {
      const release = holdArchive();
      void archiveChat.mutateAsync(input).then(release, release);
    }
  }, [
    archiveChat,
    holdArchive,
    archiveSupported,
    canMutate,
    epicId,
    isArchived,
    nodeId,
    mutationHostId,
  ]);
  const archivePending = archiveChat.isPending;
  const archiveRow = useMemo<ChatRowArchiveInputs>(
    () => ({
      supported: archiveSupported,
      isArchived,
      pending: archivePending,
      onToggle: toggleArchive,
    }),
    [archiveSupported, isArchived, archivePending, toggleArchive],
  );

  // Chat rows only - the hook returns `"registry-rpc"` for every other kind.
  // Read HERE rather than in the shell body because `startRename` needs it:
  // a chat whose rename cannot be sent must never become editable at all.
  const isChat = artifactType === "chat";
  const renameRoute = useChatWriteRoute(isChat, nodeId, "epic.renameChat");
  const archiveRoute = useChatWriteRoute(
    isChat,
    nodeId,
    "epic.setChatArchived",
  );
  const deleteRoute = useChatWriteRoute(isChat, nodeId, "epic.deleteChat");
  // A bot the task cannot lose is not deleted from here either.
  const botDeleteReason = useBotRowDeleteReason(nodeId);
  const writeRoutes = useMemo<ChatRowWriteRoutes>(
    () => ({ rename: renameRoute, archive: archiveRoute, delete: deleteRoute }),
    [archiveRoute, deleteRoute, renameRoute],
  );
  const startRename = useCallback(() => {
    if (!canMutate) return;
    // The menu entry that calls this is already disabled, so this is the
    // keyboard and double-click path. Refusing to ENTER edit mode is the
    // point: the user is told before they type, not after - a commit-time
    // refusal would silently discard what they wrote.
    if (renameRoute !== "registry-rpc") return;
    setRenameValue(nodeName);
    setIsRenaming(true);
    setTimeout(() => {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    }, 0);
  }, [canMutate, nodeName, renameRoute, setIsRenaming, setRenameValue]);

  // ASYNC: the doc write's verdict and the rename-stamp check are both round
  // trips now. Callers fire-and-forget it, and a function returning
  // `Promise<void>` is assignable to one returning `void`.
  const commitRename = useCallback(async () => {
    const trimmed = renameValue.trim();
    if (trimmed.length === 0) {
      setIsRenaming(false);
      return;
    }
    if (trimmed === nodeName) {
      setIsRenaming(false);
      return;
    }
    // Settle the editor on COMMIT, not on the ack — same contract as the
    // artifact tree and as `useInlineRename`, which both tab strips rename
    // through. The overlay below is the feedback; a failure toasts and rolls
    // back. This also closes a real hole in the arms that follow: the
    // no-RPC-arm `else` retired the stamp and left the input open forever,
    // because the only `setIsRenaming(false)` lived in the success callback.
    setIsRenaming(false);
    if (isProvisionalRecordRow(epicHandle.store.getState(), nodeId)) return;
    // The optimistic overlay, in place of the `renameArtifact` doc write this
    // used to do. That write no-opped for every registry-backed row — which
    // post chats-off-YJS is most of this tree — so these renames had no local
    // feedback at all. Rationale and the promise-carried retire contract live
    // in `use-rename-canvas-tab.ts`, which this mirrors.
    const requestId = await epicHandle.store
      .getState()
      .beginRenameMutation(nodeId, trimmed);
    const retire = async (outcome: "landed" | "failed"): Promise<void> => {
      if (requestId === null) return;
      await epicHandle.store
        .getState()
        .retirePendingMutation(requestId, outcome);
    };
    const landed = async (): Promise<void> => {
      await retire("landed");
      // The tab snapshot only on settlement - it is a persisted fallback with
      // no rollback path, so a speculative write would preserve a rejected
      // title across restarts - and only while this is still the LATEST
      // stamped rename for the node: settles are unordered, and an older ack
      // landing last must not overwrite the newer snapshot. See
      // `use-rename-canvas-tab.ts`.
      if (
        requestId === null ||
        (await epicHandle.store
          .getState()
          .isLatestRenameStamp(nodeId, requestId))
      ) {
        renameArtifactInTab(tabId, nodeId, trimmed, mutationHostId);
      }
    };
    const failed = async (): Promise<void> => {
      await retire("failed");
    };
    if (artifactType === "chat") {
      settleDetachedEpicMutation(
        renameChat
          .mutateAsync({
            epicId,
            chatId: nodeId,
            title: trimmed,
            hostId: mutationHostId,
          })
          .then(landed, failed),
        "sidebar tree",
        "chat rename settlement",
      );
    } else {
      // No RPC arm for this kind - nothing can ack it, so a lingering stamp
      // would never land; drop it outright. Detached because the retire is a
      // round trip now and there is nothing here that waits on it - which is
      // also why its rejection needs a terminal handler of its own.
      settleDetachedEpicMutation(
        retire("failed"),
        "sidebar tree",
        "retire without an acking RPC",
      );
    }
  }, [
    artifactType,
    epicHandle,
    epicId,
    nodeName,
    nodeId,
    renameArtifactInTab,
    renameChat,
    renameValue,
    mutationHostId,
    setIsRenaming,
    tabId,
  ]);

  const handleRenameKeyDown = useCallback(
    (event: KeyboardEvent<HTMLInputElement>) => {
      if (event.key === "Enter") {
        event.preventDefault();
        // Detached: committing is a round trip now, and a key handler returns
        // synchronously, so nothing on this stack can await the rejection.
        settleDetachedEpicMutation(
          commitRename(),
          "sidebar tree",
          "rename commit",
        );
      } else if (event.key === "Escape") {
        event.preventDefault();
        setIsRenaming(false);
      }
    },
    [commitRename, setIsRenaming],
  );

  const performDelete = () => {
    if (!canMutate || botDeleteReason !== null) return;
    setConfirmDeleteOpen(true);
  };

  const confirmDelete = () => {
    // Read again at the press: the person may have lost the right since the
    // confirmation opened.
    if (!canMutate || artifactType !== "chat") return;
    const now = epicHandle.store.getState();
    if (isProvisionalRecordRow(now, nodeId)) return;
    // A bot this deletes is leaving from here on, so no other delete or
    // archive of it starts meanwhile.
    const leavingBots = beginBotsDelete(epicId, now, [nodeId]);
    if (leavingBots === null) return;
    const settleBots = (deleted: boolean): void => {
      for (const botId of leavingBots) {
        settleBotDelete(epicId, botId, epicHandle.store, deleted);
      }
    };
    if (botDeleteBlock(now, [nodeId]) !== null) {
      settleBots(false);
      return;
    }
    const rollback = prepareAgentDelete(nodeId);
    const deletion = deleteChat.mutateAsync({
      epicId,
      chatId: nodeId,
      hostId: mutationHostId,
    });
    settleDetachedEpicMutation(
      deletion.then(
        ({ deleted }) => {
          settleBots(deleted);
          if (!deleted) rollback();
          setConfirmDeleteOpen(false);
        },
        () => {
          settleBots(false);
          rollback();
        },
      ),
      "sidebar tree",
      "delete settlement",
    );
  };

  return {
    ownerHostId,
    sessionHostId,
    mutationHostId,
    archive: archiveRow,
    writeRoutes,
    botDeleteReason,
    rename: {
      isRenaming,
      value: renameValue,
      setValue: setRenameValue,
      inputRef: renameInputRef,
      start: startRename,
      commit: commitRename,
      onKeyDown: handleRenameKeyDown,
    },
    deletion: {
      open: confirmDeleteOpen,
      setOpen: setConfirmDeleteOpen,
      perform: performDelete,
      confirm: confirmDelete,
      pending: deletePending,
      disclosure: deleteDisclosure,
    },
  };
}
