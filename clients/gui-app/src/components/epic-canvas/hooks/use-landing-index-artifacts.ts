import { taskArtifactModeUsesIndex } from "@/stores/epics/open-epic/artifact-record";
import {
  use,
  useCallback,
  useEffect,
  useMemo,
  useSyncExternalStore,
} from "react";
import { RememberedLandingFocusContext } from "../first-landing-state";
import type {
  EpicIndexArtifact,
  EpicIndexPinnedRow,
} from "@traycer/protocol/host/epic/index-subscribe";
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
import {
  ArtifactIndexAcquiringContext,
  useArtifactIndexSession,
} from "@/stores/epics/artifact-index/artifact-index-session-context";
import {
  currentIndexPinAnswer,
  indexCanAnswerLanding,
  indexPinOf,
  type ArtifactPinAnswer,
} from "@/stores/epics/artifact-index/artifact-index-store";
import {
  awaitingLandingIndex,
  useArtifactIndexRootTotal,
} from "@/stores/epics/artifact-index/use-artifact-index-root-total";
import {
  readArtifactPin,
  useArtifactPin,
} from "@/stores/epics/artifact-index/use-artifact-pin";

const NO_SUBSCRIPTION = (): (() => void) => () => undefined;
const NO_RECORDS: ReadonlyArray<EpicTreeRecord> = [];
const NO_FOCUS = (): null => null;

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
  readonly awaitingAutomaticPlacement: boolean;
  readonly awaitingRememberedPin: boolean;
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
  readonly awaitingAutomaticPlacement: boolean;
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
  const readsPaged = useEpicStore(
    ({ artifactRecordMode, artifactRecordDisplayMode }) =>
      taskArtifactModeUsesIndex(
        artifactRecordMode ?? artifactRecordDisplayMode,
      ),
  );
  const { focus, remembered } = useRememberedFocus(
    args.persistedFocus,
    readsPaged,
  );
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
  const acquiring = use(ArtifactIndexAcquiringContext);
  const needsRememberedPin =
    readsPaged &&
    remembered !== null &&
    !records.some(({ id }) => id === remembered);
  const subscribe =
    session === null ? NO_SUBSCRIPTION : session.store.subscribe;
  const epoch = useSyncExternalStore(
    subscribe,
    () => session?.store.getState().authorityEpoch ?? null,
  );
  useEffect(() => {
    if (session === null || rememberedPinId === null) return undefined;
    if (automatic && focus !== null)
      return focus.holdPin(session, epoch, rememberedPinId);
    return focus?.isUncovered(session, rememberedPinId)
      ? undefined
      : session.acquirePin(rememberedPinId, "row");
  }, [session, epoch, rememberedPinId, automatic, focus]);

  const readRemembered = useCallback(() => {
    if (
      remembered !== null &&
      readsPaged &&
      focus?.store.getState().passed.has(remembered)
    )
      return null;
    if (automatic && needsRememberedPin && acquiring) return "awaiting";
    if (session === null || rememberedPinId === null) return null;
    return focus?.isUncovered(session, rememberedPinId)
      ? null
      : readLandingPin(session, rememberedPinId, automatic);
  }, [
    session,
    rememberedPinId,
    automatic,
    acquiring,
    needsRememberedPin,
    remembered,
    readsPaged,
    focus,
  ]);
  const rememberedAnswer = useSyncExternalStore(subscribe, readRemembered);
  const readAwaitingRoot = useCallback(
    () =>
      (acquiring && readsPaged) ||
      (session !== null && awaitingLandingIndex(session.store.getState())),
    [acquiring, readsPaged, session],
  );
  const awaitingRoot = useSyncExternalStore(subscribe, readAwaitingRoot);
  const rootTotal = useArtifactIndexRootTotal(session);
  const liveRemembered = rememberedLandingRow(rememberedAnswer);
  const requestedRow = requestPin?.state === "live" ? requestPin.row : null;
  const pinnedRecords = useMemo(
    () => pinnedLandingRecords(requestedRow, liveRemembered, hostId),
    [requestedRow, liveRemembered, hostId],
  );
  const holdPlacement = useCallback(
    (answer: LandingPinRead, rootPending: boolean): boolean =>
      automatic &&
      (answer === "awaiting" ||
        (rootPending &&
          (remembered === null ||
            (needsRememberedPin && rememberedLandingRow(answer) === null)))),
    [automatic, remembered, needsRememberedPin],
  );
  const readForPlacement = useCallback(
    (question: LandingQuestionAnswer): LandingPlacementRecords => {
      const requested = readConfirmedLandingPin(session, requestedPinId);
      const rememberedAnswer = readRemembered();
      const row = rememberedLandingRow(rememberedAnswer);
      const pins = pinnedLandingRecords(requested?.row ?? null, row, hostId);
      // A cached or adopted question answer is evidence only in the
      // confirmation it answered. A render can precede a loss of standing.
      const confirmation =
        session === null ? null : epicIndexConfirmationOf(session);
      const firstOpenable =
        confirmation !== null && confirmation === question.confirmation
          ? question.answer
          : null;
      return {
        awaitingAutomaticPlacement: holdPlacement(
          rememberedAnswer,
          readAwaitingRoot(),
        ),
        landingRecords: pins.length === 0 ? records : [...records, ...pins],
        persistedFocus: needsRememberedPin && row === null ? null : remembered,
        index: session === null ? null : { firstOpenable },
      };
    },
    [
      session,
      requestedPinId,
      readRemembered,
      readAwaitingRoot,
      holdPlacement,
      hostId,
      records,
      needsRememberedPin,
      remembered,
    ],
  );
  const passRememberedFocus = useCallback(() => {
    if (!automatic || !needsRememberedPin) return;
    const answer = readRemembered();
    if (answer !== "awaiting" && rememberedLandingRow(answer) === null)
      focus?.pass(remembered);
  }, [automatic, needsRememberedPin, readRemembered, focus, remembered]);

  return {
    readsIndex: session !== null,
    records: pinnedRecords,
    requestedArtifactPending: requestPin?.state === "pending",
    persistedFocus:
      needsRememberedPin && liveRemembered === null ? null : remembered,
    awaitingAutomaticPlacement: holdPlacement(rememberedAnswer, awaitingRoot),
    awaitingRememberedPin: rememberedAnswer === "awaiting",
    readForPlacement,
    passRememberedFocus,
    awaitingIndex: awaitingRoot || rememberedAnswer === "awaiting",
    hasArtifacts: rootTotal !== null && rootTotal > 0,
  };
}

function useRememberedFocus(id: string | null, readsPaged: boolean) {
  const focus = use(RememberedLandingFocusContext);
  const state = useSyncExternalStore(
    focus?.store.subscribe ?? NO_SUBSCRIPTION,
    focus?.store.getState ?? NO_FOCUS,
  );
  return {
    focus,
    remembered: readsPaged && id !== null && state?.passed.has(id) ? null : id,
  };
}

type LandingPinRead = ArtifactPinAnswer | "awaiting" | null;

function readLandingPin(
  session: ArtifactIndexSession,
  artifactId: string,
  automatic: boolean,
): LandingPinRead {
  const state = session.store.getState();
  const pin = indexPinOf(state, artifactId);
  const answer = currentIndexPinAnswer(state, pin);
  if (answer !== null) return answer;
  // A missing entry is acquired by this hook. No answer is owed by a pin
  // whose acquisition finished without coverage.
  return automatic &&
    state.pageReadUnavailable !== true &&
    state.landingReadExhausted !== true &&
    indexCanAnswerLanding(state) &&
    (pin === null || pin.acquiring === true || pin.grade !== null)
    ? "awaiting"
    : null;
}

function rememberedLandingRow(
  answer: LandingPinRead,
): EpicIndexPinnedRow | null {
  return answer !== "awaiting" && answer?.state === "live" ? answer.row : null;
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
  request: EpicIndexPinnedRow | null,
  remembered: EpicIndexPinnedRow | null,
  hostId: string,
): ReadonlyArray<EpicTreeRecord> {
  const live = [request, remembered].flatMap((row) =>
    row === null ? [] : [landingRecord(row.artifact, hostId)],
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
