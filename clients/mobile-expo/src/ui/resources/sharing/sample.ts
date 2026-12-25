import type { CollaboratorEntry } from "@traycer/protocol/host/epic/unary-schemas";
import { labStress } from "../lab-stress";
import type { AccessChange } from "./access";
import { stressTeams } from "./sample-cases";

function person(
  name: string,
  role: CollaboratorEntry["role"],
): CollaboratorEntry {
  return {
    role,
    accessType: "direct",
    user: {
      userId: name,
      profile: { handle: name, email: "", displayName: name, avatarUrl: "" },
    },
    environmentId: null,
    grantedAt: 0,
    grantedBy: "You",
  };
}

let people: readonly CollaboratorEntry[] = [
  person("You", "owner"),
  person("Sam", "editor"),
  ...(labStress ? stressTeams : []),
];

export function readSample(): readonly CollaboratorEntry[] {
  return people;
}

/** Changes the sample's list on this phone only. */
export function changeSample({ method, input }: AccessChange) {
  if (method === "epic.grantAccess") {
    if (input.kind === "users")
      people = [
        ...people,
        ...input.invites.map(({ identifier, role }) =>
          person(identifier, role),
        ),
      ];
  } else if (method === "epic.batchUpdateRoles") {
    const roles = new Map(
      input.changes.map(({ userId, newRole }) => [userId, newRole]),
    );
    people = people.map((entry) => ({
      ...entry,
      role: roles.get(entry.user?.userId) ?? entry.role,
    }));
  } else if (input.kind === "users") {
    people = people.filter(({ user }) => user?.userId !== input.userId);
  } else {
    people = people.filter(({ team }) => team?.teamId !== input.teamId);
  }
  return [...people];
}
