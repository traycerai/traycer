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

export const NOTHING_LIT_OR_OPEN: BeforeNowState = {
  lit: null,
  open: new Set(),
};
