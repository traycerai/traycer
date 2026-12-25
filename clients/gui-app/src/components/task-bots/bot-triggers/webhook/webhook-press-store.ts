import { create } from "zustand";
import type {
  ConnectorWebhook,
  ConnectorWebhookKeyKind,
} from "@traycer/protocol/environment/connector-webhooks";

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

/** What was replaced: the key, by one of this kind, or the address. */
export type WebhookReplaced = ConnectorWebhookKeyKind | "address";

/** New values not copied yet. */
export interface WebhookToCopy {
  /** In the order to copy them. */
  readonly parts: ReadonlyArray<WebhookCopyPart>;
  /**
   * When the server made them, or null for those a webhook began with. A
   * request delivered later came with them, so its tool has them.
   */
  readonly since: string | null;
}

const NEW_WEBHOOK: WebhookToCopy = { parts: ["address", "key"], since: null };

/** What there is to copy after it was replaced; no key makes a new address. */
const NEW_PARTS = {
  key: ["key"],
  tool: [],
  none: ["address"],
  address: ["address"],
} as const satisfies Record<WebhookReplaced, ReadonlyArray<WebhookCopyPart>>;

interface WebhookPressState {
  readonly presses: Readonly<Record<string, WebhookPress | undefined>>;
  readonly toCopy: Readonly<Record<string, WebhookToCopy | undefined>>;
  readonly recordPress: (bindingId: string, press: WebhookPress | null) => void;
  /** Offers a new webhook's values to copy. */
  readonly offerNew: (bindingId: string) => void;
  /** Offers what a Replace made; `webhook` is as read after it. */
  readonly offerReplaced: (
    what: WebhookReplaced,
    webhook: ConnectorWebhook,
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
  offerNew: (bindingId) =>
    set((state) => ({ toCopy: { ...state.toCopy, [bindingId]: NEW_WEBHOOK } })),
  offerReplaced: (what, { bindingId, changed }) =>
    set((state) => ({
      toCopy: {
        ...state.toCopy,
        [bindingId]: { parts: NEW_PARTS[what], since: changed?.at ?? null },
      },
    })),
  markCopied: (bindingId, part) =>
    set(({ presses, toCopy }) => {
      const offered = toCopy[bindingId];
      return {
        presses:
          presses[bindingId]?.result === "copy-failed"
            ? { ...presses, [bindingId]: undefined }
            : presses,
        toCopy:
          offered === undefined
            ? toCopy
            : {
                ...toCopy,
                [bindingId]: {
                  ...offered,
                  parts: offered.parts.filter((entry) => entry !== part),
                },
              },
      };
    }),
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
