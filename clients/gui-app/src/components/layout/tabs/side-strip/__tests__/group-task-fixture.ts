import { directory } from "@traycer/protocol/environment/__tests__/multi-environment-fixtures";
import { directoryPageSchema } from "@traycer/protocol/environment/directory";
import { authorizedHomes } from "@/components/environments/authorized-homes";

export function groupTaskFixture() {
  const teams = [{ teamId: "team", slug: "Acme", avatarUrl: null }];
  const entry = {
    ...directory.authorized[0],
    capabilities: ["read", "createWork"],
  };
  const page = directoryPageSchema.parse({
    ...directory,
    authorized: [
      entry,
      {
        ...entry,
        isDefault: false,
        environmentId: "env_00000000000000000000000002",
        name: "Production",
        orderKey: "b",
      },
    ],
  });
  const joined = authorizedHomes(page, teams, "user-1");
  return { page, teams, joined };
}
