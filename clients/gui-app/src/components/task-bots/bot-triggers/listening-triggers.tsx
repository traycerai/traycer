import type { ReactNode } from "react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { ConnectorPlaceRow } from "@traycer/protocol/environment/connector-places";
import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import { LEVEL_LABELS } from "@/components/task-bots/bot-channels/listening/listening-levels";
import { ListeningRow } from "@/components/task-bots/bot-channels/listening/listening-row";
import { LISTENING_WORDS } from "@/components/task-bots/bot-channels/listening/listening-names";
import { ServiceTitle } from "@/components/task-bots/bot-triggers/bot-trigger-service";
import type { PlacesProvider } from "@/hooks/bot-connectors/use-bot-places";

/**
 * The places where a post reaches the bot without its name in it. They are
 * changed in Channels, so here they are only read.
 */
export function ListeningTriggers(props: {
  readonly bot: ConnectorBotKey;
  readonly provider: PlacesProvider;
  readonly rows: readonly ConnectorPlaceRow[];
}): ReactNode {
  const { bot, rows } = props;
  if (rows.length === 0) return null;
  const service = connectorProviderLabel(props.provider);
  return (
    <div
      role="group"
      aria-label={`Listening in ${service}`}
      className="flex flex-col gap-3"
    >
      <ServiceTitle provider={service} account="" />
      <ul className="flex min-w-0 flex-col divide-y divide-border/60 rounded-lg border border-border/60 px-3">
        {rows.map((row) => (
          <ListeningRow
            words={LISTENING_WORDS}
            key={JSON.stringify([row.place, row.thread])}
            bot={bot}
            row={row}
            dense={false}
          >
            <span className="shrink-0 text-ui-xs text-muted-foreground">
              {LEVEL_LABELS[row.level]}
            </span>
          </ListeningRow>
        ))}
      </ul>
    </div>
  );
}
