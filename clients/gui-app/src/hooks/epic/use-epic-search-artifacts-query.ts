import { useMemo } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { EpicArtifactKind } from "@traycer/protocol/common/registry";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostRpcRegistry } from "@/lib/host";
import {
  useHostQuery,
  type HostQueryResult,
} from "@/hooks/host/use-host-query";

const EPIC_SEARCH_ARTIFACTS_LIMIT = 50;

/**
 * Titles, logical artifact paths, and bodies. Paths are searched because agents
 * routinely print an artifact's slug chain (`tickets/sweep-dialog-discovery`)
 * and users paste that back to find it; the host ranks the logical path, never
 * the physical `index.md` mirror layout.
 */
const ARTIFACT_SEARCH_FIELDS = Object.freeze({
  title: true,
  path: true,
  body: true,
});

export interface UseEpicSearchArtifactsArgs {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly epicId: string;
  readonly query: string;
  /** POSIX subtree relative to the artifact root, or `null` for the whole Epic. */
  readonly subtreePath: string | null;
  readonly enabled: boolean;
}

interface UseKindFilteredEpicSearchArtifactsArgs extends UseEpicSearchArtifactsArgs {
  readonly kindFilter: {
    readonly kinds: readonly EpicArtifactKind[];
    readonly cacheKeyIdentity: readonly unknown[];
  };
}

/**
 * Scoped, host-ranked artifact search over one Epic (`epic.searchArtifacts`).
 * Titles are Fuse-ranked over authoritative artifact metadata and bodies are
 * ripgrep-matched over the Epic's on-disk Markdown mirror - the renderer never
 * loads or scans Markdown itself.
 *
 * The query key starts with the host, method and request. A kind-filtered
 * search also supplies its view's authority identity. When the scope changes,
 * late replies still land in the previous scope's cache slot. `keepPreviousData` is intentionally NOT
 * used: `data` for the current key is therefore only ever this exact scope's
 * result, and the consumer owns same-scope retention across keystrokes so a
 * prior Epic/host/subtree result can never render.
 *
 * `epic.searchArtifacts` is an optional (non-floor) capability: an old host
 * rejects with `E_HOST_UNSUPPORTED`, surfaced here as `query.error.code` for
 * the consumer to render a degraded state without a toast.
 */
export function useEpicSearchArtifacts(
  args: UseEpicSearchArtifactsArgs | UseKindFilteredEpicSearchArtifactsArgs,
): HostQueryResult<ResponseOfMethod<HostRpcRegistry, "epic.searchArtifacts">> {
  const trimmedQuery = args.query.trim();
  const { subtreePath } = args;
  const filter = "kindFilter" in args ? args.kindFilter : null;
  const kinds = filter?.kinds;
  const params = useMemo(
    () => ({
      epicId: args.epicId,
      query: trimmedQuery,
      fields: ARTIFACT_SEARCH_FIELDS,
      filters: {
        kinds: kinds === undefined ? null : [...kinds],
        statuses: null,
        subtreePath,
      },
      limit: EPIC_SEARCH_ARTIFACTS_LIMIT,
    }),
    [args.epicId, trimmedQuery, kinds, subtreePath],
  );

  return useHostQuery<HostRpcRegistry, "epic.searchArtifacts">({
    cacheKeyIdentity: filter?.cacheKeyIdentity,
    client: args.client,
    method: "epic.searchArtifacts",
    params,
    options: {
      enabled: args.enabled && trimmedQuery.length > 0 && kinds?.length !== 0,
      staleTime: 5_000,
    },
  });
}
