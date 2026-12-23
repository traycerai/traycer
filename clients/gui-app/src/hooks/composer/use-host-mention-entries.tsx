import { useMemo } from "react";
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
import { shortMachineName } from "@/lib/host/short-machine-name";

/** The short name, or the full one while another computer shares the short. */
function distinctMachineName(
  name: string,
  hosts: ReadonlyArray<MentionHost>,
): string {
  const short = shortMachineName(name);
  const shared = hosts.filter(
    (host) => shortMachineName(host.label) === short,
  ).length;
  return shared > 1 ? name : short;
}

export interface MentionHost {
  readonly hostId: string;
  readonly label: string;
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
    const hostEntries: MentionMenuEntry[] = hosts
      .flatMap((host) => {
        const score = scoreLabelAndId(host.label, host.hostId, normalizedQuery);
        if (score === null) return [];
        const entry: MentionMenuEntry = {
          id: `host:${host.hostId}`,
          labelPrefix: null,
          label: distinctMachineName(host.label, hosts),
          detail: "Host",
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
        return [{ entry, score }];
      })
      .toSorted((left, right) => left.score - right.score)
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
