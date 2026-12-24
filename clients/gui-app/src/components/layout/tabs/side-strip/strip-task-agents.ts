import { useCallback, useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  ownChatStatusKind,
  type ChatDescendantStatusKind,
  type OwnChatStatusKind,
} from "@/components/epic-canvas/sidebar/use-chat-archive-hidden-ids";
import {
  sameIndicatorState,
  useNotificationIndicatorsSelector,
} from "@/components/notifications/notification-indicator-context";
import {
  agentActivityTiers,
  type AgentActivityTier,
} from "@/lib/agent-activity";
import {
  useRegisteredEpicAgentUpdatedAts,
  useRegisteredEpicLiveAgentIds,
  useRegisteredEpicLiveAgents,
} from "@/lib/epic-selectors";
import { useEpicAgentActivityWithFleetCarry } from "@/stores/agent-activity-store";
import { useAppLocalNotificationsStore } from "@/stores/notifications/app-local-notifications-store";
import {
  needsYouItemChatId,
  type NeedsYouItem,
  type NeedsYouReason,
} from "@/stores/notifications/needs-you-items";
import {
  notificationIndicatorStateOf,
  selectUnreadLocalFailures,
  type NotificationIndicatorState,
  type SurfaceNotificationIndicators,
  type UnreadLocalFailures,
} from "@/stores/notifications/notification-indicator-state";
import { useLiveChatReasons } from "@/stores/task-bots/needs-you-prompts";
import { useMobileStripForm } from "@/components/layout/tabs/mobile-strip-form-context";
import { useStripTaskNeedsYou } from "./strip-needs-you-context";
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import {
  chatTitleKindForTask,
  workerOwnerForTask,
} from "@/lib/bots-in-tasks/chat-title-kind-for-task";

/** What a nested agent row says, in the order the strip lists them. */
export type StripAgentStatus = "waiting" | "failed" | "turn" | "background";

/**
 * One live bot or thread of a task, as the strip nests it under the task's
 * row. A worker has no row: its bot or thread says its state.
 */
export interface StripAgent {
  readonly id: string;
  /** `null` while the agent is untitled. */
  readonly title: string | null;
  /** What names it while untitled: "New bot", "New thread", "Untitled worker". */
  readonly titleKind: ChatTitleKind;
  readonly status: StripAgentStatus;
  /** The Agents panel's ladder kind behind `status`, which picks the row's glyph. */
  readonly kind: ChatDescendantStatusKind;
  /**
   * For a waiting agent, when its prompt was filed, or 0 with no prompt
   * loaded. Otherwise the `updatedAt` of the chat whose state the row says,
   * so for a running agent the time of its last update, not of its turn's
   * start: the session projection carries no time for when the agent entered
   * its current state.
   */
  readonly since: number;
  /**
   * A bot sent the person a message in this chat that they have not read: its
   * `unreadDone`, read as the row's waiting and failed states are. The name is
   * bold; it never moves the row or changes its status.
   */
  readonly unread: boolean;
}

export interface StripTaskAgents {
  /**
   * Whether this window holds a session for the task, the only thing that
   * names its agents. A cold task has `agents` empty and is not expandable.
   */
  readonly warm: boolean;
  /** The task's live bots and threads in list order; empty for a cold task. */
  readonly agents: ReadonlyArray<StripAgent>;
}

/** One listed row's state, and the chat it comes from. */
interface StripRowStatus {
  readonly id: string;
  /** The row's own chat, or the worker under it whose state the row says. */
  readonly sourceId: string;
  readonly status: StripAgentStatus;
  readonly kind: ChatDescendantStatusKind;
  /** When the prompt that names the source chat was filed. */
  readonly askedAt: number | null;
  readonly unread: boolean;
}

const STATUS_RANK: Readonly<Record<StripAgentStatus, number>> = {
  waiting: 0,
  failed: 1,
  turn: 2,
  background: 3,
};

/**
 * The strip's agent order: needs you, then failed, then running, then
 * background. Within a status the latest comes first, so running agents lead
 * with the latest turn; the id settles ties so the order never flickers.
 */
function orderStripAgents(
  agents: ReadonlyArray<StripAgent>,
): ReadonlyArray<StripAgent> {
  return [...agents].sort(
    (a, b) =>
      STATUS_RANK[a.status] - STATUS_RANK[b.status] ||
      b.since - a.since ||
      a.id.localeCompare(b.id),
  );
}

/**
 * The states the strip lists a chat for: running, background, waiting for you
 * and unread-failed. An agent that is only done, or whose host the activity
 * plane does not reach, has none.
 */
const STATUS_OF_KIND: Readonly<
  Record<ChatDescendantStatusKind, StripAgentStatus | null>
> = {
  approval: "waiting",
  interview: "waiting",
  failure: "failed",
  running: "turn",
  background: "background",
  done: null,
  "terminal-failure": null,
};

/**
 * Whether a row keeps the state it holds over another of its chats': the row
 * says the most urgent state among them, and its own chat's on a tie.
 */
function keepsRowStatus(
  held: StripRowStatus,
  status: StripAgentStatus,
  own: boolean,
): boolean {
  const order = STATUS_RANK[held.status] - STATUS_RANK[status];
  return order < 0 || (order === 0 && !own);
}

/** Whether the chat at `index` holds a message the person has not read. */
function unreadAt(
  states: ReadonlyArray<NotificationIndicatorState>,
  index: number | undefined,
): boolean {
  return index === undefined ? false : (states.at(index)?.unreadDone ?? false);
}

/** The Agents panel's glyph kind of an agent a prompt is waiting on. */
export function needsYouAgentKind(
  reason: NeedsYouReason,
): ChatDescendantStatusKind {
  return reason === "reply" ? "interview" : "approval";
}

/**
 * An agent's kind: its filed prompt's, else what its live session says waits
 * (`undefined` for no live session here), else its own indicator state, less
 * the waiting bits a live session holding nothing has answered.
 */
function agentKindOf(
  prompt: NeedsYouItem | undefined,
  liveReason: NeedsYouReason | null | undefined,
  state: NotificationIndicatorState,
  tier: AgentActivityTier | undefined,
): OwnChatStatusKind | null {
  if (prompt !== undefined) return needsYouAgentKind(prompt.reason);
  if (liveReason !== undefined && liveReason !== null) {
    return needsYouAgentKind(liveReason);
  }
  const own =
    liveReason === null
      ? { ...state, pendingApproval: false, pendingInterview: false }
      : state;
  return ownChatStatusKind(own, tier, "indeterminate");
}

/**
 * What the strip nests under one task's row, for any task; a tab that is not
 * a task (`null`) has none.
 *
 * A bot or a thread is listed while it or a worker under it is live, with the
 * most urgent of their states; a worker is never listed itself.
 *
 * Names come from the task's open-epic session, which only a warm task has.
 * An agent a prompt of the task names is waiting, with that prompt's kind:
 * the task's own line reads the same prompts, so the two cannot disagree.
 * Otherwise the busy tiers come from the activity plane and each agent's
 * waiting or failed state from the strip's notification indicators, which
 * already cover every warm tab's chats. Read it under `TabStripIndicatorScope`
 * and the strip's needs-you scope.
 */
export function useStripTaskAgents(epicId: string | null): StripTaskAgents {
  const liveAgentIds = useRegisteredEpicLiveAgentIds(epicId);
  const tiers = agentActivityTiers(useEpicAgentActivityWithFleetCarry(epicId));
  const liveAgentIdList = useMemo(
    () => (liveAgentIds === null ? null : [...liveAgentIds]),
    [liveAgentIds],
  );
  const localFailures = useAppLocalNotificationsStore(
    useShallow((state): ReadonlyArray<UnreadLocalFailures> =>
      epicId === null || liveAgentIdList === null
        ? NO_LOCAL_FAILURES
        : liveAgentIdList.map((id) =>
            selectUnreadLocalFailures(state, { epicId, chatId: id }, null),
          ),
    ),
  );
  const selectAgentStates = useCallback(
    (
      indicators: SurfaceNotificationIndicators,
    ): ReadonlyArray<NotificationIndicatorState> =>
      epicId === null || liveAgentIdList === null
        ? NO_AGENT_STATES
        : liveAgentIdList.map((id, index) =>
            notificationIndicatorStateOf(
              localFailures[index],
              { epicId, chatId: id },
              null,
              indicators,
            ),
          ),
    [epicId, liveAgentIdList, localFailures],
  );
  const agentStates = useNotificationIndicatorsSelector(
    selectAgentStates,
    sameIndicatorStates,
  );
  const needsYou = useStripTaskNeedsYou(epicId);
  // On the phone a chat's live session answers for it, as for its task's
  // pill: its own reason stands in for a waiting bit the feed has not cleared.
  const liveReasons = useLiveChatReasons(epicId, useMobileStripForm() !== null);
  const statuses = useMemo(() => {
    const rows = new Map<string, StripRowStatus>();
    if (epicId === null || liveAgentIdList === null) return [];
    const asked = new Map<string, NeedsYouItem>();
    for (const item of needsYou) {
      const chatId = needsYouItemChatId(item);
      if (chatId !== null && !asked.has(chatId)) asked.set(chatId, item);
    }
    const indexOfId = new Map(liveAgentIdList.map((id, index) => [id, index]));
    for (const [index, id] of liveAgentIdList.entries()) {
      const prompt = asked.get(id);
      const kind = agentKindOf(
        prompt,
        liveReasons.get(id),
        agentStates[index],
        tiers.get(id),
      );
      // "unknown" is an agent nothing says is live, which the strip skips.
      if (kind === null || kind === "unknown") continue;
      const status = STATUS_OF_KIND[kind];
      if (status === null) continue;
      const rowId = workerOwnerForTask(epicId, id);
      const held = rows.get(rowId);
      if (held !== undefined && keepsRowStatus(held, status, rowId === id)) {
        continue;
      }
      rows.set(rowId, {
        id: rowId,
        sourceId: id,
        status,
        kind,
        askedAt: prompt?.createdAt ?? null,
        unread: unreadAt(agentStates, indexOfId.get(rowId)),
      });
    }
    return [...rows.values()];
  }, [epicId, liveAgentIdList, tiers, agentStates, needsYou, liveReasons]);
  const listedIds = useMemo(() => statuses.map(({ id }) => id), [statuses]);
  const sourceIds = useMemo(
    () => statuses.map(({ sourceId }) => sourceId),
    [statuses],
  );
  const refs = useMemo(
    () =>
      epicId === null ? [] : listedIds.map((agentId) => ({ epicId, agentId })),
    [epicId, listedIds],
  );
  const named = useRegisteredEpicLiveAgents(refs);
  const updatedAts = useRegisteredEpicAgentUpdatedAts(epicId, sourceIds);
  const agents = useMemo(
    () =>
      orderStripAgents(
        statuses.flatMap(({ id, status, kind, askedAt, unread }, index) => {
          const agent = named[index] ?? null;
          // A waiting agent's time is its prompt's; with none loaded, it has none.
          const since =
            status === "waiting" ? (askedAt ?? 0) : (updatedAts.at(index) ?? 0);
          if (agent === null || epicId === null) return [];
          const titleKind = chatTitleKindForTask(epicId, id);
          return [
            { id, title: agent.title, titleKind, status, kind, since, unread },
          ];
        }),
      ),
    [epicId, statuses, named, updatedAts],
  );
  const warm = liveAgentIds !== null;
  return useMemo(() => ({ warm, agents }), [warm, agents]);
}

const NO_AGENT_STATES: ReadonlyArray<NotificationIndicatorState> = [];
const NO_LOCAL_FAILURES: ReadonlyArray<UnreadLocalFailures> = [];

function sameIndicatorStates(
  left: ReadonlyArray<NotificationIndicatorState>,
  right: ReadonlyArray<NotificationIndicatorState>,
): boolean {
  return (
    left.length === right.length &&
    left.every((state, index) => sameIndicatorState(state, right[index]))
  );
}
