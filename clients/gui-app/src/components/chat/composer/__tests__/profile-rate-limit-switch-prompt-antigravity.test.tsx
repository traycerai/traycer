import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProviderCliState } from "@traycer/protocol/host/provider-schemas";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { useRateLimitSwitchPromptDismissalsStore } from "@/stores/rate-limits/rate-limit-switch-prompt-dismissals-store";
import { profile } from "./profile-rate-limit-fixtures";

const HOST_ID = "switch-prompt-host";

const mocks = vi.hoisted(() => ({
  providers: [] as ProviderCliState[],
}));

vi.mock("@/hooks/providers/use-providers-list-query", () => ({
  useProvidersListForClient: (
    _client: unknown,
    activity: { enabled: boolean },
  ) =>
    activity.enabled
      ? { data: { providers: mocks.providers } }
      : { data: undefined },
}));

import { useProfileRateLimitSwitchPrompt } from "../use-profile-rate-limit-switch-prompt";

function hostClient() {
  const entry = { ...mockLocalHostEntry, hostId: HOST_ID };
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (id) => (id === entry.hostId ? entry : null),
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "switch-prompt-req",
      handlers: {},
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok" }),
  );
  return spine.createRequester(entry);
}

function antigravityState(): ProviderCliState {
  return {
    providerId: "antigravity",
    enabled: true,
    disabledBy: null,
    selected: { kind: "bundled" },
    candidates: [],
    auth: {
      status: "authenticated",
      badgeText: null,
      label: null,
      detail: null,
    },
    authPending: false,
    checkedAt: null,
    apiKey: { supported: false, configured: false, source: null },
    terminalAgentArgs: "",
    envOverrides: [],
    loginCapability: null,
    availabilityPending: false,
    nativeCapabilities: {
      supportedTabs: ["general", "env", "usage"],
      mcp: null,
      plugins: null,
      skills: null,
      modelProviders: null,
    },
    managedInstallState: null,
    versionVisibility: null,
    advisory: null,
    profiles: [
      profile({
        profileId: "ambient",
        kind: "ambient",
        label: "Terminal account",
        rateLimitStatus: "hard_limit",
        rateLimitLimitedScopes: null,
        authenticated: true,
      }),
      profile({
        profileId: "work",
        kind: "managed",
        label: "Work",
        rateLimitStatus: "ok",
        rateLimitLimitedScopes: null,
        authenticated: true,
      }),
    ],
  };
}

function promptKindAt(minor: number): string {
  recordNegotiatedHostManifest(HOST_ID, {
    "host.getRateLimitUsage": { major: 6, minor },
  });
  mocks.providers = [antigravityState()];
  const client = hostClient();
  const { result } = renderHook(() =>
    useProfileRateLimitSwitchPrompt({
      harnessId: "antigravity",
      profileId: null,
      selectedModel: null,
      active: true,
      client,
    }),
  );
  return result.current.kind;
}

describe("useProfileRateLimitSwitchPrompt for Antigravity", () => {
  beforeEach(() => {
    useRateLimitSwitchPromptDismissalsStore.setState({
      dismissedKeys: new Set<string>(),
    });
  });
  afterEach(() => {
    cleanup();
    resetNegotiatedManifests();
    mocks.providers = [];
  });

  it("offers no switch on a host.getRateLimitUsage 6.0 host, where Antigravity usage is not read", () => {
    expect(promptKindAt(0)).toBe("hidden");
  });

  it("warns about a limited Antigravity profile on a 6.1 host", () => {
    expect(promptKindAt(1)).toBe("visible");
  });
});
