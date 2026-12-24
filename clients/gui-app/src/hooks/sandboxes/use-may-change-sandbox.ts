import {
  mayChangeConfiguration,
  useConfigurationSource,
} from "@/components/settings/environment/configuration-source";

/**
 * Whether the person may change how a sandbox is set up: their own in every
 * window, a team's by their role in that team. Updating, stopping and
 * destroying one asks nothing here: any member of its team may.
 */
export function useMayChangeSandbox(teamOwned: boolean): boolean {
  const source = useConfigurationSource();
  return (
    !teamOwned ||
    source.kind === "host" ||
    mayChangeConfiguration(source.effectiveRole)
  );
}
