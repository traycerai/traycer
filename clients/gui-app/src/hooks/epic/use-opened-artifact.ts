import {
  useCallback,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
} from "react";
import type { LaneArtifactIdentity } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type { EpicIndexArtifact } from "@traycer/protocol/host/epic/index-subscribe";
import {
  confirmedLevelArtifact,
  confirmedLevelArtifacts,
} from "@/stores/epics/artifact-index/artifact-index-store";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import { useArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session-context";
import { readArtifactPin } from "@/stores/epics/artifact-index/use-artifact-pin";
import {
  sameLaneIdentity,
  type LaneWriteBaseline,
} from "@/stores/epics/open-epic/runtime/epic-write-command";
import { useConfirmedArtifactRow } from "./use-confirmed-artifact-row";
import { useIndexAuthorityEpoch } from "./use-drawn-index-answer";
import { useEpicIndexConfirmation } from "./use-epic-index-question";

const NO_SUBSCRIPTION = (): (() => void) => () => undefined;

interface Opening {
  readonly open: boolean;
  /** The session and authority epoch it opened on, for as long as it lasts. */
  readonly session: ArtifactIndexSession | null;
  readonly epoch: string | null;
  /** The artifact the opener drew, `null` until a confirmed pin says. */
  readonly identity: LaneArtifactIdentity | null;
  /** The same for a write to name: never from a pin not confirmed. */
  readonly openedOn: LaneWriteBaseline | null;
}

function baselineOf(artifact: EpicIndexArtifact): LaneWriteBaseline {
  const { kind, createdAt, title } = artifact;
  return { identity: { kind, createdAt }, value: title };
}

/** A row pressed outside every level may be listed nowhere. */
function openingOn(
  session: ArtifactIndexSession,
  artifactId: string,
  fromRow: boolean,
  rowBaseline: LaneWriteBaseline | undefined,
): Opening {
  const state = session.store.getState();
  const pin = readArtifactPin(session, artifactId, "row");
  const pinned = pin.state === "live" ? pin.row.artifact : null;
  const confirmed = session.pinAnswerConfirmed(artifactId) ? pinned : null;
  const listed = confirmedLevelArtifact(state, artifactId);
  const known = fromRow ? (listed ?? confirmed) : (confirmed ?? listed);
  const openedOn = rowBaseline ?? (known === null ? null : baselineOf(known));
  return {
    open: true,
    session,
    epoch: state.authorityEpoch,
    // A tab draws its pin whether or not it is confirmed. A row does not.
    identity: openedOn?.identity ?? (fromRow ? null : pinned),
    openedOn,
  };
}

/** Whether the index answers, as it stands now, that the artifact is gone. */
export function useArtifactGone(
  session: ArtifactIndexSession | null,
  artifactId: string | null,
): boolean {
  const read = useCallback(
    () =>
      session !== null &&
      artifactId !== null &&
      session.pinAnswerConfirmed(artifactId) &&
      readArtifactPin(session, artifactId, "row").state !== "live",
    [session, artifactId],
  );
  return useSyncExternalStore(
    session?.store.subscribe ?? NO_SUBSCRIPTION,
    read,
  );
}

/** Whether every current row listed at the ID is another artifact. */
function useListedAsAnother(
  session: ArtifactIndexSession | null,
  artifactId: string,
  identity: LaneArtifactIdentity | null,
): boolean {
  const read = useCallback(() => {
    if (session === null || identity === null) return false;
    let listed = false;
    for (const artifact of confirmedLevelArtifacts(session.store.getState())) {
      if (artifact.id !== artifactId) continue;
      if (sameLaneIdentity(identity, artifact)) return false;
      listed = true;
    }
    return listed;
  }, [session, artifactId, identity]);
  return useSyncExternalStore(
    session?.store.subscribe ?? NO_SUBSCRIPTION,
    read,
  );
}

/** What the index says of the artifact an editor is open on. */
function useOpeningRow(
  session: ArtifactIndexSession | null,
  nodeId: string,
  identity: LaneArtifactIdentity | null,
): {
  readonly epoch: string | null;
  /** The index stands, so what it says now counts. */
  readonly standing: boolean;
  /** The pin is answered as the index stands now, with `row` where it is live. */
  readonly answered: boolean;
  readonly row: EpicIndexArtifact | null;
  readonly listedAsAnother: boolean;
} {
  const active = useArtifactIndexSession() === session;
  const standing = useEpicIndexConfirmation(session) !== null && active;
  const epoch = useIndexAuthorityEpoch(session);
  const { pin, confirmed } = useConfirmedArtifactRow(
    session,
    session === null ? null : nodeId,
  );
  const listedAsAnother = useListedAsAnother(session, nodeId, identity);
  const answered = active && confirmed;
  return {
    epoch,
    standing,
    answered,
    row: answered && pin?.state === "live" ? pin.row.artifact : null,
    listedAsAnother,
  };
}

/**
 * The artifact an editor was opened on, followed while it is open, through a
 * hold of the index too. The opening ends once the index, as it stands, says
 * the artifact is gone or has another kind or creation time: by its answer
 * for the pin, or by its current rows while the pin has none. So does another
 * session or authority epoch, whose rows are another task's even where they
 * read the same. Nothing is followed under a `null` session, where the task
 * holds its whole artifact list.
 */
export function useOpenedArtifact(args: {
  readonly session: ArtifactIndexSession | null;
  readonly nodeId: string;
  /** A list row opened it, and names the artifact ahead of its pin. */
  readonly fromRow: boolean;
  /** The creation and title from a current result outside the held levels. */
  readonly rowBaseline?: LaneWriteBaseline;
  readonly open: boolean;
  readonly onEnded: () => void;
}): {
  /**
   * Whether a write may name it: the index stands, and the opening has not
   * ended. A pin the index has not answered yet, or answered before a hold,
   * blocks nothing.
   */
  readonly writable: boolean;
  /**
   * The artifact its write is made on, and the title that had: `null` while
   * neither a current row nor a confirmed pin has said, and `undefined` under
   * a `null` session.
   */
  readonly openedOn: LaneWriteBaseline | null | undefined;
} {
  const { session, nodeId, fromRow, open, onEnded } = args;
  const begin = (): Opening =>
    open && session !== null
      ? openingOn(session, nodeId, fromRow, args.rowBaseline)
      : { open, session, epoch: null, identity: null, openedOn: null };
  const [opening, setOpening] = useState<Opening>(begin);
  const { identity, openedOn } = opening;
  const { epoch, standing, answered, row, listedAsAnother } = useOpeningRow(
    open ? session : null,
    nodeId,
    identity,
  );

  const replaced = session !== opening.session || epoch !== opening.epoch;
  const confirmed =
    !replaced &&
    row !== null &&
    (identity === null || sameLaneIdentity(identity, row));
  if (open !== opening.open) {
    setOpening(open ? begin() : { ...opening, open });
  } else if (confirmed && openedOn === null) {
    setOpening({ ...opening, identity: row, openedOn: baselineOf(row) });
  }

  const ended =
    replaced || (answered ? !confirmed : standing && listedAsAnother);
  useLayoutEffect(() => {
    if (open && ended) onEnded();
  }, [ended, onEnded, open]);

  return {
    writable: !ended && (session === null || standing),
    openedOn: session === null ? undefined : openedOn,
  };
}
