import { v4 as uuidv4 } from "uuid";
import type { DesktopJsonValue } from "@/lib/windows/types";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import { isRecord } from "@/lib/editor/prosemirror-json";
import { TILE_KIND_AGENT_CONVERSATION } from "../tile-kinds";
import type { AgentConversationTileRef } from "../types";
import type { TileSchema } from "./index";
import { readTileInstanceId } from "./instance-id";

/**
 * The tile id for the conversation between two chats of a task: the same
 * whichever of the two it is opened from, so a second open focuses the tab.
 * Prefixed so it never matches a chat tile, whose id is the bare chat id.
 */
export function agentConversationTileId(
  epicId: string,
  chatIds: readonly [string, string],
): string {
  const [first, second] = [...chatIds].sort();
  return `agent-conversation:${encodeURIComponent(epicId)}:${encodeURIComponent(first)}:${encodeURIComponent(second)}`;
}

export function makeAgentConversationTileRef(input: {
  readonly epicId: string;
  readonly fromChatId: string;
  readonly toChatId: string;
  readonly name: string;
}): AgentConversationTileRef {
  return {
    id: agentConversationTileId(input.epicId, [
      input.fromChatId,
      input.toChatId,
    ]),
    instanceId: uuidv4(),
    type: TILE_KIND_AGENT_CONVERSATION,
    name: input.name,
    hostId: UNKNOWN_HOST_PLACEHOLDER,
    epicId: input.epicId,
    fromChatId: input.fromChatId,
    toChatId: input.toChatId,
  };
}

function nonEmpty(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function parseAgentConversationTileRef(
  value: unknown,
): AgentConversationTileRef | null {
  if (!isRecord(value) || value.type !== TILE_KIND_AGENT_CONVERSATION) {
    return null;
  }
  const epicId = nonEmpty(value.epicId);
  const fromChatId = nonEmpty(value.fromChatId);
  const toChatId = nonEmpty(value.toChatId);
  if (epicId === null || fromChatId === null || toChatId === null) return null;
  return {
    id: agentConversationTileId(epicId, [fromChatId, toChatId]),
    instanceId: readTileInstanceId(value.instanceId),
    type: TILE_KIND_AGENT_CONVERSATION,
    name: typeof value.name === "string" ? value.name : "",
    hostId: UNKNOWN_HOST_PLACEHOLDER,
    epicId,
    fromChatId,
    toChatId,
  };
}

function serializeAgentConversationTileRef(
  ref: AgentConversationTileRef,
): DesktopJsonValue {
  return {
    id: ref.id,
    instanceId: ref.instanceId,
    type: ref.type,
    name: ref.name,
    hostId: ref.hostId,
    epicId: ref.epicId,
    fromChatId: ref.fromChatId,
    toChatId: ref.toChatId,
  };
}

export const agentConversationTileSchema: TileSchema<AgentConversationTileRef> =
  {
    parse: parseAgentConversationTileRef,
    serialize: serializeAgentConversationTileRef,
    isRecordBacked: false,
  };
