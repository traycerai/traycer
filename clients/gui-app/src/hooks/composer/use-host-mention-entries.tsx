import { useMemo } from "react";
import type { HostUnavailability } from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  scoreLabelAndId,
  type MentionFlowStep,
  type MentionMenuEntry,
} from "@/lib/composer/mentions";
import { rootRankingQuery } from "@/lib/composer/mentions/providers";
import {
  rankRootSearchEntries,
  type RankedRootSearch,
  type RootSearchCandidate,
} from "@/lib/composer/mentions/root-search-ranking";
import { hostCategoryIcon } from "@/lib/composer/mentions/mention-entry-display";
import { distinctMachineNames } from "@/lib/host/distinct-machine-names";

function hostStateLabel(host: MentionHost): string {
  if (host.isLocal) return "This computer";
  switch (host.unavailability) {
    case null:
      return "Available";
    case "offline":
      return "Offline";
    case "indeterminate":
      return "Status unknown";
  }
}

export interface MentionHost {
  readonly hostId: string;
  readonly label: string;
  /** The computer the app itself runs on. */
  readonly isLocal: boolean;
  /** Why it can't be reached, `null` while it can. */
  readonly unavailability: HostUnavailability | null;
}

/** Hosts remain mentionable when unavailable. */
export function useHostMentionEntries(
  step: MentionFlowStep,
  query: string,
  existing: RankedRootSearch,
  source: {
    readonly hosts: ReadonlyArray<MentionHost>;
    readonly answered: boolean;
  },
): RankedRootSearch {
  const { hosts, answered } = source;
  return useMemo(() => {
    const inHosts = step.kind === "provider" && step.providerId === "hosts";
    if (step.kind !== "root" && !inHosts) return existing;
    // The unsearched root list already offers the Hosts category in its place
    // among the others: the registry builds that row from the host count.
    const normalizedQuery = query.trim().toLowerCase();
    if (!inHosts && normalizedQuery.length === 0) return existing;
    const names = distinctMachineNames(hosts);
    const hostEntries: MentionMenuEntry[] = hosts
      .flatMap((host) => {
        const score = scoreLabelAndId(host.label, host.hostId, normalizedQuery);
        if (score === null) return [];
        const entry: MentionMenuEntry = {
          id: `host:${host.hostId}`,
          labelPrefix: null,
          label: names.get(host.hostId) ?? host.label,
          detail: hostStateLabel(host),
          description: host.hostId,
          searchText: host.hostId,
          disabledReason: null,
          icon: hostCategoryIcon(),
          action: {
            kind: "complete",
            mention: {
              kind: "mention",
              contextType: "host",
              hostId: host.hostId,
              path: host.label,
              pathKind: null,
              relPath: null,
              absolutePath: null,
              workspacePath: null,
              label: host.label,
              description: host.hostId,
            },
          },
          updatedAt: null,
          archived: false,
          dormant: false,
          preview: null,
        };
        return [{ entry, score, away: host.unavailability === null ? 0 : 1 }];
      })
      .toSorted(
        (left, right) => left.score - right.score || left.away - right.away,
      )
      .map(({ entry }) => entry);
    if (inHosts) {
      return {
        entries: hostEntries,
        matchedCount: null,
      };
    }
    if (
      hosts.length > 0 &&
      scoreLabelAndId("Hosts", "hosts", normalizedQuery) !== null
    ) {
      const category: MentionMenuEntry = {
        id: "provider:hosts",
        labelPrefix: null,
        label: "Hosts",
        detail: "",
        description: "Hosts",
        searchText: null,
        disabledReason: null,
        icon: hostCategoryIcon(),
        action: {
          kind: "navigate",
          step: {
            kind: "provider",
            providerId: "hosts",
            stepId: "root",
            workspacePath: null,
          },
          clearQuery: true,
        },
        updatedAt: null,
        archived: false,
        dormant: false,
        preview: null,
      };
      hostEntries.push(category);
    }
    const candidates: RootSearchCandidate[] = hostEntries.map((entry) => ({
      entry,
      providerId: "hosts",
      path: null,
      fullName:
        entry.action.kind === "complete" ? entry.action.mention.label : null,
      pickedAt: null,
    }));
    const ranked = rankRootSearchEntries(
      [...(existing.candidates ?? []), ...candidates],
      rootRankingQuery(query),
    );
    return { ...ranked, matchedCount: answered ? ranked.matchedCount : null };
  }, [existing, hosts, query, step, answered]);
}
