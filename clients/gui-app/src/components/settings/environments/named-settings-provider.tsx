import { configurationForHome } from "./configuration-for-home";
import { useMemo, type ReactNode } from "react";
import type { JoinedEnvironment } from "@/components/environments/environment-view";
import type {
  ConfigurationPick,
  EnvironmentPick,
} from "@/lib/settings-environment-pages";
import { useEnvironmentsPageStore } from "@/stores/settings/environments-page-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  useEnvironmentPick,
  useSettingsEnvironmentPickStore,
} from "@/stores/settings/settings-environment-pick-store";
import {
  negotiated,
  scopedIdentity,
  type DirectoryIdentity,
} from "@/hooks/environment/scoped-authn";
import { authorizedHomes } from "@/components/environments/authorized-homes";
import {
  SettingsPickerContext,
  SettingsDirectoryContext,
  type SettingsDirectory,
} from "./settings-picker-context";
import type { SettingsPickerProps } from "./environment-picker";

function supportsDirectory(identity: DirectoryIdentity) {
  return (
    negotiated(identity, "scoped.host.directory") ||
    negotiated(identity, "scoped.environment.counts") ||
    negotiated(identity, "scoped.environment.create") ||
    negotiated(identity, "scoped.directory.list")
  );
}

function matchesPick(home: JoinedEnvironment, pick: EnvironmentPick) {
  if (pick.kind === "team")
    return !home.personal && home.id === pick.environmentId;
  if (!home.personal || pick.kind === "unresolved") return false;
  if (pick.kind === "personal" && pick.environmentId)
    return home.id === pick.environmentId;
  return home.isDefault;
}

function useNamedDirectory(
  identity: DirectoryIdentity | null,
): SettingsDirectory | null {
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
  if (!identity || !supportsDirectory(identity)) return null;
  const selected = homes.find((home) => matchesPick(home, pick)) ?? null;
  if (!selected && pick.kind !== "unresolved") return null;
  const currentId = selected?.id;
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
    // A local settings source can share the Personal Default placement.
    if (!home || currentId === id) return null;
    const target = configurationForHome(home);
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
  const directory = useNamedDirectory(identity);
  const picker = directory?.selected
    ? { ...directory, selected: directory.selected }
    : null;
  // A continuation arriving must not remount a settings form mid-edit.
  return (
    <SettingsDirectoryContext key={metadata?.userId} value={directory}>
      <SettingsPickerContext value={picker}>{children}</SettingsPickerContext>
    </SettingsDirectoryContext>
  );
}
