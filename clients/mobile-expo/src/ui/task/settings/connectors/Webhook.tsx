import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { IssuedBotWebhook } from "@traycer-clients/shared/host-client/bot-connector-settings";
import { useLayoutEffect, useState } from "react";
import { ActivityIndicator } from "react-native";
import { isBotConnectorOutage } from "@/hooks/bot-connectors/bot-connector-settings-read";
import {
  useBotWebhookCreateMutation,
  useBotWebhookQuery,
  useBotWebhookRemoveMutation,
} from "@/hooks/bot-connectors/use-bot-webhook";
import { useAppearance } from "../../../appearance";
import { Group, Row, SkeletonRows } from "../../../shell/rows";
import { CopyRow, Problem } from "./parts";

/**
 * The bot's webhook: Create, its URL, its key once, and Remove. The key lives
 * only in this view's memory; no read returns it.
 */
export function Webhook({
  bot,
  canEdit,
  canCreate,
  pending,
  setAwaitingDisplay,
  installKey,
}: {
  bot: ConnectorBotKey;
  canEdit: boolean;
  canCreate: boolean;
  pending: boolean;
  setAwaitingDisplay: (waiting: boolean) => void;
  installKey: string | null;
}) {
  const { colors } = useAppearance();
  const read = useBotWebhookQuery(bot);
  const create = useBotWebhookCreateMutation(bot);
  const remove = useBotWebhookRemoveMutation(bot);
  const { key, setIssued, awaitingDisplay } = useIssuedKey(
    installKey,
    read.isError && !isBotConnectorOutage(read.error)
      ? undefined
      : read.data?.installKey,
    read.isSuccess,
  );
  // Only the view that made a key can lose it unseen to Save, so leaving
  // releases Save even if the list of services never catches up.
  useLayoutEffect(() => {
    if (!awaitingDisplay) return;
    setAwaitingDisplay(true);
    return () => setAwaitingDisplay(false);
  }, [awaitingDisplay, setAwaitingDisplay]);
  if (read.isPending)
    return (
      <Group title="Webhook">
        <SkeletonRows count={1} />
      </Group>
    );
  if (read.isError)
    return (
      <Problem
        line="Couldn’t load the webhook."
        tone="error"
        action={{
          label: "Retry",
          disabled: read.isFetching,
          onPress: () => void read.refetch(),
        }}
      />
    );
  const webhook = read.data;
  const spinner = pending ? (
    <ActivityIndicator size="small" color={colors.muted} />
  ) : undefined;
  const offered = canEdit && (webhook !== null || canCreate);
  const failure = create.isError
    ? "Couldn’t create the webhook."
    : remove.isError
      ? "Couldn’t remove the webhook."
      : null;
  if (webhook === null && !offered && failure === null) return null;
  return (
    <Group
      title="Webhook"
      footer={
        key !== null
          ? "Copy the key before closing. You won’t see it again."
          : !offered
            ? undefined
            : webhook === null
              ? "Create takes effect immediately. The key is shown only once."
              : "Remove takes effect immediately."
      }
    >
      {webhook !== null && (
        <CopyRow title="URL" subtitle={webhook.url} copy={webhook.url} />
      )}
      {key !== null && <CopyRow title="Key" subtitle={key} copy={key} />}
      {failure !== null && <Row title={failure} tone="error" />}
      {offered &&
        (webhook === null ? (
          <Row
            title="Create"
            symbol="plus"
            tone="accent"
            trailing={spinner}
            disabled={pending}
            onPress={() => create.mutate(undefined, { onSuccess: setIssued })}
          />
        ) : (
          <Row
            title="Remove"
            symbol="trash"
            tone="error"
            trailing={spinner}
            disabled={pending}
            onPress={() =>
              remove.mutate(undefined, { onSuccess: () => setIssued(null) })
            }
          />
        ))}
    </Group>
  );
}

/**
 * Remembers the install the list of services named at the press of Create.
 * After a quick second Create the list can still name the removed one. Once it
 * names the new one, neither the old name nor a stale address brings a key
 * back.
 */
function useIssuedKey(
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
    readonly lastListed: string | null;
    readonly displayed: boolean;
  } | null>(null);
  const setIssued = (issued: IssuedBotWebhook | null): void =>
    setView(
      issued === null
        ? null
        : { issued, lastListed: installKey, displayed: false },
    );
  if (view === null) return { key: null, awaitingDisplay: false, setIssued };

  const { issued, lastListed } = view;
  const matches = installKey === issued.installKey;
  const awaitingFirst =
    lastListed !== issued.installKey &&
    (installKey === lastListed || installKey === null);
  if (addressInstallKey !== issued.installKey || (!matches && !awaitingFirst)) {
    setView(null);
    return { key: null, awaitingDisplay: false, setIssued };
  }
  // A failed address read keeps the matching install while the view shows only
  // Retry, so only a render that offers the key counts as shown.
  const visible = addressReady && (matches || installKey === null);
  const displayed = view.displayed || visible;
  if (installKey !== lastListed || displayed !== view.displayed)
    setView({ issued, lastListed: installKey, displayed });
  return {
    key: visible ? issued.key : null,
    awaitingDisplay: !displayed,
    setIssued,
  };
}
