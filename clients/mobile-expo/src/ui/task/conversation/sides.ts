import type { AgentConversationSides } from "@/components/agent-conversation/agent-conversation-rows";
import { chatTitleKindIn } from "@/lib/bots-in-tasks/task-chat-census";
import { exchangePeers } from "../../chat/task-people";
import type { TaskLive } from "../live";

/** Ids that name two chats: a fork keeps its source's id under another owner. */
function sharedIds(live: TaskLive): ReadonlySet<string> {
  const owners = new Map<string, string>();
  const twice = new Set<string>();
  const add = (chatId: string, owner: string) => {
    const held = owners.get(chatId);
    if (held === undefined) owners.set(chatId, owner);
    else if (held !== owner) twice.add(chatId);
  };
  for (const { id, userId } of live.rows) if (userId !== null) add(id, userId);
  for (const { identity } of live.cloudChats)
    add(identity.chatId, identity.ownerUserId);
  return twice;
}

/**
 * The chats that stand for `chat` when it talks with `other`: a bot with the
 * threads listed under it, unless `other` is one of its own; any other chat
 * alone. Two bots so have one conversation that holds their threads too.
 */
function sideOf(
  live: TaskLive,
  twice: ReadonlySet<string>,
  chat: string,
  other: string,
): readonly string[] {
  if (chatTitleKindIn(live.census, chat) !== "bot" || twice.has(chat))
    return [chat];
  const threads = exchangePeers(live.census, other)
    .filter(([id, peer]) => peer === chat && id !== chat && !twice.has(id))
    .map(([id]) => id);
  return [chat, ...threads];
}

/** Both sides as text that is equal while the sides are. */
export function sidesKey(live: TaskLive, from: string, to: string): string {
  const twice = sharedIds(live);
  return JSON.stringify([
    sideOf(live, twice, from, to),
    sideOf(live, twice, to, from),
  ]);
}

export function readSides(key: string): AgentConversationSides {
  const [a, b]: string[][] = JSON.parse(key);
  return { a: new Set(a), b: new Set(b) };
}
