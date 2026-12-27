import { useState } from "react";
import type { ConnectorWebhook } from "@traycer/protocol/environment/connector-webhooks";
import type {
  WebhookOutcome,
  WebhookText,
} from "@/components/task-bots/bot-triggers/webhook/webhook-actions";

/** How a Save ended that did not save. */
export type WebhookSaveFailure = Exclude<WebhookOutcome, "done" | "held">;

/** What is typed in a webhook's open row and not saved. */
export interface WebhookDraft {
  /** This draft's own, so that a late answer never reaches the next one. */
  readonly key: symbol;
  readonly bindingId: string;
  /** The stored text it was typed over. */
  readonly from: WebhookText;
  /** What was typed, or null for a field left alone. */
  readonly name: string | null;
  readonly instruction: string | null;
  readonly failure: WebhookSaveFailure | null;
}

export interface WebhookDraftForm {
  /** What is typed and not saved, or null. */
  readonly draft: WebhookDraft | null;
  readonly type: (webhook: ConnectorWebhook, text: WebhookText) => void;
  /** Drops what is typed in this webhook, if that is where it is typed. */
  readonly dropDraft: (bindingId: string) => void;
  /** A Save of the draft is on its way, over `from`. */
  readonly draftSent: (draft: WebhookDraft, from: WebhookText) => void;
  readonly draftAnswered: (
    draft: WebhookDraft,
    outcome: "done" | WebhookSaveFailure,
  ) => void;
  /**
   * Runs `then` now, or once the person has agreed to lose what they typed.
   * Without that the focus goes back to `opener`, or to what had it when that
   * is null.
   */
  readonly leave: (then: () => void, opener: HTMLElement | null) => void;
  readonly question: {
    readonly opener: HTMLElement | null;
    readonly keep: () => void;
    readonly discard: () => void;
  } | null;
}

function textOf({ name, instruction }: WebhookText): WebhookText {
  return { name, instruction };
}

/**
 * The draft as it is drawn and saved: the text it is typed over, and that text
 * with what was typed in it. Once a Save told the person that someone changed
 * the webhook, their next one is over what is stored now.
 */
export function draftOver(
  draft: WebhookDraft,
  webhook: ConnectorWebhook,
): { readonly from: WebhookText; readonly text: WebhookText } {
  const from = draft.failure === "changed" ? textOf(webhook) : draft.from;
  return {
    from,
    text: {
      name: draft.name ?? from.name,
      instruction: draft.instruction ?? from.instruction,
    },
  };
}

/** What is typed in a webhook's row, and the question before it is lost. */
export function useWebhookDraft(
  webhooks: ReadonlyArray<ConnectorWebhook>,
  canEdit: boolean,
): WebhookDraftForm {
  const [typed, setTyped] = useState<WebhookDraft | null>(null);
  const [asking, setAsking] = useState<{
    readonly opener: HTMLElement | null;
    readonly then: () => void;
  } | null>(null);
  const draft =
    typed !== null &&
    canEdit &&
    webhooks.some((webhook) => webhook.bindingId === typed.bindingId)
      ? typed
      : null;
  // Text left without the right to save it does not come back with the right.
  if (!canEdit && typed !== null) setTyped(null);
  if (draft === null && asking !== null) setAsking(null);
  return {
    draft,
    type: (webhook, { name, instruction }) => {
      const own = draft?.bindingId === webhook.bindingId ? draft : null;
      const from =
        own === null ? textOf(webhook) : draftOver(own, webhook).from;
      const next = {
        name: name === from.name ? null : name,
        instruction: instruction === from.instruction ? null : instruction,
      };
      setTyped(
        next.name === null && next.instruction === null
          ? null
          : {
              key: own?.key ?? Symbol(webhook.bindingId),
              bindingId: webhook.bindingId,
              from,
              ...next,
              failure: own?.failure ?? null,
            },
      );
    },
    dropDraft: (bindingId) =>
      setTyped((now) => (now?.bindingId === bindingId ? null : now)),
    draftSent: ({ key }, from) =>
      setTyped((now) =>
        now?.key === key ? { ...now, from, failure: null } : now,
      ),
    draftAnswered: ({ key }, outcome) =>
      setTyped((now) => {
        if (now?.key !== key) return now;
        return outcome === "done" ? null : { ...now, failure: outcome };
      }),
    leave: (then, opener) => {
      if (draft === null) {
        then();
        return;
      }
      const active = document.activeElement;
      setAsking({
        opener: opener ?? (active instanceof HTMLElement ? active : null),
        then,
      });
    },
    question:
      asking === null || draft === null
        ? null
        : {
            opener: asking.opener,
            keep: () => setAsking(null),
            discard: () => {
              setTyped(null);
              setAsking(null);
              asking.then();
            },
          },
  };
}
