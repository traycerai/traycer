import { useMemo, useState } from "react";
import { useSampleScene } from "@/components/sample-workspace/sample-scene-context";
import { useMotionEnabled } from "@/lib/animation/use-motion-enabled";
import type { MergedNotificationRow } from "@/stores/notifications/merged-notifications";
import {
  needsYouItemChatId,
  type NeedsYouItem,
} from "@/stores/notifications/needs-you-items";
import type { HeaderTab } from "@/stores/tabs/types";
import { STRIP_AGENT_VISIBLE_MAX } from "./side-strip-tokens";
import { NO_DRAWN_FAILURES, type DrawnFailures } from "./task-failures";
import { useTaskNeedsYouSaid } from "./task-needs-you-counts";
import { useBotsUnderTasks, useLiveAgentsInStrip } from "./strip-agents-mode";
import { useStripTaskExpanded } from "./strip-disclosure";
import { useStripTaskNeedsYou } from "./strip-needs-you-context";
import type { StripTaskRow } from "./strip-sections";
import { useStripTaskAgents, type StripAgent } from "./strip-task-agents";
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import {
  chatTitleKindForTask,
  workerOwnerForTask,
} from "@/lib/bots-in-tasks/chat-title-kind-for-task";

/** One nested row: an agent, and the notification behind it for a needs-you row. */
export interface StripGroupRow {
  readonly agent: StripAgent;
  /** Set on a cold task's needs-you row, whose click is the notification's activation. */
  readonly notification: MergedNotificationRow | null;
  /**
   * The waiting prompt of a named agent's row. Opening the agent goes through
   * its activation, which lands on the pending card.
   */
  readonly prompt: MergedNotificationRow | null;
}

/** The chevron's state and its toggle, on a warm task with agents. */
export interface StripTaskDisclosure {
  readonly expanded: boolean;
  /** Whether the chevron and the rows ease; a keyboard toggle does not. */
  readonly animate: boolean;
  readonly toggle: (viaPointer: boolean) => void;
}

/**
 * What the rows drawn under a task already say, which its own row then leaves
 * out: marks show on the bot rows alone.
 */
export interface StripGroupSays {
  /** How many of the task's counted waiting conversations a drawn row stands for. */
  readonly needsYou: number;
  /** A drawn row says Needs you, which answers a task's uncounted flag. */
  readonly needsYouSaid: boolean;
  /** The drawn rows, whose failures the task's own reading leaves to them. */
  readonly failed: DrawnFailures;
  /** Every working agent of the task has a drawn row, which says what it is doing. */
  readonly working: boolean;
}

const SAYS_NOTHING: StripGroupSays = {
  needsYou: 0,
  needsYouSaid: false,
  failed: NO_DRAWN_FAILURES,
  working: false,
};

/**
 * The failures `rows` show, for the task's own failure reading to leave out:
 * a drawn row that shows none leaves its chat's failure to the task.
 */
export function failuresDrawnIn(
  rows: ReadonlyArray<StripGroupRow>,
): DrawnFailures {
  return {
    chats: new Set(
      rows.flatMap((row) => (row.agent.marks.failed ? [row.agent.id] : [])),
    ),
    said: rows.some((row) => row.agent.marks.failed),
  };
}

/** What a task's row still says once the rows under it have spoken; `null` group says nothing. */
export function stripGroupSays(group: StripTaskGroup | null): StripGroupSays {
  return group?.says ?? SAYS_NOTHING;
}

/**
 * A task row's count less what the rows under it say. A flag, which counts
 * nothing, goes once any row says it.
 */
export function readingLeft<
  Reading extends { readonly count: number; readonly counted: boolean },
>(reading: Reading | null, said: number, flagSaid: boolean): Reading | null {
  if (reading === null) return null;
  if (!reading.counted) return flagSaid ? null : reading;
  if (said === 0) return reading;
  const count = reading.count - said;
  return count > 0 ? { ...reading, count } : null;
}

/** What the strip draws under one task's row. */
export interface StripTaskGroup {
  readonly tabId: string;
  readonly epicId: string;
  /** The row is the task in front, so a click opens in its own canvas. */
  readonly active: boolean;
  /** The rows drawn: five, then all of them once "Show N more" is taken. */
  readonly rows: ReadonlyArray<StripGroupRow>;
  /** How many rows "Show N more" would add. */
  readonly more: number;
  readonly showAll: () => void;
  /** `null` for a task that cannot expand: a cold one, or one in a list that keeps every task open. */
  readonly disclosure: StripTaskDisclosure | null;
  /**
   * The prompts an expanded Needs you task's own second line still names: those
   * no drawn row stands for, `[]` when its waiting agents below say them all.
   * `null` when the line names them all: collapsed, or no waiting agent drawn.
   */
  readonly undrawnNeedsYou: ReadonlyArray<NeedsYouItem> | null;
  readonly says: StripGroupSays;
}

/**
 * The row that stands for a prompt's chat: the chat's own, or for a worker's
 * prompt its bot's or thread's. `null` for a prompt that names no chat.
 */
function promptRowId(epicId: string | null, item: NeedsYouItem): string | null {
  const chatId = needsYouItemChatId(item);
  if (chatId === null || epicId === null) return chatId;
  return workerOwnerForTask(epicId, chatId);
}

/** The task row's DOM id, which its group is labelled by. */
export function stripTaskRowId(tabId: string): string {
  return `side-tab-row-${tabId}`;
}

/** The group's DOM id, which the task row's `aria-controls` names. */
export function stripAgentGroupId(tabId: string): string {
  return `side-tab-agents-${tabId}`;
}

/**
 * What the strip nests under `tab`'s row, or `null` for nothing.
 *
 * A warm task nests its named agents and can expand: expanded shows them all,
 * collapsed only those waiting on the person. Either way it also nests each
 * prompt of the task that no waiting agent accounts for, so a prompt is never
 * left without a row. A cold task has no names, so it nests its needs-you rows
 * alone and cannot expand. A task in the Activity view's Needs you section
 * (`row`) names its requests on its own second line, so it nests none: expanded
 * it shows all its agents, waiting ones first, and collapsed nothing; the line
 * then names only the requests no drawn agent says itself. Under the layout
 * editor's sample scene no task nests anything, and neither does any task
 * until the person chooses to list bots and threads ({@link useBotsUnderTasks}).
 *
 * `fold` is whether the person folds a task's agents away: the strip's rows
 * carry a chevron for it. A list whose rows have none (`"never"`, the desktop
 * task list) shows every warm task's agents.
 */
export function useStripTaskGroup(
  tab: HeaderTab | null,
  active: boolean,
  row: StripTaskRow | null,
  fold: "chevron" | "never",
): StripTaskGroup | null {
  const room = useLiveAgentsInStrip();
  const chosen = useBotsUnderTasks();
  const listed = room && chosen;
  const sample = useSampleScene();
  // Off, the chats of the task are not read at all.
  const epicId = listed && tab?.kind === "epic" ? tab.epicId : null;
  const { warm, agents, unlistedWork } = useStripTaskAgents(epicId);
  const needsYou = useStripTaskNeedsYou(epicId);
  const folds = fold === "chevron";
  const [expandedChoice, setExpanded] = useStripTaskExpanded(
    folds ? epicId : null,
    active,
  );
  const [viaPointer, setViaPointer] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const motionEnabled = useMotionEnabled();
  const namedOnRow = row?.section === "needs-you";
  const expandable = warm && agents.length > 0;
  const expanded = expandable && (expandedChoice || !folds);
  const animate = viaPointer && motionEnabled;
  const rows = useMemo((): ReadonlyArray<StripGroupRow> => {
    const promptTitleKind = (item: NeedsYouItem): ChatTitleKind => {
      const chatId = needsYouItemChatId(item);
      return epicId === null || chatId === null
        ? "chat"
        : chatTitleKindForTask(epicId, chatId);
    };
    const promptRow = (item: NeedsYouItem): StripGroupRow => ({
      agent: {
        id: item.row.feedId,
        openId: item.row.feedId,
        title: item.agentTitle,
        titleKind: promptTitleKind(item),
        status: "waiting",
        marks: { activity: "idle", needsYou: item.reason, failed: false },
        since: item.createdAt,
        // Named from its prompt alone: no chat flag is read for a cold task.
        unread: false,
      },
      notification: item.row,
      prompt: null,
    });
    if (!warm) return namedOnRow ? [] : needsYou.map(promptRow);
    const promptsOfRow = new Map<string, NeedsYouItem[]>();
    for (const item of needsYou) {
      const rowId = promptRowId(epicId, item);
      if (rowId === null) continue;
      const held = promptsOfRow.get(rowId);
      if (held === undefined) promptsOfRow.set(rowId, [item]);
      else held.push(item);
    }
    // The prompt behind the state the row says: a waiting row's time is its
    // prompt's, that of the chat it waits on first when two were filed together.
    const promptOf = (agent: StripAgent): MergedNotificationRow | null => {
      const asked = (promptsOfRow.get(agent.id) ?? []).filter(
        (item) => item.createdAt === agent.since,
      );
      const own = asked.find(
        (item) => needsYouItemChatId(item) === agent.openId,
      );
      return (own ?? asked.at(0))?.row ?? null;
    };
    const agentRow = (agent: StripAgent): StripGroupRow => ({
      agent,
      notification: null,
      prompt: agent.status === "waiting" ? promptOf(agent) : null,
    });
    // `agents` is in the strip's order, waiting ones first.
    if (namedOnRow) return expanded ? agents.map(agentRow) : [];
    const waiting = agents.filter((a) => a.status === "waiting");
    const waitingIds = new Set(waiting.map((a) => a.id));
    // Every prompt of a task with a row shows under it: one no waiting agent
    // above accounts for nests as a needs-you row, as a cold task's does.
    const unmatched = needsYou.filter((item) => {
      const chatId = promptRowId(epicId, item);
      return chatId === null || !waitingIds.has(chatId);
    });
    return [
      ...waiting.map(agentRow),
      ...unmatched.map(promptRow),
      ...(expanded ? agents.filter((a) => a.status !== "waiting") : []).map(
        agentRow,
      ),
    ];
  }, [warm, namedOnRow, expanded, agents, needsYou, epicId]);
  const shown = useMemo(
    () => (showAll ? rows : rows.slice(0, STRIP_AGENT_VISIBLE_MAX)),
    [showAll, rows],
  );
  // The line goes only for prompts whose waiting agent is drawn below.
  const undrawnNeedsYou = useMemo(() => {
    if (!namedOnRow) return null;
    const drawn = new Set(
      shown.flatMap((r) => (r.agent.status === "waiting" ? [r.agent.id] : [])),
    );
    if (drawn.size === 0) return null;
    return needsYou.filter((item) => {
      const chatId = promptRowId(epicId, item);
      return chatId === null || !drawn.has(chatId);
    });
  }, [namedOnRow, shown, needsYou, epicId]);
  // The chats the drawn rows are of, a request's own row by the chat it names.
  const drawn = useMemo(() => {
    const requests = new Map(needsYou.map((item) => [item.row.feedId, item]));
    const chats = new Set<string>();
    let unchatted = 0;
    for (const r of shown) {
      const request =
        r.notification === null ? undefined : requests.get(r.agent.id);
      if (request === undefined) chats.add(r.agent.id);
      else {
        const chatId = needsYouItemChatId(request);
        if (chatId === null) unchatted += 1;
        else chats.add(chatId);
      }
    }
    return { chats, unchatted };
  }, [shown, needsYou]);
  const saidNeedsYou = useTaskNeedsYouSaid(
    epicId,
    drawn.chats,
    drawn.unchatted,
  );
  const says = useMemo((): StripGroupSays => {
    return {
      needsYou: saidNeedsYou,
      needsYouSaid: shown.some((r) => r.agent.marks.needsYou !== null),
      failed: failuresDrawnIn(shown),
      working:
        expanded &&
        !unlistedWork &&
        rows
          .slice(shown.length)
          .every((r) => r.agent.marks.activity === "idle"),
    };
  }, [shown, rows, saidNeedsYou, expanded, unlistedWork]);
  return useMemo((): StripTaskGroup | null => {
    if (tab === null || epicId === null || sample) return null;
    const showAllRows = (): void => {
      setShowAll(true);
    };
    if (rows.length === 0 && !expandable) return null;
    return {
      tabId: tab.id,
      epicId,
      active,
      rows: shown,
      more: rows.length - shown.length,
      showAll: showAllRows,
      undrawnNeedsYou,
      says,
      disclosure:
        expandable && folds
          ? {
              expanded,
              animate,
              toggle: (pointer) => {
                setViaPointer(pointer);
                setExpanded(!expanded);
              },
            }
          : null,
    };
  }, [
    tab,
    sample,
    epicId,
    active,
    rows,
    shown,
    undrawnNeedsYou,
    says,
    expandable,
    folds,
    expanded,
    animate,
    setExpanded,
  ]);
}
