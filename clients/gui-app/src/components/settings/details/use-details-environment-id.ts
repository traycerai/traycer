import { usePersonalEnvironment } from "@/hooks/environment/use-addressed-environment";
import { configurationOf } from "@/lib/settings-environment-pages";
import { useEnvironmentPick } from "@/stores/settings/settings-environment-pick-store";

/** Resolves Personal from the authorized list; a team pick never falls back. */
export function useDetailsEnvironmentId(): string | null {
  const id = configurationOf(useEnvironmentPick())?.environmentId;
  const personal = usePersonalEnvironment(id === undefined);
  return id ?? personal.environmentId;
}
