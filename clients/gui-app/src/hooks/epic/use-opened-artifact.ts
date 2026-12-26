import {
  useCallback,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
} from "react";
import type { LaneArtifactIdentity } from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type { EpicIndexArtifact } from "@traycer/protocol/host/epic/index-subscribe";
import { readArtifactIdentity } from "@/lib/registries/artifact-record-port";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import { useArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session-context";
import { drawableIndexArtifact } from "@/stores/epics/artifact-index/pinned-artifact";
import { readArtifactPin } from "@/stores/epics/artifact-index/use-artifact-pin";
import type { LaneWriteBaseline } from "@/stores/epics/open-epic/runtime/epic-write-command";
import { useConfirmedArtifactRow } from "./use-confirmed-artifact-row";
import { useIndexAuthorityEpoch } from "./use-drawn-index-answer";
import { useEpicIndexConfirmation } from "./use-epic-index-question";

const NO_SUBSCRIPTION = (): (() => void) => () => undefined;

interface Opening {
  readonly open: boolean;
  /** The session and authority epoch it opened on, for as long as it lasts. */
  readonly session: ArtifactIndexSession | null;
  readonly epoch: string | null;
  /** The pressed creation, or a present answer if the opener has no creation. */
  readonly openedOn: LaneWriteBaseline | null;
}

export function renameBaselineOf(
  artifact: Pick<EpicIndexArtifact, "kind" | "createdAt" | "title">,
): LaneWriteBaseline {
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
  const drawn = fromRow
    ? null
    : drawableIndexArtifact(readArtifactPin(session, artifactId, "row"));
  const answer = drawn ?? readArtifactIdentity(session, artifactId, null);
  const known = answer === "refuted" ? null : answer;
  const openedOn =
    rowBaseline ?? (known === null ? null : renameBaselineOf(known));
  return {
    open: true,
    session,
    epoch: state.authorityEpoch,
    openedOn,
  };
}

/** A present answer says the pressed creation is gone or replaced. */
export function artifactRenameRefused(
  session: ArtifactIndexSession | null,
  artifactId: string | null,
  identity: LaneArtifactIdentity | null,
): boolean {
  return (
    artifactId !== null &&
    readArtifactIdentity(session, artifactId, identity) === "refuted"
  );
}

export function useArtifactRenameRefused(
  session: ArtifactIndexSession | null,
  artifactId: string | null,
  identity: LaneArtifactIdentity | null,
): boolean {
  const read = useCallback(
    () => artifactRenameRefused(session, artifactId, identity),
    [session, artifactId, identity],
  );
  return useSyncExternalStore(
    session?.store.subscribe ?? NO_SUBSCRIPTION,
    read,
  );
}

/** What the index says of the artifact an editor is open on. */
function useOpeningRow(
  session: ArtifactIndexSession | null,
  nodeId: string,
  opening: Opening,
): {
  readonly standing: boolean;
  readonly ended: boolean;
  readonly confirmed: EpicIndexArtifact | null;
} {
  const identity = opening.openedOn?.identity ?? null;
  const active = useArtifactIndexSession() === session;
  const standing = useEpicIndexConfirmation(session) !== null && active;
  const epoch = useIndexAuthorityEpoch(session);
  useConfirmedArtifactRow(session, nodeId);
  const read = useCallback(
    () => readArtifactIdentity(active ? session : null, nodeId, identity),
    [active, session, nodeId, identity],
  );
  const answer = useSyncExternalStore(
    session?.store.subscribe ?? NO_SUBSCRIPTION,
    read,
  );
  const replaced = session !== opening.session || epoch !== opening.epoch;
  return {
    standing,
    ended: replaced || answer === "refuted",
    confirmed: replaced || answer === "refuted" ? null : answer,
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
  /** The creation and title of the row the person pressed. */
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
      : { open, session, epoch: null, openedOn: null };
  const [opening, setOpening] = useState<Opening>(begin);
  const { openedOn } = opening;
  const { standing, ended, confirmed } = useOpeningRow(
    open ? session : null,
    nodeId,
    opening,
  );
  if (open !== opening.open) {
    setOpening(open ? begin() : { ...opening, open });
  } else if (confirmed !== null && openedOn === null) {
    setOpening({ ...opening, openedOn: renameBaselineOf(confirmed) });
  }

  useLayoutEffect(() => {
    if (open && ended) onEnded();
  }, [ended, onEnded, open]);

  return {
    writable: !ended && (session === null || standing),
    openedOn: session === null ? undefined : openedOn,
  };
}
