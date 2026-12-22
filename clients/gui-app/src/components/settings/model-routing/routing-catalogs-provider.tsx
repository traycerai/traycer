import { useEffect, useState, type ReactNode } from "react";
import { replaceEqualDeep } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { GuiAgentModelOption } from "@traycer/protocol/host/agent/gui/unary-schemas";
import type { GuiHarnessId } from "@traycer/protocol/host/agent/shared";
import type { HostRpcRegistry } from "@/lib/host";
import {
  NO_CATALOGS,
  RoutingCatalogsContext,
  type RoutingCatalogs,
} from "./routing-catalogs";
import { useProviderModels } from "./use-provider-models";

function CatalogReader(props: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly harnessId: GuiHarnessId;
  readonly onRead: (
    harnessId: GuiHarnessId,
    models: readonly GuiAgentModelOption[],
  ) => void;
}): null {
  const { client, harnessId, onRead } = props;
  const { models, loaded } = useProviderModels(
    client,
    harnessId,
    client !== null,
  );
  useEffect(() => {
    if (loaded) onRead(harnessId, models);
  }, [harnessId, loaded, models, onRead]);
  return null;
}

/** Reads each provider the page names once, for every card and rail row below. */
export function RoutingCatalogsProvider(props: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly harnessIds: readonly GuiHarnessId[];
  readonly children: ReactNode;
}): ReactNode {
  const [catalogs, setCatalogs] = useState<RoutingCatalogs>(NO_CATALOGS);
  const [onRead] = useState(
    () =>
      (harnessId: GuiHarnessId, models: readonly GuiAgentModelOption[]): void =>
        setCatalogs((current) => {
          const held = current.get(harnessId);
          const next = replaceEqualDeep(held, models);
          return next === held
            ? current
            : new Map(current).set(harnessId, next);
        }),
  );
  return (
    <>
      {props.harnessIds.map((harnessId) => (
        <CatalogReader
          key={harnessId}
          client={props.client}
          harnessId={harnessId}
          onRead={onRead}
        />
      ))}
      <RoutingCatalogsContext.Provider
        value={props.client === null ? NO_CATALOGS : catalogs}
      >
        {props.children}
      </RoutingCatalogsContext.Provider>
    </>
  );
}
