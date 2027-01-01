import type { ReactNode } from "react";
import type { ConnectorWebhook } from "@traycer/protocol/environment/connector-webhooks";
import { useNextToCopy } from "@/components/task-bots/bot-triggers/webhook/use-next-to-copy";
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
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { isBotConnectorOutage } from "@/hooks/bot-connectors/bot-connector-settings-read";
import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { writeClipboardTextWhenReady } from "@/lib/native-clipboard";
import { cn } from "@/lib/utils";

const COPIED_MS = 2_000;

const ANNOUNCED = {
  address: { asking: "Copying address", done: "Address copied" },
  key: { asking: "Copying key", done: "Key copied" },
} as const satisfies Record<WebhookCopyPart, Record<"asking" | "done", string>>;

/**
 * A Copy button that shows it is working while it asks for its text. The write
 * starts in the press itself, because a phone refuses one that starts after a
 * wait.
 */
export function WebhookCopyButton(props: {
  readonly label: "Copy" | "Copy as header";
  /** What is copied, as named to a screen reader: `address`, `key`. */
  readonly part: WebhookCopyPart;
  /** The text, or how to ask for it. */
  readonly text: string | (() => Promise<string>);
  readonly primary: boolean;
  readonly onCopied: () => void;
  readonly onFailed: (offline: boolean) => void;
}) {
  const { label, part, text, onCopied, onFailed } = props;
  const { copied, copyWith } = useClipboardCopy({
    resetMs: COPIED_MS,
    onSuccess: onCopied,
    onError: null,
  });
  const slot = useWriteSlot<"copy">();
  const asking = typeof text !== "string" && slot.holder !== null;
  const done = copied && !asking;
  const name = label === "Copy" ? `Copy ${part}` : label;
  return (
    <>
      <Button
        type="button"
        data-copy={part}
        size="default-touch"
        variant={props.primary ? "default" : "outline"}
        className="relative"
        aria-label={done ? undefined : name}
        aria-disabled={asking ? true : undefined}
        onClick={() => {
          const release = slot.take("copy");
          if (release === null) return;
          copyWith(async () => {
            const asked =
              typeof text === "string" ? Promise.resolve(text) : text();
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
            } finally {
              release();
            }
          });
        }}
      >
        {asking ? (
          <AgentSpinningDots
            className="absolute"
            testId={undefined}
            variant={undefined}
            tone="inherit"
          />
        ) : null}
        {/* As wide as its longest word, so no word moves the buttons beside it. */}
        <span
          data-longest={label === "Copy" ? "Copied" : label}
          className={cn(
            "grid text-center before:invisible before:h-0 before:overflow-hidden before:content-[attr(data-longest)]",
            asking && "opacity-0",
          )}
        >
          {copied ? "Copied" : label}
        </span>
      </Button>
      <span role="status" className="sr-only">
        {asking ? ANNOUNCED[part].asking : null}
        {done ? ANNOUNCED[part].done : null}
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
    <div className="flex min-w-0 items-center gap-2 @max-[14rem]/webhook:flex-col @max-[14rem]/webhook:items-stretch">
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
        className="min-w-0 flex-1 pointer-coarse:h-11 @max-[14rem]/webhook:flex-none"
      />
      {props.children}
    </div>
  );
}

export function WebhookAddressAndKey(props: {
  readonly webhook: ConnectorWebhook;
  readonly actions: WebhookActions;
}) {
  const { webhook, actions } = props;
  const { bindingId, address } = webhook;
  const next = useNextToCopy(webhook);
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
            text={address}
            primary={next === "address"}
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
