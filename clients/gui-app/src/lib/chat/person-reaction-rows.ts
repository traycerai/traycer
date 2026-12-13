import type { OpenMessage } from "@traycer/protocol/host/agent/gui/open-harness-wire";
import type {
  OpenChatQueuedItem,
  OpenChatQueuedPromptItem,
} from "@traycer/protocol/host/agent/gui/subscribe";
import {
  personReactionOfContent,
  type PersonReaction,
} from "@traycer/protocol/host/courier/person-reaction";
import type { ChatSyncMessage } from "@traycer/protocol/persistence/chat-sync/entries";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import type { ChatMessage as ChatMessageModel } from "@/stores/composer/chat-store";

/**
 * # A person's reaction row
 *
 * A person's reaction to one of a bot's messages is a row sent by a PERSON
 * (sender type `user`) whose payload is a typed message (`kind: "user"`)
 * holding exactly one `personReaction` node (`personReactionOfContent`). Such
 * a row is a mark under the bot's bubble it names, never a message.
 *
 * Not drawn, not counted, not a target; still a boundary. It is no bubble, no
 * queue row, no find hit, no placeholder or minimap target, no count of
 * messages and no message for the edit gate. But it is still a person's row
 * between two turns: whatever reads turn boundaries (the end of a new bot's
 * greeting, a background-event stretch, the pinned to-dos) reads it as one,
 * so the view withholds it only after its projection has read it
 * (`withholdPersonReactionRows`), and the row that ends a greeting still loads
 * when it is one.
 *
 * The rule is the same for every shape a row takes, so every place that
 * draws, counts or targets rows asks it through one of these. A row an agent
 * sent is never a person's reaction, whatever its content.
 */

/** A row of the live transcript model: its reaction, or `null`. */
export function personReactionOfRow(
  model: ChatMessageModel,
): PersonReaction | null {
  if (model.role !== "user" || model.structuredContent === null) return null;
  if (model.agentSenderInfo !== null) return null;
  return personReactionOfContent(model.structuredContent);
}

/** A record as the chat's stream carries it. */
export function isPersonReactionRecord(message: OpenMessage): boolean {
  return (
    message.role === "user" &&
    message.sender.type === "user" &&
    message.message.kind === "user" &&
    personReactionOfContent(message.message.content) !== null
  );
}

/** A record as a published copy of the chat carries it. */
export function isPersonReactionSyncRecord(message: ChatSyncMessage): boolean {
  return (
    message.role === "user" &&
    message.sender.type === "user" &&
    message.message.kind === "user" &&
    personReactionOfContent(message.message.content) !== null
  );
}

/** An item waiting in the chat's queue, paused or not. */
export function isQueuedPersonReaction(
  item: OpenChatQueuedItem,
): item is OpenChatQueuedPromptItem {
  return (
    item.kind === "prompt" &&
    item.sender.type === "user" &&
    item.message.kind === "user" &&
    personReactionOfContent(item.message.content) !== null
  );
}

/**
 * A row not loaded yet, by its skeleton entry: the host flags a person's
 * reaction there. An entry from an older host carries no flag; that row is
 * known once it loads.
 */
export function isPersonReactionEntry(entry: RowSkeletonEntry): boolean {
  return entry.personReaction === true;
}
