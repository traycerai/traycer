import type {
  ConnectorWebhook,
  WebhookStamp,
} from "@traycer/protocol/environment/connector-webhooks";
import type { WebhookCardHeading } from "./webhook-card";

/**
 * What the bot's own list says about the card's webhook. `unknown` is no
 * answer to go by: not read yet, or a card copied from another bot. `unread` is
 * a list that could not be read, so the webhook may be gone by now.
 */
export type WebhookKnown =
  | { readonly kind: "unknown" }
  | { readonly kind: "unread" }
  | { readonly kind: "gone" }
  | {
      readonly kind: "found";
      readonly webhook: ConnectorWebhook;
      /** Whether the list was read since the card last changed. */
      readonly current: boolean;
    };

export type WebhookCardBody =
  /** Waits for a person's Allow. Without a key each one is asked for. */
  | { readonly kind: "ask"; readonly always: boolean }
  /** Its webhook is null until a current list has it: resuming needs its version. */
  | { readonly kind: "ask-resume"; readonly webhook: ConnectorWebhook | null }
  /** The bot's own call, before the server says whether a person has to allow it. */
  | { readonly kind: "preparing" }
  /** A person's Allow on its way. */
  | { readonly kind: "adding" }
  | { readonly kind: "failed"; readonly reason: string | null }
  | { readonly kind: "dismissed" }
  | { readonly kind: "resumed" }
  | { readonly kind: "removed" }
  | { readonly kind: "live"; readonly webhook: ConnectorWebhook }
  /** Its name and instruction, as the conversation keeps them. */
  | { readonly kind: "kept" };

export interface WebhookCardView {
  readonly heading: WebhookCardHeading;
  readonly name: string;
  /** Null for a webhook whose instruction a person cleared. */
  readonly instruction: string | null;
  readonly receiverChatId: string | null;
  /** Whether it says that the address alone starts the bot. */
  readonly noKeyLine: boolean;
  readonly body: WebhookCardBody;
}

/** The card a webhook's stamp and its bot's list draw together. */
export function webhookCardView(input: {
  readonly stamp: WebhookStamp;
  readonly known: WebhookKnown;
  /** Whether the call that wrote the card still runs. */
  readonly running: boolean;
  /** Whether a person's Allow is on its way. */
  readonly allowing: boolean;
}): WebhookCardView {
  const { stamp, known } = input;
  const body = cardBody(input);
  const named = known.kind === "found" ? known.webhook : stamp;
  return {
    heading: cardHeading(stamp, body, known),
    name: named.name,
    instruction: named.instruction === "" ? null : named.instruction,
    receiverChatId: body.kind === "removed" ? null : named.receiverChatId,
    noKeyLine:
      stamp.kind === "no-key" &&
      !["live", "kept", "removed"].includes(body.kind),
    body,
  };
}

function cardBody(input: {
  readonly stamp: WebhookStamp;
  readonly known: WebhookKnown;
  readonly running: boolean;
  readonly allowing: boolean;
}): WebhookCardBody {
  const { stamp, known, running, allowing } = input;
  if (stamp.kind === "resume") return resumeBody(stamp, known);
  // The list is what happened: an add whose answer was lost, or that someone
  // else had turned down, is in it too.
  if (known.kind === "found") return { kind: "live", webhook: known.webhook };
  switch (stamp.state) {
    case "dismissed":
      return { kind: "dismissed" };
    case "waiting":
      return { kind: "ask", always: stamp.kind !== "no-key" };
    case "adding":
      if (allowing) return { kind: "adding" };
      if (running) return { kind: "preparing" };
      // The call ended without a word, so nobody was asked yet. A fork's copy
      // takes no answer.
      return stamp.forkedWithoutAnswer === true
        ? { kind: "failed", reason: null }
        : { kind: "ask", always: stamp.kind !== "no-key" };
    case "failed":
      return { kind: "failed", reason: stamp.reason };
    case "done":
      return known.kind === "gone" ? { kind: "removed" } : { kind: "kept" };
  }
}

function resumeBody(stamp: WebhookStamp, known: WebhookKnown): WebhookCardBody {
  if (stamp.state === "dismissed") return { kind: "dismissed" };
  if (stamp.state === "done") return { kind: "resumed" };
  if (known.kind === "gone") return { kind: "removed" };
  const webhook =
    known.kind === "found" && known.current ? known.webhook : null;
  return webhook?.state === "active"
    ? { kind: "resumed" }
    : { kind: "ask-resume", webhook };
}

function cardHeading(
  stamp: WebhookStamp,
  body: WebhookCardBody,
  known: WebhookKnown,
): WebhookCardHeading {
  if (body.kind === "removed") return "Webhook removed";
  if (stamp.kind === "resume") return "Resume webhook";
  if (body.kind !== "live" && body.kind !== "kept") return "Add webhook";
  return stamp.kind === "shown" || known.kind === "unread"
    ? "Webhook"
    : "Webhook added";
}
