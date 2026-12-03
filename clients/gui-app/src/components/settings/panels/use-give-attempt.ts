import { useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { answerCount } from "@/components/settings/move/answered-this-opening";
import {
  useHostQuery,
  useHostQueryEntryHash,
} from "@/hooks/host/use-host-query";
import { ignoreError } from "@/lib/browser-view/ignore-error";
import type { HostRpcRegistry } from "@/lib/host";

/** A give's attempt, and the status answers taken before its start's own re-read. */
export interface StartedGiveAttempt {
  readonly attemptId: string;
  readonly answersBefore: number;
}

/**
 * The give's attempt as the computer's status reads it, for the give dialog
 * and the Overview's receipt alike. It is given once the status shows it
 * done, and ended once it needs the person or a status asked since its start
 * no longer holds it. The outcome is kept on the computer across the restart
 * a finished give takes, so a status naming no attempt is not a give done.
 */
export function useGiveAttempt(
  client: HostClient<HostRpcRegistry> | null,
  attempt: StartedGiveAttempt | null,
): {
  readonly given: boolean;
  readonly ended: boolean;
  /** Reads the status again, dropping a read sent before; returns the answers it had taken before. */
  reread: () => number;
} {
  const entry = {
    cacheKeyIdentity: undefined,
    client,
    method: "environment.status",
    params: {},
  } as const;
  const status = useHostQuery<HostRpcRegistry, "environment.status">({
    ...entry,
    options: { enabled: attempt !== null, poll: true },
  });
  const queryClient = useQueryClient();
  const hash = useHostQueryEntryHash<HostRpcRegistry, "environment.status">(
    entry,
  );
  const answers = useSyncExternalStore(
    (onChange) => queryClient.getQueryCache().subscribe(onChange),
    () => answerCount(queryClient, hash),
  );
  const move = status.data?.move ?? null;
  const own =
    attempt !== null && move?.attemptId === attempt.attemptId ? move : null;
  const notHeld =
    attempt !== null &&
    own === null &&
    status.data !== undefined &&
    answers > attempt.answersBefore;
  return {
    given: own?.state === "done",
    ended: own?.state === "needs_person" || notHeld,
    reread: () => {
      const before = answerCount(queryClient, hash);
      void status.refetch().catch(ignoreError);
      return before;
    },
  };
}
