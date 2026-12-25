/** A write under way on one webhook; one at a time. A Test is none of them. */
export type WebhookWrite =
  | "pause"
  | "resume"
  | "key"
  | "address"
  | "save"
  | "remove";

/**
 * How a press ended. `held` is a press while another write was under way,
 * which sent nothing; `changed` is a Save someone else's change came before.
 */
export type WebhookOutcome =
  | "done"
  | "held"
  | "offline"
  | "refused"
  | "changed";

export type WebhookKeyChange =
  | { readonly keyKind: "key" }
  | { readonly keyKind: "none" }
  | { readonly keyKind: "tool"; readonly toolSecret: string };

export interface WebhookText {
  readonly name: string;
  readonly instruction: string;
}

/** What a person who can edit the bot does to one of its webhooks. */
export interface WebhookActions {
  /** The write under way, from its press to its answer. */
  readonly writing: WebhookWrite | null;
  /** Whether a Test is under way, which no write waits for. */
  readonly testing: boolean;
  /** Asks for the key, for Copy. It is never kept. */
  readonly revealKey: () => Promise<string>;
  readonly copyFailed: (offline: boolean) => void;
  readonly setReceiving: (receiving: boolean) => void;
  readonly test: () => void;
  readonly changeKey: (change: WebhookKeyChange) => Promise<WebhookOutcome>;
  readonly replaceAddress: () => Promise<WebhookOutcome>;
  readonly remove: () => Promise<WebhookOutcome>;
  readonly save: (
    from: WebhookText,
    to: WebhookText,
  ) => Promise<WebhookOutcome>;
}
