import { use, useCallback, useMemo, useSyncExternalStore } from "react";
import { RememberedLandingFocusContext } from "../first-landing-state";
import type { EpicIndexArtifact } from "@traycer/protocol/host/epic/index-subscribe";
import { useEpicIndexFirstOpenable } from "@/hooks/epic/use-epic-index-first-openable-query";
import { epicIndexConfirmationOf } from "@/hooks/epic/use-epic-index-question";
import { useEpicStore } from "@/hooks/use-epic-store";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { MARKDOWN_ARTIFACT_KINDS } from "@/lib/artifacts/node-display";
import { displayTitle } from "@/lib/display-title";
import type {
  AutoOpenFirstOpenable,
  AutoOpenIndexLanding,
  AutoOpenTarget,
} from "@/lib/epic-auto-open";
import type { EpicTreeRecord } from "@/lib/epic-selectors";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import { getEpicSessionHandleHostId } from "@/lib/registries/epic-session-registry";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import { useArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session-context";
import {
  awaitingLandingIndex,
  useArtifactIndexRootTotal,
} from "@/stores/epics/artifact-index/use-artifact-index-root-total";
import {
  readArtifactPin,
  useArtifactPin,
  type ArtifactPinView,
} from "@/stores/epics/artifact-index/use-artifact-pin";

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
  /** The requested artifact's pin has not answered yet. */
  readonly requestedArtifactPending: boolean;
  readonly persistedFocus: string | null;
  readonly awaitingRootBeforeFallback: boolean;
  readonly readForPlacement: (
    question: LandingQuestionAnswer,
  ) => LandingPlacementRecords;
  readonly passRememberedFocus: () => void;
  /** Whether the task holds any artifact: its root level's total, once known. */
  readonly hasArtifacts: boolean;
  readonly awaitingIndex: boolean;
}

interface LandingQuestionAnswer {
  readonly confirmation: string | null;
  readonly answer: AutoOpenFirstOpenable | null;
}

interface LandingPlacementRecords {
  readonly landingRecords: ReadonlyArray<EpicTreeRecord>;
  readonly persistedFocus: string | null;
  readonly index: AutoOpenIndexLanding | null;
}

/**
 * The landing's artifacts for a task read through the index lane, which
 * holds no artifact list: the explicit request and the remembered focus are
 * pinned at row grade (chats are among the task's records and are not), and
 * the root level is held for its total.
 */
export function useLandingIndexArtifacts(args: {
  readonly requestedArtifactId: string | undefined;
  readonly automatic: boolean;
  readonly persistedFocus: string | null;
  /** The task's records, which a pin does not repeat. */
  readonly records: ReadonlyArray<EpicTreeRecord>;
}): LandingIndexArtifacts {
  const { requestedArtifactId, automatic, records } = args;
  const rememberedFocus = use(RememberedLandingFocusContext);
  const readsPaged = useEpicStore(
    ({ artifactRecordMode, artifactRecordDisplayMode }) =>
      (artifactRecordMode ?? artifactRecordDisplayMode)?.pair ===
      "state2Index1",
  );
  const remembered =
    readsPaged &&
    args.persistedFocus !== null &&
    rememberedFocus?.passed.has(args.persistedFocus)
      ? null
      : args.persistedFocus;
  const session = useArtifactIndexSession();
  const hostId = useLandingHostId();
  const pinnable = (id: string | null | undefined): string | null =>
    session === null ||
    id === null ||
    id === undefined ||
    records.some((record) => record.id === id)
      ? null
      : id;
  const requestedPinId = pinnable(requestedArtifactId);
  const requestPin = useArtifactPin(requestedPinId, "row");
  const rememberedPinId = pinnable(remembered);
  const liveRemembered = useConfirmedLandingPin(session, rememberedPinId);
  const rootTotal = useArtifactIndexRootTotal(session);
  const awaitingIndex = useSyncExternalStore(
    session === null ? NO_SUBSCRIPTION : session.store.subscribe,
    () => session !== null && awaitingLandingIndex(session.store.getState()),
  );
  const pinnedRecords = useMemo(
    () => pinnedLandingRecords(requestPin, liveRemembered, hostId),
    [requestPin, liveRemembered, hostId],
  );
  const needsRememberedPin =
    readsPaged &&
    remembered !== null &&
    !records.some(({ id }) => id === remembered);
  const readRemembered = useCallback(
    () => readConfirmedLandingPin(session, rememberedPinId),
    [session, rememberedPinId],
  );
  const readForPlacement = useCallback(
    (question: LandingQuestionAnswer): LandingPlacementRecords => {
      const requested = readConfirmedLandingPin(session, requestedPinId);
      const rememberedAnswer = readRemembered();
      const pins = pinnedLandingRecords(requested, rememberedAnswer, hostId);
      // A cached or adopted question answer is evidence only in the
      // confirmation it answered. A render can precede a loss of standing.
      const confirmation =
        session === null ? null : epicIndexConfirmationOf(session);
      const firstOpenable =
        confirmation !== null && confirmation === question.confirmation
          ? question.answer
          : null;
      return {
        landingRecords: pins.length === 0 ? records : [...records, ...pins],
        persistedFocus:
          needsRememberedPin && rememberedAnswer === null ? null : remembered,
        index: session === null ? null : { firstOpenable },
      };
    },
    [
      session,
      requestedPinId,
      readRemembered,
      hostId,
      records,
      needsRememberedPin,
      remembered,
    ],
  );
  const pass = rememberedFocus?.pass;
  const passRememberedFocus = useCallback(() => {
    if (automatic && needsRememberedPin && readRemembered() === null)
      pass?.(remembered);
  }, [automatic, needsRememberedPin, readRemembered, pass, remembered]);

  return {
    readsIndex: session !== null,
    records: pinnedRecords,
    requestedArtifactPending: requestPin?.state === "pending",
    persistedFocus:
      needsRememberedPin && liveRemembered === null ? null : remembered,
    awaitingRootBeforeFallback:
      automatic &&
      needsRememberedPin &&
      liveRemembered === null &&
      awaitingIndex,
    readForPlacement,
    passRememberedFocus,
    awaitingIndex,
    hasArtifacts: rootTotal !== null && rootTotal > 0,
  };
}

function useConfirmedLandingPin(
  session: ArtifactIndexSession | null,
  artifactId: string | null,
) {
  const pin = useArtifactPin(artifactId, "row");
  const confirmed = useSyncExternalStore(
    session === null ? NO_SUBSCRIPTION : session.store.subscribe,
    () =>
      artifactId !== null && session?.pinAnswerConfirmed(artifactId) === true,
  );
  return confirmed && pin?.state === "live" ? pin : null;
}

/** Placement can run after a render's confirmed answer has lost standing. */
function readConfirmedLandingPin(
  session: ArtifactIndexSession | null,
  artifactId: string | null,
) {
  if (
    session === null ||
    artifactId === null ||
    !session.pinAnswerConfirmed(artifactId)
  )
    return null;
  const pin = readArtifactPin(session, artifactId, "row");
  return pin.state === "live" ? pin : null;
}

function pinnedLandingRecords(
  request: ArtifactPinView | null,
  remembered: ArtifactPinView | null,
  hostId: string,
): ReadonlyArray<EpicTreeRecord> {
  const live = [request, remembered].flatMap((pin) =>
    pin?.state === "live" ? [landingRecord(pin.row.artifact, hostId)] : [],
  );
  if (live.length === 0) return NO_RECORDS;
  return live.filter(
    (record, index) => live.findIndex(({ id }) => id === record.id) === index,
  );
}

/** What a landing may first take of the first openable artifact. */
export interface LandingFirstOpenableOffer {
  /** The answer on offer, or `null` while there is none to take. */
  readonly fetching: boolean;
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
  const { result: question, recovering } = useEpicIndexFirstOpenable({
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
  return {
    offered,
    confirmation,
    fetching:
      recovering ||
      (question.isEnabled &&
        question.isFetching &&
        question.failureCount === 0),
  };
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
