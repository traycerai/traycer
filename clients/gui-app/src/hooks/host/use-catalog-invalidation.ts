import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import {
  CATALOG_STREAM_METHOD,
  type CatalogOpenRequest,
} from "@traycer/protocol/host/catalog-stream";
import { subscribeCatalog } from "@traycer-clients/shared/host-transport/catalog-stream-client";
import { useSurfaceHostStreamBinding } from "@/hooks/host/use-surface-host-stream-binding";
import {
  readStreamClientViewer,
  useStreamMethodSupportFor,
} from "@/lib/host/stream-runtime-context";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";

export function useCatalogInvalidation({
  catalog,
  epicId,
  hostId,
  userId,
  enabled,
  query,
}: CatalogOpenRequest & {
  readonly hostId: string | null;
  readonly userId: string | null;
  readonly enabled: boolean;
  readonly query: {
    readonly isFetched: boolean;
    readonly data: { readonly scope: string | null } | undefined;
  };
}): void {
  const queryClient = useQueryClient();
  const binding = useSurfaceHostStreamBinding(hostId);
  const client = binding?.hostId === hostId ? binding.wsStreamClient : null;
  // An invalidation during an initial read can be folded into that older read.
  // Subscribe once it settles so the attach hint starts a fresh snapshot.
  const active =
    enabled && query.isFetched && query.data?.scope !== "local-only";
  const supported =
    useStreamMethodSupportFor(client, CATALOG_STREAM_METHOD) !== "unsupported";
  useEffect(() => {
    if (
      !active ||
      !supported ||
      client === null ||
      hostId === null ||
      userId === null ||
      readStreamClientViewer(client) !== userId
    )
      return;
    const queryKey =
      catalog === "browser"
        ? hostQueryKeys.browserCatalog(hostId, epicId, userId)
        : hostQueryKeys.simulatorCatalog(hostId, epicId, userId);
    return subscribeCatalog(client, { catalog, epicId }, () => {
      void queryClient.invalidateQueries({ queryKey, exact: true });
    });
  }, [active, catalog, client, epicId, hostId, queryClient, supported, userId]);
}
