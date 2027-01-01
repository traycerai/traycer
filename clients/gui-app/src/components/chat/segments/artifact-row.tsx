import { useMemo, useState, type ReactNode } from "react";
import type { ToolCallArtifactStamp } from "@traycer/protocol/persistence/epic/content-blocks";
import type { HtmlArtifactVersionSelection } from "@traycer/protocol/host/epic/html-artifact-versions";
import {
  useChatAttachmentScope,
  type ChatAttachmentScopeValue,
} from "@/components/chat/chat-attachment-scope-context";
import { useEpicStore } from "@/hooks/use-epic-store";
import { useIndexPagePlacement } from "@/hooks/epic/use-index-artifact-content";
import {
  NO_PROJECTED_ARTIFACTS,
  indexTakesOver,
  outsideLookupFor,
  showsAnswer,
} from "@/hooks/epic/use-index-served-head";
import {
  useIndexHandOver,
  useReadsThroughIndex,
} from "@/hooks/epic/use-reads-through-index";
import { useArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session-context";
import { projectedHtmlArtifactSelection } from "@/hooks/epic/use-epic-html-artifact-version";
import { artifactSourcePathsFor } from "@/lib/artifacts/artifact-object-paths";
import { useStableOutsideReferenceResolver } from "@/lib/artifacts/use-stable-outside-reference-resolver";
import type {
  ArtifactProjection,
  ArtifactsSlice,
} from "@/stores/epics/open-epic/types";
import type {
  ArtifactManifest,
  ArtifactOutsideReferenceResolver,
  ArtifactReadSpan,
} from "@/lib/sandbox/artifact-serving";
import { accountUserId, useAuthStore } from "@/stores/auth/auth-store";
import {
  selectArtifactRowState,
  useCardInput,
  useCardVersion,
  useStableManifest,
  type ArtifactRowState,
  type CardAsk,
  type CardInput,
  type CardPick,
  type CardVersion,
} from "./artifact-row-state";
import {
  ArtifactRowBody,
  type ArtifactFrameSource,
  type ArtifactRowView,
} from "./artifact-row-card";
import {
  useIndexedCard,
  useIndexedCardView,
  useIndexedPage,
} from "./indexed-artifact-row";

export function ArtifactRow(props: {
  readonly toolCallId: string;
  readonly artifact: ToolCallArtifactStamp;
  readonly fallback: ReactNode;
}): ReactNode {
  const scope = useChatAttachmentScope();
  const userId = useAuthStore(accountUserId);
  if (scope === null) return props.fallback;
  return (
    <ArtifactCard
      // A card keeps its page while its host is away, but never for another
      // person.
      key={JSON.stringify([userId, props.artifact.artifactId])}
      toolCallId={props.toolCallId}
      stamp={props.artifact}
      scope={scope}
    />
  );
}

/**
 * One card, whichever way the task's artifacts are read. A task opens on the
 * records it saved and then gets its index, and its page stays through that:
 * the index takes over once it has this artifact's content, or says it has
 * none.
 */
function ArtifactCard(props: {
  readonly toolCallId: string;
  readonly stamp: ToolCallArtifactStamp;
  readonly scope: ChatAttachmentScopeValue;
}) {
  const { stamp, scope } = props;
  const input = useCardInput(stamp, scope);
  const handOver = useIndexHandOver();
  const recorded = useRecordedCard(input, handOver.keepsRecords);
  const indexed = useIndexedCard(input);
  const byIndex = handOver.settle({
    indexAnswered: indexTakesOver(indexed.content, "html"),
    recordsShow: recorded.asked !== null && input.hostReachable,
  });
  const shown = useCardVersion(input, byIndex ? indexed.ask : recorded.ask);
  const indexedPage = useIndexedPage(input, indexed, shown);
  const recordedLooksOutside =
    recorded.asked?.outsideReferences === true && shown.selected === null;
  // One for both ways: a page is loaded again for another resolver.
  const resolveOutsideReference = useStableOutsideReferenceResolver(
    byIndex ? NO_PROJECTED_ARTIFACTS : recorded.artifacts,
    input.epicId,
    byIndex
      ? outsideLookupFor(
          indexedPage?.latest === true,
          showsAnswer(indexed.content),
        )
      : outsideLookupFor(recordedLooksOutside, true),
  );
  const recordedView = useRecordedCardView(input, recorded, {
    ...shown,
    resolveOutsideReference,
    drawn: !byIndex,
  });
  const indexedView = useIndexedCardView(input, indexed, {
    selected: shown.selected,
    page: indexedPage,
    resolveOutsideReference,
    drawn: byIndex,
  });
  return (
    <ArtifactRowBody
      toolCallId={props.toolCallId}
      stamp={stamp}
      scope={scope}
      view={byIndex ? indexedView : recordedView}
      pick={input.pick}
      version={shown.version}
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
  drawn: boolean,
): ArtifactLocation | null {
  const paths =
    artifact === null ? null : artifactSourcePathsFor(artifact, artifacts);
  const [location, setLocation] = useState<ArtifactLocation | null>(null);
  // The record lane can reconnect independently of the transcript. Keep the
  // mounted document's location until a new record or a tombstone arrives, or
  // the index draws the card.
  let resolved = drawn ? location : null;
  if (artifact !== null && paths !== null)
    resolved =
      location?.artifact === artifact &&
      location.treePath === paths.treePath &&
      location.entryPath === paths.entryPath
        ? location
        : { artifact, ...paths };
  if (resolved !== location) setLocation(resolved);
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

/** What the task's records say of a card, before its version is known. */
interface RecordedCard {
  readonly ask: CardAsk;
  readonly state: ArtifactRowState;
  readonly asked: ShownCardVersion | null;
  readonly artifacts: ArtifactsSlice;
  readonly location: ArtifactLocation | null;
}

/** The card by the task's records, `drawn` while that is what it shows. */
function useRecordedCard(input: CardInput, drawn: boolean): RecordedCard {
  const { stamp } = input;
  const artifacts = useEpicStore((state) => state.artifacts);
  const artifact = Object.hasOwn(artifacts.byId, stamp.artifactId)
    ? artifacts.byId[stamp.artifactId]
    : null;
  const confirmedDeleted = useEpicStore((state) =>
    Object.hasOwn(state.deletedArtifacts.byId, stamp.artifactId),
  );
  const location = useArtifactLocation(artifact, artifacts, drawn);
  const record = location?.artifact ?? null;
  const state = selectArtifactRowState(
    stamp,
    record,
    input.captureMissing,
    confirmedDeleted,
  );
  const asked = shownCardVersion(state, stamp, location, input.pick);
  return {
    ask: {
      html: record?.kind === "html",
      live: projectedHtmlArtifactSelection(record),
      pinned: asked?.pinned ?? null,
    },
    state,
    asked,
    artifacts,
    location,
  };
}

function useRecordedCardView(
  input: CardInput,
  card: RecordedCard,
  {
    version,
    selected,
    resolveOutsideReference,
    drawn,
  }: CardVersion & {
    readonly resolveOutsideReference: ArtifactOutsideReferenceResolver;
    readonly drawn: boolean;
  },
): ArtifactRowView {
  const { state, asked } = card;
  const shown =
    selected === null ? asServedNow(asked, version.manifest) : asked;
  const source = useCardSource({
    artifactId: input.stamp.artifactId,
    readSpan: input.readSpan,
    shown,
    resolveOutsideReference,
    location: card.location,
  });
  const pagePlacement = useIndexPagePlacement(
    input.stamp.artifactId,
    drawn && source !== null ? { treePath: source.treePath } : null,
  );
  const indexed = useReadsThroughIndex();
  const indexSession = useArtifactIndexSession();
  if (state.kind === "deleted") return { kind: "deleted" };
  if (state.kind === "pending" || !input.hostReachable)
    return { kind: "loading" };
  if (source === null) return { kind: "unavailable" };
  return {
    kind: "page",
    source,
    selected,
    captureMissing: state.kind === "latest",
    html: card.ask.html,
    pagePlacement,
    // A task read through its index opens artifacts by it alone.
    openable: !indexed || indexSession !== null,
  };
}

/**
 * The frame's source for the version on show, read through the card's host;
 * `null` while there is nothing to show.
 */
function useCardSource(props: {
  readonly artifactId: string;
  readonly readSpan: ArtifactReadSpan;
  readonly shown: ShownCardVersion | null;
  readonly resolveOutsideReference: ArtifactOutsideReferenceResolver;
  readonly location: ArtifactLocation | null;
}): ArtifactFrameSource | null {
  const { artifactId, readSpan, resolveOutsideReference } = props;
  const manifest = useStableManifest(props.shown?.manifest ?? null);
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
