import { environmentReadData } from "@/hooks/environment/environment-read-data";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { PERSONAL_PICK } from "@/lib/settings-environment-pages";
import { navigateToSettingsSection } from "@/lib/settings-navigation";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";

/**
 * The environment a setup belongs to, as its card names it and opens it. Both
 * are `null` until it is found among the viewer's own.
 */
export function useSandboxSetupEnvironment(
  environmentId: string,
  needsAction: boolean,
): {
  readonly name: string | null;
  /** Opens its setup in Settings. */
  readonly openSetup: (() => void) | null;
} {
  const environment = environmentReadData(
    useEnvironmentListQuery(needsAction ? "while-open" : true),
  )?.environments.find(
    (candidate) => candidate.environmentId === environmentId,
  );
  if (environment === undefined) return { name: null, openSetup: null };
  return {
    name: environment.label,
    openSetup: () => {
      useSettingsEnvironmentPickStore
        .getState()
        .setPick(
          environment.ownerKind === "user"
            ? PERSONAL_PICK
            : { kind: "team", environmentId },
        );
      navigateToSettingsSection("sandboxes");
    },
  };
}
