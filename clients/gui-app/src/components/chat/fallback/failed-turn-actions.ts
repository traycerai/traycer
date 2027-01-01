import { useLayoutEffect, useState } from "react";
import { create, useStore } from "zustand";
import type {
  ChatRunSettings,
  LastFailedAttempt,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { RefusalNoteCopy } from "./fallback-copy";

/**
 * The failed-turn card and composer banner must agree on whether Switch is
 * offered. A refused Retry can hide every button without changing
 * lastFailedAttempt, so the banner needs the same refusal state.
 *
 * Keep non-component exports outside the card's .tsx for fast refresh.
 */

export type ManualAction = "retry" | "switch" | "wait";

/**
 * The card's last refusal, and the attempt it answered: a refusal is about
 * one attempt, so it reads as nothing once the host names another.
 */
export interface FailedTurnRefusal {
  readonly turnId: string;
  readonly copy: RefusalNoteCopy;
}

/**
 * Retry and Wait share a refusal per chat until the next Retry or Wait
 * press or the last card for that turn leaves. Switch answers in the
 * picker footer without withdrawing card actions.
 *
 * ## Whose it is
 *
 * Each tile holds its own card for the turn. Closing one must not restore
 * refused buttons in other tiles, and closing the last must clear the refusal
 * so it cannot reappear on return.
 */
const failedTurnRefusals = create<{
  readonly byChat: ReadonlyMap<string, FailedTurnRefusal>;
}>()(() => ({ byChat: new Map() }));

// Only lifetime and write eligibility depend on holders, so they need no
// subscription.
const holdersByChat = new Map<string, Map<object, string>>();

export interface FailedTurnChat {
  readonly hostId: string;
  readonly chatId: string;
}

function chatKey(chat: FailedTurnChat): string {
  return JSON.stringify([chat.hostId, chat.chatId]);
}

export function useFailedTurnRefusal(
  chat: FailedTurnChat,
): FailedTurnRefusal | null {
  const key = chatKey(chat);
  return useStore(failedTurnRefusals, (state) => state.byChat.get(key) ?? null);
}

function turnIsHeld(key: string, turnId: string): boolean {
  const holders = holdersByChat.get(key);
  if (holders === undefined) return false;
  for (const heldTurnId of holders.values()) {
    if (heldTurnId === turnId) return true;
  }
  return false;
}

function writeRefusal(
  key: string,
  turnId: string,
  copy: RefusalNoteCopy | null,
): void {
  failedTurnRefusals.setState((state) => {
    const byChat = new Map(state.byChat);
    if (copy === null) {
      byChat.delete(key);
    } else {
      byChat.set(key, { turnId, copy });
    }
    return { byChat };
  });
}

/**
 * False means no card holds the turn. The caller can then announce
 * the refusal through the chat if there is a message.
 */
export function recordFailedTurnRefusal(
  chat: FailedTurnChat,
  turnId: string,
  copy: RefusalNoteCopy | null,
): boolean {
  const key = chatKey(chat);
  if (!turnIsHeld(key, turnId)) return false;
  writeRefusal(key, turnId, copy);
  return true;
}

/**
 * Release only this turn's refusal when its last card leaves. Layout cleanup
 * runs before a reply microtask can record a refusal on an unmounted card and
 * silence the chat announcement.
 */
export function useHoldFailedTurnRefusal(
  chat: FailedTurnChat,
  turnId: string,
): void {
  // A fresh token keeps cards distinct even across React roots.
  const [holder] = useState(() => ({}));
  const key = chatKey(chat);
  useLayoutEffect(() => {
    let holders = holdersByChat.get(key);
    if (holders === undefined) {
      holders = new Map();
      holdersByChat.set(key, holders);
    }
    holders.set(holder, turnId);
    return () => {
      const current = holdersByChat.get(key);
      if (current === undefined) return;
      current.delete(holder);
      if (current.size === 0) holdersByChat.delete(key);
      if (turnIsHeld(key, turnId)) return;
      if (failedTurnRefusals.getState().byChat.get(key)?.turnId !== turnId) {
        return;
      }
      writeRefusal(key, turnId, null);
    };
  }, [holder, key, turnId]);
}

export function refusalForAttempt(
  refusal: FailedTurnRefusal | null,
  attempt: LastFailedAttempt,
): RefusalNoteCopy | null {
  return refusal !== null && refusal.turnId === attempt.turnId
    ? refusal.copy
    : null;
}

export function refusalLeaves(
  refusal: RefusalNoteCopy | null,
): Readonly<Record<ManualAction, boolean>> {
  const remaining = refusal === null ? "all" : refusal.remaining;
  switch (remaining) {
    case "all":
      return { retry: true, switch: true, wait: true };
    case "retry_and_switch":
      return { retry: true, switch: true, wait: false };
    case "switch":
      return { retry: false, switch: true, wait: false };
    case "none":
      return { retry: false, switch: false, wait: false };
  }
}

/** Without a failed tuple or persisted settings there is no switch source. */
export function failedTurnSwitchSeed(
  attempt: LastFailedAttempt,
  chatSettings: ChatRunSettings | null,
): ChatRunSettings | null {
  return attempt.failedTuple ?? chatSettings;
}

/**
 * Switch still counts as offered while disabled during a press or reconnect.
 */
export function failedTurnSwitchOffered(input: {
  readonly attempt: LastFailedAttempt;
  readonly refusal: RefusalNoteCopy | null;
  readonly seedTuple: ChatRunSettings | null;
}): boolean {
  return (
    input.attempt.eligibleRungs.includes("switch") &&
    input.seedTuple !== null &&
    refusalLeaves(input.refusal).switch
  );
}
