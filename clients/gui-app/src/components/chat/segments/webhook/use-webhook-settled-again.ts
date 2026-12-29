import { useEffect, useEffectEvent } from "react";

/** The cards this app has already told about again. */
const toldAgain = new Set<string>();

/**
 * Tells the computer again that a card's webhook is there, where it never
 * took the word the first time: the app was closed or the computer was off as
 * the answer went out, and the bot would otherwise never hear of it. Once for
 * a card while the app runs; a card it still owes is told at the next start.
 */
export function useWebhookSettledAgain(input: {
  readonly blockId: string;
  readonly tell: () => Promise<void>;
  /** The webhook is there, and the card the computer holds still asks. */
  readonly owed: boolean;
}): void {
  const { blockId, owed } = input;
  const tell = useEffectEvent(input.tell);
  useEffect(() => {
    if (!owed || toldAgain.has(blockId)) return;
    toldAgain.add(blockId);
    void tell();
  }, [owed, blockId]);
}
