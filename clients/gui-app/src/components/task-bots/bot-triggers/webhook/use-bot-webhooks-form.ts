import { useEffect, useEffectEvent, useState } from "react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { ConnectorWebhook } from "@traycer/protocol/environment/connector-webhooks";
import { webhookOutcomeOf } from "@/components/task-bots/bot-triggers/webhook/use-webhook-actions";
import {
  useWebhookDraft,
  type WebhookDraftForm,
} from "@/components/task-bots/bot-triggers/webhook/use-webhook-draft";
import { useWebhookPressStore } from "@/components/task-bots/bot-triggers/webhook/webhook-press-store";
import { webhookFailure } from "@/components/task-bots/bot-triggers/webhook/webhook-status";
import {
  takeBotWebhookOpening,
  type BotWebhookOpening,
} from "@/components/task-bots/bot-settings-dialog-store";
import { useLiveFlag } from "@/components/settings/environment/configuration-source";
import { botConnectorRefusal } from "@/hooks/bot-connectors/bot-connector-settings-read";
import {
  useBotWebhooksQuery,
  useBotWebhookWriteMutation,
} from "@/hooks/bot-connectors/use-bot-webhooks";
import { useWriteSlot } from "@/hooks/use-write-slot";

/** A webhook drawn in the place of the list, or in its open row. */
interface WebhookView {
  readonly openId: string | null;
  readonly requestsId: string | null;
  /** The row that takes the focus once it is drawn: what had it is gone. */
  readonly focusId: string | null;
}

/** The webhooks of the bot whose settings are open, and what is open or typed there. */
export interface BotWebhooksForm extends WebhookDraftForm {
  readonly bot: ConnectorBotKey;
  /** The computer the bot is on. */
  readonly hostId: string;
  readonly canEdit: boolean;
  /** The bot's sandbox is gone: only Remove still works. */
  readonly removalsOnly: boolean;
  readonly webhooks: ReadonlyArray<ConnectorWebhook>;
  readonly loading: boolean;
  readonly failed: boolean;
  readonly fetching: boolean;
  readonly retry: () => void;
  /** Whether "Add by hand" can offer one. */
  readonly offered: boolean;
  readonly adding: boolean;
  readonly addFailure: string | null;
  /**
   * Adds one at once, open and ready to copy, in place of the row that was
   * open.
   */
  readonly add: () => void;
  readonly openId: string | null;
  /** Opens or closes its row, from `opener`. */
  readonly toggle: (bindingId: string, opener: HTMLElement | null) => void;
  readonly open: (bindingId: string) => void;
  /** The webhook whose recent requests are shown, or null for the list. */
  readonly requestsOf: ConnectorWebhook | null;
  readonly showRequests: (bindingId: string) => void;
  readonly hideRequests: () => void;
  readonly focusId: string | null;
  readonly focusRow: (bindingId: string) => void;
  readonly rowFocused: () => void;
}

const NO_WEBHOOKS: ReadonlyArray<ConnectorWebhook> = [];

export function useBotWebhooksForm(args: {
  readonly bot: ConnectorBotKey;
  readonly hostId: string;
  readonly canEdit: boolean;
  /** Whether the server has yet to say if `canEdit` holds. */
  readonly canEditUnread: boolean;
  readonly removalsOnly: boolean;
  /** Whether the bot's computer is known to take one. */
  readonly takesConnectors: boolean;
  /** What the settings were opened at, or null for the list. */
  readonly opening: BotWebhookOpening | null;
  /** An added webhook is in the list, however late its answer came. */
  readonly onListed: () => void;
}): BotWebhooksForm {
  const { bot, canEdit, opening } = args;
  const query = useBotWebhooksQuery(bot, true);
  const webhooks = query.data ?? NO_WEBHOOKS;
  // "Not found" is a server without webhooks, or one that does not know a new
  // bot yet, so it is asked again. That ask is not drawn as a first load.
  const notFound =
    query.isError && botConnectorRefusal(query.error) === "not_found";
  const [absent, setAbsent] = useState(notFound);
  if (!query.isPending && absent !== notFound) setAbsent(notFound);
  const [view, setView] = useWebhookView(opening, args.removalsOnly);
  const text = useWebhookDraft(webhooks, canEdit);
  const { leave } = text;
  const typing = useLiveFlag(text.draft !== null);
  const adding = useAddWebhook({
    bot,
    webhooks,
    onAdded: (bindingId) => {
      // Whoever types in another row by now keeps that row and the focus.
      if (typing()) return;
      setView({ openId: bindingId, requestsId: null, focusId: bindingId });
    },
    onListed: args.onListed,
  });
  // A refresh that failed keeps the list, and with it what can be added.
  const editable = canEdit && !args.removalsOnly;
  const offered = editable && args.takesConnectors && query.data !== undefined;
  // The press that opened the settings waits, so a refused person adds nothing.
  useAddAtOpening(opening, offered && !args.canEditUnread, adding.add);

  return {
    bot,
    hostId: args.hostId,
    canEdit,
    removalsOnly: args.removalsOnly,
    webhooks,
    loading: query.isPending && !absent,
    failed: query.isError && query.data === undefined && !notFound,
    fetching: query.isFetching,
    retry: () => {
      void query.refetch();
    },
    offered,
    adding: adding.busy,
    addFailure: adding.failure,
    add: () => {
      if (!adding.busy) leave(adding.add, null);
    },
    openId: view.openId,
    toggle: (bindingId, opener) =>
      leave(
        () =>
          setView((shown) => ({
            ...shown,
            openId: shown.openId === bindingId ? null : bindingId,
          })),
        opener,
      ),
    open: (bindingId) => setView((shown) => ({ ...shown, openId: bindingId })),
    requestsOf: editable
      ? (webhooks.find((webhook) => webhook.bindingId === view.requestsId) ??
        null)
      : null,
    showRequests: (requestsId) =>
      setView((shown) => ({ ...shown, requestsId })),
    hideRequests: () =>
      setView((shown) => ({
        ...shown,
        requestsId: null,
        focusId: shown.requestsId,
      })),
    focusId: view.focusId,
    focusRow: (focusId) => setView((shown) => ({ ...shown, focusId })),
    rowFocused: () => setView((shown) => ({ ...shown, focusId: null })),
    ...text,
  };
}

/** A removed sandbox closes history, including a request to open it from chat. */
function useWebhookView(
  opening: BotWebhookOpening | null,
  removalsOnly: boolean,
) {
  const [view, setView] = useState<WebhookView>(() => openingView(opening));
  if (removalsOnly && view.requestsId !== null) {
    setView({ ...view, requestsId: null });
  }
  return [view, setView] as const;
}

function openingView(opening: BotWebhookOpening | null): WebhookView {
  if (opening === null || opening.kind === "add") {
    return { openId: null, requestsId: null, focusId: null };
  }
  return opening.kind === "requests"
    ? { openId: null, requestsId: opening.bindingId, focusId: null }
    : { openId: opening.bindingId, requestsId: null, focusId: null };
}

/** Adds a webhook by hand. A press after a lost answer asks for the same one. */
function useAddWebhook(args: {
  readonly bot: ConnectorBotKey;
  readonly webhooks: ReadonlyArray<ConnectorWebhook>;
  readonly onAdded: (bindingId: string) => void;
  readonly onListed: () => void;
}): {
  readonly busy: boolean;
  readonly failure: string | null;
  readonly add: () => void;
} {
  const { bot, webhooks, onAdded, onListed } = args;
  const { mutateAsync } = useBotWebhookWriteMutation(bot);
  const slot = useWriteSlot<"add">();
  const [failed, setFailed] = useState<{
    readonly text: string;
    /** The one that may have been added, or null when the server refused it. */
    readonly lostId: string | null;
  } | null>(null);
  const offerNew = useWebhookPressStore((state) => state.offerNew);
  const [foundId, setFoundId] = useState<string | null>(null);
  const lost = webhooks.find(({ bindingId }) => bindingId === failed?.lostId);
  if (lost !== undefined) {
    setFailed(null);
    setFoundId(lost.bindingId);
  }
  const lostFound = useEffectEvent(onListed);
  useEffect(() => {
    if (foundId !== null) lostFound();
  }, [foundId]);
  return {
    busy: slot.holder !== null,
    failure: failed?.text ?? null,
    add: () => {
      const release = slot.take("add");
      if (release === null) return;
      setFailed(null);
      const bindingId = failed?.lostId ?? crypto.randomUUID();
      void mutateAsync({
        op: "webhooks.create",
        write: {
          ...bot,
          bindingId,
          name: null,
          instruction: null,
          receiverChatId: null,
          keyKind: "key",
        },
      })
        .then(
          () => {
            offerNew(bindingId);
            onAdded(bindingId);
            onListed();
          },
          (error: unknown) => {
            const offline = webhookOutcomeOf(error) === "offline";
            setFailed({
              text: webhookFailure("Couldn’t add the webhook", offline),
              lostId: offline ? bindingId : null,
            });
          },
        )
        .finally(release);
    },
  };
}

/** Adds the webhook the settings were opened for, once the bot's are known. */
function useAddAtOpening(
  opening: BotWebhookOpening | null,
  offered: boolean,
  add: () => void,
): void {
  useEffect(() => {
    if (opening?.kind !== "add" || !offered) return;
    if (takeBotWebhookOpening(opening)) add();
  }, [opening, offered, add]);
}
