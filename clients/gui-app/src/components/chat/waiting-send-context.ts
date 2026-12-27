import { createContext, use } from "react";

/**
 * What a tap on a waiting message's "Waiting" leads to: the question asks to
 * send it into the running turn (`send_now`) or to end the turn and send it
 * (`end_turn`). `pending` while a frame about it is on its way, when a tap
 * does nothing.
 */
export interface WaitingSendOffer {
  readonly queueItemId: string;
  readonly action: "send_now" | "end_turn";
  readonly pending: boolean;
}

/**
 * A chat's answer to a person's message that waits for the running turn
 * (`ChatMessage.waitingForTurn`): what a tap on its "Waiting" offers, by
 * the message's queue item, and the question the tap opens, which says why
 * it waits and offers the step. An item with no offer (the turn is stopping,
 * or this chat cannot act) reads "Waiting" as text.
 */
export interface WaitingSend {
  readonly open: (queueItemId: string) => void;
  readonly offers: ReadonlyMap<string, WaitingSendOffer>;
}

/** `null` outside a chat that can answer it, where "Waiting" is text. */
export const WaitingSendContext = createContext<WaitingSend | null>(null);

export interface HeldSend {
  readonly cancel: (() => void) | null;
}

/** A paused prompt may already have a saved row. Match either row by message id. */
export const HeldSendContext = createContext<ReadonlyMap<
  string,
  HeldSend
> | null>(null);

/** A message still on this device, waiting for the chat to reconnect. */
export interface ReconnectingSend {
  readonly waiting: true;
  readonly edit: () => boolean;
  readonly remove: () => void;
}

/** What a send without a confirmation offers under its bubble. */
export interface UnsentSend {
  /** A typed message may have arrived even though the answer was lost. */
  readonly deliveryUnknown: boolean;
  /** The host's words for refusing it, or `null` when it never answered. */
  readonly reason: string | null;
  /** `null` while the chat cannot send. */
  readonly retry: (() => void) | null;
  /** A pressed Retry is still getting the message ready. */
  readonly retrying: boolean;
  readonly edit: () => void;
  readonly remove: () => void;
}

/** The original frame is still pending, so it cannot be edited or sent again. */
export type LocalSend =
  | UnsentSend
  | ReconnectingSend
  | { readonly awaitingConfirmation: true };

/** Local messages waiting to go out or missing confirmation, by message id. */
export const UnsentSendContext = createContext<ReadonlyMap<
  string,
  LocalSend
> | null>(null);

export function useUnsentSend(messageId: string): LocalSend | undefined {
  return use(UnsentSendContext)?.get(messageId);
}

export function useHeldSend(messageId: string): HeldSend | undefined {
  return use(HeldSendContext)?.get(messageId);
}

export function useWaitingSend(): WaitingSend | null {
  return use(WaitingSendContext);
}
