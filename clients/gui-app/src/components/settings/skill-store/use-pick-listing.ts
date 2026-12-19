import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { useTeamViewingHost } from "@/hooks/environment/team/use-team-viewing-host";
import { useHostQuery } from "@/hooks/host/use-host-query";
import type { HostRpcRegistry } from "@/lib/host";
import type {
  DeletedSkill,
  SkillList,
} from "@/lib/skill-store/skill-store-answers";
import type { SkillsPick } from "@/lib/skill-store/skills-pick";
import {
  listRows,
  pickList,
  waitingRowsFor,
  type PickList,
  type WaitingRow,
} from "./skill-list-model";

/** Where Traycer's built-ins stand: read from a computer of the environment, or why not. */
export type ShippedRead =
  | { readonly kind: "listed" }
  | { readonly kind: "reading" }
  | { readonly kind: "needs-host" }
  | { readonly kind: "failed"; readonly retry: () => void };

export interface PickListing {
  /** What the pick lists, and Needs approval's rows (one per skill); undefined until the list and Deleted have answered. */
  readonly list:
    | { readonly groups: PickList; readonly waiting: readonly WaitingRow[] }
    | undefined;
  readonly shipped: ShippedRead;
  /**
   * Known to have no computer to read Traycer's text from: the environment's
   * computers answered with none to view, or the one viewed does not serve it.
   */
  readonly noComputer: boolean;
  /** The computer Traycer's built-ins are read from, for an opened built-in's files. */
  readonly client: HostClient<HostRpcRegistry> | null;
}

/**
 * What a pick lists: the environment's skills, its removed ones and the
 * built-ins the app on one of its computers ships, laid out for the pick.
 */
export function usePickListing(
  pick: SkillsPick,
  skills: SkillList | null | undefined,
  removed: readonly DeletedSkill[] | undefined,
): PickListing {
  const scope = useTeamViewingHost();
  const shipped = useHostQuery({
    client: scope.client,
    method: "environment.builtInSkills.list",
    params: { environmentId: pick.environment.environmentId },
    cacheKeyIdentity: undefined,
    options: { enabled: scope.client !== null },
  });
  const listed =
    shipped.data?.outcome === "listed" ? shipped.data.skills : null;
  const noComputer =
    scope.viewingHost === null
      ? scope.hosts.isSuccess
      : shipped.data?.outcome === "not_served";
  // With no computer to view, the built-ins wait on the environment's
  // computer list: only its answer says none can be viewed, and a list that
  // could not be read is said as a failed read, retried by reading it again.
  const read =
    scope.viewingHost === null
      ? shippedRead(
          noComputer,
          false,
          scope.hosts.isError,
          () => void scope.hosts.refetch(),
        )
      : shippedRead(
          noComputer,
          listed !== null,
          shipped.isError,
          () => void shipped.refetch(),
        );
  if (skills === null || skills === undefined || removed === undefined)
    return { list: undefined, shipped: read, noComputer, client: scope.client };
  const rows = listRows(pick.environment, skills.skills, listed, removed);
  const groups = pickList(pick, rows, read.kind !== "listed");
  return {
    list: {
      groups,
      waiting: waitingRowsFor(pick, rows, groups, skills.skills),
    },
    shipped: read,
    noComputer,
    client: scope.client,
  };
}

/** A failed re-read is said even while the last answer still lists the built-ins. */
function shippedRead(
  needsHost: boolean,
  listed: boolean,
  failed: boolean,
  retry: () => void,
): ShippedRead {
  if (needsHost) return { kind: "needs-host" };
  if (failed) return { kind: "failed", retry };
  return listed ? { kind: "listed" } : { kind: "reading" };
}
