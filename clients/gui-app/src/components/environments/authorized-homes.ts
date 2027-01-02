import {
  sameOwner,
  type DirectoryPage,
} from "@traycer/protocol/environment/directory";
import type { EpicShareableTeam } from "@/stores/auth/auth-store";
import type { JoinedEnvironment } from "./environment-view";

export function authorizedHomes(
  page: DirectoryPage,
  teams: readonly EpicShareableTeam[],
  personId: string,
): JoinedEnvironment[] {
  const labels = new Map(teams.map((team) => [team.teamId, team.slug]));
  return page.authorized.flatMap((entry): JoinedEnvironment[] => {
    const { owner } = entry;
    const facts = page.owners.find((row) => sameOwner(row.owner, owner));
    if (
      !facts ||
      !entry.capabilities.includes("read") ||
      facts.directoryRevision !== entry.directoryRevision
    )
      return [];
    if (owner.kind === "personal" && owner.userId !== personId) return [];
    const label =
      owner.kind === "personal" ? "Personal" : labels.get(owner.teamId);
    if (!label) return [];
    return [
      {
        id: entry.environmentId,
        generation: entry.generation,
        name: entry.name,
        owner: label,
        ownerId: owner.kind === "personal" ? owner.userId : owner.teamId,
        personal: owner.kind === "personal",
        ownerCount: facts.total,
        isDefault: entry.isDefault,
        everyone: entry.audience === "everyone",
        role:
          entry.role.toLowerCase() === "editor" ||
          (owner.kind === "personal" && entry.role === "owner")
            ? "Editor"
            : "Viewer",
        capabilities: entry.capabilities,
      },
    ];
  });
}
