import { grantedRole } from "@traycer/protocol/common/permission-role";
import type { ChatSearchMessageMatch } from "@traycer/protocol/host/chat-search/schemas";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import type { CloudChatSummaryV14 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import {
  matchesAttention,
  type AttentionFilter,
  type AttentionItem,
  type AttentionTone,
} from "@/components/task-bots/task-panel/task-attention";
import { taskAttention } from "@/components/task-bots/task-panel/task-attention-items";
import {
  archivedTaskBots,
  summarizeTaskBots,
  taskAgentsOutsideBots,
  taskBotAgents,
  writtenThreadsOnly,
  type ArchivedTaskBot,
  type TaskAgentRow,
  type TaskBotActivity,
  type TaskBotSummary,
  type TaskChatRow,
  type TaskThreadSummary,
} from "@/components/task-bots/task-panel/task-bots-model";
import {
  inMyThreads,
  needsYouAsk,
  newestStartedFirst,
  panelTimeLabel,
} from "@/components/task-bots/task-panel/task-thread-state";
import {
  taskSearchIndex,
  taskSearchResults,
  type TaskSearchResult,
  type TaskSearchSubject,
} from "@/components/task-bots/task-panel/task-bots-search-model";
import {
  chatOnHostKey,
  teammateTaskBots,
  teammateThreadRows,
  teammateThreadsOfOwnBots,
  type TeammateTaskBot,
} from "@/components/task-bots/task-panel/teammate-task-chats";
import { threadDisplayRows } from "@/components/task-bots/task-panel/thread-display-rows";
import {
  inBotOrder,
  ownBotRankKey,
  teammateBotRankKey,
  type BotRank,
} from "@/lib/bots-in-tasks/bot-order";
import { chatPowers, type ChatPowers } from "@/lib/bots-in-tasks/chat-powers";
import {
  awaitsParentKind,
  censusOf,
  classifiableChat,
  classifyTaskChat,
  type TaskChatCensus,
} from "@/lib/bots-in-tasks/classify-task-chat";
import { isUnlabelledCloudChat } from "@/lib/bots-in-tasks/unlabelled-cloud-chat";
import { TEAM_COMPUTER_LABEL } from "@/lib/chats/locked-row-copy";
import { cloudChatRowKey } from "@/lib/chats/unified-chat-list";
import { displayTitle } from "@/lib/display-title";
import { hostRunsOlderTraycer } from "@/lib/host/older-host";
import { chatFailureKey } from "@/stores/notifications/notification-indicator-state";
import type { Place, Places, TaskLive } from "./live";
import { onTeamComputer, opensLive } from "./published/where";

/**
 * One chat as a list draws it. Every field is a plain value or a row the feed
 * keeps, so `keepLines` can tell an unchanged line and the list skips it.
 */
export interface ChatLine {
  readonly type: "chat";
  readonly key: string;
  readonly id: string;
  readonly hostId: string | null;
  readonly ownerId: string | null;
  readonly role: "bot" | "thread" | "agent";
  readonly title: string;
  readonly depth: number;
  readonly appearance: ChatAppearance | null;
  /** The agent program a worker runs on, by its mark's name. */
  readonly harness: string | null;
  /** Null until the cloud has the chat, which is when it can be shared. */
  readonly sharing: "private" | "task" | null;
  /** The bot whose mascot a thread wears. */
  readonly mascotId: string;
  readonly activity: TaskBotActivity;
  /** What it asks of the person, or null. */
  readonly asks: string | null;
  readonly failed: boolean;
  readonly unread: boolean;
  readonly time: string;
  /** The computer that keeps it, where that is not the one serving the task. */
  readonly place: string | null;
  /** Why nothing there can answer now, or null. */
  readonly away: Place["away"];
  /** The bot a thread or worker belongs to, where the list does not show it. */
  readonly under: string | null;
  readonly archived: boolean;
  /** Restore brings this many archived threads back. */
  readonly archivedThreads: number;
  /** The person owns it and may edit the task. */
  readonly manageable: boolean;
  /** Its computer is still taking it over, so it cannot be opened yet. */
  readonly moving: boolean;
  /** Its bot is private, and it with it. */
  readonly underPrivate: boolean;
  /** Only Traycer cloud lists it: a teammate's, or a team computer's. */
  readonly teammate: boolean;
  /** It opens read-only, from the last copy its owner published. */
  readonly locked: boolean;
  /** Why it takes no message, or does not open at all. */
  readonly powers: ChatPowers;
  /** Its computer has not yet said whether it is a bot or a thread. */
  readonly unlabelled: boolean;
  /** The place a saved order gives a bot; null for every other chat. */
  readonly rankKey: string | null;
  /** Its messages with the words searched for, or null. */
  readonly found: ChatSearchMessageMatch | null;
}
export interface HeadingLine {
  readonly type: "heading";
  readonly key: string;
  readonly title: string;
  readonly count: number | null;
}
export type Line = ChatLine | HeadingLine;

export interface ListView {
  readonly attention: AttentionFilter;
  readonly threads: "mine" | "all";
  readonly archived: boolean;
}
export const DEFAULT_VIEW: ListView = {
  attention: [],
  threads: "mine",
  archived: false,
};
/** How many choices are off their default, as the filter button's badge. */
export function changedChoices(view: ListView): number {
  return (
    view.attention.length +
    Number(view.threads !== DEFAULT_VIEW.threads) +
    Number(view.archived)
  );
}

/** Whether any choice of the filter would change what a list shows. */
export function filterable({
  bots,
  counts,
  live,
  teammates,
  threadsOfOwnBots,
  viewerId,
}: TaskModel): boolean {
  return (
    Object.values(counts).some((count) => count > 0) ||
    live.rows.some(({ archivedAt }) => archivedAt !== null) ||
    threadsOfOwnBots.size > 0 ||
    teammates.some(({ threads }) => threads.length > 0) ||
    bots.some(({ threads }) =>
      threads.some((thread) => !inMyThreads(thread, viewerId)),
    )
  );
}

/** What all three lists share, worked out once for each state of the feed. */
export interface TaskModel {
  readonly taskId: string;
  readonly live: TaskLive;
  readonly viewerId: string | null;
  readonly places: Places;
  readonly now: number;
  readonly census: TaskChatCensus;
  readonly bots: readonly TaskBotSummary[];
  readonly teammates: readonly TeammateTaskBot[];
  readonly threadsOfOwnBots: ReadonlyMap<
    string,
    readonly CloudChatSummaryV14[]
  >;
  /** The person's own chats as the cloud lists them, by chat id. */
  readonly shared: ReadonlyMap<string, CloudChatSummaryV14>;
  readonly attention: ReadonlyMap<string, AttentionItem>;
  readonly counts: Readonly<Record<AttentionTone, number>>;
  readonly editable: boolean;
}

export function taskModel(input: {
  readonly taskId: string;
  readonly live: TaskLive;
  readonly viewerId: string | null;
  readonly places: Places;
  readonly now: number;
}): TaskModel {
  const { live, taskId } = input;
  const census = censusOf({
    chatIds: live.rows.map((chat) => chat.id),
    uncheckedChatIds: live.uncheckedChatIds,
  });
  const recorded = new Set(
    live.rows.flatMap(({ id, userId, hostId }) => [
      ...(userId === null
        ? []
        : [cloudChatRowKey({ taskId, ownerUserId: userId, chatId: id })]),
      ...(hostId === null ? [] : [chatOnHostKey(hostId, id)]),
    ]),
  );
  const attention = new Map<string, AttentionItem>();
  const counts = { "needs-you": 0, failed: 0, unread: 0 };
  for (const item of taskAttention({
    chats: live.rows,
    needsYou: live.needsYou,
    failures: live.failures,
    unread: live.unreadReplies,
    artifacts: [],
  })) {
    attention.set(item.id, item);
    counts[item.tone]++;
  }
  return {
    ...input,
    census,
    bots: writtenThreadsOnly(
      summarizeTaskBots({
        chats: live.rows,
        census,
        activity: live.activity,
        needsYou: live.needsYou,
        failures: live.failures,
      }),
    ),
    teammates: teammateTaskBots(live.cloudChats, recorded),
    threadsOfOwnBots: teammateThreadsOfOwnBots(live.cloudChats, recorded),
    shared: new Map(
      live.cloudChats
        .filter((chat) => chat.isOwnedByViewer)
        .map((chat) => [chat.identity.chatId, chat]),
    ),
    attention,
    counts,
    editable: grantedRole(live.role) !== null,
  };
}

/** A thread deeper than this is drawn at this level, as the phone's list does. */
const THREAD_LEVELS = 2;

export function botLines(model: TaskModel, view: ListView): readonly Line[] {
  const filtered = view.attention.length > 0;
  const matches = (id: string) =>
    matchesAttention(model.attention.get(id), view.attention);
  const blocks: { rank: BotRank; lines: ChatLine[] }[] = [];
  for (const bot of model.bots) {
    const listed = newestStartedFirst(bot.threads).filter((thread) =>
      filtered
        ? matches(thread.chat.id)
        : view.threads === "all" ||
          inMyThreads(thread, model.viewerId) ||
          model.attention.has(thread.chat.id),
    );
    if (filtered && !listed.length && !matches(bot.chat.id)) continue;
    const showArchived = view.archived && !filtered;
    blocks.push({
      rank: {
        rankKey: ownBotRankKey(bot.chat.id),
        createdAt: bot.chat.createdAt,
      },
      lines: [
        botLine(model, bot, showArchived ? bot.archivedThreads.length : 0),
        ...threadDisplayRows(listed).map((row) =>
          threadLine(model, row.thread, {
            depth: Math.min(row.depth, THREAD_LEVELS),
            under: null,
          }),
        ),
        ...(filtered
          ? []
          : cloudThreads(
              model,
              view,
              model.threadsOfOwnBots.get(bot.chat.id) ?? [],
            )),
        ...(showArchived
          ? bot.archivedThreads.map((thread) =>
              archivedLine(model, thread, "thread", 1),
            )
          : []),
      ],
    });
  }
  if (!filtered)
    for (const bot of model.teammates)
      blocks.push({
        rank: {
          rankKey: teammateBotRankKey(bot.chat.identity.chatId),
          createdAt: bot.chat.createdAt,
        },
        lines: [
          cloudLine(model, bot.chat, "bot", 0),
          ...cloudThreads(model, view, bot.threads),
        ],
      });
  const lines: Line[] = inBotOrder(
    blocks,
    (block) => block.rank,
    model.live.botOrder,
  ).flatMap((block) => block.lines);
  if (filtered) {
    const drawn = new Set(lines.map((line) => line.key));
    for (const item of model.attention.values()) {
      if (!matches(item.id) || drawn.has(item.id)) continue;
      const chat = model.live.rows.find((row) => row.id === item.id);
      if (chat) lines.push(looseLine(model, chat));
    }
    return lines;
  }
  if (view.archived) {
    const archived = archivedTaskBots({
      chats: model.live.rows,
      uncheckedChatIds: model.live.uncheckedChatIds,
    });
    lines.push({
      type: "heading",
      key: "archived",
      title: "Archived",
      count: archived.length,
    });
    for (const bot of archived) {
      lines.push(archivedBotLine(model, bot));
      for (const thread of bot.threads)
        lines.push(archivedLine(model, thread, "thread", 1));
    }
  }
  return lines;
}

export function threadLines(model: TaskModel, view: ListView): readonly Line[] {
  const filtered = view.attention.length > 0;
  const lines: Line[] = model.bots
    .flatMap((bot) => bot.threads.map((thread) => ({ bot, thread })))
    .filter(({ thread }) =>
      filtered
        ? matchesAttention(model.attention.get(thread.chat.id), view.attention)
        : view.threads === "all" ||
          inMyThreads(thread, model.viewerId) ||
          model.attention.has(thread.chat.id),
    )
    .sort((a, b) => b.thread.chat.updatedAt - a.thread.chat.updatedAt)
    .map(({ bot, thread }) =>
      threadLine(model, thread, {
        depth: 0,
        under: displayTitle(bot.chat.title, "bot"),
      }),
    );
  if (filtered) return lines;
  const theirs = [
    ...model.teammates.flatMap((bot) => bot.threads),
    ...[...model.threadsOfOwnBots.values()].flat(),
  ];
  lines.push(
    ...theirs
      .filter((thread) => view.threads === "all" || thread.isOwnedByViewer)
      .map((thread) => cloudLine(model, thread, "thread", 0)),
  );
  if (view.archived) {
    const archived = [
      ...model.bots.flatMap((bot) => bot.archivedThreads),
      ...archivedTaskBots({
        chats: model.live.rows,
        uncheckedChatIds: model.live.uncheckedChatIds,
      }).flatMap((bot) => bot.threads),
    ].sort((a, b) => (b.archivedAt ?? 0) - (a.archivedAt ?? 0));
    lines.push(
      {
        type: "heading",
        key: "archived",
        title: "Archived",
        count: archived.length,
      },
      ...archived.map((thread) => archivedLine(model, thread, "thread", 0)),
    );
  }
  return lines;
}

export function workerLines(model: TaskModel, view: ListView): readonly Line[] {
  const { live } = model;
  const input = {
    chats: live.rows,
    uncheckedChatIds: live.uncheckedChatIds,
    activity: live.activity,
    needsYou: live.needsYou,
    failures: live.failures,
  };
  const filtered = view.attention.length > 0;
  const placed = taskBotAgents({ ...input, bots: model.bots });
  const listed = (agents: readonly TaskAgentRow[]) =>
    filtered
      ? agents.filter((agent) =>
          matchesAttention(model.attention.get(agent.chat.id), view.attention),
        )
      : agents;
  const order = new Map(
    botLines(model, DEFAULT_VIEW).map((line, index) => [line.key, index]),
  );
  const lines: Line[] = [];
  for (const group of [...placed].sort(
    (a, b) => (order.get(a.bot.id) ?? 0) - (order.get(b.bot.id) ?? 0),
  )) {
    const agents = listed(group.agents);
    if (!agents.length) continue;
    lines.push({
      type: "heading",
      key: "bot:" + group.bot.id,
      title: displayTitle(group.bot.title, "bot"),
      count: null,
    });
    for (const agent of agents)
      lines.push(workerLine(model, agent, filtered ? 0 : agent.depth));
  }
  const outside = listed(taskAgentsOutsideBots({ ...input, placed }));
  if (outside.length) {
    if (lines.length)
      lines.push({
        type: "heading",
        key: "outside",
        title: "Not under a bot",
        count: null,
      });
    for (const agent of outside) lines.push(workerLine(model, agent, 0));
  }
  if (view.archived && !filtered) {
    const archived = live.rows
      .filter(
        (chat) =>
          chat.archivedAt !== null &&
          classifyTaskChat(classifiableChat(chat), model.census) === "agent",
      )
      .sort((a, b) => (b.archivedAt ?? 0) - (a.archivedAt ?? 0));
    lines.push(
      {
        type: "heading",
        key: "archived",
        title: "Archived",
        count: archived.length,
      },
      ...archived.map((chat) => archivedLine(model, chat, "agent", 0)),
    );
  }
  return lines;
}

/**
 * The list a search draws: bots and threads by title and by the messages
 * found in them, workers by name.
 */
export function searchLines(
  model: TaskModel,
  section: "bots" | "threads" | "chats",
  view: ListView,
): (
  query: string,
  messages: readonly ChatSearchMessageMatch[],
) => readonly Line[] {
  if (section === "chats") {
    const workers = workerLines(model, { ...view, attention: [] }).filter(
      (line) => line.type === "chat",
    );
    return (query) => {
      const words = query.trim().toLowerCase();
      return workers.filter((line) => line.title.toLowerCase().includes(words));
    };
  }
  const index = taskSearchIndex({
    chats: model.live.rows,
    uncheckedChatIds: model.live.uncheckedChatIds,
    bots: model.bots,
    teammates: model.teammates,
    threadsOfOwnBots: model.threadsOfOwnBots,
    showArchived: view.archived,
  });
  const byBot = new Map(model.bots.map((bot) => [bot.chat.id, bot]));
  const lineOf = (subject: TaskSearchSubject): ChatLine | null => {
    switch (subject.kind) {
      case "bot": {
        const bot = byBot.get(subject.chat.id);
        return bot === undefined ? null : botLine(model, bot, 0);
      }
      case "thread": {
        const thread = byBot
          .get(subject.bot.id)
          ?.threads.find((item) => item.chat.id === subject.chat.id);
        return thread === undefined
          ? null
          : threadLine(model, thread, {
              depth: 0,
              under: displayTitle(subject.bot.title, "bot"),
            });
      }
      case "teammate-bot":
        return cloudLine(model, subject.chat, "bot", 0);
      case "teammate-thread":
        return cloudLine(model, subject.chat, "thread", 0);
      case "other": {
        const chat = model.live.rows.find((row) => row.id === subject.chatId);
        if (chat === undefined) return null;
        return chat.archivedAt === null
          ? looseLine(model, chat)
          : archivedLine(
              model,
              chat,
              subject.titleKind === "thread" ? "thread" : "bot",
              0,
            );
      }
      case "agent":
        return null;
    }
  };
  const drawn = (results: readonly TaskSearchResult[]): ChatLine[] =>
    results.flatMap(({ subject, message }) => {
      const line = lineOf(subject);
      return line === null || (section === "threads" && line.role !== "thread")
        ? []
        : [{ ...line, found: message?.match ?? null }];
    });
  return (query, messages) => {
    const { inBots, other } = taskSearchResults(index, {
      query,
      ownWords: messages,
    });
    const rest = drawn(other);
    return rest.length === 0
      ? drawn(inBots)
      : [
          ...drawn(inBots),
          {
            type: "heading",
            key: "other",
            title: "Other bots and threads in this task",
            count: null,
          },
          ...rest,
        ];
  };
}

/** `next` with every line that did not change replaced by the one drawn before. */
export function keepLines(
  previous: readonly Line[],
  next: readonly Line[],
): readonly Line[] {
  const held = new Map(previous.map((line) => [line.key, line]));
  const kept = next.map((line) => {
    const before = held.get(line.key);
    return before && sameLine(before, line) ? before : line;
  });
  return kept.length === previous.length &&
    kept.every((line, index) => line === previous[index])
    ? previous
    : kept;
}
function sameLine(left: Line, right: Line): boolean {
  const a = Object.entries(left);
  const b = new Map(Object.entries(right));
  return a.length === b.size && a.every(([key, value]) => b.get(key) === value);
}

function harnessOf(live: TaskLive, chatId: string): string | null {
  const { byId } = live.census.chats;
  if (!Object.hasOwn(byId, chatId)) return null;
  const chat = byId[chatId];
  return chat.listedHarnessId ?? chat.runSettingsSummary ?? null;
}

/** The task's computer says which chats its update has not reached. */
function powersOf({ live }: TaskModel, chat: TaskChatRow): ChatPowers {
  const { id: chatId, hostId } = chat;
  const lane = live.sessionHostId;
  return chatPowers(
    {
      chatId,
      hostId,
      record: {
        chatId,
        ownerUserId: chat.userId,
        chatKind: chat.chatKind,
        threadOf: chat.threadOf,
      },
    },
    { laneHostId: lane, result: live.census.chatMigration.result },
    {
      createdHere: false,
      hostRunsOlder: hostId !== null && hostRunsOlderTraycer(hostId),
      laneHostRunsOlder: hostRunsOlderTraycer(lane),
    },
  );
}

function ownFields(
  model: TaskModel,
  chat: TaskChatRow,
): Omit<
  ChatLine,
  "role" | "title" | "depth" | "activity" | "asks" | "failed" | "under"
> {
  const place =
    chat.hostId === null || chat.hostId === model.live.sessionHostId
      ? null
      : (model.places.get(chat.hostId) ?? null);
  const unread =
    chat.hostId !== null &&
    model.live.unreadReplies.get(chatFailureKey(chat.hostId, chat.id)) === true;
  return {
    type: "chat",
    key: chat.id,
    id: chat.id,
    hostId: chat.hostId,
    ownerId: chat.userId,
    appearance: chat.appearance ?? null,
    harness: harnessOf(model.live, chat.id),
    sharing: model.shared.get(chat.id)?.visibility ?? null,
    mascotId: chat.threadOf ?? chat.id,
    unread,
    time: panelTimeLabel(chat.updatedAt, model.now),
    place: place?.name ?? null,
    away: place?.away ?? null,
    archived: chat.archivedAt !== null,
    archivedThreads: 0,
    manageable: chat.ownedByViewer && model.editable && !chat.pendingMove,
    moving: chat.pendingMove,
    underPrivate:
      chat.threadOf !== null &&
      model.shared.get(chat.threadOf)?.visibility === "private",
    teammate: false,
    locked: false,
    powers: powersOf(model, chat),
    unlabelled: false,
    rankKey: null,
    found: null,
  };
}

function botLine(
  model: TaskModel,
  bot: TaskBotSummary,
  archivedThreads: number,
): ChatLine {
  return {
    ...ownFields(model, bot.chat),
    role: "bot",
    title: displayTitle(bot.chat.title, "bot"),
    depth: 0,
    activity: bot.state.activity,
    asks: bot.state.needsYou && needsYouAsk(bot.state.needsYou),
    failed: bot.state.failed,
    under: null,
    archivedThreads,
    rankKey: ownBotRankKey(bot.chat.id),
  };
}

function threadLine(
  model: TaskModel,
  thread: TaskThreadSummary,
  place: { readonly depth: number; readonly under: string | null },
): ChatLine {
  return {
    ...ownFields(model, thread.chat),
    role: "thread",
    title: displayTitle(thread.chat.title, "thread"),
    activity: thread.activity,
    asks: thread.needsYou && needsYouAsk(thread.needsYou),
    failed: thread.failed,
    ...place,
  };
}

function workerLine(
  model: TaskModel,
  agent: TaskAgentRow,
  depth: number,
): ChatLine {
  const { activity } = model.live;
  return {
    ...ownFields(model, agent.chat),
    role: "agent",
    title: displayTitle(agent.chat.title, "agent"),
    depth: Math.min(depth, THREAD_LEVELS),
    activity: activity.turn.has(agent.chat.id)
      ? "working"
      : activity.working.has(agent.chat.id)
        ? "waiting"
        : "idle",
    asks:
      agent.state.kind === "needs-you" ? needsYouAsk(agent.state.reason) : null,
    failed: agent.state.kind === "failed",
    under: null,
  };
}

/** A chat with attention that no bot lists: a worker, or a chat of an artifact. */
function looseLine(model: TaskModel, chat: TaskChatRow): ChatLine {
  const role = classifyTaskChat(classifiableChat(chat), model.census);
  const kind = role === "artifact-chat" ? "agent" : role;
  const item = model.attention.get(chat.id);
  const reason = model.live.needsYou.get(chat.id);
  return {
    ...ownFields(model, chat),
    role: kind,
    title: displayTitle(
      chat.title,
      awaitsParentKind(classifiableChat(chat)) ? "chat" : kind,
    ),
    depth: 0,
    activity: model.live.activity.working.has(chat.id) ? "working" : "idle",
    asks: reason ? needsYouAsk(reason) : null,
    failed: item?.tone === "failed",
    under: null,
  };
}

function archivedLine(
  model: TaskModel,
  chat: TaskChatRow,
  role: ChatLine["role"],
  depth: number,
): ChatLine {
  return {
    ...ownFields(model, chat),
    key: "archived:" + chat.id,
    role,
    title: displayTitle(chat.title, role),
    depth,
    activity: "idle",
    asks: null,
    failed: false,
    unread: false,
    under: null,
  };
}
function archivedBotLine(model: TaskModel, bot: ArchivedTaskBot): ChatLine {
  return {
    ...archivedLine(model, bot.chat, "bot", 0),
    archivedThreads: bot.threads.length,
  };
}

function cloudThreads(
  model: TaskModel,
  view: ListView,
  threads: readonly CloudChatSummaryV14[],
): ChatLine[] {
  return teammateThreadRows(
    threads.filter(
      (thread) => view.threads === "all" || thread.isOwnedByViewer,
    ),
  ).map((row) =>
    cloudLine(model, row.thread, "thread", Math.min(row.depth, THREAD_LEVELS)),
  );
}

function cloudLine(
  model: TaskModel,
  chat: CloudChatSummaryV14,
  role: "bot" | "thread",
  depth: number,
): ChatLine {
  const { chatId, ownerUserId } = chat.identity;
  return {
    type: "chat",
    key: cloudChatRowKey(chat.identity),
    id: chatId,
    hostId: chat.ownerHostId,
    ownerId: ownerUserId,
    role,
    title: displayTitle(chat.title ?? "", role),
    depth,
    appearance: null,
    harness: null,
    sharing: null,
    mascotId: chat.threadOf ?? chatId,
    activity: "idle",
    asks: null,
    failed: false,
    unread: false,
    time: panelTimeLabel(chat.metadataUpdatedAt, model.now),
    place: onTeamComputer(chat) ? TEAM_COMPUTER_LABEL : null,
    away: null,
    under: null,
    archived: false,
    archivedThreads: 0,
    manageable: false,
    moving: false,
    underPrivate: false,
    teammate: true,
    locked: !opensLive(chat, model.places),
    powers: "full",
    unlabelled: isUnlabelledCloudChat(chat),
    rankKey: role === "bot" ? teammateBotRankKey(chatId) : null,
    found: null,
  };
}
