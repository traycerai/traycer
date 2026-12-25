import { useLayoutEffect, useRef } from "react";
import {
  connectorKey,
  returnActions,
  returnView,
  type ReturnEnd,
  type ReturnView,
} from "@/components/settings/environment/connector-return-broker";
import { connectFromSettings } from "@/components/settings/environment/unified-connector-connect";
import { useConnectorReturn } from "@/components/settings/environment/use-connector-return";
import {
  useConnectorServices,
  useRenderedConnectorServicesRead,
} from "@/hooks/environment/use-connector-services";
import { useHostOwnEnvironment } from "@/hooks/environment/use-host-own-environment";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";

const CATALOGUE_ID = "slack";

/** `attempt_failed` leaves an attempt that says why; `failed` never got that far. */
type SlackPageEnd = ReturnEnd | "failed" | "attempt_failed";

export interface SlackPageTrip {
  /**
   * Where Slack is connected already, its page is asked only who the person
   * is. Otherwise the person connects it, in place of whoever did before.
   */
  readonly onlyPerson: boolean;
  /** The bot whose wait ends if the person cancels there. */
  readonly waitingBot: string | null;
  readonly onEnd: (end: SlackPageEnd) => void;
}

export interface SlackPage {
  /** The trip to Slack's page that is open in the bot's environment. */
  readonly attempt: ReturnView | null;
  readonly open: (trip: SlackPageTrip) => void;
  readonly cancel: (attempt: ReturnView) => Promise<boolean>;
}

/** Slack's own page, opened from a bot's row and followed there. */
export function useSlackPage(hostId: string): SlackPage {
  const client = useHostClientForHostId(hostId);
  const { environmentId } = useHostOwnEnvironment(client, hostId, true);
  const services = useConnectorServices(environmentId);
  const read = useRenderedConnectorServicesRead(services.answer);
  const row = services.data?.connectors.find(
    (service) => service.catalogueId === CATALOGUE_ID,
  );
  const shown = useRef<string | null>(null);
  const latest = useRef({ read, row });
  useLayoutEffect(() => {
    latest.current = { read, row };
  });
  useLayoutEffect(() => {
    shown.current = environmentId;
    return () => {
      shown.current = null;
    };
  }, [environmentId]);

  const open = ({ onlyPerson, waitingBot, onEnd }: SlackPageTrip): void => {
    const { read: pressed, row: slack } = latest.current;
    const environment = shown.current;
    if (environment === null || pressed === null || slack === undefined) {
      onEnd("failed");
      return;
    }
    const person = onlyPerson && slack.events?.status === "connected";
    const lifetime = (): boolean =>
      shown.current === environment &&
      pressed.cloud.onOriginSignIn() &&
      pressed.auth.currentAuthEra().identity === pressed.viewerId;
    let told = false;
    const tell = (end: SlackPageEnd): void => {
      if (told) return;
      told = true;
      onEnd(end);
    };
    void connectFromSettings({
      environmentId: environment,
      cloud: pressed.cloud,
      read: pressed,
      name: "Slack",
      target: {
        kind: "service",
        row: slack,
        reconnect: !person,
        person,
        ...(waitingBot === null ? {} : { waitingBot }),
      },
      current: () => pressed.accessCurrent() && lifetime(),
      lifetime,
      refused: (_code, _serverId, attempt) =>
        tell(attempt === null ? "failed" : "attempt_failed"),
      ended: tell,
    }).finally(() => {
      const key = connectorKey(environment, CATALOGUE_ID, null);
      if (returnView(key) === null) tell("failed");
    });
  };
  return {
    attempt: useConnectorReturn(environmentId, CATALOGUE_ID, null),
    open,
    cancel: (attempt) => returnActions(attempt).cancelAndWait(),
  };
}
