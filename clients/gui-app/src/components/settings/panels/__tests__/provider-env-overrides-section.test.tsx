// The Personal pages read through the window's own host. Mocked at the scope
// boundary, as the other settings panel suites do, because they render bare,
// without the host runtime the real scope composes.
const scopeOverrides = vi.hoisted((): { current: Record<string, unknown> } => ({
  current: {},
}));
vi.mock("@/components/settings/host-scope/use-host-scope", async () => {
  const { hostScopeFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  const useHostScope = () => hostScopeFixture(scopeOverrides.current);
  return {
    useHostScope,
    useHostScopeFor: useHostScope,
    WINDOW_HOST_SELECTION: {
      scopedHostId: null,
      setScopedHostId: () => undefined,
    },
    usePersonalHostScope: useHostScope,
  };
});

const signInBound = vi.hoisted(
  (): { binding: RealSignInBinding["binding"] | null } => ({ binding: null }),
);
vi.mock("@/lib/host/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host/runtime")>();
  return {
    ...actual,
    // A press reads its sign-in from here; every other reader keeps the real one.
    useHostBinding: () => {
      const real = actual.useHostBinding();
      return signInBound.binding ?? real;
    },
  };
});

const navigation = vi.hoisted(() => ({
  toSection: vi.fn<(id: string) => boolean>(() => true),
}));
vi.mock("@/lib/settings-navigation", () => ({
  navigateToSettingsSection: navigation.toSection,
}));

const hostBindingMock = vi.hoisted(
  (): {
    current: {
      readonly hostClient: unknown;
      readonly auth: {
        readonly environmentCloud: () => EnvironmentCloud;
        readonly listEnvironments: () => Promise<EnvironmentDirectoryResult>;
      } | null;
    } | null;
  } => ({
    current: null,
  }),
);
vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return {
    ...actual,
    useHostBinding: () => hostBindingMock.current,
    useHostClient: () => hostBindingMock.current?.hostClient,
  };
});

// The header spinner has no accessible name; a marker lets the cases read it.
vi.mock("@/components/ui/agent-spinning-dots", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/components/ui/agent-spinning-dots")
  >()),
  MutedAgentSpinner: () => <span data-testid="variables-save-spinner" />,
}));

import type { ReactNode } from "react";
import { toast } from "sonner";
import { SettingsSaveSignInEndedError } from "@/lib/environment/settings-save-follow";
import {
  QueryClient,
  QueryClientProvider,
  queryOptions,
} from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  type RenderResult,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  NO_SERVING_PEER_DECISION,
  hostRpcServingTierHostId,
  readProcessHostRpcTierPlan,
} from "@traycer-clients/shared/host-client/host-rpc-routing";
import type {
  ConfigEnvLocalOverrideClearRequest,
  ConfigEnvLocalOverrideResponse,
  EnvironmentReviewEntry,
  EnvironmentSecretV12,
  LocalOverride,
} from "@traycer/protocol/host/environment-schemas";
import type { ProviderCliState } from "@traycer/protocol/host/provider-schemas";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import type { EnvironmentDirectoryResult } from "@traycer-clients/shared/host-client/environment-directory";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { HostRpcRegistry } from "@/lib/host";
import {
  createFakeEnvironmentAuthn,
  type FakeEnvironmentAuthn,
} from "@/components/settings/environment/__tests__/environment-authn-test-support";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import { HeldValueHostRuntime } from "@/components/settings/personal/__tests__/held-value-host-runtime";
import { PersonalPageFrame } from "@/components/settings/personal/personal-page-frame";
import {
  buildEnvironmentClient,
  environmentStatusFixture,
} from "@/lib/environment/__tests__/environment-test-support";
import { useAuthStore } from "@/stores/auth/auth-store";
import { profileResponse } from "@/components/settings/environment/__tests__/team-chat-auto-archive-test-support";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { queryKeys } from "@/lib/query-keys";
import type { EnvOverrideValue } from "../env-override-editor";
import { ProviderEnvOverridesSection } from "../provider-env-overrides-section";
import {
  RETIRED_PROVIDER_VARIABLES,
  RETIRED_SECRET_ROW_FIELDS,
} from "@traycer/protocol/host/released-wire-rows";

const mocks = vi.hoisted(() => ({
  setOverrideMutate: vi.fn<(variables: unknown) => Promise<void>>(() =>
    Promise.resolve(),
  ),
  setOverrideVariables: vi.fn<(variables: SetOverrideVariables) => void>(),
  deleteOverrideMutate: vi.fn<(variables: unknown) => Promise<void>>(() =>
    Promise.resolve(),
  ),
}));

type SetOverrideVariables = {
  readonly providerId: string;
  readonly key: string;
  readonly executableWriteGrant: null;
};

vi.mock(
  "@/hooks/providers/use-providers-set-env-override-mutation",
  async () => {
    const { useMutation } = await import("@tanstack/react-query");
    return {
      useProvidersSetEnvOverride: (
        readValue: () => string | null,
        clearValueInput: () => void,
      ) =>
        useMutation<void, Error, SetOverrideVariables>({
          mutationFn: async (variables) => {
            mocks.setOverrideVariables(variables);
            await mocks.setOverrideMutate({
              ...variables,
              value: readValue(),
            });
          },
          onSettled: () => clearValueInput(),
        }),
    };
  },
);

vi.mock(
  "@/hooks/providers/use-providers-delete-env-override-mutation",
  async () => {
    const { useMutation } = await import("@tanstack/react-query");
    return {
      useProvidersDeleteEnvOverride: () =>
        useMutation({ mutationFn: mocks.deleteOverrideMutate }),
    };
  },
);

vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => "user-me",
}));

afterEach(() => {
  cleanup();
  signInBound.binding = null;
  vi.unstubAllGlobals();
  resetNegotiatedManifests();
  scopeOverrides.current = {};
  hostBindingMock.current = null;
  fakeAuthn?.restore();
  fakeAuthn = null;
  vi.clearAllMocks();
  useSettingsEnvironmentPickStore.setState({ pick: null });
});

let fakeAuthn: FakeEnvironmentAuthn | null = null;

/** The bare section reads and writes through the query client the app provides. */
function withQueryClient(children: ReactNode): ReactNode {
  return (
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      {children}
    </QueryClientProvider>
  );
}

type EnvOverrideScope =
  ProviderCliState["nativeCapabilities"]["envOverrideScope"];

function renderSection(input: {
  readonly providerId: ProviderCliState["providerId"];
  readonly envOverrideScope: EnvOverrideScope;
}): void {
  render(
    withQueryClient(
      <ProviderEnvOverridesSection
        providerId={input.providerId}
        overrides={[]}
        envOverrideScope={input.envOverrideScope}
      />,
    ),
  );
}

describe("ProviderEnvOverridesSection — envOverrideScope copy (F1)", () => {
  it("states the variables are used to set Cursor's tools up, not its conversations", () => {
    // Cursor is the production carrier of this scope, but the copy must be
    // driven by the descriptor — not by providerId === "cursor".
    renderSection({
      providerId: "cursor",
      envOverrideScope: "native-config-only",
    });

    expect(
      screen.getByText("Variables for the selected provider."),
    ).toBeTruthy();
    expect(screen.queryByText(/every computer and sandbox/)).toBeNull();
    expect(screen.queryByText(/but not chat turns/)).toBeNull();
  });

  it("uses the same line for any providerId when the descriptor is native-config-only", () => {
    renderSection({
      providerId: "codex",
      envOverrideScope: "native-config-only",
    });

    expect(
      screen.getByText("Variables for the selected provider."),
    ).toBeTruthy();
    expect(screen.queryByText(/conversations don't get them/)).toBeNull();
    expect(screen.queryByText(/but not chat turns/)).toBeNull();
  });

  it("uses the same line for the default harness-and-native-config scope", () => {
    renderSection({
      providerId: "cursor",
      envOverrideScope: "harness-and-native-config",
    });

    expect(
      screen.getByText("Variables for the selected provider."),
    ).toBeTruthy();
    expect(screen.queryByText(/each time it starts/)).toBeNull();
    expect(screen.queryByText(/but not chat turns/)).toBeNull();
  });

  it("uses the same line when envOverrideScope is omitted (old hosts)", () => {
    renderSection({
      providerId: "codex",
      envOverrideScope: undefined,
    });

    expect(
      screen.getByText("Variables for the selected provider."),
    ).toBeTruthy();
    expect(screen.queryByText(/each time it starts/)).toBeNull();
    expect(screen.queryByText(/but not chat turns/)).toBeNull();
  });

  it("uses the same line on a Local row", () => {
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "local", hostId: "host-a", hostName: "dev-box" },
    });
    renderSection({
      providerId: "cursor",
      envOverrideScope: "harness-and-native-config",
    });

    expect(
      screen.getByText("Variables for the selected provider."),
    ).toBeTruthy();
    expect(screen.queryByText(/this computer only/)).toBeNull();
  });
});

describe("ProviderEnvOverridesSection on a sandbox host", () => {
  function renderWithOverride(): void {
    render(
      withQueryClient(
        <ProviderEnvOverridesSection
          providerId="cursor"
          overrides={[
            { key: "CURSOR_BASE_URL", value: "https://example.invalid" },
          ]}
          envOverrideScope="harness-and-native-config"
        />,
      ),
    );
  }

  it("keeps the sandbox editor enabled and saves a credential-shaped variable", async () => {
    scopeOverrides.current = {
      host: hostScopeOptionFixture({
        hostId: "host-sandbox",
        isLocalMachine: false,
        kind: "sandbox",
        sandbox: {
          state: null,
          frozen: false,
          summary: null,
          teamOwned: false,
          ownerKind: "unknown",
        },
      }),
      hostId: "host-sandbox",
      status: "ready",
    };
    renderWithOverride();

    expect(
      screen
        .getByRole("button", { name: "Add a variable" })
        .hasAttribute("disabled"),
    ).toBe(false);
    expect(
      screen
        .getByLabelText("Name for CURSOR_BASE_URL")
        .hasAttribute("disabled"),
    ).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Add a variable" }));
    fireEvent.change(screen.getByLabelText("New variable name"), {
      target: { value: "CURSOR_API_KEY" },
    });
    fireEvent.change(screen.getByLabelText("New variable value"), {
      target: { value: "sk-cursor" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Apply variable" }));

    await waitFor(() =>
      expect(mocks.setOverrideMutate).toHaveBeenCalledTimes(1),
    );
    expect(mocks.setOverrideMutate.mock.calls[0]?.[0]).toEqual({
      providerId: "cursor",
      key: "CURSOR_API_KEY",
      value: "sk-cursor",
      executableWriteGrant: null,
    });
    expect(screen.queryByTestId("env-key-refusal")).toBeNull();
  });
});

describe("ProviderEnvOverridesSection on a Personal page with a held value", () => {
  const HOST_ID = "host-a";
  const HELD_VALUE = "sk-9fA3kLm2Qx7ZpR4tVb8NcW1yHd6Je5Gs";

  /** What the host answers for its own values and for the secrets that set names. */
  interface HostFacts {
    readonly localOverrides: readonly LocalOverride[];
    readonly secrets: readonly EnvironmentSecretV12[];
  }
  const NO_FACTS: HostFacts = { localOverrides: [], secrets: [] };
  const clearOverride = vi.fn(
    (
      _request: ConfigEnvLocalOverrideClearRequest,
    ): Promise<ConfigEnvLocalOverrideResponse> =>
      Promise.resolve({ outcome: "saved", overrides: [] }),
  );

  beforeEach(() => {
    useSettingsEnvironmentPickStore.setState({
      defaultPick: { kind: "personal" },
    });
    useAuthStore.setState({ status: "signed-in" });
  });
  afterEach(() => {
    useAuthStore.setState({ status: "signed-out" });
  });

  function mountOnPersonalPage(
    review: readonly EnvironmentReviewEntry[],
    facts: HostFacts,
    section: ReactNode,
    suppliedQueryClient: QueryClient | undefined,
  ): RenderResult {
    const environmentList = {
      environments: [
        {
          environmentId: "env-personal",
          ownerKind: "user" as const,
          ownerId: "user-me",
          roomId: "room-personal",
          label: "Personal",
          effectiveRole: "owner" as const,
          kind: "personal" as const,
          hostCount: 1,
          providerHandle: null,
        },
      ],
    };
    const handlers: MockHandlerMap<HostRpcRegistry> = {
      "environment.status": () => environmentStatusFixture({}),
      "environment.localOverrides": () => ({
        overrides: [...facts.localOverrides],
      }),
      "config.env.localOverride.clear": clearOverride,
      "environment.list": () => environmentList,
      "environment.secrets.list": () => ({
        secrets: [...facts.secrets],
        removed: [],
      }),
      "environment.review": () => ({
        // The `@1.2` facts each row carries, none of them known here.
        entries: review.map((entry) => ({
          command: null,
          event: null,
          description: null,
          harness: null,
          value: null,
          ...entry,
        })),
        shownAt: null,
        acknowledgedAt: null,
        evidence: { version: null, at: null },
      }),
    };
    const { client } = buildEnvironmentClient({ hostId: HOST_ID, handlers });
    const authn = createFakeEnvironmentAuthn(handlers);
    fakeAuthn = authn;
    recordNegotiatedHostManifest(HOST_ID, {
      "environment.status": { major: 1, minor: 1 },
      "environment.localOverrides": { major: 1, minor: 0 },
      "environment.review": { major: 1, minor: 0 },
      "environment.list": { major: 1, minor: 0 },
      "environment.secrets.list": { major: 1, minor: 2 },
      "config.env.localOverride.clear": { major: 1, minor: 0 },
    });
    scopeOverrides.current = {
      host: hostScopeOptionFixture({ hostId: HOST_ID, name: "dev-box" }),
      hostId: HOST_ID,
      status: "ready",
      client,
    };
    hostBindingMock.current = {
      hostClient: client,
      auth: {
        environmentCloud: () => authn.cloud,
        listEnvironments: () =>
          Promise.resolve({ kind: "ok" as const, list: environmentList }),
      },
    };
    const queryClient =
      suppliedQueryClient ??
      new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
    return render(
      <QueryClientProvider client={queryClient}>
        <HeldValueHostRuntime>
          <PersonalPageFrame section="providers">{section}</PersonalPageFrame>
        </HeldValueHostRuntime>
      </QueryClientProvider>,
    );
  }

  /** A provider's Env tab on the Personal page, with or without a key tab. */
  function renderProviderEnvTab(
    providerId: ProviderCliState["providerId"],
    overrides: readonly EnvOverrideValue[],
  ): RenderResult {
    return mountOnPersonalPage(
      [],
      NO_FACTS,
      <ProviderEnvOverridesSection
        providerId={providerId}
        overrides={overrides}
        envOverrideScope="harness-and-native-config"
      />,
      undefined,
    );
  }

  async function typeVariable(name: string, value: string): Promise<void> {
    fireEvent.click(
      await screen.findByRole("button", { name: "Add a variable" }),
    );
    fireEvent.change(screen.getByLabelText("New variable name"), {
      target: { value: name },
    });
    fireEvent.change(screen.getByLabelText("New variable value"), {
      target: { value },
    });
    fireEvent.click(screen.getByRole("button", { name: "Apply variable" }));
  }

  it.each([
    { providerId: "cursor", variable: "CURSOR_API_KEY" },
    { providerId: "amp", variable: "AMP_API_KEY" },
  ] as const)(
    "saves $variable through the editor",
    async ({ providerId, variable }) => {
      renderProviderEnvTab(providerId, []);

      await typeVariable(variable, HELD_VALUE);

      await waitFor(() =>
        expect(mocks.setOverrideMutate).toHaveBeenCalledTimes(1),
      );
      expect(mocks.setOverrideMutate.mock.calls[0]?.[0]).toEqual({
        providerId,
        key: variable,
        value: HELD_VALUE,
        executableWriteGrant: null,
      });
      expect(screen.queryByTestId("env-key-refusal")).toBeNull();
    },
  );

  it("saves any other key-shaped name through the editor", async () => {
    renderProviderEnvTab("kiro", []);

    await typeVariable("NOTES", HELD_VALUE);

    await waitFor(() =>
      expect(mocks.setOverrideMutate).toHaveBeenCalledTimes(1),
    );
    expect(mocks.setOverrideMutate.mock.calls[0]?.[0]).toEqual({
      providerId: "kiro",
      key: "NOTES",
      value: HELD_VALUE,
      executableWriteGrant: null,
    });
    expect(screen.queryByTestId("env-key-refusal")).toBeNull();
  });

  it("saves the provider's own key variable when it has no key tab", async () => {
    renderProviderEnvTab("kiro", []);

    await typeVariable("KIRO_API_KEY", HELD_VALUE);

    await waitFor(() =>
      expect(mocks.setOverrideMutate).toHaveBeenCalledTimes(1),
    );
    expect(mocks.setOverrideMutate.mock.calls[0]?.[0]).toEqual({
      providerId: "kiro",
      key: "KIRO_API_KEY",
      value: HELD_VALUE,
      executableWriteGrant: null,
    });
    expect(screen.queryByTestId("env-key-refusal")).toBeNull();
  });

  it("shows a saved key-shaped own key variable in its field and saves an edit", async () => {
    renderProviderEnvTab("kiro", [{ key: "KIRO_API_KEY", value: HELD_VALUE }]);

    const field = await screen.findByLabelText("Value for KIRO_API_KEY");
    expect(field).toHaveProperty("value", HELD_VALUE);
    expect(mocks.setOverrideMutate).not.toHaveBeenCalled();

    fireEvent.change(field, { target: { value: "sk-replacement-value" } });
    fireEvent.blur(field);

    await waitFor(() =>
      expect(mocks.setOverrideMutate).toHaveBeenCalledTimes(1),
    );
    expect(mocks.setOverrideMutate.mock.calls[0]?.[0]).toEqual({
      providerId: "kiro",
      key: "KIRO_API_KEY",
      value: "sk-replacement-value",
      executableWriteGrant: null,
    });
    expect(mocks.deleteOverrideMutate).not.toHaveBeenCalled();
  });

  it("shows a saved key-shaped value in its field and leaves it saved", async () => {
    renderProviderEnvTab("claude-code", [
      { key: "ANTHROPIC_API_KEY", value: HELD_VALUE },
    ]);

    expect(
      await screen.findByLabelText("Value for ANTHROPIC_API_KEY"),
    ).toHaveProperty("value", HELD_VALUE);
    expect(screen.queryByTestId("add-secret-dialog")).toBeNull();
    expect(mocks.setOverrideMutate).not.toHaveBeenCalled();
    expect(mocks.deleteOverrideMutate).not.toHaveBeenCalled();
  });

  it("keeps an ordinary saved value editable", async () => {
    renderProviderEnvTab("kiro", [
      { key: "KIRO_BASE_URL", value: "https://example.invalid" },
    ]);

    const field = await screen.findByLabelText("Value for KIRO_BASE_URL");
    expect((field as HTMLInputElement).value).toBe("https://example.invalid");
  });

  it("removes a saved key-shaped row by its key", async () => {
    renderProviderEnvTab("kiro", [{ key: "KIRO_API_KEY", value: HELD_VALUE }]);

    fireEvent.click(
      await screen.findByRole("button", { name: "Remove KIRO_API_KEY" }),
    );

    await waitFor(() =>
      expect(mocks.deleteOverrideMutate).toHaveBeenCalledTimes(1),
    );
    expect(mocks.deleteOverrideMutate.mock.calls[0]?.[0]).toEqual({
      providerId: "kiro",
      key: "KIRO_API_KEY",
    });
  });

  it("saves a key-shaped value typed on the provider's Env tab", async () => {
    renderProviderEnvTab("cursor", []);
    fireEvent.click(
      await screen.findByRole("button", { name: "Add a variable" }),
    );
    fireEvent.change(screen.getByLabelText("New variable name"), {
      target: { value: "NOTES" },
    });
    fireEvent.change(screen.getByLabelText("New variable value"), {
      target: { value: HELD_VALUE },
    });
    fireEvent.click(screen.getByRole("button", { name: "Apply variable" }));

    await waitFor(() =>
      expect(mocks.setOverrideMutate).toHaveBeenCalledTimes(1),
    );
    expect(mocks.setOverrideMutate.mock.calls[0]?.[0]).toEqual({
      providerId: "cursor",
      key: "NOTES",
      value: HELD_VALUE,
      executableWriteGrant: null,
    });
    expect(screen.queryByTestId("env-key-refusal")).toBeNull();
    expect(screen.queryByTestId("add-secret-dialog")).toBeNull();
  });

  function renderClaudeEnvTab(
    facts: HostFacts,
    overrides: readonly EnvOverrideValue[],
  ): RenderResult {
    return mountOnPersonalPage(
      [],
      facts,
      <ProviderEnvOverridesSection
        providerId="claude-code"
        overrides={overrides}
        envOverrideScope="harness-and-native-config"
      />,
      undefined,
    );
  }

  describe("a write whose sign-in ended while its first leg was held", () => {
    const KEY = "ANTHROPIC_API_KEY";
    const OWN_VALUE: LocalOverride = {
      target: { kind: "env_override", providerId: "claude-code", key: KEY },
      os: "any",
      value: "sk-ant-ownvalue1234567890example",
      setAt: 1,
    };
    const ROW: readonly EnvOverrideValue[] = [{ key: KEY, value: HELD_VALUE }];

    it("does not report an ended variable save already handled by its inner mutation", async () => {
      const signIn = await createRealSignInBinding();
      const failure = vi.spyOn(toast, "error");
      try {
        signInBound.binding = signIn.binding;
        const queryClient = new QueryClient({
          defaultOptions: { queries: { retry: false, gcTime: 0 } },
        });
        const error = new SettingsSaveSignInEndedError(
          "providers.setEnvOverride",
          { shows: () => true, hold: () => undefined },
          null,
          null,
        );
        mocks.setOverrideMutate.mockRejectedValueOnce(error);
        mountOnPersonalPage(
          [],
          { localOverrides: [OWN_VALUE], secrets: [] },
          <ProviderEnvOverridesSection
            providerId="claude-code"
            overrides={ROW}
            envOverrideScope="harness-and-native-config"
          />,
          queryClient,
        );
        fireEvent.click(
          await screen.findByRole("button", { name: "Use everywhere" }),
        );
        await waitFor(() =>
          expect(mocks.setOverrideMutate).toHaveBeenCalledTimes(1),
        );
        await waitFor(() => expect(queryClient.isMutating()).toBe(0));
        expect(failure).not.toHaveBeenCalled();
      } finally {
        failure.mockRestore();
        signIn.dispose();
      }
    });

    it("reports a locally refused first leg", async () => {
      const signIn = await createRealSignInBinding();
      const failure = vi.spyOn(toast, "error");
      try {
        signInBound.binding = signIn.binding;
        const queryClient = new QueryClient({
          defaultOptions: { queries: { retry: false, gcTime: 0 } },
        });
        mountOnPersonalPage(
          [],
          { localOverrides: [OWN_VALUE], secrets: [] },
          <ProviderEnvOverridesSection
            providerId="claude-code"
            overrides={ROW}
            envOverrideScope="harness-and-native-config"
          />,
          queryClient,
        );
        vi.spyOn(signIn.auth, "signInCurrent").mockReturnValue(false);
        fireEvent.click(
          await screen.findByRole("button", { name: "Use everywhere" }),
        );
        await waitFor(() =>
          expect(failure).toHaveBeenCalledWith("Couldn't save the variable."),
        );
        expect(mocks.setOverrideMutate).not.toHaveBeenCalled();
        expect(clearOverride).not.toHaveBeenCalled();
      } finally {
        failure.mockRestore();
        signIn.dispose();
      }
    });

    async function heldFirstLeg(
      signIn: RealSignInBinding,
      press: () => Promise<void>,
      reenter: boolean,
    ): Promise<{
      readonly queryClient: QueryClient;
      readonly release: () => void;
    }> {
      signInBound.binding = signIn.binding;
      const held = Promise.withResolvers<void>();
      mocks.setOverrideMutate.mockReturnValueOnce(held.promise);
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      });
      mountOnPersonalPage(
        [],
        { localOverrides: [OWN_VALUE], secrets: [] },
        <ProviderEnvOverridesSection
          providerId="claude-code"
          overrides={ROW}
          envOverrideScope="harness-and-native-config"
        />,
        queryClient,
      );
      // The page's cloud reads fake `fetch`; the auth service's own profile
      // reads, which carry its bearer, keep answering as the account in use.
      const cloudFetch = globalThis.fetch;
      vi.stubGlobal(
        "fetch",
        (input: string | URL | Request, init: RequestInit | undefined) => {
          const bearer = new Headers(init?.headers).get("Authorization");
          return bearer === "Bearer token-a" ||
            bearer === "Bearer token-a2" ||
            bearer === "Bearer token-b"
            ? Promise.resolve(
                profileResponse(
                  bearer === "Bearer token-b" ? "user-b" : "user-a",
                ),
              )
            : cloudFetch(input, init);
        },
      );
      await press();
      await waitFor(() =>
        expect(mocks.setOverrideMutate).toHaveBeenCalledTimes(1),
      );
      if (reenter) await signIn.reenter();
      else await signIn.switchTo("user-b");
      return { queryClient, release: () => held.resolve() };
    }

    it("never clears the computer's own value after Use everywhere", async () => {
      const signIn = await createRealSignInBinding();
      try {
        const { queryClient, release } = await heldFirstLeg(
          signIn,
          async () => {
            fireEvent.click(
              await screen.findByRole("button", { name: "Use everywhere" }),
            );
          },
          false,
        );
        release();
        await waitFor(() => expect(queryClient.isMutating()).toBe(0));

        expect(clearOverride).not.toHaveBeenCalled();
      } finally {
        signIn.dispose();
      }
    });

    it("never deletes the old name after a rename", async () => {
      const signIn = await createRealSignInBinding();
      try {
        const { queryClient, release } = await heldFirstLeg(
          signIn,
          async () => {
            const name = await screen.findByLabelText(`Name for ${KEY}`);
            fireEvent.change(name, { target: { value: "ANTHROPIC_TOKEN" } });
            fireEvent.blur(name);
          },
          false,
        );
        release();
        await waitFor(() => expect(queryClient.isMutating()).toBe(0));

        expect(mocks.deleteOverrideMutate).not.toHaveBeenCalled();
      } finally {
        signIn.dispose();
      }
    });

    it.each([
      ["Use everywhere", "Couldn't stop this computer keeping its own value."],
      ["rename", "Couldn't remove the variable."],
    ])(
      "reports the locally refused second leg of %s",
      async (kind, message) => {
        const signIn = await createRealSignInBinding();
        const failure = vi.spyOn(toast, "error");
        try {
          const { queryClient, release } = await heldFirstLeg(
            signIn,
            async () => {
              if (kind === "Use everywhere") {
                fireEvent.click(
                  await screen.findByRole("button", { name: "Use everywhere" }),
                );
              } else {
                const name = await screen.findByLabelText(`Name for ${KEY}`);
                fireEvent.change(name, {
                  target: { value: "ANTHROPIC_TOKEN" },
                });
                fireEvent.blur(name);
              }
            },
            true,
          );
          release();
          await waitFor(() => expect(queryClient.isMutating()).toBe(0));
          expect(clearOverride).not.toHaveBeenCalled();
          expect(mocks.deleteOverrideMutate).not.toHaveBeenCalled();
          expect(failure).toHaveBeenCalledWith(message);
        } finally {
          failure.mockRestore();
          signIn.dispose();
        }
      },
    );
  });

  describe("a provider variable beside the Personal secrets", () => {
    const TOKEN_ROW: readonly EnvOverrideValue[] = [
      { key: "ANTHROPIC_AUTH_TOKEN", value: HELD_VALUE },
    ];
    const secretSettingIt: EnvironmentSecretV12 = {
      ...RETIRED_SECRET_ROW_FIELDS,
      providerVariables: [...RETIRED_PROVIDER_VARIABLES],
      secretId: "sec-1",
      name: "CLAUDE_TOKEN",
      kind: "api_key",
      protocol: "https",
      destinations: ["api.anthropic.com"],
      currentVersionId: "ver-1",
      revoked: false,
      updatedAt: 1,
      variables: [],
    };

    // Nothing binds a secret to a name in one provider's env, so a saved
    // key-shaped value there stays this provider's own value, shown in its
    // field —
    // whether or not a Personal secret of that name exists.
    it.each([
      ["with no secret of that name", []],
      ["with a secret of that name", [secretSettingIt]],
    ] as const)(
      "shows a saved key-shaped value in its field %s",
      async (_label, secrets) => {
        renderClaudeEnvTab({ localOverrides: [], secrets }, TOKEN_ROW);

        expect(
          await screen.findByLabelText("Value for ANTHROPIC_AUTH_TOKEN"),
        ).toHaveProperty("value", HELD_VALUE);
      },
    );

    describe("a provider variable whose name is declared by a Personal secret", () => {
      const SHADOW_KEY = "ENV_R2_S3_CLAIM";
      const secretBoundGlobally: EnvironmentSecretV12 = {
        ...RETIRED_SECRET_ROW_FIELDS,
        providerVariables: [...RETIRED_PROVIDER_VARIABLES],
        secretId: "sec-shadow",
        name: "R2 access",
        kind: "api_key",
        protocol: "https",
        destinations: [],
        currentVersionId: "ver-shadow",
        revoked: false,
        updatedAt: 1,
        variables: [SHADOW_KEY],
      };

      it("does not show a note about the secret", async () => {
        const queryClient = new QueryClient({
          defaultOptions: { queries: { retry: false, gcTime: 0 } },
        });
        const servingHostId = hostRpcServingTierHostId(
          "environment.secrets.list",
          HOST_ID,
          readProcessHostRpcTierPlan(),
          null,
          NO_SERVING_PEER_DECISION,
          null,
        );
        const secretsListOptions = queryOptions({
          queryKey: [
            ...queryKeys.hostMethod(servingHostId, "environment.secrets.list", {
              environmentId: "env-personal",
            }),
            "user-me",
          ],
          queryFn: () =>
            Promise.resolve({
              secrets: [] as EnvironmentSecretV12[],
              removed: [],
            }),
        });
        queryClient.setQueryData(secretsListOptions.queryKey, {
          secrets: [secretBoundGlobally],
          removed: [],
        });
        mountOnPersonalPage(
          [],
          { localOverrides: [], secrets: [secretBoundGlobally] },
          <ProviderEnvOverridesSection
            providerId="claude-code"
            overrides={[{ key: SHADOW_KEY, value: "r2-override" }]}
            envOverrideScope="harness-and-native-config"
          />,
          queryClient,
        );

        expect(
          await screen.findByLabelText(`Value for ${SHADOW_KEY}`),
        ).toBeTruthy();
        expect(screen.queryByTestId("env-row-note")).toBeNull();
      });
    });
  });
});
