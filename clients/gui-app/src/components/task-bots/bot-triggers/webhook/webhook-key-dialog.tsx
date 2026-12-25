import { useId, useState, type ReactNode } from "react";
import type {
  ConnectorWebhook,
  ConnectorWebhookKeyKind,
} from "@traycer/protocol/environment/connector-webhooks";
import type {
  WebhookActions,
  WebhookKeyChange,
} from "@/components/task-bots/bot-triggers/webhook/webhook-actions";
import { WebhookCopyButton } from "@/components/task-bots/bot-triggers/webhook/webhook-copy-field";
import {
  useLostReplacement,
  type LostReplacement,
} from "@/components/task-bots/bot-triggers/webhook/use-lost-replacement";
import {
  maskedKey,
  maskedKeyName,
} from "@/components/task-bots/bot-triggers/webhook/webhook-mask";
import { useWebhookPressStore } from "@/components/task-bots/bot-triggers/webhook/webhook-press-store";
import { webhookFailure } from "@/components/task-bots/bot-triggers/webhook/webhook-status";
import { WebhookWords } from "@/components/task-bots/bot-triggers/webhook/webhook-status-line";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { cn } from "@/lib/utils";

const STOPS = {
  key: "Traycer’s key stops working",
  tool: "The tool’s own secret stops working",
  none: "The address alone stops working",
} as const satisfies Record<ConnectorWebhookKeyKind, string>;

const CHANGE_LABEL = {
  key: "Use Traycer’s key",
  tool: "Use this secret",
  none: "Turn off key",
} as const satisfies Record<ConnectorWebhookKeyKind, string>;

/** What an option says under its name; a chosen one adds what stops working. */
function optionLine(
  option: ConnectorWebhookKeyKind,
  chosen: boolean,
  current: ConnectorWebhookKeyKind,
): string | null {
  const changes = chosen && option !== current;
  switch (option) {
    case "key":
      return changes ? STOPS[current] : null;
    case "tool": {
      const words = "For a tool that makes its own, such as Stripe";
      return changes ? `${words}. ${STOPS[current]}` : words;
    }
    case "none": {
      const words = "A new address alone starts the bot";
      if (!changes) return words;
      return current === "tool"
        ? `${words}. The old address and secret stop working`
        : `${words}. The old address and key stop working`;
    }
  }
}

/** Which key the webhook takes, and the key itself to copy or replace. */
export function WebhookKeyDialog(props: {
  readonly webhook: ConnectorWebhook;
  readonly actions: WebhookActions;
  readonly open: boolean;
  readonly returnFocusTo: HTMLElement | null;
  /** Whether it is back from "Replace key?", which its Replace button opened. */
  readonly focusReplace: boolean;
  readonly onClose: () => void;
  /** The webhook takes a key of this kind now. */
  readonly onChanged: (keyKind: ConnectorWebhookKeyKind) => void;
  readonly onReplace: () => void;
  readonly onCloseAutoFocus: ((event: Event) => void) | undefined;
}) {
  const writing = props.actions.writing === "key";
  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => {
        if (!open && !writing) props.onClose();
      }}
    >
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        className="w-[min(92vw,27.5rem)] sm:max-w-md"
        data-testid="webhook-key-dialog"
        returnFocusTo={props.returnFocusTo}
        onCloseAutoFocus={props.onCloseAutoFocus}
        onOpenAutoFocus={(event) => {
          if (!props.focusReplace || !(event.target instanceof HTMLElement))
            return;
          const replace = event.target.querySelector<HTMLElement>(
            "[data-webhook-replace-key]",
          );
          if (replace === null) return;
          event.preventDefault();
          replace.focus();
        }}
      >
        <DialogTitle className="min-w-0 wrap-anywhere">
          Key for {props.webhook.name}
        </DialogTitle>
        <KeyForm
          webhook={props.webhook}
          actions={props.actions}
          onClose={props.onClose}
          onChanged={props.onChanged}
          onReplace={props.onReplace}
        />
      </DialogContent>
    </Dialog>
  );
}

function KeyForm(props: {
  readonly webhook: ConnectorWebhook;
  readonly actions: WebhookActions;
  readonly onClose: () => void;
  readonly onChanged: (keyKind: ConnectorWebhookKeyKind) => void;
  readonly onReplace: () => void;
}) {
  const { webhook, actions, onChanged } = props;
  const current = webhook.keyKind;
  const [choice, setChoice] = useState<ConnectorWebhookKeyKind>(current);
  const [secret, setSecret] = useState("");
  const [failure, setFailure] = useState<{
    readonly text: string;
    readonly lost: LostReplacement<ConnectorWebhookKeyKind> | null;
  } | null>(null);
  useLostReplacement(failure?.lost ?? null, webhook, onChanged);
  const markCopied = useWebhookPressStore((state) => state.markCopied);
  const writing = actions.writing !== null;
  const change = keyChange(choice, secret, current);
  // The tool's secret in use can only be replaced, so it asks for nothing
  // until a new one is typed.
  const offersChange = choice !== current || change !== null;

  const press = (): void => {
    if (change === null || writing) return;
    setFailure(null);
    void actions.changeKey(change).then((outcome) => {
      if (outcome === "done") {
        onChanged(change.keyKind);
        return;
      }
      if (outcome === "held") return;
      const offline = outcome === "offline";
      setFailure({
        text: webhookFailure("Couldn’t change the key", offline),
        lost: offline ? { what: change.keyKind, before: webhook } : null,
      });
    });
  };
  const copyFailed = (offline: boolean): void =>
    setFailure({ text: webhookFailure("Couldn’t copy", offline), lost: null });
  const copyKey = {
    part: "key",
    primary: false,
    className: undefined,
    onCopied: () => {
      setFailure(null);
      markCopied(webhook.bindingId, "key");
    },
    onFailed: copyFailed,
  } as const;

  return (
    <form
      className="flex min-w-0 flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        press();
      }}
    >
      <RadioGroup
        aria-label={`Key for ${webhook.name}`}
        value={choice}
        disabled={writing}
        onValueChange={(value) => {
          if (value !== "key" && value !== "tool" && value !== "none") return;
          setChoice(value);
          setFailure(null);
        }}
      >
        <KeyOption option="key" choice={choice} current={current}>
          {current === "key" ? (
            <>
              <Input
                readOnly
                size="sm"
                font="mono"
                aria-label={maskedKeyName(webhook)}
                value={maskedKey(webhook)}
                className="pointer-coarse:h-11"
              />
              <div className="flex flex-wrap gap-2">
                <WebhookCopyButton
                  {...copyKey}
                  label="Copy"
                  text={actions.revealKey}
                />
                <WebhookCopyButton
                  {...copyKey}
                  label="Copy as header"
                  text={async () =>
                    `Authorization: Bearer ${await actions.revealKey()}`
                  }
                />
                <Button
                  type="button"
                  size="default-touch"
                  variant="outline"
                  data-webhook-replace-key=""
                  onClick={props.onReplace}
                >
                  Replace
                </Button>
              </div>
            </>
          ) : null}
        </KeyOption>
        <KeyOption option="tool" choice={choice} current={current}>
          <Input
            type="password"
            autoComplete="off"
            aria-label="The tool’s secret"
            placeholder="Paste it here"
            value={secret}
            readOnly={writing}
            onChange={(event) => setSecret(event.target.value)}
            className="pointer-coarse:h-11"
          />
        </KeyOption>
        <KeyOption option="none" choice={choice} current={current}>
          {null}
        </KeyOption>
      </RadioGroup>
      {failure === null ? null : (
        <div role="alert">
          <WebhookWords tone="bad">{failure.text}</WebhookWords>
        </div>
      )}
      <div className="flex justify-end gap-2">
        <Button
          type="button"
          size="default-touch"
          variant="ghost"
          disabled={writing}
          onClick={props.onClose}
        >
          {offersChange ? "Cancel" : "Close"}
        </Button>
        {offersChange ? (
          <Button
            type="submit"
            size="default-touch"
            variant="destructive"
            disabled={change === null}
            aria-disabled={writing ? true : undefined}
          >
            {actions.writing === "key" ? (
              <AgentSpinningDots
                className={undefined}
                testId="webhook-key-pending"
                variant={undefined}
                tone="inherit"
              />
            ) : null}
            {CHANGE_LABEL[choice]}
          </Button>
        ) : null}
      </div>
    </form>
  );
}

/** What the red button would send, or null while there is nothing to change to. */
function keyChange(
  choice: ConnectorWebhookKeyKind,
  secret: string,
  current: ConnectorWebhookKeyKind,
): WebhookKeyChange | null {
  if (choice === "tool") {
    const toolSecret = secret.trim();
    return toolSecret === "" ? null : { keyKind: "tool", toolSecret };
  }
  return choice === current ? null : { keyKind: choice };
}

function KeyOption(props: {
  readonly option: ConnectorWebhookKeyKind;
  readonly choice: ConnectorWebhookKeyKind;
  readonly current: ConnectorWebhookKeyKind;
  readonly children: ReactNode;
}) {
  const { option } = props;
  const id = useId();
  const chosen = option === props.choice;
  const words = optionLine(option, chosen, props.current);
  return (
    <div
      className={cn(
        "flex min-w-0 flex-col rounded-lg border",
        chosen && "border-primary",
      )}
    >
      <label
        htmlFor={id}
        className="flex min-h-11 cursor-pointer items-start gap-3 px-3 py-2.75"
      >
        <RadioGroupItem
          id={id}
          value={option}
          aria-labelledby={`${id}-name`}
          aria-describedby={words === null ? undefined : `${id}-line`}
          className="mt-0.5"
        />
        <span className="flex min-w-0 flex-col gap-0.5">
          <span id={`${id}-name`} className="text-ui-sm">
            {OPTION_NAME[option]}
          </span>
          {words === null ? null : (
            <span
              id={`${id}-line`}
              className="text-ui-xs text-muted-foreground"
            >
              {words}
            </span>
          )}
        </span>
      </label>
      {chosen && props.children !== null ? (
        <div className="flex min-w-0 flex-col gap-2 pr-3 pb-3 pl-10">
          {props.children}
        </div>
      ) : null}
    </div>
  );
}

const OPTION_NAME = {
  key: "Traycer’s key",
  tool: "The tool’s own secret",
  none: "No key",
} as const satisfies Record<ConnectorWebhookKeyKind, string>;
