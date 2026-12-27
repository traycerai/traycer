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
import {
  useCommentMarkersOnly,
  type ComparisonReaders,
} from "@/hooks/epic/use-comment-markers-only";

/** A local page can be served before it has a capture time. */
export interface LiveHtmlBundle {
  readonly entryPath: string;
  readonly manifest: ArtifactManifest & { readonly capturedAt: number | null };
}

export interface HtmlArtifactVersionState extends ArtifactVersionState<
  HtmlArtifactVersionSelection,
  EpicListHtmlArtifactVersionsResponse
> {
  readonly manifest: ArtifactManifest | null;
  /** null means use the live artifact's entry path. */
  readonly entryPath: string | null;
}

type HtmlBundle = HtmlArtifactVersionSelection | LiveHtmlBundle;

/** A tile's version: the pin its tab holds, which a pick rewrites. */
export function useEpicHtmlArtifactVersion(props: {
  readonly epicId: string;
  readonly node: EpicArtifactRef;
  /** Whether the artifact is an html artifact, whose history is listed. */
  readonly html: boolean;
  /** The bundle it serves now, `null` when no head is known. */
  readonly live: LiveHtmlBundle | null;
  readonly readers: ComparisonReaders;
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
    html: props.html,
    live: props.live,
    pinned,
    readers: props.readers,
    onSelect: pinToTab,
  });
  // The tab keeps the number the history gives its pin, so the label is the
  // same on every page of the menu and after a restart.
  const listedNumber = listedHtmlVersionNumber(
    pinned,
    version.history.data?.versions ?? [],
  );
  const { instanceId } = props.node;
  const { undecided } = version;
  // A capture opened from a chat card names no save. Once it proves to be
  // what the artifact serves, the tab follows Latest instead of holding it.
  const followsLatest =
    pinned !== null &&
    pinned.versionNumber === undefined &&
    version.selectedVersion === null;
  useEffect(() => {
    if (viewTabId === null || pinned === null || undecided) return;
    if (
      !followsLatest &&
      (listedNumber === null || pinned.versionNumber === listedNumber)
    )
      return;
    // Rewrite the pin the tab holds now, and only while it is still this
    // version: a pick made since this render keeps the version it chose.
    const store = useEpicCanvasStore.getState();
    const kept = store.canvasByTabId[viewTabId]?.tilesByInstanceId[instanceId];
    if (
      kept?.type !== "html" ||
      kept.htmlVersion === undefined ||
      !isSameVersion(kept.htmlVersion, pinned)
    )
      return;
    store.updateHtmlArtifactVersionInTab(
      viewTabId,
      instanceId,
      followsLatest || listedNumber === null
        ? null
        : { ...kept.htmlVersion, versionNumber: listedNumber },
    );
  }, [viewTabId, instanceId, pinned, listedNumber, undecided, followsLatest]);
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
  readonly html: boolean;
  readonly live: LiveHtmlBundle | null;
  readonly pinned: HtmlArtifactVersionSelection | null;
  readonly readers: ComparisonReaders;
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
  const liveSelection = props.live;
  const { pinned, served, undecided, settle } = usePinThroughComments(
    props.pinned,
    liveSelection,
    props.readers,
  );
  const list = {
    epicId: props.epicId,
    artifactId: props.artifactId,
    limit: 20,
  };
  const cacheKeyIdentity =
    liveSelection === null
      ? [null]
      : [
          liveSelection.entryPath,
          filesKey(liveSelection),
          liveSelection.manifest.capturedAt,
        ];
  const firstPageHash = useHostQueryEntryHash({
    client,
    method: "epic.listHtmlArtifactVersions",
    params: { ...list, before: undefined },
    cacheKeyIdentity,
  });
  const placeholderData = useVersionPagePlaceholder(firstPageHash);
  const enabled =
    availability === "available" && viewTabId !== null && props.html;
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
  const currentVersionNumber = useLiveCurrentVersionNumber(
    history.data,
    firstPageHash,
    (version) => liveSelection !== null && hasSameFiles(version, liveSelection),
  );
  const selectedVersion = selectionFromHistory(
    pinned,
    newest.data,
    currentVersionNumber,
    liveSelection,
  );
  settle(selectedVersion === null);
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

  return {
    manifest: selectedVersion?.manifest ?? served,
    entryPath: selectedVersion?.entryPath ?? null,
    selectedVersion,
    selectedVersionNumber,
    currentVersionNumber,
    undecided,
    selectionAvailable: viewTabId !== null,
    selectVersion,
    availability,
    history,
    ...artifactVersionPaging(before, setBefore, history.data?.nextCursor),
  };
}

/** A pin as a key: a save picked from the list is not the capture of its files. */
function pinKey(pin: HtmlArtifactVersionSelection | null): string | null {
  return pin === null
    ? null
    : `${pin.versionNumber ?? "capture"}:${htmlArtifactVersionIdentity(pin)}`;
}

/** A pin that was shown as Latest, and the live page it was. */
interface LatestPin {
  readonly key: string;
  readonly live: LiveHtmlBundle;
}

/**
 * {@link selectedHtmlVersion}, where a pin is Latest too though comments have
 * marked the live page since it was captured: a comment writes an id into the
 * element it is on, which changes the page's file and nothing a reader sees.
 * A numbered pin names one save, so it is only kept as the Latest it was
 * already shown as. While the pages are read, a pin shown as Latest stays so,
 * on the page it was, and any other is undecided.
 */
function usePinThroughComments(
  pin: HtmlArtifactVersionSelection | null,
  live: LiveHtmlBundle | null,
  readers: ComparisonReaders,
): {
  readonly pinned: HtmlArtifactVersionSelection | null;
  /** The page Latest serves here. */
  readonly served: LiveHtmlBundle["manifest"] | null;
  readonly undecided: boolean;
  /** Told whether this render shows Latest. */
  readonly settle: (latest: boolean) => void;
} {
  const [shownLatest, setShownLatest] = useState<LatestPin | null>(null);
  const key = pinKey(pin);
  const kept = shownLatest?.key === key ? shownLatest : null;
  const markersOnly = useCommentMarkersOnly(
    comparedPin(pin, live, kept !== null)?.manifest ?? null,
    live?.manifest ?? null,
    readers,
  );
  const held = markersOnly === null ? kept : null;
  return {
    pinned:
      markersOnly === true || held !== null
        ? null
        : selectedHtmlVersion(pin, live),
    served: (held?.live ?? live)?.manifest ?? null,
    undecided:
      live === null ? isCapturePin(pin) : markersOnly === null && held === null,
    settle: (latest) => {
      // Without a live page, or a comparison's answer, nothing is decided.
      if (live === null || markersOnly === null) return;
      const next = latest && key !== null ? { key, live } : null;
      if (!isSameLatestPin(next, shownLatest)) setShownLatest(next);
    },
  };
}

/** Whether a pin is a turn's capture, which names no save. */
function isCapturePin(pin: HtmlArtifactVersionSelection | null): boolean {
  return pin !== null && pin.versionNumber === undefined;
}

/** The pin where comments alone could leave it behind the live page. */
function comparedPin(
  pin: HtmlArtifactVersionSelection | null,
  live: LiveHtmlBundle | null,
  shownAsLatest: boolean,
): HtmlArtifactVersionSelection | null {
  return pin?.entryPath === live?.entryPath &&
    (shownAsLatest || isCapturePin(pin))
    ? pin
    : null;
}

function isSameLatestPin(a: LatestPin | null, b: LatestPin | null): boolean {
  if (a === null || b === null) return a === b;
  return a.key === b.key && hasSameFiles(a.live, b.live);
}

/**
 * The version a pin stands for in the history, or `null` for Latest. A
 * numbered pin names a particular save, and a later save can restore its
 * files, so it is Latest only where it is the history's current row.
 */
function selectionFromHistory(
  pinned: HtmlArtifactVersionSelection | null,
  newest: EpicListHtmlArtifactVersionsResponse | undefined,
  currentVersionNumber: number | null,
  live: LiveHtmlBundle | null,
): HtmlArtifactVersionSelection | null {
  const versions = newest?.versions ?? [];
  const listed = listedHtmlVersionWithFiles(pinned, versions);
  if (
    listed !== null &&
    live !== null &&
    currentVersionNumber !== null &&
    hasSameFiles(listed, live) &&
    listedHtmlVersionNumber(listed, versions) === currentVersionNumber
  )
    return null;
  return listed;
}

/**
 * The pin, or `null` for Latest, read without the history. A capture with the
 * files the artifact serves now is Latest, so a viewer never tints the current
 * version, locks its comments or lists it twice in the menu. A numbered pin
 * must also share the live capture time: an older save can have the same files.
 */
function selectedHtmlVersion(
  pinned: HtmlArtifactVersionSelection | null,
  live: LiveHtmlBundle | null,
): HtmlArtifactVersionSelection | null {
  if (pinned === null || live === null) return pinned;
  // The chat stamp and the index can time identical files differently.
  if (
    pinned.versionNumber !== undefined &&
    pinned.manifest.capturedAt !== live.manifest.capturedAt
  )
    return pinned;
  return hasSameFiles(pinned, live) ? null : pinned;
}

/** The bundle a projected html artifact serves right now. */
export function projectedHtmlArtifactSelection(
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
  let nearest: HtmlArtifactVersion | null = null;
  for (const version of versions) {
    if (!hasSameFiles(version, pinned)) continue;
    if (version.manifest.capturedAt === pinned.manifest.capturedAt)
      return pinned;
    if (
      nearest === null ||
      Math.abs(version.manifest.capturedAt - pinned.manifest.capturedAt) <
        Math.abs(nearest.manifest.capturedAt - pinned.manifest.capturedAt)
    )
      nearest = version;
  }
  return nearest ?? pinned;
}

const filesKeys = new WeakMap<ArtifactManifest["files"], string>();

/**
 * Equal for two bundles with the same files. Kept per file map, which is never
 * changed in place: every render compares the pin and the live page with each
 * listed version.
 */
function filesKey(bundle: HtmlBundle): string {
  const { files } = bundle.manifest;
  const known = filesKeys.get(files);
  if (known !== undefined) return known;
  const key = htmlArtifactVersionIdentity({
    entryPath: "",
    manifest: { files, capturedAt: 0 },
  });
  filesKeys.set(files, key);
  return key;
}

/** Whether two bundles serve the same files from the same page. */
function hasSameFiles(a: HtmlBundle, b: HtmlBundle): boolean {
  return a.entryPath === b.entryPath && filesKey(a) === filesKey(b);
}

/** Whether two bundles are one capture: the same files at the same time. */
function isSameVersion(a: HtmlBundle, b: HtmlBundle): boolean {
  return a.manifest.capturedAt === b.manifest.capturedAt && hasSameFiles(a, b);
}

/** The number the listed versions give `selection`, when they list it. */
function listedHtmlVersionNumber(
  selection: HtmlArtifactVersionSelection | null,
  versions: readonly HtmlArtifactVersion[],
): number | null {
  if (selection === null) return null;
  return (
    versions.find((item) => isSameVersion(item, selection))?.versionNumber ??
    null
  );
}
