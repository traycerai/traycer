import { useLivePublication } from "@/hooks/epic/use-index-served-head";
import { useCallback, useMemo, useState } from "react";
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
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { artifactManifestsEqual } from "@/lib/sandbox/artifact-serving/artifact-manifest";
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

/** What a card holds however the task's artifacts are read. */
export interface CardInput {
  readonly stamp: ToolCallArtifactStamp;
  readonly epicId: string;
  /** The peer that serves the chat's pages, and so their version history. */
  readonly servingHostId: string;
  /** The turn's capture, kept by what it serves. */
  readonly stampedManifest: ArtifactManifest | null;
  /** The card's host found one of the capture's own files gone. */
  readonly captureMissing: boolean;
  /** Whether the card has, or had, a host to read the capture through. */
  readonly hostReachable: boolean;
  /** Reads the capture and a chosen version, through the card's host. */
  readonly readSpan: ArtifactReadSpan;
  readonly pick: CardPick;
  readonly onPick: (version: HtmlArtifactVersionSelection | null) => void;
}

/** The version a card asks for, by one way of reading the task's artifacts. */
export interface CardAsk {
  /** Whether the artifact is an html artifact, whose history is listed. */
  readonly html: boolean;
  readonly live: LiveHtmlBundle | null;
  /** `null` is Latest. */
  readonly pinned: HtmlArtifactVersionSelection | null;
}

/**
 * The history around the version a card asked for, and the version it then
 * shows: `selected` is `null` where that is the artifact's current one.
 */
export interface CardVersion {
  readonly version: HtmlArtifactVersionState;
  readonly selected: HtmlArtifactVersionSelection | null;
}

/** A capture with a file gone, and the computer that said so. */
interface MissingCapture {
  readonly manifest: ArtifactManifest | null;
  readonly hostId: string;
}

/** What a card holds, for as long as it is mounted. */
export function useCardInput(
  stamp: ToolCallArtifactStamp,
  scope: ChatAttachmentScopeValue,
): CardInput {
  const { epicId, servingHostId } = scope;
  const { client, hostId } = useLastHost(scope);
  const stampedManifest = useStableManifest(stamp.manifest);
  const [missing, setMissing] = useState<MissingCapture | null>(null);
  // A card that scrolls away and back opens on its capture again.
  const [pick, setPick] = useState<CardPick>(CAPTURE);
  const onPick = useCallback(
    (version: HtmlArtifactVersionSelection | null): void => {
      setPick({ kind: "chosen", version });
    },
    [],
  );
  const onCaptureMissing = useCallback(
    (manifest: ArtifactManifest | null): void => {
      setMissing({ manifest, hostId });
    },
    [hostId],
  );
  const readSpan = useCaptureReadSpan(
    client,
    epicId,
    stampedManifest,
    onCaptureMissing,
  );
  return {
    stamp,
    epicId,
    servingHostId,
    stampedManifest,
    // Another computer may have the file.
    captureMissing:
      missing !== null &&
      missing.hostId === hostId &&
      artifactManifestsEqual(missing.manifest, stampedManifest),
    hostReachable: client !== null,
    readSpan,
    pick,
    onPick,
  };
}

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

type CardHost = Pick<ChatAttachmentScopeValue, "client" | "hostId">;

/**
 * The card's host, or the last one it had while there is none: a page on show
 * stays through that. The client goes with its computer's id, as an answer
 * counts for the computer that gave it.
 */
function useLastHost({ client, hostId }: CardHost): CardHost {
  const [last, setLast] = useState<CardHost>({ client, hostId });
  if (client === null || (client === last.client && hostId === last.hostId))
    return last;
  const host = { client, hostId };
  setLast(host);
  return host;
}

/**
 * Reads through the card's host, as a turn's capture and a chosen version
 * are read. A read that finds one of the capture's own files gone tells
 * `onCaptureMissing`.
 */
function useCaptureReadSpan(
  client: ChatAttachmentScopeValue["client"],
  epicId: string,
  stampedManifest: ArtifactManifest | null,
  onCaptureMissing: (manifest: ArtifactManifest | null) => void,
): ArtifactReadSpan {
  return useMemo<ArtifactReadSpan>(() => {
    const read = createHostObjectReader({
      epicId,
      request: (method, params, signal) => {
        if (client === null) {
          return Promise.reject(new Error("Artifact host is unavailable"));
        }
        return client.requestWithSignal(method, params, signal);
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
  }, [client, epicId, stampedManifest, onCaptureMissing]);
}

/** The version a card shows. The page and its controls both read this answer. */
export function useCardVersion(input: CardInput, ask: CardAsk): CardVersion {
  const phone = useIsMobileViewport();
  const client = useHostClientForHostId(input.servingHostId);
  // A phone's card has no picker, so it asks for no history.
  const version = useHtmlArtifactVersion({
    epicId: input.epicId,
    artifactId: input.stamp.artifactId,
    client,
    hostId: input.servingHostId,
    html: ask.html && !phone,
    live: ask.live,
    pinned: ask.pinned,
    // Latest is read as the capture is, where the capture is the current one.
    readers: { captured: input.readSpan, live: input.readSpan },
    onSelect: input.onPick,
  });
  // The history can name a listed save with a capture's files. The card keeps
  // the capture itself, which is what Open in panel hands to the tile.
  return {
    version,
    selected: version.selectedVersion === null ? null : ask.pinned,
  };
}
