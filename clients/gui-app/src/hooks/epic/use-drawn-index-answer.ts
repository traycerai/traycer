import { useCallback, useState, useSyncExternalStore } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import type { HostRpcRegistry } from "@/lib/host";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";

const NO_SUBSCRIPTION = (): (() => void) => () => undefined;

/** The authority epoch `session` reads under, or `null` without a session. */
export function useIndexAuthorityEpoch(
  session: ArtifactIndexSession | null,
): string | null {
  const read = useCallback(
    () => session?.store.getState().authorityEpoch ?? null,
    [session],
  );
  return useSyncExternalStore(
    session?.store.subscribe ?? NO_SUBSCRIPTION,
    read,
  );
}

interface KeptAnswer<Answer> {
  readonly displaySession: ArtifactIndexSession;
  readonly scope: string;
  readonly answer: Answer;
}

/**
 * What to DRAW for one index question: the active index's answer, else the
 * last one it gave to the same question, kept while the index is held and
 * until it answers again. It asks nothing and authorizes nothing: an open, a
 * drag, a reveal or a write reads the active index itself.
 *
 * An answer is kept for one display session, which is one published task
 * handle, and within it for one authority epoch, computer, account and
 * question.
 */
export function useDrawnIndexAnswer<Answer extends object>(args: {
  readonly displaySession: ArtifactIndexSession | null;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly hostId: string | null;
  /** Every input the answer depends on. */
  readonly question: readonly (string | number | null | readonly string[])[];
  /**
   * `undefined` until the active index settles this question; `null` once it
   * has settled with nothing to draw, a failure or `unavailable`.
   */
  readonly activeAnswer: Answer | null | undefined;
}): Answer | null {
  const { displaySession, activeAnswer } = args;
  const authorityEpoch = useIndexAuthorityEpoch(displaySession);
  const { requestContextUserId } = useReactiveHostReadiness(args.client);
  const scope = JSON.stringify([
    authorityEpoch,
    args.hostId,
    requestContextUserId,
    args.question,
  ]);
  const [kept, setKept] = useState<KeptAnswer<Answer> | null>(null);
  const current =
    kept !== null &&
    kept.displaySession === displaySession &&
    kept.scope === scope
      ? kept
      : null;

  if (activeAnswer === undefined) {
    if (kept !== null && current === null) setKept(null);
    return current?.answer ?? null;
  }
  if (activeAnswer === null || displaySession === null) {
    if (kept !== null) setKept(null);
    return null;
  }
  if (current?.answer !== activeAnswer) {
    setKept({ displaySession, scope, answer: activeAnswer });
  }
  return activeAnswer;
}
