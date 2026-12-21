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
import type { TileChatOwner } from "@/components/courier/use-courier-chat";
import {
  threadTitleAddress,
  tileThreadBot,
  type ThreadTitleOwner,
} from "@/components/courier/thread-tile-chat";
import { useEpicStore } from "@/hooks/use-epic-store";
import type { TaskChatCensus } from "@/lib/bots-in-tasks";
import { taskChatCensus } from "@/lib/bots-in-tasks/task-chat-census";
import { readChatTitleOwner } from "@/lib/chats/chat-open-expectations";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

/**
 * The thread a header is drawn over, as its tile names it: the task, the
 * chat, the host the tab is bound to, whose chat the tile shows and the tile's
 * instance, which an unconfirmed open withholds.
 */
export interface ThreadHeaderTile {
  readonly taskId: string;
  readonly chatId: string;
  readonly sessionHostId: string;
  readonly owner: TileChatOwner;
  readonly instanceId: string;
}

/**
 * Where a thread was started, as its header names it: its bot, then each
 * thread from the bot's own down to the one it was started from.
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
 * The id of the bot whose path the header draws over the tile's thread, or
 * `null`. Checked cheapest first, so a thread started from its bot reads
 * nothing more: the thread was started from another thread; the task's chat
 * list has answered for this viewer, so no ancestor is missing only because
 * it has not arrived; the record is the tile's chat under a bot the header's
 * bot button opens ({@link tileThreadBot}); and the tile's session, where it
 * names an owner, names the record's.
 */
export function threadPathBotId(
  state: Pick<OpenEpicState, "chats" | "chatRecordListAuthoritative">,
  tile: ThreadHeaderTile,
  titleOwner: ThreadTitleOwner,
  sessionOwnerUserId: string | null,
): string | null {
  const chats = state.chats.byId;
  if (!Object.hasOwn(chats, tile.chatId)) return null;
  const thread = chats[tile.chatId];
  if ((thread.originThreadId ?? null) === null) return null;
  if (!state.chatRecordListAuthoritative) return null;
  const bot = tileThreadBot(state, tile, titleOwner);
  if (bot === null) return null;
  return thread.userId !== null &&
    sessionOwnerUserId !== null &&
    thread.userId !== sessionOwnerUserId
    ? null
    : bot.id;
}

/** {@link readThreadPath} as it changes, for the header's render. */
export function useThreadPath(
  tile: ThreadHeaderTile,
  titleOwner: ThreadTitleOwner,
  sessionOwnerUserId: string | null,
): ThreadPath | null {
  const botId = useEpicStore((s) =>
    threadPathBotId(s, tile, titleOwner, sessionOwnerUserId),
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
            threadId: tile.chatId,
          }),
    [botId, census, chats, starters, tile.chatId],
  );
}

/**
 * The path over the tile's thread as the task holds it now, the tile's
 * open-expectation read again: what a press checks before it opens anything.
 * `sessionOwnerUserId` is the owner the tile's session names at the press.
 */
export function readThreadPath(
  state: OpenEpicState,
  tile: ThreadHeaderTile,
  sessionOwnerUserId: string | null,
): ThreadPath | null {
  const titleOwner = readChatTitleOwner(
    threadTitleAddress(
      tile.taskId,
      tile.chatId,
      tile.sessionHostId,
      tile.owner,
    ),
    tile.instanceId,
    tile.owner.userId ?? undefined,
  );
  const botId = threadPathBotId(state, tile, titleOwner, sessionOwnerUserId);
  if (botId === null) return null;
  return threadPathOf({
    rows: taskChatRows(state.chats, state.chatRecordStarters),
    census: taskChatCensus(state),
    botId,
    threadId: tile.chatId,
  });
}

/** What the header row draws of a path. */
export interface ThreadPathRow {
  readonly bot: TaskChatRow;
  /** Its face alone: on a phone tile, beside "•••". */
  readonly botFaceOnly: boolean;
  /** The threads between the bot and the source, oldest first, behind "•••". */
  readonly folded: ReadonlyArray<TaskChatRow>;
  /** The thread this one was started from. */
  readonly source: TaskChatRow;
  /** Whether this thread is named in the row, or only to a screen reader. */
  readonly showsCurrent: boolean;
}

/**
 * The row for `path`, the same at every width: the bot, "•••" for every
 * thread between it and the source when there is one, the source, then this
 * thread. A phone tile shows the bot's face alone beside "•••", and leaves
 * this thread to its own bar when the bar names it the same.
 */
export function threadPathRow(
  path: ThreadPath,
  phone: { readonly onPhone: boolean; readonly namedInTileBar: boolean },
): ThreadPathRow {
  const folded = path.threads.slice(0, -1);
  return {
    bot: path.bot,
    botFaceOnly: phone.onPhone && folded.length > 0,
    folded,
    source: path.threads[path.threads.length - 1],
    showsCurrent: !(phone.onPhone && phone.namedInTileBar),
  };
}
