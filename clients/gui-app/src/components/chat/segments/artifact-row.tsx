import { useCallback, useMemo, useState, type ReactNode } from "react";
import type { ToolCallArtifactStamp } from "@traycer/protocol/persistence/epic/content-blocks";
import type { HtmlArtifactVersionSelection } from "@traycer/protocol/host/epic/html-artifact-versions";
import {
  useChatAttachmentScope,
  type ChatAttachmentScopeValue,
} from "@/components/chat/chat-attachment-scope-context";
import { useEpicStore } from "@/hooks/use-epic-store";
import { useReadsThroughIndex } from "@/hooks/epic/use-reads-through-index";
import { projectedHtmlArtifactSelection } from "@/hooks/epic/use-epic-html-artifact-version";
import { artifactSourcePathsFor } from "@/lib/artifacts/artifact-object-paths";
import { useStableOutsideReferenceResolver } from "@/lib/artifacts/use-stable-outside-reference-resolver";
import type {
  ArtifactProjection,
  ArtifactsSlice,
} from "@/stores/epics/open-epic/types";
import type {
  ArtifactManifest,
  ArtifactReadSpan,
} from "@/lib/sandbox/artifact-serving";
import { artifactManifestsEqual } from "@/lib/sandbox/artifact-serving/artifact-manifest";
import { accountUserId, useAuthStore } from "@/stores/auth/auth-store";
import {
  selectArtifactRowState,
  useCaptureReadSpan,
  useCardVersion,
  useLastClient,
  useStableManifest,
  type ArtifactRowState,
  CAPTURE,
  type CardPick,
} from "./artifact-row-state";
import {
  ArtifactRowBody,
  type ArtifactFrameSource,
  type ArtifactRowView,
} from "./artifact-row-card";
import { IndexedArtifactRow } from "./indexed-artifact-row";

export function ArtifactRow(props: {
  readonly toolCallId: string;
  readonly artifact: ToolCallArtifactStamp;
  readonly fallback: ReactNode;
}): ReactNode {
  const scope = useChatAttachmentScope();
  const indexed = useReadsThroughIndex();
  const userId = useAuthStore(accountUserId);
  if (scope === null) return props.fallback;
  // A card keeps its page while its host is away, but never for another person.
  const key = JSON.stringify([userId, props.artifact.artifactId]);
  if (indexed)
    return (
      <IndexedArtifactRow
        key={key}
        toolCallId={props.toolCallId}
        stamp={props.artifact}
        scope={scope}
      />
    );
  return (
    <ShownArtifact
      key={key}
      toolCallId={props.toolCallId}
      stamp={props.artifact}
      scope={scope}
    />
  );
}

interface ArtifactLocation {
  readonly artifact: ArtifactProjection;
  readonly treePath: string;
  readonly entryPath: string;
}

function useArtifactLocation(
  artifact: ArtifactProjection | null,
  artifacts: ArtifactsSlice,
): ArtifactLocation | null {
  const paths =
    artifact === null ? null : artifactSourcePathsFor(artifact, artifacts);
  const [location, setLocation] = useState<ArtifactLocation | null>(null);
  // The record lane can reconnect independently of the transcript. Keep the
  // mounted document's location until a new record or a tombstone arrives.
  let resolved = location;
  if (
    artifact !== null &&
    paths !== null &&
    (location?.artifact !== artifact ||
      location.treePath !== paths.treePath ||
      location.entryPath !== paths.entryPath)
  ) {
    resolved = { artifact, ...paths };
    setLocation(resolved);
  }
  return resolved;
}

interface ShownCardVersion {
  /**
   * The version asked for, before the history says whether it is the current
   * one: `null` is Latest.
   */
  readonly pinned: HtmlArtifactVersionSelection | null;
  readonly manifest: ArtifactManifest;
  /** `null` serves the artifact's own entry page. */
  readonly entryPath: string | null;
  /**
   * Whether the page, where it is the current version, reaches the task's
   * other artifacts as they are now. A capture shows the page as it was, so
   * it does not.
   */
  readonly outsideReferences: boolean;
}

function shownCardVersion(
  state: ArtifactRowState,
  stamp: ToolCallArtifactStamp,
  location: ArtifactLocation | null,
  pick: CardPick,
): ShownCardVersion | null {
  if (!("manifest" in state) || location === null) return null;
  // A capture whose bytes are gone shows the current version instead.
  const capture: ShownCardVersion =
    state.kind === "latest"
      ? {
          pinned: null,
          manifest: state.manifest,
          entryPath: null,
          outsideReferences: true,
        }
      : {
          pinned: {
            manifest: {
              files: stamp.manifest.files,
              capturedAt: stamp.manifest.capturedAt,
            },
            entryPath: location.entryPath,
          },
          manifest: state.manifest,
          entryPath: null,
          outsideReferences: false,
        };
  if (pick.kind === "capture") return capture;
  if (pick.version === null) {
    const head = location.artifact.head;
    return head === undefined
      ? capture
      : {
          pinned: null,
          manifest: head,
          entryPath: null,
          outsideReferences: true,
        };
  }
  return {
    pinned: pick.version,
    manifest: pick.version.manifest,
    entryPath: pick.version.entryPath,
    outsideReferences: true,
  };
}

/**
 * A version that is Latest shows the page as it is served now, with the
 * markers its comments' pins are drawn by.
 */
function asServedNow(
  asked: ShownCardVersion | null,
  served: ArtifactManifest | null,
): ShownCardVersion | null {
  return asked === null || asked.pinned === null || served === null
    ? asked
    : { ...asked, manifest: served };
}

function ShownArtifact(props: {
  readonly toolCallId: string;
  readonly stamp: ToolCallArtifactStamp;
  readonly scope: ChatAttachmentScopeValue;
}) {
  const { stamp, scope } = props;
  const artifacts = useEpicStore((state) => state.artifacts);
  const artifact = Object.hasOwn(artifacts.byId, stamp.artifactId)
    ? artifacts.byId[stamp.artifactId]
    : null;
  const confirmedDeleted = useEpicStore((state) =>
    Object.hasOwn(state.deletedArtifacts.byId, stamp.artifactId),
  );
  const resolved = useArtifactLocation(artifact, artifacts);
  const stampedManifest = useStableManifest(stamp.manifest);
  const [missingManifest, setMissingManifest] =
    useState<ArtifactManifest | null>(null);
  // Held by this mounted card alone: a card that scrolls away and back opens
  // on its capture again.
  const [pick, setPick] = useState<CardPick>(CAPTURE);
  const pickVersion = useCallback(
    (version: HtmlArtifactVersionSelection | null): void => {
      setPick({ kind: "chosen", version });
    },
    [],
  );
  const record = resolved?.artifact ?? null;
  const state = selectArtifactRowState(
    stamp,
    record,
    missingManifest !== null &&
      artifactManifestsEqual(missingManifest, stampedManifest),
    confirmedDeleted,
  );
  const asked = shownCardVersion(state, stamp, resolved, pick);
  const client = useLastClient(scope.client);
  const readSpan = useCaptureReadSpan(
    client,
    scope.epicId,
    stampedManifest,
    setMissingManifest,
  );
  const { version, selected } = useCardVersion({
    epicId: scope.epicId,
    artifactId: stamp.artifactId,
    html: record?.kind === "html",
    live: projectedHtmlArtifactSelection(record),
    pinned: asked?.pinned ?? null,
    readSpan,
    onSelect: pickVersion,
  });
  const shown =
    selected === null ? asServedNow(asked, version.manifest) : asked;
  const source = useCardSource({
    artifactId: stamp.artifactId,
    scope,
    artifacts,
    readSpan,
    shown,
    outsideReferences: shown?.outsideReferences === true && selected === null,
    location: resolved,
  });
  let view: ArtifactRowView;
  if (state.kind === "deleted") view = { kind: "deleted" };
  else if (state.kind === "pending" || client === null)
    view = { kind: "loading" };
  else if (source === null) view = { kind: "unavailable" };
  else
    view = {
      kind: "page",
      source,
      selected,
      captureMissing: state.kind === "latest",
      html: record?.kind === "html",
      pagePlacement: null,
      openable: true,
    };
  return (
    <ArtifactRowBody
      toolCallId={props.toolCallId}
      stamp={stamp}
      scope={scope}
      view={view}
      pick={pick}
      version={version}
    />
  );
}

/**
 * The frame's source for the version on show, read through the card's host;
 * `null` while there is nothing to show.
 */
function useCardSource(props: {
  readonly artifactId: string;
  readonly scope: ChatAttachmentScopeValue;
  readonly artifacts: ArtifactsSlice;
  readonly readSpan: ArtifactReadSpan;
  readonly shown: ShownCardVersion | null;
  readonly outsideReferences: boolean;
  readonly location: ArtifactLocation | null;
}): ArtifactFrameSource | null {
  const { artifactId, scope, readSpan } = props;
  const manifest = useStableManifest(props.shown?.manifest ?? null);
  const resolveOutsideReference = useStableOutsideReferenceResolver(
    props.artifacts,
    scope.epicId,
    props.outsideReferences ? "live" : "none",
  );
  const treePath = props.location?.treePath;
  const entryPath = props.shown?.entryPath ?? props.location?.entryPath;
  return useMemo<ArtifactFrameSource | null>(() => {
    if (manifest === null || treePath === undefined || entryPath === undefined)
      return null;
    return {
      kind: "artifact",
      artifactId,
      manifest,
      treePath,
      entryPath,
      readSpan,
      resolveOutsideReference,
    };
  }, [
    treePath,
    entryPath,
    artifactId,
    manifest,
    readSpan,
    resolveOutsideReference,
  ]);
}
