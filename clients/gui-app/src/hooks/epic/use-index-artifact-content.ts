import {
  artifactIndexPinConfirmsAbsence,
  artifactIndexReadAttachment,
  artifactIndexReadAttachmentCurrent,
  retainedIndexReferences,
  artifactIndexAttachmentSubscription,
} from "@/stores/epics/artifact-index/artifact-index-record-evidence";
/**
 * Show confirmed and local references with the row that supplied them.
 * An answer without references keeps the last pair while the pin retains
 * that content. Otherwise an answered row is unavailable. Pending reads
 * can wait. Deletion and unknownId keep the last pair until confirmation
 * closes the body.
 *
 * Dispatch only when the active pin's own answer names the object.
 * A retained object without current references must wait. Check the
 * requester, session, authority epoch and object through reply and byte
 * handoff with `fenceArtifactReadSpan`. Discard stale replies. A changed
 * requester or authority needs a fresh reader scope to prevent reuse.
 */
import {
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { HostRequestAbortedError } from "@traycer-clients/shared/host-transport/host-messenger";
import { guardHostDispatch } from "@traycer/protocol/host-transport/dispatch-lifetime";
import type {
  EpicReadArtifactObjectRequest,
  EpicReadArtifactObjectResponse,
} from "@traycer/protocol/host/epic/artifact-objects";
import type {
  EpicIndexContent,
  EpicIndexPinnedRow,
} from "@traycer/protocol/host/epic/index-subscribe";
import type { HostRpcRegistry } from "@traycer/protocol/host/registry";
import { useIndexArtifactPathSource } from "@/hooks/epic/use-index-artifact-path-source";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import type { IndexArtifactPathSource } from "@/lib/host/resolve-index-artifact-path";
import { TASK_STATE_SELECTION_SUPPORTED } from "@traycer-clients/shared/host-transport/served-stream-majors";
import {
  useArtifactIndexDisplaySession,
  useArtifactIndexSession,
} from "@/stores/epics/artifact-index/artifact-index-session-context";
import { indexArtifactSourcePaths } from "@/lib/artifacts/index-artifact-paths";
import {
  readHostReadiness,
  useReactiveHostReadiness,
} from "@/hooks/host/use-reactive-host-readiness";
import { accountUserId, useAuthStore } from "@/stores/auth/auth-store";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import type { ArtifactObjectGuard } from "@/lib/sandbox/artifact-serving/artifact-object-guard";
import {
  fenceArtifactReadSpan,
  type ArtifactReadSpan,
} from "@/lib/sandbox/artifact-serving/artifact-server";
import { createHostObjectReader } from "@/lib/sandbox/artifact-serving/host-object-reader";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import type { IndexPinContentWithRefs } from "@/stores/epics/artifact-index/artifact-index-store";
import {
  readArtifactPin,
  useArtifactPinOn,
  usePinAnswerConfirmed,
  type ArtifactPinView,
} from "@/stores/epics/artifact-index/use-artifact-pin";

/**
 * Reads a pinned artifact's objects from the serving computer. As a guard,
 * it holds a viewer's own requests for them to the same checks its reads
 * have.
 */
export interface IndexContentReader extends ArtifactObjectGuard {
  readonly hostId: string;
  readonly readSpan: ArtifactReadSpan;
}

export interface IndexShownContent {
  /** Where the content sits: the row of the answer that carried it. */
  readonly row: EpicIndexPinnedRow;
  readonly content: IndexPinContentWithRefs;
  /**
   * Whether `content` is the pin's live answer, rather than its last answer
   * drawn while it waits or content kept through an answer without
   * references: only an answered one stands for what the artifact serves
   * now.
   */
  readonly answered: boolean;
  /** Whether `content` is the last answer of a pin now waiting for its next. */
  readonly awaiting: boolean;
  readonly reader: IndexContentReader;
}

export type IndexArtifactContent =
  | { readonly state: "waiting" }
  /** Answered `deleted`, or `unknownId` (gone with no deletion marker). */
  | { readonly state: "closed"; readonly deleted: boolean }
  /** The current row, for naming what cannot be shown. */
  | { readonly state: "unavailable"; readonly row: EpicIndexPinnedRow }
  | {
      readonly state: "shown";
      /** The current row, for naming; `shown.row` places the content. */
      readonly row: EpicIndexPinnedRow;
      readonly shown: IndexShownContent;
    };

interface ShownPair {
  readonly row: EpicIndexPinnedRow;
  readonly content: IndexPinContentWithRefs;
}

const SUPERSEDED: EpicReadArtifactObjectResponse = {
  kind: "unavailable",
  reason: "failed",
};
const NO_SUBSCRIPTION = (): (() => void) => () => undefined;
const tokens = new WeakMap<object, number>();
let lastToken = 0;
/**
 * Readers of one scope handed out together. They read for the same requester,
 * authority and artifact, and their viewers share what is read (a query keyed
 * by the scope runs one viewer's read for all of them), so each reads while
 * any of its cohort is handed out: closing one viewer withdraws no read
 * another still waits on.
 */
interface ReaderCohort {
  readonly readers: Set<object>;
}
/**
 * The cohort of each scope with a reader handed out. A cohort ends when its
 * last reader is released, and a reader handed out after that starts a new
 * one, so a viewer opened later never revives an ended cohort's reads.
 */
const liveCohorts = new Map<string, ReaderCohort>();

/** A number naming `value` for as long as it lives. */
function tokenOf(value: object): number {
  const known = tokens.get(value);
  if (known !== undefined) return known;
  lastToken += 1;
  tokens.set(value, lastToken);
  return lastToken;
}

/** The answer `view` draws from: its own, or the last while it waits. */
function answerOf(view: ArtifactPinView): {
  readonly row: EpicIndexPinnedRow;
  readonly content: EpicIndexContent | null;
} | null {
  if (view.state === "live") return view;
  if (view.state === "pending" && view.previous?.state === "live")
    return view.previous;
  return null;
}

function contentNames(
  content: EpicIndexContent | null,
  sha256: string,
): boolean {
  if (content === null || content.coverage === "unavailable") return false;
  const { refs } = content;
  if (refs.refs === "object") return refs.object.sha256 === sha256;
  if (refs.refs === "head")
    return Object.values(refs.head.files).some(
      (file) => file.sha256 === sha256,
    );
  return false;
}

/** Whether the pin still names `sha256`, in its answer or what it retains. */
function pinNames(
  session: ArtifactIndexSession,
  artifactId: string,
  sha256: string,
): boolean {
  const view = readArtifactPin(session, artifactId, "content");
  return (
    contentNames(answerOf(view)?.content ?? null, sha256) ||
    contentNames(retainedIndexReferences(session, artifactId, view), sha256)
  );
}

/**
 * Whether `view` has yet to say whether it names `sha256`: the pin is
 * pending, or its answer carries no references while it retains content
 * naming the object. Such an answer says nothing of whether the content is
 * still the artifact's.
 */
function awaitsAnswer(view: ArtifactPinView, sha256: string): boolean {
  if (view.state === "pending") return true;
  return (
    view.state === "live" &&
    (view.content === null || view.content.coverage === "unavailable") &&
    contentNames(view.retained, sha256)
  );
}

/** Settles `true` on the session store's next change, `false` once `signal` aborts. */
function nextStoreChange(
  session: ArtifactIndexSession,
  signal: AbortSignal,
): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    let unsubscribe: () => void = () => undefined;
    const settle = (changed: boolean): void => {
      unsubscribe();
      signal.removeEventListener("abort", aborted);
      resolve(changed);
    };
    const aborted = (): void => {
      settle(false);
    };
    unsubscribe = session.store.subscribe(() => {
      settle(true);
    });
    signal.addEventListener("abort", aborted, { once: true });
  });
}

function pinReadyToRead(
  session: ArtifactIndexSession,
  artifactId: string,
): boolean {
  return (
    !TASK_STATE_SELECTION_SUPPORTED || session.pinAnswerConfirmed(artifactId)
  );
}

/**
 * The pin's view once it no longer awaits an answer for `sha256`, waiting
 * while the pin is pending or answers without references while retaining the
 * object. `null` when the wait ends without one: `signal` aborted or the
 * session closed.
 *
 * The pin is held for the whole wait: `awaitPinAnswer` lets go of its own as
 * it ends, and a read whose viewer has gone would find the pin pending again
 * and ask without end.
 */
async function answerFor(
  session: ArtifactIndexSession,
  artifactId: string,
  sha256: string,
  signal: AbortSignal,
): Promise<ArtifactPinView | null> {
  const release = session.acquirePin(artifactId, "content");
  try {
    for (;;) {
      const view = readArtifactPin(session, artifactId, "content");
      if (view.state === "pending" || !pinReadyToRead(session, artifactId)) {
        const answer = await session.awaitPinAnswer(
          artifactId,
          "content",
          signal,
        );
        if (answer.state === "cancelled") return null;
      } else if (!awaitsAnswer(view, sha256)) {
        return view;
      } else if (!(await nextStoreChange(session, signal))) {
        return null;
      }
    }
  } finally {
    release();
  }
}

/**
 * Whether the pin's own answer names `sha256`, waiting for that answer: what
 * a previous answer or retained content names keeps bytes already read
 * servable, but starts no read.
 */
async function liveAnswerNames(
  session: ArtifactIndexSession,
  artifactId: string,
  sha256: string,
  signal: AbortSignal,
): Promise<boolean> {
  const view = await answerFor(session, artifactId, sha256, signal);
  return view?.state === "live" && contentNames(view.content, sha256);
}

/**
 * The pair to show for `view`: its answer's row and references, else `last`
 * while the pin retains exactly the content shown with it.
 */
function pairToShow(
  view: ArtifactPinView | null,
  last: ShownPair | null,
  confirmed: boolean,
): ShownPair | null {
  if (view === null) return null;
  if (view.state === "deleted" || view.state === "unknownId")
    return confirmed ? null : last;
  const answer = answerOf(view);
  const content = answer?.content ?? null;
  if (
    answer !== null &&
    content !== null &&
    content.coverage !== "unavailable"
  ) {
    return last?.row === answer.row && last.content === content
      ? last
      : { row: answer.row, content };
  }
  return last !== null && view.retained === last.content ? last : null;
}

function createIndexContentReader(input: {
  readonly session: ArtifactIndexSession;
  readonly client: HostClient<HostRpcRegistry>;
  readonly binding: {
    readonly hostId: string;
    readonly userId: string | null;
    readonly epoch: string | null;
    readonly attachment: object | null;
  };
  readonly artifactId: string;
}): {
  readonly reader: IndexContentReader;
  /**
   * Whether this reader is handed out: it reads only while it, or another
   * reader of its cohort, is.
   */
  readonly setHandedOut: (handedOut: boolean) => void;
} {
  const { session, client, binding, artifactId } = input;
  const scope = JSON.stringify([
    tokenOf(session),
    tokenOf(client),
    binding.hostId,
    binding.userId,
    binding.epoch,
    binding.attachment === null ? null : tokenOf(binding.attachment),
    artifactId,
  ]);
  const self = {};
  let handedOut = true;
  // The cohort this reader was last handed out in.
  let cohort: ReaderCohort | null = null;
  // What bytes already read are served under: they stay servable through a
  // reconnect and while the pin waits or retains them.
  const activeSession = (): boolean =>
    getEpicSessionController().readArtifactIndexSession(session.epicId) ===
    session;
  const authorityHolds = (sha256: string): boolean => {
    const ready = readHostReadiness(client);
    return (
      (handedOut || (cohort !== null && liveCohorts.get(scope) === cohort)) &&
      ready.hostId === binding.hostId &&
      ready.requestContextUserId === binding.userId &&
      (activeSession() ||
        (TASK_STATE_SELECTION_SUPPORTED &&
          getEpicSessionController().readArtifactIndexDisplaySession(
            session.epicId,
          ) === session)) &&
      session.store.getState().authorityEpoch === binding.epoch &&
      artifactIndexReadAttachmentCurrent(session, binding.attachment) &&
      pinNames(session, artifactId, sha256)
    );
  };
  // A new request is sent only on the pin's own answer naming the object.
  const maySend = (sha256: string): boolean => {
    const view = readArtifactPin(session, artifactId, "content");
    return (
      activeSession() &&
      pinReadyToRead(session, artifactId) &&
      authorityHolds(sha256) &&
      view.state === "live" &&
      contentNames(view.content, sha256)
    );
  };
  // While the index is withheld the pin is unconfirmed, so a read asked for
  // then waits for its next answer, as one asked for in a reconnect does.
  const waits = (sha256: string): boolean =>
    authorityHolds(sha256) &&
    (!pinReadyToRead(session, artifactId) ||
      awaitsAnswer(readArtifactPin(session, artifactId, "content"), sha256));
  /**
   * A span read, sent only on the pin's own answer naming the object.
   * `rejoins` is how many more times it is asked again after the host
   * withdrew it, unsent, before its own answer was consulted: the host may
   * hold it together with an identical read of another artifact with the
   * same bytes, sent only if that artifact's answer allows it.
   */
  const readOnce = async (
    method: "epic.readArtifactObject",
    params: EpicReadArtifactObjectRequest,
    signal: AbortSignal,
    rejoins: number,
  ): Promise<EpicReadArtifactObjectResponse> => {
    const { sha256 } = params;
    const holds = (): boolean => authorityHolds(sha256);
    if (
      !holds() ||
      !(await liveAnswerNames(session, artifactId, sha256, signal)) ||
      !holds()
    )
      return SUPERSEDED;
    const dispatch = { asked: false, withdrawn: false };
    try {
      const response = await client.requestWithOptions(method, params, {
        signal,
        dispatchSignal: guardHostDispatch(AbortSignal.any([signal]), () => {
          dispatch.asked = true;
          dispatch.withdrawn = !maySend(sha256);
          return !dispatch.withdrawn && readHostReadiness(client).canExecute;
        }),
        responseTimeoutMs: null,
        requiredHostMethodVersion: null,
        idempotencyKey: null,
      });
      return activeSession() && holds() ? response : SUPERSEDED;
    } catch (error) {
      if (!holds()) return SUPERSEDED;
      if (
        !(error instanceof HostRequestAbortedError) ||
        error.mayHaveDispatched ||
        signal.aborted
      )
        throw error;
      // Withdrawn by the pin's answer before it was sent, while the pin
      // still names the object: it waits for the pin's next answer again.
      if (dispatch.withdrawn) return readOnce(method, params, signal, rejoins);
      if (!dispatch.asked && rejoins > 0)
        return readOnce(method, params, signal, rejoins - 1);
      throw error;
    }
  };
  const readSpan = createHostObjectReader({
    epicId: session.epicId,
    // Asked again at most once after another reader's answer withdrew it, so
    // a host that keeps withdrawing it unasked fails the read.
    request: (method, params, signal) => readOnce(method, params, signal, 1),
  });
  return {
    reader: {
      scope,
      hostId: binding.hostId,
      client,
      readSpan: fenceArtifactReadSpan(readSpan, authorityHolds),
      maySend,
      waits,
      awaitAnswer: async (sha256, signal) =>
        !waits(sha256) ||
        (await answerFor(session, artifactId, sha256, signal)) !== null,
      holds: authorityHolds,
    },
    setHandedOut: (next) => {
      handedOut = next;
      if (next) {
        const joined = liveCohorts.get(scope) ?? { readers: new Set<object>() };
        joined.readers.add(self);
        liveCohorts.set(scope, joined);
        cohort = joined;
        return;
      }
      cohort?.readers.delete(self);
      if (cohort?.readers.size === 0 && liveCohorts.get(scope) === cohort)
        liveCohorts.delete(scope);
    },
  };
}

function useIndexContentReader(
  artifactId: string,
  source: IndexArtifactPathSource | null,
): IndexContentReader | null {
  const session = source?.session ?? null;
  const client = source?.client ?? null;
  const hostId = source?.hostId ?? null;
  const userId = useReactiveHostReadiness(client).requestContextUserId;
  const epoch = useSyncExternalStore(
    session === null ? NO_SUBSCRIPTION : session.store.subscribe,
    () => session?.store.getState().authorityEpoch ?? null,
  );
  const attachment = useSyncExternalStore(
    artifactIndexAttachmentSubscription(session),
    () => artifactIndexReadAttachment(session),
  );
  const made = useMemo(
    () =>
      session === null || client === null || hostId === null
        ? null
        : createIndexContentReader({
            session,
            client,
            binding: { hostId, userId, epoch, attachment },
            artifactId,
          }),
    [session, client, hostId, userId, epoch, attachment, artifactId],
  );
  // A replaced or unmounted reader reads only for another viewer still
  // holding a reader of its cohort.
  useLayoutEffect(() => {
    if (made === null) return undefined;
    made.setHandedOut(true);
    return () => made.setHandedOut(false);
  }, [made]);
  return made?.reader ?? null;
}

/**
 * `artifactId`'s content, pinned at the `content` grade while mounted;
 * `null` where the task is not read through the index lane. While the index is
 * withheld, or the task's next session has yet to answer, it stays on the
 * content last answered, which reads as awaiting its next answer. Key the
 * caller by artifact: what is kept is not checked against `artifactId`.
 */
export function useDisplayedIndexArtifactContent(
  artifactId: string,
): IndexArtifactContent | null {
  const session = useArtifactIndexDisplaySession();
  const active = useArtifactIndexSession() === session;
  const client = useEpicSessionHostClient();
  const hostId = useEpicSessionHostId();
  const source = session === null ? null : { session, client, hostId };
  const view = useArtifactPinOn(session, artifactId, "content");
  const reader = useIndexContentReader(artifactId, source);
  const scope = reader?.scope ?? null;
  const [last, setLast] = useState<{
    readonly pair: ShownPair;
    readonly scope: string | null;
  } | null>(null);
  const kept = last !== null && last.scope === scope ? last.pair : null;
  const answered = usePinAnswerConfirmed(session, artifactId);
  const confirmed =
    active &&
    (!TASK_STATE_SELECTION_SUPPORTED || answered) &&
    (view?.state !== "unknownId" ||
      artifactIndexPinConfirmsAbsence(session, view.state));
  const pair = pairToShow(view, kept, confirmed);
  if (
    last === null ? pair !== null : last.pair !== pair || last.scope !== scope
  )
    setLast(pair === null ? null : { pair, scope });
  const content = useMemo(
    () => contentFromPin(view, pair, reader, confirmed),
    [view, pair, reader, confirmed],
  );
  return useContentUntilAnswered(content, scope);
}

/** What an artifact last showed, and who it was read for. */
interface SettledContent {
  readonly content: IndexArtifactContent;
  readonly scope: string | null;
  readonly userId: string | null;
  /** Another reader took over since and has yet to answer. */
  readonly outlived: boolean;
}

/**
 * `content`, or what was on show while its reader has yet to answer. Another
 * session, computer or authority starts with nothing to say, and that is no
 * reason to take a page away and draw it again. What is kept reads as
 * awaiting its next answer, and its own reader decides what it may still
 * serve. It is never kept for another account.
 */
function useContentUntilAnswered(
  content: IndexArtifactContent | null,
  scope: string | null,
): IndexArtifactContent | null {
  const userId = useAuthStore(accountUserId);
  const [settled, setSettled] = useState<SettledContent | null>(null);
  const last = settled?.content ?? null;
  const kept = useMemo(
    () => (last === null ? null : awaitingAnswer(last)),
    [last],
  );
  if (
    settled !== null &&
    settled.userId === userId &&
    (settled.outlived || settled.scope !== scope) &&
    !isAnswer(content)
  ) {
    if (!settled.outlived) setSettled({ ...settled, outlived: true });
    return kept;
  }
  const next = settledBy(settled, { content, scope, userId });
  if (next !== settled) setSettled(next);
  return content;
}

/** Whether the reader of `content` has said what it serves, or that it is gone. */
function isAnswer(content: IndexArtifactContent | null): boolean {
  if (content === null) return false;
  return (
    content.state === "closed" ||
    (content.state === "shown" && content.shown.answered)
  );
}

/** What to keep now that `now` is on show: nothing where it shows nothing. */
function settledBy(
  settled: SettledContent | null,
  now: {
    readonly content: IndexArtifactContent | null;
    readonly scope: string | null;
    readonly userId: string | null;
  },
): SettledContent | null {
  const { content, scope, userId } = now;
  if (content?.state !== "shown" && content?.state !== "closed") return null;
  const same =
    settled !== null &&
    !settled.outlived &&
    settled.content === content &&
    settled.scope === scope &&
    settled.userId === userId;
  return same ? settled : { content, scope, userId, outlived: false };
}

function awaitingAnswer(content: IndexArtifactContent): IndexArtifactContent {
  return content.state === "shown"
    ? {
        ...content,
        shown: { ...content.shown, answered: false, awaiting: true },
      }
    : content;
}

function contentFromPin(
  view: ArtifactPinView | null,
  pair: ShownPair | null,
  reader: IndexContentReader | null,
  confirmed: boolean,
): IndexArtifactContent | null {
  if (view === null) return null;
  if (confirmed && (view.state === "deleted" || view.state === "unknownId"))
    return { state: "closed", deleted: view.state === "deleted" };
  const answer = answerOf(view);
  if (pair === null || reader === null) {
    return answer === null || view.state === "pending"
      ? { state: "waiting" }
      : { state: "unavailable", row: answer.row };
  }
  return {
    state: "shown",
    row: answer?.row ?? pair.row,
    shown: {
      row: pair.row,
      content: pair.content,
      answered:
        confirmed && view.state === "live" && view.content === pair.content,
      awaiting:
        !confirmed ||
        (view.state === "pending" && answer?.content === pair.content),
      reader,
    },
  };
}

/**
 * Resolve relative links only while the confirmed live pin places the
 * artifact in the page's mounted folder.
 */
export interface PagePlacement {
  readonly holds: () => boolean;
}

/**
 * The placement of a page mounted where its artifact is not, such as a
 * saved page whose folders no longer meet the artifact's: it never holds, so
 * its relative links open nothing, while its rooted links need no placement.
 */
const UNPLACED_PAGE: PagePlacement = { holds: () => false };

/**
 * Return null outside the index lane or without a page. A mounted page
 * without a tree path has a placement that never holds.
 */
export function useIndexPagePlacement(
  artifactId: string,
  page: { readonly treePath: string | null } | null,
): PagePlacement | null {
  const session = useIndexArtifactPathSource()?.session ?? null;
  const shown = page !== null;
  const treePath = page?.treePath ?? null;
  return useMemo(() => {
    if (session === null || !shown) return null;
    if (treePath === null) return UNPLACED_PAGE;
    return {
      holds: () => {
        const view = readArtifactPin(session, artifactId, "content");
        return (
          view.state === "live" &&
          session.pinAnswerConfirmed(artifactId) &&
          indexArtifactSourcePaths(view.row)?.treePath === treePath
        );
      },
    };
  }, [session, artifactId, shown, treePath]);
}
