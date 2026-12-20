import { useMemo } from "react";
import { taskChatRows } from "@/components/task-bots/task-panel/use-task-bots";
import {
  threadPathCandidates,
  type TaskChatRow,
} from "@/components/task-bots/task-panel/task-bots-model";
import {
  BOT_PARENT,
  threadDisplayParents,
} from "@/components/task-bots/task-panel/thread-display-rows";
import type { ThreadStartTile } from "@/components/courier/thread-start-tile-context";
import {
  threadTitleAddress,
  tileHeadsThread,
  tileThreadBot,
  type ThreadTitleOwner,
} from "@/components/courier/thread-tile-chat";
import type { TaskChatCensus } from "@/lib/bots-in-tasks";
import { taskChatCensus } from "@/lib/bots-in-tasks/task-chat-census";
import {
  readChatTitleOwner,
  useChatTitleOwner,
  type ChatOpenAddress,
} from "@/lib/chats/chat-open-expectations";
import { useEpicStore } from "@/hooks/use-epic-store";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

/**
 * Where a thread was started, as its opening line names it: its bot, then
 * each thread from the bot's own down to the one it was started from.
 */
export interface ThreadPath {
  readonly bot: TaskChatRow;
  /** Never empty: a thread started from its bot has no path. */
  readonly threads: ReadonlyArray<TaskChatRow>;
}

/**
 * The path above the thread `threadId` of the bot `botId`, among `rows`: each
 * thread above it as the Bots list places one (`threadDisplayParents`), over
 * the threads a path can name (`threadPathCandidates`). A thread the list
 * cannot place, gone, another's or in a loop, ends the path at the one under
 * it. `null` when no thread is above it.
 */
export function threadPathOf(input: {
  readonly rows: ReadonlyArray<TaskChatRow>;
  readonly census: TaskChatCensus;
  readonly botId: string;
  readonly threadId: string;
}): ThreadPath | null {
  const { botId, threadId } = input;
  const candidates = threadPathCandidates({
    chats: input.rows,
    census: input.census,
    botId,
    threadId,
  });
  const at = candidates.findIndex((chat) => chat.id === threadId);
  const bot = input.rows.find((chat) => chat.id === botId);
  if (at === -1 || bot === undefined) return null;
  const parents = threadDisplayParents(candidates.map((chat) => ({ chat })));
  const threads: TaskChatRow[] = [];
  for (let up = parents[at]; up !== BOT_PARENT; up = parents[up]) {
    threads.push(candidates[up]);
  }
  return threads.length === 0 ? null : { bot, threads: threads.reverse() };
}

/**
 * The address the tile's open-expectation is read under, as the header reads
 * it; `null` when the tile does not head a thread.
 */
export function threadPathTitleAddress(
  taskId: string,
  chatId: string,
  tile: ThreadStartTile | null,
): ChatOpenAddress | null {
  return tile === null || !tileHeadsThread(tile)
    ? null
    : threadTitleAddress(taskId, chatId, tile.sessionHostId, tile.owner);
}

/**
 * The id of the bot whose path the tile's thread is drawn under: the bot the
 * header's bot button opens ({@link tileThreadBot}), for a tile that heads its
 * thread. `null` for any other tile.
 */
export function threadPathBotId(
  state: Pick<OpenEpicState, "chats">,
  chatId: string,
  tile: ThreadStartTile | null,
  titleOwner: ThreadTitleOwner,
): string | null {
  if (tile === null || !tileHeadsThread(tile)) return null;
  return (
    tileThreadBot(
      state,
      { chatId, sessionHostId: tile.sessionHostId, owner: tile.owner },
      titleOwner,
    )?.id ?? null
  );
}

/** The path of the tile's thread as the task holds it now, as a press reads it. */
export function readThreadPath(
  state: OpenEpicState,
  input: {
    readonly taskId: string;
    readonly chatId: string;
    readonly tile: ThreadStartTile;
  },
): ThreadPath | null {
  const { taskId, chatId, tile } = input;
  const titleOwner = readChatTitleOwner(
    threadPathTitleAddress(taskId, chatId, tile),
    tile.instanceId,
    tile.owner.userId ?? undefined,
  );
  const botId = threadPathBotId(state, chatId, tile, titleOwner);
  if (botId === null) return null;
  return threadPathOf({
    rows: taskChatRows(state.chats, state.chatRecordStarters),
    census: taskChatCensus(state),
    botId,
    threadId: chatId,
  });
}

/**
 * The path of the thread the tile shows ({@link readThreadPath}), as it
 * changes; `null` while `asked` is false, so a thread that cannot have one
 * reads nothing of the task's other chats.
 */
export function useThreadPath(input: {
  readonly taskId: string;
  readonly chatId: string;
  readonly tile: ThreadStartTile | null;
  /** Whether the opening line can name where the thread was started. */
  readonly asked: boolean;
}): ThreadPath | null {
  const { taskId, chatId } = input;
  const tile = input.asked ? input.tile : null;
  const titleOwner = useChatTitleOwner(
    threadPathTitleAddress(taskId, chatId, tile),
    tile?.instanceId ?? "",
    tile?.owner.userId ?? undefined,
  );
  const botId = useEpicStore((s) =>
    threadPathBotId(s, chatId, tile, titleOwner),
  );
  const chats = useEpicStore((s) => (botId === null ? null : s.chats));
  const starters = useEpicStore((s) =>
    botId === null ? null : s.chatRecordStarters,
  );
  const census = useEpicStore((s) =>
    botId === null ? null : taskChatCensus(s),
  );
  return useMemo(
    () =>
      botId === null || chats === null || starters === null || census === null
        ? null
        : threadPathOf({
            rows: taskChatRows(chats, starters),
            census,
            botId,
            threadId: chatId,
          }),
    [botId, census, chatId, chats, starters],
  );
}
