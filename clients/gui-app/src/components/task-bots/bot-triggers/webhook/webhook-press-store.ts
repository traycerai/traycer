import { create } from "zustand";
import type { ConnectorWebhook } from "@traycer/protocol/environment/connector-webhooks";

/** What became of the last press that a webhook's status line tells about. */
export type WebhookPressResult =
  | "pause-failed"
  | "resume-failed"
  | "copy-failed"
  | "test-failed"
  | "test-arrived";

export interface WebhookPress {
  readonly result: WebhookPressResult;
  /** Whether it failed because nothing answered. */
  readonly offline: boolean;
  readonly at: number;
  /** {@link webhookRequestMark} as drawn at the press; the next request moves it. */
  readonly mark: string;
}

/** A value to copy into the other tool. */
export type WebhookCopyPart = "address" | "key";

interface WebhookPressState {
  readonly presses: Readonly<Record<string, WebhookPress | undefined>>;
  /** New values not copied yet, in the order to copy them. */
  readonly toCopy: Readonly<
    Record<string, ReadonlyArray<WebhookCopyPart> | undefined>
  >;
  readonly recordPress: (bindingId: string, press: WebhookPress | null) => void;
  readonly setToCopy: (
    bindingId: string,
    parts: ReadonlyArray<WebhookCopyPart>,
  ) => void;
  /** A copy that worked, which also ends what the line says of one that failed. */
  readonly markCopied: (bindingId: string, part: WebhookCopyPart) => void;
}

/**
 * Shared by a webhook's row in Triggers and its card in the chat, so both say
 * the same about the last press. It never holds an address or a key.
 */
export const useWebhookPressStore = create<WebhookPressState>()((set) => ({
  presses: {},
  toCopy: {},
  recordPress: (bindingId, press) =>
    set((state) => ({
      presses: { ...state.presses, [bindingId]: press ?? undefined },
    })),
  setToCopy: (bindingId, parts) =>
    set((state) => ({ toCopy: { ...state.toCopy, [bindingId]: parts } })),
  markCopied: (bindingId, part) =>
    set(({ presses, toCopy }) => ({
      presses:
        presses[bindingId]?.result === "copy-failed"
          ? { ...presses, [bindingId]: undefined }
          : presses,
      toCopy: {
        ...toCopy,
        [bindingId]: toCopy[bindingId]?.filter((entry) => entry !== part),
      },
    })),
}));

/** Moves whenever a request comes in or what became of one changes. */
export function webhookRequestMark(webhook: ConnectorWebhook): string {
  return JSON.stringify([
    webhook.lastDelivered,
    webhook.lastRefused?.at ?? null,
    webhook.notDelivered,
    webhook.waiting?.count ?? 0,
  ]);
}
