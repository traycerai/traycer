import { useLayoutEffect, useRef } from "react";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import { useUnifiedConnectorConnect } from "@/components/chat/segments/connector-proposal-connect";
import {
  configurationRoleOf,
  mayChangeConfiguration,
  useLiveFlag,
} from "@/components/settings/environment/configuration-source";
import {
  CONNECT_FAILED,
  connectRefusalLine,
} from "@/components/settings/environment/connector-refusal";
import type { ReturnView } from "@/components/settings/environment/connector-return-broker";
import { useConnectorReturn } from "@/components/settings/environment/use-connector-return";
import { sameConnectorBot } from "@/hooks/bot-connectors/connector-bot-key";
import {
  useConnectorServices,
  useRenderedConnectorServicesRead,
} from "@/hooks/environment/use-connector-services";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { useHostOwnEnvironment } from "@/hooks/environment/use-host-own-environment";
import { useConnectableHostIds } from "@/hooks/host/use-connectable-host-ids";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";

const GITLAB = "gitlab";

export interface GitlabConnect {
  /** The attempt this bot was pressed for, open or failed. */
  readonly attempt: ReturnView | null;
  /** Null while this person can't connect GitLab from here. */
  readonly press: (() => void) | null;
  /** Whether they can is still being read. */
  readonly reading: boolean;
  readonly environment: string | null;
}

interface ConnectPlace {
  readonly environmentId: string | null;
  readonly environment: string | null;
  readonly mayConnect: boolean;
  readonly reading: boolean;
}

/** The environment of a bot's own computer, and what this person may do there. */
function useConnectPlace(hostId: string, enabled: boolean): ConnectPlace {
  const client = useHostClientForHostId(hostId);
  const placement = useHostOwnEnvironment(
    client,
    hostId,
    enabled ? "at-once" : false,
  );
  const { environmentId } = placement;
  const environments = useEnvironmentListQuery(
    enabled && environmentId !== null ? "at-once" : false,
  );
  const descriptor = environments.data?.environments.find(
    (entry) => entry.environmentId === environmentId,
  );
  const computers = useConnectableHostIds();
  // A computer that can't be reached never says where it is.
  const placing =
    !placement.resolved &&
    !placement.failed &&
    (!computers.resolved || computers.hostIds.includes(hostId));
  return {
    environmentId,
    environment: descriptor?.label ?? null,
    mayConnect:
      enabled &&
      descriptor !== undefined &&
      mayChangeConfiguration(configurationRoleOf(descriptor)),
    reading: placing || (environmentId !== null && environments.isPending),
  };
}

/** Connects GitLab from a bot's own row, without leaving its settings. */
export function useGitlabConnect(args: {
  readonly bot: ConnectorBotKey;
  /** The bot's own computer. */
  readonly hostId: string;
  /** GitLab isn't connected yet, and this person may edit the bot. */
  readonly enabled: boolean;
  readonly connected: () => void;
  /** Why a press opened nothing. */
  readonly refused: (line: string) => void;
}): GitlabConnect {
  const { bot, hostId, enabled, connected, refused } = args;
  const place = useConnectPlace(hostId, enabled);
  const { environmentId, mayConnect } = place;
  const services = useConnectorServices(mayConnect ? environmentId : null);
  const rendered = useRenderedConnectorServicesRead(services.answer);
  const row = services.data?.connectors.find(
    (connector) => connector.catalogueId === GITLAB,
  );
  const connect = useUnifiedConnectorConnect();
  const reading =
    place.reading || (mayConnect && rendered === null && !services.isError);
  const view = useConnectorReturn(environmentId, GITLAB, null);
  const attempt =
    view !== null && view.bots.some((pressed) => sameConnectorBot(pressed, bot))
      ? view
      : null;
  const shown = useLiveFlag(true);
  const allowed = useLiveFlag(mayConnect);
  const pressed = useRef(false);
  // An attempt of this bot's own takes the press's place on the row.
  useLayoutEffect(() => {
    if (attempt !== null) pressed.current = false;
  }, [attempt]);
  const ready = mayConnect && connect !== null && !reading;
  return {
    attempt,
    environment: place.environment,
    reading,
    press: ready
      ? () => {
          if (pressed.current) return;
          if (rendered === null || row === undefined) {
            refused(CONNECT_FAILED);
            void services.refetch();
            return;
          }
          pressed.current = true;
          const lifetime = (): boolean =>
            shown() &&
            allowed() &&
            rendered.cloud.onOriginSignIn() &&
            rendered.auth.currentAuthEra().identity === rendered.viewerId;
          void Promise.resolve(
            connect({
              environmentId: rendered.environmentId,
              catalogueId: GITLAB,
              current: () => lifetime() && rendered.accessCurrent(),
              lifetime,
              captured: rendered,
              row,
              forBot: {
                bot,
                ended: (end) => {
                  if (end === "connected") connected();
                },
              },
              // A failed attempt stays on the row with a line of its own.
              refused: (code, failed) => {
                if (failed === null) refused(connectRefusalLine(code));
              },
            }),
          )
            .catch(() => refused(CONNECT_FAILED))
            .finally(() => {
              pressed.current = false;
            });
        }
      : null,
  };
}
