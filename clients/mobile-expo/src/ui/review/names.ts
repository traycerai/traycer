import { useMemo } from "react";
import {
  a2aReviewRowIds,
  a2aReviewShortIds,
  a2aReviewTeamLabels,
  type A2aReviewNaming,
} from "@/lib/a2a-review/a2a-review-names";
import { a2aReviewEnvironmentLabels } from "@/lib/a2a-review/a2a-review-rows";
import type { ComputerClient } from "../../client";
import { useCell } from "../settings/machine/cell";
import { fleetOf } from "../settings/machine/fleet";
import type { DeskSnapshot } from "./desk";

export interface Names {
  readonly naming: A2aReviewNaming;
  /** The person's own environments' labels, by id. */
  readonly environments: ReadonlyMap<string, string>;
}

/** What the queue may call its parties, all from what the app already reads. */
export function useNames(
  computer: ComputerClient,
  { rows, state: { log } }: DeskSnapshot,
): Names {
  const listed = useCell(fleetOf(computer).environments).data;
  const viewerId = computer.remote?.userId ?? "";
  return useMemo(() => {
    const environments = listed ?? undefined;
    const named = [...rows, ...log.flatMap((entry) => entry.review ?? [])];
    return {
      environments: a2aReviewEnvironmentLabels(environments),
      naming: {
        viewerId,
        teamLabels: a2aReviewTeamLabels(environments),
        shortIds: a2aReviewShortIds([
          ...named.flatMap(a2aReviewRowIds),
          ...log.map((entry) => entry.reviewId),
        ]),
      },
    };
  }, [listed, log, rows, viewerId]);
}
