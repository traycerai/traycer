import { useMemo } from "react";
import {
  diffingHostIdsForKeySuffix,
  formatDiffersLabel,
} from "@/components/settings/environment/environment-host-controls-model";
import {
  buildShortHostIds,
  formatHostDisplayName,
} from "@/components/settings/environments/environments-page-model";
import type { ListRow } from "@/components/settings/skill-store/skill-list-model";
import { useCell } from "../../settings/machine/cell";
import { useFleet } from "../../settings/machine/inventory";
import { useSkillEnvironment } from "./scope";

export type Named = Pick<ListRow, "skill" | "name">;

export interface Difference {
  /** "Differs on Mac", or "Differs on 2 hosts". */
  readonly label: string;
  readonly hostIds: readonly string[];
}

/** Which computers turn a skill on or off for themselves. */
export function useDifferences(): (row: Named) => Difference | null {
  const { environmentId } = useSkillEnvironment();
  const fleet = useFleet();
  const { data: overrides } = useCell(fleet.overrides.of(environmentId));
  const { data: summaries } = useCell(fleet.summaries.of(environmentId));
  return useMemo(() => {
    if (overrides === null || summaries === null) return () => null;
    const named = summaries.map(({ hostId, hostLabel }) => ({
      hostId,
      name: hostLabel ?? hostId,
    }));
    const names = new Map(named.map(({ hostId, name }) => [hostId, name]));
    const hosts = new Map(
      [...buildShortHostIds(named)].map(([hostId, short]) => [
        hostId,
        {
          displayName: formatHostDisplayName({
            name: names.get(hostId) ?? hostId,
            ...short,
          }),
        },
      ]),
    );
    return ({ skill, name }: Named) => {
      const differing = diffingHostIdsForKeySuffix(
        overrides,
        ["skill_provider_toggle"],
        skill === null ? `:builtin:${name}` : `:store:${skill.skillId}`,
      ).filter((hostId) => hosts.has(hostId));
      return differing.length === 0
        ? null
        : { label: formatDiffersLabel(hosts, differing), hostIds: differing };
    };
  }, [overrides, summaries]);
}
