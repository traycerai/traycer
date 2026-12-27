import { useCallback, useMemo, useState } from "react";
import type { EpicIndexPinnedRow } from "@traycer/protocol/host/epic/index-subscribe";
import type { ToolCallArtifactStamp } from "@traycer/protocol/persistence/epic/content-blocks";
import {
  htmlArtifactVersionIdentity,
  type HtmlArtifactVersionSelection,
} from "@traycer/protocol/host/epic/html-artifact-versions";
import type { ChatAttachmentScopeValue } from "@/components/chat/chat-attachment-scope-context";
import { selectedHtmlVersion } from "@/hooks/epic/use-epic-html-artifact-version";
import {
  useDisplayedIndexArtifactContent,
  useIndexPagePlacement,
  type IndexArtifactContent,
  type PagePlacement,
} from "@/hooks/epic/use-index-artifact-content";
import {
  NO_PROJECTED_ARTIFACTS,
  outsideLookupFor,
  rowOf,
  mountedPage,
  shownHeadOf,
  showsAnswer,
  useLatestThroughGap,
  useServedManifest,
  useStableMount,
} from "@/hooks/epic/use-index-served-head";
import type { IndexPageMount } from "@/lib/artifacts/index-artifact-paths";
import { useStableOutsideReferenceResolver } from "@/lib/artifacts/use-stable-outside-reference-resolver";
import { useArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session-context";
import type {
  ArtifactManifest,
  ArtifactReadSpan,
} from "@/lib/sandbox/artifact-serving";
import {
  artifactManifestsEqual,
  useCaptureReadSpan,
  useStableManifest,
  CAPTURE,
  type CardPick,
} from "./artifact-row-state";
import {
  ArtifactRowBody,
  type ArtifactFrameSource,
  type ArtifactRowView,
} from "./artifact-row-card";

/** A page a card can show: its files, where they mount, and what reads them. */
interface CardPage extends IndexPageMount {
  readonly manifest: ArtifactManifest;
  readonly readSpan: ArtifactReadSpan;
}

/** The artifact's current version, from one content pin answer. */
interface LatestPage extends CardPage {
  /**
   * The bundle as the picker reads it: `null` for a local head with no known
   * capture time, which still shows but matches no version in the history.
   */
  readonly selection: HtmlArtifactVersionSelection | null;
}

/** What a card shows, and whether that is the artifact's current version. */
interface ShownPage {
  readonly page: CardPage;
  readonly latest: boolean;
  /** The version on show as the picker reads it: `null` is the current one. */
  readonly selected: HtmlArtifactVersionSelection | null;
  /** Latest stands in for a capture whose files are gone or cannot mount. */
  readonly standIn: boolean;
}

/**
 * The html artifact's current version on the pin's shown answer: its head,
 * mounted where that answer's own row places it and read through that
 * answer's reader. `null` with no head on show.
 */
function useLatestPage(
  content: IndexArtifactContent | null,
): LatestPage | null {
  const head = shownHeadOf(content);
  const manifest = useServedManifest(head);
  const shown = content?.state === "shown" ? content.shown : null;
  const mount = useStableMount(
    shown === null || manifest === null || shown.row.artifact.kind !== "html"
      ? null
      : mountedPage(shown.row, manifest.files, null),
  );
  const readSpan = shown?.reader.readSpan ?? null;
  const capturedAt = head?.capturedAt ?? null;
  return useMemo(
    () =>
      manifest === null || mount === null || readSpan === null
        ? null
        : {
            manifest,
            ...mount,
            readSpan,
            selection:
              capturedAt === null
                ? null
                : {
                    manifest: { files: manifest.files, capturedAt },
                    entryPath: mount.entryPath,
                  },
          },
    [manifest, mount, readSpan, capturedAt],
  );
}

/** A card's pick as a key: what keeps Latest on show through a pin's gap. */
function pickKey(pick: CardPick): string {
  if (pick.kind === "capture") return "capture";
  return pick.version === null
    ? "latest"
    : `version:${htmlArtifactVersionIdentity(pick.version)}`;
}

/**
 * The page a card shows for `pick`. The turn's capture keeps its own files,
 * read through the card's host; Latest stands in for it only once one of
 * its files was found gone, or where it cannot mount, so the card keeps its
 * picker. A chosen older version keeps its own files and entry, read the
 * same way. Both mount by the current row ({@link mountedPage}). Latest is
 * the pin's answer, read through its reader; a pick of it with none on show
 * keeps the capture.
 */
function shownPage(input: {
  readonly row: EpicIndexPinnedRow;
  readonly stamp: ToolCallArtifactStamp;
  readonly capture: CardPage | null;
  readonly latest: LatestPage | null;
  readonly captureMissing: boolean;
  readonly pick: CardPick;
  readonly readSpan: ArtifactReadSpan;
}): ShownPage | null {
  const { latest, capture, pick } = input;
  const live = latest?.selection ?? null;
  const showLatest = (standIn: boolean): ShownPage | null =>
    latest === null
      ? null
      : { page: latest, latest: true, selected: null, standIn };
  const showCapture = (): ShownPage | null =>
    capture === null
      ? null
      : {
          page: capture,
          latest: false,
          standIn: false,
          selected: selectedHtmlVersion(
            {
              manifest: {
                files: input.stamp.manifest.files,
                capturedAt: input.stamp.manifest.capturedAt,
              },
              entryPath: capture.entryPath,
            },
            live,
          ),
        };
  if (pick.kind === "capture")
    return (
      (input.captureMissing || capture === null ? showLatest(true) : null) ??
      showCapture()
    );
  if (pick.version === null) return showLatest(false) ?? showCapture();
  const selected = selectedHtmlVersion(pick.version, live);
  if (selected === null) return showLatest(false);
  const mount = mountedPage(
    input.row,
    selected.manifest.files,
    selected.entryPath,
  );
  return mount === null
    ? null
    : {
        page: {
          manifest: selected.manifest,
          ...mount,
          readSpan: input.readSpan,
        },
        latest: false,
        selected,
        standIn: false,
      };
}

/** The current row, where it names an html artifact; `null` otherwise. */
function htmlRowOf(
  content: IndexArtifactContent | null,
): EpicIndexPinnedRow | null {
  const row = rowOf(content);
  return row?.artifact.kind === "html" ? row : null;
}

/** The turn's capture, mounted where `row` places the artifact. */
function useCapturePage(
  row: EpicIndexPinnedRow | null,
  manifest: ArtifactManifest | null,
  readSpan: ArtifactReadSpan,
): CardPage | null {
  const mount = useStableMount(
    row === null || manifest === null
      ? null
      : mountedPage(row, manifest.files, null),
  );
  return useMemo(
    () =>
      manifest === null || mount === null
        ? null
        : { manifest, ...mount, readSpan },
    [manifest, mount, readSpan],
  );
}

/**
 * The page a card shows for `pick`, and the current version it would show
 * as Latest. Only an answered head is the current version, or one this card
 * showed answered while the pin keeps it, waiting for its next answer or
 * answering without content, under the same reader, content and pick.
 */
function useShownPage(input: {
  readonly content: IndexArtifactContent | null;
  readonly stamp: ToolCallArtifactStamp;
  readonly stampedManifest: ArtifactManifest | null;
  readonly readSpan: ArtifactReadSpan;
  readonly pick: CardPick;
  readonly captureMissing: boolean;
}): {
  readonly shown: ShownPage | null;
  readonly latest: LatestPage | null;
  /** Told whether the card renders Latest; see `useLatestThroughGap`. */
  readonly settle: (latest: boolean) => void;
} {
  const { content } = input;
  const gap = useLatestThroughGap(content, pickKey(input.pick));
  const latestPage = useLatestPage(content);
  const latest = showsAnswer(content) || gap.holding ? latestPage : null;
  const row = htmlRowOf(content);
  const capture = useCapturePage(row, input.stampedManifest, input.readSpan);
  const shown =
    row === null
      ? null
      : shownPage({
          row,
          stamp: input.stamp,
          capture,
          latest,
          captureMissing: input.captureMissing,
          pick: input.pick,
          readSpan: input.readSpan,
        });
  return { shown, latest, settle: gap.settle };
}

/**
 * The frame's source for `shown`. Only Latest looks outside the artifact,
 * against the tree as it is now, and only on the pin's answer.
 */
function useShownSource(
  artifactId: string,
  epicId: string,
  shown: ShownPage | null,
  answered: boolean,
): ArtifactFrameSource | null {
  const resolveOutsideReference = useStableOutsideReferenceResolver(
    NO_PROJECTED_ARTIFACTS,
    epicId,
    outsideLookupFor(shown?.latest === true, answered),
  );
  const page = shown?.page ?? null;
  const manifest = page?.manifest ?? null;
  const treePath = page?.treePath ?? null;
  const entryPath = page?.entryPath ?? null;
  const readSpan = page?.readSpan ?? null;
  return useMemo(
    () =>
      manifest === null ||
      treePath === null ||
      entryPath === null ||
      readSpan === null
        ? null
        : {
            kind: "artifact",
            artifactId,
            manifest,
            treePath,
            entryPath,
            readSpan,
            resolveOutsideReference,
          },
    [
      artifactId,
      manifest,
      treePath,
      entryPath,
      readSpan,
      resolveOutsideReference,
    ],
  );
}

/** What the card stands in with, or the page it shows. */
function cardView(input: {
  readonly content: IndexArtifactContent | null;
  readonly hostReachable: boolean;
  readonly pick: CardPick;
  readonly shown: ShownPage | null;
  readonly source: ArtifactFrameSource | null;
  readonly latest: LatestPage | null;
  readonly pagePlacement: PagePlacement | null;
  readonly openable: boolean;
}): ArtifactRowView {
  const { content, pick, shown, source } = input;
  if (content?.state === "closed")
    return { kind: content.deleted ? "deleted" : "unavailable" };
  const row = rowOf(content);
  if (row === null || !input.hostReachable) return { kind: "loading" };
  // A chosen version that cannot mount keeps the picker, to choose again.
  if (shown === null && htmlRowOf(content) !== null && pick.kind === "chosen")
    return {
      kind: "version-unavailable",
      selected: pick.version,
      html: true,
      live: input.latest?.selection ?? null,
    };
  if (shown === null || source === null) return { kind: "unavailable" };
  return {
    kind: "page",
    source,
    selected: shown.selected,
    captureMissing: shown.standIn,
    html: true,
    live: input.latest?.selection ?? null,
    pagePlacement: input.pagePlacement,
    openable: input.openable,
  };
}

/**
 * A chat turn's artifact card on a task read through the index lane. The
 * turn's capture and a chosen older version are read through the card's
 * host, mounted where the current row places the artifact, and look nowhere
 * outside it. Latest is the head, mount folder and reader of one content pin
 * answer. An answer still to come, or one without content, is not evidence
 * that the capture's files are gone: only a read of one is. While the index is
 * withheld the card keeps the page it last showed, and opens nothing.
 */
export function IndexedArtifactRow(props: {
  readonly toolCallId: string;
  readonly stamp: ToolCallArtifactStamp;
  readonly scope: ChatAttachmentScopeValue;
}) {
  const { stamp, scope } = props;
  const content = useDisplayedIndexArtifactContent(stamp.artifactId);
  const openable = useArtifactIndexSession() !== null;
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
  const captureMissing =
    missingManifest !== null &&
    artifactManifestsEqual(missingManifest, stampedManifest);
  const readSpan = useCaptureReadSpan(
    scope,
    stampedManifest,
    setMissingManifest,
  );
  const { shown, latest, settle } = useShownPage({
    content,
    stamp,
    stampedManifest,
    readSpan,
    pick,
    captureMissing,
  });
  const source = useShownSource(
    stamp.artifactId,
    scope.epicId,
    shown,
    showsAnswer(content),
  );
  const pagePlacement = useIndexPagePlacement(
    stamp.artifactId,
    source === null || shown === null
      ? null
      : { treePath: shown.page.placedAt },
  );
  const view = cardView({
    content,
    hostReachable: scope.client !== null,
    pick,
    shown,
    source,
    latest,
    pagePlacement,
    openable,
  });
  // Only a Latest the card renders is kept through a gap: one decided while
  // it says Loading was never shown.
  settle(view.kind === "page" && shown?.latest === true);
  return (
    <ArtifactRowBody
      toolCallId={props.toolCallId}
      stamp={stamp}
      scope={scope}
      view={view}
      pick={pick}
      onPick={pickVersion}
    />
  );
}
