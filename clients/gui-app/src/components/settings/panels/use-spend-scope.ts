import { use } from "react";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  negotiated,
  scopedIdentity,
  type DirectoryIdentity,
} from "@/hooks/environment/scoped-authn";
import type { SettingsPickerProps } from "../environments/environment-picker";
import { SettingsPickerContext } from "../environments/settings-picker-context";

export interface SpendScope {
  identity: DirectoryIdentity;
  owner: DirectoryIdentity["directory"]["owners"][number];
  selected: SettingsPickerProps["selected"];
  group: SettingsPickerProps["groups"][number];
  policy: boolean;
}

export function useSpendScope(): SpendScope | null {
  const picker = use(SettingsPickerContext);
  const metadata = useAuthStore((state) =>
    state.status === "signed-in" ? state.contextMetadata : null,
  );
  const identity = scopedIdentity(metadata);
  if (!identity || !picker || !negotiated(identity, "scoped.credit.usage"))
    return null;
  const { selected } = picker;
  if (
    !selected.capabilities.includes("readSpendSummary") ||
    !selected.capabilities.includes("readSpendDetails")
  )
    return null;
  const group = picker.groups.find((g) =>
    g.choices.some((row) => row.id === selected.id),
  );
  if (!group) return null;
  const owner = identity.directory.owners.find(({ owner }) =>
    owner.kind === "team"
      ? !group.personal && owner.teamId === group.id
      : group.personal && owner.userId === group.id,
  );
  if (!owner) return null;
  return {
    identity,
    group,
    selected,
    owner,
    policy:
      !identity.actingEnvironmentId &&
      negotiated(identity, "scoped.credit.policy"),
  };
}
