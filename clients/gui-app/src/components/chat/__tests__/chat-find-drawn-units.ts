import { useEffect } from "react";
import { expect } from "vitest";
import { findTextMatches } from "@traycer/protocol/common/find-text";
import type { ChatCollapsibleKey } from "@/components/chat/chat-collapsible-key";
import type { ChatFindUnit } from "@/components/chat/chat-find";
import { queryMountedChatFindUnit } from "@/components/chat/chat-find-highlighter";
import { drawnTextMatches } from "@/lib/find-engine/drawn-text-lines";
import { useSetChatFindForcedOpen } from "@/stores/chats/chat-find-force-store-context";

export type ForceOpen = (key: ChatCollapsibleKey, open: boolean) => void;

/** Hands a test what a match uses to open the card it is in. */
export function ForceOpenHandle(props: {
  readonly onReady: (forceOpen: ForceOpen) => void;
}): null {
  const { onReady } = props;
  const forceOpen = useSetChatFindForcedOpen();
  useEffect(() => {
    onReady(forceOpen);
  }, [forceOpen, onReady]);
  return null;
}

/**
 * The counted units are exactly `expected`, each line of each is drawn in its
 * unit's element as often as it is counted, and `left` is neither.
 */
export function expectUnits(
  units: ReadonlyArray<ChatFindUnit>,
  expected: Readonly<Record<string, string>>,
  left: ReadonlyArray<string>,
): void {
  expect(
    Object.fromEntries(units.map((unit) => [unit.unitId, unit.text])),
  ).toEqual(expected);
  for (const [unitId, text] of Object.entries(expected)) {
    const element = queryMountedChatFindUnit(document.body, unitId);
    if (element === null) throw new Error(`no element for ${unitId}`);
    for (const line of text.split("\n")) {
      expect({
        unitId,
        line,
        drawn: drawnTextMatches(element, line, false).length,
      }).toEqual({
        unitId,
        line,
        drawn: findTextMatches(text, line, false).length,
      });
    }
    for (const words of left) {
      expect({
        unitId,
        words,
        counted: findTextMatches(text, words, false).length,
        drawn: drawnTextMatches(element, words, false).length,
      }).toEqual({ unitId, words, counted: 0, drawn: 0 });
    }
  }
}
