import { useCallback, useState } from "react";
import type {
  EpicListFileArtifactVersionsResponse,
  FileArtifactVersion,
} from "@traycer/protocol/host/epic/file-artifact-versions";
import type { EpicIndexLocalObjectRef } from "@traycer/protocol/host/epic/index-subscribe";
import type { EpicArtifactRef } from "@/stores/epics/canvas/types";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useEpicViewTabId } from "@/components/epic-canvas/view-tab-context";
import { useTabHostId } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { useTabHostClient } from "@/hooks/host/use-tab-host-client";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import {
  useHostQuery,
  useHostQueryEntryHash,
} from "@/hooks/host/use-host-query";
import {
  artifactVersionPaging,
  artifactVersionsAvailability,
  useLiveCurrentVersionNumber,
  useVersionPagePlaceholder,
  type ArtifactVersionState,
} from "@/hooks/epic/artifact-version-state";

export interface FileArtifactVersionState extends ArtifactVersionState<
  FileArtifactVersion,
  EpicListFileArtifactVersionsResponse
> {
  /** The object on show: the pinned version's, else the live file's. */
  readonly object: EpicIndexLocalObjectRef | null;
}

/** A file tile's version: the pin its tab holds, which a pick rewrites. */
export function useEpicFileArtifactVersion(props: {
  readonly epicId: string;
  readonly node: EpicArtifactRef;
  /** Whether the artifact is a file, whose history is listed. */
  readonly file: boolean;
  /** The object the file holds now, `null` where none is known. */
  readonly live: EpicIndexLocalObjectRef | null;
}): FileArtifactVersionState {
  const client = useTabHostClient();
  const hostId = useTabHostId();
  const viewTabId = useEpicViewTabId();
  const availability = artifactVersionsAvailability({
    supported: useHostSupportsMethod(hostId, "epic.listFileArtifactVersions"),
    hostId,
  });
  const [before, setBefore] = useState<string | undefined>(undefined);
  const { live } = props;
  const list = {
    epicId: props.epicId,
    artifactId: props.node.id,
    limit: 20,
  };
  // A file is on show here before the server has accepted it, and until then
  // the list still names the version before it as the current one. The status
  // changes on acceptance, so the list is asked again.
  const cacheKeyIdentity = [live?.sha256 ?? null, live?.status ?? null];
  const firstPageHash = useHostQueryEntryHash({
    client,
    method: "epic.listFileArtifactVersions",
    params: { ...list, before: undefined },
    cacheKeyIdentity,
  });
  const placeholderData = useVersionPagePlaceholder(firstPageHash);
  const history = useHostQuery({
    client,
    method: "epic.listFileArtifactVersions",
    params: { ...list, before },
    cacheKeyIdentity,
    options: {
      enabled: availability === "available" && viewTabId !== null && props.file,
      placeholderData,
    },
  });
  const currentVersionNumber = useLiveCurrentVersionNumber(
    history.data,
    firstPageHash,
    (version) => version.object.sha256 === live?.sha256,
  );
  const selectedVersion = selectedFileVersion(
    props.node.fileVersion ?? null,
    currentVersionNumber,
    live,
  );
  const { instanceId } = props.node;
  const selectVersion = useCallback(
    (version: FileArtifactVersion | null): void => {
      if (viewTabId === null) return;
      useEpicCanvasStore
        .getState()
        .updateFileArtifactVersionInTab(viewTabId, instanceId, version);
    },
    [viewTabId, instanceId],
  );
  return {
    // A listed version names only published objects: the chain records a
    // state once its bytes are in the cloud.
    object:
      selectedVersion === null
        ? live
        : { ...selectedVersion.object, status: "published" },
    selectedVersion,
    selectedVersionNumber: selectedVersion?.versionNumber ?? null,
    currentVersionNumber,
    // A file pin is always picked from the list, so it names its version.
    undecided: false,
    selectionAvailable: viewTabId !== null,
    selectVersion,
    availability,
    history,
    ...artifactVersionPaging(before, setBefore, history.data?.nextCursor),
  };
}

/**
 * The pin, or `null` for Latest. A pin on the version the file holds now is
 * Latest, so the current version is never tinted or left without a checked
 * row in the menu. Both the number and the bytes must agree: a list read for
 * earlier content can still name its own current version.
 */
function selectedFileVersion(
  pinned: FileArtifactVersion | null,
  currentVersionNumber: number | null,
  live: EpicIndexLocalObjectRef | null,
): FileArtifactVersion | null {
  if (
    pinned === null ||
    (pinned.versionNumber === currentVersionNumber &&
      pinned.object.sha256 === live?.sha256)
  )
    return null;
  return pinned;
}
