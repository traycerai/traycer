import { useLivePublication } from "@/hooks/epic/use-index-served-head";
import { useMemo, useState } from "react";
import type { ToolCallArtifactStamp } from "@traycer/protocol/persistence/epic/content-blocks";
import type { HtmlArtifactVersionSelection } from "@traycer/protocol/host/epic/html-artifact-versions";
import type { ChatAttachmentScopeValue } from "@/components/chat/chat-attachment-scope-context";
import type {
  ArtifactManifest,
  ArtifactReadSpan,
} from "@/lib/sandbox/artifact-serving";
import {
  useHtmlArtifactVersion,
  type HtmlArtifactVersionState,
  type LiveHtmlBundle,
} from "@/hooks/epic/use-epic-html-artifact-version";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { createHostObjectReader } from "@/lib/sandbox/artifact-serving/host-object-reader";
import type { ArtifactProjection } from "@/stores/epics/open-epic/types";

/**
 * What the reader picked from the card's version history. Until a pick the
 * card shows its turn's capture: the card is a record of that turn, so it
 * never moves to a newer version by itself.
 */
export type CardPick =
  | { readonly kind: "capture" }
  | {
      readonly kind: "chosen";
      /** `null` is Latest, which follows the artifact's next save. */
      readonly version: HtmlArtifactVersionSelection | null;
    };

export const CAPTURE: CardPick = { kind: "capture" };

export type ArtifactRowState =
  | { readonly kind: "deleted" | "pending" }
  | {
      readonly kind: "stamped" | "latest";
      readonly manifest: ArtifactManifest;
    };

/** Absence can precede the record; only a tombstone confirms deletion. */
export function selectArtifactRowState(
  stamp: ToolCallArtifactStamp,
  artifact: ArtifactProjection | null,
  stampedObjectMissing: boolean,
  confirmedDeleted: boolean,
): ArtifactRowState {
  if (confirmedDeleted) return { kind: "deleted" };
  if (artifact === null) return { kind: "pending" };
  if (stampedObjectMissing && artifact.head !== undefined) {
    return { kind: "latest", manifest: artifact.head };
  }
  return { kind: "stamped", manifest: stamp.manifest };
}

/** Snapshot refreshes keep a frame serving the same bytes. */
export function useStableManifest(
  manifest: ArtifactManifest | null,
): ArtifactManifest | null {
  const [stable, setStable] = useState(manifest);
  const same = artifactManifestsEqual(stable, manifest);
  if (!same) setStable(manifest);
  const kept = same ? stable : manifest;
  return useLivePublication(kept, manifest);
}

/** Snapshot refreshes must not replace a running document with identical bytes. */
export function artifactManifestsEqual(
  left: ArtifactManifest | null,
  right: ArtifactManifest | null,
): boolean {
  if (left === right) return true;
  if (left === null || right === null) return false;
  const paths = Object.keys(left.files);
  if (paths.length !== Object.keys(right.files).length) return false;
  return paths.every((path) => {
    if (!Object.hasOwn(right.files, path)) return false;
    const a = left.files[path];
    const b = right.files[path];
    return (
      a.sha256 === b.sha256 &&
      a.byteLength === b.byteLength &&
      a.mediaType === b.mediaType
    );
  });
}

/**
 * Reads through the card's host, as a turn's capture and a chosen version
 * are read. A read that finds one of the capture's own files gone tells
 * `onCaptureMissing`.
 */
export function useCaptureReadSpan(
  scope: ChatAttachmentScopeValue,
  stampedManifest: ArtifactManifest | null,
  onCaptureMissing: (manifest: ArtifactManifest | null) => void,
): ArtifactReadSpan {
  return useMemo<ArtifactReadSpan>(() => {
    const read = createHostObjectReader({
      epicId: scope.epicId,
      request: (method, params, signal) => {
        if (scope.client === null) {
          return Promise.reject(new Error("Artifact host is unavailable"));
        }
        return scope.client.requestWithSignal(method, params, signal);
      },
    });
    const stampedHashes = new Set(
      Object.values(stampedManifest?.files ?? {}).map((entry) => entry.sha256),
    );
    return async (sha256, offset, length, signal) => {
      const result = await read(sha256, offset, length, signal);
      // A missing sibling is not evidence that the captured document was evicted.
      if (
        "unavailable" in result &&
        result.unavailable === "missing" &&
        stampedHashes.has(sha256)
      ) {
        onCaptureMissing(stampedManifest);
      }
      return result;
    };
  }, [scope.client, scope.epicId, stampedManifest, onCaptureMissing]);
}

/**
 * The history around the version a card asks for (`pinned`, `null` for
 * Latest), and the version it then shows: `selected` is `null` where that is
 * the artifact's current one. The page and its controls both read this answer.
 */
export function useCardVersion(props: {
  readonly epicId: string;
  readonly artifactId: string;
  readonly html: boolean;
  readonly live: LiveHtmlBundle | null;
  readonly pinned: HtmlArtifactVersionSelection | null;
  /** Reads the capture and, where it is Latest, the page as it is served now. */
  readonly readSpan: ArtifactReadSpan;
  readonly onSelect: (version: HtmlArtifactVersionSelection | null) => void;
}): {
  readonly version: HtmlArtifactVersionState;
  readonly selected: HtmlArtifactVersionSelection | null;
} {
  const phone = useIsMobileViewport();
  // A phone's card has no picker, so it asks for no history.
  const version = useHtmlArtifactVersion({
    ...props,
    readers: { captured: props.readSpan, live: props.readSpan },
    html: props.html && !phone,
  });
  // The history can name a listed save with a capture's files. The card keeps
  // the capture itself, which is what Open in panel hands to the tile.
  return {
    version,
    selected: version.selectedVersion === null ? null : props.pinned,
  };
}
