import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactElement } from "react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import {
  QueryClient,
  QueryClientProvider,
  queryOptions,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  ProviderManagedVersions,
  ProviderMacosRequirement,
  ProviderPackVersion,
  ProvidersRefreshPackDiscoveryRequest,
  ProvidersRefreshPackDiscoveryResult,
  ProvidersRemovePackVersionResponse,
} from "@traycer/protocol/host/provider-schemas";
import {
  buildOverviewHostFixture,
  type OverviewHostFixture,
} from "@/components/settings/panels/__tests__/host-overview-test-support";
import { ProviderPackVersionManagerPanel } from "@/components/settings/panels/provider-pack-version-manager-panel";
import { ConfigurationSourceContext } from "@/components/settings/environment/configuration-source";
import { providersListQueryKey } from "@/lib/query-keys";
import { PROVIDER_PACK_VERSION_MANAGER_CAPABILITY_METHODS } from "@/components/settings/panels/provider-pack-version-manager-capability";
import { tooltipTextNear } from "@/components/ui/__tests__/tooltip-probe";

type UsePackVersionVariables = {
  readonly packId: string;
  readonly version: string | null;
};

type UsePackVersionRefusalCode =
  | "verification-failed"
  | "below-security-floor"
  | "host-ineligible";

type UseMutateOptions = {
  readonly onSuccess?: (response: {
    readonly result:
      | { readonly ok: true; readonly pinnedVersion: string | null }
      | {
          readonly ok: false;
          readonly code: UsePackVersionRefusalCode;
          readonly detail: string | null;
        }
      | {
          readonly ok: false;
          readonly code: "macos-ineligible";
          readonly requiredMacos: string;
          readonly runningMacos: string;
          readonly detail?: string;
        };
  }) => void;
  readonly onSettled?: () => void;
  readonly onError?: (error: unknown) => void;
};

type HostMethodSupportArgs = {
  readonly hostId: string | null;
  readonly method: string;
};

/**
 * Which capability methods the panel asked about for one host, deduplicated
 * and in ask order.
 *
 * The gate asks once per pack-version RPC, so the old "last call" assertion
 * would stay green if three of the four stopped being consulted — the exact
 * regression that let a host advertising a strict subset light up controls
 * whose calls deterministically return unsupported-method.
 */
function methodsAskedFor(hostId: string | null): readonly string[] {
  const seen = new Set<string>();
  const ordered: string[] = [];
  for (const call of mocks.supportCalls) {
    if (call.hostId !== hostId || seen.has(call.method)) continue;
    seen.add(call.method);
    ordered.push(call.method);
  }
  return ordered;
}

type InstallPackVersionVariables = {
  readonly packId: string;
  readonly version: string;
};

type InstallMutateOptions = {
  readonly onSuccess?: (response: {
    readonly result:
      | {
          readonly ok: true;
          readonly installState: { readonly status: string };
        }
      | {
          readonly ok: false;
          readonly code:
            | "condemned"
            | "unfetchable"
            | "invalid-version"
            | "below-security-floor"
            | "host-ineligible"
            | "yanked";
          readonly detail: string | null;
        };
  }) => void;
  readonly onSettled?: () => void;
  readonly onError?: (error: unknown) => void;
};

type RemovePackVersionVariables = {
  readonly packId: string;
  readonly version: string;
};

type RemovePackVersionRefusalCode =
  | "is-current"
  | "holder-reserved"
  | "quarantine-reserved"
  | "deferred-locked";

type RemoveMutateOptions = {
  readonly onSuccess?: (response: {
    readonly result:
      | { readonly ok: true }
      | {
          readonly ok: false;
          readonly code: RemovePackVersionRefusalCode;
          readonly detail: string | null;
        };
  }) => void;
  readonly onSettled?: () => void;
  readonly onError?: (error: unknown) => void;
};

type SetPackPolicyVariables = {
  readonly packId: string;
  readonly autoDownload: boolean;
};

// Derived from the protocol rather than restated. The local unions this
// replaces would have kept compiling after an enum or field change on the wire
// while silently no longer describing it - which is the one thing a mock of a
// wire-shaped call must not do.
type CheckMutateOptions = {
  readonly onSuccess?: (response: {
    readonly result: ProvidersRefreshPackDiscoveryResult;
  }) => void;
  readonly onSettled?: () => void;
};

const mocks = vi.hoisted(() => {
  const supportByHostId = new Map<string, boolean | null>();
  // Per-`${hostId}::${method}` override, independent of `supportByHostId`
  // above (which drives `useHostMethodSupport`, the four-method capability
  // gate — host-scoped only, blind to which method was asked).
  // `providers.refreshPackDiscovery` is gated through `useHostSupportsMethod`
  // directly, not through the four-method array, so this map is what lets a
  // test express "host has the version manager but not the check RPC".
  const supportByMethodOverride = new Map<string, boolean>();
  let lastSupportArgs: HostMethodSupportArgs | null = null;
  let supportCalls: HostMethodSupportArgs[] = [];
  let defaultSupport: boolean | null = true;
  // Independent fallback for `useHostSupportsMethod` (refreshPackDiscovery)
  // only — decoupled from `defaultSupport`, which the four-method capability
  // gate's `useHostMethodSupport` mock consults. Without this, a test cannot
  // prove an explicit override is what enables the discovery check, since
  // `defaultSupport` already defaults to `true` for the capability gate.
  let defaultDiscoverySupport = true;
  let installIsPending = false;
  let removeIsPending = false;
  let useIsPending = false;
  let setPolicyIsPending = false;
  let checkIsPending = false;
  let lastCheckClient: object | null | undefined = undefined;
  return {
    installMutate:
      vi.fn<
        (
          variables: InstallPackVersionVariables,
          options: InstallMutateOptions,
        ) => void
      >(),
    removeMutate:
      vi.fn<
        (
          variables: RemovePackVersionVariables,
          options: RemoveMutateOptions,
        ) => void
      >(),
    removeMutateAsync: vi.fn<
      (
        variables: RemovePackVersionVariables & {
          readonly dispatchSignal: AbortSignal;
        },
      ) => Promise<ProvidersRemovePackVersionResponse>
    >(),
    readiness: {
      hostId: "host-1",
      requestContextUserId: "test",
      canExecute: true,
      isReady: true,
      hasRpcEndpoint: true,
    },
    listRefetch: vi.fn<
      () => Promise<{
        readonly data: {
          readonly providers: readonly {
            readonly packId: string;
            readonly managedVersions: ProviderManagedVersions;
          }[];
        };
        readonly isSuccess?: boolean;
        readonly fetchStatus?: string;
      }>
    >(),
    targetPlatform: "darwin",
    useMutate:
      vi.fn<
        (variables: UsePackVersionVariables, options: UseMutateOptions) => void
      >(),
    setPolicyMutate: vi.fn<(variables: SetPackPolicyVariables) => void>(),
    checkMutate:
      vi.fn<
        (
          variables: ProvidersRefreshPackDiscoveryRequest,
          options: CheckMutateOptions,
        ) => void
      >(),
    /**
     * Per-host capability map. The gate must consult the *passed* hostId, not an
     * ambient default — regressions would re-introduce scoped-host bugs.
     */
    get supportByHostId() {
      return supportByHostId;
    },
    get supportByMethodOverride() {
      return supportByMethodOverride;
    },
    get lastSupportArgs() {
      return lastSupportArgs;
    },
    set lastSupportArgs(value: HostMethodSupportArgs | null) {
      lastSupportArgs = value;
      if (value === null) supportCalls = [];
    },
    /**
     * EVERY capability question the panel asked, in order. The gate asks one
     * per pack-version RPC now, so asserting only the last call would let three
     * of the four silently stop being consulted.
     */
    get supportCalls() {
      return supportCalls;
    },
    get defaultSupport() {
      return defaultSupport;
    },
    set defaultSupport(value: boolean | null) {
      defaultSupport = value;
    },
    get defaultDiscoverySupport() {
      return defaultDiscoverySupport;
    },
    set defaultDiscoverySupport(value: boolean) {
      defaultDiscoverySupport = value;
    },
    get installIsPending() {
      return installIsPending;
    },
    set installIsPending(value: boolean) {
      installIsPending = value;
    },
    get removeIsPending() {
      return removeIsPending;
    },
    set removeIsPending(value: boolean) {
      removeIsPending = value;
    },
    get useIsPending() {
      return useIsPending;
    },
    set useIsPending(value: boolean) {
      useIsPending = value;
    },
    get setPolicyIsPending() {
      return setPolicyIsPending;
    },
    set setPolicyIsPending(value: boolean) {
      setPolicyIsPending = value;
    },
    get checkIsPending() {
      return checkIsPending;
    },
    set checkIsPending(value: boolean) {
      checkIsPending = value;
    },
    get lastCheckClient(): object | null | undefined {
      return lastCheckClient;
    },
    set lastCheckClient(value: object | null | undefined) {
      lastCheckClient = value;
    },
  };
});

vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostMethodSchemaVersion: () => null,
  useHostMethodSupport: (hostId: string | null, method: string) => {
    mocks.lastSupportArgs = { hostId, method };
    mocks.supportCalls.push({ hostId, method });
    if (hostId === null) return null;
    if (mocks.supportByHostId.has(hostId)) {
      return mocks.supportByHostId.get(hostId) ?? null;
    }
    return mocks.defaultSupport;
  },
  // Deliberately does NOT consult `supportByHostId`. That map is the
  // four-method gate's knob and is host-scoped, so honouring it here would
  // let a future test set `supportByHostId.set("host-1", true)` alongside
  // `defaultDiscoverySupport = false` and silently get a button — the exact
  // per-method ambiguity this second fallback exists to remove.
  // `supportByMethodOverride` is already the precise knob for this hook.
  useHostSupportsMethod: (hostId: string | null, method: string) => {
    if (hostId === null) return false;
    const overrideKey = `${hostId}::${method}`;
    if (mocks.supportByMethodOverride.has(overrideKey)) {
      return mocks.supportByMethodOverride.get(overrideKey) === true;
    }
    return mocks.defaultDiscoverySupport;
  },
}));

vi.mock("@/hooks/providers/use-providers-install-pack-version-mutation", () => {
  const useHook = () => ({
    mutate: mocks.installMutate,
    isPending: mocks.installIsPending,
  });
  return {
    useProvidersInstallPackVersion: useHook,
    useProvidersInstallPackVersionForClient: useHook,
  };
});

vi.mock("@/hooks/providers/use-providers-remove-pack-version-mutation", () => {
  const useHook = () => ({
    mutate: mocks.removeMutate,
    mutateAsync: mocks.removeMutateAsync,
    isPending: mocks.removeIsPending,
  });
  return {
    useProvidersRemovePackVersion: useHook,
    useProvidersRemovePackVersionForClient: useHook,
  };
});

vi.mock("@/hooks/providers/use-providers-use-pack-version-mutation", () => {
  const useHook = () => ({
    mutate: mocks.useMutate,
    isPending: mocks.useIsPending,
  });
  return {
    useProvidersUsePackVersion: useHook,
    useProvidersUsePackVersionForClient: useHook,
  };
});

vi.mock("@/hooks/providers/use-providers-set-pack-policy-mutation", () => {
  const useHook = () => ({
    mutate: mocks.setPolicyMutate,
    isPending: mocks.setPolicyIsPending,
  });
  return {
    useProvidersSetPackPolicy: useHook,
    useProvidersSetPackPolicyForClient: useHook,
  };
});

vi.mock(
  "@/hooks/providers/use-providers-refresh-pack-discovery-mutation",
  () => ({
    useProvidersRefreshPackDiscovery: () => ({
      mutate: mocks.checkMutate,
      isPending: mocks.checkIsPending,
    }),
    useProvidersRefreshPackDiscoveryForClient: (
      client: object | null | undefined,
    ) => {
      mocks.lastCheckClient = client;
      return {
        mutate: mocks.checkMutate,
        isPending: mocks.checkIsPending,
      };
    },
  }),
);

vi.mock("@/hooks/host/use-reactive-host-readiness", () => ({
  useReactiveHostReadiness: () => mocks.readiness,
  readHostReadiness: () => mocks.readiness,
}));

vi.mock("@/hooks/host/use-host-lease", () => ({
  useHostLease: () => null,
}));

vi.mock("@/components/settings/host-scope/use-host-options", () => ({
  useHostOptions: () => ({
    hosts: [{ hostId: "host-1", platform: mocks.targetPlatform }],
  }),
}));

vi.mock("@/hooks/providers/use-providers-list-query", () => ({
  useProvidersListForClient: () => {
    const queryClient = useQueryClient();
    const queryKey = providersListQueryKey("host-1");
    const query = useQuery(
      queryOptions({
        queryKey,
        queryFn: async () => (await mocks.listRefetch()).data,
        enabled: false,
        subscribed: false,
      }),
    );
    return {
      refetch: query.refetch,
      entryHash: queryClient.defaultQueryOptions({ queryKey }).queryHash,
    };
  },
}));

function version(
  partial: Partial<ProviderPackVersion> & Pick<ProviderPackVersion, "version">,
): ProviderPackVersion {
  return {
    sizeBytes: 40_000_000,
    certification: "eligible",
    recommended: false,
    current: false,
    installState: { status: "installed" },
    ...partial,
  };
}

function managed(
  available: readonly ProviderPackVersion[],
  overrides: Partial<ProviderManagedVersions> | null,
): ProviderManagedVersions {
  const base: ProviderManagedVersions = {
    autoDownload: true,
    pinnedVersion: null,
    updateAvailable: null,
    sharedWithProviders: [],
    totalSizeBytes: 40_000_000,
    available: [...available],
  };
  if (overrides === null) return base;
  return { ...base, ...overrides };
}

function renderPanel(options: {
  readonly hostId: string | null;
  readonly available: readonly ProviderPackVersion[];
  readonly managedOverrides: Partial<ProviderManagedVersions> | null;
}): void {
  render(
    <ProviderPackVersionManagerPanel
      environmentPin={null}
      refusedVersions={[]}
      runningMacos={null}
      hostId={options.hostId}
      client={null}
      packId="opencode"
      packDisplayName="opencode CLI"
      managedVersions={managed(options.available, options.managedOverrides)}
    />,
  );
}

/** Row action buttons are icon-only; their accessible name carries the version. */
function rowActionName(label: string, version: string): string {
  return `${label} ${version}`;
}

/**
 * The check control is queried BY ROLE AND NAME, so these tests also fail if
 * its accessible name regresses.
 *
 * The notice it produces is the opposite case and stays on `getByTestId`: the
 * visible notice is deliberately `aria-hidden` (the sr-only live region does
 * the announcing), so no role or text query can reach it — and its message is
 * intentionally in the DOM twice, which would make `getByText` throw.
 */
const CHECK_BUTTON_NAME = "Check for updates";

describe("<ProviderPackVersionManagerPanel /> install-state surfaces", () => {
  afterEach(() => {
    cleanup();
    mocks.installMutate.mockReset();
    mocks.removeMutate.mockReset();
    mocks.useMutate.mockReset();
    mocks.setPolicyMutate.mockReset();
    mocks.checkMutate.mockReset();
    mocks.supportByHostId.clear();
    mocks.supportByMethodOverride.clear();
    mocks.lastSupportArgs = null;
    mocks.defaultSupport = true;
    mocks.defaultDiscoverySupport = true;
    mocks.installIsPending = false;
    mocks.removeIsPending = false;
    mocks.useIsPending = false;
    mocks.setPolicyIsPending = false;
    mocks.checkIsPending = false;
    mocks.lastCheckClient = undefined;
  });

  it("shows pending when hostId is null (scoped host not ready), not unsupported", () => {
    // Even if some ambient default would say "supported", null hostId is
    // absence of knowledge.
    mocks.defaultSupport = true;
    renderPanel({
      hostId: null,
      available: [version({ version: "1.0.0" })],
      managedOverrides: null,
    });
    expect(
      screen.getByTestId("provider-pack-version-manager-pending"),
    ).toBeTruthy();
    expect(
      screen.queryByTestId("provider-pack-version-manager-unsupported"),
    ).toBeNull();
    expect(screen.queryByTestId("provider-pack-version-manager")).toBeNull();
    expect(methodsAskedFor(null)).toEqual([
      ...PROVIDER_PACK_VERSION_MANAGER_CAPABILITY_METHODS,
    ]);
  });

  it("gates capability on the passed hostId, not an ambient host", () => {
    // Scoped host B lacks the methods; a different host A would be supported.
    // The panel must consult B only.
    mocks.supportByHostId.set("host-A", true);
    mocks.supportByHostId.set("host-B", false);
    mocks.defaultSupport = true;

    renderPanel({
      hostId: "host-B",
      available: [version({ version: "1.0.0" })],
      managedOverrides: null,
    });

    expect(methodsAskedFor("host-B")).toEqual([
      ...PROVIDER_PACK_VERSION_MANAGER_CAPABILITY_METHODS,
    ]);
    expect(
      screen.getByTestId("provider-pack-version-manager-unsupported"),
    ).toBeTruthy();
    expect(screen.queryByTestId("provider-pack-version-manager")).toBeNull();
    expect(
      screen.queryByRole("button", {
        name: rowActionName("Download", "1.0.0"),
      }),
    ).toBeNull();

    cleanup();
    mocks.lastSupportArgs = null;

    renderPanel({
      hostId: "host-A",
      available: [version({ version: "1.0.0" })],
      managedOverrides: null,
    });
    expect(methodsAskedFor("host-A")).toEqual([
      ...PROVIDER_PACK_VERSION_MANAGER_CAPABILITY_METHODS,
    ]);
    const panel = screen.getByTestId("provider-pack-version-manager");
    expect(panel).toBeTruthy();
    expect(panel.getAttribute("data-host-id")).toBe("host-A");
  });

  it("shows a pending surface while handshake method support is unknown (null), not unsupported", () => {
    mocks.supportByHostId.set("host-1", null);
    renderPanel({
      hostId: "host-1",
      available: [version({ version: "1.0.0" })],
      managedOverrides: null,
    });
    expect(
      screen.getByTestId("provider-pack-version-manager-pending"),
    ).toBeTruthy();
    expect(
      screen.queryByTestId("provider-pack-version-manager-unsupported"),
    ).toBeNull();
    expect(screen.queryByTestId("provider-pack-version-manager")).toBeNull();
    expect(
      screen.queryByRole("button", {
        name: rowActionName("Download", "1.0.0"),
      }),
    ).toBeNull();
  });

  it("shows unsupported copy when the host completed handshake without the methods", () => {
    mocks.supportByHostId.set("host-1", false);
    renderPanel({
      hostId: "host-1",
      available: [version({ version: "1.0.0" })],
      managedOverrides: null,
    });
    expect(
      screen.getByTestId("provider-pack-version-manager-unsupported"),
    ).toBeTruthy();
    expect(
      screen.queryByTestId("provider-pack-version-manager-pending"),
    ).toBeNull();
    expect(screen.queryByTestId("provider-pack-version-manager")).toBeNull();
    // Capability gate: no offered-then-failed action buttons.
    expect(
      screen.queryByRole("button", {
        name: rowActionName("Download", "1.0.0"),
      }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: rowActionName("Use", "1.0.0") }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: rowActionName("Delete", "1.0.0") }),
    ).toBeNull();
  });

  it("renders indeterminate progress for downloading with null percent, not error copy", () => {
    renderPanel({
      hostId: "host-1",
      available: [
        version({
          version: "1.4.0",
          installState: { status: "downloading", percent: null },
        }),
      ],
      managedOverrides: null,
    });

    expect(screen.getByTestId("download-progress-indeterminate")).toBeTruthy();
    expect(screen.queryByTestId("download-progress-determinate")).toBeNull();
    expect(screen.queryByTestId("condemned-no-retry")).toBeNull();
    expect(screen.queryByTestId("version-row-notice")).toBeNull();
    // The row's action column is icon-only now; "in progress" is carried by
    // the disabled "Downloading <version>" button, not by row text.
    const downloadingButton = screen.getByRole("button", {
      name: "Downloading 1.4.0",
    });
    expect(downloadingButton.hasAttribute("disabled")).toBe(true);
    // Row meta should describe progress, not a permanent/destructive failure.
    // textContent is typed non-null on HTMLElement; assert the real string.
    const row = screen.getByTestId("provider-pack-version-row-1.4.0");
    expect(row.textContent).not.toMatch(
      /failed permanently|Install failed permanently/i,
    );
    expect(
      screen.queryByRole("button", { name: rowActionName("Retry", "1.4.0") }),
    ).toBeNull();
  });

  it("hides Retry/Download for a condemned install and states the reason inline", () => {
    // The row used to carry a `condemned-no-retry` sentence that repeated the
    // meta line directly above it, then later a hover-card detail. Both are
    // gone; the reason is now the row's own trouble line, and "no retry" is
    // still carried by the ABSENCE of the button.
    renderPanel({
      hostId: "host-1",
      available: [
        version({
          version: "1.0.0",
          installState: { status: "unusable", reason: "condemned" },
        }),
      ],
      managedOverrides: null,
    });

    expect(
      screen.queryByRole("button", { name: rowActionName("Retry", "1.0.0") }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", {
        name: rowActionName("Download", "1.0.0"),
      }),
    ).toBeNull();
    const trouble = screen.getByTestId("version-row-trouble");
    expect(trouble.textContent).toMatch(/permanently/i);
  });

  it("wears ONE chip — Current outranks Recommended rather than stacking", () => {
    // Both flags are set. The row used to render both badges plus a meta line
    // that said "pairs with this Traycer release" a third time; both the
    // second badge and the meta line are gone now, with no replacement
    // surface — a current row simply does not say "recommended" anywhere.
    renderPanel({
      hostId: "host-1",
      available: [
        version({
          version: "1.2.0",
          recommended: true,
          current: true,
          installState: { status: "installed" },
        }),
      ],
      managedOverrides: null,
    });

    expect(screen.getByTestId("version-row-chip-current").textContent).toBe(
      "Current",
    );
    expect(screen.queryByTestId("version-row-chip-recommended")).toBeNull();
    const row = screen.getByTestId("provider-pack-version-row-1.2.0");
    expect(row.textContent).not.toMatch(/Recommended/u);
  });

  it("offers no Download or Retry button for a non-retryable error (finding 1)", () => {
    renderPanel({
      hostId: "host-1",
      available: [
        version({
          version: "1.0.0",
          installState: {
            status: "error",
            reason: "trust-unavailable",
            message: "Trust store unavailable",
            retryAtMs: null,
          },
        }),
      ],
      managedOverrides: null,
    });

    const row = screen.getByTestId("provider-pack-version-row-1.0.0");
    expect(row).toBeTruthy();
    // Composition: allow-list denies retry AND download eligibility denies —
    // no actionable install-fetch button under either label.
    expect(
      screen.queryByRole("button", {
        name: rowActionName("Download", "1.0.0"),
      }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: rowActionName("Retry", "1.0.0") }),
    ).toBeNull();
  });

  it("shows Retry (not Download) for a retryable network error", () => {
    renderPanel({
      hostId: "host-1",
      available: [
        version({
          version: "1.0.0",
          installState: {
            status: "error",
            reason: "network",
            message: "timeout",
            retryAtMs: null,
          },
        }),
      ],
      managedOverrides: null,
    });

    expect(
      screen.getByRole("button", { name: rowActionName("Retry", "1.0.0") }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", {
        name: rowActionName("Download", "1.0.0"),
      }),
    ).toBeNull();
  });

  it("puts Latest first, keeps Current only on a current chosen version, and sends version: null when Latest Use is clicked", async () => {
    const user = userEvent.setup();
    renderPanel({
      hostId: "host-1",
      available: [
        version({
          version: "1.2.0",
          current: true,
          installState: { status: "installed" },
        }),
        version({
          version: "1.3.0",
          installState: { status: "installed" },
        }),
      ],
      managedOverrides: { pinnedVersion: "1.2.0", autoDownload: false },
    });

    expect(screen.queryByTestId("provider-pack-pinned-banner")).toBeNull();
    expect(screen.queryByTestId("provider-pack-clear-pin")).toBeNull();
    const latestRow = screen.getByTestId("provider-pack-latest-row");
    expect(screen.getByRole("list").querySelector("li")).toBe(latestRow);
    expect(
      within(latestRow).queryByTestId("version-row-chip-selected"),
    ).toBeNull();
    const currentRow = screen.getByTestId("provider-pack-version-row-1.2.0");
    expect(
      within(currentRow).getByTestId("version-row-chip-current").textContent,
    ).toBe("Current");
    expect(
      within(currentRow).queryByTestId("version-row-chip-selected"),
    ).toBeNull();

    const clear = screen.getByTestId("provider-pack-use-latest");
    await user.click(clear);

    expect(mocks.useMutate).toHaveBeenCalledTimes(1);
    // Typed mock: first arg is UsePackVersionVariables (not any).
    expect(mocks.useMutate.mock.calls[0]?.[0]).toEqual({
      packId: "opencode",
      version: null,
      policy: { pinnedVersion: null, autoDownload: false },
    });
  });

  it("marks Latest Selected when unpinned and moves Selected onto a non-current chosen version", () => {
    renderPanel({
      hostId: "host-1",
      available: [
        version({
          version: "1.2.0",
          current: true,
          installState: { status: "installed" },
        }),
        version({
          version: "1.3.0",
          installState: { status: "installed" },
        }),
      ],
      managedOverrides: { pinnedVersion: null, autoDownload: false },
    });

    const latestWhenUnpinned = screen.getByTestId("provider-pack-latest-row");
    expect(
      within(latestWhenUnpinned).getByTestId("version-row-chip-selected")
        .textContent,
    ).toBe("Selected");
    expect(screen.queryByTestId("provider-pack-use-latest")).toBeNull();

    cleanup();

    renderPanel({
      hostId: "host-1",
      available: [
        version({
          version: "1.2.0",
          current: true,
          installState: { status: "installed" },
        }),
        version({
          version: "1.3.0",
          installState: { status: "installed" },
        }),
      ],
      managedOverrides: { pinnedVersion: "1.3.0", autoDownload: false },
    });

    const currentRow = screen.getByTestId("provider-pack-version-row-1.2.0");
    expect(
      within(currentRow).getByTestId("version-row-chip-current").textContent,
    ).toBe("Current");
    expect(
      within(currentRow).queryByTestId("version-row-chip-selected"),
    ).toBeNull();
    const chosenRow = screen.getByTestId("provider-pack-version-row-1.3.0");
    expect(
      within(chosenRow).getByTestId("version-row-chip-selected").textContent,
    ).toBe("Selected");
    expect(screen.getByTestId("provider-pack-use-latest")).toBeTruthy();
  });

  // The regression this exists for: a clear-pin refusal used to be reported
  // through a notice keyed by the PINNED VERSION and rendered inside
  // `VersionRow`, so it vanished whenever that version had no row - and then
  // through the update banner, which only mounts when an update is pending.
  // Both dropped the message in the case that matters most, and the user saw a
  // click that did nothing. `updateAvailable` is deliberately null here.
  it("shows a clear-pin refusal even with no update pending and no row for the pinned version", async () => {
    const user = userEvent.setup();
    mocks.useMutate.mockImplementation((_variables, options) => {
      options.onSuccess?.({
        result: {
          ok: false,
          code: "below-security-floor",
          detail: "operator detail that must not be the user sentence",
        },
      });
      options.onSettled?.();
    });

    renderPanel({
      hostId: "host-1",
      // 9.9.9 is pinned and is NOT in `available`, so no row can carry the
      // notice - the exact state a user clears a pin from.
      available: [
        version({
          version: "1.2.0",
          current: true,
          installState: { status: "installed" },
        }),
      ],
      managedOverrides: {
        pinnedVersion: "9.9.9",
        updateAvailable: null,
        autoDownload: false,
      },
    });

    await user.click(screen.getByTestId("provider-pack-use-latest"));

    const latestRow = screen.getByTestId("provider-pack-latest-row");
    const notice = screen.getByTestId("provider-pack-latest-notice");
    expect(latestRow.contains(notice)).toBe(true);
    // Mapped copy, not the raw host `detail` - operator strings are never the
    // primary sentence.
    expect(notice.textContent).toMatch(/security minimum/iu);
    expect(notice.textContent).not.toMatch(/operator detail/iu);
    expect(
      screen.queryByTestId("provider-pack-update-available-banner"),
    ).toBeNull();
  });

  it.each([
    { surface: "computer" as const },
    { surface: "environment" as const },
  ])(
    "renders a chosen version missing from available right after Latest with Selected and no actions ($surface page)",
    ({ surface }) => {
      const onSelectVersion = vi.fn();
      const baseProps = {
        client: null,
        hostId: "host-1",
        packId: "opencode",
        packDisplayName: "OpenCode CLI",
        managedVersions: managed(
          [
            version({
              version: "1.2.0",
              current: true,
              installState: { status: "installed" },
            }),
          ],
          {
            pinnedVersion: surface === "computer" ? "9.9.9" : null,
            autoDownload: false,
          },
        ),
        refusedVersions: [],
        runningMacos: null,
      };
      render(
        <ProviderPackVersionManagerPanel
          {...baseProps}
          environmentPin={
            surface === "computer"
              ? null
              : {
                  pinnedVersion: "9.9.9",
                  pending: null,
                  onSelectVersion,
                }
          }
        />,
      );

      const items = within(screen.getByRole("list")).getAllByRole("listitem");
      expect(items.map((el) => el.getAttribute("data-testid"))).toEqual([
        "provider-pack-latest-row",
        "provider-pack-version-row-9.9.9",
        "provider-pack-version-row-1.2.0",
      ]);

      const latestRow = screen.getByTestId("provider-pack-latest-row");
      expect(
        within(latestRow).getByTestId("provider-pack-use-latest"),
      ).toBeTruthy();
      expect(
        within(latestRow).queryByTestId("version-row-chip-selected"),
      ).toBeNull();

      const missingRow = screen.getByTestId("provider-pack-version-row-9.9.9");
      expect(within(missingRow).getByText("9.9.9")).toBeTruthy();
      expect(
        within(missingRow).getByTestId("version-row-chip-selected").textContent,
      ).toBe("Selected");
      expect(within(missingRow).queryAllByRole("button")).toHaveLength(0);
    },
  );

  it("composes uncertified + unverified without claiming still usable", () => {
    renderPanel({
      hostId: "host-1",
      available: [
        version({
          version: "1.1.0",
          certification: "uncertified",
          installState: { status: "unusable", reason: "unverified" },
        }),
      ],
      managedOverrides: null,
    });

    // Certification and install-state are independent axes. This row wears
    // the Unpublished chip (certification) AND states its install trouble
    // inline (install-state) — the two must not collapse into one claim.
    expect(screen.getByTestId("version-row-chip-unpublished").textContent).toBe(
      "Unpublished",
    );
    const trouble = screen.getByTestId("version-row-trouble");
    expect(trouble.textContent.toLowerCase()).toMatch(
      /not necessarily damaged/,
    );
    expect(trouble.textContent.toLowerCase()).not.toMatch(/still usable/);
  });

  it("offers Use on an installed non-current version even offline with no recommended row (D1 as revised 2026-08-12)", () => {
    // Formerly this failed closed on the missing baseline. The client no
    // longer does baseline math: the host refuses the signed ineligibilities
    // server-side, and those arrive as row certification - absent here, so
    // the installed retained version is honestly selectable.
    renderPanel({
      hostId: "host-1",
      available: [
        version({
          version: "3.0.0",
          current: true,
          recommended: false,
          installState: { status: "installed" },
        }),
        version({
          version: "1.0.0",
          recommended: false,
          installState: { status: "installed" },
        }),
      ],
      managedOverrides: null,
    });

    const useButton = screen.getByRole("button", {
      name: rowActionName("Use", "1.0.0"),
    });
    expect(useButton.hasAttribute("disabled")).toBe(false);
  });

  it("disables the update banner Download when the durable version has no row", () => {
    renderPanel({
      hostId: "host-1",
      available: [
        version({
          version: "1.0.0",
          current: true,
          installState: { status: "installed" },
        }),
      ],
      managedOverrides: {
        updateAvailable: { version: "9.9.9" },
      },
    });

    const download = screen.getByTestId("provider-pack-update-download");
    expect(download.hasAttribute("disabled")).toBe(true);
    const reason = screen.getByTestId(
      "provider-pack-update-banner-disabled-reason",
    );
    expect(reason.textContent.toLowerCase()).toMatch(
      /fetchable|reconnect|download/,
    );
  });

  it("renders yanked install refusal copy on the version row (not 'right now')", async () => {
    const user = userEvent.setup();
    mocks.installMutate.mockImplementation((_vars, options) => {
      options.onSuccess?.({
        result: {
          ok: false,
          code: "yanked",
          detail: null,
        },
      });
      options.onSettled?.();
    });

    renderPanel({
      hostId: "host-1",
      available: [
        version({
          version: "1.5.0",
          installState: { status: "absent" },
        }),
      ],
      managedOverrides: null,
    });

    await user.click(
      screen.getByRole("button", {
        name: rowActionName("Download", "1.5.0"),
      }),
    );
    const notice = screen.getByTestId("version-row-notice");
    expect(notice.textContent.toLowerCase()).toMatch(/withdrawn/);
    expect(notice.textContent.toLowerCase()).not.toMatch(/right now/);
  });

  it("orders release ahead of prereleases (SemVer, not localeCompare)", () => {
    renderPanel({
      hostId: "host-1",
      available: [
        version({ version: "1.0.0-rc.1", installState: { status: "absent" } }),
        version({
          version: "1.0.0-beta.11",
          installState: { status: "absent" },
        }),
        version({
          version: "1.0.0-beta.2",
          installState: { status: "absent" },
        }),
        version({ version: "1.0.0", installState: { status: "installed" } }),
      ],
      managedOverrides: null,
    });

    const rows = screen.getAllByTestId(/^provider-pack-version-row-/);
    const versions = rows.map((row) => row.getAttribute("data-version"));
    expect(versions).toEqual([
      "1.0.0",
      "1.0.0-rc.1",
      "1.0.0-beta.11",
      "1.0.0-beta.2",
    ]);
  });

  it.each([
    {
      code: "below-security-floor" as const,
      expectMatch: /security minimum/i,
      forbid: /withdrawn|right now/i,
    },
    {
      code: "host-ineligible" as const,
      expectMatch: /cannot run/i,
      forbid: /withdrawn|right now/i,
    },
    {
      code: "verification-failed" as const,
      expectMatch: /your choice was not saved$/u,
      forbid: /withdrawn/i,
    },
  ])(
    "renders Use refusal copy for $code without withdrawn/retry invitation",
    async ({ code, expectMatch, forbid }) => {
      const user = userEvent.setup();
      mocks.useMutate.mockImplementation((_vars, options) => {
        options.onSuccess?.({
          result: { ok: false, code, detail: null },
        });
        options.onSettled?.();
      });

      renderPanel({
        hostId: "host-1",
        available: [
          version({
            version: "1.0.0",
            recommended: true,
            current: true,
            installState: { status: "installed" },
          }),
          version({
            version: "1.5.0",
            recommended: false,
            installState: { status: "installed" },
          }),
        ],
        managedOverrides: null,
      });

      await user.click(
        screen.getByRole("button", { name: rowActionName("Use", "1.5.0") }),
      );
      const notice = screen.getByTestId("version-row-notice");
      expect(notice.textContent).toMatch(expectMatch);
      expect(notice.textContent).not.toMatch(forbid);
    },
  );

  it("arms delete on the first click and only removes on the confirming click", async () => {
    const user = userEvent.setup();
    renderPanel({
      hostId: "host-1",
      available: [
        version({ version: "1.5.0", installState: { status: "installed" } }),
      ],
      managedOverrides: null,
    });

    await user.click(
      screen.getByRole("button", { name: rowActionName("Delete", "1.5.0") }),
    );

    expect(mocks.removeMutate).not.toHaveBeenCalled();
    const confirm = screen.getByTestId("version-delete-confirm-1.5.0");
    expect(confirm).toBeTruthy();

    await user.click(confirm);

    expect(mocks.removeMutate).toHaveBeenCalledTimes(1);
    expect(mocks.removeMutate.mock.calls[0]?.[0]).toEqual({
      packId: "opencode",
      version: "1.5.0",
    });
  });

  it("keeps focus on the delete control across the arming swap, named by version", async () => {
    const user = userEvent.setup();
    renderPanel({
      hostId: "host-1",
      available: [
        version({ version: "1.5.0", installState: { status: "installed" } }),
        version({ version: "2.0.0", installState: { status: "installed" } }),
      ],
      managedOverrides: null,
    });

    // Keyboard activation, because that is the path that breaks: arming
    // unmounts the trash button, so without the mount-focus the second press
    // lands on <body> and the two-step flow is unreachable without a mouse.
    const trash = screen.getByRole("button", {
      name: rowActionName("Delete", "1.5.0"),
    });
    trash.focus();
    await user.keyboard("{Enter}");

    const confirm = screen.getByTestId("version-delete-confirm-1.5.0");
    expect(document.activeElement).toBe(confirm);
    expect(confirm.getAttribute("aria-label")).toBe("Confirm delete 1.5.0");

    await user.keyboard("{Enter}");

    expect(mocks.removeMutate).toHaveBeenCalledTimes(1);
    expect(mocks.removeMutate.mock.calls[0]?.[0]).toEqual({
      packId: "opencode",
      version: "1.5.0",
    });
  });

  it("disarms a delete when the settings scope follows to another host carrying the same version", async () => {
    // The panel is mounted unkeyed under a scope whose host can auto-follow
    // while the popover is open. If the arming were a bare version string it
    // would survive the move, and the new host's identical row would mount
    // already armed — one press from deleting on a machine nothing was armed
    // on. Same pack, same version, different host: must NOT be armed.
    const user = userEvent.setup();
    const rows = [
      version({ version: "1.5.0", installState: { status: "installed" } }),
    ];
    const view = render(
      <ProviderPackVersionManagerPanel
        environmentPin={null}
        refusedVersions={[]}
        runningMacos={null}
        hostId="host-1"
        client={null}
        packId="opencode"
        packDisplayName="opencode CLI"
        managedVersions={managed(rows, null)}
      />,
    );

    await user.click(
      screen.getByRole("button", { name: rowActionName("Delete", "1.5.0") }),
    );
    expect(screen.getByTestId("version-delete-confirm-1.5.0")).toBeTruthy();

    view.rerender(
      <ProviderPackVersionManagerPanel
        environmentPin={null}
        refusedVersions={[]}
        runningMacos={null}
        hostId="host-2"
        client={null}
        packId="opencode"
        packDisplayName="opencode CLI"
        managedVersions={managed(rows, null)}
      />,
    );

    expect(screen.queryByTestId("version-delete-confirm-1.5.0")).toBeNull();
    expect(
      screen.getByRole("button", { name: rowActionName("Delete", "1.5.0") }),
    ).toBeTruthy();
    expect(mocks.removeMutate).not.toHaveBeenCalled();
  });

  it("says why the CURRENT version is blocked, since its chip slot is taken by Current", () => {
    renderPanel({
      hostId: "host-1",
      available: [
        version({
          version: "1.5.0",
          current: true,
          certification: "yanked",
          installState: { status: "installed" },
        }),
      ],
      managedOverrides: null,
    });

    expect(screen.getByText("Current")).toBeTruthy();
    const trouble = screen.getByTestId("version-row-trouble");
    expect(trouble.textContent).toContain("Withdrawn");
  });

  it("disarms an armed delete when another row's action runs", async () => {
    const user = userEvent.setup();
    renderPanel({
      hostId: "host-1",
      available: [
        version({ version: "1.5.0", installState: { status: "installed" } }),
        version({ version: "2.0.0", installState: { status: "installed" } }),
      ],
      managedOverrides: null,
    });

    await user.click(
      screen.getByRole("button", { name: rowActionName("Delete", "1.5.0") }),
    );
    expect(screen.getByTestId("version-delete-confirm-1.5.0")).toBeTruthy();

    await user.click(
      screen.getByRole("button", { name: rowActionName("Use", "2.0.0") }),
    );

    expect(mocks.useMutate).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("version-delete-confirm-1.5.0")).toBeNull();
    // Back to its icon shape, not just "the confirm testid is gone".
    expect(
      screen.getByRole("button", { name: rowActionName("Delete", "1.5.0") }),
    ).toBeTruthy();
  });

  it("renders a disabled delete carrying its reason for a quarantined version (regression: used to render no delete control at all)", () => {
    renderPanel({
      hostId: "host-1",
      available: [
        version({
          version: "1.3.0",
          installState: { status: "unusable", reason: "quarantined" },
        }),
      ],
      managedOverrides: null,
    });

    const blocked = screen.getByTestId("delete-disabled-blocked");
    expect(blocked.hasAttribute("disabled")).toBe(true);
    expect(tooltipTextNear(blocked)).toMatch(/quarantine/iu);
  });

  it("renders no delete control at all for a version with nothing on disk", () => {
    renderPanel({
      hostId: "host-1",
      available: [
        version({ version: "1.6.0", installState: { status: "absent" } }),
      ],
      managedOverrides: null,
    });

    expect(screen.queryByTestId("delete-disabled-blocked")).toBeNull();
    expect(
      screen.queryByRole("button", { name: rowActionName("Delete", "1.6.0") }),
    ).toBeNull();
    expect(screen.queryByTestId("version-delete-confirm-1.6.0")).toBeNull();
  });

  it("renders no title and no on-disk footprint even with a non-null totalSizeBytes", () => {
    renderPanel({
      hostId: "host-1",
      available: [
        version({ version: "1.0.0", installState: { status: "installed" } }),
      ],
      managedOverrides: { totalSizeBytes: 123_000_000 },
    });

    const panel = screen.getByTestId("provider-pack-version-manager");
    expect(panel.textContent).not.toMatch(/· versions/u);
    expect(panel.textContent).not.toMatch(/on disk/iu);
  });

  it("still exposes the auto-download switch and toggles the policy", async () => {
    const user = userEvent.setup();
    renderPanel({
      hostId: "host-1",
      available: [
        version({ version: "1.0.0", installState: { status: "installed" } }),
      ],
      managedOverrides: { autoDownload: false },
    });

    const toggle = screen.getByRole("switch", {
      name: "Auto-download updates",
    });
    await user.click(toggle);

    expect(mocks.setPolicyMutate).toHaveBeenCalledTimes(1);
    expect(mocks.setPolicyMutate.mock.calls[0]?.[0]).toEqual({
      packId: "opencode",
      autoDownload: true,
      policy: { pinnedVersion: null, autoDownload: true },
    });
  });

  it("hides Check for updates when the host has the version manager but not the discovery RPC, and keeps the auto-download row's original full-width layout", () => {
    // The discriminating shape: all four PROVIDER_PACK_VERSION_MANAGER_CAPABILITY_METHODS
    // answer true (the panel itself renders), while providers.refreshPackDiscovery
    // answers false.
    mocks.defaultSupport = true;
    mocks.supportByMethodOverride.set(
      "host-1::providers.refreshPackDiscovery",
      false,
    );
    renderPanel({
      hostId: "host-1",
      available: [version({ version: "1.0.0" })],
      managedOverrides: null,
    });

    expect(screen.getByTestId("provider-pack-version-manager")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: CHECK_BUTTON_NAME }),
    ).toBeNull();
    // With the button absent the label must keep the band's ORIGINAL
    // layout — every host older than this release, for as long as it stays
    // older.
    //
    // `classList.contains` and not `className.toContain`: the latter is a
    // substring match, so it reads `max-w-full` as `w-full` and
    // `sm:justify-between` as `justify-between` — and this file already
    // carries `sm:justify-between` on other surfaces.
    const label = screen
      .getByRole("switch", { name: "Auto-download updates" })
      .closest("label");
    expect(label).not.toBeNull();
    expect(label?.classList.contains("w-full")).toBe(true);
    expect(label?.classList.contains("justify-between")).toBe(true);
    expect(label?.classList.contains("ml-auto")).toBe(false);
    // The row must be able to WRAP. Nothing in it can give width back — the
    // Button primitive is `shrink-0 whitespace-nowrap` and the label is
    // `shrink-0` — so without this the popover's `overflow-hidden` clips a
    // control on a narrow viewport instead of reflowing.
    expect(label?.parentElement?.classList.contains("flex-wrap")).toBe(true);
  });

  it("shows Check for updates when the host supports the discovery RPC, and clusters the auto-download row against the right edge", () => {
    // Discriminating in the opposite direction: `defaultDiscoverySupport`
    // starts this test FALSE, so the override below is what makes the button
    // appear — not an ambient default that already reads true.
    mocks.defaultSupport = true;
    mocks.defaultDiscoverySupport = false;
    mocks.supportByMethodOverride.set(
      "host-1::providers.refreshPackDiscovery",
      true,
    );
    renderPanel({
      hostId: "host-1",
      available: [version({ version: "1.0.0" })],
      managedOverrides: null,
    });

    expect(
      screen.getByRole("button", { name: CHECK_BUTTON_NAME }),
    ).toBeTruthy();
    // With the button present the label clusters right; the switch never
    // moves, only the label's text does.
    const label = screen
      .getByRole("switch", { name: "Auto-download updates" })
      .closest("label");
    expect(label).not.toBeNull();
    expect(label?.classList.contains("ml-auto")).toBe(true);
    // Token membership, not substring: `className.toContain("justify-between")`
    // would also match a `sm:justify-between` someone adds later.
    expect(label?.classList.contains("w-full")).toBe(false);
    expect(label?.classList.contains("justify-between")).toBe(false);
    // Right-edge clustering and wrapping are not alternatives: the row wraps
    // in BOTH branches, and this is the branch where it has two children to
    // fit rather than one.
    expect(label?.parentElement?.classList.contains("flex-wrap")).toBe(true);
  });

  it.each([
    {
      label: "pack",
      next: { hostId: "host-1", packId: "codex" },
    },
    {
      label: "host",
      next: { hostId: "host-2", packId: "opencode" },
    },
  ])(
    "drops a check result that lands after the panel changed $label",
    async ({ next }) => {
      const user = userEvent.setup();
      // A check is budgeted minutes because it can join the host's whole
      // discovery tick. Over that window this unkeyed panel can be re-pointed
      // at another pack, or auto-follow to another host, without remounting.
      const deliver: Array<
        (response: {
          readonly result: ProvidersRefreshPackDiscoveryResult;
        }) => void
      > = [];
      mocks.checkMutate.mockImplementation((_variables, options) => {
        if (options.onSuccess !== undefined) deliver.push(options.onSuccess);
      });

      const { rerender } = render(
        <ProviderPackVersionManagerPanel
          environmentPin={null}
          refusedVersions={[]}
          runningMacos={null}
          hostId="host-1"
          client={null}
          packId="opencode"
          packDisplayName="opencode CLI"
          managedVersions={managed([version({ version: "1.0.0" })], null)}
        />,
      );
      await user.click(screen.getByRole("button", { name: CHECK_BUTTON_NAME }));
      expect(deliver).toHaveLength(1);

      rerender(
        <ProviderPackVersionManagerPanel
          environmentPin={null}
          refusedVersions={[]}
          runningMacos={null}
          hostId={next.hostId}
          client={null}
          packId={next.packId}
          packDisplayName="another CLI"
          managedVersions={managed([version({ version: "1.0.0" })], null)}
        />,
      );

      // `unusable` on purpose: the loudest sentence on this surface, and the
      // one whose claim ("this pack's update knowledge was cleared") would be
      // flatly false about the pack now on screen.
      act(() => {
        deliver[0]?.({ result: { ok: true, outcome: "unusable" } });
      });

      expect(
        screen.queryByTestId("provider-pack-discovery-check-notice"),
      ).toBeNull();
      // And nothing is announced either — the stale result must not reach the
      // live region any more than the visible line.
      expect(screen.getByRole("status").textContent).toBe("");
    },
  );

  it("keeps the new pack's check button usable while the old pack's check is still in flight", async () => {
    const user = userEvent.setup();
    mocks.checkMutate.mockImplementation(() => {
      // Never settles: the request is still joined to the host's tick.
    });

    const { rerender } = render(
      <ProviderPackVersionManagerPanel
        environmentPin={null}
        refusedVersions={[]}
        runningMacos={null}
        hostId="host-1"
        client={null}
        packId="opencode"
        packDisplayName="opencode CLI"
        managedVersions={managed([version({ version: "1.0.0" })], null)}
      />,
    );
    await user.click(screen.getByRole("button", { name: CHECK_BUTTON_NAME }));

    // The mutation is shared by the panel, so its `isPending` says nothing
    // about WHICH pack asked. Only the identity captured at dispatch does.
    mocks.checkIsPending = true;
    rerender(
      <ProviderPackVersionManagerPanel
        environmentPin={null}
        refusedVersions={[]}
        runningMacos={null}
        hostId="host-1"
        client={null}
        packId="codex"
        packDisplayName="codex CLI"
        managedVersions={managed([version({ version: "1.0.0" })], null)}
      />,
    );

    expect(
      screen
        .getByRole("button", { name: CHECK_BUTTON_NAME })
        .hasAttribute("disabled"),
    ).toBe(false);
  });

  it("does not let a superseded check's settle re-enable the button of the check still running", async () => {
    const user = userEvent.setup();
    // READ THIS BEFORE JUDGING THE PIN. The sequence below - two live
    // dispatches, the first one settling second - is one production cannot
    // currently reach: `MutationObserver.mutate` keeps a SINGLE
    // `#mutateOptions` and `removeObserver`s the superseded mutation, so the
    // second press silently drops the first press's `onSettled` instead of
    // racing it. This mock does not model that, by design: it is a `vi.fn`
    // that hands every call's callbacks back to the test.
    //
    // So this pins the panel's own guard, not a live defect - it goes red on
    // deleting the `current === identity` comparison and green on restoring
    // it, both under the same @tanstack/query-core. That is deliberate: the
    // slot is the panel's, its correctness should not rest on a supersession
    // rule that lives in a dependency and is written down nowhere here, and
    // the ONE edit most likely to reintroduce the bug - simplifying the
    // functional update back to `setCheckInFlight(null)` - is exactly what
    // this catches. Do not delete it as unreachable without also deleting the
    // guard, and do not read it as evidence the race is live.
    const settles: Array<() => void> = [];
    mocks.checkMutate.mockImplementation((_variables, options) => {
      if (options.onSettled !== undefined) settles.push(options.onSettled);
    });

    const { rerender } = render(
      <ProviderPackVersionManagerPanel
        environmentPin={null}
        refusedVersions={[]}
        runningMacos={null}
        hostId="host-1"
        client={null}
        packId="opencode"
        packDisplayName="opencode CLI"
        managedVersions={managed([version({ version: "1.0.0" })], null)}
      />,
    );
    await user.click(screen.getByRole("button", { name: CHECK_BUTTON_NAME }));

    mocks.checkIsPending = true;
    rerender(
      <ProviderPackVersionManagerPanel
        environmentPin={null}
        refusedVersions={[]}
        runningMacos={null}
        hostId="host-1"
        client={null}
        packId="codex"
        packDisplayName="codex CLI"
        managedVersions={managed([version({ version: "1.0.0" })], null)}
      />,
    );
    await user.click(screen.getByRole("button", { name: CHECK_BUTTON_NAME }));
    expect(settles).toHaveLength(2);

    // The FIRST pack's request settles while the second pack's is still
    // running.
    act(() => {
      settles[0]?.();
    });

    // Still disabled: codex's own check has not settled. The spinner rides
    // the same `checkPending` this attribute is derived from, so there is one
    // value here to pin, not two.
    expect(
      screen
        .getByRole("button", { name: CHECK_BUTTON_NAME })
        .getAttribute("aria-disabled"),
    ).toBe("true");
  });

  it("disables the check button while another panel action is pending", () => {
    mocks.installIsPending = true;
    renderPanel({
      hostId: "host-1",
      available: [version({ version: "1.0.0" })],
      managedOverrides: null,
    });

    const checkButton = screen.getByRole("button", { name: CHECK_BUTTON_NAME });
    expect(checkButton.hasAttribute("disabled")).toBe(true);
  });

  it("keeps rows and the auto-download switch enabled while a check is pending, but disables the check button itself", async () => {
    // `isPending: false` on the rows/switch is also the DEFAULT, so that half
    // alone would be vacuous — asserting the check button IS `aria-disabled` in
    // the same render is what proves check.isPending was actually plumbed in
    // and deliberately excluded from `anyPending`.
    //
    // The check has to be DISPATCHED rather than just flagged pending: the
    // button disables on the identity captured at dispatch, so a bare
    // `isPending` with nothing in flight is not a state production can reach.
    const user = userEvent.setup();
    mocks.checkIsPending = true;
    mocks.checkMutate.mockImplementation(() => {
      // Never settles — still joined to the host's discovery tick.
    });
    renderPanel({
      hostId: "host-1",
      available: [
        version({ version: "1.5.0", installState: { status: "installed" } }),
      ],
      managedOverrides: { autoDownload: false },
    });
    await user.click(screen.getByRole("button", { name: CHECK_BUTTON_NAME }));

    const useButton = screen.getByRole("button", {
      name: rowActionName("Use", "1.5.0"),
    });
    expect(useButton.hasAttribute("disabled")).toBe(false);

    const toggle = screen.getByRole("switch", {
      name: "Auto-download updates",
    });
    expect(toggle.hasAttribute("disabled")).toBe(false);

    const checkButton = screen.getByRole("button", { name: CHECK_BUTTON_NAME });
    expect(checkButton.getAttribute("aria-disabled")).toBe("true");
  });

  it.each([
    {
      outcome: "moved" as const,
      expected: "Checked the registry.",
      expectedKind: "info" as const,
    },
    {
      outcome: "unchanged" as const,
      expected: "No changes found.",
      expectedKind: "info" as const,
    },
    {
      outcome: "unreachable" as const,
      expected: "Couldn't reach the registry. Try again later.",
      expectedKind: "error" as const,
    },
    {
      outcome: "unusable" as const,
      expected:
        "The registry's answer couldn't be trusted. This pack's update knowledge was cleared until the next successful check.",
      expectedKind: "error" as const,
    },
  ])(
    "renders the exact notice for the $outcome outcome",
    async ({ outcome, expected, expectedKind }) => {
      const user = userEvent.setup();
      mocks.checkMutate.mockImplementation((_variables, options) => {
        options.onSuccess?.({ result: { ok: true, outcome } });
      });
      renderPanel({
        hostId: "host-1",
        available: [version({ version: "1.0.0" })],
        managedOverrides: null,
      });

      // The live region is PERMANENTLY mounted and starts empty. That is the
      // whole contract: a region inserted together with its first content is
      // the case assistive tech most reliably misses.
      expect(screen.getByRole("status").textContent).toBe("");

      await user.click(screen.getByRole("button", { name: CHECK_BUTTON_NAME }));

      // What the panel actually sent, not just what happens after.
      expect(mocks.checkMutate.mock.calls[0]?.[0]).toEqual({
        packId: "opencode",
      });

      const notice = screen.getByTestId("provider-pack-discovery-check-notice");
      expect(notice.textContent).toBe(expected);
      // `kind` decides the visible class; a version that always answers
      // "info" would pass every case above while the two failure sentences
      // render in muted grey.
      expect(notice.className).toContain(
        expectedKind === "error" ? "text-destructive" : "text-muted-foreground",
      );

      // The announcement itself. Without this the live region can be deleted
      // outright and every assertion above still passes, leaving the notice
      // invisible to assistive tech.
      //
      // `getByRole("status")` is unambiguous here BY CONSTRUCTION, and the
      // singular query is doing double duty: the visible notice is
      // `aria-hidden`, so it is not in the accessibility tree, the panel's
      // only other `role="status"` lives in the `!methodSupport` early return,
      // which never renders alongside the footer, and `renderPanel` mounts the
      // panel bare (no toaster, no portal host) so nothing outside it
      // contributes. `getByRole` THROWS on more than one match, so the same
      // line also pins "exactly one status-role node" - re-adding
      // `role="status"` to the visible notice fails here. Keep it singular;
      // `getAllByRole(...)[0]` would silently drop that half.
      const live = screen.getByRole("status");
      expect(live.getAttribute("aria-live")).toBe("polite");
      expect(live.classList.contains("sr-only")).toBe(true);
      expect(live.textContent).toBe(expected);
      expect(notice.getAttribute("aria-hidden")).toBe("true");
    },
  );

  it.each([
    {
      code: "discovery-unavailable" as const,
      expected: "Update checks aren't available on this host right now.",
    },
    {
      code: "pack-disabled" as const,
      expected: "Enable this provider to check for updates.",
    },
  ])("renders the $code refusal inline", async ({ code, expected }) => {
    const user = userEvent.setup();
    mocks.checkMutate.mockImplementation((_variables, options) => {
      options.onSuccess?.({ result: { ok: false, code, detail: null } });
    });
    renderPanel({
      hostId: "host-1",
      available: [version({ version: "1.0.0" })],
      managedOverrides: null,
    });

    // Permanent mount, empty before the click - asserted here as well as in
    // the outcome table so each table pins the contract on its own: the
    // post-click query below would find a conditionally mounted region too.
    expect(screen.getByRole("status").textContent).toBe("");

    await user.click(screen.getByRole("button", { name: CHECK_BUTTON_NAME }));

    const notice = screen.getByTestId("provider-pack-discovery-check-notice");
    expect(notice.textContent).toBe(expected);
    // Both refusals are hard policy, never "info".
    expect(notice.className).toContain("text-destructive");
    // A refusal is announced on the same terms as an outcome — see the
    // outcome table above for why one `getByRole("status")` match is also the
    // no-double-announcement pin.
    const live = screen.getByRole("status");
    expect(live.getAttribute("aria-live")).toBe("polite");
    expect(live.classList.contains("sr-only")).toBe(true);
    expect(live.textContent).toBe(expected);
    expect(notice.getAttribute("aria-hidden")).toBe("true");
  });

  it("clears the check notice when another panel action starts", async () => {
    const user = userEvent.setup();
    mocks.checkMutate.mockImplementation((_variables, options) => {
      options.onSuccess?.({ result: { ok: true, outcome: "unchanged" } });
    });
    renderPanel({
      hostId: "host-1",
      available: [
        version({ version: "1.5.0", installState: { status: "installed" } }),
      ],
      managedOverrides: { autoDownload: false },
    });

    await user.click(screen.getByRole("button", { name: CHECK_BUTTON_NAME }));
    expect(
      screen.getByTestId("provider-pack-discovery-check-notice").textContent,
    ).toBe("No changes found.");

    await user.click(
      screen.getByRole("switch", { name: "Auto-download updates" }),
    );

    expect(
      screen.queryByTestId("provider-pack-discovery-check-notice"),
    ).toBeNull();
  });
});

/**
 * The list is a list. Everything a version says about itself beyond "here I
 * am, here is my one state, here is the button" lives in its hover card.
 *
 * Reported from the running app: the dropdown carried version + three badges +
 * a meta line repeating two of them + a Delete, per row.
 */
describe("ProviderPackVersionManagerPanel: row density", () => {
  // This file's other `afterEach(cleanup)` is scoped INSIDE its describe, so a
  // new top-level block gets none and every render accumulates in the same
  // document - which surfaces as "Found multiple elements", not as a leak.
  afterEach(cleanup);

  it("keeps a plain published version down to its number and its button", () => {
    // Nothing to say ⇒ no chip, and no details trigger at all: an affordance
    // that opens an empty card is worse than no affordance.
    renderPanel({
      hostId: "host-1",
      available: [
        version({
          version: "1.2.0",
          recommended: false,
          current: false,
          sizeBytes: null,
          installState: { status: "absent" },
        }),
      ],
      managedOverrides: null,
    });

    const row = screen.getByTestId("provider-pack-version-row-1.2.0");
    expect(row.textContent).toBe("1.2.0");
    // The row action column is icon-only now; the bare number must not read
    // as "no button" — the download control still has to be there.
    expect(
      screen.getByRole("button", { name: rowActionName("Download", "1.2.0") }),
    ).toBeTruthy();
  });

  it("gives a yanked row its blocking chip, outranking Recommended", () => {
    // A version you cannot use outranks one we suggest.
    renderPanel({
      hostId: "host-1",
      available: [
        version({
          version: "1.2.0",
          recommended: true,
          certification: "yanked",
          installState: { status: "installed" },
        }),
      ],
      managedOverrides: null,
    });

    expect(screen.getByTestId("version-row-chip-blocked").textContent).toBe(
      "Withdrawn",
    );
    expect(screen.queryByTestId("version-row-chip-recommended")).toBeNull();
  });

  it("gives a non-current uncertified version its Unpublished chip, outranking Recommended", () => {
    // `uncertified` used to earn no chip at all (informational, stays
    // installed and usable). It earns one now: it is the one state that
    // decides whether a delete can be undone, which outranks a mere
    // suggestion.
    renderPanel({
      hostId: "host-1",
      available: [
        version({
          version: "1.1.0",
          recommended: true,
          certification: "uncertified",
          installState: { status: "installed" },
        }),
      ],
      managedOverrides: null,
    });

    expect(screen.getByTestId("version-row-chip-unpublished").textContent).toBe(
      "Unpublished",
    );
    expect(screen.queryByTestId("version-row-chip-recommended")).toBeNull();
  });

  it("suppresses the Unpublished chip on the current row (states Current instead)", () => {
    // THE REPORTED ROW. On a current row the reversibility question the
    // Unpublished chip exists to flag does not apply — delete is already
    // disabled for the current version — so the chip goes unsaid.
    renderPanel({
      hostId: "host-1",
      available: [
        version({
          version: "0.147.0",
          recommended: true,
          current: true,
          certification: "uncertified",
          installState: { status: "installed" },
        }),
      ],
      managedOverrides: null,
    });

    expect(screen.getByTestId("version-row-chip-current").textContent).toBe(
      "Current",
    );
    expect(screen.queryByTestId("version-row-chip-unpublished")).toBeNull();
    expect(screen.queryByTestId("version-row-chip-recommended")).toBeNull();
  });
});

describe("<ProviderPackVersionManagerPanel /> macOS-ineligible versions", () => {
  afterEach(() => {
    cleanup();
    mocks.useMutate.mockReset();
  });

  function renderWithRefusals(
    refusedVersions: readonly {
      readonly version: string;
      readonly requiredMacos: string;
    }[],
  ): void {
    render(
      <ProviderPackVersionManagerPanel
        environmentPin={null}
        hostId="host-1"
        client={null}
        packId="antigravity"
        packDisplayName="Antigravity CLI"
        managedVersions={managed(
          [
            version({
              version: "1.0.0",
              current: true,
              installState: { status: "installed" },
            }),
            version({
              version: "2.0.0",
              installState: { status: "installed" },
            }),
            version({
              version: "3.0.0",
              installState: { status: "installed" },
            }),
          ],
          null,
        )}
        refusedVersions={refusedVersions}
        runningMacos="14.2"
      />,
    );
  }

  it("shows the typed sentence on the row for the first refusal, before any refetch, and never the detail", async () => {
    const user = userEvent.setup();
    mocks.useMutate.mockImplementation((_variables, options) => {
      options.onSuccess?.({
        result: {
          ok: false,
          code: "macos-ineligible",
          requiredMacos: "15.0",
          runningMacos: "14.2",
          detail: "operator detail that must not be the user sentence",
        },
      });
      options.onSettled?.();
    });
    renderWithRefusals([]);

    await user.click(
      screen.getByRole("button", { name: rowActionName("Use", "2.0.0") }),
    );

    const notice = screen.getByTestId("version-row-notice");
    expect(notice.textContent).toBe(
      "Needs macOS 15.0 or later. This Mac runs macOS 14.2.",
    );
    expect(screen.queryByText(/operator detail/iu)).toBeNull();
    expect(screen.queryByText(/could not verify/iu)).toBeNull();
  });

  it("disables each refused version with its own floor, never the table floor", () => {
    renderWithRefusals([
      { version: "2.0.0", requiredMacos: "15.0" },
      { version: "3.0.0", requiredMacos: "16.0" },
    ]);

    const rowTwo = screen.getByTestId("provider-pack-version-row-2.0.0");
    const rowThree = screen.getByTestId("provider-pack-version-row-3.0.0");
    expect(rowTwo.textContent).toContain("Needs macOS 15.0");
    expect(rowTwo.textContent).not.toContain("16.0");
    expect(rowThree.textContent).toContain("Needs macOS 16.0");
    expect(rowThree.textContent).not.toContain("14.0");
    for (const label of ["2.0.0", "3.0.0"]) {
      const use = screen.getByRole("button", {
        name: rowActionName("Use", label),
      });
      expect(use.hasAttribute("disabled")).toBe(true);
    }
  });

  it("leaves versions the host did not refuse usable", () => {
    renderWithRefusals([{ version: "3.0.0", requiredMacos: "16.0" }]);
    const use = screen.getByRole("button", {
      name: rowActionName("Use", "2.0.0"),
    });
    expect(use.hasAttribute("disabled")).toBe(false);
    expect(
      screen.getByTestId("provider-pack-version-row-2.0.0").textContent,
    ).not.toContain("Needs macOS");
  });

  function panelElement(args: {
    readonly hostId: string;
    readonly runningMacos: string | null;
    readonly refusedVersions: readonly {
      readonly version: string;
      readonly requiredMacos: string;
    }[];
  }): ReactElement {
    return (
      <ProviderPackVersionManagerPanel
        environmentPin={null}
        hostId={args.hostId}
        client={null}
        packId="antigravity"
        packDisplayName="Antigravity CLI"
        managedVersions={managed(
          [
            version({
              version: "1.0.0",
              current: true,
              installState: { status: "installed" },
            }),
            version({
              version: "2.0.0",
              installState: { status: "installed" },
            }),
          ],
          null,
        )}
        refusedVersions={args.refusedVersions}
        runningMacos={args.runningMacos}
      />
    );
  }

  const NOTICE_13_6 = "Needs macOS 15.0 or later. This Mac runs macOS 13.6.";

  it("names its own floor on a 13.6 Mac, and a later refusedVersions row disables it without rewriting the sentence", async () => {
    const user = userEvent.setup();
    mocks.useMutate.mockImplementation((_variables, options) => {
      options.onSuccess?.({
        result: {
          ok: false,
          code: "macos-ineligible",
          requiredMacos: "15.0",
          runningMacos: "13.6",
        },
      });
      options.onSettled?.();
    });
    const rendered = render(
      panelElement({
        hostId: "host-1",
        runningMacos: "13.6",
        refusedVersions: [],
      }),
    );

    await user.click(
      screen.getByRole("button", { name: rowActionName("Use", "2.0.0") }),
    );
    expect(screen.getByTestId("version-row-notice").textContent).toBe(
      NOTICE_13_6,
    );
    expect(
      screen
        .getByRole("button", { name: rowActionName("Use", "2.0.0") })
        .hasAttribute("disabled"),
    ).toBe(false);

    // The refetch lands: the row now comes from the host's own list.
    rendered.rerender(
      panelElement({
        hostId: "host-1",
        runningMacos: "13.6",
        refusedVersions: [{ version: "2.0.0", requiredMacos: "15.0" }],
      }),
    );

    expect(
      screen
        .getByRole("button", { name: rowActionName("Use", "2.0.0") })
        .hasAttribute("disabled"),
    ).toBe(true);
    const rowText = screen.getByTestId(
      "provider-pack-version-row-2.0.0",
    ).textContent;
    expect(rowText).toContain("Needs macOS 15.0");
    expect(rowText).not.toContain("14.0");
    // The first-refusal string was not rewritten by the new state.
    expect(screen.getByTestId("version-row-notice").textContent).toBe(
      NOTICE_13_6,
    );
  });

  it("drops a refusal that resolves after the panel moved to another host", async () => {
    const user = userEvent.setup();
    let late: UseMutateOptions | null = null;
    mocks.useMutate.mockImplementation((_variables, options) => {
      late = options;
    });
    const rendered = render(
      panelElement({
        hostId: "host-1",
        runningMacos: "14.2",
        refusedVersions: [],
      }),
    );

    await user.click(
      screen.getByRole("button", { name: rowActionName("Use", "2.0.0") }),
    );
    // Same pack, other host, while the request to host-1 is still in flight.
    rendered.rerender(
      panelElement({
        hostId: "host-2",
        runningMacos: "14.2",
        refusedVersions: [],
      }),
    );
    const options = late as UseMutateOptions | null;
    if (options === null) throw new Error("Expected a pending use request.");
    act(() => {
      options.onSuccess?.({
        result: {
          ok: false,
          code: "macos-ineligible",
          requiredMacos: "15.0",
          runningMacos: "14.2",
        },
      });
      options.onSettled?.();
    });

    expect(screen.queryByTestId("version-row-notice")).toBeNull();
    expect(screen.queryByText(/Needs macOS/u)).toBeNull();
  });

  describe("update banner for a version the host refused for this macOS", () => {
    afterEach(() => {
      mocks.installMutate.mockReset();
    });

    function renderUpdateOffer(
      refusedVersions: readonly {
        readonly version: string;
        readonly requiredMacos: string;
      }[],
    ): void {
      render(
        <ProviderPackVersionManagerPanel
          environmentPin={null}
          hostId="host-1"
          client={null}
          packId="antigravity"
          packDisplayName="Antigravity CLI"
          managedVersions={managed(
            [
              version({
                version: "1.0.0",
                current: true,
                installState: { status: "installed" },
              }),
              // Eligible and absent: nothing but the OS refusal stops it.
              version({
                version: "2.0.0",
                installState: { status: "absent" },
              }),
            ],
            { updateAvailable: { version: "2.0.0" } },
          )}
          refusedVersions={refusedVersions}
          runningMacos="14.2"
        />,
      );
    }

    it("disables the banner and row Download with the version's own floor and dispatches no install", async () => {
      const user = userEvent.setup();
      renderUpdateOffer([{ version: "2.0.0", requiredMacos: "15.0" }]);

      const bannerDownload = screen.getByTestId(
        "provider-pack-update-download",
      );
      const rowDownload = screen.getByRole("button", {
        name: rowActionName("Download", "2.0.0"),
      });
      expect(bannerDownload.hasAttribute("disabled")).toBe(true);
      expect(rowDownload.hasAttribute("disabled")).toBe(true);
      expect(
        screen.getByTestId("provider-pack-update-banner-disabled-reason")
          .textContent,
      ).toBe("Needs macOS 15.0 or later. This Mac runs macOS 14.2.");

      await user.click(bannerDownload);
      await user.click(rowDownload);
      expect(mocks.installMutate).not.toHaveBeenCalled();
    });

    it.each([
      { name: "no refusal reported (older host)", refused: [] },
      {
        name: "a refusal for a different version",
        refused: [{ version: "3.0.0", requiredMacos: "16.0" }],
      },
    ])("still downloads from the banner with $name", async ({ refused }) => {
      const user = userEvent.setup();
      renderUpdateOffer(refused);

      const bannerDownload = screen.getByTestId(
        "provider-pack-update-download",
      );
      expect(bannerDownload.hasAttribute("disabled")).toBe(false);
      expect(
        screen.queryByTestId("provider-pack-update-banner-disabled-reason"),
      ).toBeNull();

      await user.click(bannerDownload);
      expect(mocks.installMutate).toHaveBeenCalledTimes(1);
      expect(mocks.installMutate.mock.calls[0]?.[0]).toEqual({
        packId: "antigravity",
        version: "2.0.0",
      });
    });
  });

  describe("read-only viewer on a team environment", () => {
    it("shows versions and active pin while disabling all write controls", async () => {
      const user = userEvent.setup();
      render(
        <ConfigurationSourceContext.Provider
          value={{
            kind: "pool",
            configuration: "team",
            environmentId: "env-team",
            roomId: "room-team",
            providerHandle: null,
            effectiveRole: "viewer",
          }}
        >
          <ProviderPackVersionManagerPanel
            environmentPin={null}
            hostId="host-a"
            client={null}
            packId="claude"
            packDisplayName="claude CLI"
            managedVersions={managed(
              [
                version({
                  version: "2.1.0",
                  current: true,
                  installState: { status: "installed" },
                }),
                version({
                  version: "2.0.0",
                  current: false,
                  installState: { status: "installed" },
                }),
                version({
                  version: "2.2.0",
                  current: false,
                  installState: { status: "absent" },
                }),
              ],
              {
                pinnedVersion: "2.1.0",
                autoDownload: true,
                updateAvailable: { version: "2.2.0" },
              },
            )}
            refusedVersions={[]}
            runningMacos={null}
          />
        </ConfigurationSourceContext.Provider>,
      );

      expect(screen.getByTestId("provider-pack-latest-row")).toBeTruthy();
      const clearPin = screen.getByTestId("provider-pack-use-latest");
      const bannerDownload = screen.getByTestId(
        "provider-pack-update-download",
      );
      const useBtn = screen.getByRole("button", {
        name: rowActionName("Use", "2.0.0"),
      });
      const deleteBtn = screen.getByRole("button", {
        name: rowActionName("Delete", "2.0.0"),
      });
      const downloadBtn = screen.getByRole("button", {
        name: rowActionName("Download", "2.2.0"),
      });
      const checkBtn = screen.getByTestId("provider-pack-discovery-check");
      const autoDownloadSwitch = screen.getByRole("switch", {
        name: "Auto-download updates",
      });

      for (const control of [
        clearPin,
        bannerDownload,
        useBtn,
        deleteBtn,
        downloadBtn,
        checkBtn,
        autoDownloadSwitch,
      ]) {
        expect(control.hasAttribute("disabled")).toBe(true);
      }

      await user.click(clearPin);
      await user.click(bannerDownload);
      await user.click(useBtn);
      await user.click(deleteBtn);
      await user.click(downloadBtn);
      await user.click(checkBtn);
      await user.click(autoDownloadSwitch);
      expect(mocks.useMutate).not.toHaveBeenCalled();
      expect(mocks.installMutate).not.toHaveBeenCalled();
      expect(mocks.removeMutate).not.toHaveBeenCalled();
      expect(mocks.setPolicyMutate).not.toHaveBeenCalled();
      expect(mocks.checkMutate).not.toHaveBeenCalled();
    });
  });

  describe("environment pin mode with explicit client", () => {
    afterEach(() => {
      mocks.checkMutate.mockReset();
    });

    it("shows Check for updates routed through props.client, renders banner and row Use buttons, and runs without HostRuntimeProvider", async () => {
      const user = userEvent.setup();
      const fixture: OverviewHostFixture = buildOverviewHostFixture({
        hostId: "host-a",
        isLocalMachine: false,
      });
      const onSelectVersion = vi.fn();

      render(
        <ConfigurationSourceContext.Provider
          value={{
            kind: "pool",
            configuration: "personal",
            environmentId: "env-personal",
            roomId: "room-personal",
            providerHandle: null,
            effectiveRole: "owner",
          }}
        >
          <ProviderPackVersionManagerPanel
            hostId="host-a"
            client={fixture.client}
            packId="claude"
            packDisplayName="Claude Code CLI"
            managedVersions={managed(
              [
                version({
                  version: "2.1.0",
                  current: true,
                  installState: { status: "installed" },
                }),
                version({
                  version: "2.2.0",
                  installState: { status: "absent" },
                }),
              ],
              {
                pinnedVersion: "2.1.0",
                updateAvailable: { version: "2.2.0" },
              },
            )}
            refusedVersions={[]}
            runningMacos={null}
            environmentPin={{
              pinnedVersion: "2.1.0",
              pending: null,
              onSelectVersion,
            }}
          />
        </ConfigurationSourceContext.Provider>,
      );

      expect(mocks.lastCheckClient).toBe(fixture.client);

      const bannerUse = screen.getByTestId("provider-pack-update-download");
      expect(bannerUse.textContent).toBe("Use");
      await user.click(bannerUse);
      expect(onSelectVersion).toHaveBeenCalledWith("2.2.0");

      const rowUse = screen.getByRole("button", {
        name: rowActionName("Use", "2.2.0"),
      });
      expect(rowUse.textContent).toBe("Use");
      await user.click(rowUse);
      expect(onSelectVersion).toHaveBeenCalledWith("2.2.0");

      const checkButton = screen.getByTestId("provider-pack-discovery-check");
      expect(checkButton.textContent).toBe("Check for updates");
      await user.click(checkButton);
      expect(mocks.checkMutate).toHaveBeenCalledWith(
        { packId: "claude" },
        expect.any(Object),
      );
    });

    it("fails closed when updateAvailable.version is absent from available versions in environment pin mode", async () => {
      const user = userEvent.setup();
      const onSelectVersion = vi.fn();
      render(
        <ProviderPackVersionManagerPanel
          hostId="host-a"
          client={null}
          packId="claude"
          packDisplayName="Claude Code CLI"
          managedVersions={managed(
            [
              version({
                version: "2.1.0",
                current: true,
                installState: { status: "installed" },
              }),
            ],
            {
              pinnedVersion: "2.1.0",
              updateAvailable: { version: "2.3.0" },
            },
          )}
          refusedVersions={[]}
          runningMacos={null}
          environmentPin={{
            pinnedVersion: "2.1.0",
            pending: null,
            onSelectVersion,
          }}
        />,
      );

      const bannerUse = screen.getByTestId("provider-pack-update-download");
      expect(bannerUse.textContent).toBe("Use");
      expect(bannerUse.hasAttribute("disabled")).toBe(true);
      expect(
        screen.getByTestId("provider-pack-update-banner-disabled-reason")
          .textContent,
      ).toBe(
        "Can't confirm this version is fetchable — reconnect to check updates",
      );

      await user.click(bannerUse);
      expect(onSelectVersion).not.toHaveBeenCalled();
    });

    it.each([
      {
        certification: "yanked" as const,
        reason: "Withdrawn by publisher",
      },
      {
        certification: "below-security-floor" as const,
        reason: "Below the publisher's security minimum",
      },
      {
        certification: "host-ineligible" as const,
        reason: "This Traycer release cannot drive this version",
      },
      {
        certification: "uncertified" as const,
        reason: "No longer published · remains on disk",
      },
    ])(
      "disables banner Use when updateAvailable.version is $certification in environment pin mode",
      async ({ certification, reason }) => {
        const user = userEvent.setup();
        const onSelectVersion = vi.fn();
        render(
          <ProviderPackVersionManagerPanel
            hostId="host-a"
            client={null}
            packId="claude"
            packDisplayName="Claude Code CLI"
            managedVersions={managed(
              [
                version({
                  version: "2.1.0",
                  current: true,
                  installState: { status: "installed" },
                }),
                version({
                  version: "2.2.0",
                  certification,
                  installState: { status: "absent" },
                }),
              ],
              {
                pinnedVersion: "2.1.0",
                updateAvailable: { version: "2.2.0" },
              },
            )}
            refusedVersions={[]}
            runningMacos={null}
            environmentPin={{
              pinnedVersion: "2.1.0",
              pending: null,
              onSelectVersion,
            }}
          />,
        );

        const bannerUse = screen.getByTestId("provider-pack-update-download");
        expect(bannerUse.textContent).toBe("Use");
        expect(bannerUse.hasAttribute("disabled")).toBe(true);
        expect(
          screen.getByTestId("provider-pack-update-banner-disabled-reason")
            .textContent,
        ).toBe(reason);
        expect(
          screen
            .getByRole("button", { name: rowActionName("Use", "2.2.0") })
            .hasAttribute("disabled"),
        ).toBe(true);

        await user.click(bannerUse);
        expect(onSelectVersion).not.toHaveBeenCalled();
      },
    );
  });
});

describe("bulk provider version deletion", () => {
  const noMacosRefusals: ProviderMacosRequirement["refusedVersions"] = [];

  afterEach(() => {
    cleanup();
    mocks.removeMutateAsync.mockReset();
    mocks.listRefetch.mockReset();
    mocks.targetPlatform = "darwin";
    mocks.readiness = {
      hostId: "host-1",
      requestContextUserId: "test",
      canExecute: true,
      isReady: true,
      hasRpcEndpoint: true,
    };
  });

  type BulkOptions = {
    readonly packId: string;
    readonly available: readonly ProviderPackVersion[];
    readonly platform: string;
    readonly macos: ProviderMacosRequirement["refusedVersions"];
    readonly pinnedVersion: string | null;
  };
  const emptyBulkOptions: Pick<BulkOptions, "macos" | "pinnedVersion"> = {
    macos: noMacosRefusals,
    pinnedVersion: null,
  };

  function renderBulk(options: BulkOptions) {
    const { packId, available, platform, macos, pinnedVersion } = options;
    mocks.targetPlatform = platform;
    mocks.removeMutateAsync.mockResolvedValue({ result: { ok: true } });
    const current = managed(available, { pinnedVersion });
    mocks.listRefetch.mockResolvedValue({
      isSuccess: true,
      fetchStatus: "idle",
      data: { providers: [{ packId, managedVersions: current }] },
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const rendered = render(
      <QueryClientProvider client={queryClient}>
        <ProviderPackVersionManagerPanel
          hostId="host-1"
          client={null}
          packId={packId}
          packDisplayName={packId}
          managedVersions={current}
          refusedVersions={macos}
          runningMacos={null}
          environmentPin={null}
        />
      </QueryClientProvider>,
    );
    return { ...rendered, queryClient };
  }

  const twoOldAndCurrent = [
    version({ version: "1.0.0" }),
    version({ version: "2.0.0" }),
    version({ version: "3.0.0", current: true }),
  ];
  const threeOldAndCurrent = [
    version({ version: "1.0.0" }),
    version({ version: "1.5.0" }),
    version({ version: "2.0.0" }),
    version({ version: "3.0.0", current: true }),
  ];

  async function chooseTwo(user: UserEvent): Promise<void> {
    await user.click(screen.getByRole("button", { name: "Select versions" }));
    await user.click(screen.getByRole("checkbox", { name: "Select 1.0.0" }));
    await user.click(screen.getByRole("checkbox", { name: "Select 2.0.0" }));
  }

  it("starts unchecked, requires two ticks, and offers Claude and Codex selection", async () => {
    const user = userEvent.setup();
    for (const packId of ["claude", "codex"]) {
      renderBulk({
        packId,
        available: threeOldAndCurrent,
        platform: "darwin",
        ...emptyBulkOptions,
      });
      await user.click(screen.getByRole("button", { name: "Select versions" }));
      expect(
        screen
          .getAllByRole("checkbox")
          .map((box) => box.getAttribute("aria-label")),
      ).toEqual(["Select 2.0.0", "Select 1.5.0", "Select 1.0.0"]);
      expect(
        screen.queryByRole("button", { name: /Delete .* versions\?/ }),
      ).toBeNull();
      await user.click(screen.getByRole("checkbox", { name: "Select 1.0.0" }));
      expect(
        screen.queryByRole("button", { name: /Delete .* versions\?/ }),
      ).toBeNull();
      await user.click(screen.getByRole("checkbox", { name: "Select 2.0.0" }));
      expect(
        screen.getByRole("button", { name: /Delete .* versions\?/ }),
      ).toBeTruthy();
      await user.click(screen.getByRole("checkbox", { name: "Select 1.5.0" }));
      expect(
        screen.getByRole("button", { name: "Delete 3 versions?" }),
      ).toBeTruthy();
      await user.click(screen.getByRole("checkbox", { name: "Select 1.5.0" }));
      expect(
        screen.getByRole("button", { name: "Delete 2 versions?" }),
      ).toBeTruthy();
      await user.click(screen.getByRole("checkbox", { name: "Select 2.0.0" }));
      expect(
        screen.queryByRole("button", { name: /Delete \d+ versions?\?/ }),
      ).toBeNull();
      await user.click(screen.getByRole("button", { name: "Select versions" }));
      expect(screen.queryByRole("checkbox", { checked: true })).toBeNull();
      await user.click(screen.getByRole("button", { name: "Select versions" }));
      expect(
        screen
          .getAllByRole("checkbox")
          .every((box) => box.getAttribute("aria-checked") === "false"),
      ).toBe(true);
      cleanup();
    }
  });

  it("requires two eligible old versions and excludes selected, current, uncertified, refused, condemned and quarantined copies", async () => {
    const user = userEvent.setup();
    renderBulk({
      packId: "claude",
      available: twoOldAndCurrent.slice(1),
      platform: "darwin",
      ...emptyBulkOptions,
    });
    expect(
      screen.queryByRole("button", { name: "Select versions" }),
    ).toBeNull();
    cleanup();
    renderBulk({
      packId: "claude",
      platform: "darwin",
      available: [
        version({ version: "1.0.0" }),
        version({ version: "1.1.0", certification: "uncertified" }),
        version({ version: "1.2.0", current: true }),
        version({
          version: "1.3.0",
          installState: { status: "unusable", reason: "condemned" },
        }),
        version({
          version: "1.4.0",
          installState: { status: "unusable", reason: "quarantined" },
        }),
        version({ version: "1.5.0" }),
        version({ version: "1.6.0", certification: "yanked" }),
        version({ version: "1.7.0" }),
        version({ version: "1.8.0" }),
      ],
      macos: [{ version: "1.5.0", requiredMacos: "15.0" }],
      pinnedVersion: "1.8.0",
    });
    await user.click(screen.getByRole("button", { name: "Select versions" }));
    expect(
      screen
        .getAllByRole("checkbox")
        .map((box) => box.getAttribute("aria-label")),
    ).toEqual(["Select 1.7.0", "Select 1.0.0"]);
    expect(
      screen.getByRole("button", { name: rowActionName("Delete", "1.1.0") }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: rowActionName("Delete", "1.5.0") }),
    ).toBeTruthy();
  });

  it("offers Qwen only for a Windows target and no bulk control for other packs", () => {
    renderBulk({
      packId: "qwen",
      available: twoOldAndCurrent,
      platform: "win32",
      ...emptyBulkOptions,
    });
    expect(
      screen.getByRole("button", { name: "Select versions" }),
    ).toBeTruthy();
    cleanup();
    renderBulk({
      packId: "qwen",
      available: twoOldAndCurrent,
      platform: "darwin",
      ...emptyBulkOptions,
    });
    expect(
      screen.queryByRole("button", { name: "Select versions" }),
    ).toBeNull();
    cleanup();
    renderBulk({
      packId: "opencode",
      available: twoOldAndCurrent,
      platform: "win32",
      ...emptyBulkOptions,
    });
    expect(
      screen.queryByRole("button", { name: "Select versions" }),
    ).toBeNull();
  });

  it("removes bulk selection when the same panel switches to an environment pin", () => {
    const onSelectVersion = vi.fn();
    const current = managed(twoOldAndCurrent, null);
    const view = render(
      <ProviderPackVersionManagerPanel
        hostId="host-1"
        client={null}
        packId="claude"
        packDisplayName="claude"
        managedVersions={current}
        refusedVersions={[]}
        runningMacos={null}
        environmentPin={null}
      />,
    );
    expect(
      screen.getByRole("button", { name: "Select versions" }),
    ).toBeTruthy();
    view.rerender(
      <ProviderPackVersionManagerPanel
        hostId="host-1"
        client={null}
        packId="claude"
        packDisplayName="claude"
        managedVersions={current}
        refusedVersions={[]}
        runningMacos={null}
        environmentPin={{ pinnedVersion: null, pending: null, onSelectVersion }}
      />,
    );
    expect(
      screen.queryByRole("button", { name: "Select versions" }),
    ).toBeNull();
  });

  it("continues from a middle refusal to the final selected version", async () => {
    const user = userEvent.setup();
    renderBulk({
      packId: "claude",
      available: threeOldAndCurrent,
      platform: "darwin",
      ...emptyBulkOptions,
    });
    await user.click(screen.getByRole("button", { name: "Select versions" }));
    await user.click(screen.getByRole("checkbox", { name: "Select 1.0.0" }));
    await user.click(screen.getByRole("checkbox", { name: "Select 1.5.0" }));
    await user.click(screen.getByRole("checkbox", { name: "Select 2.0.0" }));
    const order: string[] = [];
    mocks.listRefetch.mockImplementation(() => {
      order.push("list");
      return Promise.resolve({
        data: {
          providers: [
            {
              packId: "claude",
              managedVersions: managed(threeOldAndCurrent, null),
            },
          ],
        },
      });
    });
    mocks.removeMutateAsync.mockImplementation((request) => {
      order.push(request.version);
      if (request.version === "1.0.0") {
        return Promise.resolve<ProvidersRemovePackVersionResponse>({
          result: { ok: false, code: "deferred-locked", detail: null },
        });
      }
      if (request.version === "1.5.0") {
        return Promise.resolve<ProvidersRemovePackVersionResponse>({
          result: { ok: false, code: "holder-reserved", detail: null },
        });
      }
      return Promise.resolve<ProvidersRemovePackVersionResponse>({
        result: { ok: true },
      });
    });
    await user.click(
      screen.getByRole("button", { name: "Delete 3 versions?" }),
    );
    await within(
      screen.getByTestId("provider-pack-version-row-1.0.0"),
    ).findByText("Removes when no longer in use");
    expect(
      within(screen.getByTestId("provider-pack-version-row-1.5.0")).getByText(
        "In use by a running session — it will be free when that session ends",
      ),
    ).toBeTruthy();
    expect(order).toEqual(["list", "1.0.0", "list", "1.5.0", "list", "2.0.0"]);
    expect(
      mocks.removeMutateAsync.mock.calls.map(([request]) => [
        request.packId,
        request.version,
      ]),
    ).toEqual([
      ["claude", "1.0.0"],
      ["claude", "1.5.0"],
      ["claude", "2.0.0"],
    ]);
  });

  it("drops an observably changed selection and does not send it", async () => {
    const user = userEvent.setup();
    renderBulk({
      packId: "claude",
      available: twoOldAndCurrent,
      platform: "darwin",
      ...emptyBulkOptions,
    });
    await chooseTwo(user);
    mocks.listRefetch.mockResolvedValue({
      isSuccess: true,
      fetchStatus: "idle",
      data: {
        providers: [
          {
            packId: "claude",
            managedVersions: managed(
              [
                version({ version: "1.0.0", sizeBytes: 41_000_000 }),
                ...twoOldAndCurrent.slice(1),
              ],
              null,
            ),
          },
        ],
      },
    });
    await user.click(
      screen.getByRole("button", { name: "Delete 2 versions?" }),
    );
    expect(mocks.removeMutateAsync.mock.calls.map(([r]) => r.version)).toEqual([
      "2.0.0",
    ]);
  });

  it("stops after a lost reply and starts empty after closing and reopening", async () => {
    const user = userEvent.setup();
    renderBulk({
      packId: "claude",
      available: twoOldAndCurrent,
      platform: "darwin",
      ...emptyBulkOptions,
    });
    await chooseTwo(user);
    mocks.removeMutateAsync.mockRejectedValueOnce(new Error("lost reply"));
    await user.click(
      screen.getByRole("button", { name: "Delete 2 versions?" }),
    );
    expect(mocks.removeMutateAsync).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "Select versions" }));
    expect(screen.queryByRole("checkbox", { checked: true })).toBeNull();
    cleanup();
    renderBulk({
      packId: "claude",
      available: twoOldAndCurrent,
      platform: "darwin",
      ...emptyBulkOptions,
    });
    await user.click(screen.getByRole("button", { name: "Select versions" }));
    expect(screen.queryByRole("checkbox", { checked: true })).toBeNull();
  });

  it("serializes a double press while replies are held", async () => {
    const user = userEvent.setup();
    renderBulk({
      packId: "claude",
      available: twoOldAndCurrent,
      platform: "darwin",
      ...emptyBulkOptions,
    });
    await chooseTwo(user);
    const first = Promise.withResolvers<ProvidersRemovePackVersionResponse>();
    mocks.removeMutateAsync.mockReturnValueOnce(first.promise);
    const confirm = screen.getByRole("button", { name: "Delete 2 versions?" });
    act(() => {
      confirm.click();
      confirm.click();
    });
    await waitFor(() =>
      expect(mocks.removeMutateAsync).toHaveBeenCalledTimes(1),
    );
    await act(async () => {
      first.resolve({ result: { ok: true } });
      await first.promise;
    });
    expect(mocks.removeMutateAsync).toHaveBeenCalledTimes(2);
    expect(
      mocks.removeMutateAsync.mock.calls.map(([request]) => request.version),
    ).toEqual(["1.0.0", "2.0.0"]);
  });

  it("stops after the panel starts closing during an in-flight removal", async () => {
    const user = userEvent.setup();
    const view = renderBulk({
      packId: "claude",
      available: twoOldAndCurrent,
      platform: "darwin",
      ...emptyBulkOptions,
    });
    await chooseTwo(user);
    const first = Promise.withResolvers<ProvidersRemovePackVersionResponse>();
    mocks.removeMutateAsync.mockReturnValueOnce(first.promise);
    await user.click(
      screen.getByRole("button", { name: "Delete 2 versions?" }),
    );
    expect(mocks.removeMutateAsync).toHaveBeenCalledTimes(1);
    view.rerender(
      <QueryClientProvider client={view.queryClient}>
        <ProviderPackVersionManagerPanel
          closing
          hostId="host-1"
          client={null}
          packId="claude"
          packDisplayName="claude"
          managedVersions={managed(twoOldAndCurrent, null)}
          refusedVersions={[]}
          runningMacos={null}
          environmentPin={null}
        />
      </QueryClientProvider>,
    );
    await act(async () => {
      first.resolve({ result: { ok: true } });
      await first.promise;
    });
    expect(mocks.removeMutateAsync).toHaveBeenCalledTimes(1);
  });

  it("retires selected work when write access is lost and restored during the list read", async () => {
    const user = userEvent.setup();
    const firstList = Promise.withResolvers<{
      readonly isSuccess: boolean;
      readonly fetchStatus: "idle";
      readonly data: {
        readonly providers: readonly {
          readonly packId: string;
          readonly managedVersions: ProviderManagedVersions;
        }[];
      };
    }>();
    const current = managed(twoOldAndCurrent, null);
    const roleQueryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    let role: "editor" | "viewer" = "editor";
    const page = (closing: boolean) => (
      <QueryClientProvider client={roleQueryClient}>
        <ConfigurationSourceContext.Provider
          value={{
            kind: "pool",
            configuration: "team",
            environmentId: "env-team",
            roomId: "room-team",
            providerHandle: null,
            effectiveRole: role,
          }}
        >
          <ProviderPackVersionManagerPanel
            closing={closing}
            hostId="host-1"
            client={null}
            packId="claude"
            packDisplayName="claude"
            managedVersions={current}
            refusedVersions={[]}
            runningMacos={null}
            environmentPin={null}
          />
        </ConfigurationSourceContext.Provider>
      </QueryClientProvider>
    );
    const view = render(page(false));
    await chooseTwo(user);
    mocks.listRefetch.mockReturnValueOnce(firstList.promise);
    await user.click(
      screen.getByRole("button", { name: "Delete 2 versions?" }),
    );
    role = "viewer";
    view.rerender(page(false));
    role = "editor";
    view.rerender(page(false));
    await act(async () => {
      firstList.resolve({
        isSuccess: true,
        fetchStatus: "idle",
        data: { providers: [{ packId: "claude", managedVersions: current }] },
      });
      await firstList.promise;
    });
    expect(mocks.removeMutateAsync).not.toHaveBeenCalled();
  });

  it("does not delete from reverted cached data when the fresh list read is cancelled", async () => {
    const user = userEvent.setup();
    const view = renderBulk({
      packId: "claude",
      available: twoOldAndCurrent,
      platform: "darwin",
      ...emptyBulkOptions,
    });
    const key = providersListQueryKey("host-1");
    const cached = {
      providers: [
        { packId: "claude", managedVersions: managed(twoOldAndCurrent, null) },
      ],
    };
    view.queryClient.setQueryData(key, cached);
    await chooseTwo(user);
    const held = Promise.withResolvers<typeof cached>();
    mocks.listRefetch.mockReturnValueOnce(
      held.promise.then((data) => ({
        isSuccess: true,
        fetchStatus: "idle" as const,
        data,
      })),
    );
    await user.click(
      screen.getByRole("button", { name: "Delete 2 versions?" }),
    );
    await waitFor(() =>
      expect(view.queryClient.getQueryState(key)?.fetchStatus).toBe("fetching"),
    );
    await act(async () => {
      await view.queryClient.cancelQueries({ queryKey: key });
      held.resolve(cached);
      await held.promise;
    });
    expect(mocks.removeMutateAsync).not.toHaveBeenCalled();
    await screen.findByText("Couldn't delete this version.");
    expect(view.queryClient.getQueryState(key)?.status).toBe("success");
    expect(view.queryClient.getQueryState(key)?.fetchStatus).toBe("idle");
    expect(view.queryClient.getQueryData(key)).toEqual(cached);
  });

  it.each([
    { failure: "before the first write", failBeforeSecondRead: false },
    { failure: "between writes", failBeforeSecondRead: true },
  ])(
    "shows a row error and stops the tail when a list read fails $failure",
    async ({ failBeforeSecondRead }) => {
      const user = userEvent.setup();
      renderBulk({
        packId: "claude",
        available: twoOldAndCurrent,
        platform: "darwin",
        ...emptyBulkOptions,
      });
      await chooseTwo(user);
      let read = 0;
      mocks.listRefetch.mockImplementation(() => {
        read += 1;
        if (!failBeforeSecondRead || read === 2)
          return Promise.reject(new Error("list unavailable"));
        return Promise.resolve({
          data: {
            providers: [
              {
                packId: "claude",
                managedVersions: managed(twoOldAndCurrent, null),
              },
            ],
          },
        });
      });
      if (failBeforeSecondRead) {
        mocks.removeMutateAsync.mockResolvedValueOnce({
          result: { ok: false, code: "deferred-locked", detail: null },
        });
      }
      await user.click(
        screen.getByRole("button", { name: "Delete 2 versions?" }),
      );
      const failedRow = failBeforeSecondRead ? "2.0.0" : "1.0.0";
      await within(
        screen.getByTestId(`provider-pack-version-row-${failedRow}`),
      ).findByText("Couldn't delete this version.");
      expect(mocks.removeMutateAsync).toHaveBeenCalledTimes(
        failBeforeSecondRead ? 1 : 0,
      );
      if (failBeforeSecondRead) {
        expect(
          within(
            screen.getByTestId("provider-pack-version-row-1.0.0"),
          ).getByText("Removes when no longer in use"),
        ).toBeTruthy();
      }
    },
  );

  it.each([
    {
      change: "pinning",
      refresh: managed(twoOldAndCurrent, { pinnedVersion: "1.0.0" }),
    },
    {
      change: "removing",
      refresh: managed(
        twoOldAndCurrent.filter((row) => row.version !== "1.0.0"),
        null,
      ),
    },
    {
      change: "replacing",
      refresh: managed(
        [
          version({ version: "1.0.0", sizeBytes: 41_000_000 }),
          ...twoOldAndCurrent.slice(1),
        ],
        null,
      ),
    },
  ])(
    "retires stale queued notice after refreshed list $change without losing the other row notice",
    async ({ change, refresh }) => {
      const user = userEvent.setup();
      const view = renderBulk({
        packId: "claude",
        available: twoOldAndCurrent,
        platform: "darwin",
        ...emptyBulkOptions,
      });
      await chooseTwo(user);
      mocks.removeMutateAsync
        .mockResolvedValueOnce({
          result: { ok: false, code: "deferred-locked", detail: null },
        })
        .mockResolvedValueOnce({
          result: { ok: false, code: "deferred-locked", detail: null },
        });
      await user.click(
        screen.getByRole("button", { name: "Delete 2 versions?" }),
      );
      await within(
        screen.getByTestId("provider-pack-version-row-1.0.0"),
      ).findByText("Removes when no longer in use");
      await within(
        screen.getByTestId("provider-pack-version-row-2.0.0"),
      ).findByText("Removes when no longer in use");
      const renderVersions = (available: ProviderManagedVersions) => (
        <QueryClientProvider client={view.queryClient}>
          <ProviderPackVersionManagerPanel
            hostId="host-1"
            client={null}
            packId="claude"
            packDisplayName="claude"
            managedVersions={available}
            refusedVersions={[]}
            runningMacos={null}
            environmentPin={null}
          />
        </QueryClientProvider>
      );
      view.rerender(renderVersions(refresh));
      if (change !== "removing") {
        await waitFor(() =>
          expect(
            within(
              screen.getByTestId("provider-pack-version-row-1.0.0"),
            ).queryByText("Removes when no longer in use"),
          ).toBeNull(),
        );
      }
      expect(
        within(screen.getByTestId("provider-pack-version-row-2.0.0")).getByText(
          "Removes when no longer in use",
        ),
      ).toBeTruthy();
      view.rerender(renderVersions(managed(twoOldAndCurrent, null)));
      await waitFor(() =>
        expect(
          within(
            screen.getByTestId("provider-pack-version-row-1.0.0"),
          ).queryByText("Removes when no longer in use"),
        ).toBeNull(),
      );
      expect(
        within(screen.getByTestId("provider-pack-version-row-2.0.0")).getByText(
          "Removes when no longer in use",
        ),
      ).toBeTruthy();
    },
  );

  it("skips a version pinned in the second fresh list", async () => {
    const user = userEvent.setup();
    renderBulk({
      packId: "claude",
      available: twoOldAndCurrent,
      platform: "darwin",
      ...emptyBulkOptions,
    });
    await chooseTwo(user);
    let read = 0;
    mocks.listRefetch.mockImplementation(() => {
      read += 1;
      const available = managed(
        twoOldAndCurrent,
        read === 2 ? { pinnedVersion: "2.0.0" } : null,
      );
      return Promise.resolve({
        data: { providers: [{ packId: "claude", managedVersions: available }] },
      });
    });
    await user.click(
      screen.getByRole("button", { name: "Delete 2 versions?" }),
    );
    expect(
      mocks.removeMutateAsync.mock.calls.map(([request]) => request.version),
    ).toEqual(["1.0.0"]);
  });

  it("does not dispatch after the host changes during the first list read", async () => {
    const user = userEvent.setup();
    const view = renderBulk({
      packId: "claude",
      available: twoOldAndCurrent,
      platform: "darwin",
      ...emptyBulkOptions,
    });
    await chooseTwo(user);
    const held = Promise.withResolvers<{
      readonly providers: readonly {
        readonly packId: string;
        readonly managedVersions: ProviderManagedVersions;
      }[];
    }>();
    mocks.listRefetch.mockReturnValueOnce(
      held.promise.then((data) => ({ data })),
    );
    await user.click(
      screen.getByRole("button", { name: "Delete 2 versions?" }),
    );
    await waitFor(() =>
      expect(
        view.queryClient.getQueryState(providersListQueryKey("host-1"))
          ?.fetchStatus,
      ).toBe("fetching"),
    );
    mocks.readiness = { ...mocks.readiness, hostId: "host-2" };
    await act(async () => {
      held.resolve({
        providers: [
          {
            packId: "claude",
            managedVersions: managed(twoOldAndCurrent, null),
          },
        ],
      });
      await held.promise;
    });
    expect(mocks.removeMutateAsync).not.toHaveBeenCalled();
  });

  it("does not issue the next request after connection loss", async () => {
    const user = userEvent.setup();
    renderBulk({
      packId: "claude",
      available: twoOldAndCurrent,
      platform: "darwin",
      ...emptyBulkOptions,
    });
    await chooseTwo(user);
    mocks.removeMutateAsync.mockImplementation(() => {
      mocks.readiness = {
        hostId: "host-1",
        requestContextUserId: "test",
        canExecute: false,
        isReady: false,
        hasRpcEndpoint: false,
      };
      return Promise.resolve<ProvidersRemovePackVersionResponse>({
        result: { ok: true },
      });
    });
    await user.click(
      screen.getByRole("button", { name: "Delete 2 versions?" }),
    );
    expect(mocks.removeMutateAsync).toHaveBeenCalledTimes(1);
  });
});
