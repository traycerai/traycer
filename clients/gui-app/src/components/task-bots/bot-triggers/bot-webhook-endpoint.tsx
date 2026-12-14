import { useLayoutEffect, useState } from "react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { IssuedBotWebhook } from "@traycer-clients/shared/host-client/bot-connector-settings";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { isBotConnectorOutage } from "@/hooks/bot-connectors/bot-connector-settings-read";
import {
  useBotWebhookCreateMutation,
  useBotWebhookQuery,
  useBotWebhookRemoveMutation,
} from "@/hooks/bot-connectors/use-bot-webhook";
import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";

/**
 * The bot's generic webhook: Create, its URL, the key once as created, and
 * Remove. The key lives only in this view's memory; no read returns it.
 */
export function BotWebhookEndpoint(props: {
  readonly bot: ConnectorBotKey;
  readonly canEdit: boolean;
  readonly pending: boolean;
  readonly setAwaitingDisplay: (waiting: boolean) => void;
  readonly installKey: string | null;
}) {
  const read = useBotWebhookQuery(props.bot);
  const create = useBotWebhookCreateMutation(props.bot);
  const remove = useBotWebhookRemoveMutation(props.bot);
  const { key, setIssued, awaitingDisplay } = useIssuedWebhookKey(
    props.installKey,
    read.isError && !isBotConnectorOutage(read.error)
      ? undefined
      : read.data?.installKey,
    read.isSuccess,
  );
  // Only the issuing view can lose an unseen key to Save. Its unmount
  // releases the block even if the old descriptor never catches up.
  const { setAwaitingDisplay } = props;
  useLayoutEffect(() => {
    if (!awaitingDisplay) return;
    setAwaitingDisplay(true);
    return () => setAwaitingDisplay(false);
  }, [awaitingDisplay, setAwaitingDisplay]);
  if (read.isPending) {
    return (
      <AgentSpinningDots
        className={undefined}
        testId="bot-webhook-loading"
        variant={undefined}
        tone="muted"
      />
    );
  }
  if (read.isError) {
    return (
      <div className="flex items-center gap-2">
        <span className="text-ui-xs text-destructive">
          Couldn&apos;t load the webhook.
        </span>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          disabled={read.isFetching}
          onClick={() => {
            void read.refetch();
          }}
        >
          Retry
        </Button>
      </div>
    );
  }
  const webhook = read.data;
  return (
    <div className="flex flex-col gap-3">
      {webhook === null ? null : (
        <CopyField
          key={webhook.installKey}
          label="URL"
          value={webhook.url}
          testId="bot-webhook-url"
        />
      )}
      {key === null ? null : (
        <CopyField label="Key" value={key} testId="bot-webhook-key" />
      )}
      {props.canEdit ? (
        <Button
          type="button"
          size="xs"
          variant="outline"
          className="self-start"
          disabled={props.pending}
          data-testid={
            webhook === null ? "bot-webhook-create" : "bot-webhook-remove"
          }
          onClick={() => {
            if (webhook === null) {
              create.mutate(undefined, { onSuccess: setIssued });
            } else {
              remove.mutate(undefined, { onSuccess: () => setIssued(null) });
            }
          }}
        >
          {props.pending ? (
            <AgentSpinningDots
              className={undefined}
              testId="bot-webhook-pending"
              variant={undefined}
              tone="inherit"
            />
          ) : null}
          {webhook === null ? "Create" : "Remove"}
        </Button>
      ) : null}
      {create.isError ? (
        <p role="alert" className="text-ui-xs text-destructive">
          Couldn&apos;t create the webhook.
        </p>
      ) : null}
      {remove.isError ? (
        <p role="alert" className="text-ui-xs text-destructive">
          Couldn&apos;t remove the webhook.
        </p>
      ) : null}
    </div>
  );
}

/**
 * Remember the descriptor seen at the Create press. After a quick reissue
 * it can still name the removed install. Once the new install is advertised,
 * neither the old descriptor nor a stale address can restore its key.
 */
function useIssuedWebhookKey(
  installKey: string | null,
  addressInstallKey: string | undefined,
  addressReady: boolean,
): {
  readonly key: string | null;
  readonly awaitingDisplay: boolean;
  readonly setIssued: (value: IssuedBotWebhook | null) => void;
} {
  const [view, setView] = useState<{
    readonly issued: IssuedBotWebhook;
    readonly lastDescriptor: string | null;
    readonly displayed: boolean;
  } | null>(null);
  const setIssued = (issued: IssuedBotWebhook | null): void => {
    setView(
      issued === null
        ? null
        : { issued, lastDescriptor: installKey, displayed: false },
    );
  };
  if (view === null) return { key: null, awaitingDisplay: false, setIssued };

  const { issued, lastDescriptor } = view;
  const matches = installKey === issued.installKey;
  const awaitingFirstAdvertisement =
    lastDescriptor !== issued.installKey &&
    (installKey === lastDescriptor || installKey === null);
  if (
    addressInstallKey !== issued.installKey ||
    (!matches && !awaitingFirstAdvertisement)
  ) {
    setView(null);
    return { key: null, awaitingDisplay: false, setIssued };
  }
  // A failed address refresh can retain the matching install in the cache
  // while the view shows only Retry. Count only a render with Copy Key.
  const visible = addressReady && (matches || installKey === null);
  const displayed = view.displayed || visible;
  if (installKey !== lastDescriptor || displayed !== view.displayed)
    setView({ issued, lastDescriptor: installKey, displayed });
  return {
    key: visible ? issued.key : null,
    awaitingDisplay: !displayed,
    setIssued,
  };
}

function CopyField(props: {
  readonly label: string;
  readonly value: string;
  readonly testId: string;
}) {
  const [failed, setFailed] = useState(false);
  const { copied, copyWith } = useClipboardCopy({
    resetMs: 2_000,
    onSuccess: () => setFailed(false),
    onError: () => setFailed(true),
  });
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <span className="text-ui-xs font-medium text-foreground">
        {props.label}
      </span>
      <div className="flex min-w-0 items-center gap-2">
        <code
          className="min-w-0 flex-1 rounded-md border border-border/60 bg-foreground/3 px-2 py-1 font-mono text-ui-xs break-all"
          data-testid={props.testId}
        >
          {props.value}
        </code>
        <Button
          type="button"
          size="xs"
          variant="outline"
          aria-label={`Copy ${props.label}`}
          onClick={() => {
            copyWith(async () => {
              try {
                await navigator.clipboard.writeText(props.value);
              } catch {
                // The clipboard hook logs a failure; never hand it one
                // raised while writing a credential.
                throw new Error("Couldn't copy.");
              }
            });
          }}
        >
          {copied ? "Copied" : "Copy"}
        </Button>
      </div>
      {failed ? (
        <p role="alert" className="text-ui-xs text-destructive">
          Couldn&apos;t copy.
        </p>
      ) : null}
    </div>
  );
}
