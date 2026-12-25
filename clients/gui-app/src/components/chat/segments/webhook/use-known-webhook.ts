import { useEffect, useRef, useState } from "react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import {
  findWebhookOfCard,
  type WebhookStamp,
} from "@traycer/protocol/environment/connector-webhooks";
import { useBotWebhooksQuery } from "@/hooks/bot-connectors/use-bot-webhooks";
import type { WebhookKnown } from "./webhook-card-policy";

/** A list read this long after the card was drawn has seen what came of it. */
const SETTLED_MS = 60_000;

/**
 * The card's webhook in its bot's list. One that is missing is gone only by a
 * list read since the card last changed: an earlier one may be from before
 * the webhook was added. A card that comes after the list was read has it read
 * again.
 */
export function useKnownWebhook(
  bot: ConnectorBotKey,
  card: {
    readonly bindingId: string;
    readonly state: WebhookStamp["state"];
    readonly startedAt: number;
  },
): WebhookKnown {
  const { bindingId, state } = card;
  const { data, dataUpdatedAt, errorUpdateCount, refetch } =
    useBotWebhooksQuery(bot, true);
  const [seen, setSeen] = useState(() => ({
    state,
    readAt: dataUpdatedAt - card.startedAt > SETTLED_MS ? 0 : dataUpdatedAt,
  }));
  if (seen.state !== state) setSeen({ state, readAt: dataUpdatedAt });
  const read = useRef(seen.readAt === 0 ? state : null);
  useEffect(() => {
    if (read.current === state) return;
    const first = read.current === null;
    read.current = state;
    // Cards that come together share one read.
    void refetch({ cancelRefetch: !first });
  }, [state, refetch]);

  // Still unread while the list is asked again.
  if (data === undefined) return errorUpdateCount > 0 ? UNREAD : UNKNOWN;
  const webhook = findWebhookOfCard(data, bindingId);
  const current = dataUpdatedAt > seen.readAt;
  if (webhook !== undefined) return { kind: "found", webhook, current };
  return current ? { kind: "gone" } : UNKNOWN;
}

const UNKNOWN = { kind: "unknown" } as const satisfies WebhookKnown;
const UNREAD = { kind: "unread" } as const satisfies WebhookKnown;
