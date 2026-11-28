import { useCallback, useState } from "react";
import type {
  EpicListFileArtifactVersionsResponse,
  FileArtifactVersion,
} from "@traycer/protocol/host/epic/file-artifact-versions";
import type { ArtifactObjectRef } from "@traycer/protocol/persistence/epic/artifacts";
import type { ArtifactProjection } from "@/stores/epics/open-epic/types";
import type { EpicArtifactRef } from "@/stores/epics/canvas/types";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useEpicViewTabId } from "@/components/epic-canvas/view-tab-context";
import { useTabHostId } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { useTabHostClient } from "@/hooks/host/use-tab-host-client";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { useHostQuery } from "@/hooks/host/use-host-query";
import { keepPreviousDataForSameHost } from "@/hooks/host/keep-previous-data-same-host";
import {
  artifactVersionPaging,
  type ArtifactVersionState,
} from "@/hooks/epic/artifact-version-state";

export interface FileArtifactVersionState extends ArtifactVersionState<
  FileArtifactVersion,
  EpicListFileArtifactVersionsResponse
> {
  /** The object on show: the pinned version's, else the live file's. */
  readonly object: ArtifactObjectRef | null;
}

/** A file tile's version: the pin its tab holds, which a pick rewrites. */
export function useEpicFileArtifactVersion(props: {
  readonly epicId: string;
  readonly node: EpicArtifactRef;
  readonly artifact: ArtifactProjection | null;
}): FileArtifactVersionState {
  const client = useTabHostClient();
  const hostId = useTabHostId();
  const viewTabId = useEpicViewTabId();
  const supported = useHostSupportsMethod(
    hostId,
    "epic.listFileArtifactVersions",
  );
  const [before, setBefore] = useState<string | undefined>(undefined);
  const isFile = props.artifact?.kind === "file";
  const live = liveFileObject(props.artifact);
  const history = useHostQuery({
    client,
    method: "epic.listFileArtifactVersions",
    params: {
      epicId: props.epicId,
      artifactId: props.node.id,
      before,
      limit: 20,
    },
    cacheKeyIdentity: [live?.sha256 ?? null],
    options: {
      enabled: supported && viewTabId !== null && isFile,
      // A page fetch keeps the shown page, so the current version's number
      // never drops out of the button or the menu while it loads.
      placeholderData: keepPreviousDataForSameHost(hostId),
    },
  });
  const currentVersionNumber = history.data?.currentVersionNumber ?? null;
  const selectedVersion = selectedFileVersion(
    props.node.fileVersion ?? null,
    currentVersionNumber,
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
    selectionAvailable: viewTabId !== null,
    selectVersion,
    supported,
    history,
    ...artifactVersionPaging(before, setBefore, history.data?.nextCursor),
  };
}

function liveFileObject(
  artifact: ArtifactProjection | null,
): ArtifactObjectRef | null {
  if (artifact?.kind !== "file") return null;
  return artifact.object ?? null;
}

/**
 * The pin, or `null` for Latest. A pin on the version the file holds now is
 * Latest, so the current version is never tinted or left without a checked
 * row in the menu.
 */
function selectedFileVersion(
  pinned: FileArtifactVersion | null,
  currentVersionNumber: number | null,
): FileArtifactVersion | null {
  if (pinned === null || pinned.versionNumber === currentVersionNumber)
    return null;
  return pinned;
}
