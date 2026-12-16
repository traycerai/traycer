import { useEffect, useMemo, useSyncExternalStore } from "react";
import type {
  EpicIndexArtifact,
  EpicIndexLevelKey,
} from "@traycer/protocol/host/epic/index-subscribe";
import { useEpicIndexFirstOpenable } from "@/hooks/epic/use-epic-index-first-openable-query";
import { epicIndexConfirmationOf } from "@/hooks/epic/use-epic-index-question";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { MARKDOWN_ARTIFACT_KINDS } from "@/lib/artifacts/node-display";
import { displayTitle } from "@/lib/display-title";
import type {
  AutoOpenFirstOpenable,
  AutoOpenTarget,
} from "@/lib/epic-auto-open";
import type { EpicTreeRecord } from "@/lib/epic-selectors";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import { getEpicSessionHandleHostId } from "@/lib/registries/epic-session-registry";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session-context";
import {
  canonicalIndexLevelKey,
  indexLevelOf,
} from "@/stores/epics/artifact-index/artifact-index-store";
import { useArtifactPin } from "@/stores/epics/artifact-index/use-artifact-pin";

/** The task's root level, read for its total alone. */
const ROOT_LEVEL_KEY: EpicIndexLevelKey = {
  position: { kind: "root" },
  sort: { field: "updated", direction: "desc" },
  filter: { statuses: [], kinds: [] },
};
const ROOT_LEVEL_CANONICAL_KEY = canonicalIndexLevelKey(ROOT_LEVEL_KEY);

const NO_SUBSCRIPTION = (): (() => void) => () => undefined;
const NO_RECORDS: ReadonlyArray<EpicTreeRecord> = [];

/** What the landing reads of a task that is read through the index lane. */
export interface LandingIndexArtifacts {
  /** Whether the task is read through the index lane at all. */
  readonly readsIndex: boolean;
  /**
   * The requested and the remembered artifact as landing records, each once
   * its pin answers `live`. Empty where the task reads its own artifacts,
   * which are among the task's records already.
   */
  readonly records: ReadonlyArray<EpicTreeRecord>;
  /** The remembered artifact's pin has not answered yet. */
  readonly persistedFocusPending: boolean;
  /** Whether the task holds any artifact: its root level's total, once known. */
  readonly hasArtifacts: boolean;
}

/**
 * The landing's artifacts for a task read through the index lane, which
 * holds no artifact list: the explicit request and the remembered focus are
 * pinned at row grade (chats are among the task's records and are not), and
 * the root level is held for its total.
 */
export function useLandingIndexArtifacts(args: {
  readonly requestedArtifactId: string | undefined;
  readonly persistedFocus: string | null;
  /** The task's records, which a pin does not repeat. */
  readonly records: ReadonlyArray<EpicTreeRecord>;
}): LandingIndexArtifacts {
  const { requestedArtifactId, persistedFocus, records } = args;
  const session = useArtifactIndexSession();
  const hostId = useLandingHostId();
  const pinnable = (id: string | null | undefined): string | null =>
    session === null ||
    id === null ||
    id === undefined ||
    records.some((record) => record.id === id)
      ? null
      : id;
  const requestPin = useArtifactPin(pinnable(requestedArtifactId), "row");
  const persistedPin = useArtifactPin(pinnable(persistedFocus), "row");

  useEffect(() => {
    if (session === null) return undefined;
    // A new hold draws no rows: the level is read for its total alone.
    const hold = session.holdLevel(ROOT_LEVEL_KEY);
    return () => hold.release();
  }, [session]);
  const rootTotal = useSyncExternalStore(
    session === null ? NO_SUBSCRIPTION : session.store.subscribe,
    () =>
      session === null
        ? null
        : (indexLevelOf(session.store.getState(), ROOT_LEVEL_CANONICAL_KEY)
            ?.total ?? null),
  );

  const pinnedRecords = useMemo(() => {
    const live = [requestPin, persistedPin].flatMap((pin) =>
      pin?.state === "live" ? [landingRecord(pin.row.artifact, hostId)] : [],
    );
    if (live.length === 0) return NO_RECORDS;
    return live.filter(
      (record, index) =>
        live.findIndex((other) => other.id === record.id) === index,
    );
  }, [requestPin, persistedPin, hostId]);

  return {
    readsIndex: session !== null,
    records: pinnedRecords,
    persistedFocusPending: persistedPin?.state === "pending",
    hasArtifacts: rootTotal !== null && rootTotal > 0,
  };
}

/** What a landing may first take of the first openable artifact. */
export interface LandingFirstOpenableOffer {
  /** The answer on offer, or `null` while there is none to take. */
  readonly offered: AutoOpenFirstOpenable | null;
  /**
   * The index confirmation in force (`epicIndexConfirmationOf`): an answer
   * taken under one confirmation is kept only while it is unchanged.
   */
  readonly confirmation: string | null;
}

/**
 * The serving computer's first openable artifact in tree order, as the
 * landing may first take it: asked only while `asking`, and offered only
 * while the question is live and Query holds the answer fresh - not older
 * than the gate allows, and not invalidated - so a landing never takes an
 * answer an earlier one left in the cache. Once taken, the landing keeps it
 * itself (`useEpicRouteSynchronization`), since nothing is offered after it
 * stops asking. Answers are the question gate's, so an `unavailable` one is
 * asked again only as the gate allows, whichever landing asks.
 */
export function useLandingFirstOpenable(args: {
  readonly epicId: string;
  readonly asking: boolean;
}): LandingFirstOpenableOffer {
  const session = useArtifactIndexSession();
  const hostId = useLandingHostId();
  const confirmation = useSyncExternalStore(
    session === null ? NO_SUBSCRIPTION : session.store.subscribe,
    () => (session === null ? null : epicIndexConfirmationOf(session)),
  );
  const question = useEpicIndexFirstOpenable({
    session,
    client: useEpicSessionHostClient(),
    epicId: args.epicId,
    kinds: MARKDOWN_ARTIFACT_KINDS,
    enabled: args.asking,
  });
  // A question the host's readiness has paused still shows what it cached,
  // and a paused observer never calls it stale.
  const answer =
    args.asking &&
    question.isEnabled &&
    !question.isStale &&
    question.data?.kind === "answer"
      ? question.data
      : null;
  const offered = useMemo(
    () =>
      answer === null
        ? null
        : {
            target:
              answer.artifact === null
                ? null
                : landingTarget(answer.artifact, hostId),
          },
    [answer, hostId],
  );
  return { offered, confirmation };
}

/** The host the task's own records name: the session's. */
function useLandingHostId(): string {
  return (
    getEpicSessionHandleHostId(useOpenEpicHandle()) ?? UNKNOWN_HOST_PLACEHOLDER
  );
}

function landingTarget(
  artifact: EpicIndexArtifact,
  hostId: string,
): AutoOpenTarget {
  return {
    id: artifact.id,
    type: artifact.kind,
    name: displayTitle(artifact.title, artifact.kind),
    hostId,
  };
}

/** A pinned artifact as the task's own records name it. */
function landingRecord(
  artifact: EpicIndexArtifact,
  hostId: string,
): EpicTreeRecord {
  return {
    id: artifact.id,
    parentId: artifact.parentId,
    name: displayTitle(artifact.title, artifact.kind),
    type: artifact.kind,
    status: "status" in artifact ? artifact.status : null,
    hostId,
  };
}
