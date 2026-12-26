import { useLayoutEffect, useState } from "react";
import type { LaneArtifactIdentity } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type { EpicIndexArtifact } from "@traycer/protocol/host/epic/index-subscribe";
import { displayTitle } from "@/lib/display-title";
import { listedArtifactsOf } from "@/lib/registries/artifact-record-port";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import { useArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session-context";
import {
  readArtifactPin,
  type ArtifactPinView,
} from "@/stores/epics/artifact-index/use-artifact-pin";
import { useDrawnIndexArtifact } from "@/stores/epics/artifact-index/use-drawn-index-artifact";
import { sameLaneIdentity } from "@/stores/epics/open-epic/runtime/epic-write-command";
import { useConfirmedArtifactRow } from "./use-confirmed-artifact-row";
import {
  epicIndexConfirmationOf,
  useEpicIndexConfirmation,
} from "./use-epic-index-question";

interface Opening {
  readonly open: boolean;
  /** `null` until a row says what the surface opened on. */
  readonly identity: LaneArtifactIdentity | null;
  /** The index confirmation it opened under. */
  readonly confirmation: string | null;
  /** The last title the index confirmed in this opening. */
  readonly name: string | null;
}

/** The row the opener was drawing. A result outside every level may have none. */
function identityAtOpen(
  session: ArtifactIndexSession,
  artifactId: string,
): LaneArtifactIdentity | null {
  const pin = readArtifactPin(session, artifactId, "row");
  const pinned = pin.state === "live" ? pin.row.artifact : null;
  if (pinned !== null && session.pinAnswerConfirmed(artifactId)) return pinned;
  return listedArtifactsOf(session.store.getState(), artifactId)[0] ?? pinned;
}

function openingOn(
  session: ArtifactIndexSession | null,
  artifactId: string,
): Opening {
  return {
    open: true,
    identity: session === null ? null : identityAtOpen(session, artifactId),
    confirmation: session === null ? null : epicIndexConfirmationOf(session),
    name: null,
  };
}

function useOpeningRow(
  session: ArtifactIndexSession | null,
  nodeId: string,
  open: boolean,
): {
  readonly active: boolean;
  readonly confirmation: string | null;
  readonly answer: ArtifactPinView | null;
  readonly row: EpicIndexArtifact | null;
  readonly name: string | null;
} {
  const active = useArtifactIndexSession() === session;
  const followed = open ? session : null;
  const confirmation = useEpicIndexConfirmation(followed);
  const pinned = useConfirmedArtifactRow(followed, open ? nodeId : null);
  const answer = active && pinned.confirmed ? pinned.pin : null;
  const row = answer?.state === "live" ? answer.row.artifact : null;
  const drawn = useDrawnIndexArtifact(row);
  const name = drawn === null ? null : displayTitle(drawn.title, drawn.kind);
  return { active, confirmation, answer, row, name };
}

/**
 * The artifact a dialog or an editor was opened on, followed while it is
 * open. A row that is gone, or whose kind or creation time differs from the
 * one it opened on, ends the opening. Nothing is followed under a `null`
 * session, where the task holds its whole artifact list.
 */
export function useOpenedArtifact(args: {
  readonly session: ArtifactIndexSession | null;
  readonly nodeId: string;
  readonly open: boolean;
  readonly onEnded: () => void;
}): {
  /** The index confirms the opened artifact in its current standing. */
  readonly confirmed: boolean;
  /**
   * Whether a write may name it: confirmed, or still in the standing it was
   * opened in on a row that said what it is.
   */
  readonly writable: boolean;
  readonly name: string | null;
  /** Reads `confirmed` now, for a check as a request leaves. */
  readonly isCurrent: () => boolean;
} {
  const { session, nodeId, open, onEnded } = args;
  const { active, confirmation, answer, row, name } = useOpeningRow(
    session,
    nodeId,
    open,
  );

  const [opening, setOpening] = useState<Opening>(() =>
    open
      ? openingOn(session, nodeId)
      : { open, identity: null, confirmation: null, name: null },
  );
  const { identity } = opening;
  const confirmed =
    row !== null && (identity === null || sameLaneIdentity(identity, row));
  if (open !== opening.open) {
    // Closing keeps the title for the way out.
    setOpening(open ? openingOn(session, nodeId) : { ...opening, open });
  } else if (confirmed && (identity === null || opening.name !== name)) {
    setOpening({ ...opening, identity: identity ?? row, name });
  }

  const ended = answer !== null && !confirmed;
  useLayoutEffect(() => {
    if (open && ended) onEnded();
  }, [ended, onEnded, open]);

  const openedHere =
    active && confirmation !== null && confirmation === opening.confirmation;
  return {
    confirmed,
    writable:
      session === null ||
      confirmed ||
      (openedHere && answer === null && identity !== null),
    name: opening.name,
    isCurrent: () => {
      if (session === null || identity === null) return false;
      const current = readArtifactPin(session, nodeId, "row");
      return (
        session.pinAnswerConfirmed(nodeId) &&
        current.state === "live" &&
        sameLaneIdentity(identity, current.row.artifact)
      );
    },
  };
}
