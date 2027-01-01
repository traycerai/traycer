import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { GuiHarnessId } from "@traycer/protocol/host/index";
import { useHostProviderExistingAuth } from "@/components/settings/hosts/tabs/host-provider-standing";
import type { ConfigurationItem } from "@/hooks/environment/team/use-configuration-items-query";
import { usePersonalEnvironment } from "@/hooks/environment/use-addressed-environment";
import { useEnvironmentItemsByIdQuery } from "@/hooks/environment/use-provider-environment-items";
import { useSandboxHostConfiguration } from "@/hooks/sandboxes/use-on-team-sandbox";
import { isWebApp } from "@/lib/mobile-app";
import { ORDERED_PROVIDERS } from "@/lib/provider-ordering";
import {
  useAccountLastPickStore,
  type RunPick,
} from "@/stores/composer/account-last-pick-store";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import { useSettingsStore } from "@/stores/settings/settings-store";

const NO_ITEMS: readonly ConfigurationItem[] = [];

/** The agents Personal holds an account for, `null` while that is being read. */
function usePersonalAgents(enabled: boolean): readonly GuiHarnessId[] | null {
  const personal = usePersonalEnvironment(enabled);
  const environmentId = enabled ? personal.environmentId : null;
  const items = useEnvironmentItemsByIdQuery({ environmentId, enabled });
  const auth = useHostProviderExistingAuth({
    environmentId,
    items: items.data ?? NO_ITEMS,
    itemsReady: items.data !== undefined,
    liveReadable: false,
    liveProviders: undefined,
  });
  if (!enabled || !personal.resolved) return null;
  if (items.isFetching || auth.fetchingFor(null)) return null;
  return ORDERED_PROVIDERS.filter(
    ({ providerId }) =>
      providerId !== "traycer" && auth.hasExistingAuth(providerId),
  ).map(({ harnessId }) => harnessId);
}

function startsOn(harnessId: GuiHarnessId): RunPick {
  return { harnessId, model: "", reasoningEffort: null, serviceTier: null };
}

/**
 * What a message box starts on when nobody has picked an agent for it and its
 * computer remembers none: the person's own last pick on any device. The box
 * checks it against its computer's own list, as it does every pick.
 *
 * A personal sandbox has only the accounts Personal holds, so there the pick
 * counts only with one of those, or for Traycer's own agent, which needs none.
 * Without such a pick a sandbox box on the website starts on the first agent,
 * in the app's order, that Personal holds an account for, else on Traycer's
 * own, on the agent's default model. A read that failed holds no account.
 *
 * `null` for the app's own default, `undefined` while a read is on its way.
 */
export function useSandboxDefaultAgent(input: {
  readonly settingsSeed: ChatRunSettings | null;
  readonly hostId: string | null;
  readonly stagedSurfaceKey: string | null;
}): RunPick | null | undefined {
  const { settingsSeed, stagedSurfaceKey } = input;
  const accountPick = useAccountLastPickStore((s) => s.pick);
  const defaultModel = useSettingsStore((s) => s.defaultSelection.modelSlug);
  // Whose environment the sandbox is in, not who pays for it: it holds only
  // that environment's provider accounts.
  const stagedEnvironment = useStagedSandboxStore((s) =>
    stagedSurfaceKey === null
      ? undefined
      : s.bySurface[stagedSurfaceKey]?.target.configuration.kind,
  );
  const hostEnvironment = useSandboxHostConfiguration(input.hostId)?.kind;
  // The website has no agent of its own to start a sandbox on.
  const needsAgent = isWebApp() && defaultModel === "";
  const checksAccounts =
    settingsSeed === null &&
    (stagedEnvironment ?? hostEnvironment) === "personal" &&
    (accountPick === null ? needsAgent : accountPick.harnessId !== "traycer");
  const agents = usePersonalAgents(checksAccounts);
  // A team's sandbox that is not made yet has no list to check the pick with.
  if (settingsSeed !== null || stagedEnvironment === "team") return null;
  if (!checksAccounts) return accountPick;
  if (agents === null) return undefined;
  if (accountPick !== null && agents.includes(accountPick.harnessId))
    return accountPick;
  return needsAgent ? startsOn(agents.at(0) ?? "traycer") : null;
}
