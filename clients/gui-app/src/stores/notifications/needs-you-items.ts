import { useMemo } from "react";
import {
  hostNotificationSenderContext,
  type HostNotificationChatSender,
} from "@traycer/protocol/host/notifications/contracts";
import {
  useRegisteredEpicLiveAgents,
  useRegisteredEpicTitles,
} from "@/lib/epic-selectors";
import { notificationChatOf } from "@/components/notifications/notification-chat";
import {
  useMergedNotificationRows,
  type MergedNotificationRow,
} from "@/stores/notifications/merged-notifications";
import { sameSecretGrantRequest } from "@/lib/notifications/secrets-notification-detail";
import {
  buildProjectedActionsByKey,
  secretGrantRowWarrantsInboxAttention,
  type SecretGrantInboxGatingContext,
} from "@/lib/notifications/secret-grant-inbox-attention";
import { isProjectedSecretRequestFeedId } from "@/stores/notifications/projected-secret-grant-rows";
import {
  useProjectedSecretGrantRequests,
  useSecretGrantRequestsStore,
  type ProjectedSecretGrantRequest,
} from "@/stores/notifications/secret-grant-requests-store";

/** What an agent is waiting on the person for. */
export type NeedsYouReason = "approval" | "reply" | "secret";

/**
 * One agent prompt waiting on the person: the Notifications drawer's Needs you group, its
 * count, and the Activity view's Needs you block all read this.
 */
export interface NeedsYouItem {
  /** The notification row behind the item; activating it opens the chat. */
  readonly row: MergedNotificationRow;
  readonly reason: NeedsYouReason;
  readonly ask: string;
  readonly taskTitle: string;
  readonly agentTitle: string | null;
  readonly createdAt: number;
}

const ASK_BY_REASON: Readonly<Record<NeedsYouReason, string>> = {
  approval: "Approval requested",
  reply: "Question waiting",
  secret: "Secret requested",
};

/**
 * What an agent's request waits on the person for, by what it asks: a
 * question is a reply, a permission an approval, a secret a secret. A request
 * whose kind this build cannot read is drawn as a question, as its
 * notification's own copy is.
 */
export function needsYouReasonOfRequest(
  requestKind: "input" | "permission" | "secret" | null,
): NeedsYouReason {
  if (requestKind === "permission") return "approval";
  if (requestKind === "secret") return "secret";
  return "reply";
}

/**
 * The rows that light `pendingApproval` / `pendingInterview`: an agent
 * approval, interview or secret grant request whose prompt is not yet
 * resolved, read or not - the host's indicator SQL and
 * `indicatorContribution` key on resolution alone. Browser prompts belong to
 * their browser tab and are not agent asks.
 *
 * An approval an auto-judge is still reviewing never reaches here: the host
 * files no notification until the judge escalates it.
 */
export function needsYouReasonOf(
  row: MergedNotificationRow,
  gating: SecretGrantInboxGatingContext | undefined,
): NeedsYouReason | null {
  if (row.resolvedAt !== null) return null;
  if (row.hostKind === "approval.requested") return "approval";
  if (row.hostKind === "interview.requested") return "reply";
  if (row.hostKind === "secret.grant.requested") {
    if (
      gating !== undefined &&
      !secretGrantRowWarrantsInboxAttention(row, gating)
    ) {
      return null;
    }
    return "secret";
  }
  if (row.hostKind === "request.opened") {
    return needsYouReasonOfRequest(row.requestKind ?? null);
  }
  return null;
}

/**
 * The task a prompt belongs to: the epic its notification payload names, or
 * `null` when the payload names none (an approval may carry no epic). A
 * secret grant request's payload is the asking agent's chat.
 */
export function needsYouItemEpicId(item: NeedsYouItem): string | null {
  const payload = item.row.payload;
  if (
    payload?.kind === "approval" ||
    payload?.kind === "interview" ||
    payload?.kind === "chat"
  ) {
    return payload.epicId ?? null;
  }
  return item.row.secrets?.epicId ?? null;
}

/** The chat a prompt belongs to, or `null` when its payload names none. */
export function needsYouItemChatId(item: NeedsYouItem): string | null {
  const payload = item.row.payload;
  if (
    payload?.kind === "approval" ||
    payload?.kind === "interview" ||
    payload?.kind === "chat"
  ) {
    return payload.chatId ?? null;
  }
  return item.row.secrets?.chatId ?? null;
}

/**
 * The prompts grouped by the task they belong to, in the order given. An item
 * that names no task is in no group. The strip's task rows read their
 * prompts through this.
 */
export function groupNeedsYouByEpic(
  items: ReadonlyArray<NeedsYouItem>,
): ReadonlyMap<string, ReadonlyArray<NeedsYouItem>> {
  const byEpic = new Map<string, NeedsYouItem[]>();
  for (const item of items) {
    const epicId = needsYouItemEpicId(item);
    if (epicId === null) continue;
    const group = byEpic.get(epicId);
    if (group === undefined) byEpic.set(epicId, [item]);
    else group.push(item);
  }
  return byEpic;
}

export function selectNeedsYouItems(
  rows: ReadonlyArray<MergedNotificationRow>,
  agentTitleOf: (row: MergedNotificationRow) => string | null,
  gating: SecretGrantInboxGatingContext | undefined,
): ReadonlyArray<NeedsYouItem> {
  const items: NeedsYouItem[] = [];
  for (const row of rows) {
    const reason = needsYouReasonOf(row, gating);
    if (reason === null) continue;
    items.push({
      row,
      reason,
      ask: ASK_BY_REASON[reason],
      taskTitle: row.title,
      agentTitle: agentTitleOf(row),
      createdAt: row.createdAt,
    });
  }
  return items;
}

/**
 * The item named as the app names its task and its chat, where this window
 * holds them (`liveTask`, `liveAgent`; the chat's `title` is `null` while it is
 * untitled), else by the names its prompt was filed under. A prompt is filed
 * with the titles of that moment, so a chat titled after it asked (the usual
 * case: titles are generated from the first prompt) would otherwise stay
 * "Untitled agent". An agent's name that only repeats its task's is dropped:
 * the task already says it. A row that says who it is from names its chat as
 * the row's body does: the bot, the thread with its bot, or the worker, with
 * "Bot", "Thread" or "Worker" for one with no name of its own.
 */
export function withLiveTitles(
  item: NeedsYouItem,
  liveTask: string | null,
  liveAgent: {
    readonly title: string | null;
    readonly hostId: string | null;
  } | null,
): NeedsYouItem {
  const taskTitle = liveTask ?? item.taskTitle;
  const chat = notificationChatOf(
    item.row.payload,
    item.row.chatSender ?? null,
  );
  // A same-id chat on another host than the one the row names is another
  // chat: its name is not this one's, as its mark is not.
  const live =
    liveAgent !== null &&
    (chat?.hostId ?? null) !== null &&
    liveAgent.hostId !== null &&
    liveAgent.hostId !== chat?.hostId
      ? null
      : liveAgent;
  const name = live === null ? item.agentTitle : live.title;
  const agentTitle = itemChatName(chat?.sender ?? null, name, taskTitle);
  return taskTitle === item.taskTitle && agentTitle === item.agentTitle
    ? item
    : { ...item, taskTitle, agentTitle };
}

function itemChatName(
  sender: HostNotificationChatSender | null,
  name: string | null,
  taskTitle: string,
): string | null {
  if (sender !== null) {
    return hostNotificationSenderContext(sender, name, taskTitle);
  }
  // The line sits right under its task's title: it never repeats the task.
  return name === taskTitle ? null : name;
}

/**
 * Every prompt waiting on the person, newest first (the merged feed's order).
 * One item per chat and kind: the host keys a prompt row per chat.
 */
export function useNeedsYouItems(): ReadonlyArray<NeedsYouItem> {
  const rows = useMergedNotificationRows();
  const projectedPending = useProjectedSecretGrantRequests();
  const environmentAccessById = useSecretGrantRequestsStore(
    (state) => state.environmentAccessById,
  );
  const inboxGating = useMemo(
    (): SecretGrantInboxGatingContext => ({
      environmentAccessById,
      projectedActionsByKey: buildProjectedActionsByKey(projectedPending),
    }),
    [environmentAccessById, projectedPending],
  );
  // The merged rows hold one canonical row per grant request: its host or
  // cloud row where one exists, else the projection's own row. Reading only
  // them gives Needs you the feed ids Attention and Recent leave out, so a
  // request never shows twice.
  const filed = useMemo(
    () =>
      selectNeedsYouItems(
        rows,
        (row) => row.filedChatTitle ?? null,
        inboxGating,
      ),
    [rows, inboxGating],
  );
  const refs = useMemo(
    () =>
      filed.map((item) => ({
        // No task: no session to look in, so nothing resolves.
        epicId: needsYouItemEpicId(item) ?? "",
        agentId: needsYouItemChatId(item),
      })),
    [filed],
  );
  const epicIds = useMemo(() => refs.map((ref) => ref.epicId), [refs]);
  const liveTasks = useRegisteredEpicTitles(epicIds);
  const liveAgents = useRegisteredEpicLiveAgents(refs);
  return useMemo(
    () =>
      filed.map((item, index) =>
        isProjectedSecretRequestFeedId(item.row.feedId)
          ? withProjectedOriginTitles(item)
          : withLiveTitles(
              item,
              liveTasks[index] ?? null,
              liveAgents[index] ?? null,
            ),
      ),
    [filed, liveTasks, liveAgents],
  );
}

/**
 * A projection-only request named by the origin its environment reported,
 * since no notification row was filed for it in this window.
 */
function withProjectedOriginTitles(item: NeedsYouItem): NeedsYouItem {
  const detail = item.row.secrets ?? null;
  const origin = secretGrantRequestOriginTitles({
    row: item.row,
    resolvedTaskTitle: detail?.taskTitle ?? null,
    resolvedAgentTitle: detail?.agentTitle ?? null,
  });
  return {
    ...item,
    taskTitle: origin.taskTitle ?? item.row.title,
    agentTitle: origin.agentTitle,
  };
}

const GENERIC_SECRET_REQUEST_TITLE = "Secret requested";

/** Whether a title names something, not the generic ask or the chat itself. */
function namesSecretRequestTask(
  title: string,
  row: MergedNotificationRow,
): boolean {
  return (
    title !== GENERIC_SECRET_REQUEST_TITLE &&
    title !== (row.filedChatTitle ?? null)
  );
}

function secretGrantRequestTaskTitle(
  row: MergedNotificationRow,
  resolvedTaskTitle: string | null,
): string | null {
  if (
    resolvedTaskTitle !== null &&
    namesSecretRequestTask(resolvedTaskTitle, row)
  ) {
    return resolvedTaskTitle;
  }
  const filedTaskTitle = row.secrets?.taskTitle ?? null;
  if (filedTaskTitle !== null) return filedTaskTitle;
  return row.source === "cloud" && namesSecretRequestTask(row.title, row)
    ? row.title
    : null;
}

/**
 * Resolves verified task and agent titles for a `secret.grant.requested` row
 * without mistaking the generic presentation title ("Secret requested") for a
 * task name or fabricating an agent name when none is known.
 */
export function secretGrantRequestOriginTitles(input: {
  readonly row: MergedNotificationRow;
  readonly resolvedTaskTitle: string | null;
  readonly resolvedAgentTitle: string | null;
}): {
  readonly taskTitle: string | null;
  readonly agentTitle: string | null;
} {
  const taskTitle = secretGrantRequestTaskTitle(
    input.row,
    input.resolvedTaskTitle,
  );
  const agentTitle =
    input.resolvedAgentTitle ??
    input.row.filedChatTitle ??
    input.row.secrets?.agentTitle ??
    null;
  return {
    taskTitle,
    agentTitle: agentTitle === taskTitle ? null : agentTitle,
  };
}

/** Whether a host or cloud notification row stands for the request. */
function hasNotificationSecretRow(
  rows: ReadonlyArray<MergedNotificationRow>,
  environmentId: string | null,
  requestId: string,
): boolean {
  return rows.some((row) => {
    if (isProjectedSecretRequestFeedId(row.feedId)) return false;
    if (row.hostKind !== "secret.grant.requested") return false;
    const detail = row.secrets ?? null;
    if (detail === null) return false;
    return sameSecretGrantRequest(
      detail.environmentId,
      detail.requestId,
      environmentId,
      requestId,
    );
  });
}

/**
 * Pending secret grant requests from the environment projection that have no
 * host or cloud notification row standing for them (e.g. team pod requests).
 * The merged rows carry each one as its own projected row, which is not one.
 */
export function useUnrepresentedPendingSecretGrantRequests(): readonly ProjectedSecretGrantRequest[] {
  const rows = useMergedNotificationRows();
  const projected = useProjectedSecretGrantRequests();
  return useMemo(
    () =>
      projected.filter(
        (item) =>
          !hasNotificationSecretRow(
            rows,
            item.environmentId,
            item.detail.requestId,
          ),
      ),
    [projected, rows],
  );
}
