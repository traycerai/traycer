import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import { userEvent } from "@testing-library/user-event";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { resetPaneActivationFocusIntentsForTests } from "@/components/epic-canvas/pane-activation";

// The picker's provider-settings gear opens the settings modal through router
// actions. This unit test renders the picker bare (no RouterProvider), so stub
// the action hook.
const openSettingsMock = vi.fn();
const profileUsageHookMock = vi.hoisted(() => ({
  runTargetHostIds: [] as Array<string | null>,
  calls: [] as Array<{
    readonly runTargetHostId: string | null;
    readonly providerId: string;
    readonly profiles: ReadonlyArray<ProviderProfile>;
  }>,
}));
// The picker's local sign-in sentence reads the fleet's rows for the run
// target's name; this suite has no fleet.
vi.mock("@/components/settings/host-scope/use-host-options", async () => {
  const { hostOptionsFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  return { useHostOptions: () => hostOptionsFixture({ hosts: [] }) };
});
vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({
    openSettings: openSettingsMock,
    openHistory: vi.fn(),
    close: vi.fn(),
    setSection: vi.fn(),
  }),
}));
// Profile comparison has its own focused picker integration suite. Keep this
// broad legacy picker suite on its existing identity-row contract so its host
// sentinels do not need to impersonate a full HostClient.
// These picker fixtures do not connect to a host to read its environment.
vi.mock("@/hooks/environment/use-host-environment-bindings-query", () => ({
  useHostEnvironmentBindings: () => ({
    ownSettingsHostIds: [],
    byHostId: new Map(),
  }),
}));
vi.mock("@/hooks/rate-limits/use-profile-usage-comparison", () => ({
  useProfileUsageComparison: (args: {
    readonly runTargetHostId: string | null;
    readonly providerId: string;
    readonly profiles: ReadonlyArray<ProviderProfile>;
  }) => {
    profileUsageHookMock.runTargetHostIds.push(args.runTargetHostId);
    profileUsageHookMock.calls.push(args);
    return { hostId: args.runTargetHostId, isReady: true, entries: new Map() };
  },
}));
// The profile dropdown (ProfileDropdown) renders through Radix's real
// DropdownMenu, which opens on pointerdown rather than click - render it
// inline + always-open so tests can click its rows without fighting
// pointer-open semantics in jsdom (mirrors the established mock in
// worktrees-settings-panel.test / folder-controls.test).
vi.mock("@/components/ui/dropdown-menu", () => {
  const passthrough = (props: { readonly children: ReactNode }): ReactNode =>
    props.children;
  return {
    DropdownMenu: passthrough,
    DropdownMenuTrigger: passthrough,
    DropdownMenuContent: (props: {
      readonly children: ReactNode;
      readonly container: HTMLElement | null | undefined;
      readonly onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
    }): ReactNode => (
      <div
        role="menu"
        tabIndex={-1}
        data-testid="profile-dropdown-content"
        data-has-container={props.container instanceof HTMLElement}
        onKeyDown={props.onKeyDown}
      >
        {props.children}
      </div>
    ),
    DropdownMenuItem: (props: {
      readonly children: ReactNode;
      readonly onSelect: (() => void) | undefined;
      readonly "aria-label": string | undefined;
      readonly "aria-current": "true" | undefined;
      readonly className: string | undefined;
      readonly disabled: boolean | undefined;
      readonly title: string | undefined;
    }): ReactNode => (
      <button
        type="button"
        role="menuitem"
        aria-label={props["aria-label"]}
        aria-current={props["aria-current"]}
        className={props.className}
        disabled={props.disabled}
        title={props.title}
        onClick={props.onSelect}
      >
        {props.children}
      </button>
    ),
    DropdownMenuSeparator: (): ReactNode => <div role="separator" />,
    DropdownMenuRadioGroup: passthrough,
    DropdownMenuRadioItem: passthrough,
    DropdownMenuShortcut: (props: {
      readonly children: ReactNode;
      readonly "data-testid": string | undefined;
    }): ReactNode => (
      <span data-testid={props["data-testid"]}>{props.children}</span>
    ),
  };
});
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  advanceLegendListTime,
  installLegendListTestClock,
} from "@/components/chat/__tests__/legend-list-test-environment";
import { matchDigitAction } from "@/lib/keybindings/dispatch";
import { DraftSandboxPickerContext } from "@/components/composer/composer-staged-surface-key";
import type {
  HarnessModelSelection,
  HarnessOption,
  ModelOption,
  ProviderId,
  ReasoningLevel,
  ServiceTier,
} from "@/components/home/data/landing-options";
import type { MaxModeContext } from "@/components/home/data/model-max-mode";
import { ChatModelContext } from "@/components/chat/chat-model-label";
import {
  PROVIDER_PROFILE_ACCENT_COLORS,
  type ProviderCliState,
  type ProviderProfile,
  type ProvidersListResponse,
} from "@traycer/protocol/host/provider-schemas";
import {
  useState,
  type Key,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";

interface CatalogHarness extends HarnessOption {
  readonly models: ReadonlyArray<ModelOption>;
  readonly modelsLoading: boolean;
  readonly modelsError: Error | null;
}

interface QueryActivity {
  readonly enabled: boolean;
  readonly subscribed: boolean;
  readonly profileId?: string | null;
}

interface MockHostClient {
  readonly id: string;
  getActiveHostId(): string | null;
  getActiveHost(): { readonly websocketUrl: string | null } | null;
  request(
    method: string,
    params: {
      readonly providerId: string;
      readonly scope: { readonly kind: "epic" | "independent" };
      readonly cols: number;
      readonly rows: number;
    },
  ): Promise<void>;
}

function mockHostClientKey(client: MockHostClient): string {
  return client.id;
}

type ProviderListRow = ProvidersListResponse["providers"][number];

function providersListEnvelope(providers: ReadonlyArray<ProviderListRow>) {
  const removedProfiles = queryMock.removedProfiles;
  if (removedProfiles === undefined) {
    return { providers };
  }
  return { providers, removedProfiles };
}

const queryMock = vi.hoisted(() => ({
  harnessesUpdatedAt: 0,
  providersUpdatedAt: 0,
  /** The cloud catalog's Traycer models, read for a sandbox refusal only. */
  harnesses: [] as HarnessOption[],
  catalogHarnesses: [] as CatalogHarness[],
  selectedModelsByHarness: new Map<string, ReadonlyArray<ModelOption>>(),
  selectedModelsByProfile: new Map<string, ReadonlyArray<ModelOption>>(),
  // A browsed slot (`harness:profile`) the host refuses until the test
  // deletes its entry; a `refetch` of the slot is recorded and re-renders the
  // hook's caller, as a settled query does.
  refusedModelSlots: new Map<string, Error>(),
  // Harnesses whose models are still to answer.
  heldModelHarnesses: new Set<string>(),
  harnessesLoading: false,
  harnessesError: null as Error | null,
  catalogHarnessesLoading: false,
  modelsLoading: false,
  providerStates: [] as ProviderListRow[],
  // `undefined` omits the key, as a 10.10 computer does; an array is the 10.11 key.
  removedProfiles: undefined as
    | ReadonlyArray<{
        readonly providerId: string;
        readonly profileId: string;
        readonly aliases: readonly string[];
      }>
    | undefined,
  // Per-target-host override for `useProvidersListForClient` - keyed by the
  // sentinel `useHostClientForHostId` returns ("default" for a null host id,
  // else the raw host id). A test that never populates this map gets
  // `providerStates` for every target host, matching the pre-fix behavior
  // where the gate always read the default host's list.
  providerStatesByClient: new Map<string, ProviderListRow[]>(),
  // Per-target-host overrides for the harness-catalog `…ForClient` hooks,
  // keyed by the same `useHostClientForHostId` sentinel as
  // `providerStatesByClient` above. Unpopulated (the common case): every
  // `…ForClient` call falls back to the single `harnesses` /
  // `selectedModelsByHarness` / `catalogHarnesses` fixture below, matching
  // pre-fix behavior where every call read the same data regardless of host.
  harnessesByClient: new Map<string, HarnessOption[]>(),
  modelsByClient: new Map<string, Map<string, ReadonlyArray<ModelOption>>>(),
  catalogHarnessesByClient: new Map<string, CatalogHarness[]>(),
  unresolvedHostIds: new Set<string>(),
  endpointAbsentHostIds: new Set<string>(),
  reachabilityByHost: new Map<
    string,
    {
      readonly status:
        | "checking"
        | "reachable"
        | "unreachable"
        | "host-starting";
      readonly hostLabel: string;
      readonly unavailability: "offline" | null;
    }
  >(),
  concreteDefaultHostId: null as string | null,
  cloneCatalogOnRead: false,
  terminalLoginRequests: [] as Array<{
    readonly method: string;
    readonly providerId: string;
    readonly scopeKind: "epic" | "independent";
  }>,
  calls: {
    harnesses: [] as Array<{
      readonly enabled: boolean;
      readonly subscribed: boolean;
    }>,
    // The `client` each `…ForClient` call was invoked with (recorded
    // separately from `calls.harnesses` / `calls.models` / `calls.catalog`
    // above so their pre-existing `toEqual({ enabled, subscribed })`
    // assertions keep matching exactly, with no extra field to account for).
    harnessClients: [] as Array<string | null>,
    catalog: [] as Array<{
      readonly workingDirectory: string | null;
      readonly enabled: boolean;
      readonly subscribed: boolean;
    }>,
    catalogClients: [] as Array<string | null>,
    models: [] as Array<{
      readonly harnessId: string;
      readonly workingDirectory: string | null;
      readonly enabled: boolean;
      readonly subscribed: boolean;
    }>,
    modelClients: [] as Array<string | null>,
    modelRefetches: [] as string[],
    modelProfiles: [] as Array<{
      readonly harnessId: string;
      readonly profileId?: string | null;
      readonly enabled: boolean;
    }>,
    providers: [] as Array<{
      readonly enabled: boolean;
      readonly subscribed: boolean;
    }>,
    commands: [] as Array<{
      readonly harnessId: string;
      readonly workingDirectories: ReadonlyArray<string>;
      readonly enabled: boolean;
      readonly subscribed: boolean;
    }>,
    ensurePack: [] as string[],
    // `useRefreshHarnessCatalogForClient`'s own `client` argument (not the
    // client the returned refresh function later resolves internally - this
    // suite mocks the hook itself, so this is the one signal available).
    refresh: [] as Array<string | null>,
  },
}));

vi.mock("@/hooks/providers/use-providers-ensure-pack-mutation", () => ({
  // Mocked alongside its sibling `use-providers-list-query` below: both are
  // host-backed and this suite runs without a QueryClient/HostRuntimeProvider.
  // The retry click is recorded so the rail's gated-tab behaviour can be
  // asserted without a real mutation.
  useProvidersEnsurePackForClient: () => ({
    mutate: (variables: { readonly providerId: string }) => {
      queryMock.calls.ensurePack.push(variables.providerId);
    },
  }),
}));

vi.mock("@/hooks/providers/use-providers-list-query", () => ({
  useProvidersList: (activity: QueryActivity) => {
    queryMock.calls.providers.push({
      enabled: activity.enabled,
      subscribed: activity.subscribed,
    });
    return {
      data: activity.enabled
        ? providersListEnvelope(queryMock.providerStates)
        : undefined,
      isPending: false,
      isError: false,
      isFetching: false,
    };
  },
  // Backs the create-profile gate's host-scoped read. `client` is whatever
  // the mocked `useHostClientForHostId` below returned - a sentinel string,
  // not a real `HostClient` - so this just looks it up in
  // `providerStatesByClient`, falling back to the same `providerStates` list
  // `useProvidersList` serves when a test hasn't set up a per-host override.
  useProvidersListForClient: (
    client: MockHostClient | null,
    activity: QueryActivity,
  ) => {
    // The picker now issues TWO `useProvidersListForClient` calls (the rail,
    // and the create-profile capability gate) where it used to issue ONE
    // `useProvidersList` call for the rail - recording both here keeps
    // `calls.providers` a faithful "every providers-list observer this
    // render created" log. Both calls share the same `activityEnabled` in
    // every fixture in this file, so existing `.at(-1)` assertions on
    // enabled/subscribed are unaffected by which call lands last.
    queryMock.calls.providers.push({
      enabled: activity.enabled,
      subscribed: activity.subscribed,
    });
    // A `null` client models an UNRESOLVED run-target host - `useHostQuery`
    // disables the query outright (`enabled: (query) => client === null ? ...
    // false`), so a real disabled query with no cached data reports
    // `isPending: true`/`data: undefined` forever, never the DEFAULT host's
    // cached providers. Falling back to `providerStates` here (the pre-fix
    // behavior) would leak the default host's profiles into a picker bound to
    // a host that never resolved.
    if (client === null) {
      return {
        data: undefined,
        isPending: true,
        isError: false,
        error: null,
        isFetching: false,
      };
    }
    const providers =
      queryMock.providerStatesByClient.get(mockHostClientKey(client)) ??
      queryMock.providerStates;
    return {
      data: activity.enabled ? providersListEnvelope(providers) : undefined,
      dataUpdatedAt: queryMock.providersUpdatedAt,
      isPending: false,
      isError: false,
      error: null,
      isFetching: false,
    };
  },
}));

vi.mock("@/hooks/providers/use-providers-set-profile-enabled-mutation", () => ({
  useProviderProfileEnablementPending: () => () => false,
  useProvidersSetProfileEnabledForClient: () => ({
    mutate: vi.fn(),
    isPending: false,
  }),
}));

// Resolves to a small `HostClient` stand-in keyed by its requested host. A
// null request follows the default host, which can be set concretely by a
// test to cover focus transfer out of a following picker.
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null): MockHostClient | null => {
    if (hostId !== null && queryMock.unresolvedHostIds.has(hostId)) {
      return null;
    }
    return {
      id: hostId ?? "default",
      getActiveHostId: () =>
        hostId ?? queryMock.concreteDefaultHostId ?? "default",
      getActiveHost: () => ({
        websocketUrl: queryMock.endpointAbsentHostIds.has(hostId ?? "default")
          ? null
          : "ws://127.0.0.1:59998/stream",
      }),
      request: (method, params) => {
        queryMock.terminalLoginRequests.push({
          method,
          providerId: params.providerId,
          scopeKind: params.scope.kind,
        });
        return new Promise(() => undefined);
      },
    };
  },
  useHostDirectoryEntryForHostId: (_hostId: string | null): null => null,
}));

vi.mock("@/hooks/host/use-reactive-host-readiness", () => ({
  useReactiveHostReadiness: (client: MockHostClient | null) => {
    const hostId = client?.getActiveHostId() ?? null;
    const hasRpcEndpoint =
      (client?.getActiveHost()?.websocketUrl ?? null) !== null;
    return {
      hostId,
      requestContextUserId: "user-1",
      isReady: hostId !== null,
      hasRpcEndpoint,
      canExecute: hostId !== null && hasRpcEndpoint,
    };
  },
}));

vi.mock("@/hooks/agent/use-host-reachability", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/agent/use-host-reachability")
  >()),
  useHostReachability: (hostId: string) => {
    const reachability = queryMock.reachabilityByHost.get(hostId);
    return {
      status: reachability?.status ?? "reachable",
      hostLabel: reachability?.hostLabel ?? hostId,
      unavailability: reachability?.unavailability ?? null,
      basis: "directory",
      hostKind: "local",
    };
  },
}));

// The capability gate resolves the "Add a profile" row's target host
// via `useAddressableHostId()` / `useHostDirectoryList()` - stub both to a
// single local host so the row is enabled by default (mirrors
// `providers-settings-panel.test.tsx`'s equivalent stubs).
vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => "local",
}));

vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({
    data: [
      {
        hostId: "local",
        kind: "local",
        label: "Local host",
        transportDialability: "dialable",
        websocketUrl: "ws://127.0.0.1:0",
      },
      // A second local-kind host, distinct from the app-wide default
      // ("local") - lets a test prove a tab's explicit `createProfileHostId`
      // is what the capability gate/flow store actually use, not just a
      // coincidental match with the default.
      {
        hostId: "tab-host-1",
        kind: "local",
        label: "Tab host",
        transportDialability: "dialable",
        websocketUrl: "ws://127.0.0.1:1",
      },
    ],
  }),
}));

vi.mock("react-virtuoso", async () => {
  const React = await import("react");

  interface MockVirtuosoHandle {
    readonly scrollIntoView: (location: unknown) => void;
    readonly scrollToIndex: (location: unknown) => void;
    readonly scrollBy: (location: unknown) => void;
    readonly scrollTo: (location: unknown) => void;
    readonly autoscrollToBottom: () => void;
    readonly getState: (callback: (state: null) => void) => void;
  }

  interface MockVirtuosoProps {
    readonly id?: string;
    readonly role?: string;
    readonly "aria-label"?: string;
    readonly className?: string;
    readonly data?: ReadonlyArray<unknown>;
    readonly totalCount?: number;
    readonly computeItemKey?: (index: number, item: undefined) => Key;
    readonly initialTopMostItemIndex?:
      | number
      | { readonly index: number | "LAST" };
    readonly itemContent?: (index: number, item: undefined) => ReactNode;
  }

  const Virtuoso = React.forwardRef<MockVirtuosoHandle, MockVirtuosoProps>(
    (props, ref) => {
      React.useImperativeHandle(ref, () => ({
        autoscrollToBottom: () => undefined,
        getState: (callback) => {
          callback(null);
        },
        scrollBy: () => undefined,
        scrollIntoView: () => undefined,
        scrollTo: () => undefined,
        scrollToIndex: () => undefined,
      }));

      const totalCount = props.totalCount ?? props.data?.length ?? 0;
      const indexes = mockVirtuosoIndexes(
        totalCount,
        mockInitialIndex(props.initialTopMostItemIndex, totalCount),
      );
      const children = indexes.map((index) =>
        React.createElement(
          React.Fragment,
          { key: props.computeItemKey?.(index, undefined) ?? index },
          props.itemContent?.(index, undefined),
        ),
      );

      return React.createElement(
        "div",
        {
          id: props.id,
          role: props.role,
          "aria-label": props["aria-label"],
          className: props.className,
          "data-testid": "virtuoso-scroller",
        },
        ...children,
      );
    },
  );

  function mockInitialIndex(
    value: MockVirtuosoProps["initialTopMostItemIndex"],
    totalCount: number,
  ): number {
    if (totalCount === 0) return 0;
    let rawIndex = 0;
    if (typeof value === "number") {
      rawIndex = value;
    } else if (value?.index === "LAST") {
      rawIndex = totalCount - 1;
    } else if (value?.index !== undefined) {
      rawIndex = value.index;
    }
    if (rawIndex < 0) return 0;
    if (rawIndex >= totalCount) return totalCount - 1;
    return rawIndex;
  }

  function mockVirtuosoIndexes(
    totalCount: number,
    initialIndex: number,
  ): ReadonlyArray<number> {
    const windowSize = 12;
    const start = Math.max(0, initialIndex - Math.floor(windowSize / 2));
    const end = Math.min(totalCount, start + windowSize);
    return Array.from(
      { length: end - start },
      (_unused, index) => start + index,
    );
  }

  return { Virtuoso };
});

function catalogHarnessesForRender(): CatalogHarness[] {
  if (!queryMock.cloneCatalogOnRead) return queryMock.catalogHarnesses;
  return queryMock.catalogHarnesses.map((harness) => ({
    ...harness,
    models: [...harness.models],
  }));
}

vi.mock("@/hooks/sandboxes/use-sandbox-traycer-models-query", () => ({
  useSandboxTraycerModels: () => ({
    data: undefined,
    error: null,
    isPending: false,
  }),
}));
vi.mock("@/hooks/harnesses/use-gui-harness-catalog", () => ({
  // The real hook resolves the app-wide default host's client via
  // `useHostBinding()`; this suite renders the picker without a
  // `<HostRuntimeProvider>`, so a real call would just resolve to `null`
  // anyway (`useHostBinding` tolerates a missing provider) - stub it
  // directly rather than exercising that context machinery.
  // The picker asks this at every intent edge before it refetches. This suite
  // mocks the hook module wholesale, so its query stubs carry no
  // `dataUpdatedAt` to judge freshness from - answer "due" so the edges under
  // test here (which fire a no-op `refetch` below) still run. The real
  // freshness policy, and the RPCs it gates, are covered against a mocked host
  // transport in `harness-model-picker-intent-rpc.test.tsx`.
  harnessCatalogEntryNeedsRefresh: () => true,
  // The picker resolves its own client (`useHostClientForHostId`, mocked
  // above to a sentinel keyed by `runTargetHostId`) and threads it into every
  // `…ForClient` call below. This suite's fixtures are not per-host (see
  // `queryMock`), so every `…ForClient` variant delegates to the SAME data -
  // the `client` argument is only ever recorded, never used to branch, unless
  // a test specifically layers `queryMock.harnessesByClient` (see below).
  useGuiHarnessesQueryForClient: (
    client: MockHostClient | null,
    activity: QueryActivity,
  ) => {
    queryMock.calls.harnesses.push({
      enabled: activity.enabled,
      subscribed: activity.subscribed,
    });
    queryMock.calls.harnessClients.push(
      client === null ? null : mockHostClientKey(client),
    );
    // A `null` client models an unresolved run-target host: `useHostQuery`
    // disables the underlying query, so a real disabled query with no cached
    // data reports `isPending: true`/`data: undefined` forever - never the
    // default host's cached harness list. See the matching comment on
    // `useProvidersListForClient` above for why this must not fall back.
    if (client === null) {
      return { data: undefined, isPending: true, isError: false, error: null };
    }
    const clientKey = mockHostClientKey(client);
    const harnesses = queryMock.harnessesByClient.has(clientKey)
      ? (queryMock.harnessesByClient.get(clientKey) ?? [])
      : queryMock.harnesses;
    return {
      data: activity.enabled ? { harnesses } : undefined,
      dataUpdatedAt: queryMock.harnessesUpdatedAt,
      isPending: activity.enabled && queryMock.harnessesLoading,
      isError: queryMock.harnessesError !== null,
      error: queryMock.harnessesError,
    };
  },
  useGuiHarnessModelsQueryForClient: (
    client: MockHostClient | null,
    harnessId: string,
    workingDirectory: string | null,
    activity: QueryActivity,
  ) => {
    queryMock.calls.modelProfiles.push({
      harnessId,
      profileId: activity.profileId,
      enabled: activity.enabled,
    });
    queryMock.calls.models.push({
      harnessId,
      workingDirectory,
      enabled: activity.enabled,
      subscribed: activity.subscribed,
    });
    queryMock.calls.modelClients.push(
      client === null ? null : mockHostClientKey(client),
    );
    const [, rerenderAfterRefetch] = useState(0);
    // See `useGuiHarnessesQueryForClient` above: a `null` client is a
    // permanently-disabled query, never a default-host fallback.
    if (client === null) {
      return {
        data: undefined,
        isPending: true,
        isError: false,
        error: null,
        refetch: () => Promise.resolve({ data: undefined }),
      };
    }
    if (queryMock.heldModelHarnesses.has(harnessId)) {
      return {
        data: undefined,
        isPending: true,
        isError: false,
        error: null,
        refetch: () => Promise.resolve({ data: undefined }),
      };
    }
    const slot = `${harnessId}:${activity.profileId ?? "<ambient>"}`;
    const refusal = activity.enabled
      ? queryMock.refusedModelSlots.get(slot)
      : undefined;
    if (refusal !== undefined) {
      return {
        data: undefined,
        isPending: false,
        isError: true,
        error: refusal,
        refetch: () => {
          queryMock.calls.modelRefetches.push(slot);
          rerenderAfterRefetch((count) => count + 1);
          return Promise.resolve({ data: undefined });
        },
      };
    }
    const clientKey = mockHostClientKey(client);
    const modelsByHarness = queryMock.modelsByClient.has(clientKey)
      ? (queryMock.modelsByClient.get(clientKey) ??
        queryMock.selectedModelsByHarness)
      : queryMock.selectedModelsByHarness;
    const profileModels = queryMock.selectedModelsByProfile.get(
      `${harnessId}:${activity.profileId ?? "<ambient>"}`,
    );
    return {
      data: activity.enabled
        ? {
            harnessId,
            models: profileModels ?? modelsByHarness.get(harnessId) ?? [],
          }
        : undefined,
      isPending: false,
      isError: false,
      error: null,
      // The picker's intent-edge effects call `.refetch()` on both queries
      // whenever the popover opens or the selection changes (real RPC
      // behavior now covered by `harness-model-picker-intent-rpc.test.tsx`
      // against a mocked host transport). This suite mocks the hook
      // wholesale, so `.refetch()` must stay a harmless no-op here rather
      // than throw.
      refetch: () => Promise.resolve({ data: undefined }),
    };
  },
  useGuiHarnessCommandsQuery: (
    _client: unknown,
    harnessId: string,
    workingDirectories: ReadonlyArray<string>,
    activity: QueryActivity,
  ) => {
    queryMock.calls.commands.push({
      harnessId,
      workingDirectories,
      enabled: activity.enabled,
      subscribed: activity.subscribed,
    });
    return {
      data: activity.enabled ? { harnessId, commands: [] } : undefined,
      isPending: false,
      error: null,
      refetch: () => Promise.resolve({ data: undefined }),
    };
  },
  useGuiHarnessCatalogForClient: (
    client: MockHostClient | null,
    workingDirectory: string | null,
    activity: QueryActivity,
  ) => {
    queryMock.calls.catalog.push({
      workingDirectory,
      enabled: activity.enabled,
      subscribed: activity.subscribed,
    });
    queryMock.calls.catalogClients.push(
      client === null ? null : mockHostClientKey(client),
    );
    // See `useGuiHarnessesQueryForClient` above: with a `null` client the
    // underlying harnesses query is permanently disabled, so the REAL
    // composed hook reports an empty catalog (never the default host's cached
    // one) that is NOT loading - it gates `harnessesLoading` on the client,
    // since a disabled query's `isPending` would otherwise read as loading
    // forever - and no model queries ever fire since there are no available
    // harness ids to fan out over.
    if (client === null) {
      return {
        harnesses: [],
        harnessesLoading: false,
        harnessesError: null,
        modelsLoading: false,
      };
    }
    const clientKey = mockHostClientKey(client);
    const harnesses = queryMock.catalogHarnessesByClient.has(clientKey)
      ? (queryMock.catalogHarnessesByClient.get(clientKey) ?? [])
      : catalogHarnessesForRender();
    return {
      harnesses: activity.enabled ? harnesses : [],
      harnessesLoading: activity.enabled && queryMock.catalogHarnessesLoading,
      harnessesError: activity.enabled ? queryMock.harnessesError : null,
      modelsLoading: activity.enabled && queryMock.modelsLoading,
    };
  },
  useRefreshHarnessCatalogForClient: (client: MockHostClient | null) => () => {
    queryMock.calls.refresh.push(
      client === null ? null : mockHostClientKey(client),
    );
    return Promise.resolve();
  },
}));

import {
  HarnessModelPicker,
  type HarnessModelPickerEmbedding,
  type OpenForHarness,
} from "@/components/home/pickers/harness-model-picker";
import type { ProviderTerminalLoginSurface } from "@/lib/providers/provider-terminal-login-surface";
import { SurfaceActivityProvider } from "@/components/home/composer/surface-activity-context";
import {
  PaneActivationFocusIntentContext,
  usePaneActivationOwnership,
} from "@/components/epic-canvas/pane-activation";
import { PaneSurfaceActivityContext } from "@/components/epic-tabs/pane-visibility-context";
import type { ProfileRowAdmission } from "@/components/providers/provider-profile-model";
import {
  legacyProfile,
  pinProfile,
  removedEntry,
} from "@/components/providers/__tests__/profile-pin-fixtures";
import {
  createComposerToolbarStore,
  type ComposerToolbarStore,
} from "@/stores/composer/composer-toolbar-store";
import { useComposerHarnessMemoryStore } from "@/stores/composer/composer-harness-memory-store";
import { useProvidersFocusStore } from "@/stores/settings/providers-focus-store";
import { useProviderProfileAddFlowStore } from "@/stores/settings/provider-profile-add-flow-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { AccountPreferencesGate } from "@/providers/account-preferences-gate";
import {
  bindAccountPreferences,
  installedAccountPreferences,
  openDesktopPreferences,
} from "@/lib/persist/preference-storage";
import {
  DesktopStateTestMain,
  freshAccountRecords,
} from "@/lib/persist/__tests__/desktop-state-test-bridge";
import { useKeybindingStore } from "@/stores/settings/keybinding-store";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { formatChordForDisplay } from "@/lib/keybindings/chord";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ALL_PERMISSION_MODES } from "@traycer/protocol/persistence/epic/foundation";

import { tooltipTextNear } from "@/components/ui/__tests__/tooltip-probe";
import { ComposerFocusSurfaceContext } from "@/components/home/composer/composer-focus-surface-context";
import { registerComposerFocus } from "@/lib/composer/composer-focus-registry";
import { resetActiveModelPickerForTests } from "@/lib/commands/active-model-picker-registry";
import { ComposerTileIdProvider } from "@/components/home/composer/composer-tile-context";
import {
  HostReadinessControllerContext,
  useHostReadinessController,
} from "@/components/layout/host-readiness-controller-context";
import { HOST_PROGRESS_IDLE_HEADING } from "@/lib/host/host-progress-copy";
import { resetPrimaryFocusCoordinatorForTests } from "@/lib/focus/primary-focus-coordinator";
const CODEX_HARNESS: HarnessOption = {
  id: "codex",
  label: "Codex",
  enabled: true,
  available: true,
  error: null,
  modes: ["gui", "tui"],
  requiresApiKey: false,
  supportedPermissionModes: [...ALL_PERMISSION_MODES],
  nativeAutoJudge: false,
  availabilityPending: false,
};

const CLAUDE_HARNESS: HarnessOption = {
  id: "claude",
  label: "Claude",
  enabled: true,
  available: true,
  error: null,
  modes: ["gui", "tui"],
  requiresApiKey: false,
  supportedPermissionModes: [...ALL_PERMISSION_MODES],
  nativeAutoJudge: false,
  availabilityPending: false,
};

const OPENCODE_HARNESS: HarnessOption = {
  id: "opencode",
  label: "OpenCode",
  enabled: true,
  available: false,
  error: "OpenCode not configured",
  modes: ["gui", "tui"],
  requiresApiKey: false,
  supportedPermissionModes: [...ALL_PERMISSION_MODES],
  nativeAutoJudge: false,
  availabilityPending: false,
};

const OPENROUTER_HARNESS: HarnessOption = {
  id: "openrouter",
  label: "OpenRouter",
  enabled: true,
  available: false,
  error: "OpenRouter needs an API key",
  modes: ["gui"],
  requiresApiKey: true,
  supportedPermissionModes: [...ALL_PERMISSION_MODES],
  nativeAutoJudge: false,
  availabilityPending: false,
};

const DROID_HARNESS: HarnessOption = {
  id: "droid",
  label: "Droid",
  enabled: true,
  available: true,
  error: null,
  modes: ["gui"],
  requiresApiKey: false,
  supportedPermissionModes: [...ALL_PERMISSION_MODES],
  nativeAutoJudge: false,
  availabilityPending: false,
};

const CURSOR_HARNESS: HarnessOption = {
  id: "cursor",
  label: "Cursor",
  enabled: true,
  available: true,
  error: null,
  modes: ["gui"],
  requiresApiKey: false,
  supportedPermissionModes: [...ALL_PERMISSION_MODES],
  nativeAutoJudge: false,
  availabilityPending: false,
};

function model(overrides: Partial<ModelOption>): ModelOption {
  const base: ModelOption = {
    harnessId: "codex",
    slug: "gpt-test",
    label: "GPT Test",
    description: null,
    contextWindow: null,
    maxOutputTokens: null,
    defaultReasoningEffort: null,
    supportedReasoningEfforts: [],
    defaultServiceTier: null,
    supportedServiceTiers: [],
    deprecationNotice: null,
    metadata: {},
  };
  return {
    ...base,
    ...overrides,
    metadata: overrides.metadata ?? base.metadata,
  };
}

function catalogHarness(
  harness: HarnessOption,
  models: ReadonlyArray<ModelOption>,
): CatalogHarness {
  return {
    ...harness,
    models,
    modelsLoading: false,
    modelsError: null,
  };
}

function providerCliState(input: {
  readonly providerId: ProviderCliState["providerId"];
  readonly authStatus: ProviderCliState["auth"]["status"];
  readonly apiKey: ProviderCliState["apiKey"];
}): ProviderCliState {
  return {
    providerId: input.providerId,
    enabled: true,
    disabledBy: null,
    selected: { kind: "bundled" },
    candidates: [],
    auth: {
      status: input.authStatus,
      badgeText: null,
      label: null,
      detail: null,
    },
    authPending: false,
    checkedAt: null,
    apiKey: input.apiKey,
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
    profiles: [],
  };
}

function providerCliStateWithProfiles(input: {
  readonly providerId: ProviderCliState["providerId"];
  readonly profiles: ProviderCliState["profiles"];
  readonly loginCapability?: ProviderCliState["loginCapability"];
}): ProviderCliState {
  return {
    providerId: input.providerId,
    enabled: true,
    disabledBy: null,
    selected: { kind: "bundled" },
    // Capable by default: a runnable candidate, so `providerHostBlock`
    // reports null unless a test explicitly narrows `candidates` to exercise
    // the CLI-missing/checking gate.
    candidates: [
      {
        kind: "bundled",
        path: "/opt/traycer/resources/providers/claude/claude",
        version: "1.0.0",
        available: true,
        versionPending: false,
      },
    ],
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
    // Capable by default (local host, OAuth login args) so the picker's
    // "Add a profile" row is enabled unless a test explicitly narrows
    // this to exercise the capability gate.
    loginCapability:
      input.loginCapability === undefined
        ? {
            oauthArgs: ["auth", "login"],
            token: null,
            codePaste: null,
            terminalLogin: null,
            remoteSafe: null,
            selfOpensBrowser: null,
          }
        : input.loginCapability,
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
    profiles: input.profiles,
  };
}

function claudeTerminalLoginCapability(): ProviderCliState["loginCapability"] {
  return {
    oauthArgs: ["setup"],
    token: null,
    codePaste: null,
    terminalLogin: {},
    remoteSafe: null,
    selfOpensBrowser: null,
  };
}

function landingTerminalSurface(): ProviderTerminalLoginSurface {
  return { kind: "landing", resolveLandingPageId: () => "draft-1" };
}

const PICKER_BODY_HEIGHT =
  "h-[min(var(--radix-popover-content-available-height),23rem)]";
const WIDTH_CLASS = /w-\[min\(86vw,30rem\)\]/;

function codexModels(): ReadonlyArray<ModelOption> {
  return [
    model({ slug: "gpt-5.5", label: "GPT-5.5" }),
    model({ slug: "gpt-4.1", label: "GPT-4.1" }),
  ];
}

function claudeModels(): ReadonlyArray<ModelOption> {
  return [
    model({
      harnessId: "claude",
      slug: "claude-opus-4-7",
      label: "Claude Opus 4.7",
      contextWindow: 200_000,
    }),
    model({
      harnessId: "claude",
      slug: "claude-sonnet-4-6",
      label: "Claude Sonnet 4.6",
    }),
  ];
}

function longClaudeModels(): ReadonlyArray<ModelOption> {
  return [
    model({
      harnessId: "claude",
      slug: "claude-opus-4-7",
      label: "Claude Opus 4.7",
      contextWindow: 200_000,
    }),
    ...Array.from({ length: 40 }, (_unused, index) =>
      model({
        harnessId: "claude",
        slug: `claude-model-${index + 1}`,
        label: `Claude Model ${index + 1}`,
      }),
    ),
  ];
}

// Constant host id every store this suite creates commits selections/memory
// writes under, once `catalog.hostId` became a required per-host memory key.
const TEST_HOST_ID = "host-a";

function defaultSelection(): HarnessModelSelection {
  return { harnessId: "codex", modelSlug: "", profileId: null };
}

function installCatalog(): void {
  const codex = codexModels();
  const claude = claudeModels();
  queryMock.harnesses = [
    CODEX_HARNESS,
    CLAUDE_HARNESS,
    OPENCODE_HARNESS,
    OPENROUTER_HARNESS,
  ];
  queryMock.catalogHarnesses = [
    catalogHarness(CODEX_HARNESS, codex),
    catalogHarness(CLAUDE_HARNESS, claude),
    catalogHarness(OPENCODE_HARNESS, []),
    catalogHarness(OPENROUTER_HARNESS, []),
  ];
  queryMock.selectedModelsByHarness = new Map([
    ["codex", codex],
    ["claude", claude],
    ["opencode", []],
    ["openrouter", []],
  ]);
}

function installClaudeCatalog(models: ReadonlyArray<ModelOption>): void {
  const codex = codexModels();
  queryMock.harnesses = [
    CODEX_HARNESS,
    CLAUDE_HARNESS,
    OPENCODE_HARNESS,
    OPENROUTER_HARNESS,
  ];
  queryMock.catalogHarnesses = [
    catalogHarness(CODEX_HARNESS, codex),
    catalogHarness(CLAUDE_HARNESS, models),
    catalogHarness(OPENCODE_HARNESS, []),
    catalogHarness(OPENROUTER_HARNESS, []),
  ];
  queryMock.selectedModelsByHarness = new Map([
    ["codex", codex],
    ["claude", models],
    ["opencode", []],
    ["openrouter", []],
  ]);
}

interface RenderPickerInput {
  readonly openForHarnessRef?: RefObject<OpenForHarness | null>;
  readonly selection?: HarnessModelSelection;
  readonly reasoning?: ReasoningLevel;
  readonly serviceTier?: ServiceTier;
  /**
   * Models pushed into the toolbar STORE (drives `selectedModel`, hence the
   * reasoning / fast-mode footers). Distinct from the picker's own mocked
   * query catalog above, which drives the rows/rail/trigger.
   */
  readonly storeModels?: ReadonlyArray<ModelOption>;
  /** Account the injected store catalog actually came from; defaults ambient. */
  readonly storeModelsProfileId?: string | null;
  readonly withServiceTier?: boolean;
  readonly withReasoning?: boolean;
  readonly disabled?: boolean;
  readonly activityEnabled?: boolean;
  readonly createProfileHostId?: string | null;
  readonly profileAdmission?: ReadonlyMap<
    string | null,
    ProfileRowAdmission
  > | null;
  readonly embedding?: HarnessModelPickerEmbedding | null;
  readonly hostId?: string | null;
  readonly maxModeContext?: MaxModeContext;
  readonly terminalLoginSurface?: ProviderTerminalLoginSurface | null;
  readonly runTargetHostId?: string | null;
}

interface PickerHarness {
  readonly store: ComposerToolbarStore;
  readonly selections: HarnessModelSelection[];
  readonly reasoningChanges: ReasoningLevel[];
  readonly serviceTierChanges: ServiceTier[];
  readonly element: (
    disabled: boolean,
    activityEnabled: boolean | undefined,
  ) => ReactNode;
}

/** What the surface says about the per-chat Ultracode request. */
interface UltracodeSurface {
  readonly withUltracode: boolean;
  readonly ultracode: boolean;
  readonly carried: boolean;
}

const NO_ULTRACODE_SURFACE: UltracodeSurface = {
  withUltracode: false,
  ultracode: false,
  carried: false,
};

function pickerHarness(input: RenderPickerInput | undefined): PickerHarness {
  return pickerHarnessWith(input, NO_ULTRACODE_SURFACE);
}

function pickerHarnessWith(
  input: RenderPickerInput | undefined,
  surface: UltracodeSurface,
): PickerHarness {
  const resolvedInput = input ?? {};
  const selection = resolvedInput.selection ?? defaultSelection();
  const hostId =
    resolvedInput.hostId === undefined ? TEST_HOST_ID : resolvedInput.hostId;
  const embedding = resolvedInput.embedding ?? null;
  const store = createComposerToolbarStore({
    purpose: "run",
    reasoningFallback: "model-default",
    seedKey: "picker-test",
    values: {
      ultracode: surface.ultracode,
      permission: "supervised",
      selection,
      reasoning: resolvedInput.reasoning ?? "",
      serviceTier: resolvedInput.serviceTier ?? "",
    },
    onSettingsChange: null,
    chatLineCarriesAutoMode: null,
    ultracodeCarried: surface.carried,
    hostId,
  });
  if (resolvedInput.storeModels !== undefined) {
    store.getState().setCatalog({
      hostId,
      harnesses: undefined,
      modelsHarnessId: selection.harnessId,
      modelsProfileId: resolvedInput.storeModelsProfileId ?? null,
      models: resolvedInput.storeModels,
      modelsLoaded: true,
      modelsFailed: false,
      chatLineCarriesAutoMode: null,
      ultracodeCarried: surface.carried,
      keepsUnavailablePick: false,
    });
  }
  const selections: HarnessModelSelection[] = [];
  const reasoningChanges: ReasoningLevel[] = [];
  const serviceTierChanges: ServiceTier[] = [];
  store.subscribe((state, previous) => {
    if (state.selection !== previous.selection) {
      selections.push(state.selection);
    }
    if (state.reasoning !== previous.reasoning) {
      reasoningChanges.push(state.reasoning);
    }
    if (state.serviceTier !== previous.serviceTier) {
      serviceTierChanges.push(state.serviceTier);
    }
  });
  const element = (
    disabled: boolean,
    activityEnabled: boolean | undefined,
  ): ReactNode => (
    <SurfaceActivityProvider
      active={activityEnabled ?? resolvedInput.activityEnabled ?? true}
    >
      <TooltipProvider delayDuration={0}>
        <HarnessModelPicker
          withUltracode={surface.withUltracode}
          openForHarnessRef={resolvedInput.openForHarnessRef}
          labelDisplay="responsive"
          store={store}
          maxModeContext={resolvedInput.maxModeContext ?? { kind: "none" }}
          withServiceTier={resolvedInput.withServiceTier ?? false}
          withReasoning={resolvedInput.withReasoning ?? true}
          disabled={disabled}
          registerActivation={false}
          createProfileHostId={resolvedInput.createProfileHostId ?? null}
          runTargetHostId={
            resolvedInput.runTargetHostId === undefined
              ? (resolvedInput.createProfileHostId ?? null)
              : resolvedInput.runTargetHostId
          }
          profileAdmission={resolvedInput.profileAdmission ?? null}
          terminalLoginSurface={resolvedInput.terminalLoginSurface ?? null}
          embedding={embedding}
        />
      </TooltipProvider>
    </SurfaceActivityProvider>
  );
  return { store, selections, reasoningChanges, serviceTierChanges, element };
}

function ColdInactivePanePicker(props: { readonly harness: PickerHarness }) {
  const [active, setActive] = useState(false);
  const activation = usePaneActivationOwnership({
    active,
    activate: () => setActive(true),
  });
  return (
    <PaneActivationFocusIntentContext.Provider value={activation.focusIntent}>
      <PaneSurfaceActivityContext.Provider
        value={{ visible: true, focused: active }}
      >
        <div
          data-testid="cold-inactive-pane"
          data-active={active ? "true" : "false"}
          onFocusCapture={activation.onFocusCapture}
          onPointerCancelCapture={activation.onPointerCancelCapture}
          onPointerDownCapture={activation.onPointerDownCapture}
        >
          {props.harness.element(false, active)}
        </div>
      </PaneSurfaceActivityContext.Provider>
    </PaneActivationFocusIntentContext.Provider>
  );
}

function renderPicker(input: RenderPickerInput | undefined): PickerHarness {
  const harness = pickerHarness(input);
  render(harness.element(input?.disabled ?? false, undefined));
  return harness;
}

function renderPickerWithTerminalLogin(
  input: RenderPickerInput,
): PickerHarness {
  const harness = pickerHarness(input);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      {harness.element(false, undefined)}
    </QueryClientProvider>,
  );
  return harness;
}

function renderPickerWith(
  input: RenderPickerInput | undefined,
  surface: UltracodeSurface,
): PickerHarness {
  const harness = pickerHarnessWith(input, surface);
  render(harness.element(input?.disabled ?? false, undefined));
  return harness;
}

async function openPicker(): Promise<HTMLInputElement> {
  return openPickerByTriggerName(/^GPT-5\.5/);
}

async function openPickerByTriggerName(
  triggerName: string | RegExp,
): Promise<HTMLInputElement> {
  fireEvent.click(screen.getByRole("button", { name: triggerName }));
  // The search label is scope-aware ("Search Codex models"), so match the stem.
  const input = await screen.findByRole("textbox", { name: /^Search/ });
  return input as HTMLInputElement;
}

function claudeProfilesForDropdown(): ProviderCliState["profiles"] {
  return [
    {
      profileId: "ambient",
      enabled: true,
      kind: "ambient",
      authType: "oauth",
      label: "Terminal account",
      auth: {
        status: "authenticated",
        badgeText: null,
        label: null,
        detail: null,
      },
      identity: null,
      usageUpdatedAt: null,
      rateLimitStatus: "unknown",
      rateLimitLimitedScopes: null,
      duplicateOfProfileId: null,
      accentColor: null,
      ambientDriftNotice: null,
    },
    {
      profileId: "work-profile",
      enabled: true,
      kind: "managed",
      authType: "oauth",
      label: "Work",
      auth: {
        status: "authenticated",
        badgeText: null,
        label: null,
        detail: null,
      },
      identity: null,
      usageUpdatedAt: null,
      rateLimitStatus: "unknown",
      rateLimitLimitedScopes: null,
      duplicateOfProfileId: null,
      accentColor: null,
      ambientDriftNotice: null,
    },
  ];
}

describe("<HarnessModelPicker />", () => {
  beforeEach(() => {
    installCatalog();
    queryMock.harnessesUpdatedAt = 0;
    queryMock.providersUpdatedAt = 0;
    queryMock.harnessesLoading = false;
    queryMock.harnessesError = null;
    queryMock.catalogHarnessesLoading = false;
    queryMock.modelsLoading = false;
    queryMock.providerStates = [];
    queryMock.removedProfiles = undefined;
    queryMock.providerStatesByClient = new Map();
    queryMock.harnessesByClient = new Map();
    queryMock.modelsByClient = new Map();
    queryMock.selectedModelsByProfile = new Map();
    queryMock.refusedModelSlots = new Map();
    queryMock.heldModelHarnesses.clear();
    queryMock.catalogHarnessesByClient = new Map();
    queryMock.unresolvedHostIds = new Set();
    queryMock.endpointAbsentHostIds = new Set();
    queryMock.reachabilityByHost = new Map();
    queryMock.concreteDefaultHostId = null;
    queryMock.cloneCatalogOnRead = false;
    queryMock.terminalLoginRequests = [];
    queryMock.calls.harnesses = [];
    queryMock.calls.harnessClients = [];
    queryMock.calls.catalog = [];
    queryMock.calls.catalogClients = [];
    queryMock.calls.models = [];
    queryMock.calls.modelClients = [];
    queryMock.calls.modelProfiles = [];
    queryMock.calls.modelRefetches = [];
    queryMock.calls.providers = [];
    queryMock.calls.commands = [];
    queryMock.calls.ensurePack = [];
    queryMock.calls.refresh = [];
    profileUsageHookMock.runTargetHostIds = [];
    profileUsageHookMock.calls = [];
    openSettingsMock.mockClear();
    useProvidersFocusStore.getState().clearFocusHarnessId();
    useKeybindingStore.getState().resetAll();
    // Memory is a module singleton read by `commitSelection`; reset so a
    // seeded record can't leak between tests.
    useComposerHarnessMemoryStore.getState().resetForTests();
    useProviderProfileAddFlowStore.getState().close();
    useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
  });

  afterEach(() => {
    resetNegotiatedManifests();
    vi.restoreAllMocks();
    cleanup();
    resetActiveModelPickerForTests();
    resetPaneActivationFocusIntentsForTests();
    useKeybindingStore.getState().resetAll();
    useComposerHarnessMemoryStore.getState().resetForTests();
    useProviderProfileAddFlowStore.getState().close();
  });

  it("opens on a harness's models from outside without changing the selected agent", async () => {
    const traycer: HarnessOption = {
      ...CLAUDE_HARNESS,
      id: "traycer",
      label: "Traycer",
      modes: ["gui"],
    };
    const models = [
      model({
        harnessId: "traycer",
        slug: "traycer-model",
        label: "Traycer test model",
      }),
    ];
    queryMock.harnesses.push(traycer);
    queryMock.catalogHarnesses.push(catalogHarness(traycer, models));
    queryMock.selectedModelsByHarness.set("traycer", models);
    const selection: HarnessModelSelection = {
      ...defaultSelection(),
      harnessId: "claude",
      modelSlug: "claude-opus-4-7",
    };
    const openRef: RefObject<OpenForHarness | null> = { current: null };
    const harness = renderPicker({ selection, openForHarnessRef: openRef });

    act(() => openRef.current?.("traycer"));

    expect(
      await screen.findByRole("textbox", { name: "Search Traycer models" }),
    ).not.toBeNull();
    expect(
      screen
        .getByRole("tab", { name: "Traycer" })
        .getAttribute("aria-selected"),
    ).toBe("true");
    expect(
      screen.getByRole("option", { name: /Traycer test model/ }),
    ).not.toBeNull();
    expect(harness.store.getState().values.selection).toEqual(selection);
  });

  it("opens imperatively on the sole signed-in saved account when Terminal is signed out", async () => {
    const workModels = [
      model({
        harnessId: "claude",
        slug: "claude-work-only",
        label: "Claude Work only",
      }),
    ];
    queryMock.providerStates = [
      providerCliStateWithProfiles({
        providerId: "claude-code",
        profiles: claudeProfilesForDropdown().map((profile) =>
          profile.kind === "ambient"
            ? {
                ...profile,
                auth: { ...profile.auth, status: "unauthenticated" },
              }
            : profile,
        ),
      }),
    ];
    queryMock.selectedModelsByProfile.set("claude:work-profile", workModels);
    const selection: HarnessModelSelection = {
      harnessId: "codex",
      modelSlug: "gpt-5.5",
      profileId: null,
    };
    const openRef: RefObject<OpenForHarness | null> = { current: null };
    const harness = renderPicker({ selection, openForHarnessRef: openRef });

    act(() => openRef.current?.("claude"));

    expect(
      await screen.findByRole("textbox", { name: "Search Claude models" }),
    ).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "Claude profile: Work" }),
    ).not.toBeNull();
    expect(
      screen
        .getByRole("menuitem", { name: "Work" })
        .getAttribute("aria-current"),
    ).toBe("true");

    fireEvent.click(
      await screen.findByRole("option", { name: "Claude Work only" }),
    );

    expect(harness.store.getState().values.selection).toEqual({
      harnessId: "claude",
      modelSlug: "claude-work-only",
      profileId: "work-profile",
    });
  });

  it("shows the selected harness, effort, fast mode, profile, and shortcut in the trigger tooltip", async () => {
    const shortcut = formatChordForDisplay("ctrl+alt+m");
    useKeybindingStore
      .getState()
      .setBinding("composer.model-picker.toggle", "ctrl+alt+m");
    queryMock.providerStates = [
      providerCliStateWithProfiles({
        providerId: "codex",
        profiles: [
          {
            profileId: "ambient",
            enabled: true,
            kind: "ambient",
            authType: "oauth",
            label: "Terminal account",
            auth: {
              status: "authenticated",
              badgeText: null,
              label: null,
              detail: null,
            },
            identity: null,
            usageUpdatedAt: null,
            rateLimitStatus: "unknown",
            rateLimitLimitedScopes: null,
            duplicateOfProfileId: null,
            accentColor: null,
            ambientDriftNotice: null,
          },
          {
            profileId: "work-profile",
            enabled: true,
            kind: "managed",
            authType: "oauth",
            label: "Work",
            auth: {
              status: "authenticated",
              badgeText: null,
              label: null,
              detail: null,
            },
            identity: null,
            usageUpdatedAt: null,
            rateLimitStatus: "unknown",
            rateLimitLimitedScopes: null,
            duplicateOfProfileId: null,
            accentColor: null,
            ambientDriftNotice: null,
          },
        ],
      }),
    ];
    renderPicker({
      selection: {
        harnessId: "codex",
        modelSlug: "gpt-5.5",
        profileId: "work-profile",
      },
      reasoning: "high",
      serviceTier: "fast",
      withServiceTier: true,
      storeModelsProfileId: "work-profile",
      storeModels: [
        model({
          slug: "gpt-5.5",
          label: "GPT-5.5",
          supportedReasoningEfforts: [
            { id: "low", label: "Low", description: null },
            { id: "high", label: "High", description: null },
          ],
          supportedServiceTiers: [
            { id: "standard", label: "Standard", description: null },
            { id: "fast", label: "Fast", description: null },
          ],
          defaultServiceTier: "standard",
        }),
      ],
    });

    const trigger = screen.getByRole("button", {
      name: "GPT-5.5, Thinking High, Fast on, Work",
    });
    expect(trigger.getAttribute("title")).toBeNull();
    fireEvent.focus(trigger);

    const tooltipText = (await screen.findByRole("tooltip")).textContent;
    expect(tooltipText).toContain("GPT-5.5");
    expect(tooltipText).toContain("Harness");
    expect(tooltipText).toContain("Codex");
    expect(tooltipText).toContain("Effort");
    expect(tooltipText).toContain("High");
    expect(tooltipText).toContain("Fast");
    expect(tooltipText).toContain("Fast on");
    expect(tooltipText).toContain("Profile");
    expect(tooltipText).toContain("Work");
    expect(tooltipText).toContain("Shortcut");
    expect(tooltipText).toContain(shortcut);
  });

  // Layout ▸ Composer ▸ Reasoning level. The picker reads it and both chips
  // that mount this picker follow, so the setting is proven where it is read
  // rather than only on the trigger in isolation.
  it("draws the effort as bars, and spells the position out in the tooltip, when the layout setting asks for bars", async () => {
    useLayoutStore.getState().setRegionValues("model", { style: "bars" });
    renderPicker({
      selection: {
        harnessId: "codex",
        modelSlug: "gpt-5.5",
        profileId: null,
      },
      reasoning: "high",
      storeModels: [
        model({
          slug: "gpt-5.5",
          label: "GPT-5.5",
          supportedReasoningEfforts: [
            { id: "minimal", label: "Minimal", description: null },
            { id: "low", label: "Low", description: null },
            { id: "high", label: "High", description: null },
            { id: "max", label: "Max", description: null },
          ],
        }),
      ],
    });

    const glyph = screen.getByRole("img", { name: "Thinking: High (3 of 4)" });
    expect(
      Array.from(glyph.querySelectorAll("rect")).map((bar) =>
        bar.getAttribute("data-filled"),
      ),
    ).toEqual(["true", "true", "true", "false"]);

    const trigger = screen.getByRole("button", {
      name: "GPT-5.5, Thinking High",
    });
    expect(trigger.textContent).not.toContain("High");
    fireEvent.focus(trigger);

    const tooltipText = (await screen.findByRole("tooltip")).textContent;
    expect(tooltipText).toContain("Effort");
    expect(tooltipText).toContain("High (3 of 4)");
  });

  it("draws no glyph, and the bare effort in the tooltip, on the default text setting", async () => {
    renderPicker({
      selection: {
        harnessId: "codex",
        modelSlug: "gpt-5.5",
        profileId: null,
      },
      reasoning: "high",
      storeModels: [
        model({
          slug: "gpt-5.5",
          label: "GPT-5.5",
          supportedReasoningEfforts: [
            { id: "minimal", label: "Minimal", description: null },
            { id: "low", label: "Low", description: null },
            { id: "high", label: "High", description: null },
            { id: "max", label: "Max", description: null },
          ],
        }),
      ],
    });

    expect(screen.queryByRole("img")).toBeNull();
    const trigger = screen.getByRole("button", {
      name: "GPT-5.5, Thinking High",
    });
    expect(trigger.textContent).toContain("High");
    fireEvent.focus(trigger);

    const tooltipText = (await screen.findByRole("tooltip")).textContent;
    expect(tooltipText).toContain("Effort");
    expect(tooltipText).not.toContain("3 of 4");
  });

  // Seed the per-harness memory so a switch / pick restores a known record.
  function recordMemory(input: {
    readonly harnessId: ProviderId;
    readonly model: string;
    readonly reasoningEffort: string | null;
    readonly serviceTier: string | null;
  }): void {
    useComposerHarnessMemoryStore.getState().record(TEST_HOST_ID, {
      ultracode: false,
      harnessId: input.harnessId,
      model: input.model,
      permissionMode: "supervised",
      reasoningEffort: input.reasoningEffort,
      serviceTier: input.serviceTier,
      agentMode: "regular",
      profileId: null,
    });
  }

  // Simulate the hook reloading the committed harness's catalog into the store
  // (the picker itself never pushes catalog; `useComposerToolbarStore` does).
  function pushStoreCatalog(
    store: ComposerToolbarStore,
    modelsHarnessId: ProviderId,
    models: ReadonlyArray<ModelOption>,
    modelsProfileId: string | null,
  ): void {
    act(() => {
      store.getState().setCatalog({
        hostId: TEST_HOST_ID,
        harnesses: undefined,
        modelsHarnessId,
        modelsProfileId,
        models,
        modelsLoaded: true,
        modelsFailed: false,
        chatLineCarriesAutoMode: null,
        ultracodeCarried: false,
        keepsUnavailablePick: false,
      });
    });
  }

  it("opens with one search input, a provider rail, and selected provider rows", async () => {
    renderPicker(undefined);

    const input = await openPicker();

    await waitFor(() => {
      expect(document.activeElement).toBe(input);
    });
    expect(
      screen.getByRole("tablist", { name: "Model providers" }),
    ).not.toBeNull();
    expect(
      screen.getByRole("tab", { name: "Codex" }).getAttribute("aria-selected"),
    ).toBe("true");
    const activeRail = screen.getByRole("tab", { name: "Codex" });
    const inactiveRail = screen.getByRole("tab", { name: "Claude" });
    expect(activeRail.className).toContain("bg-primary/10");
    expect(activeRail.className).toContain("ring-primary/25");
    // Only the inactive rail carries a hover fill, and it must be a
    // foreground alpha: the picker lives in a `PopoverContent`, and every
    // preset dark defines `--muted` as that surface, so a muted hover is no
    // hover at all there.
    expect(activeRail.className).not.toContain("hover:bg-foreground/");
    expect(inactiveRail.className).toContain("hover:bg-foreground/");
    expect(inactiveRail.className).not.toContain("bg-muted");
    expect(inactiveRail.className).not.toContain("bg-primary/10");
    expect(
      screen
        .getByRole("option", { name: /GPT-5\.5/ })
        .getAttribute("aria-selected"),
    ).toBe("true");
    expect(screen.getByText("GPT-4.1")).not.toBeNull();
    expect(screen.queryByText("Claude Sonnet 4.6")).toBeNull();
  });

  it("keeps a revalidating provider's rows on screen and its rail entry pickable", async () => {
    // The host's availability cache lapses every 30 s; the catalog call that
    // follows re-probes in the background and reports `availabilityPending`
    // with the last settled verdict intact (`available: true`). That is a
    // background refresh - the rows the user is looking at must not be
    // replaced by a spinner, and the rail must stay clickable, or the picker
    // blanks for the length of the probe.
    const revalidating = { availabilityPending: true } as const;
    const codex = codexModels();
    const claude = claudeModels();
    queryMock.harnesses = [
      { ...CODEX_HARNESS, ...revalidating },
      { ...CLAUDE_HARNESS, ...revalidating },
    ];
    queryMock.catalogHarnesses = [
      catalogHarness({ ...CODEX_HARNESS, ...revalidating }, codex),
      catalogHarness({ ...CLAUDE_HARNESS, ...revalidating }, claude),
    ];
    queryMock.selectedModelsByHarness = new Map([
      ["codex", codex],
      ["claude", claude],
    ]);
    renderPicker(undefined);

    await openPicker();

    expect(screen.getByRole("option", { name: /GPT-5\.5/ })).not.toBeNull();
    expect(screen.getByText("GPT-4.1")).not.toBeNull();
    expect(screen.queryByText("Loading models")).toBeNull();
    const claudeRail = screen.getByRole("tab", { name: "Claude" });
    expect(claudeRail.getAttribute("aria-disabled")).toBeNull();

    // ...and switching to the other revalidating provider still commits.
    fireEvent.click(claudeRail);
    expect(screen.getByText("Claude Sonnet 4.6")).not.toBeNull();
    expect(claudeRail.getAttribute("aria-selected")).toBe("true");
  });

  it("loads a browsed managed profile catalog while the ambient catalog is pending with cached rows", async () => {
    const ambientModels = codexModels();
    const managedModels = [
      model({ slug: "gpt-work-only", label: "GPT Work only" }),
    ];
    const pendingCodex = { ...CODEX_HARNESS, availabilityPending: true };
    queryMock.harnesses = [pendingCodex, CLAUDE_HARNESS];
    queryMock.catalogHarnesses = [
      catalogHarness(pendingCodex, ambientModels),
      catalogHarness(CLAUDE_HARNESS, claudeModels()),
    ];
    queryMock.selectedModelsByHarness = new Map([
      ["codex", ambientModels],
      ["claude", claudeModels()],
    ]);
    queryMock.selectedModelsByProfile.set("codex:work-profile", managedModels);
    queryMock.providerStates = [
      providerCliStateWithProfiles({
        providerId: "codex",
        profiles: claudeProfilesForDropdown(),
      }),
    ];
    renderPicker(undefined);

    await openPicker();
    fireEvent.click(screen.getByRole("menuitem", { name: "Work" }));

    await waitFor(() => {
      expect(
        screen.getByRole("option", { name: /^GPT Work only/ }),
      ).not.toBeNull();
    });
    expect(
      queryMock.calls.modelProfiles.some(
        (call) =>
          call.harnessId === "codex" &&
          call.profileId === "work-profile" &&
          call.enabled,
      ),
    ).toBe(true);
    expect(screen.queryByRole("option", { name: /GPT-5\.5/ })).toBeNull();
  });

  it("shows 'Loading models' - never the Add API key CTA - for a cold, still-pending API-key provider with no settled verdict yet", async () => {
    // Unlike `OPENROUTER_HARNESS`'s default fixture (settled unavailable, an
    // attached error), this provider has never settled: still probing, no
    // error yet. `ModelRowsState` must resolve this as "loading", not
    // "unavailable" - the CTA is for a settled negative, and showing it here
    // would send the user to add a key for a provider that might turn out to
    // be available a moment later.
    //
    // A harness this unsettled (`availabilityPending && !available`) renders
    // its rail tab INERT (`harnessAvailabilityUnsettled` in
    // `harness-rail-providers.ts`) - a spinner, an accessible name suffixed
    // "— loading…", and no click that switches/browses it - so this lands on
    // it via the composer's OWN initial selection instead of opening
    // elsewhere and clicking its tab. `resolveActiveProviderId` still lands
    // there because a keyless `requiresApiKey` provider counts as "degraded"
    // (browsable without committing) independent of `availabilityPending`.
    const pendingOpenRouter: HarnessOption = {
      ...OPENROUTER_HARNESS,
      available: false,
      availabilityPending: true,
      error: null,
    };
    queryMock.harnesses = [CODEX_HARNESS, CLAUDE_HARNESS, pendingOpenRouter];
    queryMock.catalogHarnesses = [
      catalogHarness(CODEX_HARNESS, codexModels()),
      catalogHarness(CLAUDE_HARNESS, claudeModels()),
      catalogHarness(pendingOpenRouter, []),
    ];
    queryMock.selectedModelsByHarness = new Map([
      ["codex", codexModels()],
      ["claude", claudeModels()],
      ["openrouter", []],
    ]);

    renderPicker({
      selection: { harnessId: "openrouter", modelSlug: "", profileId: null },
    });
    // No model resolves for the cold selection, so the trigger falls back to
    // its generic label - the same one "falls back to a RUNNABLE provider
    // rather than the first degraded one" above opens through.
    await openPickerByTriggerName("Select model");

    // The unsettled tab's accessible name is suffixed ("OpenRouter —
    // loading…"), not the plain label - match the start rather than the
    // full string.
    expect(
      screen
        .getByRole("tab", { name: /^OpenRouter/ })
        .getAttribute("aria-selected"),
    ).toBe("true");
    expect(screen.getByText("Loading models")).not.toBeNull();
    expect(screen.queryByText("Connect OpenRouter")).toBeNull();
    expect(screen.queryByRole("button", { name: "Add API key" })).toBeNull();
  });

  it("shows the Add API key CTA - not the loading spinner - for a still-pending provider that already carries an error", async () => {
    // Same unsettled shape as the previous test (`availabilityPending: true`,
    // `available: false`), but this probe has already come back with a
    // reason. `ModelRowsState`'s pending-loading branch now requires
    // `provider.error === null`, so a pending row that already carries an
    // error must fall through to `unavailableProviderState`'s CTA instead of
    // spinning forever on a verdict that already arrived.
    const pendingWithError: HarnessOption = {
      ...OPENROUTER_HARNESS,
      available: false,
      availabilityPending: true,
      error: "OpenRouter needs an API key",
    };
    queryMock.harnesses = [CODEX_HARNESS, CLAUDE_HARNESS, pendingWithError];
    queryMock.catalogHarnesses = [
      catalogHarness(CODEX_HARNESS, codexModels()),
      catalogHarness(CLAUDE_HARNESS, claudeModels()),
      catalogHarness(pendingWithError, []),
    ];
    queryMock.selectedModelsByHarness = new Map([
      ["codex", codexModels()],
      ["claude", claudeModels()],
      ["openrouter", []],
    ]);

    renderPicker({
      selection: { harnessId: "openrouter", modelSlug: "", profileId: null },
    });
    await openPickerByTriggerName("Select model");

    expect(
      screen
        .getByRole("tab", { name: /^OpenRouter/ })
        .getAttribute("aria-selected"),
    ).toBe("true");
    expect(screen.queryByText("Loading models")).toBeNull();
    expect(screen.getByRole("button", { name: "Add API key" })).not.toBeNull();
  });

  it("targeted-fetches a cold provider that reports available while still revalidating (no cached models yet), but skips the fetch for one that already carries retained warm models", async () => {
    // `useBrowsedProviderCatalogEntry`'s fetch gate: `entry.available &&
    // (!entry.availabilityPending || entry.models.length === 0)`. A
    // synthesized positive from pending-retention (models already cached)
    // must not re-fetch; a genuine positive verdict with nothing cached yet
    // (e.g. the host's FIRST probe already reports available while still
    // finishing up) still needs this targeted cold-cache load, or the row
    // would sit "available" with an empty list forever.
    const coldPendingPositive: HarnessOption = {
      ...DROID_HARNESS,
      availabilityPending: true,
    };
    const warmPendingPositive: HarnessOption = {
      ...CURSOR_HARNESS,
      availabilityPending: true,
    };
    const cursorModels = [
      model({
        harnessId: "cursor",
        slug: "cursor-fast",
        label: "Cursor Fast",
      }),
    ];
    queryMock.harnesses = [
      CODEX_HARNESS,
      CLAUDE_HARNESS,
      coldPendingPositive,
      warmPendingPositive,
    ];
    queryMock.catalogHarnesses = [
      catalogHarness(CODEX_HARNESS, codexModels()),
      catalogHarness(CLAUDE_HARNESS, claudeModels()),
      catalogHarness(coldPendingPositive, []),
      catalogHarness(warmPendingPositive, cursorModels),
    ];
    queryMock.selectedModelsByHarness = new Map([
      ["codex", codexModels()],
      ["claude", claudeModels()],
      ["droid", []],
      ["cursor", cursorModels],
    ]);

    renderPicker(undefined);
    await openPicker();

    fireEvent.click(screen.getByRole("tab", { name: "Droid" }));
    expect(
      queryMock.calls.models.filter((call) => call.harnessId === "droid").at(-1)
        ?.enabled,
    ).toBe(true);

    fireEvent.click(screen.getByRole("tab", { name: "Cursor" }));
    expect(
      queryMock.calls.models
        .filter((call) => call.harnessId === "cursor")
        .at(-1)?.enabled,
    ).toBe(false);
  });

  it("shows a deprecated-model badge with its notice as a tooltip", async () => {
    const deprecationNotice =
      "Claude Sonnet 4.6 is deprecated in favor of Claude Sonnet 5 and " +
      "will be removed from Traycer on 2026-08-31. Switch to Claude Sonnet 5.";
    installClaudeCatalog([
      model({
        harnessId: "claude",
        slug: "claude-sonnet-5",
        label: "Claude Sonnet 5",
      }),
      model({
        harnessId: "claude",
        slug: "claude-sonnet-4-6",
        label: "Claude Sonnet 4.6",
        deprecationNotice,
      }),
    ]);
    renderPicker({
      selection: {
        harnessId: "claude",
        modelSlug: "claude-sonnet-5",
        profileId: null,
      },
    });

    await openPickerByTriggerName("Claude Sonnet 5");

    // Exactly one row is flagged deprecated - getByText throws on more than
    // one match, so this also covers that the active (non-deprecated) model
    // does NOT carry the badge.
    expect(screen.getByText("Deprecated")).not.toBeNull();

    // The tooltip is anchored to the row button (keyboard-reachable), not the
    // inner badge span - focus the option itself, the same way a Tab press
    // would.
    fireEvent.focus(screen.getByRole("option", { name: /Claude Sonnet 4\.6/ }));
    expect((await screen.findByRole("tooltip")).textContent).toBe(
      deprecationNotice,
    );
  });

  it("opens the virtualized provider list at a far-down selected model", async () => {
    installClaudeCatalog(longClaudeModels());
    renderPicker({
      selection: {
        harnessId: "claude",
        modelSlug: "claude-model-32",
        profileId: null,
      },
    });

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Claude Model 32" }),
      ).not.toBeNull();
    });
    await openPickerByTriggerName("Claude Model 32");

    await waitFor(() => {
      expect(
        screen
          .getByRole("option", { name: /Claude Model 32/ })
          .getAttribute("aria-selected"),
      ).toBe("true");
    });
  });

  it("does not use row-level scrollIntoView after a browsing rerender", async () => {
    installLegendListTestClock();
    queryMock.cloneCatalogOnRead = true;
    const scrollSpy = vi
      .spyOn(Element.prototype, "scrollIntoView")
      .mockImplementation(() => undefined);
    renderPicker({
      selection: {
        harnessId: "claude",
        modelSlug: "claude-sonnet-4-6",
        profileId: null,
      },
    });

    await openPickerByTriggerName("Claude Sonnet 4.6");
    const selectedRow = screen.getByRole("option", {
      name: /Claude Sonnet 4\.6/,
    });

    expect(selectedRow.getAttribute("aria-selected")).toBe("true");
    const scrollCallCount = scrollSpy.mock.calls.length;

    fireEvent.mouseEnter(
      screen.getByRole("option", { name: /Claude Opus 4\.7/ }),
    );

    await advanceLegendListTime(50);
    expect(scrollSpy).toHaveBeenCalledTimes(scrollCallCount);
  });

  it("commits a switch to the browsed provider from the rail", async () => {
    const { selections } = renderPicker(undefined);

    await openPicker();
    fireEvent.click(screen.getByRole("tab", { name: "Claude" }));

    // An AVAILABLE rail click now COMMITS the switch (was browse-only). No memory
    // for Claude, so the harness commits with an unresolved model (the store
    // resolves the first model once its catalog loads); the rail still rebases.
    expect(selections.at(-1)?.harnessId).toBe("claude");
    expect(screen.getByText("Claude Sonnet 4.6")).not.toBeNull();
    expect(
      screen.getByRole("tab", { name: "Claude" }).getAttribute("aria-selected"),
    ).toBe("true");
  });

  it("keeps the rail and searches within the active harness when typing", async () => {
    renderPicker(undefined);

    const input = await openPicker();
    fireEvent.change(input, { target: { value: "4.1" } });

    // Rail stays mounted - search is local to the active harness, not global.
    expect(
      screen.getByRole("tablist", { name: "Model providers" }),
    ).not.toBeNull();
    // Matches are scoped to Codex: GPT-4.1 shows, GPT-5.5 is filtered out, and
    // no other harness's models leak in.
    expect(screen.getByRole("option", { name: /GPT-4\.1/ })).not.toBeNull();
    // GPT-5.5 still labels the trigger button, so assert on the list option only.
    expect(screen.queryByRole("option", { name: /GPT-5\.5/ })).toBeNull();
    expect(screen.queryByText("Claude Sonnet 4.6")).toBeNull();
  });

  it("selects the preferred model row as its concrete slug", async () => {
    const { selections } = renderPicker(undefined);

    await openPicker();
    fireEvent.click(screen.getByRole("option", { name: /GPT-5\.5/ }));

    expect(selections).toEqual([
      { harnessId: "codex", modelSlug: "gpt-5.5", profileId: null },
    ]);
  });

  it("closes and blocks selection when disabled while already open", async () => {
    const harness = pickerHarness(undefined);
    const view = render(harness.element(false, undefined));

    await openPicker();
    view.rerender(harness.element(true, undefined));

    await waitFor(() => {
      expect(screen.queryByRole("textbox", { name: /^Search/ })).toBeNull();
    });
    view.rerender(harness.element(false, undefined));

    expect(screen.queryByRole("textbox", { name: /^Search/ })).toBeNull();
    expect(harness.selections).toEqual([]);
  });

  it("detaches harness queries while inactive", () => {
    renderPicker({ activityEnabled: false });

    expect(queryMock.calls.harnesses.at(-1)).toEqual({
      enabled: false,
      subscribed: false,
    });
    expect(queryMock.calls.models.at(-1)).toEqual({
      harnessId: "codex",
      workingDirectory: null,
      enabled: false,
      subscribed: false,
    });
    expect(queryMock.calls.catalog.at(-1)).toEqual({
      workingDirectory: null,
      enabled: false,
      subscribed: false,
    });
    expect(queryMock.calls.providers.at(-1)).toEqual({
      enabled: false,
      subscribed: false,
    });
  });

  it("opens on the first click when both pickers are closed and its pane is inactive", async () => {
    const harness = pickerHarness(undefined);
    render(<ColdInactivePanePicker harness={harness} />);

    const trigger = screen.getByRole("button", { name: "Select model" });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByTestId("cold-inactive-pane").dataset.active).toBe(
      "false",
    );

    fireEvent.pointerDown(trigger);
    trigger.focus();
    fireEvent.click(trigger);

    const input = await screen.findByRole("textbox", { name: /^Search/ });
    expect(input).toBe(document.activeElement);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByTestId("cold-inactive-pane").dataset.active).toBe(
      "true",
    );
  });

  it("keeps provider state warm before opening the picker", () => {
    renderPicker(undefined);

    expect(queryMock.calls.providers.at(-1)).toEqual({
      enabled: true,
      subscribed: true,
    });
  });

  // Coverage: the picker's harness rail, model rows, and refresh button
  // all resolve through the composer's run-target host, never the app-wide
  // default - a regression back to the old default-host resolution would
  // render THIS test's `installCatalog()` fixture (GPT-5.5 etc.) instead of
  // host-b's, and would invalidate "default" instead of "host-b" on refresh.
  it("resolves the rail, model rows, and refresh target from the run-target host (host-b), not the app-wide default", async () => {
    const hostBModels = [
      model({ slug: "host-b-model", label: "Host B Model" }),
    ];
    queryMock.harnessesByClient.set("host-b", [CODEX_HARNESS]);
    queryMock.catalogHarnessesByClient.set("host-b", [
      catalogHarness(CODEX_HARNESS, hostBModels),
    ]);
    queryMock.modelsByClient.set("host-b", new Map([["codex", hostBModels]]));
    queryMock.providerStatesByClient.set("host-b", [
      providerCliStateWithProfiles({ providerId: "codex", profiles: [] }),
    ]);

    renderPicker({
      createProfileHostId: "host-b",
      selection: {
        harnessId: "codex",
        modelSlug: "host-b-model",
        profileId: null,
      },
    });

    // The trigger and the rows reflect host-b's catalog - never the default
    // host's `installCatalog()` fixture, which has no "Host B Model" and no
    // "host-b-model" slug.
    await openPickerByTriggerName(/^Host B Model/);
    expect(screen.getByRole("option", { name: /Host B Model/ })).not.toBeNull();
    expect(screen.queryByRole("option", { name: /GPT-5\.5/ })).toBeNull();

    fireEvent.click(
      screen.getByRole("button", { name: "Refresh providers & models" }),
    );

    await waitFor(() => expect(queryMock.calls.refresh.at(-1)).toBe("host-b"));
    expect(queryMock.calls.refresh).not.toContain("default");
  });

  it("resolves the rail, model rows, and refresh target from the app-wide default host when runTargetHostId is null (unchanged behavior)", async () => {
    renderPicker(undefined);

    await openPicker();
    expect(screen.getByRole("option", { name: /GPT-5\.5/ })).not.toBeNull();

    fireEvent.click(
      screen.getByRole("button", { name: "Refresh providers & models" }),
    );

    await waitFor(() => expect(queryMock.calls.refresh.at(-1)).toBe("default"));
  });

  it("disables rail refresh with the host-starting reason while the RPC endpoint is absent", async () => {
    queryMock.endpointAbsentHostIds.add("booting-host");
    renderPicker({ createProfileHostId: "booting-host" });

    await openPicker();
    const refreshButton = screen.getByRole("button", {
      name: "Refresh providers & models — booting-host is starting",
    });
    expect(refreshButton.hasAttribute("disabled")).toBe(true);

    fireEvent.click(refreshButton);
    expect(queryMock.calls.refresh).not.toContain("booting-host");
  });

  it("surfaces a confirmed remote outage before a provider-catalog error", async () => {
    queryMock.harnesses = [];
    queryMock.catalogHarnesses = [];
    queryMock.selectedModelsByHarness = new Map();
    queryMock.reachabilityByHost.set("remote-offline", {
      status: "unreachable",
      hostLabel: "Remote Mac",
      unavailability: "offline",
    });
    renderPicker({ createProfileHostId: "remote-offline" });

    await openPickerByTriggerName(/^Select model/);
    screen.getByRole("option", { name: "Remote Mac is offline" });
    const refreshButton = screen.getByRole("button", {
      name: "Refresh providers & models — Remote Mac is offline",
    });
    expect(refreshButton.hasAttribute("disabled")).toBe(true);
    expect(
      screen.queryByRole("option", { name: "Couldn't load providers" }),
    ).toBeNull();
  });

  it("hides unavailable providers that are not recoverable from the rail", async () => {
    renderPicker(undefined);

    await openPicker();

    // OpenCode is unavailable → hidden entirely, not greyed.
    expect(
      screen.queryByRole("tab", { name: "OpenCode unavailable" }),
    ).toBeNull();
    expect(screen.queryByRole("tab", { name: "OpenCode" })).toBeNull();
    // Available providers remain selectable.
    expect(screen.getByRole("tab", { name: "Codex" })).not.toBeNull();
    expect(screen.getByRole("tab", { name: "Claude" })).not.toBeNull();
  });

  it("orders the rail by provider defaults, keeping degraded providers in place", async () => {
    const codex = codexModels();
    const claude = claudeModels();
    queryMock.harnesses = [
      OPENROUTER_HARNESS,
      CURSOR_HARNESS,
      CLAUDE_HARNESS,
      DROID_HARNESS,
      CODEX_HARNESS,
      OPENCODE_HARNESS,
    ];
    queryMock.catalogHarnesses = [
      catalogHarness(OPENROUTER_HARNESS, []),
      catalogHarness(CURSOR_HARNESS, []),
      catalogHarness(CLAUDE_HARNESS, claude),
      catalogHarness(DROID_HARNESS, []),
      catalogHarness(CODEX_HARNESS, codex),
      catalogHarness(OPENCODE_HARNESS, []),
    ];
    queryMock.selectedModelsByHarness = new Map([
      ["codex", codex],
      ["claude", claude],
      ["cursor", []],
      ["droid", []],
      ["opencode", []],
      ["openrouter", []],
    ]);

    renderPicker(undefined);

    await openPicker();
    const tabs = screen.getAllByRole("tab");

    // OpenRouter is degraded (setup required) yet HOLDS its canonical slot:
    // the old degraded sink re-sorted rows when late verdicts landed, which
    // is exactly the mid-render movement this picker no longer does. Degraded
    // is a flag on the row, never a position.
    expect(tabs.map((tab) => tab.getAttribute("aria-label"))).toEqual([
      "Codex",
      "Claude",
      "OpenRouter",
      "Droid",
      "Cursor",
    ]);
    expect(
      screen
        .getByRole("tab", { name: "OpenRouter" })
        .getAttribute("data-degraded"),
    ).toBe("true");
    const openRouterDescriptionId = screen
      .getByRole("tab", { name: "OpenRouter" })
      .getAttribute("aria-describedby");
    if (openRouterDescriptionId === null) {
      throw new Error("Expected degraded provider to have a description.");
    }
    expect(document.getElementById(openRouterDescriptionId)?.textContent).toBe(
      "Setup required",
    );
    expect(
      screen.getByRole("tab", { name: "Codex" }).getAttribute("data-degraded"),
    ).toBeNull();
  });

  // The settled UX decision, at the surface it was decided for. On a
  // first boot the host converges every enabled provider (~1.6 GB), so a rail
  // tab whose pack is still downloading is the COMMON early state - it must be
  // visible, labelled, and not selectable. The host resolver refuses the turn
  // regardless; this is the half that tells the user before they try.
  function preparingClaudeSetup(
    managedInstallState: ProviderCliState["managedInstallState"],
  ): void {
    const codex = codexModels();
    const unavailableClaude: HarnessOption = {
      ...CLAUDE_HARNESS,
      available: false,
      error: null,
    };
    queryMock.harnesses = [unavailableClaude, CODEX_HARNESS];
    queryMock.catalogHarnesses = [
      catalogHarness(unavailableClaude, []),
      catalogHarness(CODEX_HARNESS, codex),
    ];
    queryMock.selectedModelsByHarness = new Map([
      ["codex", codex],
      ["claude", []],
    ]);
    queryMock.providerStates = [
      {
        ...providerCliState({
          providerId: "claude-code",
          authStatus: "authenticated",
          apiKey: { supported: false, configured: false, source: null },
        }),
        managedInstallState,
      },
    ];
  }

  it("keeps a downloading provider visible, labelled with its percent, and not selectable", async () => {
    preparingClaudeSetup({ status: "downloading", percent: 42 });

    const { selections } = renderPicker(undefined);
    await openPicker();

    const claudeTab = screen.getByRole("tab", {
      name: "Preparing Claude… 42%",
    });
    expect(claudeTab.getAttribute("data-pack-preparing")).toBe("downloading");
    expect(claudeTab.getAttribute("aria-disabled")).toBe("true");

    // Clicking a downloading tab does nothing at all - it neither switches the
    // browsed provider nor fires a retry (there is nothing to retry).
    fireEvent.click(claudeTab);
    expect(queryMock.calls.ensurePack).toEqual([]);
    expect(selections).toEqual([]);
  });

  // Every other test in this file leaves `candidates: []`, so
  // `fallbackRunnable` has always been false and the picker's "is this provider
  // selectable" logic has only ever been exercised against packs that DO block.
  // The state below - downloading behind a runnable binary - is the common one
  // on a first boot, and it is the one the rail deliberately keeps selectable.
  // An ungated tab is an ordinary destination, so its accessible NAME is
  // the plain harness label - the progress sentence lives in its description,
  // where a number that changes every 1.5s belongs. It used to be the name, so
  // arrowing across a converging rail announced thirteen nine-word sentences.
  const PREPARING_TAB_NAME = "Claude";
  // The same fact, as the rail's non-blocking SHORT copy: one subject (the
  // managed copy updating), no percentage theatre.
  const PREPARING_TAB_DESCRIPTION = "Updating in background";

  function tabDescription(tab: HTMLElement): string {
    const id = tab.getAttribute("aria-describedby");
    expect(id).not.toBeNull();
    return document.getElementById(id ?? "")?.textContent ?? "";
  }

  function downloadingBehindRunnableBinarySetup(): void {
    const codex = codexModels();
    // available: true - the bundled binary is on disk and the host will spawn
    // it. The managed pack downloading in the background is an upgrade, not a
    // prerequisite.
    queryMock.harnesses = [CLAUDE_HARNESS, CODEX_HARNESS];
    queryMock.catalogHarnesses = [
      catalogHarness(CLAUDE_HARNESS, []),
      catalogHarness(CODEX_HARNESS, codex),
    ];
    queryMock.selectedModelsByHarness = new Map([
      ["codex", codex],
      ["claude", []],
    ]);
    queryMock.providerStates = [
      {
        ...providerCliState({
          providerId: "claude-code",
          authStatus: "authenticated",
          apiKey: { supported: false, configured: false, source: null },
        }),
        candidates: [
          {
            kind: "bundled",
            path: "/opt/traycer/resources/providers/claude/claude",
            version: "1.0.0",
            available: true,
            versionPending: false,
          },
        ],
        managedInstallState: { status: "downloading", percent: 30 },
      },
    ];
  }

  it("offers the tab of a provider downloading behind a runnable binary", async () => {
    // The PRECONDITION for the bounce below, pinned separately because it is
    // the rail's decision (`railEntryPackGated`) and not the picker's: this
    // assertion passes with or without the resolveActiveProviderId fix. The tab
    // is labelled, because the download is real and worth reporting, and NOT
    // disabled, because nothing about it stops the user running a turn - which
    // is precisely why the selection landing elsewhere was a visible bounce
    // rather than a harmless no-op.
    downloadingBehindRunnableBinarySetup();

    renderPicker(undefined);
    await openPicker();

    const claudeTab = screen.getByRole("tab", { name: PREPARING_TAB_NAME });
    expect(claudeTab.getAttribute("data-pack-preparing")).toBe("downloading");
    expect(claudeTab.getAttribute("aria-disabled")).toBeNull();
    // ...and the detail is not lost by keeping it out of the name: the
    // description still reports the install, which is the half that makes the
    // shorter name a relocation rather than a deletion.
    expect(tabDescription(claudeTab)).toContain(PREPARING_TAB_DESCRIPTION);
  });

  it("does not bounce the selection off a provider downloading behind a runnable binary", async () => {
    // The failure: the rail offered the tab, `handleRailEntryChange`
    // committed the selection, and `resolveActiveProviderId` then recomputed
    // and threw it away - so the tab visibly sprang back, once per provider,
    // until the whole ~1.6 GB queue drained. Asserted on the browsed provider
    // rather than the click handler because the bounce happened AFTER the
    // commit: a test that only checked the click would have passed throughout.
    downloadingBehindRunnableBinarySetup();

    renderPicker(undefined);
    await openPicker();

    fireEvent.click(screen.getByRole("tab", { name: PREPARING_TAB_NAME }));

    expect(
      screen
        .getByRole("tab", { name: PREPARING_TAB_NAME })
        .getAttribute("aria-selected"),
    ).toBe("true");
  });

  it("labels an unknown-progress download without inventing a percent", async () => {
    // N13: a live sibling host owns the transfer, so there is no byte count to
    // report. "0%" would read as stalled; the honest label omits it.
    preparingClaudeSetup({ status: "downloading", percent: null });

    renderPicker(undefined);
    await openPicker();

    expect(
      screen.getByRole("tab", { name: "Preparing Claude…" }),
    ).not.toBeNull();
  });

  it("makes a FAILED pack's tab a retry affordance that reaches ensurePack", async () => {
    preparingClaudeSetup({
      status: "error",
      reason: "network",
      message: "registry unreachable",
      retryAtMs: 1_700_000_000_000,
    });

    const { selections } = renderPicker(undefined);
    await openPicker();

    const claudeTab = screen.getByRole("tab", {
      name: /Claude setup failed/,
    });
    expect(claudeTab.getAttribute("data-pack-preparing")).toBe("error");
    expect(claudeTab.getAttribute("aria-disabled")).toBe("true");

    fireEvent.click(claudeTab);

    // The click is a retry, NOT a provider switch. Reaching the host through
    // `providers.ensurePack` is what marks it user-initiated.
    expect(queryMock.calls.ensurePack).toEqual(["claude-code"]);
    expect(selections).toEqual([]);
  });

  // The exception to the exception above. `unrepairable` is TERMINAL host-side:
  // the bytes verified against their signed digest and were defective anyway,
  // so the manager refuses further installs for the cell and `ensurePack` is a
  // guaranteed no-op. A clickable tab here is not a harmless dead button - it
  // is the UI promising an action the wire contract says cannot exist, and the
  // only feedback the user gets is the same failure again.
  it("withholds the retry affordance entirely for a TERMINAL unrepairable pack", async () => {
    preparingClaudeSetup({
      status: "error",
      reason: "unrepairable",
      message: "pack.json failed schema validation",
      retryAtMs: null,
    });

    const { selections } = renderPicker(undefined);
    await openPicker();

    const claudeTab = screen.getByRole("tab", {
      name: /Claude setup failed/,
    });
    expect(claudeTab.getAttribute("data-pack-preparing")).toBe("error");
    expect(claudeTab.getAttribute("aria-disabled")).toBe("true");
    // Not reachable by keyboard either - the retry WAS its only action.
    expect(claudeTab.getAttribute("tabindex")).toBe("-1");
    // The accessible name may not invite the click.
    expect(claudeTab.getAttribute("aria-label")).not.toMatch(/retry/i);
    // The hover copy lives in the tooltip now, not a `title` attribute: a
    // native `title` beside a Radix tooltip put two on one trigger. Asserting
    // its ABSENCE rather than its content keeps that fix pinned - and the
    // retry sentence itself is gated by `providerPackRetryable`, which
    // `provider-pack-readiness` tests directly.
    expect(claudeTab.getAttribute("title")).toBeNull();

    fireEvent.click(claudeTab);

    // Dead in both directions: no no-op RPC, and still not a provider switch.
    expect(queryMock.calls.ensurePack).toEqual([]);
    expect(selections).toEqual([]);
  });

  it("never opens onto a preparing provider", async () => {
    preparingClaudeSetup({ status: "downloading", percent: 5 });

    renderPicker(undefined);
    await openPicker();

    // Claude is the composer's selected harness in this suite's default
    // fixture, but it cannot be browsed while its pack is being readied - the
    // picker must land on a provider whose models it can actually list.
    expect(
      screen.getByRole("tab", { name: "Codex" }).getAttribute("aria-selected"),
    ).toBe("true");
  });

  it("falls back to a RUNNABLE provider rather than the first degraded one", async () => {
    // The last-resort branch of `resolveActiveProviderId`, reached the way a
    // cold boot reaches it: the composer's selected provider (codex, this
    // suite's default) has an availability probe still in flight, so the
    // toolbar store holds the selection there while the picker cannot browse
    // it. The picker has to choose for the user. Claude comes first in
    // canonical order but is signed out - browse-only. Landing there would
    // open onto a reauth panel while a provider that can actually run a turn
    // sits one tab over.
    //
    // Order used to answer this by accident, since degraded providers sank to
    // the bottom of the list this scans. Removing that sink (a late verdict
    // must not move a row under the cursor) is why the preference is now
    // stated in the resolver, and why this test exists.
    const codex = codexModels();
    const claude = claudeModels();
    const droid = [
      model({ harnessId: "droid", slug: "droid-core", label: "Droid Core" }),
    ];
    const probingCodex: HarnessOption = {
      ...CODEX_HARNESS,
      available: false,
      availabilityPending: true,
      error: null,
    };
    queryMock.harnesses = [probingCodex, CLAUDE_HARNESS, DROID_HARNESS];
    queryMock.catalogHarnesses = [
      catalogHarness(probingCodex, []),
      catalogHarness(CLAUDE_HARNESS, claude),
      catalogHarness(DROID_HARNESS, droid),
    ];
    queryMock.selectedModelsByHarness = new Map([
      ["codex", codex],
      ["claude", claude],
      ["droid", droid],
    ]);
    queryMock.providerStates = [
      providerCliState({
        providerId: "claude-code",
        authStatus: "unauthenticated",
        apiKey: { supported: false, configured: false, source: null },
      }),
    ];

    renderPicker(undefined);
    // The selected provider's model query is gated on its availability, so an
    // unsettled codex leaves the trigger with nothing to name.
    await openPickerByTriggerName("Select model");

    const claudeTab = screen.getByRole("tab", { name: "Claude" });
    const droidTab = screen.getByRole("tab", { name: "Droid" });
    expect(droidTab.getAttribute("aria-selected")).toBe("true");
    expect(claudeTab.getAttribute("aria-selected")).toBe("false");
    // The degraded provider keeps both its dimming and its canonical place -
    // the fix is about what gets LANDED on, not about moving anything.
    expect(claudeTab.getAttribute("data-degraded")).toBe("true");
    expect(screen.getAllByRole("tab").indexOf(claudeTab)).toBeLessThan(
      screen.getAllByRole("tab").indexOf(droidTab),
    );
  });

  it("keeps a ready provider entirely ungated while a sibling downloads", async () => {
    preparingClaudeSetup({ status: "downloading", percent: 42 });

    renderPicker(undefined);
    await openPicker();

    const codexTab = screen.getByRole("tab", { name: "Codex" });
    expect(codexTab.getAttribute("data-pack-preparing")).toBeNull();
    expect(codexTab.getAttribute("aria-disabled")).toBeNull();
  });

  it("keeps signed-out providers visible as degraded rail items", async () => {
    const codex = codexModels();
    const signedOutClaude: HarnessOption = {
      ...CLAUDE_HARNESS,
      available: false,
      error: "Claude is signed out",
    };
    queryMock.harnesses = [signedOutClaude, CODEX_HARNESS];
    queryMock.catalogHarnesses = [
      catalogHarness(signedOutClaude, []),
      catalogHarness(CODEX_HARNESS, codex),
    ];
    queryMock.selectedModelsByHarness = new Map([
      ["codex", codex],
      ["claude", []],
    ]);
    queryMock.providerStates = [
      providerCliState({
        providerId: "claude-code",
        authStatus: "unauthenticated",
        apiKey: { supported: false, configured: false, source: null },
      }),
    ];

    renderPicker(undefined);

    await openPicker();
    const claudeTab = screen.getByRole("tab", { name: "Claude" });

    expect(screen.getAllByRole("tab")).toEqual([
      screen.getByRole("tab", { name: "Codex" }),
      screen.getByRole("tab", { name: "Claude" }),
    ]);
    expect(claudeTab.getAttribute("data-degraded")).toBe("true");

    fireEvent.click(claudeTab);

    expect(
      screen.getByRole("option", { name: "Claude unavailable" }),
    ).not.toBeNull();
  });

  it("degrades a signed-out provider even while its harness is still available", async () => {
    // The Copilot-after-real-logout shape: the binary is installed, so the
    // availability probe (which never consults auth) keeps reporting
    // `available: true` - only the ambient account's definitive sign-out says
    // this provider cannot run.
    queryMock.providerStates = [
      providerCliState({
        providerId: "claude-code",
        authStatus: "unauthenticated",
        apiKey: { supported: false, configured: false, source: null },
      }),
    ];
    const { selections } = renderPicker(undefined);

    await openPicker();
    const claudeTab = screen.getByRole("tab", { name: "Claude" });
    expect(claudeTab.getAttribute("data-degraded")).toBe("true");

    // Browse-only: clicking it rebases the rail but must NOT commit a switch.
    fireEvent.click(claudeTab);
    expect(claudeTab.getAttribute("aria-selected")).toBe("true");
    expect(selections).toEqual([]);
    // ...and the panel names the reason instead of leaving the gray-out mute.
    expect(screen.getByText("Not authenticated")).not.toBeNull();
  });

  it("shows the ambient account's auth source for a single-profile provider", async () => {
    // A single-profile provider can authenticate through a credential the user
    // never handed to it (Copilot riding the GitHub CLI's login). The probe
    // names the source and account; the picker surfaces both so the state is
    // never mistaken for a stale catalog.
    const codexState = providerCliState({
      providerId: "codex",
      authStatus: "authenticated",
      apiKey: { supported: false, configured: false, source: null },
    });
    queryMock.providerStates = [
      {
        ...codexState,
        auth: {
          status: "authenticated",
          badgeText: "GitHub CLI",
          label: "Authenticated as hdkshingala",
          detail: null,
        },
      },
    ];
    renderPicker(undefined);
    await openPicker();

    expect(screen.getByText("GitHub CLI")).not.toBeNull();
    expect(screen.getByText("Authenticated as hdkshingala")).not.toBeNull();
  });

  it("keeps a provider visible when its terminal profile reports the logout before the provider summary converges", async () => {
    const codex = codexModels();
    const signedOutClaude: HarnessOption = {
      ...CLAUDE_HARNESS,
      available: false,
      error: "Claude is signed out",
    };
    queryMock.harnesses = [signedOutClaude, CODEX_HARNESS];
    queryMock.catalogHarnesses = [
      catalogHarness(signedOutClaude, []),
      catalogHarness(CODEX_HARNESS, codex),
    ];
    queryMock.selectedModelsByHarness = new Map([
      ["codex", codex],
      ["claude", []],
    ]);
    const claude = providerCliStateWithProfiles({
      providerId: "claude-code",
      profiles: claudeProfilesForDropdown().map((profile) => ({
        ...profile,
        auth: { ...profile.auth, status: "unauthenticated" },
      })),
    });
    queryMock.providerStates = [
      {
        ...claude,
        auth: { ...claude.auth, status: "unavailable" },
      },
    ];

    renderPicker(undefined);

    await openPicker();
    const claudeTab = screen.getByRole("tab", { name: "Claude" });
    expect(claudeTab.getAttribute("data-degraded")).toBe("true");
  });

  it("renders a single unlabeled rail entry when a provider has exactly one profile", async () => {
    queryMock.providerStates = [
      providerCliStateWithProfiles({
        providerId: "claude-code",
        profiles: [
          {
            profileId: "ambient",
            enabled: true,
            kind: "ambient",
            authType: "oauth",
            label: "Terminal account",
            auth: {
              status: "authenticated",
              badgeText: null,
              label: null,
              detail: null,
            },
            identity: null,
            usageUpdatedAt: null,
            rateLimitStatus: "unknown",
            rateLimitLimitedScopes: null,
            duplicateOfProfileId: null,
            accentColor: null,
            ambientDriftNotice: null,
          },
        ],
      }),
    ];

    renderPicker(undefined);
    await openPicker();

    // Byte-identical to the pre-profile rail: exactly one "Claude" tab, no
    // "Claude - <profile label>" split. OpenCode stays hidden (unavailable,
    // non-degraded), matching every other rail test's default fixture.
    expect(screen.getAllByRole("tab")).toEqual([
      screen.getByRole("tab", { name: "Codex" }),
      screen.getByRole("tab", { name: "Claude" }),
      screen.getByRole("tab", { name: "OpenRouter" }),
    ]);
  });

  it("shows a profile dropdown for a provider with 2+ profiles and commits on row click", async () => {
    queryMock.providerStates = [
      providerCliStateWithProfiles({
        providerId: "claude-code",
        profiles: [
          {
            profileId: "ambient",
            enabled: true,
            kind: "ambient",
            authType: "oauth",
            label: "Terminal account",
            auth: {
              status: "authenticated",
              badgeText: null,
              label: null,
              detail: null,
            },
            identity: null,
            usageUpdatedAt: null,
            rateLimitStatus: "unknown",
            rateLimitLimitedScopes: null,
            duplicateOfProfileId: null,
            accentColor: null,
            ambientDriftNotice: null,
          },
          {
            profileId: "work-profile",
            enabled: true,
            kind: "managed",
            authType: "oauth",
            label: "Work",
            auth: {
              status: "authenticated",
              badgeText: null,
              label: null,
              detail: null,
            },
            identity: null,
            usageUpdatedAt: null,
            rateLimitStatus: "unknown",
            rateLimitLimitedScopes: null,
            duplicateOfProfileId: null,
            accentColor: null,
            ambientDriftNotice: null,
          },
        ],
      }),
    ];
    queryMock.selectedModelsByProfile.set("claude:work-profile", [
      model({
        harnessId: "claude",
        slug: "claude-work-only",
        label: "Claude Work only",
      }),
    ]);
    const { selections } = renderPicker(undefined);

    await openPicker();

    // The rail stays one entry per provider - no more "Claude - Work" split;
    // profile switching lives in the dropdown instead.
    expect(screen.getAllByRole("tab")).toEqual([
      screen.getByRole("tab", { name: "Codex" }),
      screen.getByRole("tab", { name: "Claude" }),
      screen.getByRole("tab", { name: "OpenRouter" }),
    ]);
    // Codex (the active provider) has no registered profiles - no dropdown.
    expect(
      screen.queryByRole("button", { name: /^Codex profile:/ }),
    ).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: "Claude" }));

    // Switching to Claude reveals its dropdown, defaulting to the ambient
    // ("Local sign-in") profile.
    expect(
      screen.getByRole("button", {
        name: "Claude Opus 4.7, Local sign-in",
      }),
    ).not.toBeNull();
    await waitFor(() => {
      expect(
        screen
          .getByTestId("profile-dropdown-content")
          .getAttribute("data-has-container"),
      ).toBe("true");
    });
    expect(
      screen
        .getByRole("menuitem", { name: "Local sign-in on Unnamed computer" })
        .getAttribute("aria-current"),
    ).toBe("true");
    expect(
      screen
        .getByRole("menuitem", { name: "Work" })
        .getAttribute("aria-current"),
    ).toBeNull();

    fireEvent.click(screen.getByRole("menuitem", { name: "Work" }));

    expect(selections.at(-1)?.harnessId).toBe("claude");
    expect(selections.at(-1)?.profileId).toBe("work-profile");
    expect(
      await screen.findByRole("option", { name: "Claude Work only" }),
    ).not.toBeNull();

    // The ambient row must commit `null` - the same value every other
    // run/session-level profileId (and the composer's memory keying) use for
    // ambient - not the wire array's literal "ambient" sentinel.
    fireEvent.click(
      screen.getByRole("menuitem", {
        name: "Local sign-in on Unnamed computer",
      }),
    );
    expect(selections.at(-1)?.harnessId).toBe("claude");
    expect(selections.at(-1)?.profileId).toBeNull();
    expect(
      await screen.findByRole("option", { name: "Claude Sonnet 4.6" }),
    ).not.toBeNull();
    expect(
      screen.queryByRole("option", { name: "Claude Work only" }),
    ).toBeNull();
  });

  it("keeps an unavailable provider's profile paired with that provider when profile selection commits the browse", async () => {
    const codex = codexModels();
    const signedOutClaude: HarnessOption = {
      ...CLAUDE_HARNESS,
      available: false,
      error: "Claude is signed out",
    };
    queryMock.harnesses = [CODEX_HARNESS, signedOutClaude];
    queryMock.catalogHarnesses = [
      catalogHarness(CODEX_HARNESS, codex),
      catalogHarness(signedOutClaude, []),
    ];
    queryMock.selectedModelsByHarness = new Map([
      ["codex", codex],
      ["claude", []],
    ]);
    const claudeState = providerCliStateWithProfiles({
      providerId: "claude-code",
      profiles: claudeProfilesForDropdown().filter(
        (profile) => profile.kind === "managed",
      ),
    });
    queryMock.providerStates = [
      {
        ...claudeState,
        auth: { ...claudeState.auth, status: "unauthenticated" },
        localSignIn: { status: "signed-out", needsSignIn: false },
      },
    ];
    useComposerHarnessMemoryStore.getState().record(TEST_HOST_ID, {
      ultracode: false,
      harnessId: "claude",
      model: "claude-opus-4-7",
      permissionMode: "supervised",
      reasoningEffort: "high",
      serviceTier: null,
      agentMode: "regular",
      profileId: "work-profile",
    });
    const { store, selections } = renderPicker(undefined);

    await openPicker();
    const claudeTab = screen.getByRole("tab", { name: "Claude" });
    expect(claudeTab.getAttribute("data-degraded")).toBeNull();
    fireEvent.click(claudeTab);

    // An unavailable rail entry is browse-only, so Codex remains selected
    // until the user explicitly picks one of Claude's profiles.
    expect(store.getState().selection.harnessId).toBe("codex");
    expect(selections).toEqual([]);

    fireEvent.click(screen.getByRole("menuitem", { name: "Work" }));

    expect(store.getState().selection).toEqual({
      harnessId: "claude",
      modelSlug: "claude-opus-4-7",
      profileId: "work-profile",
    });
    expect(store.getState().reasoning).toBe("high");
    expect(
      useComposerHarnessMemoryStore
        .getState()
        .resolveLastProfile(TEST_HOST_ID, "claude"),
    ).toBe("work-profile");
    expect(
      useComposerHarnessMemoryStore.getState().byHost[TEST_HOST_ID]
        .lastProfileByHarness.codex,
    ).not.toBe("work-profile");
  });

  it.each(["older authenticated report", "current signed-out report"] as const)(
    "offers the remembered account’s own models after local sign-out with a %s",
    async (report) => {
      queryMock.harnessesUpdatedAt = 2000;
      queryMock.providersUpdatedAt =
        report === "current signed-out report" ? 3000 : 1000;
      const signedOutClaude: HarnessOption = {
        ...CLAUDE_HARNESS,
        authStatus: "unauthenticated",
      };
      queryMock.harnesses = [CODEX_HARNESS, signedOutClaude];
      queryMock.catalogHarnesses = [
        catalogHarness(CODEX_HARNESS, codexModels()),
        catalogHarness(signedOutClaude, claudeModels()),
      ];
      const profiles = claudeProfilesForDropdown();
      const work = profiles.find((profile) => profile.kind === "managed");
      if (work === undefined) throw new Error("Expected a managed profile");
      queryMock.providerStates = [
        {
          ...providerCliStateWithProfiles({
            providerId: "claude-code",
            profiles: [
              ...(report === "current signed-out report" ? [work] : profiles),
              { ...work, profileId: "personal-profile", label: "Personal" },
            ],
          }),
          ...(report === "current signed-out report" && {
            localSignIn: { status: "signed-out" as const, needsSignIn: false },
          }),
        },
      ];
      queryMock.selectedModelsByProfile.set("claude:personal-profile", [
        model({
          harnessId: "claude",
          slug: "personal-only",
          label: "Personal model",
        }),
      ]);
      useComposerHarnessMemoryStore
        .getState()
        .recordProfileSelection(TEST_HOST_ID, "claude", "personal-profile");
      const { store } = renderPicker(undefined);
      await openPicker();
      fireEvent.click(screen.getByRole("tab", { name: "Claude" }));
      fireEvent.click(screen.getByRole("option", { name: "Personal model" }));
      expect(store.getState().selection).toEqual({
        harnessId: "claude",
        profileId: "personal-profile",
        modelSlug: "personal-only",
      });
    },
  );

  it("chooses Local from a newer sign-in report despite an older signed-out catalog", async () => {
    const signedOutClaude: HarnessOption = {
      ...CLAUDE_HARNESS,
      authStatus: "unauthenticated",
    };
    queryMock.harnessesUpdatedAt = 1000;
    queryMock.providersUpdatedAt = 2000;
    queryMock.harnesses = [CODEX_HARNESS, signedOutClaude];
    queryMock.catalogHarnesses = [
      catalogHarness(CODEX_HARNESS, codexModels()),
      catalogHarness(signedOutClaude, claudeModels()),
    ];
    queryMock.providerStates = [
      providerCliStateWithProfiles({
        providerId: "claude-code",
        profiles: claudeProfilesForDropdown(),
      }),
    ];
    const { store } = renderPicker(undefined);

    await openPicker();
    fireEvent.click(screen.getByRole("tab", { name: "Claude" }));

    expect(store.getState().selection).toMatchObject({
      harnessId: "claude",
      profileId: null,
    });
  });

  it("reflects provider profile rename and recolor in the trigger and dropdown", async () => {
    const initialColor = PROVIDER_PROFILE_ACCENT_COLORS[0];
    const nextColor = PROVIDER_PROFILE_ACCENT_COLORS[4];
    const ambientProfile = {
      profileId: "ambient",
      enabled: true,
      kind: "ambient" as const,
      authType: "oauth" as const,
      label: "Terminal account",
      auth: {
        status: "authenticated" as const,
        badgeText: null,
        label: null,
        detail: null,
      },
      identity: null,
      usageUpdatedAt: null,
      rateLimitStatus: "unknown" as const,
      rateLimitLimitedScopes: null,
      duplicateOfProfileId: null,
      accentColor: null,
      ambientDriftNotice: null,
    };
    const workProfile = {
      ...ambientProfile,
      profileId: "work-profile",
      enabled: true,
      kind: "managed" as const,
      label: "Work",
      accentColor: initialColor,
    };
    const personalProfile = {
      ...workProfile,
      label: "Personal",
      accentColor: nextColor,
    };
    queryMock.providerStates = [
      providerCliStateWithProfiles({
        providerId: "codex",
        profiles: [ambientProfile, workProfile],
      }),
    ];
    const harness = pickerHarness({
      selection: {
        harnessId: "codex",
        modelSlug: "gpt-5.5",
        profileId: "work-profile",
      },
    });
    const { container, rerender } = render(harness.element(false, undefined));

    expect(screen.getByRole("button", { name: "GPT-5.5, Work" })).toBeDefined();
    await openPickerByTriggerName("GPT-5.5, Work");
    expect(
      screen.getByRole("button", { name: "Codex profile: Work" }),
    ).toBeDefined();

    queryMock.providerStates = [
      providerCliStateWithProfiles({
        providerId: "codex",
        profiles: [ambientProfile, personalProfile],
      }),
    ];
    act(() => {
      harness.store.getState().setReasoning("medium");
    });
    rerender(harness.element(false, undefined));

    expect(
      screen.getByRole("button", { name: "GPT-5.5, Personal" }),
    ).toBeDefined();
    expect(
      screen.getByRole("button", { name: "Codex profile: Personal" }),
    ).toBeDefined();
    // `--swatch`, not `background-color`: the profile dot carries its colour as
    // a custom property and paints with `bg-[var(--swatch)]` (the
    // inline-style migration), so a `background-color` selector matches nothing
    // and this assertion passed on an empty list.
    const swatchStyles = Array.from(
      container.querySelectorAll<HTMLElement>('span[style*="--swatch"]'),
    ).map((element) => element.getAttribute("style") ?? "");
    // The hex as written, not jsdom's `rgb(16, 185, 129)`: a custom property
    // is serialized verbatim, unlike the `background-color` this used to read.
    expect(
      swatchStyles.some((style) => style.toLowerCase().includes("#10b981")),
    ).toBe(true);
  });

  it("closes the picker and opens the global add-profile flow from the dropdown's create-new-profile row", async () => {
    queryMock.providerStates = [
      providerCliStateWithProfiles({
        providerId: "claude-code",
        profiles: [
          {
            profileId: "ambient",
            enabled: true,
            kind: "ambient",
            authType: "oauth",
            label: "Terminal account",
            auth: {
              status: "authenticated",
              badgeText: null,
              label: null,
              detail: null,
            },
            identity: null,
            usageUpdatedAt: null,
            rateLimitStatus: "unknown",
            rateLimitLimitedScopes: null,
            duplicateOfProfileId: null,
            accentColor: null,
            ambientDriftNotice: null,
          },
          {
            profileId: "work-profile",
            enabled: true,
            kind: "managed",
            authType: "oauth",
            label: "Work",
            auth: {
              status: "authenticated",
              badgeText: null,
              label: null,
              detail: null,
            },
            identity: null,
            usageUpdatedAt: null,
            rateLimitStatus: "unknown",
            rateLimitLimitedScopes: null,
            duplicateOfProfileId: null,
            accentColor: null,
            ambientDriftNotice: null,
          },
        ],
      }),
    ];
    renderPicker(undefined);

    await openPicker();
    fireEvent.click(screen.getByRole("tab", { name: "Claude" }));
    expect(profileUsageHookMock.runTargetHostIds).toContain(null);
    fireEvent.click(screen.getByRole("menuitem", { name: "Add a profile" }));

    // The add-profile flow opens in its own global host, outside the picker
    // popover - the create-row must close the picker itself so the two never
    // stack.
    expect(useProviderProfileAddFlowStore.getState().harnessId).toBe("claude");
    // No explicit tab host was supplied - the flow targets the app-wide
    // default host (never silently assumed non-null).
    expect(useProviderProfileAddFlowStore.getState().hostId).toBeNull();
    await waitFor(() => {
      expect(screen.queryByRole("textbox", { name: /^Search/ })).toBeNull();
    });
  });

  it("keeps a delayed created profile paired with its provider after the current selection changes", async () => {
    queryMock.providerStates = [
      providerCliStateWithProfiles({
        providerId: "claude-code",
        profiles: claudeProfilesForDropdown(),
      }),
    ];
    useComposerHarnessMemoryStore.getState().record(TEST_HOST_ID, {
      ultracode: false,
      harnessId: "claude",
      model: "claude-opus-4-7",
      permissionMode: "supervised",
      reasoningEffort: "high",
      serviceTier: null,
      agentMode: "regular",
      profileId: "new-profile",
    });
    const { store } = renderPicker(undefined);

    await openPicker();
    fireEvent.click(screen.getByRole("tab", { name: "Claude" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Add a profile" }));

    const onProfileCreated =
      useProviderProfileAddFlowStore.getState().onProfileCreated;
    if (onProfileCreated === null) {
      throw new Error("Expected the add-profile flow to retain its callback.");
    }

    // The flow is global and can resolve after another picker/control changes
    // this composer's provider. The retained callback must still target Claude.
    act(() => {
      store.getState().setSelection({
        harnessId: "codex",
        modelSlug: "gpt-5.5",
        profileId: null,
      });
    });
    expect(store.getState().selection.harnessId).toBe("codex");

    act(() => {
      onProfileCreated("new-profile");
    });

    expect(store.getState().selection).toEqual({
      harnessId: "claude",
      modelSlug: "claude-opus-4-7",
      profileId: "new-profile",
    });
    expect(store.getState().reasoning).toBe("high");
    expect(
      useComposerHarnessMemoryStore
        .getState()
        .resolveLastProfile(TEST_HOST_ID, "claude"),
    ).toBe("new-profile");
    expect(
      useComposerHarnessMemoryStore.getState().byHost[TEST_HOST_ID]
        .lastProfileByHarness.codex,
    ).not.toBe("new-profile");
  });

  it("targets the tab's host scope, not the default, when creating a profile from a tab-scoped picker (S8)", async () => {
    queryMock.providerStates = [
      providerCliStateWithProfiles({
        providerId: "claude-code",
        profiles: [
          {
            profileId: "ambient",
            enabled: true,
            kind: "ambient",
            authType: "oauth",
            label: "Terminal account",
            auth: {
              status: "authenticated",
              badgeText: null,
              label: null,
              detail: null,
            },
            identity: null,
            usageUpdatedAt: null,
            rateLimitStatus: "unknown",
            rateLimitLimitedScopes: null,
            duplicateOfProfileId: null,
            accentColor: null,
            ambientDriftNotice: null,
          },
          {
            profileId: "work-profile",
            enabled: true,
            kind: "managed",
            authType: "oauth",
            label: "Work",
            auth: {
              status: "authenticated",
              badgeText: null,
              label: null,
              detail: null,
            },
            identity: null,
            usageUpdatedAt: null,
            rateLimitStatus: "unknown",
            rateLimitLimitedScopes: null,
            duplicateOfProfileId: null,
            accentColor: null,
            ambientDriftNotice: null,
          },
        ],
      }),
    ];
    // Simulates a chat composer bound to a non-default host (the tab-host-
    // binding rule): the default host stays "local" per the module-level
    // mock, but this render explicitly targets a different, non-local host.
    renderPicker({ createProfileHostId: "tab-host-1" });

    await openPicker();
    fireEvent.click(screen.getByRole("tab", { name: "Claude" }));
    expect(profileUsageHookMock.runTargetHostIds).toContain("tab-host-1");
    fireEvent.click(screen.getByRole("menuitem", { name: "Add a profile" }));

    expect(useProviderProfileAddFlowStore.getState().harnessId).toBe("claude");
    expect(useProviderProfileAddFlowStore.getState().hostId).toBe("tab-host-1");
  });

  // Before the rail was host-scoped this asserted `profiles: []`: the rail's
  // visible rows came from the default host ("Work") while the dropdown's
  // comparison query read the tab host ("Remote Work"), and
  // `resolveHostConsistentUsageProfiles` collapsed the disagreement to
  // identity-only. Both now read `tab-host-1`, so the default host's
  // divergent snapshot is simply never consulted - and with the identities
  // still unresolved (`identity: null`, the fixture default) the join no
  // longer demands a resolved account to recognize the same host's rows.
  it("feeds usage comparison the run target's own unresolved-identity rows and ignores a divergent default-host snapshot", async () => {
    const defaultHostProfiles = claudeProfilesForDropdown();
    const targetProfiles = defaultHostProfiles.map((profile) =>
      profile.kind === "managed"
        ? { ...profile, label: "Remote Work" }
        : { ...profile },
    );
    queryMock.providerStates = [
      providerCliStateWithProfiles({
        providerId: "claude-code",
        profiles: defaultHostProfiles,
      }),
    ];
    queryMock.providerStatesByClient.set("tab-host-1", [
      providerCliStateWithProfiles({
        providerId: "claude-code",
        profiles: targetProfiles,
      }),
    ]);

    renderPicker({ createProfileHostId: "tab-host-1" });
    await openPicker();
    fireEvent.click(screen.getByRole("tab", { name: "Claude" }));

    const comparisonCall = profileUsageHookMock.calls.find(
      (call) => call.providerId === "claude-code",
    );
    expect(comparisonCall?.runTargetHostId).toBe("tab-host-1");
    expect(targetProfiles.every((profile) => profile.identity === null)).toBe(
      true,
    );
    // The target host's rows verbatim - "Remote Work", not the default
    // host's "Work", and not `[]`.
    expect(comparisonCall?.profiles).toEqual(targetProfiles);
    expect(comparisonCall?.profiles).not.toEqual(defaultHostProfiles);
  });

  // Historically this modeled "same label, different underlying account":
  // the rail's OWN visible profiles came from the app-wide DEFAULT host
  // while `PickerProfileDropdown`'s usage-comparison query already scoped to
  // an explicit `runTargetHostId`, so the two could genuinely disagree and
  // `resolveHostConsistentUsageProfiles` existed to collapse that to
  // identity-only. This migration makes the rail ALSO resolve through
  // `runTargetHostId` (`useProvidersListForClient(runTargetClient, …)`
  // replacing the old unscoped `useProvidersList()`), and every current
  // caller passes the identical id for `createProfileHostId` /
  // `runTargetHostId` - so the rail and the dropdown's own comparison query
  // now always read the SAME host-scoped `providers.list` response. The
  // divergence this test modeled is therefore no longer reachable through
  // this component; rewritten to guard the new invariant it implies instead
  // - a DIFFERENT default-host snapshot must never leak into the comparison
  // once a run target is set, and the dropdown must resolve real usage data
  // (not identity-only) once the two consistently-scoped reads agree.
  it("shows real usage data, not identity-only, once the rail and the profile dropdown both resolve through the same run-target host", async () => {
    const targetProfiles = claudeProfilesForDropdown().map((profile) => ({
      ...profile,
      identity: {
        email: `${profile.profileId}@target.example.com`,
        tier: "pro",
        accountUuid: `${profile.profileId}-target-account`,
      },
    }));
    // A DIFFERENT default-host identity, proof it is never consulted once
    // `createProfileHostId`/`runTargetHostId` name an explicit target.
    queryMock.providerStates = [
      providerCliStateWithProfiles({
        providerId: "claude-code",
        profiles: claudeProfilesForDropdown().map((profile) => ({
          ...profile,
          identity: {
            email: `${profile.profileId}@default.example.com`,
            tier: "pro",
            accountUuid: `${profile.profileId}-default-account`,
          },
        })),
      }),
    ];
    queryMock.providerStatesByClient.set("tab-host-1", [
      providerCliStateWithProfiles({
        providerId: "claude-code",
        profiles: targetProfiles,
      }),
    ]);

    renderPicker({ createProfileHostId: "tab-host-1" });
    await openPicker();
    fireEvent.click(screen.getByRole("tab", { name: "Claude" }));

    const comparisonCall = profileUsageHookMock.calls.find(
      (call) => call.providerId === "claude-code",
    );
    expect(comparisonCall?.runTargetHostId).toBe("tab-host-1");
    // The real target-host identities, not the default host's (proving no
    // cross-host leakage) and not emptied to identity-only (proving the
    // rail/dropdown agreement is recognized as consistent).
    expect(comparisonCall?.profiles).toEqual(targetProfiles);
  });

  // The second arm of the retired resolved-identity requirement: a RESOLVED
  // identity object that carries no account key (`accountUuid` and `email`
  // both null) used to be "unproven" on an explicit run target and emptied
  // the whole dropdown to identity-only. Same host on both sides now, so the
  // structural compare accepts it and the target's summaries flow through.
  it("feeds usage comparison the run target's summaries for profiles whose resolved identity carries no account key", async () => {
    const targetProfiles = claudeProfilesForDropdown().map((profile) => ({
      ...profile,
      identity: { email: null, tier: "max", accountUuid: null },
      rateLimitStatus:
        profile.kind === "managed" ? ("near_limit" as const) : ("ok" as const),
      usageUpdatedAt: 42,
    }));
    // Default host: same profiles, unresolved and never-checked - proof the
    // summaries below are the target's, not this snapshot's.
    queryMock.providerStates = [
      providerCliStateWithProfiles({
        providerId: "claude-code",
        profiles: claudeProfilesForDropdown(),
      }),
    ];
    queryMock.providerStatesByClient.set("tab-host-1", [
      providerCliStateWithProfiles({
        providerId: "claude-code",
        profiles: targetProfiles,
      }),
    ]);

    renderPicker({ createProfileHostId: "tab-host-1" });
    await openPicker();
    fireEvent.click(screen.getByRole("tab", { name: "Claude" }));

    const comparisonCall = profileUsageHookMock.calls.find(
      (call) => call.providerId === "claude-code",
    );
    expect(comparisonCall?.runTargetHostId).toBe("tab-host-1");
    expect(comparisonCall?.profiles).toEqual(targetProfiles);
  });

  // The default (`null`) target never required a resolved identity; an
  // explicit target now behaves the same. Both arms of the old asymmetry,
  // side by side, so a future "tighten it back for tabs only" shows up here.
  it("gives an explicit run target and the default target the same unresolved-identity usage rows", async () => {
    const unresolvedProfiles = claudeProfilesForDropdown();
    queryMock.providerStates = [
      providerCliStateWithProfiles({
        providerId: "claude-code",
        profiles: unresolvedProfiles,
      }),
    ];
    queryMock.providerStatesByClient.set("tab-host-1", [
      providerCliStateWithProfiles({
        providerId: "claude-code",
        profiles: unresolvedProfiles.map((profile) => ({ ...profile })),
      }),
    ]);

    renderPicker({ createProfileHostId: "tab-host-1" });
    await openPicker();
    fireEvent.click(screen.getByRole("tab", { name: "Claude" }));
    const tabCall = profileUsageHookMock.calls.find(
      (call) => call.providerId === "claude-code",
    );
    expect(tabCall?.runTargetHostId).toBe("tab-host-1");
    expect(tabCall?.profiles).toEqual(unresolvedProfiles);
    cleanup();
    profileUsageHookMock.calls = [];

    renderPicker(undefined);
    await openPicker();
    fireEvent.click(screen.getByRole("tab", { name: "Claude" }));
    const defaultCall = profileUsageHookMock.calls.find(
      (call) => call.providerId === "claude-code",
    );
    expect(defaultCall?.runTargetHostId).toBeNull();
    expect(defaultCall?.profiles).toEqual(unresolvedProfiles);
  });

  it("keeps unresolved usage available when the picker and run target share the default host", async () => {
    const visibleProfiles = claudeProfilesForDropdown();
    queryMock.providerStates = [
      providerCliStateWithProfiles({
        providerId: "claude-code",
        profiles: visibleProfiles,
      }),
    ];

    renderPicker(undefined);
    await openPicker();
    fireEvent.click(screen.getByRole("tab", { name: "Claude" }));

    const comparisonCall = profileUsageHookMock.calls.find(
      (call) => call.providerId === "claude-code",
    );
    expect(comparisonCall?.runTargetHostId).toBeNull();
    expect(comparisonCall?.profiles).toEqual(visibleProfiles);
  });

  it("ignores default-host cached profiles when an explicit target host client is unresolved", async () => {
    const visibleProfiles = claudeProfilesForDropdown().map((profile) => ({
      ...profile,
      identity: {
        email: `${profile.profileId}@example.com`,
        tier: "pro",
        accountUuid: `${profile.profileId}-account`,
      },
    }));
    queryMock.providerStates = [
      providerCliStateWithProfiles({
        providerId: "claude-code",
        profiles: visibleProfiles,
      }),
    ];
    queryMock.unresolvedHostIds.add("unreachable-host");

    renderPicker({ createProfileHostId: "unreachable-host" });
    // The run-target client never resolves, so every `…ForClient` read
    // (harnesses, catalog, providers) is disabled - there is no cached
    // catalog to browse at all, not even the default host's, so the trigger
    // itself reflects "nothing resolved" rather than a real model label.
    await openPickerByTriggerName("Select model");

    // The rail's provider list comes through the SAME unresolved run-target
    // client, so `profilesByHarnessId` is empty for every provider - never
    // the default host's cached list. Under the 2-profile progressive-
    // disclosure gate the profile dropdown never mounts at all, so the
    // usage-comparison hook it owns is never invoked for "claude-code" - not
    // invoked with an empty profile list, simply never invoked.
    expect(screen.queryByTestId("profile-dropdown-content")).toBeNull();
    expect(
      profileUsageHookMock.calls.find(
        (call) => call.providerId === "claude-code",
      ),
    ).toBeUndefined();
  });

  // The trigger's `isLoading` swaps `HarnessIcon` for `MutedAgentSpinner`
  // (`harness-model-trigger.tsx`), which carries neither a `data-testid`
  // (`MutedAgentSpinner` always passes `testId: undefined`) nor a
  // distinguishing `aria-*` attribute (both the icon and the spinner render
  // `aria-hidden="true"`). Its dots-preset span is the only element in the
  // trigger with `tabular-nums` in its class list, so that is the marker used
  // below rather than relying on `HarnessIcon`'s SVG (present precisely when
  // the spinner is NOT).
  function triggerShowsLoadingSpinner(trigger: HTMLElement): boolean {
    return trigger.querySelector(".tabular-nums") !== null;
  }

  it("never shows the trigger's loading spinner when the run-target client is unresolved (finding #2), but does when it's resolved and genuinely pending", () => {
    // Unresolved run-target client: `harnessesQueryPending`'s `runTargetClient
    // !== null` guard must suppress the spinner even though the mocked
    // harnesses query is flagged loading - a null client can never actually
    // be "pending" a fetch that will never start.
    queryMock.harnessesLoading = true;
    queryMock.unresolvedHostIds.add("unreachable-host");
    renderPicker({ createProfileHostId: "unreachable-host" });
    const unresolvedTrigger = screen.getByRole("button", {
      name: "Select model",
    });
    expect(triggerShowsLoadingSpinner(unresolvedTrigger)).toBe(false);
    cleanup();

    // Guard against over-correcting the fix into "never show the spinner":
    // a RESOLVED run-target client with genuinely pending harnesses must
    // still show it.
    queryMock.harnessesLoading = true;
    renderPicker(undefined);
    const resolvedTrigger = screen.getByRole("button", { name: /^GPT-5\.5/ });
    expect(triggerShowsLoadingSpinner(resolvedTrigger)).toBe(true);
  });

  it("feeds usage comparison the run target's summaries when profile identities match", async () => {
    const visibleProfiles = claudeProfilesForDropdown().map((profile) => ({
      ...profile,
      identity: {
        email: `${profile.profileId}@example.com`,
        tier: "pro",
        accountUuid: `${profile.profileId}-account`,
      },
    }));
    queryMock.providerStates = [
      providerCliStateWithProfiles({
        providerId: "claude-code",
        profiles: visibleProfiles,
      }),
    ];
    const targetProfiles = visibleProfiles.map((profile) => ({
      ...profile,
      rateLimitStatus:
        profile.kind === "managed" ? ("near_limit" as const) : ("ok" as const),
      usageUpdatedAt: 42,
    }));
    queryMock.providerStatesByClient.set("tab-host-1", [
      providerCliStateWithProfiles({
        providerId: "claude-code",
        profiles: targetProfiles,
      }),
    ]);

    renderPicker({ createProfileHostId: "tab-host-1" });
    await openPicker();
    fireEvent.click(screen.getByRole("tab", { name: "Claude" }));

    const comparisonCall = profileUsageHookMock.calls.find(
      (call) => call.providerId === "claude-code",
    );
    expect(comparisonCall?.runTargetHostId).toBe("tab-host-1");
    expect(comparisonCall?.profiles).toEqual(targetProfiles);
    expect(comparisonCall?.profiles).not.toBe(visibleProfiles);
  });

  it("disables the create-new-profile row when the target host has no OAuth login capability (S8)", async () => {
    queryMock.providerStates = [
      providerCliStateWithProfiles({
        providerId: "claude-code",
        // No `loginCapability` - mirrors a provider with no browser-OAuth
        // mechanism (or a host that hasn't reported one yet).
        loginCapability: null,
        profiles: [
          {
            profileId: "ambient",
            enabled: true,
            kind: "ambient",
            authType: "oauth",
            label: "Terminal account",
            auth: {
              status: "authenticated",
              badgeText: null,
              label: null,
              detail: null,
            },
            identity: null,
            usageUpdatedAt: null,
            rateLimitStatus: "unknown",
            rateLimitLimitedScopes: null,
            duplicateOfProfileId: null,
            accentColor: null,
            ambientDriftNotice: null,
          },
          {
            profileId: "work-profile",
            enabled: true,
            kind: "managed",
            authType: "oauth",
            label: "Work",
            auth: {
              status: "authenticated",
              badgeText: null,
              label: null,
              detail: null,
            },
            identity: null,
            usageUpdatedAt: null,
            rateLimitStatus: "unknown",
            rateLimitLimitedScopes: null,
            duplicateOfProfileId: null,
            accentColor: null,
            ambientDriftNotice: null,
          },
        ],
      }),
    ];
    renderPicker(undefined);

    await openPicker();
    fireEvent.click(screen.getByRole("tab", { name: "Claude" }));

    const row = screen.getByRole("menuitem", { name: "Add a profile" });
    if (!(row instanceof HTMLButtonElement)) {
      throw new Error("Expected create-new-profile row to render as a button.");
    }
    expect(row.disabled).toBe(true);
    expect(tooltipTextNear(row)).toBe(
      "Add profiles from a local computer with browser sign-in available.",
    );
    fireEvent.click(row);
    expect(useProviderProfileAddFlowStore.getState().harnessId).toBeNull();
  });

  it("disables the create-new-profile row when the target host is not local (S8)", async () => {
    queryMock.providerStates = [
      providerCliStateWithProfiles({
        providerId: "claude-code",
        profiles: [
          {
            profileId: "ambient",
            enabled: true,
            kind: "ambient",
            authType: "oauth",
            label: "Terminal account",
            auth: {
              status: "authenticated",
              badgeText: null,
              label: null,
              detail: null,
            },
            identity: null,
            usageUpdatedAt: null,
            rateLimitStatus: "unknown",
            rateLimitLimitedScopes: null,
            duplicateOfProfileId: null,
            accentColor: null,
            ambientDriftNotice: null,
          },
          {
            profileId: "work-profile",
            enabled: true,
            kind: "managed",
            authType: "oauth",
            label: "Work",
            auth: {
              status: "authenticated",
              badgeText: null,
              label: null,
              detail: null,
            },
            identity: null,
            usageUpdatedAt: null,
            rateLimitStatus: "unknown",
            rateLimitLimitedScopes: null,
            duplicateOfProfileId: null,
            accentColor: null,
            ambientDriftNotice: null,
          },
        ],
      }),
    ];
    // "remote-host" is absent from the module-level directory mock (which
    // only registers "local"), so `isHostLocal` resolves false - mirrors a
    // tab bound to a non-local host.
    renderPicker({ createProfileHostId: "remote-host" });

    await openPicker();
    fireEvent.click(screen.getByRole("tab", { name: "Claude" }));

    const row = screen.getByRole("menuitem", { name: "Add a profile" });
    if (!(row instanceof HTMLButtonElement)) {
      throw new Error("Expected create-new-profile row to render as a button.");
    }
    expect(row.disabled).toBe(true);
  });

  // Both profiles below are on the DEFAULT host's provider state so the
  // dropdown always renders (`profilesByHarnessId`, which the strip's profile
  // list draws from, deliberately stays default-host-scoped) - only the
  // capability data feeding the create-profile gate differs per host.
  it("enables the create-new-profile row from the target host's capability even when the default host lacks it (S8)", async () => {
    // Default host: no OAuth login capability - if the gate read this (the
    // pre-fix bug) the row would be wrongly disabled.
    queryMock.providerStates = [
      providerCliStateWithProfiles({
        providerId: "claude-code",
        loginCapability: null,
        profiles: claudeProfilesForDropdown(),
      }),
    ];
    // Target host: DOES advertise OAuth login capability. The rail's own
    // visible profiles now ALSO resolve through `runTargetHostId` (this
    // migration; it used to read the app-wide default's `providers.list`
    // unconditionally). Claude can have profiles, so the account dropdown
    // and its "Add a profile" row render from one row; this fixture keeps
    // two profiles, the shape the clicks below are written against.
    queryMock.providerStatesByClient.set("tab-host-1", [
      providerCliStateWithProfiles({
        providerId: "claude-code",
        loginCapability: {
          oauthArgs: ["auth", "login"],
          token: null,
          codePaste: null,
          terminalLogin: null,
          remoteSafe: null,
          selfOpensBrowser: null,
        },
        profiles: claudeProfilesForDropdown(),
      }),
    ]);
    renderPicker({ createProfileHostId: "tab-host-1" });

    await openPicker();
    fireEvent.click(screen.getByRole("tab", { name: "Claude" }));

    const row = screen.getByRole("menuitem", { name: "Add a profile" });
    if (!(row instanceof HTMLButtonElement)) {
      throw new Error("Expected create-new-profile row to render as a button.");
    }
    expect(row.disabled).toBe(false);
  });

  it("disables the create-new-profile row from the target host's capability even when the default host has it (S8)", async () => {
    // Default host: DOES advertise OAuth login capability - if the gate read
    // this (the pre-fix bug) the row would be wrongly enabled.
    queryMock.providerStates = [
      providerCliStateWithProfiles({
        providerId: "claude-code",
        loginCapability: {
          oauthArgs: ["auth", "login"],
          token: null,
          codePaste: null,
          terminalLogin: null,
          remoteSafe: null,
          selfOpensBrowser: null,
        },
        profiles: claudeProfilesForDropdown(),
      }),
    ];
    // Target host: no OAuth login capability.
    queryMock.providerStatesByClient.set("tab-host-1", [
      providerCliStateWithProfiles({
        providerId: "claude-code",
        loginCapability: null,
        profiles: claudeProfilesForDropdown(),
      }),
    ]);
    renderPicker({ createProfileHostId: "tab-host-1" });

    await openPicker();
    fireEvent.click(screen.getByRole("tab", { name: "Claude" }));

    const row = screen.getByRole("menuitem", { name: "Add a profile" });
    if (!(row instanceof HTMLButtonElement)) {
      throw new Error("Expected create-new-profile row to render as a button.");
    }
    expect(row.disabled).toBe(true);
    expect(tooltipTextNear(row)).toBe(
      "Add profiles from a local computer with browser sign-in available.",
    );
  });

  it("preserves the configured model and reasoning on a profile dropdown commit", async () => {
    queryMock.providerStates = [
      providerCliStateWithProfiles({
        providerId: "claude-code",
        profiles: [
          {
            profileId: "ambient",
            enabled: true,
            kind: "ambient",
            authType: "oauth",
            label: "Terminal account",
            auth: {
              status: "authenticated",
              badgeText: null,
              label: null,
              detail: null,
            },
            identity: null,
            usageUpdatedAt: null,
            rateLimitStatus: "unknown",
            rateLimitLimitedScopes: null,
            duplicateOfProfileId: null,
            accentColor: null,
            ambientDriftNotice: null,
          },
          {
            profileId: "work-profile",
            enabled: true,
            kind: "managed",
            authType: "oauth",
            label: "Work",
            auth: {
              status: "authenticated",
              badgeText: null,
              label: null,
              detail: null,
            },
            identity: null,
            usageUpdatedAt: null,
            rateLimitStatus: "unknown",
            rateLimitLimitedScopes: null,
            duplicateOfProfileId: null,
            accentColor: null,
            ambientDriftNotice: null,
          },
        ],
      }),
    ];
    // The provider memory contains a different model and effort. A profile-only
    // switch must preserve the current composer configuration.
    useComposerHarnessMemoryStore.getState().record(TEST_HOST_ID, {
      ultracode: false,
      harnessId: "claude",
      model: "claude-opus-4-7",
      permissionMode: "supervised",
      reasoningEffort: "high",
      serviceTier: null,
      agentMode: "regular",
      profileId: "work-profile",
    });
    const { store, selections, reasoningChanges } = renderPicker({
      selection: {
        harnessId: "claude",
        modelSlug: "claude-sonnet-4-6",
        profileId: null,
      },
      reasoning: "low",
    });

    await openPickerByTriggerName(/^Claude Sonnet 4\.6/);
    fireEvent.click(screen.getByRole("menuitem", { name: "Work" }));

    expect(selections.at(-1)).toEqual({
      harnessId: "claude",
      modelSlug: "claude-sonnet-4-6",
      profileId: "work-profile",
    });
    expect(store.getState().reasoning).toBe("low");
    expect(reasoningChanges).toEqual([]);
  });

  it("commits a profile switch via the ⌘⇧ leader digit", async () => {
    queryMock.providerStates = [
      providerCliStateWithProfiles({
        providerId: "claude-code",
        profiles: [
          {
            profileId: "ambient",
            enabled: true,
            kind: "ambient",
            authType: "oauth",
            label: "Terminal account",
            auth: {
              status: "authenticated",
              badgeText: null,
              label: null,
              detail: null,
            },
            identity: null,
            usageUpdatedAt: null,
            rateLimitStatus: "unknown",
            rateLimitLimitedScopes: null,
            duplicateOfProfileId: null,
            accentColor: null,
            ambientDriftNotice: null,
          },
          {
            profileId: "work-profile",
            enabled: true,
            kind: "managed",
            authType: "oauth",
            label: "Work",
            auth: {
              status: "authenticated",
              badgeText: null,
              label: null,
              detail: null,
            },
            identity: null,
            usageUpdatedAt: null,
            rateLimitStatus: "unknown",
            rateLimitLimitedScopes: null,
            duplicateOfProfileId: null,
            accentColor: null,
            ambientDriftNotice: null,
          },
        ],
      }),
    ];
    const { selections } = renderPicker(undefined);

    await openPicker();
    fireEvent.click(screen.getByRole("tab", { name: "Claude" }));
    // ⌘⇧2 -> the 2nd profile row (Work). Provider digits (⌘) and reasoning
    // digits (⌥) are untouched, disjoint index spaces - this never collides
    // with `model.provider.byDigit` / `model.reasoning.byDigit`.
    act(() => {
      fireLeaderDigit(2, "modShift", false);
    });

    expect(selections.at(-1)?.harnessId).toBe("claude");
    expect(selections.at(-1)?.profileId).toBe("work-profile");
  });

  it("commits the only account of a profile provider via the ⌘⇧ leader digit", async () => {
    queryMock.providerStates = [
      providerCliStateWithProfiles({
        providerId: "claude-code",
        profiles: [
          legacyProfile({
            profileId: "desk-row",
            label: "Desk",
            kind: "managed",
            enabled: true,
            authStatus: "authenticated",
          }),
        ],
      }),
    ];
    const { selections } = renderPicker({
      selection: {
        harnessId: "claude",
        modelSlug: "claude-opus-4-7",
        profileId: null,
      },
    });
    await openPickerByTriggerName(/^Claude Opus 4\.7/);
    const committedBeforeDigit = selections.length;

    act(() => {
      fireLeaderDigit(1, "modShift", false);
    });

    expect(selections.length).toBeGreaterThan(committedBeforeDigit);
    expect(selections.at(-1)).toEqual({
      harnessId: "claude",
      modelSlug: "claude-opus-4-7",
      profileId: "desk-row",
    });
  });

  it("refuses the ⌘⇧ leader digit for an admission-disabled row - the shortcut must not bypass the gate the row itself enforces", async () => {
    queryMock.providerStates = [
      providerCliStateWithProfiles({
        providerId: "claude-code",
        profiles: [
          {
            profileId: "ambient",
            enabled: true,
            kind: "ambient",
            authType: "oauth",
            label: "Terminal account",
            auth: {
              status: "authenticated",
              badgeText: null,
              label: null,
              detail: null,
            },
            identity: null,
            usageUpdatedAt: null,
            rateLimitStatus: "unknown",
            rateLimitLimitedScopes: null,
            duplicateOfProfileId: null,
            accentColor: null,
            ambientDriftNotice: null,
          },
          {
            profileId: "work-profile",
            enabled: true,
            kind: "managed",
            authType: "oauth",
            label: "Work",
            auth: {
              status: "authenticated",
              badgeText: null,
              label: null,
              detail: null,
            },
            identity: null,
            usageUpdatedAt: null,
            rateLimitStatus: "unknown",
            rateLimitLimitedScopes: null,
            duplicateOfProfileId: null,
            accentColor: null,
            ambientDriftNotice: null,
          },
        ],
      }),
    ];
    const { selections } = renderPicker({
      profileAdmission: new Map([
        [
          "work-profile",
          { disabled: true, reason: "Can't continue this session under Work." },
        ],
      ]),
    });

    await openPicker();
    fireEvent.click(screen.getByRole("tab", { name: "Claude" }));
    const baselineSelection = selections.at(-1);
    // ⌘⇧2 -> the 2nd profile row (Work), which the admission map disables.
    // A disabled row refuses a click; the digit shortcut must refuse the
    // same way, or it bypasses the exact gate the row enforces.
    act(() => {
      fireLeaderDigit(2, "modShift", false);
    });

    expect(selections.at(-1)).toBe(baselineSelection);
  });

  it("leaves profiles beyond digit 9 click-only - ⌘⇧ overflow is a no-op", async () => {
    queryMock.providerStates = [
      providerCliStateWithProfiles({
        providerId: "claude-code",
        profiles: [
          {
            profileId: "ambient",
            enabled: true,
            kind: "ambient",
            authType: "oauth",
            label: "Terminal account",
            auth: {
              status: "authenticated",
              badgeText: null,
              label: null,
              detail: null,
            },
            identity: null,
            usageUpdatedAt: null,
            rateLimitStatus: "unknown",
            rateLimitLimitedScopes: null,
            duplicateOfProfileId: null,
            accentColor: null,
            ambientDriftNotice: null,
          },
          {
            profileId: "work-profile",
            enabled: true,
            kind: "managed",
            authType: "oauth",
            label: "Work",
            auth: {
              status: "authenticated",
              badgeText: null,
              label: null,
              detail: null,
            },
            identity: null,
            usageUpdatedAt: null,
            rateLimitStatus: "unknown",
            rateLimitLimitedScopes: null,
            duplicateOfProfileId: null,
            accentColor: null,
            ambientDriftNotice: null,
          },
        ],
      }),
    ];
    const { selections } = renderPicker(undefined);

    await openPicker();
    fireEvent.click(screen.getByRole("tab", { name: "Claude" }));
    const baselineSelection = selections.at(-1);
    // Only 2 profiles exist - digit 5 is out of range and must no-op, exactly
    // mirroring the provider rail's own overflow behavior.
    act(() => {
      fireLeaderDigit(5, "modShift", false);
    });

    expect(selections.at(-1)).toBe(baselineSelection);
  });

  it("keeps unavailable API-key providers visible with a settings CTA", async () => {
    renderPicker(undefined);

    await openPicker();
    fireEvent.click(screen.getByRole("tab", { name: "OpenRouter" }));

    expect(screen.getByText("Connect OpenRouter")).not.toBeNull();
    expect(
      screen.getByText(
        "OpenRouter needs an API key to list models and start agents. Add yours in Provider settings to get started.",
      ),
    ).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Add API key" }));

    expect(useProvidersFocusStore.getState().focusHarnessId).toBe("openrouter");
    expect(useProvidersFocusStore.getState().focusTab).toBe("account");
    expect(openSettingsMock).toHaveBeenCalledWith({
      section: "providers",
      resetToGeneral: false,
      tab: null,
      draft: null,
      hostId: null,
    });
  });

  // The end-to-end half of the Set up CLI destination, through the REAL
  // `openProviderSettings`. The seam is asserted in
  // `pickers/__tests__/harness-model-picker-empty-setup-cta.test.tsx`, but with
  // a stand-in callback that honours the argument by construction - so a
  // regression INSIDE this callback (the unconditional `setFocusTab("usage")`
  // this replaced) would leave that file green, and the sibling test below,
  // which asserts the "usage" destination, would stay green by definition.
  // Only a click through the real picker can tell the two apart.
  it("sends Set up CLI to General through the picker's own settings callback", async () => {
    // Built on OpenRouter rather than OpenCode because an unavailable provider
    // is only kept in the rail when it takes an API key - which is what the
    // sibling test above is named for. An unavailable provider without
    // `requiresApiKey` is filtered out, so its CTA is unreachable from here and
    // the row can only be tested at the component level.
    //
    // `unavailableReason` still decides WHICH cta renders: "missing-binary"
    // is checked before the API-key branch, so this row offers Set up CLI
    // rather than Add API key even though it takes a key.
    const missingBinary: HarnessOption = {
      ...OPENROUTER_HARNESS,
      error: "The resolver exhausted its candidates.",
    };
    queryMock.harnesses = [CODEX_HARNESS, missingBinary];
    queryMock.catalogHarnesses = [
      catalogHarness(CODEX_HARNESS, codexModels()),
      {
        ...catalogHarness(missingBinary, []),
        unavailableReason: "missing-binary",
      },
    ];

    renderPicker(undefined);

    await openPicker();
    fireEvent.click(screen.getByRole("tab", { name: "OpenRouter" }));
    fireEvent.click(screen.getByRole("button", { name: "Set up CLI" }));

    expect(useProvidersFocusStore.getState()).toMatchObject({
      focusHarnessId: "openrouter",
      focusTab: "general",
    });
    expect(openSettingsMock).toHaveBeenCalledWith({
      section: "providers",
      resetToGeneral: false,
      tab: null,
      draft: null,
      hostId: null,
    });
  });

  it("opens settings on the picker's exact provider, profile, and host", async () => {
    queryMock.providerStates = [
      providerCliStateWithProfiles({
        providerId: "claude-code",
        profiles: claudeProfilesForDropdown(),
      }),
    ];
    renderPicker({
      selection: {
        harnessId: "claude",
        modelSlug: "claude-opus-4-7",
        profileId: "work-profile",
      },
      createProfileHostId: "host-b",
    });

    await openPickerByTriggerName(/^Claude Opus 4\.7/);
    fireEvent.click(
      screen.getByRole("button", { name: "Provider CLI settings" }),
    );

    expect(useProvidersFocusStore.getState()).toMatchObject({
      focusHarnessId: "claude",
      focusHostId: "host-b",
      focusTargetHostId: "host-b",
      focusProfileId: "work-profile",
      startSignIn: false,
      focusTab: "usage",
    });
    expect(openSettingsMock).toHaveBeenCalledWith({
      section: "providers",
      resetToGeneral: false,
      tab: null,
      draft: null,
      hostId: null,
    });
  });

  function refuseWorkSlot(
    code: "PROFILE_NOT_READY" | "E_INVALID_ARGUMENT" | "signed-out-by-person",
    message: string,
  ): void {
    queryMock.providerStates = [
      providerCliStateWithProfiles({
        providerId: "claude-code",
        profiles: claudeProfilesForDropdown(),
      }),
    ];
    queryMock.selectedModelsByProfile.set("claude:work-profile", [
      model({
        harnessId: "claude",
        slug: "claude-work-only",
        label: "Claude Work only",
      }),
    ]);
    queryMock.refusedModelSlots.set(
      "claude:work-profile",
      new HostRpcError({
        code,
        message,
        requestId: "req-refused",
        method: "agent.gui.listModels",
        fatalDetails: null,
      }),
    );
    renderPicker({
      selection: {
        harnessId: "claude",
        modelSlug: "claude-opus-4-7",
        profileId: "work-profile",
      },
      createProfileHostId: "host-b",
    });
  }

  it.each(["PROFILE_NOT_READY", "E_INVALID_ARGUMENT"] as const)(
    "asks the host for the browsed account's models again from Try again after %s, and lists them once it answers",
    async (code) => {
      const sentence =
        "The selected provider profile is not ready yet. Try again shortly.";
      refuseWorkSlot(code, sentence);

      await openPickerByTriggerName("Select model, Work");
      screen.getByText(sentence);
      expect(
        screen.queryByRole("option", { name: "Claude Work only" }),
      ).toBeNull();
      const refetchesBefore = queryMock.calls.modelRefetches.length;

      // The host now answers the browsed slot.
      queryMock.refusedModelSlots.delete("claude:work-profile");
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));

      expect(queryMock.calls.modelRefetches.slice(refetchesBefore)).toEqual([
        "claude:work-profile",
      ]);
      expect(
        await screen.findByRole("option", { name: "Claude Work only" }),
      ).not.toBeNull();
      expect(screen.queryByText(sentence)).toBeNull();
    },
  );

  it("starts the browsed account's sign-in in Settings from Sign in", async () => {
    refuseWorkSlot("signed-out-by-person", "Needs a sign-in");

    await openPickerByTriggerName("Select model, Work");
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    expect(useProvidersFocusStore.getState()).toMatchObject({
      focusHarnessId: "claude",
      focusHostId: "host-b",
      focusTargetHostId: "host-b",
      focusProfileId: "work-profile",
      startSignIn: true,
    });
    expect(openSettingsMock).toHaveBeenCalledWith({
      section: "providers",
      resetToGeneral: false,
      tab: null,
      draft: null,
      hostId: null,
    });
  });

  describe("Kiro catalog sign-in", () => {
    const advice =
      "Open Settings → Providers, select this Kiro account, and sign in again or update its API key.";
    afterEach(() =>
      useDesktopDialogStore.setState({ reportIssueAvailable: false }),
    );

    beforeEach(() => {
      const kiro: HarnessOption = {
        ...CLAUDE_HARNESS,
        id: "kiro",
        label: "Kiro",
      };
      queryMock.harnesses = [kiro];
      queryMock.catalogHarnesses = [catalogHarness(kiro, [])];
      queryMock.providerStates = [
        providerCliStateWithProfiles({
          providerId: "kiro",
          profiles: claudeProfilesForDropdown(),
          loginCapability: {
            oauthArgs: ["login"],
            terminalLogin: {},
            remoteSafe: null,
            codePaste: null,
            token: { vars: ["KIRO_API_KEY"] },
            selfOpensBrowser: null,
          },
        }),
      ];
    });

    function signOutDefault(
      workStatus: "authenticated" | "unauthenticated",
    ): void {
      queryMock.providerStates = queryMock.providerStates.map((state) => ({
        ...state,
        auth: { ...state.auth, status: "unauthenticated" },
        localSignIn: { status: "signed-out", needsSignIn: true },
        profiles: [
          legacyProfile({
            profileId: "work-profile",
            label: "Work",
            kind: "managed",
            enabled: true,
            authStatus: workStatus,
          }),
        ],
      }));
    }

    async function openKiroFailure(
      profileId: string | null,
      message: string,
    ): Promise<void> {
      queryMock.refusedModelSlots.set(
        `kiro:${profileId ?? "<ambient>"}`,
        new HostRpcError({
          code: "RPC_ERROR",
          message,
          requestId: "req-kiro",
          method: "agent.gui.listModels",
          fatalDetails: null,
        }),
      );
      useDesktopDialogStore.setState({ reportIssueAvailable: true });
      recordNegotiatedHostManifest("host-b", {
        "providers.startTerminalLogin": { major: 3, minor: 0 },
      });
      renderPickerWithTerminalLogin({
        terminalLoginSurface: landingTerminalSurface(),
        selection: { harnessId: "kiro", modelSlug: "", profileId },
        createProfileHostId: "host-b",
      });
      await openPickerByTriggerName(/^Select model/);
      screen.getByText(message);
    }

    it.each(["signed in", "signed out"])(
      "opens only the browsed account for sign-in when the default is %s",
      async (status) => {
        if (status === "signed out") signOutDefault("unauthenticated");
        await openKiroFailure("work-profile", advice);
        expect(screen.getAllByRole("button", { name: "Sign in" })).toHaveLength(
          1,
        );
        expect(
          screen.queryByRole("button", { name: "Report issue" }),
        ).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
        expect(useProvidersFocusStore.getState()).toMatchObject({
          focusHarnessId: "kiro",
          focusTargetHostId: "host-b",
          focusProfileId: "work-profile",
          startSignIn: true,
          focusTab: "usage",
        });
        expect(openSettingsMock).toHaveBeenCalledWith(
          expect.objectContaining({ section: "providers" }),
        );
        expect(queryMock.terminalLoginRequests).toHaveLength(0);
      },
    );

    it.each(["loading", "loaded"])(
      "hides default sign-in while the managed catalog is %s",
      async (status) => {
        signOutDefault("authenticated");
        if (status === "loading") queryMock.heldModelHarnesses.add("kiro");
        queryMock.selectedModelsByProfile.set("kiro:work-profile", [
          model({ harnessId: "kiro", slug: "work-only", label: "Work only" }),
        ]);
        renderPicker({
          selection: {
            harnessId: "kiro",
            modelSlug: "",
            profileId: "work-profile",
          },
          createProfileHostId: "host-b",
        });
        await openPickerByTriggerName(/, Work$/);
        await screen.findByRole("option", {
          name: status === "loading" ? /Loading models/ : /Work only/,
        });
        expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
      },
    );

    it("still signs in the default account when browsing it", async () => {
      signOutDefault("unauthenticated");
      renderPicker({
        selection: { harnessId: "kiro", modelSlug: "", profileId: null },
        createProfileHostId: "host-b",
      });
      await openPickerByTriggerName(/^Select model/);
      fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
      expect(useProvidersFocusStore.getState()).toMatchObject({
        focusHarnessId: "kiro",
        focusTargetHostId: "host-b",
        focusProfileId: "ambient",
        startSignIn: true,
      });
    });

    it.each([
      { profileId: null, message: advice },
      {
        profileId: "work-profile",
        message: "Kiro model discovery failed: session timed out",
      },
    ])(
      "keeps a report action for an unrelated failure on $profileId",
      async ({ profileId, message }) => {
        await openKiroFailure(profileId, message);
        screen.getByRole("button", { name: "Report issue" });
        expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
      },
    );
  });

  it("starts a listed account's sign-in in Settings from its row in the account list", async () => {
    queryMock.providerStates = [
      providerCliStateWithProfiles({
        providerId: "claude-code",
        profiles: claudeProfilesForDropdown().map((profile) =>
          profile.profileId === "work-profile"
            ? {
                ...profile,
                auth: { ...profile.auth, status: "unauthenticated" },
              }
            : profile,
        ),
      }),
    ];
    renderPicker({
      selection: {
        harnessId: "claude",
        modelSlug: "claude-opus-4-7",
        profileId: null,
      },
      createProfileHostId: "host-b",
    });

    await openPickerByTriggerName(/^Claude Opus 4\.7/);
    fireEvent.click(screen.getByRole("button", { name: "Sign in to Work" }));

    expect(useProvidersFocusStore.getState()).toMatchObject({
      focusHarnessId: "claude",
      focusHostId: "host-b",
      focusTargetHostId: "host-b",
      focusProfileId: "work-profile",
      startSignIn: true,
    });
    expect(openSettingsMock).toHaveBeenCalledWith({
      section: "providers",
      resetToGeneral: false,
      tab: null,
      draft: null,
      hostId: null,
    });
  });

  it("withholds Sign in once the account's row reads waiting, before any models refetch", async () => {
    const sentence = "Needs a sign-in";
    const workProfiles = (notice: "waiting" | null) =>
      claudeProfilesForDropdown().map((profile) =>
        profile.profileId === "work-profile"
          ? { ...profile, personNotice: notice }
          : profile,
      );
    queryMock.providerStates = [
      providerCliStateWithProfiles({
        providerId: "claude-code",
        profiles: workProfiles(null),
      }),
    ];
    queryMock.refusedModelSlots.set(
      "claude:work-profile",
      new HostRpcError({
        code: "signed-out-by-person",
        message: sentence,
        requestId: "req-refused",
        method: "agent.gui.listModels",
        fatalDetails: null,
      }),
    );
    useDesktopDialogStore.setState({ reportIssueAvailable: true });
    try {
      const harness = pickerHarness({
        selection: {
          harnessId: "claude",
          modelSlug: "claude-opus-4-7",
          profileId: "work-profile",
        },
        createProfileHostId: "host-b",
      });
      const { rerender } = render(harness.element(false, undefined));
      await openPickerByTriggerName("Select model, Work");
      screen.getByText(sentence);
      screen.getByRole("button", { name: "Sign in" });
      const refetchesBefore = queryMock.calls.modelRefetches.length;

      // The providers list answers again with the account waiting; the models
      // slot is still refused and nothing has refetched it.
      queryMock.providerStates = [
        providerCliStateWithProfiles({
          providerId: "claude-code",
          profiles: workProfiles("waiting"),
        }),
      ];
      rerender(harness.element(false, undefined));

      await waitFor(() => {
        expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
      });
      expect(screen.getByText(sentence)).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Report issue" })).toBeNull();
      expect(queryMock.calls.modelRefetches.length).toBe(refetchesBefore);
    } finally {
      useDesktopDialogStore.setState({ reportIssueAvailable: false });
    }
  });

  it("opens Settings on the concrete default host behind a following picker", async () => {
    queryMock.concreteDefaultHostId = "default-host-1";
    queryMock.providerStates = [
      providerCliStateWithProfiles({
        providerId: "claude-code",
        profiles: claudeProfilesForDropdown(),
      }),
    ];
    renderPicker({
      selection: {
        harnessId: "claude",
        modelSlug: "claude-opus-4-7",
        profileId: "work-profile",
      },
    });

    await openPickerByTriggerName(/^Claude Opus 4\.7/);
    fireEvent.click(
      screen.getByRole("button", { name: "Provider CLI settings" }),
    );

    expect(useProvidersFocusStore.getState()).toMatchObject({
      focusHarnessId: "claude",
      focusHostId: "default-host-1",
      focusTargetHostId: "default-host-1",
      focusProfileId: "work-profile",
    });
  });

  it("keeps the query when switching harness, re-scopes the results, and commits", async () => {
    const { selections } = renderPicker(undefined);

    const input = await openPicker();
    // "opus" matches nothing in Codex (the active harness) -> scope-aware empty.
    fireEvent.change(input, { target: { value: "opus" } });
    expect(screen.getByText("No Codex models match")).not.toBeNull();
    expect(screen.queryByText("Claude Opus 4.7")).toBeNull();

    // Switching to Claude from the rail keeps the typed query and re-runs it
    // against Claude's models, now surfacing the match - AND commits the switch.
    fireEvent.click(screen.getByRole("tab", { name: "Claude" }));

    expect(input.value).toBe("opus");
    expect(
      screen.getByRole("option", { name: /Claude Opus 4\.7/ }),
    ).not.toBeNull();
    expect(selections.at(-1)?.harnessId).toBe("claude");
  });

  it("renders the thinking-effort slider in the picker footer", async () => {
    const { reasoningChanges } = renderPicker({
      reasoning: "high",
      storeModels: [
        model({
          slug: "gpt-5.5",
          label: "GPT-5.5",
          supportedReasoningEfforts: [
            { id: "low", label: "Low", description: null },
            { id: "high", label: "High", description: null },
          ],
        }),
      ],
    });

    await openPicker();

    expect(
      screen.getByRole("group", { name: "Thinking effort" }),
    ).not.toBeNull();
    const slider = screen.getByRole("slider", { name: "Thinking effort" });
    expect(slider.getAttribute("aria-valuetext")).toBe("High");

    fireEvent.keyDown(slider, { key: "ArrowLeft" });

    expect(reasoningChanges).toEqual(["low"]);
  });

  it("renders thinking effort buttons in the picker footer under the list setting", async () => {
    useLayoutStore
      .getState()
      .setRegionValues("model", { reasoningControl: "list" });
    const { reasoningChanges } = renderPicker({
      reasoning: "high",
      storeModels: [
        model({
          slug: "gpt-5.5",
          label: "GPT-5.5",
          supportedReasoningEfforts: [
            { id: "low", label: "Low", description: null },
            { id: "high", label: "High", description: null },
          ],
        }),
      ],
    });

    await openPicker();

    expect(
      screen.getByRole("group", { name: "Thinking effort" }),
    ).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "High" }).getAttribute("aria-pressed"),
    ).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "Low" }));

    expect(reasoningChanges).toEqual(["low"]);
  });

  it("lights the slider's max treatment when the sub-leader digit lands on the last stop", async () => {
    // The ⌥-digit chord reaches the level through `usePickerLeaderScope`,
    // never touching the slider - so this is the route that proves the max
    // treatment is a reading of the VALUE inside a presented picker, not of
    // a gesture some handler in the strip happened to see. The sparkle field
    // is gated on the picker's own `visibleOpen`, which only the real picker
    // threads through.
    renderPicker({
      reasoning: "low",
      storeModels: [
        model({
          slug: "gpt-5.5",
          label: "GPT-5.5",
          supportedReasoningEfforts: [
            { id: "low", label: "Low", description: null },
            { id: "high", label: "High", description: null },
          ],
        }),
      ],
    });

    await openPicker();
    expect(screen.queryByTestId("model-reasoning-max-sparkles")).toBeNull();

    act(() => {
      fireLeaderDigit(2, "alt", false);
    });

    const slider = screen.getByTestId("model-reasoning-slider");
    expect(slider.getAttribute("data-max")).toBe("true");
    expect(screen.getByTestId("model-reasoning-max-sparkles")).not.toBeNull();
    expect(screen.getByTestId("model-reasoning-range").className).toContain(
      "reasoning-effort-max-range",
    );
  });

  it("leaves the slider static when the sub-leader digit lands short of the last stop", async () => {
    renderPicker({
      reasoning: "high",
      storeModels: [
        model({
          slug: "gpt-5.5",
          label: "GPT-5.5",
          supportedReasoningEfforts: [
            { id: "low", label: "Low", description: null },
            { id: "high", label: "High", description: null },
          ],
        }),
      ],
    });

    await openPicker();
    act(() => {
      fireLeaderDigit(1, "alt", false);
    });

    expect(
      screen.getByTestId("model-reasoning-slider").getAttribute("data-max"),
    ).toBeNull();
    expect(screen.queryByTestId("model-reasoning-max-sparkles")).toBeNull();
  });

  it("renders fast mode controls in the picker footer", async () => {
    const { serviceTierChanges } = renderPicker({
      withServiceTier: true,
      storeModels: [
        model({
          slug: "gpt-5.5",
          label: "GPT-5.5",
          supportedServiceTiers: [
            { id: "standard", label: "Standard", description: null },
            { id: "fast", label: "Fast", description: null },
          ],
          defaultServiceTier: "standard",
        }),
      ],
    });

    await openPicker();

    const fastButton = screen.getByRole("button", { name: "Fast mode" });
    expect(fastButton.getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(fastButton);

    expect(serviceTierChanges).toEqual(["fast"]);
  });

  it("offers Fast mode when Codex Astra advertises priority as its default", async () => {
    const astra = model({
      slug: "gpt-6.2-astra",
      label: "GPT-6.2 Astra",
      supportedServiceTiers: [
        { id: "priority", label: "Fast", description: null },
      ],
      defaultServiceTier: "priority",
    });
    queryMock.selectedModelsByHarness.set("codex", [astra]);
    const { serviceTierChanges } = renderPicker({
      selection: { harnessId: "codex", modelSlug: astra.slug, profileId: null },
      storeModels: [astra],
      withServiceTier: true,
    });

    await openPickerByTriggerName(/^GPT-6\.2 Astra/);

    const fastButton = screen.getByRole("button", { name: "Fast mode" });
    expect(fastButton.getAttribute("aria-pressed")).toBe("false");
    expect(serviceTierChanges).toEqual([]);

    fireEvent.click(fastButton);
    expect(fastButton.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(fastButton);
    expect(serviceTierChanges).toEqual(["priority", ""]);
  });

  it("marks fast mode active in the picker footer", async () => {
    renderPicker({
      withServiceTier: true,
      serviceTier: "fast",
      storeModels: [
        model({
          slug: "gpt-5.5",
          label: "GPT-5.5",
          supportedServiceTiers: [
            { id: "standard", label: "Standard", description: null },
            { id: "fast", label: "Fast", description: null },
          ],
          defaultServiceTier: "standard",
        }),
      ],
    });

    await openPicker();

    expect(
      screen
        .getByRole("button", { name: "Fast mode" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("supports Arrow, Enter, and Escape from the search input", async () => {
    const { selections } = renderPicker(undefined);

    const input = await openPicker();
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(selections).toEqual([
      { harnessId: "codex", modelSlug: "gpt-4.1", profileId: null },
    ]);
  });

  it("clears search with Escape before closing the picker", async () => {
    renderPicker(undefined);

    const input = await openPicker();
    fireEvent.change(input, { target: { value: "4.1" } });
    // Scoped filter is active: GPT-5.5 is hidden behind the query (it still
    // labels the trigger button, so assert on the list option only).
    expect(screen.queryByRole("option", { name: /GPT-5\.5/ })).toBeNull();

    fireEvent.keyDown(input, { key: "Escape" });

    // Escape clears the query first (not closing), restoring the full Codex list.
    expect(input.value).toBe("");
    expect(screen.getByRole("option", { name: /GPT-5\.5/ })).not.toBeNull();
    expect(
      screen.getByRole("tablist", { name: "Model providers" }),
    ).not.toBeNull();
  });

  it("keeps profile-menu navigation out of the model list", async () => {
    queryMock.providerStates = [
      providerCliStateWithProfiles({
        providerId: "claude-code",
        profiles: claudeProfilesForDropdown(),
      }),
    ];
    renderPicker(undefined);

    await openPicker();
    fireEvent.click(screen.getByRole("tab", { name: "Claude" }));
    const opus = screen.getByRole("option", { name: /Claude Opus 4\.7/ });
    const sonnet = screen.getByRole("option", {
      name: /Claude Sonnet 4\.6/,
    });
    fireEvent.mouseEnter(opus);
    expect(opus.dataset.active).toBe("true");
    expect(sonnet.dataset.active).toBe("false");

    fireEvent.keyDown(screen.getByTestId("profile-dropdown-content"), {
      key: "ArrowDown",
    });
    expect(opus.dataset.active).toBe("true");
    expect(sonnet.dataset.active).toBe("false");
  });

  it("keeps every leader binding but changes nothing while a sandbox prompt hides the controls, and resumes once it goes", async () => {
    queryMock.providerStates = [
      providerCliStateWithProfiles({
        providerId: "claude-code",
        profiles: claudeProfilesForDropdown(),
      }),
    ];
    const harness = pickerHarness({
      selection: {
        harnessId: "claude",
        modelSlug: "claude-sonnet-4-6",
        profileId: null,
      },
      reasoning: "low",
      withServiceTier: true,
      storeModels: [
        model({
          harnessId: "claude",
          slug: "claude-sonnet-4-6",
          label: "Claude Sonnet 4.6",
          supportedReasoningEfforts: [
            { id: "low", label: "Low", description: null },
            { id: "high", label: "High", description: null },
          ],
          supportedServiceTiers: [
            { id: "standard", label: "Standard", description: null },
            { id: "fast", label: "Fast", description: null },
          ],
          defaultServiceTier: "standard",
        }),
      ],
    });
    const withPrompt = (prompt: ReactNode) => (
      <DraftSandboxPickerContext value={prompt}>
        {harness.element(false, undefined)}
      </DraftSandboxPickerContext>
    );
    const view = render(withPrompt(<p>Start a sandbox to see its models</p>));
    fireEvent.click(
      screen.getByRole("button", { name: /^Claude Sonnet 4\.6/ }),
    );
    await screen.findByText("Start a sandbox to see its models");

    const chords = [
      { digit: 2, modifier: "modShift", actionId: "model.profile.byDigit" },
      { digit: 2, modifier: "alt", actionId: "model.reasoning.byDigit" },
      { digit: 0, modifier: "alt", actionId: "model.reasoning.byDigit" },
      { digit: 1, modifier: "mod", actionId: "model.provider.byDigit" },
    ] as const;
    for (const chord of chords) {
      const match = leaderMatch(chord.digit, chord.modifier, false);
      expect(match?.actionId).toBe(chord.actionId);
      let handled = true;
      act(() => {
        handled = match?.run() ?? true;
      });
      expect(handled).toBe(false);
    }
    expect(harness.selections).toEqual([]);
    expect(harness.reasoningChanges).toEqual([]);
    expect(harness.serviceTierChanges).toEqual([]);

    view.rerender(withPrompt(null));
    await screen.findByRole("textbox", { name: /^Search/ });
    act(() => {
      fireLeaderDigit(2, "alt", false);
      fireLeaderDigit(0, "alt", false);
      fireLeaderDigit(2, "modShift", false);
    });

    expect(harness.reasoningChanges).toEqual(["high"]);
    expect(harness.serviceTierChanges).toEqual(["fast"]);
    expect(harness.selections.at(-1)?.profileId).toBe("work-profile");
  });

  it("commits a switch via the leader digit", async () => {
    const { selections } = renderPicker(undefined);

    await openPicker();
    // ⌘2 → the 2nd rail provider (Claude). Now COMMITS the switch (was
    // browse-only), exactly like clicking the rail icon; the popover stays open.
    act(() => {
      fireLeaderDigit(2, "mod", false);
    });

    await waitFor(() => {
      expect(
        screen
          .getByRole("tab", { name: "Claude" })
          .getAttribute("aria-selected"),
      ).toBe("true");
    });
    expect(screen.getByText("Claude Sonnet 4.6")).not.toBeNull();
    expect(selections.at(-1)?.harnessId).toBe("claude");
  });

  it("sets the thinking level with the sub-leader digit", async () => {
    const { reasoningChanges } = renderPicker({
      reasoning: "low",
      storeModels: [
        model({
          slug: "gpt-5.5",
          label: "GPT-5.5",
          supportedReasoningEfforts: [
            { id: "low", label: "Low", description: null },
            { id: "high", label: "High", description: null },
          ],
        }),
      ],
    });

    await openPicker();
    // ⌥2 → second thinking level. The browsed provider (Codex) matches the
    // selected model's, so the footer is actionable.
    act(() => {
      fireLeaderDigit(2, "alt", false);
    });

    expect(reasoningChanges).toEqual(["high"]);
  });

  it("sets the thinking level on the now-committed model after a rail switch", async () => {
    // The old "browse a different provider without committing" premise is gone -
    // a rail switch now COMMITS. Once the new harness's catalog loads, the footer
    // reflects the committed model and ⌥-digit sets ITS effort.
    const { store, reasoningChanges } = renderPicker({
      storeModels: [
        model({
          slug: "gpt-5.5",
          label: "GPT-5.5",
          supportedReasoningEfforts: [
            { id: "low", label: "Low", description: null },
            { id: "high", label: "High", description: null },
          ],
        }),
      ],
    });

    await openPicker();
    fireEvent.click(screen.getByRole("tab", { name: "Claude" }));
    // Hook reloads Claude's catalog post-switch; the committed (empty) slug
    // resolves to the first Claude model, which exposes thinking levels.
    pushStoreCatalog(
      store,
      "claude",
      [
        model({
          harnessId: "claude",
          slug: "claude-opus-4-7",
          label: "Claude Opus 4.7",
          defaultReasoningEffort: "low",
          supportedReasoningEfforts: [
            { id: "low", label: "Low", description: null },
            { id: "high", label: "High", description: null },
          ],
        }),
      ],
      null,
    );
    act(() => {
      fireLeaderDigit(2, "alt", false);
    });

    expect(reasoningChanges.at(-1)).toBe("high");
  });

  it("toggles fast mode with the sub-leader digit 0, mirroring the click toggle", async () => {
    const { serviceTierChanges } = renderPicker({
      withServiceTier: true,
      storeModels: [
        model({
          slug: "gpt-5.5",
          label: "GPT-5.5",
          supportedServiceTiers: [
            { id: "standard", label: "Standard", description: null },
            { id: "fast", label: "Fast", description: null },
          ],
          defaultServiceTier: "standard",
        }),
      ],
    });

    const input = await openPicker();
    act(() => {
      fireLeaderDigit(0, "alt", false);
    });

    expect(serviceTierChanges).toEqual(["fast"]);
    // A pure state write, same as the rail/reasoning digits above - the
    // search box keeps focus and the popover stays open.
    expect(document.activeElement).toBe(input);
    expect(screen.getByRole("textbox", { name: /^Search/ })).toBe(input);
  });

  it("steps Standard, Fast, Ultrafast, Standard with the sub-leader digit 0 on a dual-tier model", async () => {
    const dual = model({
      slug: "gpt-5.5",
      label: "GPT-5.5",
      supportedServiceTiers: [
        { id: "priority", label: "Fast", description: null },
        { id: "ultrafast", label: "Ultrafast", description: null },
      ],
      defaultServiceTier: null,
    });
    const seen: ServiceTier[] = [];
    for (const start of ["", "priority", "ultrafast"] as const) {
      const { serviceTierChanges } = renderPicker({
        selection: {
          harnessId: "codex",
          modelSlug: "gpt-5.5",
          profileId: null,
        },
        withServiceTier: true,
        serviceTier: start,
        storeModels: [dual],
      });
      await openPicker();
      act(() => {
        fireLeaderDigit(0, "alt", false);
      });
      seen.push(...serviceTierChanges);
      cleanup();
    }

    expect(seen).toEqual(["priority", "ultrafast", ""]);
  });

  it("toggles fast mode off with a second sub-leader digit 0", async () => {
    const { serviceTierChanges } = renderPicker({
      withServiceTier: true,
      serviceTier: "fast",
      storeModels: [
        model({
          slug: "gpt-5.5",
          label: "GPT-5.5",
          supportedServiceTiers: [
            { id: "standard", label: "Standard", description: null },
            { id: "fast", label: "Fast", description: null },
          ],
          defaultServiceTier: "standard",
        }),
      ],
    });

    await openPicker();
    act(() => {
      fireLeaderDigit(0, "alt", false);
    });

    expect(serviceTierChanges).toEqual([""]);
  });

  it("toggles fast mode with the sub-leader digit 0 on a model with no thinking levels", async () => {
    const { serviceTierChanges, reasoningChanges } = renderPicker({
      withServiceTier: true,
      storeModels: [
        model({
          slug: "gpt-5.5",
          label: "GPT-5.5",
          supportedReasoningEfforts: [],
          supportedServiceTiers: [
            { id: "standard", label: "Standard", description: null },
            { id: "fast", label: "Fast", description: null },
          ],
          defaultServiceTier: "standard",
        }),
      ],
    });

    await openPicker();
    act(() => {
      fireLeaderDigit(0, "alt", false);
    });

    expect(serviceTierChanges).toEqual(["fast"]);
    expect(reasoningChanges).toEqual([]);
  });

  it("no-ops the sub-leader digit 0 when the selected model reports no service tiers", async () => {
    const { serviceTierChanges } = renderPicker({
      withServiceTier: true,
      reasoning: "low",
      storeModels: [
        model({
          slug: "gpt-5.5",
          label: "GPT-5.5",
          supportedReasoningEfforts: [
            { id: "low", label: "Low", description: null },
            { id: "high", label: "High", description: null },
          ],
          supportedServiceTiers: [],
        }),
      ],
    });

    await openPicker();

    // The footer config is present (`withServiceTier: true`) - this is the
    // per-model conditional case, not a caller that disabled Fast outright:
    // `selectableServiceTiersForModel` has nothing to offer, so no Fast
    // button renders at all.
    expect(screen.queryByRole("button", { name: "Fast mode" })).toBeNull();

    act(() => {
      fireLeaderDigit(0, "alt", false);
    });

    // `stepServiceTier` bails out on the missing upgrade tier rather than
    // throwing.
    expect(serviceTierChanges).toEqual([]);
  });

  it("reserves the sub-leader digit 0 for Fast - it no longer reaches a tenth thinking level", async () => {
    const tenLevels = Array.from({ length: 10 }, (_, i) => ({
      id: `l${i + 1}`,
      label: `Level ${i + 1}`,
      description: null,
    }));
    const { reasoningChanges, serviceTierChanges } = renderPicker({
      reasoning: "l1",
      withServiceTier: true,
      storeModels: [
        model({
          slug: "gpt-5.5",
          label: "GPT-5.5",
          supportedReasoningEfforts: tenLevels,
          supportedServiceTiers: [
            { id: "standard", label: "Standard", description: null },
            { id: "fast", label: "Fast", description: null },
          ],
          defaultServiceTier: "standard",
        }),
      ],
    });

    await openPicker();
    // ⌥9 still reaches the 9th (and now last reachable) level.
    act(() => {
      fireLeaderDigit(9, "alt", false);
    });
    expect(reasoningChanges).toEqual(["l9"]);

    // ⌥0 toggles Fast instead of the 10th level ("l10") the old
    // `digit === 0 ? 9 : digit - 1` mapping used to reach.
    act(() => {
      fireLeaderDigit(0, "alt", false);
    });
    expect(reasoningChanges).toEqual(["l9"]);
    expect(serviceTierChanges).toEqual(["fast"]);
  });

  it("consumes a repeated sub-leader digit 0 keydown without re-toggling fast mode", async () => {
    const { serviceTierChanges } = renderPicker({
      withServiceTier: true,
      storeModels: [
        model({
          slug: "gpt-5.5",
          label: "GPT-5.5",
          supportedServiceTiers: [
            { id: "standard", label: "Standard", description: null },
            { id: "fast", label: "Fast", description: null },
          ],
          defaultServiceTier: "standard",
        }),
      ],
    });

    await openPicker();
    act(() => {
      fireLeaderDigit(0, "alt", false);
    });
    expect(serviceTierChanges).toEqual(["fast"]);

    // OS key-repeat while the chord is held must not flip the toggle again.
    act(() => {
      fireLeaderDigit(0, "alt", true);
    });
    expect(serviceTierChanges).toEqual(["fast"]);
  });

  it("does not commit a degraded provider (browse + reauth CTA only)", async () => {
    // OpenRouter is signed-out -> degraded. Clicking it browses (the panel shows
    // its reauth CTA) but must NOT commit a switch.
    queryMock.providerStates = [
      providerCliState({
        providerId: "openrouter",
        authStatus: "unauthenticated",
        apiKey: { supported: true, configured: false, source: null },
      }),
    ];
    const { selections } = renderPicker(undefined);

    await openPicker();
    fireEvent.click(screen.getByRole("tab", { name: "OpenRouter" }));

    // Browsed (rail rebased) but never committed.
    expect(
      screen
        .getByRole("tab", { name: "OpenRouter" })
        .getAttribute("aria-selected"),
    ).toBe("true");
    expect(selections).toEqual([]);
  });

  it("restores the remembered (harness, model) effort + tier on a rail switch", async () => {
    recordMemory({
      harnessId: "claude",
      model: "claude-opus-4-7",
      reasoningEffort: "high",
      serviceTier: "fast",
    });
    const { selections, reasoningChanges, serviceTierChanges } = renderPicker({
      withServiceTier: true,
    });

    await openPicker();
    fireEvent.click(screen.getByRole("tab", { name: "Claude" }));

    // The switch restores the harness's last model AND that pair's effort/tier.
    expect(selections.at(-1)).toEqual({
      harnessId: "claude",
      modelSlug: "claude-opus-4-7",
      profileId: null,
    });
    expect(reasoningChanges.at(-1)).toBe("high");
    expect(serviceTierChanges.at(-1)).toBe("fast");
  });

  it("restores a (harness, model) record on a model-row pick", async () => {
    recordMemory({
      harnessId: "codex",
      model: "gpt-4.1",
      reasoningEffort: "high",
      serviceTier: null,
    });
    const { selections, reasoningChanges } = renderPicker(undefined);

    await openPicker();
    fireEvent.click(screen.getByRole("option", { name: /GPT-4\.1/ }));

    expect(selections.at(-1)).toEqual({
      harnessId: "codex",
      modelSlug: "gpt-4.1",
      profileId: null,
    });
    expect(reasoningChanges.at(-1)).toBe("high");
  });

  it("uses the model's own default effort for an unvisited model (no-carry)", async () => {
    // No memory for this (harness, model): the pick passes reasoning "" and the
    // store resolves it to the model's OWN default, overriding the sticky value.
    const { reasoningChanges } = renderPicker({
      reasoning: "high",
      storeModels: [
        model({
          harnessId: "codex",
          slug: "gpt-4.1",
          label: "GPT-4.1",
          defaultReasoningEffort: "medium",
          supportedReasoningEfforts: [
            { id: "low", label: "Low", description: null },
            { id: "medium", label: "Medium", description: null },
            { id: "high", label: "High", description: null },
          ],
        }),
      ],
    });

    // The trigger reflects the store's first model (GPT-4.1) here, not GPT-5.5.
    await openPickerByTriggerName(/^GPT-4\.1/);
    fireEvent.click(screen.getByRole("option", { name: /GPT-4\.1/ }));

    expect(reasoningChanges.at(-1)).toBe("medium");
  });

  it("resolves a stale remembered slug to the first model on a switch", async () => {
    // Claude's remembered model was delisted. The switch carries the stale slug,
    // and once Claude's catalog loads (without it) the derive falls back to the
    // first model.
    recordMemory({
      harnessId: "claude",
      model: "claude-delisted",
      reasoningEffort: null,
      serviceTier: null,
    });
    const { store, selections } = renderPicker(undefined);

    await openPicker();
    fireEvent.click(screen.getByRole("tab", { name: "Claude" }));
    // Stale slug is held for display until the catalog proves it absent.
    expect(selections.at(-1)).toEqual({
      harnessId: "claude",
      modelSlug: "claude-delisted",
      profileId: null,
    });

    pushStoreCatalog(
      store,
      "claude",
      [
        model({
          harnessId: "claude",
          slug: "claude-opus-4-7",
          label: "Claude Opus 4.7",
        }),
      ],
      null,
    );

    // Catalog loaded WITHOUT the stale slug -> resolves to the first model.
    expect(store.getState().selection).toEqual({
      harnessId: "claude",
      modelSlug: "claude-opus-4-7",
      profileId: null,
    });
  });

  /**
   * The global test shim answers a pointer query with `matches: false`, which
   * is the fine-pointer arm. A spy, so the suite's `restoreAllMocks` puts the
   * shim back and a coarse pointer cannot leak into the next test.
   */
  function stubCoarsePointer(coarse: boolean): void {
    const shim = window.matchMedia.bind(window);
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
      ...shim(query),
      matches: coarse && query === "(pointer: coarse)",
    }));
  }

  /**
   * Search-on-open is a hardware-keyboard convenience, and the panel is opened
   * on every harness or model change. On a touch pointer the same focus is a
   * software keyboard over the list the tap was aiming at, so it stands down.
   *
   * Both arms are pinned because the coarse arm is invisible on every
   * developer's machine: asserting only the focused case keeps passing after
   * the gate is deleted.
   */
  describe("search autofocus", () => {
    it("focuses the search when a fine pointer is driving", async () => {
      stubCoarsePointer(false);
      renderPicker(undefined);
      const input = await openPicker();

      await waitFor(() => expect(document.activeElement).toBe(input));
    });

    it("leaves the search alone on a coarse pointer", async () => {
      stubCoarsePointer(true);
      renderPicker(undefined);
      // A real pointer press focuses the trigger before the popover opens;
      // jsdom's synthetic click does not, and the trigger holding focus is
      // exactly what makes declining safe rather than stranding.
      screen.getByRole("button", { name: /^GPT-5\.5/ }).focus();
      const input = await openPicker();

      expect(document.activeElement).not.toBe(input);
      // Declining strands nothing here: the trigger is a still-mounted button
      // in the composer toolbar, and closing leaves focus on it.
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: /^GPT-5\.5/ }),
      );
    });
  });

  // Focusing the message box raises a phone's keyboard, and a label opened by
  // the focus handed back has nothing on a touch screen to close it.
  it("gives focus back to the trigger, without its label, when the list closes on a coarse pointer", async () => {
    stubCoarsePointer(true);
    const messageBox = document.createElement("textarea");
    document.body.append(messageBox);
    const unregister = registerComposerFocus(
      "coarse-close-composer",
      {
        focus: (isCurrent) => {
          if (isCurrent()) messageBox.focus();
        },
        containsActiveElement: (activeElement) => activeElement === messageBox,
        isEligible: () => true,
      },
      true,
      () => true,
    );

    try {
      renderPicker(undefined);
      const trigger = screen.getByRole("button", { name: /^GPT-5\.5/ });
      const search = await openPicker();
      // The person tapped into the search, so closing has focus to hand back.
      search.focus();
      fireEvent.keyDown(search, { key: "Escape" });

      await waitFor(() => expect(document.activeElement).toBe(trigger));
      expect(screen.queryByRole("tooltip")).toBeNull();
      // A tablet's keyboard still reaches the label.
      act(() => trigger.blur());
      act(() => trigger.focus());
      expect(await screen.findByRole("tooltip")).not.toBeNull();
    } finally {
      unregister();
      messageBox.remove();
      resetPrimaryFocusCoordinatorForTests();
    }
  });

  describe("HarnessModelPicker with an embedding", () => {
    const CLAUDE_MEMORY_SLUG = "claude-opus-4-7";
    const CLAUDE_EMBEDDING_SLUG = "claude-sonnet-4-6";
    const CODEX_MEMORY_SLUG = "gpt-4.1";
    const CODEX_EMBEDDING_SLUG = "gpt-5.5";

    function embeddingSwitchModel(harnessId: ProviderId): string {
      if (harnessId === "claude") return CLAUDE_EMBEDDING_SLUG;
      if (harnessId === "codex") return CODEX_EMBEDDING_SLUG;
      return "";
    }

    // Built once per test, so the object stays stable across the memoized
    // picker's re-renders, as `HarnessModelPickerEmbedding` asks.
    function judgeEmbedding(input: {
      readonly selectionMarked: boolean;
      readonly openRef: RefObject<(() => void) | null>;
    }): HarnessModelPickerEmbedding {
      return {
        trigger: <button type="button">Judge face</button>,
        providerSwitchModel: embeddingSwitchModel,
        selectionMarked: input.selectionMarked,
        openRef: input.openRef,
        closeRef: null,
        followSelectionRef: null,
        onOpenChange: null,
        footer: null,
        listsHarness: null,
      };
    }

    function markedEmbedding(): HarnessModelPickerEmbedding {
      return judgeEmbedding({
        selectionMarked: true,
        openRef: { current: null },
      });
    }

    function seedProviderMemory(): void {
      useComposerHarnessMemoryStore.getState().record(TEST_HOST_ID, {
        ultracode: false,
        harnessId: "claude",
        model: CLAUDE_MEMORY_SLUG,
        permissionMode: "supervised",
        reasoningEffort: "high",
        serviceTier: null,
        agentMode: "regular",
        profileId: null,
      });
      useComposerHarnessMemoryStore.getState().record(TEST_HOST_ID, {
        ultracode: false,
        harnessId: "codex",
        model: CODEX_MEMORY_SLUG,
        permissionMode: "supervised",
        reasoningEffort: "low",
        serviceTier: null,
        agentMode: "regular",
        profileId: null,
      });
    }

    async function openJudgePicker(): Promise<HTMLInputElement> {
      return openPickerByTriggerName("Judge face");
    }

    it("still lists a provider the host never judges on in a composer's picker", async () => {
      const codex: HarnessOption = { ...CODEX_HARNESS, canJudge: false };
      queryMock.harnesses = [codex, CLAUDE_HARNESS];
      queryMock.catalogHarnesses = [
        catalogHarness(codex, codexModels()),
        catalogHarness(CLAUDE_HARNESS, claudeModels()),
      ];
      renderPicker({ embedding: null });

      await openPickerByTriggerName(/^GPT-5\.5/);

      expect(screen.getByRole("tab", { name: "Codex" })).not.toBeNull();
    });

    it("leaves an unlisted provider off the rail while the model catalog has not answered", async () => {
      queryMock.catalogHarnesses = [];
      const embedding: HarnessModelPickerEmbedding = {
        ...markedEmbedding(),
        listsHarness: (row) => row.id !== "claude",
      };
      renderPicker({ embedding });

      await openJudgePicker();

      expect(screen.getByRole("tab", { name: "Codex" })).not.toBeNull();
      expect(screen.queryByRole("tab", { name: "Claude" })).toBeNull();
    });

    it("commits a rail click onto the embedding's provider-switch slug, not composer memory", async () => {
      seedProviderMemory();
      const embedding = markedEmbedding();
      const { store } = renderPicker({ embedding });

      await openJudgePicker();
      fireEvent.click(screen.getByRole("tab", { name: "Claude" }));

      expect(store.getState().selection).toEqual({
        harnessId: "claude",
        modelSlug: CLAUDE_EMBEDDING_SLUG,
        profileId: null,
      });
    });

    it("commits a ⌘-digit rail switch onto the embedding's provider-switch slug", async () => {
      seedProviderMemory();
      const embedding = markedEmbedding();
      const { store } = renderPicker({ embedding });

      await openJudgePicker();
      act(() => {
        fireLeaderDigit(2, "mod", false);
      });

      expect(store.getState().selection).toEqual({
        harnessId: "claude",
        modelSlug: CLAUDE_EMBEDDING_SLUG,
        profileId: null,
      });
    });

    it("writes no composer memory when the store's host is unresolved", async () => {
      queryMock.providerStates = [
        providerCliStateWithProfiles({
          providerId: "claude-code",
          profiles: claudeProfilesForDropdown(),
        }),
      ];
      const embedding = markedEmbedding();
      const { store } = renderPicker({ embedding, hostId: null });
      const listener = vi.fn();
      const unsubscribe = useComposerHarnessMemoryStore.subscribe(listener);

      await openJudgePicker();
      fireEvent.click(screen.getByRole("tab", { name: "Claude" }));
      act(() => {
        fireLeaderDigit(1, "mod", false);
      });
      fireEvent.click(screen.getByRole("option", { name: /GPT-4\.1/ }));
      fireEvent.click(screen.getByRole("tab", { name: "Claude" }));
      fireEvent.click(screen.getByRole("menuitem", { name: "Work" }));

      expect(store.getState().selection.harnessId).toBe("claude");
      expect(store.getState().selection.profileId).toBe("work-profile");
      expect(listener).not.toHaveBeenCalled();
      expect(useComposerHarnessMemoryStore.getState().byHost).toEqual({});
      unsubscribe();
    });

    it("commits a cross-provider profile pick onto the embedding's provider-switch slug", async () => {
      const codex = codexModels();
      const signedOutClaude: HarnessOption = {
        ...CLAUDE_HARNESS,
        available: false,
        error: "Claude is signed out",
      };
      queryMock.harnesses = [CODEX_HARNESS, signedOutClaude];
      queryMock.catalogHarnesses = [
        catalogHarness(CODEX_HARNESS, codex),
        catalogHarness(signedOutClaude, []),
      ];
      queryMock.selectedModelsByHarness = new Map([
        ["codex", codex],
        ["claude", []],
      ]);
      const degradedClaude = providerCliStateWithProfiles({
        providerId: "claude-code",
        profiles: claudeProfilesForDropdown(),
      });
      queryMock.providerStates = [
        {
          ...degradedClaude,
          auth: { ...degradedClaude.auth, status: "unauthenticated" },
        },
      ];
      seedProviderMemory();
      const embedding = markedEmbedding();
      const { store } = renderPicker({ embedding });

      await openJudgePicker();
      fireEvent.click(screen.getByRole("tab", { name: "Claude" }));
      expect(store.getState().selection.harnessId).toBe("codex");

      fireEvent.click(screen.getByRole("menuitem", { name: "Work" }));

      expect(store.getState().selection).toEqual({
        harnessId: "claude",
        modelSlug: CLAUDE_EMBEDDING_SLUG,
        profileId: "work-profile",
      });
    });

    it("fills openRef with an opener and clears it on unmount", async () => {
      const openRef: RefObject<(() => void) | null> = { current: null };
      const embedding = judgeEmbedding({ selectionMarked: true, openRef });
      const harness = pickerHarness({ embedding });
      const { unmount } = render(harness.element(false, undefined));

      expect(openRef.current).not.toBeNull();
      act(() => {
        openRef.current?.();
      });
      expect(
        await screen.findByRole("dialog", { name: "Select model" }),
      ).not.toBeNull();

      unmount();
      expect(openRef.current).toBeNull();
    });

    it("uses the caller's face as the trigger, returns focus to it on Esc, and skips the composer close hand-off", async () => {
      const composerFocus = vi.fn();
      const composer = document.createElement("textarea");
      composer.setAttribute("data-testid", "registered-composer");
      document.body.append(composer);
      const unregister = registerComposerFocus(
        "embedding-picker-composer",
        {
          focus: (isCurrent) => {
            composerFocus();
            if (isCurrent()) composer.focus();
          },
          containsActiveElement: (activeElement) => activeElement === composer,
          isEligible: () => true,
        },
        true,
        () => true,
      );

      try {
        const embedding = markedEmbedding();
        renderPicker({ embedding });

        const face = screen.getByRole("button", { name: "Judge face" });
        expect(screen.queryByRole("button", { name: /^GPT-5\.5/ })).toBeNull();
        fireEvent.focus(face);
        expect(screen.queryByRole("tooltip")).toBeNull();

        const input = await openJudgePicker();
        expect(
          screen.getByRole("dialog", { name: "Select model" }),
        ).not.toBeNull();

        fireEvent.keyDown(input, { key: "Escape" });
        await waitFor(() => {
          expect(
            screen.queryByRole("dialog", { name: "Select model" }),
          ).toBeNull();
        });
        expect(document.activeElement).toBe(face);
        expect(composerFocus).not.toHaveBeenCalled();

        cleanup();
        composerFocus.mockClear();
        renderPicker(undefined);
        const composerInput = await openPicker();
        fireEvent.keyDown(composerInput, { key: "Escape" });
        await waitFor(() => {
          expect(
            screen.queryByRole("dialog", { name: "Select model" }),
          ).toBeNull();
        });
        expect(composerFocus).toHaveBeenCalled();
        expect(document.activeElement).toBe(composer);
      } finally {
        unregister();
        composer.remove();
        resetPrimaryFocusCoordinatorForTests();
      }
    });

    it("does not fall back to an inactive split partner in the focused surface on Esc when no composer is active", async () => {
      const partnerFocus = vi.fn();
      const partner = document.createElement("textarea");
      document.body.append(partner);
      const unregister = registerComposerFocus(
        "inactive-split-partner",
        {
          focus: (isCurrent) => {
            partnerFocus();
            if (isCurrent()) partner.focus();
          },
          containsActiveElement: (activeElement) => activeElement === partner,
          isEligible: () => partner.isConnected,
        },
        false,
        () => true,
      );

      try {
        renderPicker(undefined);
        const composerInput = await openPicker();
        fireEvent.keyDown(composerInput, { key: "Escape" });
        await waitFor(() => {
          expect(
            screen.queryByRole("dialog", { name: "Select model" }),
          ).toBeNull();
        });
        expect(partnerFocus).not.toHaveBeenCalled();
        expect(document.activeElement).not.toBe(partner);
      } finally {
        unregister();
        partner.remove();
        resetPrimaryFocusCoordinatorForTests();
      }
    });

    it("returns focus to its owning composer surface on Esc even when another active composer is registered ahead of it", async () => {
      const inlineEditFocus = vi.fn();
      const owningFocus = vi.fn();
      const inlineEdit = document.createElement("textarea");
      const owningComposer = document.createElement("textarea");
      document.body.append(inlineEdit, owningComposer);
      const unregisterInlineEdit = registerComposerFocus(
        "inline-edit-surface",
        {
          focus: (isCurrent) => {
            inlineEditFocus();
            if (isCurrent()) inlineEdit.focus();
          },
          containsActiveElement: (activeElement) =>
            activeElement === inlineEdit,
          isEligible: () => inlineEdit.isConnected,
        },
        true,
        () => true,
      );
      const unregisterOwning = registerComposerFocus(
        "owning-composer-surface",
        {
          focus: (isCurrent) => {
            owningFocus();
            if (isCurrent()) owningComposer.focus();
          },
          containsActiveElement: (activeElement) =>
            activeElement === owningComposer,
          isEligible: () => owningComposer.isConnected,
        },
        true,
        () => true,
      );

      try {
        const harness = pickerHarness(undefined);
        render(
          <ComposerFocusSurfaceContext value="owning-composer-surface">
            {harness.element(false, undefined)}
          </ComposerFocusSurfaceContext>,
        );
        const composerInput = await openPicker();
        fireEvent.keyDown(composerInput, { key: "Escape" });
        await waitFor(() => {
          expect(
            screen.queryByRole("dialog", { name: "Select model" }),
          ).toBeNull();
        });
        expect(owningFocus).toHaveBeenCalledTimes(1);
        expect(inlineEditFocus).not.toHaveBeenCalled();
        expect(document.activeElement).toBe(owningComposer);
      } finally {
        unregisterInlineEdit();
        unregisterOwning();
        inlineEdit.remove();
        owningComposer.remove();
        resetPrimaryFocusCoordinatorForTests();
      }
    });

    it("marks no model row when selectionMarked is false, and marks the selection when true", async () => {
      const unmarked = judgeEmbedding({
        selectionMarked: false,
        openRef: { current: null },
      });
      renderPicker({
        embedding: unmarked,
        selection: {
          harnessId: "codex",
          modelSlug: "gpt-5.5",
          profileId: null,
        },
      });

      await openJudgePicker();
      expect(
        screen
          .getAllByRole("option")
          .filter((option) => option.getAttribute("aria-selected") === "true"),
      ).toEqual([]);

      cleanup();
      const marked = judgeEmbedding({
        selectionMarked: true,
        openRef: { current: null },
      });
      renderPicker({
        embedding: marked,
        selection: {
          harnessId: "codex",
          modelSlug: "gpt-5.5",
          profileId: null,
        },
      });
      await openJudgePicker();
      expect(
        screen
          .getByRole("option", { name: /GPT-5\.5/ })
          .getAttribute("aria-selected"),
      ).toBe("true");
    });

    describe("with a footer and open/close hooks", () => {
      interface FooterSpies {
        readonly onOpenChange: Mock<(open: boolean) => void>;
      }

      function footerEmbedding(input: {
        readonly spies: FooterSpies;
        readonly closeRef: RefObject<(() => void) | null> | null;
        readonly footer: ReactNode | null;
      }): HarnessModelPickerEmbedding {
        return {
          trigger: <button type="button">Routing face</button>,
          providerSwitchModel: embeddingSwitchModel,
          selectionMarked: true,
          openRef: { current: null },
          closeRef: input.closeRef,
          followSelectionRef: null,
          onOpenChange: input.spies.onOpenChange,
          footer: input.footer,
          listsHarness: null,
        };
      }

      function renderFooter(input: {
        readonly closeRef: RefObject<(() => void) | null> | null;
        readonly footer: ReactNode | null;
      }): PickerHarness & { readonly spies: FooterSpies } {
        const spies: FooterSpies = { onOpenChange: vi.fn() };
        const harness = renderPicker({
          embedding: footerEmbedding({ ...input, spies }),
          storeModels: codexModels(),
          selection: {
            harnessId: "codex",
            modelSlug: "gpt-5.5",
            profileId: null,
          },
        });
        return { ...harness, spies };
      }

      function activeOptionText(input: HTMLInputElement): string {
        const id = input.getAttribute("aria-activedescendant");
        if (id === null) throw new Error("no active descendant");
        const element = document.getElementById(id);
        if (element === null) throw new Error("active descendant not found");
        return element.textContent;
      }

      it("renders the footer inside the popover, under the list, and outside the body that carries the list's height", async () => {
        renderFooter({ closeRef: null, footer: <div>Routing footer</div> });
        expect(screen.queryByText("Routing footer")).toBeNull();
        await openPickerByTriggerName("Routing face");

        const dialog = screen.getByRole("dialog", { name: "Select model" });
        const footer = within(dialog).getByText("Routing footer");
        const slot = footer.closest("[data-picker-embedding-footer]");
        expect(slot).not.toBeNull();
        const body = dialog.querySelector(`[class*="${PICKER_BODY_HEIGHT}"]`);
        expect(body).not.toBeNull();
        expect(body?.contains(footer)).toBe(false);
        expect(body?.contains(screen.getByRole("listbox"))).toBe(true);
      });

      it("reports every visible open and close - trigger, Escape, an outside press and closeRef - and nothing on mount", async () => {
        installLegendListTestClock();
        const closeRef: RefObject<(() => void) | null> = { current: null };
        const { spies } = renderFooter({ closeRef, footer: null });
        expect(spies.onOpenChange).not.toHaveBeenCalled();
        expect(closeRef.current).not.toBeNull();

        const input = await openPickerByTriggerName("Routing face");
        expect(spies.onOpenChange.mock.calls).toEqual([[true]]);

        fireEvent.keyDown(input, { key: "Escape" });
        await waitFor(() => {
          expect(spies.onOpenChange.mock.calls).toEqual([[true], [false]]);
        });

        await openPickerByTriggerName("Routing face");
        expect(spies.onOpenChange).toHaveBeenLastCalledWith(true);
        act(() => {
          closeRef.current?.();
        });
        await waitFor(() => {
          expect(spies.onOpenChange).toHaveBeenLastCalledWith(false);
        });
        expect(spies.onOpenChange).toHaveBeenCalledTimes(4);

        await openPickerByTriggerName("Routing face");
        expect(spies.onOpenChange).toHaveBeenCalledTimes(5);
        // Radix arms its outside-press listener a tick after mounting.
        await advanceLegendListTime(0);
        const outside = document.createElement("div");
        document.body.append(outside);
        fireEvent.pointerDown(outside, { button: 0, pointerType: "mouse" });
        fireEvent.mouseDown(outside);
        fireEvent.click(outside);
        await waitFor(() => {
          expect(spies.onOpenChange).toHaveBeenCalledTimes(6);
        });
        expect(spies.onOpenChange).toHaveBeenLastCalledWith(false);
        outside.remove();
      });

      it("reports a close once when it unmounts while open, and nothing when it unmounts closed", async () => {
        const opened = renderFooter({ closeRef: null, footer: null });
        await openPickerByTriggerName("Routing face");
        expect(opened.spies.onOpenChange.mock.calls).toEqual([[true]]);
        opened.spies.onOpenChange.mockClear();

        cleanup();

        expect(opened.spies.onOpenChange.mock.calls).toEqual([[false]]);

        const closed = renderFooter({ closeRef: null, footer: null });
        cleanup();

        expect(closed.spies.onOpenChange).not.toHaveBeenCalled();
      });

      it("clears closeRef on unmount", () => {
        const closeRef: RefObject<(() => void) | null> = { current: null };
        const spies: FooterSpies = { onOpenChange: vi.fn() };
        const harness = pickerHarness({
          embedding: footerEmbedding({ spies, closeRef, footer: null }),
        });
        const { unmount } = render(harness.element(false, undefined));
        expect(closeRef.current).not.toBeNull();
        unmount();
        expect(closeRef.current).toBeNull();
      });

      it("Enter on a focused footer button is the button's own activation: the spy fires once, and the list's active row is not picked", async () => {
        const onFooterAction = vi.fn();
        const { store, selections } = renderFooter({
          closeRef: null,
          footer: (
            <button type="button" onClick={onFooterAction}>
              Footer action
            </button>
          ),
        });
        const input = await openPickerByTriggerName("Routing face");
        const before = store.getState().selection;
        // Walk the active row off the marked one, so a list handler that saw
        // this Enter would pick something visible.
        fireEvent.keyDown(input, { key: "ArrowDown" });
        expect(activeOptionText(input)).toContain("GPT-4.1");

        act(() => {
          screen.getByRole("button", { name: "Footer action" }).focus();
        });
        await userEvent.keyboard("{Enter}");

        expect(onFooterAction).toHaveBeenCalledTimes(1);
        expect(selections).toEqual([]);
        expect(store.getState().selection).toEqual(before);
      });

      // jsdom does no layout and Virtuoso is mocked, so the height tests below
      // are STRUCTURAL proofs: which element carries the height class, and what
      // sits inside it. Whether the box then measures 23rem is the browser's.
      describe("the popover's height", () => {
        /** The element that carries the list's height: the popover itself in the composer, the body wrapper in an embedding. */
        function heightBox(dialog: HTMLElement): HTMLElement {
          if (dialog.className.includes(PICKER_BODY_HEIGHT)) return dialog;
          const box = dialog.querySelector(`[class*="${PICKER_BODY_HEIGHT}"]`);
          if (!(box instanceof HTMLElement)) {
            throw new Error("no element carries the picker's height class");
          }
          return box;
        }

        it("the composer's popover carries the height class itself and has no embedding footer", async () => {
          renderPicker({});
          await openPicker();

          const dialog = screen.getByRole("dialog", { name: "Select model" });
          expect(dialog.className).toContain(PICKER_BODY_HEIGHT);
          expect(
            dialog.querySelector("[data-picker-embedding-footer]"),
          ).toBeNull();
        });

        it("an embedding with a footer keeps the composer's list box: same option count, same height class on the list's ancestor, same width, and the popover itself only capped", async () => {
          renderPicker({});
          await openPicker();
          const composer = screen.getByRole("dialog", { name: "Select model" });
          const composerOptions = screen.getAllByRole("option").length;
          const composerBox = heightBox(composer);
          expect(composerBox.contains(screen.getByRole("listbox"))).toBe(true);
          const composerWidth = WIDTH_CLASS.exec(composer.className)?.[0];
          const composerHeightClass = composerBox.className
            .split(" ")
            .find((token) => token.startsWith("h-[min("));
          cleanup();

          renderFooter({ closeRef: null, footer: <div>Routing footer</div> });
          await openPickerByTriggerName("Routing face");
          const embedded = screen.getByRole("dialog", { name: "Select model" });
          const embeddedBox = heightBox(embedded);

          expect(screen.getAllByRole("option")).toHaveLength(composerOptions);
          expect(embeddedBox.contains(screen.getByRole("listbox"))).toBe(true);
          expect(
            embeddedBox.className
              .split(" ")
              .find((t) => t.startsWith("h-[min(")),
          ).toBe(composerHeightClass);
          expect(WIDTH_CLASS.exec(embedded.className)?.[0]).toBe(composerWidth);
          // The popover carries only the cap, never the body's fixed height.
          expect(embedded.className).not.toContain(PICKER_BODY_HEIGHT);
          expect(embedded.className).toContain(
            "max-h-[var(--radix-popover-content-available-height)]",
          );
          expect(
            embeddedBox.contains(within(embedded).getByText("Routing footer")),
          ).toBe(false);
        });
      });
    });
  });

  describe("Max Mode", () => {
    const MAX_COPY =
      "Cursor lists this choice as Max Mode only, which uses a larger context window. On legacy request-based Cursor plans, Max Mode is billed at a higher rate.";
    const maxModeMetadata = {
      maxMode: {
        chat: [{ reasoningEffort: null, fast: false }],
        judge: [],
        fastServiceTierId: null,
      },
    };

    function installCursorCatalog(models: ReadonlyArray<ModelOption>): void {
      const codex = codexModels();
      queryMock.harnesses = [CODEX_HARNESS, CURSOR_HARNESS];
      queryMock.catalogHarnesses = [
        catalogHarness(CODEX_HARNESS, codex),
        catalogHarness(CURSOR_HARNESS, models),
      ];
      queryMock.selectedModelsByHarness = new Map([
        ["codex", codex],
        ["cursor", models],
      ]);
    }

    function maxOnlyModel(): ModelOption {
      return model({
        harnessId: "cursor",
        slug: "max-only",
        label: "Max Only",
        metadata: maxModeMetadata,
      });
    }

    beforeEach(() => {
      installCursorCatalog([maxOnlyModel()]);
    });

    it("adds a Max Mode summary row to the chip tooltip only when the chat tuple is listed", async () => {
      renderPicker({
        selection: {
          harnessId: "cursor",
          modelSlug: "max-only",
          profileId: null,
        },
        storeModels: [maxOnlyModel()],
        maxModeContext: {
          kind: "chat",
          tuple: { reasoningEffort: null, serviceTier: null },
        },
      });

      const trigger = screen.getByRole("button", {
        name: /Max Only.*Max Mode/,
      });
      fireEvent.focus(trigger);
      const tooltipText = (await screen.findByRole("tooltip")).textContent;
      expect(tooltipText).toContain("Max Mode");
      expect(tooltipText).toContain(MAX_COPY);
    });

    it("marks the chip by what the chat's tab kept, and the opened picker only by the models themselves", async () => {
      queryMock.heldModelHarnesses.add("cursor");
      const selection: HarnessModelSelection = {
        harnessId: "cursor",
        modelSlug: "max-only",
        profileId: null,
      };
      const look = {
        key: "chat",
        label: "Max Only",
        model: {
          ...maxOnlyModel(),
          description: null,
          deprecationNotice: null,
        },
      };
      const picker = () => (
        <ChatModelContext
          value={{
            key: look.key,
            personalComputer: false,
            online: true,
            dismissed: false,
            dismissLastSignIn: () => undefined,
            saved: look,
            current: null,
            stillAuthorized: () => true,
            tabId: "tab",
            instanceId: "tile",
            chatId: "chat",
            hostId: TEST_HOST_ID,
            viewer: "me",
            owner: "me",
            harnessId: selection.harnessId,
            profileId: selection.profileId,
            slug: selection.modelSlug,
          }}
        >
          {harness.element(false, undefined)}
        </ChatModelContext>
      );
      const harness = pickerHarness({
        selection,
        runTargetHostId: TEST_HOST_ID,
        maxModeContext: {
          kind: "chat",
          tuple: { reasoningEffort: null, serviceTier: null },
        },
      });
      const { rerender } = render(picker());
      await openPickerByTriggerName(/Max Only.*Max Mode/);
      expect(screen.queryByTestId("model-max-mode-badge")).toBeNull();

      queryMock.heldModelHarnesses.clear();
      rerender(picker());
      expect(screen.getByTestId("model-max-mode-badge")).not.toBeNull();
    });

    it("shows no chip marker or tooltip row in the none context or while the tuple is unknown", async () => {
      for (const maxModeContext of [
        { kind: "none" },
        { kind: "chat", tuple: null },
      ] satisfies ReadonlyArray<MaxModeContext>) {
        const { unmount } = render(
          pickerHarness({
            selection: {
              harnessId: "cursor",
              modelSlug: "max-only",
              profileId: null,
            },
            storeModels: [maxOnlyModel()],
            maxModeContext,
          }).element(false, undefined),
        );
        const trigger = screen.getByRole("button", { name: /Max Only/ });
        expect(trigger.getAttribute("aria-label")).not.toContain("Max Mode");
        fireEvent.focus(trigger);
        expect((await screen.findByRole("tooltip")).textContent).not.toContain(
          "Max Mode",
        );
        unmount();
        cleanup();
      }
    });

    it("badges a Max-only row with a tooltip line in a chat context, and not in none or null-tuple contexts", async () => {
      installCursorCatalog([
        model({ harnessId: "cursor", slug: "plain", label: "Plain" }),
        maxOnlyModel(),
      ]);
      renderPicker({
        selection: { harnessId: "cursor", modelSlug: "plain", profileId: null },
        maxModeContext: {
          kind: "chat",
          tuple: { reasoningEffort: null, serviceTier: null },
        },
      });
      await openPickerByTriggerName("Plain");

      const maxRow = screen.getByRole("option", { name: /Max Only/ });
      expect(within(maxRow).getByText("Max Mode")).not.toBeNull();
      expect(
        within(screen.getByRole("option", { name: /Plain/ })).queryByText(
          "Max Mode",
        ),
      ).toBeNull();
      fireEvent.focus(maxRow);
      expect((await screen.findByRole("tooltip")).textContent).toContain(
        MAX_COPY,
      );
    });

    it.each<[string, MaxModeContext]>([
      ["none", { kind: "none" }],
      ["chat with an unknown tuple", { kind: "chat", tuple: null }],
    ])("renders no row badge for %s", async (_name, maxModeContext) => {
      installCursorCatalog([
        model({ harnessId: "cursor", slug: "plain", label: "Plain" }),
        maxOnlyModel(),
      ]);
      renderPicker({
        selection: { harnessId: "cursor", modelSlug: "plain", profileId: null },
        maxModeContext,
      });
      await openPickerByTriggerName("Plain");

      expect(screen.queryByText("Max Mode")).toBeNull();
    });
  });

  describe("Ultracode row", () => {
    const OFFERING = model({
      harnessId: "claude",
      slug: "claude-offering",
      label: "Offering Model",
      metadata: { ultracodeOffered: true },
    });
    const EXCLUDING = model({
      harnessId: "claude",
      slug: "claude-excluding",
      label: "Excluding Model",
      metadata: { ultracodeOffered: false },
    });
    const UNKNOWN = model({
      harnessId: "claude",
      slug: "claude-unknown",
      label: "Unknown Model",
      metadata: {},
    });
    const CLAUDE_MODELS = [OFFERING, EXCLUDING, UNKNOWN];
    const NORMAL_HINT = "Multi-agent · uses more of your limits";

    function claudeSelection(modelSlug: string): HarnessModelSelection {
      return { harnessId: "claude", modelSlug, profileId: null };
    }

    async function openClaudePicker(
      selected: ModelOption,
      surface: UltracodeSurface,
    ): Promise<PickerHarness> {
      installClaudeCatalog(CLAUDE_MODELS);
      const harness = renderPickerWith(
        {
          selection: claudeSelection(selected.slug),
          storeModels: CLAUDE_MODELS,
        },
        surface,
      );
      await openPickerByTriggerName(new RegExp(`^${selected.label}`));
      return harness;
    }

    /** What the model chip writes out, not its accessible name. */
    function chipText(label: string): string {
      return screen.getByRole("button", {
        name: new RegExp(`^${label}`),
        hidden: true,
      }).textContent;
    }

    it("a carried offering model toggles the request on, and the chip writes it after the effort", async () => {
      const harness = await openClaudePicker(OFFERING, {
        withUltracode: true,
        ultracode: false,
        carried: true,
      });

      const toggle = screen.getByRole("switch", { name: "Ultracode" });
      expect(toggle.hasAttribute("disabled")).toBe(false);
      expect(chipText(OFFERING.label)).not.toContain("Ultracode");

      fireEvent.click(toggle);

      expect(harness.store.getState().values.ultracode).toBe(true);
      expect(chipText(OFFERING.label)).toMatch(/·Ultracode$/);
    });

    interface DisplayHealCase {
      readonly name: string;
      readonly rawSelection: HarnessModelSelection;
      readonly catalogHarnesses: ReadonlyArray<HarnessOption> | undefined;
      readonly selectionHealed: boolean;
      readonly ultracode: boolean;
    }

    it.each<DisplayHealCase>([
      {
        name: "display-healed Claude slug",
        rawSelection: claudeSelection("claude-delisted"),
        catalogHarnesses: undefined,
        selectionHealed: true,
        ultracode: true,
      },
      {
        name: "raw Codex selection rerouted into Claude",
        rawSelection: {
          harnessId: "codex",
          modelSlug: "gpt-5.5",
          profileId: null,
        },
        catalogHarnesses: [CLAUDE_HARNESS],
        selectionHealed: false,
        ultracode: false,
      },
    ])(
      "$name keeps the Ultracode request read-only",
      async ({
        rawSelection,
        catalogHarnesses,
        selectionHealed,
        ultracode,
      }) => {
        installClaudeCatalog(CLAUDE_MODELS);
        const harness = renderPickerWith(
          { selection: rawSelection },
          {
            withUltracode: true,
            ultracode,
            carried: true,
          },
        );
        const onSettingsChange = vi.fn();
        act(() =>
          harness.store.getState().setOnSettingsChange(onSettingsChange),
        );
        act(() => {
          harness.store.getState().setCatalog({
            hostId: TEST_HOST_ID,
            harnesses: catalogHarnesses,
            modelsHarnessId: "claude",
            modelsProfileId: null,
            models: CLAUDE_MODELS,
            modelsLoaded: true,
            modelsFailed: false,
            chatLineCarriesAutoMode: null,
            ultracodeCarried: true,
            keepsUnavailablePick: false,
          });
        });
        await openPickerByTriggerName(/^Offering Model/);

        expect(harness.store.getState().selectionHealedForDisplay).toBe(
          selectionHealed,
        );
        expect(harness.store.getState().selection.harnessId).toBe("claude");
        expect(harness.store.getState().selection.modelSlug).toBe(
          OFFERING.slug,
        );
        const toggle = screen.getByRole("switch", { name: "Ultracode" });
        expect(toggle.hasAttribute("disabled")).toBe(true);
        expect(toggle.getAttribute("aria-checked")).toBe(String(ultracode));
        expect(screen.getByText(NORMAL_HINT)).toBeDefined();
        expect(chipText(OFFERING.label)).not.toContain("Ultracode");

        fireEvent.click(toggle);

        expect(harness.store.getState().values.selection.harnessId).toBe(
          rawSelection.harnessId,
        );
        expect(harness.store.getState().values.selection.modelSlug).toBe(
          rawSelection.modelSlug,
        );
        expect(harness.store.getState().values.ultracode).toBe(ultracode);
        expect(onSettingsChange.mock.calls.length).toBe(0);
      },
    );

    it("the chip draws the request the way Layout's Ultracode style asks", async () => {
      useLayoutStore
        .getState()
        .setRegionValues("model", { ultracodeStyle: "icon" });
      await openClaudePicker(OFFERING, {
        withUltracode: true,
        ultracode: true,
        carried: true,
      });

      const chip = screen.getByRole("button", {
        name: /^Offering Model/,
        hidden: true,
      });
      expect(within(chip).getByTestId("model-ultracode-icon")).toBeDefined();
      expect(chip.textContent).not.toContain("Ultracode");
    });

    it("a surface that cannot carry the request keeps the row, checked and disabled, with the normal hint", async () => {
      const harness = await openClaudePicker(OFFERING, {
        withUltracode: true,
        ultracode: true,
        carried: false,
      });

      const toggle = screen.getByRole("switch", { name: "Ultracode" });
      expect(toggle.hasAttribute("disabled")).toBe(true);
      expect(toggle.getAttribute("aria-checked")).toBe("true");
      expect(screen.getByText(NORMAL_HINT)).toBeDefined();
      expect(harness.store.getState().values.ultracode).toBe(true);
    });

    it("a surface that is not a chat shows no row and no chip text even with the intent saved", async () => {
      await openClaudePicker(OFFERING, {
        withUltracode: false,
        ultracode: true,
        carried: true,
      });

      expect(screen.queryByRole("switch", { name: "Ultracode" })).toBeNull();
      expect(chipText(OFFERING.label)).not.toContain("Ultracode");
    });

    it("an excluded model says why, stays checked and disabled, and the chip does not claim it", async () => {
      await openClaudePicker(EXCLUDING, {
        withUltracode: true,
        ultracode: true,
        carried: true,
      });

      const toggle = screen.getByRole("switch", { name: "Ultracode" });
      expect(toggle.hasAttribute("disabled")).toBe(true);
      expect(toggle.getAttribute("aria-checked")).toBe("true");
      expect(screen.getByText("Not offered for Excluding Model")).toBeDefined();
      expect(chipText(EXCLUDING.label)).not.toContain("Ultracode");
    });

    it("keeps an existing Claude default until a named model is chosen", async () => {
      const claudeDefault = model({
        harnessId: "claude",
        slug: "default",
        label: "Default (Sonnet 4.6)",
        metadata: { ultracodeOffered: false },
      });
      const models = [claudeDefault, OFFERING];
      installClaudeCatalog(models);
      recordMemory({
        harnessId: "claude",
        model: OFFERING.slug,
        reasoningEffort: null,
        serviceTier: null,
      });
      const harness = renderPickerWith(
        {
          selection: claudeSelection(claudeDefault.slug),
          storeModels: models,
        },
        { withUltracode: true, ultracode: true, carried: true },
      );
      const search = await openPickerByTriggerName(/^Claude’s choice/);

      expect(chipText("Claude’s choice")).toContain("Claude’s choice");
      expect(screen.getByText("Not offered for Claude’s choice")).toBeDefined();
      expect(screen.queryByRole("option", { name: /Default/ })).toBeNull();
      expect(
        screen.getByRole("option", { name: OFFERING.label, selected: false }),
      ).toBeDefined();

      fireEvent.click(screen.getByRole("tab", { name: "Claude" }));
      fireEvent.change(search, { target: { value: "Sonnet" } });
      expect(
        screen
          .getByRole("option", { name: "No Claude models match" })
          .getAttribute("aria-disabled"),
      ).toBe("true");
      expect(harness.store.getState().values.selection).toEqual(
        claudeSelection(claudeDefault.slug),
      );

      fireEvent.change(search, { target: { value: "" } });
      fireEvent.click(screen.getByRole("option", { name: OFFERING.label }));
      expect(harness.store.getState().values.selection).toEqual(
        claudeSelection(OFFERING.slug),
      );
      expect(chipText(OFFERING.label)).toContain(OFFERING.label);
    });

    it("a model with unknown metadata is disabled with the normal hint and keeps the request", async () => {
      const harness = await openClaudePicker(UNKNOWN, {
        withUltracode: true,
        ultracode: true,
        carried: true,
      });

      const toggle = screen.getByRole("switch", { name: "Ultracode" });
      expect(toggle.hasAttribute("disabled")).toBe(true);
      expect(screen.getByText(NORMAL_HINT)).toBeDefined();
      expect(harness.store.getState().values.ultracode).toBe(true);
    });

    it("moving offering to excluded and back keeps the request and re-enables the switch", async () => {
      const harness = await openClaudePicker(OFFERING, {
        withUltracode: true,
        ultracode: true,
        carried: true,
      });

      act(() =>
        harness.store.getState().setSelection(claudeSelection(EXCLUDING.slug)),
      );
      expect(
        screen
          .getByRole("switch", { name: "Ultracode" })
          .hasAttribute("disabled"),
      ).toBe(true);
      expect(harness.store.getState().values.ultracode).toBe(true);

      act(() =>
        harness.store.getState().setSelection(claudeSelection(OFFERING.slug)),
      );
      const toggle = screen.getByRole("switch", { name: "Ultracode" });
      expect(toggle.hasAttribute("disabled")).toBe(false);
      expect(toggle.getAttribute("aria-checked")).toBe("true");
    });

    it("a Codex selection has no row", async () => {
      renderPickerWith(undefined, {
        withUltracode: true,
        ultracode: false,
        carried: true,
      });
      await openPicker();

      expect(screen.queryByRole("switch", { name: "Ultracode" })).toBeNull();
    });
  });

  it("shows the account dropdown for one 10.10 row of a provider that can have profiles", async () => {
    queryMock.providerStates = [
      providerCliStateWithProfiles({
        providerId: "codex",
        profiles: [
          legacyProfile({
            profileId: "desk-row",
            label: "Desk",
            kind: "managed",
            enabled: true,
            authStatus: "authenticated",
          }),
        ],
      }),
    ];
    renderPicker(undefined);
    await openPicker();

    expect(
      screen.getByRole("button", { name: "GPT-5.5, Local sign-in" }),
    ).toBeDefined();
    expect(screen.getByRole("menuitem", { name: "Desk" })).toBeDefined();
    expect(screen.queryByText("Not authenticated")).toBeNull();
  });

  it("shows a named 10.11 row's local sign-in label and person state beside the ambient row", async () => {
    queryMock.providerStates = [
      providerCliStateWithProfiles({
        providerId: "claude-code",
        profiles: [
          pinProfile({
            profileId: "ambient",
            label: "Terminal account",
            kind: "ambient",
            enabled: true,
            authStatus: "authenticated",
            aliases: [],
            personNotice: null,
            terminalOnThisComputer: true,
            otherNames: [],
          }),
          pinProfile({
            profileId: "desk-row",
            label: "Desk",
            kind: "managed",
            enabled: true,
            authStatus: "authenticated",
            aliases: [],
            personNotice: "needs-sign-in",
            terminalOnThisComputer: true,
            otherNames: ["Home"],
          }),
        ],
      }),
    ];
    renderPicker({
      selection: {
        harnessId: "claude",
        modelSlug: "claude-sonnet-4-6",
        profileId: "desk-row",
      },
    });
    await openPickerByTriggerName(/^Claude Sonnet 4\.6/);

    expect(
      screen.getByRole("button", { name: "Claude profile: Desk" }),
    ).toBeDefined();
    expect(
      screen.getByRole("menuitem", {
        name: "Desk, Local sign-in on Unnamed computer, Also named Home, Needs a sign-in",
      }),
    ).toBeDefined();
    expect(screen.getByText("Home")).toBeDefined();
    expect(screen.getByText("Needs a sign-in")).toBeDefined();
    expect(
      screen.getByRole("menuitem", {
        name: "Local sign-in on Unnamed computer",
      }),
    ).toBeDefined();
    expect(screen.queryByTestId("terminal-account-first-mention")).toBeNull();
    expect(screen.queryByText("Not authenticated")).toBeNull();
  });

  it("shows the account dropdown for one signed-out Terminal row instead of the auth line", async () => {
    const signedOut = providerCliStateWithProfiles({
      providerId: "claude-code",
      profiles: [
        legacyProfile({
          profileId: "ambient",
          label: "Terminal account",
          kind: "ambient",
          enabled: true,
          authStatus: "unauthenticated",
        }),
      ],
    });
    queryMock.providerStates = [
      {
        ...signedOut,
        auth: {
          status: "unauthenticated",
          badgeText: null,
          label: null,
          detail: null,
        },
      },
    ];
    renderPicker(undefined);
    await openPicker();
    fireEvent.click(screen.getByRole("tab", { name: "Claude" }));

    const localSignIn = screen.getByRole("group", {
      name: "Local sign-in on Unnamed computer profile controls",
    });
    expect(
      within(localSignIn).getByRole("menuitem", {
        name: "Local sign-in on Unnamed computer, Signed out",
      }),
    ).toBeDefined();
    expect(screen.queryByText("Not authenticated")).toBeNull();
  });

  it("shows terminal setup under the dropdown for one signed-out Terminal row and starts the login when that action is used", async () => {
    recordNegotiatedHostManifest(TEST_HOST_ID, {
      "providers.startTerminalLogin": { major: 2, minor: 0 },
    });
    const signedOut = providerCliStateWithProfiles({
      providerId: "claude-code",
      loginCapability: claudeTerminalLoginCapability(),
      profiles: [
        legacyProfile({
          profileId: "ambient",
          label: "Terminal account",
          kind: "ambient",
          enabled: true,
          authStatus: "unauthenticated",
        }),
      ],
    });
    queryMock.providerStates = [
      {
        ...signedOut,
        auth: {
          status: "unauthenticated",
          badgeText: "Key file",
          label: "Saved key",
          detail: null,
        },
      },
    ];
    renderPickerWithTerminalLogin({
      terminalLoginSurface: landingTerminalSurface(),
      runTargetHostId: TEST_HOST_ID,
    });
    await openPicker();
    fireEvent.click(screen.getByRole("tab", { name: "Claude" }));

    expect(
      screen.getByRole("group", {
        name: "Local sign-in on Unnamed computer profile controls",
      }),
    ).toBeDefined();
    expect(
      screen.getByRole("menuitem", {
        name: "Local sign-in on Unnamed computer, Signed out",
      }),
    ).toBeDefined();
    expect(screen.getAllByText("Signed out")).toHaveLength(1);
    expect(screen.queryByText("Not authenticated")).toBeNull();
    expect(screen.queryByText("Key file")).toBeNull();
    expect(screen.queryByText("Saved key")).toBeNull();
    const note = screen.getByRole("note", { name: "Setup required" });
    expect(
      within(note).getByText(
        "Claude Code signs in from a terminal: it prints a sign-in code that only exists there.",
      ),
    ).toBeDefined();
    expect(
      within(note)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["Complete the sign-in in that terminal.", "Refresh this list."]);
    expect(note.querySelector("code")).toBeNull();
    const action = screen.getByRole<HTMLButtonElement>("button", {
      name: "Sign in from a terminal",
    });
    expect(action.disabled).toBe(false);
    expect(
      screen.getByRole("option", { name: /Claude Opus 4\.7/ }),
    ).toBeDefined();

    fireEvent.click(action);

    await waitFor(() => {
      expect(screen.queryByRole("textbox", { name: /^Search/ })).toBeNull();
      expect(queryMock.terminalLoginRequests).toEqual([
        {
          method: "providers.startTerminalLogin",
          providerId: "claude-code",
          scopeKind: "independent",
        },
      ]);
    });
  });

  it("omits terminal setup guidance for a signed-in Terminal row and for a signed-out record", async () => {
    recordNegotiatedHostManifest(TEST_HOST_ID, {
      "providers.startTerminalLogin": { major: 2, minor: 0 },
    });
    queryMock.providerStates = [
      providerCliStateWithProfiles({
        providerId: "claude-code",
        loginCapability: claudeTerminalLoginCapability(),
        profiles: [
          legacyProfile({
            profileId: "ambient",
            label: "Terminal account",
            kind: "ambient",
            enabled: true,
            authStatus: "authenticated",
          }),
        ],
      }),
    ];
    renderPickerWithTerminalLogin({
      terminalLoginSurface: landingTerminalSurface(),
      runTargetHostId: TEST_HOST_ID,
    });
    await openPicker();
    fireEvent.click(screen.getByRole("tab", { name: "Claude" }));

    expect(
      screen.getByRole("button", {
        name: "Claude Opus 4.7, Local sign-in",
      }),
    ).toBeDefined();
    expect(screen.queryByRole("note", { name: "Setup required" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Sign in from a terminal" }),
    ).toBeNull();

    cleanup();
    queryMock.providerStates = [
      {
        ...providerCliStateWithProfiles({
          providerId: "claude-code",
          loginCapability: claudeTerminalLoginCapability(),
          profiles: [
            legacyProfile({
              profileId: "desk-row",
              label: "Desk",
              kind: "managed",
              enabled: true,
              authStatus: "unauthenticated",
            }),
          ],
        }),
        auth: {
          status: "unauthenticated",
          badgeText: null,
          label: null,
          detail: null,
        },
      },
    ];
    renderPickerWithTerminalLogin({
      selection: {
        harnessId: "claude",
        modelSlug: "claude-opus-4-7",
        profileId: "desk-row",
      },
      terminalLoginSurface: landingTerminalSurface(),
      runTargetHostId: TEST_HOST_ID,
    });
    await openPickerByTriggerName(/^Claude Opus 4\.7/);

    expect(
      screen.getByRole("button", { name: "Claude profile: Desk" }),
    ).toBeDefined();
    expect(
      screen.getByRole("menuitem", { name: "Desk, Signed out" }),
    ).toBeDefined();
    expect(screen.getByText("Signed out")).toBeDefined();
    expect(screen.queryByRole("note", { name: "Setup required" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Sign in from a terminal" }),
    ).toBeNull();
    expect(screen.queryByText("Not authenticated")).toBeNull();
  });

  it("keeps today's status line for one row of a provider that cannot have profiles", async () => {
    const copilot: HarnessOption = {
      id: "copilot",
      label: "Copilot",
      enabled: true,
      available: true,
      error: null,
      modes: ["gui", "tui"],
      requiresApiKey: false,
      supportedPermissionModes: [...ALL_PERMISSION_MODES],
      nativeAutoJudge: false,
      availabilityPending: false,
    };
    queryMock.harnesses = [...queryMock.harnesses, copilot];
    queryMock.catalogHarnesses = [
      ...queryMock.catalogHarnesses,
      catalogHarness(copilot, []),
    ];
    const state = providerCliStateWithProfiles({
      providerId: "copilot",
      profiles: [
        legacyProfile({
          profileId: "copilot-row",
          label: "Desk",
          kind: "managed",
          enabled: true,
          authStatus: "authenticated",
        }),
      ],
    });
    queryMock.providerStates = [
      {
        ...state,
        auth: {
          status: "authenticated",
          badgeText: "GitHub CLI",
          label: null,
          detail: null,
        },
      },
    ];
    renderPicker(undefined);
    await openPicker();
    fireEvent.click(screen.getByRole("tab", { name: "Copilot" }));

    expect(screen.getByText("GitHub CLI")).toBeDefined();
    expect(screen.queryByRole("button", { name: /profile:/ })).toBeNull();
  });

  it("shows the status line and no account dropdown when a provider has no row and no removed pin", async () => {
    queryMock.providerStates = [
      providerCliState({
        providerId: "claude-code",
        authStatus: "unauthenticated",
        apiKey: { supported: false, configured: false, source: null },
      }),
    ];
    renderPicker(undefined);
    await openPicker();
    fireEvent.click(screen.getByRole("tab", { name: "Claude" }));

    expect(screen.getByText("Not authenticated")).toBeDefined();
    expect(screen.queryByRole("button", { name: /profile:/ })).toBeNull();
  });

  it("keeps a removed pin on the trigger and on a model pick when one live row remains", async () => {
    queryMock.providerStates = [
      providerCliStateWithProfiles({
        providerId: "claude-code",
        profiles: [
          legacyProfile({
            profileId: "desk-row",
            label: "Desk",
            kind: "managed",
            enabled: true,
            authStatus: "authenticated",
          }),
        ],
      }),
    ];
    queryMock.removedProfiles = [
      removedEntry({
        providerId: "claude-code",
        profileId: "gone-row",
        aliases: [],
      }),
    ];
    const { selections } = renderPicker({
      selection: {
        harnessId: "claude",
        modelSlug: "claude-opus-4-7",
        profileId: "gone-row",
      },
    });
    await openPickerByTriggerName(/^Claude Opus 4\.7/);

    expect(
      screen.getByRole("button", { name: "Claude profile: Was removed" }),
    ).toBeDefined();
    expect(screen.getByRole("menuitem", { name: "Desk" })).toBeDefined();
    fireEvent.click(screen.getByRole("option", { name: /Claude Sonnet 4\.6/ }));
    expect(selections.at(-1)?.profileId).toBe("gone-row");
  });

  it("keeps a removed pin on the trigger and on a model pick when no live row remains", async () => {
    queryMock.providerStates = [
      providerCliState({
        providerId: "claude-code",
        authStatus: "authenticated",
        apiKey: { supported: false, configured: false, source: null },
      }),
    ];
    queryMock.removedProfiles = [
      removedEntry({
        providerId: "claude-code",
        profileId: "gone-row",
        aliases: [],
      }),
    ];
    const { selections } = renderPicker({
      selection: {
        harnessId: "claude",
        modelSlug: "claude-opus-4-7",
        profileId: "gone-row",
      },
    });
    await openPickerByTriggerName(/^Claude Opus 4\.7/);

    expect(
      screen.getByRole("button", { name: "Claude profile: Was removed" }),
    ).toBeDefined();
    fireEvent.click(screen.getByRole("option", { name: /Claude Sonnet 4\.6/ }));
    expect(selections.at(-1)?.profileId).toBe("gone-row");
  });

  it("a one-row Add a profile entry sets the add-flow intent and closes the picker", async () => {
    queryMock.providerStates = [
      providerCliStateWithProfiles({
        providerId: "claude-code",
        profiles: [
          legacyProfile({
            profileId: "desk-row",
            label: "Desk",
            kind: "managed",
            enabled: true,
            authStatus: "authenticated",
          }),
        ],
      }),
    ];
    renderPicker(undefined);
    await openPicker();
    fireEvent.click(screen.getByRole("tab", { name: "Claude" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Add a profile" }));

    expect(useProviderProfileAddFlowStore.getState().harnessId).toBe("claude");
    expect(useProviderProfileAddFlowStore.getState().hostId).toBeNull();
    await waitFor(() => {
      expect(screen.queryByRole("textbox", { name: /^Search/ })).toBeNull();
    });
  });

  function PickerHostLatches(props: {
    readonly startPageAwaitingHost: boolean;
    readonly children: ReactNode;
  }): ReactNode {
    const base = useHostReadinessController();
    return (
      <HostReadinessControllerContext.Provider
        value={{
          ...base,
          startPageAwaitingHost: props.startPageAwaitingHost,
          hasBeenDefaultHostReady: !props.startPageAwaitingHost,
        }}
      >
        <ComposerTileIdProvider tileId="landing">
          {props.children}
        </ComposerTileIdProvider>
      </HostReadinessControllerContext.Provider>
    );
  }

  it("on landing while startPageAwaitingHost is true, commits cached model picks while gating Refresh and Add a profile with Starting Traycer…, then enables them", async () => {
    queryMock.providerStates = [
      providerCliStateWithProfiles({
        providerId: "claude-code",
        profiles: claudeProfilesForDropdown(),
      }),
    ];
    const harness = pickerHarness({ embedding: null });
    const rendered = render(
      <PickerHostLatches startPageAwaitingHost>
        {harness.element(false, undefined)}
      </PickerHostLatches>,
    );

    await openPicker();
    const disabledRefresh = screen.getByRole<HTMLButtonElement>("button", {
      name: `Refresh providers & models — ${HOST_PROGRESS_IDLE_HEADING}`,
    });
    expect(disabledRefresh.disabled).toBe(true);
    fireEvent.click(disabledRefresh);
    expect(queryMock.calls.refresh).toHaveLength(0);

    fireEvent.click(screen.getByRole("option", { name: /GPT-4\.1/ }));
    expect(harness.store.getState().selection).toEqual({
      harnessId: "codex",
      modelSlug: "gpt-4.1",
      profileId: null,
    });

    fireEvent.click(screen.getByRole("tab", { name: "Claude" }));
    const disabledAddProfile = screen.getByRole<HTMLButtonElement>("menuitem", {
      name: "Add a profile",
    });
    expect(disabledAddProfile.disabled).toBe(true);
    expect(tooltipTextNear(disabledAddProfile)).toBe(
      HOST_PROGRESS_IDLE_HEADING,
    );
    fireEvent.click(disabledAddProfile);
    expect(useProviderProfileAddFlowStore.getState().harnessId).toBeNull();

    rendered.rerender(
      <PickerHostLatches startPageAwaitingHost={false}>
        {harness.element(false, undefined)}
      </PickerHostLatches>,
    );

    const enabledRefresh = screen.getByRole<HTMLButtonElement>("button", {
      name: "Refresh providers & models",
    });
    expect(enabledRefresh.disabled).toBe(false);
    fireEvent.click(enabledRefresh);
    await waitFor(() => expect(queryMock.calls.refresh).toHaveLength(1));

    const enabledAddProfile = screen.getByRole<HTMLButtonElement>("menuitem", {
      name: "Add a profile",
    });
    expect(enabledAddProfile.disabled).toBe(false);
    fireEvent.click(enabledAddProfile);
    expect(useProviderProfileAddFlowStore.getState().harnessId).toBe("claude");
  });

  it.each([
    {
      scenario: "runTargetHostId is null",
      runTargetHostId: null as string | null,
      hostIdToDisable: "default",
      reachabilityStatus: null as "checking" | null,
      suppressedLabel: "No device available",
    },
    {
      scenario: "host reachability is checking",
      runTargetHostId: "checking-host",
      hostIdToDisable: "checking-host",
      reachabilityStatus: "checking" as const,
      suppressedLabel: "Checking device",
    },
  ])(
    "on landing 0-row empty state ($scenario), shows Starting Traycer… instead of $suppressedLabel while awaiting host",
    async ({
      runTargetHostId,
      hostIdToDisable,
      reachabilityStatus,
      suppressedLabel,
    }) => {
      queryMock.harnesses = [];
      queryMock.catalogHarnesses = [];
      queryMock.selectedModelsByHarness = new Map();
      queryMock.endpointAbsentHostIds.add(hostIdToDisable);
      if (reachabilityStatus !== null && runTargetHostId !== null) {
        queryMock.reachabilityByHost.set(runTargetHostId, {
          status: reachabilityStatus,
          hostLabel: "Local Mac",
          unavailability: null,
        });
      }

      const harness = pickerHarness({ embedding: null, runTargetHostId });
      const rendered = render(
        <PickerHostLatches startPageAwaitingHost>
          {harness.element(false, undefined)}
        </PickerHostLatches>,
      );

      await openPickerByTriggerName(/^Select model/);
      expect(
        screen.getByRole("option", { name: HOST_PROGRESS_IDLE_HEADING }),
      ).not.toBeNull();
      expect(
        screen.queryByRole("option", { name: "No device available" }),
      ).toBeNull();
      expect(
        screen.queryByRole("option", { name: "Checking device" }),
      ).toBeNull();
      expect(
        screen.getByRole<HTMLButtonElement>("button", {
          name: `Refresh providers & models — ${HOST_PROGRESS_IDLE_HEADING}`,
        }).disabled,
      ).toBe(true);

      rendered.rerender(
        <PickerHostLatches startPageAwaitingHost={false}>
          {harness.element(false, undefined)}
        </PickerHostLatches>,
      );
      expect(
        screen.getByRole("option", { name: suppressedLabel }),
      ).not.toBeNull();

      queryMock.endpointAbsentHostIds.clear();
      if (runTargetHostId !== null) {
        queryMock.reachabilityByHost.delete(runTargetHostId);
      }
      installCatalog();
      rendered.rerender(
        <PickerHostLatches startPageAwaitingHost={false}>
          {harness.element(false, undefined)}
        </PickerHostLatches>,
      );

      const enabledRefresh = screen.getByRole<HTMLButtonElement>("button", {
        name: "Refresh providers & models",
      });
      expect(enabledRefresh.disabled).toBe(false);
    },
  );
});

describe("a profile created from the picker on the desktop", () => {
  const HARNESS_MEMORY_KEY = "traycer-gui-app:composer-harness-memory";

  function selectAccount(main: DesktopStateTestMain, userId: string): void {
    const email = `${userId}@example.com`;
    main.setSignedIn(userId, email);
    useAuthStore.setState({
      status: "signed-in",
      profile: { userId, userName: userId, email },
      contextMetadata: { userId, username: userId },
    });
  }

  async function savedHarnessMemory(
    main: DesktopStateTestMain,
    accountId: string,
  ): Promise<unknown> {
    await main.flush();
    const loaded = await freshAccountRecords(main, accountId);
    if (loaded === null) throw new Error("the load was refused");
    return loaded.records[HARNESS_MEMORY_KEY]?.value ?? null;
  }

  beforeEach(() => {
    installCatalog();
    queryMock.providerStates = [
      providerCliStateWithProfiles({
        providerId: "claude-code",
        profiles: claudeProfilesForDropdown(),
      }),
    ];
    useComposerHarnessMemoryStore.getState().resetForTests();
    useProviderProfileAddFlowStore.getState().close();
  });

  afterEach(() => {
    cleanup();
    resetNegotiatedManifests();
    resetActiveModelPickerForTests();
    resetPaneActivationFocusIntentsForTests();
    bindAccountPreferences(null);
    useAuthStore.setState({
      status: "signed-out",
      profile: null,
      contextMetadata: null,
    });
    useProviderProfileAddFlowStore.getState().close();
    localStorage.clear();
  });

  it.each([
    { edge: "Clear in another window", shown: "claude" },
    { edge: "Clear in another window", shown: "codex" },
    { edge: "switch to another account", shown: "claude" },
    { edge: "no edge", shown: "claude" },
  ] as const)(
    "$edge while its sign-in is open, with $shown selected",
    async ({ edge, shown }) => {
      const main = await DesktopStateTestMain.create();
      try {
        await openDesktopPreferences(main.bridge);
        selectAccount(main, "alice");
        const harness = pickerHarness(undefined);
        render(
          <AccountPreferencesGate>
            {harness.element(false, undefined)}
          </AccountPreferencesGate>,
        );
        await waitFor(() =>
          expect(installedAccountPreferences()).toBe("alice"),
        );
        await openPicker();
        fireEvent.click(screen.getByRole("tab", { name: "Claude" }));
        fireEvent.click(
          screen.getByRole("menuitem", { name: "Add a profile" }),
        );
        const created =
          useProviderProfileAddFlowStore.getState().onProfileCreated;
        if (created === null) throw new Error("the add-profile flow is closed");
        act(() =>
          harness.store.getState().setSelection({
            harnessId: shown,
            modelSlug: shown === "claude" ? "claude-opus-4-7" : "gpt-5.5",
            profileId: null,
          }),
        );

        if (edge === "Clear in another window") {
          const other = main.openWindow("window-2");
          await act(() => other.clear({ requestId: "clear-during-sign-in" }));
          await waitFor(() =>
            expect(installedAccountPreferences()).toBe("alice"),
          );
        } else if (edge === "switch to another account") {
          act(() => selectAccount(main, "bob"));
          await waitFor(() =>
            expect(installedAccountPreferences()).toBe("bob"),
          );
        }
        const before = harness.store.getState().selection;
        const owner = edge === "switch to another account" ? "bob" : "alice";
        act(() => created("new-profile"));

        const memory = useComposerHarnessMemoryStore.getState();
        if (edge === "no edge") {
          expect(memory.lastExplicitProfileByHarness).toEqual({
            claude: "new-profile",
          });
          expect(await savedHarnessMemory(main, owner)).toMatchObject({
            state: { lastExplicitProfileByHarness: { claude: "new-profile" } },
          });
          return;
        }
        expect(harness.store.getState().selection).toEqual(before);
        expect(memory.lastExplicitProfileByHarness).toEqual({});
        expect(memory.byHost).toEqual({});
        expect(await savedHarnessMemory(main, owner)).toBeNull();
      } finally {
        cleanup();
        bindAccountPreferences(null);
        await main.close();
      }
    },
  );
});

// Fire a leader digit straight through the scope stack (the picker registers
// its scope on open). No KeybindingProvider is mounted here, so only the
// picker's own scope is present - exactly the surface under test.
function leaderMatch(
  digit: number,
  modifier: "mod" | "alt" | "modShift",
  repeat: boolean,
) {
  return matchDigitAction(
    new KeyboardEvent("keydown", {
      code: digit === 0 ? "Digit0" : `Digit${digit}`,
      metaKey: modifier === "mod" || modifier === "modShift",
      shiftKey: modifier === "modShift",
      altKey: modifier === "alt",
      repeat,
    }),
  );
}

function fireLeaderDigit(
  digit: number,
  modifier: "mod" | "alt" | "modShift",
  repeat: boolean,
): void {
  leaderMatch(digit, modifier, repeat)?.run();
}
