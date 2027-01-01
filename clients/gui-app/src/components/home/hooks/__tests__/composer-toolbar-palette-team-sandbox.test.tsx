/**
 * The command palette commits the composer's harness and model through the
 * controls `useComposerToolbarStore` registers. Those controls are held to the
 * same team-sandbox rule as the picker: a blocked harness is a no-op, an
 * unblocked one commits. The gate is mocked as a per-test predicate.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostRpcRegistry } from "@/lib/host";
import type { ComposerControls } from "@/lib/commands/composer-controls-registry";
import type { FocusedComposerKind } from "@/lib/commands/types";
import type { ProviderCliState } from "@traycer/protocol/host/provider-schemas";
import type { FocusedComposerEntry } from "@/lib/commands/composer-controls-registry";

interface CapturedRegistration {
  controls: ComposerControls | null;
  catalogSelection: FocusedComposerEntry["catalogSelection"] | null;
}
const captured: CapturedRegistration = vi.hoisted(() => ({
  controls: null,
  catalogSelection: null,
}));

const providerList = vi.hoisted(() => ({
  providers: null as ReadonlyArray<ProviderCliState> | null,
}));

// The store reads the provider rows for the model providers a person hid
// from the pickers. Nothing here turns that on, so the rows stay absent and
// the catalog these cases assert on is the whole one.
vi.mock("@/hooks/providers/use-providers-list-query", () => ({
  useProvidersListForClient: () =>
    providerList.providers === null
      ? { data: undefined, isError: false }
      : {
          data: { providers: providerList.providers },
          isError: false,
          status: "success" as const,
          isStale: false,
          fetchStatus: "idle" as const,
        },
}));
// The cloud's Traycer catalog, read only for a Traycer pick sent to a sandbox.
vi.mock("@/hooks/sandboxes/use-sandbox-traycer-models-query", () => ({
  useSandboxTraycerModels: () => ({ data: undefined }),
}));

vi.mock("@/hooks/command-palette/use-register-composer-controls", () => ({
  useRegisterFocusedComposerControls: (
    kind: FocusedComposerKind | null,
    controls: ComposerControls,
    _hostClient: unknown,
    catalogSelection: FocusedComposerEntry["catalogSelection"],
  ) => {
    if (kind !== null) {
      captured.controls = controls;
      captured.catalogSelection = catalogSelection;
    }
  },
}));

vi.mock("@/hooks/providers/use-resolved-seeded-profile-id", () => ({
  useResolvedSeededProfileId: (_harnessId: string, profileId: string | null) =>
    profileId,
}));

function modelOption(harnessId: string, slug: string) {
  return {
    harnessId,
    slug,
    label: slug,
    description: null,
    isDefault: true,
    contextWindow: null,
    maxOutputTokens: null,
    defaultReasoningEffort: null,
    supportedReasoningEfforts: [],
    defaultServiceTier: null,
    supportedServiceTiers: [],
    metadata: {},
  };
}

vi.mock("@/hooks/harnesses/use-gui-harness-catalog", () => ({
  useGuiHarnessesQueryForClient: () => ({
    data: {
      harnesses: [
        { id: "claude", available: true },
        { id: "codex", available: true },
        { id: "opencode", available: true },
      ],
    },
  }),
  useGuiHarnessModelsQueryForClient: (_client: unknown, harnessId: string) => ({
    data: { models: [modelOption(harnessId, `${harnessId}-m`)] },
  }),
}));

// Who owns the computer is a signed-in read these cases have no use for.
vi.mock(
  import("@/hooks/sandboxes/use-on-team-sandbox"),
  async (importOriginal) => ({
    ...(await importOriginal()),
    useHostOwner: () => null,
  }),
);

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import { useComposerToolbarStore } from "@/components/home/hooks/use-composer-toolbar-store";
import {
  legacyProfile,
  providerState,
} from "@/components/providers/__tests__/profile-pin-fixtures";
import { useSignedOutTerminalDefaultAccount } from "@/hooks/providers/use-signed-out-terminal-default-account";
import { commitProfileSelection } from "@/stores/composer/commit-selection";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useComposerHarnessMemoryStore } from "@/stores/composer/composer-harness-memory-store";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";

function buildTestHostClient(hostId: string): HostClient<HostRpcRegistry> {
  const entry = {
    hostId,
    label: hostId,
    kind: "local" as const,
    websocketUrl: `ws://127.0.0.1:0/${hostId}`,
    version: "0.0.0-mock",
    transportDialability: "dialable" as const,
  };
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: { invalidateHostScope: () => {} },
    findHostById: (id) => (id === entry.hostId ? entry : null),
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => `req-${hostId}`,
      handlers: {},
    }),
  });
  return spine.createRequester(entry);
}

const TEST_HOST_CLIENT = buildTestHostClient("host-a");

function renderToolbarStore() {
  return renderHook(() =>
    useComposerToolbarStore("landing", { kind: "none" }, null, {
      hostClient: TEST_HOST_CLIENT,
      hostId: "host-a",
      chatLineCarriesAutoMode: null,
      ultracodeCarried: false,
      stagedSurfaceKey: null,
      sendsToRestingSandbox: false,
    }),
  );
}

function latestControls(): ComposerControls {
  const controls = captured.controls;
  if (controls === null) throw new Error("no composer controls registered");
  return controls;
}

describe("palette controls registered by useComposerToolbarStore on a team sandbox", () => {
  beforeEach(() => {
    captured.controls = null;
    captured.catalogSelection = null;
    useSettingsStore.setState({
      defaultServiceTier: "",
      defaultSelection: {
        harnessId: "codex",
        modelSlug: "codex-m",
        profileId: null,
      },
    });
    useComposerHarnessMemoryStore.getState().resetForTests();
    resetNegotiatedManifests();
  });

  afterEach(() => {
    cleanup();
  });

  it("switchHarness commits an available harness", async () => {
    const { result } = renderToolbarStore();
    await waitFor(() =>
      expect(result.current.getState().selection.harnessId).toBe("codex"),
    );

    act(() => {
      latestControls().switchHarness("opencode");
    });

    await waitFor(() =>
      expect(result.current.getState().selection.harnessId).toBe("opencode"),
    );
  });

  it("selectModel commits a model of an available harness", async () => {
    const { result } = renderToolbarStore();
    await waitFor(() =>
      expect(result.current.getState().selection.harnessId).toBe("codex"),
    );

    act(() => {
      latestControls().selectModel("opencode", "opencode-m");
    });

    await waitFor(() =>
      expect(result.current.getState().selection).toEqual({
        harnessId: "opencode",
        modelSlug: "opencode-m",
        profileId: null,
      }),
    );
  });
});

function signedOutBesideTwoAccounts(
  providerId: "claude-code" | "codex",
): ProviderCliState {
  const row = (
    profileId: string,
    kind: "ambient" | "managed",
    authStatus: "authenticated" | "unauthenticated",
  ) =>
    legacyProfile({
      profileId,
      label: profileId,
      kind,
      enabled: true,
      authStatus,
    });
  return providerState({
    providerId,
    authStatus: "unauthenticated",
    profiles: [
      row("ambient", "ambient", "unauthenticated"),
      row(`${providerId}-work`, "managed", "authenticated"),
      row(`${providerId}-home`, "managed", "authenticated"),
    ],
  });
}

/** A composer and its default-account hook, as a new-agent surface mounts them. */
function renderComposer(defaultsSignedOutAccount: boolean | undefined) {
  return renderHook(() => {
    const store = useComposerToolbarStore("landing", { kind: "none" }, null, {
      hostClient: TEST_HOST_CLIENT,
      hostId: "host-a",
      chatLineCarriesAutoMode: null,
      ultracodeCarried: false,
      stagedSurfaceKey: null,
      sendsToRestingSandbox: false,
      defaultsSignedOutAccount,
    });
    useSignedOutTerminalDefaultAccount(
      store,
      defaultsSignedOutAccount === true,
      TEST_HOST_CLIENT,
      { hostId: "host-a", waitFrom: "first-list" },
    );
    return store;
  });
}

const PALETTE_COMMANDS = [
  {
    command: "switchHarness",
    run: () => latestControls().switchHarness("claude"),
  },
  {
    command: "selectModel",
    run: () => latestControls().selectModel("claude", "claude-m"),
  },
] as const;

describe("palette provider changes beside a signed-out Terminal login", () => {
  beforeEach(() => {
    captured.controls = null;
    captured.catalogSelection = null;
    providerList.providers = [
      signedOutBesideTwoAccounts("claude-code"),
      signedOutBesideTwoAccounts("codex"),
    ];
    useSettingsStore.setState({
      defaultServiceTier: "",
      defaultSelection: {
        harnessId: "codex",
        modelSlug: "codex-m",
        profileId: null,
      },
    });
    useComposerHarnessMemoryStore.getState().resetForTests();
    resetNegotiatedManifests();
  });

  afterEach(() => {
    cleanup();
    providerList.providers = null;
    useComposerHarnessMemoryStore.getState().resetForTests();
  });

  it.each(PALETTE_COMMANDS)(
    "$command leaves a new composer on the automatic account",
    async ({ run }) => {
      const { result } = renderComposer(true);
      await waitFor(() =>
        expect(result.current.getState().selection.profileId).toBe(
          "codex-work",
        ),
      );

      act(() => run());

      await waitFor(() =>
        expect(result.current.getState().selection).toMatchObject({
          harnessId: "claude",
          profileId: "claude-code-work",
        }),
      );
      expect(result.current.getState().accountChosen).toBe(false);
    },
  );

  it.each(PALETTE_COMMANDS)(
    "$command keeps the target host's remembered account for the new provider",
    async ({ run }) => {
      useComposerHarnessMemoryStore
        .getState()
        .recordProfileSelection("host-a", "claude", "claude-code-home");
      useComposerHarnessMemoryStore
        .getState()
        .recordProfileSelection("host-b", "claude", "claude-code-work");
      const { result } = renderComposer(true);

      await waitFor(() => {
        expect(captured.catalogSelection).toMatchObject({
          harnessId: "codex",
          profileId: "codex-work",
          otherProfileIds: { claude: "claude-code-home" },
        });
      });

      act(() => run());

      await waitFor(() =>
        expect(result.current.getState().selection).toMatchObject({
          harnessId: "claude",
          profileId: "claude-code-home",
        }),
      );
    },
  );

  it("a same-provider model command keeps an explicit Terminal login", async () => {
    const { result } = renderComposer(true);
    await waitFor(() =>
      expect(result.current.getState().selection.profileId).toBe("codex-work"),
    );
    act(() => commitProfileSelection(result.current, null));

    act(() => latestControls().selectModel("codex", "codex-m"));

    expect(result.current.getState().selection.profileId).toBeNull();
    expect(result.current.getState().accountChosen).toBe(true);
  });

  it("a provider switch on an existing chat commits the Terminal login", async () => {
    const { result } = renderComposer(undefined);
    await waitFor(() =>
      expect(result.current.getState().selection.harnessId).toBe("codex"),
    );

    act(() => latestControls().switchHarness("claude"));

    expect(result.current.getState().selection).toMatchObject({
      harnessId: "claude",
      profileId: null,
    });
    expect(result.current.getState().accountChosen).toBe(true);
  });
});
