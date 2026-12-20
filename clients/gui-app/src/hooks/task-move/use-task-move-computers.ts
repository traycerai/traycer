import {
  queryOptions,
  useQueries,
  type UseQueryResult,
} from "@tanstack/react-query";
import { useMemo } from "react";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { isUnservedMethodCode } from "@traycer-clients/shared/host-client/host-rpc-routing";
import type { EnvironmentHostRecordV11 } from "@traycer/protocol/host/environment/contracts";
import type { EpicMoveSourceFactsResponse } from "@traycer/protocol/host/epic/task-move";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useHostDirectoryList } from "@/hooks/host/use-host-directory-list-query";
import { readHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import { useHostBinding } from "@/lib/host";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { taskMoveQueryKeys } from "@/lib/query-keys/task-move-query-keys";
import type {
  SourceComputer,
  TargetComputer,
} from "@/lib/task-move/task-move-overview";

/**
 * A computer that has not answered by then is treated as switched off (a
 * source) or as holding none of the repos (a target).
 */
const ANSWER_TIMEOUT_MS = 10_000;

const SOURCE_METHOD = "epic.move.sourceFacts";
// A computer that answers the nudge runs a move; one that does not cannot take it.
const TARGET_METHOD = "epic.move.nudge";

type SourceAnswer =
  | { readonly state: "ok"; readonly facts: EpicMoveSourceFactsResponse }
  | { readonly state: "off" | "outdated" };

function withinTimeout<T>(work: Promise<T>): Promise<T | null> {
  return Promise.race([
    work,
    new Promise<null>((resolve) => {
      setTimeout(() => resolve(null), ANSWER_TIMEOUT_MS);
    }),
  ]);
}

/**
 * What each of the person's computers that run the task's chats says about
 * them (`epic.move.sourceFacts`). A computer without the method is
 * `outdated`; one that does not answer is `off`. Read once per open dialog.
 */
export function useTaskMoveSourceComputers(
  taskId: string,
  hostIds: ReadonlyArray<string>,
): ReadonlyArray<SourceComputer> {
  const binding = useHostBinding();
  const viewerId = useCloudChatViewerId();
  const labels = useHostLabels();
  const answers = useQueries({
    queries: hostIds.map((hostId) =>
      // `binding` is the session of the viewer the key already names.
      // eslint-disable-next-line @tanstack/query/exhaustive-deps
      queryOptions({
        queryKey: taskMoveQueryKeys.sourceFacts(viewerId, hostId, taskId),
        retry: false,
        staleTime: Number.POSITIVE_INFINITY,
        gcTime: 0,
        queryFn: async (): Promise<SourceAnswer> => {
          if (readHostMethodSupport(hostId, SOURCE_METHOD) === false) {
            return { state: "outdated" };
          }
          const client = resolveNamedHostClient(binding, hostId);
          if (client === null) return { state: "off" };
          try {
            const facts = await withinTimeout(
              client.request(SOURCE_METHOD, { epicId: taskId }),
            );
            return facts === null ? { state: "off" } : { state: "ok", facts };
          } catch (error) {
            return error instanceof HostRpcError &&
              isUnservedMethodCode(error.code)
              ? { state: "outdated" }
              : { state: "off" };
          }
        },
      }),
    ),
  });
  return hostIds.map((hostId, index): SourceComputer => {
    const label = labels.get(hostId) ?? "your other computer";
    const answer = answers[index]?.data;
    if (answer === undefined) return { hostId, label, state: "checking" };
    return answer.state === "ok"
      ? { hostId, label, state: "ok", facts: answer.facts }
      : { hostId, label, state: answer.state };
  });
}

/**
 * The target team's computers that are on, each physical one with the repos
 * it already holds (`workspace.resolvePathsByRepoIdentifiers`). A sandbox
 * clones what it needs, so it is not asked.
 */
export function useTaskMoveTargetComputers(
  hosts: ReadonlyArray<EnvironmentHostRecordV11>,
  repos: ReadonlyArray<string>,
): ReadonlyArray<TargetComputer> {
  const binding = useHostBinding();
  const viewerId = useCloudChatViewerId();
  const on = hosts.filter((host) => host.reachable);
  const repoList = [...repos].sort().join("\n");
  const answers = useQueries({
    queries: on.map((host) =>
      // `binding` is the session of the viewer the key already names.
      // eslint-disable-next-line @tanstack/query/exhaustive-deps
      queryOptions({
        queryKey: taskMoveQueryKeys.targetClones(
          viewerId,
          host.hostId,
          repoList,
        ),
        enabled: host.kind !== "sandbox" && repoList.length > 0,
        retry: false,
        staleTime: 0,
        queryFn: async (): Promise<ReadonlyMap<string, string>> => {
          const client = resolveNamedHostClient(binding, host.hostId);
          if (client === null) return new Map();
          const answer = await withinTimeout(
            client.request("workspace.resolvePathsByRepoIdentifiers", {
              repoIdentifiers: repoList.split("\n").map((key) => {
                const [owner = "", repo = ""] = key.split("/");
                return { owner, repo };
              }),
            }),
          );
          // A computer that does not answer in time holds nothing as far as
          // the overview knows: its folders ask instead of waiting.
          if (answer === null) return new Map();
          return new Map(
            answer.mappings.map((mapping) => [
              `${mapping.repoIdentifier.owner}/${mapping.repoIdentifier.repo}`,
              mapping.workspacePath,
            ]),
          );
        },
      }),
    ),
  });
  // Which providers each holds an account for: an agent whose provider has
  // none there asks for a model on its next message.
  const accounts = useQueries({
    queries: on.map((host) =>
      // `binding` is the session of the viewer the key already names.
      // eslint-disable-next-line @tanstack/query/exhaustive-deps
      queryOptions({
        queryKey: taskMoveQueryKeys.targetAccounts(viewerId, host.hostId),
        retry: false,
        staleTime: 0,
        queryFn: async (): Promise<ReadonlySet<string> | null> => {
          const client = resolveNamedHostClient(binding, host.hostId);
          if (client === null) return null;
          const answer = await withinTimeout(
            client.request("providers.list", { native: null }),
          );
          if (answer === null) return null;
          return new Set(
            answer.providers
              .filter((provider) => provider.profiles.length > 0)
              .map((provider) => provider.providerId),
          );
        },
      }),
    ),
  });
  return on.map((host, index): TargetComputer => {
    const sandbox = host.kind === "sandbox";
    return {
      hostId: host.hostId,
      label: host.hostLabel ?? (sandbox ? "Team sandbox" : "Team computer"),
      sandbox,
      clonePaths: clonePathsOf(
        sandbox || repoList.length === 0,
        answers[index],
      ),
      providerIds: accounts[index]?.data ?? null,
      outdated: readHostMethodSupport(host.hostId, TARGET_METHOD) === false,
    };
  });
}

/**
 * `null` while the read is out. A computer that could not say holds nothing
 * as far as the overview knows: its folders ask for a choice.
 */
function clonePathsOf(
  notAsked: boolean,
  answer: UseQueryResult<ReadonlyMap<string, string>>,
): ReadonlyMap<string, string> | null {
  if (notAsked || answer.isError) return new Map();
  return answer.data ?? null;
}

/** Each known computer's name, by host id. */
function useHostLabels(): ReadonlyMap<string, string> {
  const entries = useHostDirectoryList().data;
  return useMemo(
    () => new Map((entries ?? []).map((entry) => [entry.hostId, entry.label])),
    [entries],
  );
}
