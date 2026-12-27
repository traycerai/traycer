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
  /** When the server made them, or null for those a webhook began with. */
  readonly since: string | null;
}

/** How long after a Replace the server may still take the old value. */
const OLD_VALUE_TAKEN_MS = 2_000;

/** Whether a request came with these values, so the tool has them already. */
export function toolHasValues(
  { since }: WebhookToCopy,
  lastDelivered: string | null,
): boolean {
  if (lastDelivered === null) return false;
  return (
    since === null ||
    Date.parse(lastDelivered) - Date.parse(since) > OLD_VALUE_TAKEN_MS
  );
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
  /**
   * Offers what a Replace made, then the values from before it that the tool
   * still lacks; `webhook` is as read after it.
   */
  readonly offerReplaced: (
    what: WebhookReplaced,
    webhook: ConnectorWebhook,
  ) => void;
  /**
   * A copy that worked, which also ends what the line says of one that failed.
   * `part` is null for one that gives the tool neither value.
   */
  readonly markCopied: (
    bindingId: string,
    part: WebhookCopyPart | null,
  ) => void;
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
  offerReplaced: (what, webhook) =>
    set(({ toCopy }) => {
      const { bindingId, changed, keyKind, lastDelivered } = webhook;
      const earlier = toCopy[bindingId];
      const lacking =
        earlier === undefined || toolHasValues(earlier, lastDelivered)
          ? []
          : earlier.parts;
      const parts = new Set<WebhookCopyPart>([...NEW_PARTS[what], ...lacking]);
      if (keyKind !== "key") parts.delete("key");
      // A request with the old value, taken right after, clears `changed`.
      const since = changed?.at ?? lastDelivered;
      return {
        toCopy: { ...toCopy, [bindingId]: { parts: [...parts], since } },
      };
    }),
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
