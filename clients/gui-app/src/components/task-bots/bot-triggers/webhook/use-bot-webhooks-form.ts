import { useEffect, useRef, useState } from "react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { ConnectorWebhook } from "@traycer/protocol/environment/connector-webhooks";
import { webhookOutcomeOf } from "@/components/task-bots/bot-triggers/webhook/use-webhook-actions";
import type { WebhookText } from "@/components/task-bots/bot-triggers/webhook/webhook-actions";
import { useWebhookPressStore } from "@/components/task-bots/bot-triggers/webhook/webhook-press-store";
import { webhookFailure } from "@/components/task-bots/bot-triggers/webhook/webhook-status";
import type { BotWebhookOpening } from "@/components/task-bots/bot-settings-dialog-store";
import { isBotConnectorNotFound } from "@/hooks/bot-connectors/bot-connector-settings-read";
import {
  useBotWebhooksQuery,
  useBotWebhookWriteMutation,
} from "@/hooks/bot-connectors/use-bot-webhooks";
import { useWriteSlot } from "@/hooks/use-write-slot";

/** What is typed in a webhook's open row and not saved. */
export interface WebhookDraft extends WebhookText {
  readonly bindingId: string;
  /** The stored text the person started from. */
  readonly from: WebhookText;
}

/** A webhook drawn in the place of the list, or in its open row. */
interface WebhookView {
  readonly openId: string | null;
  readonly requestsId: string | null;
  /** The row that takes the focus once it is drawn: what had it is gone. */
  readonly focusId: string | null;
}

/** The webhooks of the bot whose settings are open, and what is open or typed there. */
export interface BotWebhooksForm {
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
  /** Adds one at once, open and ready to copy; calls `added` when it is there. */
  readonly add: (added: () => void) => void;
  readonly openId: string | null;
  readonly toggle: (bindingId: string) => void;
  readonly open: (bindingId: string) => void;
  /** The webhook whose recent requests are shown, or null for the list. */
  readonly requestsOf: ConnectorWebhook | null;
  readonly showRequests: (bindingId: string) => void;
  readonly hideRequests: () => void;
  readonly focusId: string | null;
  readonly focusRow: (bindingId: string) => void;
  readonly rowFocused: () => void;
  /** What is typed and not saved, or null. */
  readonly draft: WebhookDraft | null;
  readonly type: (webhook: ConnectorWebhook, text: WebhookText) => void;
  readonly dropDraft: () => void;
  /** Runs `then` now, or once the person has agreed to lose what they typed. */
  readonly leave: (then: () => void) => void;
  readonly question: {
    readonly opener: HTMLElement | null;
    readonly keep: () => void;
    readonly discard: () => void;
  } | null;
}

function sameText(one: WebhookText, other: WebhookText): boolean {
  return one.name === other.name && one.instruction === other.instruction;
}

const NO_WEBHOOKS: ReadonlyArray<ConnectorWebhook> = [];

export function useBotWebhooksForm(args: {
  readonly bot: ConnectorBotKey;
  readonly hostId: string;
  readonly canEdit: boolean;
  readonly removalsOnly: boolean;
  /** What the settings were opened at, or null for the list. */
  readonly opening: BotWebhookOpening | null;
}): BotWebhooksForm {
  const { bot, canEdit, opening } = args;
  const query = useBotWebhooksQuery(bot, true);
  const webhooks = query.data ?? NO_WEBHOOKS;
  // A server without webhooks answers "not found"; other services stay.
  const unknown = query.isError && isBotConnectorNotFound(query.error);
  const [view, setView] = useState<WebhookView>(() => openingView(opening));
  const text = useWebhookDraft(webhooks, canEdit);
  const { leave } = text;
  const adding = useAddWebhook(bot, (bindingId) =>
    setView({ openId: bindingId, requestsId: null, focusId: bindingId }),
  );
  const offered = canEdit && !args.removalsOnly && query.isSuccess;
  useAddAtOpening(opening?.kind === "add" && offered, adding.add);

  return {
    bot,
    hostId: args.hostId,
    canEdit,
    removalsOnly: args.removalsOnly,
    webhooks,
    loading: query.isPending,
    failed: query.isError && query.data === undefined && !unknown,
    fetching: query.isFetching,
    retry: () => {
      void query.refetch();
    },
    offered,
    adding: adding.busy,
    addFailure: adding.failure,
    add: adding.add,
    openId: view.openId,
    toggle: (bindingId) =>
      leave(() =>
        setView((shown) => ({
          ...shown,
          openId: shown.openId === bindingId ? null : bindingId,
        })),
      ),
    open: (bindingId) => setView((shown) => ({ ...shown, openId: bindingId })),
    requestsOf: canEdit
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

/** What is typed in a webhook's row, and the question before it is lost. */
function useWebhookDraft(
  webhooks: ReadonlyArray<ConnectorWebhook>,
  canEdit: boolean,
): Pick<
  BotWebhooksForm,
  "draft" | "type" | "dropDraft" | "leave" | "question"
> {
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
  const leave = (then: () => void): void => {
    if (draft === null) {
      then();
      return;
    }
    const active = document.activeElement;
    setAsking({ opener: active instanceof HTMLElement ? active : null, then });
  };
  return {
    draft,
    type: (webhook, text) => {
      const stored = { name: webhook.name, instruction: webhook.instruction };
      const from = typed?.bindingId === webhook.bindingId ? typed.from : stored;
      setTyped(
        sameText(text, from)
          ? null
          : { ...text, bindingId: webhook.bindingId, from },
      );
    },
    dropDraft: () => setTyped(null),
    leave,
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

function openingView(opening: BotWebhookOpening | null): WebhookView {
  if (opening === null || opening.kind === "add") {
    return { openId: null, requestsId: null, focusId: null };
  }
  return opening.kind === "requests"
    ? { openId: null, requestsId: opening.bindingId, focusId: null }
    : { openId: opening.bindingId, requestsId: null, focusId: null };
}

/** Adds a webhook by hand. A press after a failure asks for the same one again. */
function useAddWebhook(
  bot: ConnectorBotKey,
  onAdded: (bindingId: string) => void,
): {
  readonly busy: boolean;
  readonly failure: string | null;
  readonly add: (added: () => void) => void;
} {
  const { mutateAsync } = useBotWebhookWriteMutation(bot);
  const slot = useWriteSlot<"add">();
  const asked = useRef<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const setToCopy = useWebhookPressStore((state) => state.setToCopy);
  return {
    busy: slot.holder !== null,
    failure,
    add: (added) => {
      const release = slot.take("add");
      if (release === null) return;
      setFailure(null);
      const bindingId = asked.current ?? crypto.randomUUID();
      asked.current = bindingId;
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
            asked.current = null;
            setToCopy(bindingId, ["address", "key"]);
            onAdded(bindingId);
            added();
          },
          (error: unknown) =>
            setFailure(
              webhookFailure(
                "Couldn’t add the webhook",
                webhookOutcomeOf(error) === "offline",
              ),
            ),
        )
        .finally(release);
    },
  };
}

/** Adds the webhook the settings were opened for, once the bot's are known. */
function useAddAtOpening(
  ready: boolean,
  add: (added: () => void) => void,
): void {
  const started = useRef(false);
  useEffect(() => {
    if (!ready || started.current) return;
    started.current = true;
    add(() => undefined);
  }, [ready, add]);
}
