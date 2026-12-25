import { useMemo } from "react";
import { computerNameFromLabel } from "@/lib/host/host-name";
import type { LabelDefinition } from "@traycer/protocol/host/organization/schemas";
import { negotiatedOrganizationHistorySupportsV14 } from "@/lib/cloud-epic-tasks-query/environment-filter-admission";
import type { ComputerClient } from "../../../client";
import {
  taskEnvironments,
  type TaskEnvironments,
} from "../../../live/directory/environments";
import {
  historyFacets,
  type AccountFacets,
  type Organization,
} from "../../../live/directory/organization";
import { createPlane } from "../../../live/directory/plane";
import { useReadable } from "../../../live/directory/use-readable";
import { useHosts } from "../hosts";
import type { FilterComputer, FilterFacts } from "./filters";
import type { HistoryFeed } from "./feed";

/** What History calls each computer, including ones the account has lost. */
export function useComputers(
  computer: ComputerClient,
): (hostId: string) => FilterComputer {
  const { hosts, status } = useHosts(computer);
  return useMemo(() => {
    const known = new Map(hosts.map((host) => [host.hostId, host]));
    return (hostId) => {
      const host = known.get(hostId);
      if (host)
        return {
          name: host.name,
          kind: host.sandbox === null ? "computer" : "sandbox",
          removed: false,
        };
      if (hostId === computer.remote?.hostId)
        return { name: computer.name, kind: "computer", removed: false };
      // Until the account's computers are read, a missing one is not gone.
      const removed = status === "ready";
      return {
        name: removed
          ? `Removed …${hostId.slice(-6)}`
          : computerNameFromLabel(null, hostId),
        kind: "computer",
        removed,
      };
    };
  }, [computer, hosts, status]);
}

const sampleEnvironments = createPlane<TaskEnvironments>(
  { environments: [], directory: [], answered: true, viewerId: null },
  () => () => undefined,
);

/** Where the person's tasks are filed: their own, then each team's. */
export function useEnvironments(
  computer: ComputerClient,
): TaskEnvironments["environments"] {
  return useReadable(
    computer.remote ? taskEnvironments(computer) : sampleEnvironments,
  ).environments;
}

const noFacets = createPlane<AccountFacets>(
  { facets: null, labelNames: [], failed: false },
  () => () => undefined,
);
const NO_LABELS: readonly LabelDefinition[] = [];

/** What the filter sheet offers: the whole history's, then the list's own. */
export function useFilterFacts(
  computer: ComputerClient,
  feed: HistoryFeed,
  { supported, catalog }: Organization,
  environments: TaskEnvironments["environments"],
  computerOf: (hostId: string) => FilterComputer,
): FilterFacts {
  const { remote } = computer;
  const { facets, availableRepos, availableWorkspaces } = feed;
  const combines = negotiatedOrganizationHistorySupportsV14(
    remote?.unaryVersion("organization.history") ?? null,
  );
  const account = useReadable(
    useMemo(
      () => (supported ? historyFacets(computer) : noFacets),
      [computer, supported],
    ),
  );
  const { facets: whole, labelNames, failed } = account;
  const labels = catalog ?? NO_LABELS;
  return useMemo(
    () => ({
      whole,
      listed: facets,
      repos: availableRepos,
      workspaces: availableWorkspaces,
      labels,
      labelNames,
      labelNote:
        !supported || whole
          ? null
          : failed
            ? "Labels couldn’t be loaded."
            : "Loading labels…",
      userId: remote?.userId ?? null,
      environments: environments.flatMap(({ directoryId, label, bucket }) =>
        directoryId === null
          ? []
          : [{ value: directoryId, label, personal: bucket === "personal" }],
      ),
      combines,
      computerOf,
    }),
    [
      whole,
      labels,
      labelNames,
      supported,
      failed,
      facets,
      availableRepos,
      availableWorkspaces,
      remote,
      environments,
      combines,
      computerOf,
    ],
  );
}
