import { useCallback, useSyncExternalStore } from "react";
import {
  notifyManager,
  useQueryClient,
  type QueryKey,
} from "@tanstack/react-query";

/** How many answers one cache entry has had, at one moment. */
export interface QueryAnswers {
  readonly entryHash: string;
  readonly answers: number;
  readonly failures: number;
}

/** Whether `now` carries an answer to a read asked after `asked`. */
export function answeredSince(now: QueryAnswers, asked: QueryAnswers): boolean {
  return now.entryHash !== asked.entryHash || now.answers > asked.answers;
}

/**
 * The entry's answers, counted in the render that reads its data, so the two
 * are the same answer. The data alone would not re-render on an answer that
 * changes nothing, which structural sharing hands back as the same data. A
 * read's other steps draw nothing: many rows can each count the same entry.
 */
export function useQueryAnswers(queryKey: QueryKey): QueryAnswers & {
  /**
   * Runs `read`, which reads the entry again, alone or with others. Resolves,
   * once the entry has answered or failed, to the counts it was asked at: an
   * answer beyond them was asked for after the call.
   */
  readonly ask: (read: () => Promise<unknown>) => Promise<QueryAnswers>;
} {
  const queries = useQueryClient();
  // Hashed by the client so it is spelled the way the cache files the entry.
  const entryHash = queries.defaultQueryOptions({ queryKey }).queryHash;
  const answersNow = useCallback(
    () => queries.getQueryCache().get(entryHash)?.state.dataUpdateCount ?? 0,
    [queries, entryHash],
  );
  const failuresNow = useCallback(
    () => queries.getQueryCache().get(entryHash)?.state.errorUpdateCount ?? 0,
    [queries, entryHash],
  );
  const subscribe = useCallback(
    (onChange: () => void) => {
      const notify = notifyManager.batchCalls(onChange);
      let answered = answersNow();
      let failed = failuresNow();
      return queries.getQueryCache().subscribe((event) => {
        if (event.query.queryHash !== entryHash) return;
        // A notice of any other step can arrive late, after the next answer,
        // and would draw that answer's count before its data is drawn.
        if (answered === answersNow() && failed === failuresNow()) return;
        answered = answersNow();
        failed = failuresNow();
        notify();
      });
    },
    [queries, entryHash, answersNow, failuresNow],
  );
  const answers = useSyncExternalStore(subscribe, answersNow, answersNow);
  const failures = useSyncExternalStore(subscribe, failuresNow, failuresNow);
  const ask = useCallback(
    async (reread: () => Promise<unknown>): Promise<QueryAnswers> => {
      // A read in flight may carry a list from before the question, so it is
      // cancelled. One that has just answered ignores that and still counts,
      // so the counts are taken once the cancel has settled. A count cannot
      // tie, or run backward with the clock, the way a Date.now() stamp can.
      await queries.getQueryCache().get(entryHash)?.cancel({ revert: true });
      const question = {
        entryHash,
        answers: answersNow(),
        failures: failuresNow(),
      };
      const settled = Promise.withResolvers<void>();
      const stop = queries.getQueryCache().subscribe(({ query }) => {
        if (query.queryHash !== entryHash) return;
        const { dataUpdateCount, errorUpdateCount } = query.state;
        if (
          dataUpdateCount > question.answers ||
          errorUpdateCount > question.failures
        ) {
          settled.resolve();
        }
      });
      await Promise.race([reread(), settled.promise]).finally(stop);
      return question;
    },
    [queries, entryHash, answersNow, failuresNow],
  );
  return { entryHash, answers, failures, ask };
}
