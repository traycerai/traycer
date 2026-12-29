import { useLayoutEffect, useRef } from "react";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import {
  connectorKey,
  returnView,
  type ConnectorPress,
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

/** `attempt_failed` leaves an attempt that says why; `failed` never got that far. */
export type ServicePageEnd = ReturnEnd | "failed" | "attempt_failed";

/** What a service's page is asked for. */
type ServicePageAsk = Pick<
  Extract<ConnectorPress["target"], { readonly kind: "service" }>,
  "reconnect" | "person"
>;

interface ServicePageTrip {
  /** Reads the service as it stands when its page opens. */
  readonly ask: (service: EnvironmentConnectorSummary) => ServicePageAsk;
  /** Told once, and again for each time a failed attempt is tried again. */
  readonly onEnd: (end: ServicePageEnd) => void;
}

interface ServicePage {
  /** The environment the bot's computer is in. Null while that isn't known. */
  readonly environmentId: string | null;
  /** The service there. Undefined while it isn't read. */
  readonly service: EnvironmentConnectorSummary | undefined;
  /** Whether it can't be read, or isn't offered there. */
  readonly unreadable: boolean;
  /** The attempt to connect it there, whoever started it. */
  readonly attempt: ReturnView | null;
  readonly open: (trip: ServicePageTrip) => void;
}

/** A service's own page, opened from a bot's window for the bot's computer. */
export function useServicePage(
  hostId: string,
  catalogueId: string,
  name: string,
): ServicePage {
  const client = useHostClientForHostId(hostId);
  const placement = useHostOwnEnvironment(client, hostId, true);
  const { environmentId } = placement;
  const services = useConnectorServices(environmentId);
  const read = useRenderedConnectorServicesRead(services.answer);
  const service = services.data?.connectors.find(
    (row) => row.catalogueId === catalogueId,
  );
  const shown = useRef<string | null>(null);
  const latest = useRef({ read, service });
  useLayoutEffect(() => {
    latest.current = { read, service };
  });
  useLayoutEffect(() => {
    shown.current = environmentId;
    return () => {
      shown.current = null;
    };
  }, [environmentId]);

  const open = ({ ask, onEnd }: ServicePageTrip): void => {
    const { read: pressed, service: row } = latest.current;
    const environment = shown.current;
    if (environment === null || pressed === null || row === undefined) {
      onEnd("failed");
      return;
    }
    const lifetime = (): boolean =>
      shown.current === environment &&
      pressed.cloud.onOriginSignIn() &&
      pressed.auth.currentAuthEra().identity === pressed.viewerId;
    let told = false;
    const tell = (end: ServicePageEnd): void => {
      if (told) return;
      // Its row can try it again, for this same press.
      told = end !== "attempt_failed";
      onEnd(end);
    };
    void connectFromSettings({
      environmentId: environment,
      cloud: pressed.cloud,
      read: pressed,
      name,
      target: { kind: "service", row, ...ask(row) },
      current: () => pressed.accessCurrent() && lifetime(),
      lifetime,
      refused: (_code, _serverId, attempt) =>
        tell(attempt === null ? "failed" : "attempt_failed"),
      ended: tell,
      needsBots: true,
    }).finally(() => {
      if (returnView(connectorKey(environment, catalogueId, null)) === null)
        tell("failed");
    });
  };
  return {
    environmentId,
    service,
    unreadable:
      service === undefined &&
      (placement.failed ||
        (placement.resolved && environmentId === null) ||
        services.accessRefused ||
        services.isError ||
        services.isSuccess),
    attempt: useConnectorReturn(environmentId, catalogueId, null),
    open,
  };
}
