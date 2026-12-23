import "../../../../../__tests__/test-browser-apis";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { act, cleanup, waitFor } from "@testing-library/react";
import { afterEach, vi } from "vitest";
import type { EnvironmentConfigurationItem } from "@traycer/protocol/host/environment/configuration-contracts";
import type { EnvironmentProfileRecords } from "@traycer-clients/shared/host-client/profile-record-actions";
import type { HostPageTarget } from "@/stores/settings/hosts-page-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import type { ConfigurationSource } from "@/components/settings/environment/configuration-source";
import { cloudProviderKeyKeys } from "@/lib/query-keys/cloud-provider-key-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  admitCurrentUserToTeamWindow,
  configurationItem,
  mountSignedInTeamPage,
  poolSource,
  requireTeamEnvironmentAuthnBinding,
  requireTeamHostClient,
  resetTeamPageHarness,
  TEAM_TEST_VIEWER,
  teamPageSignedIn,
  type TeamPageHarness,
} from "./team-configuration-test-support";
import { handlers } from "./team-providers-test-support";
import {
  pickProvider,
  providerOption,
} from "@/components/settings/panels/__tests__/provider-switcher-test-support";

const openHostCalls = vi.hoisted((): { calls: HostPageTarget[] } => ({
  calls: [],
}));

vi.mock("@/stores/settings/hosts-page-store", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/stores/settings/hosts-page-store")
  >()),
  openHostPage: (target: HostPageTarget) => {
    openHostCalls.calls.push(target);
  },
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => requireTeamHostClient(),
  useHostBinding: () => requireTeamEnvironmentAuthnBinding(),
}));
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostClient: () => requireTeamHostClient(),
  useHostBinding: () => requireTeamEnvironmentAuthnBinding(),
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => TEAM_TEST_VIEWER,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    hostId === null ? null : requireTeamHostClient(),
}));
vi.mock("@/components/settings/secrets/secret-row", () => ({
  SecretRow: () => null,
}));
vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => () => Promise.resolve(),
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  openHostCalls.calls.length = 0;
  resetTeamPageHarness();
  resetNegotiatedManifests();
  useSettingsEnvironmentPickStore.setState({ pick: null });
});

export async function pressThroughNextTask(press: () => void): Promise<void> {
  vi.useFakeTimers();
  try {
    press();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
  } finally {
    vi.useRealTimers();
  }
}

function seedLegacyProfileRecords(
  harness: TeamPageHarness,
  source: ConfigurationSource,
): void {
  if (source.kind !== "pool") return;
  const viewerId = useAuthStore.getState().contextMetadata?.userId ?? "";
  const queryKey = cloudProviderKeyKeys.records(
    viewerId,
    harness.auth.getIdentityGeneration(),
    source.environmentId,
  );
  harness.queryClient.setQueryDefaults(queryKey, { staleTime: Infinity });
  harness.queryClient.setQueryData<EnvironmentProfileRecords>(queryKey, {
    profileSyncEnabled: false,
    providers: [],
    removedProfiles: [],
    providerKeys: [],
    accountAliases: [],
  });
}

export async function mountProvidersPage(args: {
  readonly items: () => EnvironmentConfigurationItem[];
  readonly extraHandlers: Record<string, (params: unknown) => unknown>;
}): Promise<TeamPageHarness> {
  const harness = mountSignedInTeamPage(poolSource("editor"), {
    ...handlers(args.items),
    "providers.list": () => {
      throw new Error("providers.list must not be dialed in cloud mode");
    },
    ...args.extraHandlers,
  });
  await teamPageSignedIn();
  admitCurrentUserToTeamWindow();
  seedLegacyProfileRecords(harness, poolSource("editor"));
  return harness;
}

export function enabledOn(
  key: string,
  revision: number,
): EnvironmentConfigurationItem {
  return configurationItem({
    kind: "provider_enabled",
    key,
    value: { enabled: true },
    revision,
  });
}

export const openedHosts = openHostCalls.calls;

export async function selectProvider(name: string): Promise<void> {
  await waitFor(() => providerOption(name));
  pickProvider(name);
}
