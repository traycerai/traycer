import { useLayoutEffect, useRef, useState } from "react";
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
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";

const GITLAB = "gitlab";

export interface GitlabConnect {
  /** The attempt this bot was pressed for, open or failed. */
  readonly attempt: ReturnView | null;
  /** Why the last press opened nothing. */
  readonly refusal: string | null;
  readonly dismissRefusal: () => void;
  /** Null while this person can't connect GitLab, or it isn't known yet. */
  readonly press: (() => void) | null;
  readonly environment: string | null;
}

/** Connects GitLab from a bot's own row, without leaving its settings. */
export function useGitlabConnect(args: {
  readonly bot: ConnectorBotKey;
  /** The bot's own computer. */
  readonly hostId: string;
  /** GitLab isn't connected yet, and this person may edit the bot. */
  readonly enabled: boolean;
  readonly connected: () => void;
}): GitlabConnect {
  const { bot, hostId, enabled, connected } = args;
  const client = useHostClientForHostId(hostId);
  const placement = useHostOwnEnvironment(client, hostId, enabled);
  const { environmentId } = placement;
  const environments = useEnvironmentListQuery(
    enabled && environmentId !== null,
  );
  const descriptor = environments.data?.environments.find(
    (entry) => entry.environmentId === environmentId,
  );
  const mayConnect =
    enabled &&
    descriptor !== undefined &&
    mayChangeConfiguration(configurationRoleOf(descriptor));
  const services = useConnectorServices(mayConnect ? environmentId : null);
  const rendered = useRenderedConnectorServicesRead(services.answer);
  const row = services.data?.connectors.find(
    (connector) => connector.catalogueId === GITLAB,
  );
  const connect = useUnifiedConnectorConnect();
  const view = useConnectorReturn(environmentId, GITLAB, null);
  const attempt =
    view !== null && view.bots.some((pressed) => sameConnectorBot(pressed, bot))
      ? view
      : null;
  const [refusal, setRefusal] = useState<string | null>(null);
  const shown = useLiveFlag(true);
  const allowed = useLiveFlag(mayConnect);
  const pressed = useRef(false);
  // An attempt of this bot's own takes the press's place on the row.
  useLayoutEffect(() => {
    if (attempt !== null) pressed.current = false;
  }, [attempt]);
  const ready =
    mayConnect && connect !== null && (rendered !== null || services.isError);
  return {
    attempt,
    refusal,
    dismissRefusal: () => setRefusal(null),
    environment: descriptor?.label ?? null,
    press: ready
      ? () => {
          if (pressed.current) return;
          setRefusal(null);
          if (rendered === null || row === undefined) {
            setRefusal(CONNECT_FAILED);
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
              forBots: [{ bot, connected }],
              // A failed attempt stays on the row with a line of its own.
              refused: (code, failed) => {
                if (failed === null) setRefusal(connectRefusalLine(code));
              },
            }),
          )
            .catch(() => setRefusal(CONNECT_FAILED))
            .finally(() => {
              pressed.current = false;
            });
        }
      : null,
  };
}
