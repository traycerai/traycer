import { useMemo, type ReactNode } from "react";
import type { ConfigurationPick } from "@/lib/settings-environment-pages";
import { useEnvironmentsPageStore } from "@/stores/settings/environments-page-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  useEnvironmentPick,
  useSettingsEnvironmentPickStore,
} from "@/stores/settings/settings-environment-pick-store";
import {
  scopedIdentity,
  type DirectoryIdentity,
} from "@/hooks/environment/scoped-authn";
import { authorizedHomes } from "@/components/environments/authorized-homes";
import { SettingsPickerContext } from "./settings-picker-context";
import type { SettingsPickerProps } from "./environment-picker";

function useNamedPicker(
  identity: DirectoryIdentity | null,
): SettingsPickerProps | null {
  const teams = useAuthStore((state) => state.shareableTeams);
  const homes = useMemo(
    () =>
      identity
        ? authorizedHomes(identity.directory, teams, identity.userId)
        : [],
    [identity, teams],
  );
  const pick = useEnvironmentPick();
  const setPick = useSettingsEnvironmentPickStore((state) => state.setPick);
  const clearAfterSwitch = useEnvironmentsPageStore(
    (state) => state.clearAfterSwitch,
  );
  const selected = homes.find((home) =>
    pick.kind === "team"
      ? home.id === pick.environmentId
      : (pick.kind === "personal" || pick.kind === "local") &&
        home.personal &&
        home.isDefault,
  );
  if (!identity || !selected) return null;
  const groups: SettingsPickerProps["groups"] =
    identity.directory.owners.flatMap(({ owner, directoryRevision }) => {
      const personal = owner.kind === "personal";
      const id = personal ? owner.userId : owner.teamId;
      const choices = homes.filter(
        (home) => home.ownerId === id && home.personal === personal,
      );
      if (!choices.length) return [];
      return [
        { id, name: choices[0].owner, personal, choices, directoryRevision },
      ];
    });
  function onSelect(id: string): ConfigurationPick | null {
    const home = homes.find((item) => item.id === id);
    if (!home) return null;
    const target: ConfigurationPick =
      home.personal && home.isDefault
        ? { kind: "personal" }
        : { kind: "team", environmentId: id };
    setPick(target);
    clearAfterSwitch();
    return target;
  }
  return { groups, selected, onSelect, computer: null };
}

export function NamedSettingsProvider({ children }: { children: ReactNode }) {
  const metadata = useAuthStore((state) =>
    state.status === "signed-in" ? state.contextMetadata : null,
  );
  const identity = useMemo(() => scopedIdentity(metadata), [metadata]);
  const picker = useNamedPicker(identity);
  // A continuation arriving must not remount a settings form mid-edit.
  return (
    <SettingsPickerContext key={metadata?.userId} value={picker}>
      {children}
    </SettingsPickerContext>
  );
}
