import { useMemo } from "react";
import type { EpicIndexPinnedRow } from "@traycer/protocol/host/epic/index-subscribe";
import type { ToolCallArtifactStamp } from "@traycer/protocol/persistence/epic/content-blocks";
import {
  htmlArtifactVersionIdentity,
  type HtmlArtifactVersionSelection,
} from "@traycer/protocol/host/epic/html-artifact-versions";
import type { LiveHtmlBundle } from "@/hooks/epic/use-epic-html-artifact-version";
import {
  useDisplayedIndexArtifactContent,
  useIndexPagePlacement,
  type IndexArtifactContent,
  type PagePlacement,
} from "@/hooks/epic/use-index-artifact-content";
import {
  rowOf,
  mountedPage,
  shownHeadOf,
  showsAnswer,
  useLatestThroughGap,
  useServedManifest,
  useStableMount,
} from "@/hooks/epic/use-index-served-head";
import {
  indexArtifactMountFor,
  indexArtifactSourcePaths,
  type IndexPageMount,
} from "@/lib/artifacts/index-artifact-paths";
import { artifactManifestsEqual } from "@/lib/sandbox/artifact-serving/artifact-manifest";
import { useArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session-context";
import type {
  ArtifactManifest,
  ArtifactOutsideReferenceResolver,
  ArtifactReadSpan,
} from "@/lib/sandbox/artifact-serving";
import {
  useStableManifest,
  type CardAsk,
  type CardInput,
  type CardPick,
  type CardVersion,
} from "./artifact-row-state";
import type { ArtifactFrameSource, ArtifactRowView } from "./artifact-row-card";

/** A page a card can show: its files, where they mount, and what reads them. */
interface CardPage extends IndexPageMount {
  readonly manifest: ArtifactManifest;
  readonly readSpan: ArtifactReadSpan;
}

/** The artifact's current version, from one content pin answer. */
interface LatestPage extends CardPage {
  readonly selection: LiveHtmlBundle;
}

/** What a card shows, and whether that is the artifact's current version. */
interface ShownPage {
  readonly page: CardPage;
  readonly latest: boolean;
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
            selection: {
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
 * The version `pick` asks for, `null` for Latest, before the history says
 * whether it is the current one. The turn's capture stands in while no
 * current version has been answered; Latest stands in for a capture whose
 * files are gone or cannot mount.
 */
function pinnedVersion(input: {
  readonly stamp: ToolCallArtifactStamp;
  readonly capture: CardPage | null;
  readonly latest: LatestPage | null;
  readonly captureMissing: boolean;
  readonly pick: CardPick;
}): HtmlArtifactVersionSelection | null {
  const { capture, pick } = input;
  if (pick.kind === "chosen" && pick.version !== null) return pick.version;
  if (capture === null) return null;
  const wantsLatest = pick.kind === "chosen" || input.captureMissing;
  if (wantsLatest && input.latest !== null) return null;
  return {
    manifest: {
      files: input.stamp.manifest.files,
      capturedAt: input.stamp.manifest.capturedAt,
    },
    entryPath: capture.entryPath,
  };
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
  readonly capture: CardPage | null;
  readonly latest: LatestPage | null;
  readonly captureMissing: boolean;
  readonly pick: CardPick;
  /** The version on show, `null` where it is the current one. */
  readonly selected: HtmlArtifactVersionSelection | null;
  /** The page Latest serves, where the capture is Latest. */
  readonly served: ArtifactManifest | null;
  readonly readSpan: ArtifactReadSpan;
}): ShownPage | null {
  const { latest, capture, pick, selected } = input;
  const showLatest = (standIn: boolean): ShownPage | null =>
    latest === null ? null : { page: latest, latest: true, standIn };
  // A capture that is Latest shows the page as it is served now, with the
  // markers its comments' pins are drawn by.
  const showCapture = (): ShownPage | null =>
    capture === null
      ? null
      : {
          page:
            input.served === null ||
            artifactManifestsEqual(input.served, capture.manifest)
              ? capture
              : { ...capture, manifest: input.served },
          latest: false,
          standIn: false,
        };
  if (pick.kind === "capture")
    return (
      (input.captureMissing || capture === null ? showLatest(true) : null) ??
      showCapture()
    );
  if (pick.version === null) return showLatest(false) ?? showCapture();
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

/** What the task's index says of a card, before its version is known. */
interface IndexedCard {
  readonly ask: CardAsk;
  readonly content: IndexArtifactContent | null;
  readonly row: EpicIndexPinnedRow | null;
  readonly capture: CardPage | null;
  readonly latest: LatestPage | null;
  /** Told whether the card renders Latest; see `useLatestThroughGap`. */
  readonly settle: (latest: boolean) => void;
}

/**
 * The card by the task's index. Only an answered head is the current version,
 * or one this card showed answered while the pin keeps it, waiting for its
 * next answer or answering without content, under the same reader, content
 * and pick.
 */
export function useIndexedCard(input: CardInput): IndexedCard {
  const { stamp, pick, captureMissing } = input;
  const content = useDisplayedIndexArtifactContent(stamp.artifactId);
  const gap = useLatestThroughGap(content, pickKey(pick));
  const latestPage = useLatestPage(content);
  const latest = showsAnswer(content) || gap.holding ? latestPage : null;
  const row = htmlRowOf(content);
  const capture = useCapturePage(row, input.stampedManifest, input.readSpan);
  return {
    ask: {
      html: row !== null,
      live: latest?.selection ?? null,
      pinned: pinnedVersion({ stamp, capture, latest, captureMissing, pick }),
    },
    content,
    row,
    capture,
    latest,
    settle: gap.settle,
  };
}

/** The frame's source for `shown`. */
function useShownSource(
  artifactId: string,
  shown: ShownPage | null,
  resolveOutsideReference: ArtifactOutsideReferenceResolver,
): ArtifactFrameSource | null {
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

/** A valid live folder can appear before its entry file. */
function waitingForEntry(
  content: IndexArtifactContent | null,
  row: EpicIndexPinnedRow,
  pick: CardPick,
): boolean {
  if (pick.kind === "chosen" && pick.version !== null) return false;
  const head = shownHeadOf(content);
  return (
    head !== null &&
    row.artifact.kind === "html" &&
    indexArtifactSourcePaths(row) !== null &&
    indexArtifactMountFor(row, head.files, null) === null
  );
}

/** What the card stands in with, or the page it shows. */
function cardView(input: {
  readonly content: IndexArtifactContent | null;
  readonly hostReachable: boolean;
  readonly pick: CardPick;
  readonly shown: ShownPage | null;
  readonly selected: HtmlArtifactVersionSelection | null;
  readonly source: ArtifactFrameSource | null;
  readonly pagePlacement: PagePlacement | null;
  readonly openable: boolean;
}): ArtifactRowView {
  const { content, pick, shown, source } = input;
  if (content?.state === "closed")
    return { kind: content.deleted ? "deleted" : "unavailable" };
  const row = rowOf(content);
  if (row === null || !input.hostReachable) return { kind: "loading" };
  if (shown === null && waitingForEntry(content, row, pick))
    return { kind: "loading" };
  // A chosen version that cannot mount keeps the picker, to choose again.
  if (shown === null && htmlRowOf(content) !== null && pick.kind === "chosen")
    return { kind: "version-unavailable" };
  if (shown === null || source === null) return { kind: "unavailable" };
  return {
    kind: "page",
    source,
    selected: input.selected,
    captureMissing: shown.standIn,
    html: true,
    pagePlacement: input.pagePlacement,
    openable: input.openable,
  };
}

/** The page the index has for the version the card is on. */
export function useIndexedPage(
  input: CardInput,
  card: IndexedCard,
  { version, selected }: CardVersion,
): ShownPage | null {
  const served = useStableManifest(selected === null ? version.manifest : null);
  return card.row === null
    ? null
    : shownPage({
        row: card.row,
        capture: card.capture,
        latest: card.latest,
        captureMissing: input.captureMissing,
        pick: input.pick,
        selected,
        served,
        readSpan: input.readSpan,
      });
}

/**
 * A chat turn's artifact card on a task read through the index lane. The
 * turn's capture and a chosen older version are read through the card's
 * host, mounted where the current row places the artifact, and look nowhere
 * outside it. Latest is the head, mount folder and reader of one content pin
 * answer. An answer still to come, or one without content, is not evidence
 * that the capture's files are gone: only a read of one is. While the index is
 * withheld the card keeps the page it last showed, and opens nothing.
 *
 * The page and the history around it come from one answer, so the page is
 * Latest exactly where the picker says so. `drawn` is whether this is what the
 * card shows.
 */
export function useIndexedCardView(
  input: CardInput,
  card: IndexedCard,
  {
    selected,
    page: shown,
    resolveOutsideReference,
    drawn,
  }: {
    readonly selected: HtmlArtifactVersionSelection | null;
    readonly page: ShownPage | null;
    readonly resolveOutsideReference: ArtifactOutsideReferenceResolver;
    readonly drawn: boolean;
  },
): ArtifactRowView {
  const { stamp, pick } = input;
  const { content } = card;
  const openable = useArtifactIndexSession() !== null;
  const source = useShownSource(
    stamp.artifactId,
    shown,
    resolveOutsideReference,
  );
  const pagePlacement = useIndexPagePlacement(
    stamp.artifactId,
    !drawn || source === null || shown === null
      ? null
      : { treePath: shown.page.placedAt },
  );
  const view = cardView({
    content,
    hostReachable: input.hostReachable,
    pick,
    shown,
    selected,
    source,
    pagePlacement,
    openable,
  });
  // Only a Latest the card renders is kept through a gap: one decided while
  // it says Loading was never shown.
  card.settle(drawn && view.kind === "page" && view.selected === null);
  return view;
}
