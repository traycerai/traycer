import "../../../task/__tests__/storage";
import type {
  ProviderProfile,
  ProvidersListResponse,
} from "@traycer/protocol/host/provider-schemas";
import { afterEach, describe, expect, it } from "vitest";
import { useComposerHarnessMemoryStore } from "@/stores/composer/composer-harness-memory-store";
import { defaultAccount, type Lists } from "../default-account";
import { samples } from "../sample";

type Status = ProviderProfile["auth"]["status"];
type Provider = ProvidersListResponse["providers"][number];

function auth(status: Status): ProviderProfile["auth"] {
  return { status, badgeText: null, label: null, detail: null };
}

function account(
  profileId: string,
  kind: ProviderProfile["kind"],
  status: Status,
): ProviderProfile {
  return {
    profileId,
    enabled: true,
    kind,
    authType: "oauth",
    label: profileId,
    auth: auth(status),
    identity: null,
    usageUpdatedAt: null,
    rateLimitStatus: "unknown",
    rateLimitLimitedScopes: null,
    duplicateOfProfileId: null,
    accentColor: null,
    ambientDriftNotice: null,
  };
}

function claude(overrides: Partial<Provider>): Provider {
  return {
    providerId: "claude-code",
    enabled: true,
    disabledBy: null,
    selected: { kind: "bundled" },
    candidates: [],
    auth: auth("authenticated"),
    authPending: false,
    checkedAt: null,
    apiKey: { supported: false, configured: false, source: null },
    terminalAgentArgs: "",
    envOverrides: [],
    loginCapability: null,
    availabilityPending: false,
    nativeCapabilities: {
      supportedTabs: [],
      mcp: null,
      plugins: null,
      skills: null,
      modelProviders: null,
    },
    managedInstallState: null,
    versionVisibility: null,
    advisory: null,
    profiles: [
      account("ambient", "ambient", "authenticated"),
      account("work", "managed", "authenticated"),
      account("home", "managed", "authenticated"),
    ],
    ...overrides,
  };
}

function lists(provider: Provider): Lists {
  return {
    hostId: "host",
    providers: { providers: [provider], native: null },
    providersAt: 2,
    harnesses: undefined,
    harnessesAt: 0,
  };
}

function pick(profileId: string | null): void {
  useComposerHarnessMemoryStore
    .getState()
    .recordExplicitProfilePick("claude", profileId);
}

afterEach(() => {
  useComposerHarnessMemoryStore.setState(
    useComposerHarnessMemoryStore.getInitialState(),
  );
});

describe("defaultAccount", () => {
  it("puts the person's last pick over the seeded account", () => {
    pick("home");
    expect(defaultAccount(lists(claude({})), "claude", "work")).toBe("home");
    pick(null);
    expect(defaultAccount(lists(claude({})), "claude", "work")).toBeNull();
  });

  it("leaves a removed or still-checked account where it is", () => {
    pick("home");
    const removed = lists(claude({}));
    expect(
      defaultAccount(
        {
          ...removed,
          providers: {
            providers: [claude({})],
            native: null,
            removedProfiles: [
              {
                providerId: "claude-code",
                profileId: "gone",
                aliases: [],
              },
            ],
          },
        },
        "claude",
        "gone",
      ),
    ).toBeUndefined();
    const checking = claude({
      profiles: [
        account("work", "managed", "unknown"),
        account("home", "managed", "authenticated"),
      ],
    });
    expect(defaultAccount(lists(checking), "claude", "work")).toBeUndefined();
  });

  it("moves off a signed-out local sign-in to a usable named account", () => {
    const provider = claude({
      localSignIn: { status: "signed-out", needsSignIn: true },
      profiles: [
        account("stale", "managed", "unauthenticated"),
        account("work", "managed", "authenticated"),
      ],
    });
    expect(defaultAccount(lists(provider), "claude", null)).toBe("work");
  });

  it("believes a signed-out harness list only when it is newer than the provider list", () => {
    const signedOut: Lists = {
      ...lists(claude({})),
      harnesses: samples["agent.gui.listHarnesses"]({}).harnesses.map(
        (harness) => ({ ...harness, authStatus: "unauthenticated" as const }),
      ),
      harnessesAt: 1,
    };
    expect(defaultAccount(signedOut, "claude", "work")).toBe("work");
    expect(defaultAccount(signedOut, "claude", null)).toBeNull();
    expect(
      defaultAccount({ ...signedOut, harnessesAt: 3 }, "claude", null),
    ).toBe("work");
  });
});
