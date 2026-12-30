import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { useCallback, useSyncExternalStore } from "react";
import {
  notifyManager,
  useQueryClient,
  type QueryKey,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";

/** What every listed version carries, whatever the artifact's kind. */
export interface ListedArtifactVersion {
  readonly id: string;
  readonly versionNumber: number;
  /** Only a page is ever shown in a chat, so only its versions carry this. */
  readonly shownInChat?: true;
}

/** One page of an artifact's version history, newest first. */
export interface ArtifactVersionPage<Listed extends ListedArtifactVersion> {
  readonly versions: readonly Listed[];
  /** The cursor for the next older page; `null` once the oldest is listed. */
  readonly nextCursor: string | null;
  /** The same on every page. */
  readonly currentVersionNumber: number | null;
}

/**
 * Whether a version history control works on the tile's host:
 * - `"available"`: the host negotiated the methods it reads;
 * - `"disabled"`: Traycer cloud holds the task but did not negotiate history;
 * - `"hidden"`: a computer serves that predates the methods.
 */
export type ArtifactVersionsAvailability = "available" | "disabled" | "hidden";

export function artifactVersionsAvailability(input: {
  readonly supported: boolean;
  readonly hostId: string;
}): ArtifactVersionsAvailability {
  if (input.supported) return "available";
  return input.hostId === POOL_HOST_ID ? "disabled" : "hidden";
}

/** The live version's number, when this list can confirm its identity. */
export function useLiveCurrentVersionNumber<
  Listed extends ListedArtifactVersion,
>(
  page: ArtifactVersionPage<Listed> | undefined,
  firstPageHash: string,
  matchesLive: (version: Listed) => boolean,
): number | null {
  const cache = useQueryClient().getQueryCache();
  const currentVersionNumber = page?.currentVersionNumber ?? null;
  const listed = page?.versions.find(
    (version) => version.versionNumber === currentVersionNumber,
  );
  // An older page can use the newest page's version to identify the live bytes.
  const proofHash =
    currentVersionNumber !== null && listed === undefined
      ? firstPageHash
      : null;
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (proofHash === null) return () => undefined;
      const notify = notifyManager.batchCalls(onChange);
      return cache.subscribe(({ query }) => {
        if (query.queryHash === proofHash) notify();
      });
    },
    [cache, proofHash],
  );
  const readProof = useCallback(
    () =>
      proofHash === null
        ? undefined
        : cache
            .get<ArtifactVersionPage<Listed>>(proofHash)
            ?.state.data?.versions.find(
              (version) => version.versionNumber === currentVersionNumber,
            ),
    [cache, currentVersionNumber, proofHash],
  );
  const proof = useSyncExternalStore(subscribe, readProof, readProof);
  const current = listed ?? proof;
  return current !== undefined && matchesLive(current)
    ? currentVersionNumber
    : null;
}

/**
 * A tile's version history around the version it shows. `Selection` is what a
 * pick hands over and the tab keeps; a listed version is one.
 */
export interface ArtifactVersionState<
  Selection,
  Page extends ArtifactVersionPage<Selection & ListedArtifactVersion>,
> {
  readonly selectedVersion: Selection | null;
  readonly selectedVersionNumber: number | null;
  readonly currentVersionNumber: number | null;
  /**
   * The version on show is a capture nothing has compared with the live
   * content yet, so it is neither Latest nor known to be an older version.
   */
  readonly undecided: boolean;
  readonly selectionAvailable: boolean;
  readonly selectVersion: (version: Selection | null) => void;
  readonly availability: ArtifactVersionsAvailability;
  readonly history: UseQueryResult<Page, HostRpcError>;
  readonly showOlder: () => void;
  readonly showNewest: () => void;
  readonly hasNewer: boolean;
}

/**
 * Paging over the cursor the host returned, never over a count: a page may
 * hold fewer versions than asked for and still have older ones after it.
 */
export function artifactVersionPaging(
  before: string | undefined,
  setBefore: (cursor: string | undefined) => void,
  nextCursor: string | null | undefined,
): {
  readonly hasNewer: boolean;
  readonly showNewest: () => void;
  readonly showOlder: () => void;
} {
  return {
    hasNewer: before !== undefined,
    showNewest: () => setBefore(undefined),
    showOlder: () => {
      if (nextCursor !== undefined && nextCursor !== null)
        setBefore(nextCursor);
    },
  };
}

/**
 * `placeholderData` for a version list: the page on show stays while another
 * page of the same list loads, so the current version's number never drops
 * out of the button or the menu. `firstPageHash` names the list, as the entry
 * its first page reads: the previous query counts only when it differs from
 * that entry in its cursor alone. A page of any other list (another artifact
 * a reused tile showed, or this artifact before its content changed) never
 * stands in for this one.
 */
export function useVersionPagePlaceholder(
  firstPageHash: string,
): <T>(
  previousData: T | undefined,
  previousQuery: { readonly queryKey: QueryKey } | undefined,
) => T | undefined {
  const queryClient = useQueryClient();
  return useCallback(
    <T>(
      previousData: T | undefined,
      previousQuery: { readonly queryKey: QueryKey } | undefined,
    ): T | undefined => {
      if (previousData === undefined || previousQuery === undefined)
        return undefined;
      const previousFirstPage = previousQuery.queryKey.map((part) =>
        typeof part === "object" &&
        part !== null &&
        Object.hasOwn(part, "before")
          ? { ...part, before: undefined }
          : part,
      );
      const sameList =
        queryClient.defaultQueryOptions({ queryKey: previousFirstPage })
          .queryHash === firstPageHash;
      return sameList ? previousData : undefined;
    },
    [queryClient, firstPageHash],
  );
}
