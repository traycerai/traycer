import type { CollaboratorEntry } from "@traycer/protocol/host/epic/unary-schemas";

const member = (name: string) => ({
  userId: name,
  profile: { handle: name, email: "", displayName: name, avatarUrl: "" },
});

/** A team with access, beside the people of the plain sample. */
export const stressTeams: readonly CollaboratorEntry[] = [
  {
    role: "editor",
    accessType: "organization",
    team: {
      teamId: "team-design",
      teamName: "Design",
      teamMembers: [member("Robin"), member("Kai")],
    },
    environmentId: null,
    grantedAt: 0,
    grantedBy: "You",
  },
];
