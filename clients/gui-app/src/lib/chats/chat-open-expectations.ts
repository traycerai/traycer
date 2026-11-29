import { useSyncExternalStore } from "react";
import type { ChatOpenExpectation } from "@traycer/protocol/host/agent/gui/subscribe";

/**
 * What an open by address expects a chat to be, held in memory only.
 *
 * A chip click that resolved an agent by its public id files the expectation
 * here before it opens the tile, and the chat session reads it when it builds
 * the stream, so the serving host can refuse a chat that is not the named one
 * (`chat.subscribe@1.48`). It never reaches a tile reference, a URL, a log or
 * anything persisted: `ownerUserId` is an account identifier. A tile restored
 * after a reload therefore has none and opens as it always did.
 *
 * Keyed as the chat session is, by task, chat and the chat's own host. The
 * session scope reads an opaque {@link ChatOpenExpectationEntry.token} rather
 * than the expectation, so a new expectation rebuilds the session without the
 * owner ever entering a key.
 *
 * While an entry is held it is also the tile's evidence that the chat exists:
 * the click that filed it had the agent confirmed by the cloud, or found it in
 * the task's own list, so a same-host tile with no record of its own is not
 * read as deleted and may subscribe.
 */
export interface ChatOpenExpectationEntry {
  readonly expected: ChatOpenExpectation;
  /** The text the chip asked `agent.resolveReference` for, to ask it again. */
  readonly askedText: string;
  readonly token: string;
}

export interface ChatOpenAddress {
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
}

const entries = new Map<string, ChatOpenExpectationEntry>();
const listeners = new Set<() => void>();
let nextToken = 0;

function keyOf(address: ChatOpenAddress): string {
  return [address.epicId, address.chatId, address.hostId].join("\u0000");
}

function notify(): void {
  for (const listener of listeners) listener();
}

/**
 * Files what the next open of this chat expects, replacing a different earlier
 * one. An equal one is kept with its token: a new token is a new session, and
 * opening the same agent again must not resubscribe a tile already open.
 */
export function setChatOpenExpectation(
  address: ChatOpenAddress,
  expected: ChatOpenExpectation,
  askedText: string,
): void {
  const held = entries.get(keyOf(address));
  if (
    held !== undefined &&
    held.askedText === askedText &&
    held.expected.ownerUserId === expected.ownerUserId &&
    held.expected.publicId === expected.publicId
  ) {
    return;
  }
  nextToken += 1;
  entries.set(keyOf(address), {
    expected,
    askedText,
    token: `expectation-${nextToken}`,
  });
  notify();
}

/**
 * Forgets the expectation for this chat: after the host refused it, so a later
 * ordinary open of the same chat id is not held to an expectation that failed.
 */
export function clearChatOpenExpectation(address: ChatOpenAddress): void {
  if (entries.delete(keyOf(address))) notify();
}

export function readChatOpenExpectation(
  address: ChatOpenAddress,
): ChatOpenExpectationEntry | null {
  return entries.get(keyOf(address)) ?? null;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useChatOpenExpectation(
  address: ChatOpenAddress,
): ChatOpenExpectationEntry | null {
  const key = keyOf(address);
  return useSyncExternalStore(subscribe, () => entries.get(key) ?? null);
}

export function __resetChatOpenExpectationsForTests(): void {
  entries.clear();
  nextToken = 0;
  notify();
}
