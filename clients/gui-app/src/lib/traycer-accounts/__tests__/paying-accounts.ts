import { onTestFinished } from "vitest";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  useAccountContextStore,
  type AccountContext,
} from "@/stores/auth/account-context-store";
import { useComposerHarnessMemoryStore } from "@/stores/composer/composer-harness-memory-store";

export const atlas = { type: "TEAM", teamId: "team-a" } as const;
export const birch = { type: "TEAM", teamId: "team-b" } as const;
export const seats = [
  { teamId: atlas.teamId, slug: "Atlas", avatarUrl: null },
  { teamId: birch.teamId, slug: "Birch", avatarUrl: null },
];

export function selectBillingAccount(accountContext: AccountContext) {
  const { shareableTeams } = useAuthStore.getState();
  const original = useAccountContextStore.getState().accountContext;
  onTestFinished(() => {
    useAuthStore.setState({ shareableTeams });
    useAccountContextStore.setState({ accountContext: original });
  });
  useAuthStore.setState({ shareableTeams: seats });
  useAccountContextStore.setState({ accountContext });
}

export function installPayers(hostId: string, accountContext: AccountContext) {
  selectBillingAccount(accountContext);
  const { status } = useAuthStore.getState();
  onTestFinished(() => {
    useAuthStore.setState({ status });
    useComposerHarnessMemoryStore.getState().resetForTests();
    resetNegotiatedManifests();
  });
  useComposerHarnessMemoryStore.getState().resetForTests();
  useAuthStore.setState({ status: "signed-in" });
  recordNegotiatedHostManifest(hostId, {
    "providers.list": { major: 10, minor: 26 },
  });
}
