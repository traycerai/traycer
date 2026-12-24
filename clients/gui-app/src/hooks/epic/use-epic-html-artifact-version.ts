import { useCallback, useEffect, useState } from "react";
import {
  htmlArtifactVersionSelectionSchema,
  htmlArtifactVersionIdentity,
  type EpicListHtmlArtifactVersionsResponse,
  type HtmlArtifactVersion,
  type HtmlArtifactVersionSelection,
} from "@traycer/protocol/host/epic/html-artifact-versions";
import type { ArtifactManifest } from "@/lib/sandbox/artifact-serving";
import type { ArtifactProjection } from "@/stores/epics/open-epic/types";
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
import { useComputerNeededFor } from "@/hooks/host/use-computer-needed";
import {
  artifactVersionPaging,
  artifactVersionsAvailability,
  useLiveCurrentVersionNumber,
  useVersionPagePlaceholder,
  type ArtifactVersionState,
} from "@/hooks/epic/artifact-version-state";

export interface HtmlArtifactVersionState extends ArtifactVersionState<
  HtmlArtifactVersionSelection,
  EpicListHtmlArtifactVersionsResponse
> {
  readonly manifest: ArtifactManifest | null;
  /** null means use the live artifact's entry path. */
  readonly entryPath: string | null;
}

/** A tile's version: the pin its tab holds, which a pick rewrites. */
export function useEpicHtmlArtifactVersion(props: {
  readonly epicId: string;
  readonly node: EpicArtifactRef;
  readonly artifact: ArtifactProjection | null;
}): HtmlArtifactVersionState {
  const viewTabId = useEpicViewTabId();
  const pinToTab = useCallback(
    (selection: HtmlArtifactVersionSelection | null): void => {
      if (viewTabId === null) return;
      useEpicCanvasStore
        .getState()
        .updateHtmlArtifactVersionInTab(
          viewTabId,
          props.node.instanceId,
          selection,
        );
    },
    [viewTabId, props.node.instanceId],
  );
  const pinned = props.node.htmlVersion ?? null;
  const version = useHtmlArtifactVersion({
    epicId: props.epicId,
    artifactId: props.node.id,
    artifact: props.artifact,
    pinned,
    onSelect: pinToTab,
  });
  // The tab keeps the number the history gives its pin, so the label is the
  // same on every page of the menu and after a restart.
  const listedNumber = listedHtmlVersionNumber(
    pinned,
    version.history.data?.versions ?? [],
  );
  const { instanceId } = props.node;
  useEffect(() => {
    if (
      viewTabId === null ||
      pinned === null ||
      listedNumber === null ||
      pinned.versionNumber === listedNumber
    )
      return;
    // Renumber the pin the tab holds now, and only while it is still this
    // version: a pick made since this render keeps the version it chose.
    const store = useEpicCanvasStore.getState();
    const kept = store.canvasByTabId[viewTabId]?.tilesByInstanceId[instanceId];
    if (
      kept?.type !== "html" ||
      kept.htmlVersion === undefined ||
      htmlArtifactVersionIdentity(kept.htmlVersion) !==
        htmlArtifactVersionIdentity(pinned)
    )
      return;
    store.updateHtmlArtifactVersionInTab(viewTabId, instanceId, {
      ...kept.htmlVersion,
      versionNumber: listedNumber,
    });
  }, [viewTabId, instanceId, pinned, listedNumber]);
  return version;
}

/**
 * The version history of an html artifact on the tab's host, around a pin the
 * caller holds: `pinned` is the version on show (`null` for Latest), and a
 * pick hands the caller the new one to hold.
 */
export function useHtmlArtifactVersion(props: {
  readonly epicId: string;
  readonly artifactId: string;
  readonly artifact: ArtifactProjection | null;
  readonly pinned: HtmlArtifactVersionSelection | null;
  readonly onSelect: (version: HtmlArtifactVersionSelection | null) => void;
}): HtmlArtifactVersionState {
  const client = useTabHostClient();
  const hostId = useTabHostId();
  const viewTabId = useEpicViewTabId();
  const availability = artifactVersionsAvailability({
    supported: useHostSupportsMethod(hostId, "epic.listHtmlArtifactVersions"),
    computerNeeded: useComputerNeededFor(
      hostId,
      "epic.listHtmlArtifactVersions",
    ),
  });
  const [before, setBefore] = useState<string | undefined>(undefined);
  const liveSelection = liveHtmlArtifactSelection(props.artifact);
  const pinned = selectedHtmlVersion(props.pinned, props.artifact);
  const list = {
    epicId: props.epicId,
    artifactId: props.artifactId,
    limit: 20,
  };
  const liveIdentity =
    liveSelection === null ? null : htmlArtifactVersionIdentity(liveSelection);
  const cacheKeyIdentity = [liveIdentity];
  const firstPageHash = useHostQueryEntryHash({
    client,
    method: "epic.listHtmlArtifactVersions",
    params: { ...list, before: undefined },
    cacheKeyIdentity,
  });
  const placeholderData = useVersionPagePlaceholder(firstPageHash);
  const enabled =
    availability === "available" &&
    viewTabId !== null &&
    props.artifact?.kind === "html";
  const history = useHostQuery({
    client,
    method: "epic.listHtmlArtifactVersions",
    params: { ...list, before },
    cacheKeyIdentity,
    options: { enabled, placeholderData },
  });
  // The newest page says which version a pin stands for, whatever page is on
  // show: an older one can hold other versions with the pin's files.
  const newest = useHostQuery({
    client,
    method: "epic.listHtmlArtifactVersions",
    params: { ...list, before: undefined },
    cacheKeyIdentity,
    options: { enabled },
  });
  const selectedVersion = selectedHtmlVersion(
    listedHtmlVersionWithFiles(pinned, newest.data?.versions ?? []),
    props.artifact,
  );
  const selectedVersionNumber = numberForHtmlSelection(
    selectedVersion,
    history.data?.versions ?? [],
  );
  const { onSelect } = props;
  const selectVersion = useCallback(
    (selection: HtmlArtifactVersionSelection | null): void => {
      onSelect(
        selection === null
          ? null
          : htmlArtifactVersionSelectionSchema.parse(selection),
      );
    },
    [onSelect],
  );

  const currentVersionNumber = useLiveCurrentVersionNumber(
    history.data,
    firstPageHash,
    (version) => htmlArtifactVersionIdentity(version) === liveIdentity,
  );
  return {
    manifest: selectedVersion?.manifest ?? liveSelection?.manifest ?? null,
    entryPath: selectedVersion?.entryPath ?? null,
    selectedVersion,
    selectedVersionNumber,
    currentVersionNumber,
    selectionAvailable: viewTabId !== null,
    selectVersion,
    availability,
    history,
    ...artifactVersionPaging(before, setBefore, history.data?.nextCursor),
  };
}

/**
 * The pin, or `null` for Latest. A pin on the bundle the artifact serves right
 * now IS Latest, whatever put it there, so a viewer never tints the current
 * version, locks its comments or lists it twice in the menu.
 */
export function selectedHtmlVersion(
  pinned: HtmlArtifactVersionSelection | null,
  artifact: ArtifactProjection | null,
): HtmlArtifactVersionSelection | null {
  if (pinned === null || isLiveHtmlArtifactVersion(pinned, artifact))
    return null;
  return pinned;
}

/** Whether `version` is exactly the bundle the artifact serves right now. */
function isLiveHtmlArtifactVersion(
  version: HtmlArtifactVersionSelection,
  artifact: ArtifactProjection | null,
): boolean {
  const live = liveHtmlArtifactSelection(artifact);
  return (
    live !== null &&
    htmlArtifactVersionIdentity(version) === htmlArtifactVersionIdentity(live)
  );
}

function liveHtmlArtifactSelection(
  artifact: ArtifactProjection | null,
): HtmlArtifactVersionSelection | null {
  if (artifact?.kind !== "html" || artifact.head === undefined) return null;
  return {
    manifest: artifact.head,
    entryPath:
      artifact.layout === "file"
        ? (artifact.relativePath ?? artifact.folderName)
        : "index.html",
  };
}

/**
 * The listed number for the pinned version, else the number the pin was saved
 * with. A saved number can be one host's own, which the task's history may
 * number differently, so the list's number wins wherever it names the pin.
 */
function numberForHtmlSelection(
  selection: HtmlArtifactVersionSelection | null,
  versions: readonly HtmlArtifactVersion[],
): number | null {
  if (selection === null) return null;
  return (
    listedHtmlVersionNumber(selection, versions) ??
    selection.versionNumber ??
    null
  );
}

/**
 * The listed version a pin stands for. A chat card can capture files before
 * the task has them, under an instant of its own, so a pin the list does not
 * name is the listed version with the same files that is nearest in time. A
 * pin that carries a number was picked from the list and stays as it is.
 */
function listedHtmlVersionWithFiles(
  pinned: HtmlArtifactVersionSelection | null,
  versions: readonly HtmlArtifactVersion[],
): HtmlArtifactVersionSelection | null {
  if (pinned === null || pinned.versionNumber !== undefined) return pinned;
  const identity = htmlArtifactVersionIdentity(pinned);
  const files = htmlArtifactFilesIdentity(pinned);
  let nearest: HtmlArtifactVersion | null = null;
  for (const version of versions) {
    if (htmlArtifactVersionIdentity(version) === identity) return pinned;
    if (htmlArtifactFilesIdentity(version) !== files) continue;
    if (
      nearest === null ||
      Math.abs(version.manifest.capturedAt - pinned.manifest.capturedAt) <
        Math.abs(nearest.manifest.capturedAt - pinned.manifest.capturedAt)
    )
      nearest = version;
  }
  return nearest ?? pinned;
}

/** Equal for two versions that serve the same files from the same page. */
function htmlArtifactFilesIdentity(
  version: HtmlArtifactVersionSelection,
): string {
  return htmlArtifactVersionIdentity({
    ...version,
    manifest: { ...version.manifest, capturedAt: 0 },
  });
}

/** The number the listed versions give `selection`, when they list it. */
function listedHtmlVersionNumber(
  selection: HtmlArtifactVersionSelection | null,
  versions: readonly HtmlArtifactVersion[],
): number | null {
  if (selection === null) return null;
  const identity = htmlArtifactVersionIdentity(selection);
  return (
    versions.find((item) => htmlArtifactVersionIdentity(item) === identity)
      ?.versionNumber ?? null
  );
}
