import { useState } from "react";
import type { ConnectorWebhook } from "@traycer/protocol/environment/connector-webhooks";
import type {
  WebhookActions,
  WebhookOutcome,
} from "@/components/task-bots/bot-triggers/webhook/webhook-actions";
import {
  useLostReplacement,
  type LostReplacement,
  type WebhookReplaced,
} from "@/components/task-bots/bot-triggers/webhook/use-lost-replacement";
import { WebhookKeyDialog } from "@/components/task-bots/bot-triggers/webhook/webhook-key-dialog";
import {
  useWebhookPressStore,
  type WebhookCopyPart,
} from "@/components/task-bots/bot-triggers/webhook/webhook-press-store";
import { webhookFailure } from "@/components/task-bots/bot-triggers/webhook/webhook-status";
import { WebhookWords } from "@/components/task-bots/bot-triggers/webhook/webhook-status-line";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";

/** What a webhook's ⋯ menu opens over the page. */
export type WebhookDialog = "key" | "replace-address" | "remove";

interface WebhookDialogsProps {
  readonly webhook: ConnectorWebhook;
  readonly actions: WebhookActions;
  readonly dialog: WebhookDialog | null;
  /** The control that opened it, which closing returns focus to. */
  readonly opener: HTMLElement | null;
  readonly onClose: () => void;
  /** After a new key or address, which its Copy then offers first. */
  readonly onReplaced: () => void;
  readonly onRemoved: () => void;
  /** For an opener that left the page with the webhook. */
  readonly onCloseAutoFocus: ((event: Event) => void) | undefined;
}

/**
 * Which of the Key window and "Replace key?" shows. Each opening is counted: a
 * dialog opened again while its last one still fades out would keep that one's
 * page, and take no focus.
 */
interface KeySwap {
  readonly asking: boolean;
  readonly back: boolean;
  readonly windows: number;
  readonly questions: number;
}

/**
 * The Key window and the questions of one webhook, one at a time: "Replace
 * key?" takes the Key window's place, and Cancel gives it back.
 */
export function WebhookDialogs(props: WebhookDialogsProps) {
  const { webhook, actions, dialog, opener, onClose, onCloseAutoFocus } = props;
  const setToCopy = useWebhookPressStore((state) => state.setToCopy);
  const [swap, setSwap] = useState<KeySwap>({
    asking: false,
    back: false,
    windows: 0,
    questions: 0,
  });
  const closeKey = (): void => {
    setSwap((last) => ({ ...last, asking: false, back: false }));
    onClose();
  };
  const replaced = (what: WebhookReplaced): void => {
    setToCopy(webhook.bindingId, NEW_PARTS[what]);
    closeKey();
    props.onReplaced();
  };
  const asking = dialog === "key" && swap.asking;
  const shared = { webhook, opener, onCloseAutoFocus };
  // While one of the two takes the other's place, the focus is the new one's.
  const onSwapAutoFocus = (event: Event): void => {
    if (dialog === "key") event.preventDefault();
    else onCloseAutoFocus?.(event);
  };
  return (
    <>
      <WebhookKeyDialog
        key={`window-${swap.windows}`}
        webhook={webhook}
        actions={actions}
        open={dialog === "key" && !asking}
        focusReplace={swap.back}
        returnFocusTo={opener}
        onClose={closeKey}
        onChanged={replaced}
        onReplace={() =>
          setSwap((last) => ({
            asking: true,
            back: false,
            windows: last.windows,
            questions: last.questions + 1,
          }))
        }
        onCloseAutoFocus={onSwapAutoFocus}
      />
      <WebhookQuestion
        key={`question-${swap.questions}`}
        {...shared}
        onCloseAutoFocus={onSwapAutoFocus}
        open={asking}
        pending={actions.writing === "key"}
        title="Replace key?"
        line="The old key stops working."
        action="Replace"
        refused="Couldn’t replace · the old key still works"
        replaces="key"
        ask={() => actions.changeKey({ keyKind: "key" })}
        onCancel={() =>
          setSwap((last) => ({
            asking: false,
            back: true,
            windows: last.windows + 1,
            questions: last.questions,
          }))
        }
        onDone={() => replaced("key")}
      />
      <WebhookQuestion
        {...shared}
        open={dialog === "replace-address"}
        pending={actions.writing === "address"}
        title="Replace address?"
        line="The old address stops working."
        action="Replace"
        refused="Couldn’t replace · the old address still works"
        replaces="address"
        ask={actions.replaceAddress}
        onCancel={onClose}
        onDone={() => replaced("address")}
      />
      <WebhookQuestion
        {...shared}
        open={dialog === "remove"}
        pending={actions.writing === "remove"}
        title={`Remove ${webhook.name}?`}
        line="Its address stops working."
        action="Remove"
        refused="Couldn’t remove"
        replaces={null}
        ask={actions.remove}
        onCancel={onClose}
        onDone={() => {
          onClose();
          props.onRemoved();
        }}
      />
    </>
  );
}

/** What there is to copy after it was replaced; no key makes a new address. */
const NEW_PARTS = {
  key: ["key"],
  tool: [],
  none: ["address"],
  address: ["address"],
} as const satisfies Record<WebhookReplaced, ReadonlyArray<WebhookCopyPart>>;

function WebhookQuestion(props: {
  readonly webhook: ConnectorWebhook;
  readonly open: boolean;
  readonly pending: boolean;
  readonly opener: HTMLElement | null;
  readonly title: string;
  /** What stops working. A failure takes its place. */
  readonly line: string;
  readonly action: "Replace" | "Remove";
  /** Said when the server refused, and so changed nothing. */
  readonly refused: string;
  /** What it replaces, or null where it removes the webhook. */
  readonly replaces: WebhookReplaced | null;
  readonly ask: () => Promise<WebhookOutcome>;
  readonly onCancel: () => void;
  readonly onDone: () => void;
  readonly onCloseAutoFocus: ((event: Event) => void) | undefined;
}) {
  const { webhook, replaces } = props;
  const [failure, setFailure] = useState<{
    readonly text: string;
    readonly lost: LostReplacement<WebhookReplaced> | null;
  } | null>(null);
  const close = (then: () => void): void => {
    setFailure(null);
    then();
  };
  useLostReplacement(failure?.lost ?? null, webhook, () => close(props.onDone));
  return (
    <ConfirmDestructiveDialog
      open={props.open}
      onOpenChange={(open) => {
        if (!open) close(props.onCancel);
      }}
      returnFocusTo={props.opener}
      onCloseAutoFocus={props.onCloseAutoFocus}
      title={props.title}
      description={
        failure === null ? (
          props.line
        ) : (
          <span role="alert">
            <WebhookWords tone="bad">{failure.text}</WebhookWords>
          </span>
        )
      }
      cascadeSummary={null}
      actionLabel={props.action}
      isPending={props.pending}
      blockedReason={null}
      onConfirm={() => {
        setFailure(null);
        void props.ask().then((outcome) => {
          if (outcome === "done") close(props.onDone);
          else if (outcome === "offline") {
            setFailure({
              text: webhookFailure(
                `Couldn’t ${props.action.toLowerCase()}`,
                true,
              ),
              lost:
                replaces === null ? null : { what: replaces, before: webhook },
            });
          } else if (outcome !== "held") {
            setFailure({ text: props.refused, lost: null });
          }
        });
      }}
    />
  );
}
