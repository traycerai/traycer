import type { ArtifactIndexSession } from "./artifact-index-session";
import { sameArtifactPageRevision } from "./artifact-page-cache";
import {
  EPIC_INDEX_ANSWER_STALE_MS,
  answerStaleTime,
  claimEpicIndexQuestionAsk,
  claimEpicIndexResolvePathsDispatch,
  epicIndexQuestionMayAsk,
  type EpicIndexQuestionEntry,
} from "./artifact-index-stream-question-recovery";

interface ArtifactIndexQuestionPolicy {
  readonly recoversLoading: boolean;
  readonly cacheIdentity: (
    confirmation: string | null,
  ) => readonly (string | null)[];
  readonly hasStanding: (session: ArtifactIndexSession) => boolean;
  readonly mayAsk: (entry: EpicIndexQuestionEntry) => boolean;
  readonly claimAsk: (
    entry: EpicIndexQuestionEntry,
    interactive: boolean,
  ) => boolean;
  readonly claimPathDispatch: (
    entry: EpicIndexQuestionEntry,
    dispatch: AbortSignal,
  ) => boolean;
  readonly staleTime: number | ((entry: EpicIndexQuestionEntry) => number);
  readonly watchInvalidation: (
    session: ArtifactIndexSession,
    listener: () => void,
  ) => (() => void) | undefined;
}

const STREAM_QUESTIONS: ArtifactIndexQuestionPolicy = {
  recoversLoading: true,
  cacheIdentity: (confirmation) => [confirmation],
  hasStanding: () => true,
  mayAsk: epicIndexQuestionMayAsk,
  claimAsk: claimEpicIndexQuestionAsk,
  claimPathDispatch: claimEpicIndexResolvePathsDispatch,
  staleTime: answerStaleTime,
  watchInvalidation: () => undefined,
};

const PAGE_QUESTIONS: ArtifactIndexQuestionPolicy = {
  recoversLoading: false,
  cacheIdentity: (confirmation) => ["pages", confirmation],
  hasStanding: (session) =>
    session.pages?.store.getState().scope?.current() === true,
  mayAsk: () => true,
  claimAsk: () => true,
  claimPathDispatch: () => true,
  staleTime: EPIC_INDEX_ANSWER_STALE_MS,
  watchInvalidation: (session, listener) =>
    session.pages?.store.subscribe(({ cache }, previous) => {
      const revision = cache.noticedRevision;
      if (
        revision !== null &&
        !sameArtifactPageRevision(revision, previous.cache.noticedRevision)
      )
        listener();
    }),
};

export function artifactIndexQuestionPolicy(
  session: ArtifactIndexSession | null,
): ArtifactIndexQuestionPolicy {
  return session?.pages === undefined ? STREAM_QUESTIONS : PAGE_QUESTIONS;
}
