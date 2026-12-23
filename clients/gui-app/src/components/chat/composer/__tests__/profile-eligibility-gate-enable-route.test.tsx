import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  DEFAULT_PROVIDER_NATIVE_CAPABILITIES,
  type ProviderProfile,
  type ProvidersListResponse,
} from "@traycer/protocol/host/provider-schemas";
import { legacyProfile } from "@/components/providers/__tests__/profile-pin-fixtures";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { createAppQueryClient } from "@/lib/query-client";
import { ProfileDisabledBanner } from "../profile-disabled-banner";
import { useProfileEligibilityGate } from "../use-profile-eligibility-gate";

const auth = vi.hoisted(() => ({
  environmentCloud: () => ({ onOriginSignIn: () => true }),
  setProfileRecordEnabled:
    vi.fn<
      (
        environmentId: string,
        harnessId: string,
        request: { readonly profileId: string; readonly enabled: boolean },
        callerSignal: AbortSignal | null,
      ) => Promise<{ readonly kind: "ok" }>
    >(),
}));

vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return { ...actual, useHostBinding: () => ({ auth }) };
});

const HOST: HostDirectoryEntry = {
  hostId: "host-gate",
  label: "Host",
  kind: "local",
  websocketUrl: "ws://host-gate.invalid",
  version: "test",
  transportDialability: "dialable",
};

function recordProfile(enabled: boolean): ProviderProfile {
  return {
    ...legacyProfile({
      profileId: "shared-work",
      kind: "managed",
      label: "Shared work",
      enabled,
      authStatus: "authenticated",
    }),
    aliases: [],
    environmentProfileId: "shared-work",
  };
}

function localProfile(enabled: boolean): ProviderProfile {
  return legacyProfile({
    profileId: "local-work",
    kind: "managed",
    label: "Local work",
    enabled,
    authStatus: "authenticated",
  });
}

function providersList(profile: ProviderProfile): ProvidersListResponse {
  return {
    providers: [
      {
        providerId: "claude-code",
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
        profiles: [profile],
        nativeCapabilities: DEFAULT_PROVIDER_NATIVE_CAPABILITIES,
        managedInstallState: null,
        versionVisibility: null,
        advisory: null,
      },
    ],
    native: null,
    profileRecordsEnvironmentId: "record-environment",
  };
}

function Composer(props: {
  readonly client: HostClient<HostRpcRegistry>;
  readonly profileId: string;
}) {
  const gate = useProfileEligibilityGate(
    props.client,
    "claude",
    props.profileId,
    true,
  );
  return (
    <>
      <div data-testid="send">{gate.disabled ? "blocked" : "open"}</div>
      {gate.disabled ? (
        <ProfileDisabledBanner
          profileLabel={gate.profileLabel}
          enablePending={gate.enablePending}
          onEnableProfile={gate.enableProfile}
          onChooseProfile={() => undefined}
        />
      ) : null}
    </>
  );
}

function setup(
  profileId: string,
  initial: ProviderProfile,
  enabled: ProviderProfile,
) {
  const queryClient = createAppQueryClient();
  let enabledOnServer = false;
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "req-enable-route",
    handlers: {
      "providers.list": () =>
        providersList(enabledOnServer ? enabled : initial),
      "providers.setProfileEnabled": () => {
        enabledOnServer = true;
        return { profileId, enabled: true };
      },
    },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) => (hostId === HOST.hostId ? HOST : null),
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "tok-enable-route",
    }),
  );
  auth.setProfileRecordEnabled.mockImplementation(() => {
    enabledOnServer = true;
    return Promise.resolve({ kind: "ok" });
  });
  const client = spine.createRequester(HOST);
  render(
    <QueryClientProvider client={queryClient}>
      <Composer client={client} profileId={profileId} />
    </QueryClientProvider>,
  );
  return messenger;
}

function sentMethods(messenger: MockHostMessenger<HostRpcRegistry>): string[] {
  return messenger.calls.map((call) => String(call.method));
}

describe("the chat and landing composers' Enable profile", () => {
  beforeEach(() => auth.setProfileRecordEnabled.mockReset());
  afterEach(() => cleanup());

  it("enables a shared account through its record and re-reads the list", async () => {
    const messenger = setup(
      "shared-work",
      recordProfile(false),
      recordProfile(true),
    );
    await screen.findByRole("button", { name: "Enable profile" });

    fireEvent.click(screen.getByRole("button", { name: "Enable profile" }));

    const readEnvironmentId: unknown = expect.any(Function);
    await waitFor(() =>
      expect(auth.setProfileRecordEnabled).toHaveBeenCalledWith(
        {
          environmentId: "record-environment",
          expectedHost: { hostId: HOST.hostId, readEnvironmentId },
        },
        "claude",
        { profileId: "shared-work", enabled: true },
        expect.any(AbortSignal),
      ),
    );
    await waitFor(() =>
      expect(screen.getByTestId("send").textContent).toBe("open"),
    );
    expect(sentMethods(messenger)).not.toContain("providers.setProfileEnabled");
    expect(
      sentMethods(messenger).filter((method) => method === "providers.list")
        .length,
    ).toBeGreaterThan(1);
  });

  it("enables a local account through the host's own switch", async () => {
    const messenger = setup(
      "local-work",
      localProfile(false),
      localProfile(true),
    );
    await screen.findByRole("button", { name: "Enable profile" });

    fireEvent.click(screen.getByRole("button", { name: "Enable profile" }));

    await waitFor(() =>
      expect(sentMethods(messenger)).toContain("providers.setProfileEnabled"),
    );
    expect(auth.setProfileRecordEnabled).not.toHaveBeenCalled();
  });
});
