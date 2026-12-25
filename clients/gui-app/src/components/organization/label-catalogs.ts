import type { LabelDefinition } from "@traycer/protocol/host/organization/schemas";
import type { EpicShareableTeam } from "@/stores/auth/auth-store";
import { compareLabels } from "./label-order";

/** One catalog of labels: the person's own, or one of their teams'. */
export interface LabelCatalog {
  readonly ownerId: string;
  /** What the catalog is headed and chosen by. */
  readonly heading: string;
  /** Its labels, in the order every surface lists labels. */
  readonly labels: readonly LabelDefinition[];
  /** Whether a label may be created in it. */
  readonly creatable: boolean;
}

const OWN_CATALOG_HEADING = "Your labels";
/** A team the person's teams do not name. */
const UNNAMED_TEAM_CATALOG_HEADING = "Team labels";

/**
 * The catalogs Manage Labels lists: the person's own first, then each of
 * their teams' that has a label or can be given one, then any other catalog
 * `catalog` holds labels of. `catalog` is the view's flat list, which tells
 * catalogs apart by owner.
 */
export function labelCatalogs(
  catalog: readonly LabelDefinition[],
  userId: string,
  teams: ReadonlyArray<EpicShareableTeam>,
  createsTeamLabels: boolean,
): readonly LabelCatalog[] {
  const byOwner = new Map<string, LabelDefinition[]>();
  for (const label of catalog) {
    if (label.kind !== "custom") continue;
    const labels = byOwner.get(label.ownerId);
    if (labels === undefined) byOwner.set(label.ownerId, [label]);
    else labels.push(label);
  }
  const take = (ownerId: string): readonly LabelDefinition[] => {
    const labels = byOwner.get(ownerId) ?? [];
    byOwner.delete(ownerId);
    return labels.sort(compareLabels);
  };
  const own: LabelCatalog = {
    ownerId: userId,
    heading: OWN_CATALOG_HEADING,
    labels: take(userId),
    creatable: true,
  };
  const named = teams
    .map((team): LabelCatalog => ({
      ownerId: team.teamId,
      heading: team.slug,
      labels: take(team.teamId),
      creatable: createsTeamLabels,
    }))
    .filter((team) => team.creatable || team.labels.length > 0);
  const unnamed = [...byOwner.keys()].map((ownerId): LabelCatalog => ({
    ownerId,
    heading: UNNAMED_TEAM_CATALOG_HEADING,
    labels: take(ownerId),
    creatable: createsTeamLabels,
  }));
  return [own, ...named, ...unnamed];
}
