import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  ProviderCliState,
  ProviderProfile,
  ProvidersStartLoginResponseV17,
} from "@traycer/protocol/host/provider-schemas";
import { DEFAULT_PROVIDER_NATIVE_CAPABILITIES } from "@traycer/protocol/host/provider-native-schemas";
import { TooltipProvider } from "@/components/ui/tooltip";

/**
 * The reauth panel starts a sign-in on mount (a deep link, "Sign in", "Switch
 * account" all land here). On a host that takes no credentials it must start
 * nothing, say why, and offer the way back.
 */

const mocks = vi.hoisted(() => ({
  startLoginAsync:
    vi.fn<
      (
        variables: unknown,
      ) => Promise<ProvidersStartLoginResponseV17> | undefined
    >(),
  awaitLoginMutate:
    vi.fn<
      (data: {
        readonly request: { readonly profileId: string | null };
      }) => void
    >(),
  cancelLoginMutate: vi.fn(),
  submittedCodes: vi.fn<(code: string) => void>(),
  startMinor: 5,
  /** What `useHostCredentialRefusal` answers; `null` is a host that takes sign-ins. */
  credentialRefusal: null as string | null,
}));

vi.mock("@/hooks/host/use-host-credential-refusal", () => ({
  useHostCredentialRefusal: () => mocks.credentialRefusal,
}));
vi.mock("@/hooks/host/use-host-supports-method", () => ({
  readHostMethodSchemaVersion: () => ({ major: 1, minor: mocks.startMinor }),
}));
vi.mock("@/hooks/providers/use-providers-login-ownership", () => ({
  useProvidersLoginOwnership: () => false,
}));
vi.mock("@/hooks/providers/use-providers-start-login-mutation", () => ({
  useProvidersStartLogin: () => ({
    mutateAsync: (variables: unknown) => {
      return (
        mocks.startLoginAsync(variables) ?? new Promise<never>(() => undefined)
      );
    },
    isPending: false,
    error: null,
  }),
}));
vi.mock("@/hooks/providers/use-providers-await-login-mutation", () => ({
  useHostScopedProvidersAwaitLogin: () => ({
    mutate: mocks.awaitLoginMutate,
    isPending: false,
    error: null,
  }),
}));
vi.mock("@/hooks/providers/use-providers-cancel-login-mutation", () => ({
  useProvidersCancelLogin: () => ({
    mutate: mocks.cancelLoginMutate,
    mutateAsync: () => Promise.resolve({ cancelled: true }),
    isPending: false,
  }),
}));
vi.mock("@/hooks/providers/use-providers-submit-login-code-mutation", () => ({
  useProvidersSubmitLoginCode: (readCode: () => string) => ({
    mutate: () => mocks.submittedCodes(readCode()),
    isPending: false,
    isSuccess: false,
    data: undefined,
    error: null,
    reset: vi.fn(),
  }),
}));
vi.mock("@/hooks/providers/use-providers-touch-login-mutation", () => ({
  useProvidersTouchLogin: () => ({
    mutate: vi.fn(),
    isPending: false,
    error: null,
    reset: vi.fn(),
  }),
}));
vi.mock("@/hooks/providers/use-providers-ensure-pack-mutation", () => ({
  useProvidersEnsurePack: () => ({
    mutate: vi.fn(),
    mutateAsync: () => Promise.resolve({}),
    isPending: false,
    error: null,
  }),
}));
vi.mock("@/lib/links/open-link", () => ({ useOpenLink: () => vi.fn() }));

import { ProviderProfileReauthPanel } from "@/components/settings/panels/provider-profile-reauth-panel";

const REFUSAL = "Sandboxes don't take sign-ins";

function managedProfile(): ProviderProfile {
  return {
    profileId: "profile-managed",
    enabled: true,
    kind: "managed",
    authType: "oauth",
    label: "Work account",
    auth: {
      status: "unauthenticated",
      badgeText: null,
      label: null,
      detail: null,
    },
    identity: { email: null, tier: null, accountUuid: null },
    usageUpdatedAt: null,
    rateLimitStatus: "unknown",
    rateLimitLimitedScopes: null,
    duplicateOfProfileId: null,
    accentColor: null,
    ambientDriftNotice: null,
  };
}

function codexState(profile: ProviderProfile): ProviderCliState {
  return {
    providerId: "codex",
    enabled: true,
    disabledBy: null,
    nativeCapabilities: DEFAULT_PROVIDER_NATIVE_CAPABILITIES,
    selected: { kind: "bundled" },
    candidates: [],
    auth: { status: "unknown", badgeText: null, label: null, detail: null },
    authPending: false,
    checkedAt: null,
    apiKey: { supported: false, configured: false, source: null },
    terminalAgentArgs: "",
    envOverrides: [],
    loginCapability: {
      oauthArgs: ["auth", "login"],
      token: null,
      codePaste: null,
      terminalLogin: null,
      remoteSafe: null,
      selfOpensBrowser: null,
    },
    availabilityPending: false,
    profiles: [profile],
  };
}

function renderPanel(
  onCancel: () => void,
  environmentId: string | undefined,
  profile: ProviderProfile,
) {
  return render(
    <TooltipProvider>
      <ProviderProfileReauthPanel
        state={codexState(profile)}
        profile={profile}
        recordEnvironmentId={environmentId}
        isLocalHost
        onSameAccountReconnected={null}
        onCancel={onCancel}
        onDone={() => undefined}
        signInOutcomes={null}
      />
    </TooltipProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  mocks.startLoginAsync.mockReset();
  mocks.credentialRefusal = null;
  mocks.startMinor = 5;
});

describe("<ProviderProfileReauthPanel /> on a host that takes no credentials", () => {
  it("calls a folderless account needing sign-in a reconnection", () => {
    const profile = managedProfile();
    renderPanel(vi.fn(), undefined, {
      ...profile,
      auth: { ...profile.auth, status: "unknown" },
      presence: { kind: "no-home" },
      personNotice: "needs-sign-in",
    });
    expect(screen.getByText("Signing in")).toBeTruthy();
    expect(
      screen.getByText(
        "Reconnect this profile. Its name and color will not change.",
      ),
    ).toBeTruthy();
  });

  it("calls an authenticated account without a notice a switch", () => {
    const profile = managedProfile();
    renderPanel(vi.fn(), undefined, {
      ...profile,
      auth: { ...profile.auth, status: "authenticated" },
    });
    expect(screen.getByText("Switching account")).toBeTruthy();
  });

  it("starts no sign-in on mount, shows the refusal and a Back button that cancels", () => {
    mocks.credentialRefusal = REFUSAL;
    const onCancel = vi.fn();
    renderPanel(onCancel, undefined, managedProfile());

    expect(mocks.startLoginAsync).not.toHaveBeenCalled();
    expect(screen.getByTestId("credential-refusal").textContent).toBe(REFUSAL);

    fireEvent.click(screen.getByRole("button", { name: "Back" }));

    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(mocks.startLoginAsync).not.toHaveBeenCalled();
  });

  it("control: on a host that takes sign-ins the panel starts the sign-in on mount and shows no refusal", () => {
    renderPanel(vi.fn(), undefined, managedProfile());

    expect(mocks.startLoginAsync).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("credential-refusal")).toBeNull();
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
  });
});

it.each([
  { minor: 5, target: null },
  {
    minor: 6,
    target: {
      kind: "environment",
      environmentId: "listed-environment",
      profileId: "profile-managed",
    },
  },
])(
  "starts a listed reauth on a host with start 1.$minor",
  ({ minor, target }) => {
    mocks.startMinor = minor;
    renderPanel(vi.fn(), "listed-environment", managedProfile());
    expect(mocks.startLoginAsync).toHaveBeenCalledWith(
      expect.objectContaining({ profileId: "profile-managed", target }),
    );
  },
);

it("awaits the login handle returned for a witnessed listed start", async () => {
  mocks.startMinor = 6;
  mocks.startLoginAsync.mockResolvedValueOnce({
    started: true,
    url: "https://synthetic.test/login",
    profileId: "local-sign-in-handle",
    userCode: null,
    failure: null,
    pending: null,
    pack: null,
    targetRefusal: null,
    acceptsCode: null,
  });
  renderPanel(vi.fn(), "listed-environment", managedProfile());
  await waitFor(() => {
    expect(mocks.awaitLoginMutate.mock.calls[0]?.[0].request.profileId).toBe(
      "local-sign-in-handle",
    );
  });
});

const ANTIGRAVITY_PASTES = [
  ["a plain Google code", "4/0AbCdEf-gh_IjKl"],
  [
    "the full callback URL",
    "https://antigravity.google/oauth-callback?state=s1&code=4/0AbCd-ef&scope=email%20profile",
  ],
] as const;

it.each(ANTIGRAVITY_PASTES)(
  "relays %s unchanged from the Antigravity reauth panel",
  async (_name, value) => {
    mocks.startLoginAsync.mockResolvedValueOnce({
      started: true,
      url: "https://synthetic.test/login",
      profileId: "profile-managed",
      userCode: null,
      failure: null,
      pending: null,
      pack: null,
      targetRefusal: null,
      acceptsCode: null,
    });
    const profile = managedProfile();
    const base = codexState(profile);
    render(
      <TooltipProvider>
        <ProviderProfileReauthPanel
          state={{
            ...base,
            providerId: "antigravity",
            loginCapability: {
              oauthArgs: [],
              token: null,
              codePaste: {},
              terminalLogin: null,
              remoteSafe: null,
              selfOpensBrowser: null,
            },
          }}
          profile={profile}
          recordEnvironmentId={undefined}
          isLocalHost={false}
          onSameAccountReconnected={null}
          onCancel={() => undefined}
          onDone={() => undefined}
          signInOutcomes={null}
        />
      </TooltipProvider>,
    );

    fireEvent.paste(await screen.findByRole("textbox"), {
      clipboardData: { getData: () => value },
    });

    expect(mocks.submittedCodes.mock.calls).toEqual([[value]]);
  },
);

it.each([
  [true, true],
  [false, false],
  [null, false],
] as const)(
  "uses the Antigravity attempt marker %s in Settings",
  async (acceptsCode, visible) => {
    mocks.startMinor = 7;
    mocks.startLoginAsync.mockResolvedValueOnce({
      started: true,
      url: "https://synthetic.test/login",
      profileId: "profile-managed",
      userCode: null,
      failure: null,
      pending: null,
      pack: null,
      targetRefusal: null,
      acceptsCode,
    });
    const profile = managedProfile();
    const base = codexState(profile);
    render(
      <TooltipProvider>
        <ProviderProfileReauthPanel
          state={{
            ...base,
            providerId: "antigravity",
            loginCapability: {
              oauthArgs: [],
              token: null,
              codePaste: {},
              terminalLogin: null,
              remoteSafe: null,
              selfOpensBrowser: null,
            },
          }}
          profile={profile}
          recordEnvironmentId={undefined}
          isLocalHost={false}
          onSameAccountReconnected={null}
          onCancel={() => undefined}
          onDone={() => undefined}
          signInOutcomes={null}
        />
      </TooltipProvider>,
    );
    await screen.findByText("Approve sign-in in your browser");
    expect(screen.queryByRole("textbox") !== null).toBe(visible);
  },
);

it("tracks the live provider capability for an older host during sign-in", async () => {
  mocks.startMinor = 5;
  mocks.startLoginAsync.mockResolvedValueOnce({
    started: true,
    url: "https://synthetic.test/login",
    profileId: "profile-managed",
    userCode: null,
    failure: null,
    pending: null,
    pack: null,
    targetRefusal: null,
    acceptsCode: null,
  });
  const profile = managedProfile();
  const base = codexState(profile);
  const capability = base.loginCapability;
  if (capability === null) throw new Error("Expected login capability");
  const panel = (codePaste: Record<string, never> | null) => (
    <TooltipProvider>
      <ProviderProfileReauthPanel
        state={{
          ...base,
          providerId: "antigravity",
          loginCapability: { ...capability, codePaste },
        }}
        profile={profile}
        recordEnvironmentId={undefined}
        isLocalHost={false}
        onSameAccountReconnected={null}
        onCancel={() => undefined}
        onDone={() => undefined}
        signInOutcomes={null}
      />
    </TooltipProvider>
  );
  const view = render(panel(null));
  await screen.findByText("Approve sign-in in your browser");
  expect(screen.queryByRole("textbox")).toBeNull();
  view.rerender(panel({}));
  expect(await screen.findByRole("textbox")).toBeDefined();
});
