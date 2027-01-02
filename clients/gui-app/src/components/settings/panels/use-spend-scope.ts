import { use } from "react";
import type { JoinedEnvironment } from "@/components/environments/environment-view";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  negotiated,
  scopedIdentity,
  type DirectoryIdentity,
} from "@/hooks/environment/scoped-authn";
import type { SettingsPickerProps } from "../environments/environment-picker";
import {
  SettingsDirectoryContext,
  type SettingsDirectory,
} from "../environments/settings-picker-context";

export interface SpendScope {
  identity: DirectoryIdentity;
  owner: DirectoryIdentity["directory"]["owners"][number];
  selected: JoinedEnvironment | null;
  group: SettingsPickerProps["groups"][number];
  policy: boolean;
}

function selectedScope(
  directory: SettingsDirectory | null,
  identity: DirectoryIdentity,
  policy: boolean,
): SpendScope | null {
  const pick = directory?.selected;
  if (!directory || !pick) return null;
  const group = directory.groups.find(
    (item) => item.id === pick.ownerId && item.personal === pick.personal,
  );
  const selected = group?.choices.find((home) => home.id === pick.id);
  if (
    !group ||
    !selected?.capabilities.includes("readSpendSummary") ||
    !selected.capabilities.includes("readSpendDetails")
  )
    return null;
  const owner = identity.directory.owners.find(({ owner }) =>
    owner.kind === "team"
      ? !group.personal && owner.teamId === group.id
      : group.personal && owner.userId === group.id,
  );
  return owner ? { identity, group, selected, owner, policy } : null;
}

// A billing seat can be outside every home, even the team's Default.
// Keep those owners out of the environment picker and the detail reader.
function outsideScopes(
  directory: SettingsDirectory | null,
  identity: DirectoryIdentity,
  policy: boolean,
  labels: ReadonlyMap<string, string>,
): SpendScope[] {
  if (
    identity.actingEnvironmentId ||
    !negotiated(identity, "scoped.directory.discovery")
  )
    return [];
  const groups = new Map(
    directory?.groups
      .filter((item) => !item.personal)
      .map((item) => [item.id, item]),
  );
  const joined = new Set(
    identity.directory.authorized.flatMap(({ owner, capabilities }) =>
      owner.kind === "team" && capabilities.includes("read")
        ? [owner.teamId]
        : [],
    ),
  );
  return identity.directory.owners.flatMap((owner): SpendScope[] => {
    if (
      owner.owner.kind !== "team" ||
      !owner.seatId ||
      !owner.capabilities.includes("manageBilling")
    )
      return [];
    const id = owner.owner.teamId;
    const group = groups.get(id);
    const name = labels.get(id);
    if (!name || (group ? group.choices.length : joined.has(id))) return [];
    return [
      {
        identity,
        owner,
        policy,
        selected: null,
        group: group ?? {
          id,
          name,
          personal: false,
          choices: [],
          directoryRevision: owner.directoryRevision,
        },
      },
    ];
  });
}

export function useSpendScope() {
  const directory = use(SettingsDirectoryContext);
  const metadata = useAuthStore((state) =>
    state.status === "signed-in" ? state.contextMetadata : null,
  );
  const teams = useAuthStore((state) => state.shareableTeams);
  const identity = scopedIdentity(metadata);
  if (!identity || !negotiated(identity, "scoped.credit.usage")) return null;
  const policy =
    !identity.actingEnvironmentId &&
    negotiated(identity, "scoped.credit.policy");
  const detail = selectedScope(directory, identity, policy);
  const labels = new Map(teams.map((team) => [team.teamId, team.slug]));
  const outside = outsideScopes(directory, identity, policy, labels);
  return detail || outside.length ? { detail, outside } : null;
}
