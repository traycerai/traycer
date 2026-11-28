import type { UseQueryResult } from "@tanstack/react-query";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";

/** What every listed version carries, whatever the artifact's kind. */
export interface ListedArtifactVersion {
  readonly id: string;
  readonly versionNumber: number;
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
  readonly selectionAvailable: boolean;
  readonly selectVersion: (version: Selection | null) => void;
  readonly supported: boolean;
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
