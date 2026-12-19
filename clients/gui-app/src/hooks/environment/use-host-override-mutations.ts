import {
  useQueryClient,
  type QueryClient,
  type UseMutationResult,
} from "@tanstack/react-query";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import {
  deleteHostOverride,
  putHostOverride,
  type HostOverrideDelete,
  type HostOverridePut,
  type HostOverrideWriteAnswer,
} from "@traycer-clients/shared/environment/host-overrides";
import { useCanEditConfigurationNow } from "@/components/settings/environment/configuration-source";
import {
  awaitFreshReads,
  commitFencedWrite,
  matchesHostOverrideRead,
} from "@/hooks/environment/await-fresh-configuration-reads";
import { useEnvironmentCloud } from "@/hooks/environment/use-environment-cloud";
import { useOneConfigurationWrite } from "@/hooks/environment/use-one-configuration-write";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import {
  hostOverrideMutationKeys,
  hostOverrideQueryKeys,
} from "@/lib/query-keys/host-override-keys";

/** What a press holds: the sign-in it was made on and whether it may still write. */
interface OverridePress {
  readonly cloud: EnvironmentCloud | null;
  readonly mayWrite: () => boolean;
}

export const OVERRIDE_WRITE_FAILED = "Couldn't save this host's value.";

function refreshOverrideReads(
  queries: QueryClient,
  environmentId: string,
): void {
  void queries.invalidateQueries({
    queryKey: hostOverrideQueryKeys.environment(environmentId),
  });
}

function fenceOverrideReads(
  queries: QueryClient,
  environmentId: string,
): Promise<boolean> {
  return awaitFreshReads(
    queries,
    (queryKey) => matchesHostOverrideRead(queryKey, environmentId),
    () => refreshOverrideReads(queries, environmentId),
  );
}

function useOverridePress(): () => OverridePress {
  const source = useEnvironmentCloud();
  const mayWrite = useCanEditConfigurationNow();
  return () => ({ cloud: source === null ? null : source(), mayWrite });
}

function sendable(press: OverridePress): EnvironmentCloud {
  // A demotion or an unmount between the press and the send sends nothing.
  if (press.cloud === null || !press.mayWrite())
    throw new Error(OVERRIDE_WRITE_FAILED);
  return press.cloud;
}

/** A variable PUT committed, but the editor could not confirm it by rereading. */
export class VariableRefreshError extends Error {
  constructor(readonly revision: string) {
    super(OVERRIDE_WRITE_FAILED);
  }
}

/**
 * Sets one host's own value, against the row revision the editor read (null
 * creates). One request per press; the answer is the caller's to show.
 */
export function usePutHostOverrideMutation(): UseMutationResult<
  HostOverrideWriteAnswer,
  Error,
  HostOverridePut
> {
  const press = useOverridePress();
  const queries = useQueryClient();
  const inner = usePressCapturedMutation<
    HostOverrideWriteAnswer,
    Error,
    HostOverridePut,
    OverridePress
  >(press, {
    mutationKey: hostOverrideMutationKeys.put(),
    mutationFn: async (write, captured) => {
      let revision: string | null = null;
      return commitFencedWrite({
        run: async () => {
          const answer = await putHostOverride(sendable(captured), write);
          if (
            answer.outcome === "saved" &&
            (write.kind === "variable" || write.kind === "host_variable") &&
            answer.row?.hostId === write.hostId &&
            answer.row.kind === write.kind &&
            answer.row.key === write.key
          ) {
            revision = answer.row.revision;
          }
          return answer;
        },
        failedText: OVERRIDE_WRITE_FAILED,
        refresh: () => refreshOverrideReads(queries, write.environmentId),
        fence: async () => {
          const fresh = await fenceOverrideReads(queries, write.environmentId);
          if (!fresh && revision !== null) {
            throw new VariableRefreshError(revision);
          }
          return fresh;
        },
      });
    },
  });
  return useOneConfigurationWrite(inner, OVERRIDE_WRITE_FAILED);
}

/** The host uses its environment's value again (`Use <Env>'s value`, `Remove`). */
export function useDeleteHostOverrideMutation(): UseMutationResult<
  HostOverrideWriteAnswer,
  Error,
  HostOverrideDelete
> {
  const press = useOverridePress();
  const queries = useQueryClient();
  const inner = usePressCapturedMutation<
    HostOverrideWriteAnswer,
    Error,
    HostOverrideDelete,
    OverridePress
  >(press, {
    mutationKey: hostOverrideMutationKeys.delete(),
    mutationFn: async (write, captured) =>
      commitFencedWrite({
        run: () => deleteHostOverride(sendable(captured), write),
        failedText: OVERRIDE_WRITE_FAILED,
        refresh: () => refreshOverrideReads(queries, write.environmentId),
        fence: () => fenceOverrideReads(queries, write.environmentId),
      }),
  });
  return useOneConfigurationWrite(inner, OVERRIDE_WRITE_FAILED);
}
