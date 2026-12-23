import { useEffect, useState, type ReactNode } from "react";
import { replaceEqualDeep } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { GuiHarnessId } from "@traycer/protocol/host/agent/shared";
import type { HostRpcRegistry } from "@/lib/host";
import {
  NO_CATALOGS,
  RoutingCatalogsContext,
  type RoutingCatalog,
  type RoutingCatalogs,
} from "./routing-catalogs";
import { useProviderModels } from "./use-provider-models";

type OnCatalogRead = (
  hostId: string | null,
  harnessId: GuiHarnessId,
  catalog: RoutingCatalog,
) => void;

function CatalogReader(props: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly hostId: string | null;
  readonly harnessId: GuiHarnessId;
  readonly onRead: OnCatalogRead;
}): null {
  const { client, hostId, harnessId, onRead } = props;
  const { models, accountsPending, error, loaded } = useProviderModels(
    client,
    harnessId,
    client !== null,
  );
  const pending = accountsPending > 0;
  const complete = !pending && error === null;
  // A list that failed outright is an answer too: nothing more is on its way.
  const answered = loaded || error !== null;
  useEffect(() => {
    if (answered) onRead(hostId, harnessId, { models, pending, complete });
  }, [answered, complete, harnessId, hostId, models, onRead, pending]);
  return null;
}

/** The lists read so far, and the computer that gave them. */
interface ReadCatalogs {
  readonly hostId: string | null;
  readonly catalogs: RoutingCatalogs;
}

/** Reads each provider the page names once, for every card and rail row below. */
export function RoutingCatalogsProvider(props: {
  readonly client: HostClient<HostRpcRegistry> | null;
  /** The answering computer; another one's lists are dropped at once. */
  readonly hostId: string | null;
  readonly harnessIds: readonly GuiHarnessId[];
  readonly children: ReactNode;
}): ReactNode {
  const { client, hostId } = props;
  const [read, setRead] = useState<ReadCatalogs>({
    hostId,
    catalogs: NO_CATALOGS,
  });
  const [onRead] = useState(
    (): OnCatalogRead =>
      (
        from: string | null,
        harnessId: GuiHarnessId,
        catalog: RoutingCatalog,
      ): void =>
        setRead((current) => {
          const catalogs =
            current.hostId === from ? current.catalogs : NO_CATALOGS;
          const held = catalogs.get(harnessId);
          const next = replaceEqualDeep(held, catalog);
          return next === held
            ? current
            : {
                hostId: from,
                catalogs: new Map(catalogs).set(harnessId, next),
              };
        }),
  );
  return (
    <>
      {props.harnessIds.map((harnessId) => (
        <CatalogReader
          key={`${hostId ?? ""}:${harnessId}`}
          client={client}
          hostId={hostId}
          harnessId={harnessId}
          onRead={onRead}
        />
      ))}
      <RoutingCatalogsContext.Provider
        value={
          client === null || read.hostId !== hostId
            ? NO_CATALOGS
            : read.catalogs
        }
      >
        {props.children}
      </RoutingCatalogsContext.Provider>
    </>
  );
}
