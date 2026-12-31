import type { ImageGenerationResult } from "@traycer/protocol/persistence/epic/content-blocks";
import { createContext, use } from "react";

/**
 * The Host turn (`turn:<uuid>`) of the assistant row being drawn, for a report
 * filed from an error anywhere inside it - a subagent card's conversation and
 * its nested cards included, at any depth. The row provides it once
 * (`AssistantMessageBody`) and every `AssistantSegment` beneath it reads it,
 * so no card has to thread it.
 *
 * Deliberately not the manual-rung `turnId` prop, which only the rung anchor
 * gets: a report names its turn whether or not the row offers recovery.
 * `null` outside a turn's row (a standalone subagent view) and on rows with no
 * turn identity.
 */
export const ChatRowTurnContext = createContext<string | null>(null);

/** The turn of the assistant row this is drawn inside, or `null`. */
export function useChatRowTurnId(): string | null {
  return use(ChatRowTurnContext);
}

/**
 * A send is addressed by its tool id. A gallery uses its own result array
 * so its id can never shadow a reaction target in another record.
 */
export type ChatRecordKey = string | readonly ImageGenerationResult[];
type RecordOf = (target: ChatRecordKey) => string | null;
export const ChatRowSendRecordContext = createContext<RecordOf | null>(null);

/** Resolve a reaction by send id, or an image by its own result array. */
export function useChatRowSendRecord(): RecordOf | null {
  return use(ChatRowSendRecordContext);
}

/**
 * Whether the enclosing assistant row or subagent card is still actively
 * running. Defaults to `true` outside a row so standalone markdown callers keep
 * their own `isStreaming` prop; `false` once a row's `runState` has cleared
 * (finished, stopped, failed, or restored from saved history, even when a
 * persisted block kept `status: "streaming"`).
 */
export const ChatRowStreamingContext = createContext<boolean>(true);

export function useIsChatRowStreaming(): boolean {
  return use(ChatRowStreamingContext);
}
