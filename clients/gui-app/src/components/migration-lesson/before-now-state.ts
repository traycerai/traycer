import type { BeforeNowPair } from "@/components/migration-lesson/before-now-pairs";

export type BeforeNowSide = "before" | "now";

/** What is lit and what is open, by chat id and once for both sides. */
export interface BeforeNowState {
  readonly lit: {
    readonly chatId: string;
    readonly from: BeforeNowSide;
  } | null;
  /** The chats at the top of Now whose workers are shown. */
  readonly open: ReadonlySet<string>;
}

/** `open`, and with it the bot whose workers `chatId` is one of. */
export function openWithChat(
  open: ReadonlySet<string>,
  pairs: readonly BeforeNowPair[],
  chatId: string,
): ReadonlySet<string> {
  const above = pairs
    .flatMap((pair) => pair.now)
    .find(({ workers }) => workers.some(({ chat }) => chat.id === chatId));
  return above === undefined ? open : new Set(open).add(above.top.id);
}

export const NOTHING_LIT_OR_OPEN: BeforeNowState = {
  lit: null,
  open: new Set(),
};
