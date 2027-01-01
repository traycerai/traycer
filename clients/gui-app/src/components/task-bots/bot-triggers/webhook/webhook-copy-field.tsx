import type { ReactNode } from "react";
import { Check, Copy } from "lucide-react";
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
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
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

interface WebhookCopyProps {
  /** What is copied, as named to a screen reader: `address`, `key`. */
  readonly part: WebhookCopyPart;
  /** The text, or how to ask for it. */
  readonly text: string | (() => Promise<string>);
  readonly onCopied: () => void;
  readonly onFailed: (offline: boolean) => void;
}

/**
 * One Copy at a time, which says so while it asks for its text. The write
 * starts in the press itself, because a phone refuses one that starts after a
 * wait.
 */
function useWebhookCopy(props: WebhookCopyProps): {
  readonly asking: boolean;
  readonly done: boolean;
  readonly press: () => void;
} {
  const { text, onCopied, onFailed } = props;
  const { copied, copyWith } = useClipboardCopy({
    resetMs: COPIED_MS,
    onSuccess: onCopied,
    onError: null,
  });
  const slot = useWriteSlot<"copy">();
  const asking = typeof text !== "string" && slot.holder !== null;
  const press = (): void => {
    const release = slot.take("copy");
    if (release === null) return;
    copyWith(async () => {
      const asked = typeof text === "string" ? Promise.resolve(text) : text();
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
  };
  return { asking, done: copied && !asking, press };
}

function CopyStatus(props: {
  readonly part: WebhookCopyPart;
  readonly asking: boolean;
  readonly done: boolean;
}) {
  const words = ANNOUNCED[props.part];
  return (
    <span role="status" className="sr-only">
      {props.asking ? words.asking : null}
      {props.done ? words.done : null}
    </span>
  );
}

/** The Copy of a {@link WebhookValue}. */
export function WebhookCopyIcon(
  props: WebhookCopyProps & { readonly primary: boolean },
) {
  const { part } = props;
  const { asking, done, press } = useWebhookCopy(props);
  const Icon = done ? Check : Copy;
  return (
    <>
      <InputGroupButton
        data-copy={part}
        size="icon-xs-touch"
        variant={props.primary ? "default" : "ghost"}
        aria-label={done ? "Copied" : `Copy ${part}`}
        aria-disabled={asking ? true : undefined}
        onClick={press}
      >
        {asking ? (
          <AgentSpinningDots
            className={undefined}
            testId={undefined}
            variant={undefined}
            tone="inherit"
          />
        ) : (
          <Icon aria-hidden className="size-3.5" />
        )}
      </InputGroupButton>
      <CopyStatus part={part} asking={asking} done={done} />
    </>
  );
}

export function WebhookCopyAsHeader(props: WebhookCopyProps) {
  const { asking, done, press } = useWebhookCopy(props);
  return (
    <>
      <Button
        type="button"
        data-copy={props.part}
        size="default-touch"
        variant="outline"
        className="relative"
        aria-label={done ? undefined : "Copy as header"}
        aria-disabled={asking ? true : undefined}
        onClick={press}
      >
        {asking ? (
          <AgentSpinningDots
            className="absolute"
            testId={undefined}
            variant={undefined}
            tone="inherit"
          />
        ) : null}
        {/* As wide as its longest word, so no word moves the button beside it. */}
        <span
          data-longest="Copy as header"
          className={cn(
            "grid text-center before:invisible before:h-0 before:overflow-hidden before:content-[attr(data-longest)]",
            asking && "opacity-0",
          )}
        >
          {done ? "Copied" : "Copy as header"}
        </span>
      </Button>
      <CopyStatus part={props.part} asking={asking} done={done} />
    </>
  );
}

/** A value to read, with its Copy inside the box. */
export function WebhookValue(props: {
  readonly name: string;
  readonly shown: string;
  readonly children: ReactNode;
}) {
  return (
    <InputGroup className="pointer-coarse:h-auto pointer-coarse:min-h-11">
      <InputGroupInput
        readOnly
        font="mono"
        aria-label={props.name}
        value={props.shown}
        className="pointer-coarse:h-auto pointer-coarse:self-stretch"
      />
      {props.children === null ? null : (
        // Taller than the field, its padding would push the text off centre.
        <InputGroupAddon
          align="inline-end"
          className="-my-1.75 pointer-coarse:has-[>button]:-mr-2"
        >
          {props.children}
        </InputGroupAddon>
      )}
    </InputGroup>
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
      <WebhookValue name={props.name} shown={props.shown}>
        {props.children}
      </WebhookValue>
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
          <WebhookCopyIcon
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
          <WebhookCopyIcon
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
