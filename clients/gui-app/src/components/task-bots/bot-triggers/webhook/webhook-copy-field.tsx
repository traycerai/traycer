import type { ReactNode } from "react";
import type { ConnectorWebhook } from "@traycer/protocol/environment/connector-webhooks";
import type { WebhookActions } from "@/components/task-bots/bot-triggers/webhook/webhook-actions";
import {
  maskedKey,
  maskedKeyName,
  shownAddress,
} from "@/components/task-bots/bot-triggers/webhook/webhook-mask";
import {
  useWebhookPressStore,
  type WebhookCopyPart,
} from "@/components/task-bots/bot-triggers/webhook/webhook-press-store";
import { isAfter } from "@/components/task-bots/bot-triggers/webhook/webhook-status";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { isBotConnectorOutage } from "@/hooks/bot-connectors/bot-connector-settings-read";
import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";
import { writeClipboardTextWhenReady } from "@/lib/native-clipboard";

const COPIED_MS = 2_000;

const ANNOUNCED = {
  address: "Address copied",
  key: "Key copied",
} as const satisfies Record<WebhookCopyPart, string>;

/**
 * A Copy button whose text may still be on its way. The write starts in the
 * press itself, because a phone refuses one that starts after a wait.
 */
export function WebhookCopyButton(props: {
  readonly label: "Copy" | "Copy as header";
  /** What is copied, as named to a screen reader: `address`, `key`. */
  readonly part: WebhookCopyPart;
  readonly text: () => Promise<string>;
  readonly primary: boolean;
  readonly className: string | undefined;
  readonly onCopied: () => void;
  readonly onFailed: (offline: boolean) => void;
}) {
  const { label, part, text, onCopied, onFailed } = props;
  const { copied, copyWith } = useClipboardCopy({
    resetMs: COPIED_MS,
    onSuccess: onCopied,
    onError: null,
  });
  return (
    <>
      <Button
        type="button"
        size="default-touch"
        variant={props.primary ? "default" : "outline"}
        className={props.className}
        aria-label={!copied && label === "Copy" ? `Copy ${part}` : undefined}
        onClick={() => {
          copyWith(async () => {
            const asked = text();
            try {
              await writeClipboardTextWhenReady(asked);
            } catch (error) {
              onFailed(
                await asked.then(
                  () => false,
                  (reason: unknown) => isBotConnectorOutage(reason),
                ),
              );
              throw error;
            }
          });
        }}
      >
        {copied ? "Copied" : label}
      </Button>
      <span role="status" className="sr-only">
        {copied ? ANNOUNCED[part] : null}
      </span>
    </>
  );
}

function CopyLine(props: {
  readonly label: "Address" | "Key";
  readonly name: string;
  readonly shown: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 items-center gap-2">
      <span
        aria-hidden
        className="w-13.5 shrink-0 text-ui-xs text-muted-foreground"
      >
        {props.label}
      </span>
      <Input
        readOnly
        size="sm"
        font="mono"
        aria-label={props.name}
        value={props.shown}
        className="min-w-0 flex-1 pointer-coarse:h-11"
      />
      {props.children}
    </div>
  );
}

/** A webhook's address and key as two lines to copy, on its card and in its open row. */
export function WebhookAddressAndKey(props: {
  readonly webhook: ConnectorWebhook;
  readonly actions: WebhookActions;
}) {
  const { webhook, actions } = props;
  const { bindingId, address } = webhook;
  const toCopy = useWebhookPressStore((state) => state.toCopy[bindingId]);
  const next =
    toCopy === undefined || isAfter(webhook.lastDelivered, toCopy.since)
      ? undefined
      : toCopy.parts[0];
  const markCopied = useWebhookPressStore((state) => state.markCopied);
  const addressHidden = webhook.keyKind === "none";
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {address === null ? null : (
        <CopyLine
          label="Address"
          name={
            addressHidden ? `Address ending in ${address.slice(-4)}` : "Address"
          }
          shown={shownAddress(address, addressHidden)}
        >
          <WebhookCopyButton
            label="Copy"
            part="address"
            text={() => Promise.resolve(address)}
            primary={next === "address"}
            className="min-w-16.5"
            onCopied={() => markCopied(bindingId, "address")}
            onFailed={actions.copyFailed}
          />
        </CopyLine>
      )}
      {webhook.keyKind === "key" ? (
        <CopyLine
          label="Key"
          name={maskedKeyName(webhook)}
          shown={maskedKey(webhook)}
        >
          <WebhookCopyButton
            label="Copy"
            part="key"
            text={actions.revealKey}
            primary={next === "key"}
            className="min-w-16.5"
            onCopied={() => markCopied(bindingId, "key")}
            onFailed={actions.copyFailed}
          />
        </CopyLine>
      ) : null}
      {webhook.keyKind === "tool" ? (
        <CopyLine
          label="Key"
          name="Key: the tool’s own secret"
          shown="The tool’s own secret"
        >
          {null}
        </CopyLine>
      ) : null}
    </div>
  );
}
