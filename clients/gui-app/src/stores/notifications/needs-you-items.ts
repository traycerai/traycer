import { weakMapMemoize } from "reselect";
import { useMemo } from "react";
import {
  hostNotificationSenderContext,
  type HostNotificationBotServicePayload,
  type HostNotificationChatSender,
} from "@traycer/protocol/host/notifications/contracts";
import {
  botAccessEndedCopy,
  botAccountStoppedText,
} from "@traycer/protocol/host/notifications/presentation";
import {
  useRegisteredEpicDrawnAgents,
  useRegisteredEpicTitles,
} from "@/lib/epic-selectors";
import { notificationChatOf } from "@/components/notifications/notification-chat";
import {
  useMergedNotificationSelector,
  sameOrderedItems,
  type MergedNotificationRow,
} from "@/stores/notifications/merged-notifications";

/**
 * What a notification says an agent is waiting on the person for: an answer to
 * something it asked, or what lets a bot answer in a chat service or hear from
 * a service again.
 */
export type FiledNeedsYouReason =
  | "approval"
  | "reply"
  | "secret"
  | Exclude<HostNotificationBotServicePayload["cause"], "post_failed">;

/**
 * What a chat is waiting on the person for. A bot whose service refused its
 * permissions, that somebody removed there, or that an administrator approved
 * or turned down has no notification: the server says so.
 */
export type NeedsYouReason =
  | FiledNeedsYouReason
  | "permissions"
  | "removed"
  | "approved"
  | "turned_down";

/**
 * One agent prompt waiting on the person: the notification center's Needs you group, its
 * count, and the Activity view's Needs you block all read this.
 */
export interface NeedsYouItem {
  /** The notification row behind the item; activating it opens the chat. */
  readonly row: MergedNotificationRow;
  readonly reason: FiledNeedsYouReason;
  readonly ask: string;
  readonly taskTitle: string;
  readonly agentTitle: string | null;
  readonly createdAt: number;
}

const ASK_BY_REASON: Readonly<
  Record<Exclude<FiledNeedsYouReason, "sign_in">, string>
> = {
  approval: "Approval requested",
  reply: "Question waiting",
  secret: "Secret requested",
  credits: "Out of credits",
  access_ended: "Access ended",
};

/** Which sign-in a bot lost: "Sign-in to Priya's Account ran out". */
export function signInRanOut(account: string | null): string {
  return account === null || account.trim().length === 0
    ? "Its sign-in ran out"
    : `Sign-in to ${account} ran out`;
}

function askOf(
  row: MergedNotificationRow,
  reason: FiledNeedsYouReason,
): string {
  const service = row.botService ?? null;
  if (reason === "sign_in")
    return botAccountStoppedText(service?.account ?? null);
  const ended = service === null ? null : botAccessEndedCopy(service);
  return ended?.body ?? ASK_BY_REASON[reason];
}

/**
 * The reasons a chat's live session does not know of: the row that filed one
 * stands until it is resolved.
 */
export const FILED_ONLY_REASONS: ReadonlySet<FiledNeedsYouReason> = new Set([
  "secret",
  "credits",
  "sign_in",
  "access_ended",
]);

/**
 * What an agent's request waits on the person for, by what it asks: a
 * question is a reply, a permission an approval, a secret a secret. A request
 * whose kind this build cannot read is drawn as a question, as its
 * notification's own copy is.
 */
export function needsYouReasonOfRequest(
  requestKind: "input" | "permission" | "secret" | null,
): FiledNeedsYouReason {
  if (requestKind === "permission") return "approval";
  if (requestKind === "secret") return "secret";
  return "reply";
}

/**
 * The rows that light `pendingApproval` / `pendingInterview`: an agent
 * approval, interview or request, or a bot that can't answer in a chat
 * service, not yet resolved, read or not - the host's indicator SQL and
 * `indicatorContribution` key on resolution alone. Browser prompts belong to
 * their browser tab and are not agent asks, and a post that did not go out is
 * its bot's failure.
 *
 * An approval an auto-judge is still reviewing never reaches here: the host
 * files no notification until the judge escalates it.
 */
export function needsYouReasonOf(
  row: MergedNotificationRow,
): FiledNeedsYouReason | null {
  if (row.resolvedAt !== null) return null;
  if (row.hostKind === "approval.requested") return "approval";
  if (row.hostKind === "interview.requested") return "reply";
  if (row.hostKind === "request.opened") {
    return needsYouReasonOfRequest(row.requestKind ?? null);
  }
  if (row.hostKind !== "bot.service") return null;
  const cause = row.botService?.cause ?? null;
  return cause === "post_failed" ? null : cause;
}

/**
 * The task a prompt belongs to: the epic its notification payload names, or
 * `null` when the payload names none (an approval may carry no epic). A
 * request's payload is the asking agent's chat.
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
  return null;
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
  return null;
}

/**
 * The bot a worker's prompt says the worker was started under, as its host
 * filed it; `null` for a bot's or thread's own prompt and where the prompt
 * names no bot.
 */
export function needsYouItemWorkerBot(
  item: NeedsYouItem,
): { readonly chatId: string; readonly title: string } | null {
  const sender = item.row.chatSender ?? null;
  return sender !== null && sender.chatKind === "agent" ? sender.bot : null;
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
): ReadonlyArray<NeedsYouItem> {
  const items: NeedsYouItem[] = [];
  for (const row of rows) {
    const item = needsYouItem(row, agentTitleOf);
    if (item !== null) items.push(item);
  }
  return items;
}

const needsYouItem = weakMapMemoize(function needsYouItem(
  row: MergedNotificationRow,
  agentTitleOf: (row: MergedNotificationRow) => string | null,
): NeedsYouItem | null {
  const reason = needsYouReasonOf(row);
  if (reason === null) return null;
  return {
    row,
    reason,
    ask: askOf(row, reason),
    taskTitle: row.title,
    agentTitle: agentTitleOf(row),
    createdAt: row.createdAt,
  };
});

/**
 * The item named as the app names its task and its chat, where this window
 * holds them (`liveTask`, `liveAgent`; the chat's `title` is `null` while it is
 * untitled), else by the names its prompt was filed under. A prompt is filed
 * with the titles of that moment, so a chat titled after it asked (the usual
 * case: titles are generated from the first prompt) would otherwise stay
 * "Untitled agent". An agent's name that only repeats its task's is dropped:
 * the task already says it. A row that says who it is from names its chat as
 * the row's body does: the bot, the thread with its bot, or the worker, with
 * "Bot", "Thread" or "Worker" for one with no name of its own. A bot keeps a
 * name that repeats its task's: "Bot" in its place would name nobody.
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
    return hostNotificationSenderContext(
      sender,
      name,
      sender.chatKind === "bot" ? null : taskTitle,
    );
  }
  // The line sits right under its task's title: it never repeats the task.
  return name === taskTitle ? null : name;
}

const NO_ITEMS: readonly NeedsYouItem[] = [];
function filedChatTitle(row: MergedNotificationRow): string | null {
  return row.filedChatTitle ?? null;
}

const filedItems = weakMapMemoize(
  (rows: readonly MergedNotificationRow[]) =>
    selectNeedsYouItems(rows, filedChatTitle),
  { resultEqualityCheck: sameOrderedItems },
);

// Equal task groups must have the same first item. Key by that item so a
// departed task leaves no permanent cache entry under its id.
const priorGroups = new WeakMap<
  NeedsYouItem,
  WeakRef<readonly NeedsYouItem[]>
>();
const filedByEpic = weakMapMemoize((items: readonly NeedsYouItem[]) => {
  const groups = new Map<string, readonly NeedsYouItem[]>();
  for (const [epicId, group] of groupNeedsYouByEpic(items)) {
    const previous = priorGroups.get(group[0])?.deref();
    if (previous !== undefined && sameOrderedItems(previous, group)) {
      groups.set(epicId, previous);
    } else {
      groups.set(epicId, group);
      priorGroups.set(group[0], new WeakRef(group));
    }
  }
  return groups;
});

type PromptScope = "all" | { readonly epicId: string } | null;

// Bot summaries only need the prompt and its destination. Live titles are
// subscribed to by the surfaces that actually display them.
export function useFiledNeedsYouItems(
  scope: PromptScope,
): readonly NeedsYouItem[] {
  return useMergedNotificationSelector((rows) => {
    if (scope === null) return NO_ITEMS;
    const items = filedItems(rows);
    return scope === "all"
      ? items
      : (filedByEpic(items).get(scope.epicId) ?? NO_ITEMS);
  });
}

/**
 * Live titles for the requested prompts, newest first. A null scope reads none.
 * One item per chat and kind: the host keys a prompt row per chat.
 */
export function useNeedsYouItems(
  scope: PromptScope,
): ReadonlyArray<NeedsYouItem> {
  const filed = useFiledNeedsYouItems(scope);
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
  const liveAgents = useRegisteredEpicDrawnAgents(refs);
  return useMemo(
    () =>
      filed.map((item, index) =>
        withLiveTitles(
          item,
          liveTasks[index] ?? null,
          liveAgents[index] ?? null,
        ),
      ),
    [filed, liveTasks, liveAgents],
  );
}
