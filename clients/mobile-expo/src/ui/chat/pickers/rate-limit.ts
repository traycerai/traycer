import type { ProviderProfile } from "@traycer/protocol/host/provider-schemas";
import { useMemo } from "react";
import { useStore } from "zustand";
import { providerCliIdForHarness } from "@/lib/provider-ordering";
import { supportsAntigravityUsage } from "@/lib/rate-limits/antigravity-usage-capability";
import { useRateLimitSwitchPromptDismissalsStore } from "@/stores/rate-limits/rate-limit-switch-prompt-dismissals-store";
import { type RateLimitWarning, warningFor } from "./limit-warning";
import { useProviders, type Run } from "./run";
import { useModelRoutes } from "./use-model-routes";

export type { RateLimitWarning };

const NO_PROFILES: readonly ProviderProfile[] = [];

/** Warns when the chosen account is running out and another one exists. */
export function useRateLimitWarning(run: Run): RateLimitWarning | null {
  const list = useProviders(run);
  const remote = useStore(run.scope, (scope) => scope.remote);
  const awaitsSandbox = useStore(run.scope, (scope) => scope.awaitsSandbox);
  const { harnessId, profileId } = useStore(
    run.store,
    (state) => state.selection,
  );
  const providerId = providerCliIdForHarness(harnessId);
  const profiles =
    list?.providers.find((entry) => entry.providerId === providerId)
      ?.profiles ?? NO_PROFILES;
  const modelFor = useModelRoutes(run, providerId, profiles);
  const dismissed = useRateLimitSwitchPromptDismissalsStore(
    (state) => state.dismissedKeys,
  );
  const warning = useMemo(() => {
    if (
      awaitsSandbox ||
      providerId === null ||
      (providerId === "antigravity" &&
        !supportsAntigravityUsage(
          remote?.unaryVersion("host.getRateLimitUsage") ?? null,
        ))
    )
      return null;
    return warningFor(profiles, profileId, modelFor);
  }, [remote, awaitsSandbox, providerId, profiles, profileId, modelFor]);
  return warning === null || dismissed.has(warning.key) ? null : warning;
}

export function dismissWarning(warning: RateLimitWarning): void {
  useRateLimitSwitchPromptDismissalsStore.getState().dismiss(warning.key);
}
