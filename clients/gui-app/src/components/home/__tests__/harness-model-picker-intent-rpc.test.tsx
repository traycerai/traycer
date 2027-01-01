import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Same UI/infra scaffolding `harness-model-picker.test.tsx` mocks - none of it
// is the network boundary this suite cares about. The one deliberate
// difference from that file: `@/hooks/harnesses/use-gui-harness-catalog` is
// NOT mocked here - the whole point of this suite is to exercise the real
// query hooks against a mocked host transport so an actual RPC undercount (or
// overcount) is observable, which a wholesale hook mock structurally cannot
// catch.
const systemTabModalMock = vi.hoisted(() => ({
  openSettings: vi.fn(),
  openHistory: vi.fn(),
  close: vi.fn(),
  setSection: vi.fn(),
}));
const reachabilityMock = vi.hoisted(() => ({ hostId: null as string | null }));
vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => systemTabModalMock,
}));
vi.mock("@/hooks/agent/use-host-reachability", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/hooks/agent/use-host-reachability")
    >();
  return {
    ...actual,
    useHostReachability: (hostId: string) =>
      hostId === reachabilityMock.hostId
        ? { status: "reachable", hostLabel: "Mock target" }
        : actual.useHostReachability(hostId),
  };
});
vi.mock("@/components/home/pickers/terminal-account-first-mention", () => ({
  TerminalAccountFirstMention: () => null,
}));
vi.mock("@/components/ui/dropdown-menu", () => {
  const passthrough = (props: { readonly children: ReactNode }): ReactNode =>
    props.children;
  return {
    DropdownMenu: passthrough,
    DropdownMenuTrigger: passthrough,
    DropdownMenuContent: (props: {
      readonly children: ReactNode;
      readonly container: HTMLElement | null | undefined;
    }): ReactNode => (
      <div
        data-testid="profile-dropdown-content"
        data-has-container={props.container instanceof HTMLElement}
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
    DropdownMenuShortcut: (props: {
      readonly children: ReactNode;
      readonly "data-testid": string | undefined;
    }): ReactNode => (
      <span data-testid={props["data-testid"]}>{props.children}</span>
    ),
  };
});

// Most fixtures leave `runTargetHostId` null, so this mirrors the real hook's
// `null` branch: fall back to the app-wide default host's client. The cold
// sign-in regression supplies an explicit target host to pin that path.
// Supply a real `HostClient` or stub `getActiveHostId`. The unmocked catalog
// hooks pass the client to `useHostQuery`, which can call that method.
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    hostId === null || hostId === mockLocalHostEntry.hostId
      ? (hostBindingMock.current?.hostClient ?? null)
      : { getActiveHostId: () => hostId },
  useHostDirectoryEntryForHostId: (_hostId: string | null): null => null,
}));

vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => "local",
}));

vi.mock("@/hooks/host/use-host-directory-list-query", () => {
  const useHostDirectoryList = () => ({
    data: [
      {
        hostId: "local",
        kind: "local",
        label: "Local host",
        transportDialability: "dialable",
        websocketUrl: "ws://127.0.0.1:0",
      },
    ],
  });
  return {
    useHostDirectoryList,
    useHostDirectoryListQuery: useHostDirectoryList,
  };
});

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
    readonly id: string | undefined;
    readonly role: string | undefined;
    readonly "aria-label": string | undefined;
    readonly className: string | undefined;
    readonly data: ReadonlyArray<unknown> | undefined;
    readonly totalCount: number | undefined;
    readonly computeItemKey:
      | ((index: number, item: undefined) => Key)
      | undefined;
    readonly initialTopMostItemIndex:
      | number
      | { readonly index: number | "LAST" }
      | undefined;
    readonly itemContent:
      | ((index: number, item: undefined) => ReactNode)
      | undefined;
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

const hostBindingMock = vi.hoisted(() => ({
  current: null as {
    readonly hostClient: { readonly getActiveHostId: () => string | null };
  } | null,
}));
vi.mock("@/lib/host/runtime", () => ({
  useHostBinding: () => hostBindingMock.current,
  // `useRefreshHarnessCatalog` (wired to the picker's manual refresh button,
  // not part of this suite's intent-edge assertions) reads the client via
  // `useHostClient()` rather than `useHostBinding()?.hostClient` - both must
  // resolve to the same fixture client or the component throws on render.
  useHostClient: () => hostBindingMock.current?.hostClient,
  useHostRuntimeClient: () => hostBindingMock.current?.hostClient,
}));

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
  defaultScheduler,
  notifyManager,
  QueryClientProvider,
  type QueryClient,
} from "@tanstack/react-query";
import type { Key, ReactElement, ReactNode } from "react";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  MockHostMessenger,
  type MockHostMessengerOptions,
} from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  HostMethodVersionUnsatisfiedError,
  type HostRequestOptions,
  type RequestOfMethod,
  type ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  AGENT_GUI_LIST_MODELS_PROFILE_REQUIRED_HOST_VERSION,
  type GuiHarnessId,
  type ListGuiAgentCommandsResponse,
  type ListGuiAgentModelsResponse,
  type ListGuiHarnessesResponse,
} from "@traycer/protocol/host/index";
import { DEFAULT_PROVIDER_NATIVE_CAPABILITIES } from "@traycer/protocol/host/provider-native-schemas";
import { providerSignedOutMessage } from "@traycer/protocol/host/provider-display";
import type {
  ProviderCliState,
  ProviderProfile,
  ProvidersListResponse,
} from "@traycer/protocol/host/provider-schemas";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { HeldTimers } from "@/lib/host/test-support/held-timers";
import { createAppQueryClient } from "@/lib/query-client";
import { providersListQueryKey } from "@/lib/query-keys/providers-query-keys";
import { HarnessModelPicker } from "@/components/home/pickers/harness-model-picker";
import { HARNESS_CATALOG_REFRESH_AFTER_MS } from "@/hooks/harnesses/use-gui-harness-catalog";
import { SurfaceActivityProvider } from "@/components/home/composer/surface-activity-context";
import {
  createComposerToolbarStore,
  type ComposerToolbarStore,
} from "@/stores/composer/composer-toolbar-store";
import { useComposerHarnessMemoryStore } from "@/stores/composer/composer-harness-memory-store";
import { useProviderProfileAddFlowStore } from "@/stores/settings/provider-profile-add-flow-store";
import { useKeybindingStore } from "@/stores/settings/keybinding-store";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ALL_PERMISSION_MODES } from "@traycer/protocol/persistence/epic/foundation";
import type { HarnessModelSelection } from "@/components/home/data/landing-options";
import { createStore, useStore } from "zustand";
import { RunFolderContext } from "@/components/home/composer/run-folder-context";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";

function harnessEntry(
  id: GuiHarnessId,
  available: boolean,
): ListGuiHarnessesResponse["harnesses"][number] {
  return {
    id,
    label: id,
    enabled: true,
    available,
    error: available ? null : `${id} not available`,
    modes: ["gui", "tui"],
    requiresApiKey: false,
    supportedPermissionModes: [...ALL_PERMISSION_MODES],
    nativeAutoJudge: false,
    availabilityPending: false,
  };
}

function providerProfile(
  profileId: string,
  kind: "ambient" | "managed",
  label: string,
): ProviderProfile {
  return {
    profileId,
    enabled: true,
    kind,
    authType: "oauth",
    label,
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
    ambientDriftNotice: null,
    accentColor: null,
  };
}

function codexProviderWithProfiles(): ProviderCliState {
  return {
    providerId: "codex",
    enabled: true,
    disabledBy: null,
    nativeCapabilities: DEFAULT_PROVIDER_NATIVE_CAPABILITIES,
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
    profiles: [
      providerProfile("ambient", "ambient", "Default account"),
      providerProfile("profile-work", "managed", "Work account"),
    ],
  };
}

function modelsResponseFor(
  harnessId: GuiHarnessId,
  count: number,
): ListGuiAgentModelsResponse {
  return {
    harnessId,
    models: Array.from({ length: count }, (_unused, index) => ({
      harnessId,
      slug: `${harnessId}-model-${String(index + 1)}`,
      label: `${harnessId} Model ${String(index + 1)}`,
      description: null,
      contextWindow: null,
      maxOutputTokens: null,
      defaultReasoningEffort: null,
      supportedReasoningEfforts: [],
      defaultServiceTier: null,
      supportedServiceTiers: [],
      deprecationNotice: null,
      metadata: {},
    })),
  };
}

interface RpcCallLog {
  readonly listProviders: Array<HostRequestOptions["authority"]>;
  readonly listModels: Array<{
    readonly harnessId: GuiHarnessId;
    readonly profileId: string | null;
  }>;
  readonly listCommands: Array<{
    readonly harnessId: GuiHarnessId;
    readonly profileId: string | null;
  }>;
}

/** How many models one profile's nth (1-based) `listModels` answers with. */
type ModelCountAnswer = (request: {
  readonly profileId: string | null;
  readonly nth: number;
}) => number;

interface PickerRpcFixture {
  readonly calls: RpcCallLog;
  /** Replaced by a test that scripts the host's answers; one model by default. */
  readonly modelCountAnswer: { current: ModelCountAnswer };
  readonly requiredModelFloors: Array<
    HostRequestOptions["requiredHostMethodVersion"]
  >;
  readonly queryClient: QueryClient;
  readonly Wrapper: (props: { readonly children: ReactNode }) => ReactNode;
}

class PickerMockHostMessenger extends MockHostMessenger<HostRpcRegistry> {
  constructor(
    options: MockHostMessengerOptions<HostRpcRegistry>,
    private readonly refuseProfileModels: boolean,
    private readonly requiredModelFloors: Array<
      HostRequestOptions["requiredHostMethodVersion"]
    >,
    private readonly providerList: {
      readonly requests: Array<HostRequestOptions["authority"]>;
      readonly retainsSentRequests: boolean;
    },
  ) {
    super(options);
  }

  override async request<Method extends keyof HostRpcRegistry & string>(
    method: Method,
    params: RequestOfMethod<HostRpcRegistry, Method>,
    options: HostRequestOptions,
  ): Promise<ResponseOfMethod<HostRpcRegistry, Method>> {
    if (method === "providers.list") {
      this.providerList.requests.push(options.authority);
      if (this.providerList.retainsSentRequests) {
        // The host still owns the sent request after the query cancels it.
        return super.request(method, params, {
          ...options,
          authority: {
            ...options.authority,
            abortSignal: new AbortController().signal,
          },
        });
      }
    }
    if (method === "agent.gui.listModels") {
      this.requiredModelFloors.push(options.requiredHostMethodVersion);
    }
    const requiredVersion = options.requiredHostMethodVersion;
    if (
      this.refuseProfileModels &&
      method === "agent.gui.listModels" &&
      requiredVersion !== null &&
      requiredVersion.method ===
        AGENT_GUI_LIST_MODELS_PROFILE_REQUIRED_HOST_VERSION.method &&
      (requiredVersion.version.major > 1 ||
        (requiredVersion.version.major === 1 &&
          requiredVersion.version.minor > 1))
    ) {
      throw new HostMethodVersionUnsatisfiedError({
        requirement: requiredVersion,
        negotiated: { major: 1, minor: 1 },
        requestId: "req-old-host-profile-models",
        method,
        hostId: mockLocalHostEntry.hostId,
      });
    }
    return super.request(method, params, options);
  }
}

/**
 * Real `HostClient` over a `MockHostMessenger`. The catalog query hooks,
 * TanStack cache and React effects run against this fixture.
 * `calls` is populated from inside the typed mock handlers (rather than
 * parsed back out of the messenger's untyped `calls` log) so counting a
 * harness's RPCs never needs an `as`-cast on `unknown` params.
 */
function createPickerRpcFixture(
  harnesses: ReadonlyArray<ListGuiHarnessesResponse["harnesses"][number]>,
  options: {
    readonly refuseProfileModels?: boolean;
    readonly profileModelsErrorMessage?: string;
    readonly ambientModelsErrorMessage?: string;
    readonly providers?: ProvidersListResponse["providers"];
    readonly uncancellableProviderList?: () => Promise<ProvidersListResponse>;
    /** The model Claude's `default` runs in a folder. */
    readonly claudeDefaultIn?: (folder: string | null) => Promise<string>;
  },
): PickerRpcFixture {
  const calls: RpcCallLog = {
    listProviders: [],
    listModels: [],
    listCommands: [],
  };
  const modelCountAnswer: { current: ModelCountAnswer } = {
    current: () => 1,
  };
  const requiredModelFloors: Array<
    HostRequestOptions["requiredHostMethodVersion"]
  > = [];
  const queryClient = createAppQueryClient();
  if (options.refuseProfileModels === true) {
    // Host-version refusal is terminal for this assertion. Avoid the app's
    // single generic query retry so the test records exactly one preflight.
    const defaults = queryClient.getDefaultOptions();
    queryClient.setDefaultOptions({
      ...defaults,
      queries: { ...defaults.queries, retry: false },
    });
  }
  let requestCounter = 0;
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    // The app's real policy: catalog reads carry its response allowance.
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) =>
      hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    messenger: new PickerMockHostMessenger(
      {
        registry: hostRpcRegistry,
        requestId: () => {
          requestCounter += 1;
          return `req-${String(requestCounter)}`;
        },
        handlers: {
          "providers.list": () =>
            options.uncancellableProviderList?.() ?? {
              providers: options.providers ?? [],
              native: null,
            },
          "agent.gui.listHarnesses": () => ({ harnesses: [...harnesses] }),
          "agent.gui.listModels": async (params) => {
            const profileId = params.profileId ?? null;
            calls.listModels.push({ harnessId: params.harnessId, profileId });
            if (
              profileId !== null &&
              options.profileModelsErrorMessage !== undefined
            ) {
              throw new Error(options.profileModelsErrorMessage);
            }
            if (
              profileId === null &&
              options.ambientModelsErrorMessage !== undefined
            ) {
              throw new Error(options.ambientModelsErrorMessage);
            }
            if (options.claudeDefaultIn !== undefined) {
              const resolvedModel = await options.claudeDefaultIn(
                params.workingDirectory,
              );
              const answer = modelsResponseFor(params.harnessId, 1);
              return {
                ...answer,
                models: answer.models.map((row) => ({
                  ...row,
                  slug: "default",
                  metadata: { resolvedModel },
                })),
              };
            }
            const nth = calls.listModels.filter(
              (entry) =>
                entry.harnessId === params.harnessId &&
                entry.profileId === profileId,
            ).length;
            return modelsResponseFor(
              params.harnessId,
              modelCountAnswer.current({ profileId, nth }),
            );
          },
          "agent.gui.listCommands": (params) => {
            calls.listCommands.push({
              harnessId: params.harnessId,
              profileId: params.profileId,
            });
            return {
              harnessId: params.harnessId,
              commands: [],
            } satisfies ListGuiAgentCommandsResponse;
          },
        },
      },
      options.refuseProfileModels ?? false,
      requiredModelFloors,
      {
        requests: calls.listProviders,
        retainsSentRequests: options.uncancellableProviderList !== undefined,
      },
    ),
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  const client = spine.createRequester(mockLocalHostEntry);
  hostBindingMock.current = { hostClient: client };
  const Wrapper = (props: { readonly children: ReactNode }): ReactNode => (
    <QueryClientProvider client={queryClient}>
      {props.children}
    </QueryClientProvider>
  );
  return {
    calls,
    modelCountAnswer,
    requiredModelFloors,
    queryClient,
    Wrapper,
  };
}

function countFor(
  entries: ReadonlyArray<{ readonly harnessId: GuiHarnessId }>,
  harnessId: GuiHarnessId,
): number {
  return entries.filter((entry) => entry.harnessId === harnessId).length;
}

function defaultSelection(harnessId: GuiHarnessId): HarnessModelSelection {
  return { harnessId, modelSlug: "", profileId: null };
}

function profileSelection(
  harnessId: GuiHarnessId,
  profileId: string,
): HarnessModelSelection {
  return { harnessId, modelSlug: "", profileId };
}

/** Lets pending query/effect work settle before an absence is asserted. */
async function flushPendingWork(): Promise<void> {
  for (let turn = 0; turn < 5; turn += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

function commandProfiles(
  fixture: PickerRpcFixture,
  harnessId: GuiHarnessId,
): ReadonlyArray<string | null> {
  return fixture.calls.listCommands
    .filter((entry) => entry.harnessId === harnessId)
    .map((entry) => entry.profileId);
}

function renderPickerWithFixture(
  fixture: PickerRpcFixture,
  selection: HarnessModelSelection,
  runTargetHostId: string | null,
): ComposerToolbarStore {
  return renderPickerWithActivity(fixture, selection, true, runTargetHostId)
    .store;
}

interface ActivityPickerHandle {
  readonly store: ComposerToolbarStore;
  /** Re-renders the SAME mounted picker under the other activity. */
  readonly setSurfaceActive: (surfaceActive: boolean) => void;
}

function renderPickerWithActivity(
  fixture: PickerRpcFixture,
  selection: HarnessModelSelection,
  surfaceActive: boolean,
  runTargetHostId: string | null,
): ActivityPickerHandle {
  const store = createComposerToolbarStore({
    purpose: "run",
    reasoningFallback: "model-default",
    seedKey: "picker-intent-rpc-test",
    values: {
      ultracode: false,
      permission: "supervised",
      selection,
      reasoning: "",
      serviceTier: "",
    },
    onSettingsChange: null,
    chatLineCarriesAutoMode: null,
    ultracodeCarried: false,
    hostId: "host-a",
  });
  const tree = (active: boolean): ReactElement => (
    <fixture.Wrapper>
      <SurfaceActivityProvider active={active}>
        <TooltipProvider delayDuration={0}>
          <HarnessModelPicker
            withUltracode={false}
            labelDisplay="responsive"
            store={store}
            maxModeContext={{ kind: "none" }}
            withServiceTier={false}
            withReasoning
            disabled={false}
            registerActivation={false}
            createProfileHostId={null}
            runTargetHostId={runTargetHostId}
            profileAdmission={null}
            terminalLoginSurface={null}
            embedding={null}
          />
        </TooltipProvider>
      </SurfaceActivityProvider>
    </fixture.Wrapper>
  );
  const view = render(tree(surfaceActive));
  return {
    store,
    setSurfaceActive: (next) => {
      view.rerender(tree(next));
    },
  };
}

async function openPickerByTriggerName(
  triggerName: string | RegExp,
): Promise<void> {
  fireEvent.click(screen.getByRole("button", { name: triggerName }));
  await screen.findByRole("textbox", { name: /^Search/ });
}

/**
 * Waits for `label` to appear among the MODEL ROWS. Scoped to the row list
 * because the trigger shows the same text after a commit - and re-queried on
 * every retry because a cold browse renders the "Loading models" state row
 * (no scroller) until the browsed provider's real fetch lands, then remounts
 * the Virtuoso list under a fresh node.
 */
async function findModelRow(label: string): Promise<void> {
  await waitFor(() => {
    within(screen.getByTestId("virtuoso-scroller")).getByText(label);
  });
}

async function closePickerByTriggerName(
  triggerName: string | RegExp,
): Promise<void> {
  fireEvent.click(screen.getByRole("button", { name: triggerName }));
  await waitFor(() => {
    expect(screen.queryByRole("textbox", { name: /^Search/ })).toBeNull();
  });
}

/**
 * Ages every cached catalog entry past the refresh window. Both
 * `harnessCatalogEntryNeedsRefresh` and TanStack's own `dataUpdatedAt` read
 * `Date.now()`, so moving the system clock is what puts a cache entry "15
 * minutes old" without any real waiting.
 */
function ageCachePastRefreshWindow(): void {
  vi.setSystemTime(Date.now() + HARNESS_CATALOG_REFRESH_AFTER_MS + 1_000);
}

describe("<HarnessModelPicker /> real-RPC intent edges", () => {
  afterEach(() => {
    vi.useRealTimers();
    hostBindingMock.current = null;
    reachabilityMock.hostId = null;
    cleanup();
    useKeybindingStore.getState().resetAll();
    useComposerHarnessMemoryStore.getState().resetForTests();
    useProviderProfileAddFlowStore.getState().close();
    systemTabModalMock.openSettings.mockReset();
    systemTabModalMock.openHistory.mockReset();
    systemTabModalMock.close.mockReset();
    systemTabModalMock.setSection.mockReset();
  });

  beforeEach(() => {
    // Fake `Date` only. The refresh window is measured in wall-clock time, so
    // `ageCachePastRefreshWindow` needs a movable `Date.now()` - but timers
    // themselves must stay real, or Testing Library's `findBy*` / `waitFor`
    // (and the mocked transport's async replies) would never settle.
    vi.useFakeTimers({ toFake: ["Date"] });
    useKeybindingStore.getState().resetAll();
    useComposerHarnessMemoryStore.getState().resetForTests();
    useProviderProfileAddFlowStore.getState().close();
  });

  it("fetches models on mount (it feeds the UI) but issues zero commands prewarm calls on mount", async () => {
    const fixture = createPickerRpcFixture(
      [harnessEntry("codex", true), harnessEntry("opencode", false)],
      {},
    );
    renderPickerWithFixture(fixture, defaultSelection("codex"), null);

    // Let the harnesses fetch resolve, `selectedHarnessAvailable` flip true,
    // and `selectedModelsQuery`'s own `enabled` gate transition - this is a
    // real TanStack "enabled just turned true" fetch, not the guarded intent
    // edge, and it is legitimate: `selectedModelsQuery` feeds the trigger /
    // footer UI directly.
    await screen.findByText("codex Model 1");

    expect(countFor(fixture.calls.listModels, "codex")).toBe(1);
    // The commands prewarm query is held `enabled: false` - only the guarded
    // intent-edge refetch below may ever fire it. Nothing has opened the
    // picker or changed selection yet, so it must still be zero.
    expect(countFor(fixture.calls.listCommands, "codex")).toBe(0);
  });

  it("does not refetch the selected harness's models when the picker opens inside the refresh window", async () => {
    const fixture = createPickerRpcFixture(
      [harnessEntry("codex", true), harnessEntry("opencode", false)],
      {},
    );
    renderPickerWithFixture(fixture, defaultSelection("codex"), null);
    await screen.findByText("codex Model 1");
    const modelsBeforeOpen = countFor(fixture.calls.listModels, "codex");
    expect(countFor(fixture.calls.listCommands, "codex")).toBe(0);

    await openPickerByTriggerName(/^codex Model 1/);

    // The mount fetch filled this entry seconds ago, so the open edge has
    // nothing to refresh. `.refetch()` ignores `staleTime` as well as
    // `enabled`, so without the freshness guard EVERY open would re-hit
    // `listModels` - and respawn a reaped OpenCode server - however warm the
    // cache was.
    expect(countFor(fixture.calls.listModels, "codex")).toBe(modelsBeforeOpen);
    // The commands prewarm has never loaded, so it IS due on this edge. It is
    // the only call that reaches a Traycer/OpenRouter server (their models come
    // from remote HTTP and never touch it), which is the whole point of firing
    // it here.
    expect(countFor(fixture.calls.listCommands, "codex")).toBe(1);
  });

  it("first open on a cold host fetches ONLY the selected harness's models - never the whole rail", async () => {
    const fixture = createPickerRpcFixture(
      [
        harnessEntry("codex", true),
        harnessEntry("claude", true),
        harnessEntry("opencode", true),
      ],
      {},
    );
    renderPickerWithFixture(fixture, defaultSelection("codex"), null);
    await screen.findByText("codex Model 1");

    await openPickerByTriggerName(/^codex Model 1/);
    // The open edge prewarms the selected harness's commands - wait for that
    // real RPC so the open has fully settled before asserting an absence.
    await waitFor(() => {
      expect(countFor(fixture.calls.listCommands, "codex")).toBe(1);
    });

    // Mount already fetched the selected harness's models. Opening with
    // a "cached-only" catalog must leave the other providers cold.
    expect(countFor(fixture.calls.listModels, "codex")).toBe(1);
    expect(countFor(fixture.calls.listModels, "claude")).toBe(0);
    expect(countFor(fixture.calls.listModels, "opencode")).toBe(0);
  });

  it("browsing a rail entry fetches exactly that provider's models, exactly once - the rest of the rail stays cold", async () => {
    const fixture = createPickerRpcFixture(
      [
        harnessEntry("codex", true),
        harnessEntry("claude", true),
        harnessEntry("opencode", true),
      ],
      {},
    );
    renderPickerWithFixture(fixture, defaultSelection("codex"), null);
    await screen.findByText("codex Model 1");
    await openPickerByTriggerName(/^codex Model 1/);

    fireEvent.click(screen.getByRole("tab", { name: "claude" }));
    await findModelRow("claude Model 1");

    // Exactly once: browsing an available entry commits the selection in the
    // same commit that enables its first fetch, so the browsed-provider and
    // selected-harness queries land on ONE cold slot and dedupe into one
    // fetch. (The selection intent edge also races this slot; its in-flight
    // guard is covered as a unit in `use-gui-harness-catalog.test.tsx` - this
    // mock transport honors the abort before its handler runs, so a canceled
    // re-issue would not be countable here.)
    expect(countFor(fixture.calls.listModels, "claude")).toBe(1);
    expect(countFor(fixture.calls.listModels, "opencode")).toBe(0);
  });

  it("refetches ONLY the selected harness when the picker opens after the refresh window, never the rest of the rail", async () => {
    const fixture = createPickerRpcFixture(
      [harnessEntry("codex", true), harnessEntry("claude", true)],
      {},
    );
    renderPickerWithFixture(fixture, defaultSelection("codex"), null);
    await screen.findByText("codex Model 1");

    await openPickerByTriggerName(/^codex Model 1/);
    // Warm claude the way anything warms on a cold host now: by browsing it.
    // Then return the committed selection to codex before closing.
    fireEvent.click(screen.getByRole("tab", { name: "claude" }));
    await findModelRow("claude Model 1");
    fireEvent.click(screen.getByRole("tab", { name: "codex" }));
    await findModelRow("codex Model 1");
    await closePickerByTriggerName(/^codex Model 1/);
    const codexBeforeReopen = countFor(fixture.calls.listModels, "codex");
    const claudeBeforeReopen = countFor(fixture.calls.listModels, "claude");

    ageCachePastRefreshWindow();
    await openPickerByTriggerName(/^codex Model 1/);

    await waitFor(() => {
      expect(countFor(fixture.calls.listModels, "codex")).toBe(
        codexBeforeReopen + 1,
      );
    });
    // No rail fan-out: opening refreshes only the selected harness.
    expect(countFor(fixture.calls.listModels, "claude")).toBe(
      claudeBeforeReopen,
    );
  });

  it("prewarms the newly selected harness's commands on a rail selection change, without re-pulling the models that switch just fetched", async () => {
    const fixture = createPickerRpcFixture(
      [harnessEntry("codex", true), harnessEntry("claude", true)],
      {},
    );
    renderPickerWithFixture(fixture, defaultSelection("codex"), null);
    await screen.findByText("codex Model 1");

    await openPickerByTriggerName(/^codex Model 1/);

    fireEvent.click(screen.getByRole("tab", { name: "claude" }));
    // "claude Model 1" now matches both the trigger's updated label AND the
    // browsed row - scope to the row list to disambiguate.
    await findModelRow("claude Model 1");

    await waitFor(() => {
      expect(countFor(fixture.calls.listCommands, "claude")).toBe(1);
    });
    // ONE models fetch for the whole browse+commit: the browsed-provider and
    // selected-harness queries share the cache slot, and the intent edge
    // joins the fetch in flight rather than re-issuing it.
    expect(countFor(fixture.calls.listModels, "claude")).toBe(1);
  });

  it("refetches only the newly selected harness's models on a rail selection change after the refresh window, and never the harness it left", async () => {
    const fixture = createPickerRpcFixture(
      [harnessEntry("codex", true), harnessEntry("claude", true)],
      {},
    );
    renderPickerWithFixture(fixture, defaultSelection("codex"), null);
    await screen.findByText("codex Model 1");

    await openPickerByTriggerName(/^codex Model 1/);
    // Warm claude by browsing it, then return to codex, so the aged switch
    // below is a real selection CHANGE landing on warm-but-aged data.
    fireEvent.click(screen.getByRole("tab", { name: "claude" }));
    await findModelRow("claude Model 1");
    fireEvent.click(screen.getByRole("tab", { name: "codex" }));
    await findModelRow("codex Model 1");

    ageCachePastRefreshWindow();
    const codexModelsAged = countFor(fixture.calls.listModels, "codex");
    const claudeModelsAged = countFor(fixture.calls.listModels, "claude");

    fireEvent.click(screen.getByRole("tab", { name: "claude" }));
    await findModelRow("claude Model 1");

    await waitFor(() => {
      expect(countFor(fixture.calls.listModels, "claude")).toBe(
        claudeModelsAged + 1,
      );
    });
    expect(countFor(fixture.calls.listModels, "codex")).toBe(codexModelsAged);
  });

  it("prewarms the new profile's commands once when the selected profile changes on the same harness, and not again for a same-profile reselection or a return to a warm profile", async () => {
    const fixture = createPickerRpcFixture(
      [harnessEntry("codex", true), harnessEntry("opencode", false)],
      {},
    );
    const store = renderPickerWithFixture(
      fixture,
      profileSelection("codex", "profile-a"),
      null,
    );
    await screen.findByText("codex Model 1");
    await openPickerByTriggerName(/^codex Model 1/);
    await waitFor(() => {
      expect(commandProfiles(fixture, "codex")).toEqual(["profile-a"]);
    });

    // Same harness, other account: profile B's commands slot has never
    // loaded, so the selection edge must prewarm it. Keyed on the harness
    // alone, this edge never fires and B's server stays cold.
    act(() => {
      store.getState().setSelection(profileSelection("codex", "profile-b"));
    });
    await waitFor(() => {
      expect(commandProfiles(fixture, "codex")).toEqual([
        "profile-a",
        "profile-b",
      ]);
    });

    // Control: reselecting the same profile is not an edge.
    act(() => {
      store.getState().setSelection(profileSelection("codex", "profile-b"));
    });
    await flushPendingWork();
    expect(commandProfiles(fixture, "codex")).toEqual([
      "profile-a",
      "profile-b",
    ]);

    // Control: back to A, whose entry is fresh, is an edge with nothing due.
    act(() => {
      store.getState().setSelection(profileSelection("codex", "profile-a"));
    });
    await flushPendingWork();
    expect(commandProfiles(fixture, "codex")).toEqual([
      "profile-a",
      "profile-b",
    ]);
  });

  it("issues no commands prewarm for a profile change while the surface is inactive", async () => {
    const fixture = createPickerRpcFixture([harnessEntry("codex", true)], {});
    const { store, setSurfaceActive } = renderPickerWithActivity(
      fixture,
      profileSelection("codex", "profile-a"),
      true,
      null,
    );
    // Availability is established through the real harnesses query while the
    // surface is active (the models row proves the selected harness resolved
    // available); mounting alone prewarms no commands.
    await screen.findByText("codex Model 1");
    expect(commandProfiles(fixture, "codex")).toEqual([]);

    // The SAME mounted picker goes inactive: the cached availability stays
    // (the query data is kept), so the only thing left closing the refetch
    // gate is activity itself.
    act(() => {
      setSurfaceActive(false);
    });
    await flushPendingWork();
    expect(screen.getByText("codex Model 1")).toBeDefined();

    act(() => {
      store.getState().setSelection(profileSelection("codex", "profile-b"));
    });
    await flushPendingWork();

    expect(commandProfiles(fixture, "codex")).toEqual([]);
  });

  it("issues no commands prewarm for a profile change on an unavailable harness", async () => {
    const fixture = createPickerRpcFixture(
      [harnessEntry("codex", true), harnessEntry("opencode", false)],
      {},
    );
    const store = renderPickerWithFixture(
      fixture,
      profileSelection("opencode", "profile-a"),
      null,
    );
    await screen.findByRole("button", { name: "Select model" });
    await openPickerByTriggerName("Select model");

    act(() => {
      store.getState().setSelection(profileSelection("opencode", "profile-b"));
    });
    await flushPendingWork();

    expect(commandProfiles(fixture, "opencode")).toEqual([]);
    expect(countFor(fixture.calls.listModels, "opencode")).toBe(0);
  });

  it("issues zero listModels and zero listCommands calls when the picker opens on an unavailable/disabled selection", async () => {
    const fixture = createPickerRpcFixture(
      [harnessEntry("codex", true), harnessEntry("opencode", false)],
      {},
    );
    renderPickerWithFixture(fixture, defaultSelection("opencode"), null);
    await screen.findByRole("button", { name: "Select model" });

    await openPickerByTriggerName("Select model");

    expect(countFor(fixture.calls.listModels, "opencode")).toBe(0);
    expect(countFor(fixture.calls.listCommands, "opencode")).toBe(0);
  });

  it("refreshes a held cold run-target providers list after ambient sign-out and keeps the exact host sign-in action", async () => {
    const targetHostId = mockLocalHostEntry.hostId;
    reachabilityMock.hostId = targetHostId;
    vi.setSystemTime(new Date(1_000));
    const initialRead = Promise.withResolvers<ProvidersListResponse>();
    const refreshedRead = Promise.withResolvers<ProvidersListResponse>();
    const listResponses = [initialRead.promise, refreshedRead.promise];
    const fixture = createPickerRpcFixture([harnessEntry("codex", true)], {
      ambientModelsErrorMessage: providerSignedOutMessage("codex"),
      uncancellableProviderList: () =>
        listResponses.shift() ??
        Promise.reject(new Error("Unexpected provider-list request")),
    });
    const defaults = fixture.queryClient.getDefaultOptions();
    fixture.queryClient.setDefaultOptions({
      ...defaults,
      queries: { ...defaults.queries, retry: false },
    });
    renderPickerWithFixture(fixture, defaultSelection("codex"), targetHostId);
    const initialRequest = await waitFor(() => {
      const request = fixture.calls.listProviders.at(0);
      if (request === undefined)
        throw new Error("Provider list has not started");
      return request;
    });
    const initialCancellation = new Promise<void>((resolve) => {
      initialRequest.abortSignal.addEventListener("abort", () => resolve(), {
        once: true,
      });
    });
    await openPickerByTriggerName(/^Select model/);
    await initialCancellation;

    expect(fixture.calls.listModels).toContainEqual({
      harnessId: "codex",
      profileId: null,
    });
    expect(fixture.calls.listProviders).toHaveLength(1);
    initialRead.resolve({
      providers: [
        {
          ...codexProviderWithProfiles(),
          localSignIn: { status: "signed-in", needsSignIn: false },
        },
      ],
      native: null,
    });
    await waitFor(() => {
      expect(
        fixture.calls.listProviders.map((request) => request.endpoint.hostId),
      ).toEqual([targetHostId, targetHostId]);
    });
    expect(
      fixture.queryClient.getQueryData(providersListQueryKey(targetHostId)),
    ).toBeUndefined();
    refreshedRead.resolve({
      providers: [
        {
          ...codexProviderWithProfiles(),
          profiles: [],
          localSignIn: { status: "signed-out", needsSignIn: true },
        },
      ],
      native: null,
    });

    fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));

    expect(systemTabModalMock.openSettings.mock.calls).toMatchObject([
      [
        {
          section: "providers",
          hostId: targetHostId,
          provider: {
            startSignIn: true,
          },
        },
      ],
    ]);
    expect(fixture.calls.listProviders).toHaveLength(2);
  });

  it("shows an account-specific host update state when the host refuses profile model reads", async () => {
    const fixture = createPickerRpcFixture([harnessEntry("codex", true)], {
      refuseProfileModels: true,
      providers: [codexProviderWithProfiles()],
    });
    renderPickerWithFixture(
      fixture,
      profileSelection("codex", "profile-work"),
      null,
    );
    await screen.findByRole("button", { name: /^Select model/ });

    await openPickerByTriggerName(/^Select model/);
    await screen.findByText(
      "Update this host to load models for this account.",
    );
    expect(fixture.requiredModelFloors).toEqual([
      AGENT_GUI_LIST_MODELS_PROFILE_REQUIRED_HOST_VERSION,
    ]);

    expect(screen.queryByText("Loading models")).toBeNull();
    expect(screen.queryByTestId("virtuoso-scroller")).toBeNull();
    expect(screen.queryByText("codex Model 1")).toBeNull();
    // The 1.1 host refusal happens before dispatch. An ambient retry would
    // enter the mock handler, return its ambient row, and fail these checks.
    expect(fixture.calls.listModels).toEqual([]);

    fireEvent.click(screen.getByRole("button", { name: "Host updates" }));
    expect(systemTabModalMock.openSettings).toHaveBeenCalledWith({
      section: "host",
      resetToGeneral: false,
      tab: "updates",
      draft: null,
      hostId: mockLocalHostEntry.hostId,
    });
  });

  it("keeps the host's specific model error visible when the profile request reaches the host", async () => {
    // The app's own query retry (one retry after 1000 ms) stays real. Its
    // backoff timer is held, so the test observes the pending retry and fires
    // exactly that timer instead of racing a real second. Install before the
    // query client exists; the notify scheduler stays real so DOM updates flow.
    const held = new HeldTimers();
    try {
      held.install();
      notifyManager.setScheduler(defaultScheduler);
      const fixture = createPickerRpcFixture([harnessEntry("codex", true)], {
        profileModelsErrorMessage: "Account model catalog is unavailable.",
        providers: [codexProviderWithProfiles()],
      });
      try {
        renderPickerWithFixture(
          fixture,
          profileSelection("codex", "profile-work"),
          null,
        );
        await screen.findByRole("button", { name: /^Select model/ });

        await openPickerByTriggerName(/^Select model/);
        // The first profile RPC failed and the query's retry backoff is pending.
        const retry = await waitFor(() => {
          const pending = held
            .pending()
            .filter(
              (timer) =>
                timer.kind === "timeout" &&
                timer.delay === 1_000 &&
                /query-core\/build\/[^/]+\/retryer\./.test(timer.stack),
            );
          expect(pending).toHaveLength(1);
          return pending[0];
        });
        expect(fixture.requiredModelFloors).toEqual([
          AGENT_GUI_LIST_MODELS_PROFILE_REQUIRED_HOST_VERSION,
        ]);
        expect(countFor(fixture.calls.listModels, "codex")).toBe(1);
        expect(screen.getByText("Loading models")).toBeTruthy();
        expect(
          screen.queryByRole("option", {
            name: "Account model catalog is unavailable.",
          }),
        ).toBeNull();

        act(() => {
          held.fire(retry);
        });
        await screen.findByRole("option", {
          name: "Account model catalog is unavailable.",
        });
        expect(fixture.requiredModelFloors).toEqual([
          AGENT_GUI_LIST_MODELS_PROFILE_REQUIRED_HOST_VERSION,
          AGENT_GUI_LIST_MODELS_PROFILE_REQUIRED_HOST_VERSION,
        ]);
        expect(countFor(fixture.calls.listModels, "codex")).toBe(2);
        expect(screen.queryByText("Loading models")).toBeNull();
        expect(
          held.pending().filter((timer) => /retryer\./.test(timer.stack)),
        ).toEqual([]);
        expect(
          screen.queryByText(
            "Update this host to load models for this account.",
          ),
        ).toBeNull();
        expect(
          screen.queryByRole("button", { name: "Host updates" }),
        ).toBeNull();
      } finally {
        cleanup();
        await fixture.queryClient.cancelQueries();
        fixture.queryClient.clear();
      }
    } finally {
      held.restore();
    }
  });

  it("issues zero listModels and zero listCommands calls on a programmatic selection change to an unavailable/disabled harness", async () => {
    const fixture = createPickerRpcFixture(
      [harnessEntry("codex", true), harnessEntry("opencode", false)],
      {},
    );
    const store = renderPickerWithFixture(
      fixture,
      defaultSelection("codex"),
      null,
    );
    await screen.findByText("codex Model 1");
    await openPickerByTriggerName(/^codex Model 1/);

    // Bypasses the rail-click gate (which only commits available harnesses)
    // to reproduce a selection change arriving from elsewhere while
    // unavailable, mirroring the equivalent case in
    // `harness-model-picker.test.tsx`.
    act(() => {
      store.getState().setSelection(defaultSelection("opencode"));
    });
    await screen.findByRole("button", { name: "Select model" });

    expect(countFor(fixture.calls.listModels, "opencode")).toBe(0);
    expect(countFor(fixture.calls.listCommands, "opencode")).toBe(0);
  });

  /**
   * A picker on Claude's `default` whose next run starts in `folder`, until
   * the returned `runIn` moves it.
   */
  function renderClaudeDefaultIn(
    folder: string | null | undefined,
    claudeDefaultIn: (folder: string | null) => Promise<string>,
  ): PickerRpcFixture & {
    readonly runIn: (next: string | null) => void;
    readonly setSurfaceActive: (surfaceActive: boolean) => void;
  } {
    const fixture = createPickerRpcFixture([harnessEntry("claude", true)], {
      claudeDefaultIn,
    });
    const run = createStore(() => ({ folder }));
    // One component for every render, or a rerender would mount a new picker.
    const Wrapper: PickerRpcFixture["Wrapper"] = ({ children }) => (
      <fixture.Wrapper>
        <RunFolderContext value={useStore(run, (state) => state.folder)}>
          {children}
        </RunFolderContext>
      </fixture.Wrapper>
    );
    const { setSurfaceActive } = renderPickerWithActivity(
      { ...fixture, Wrapper },
      { harnessId: "claude", modelSlug: "default", profileId: null },
      true,
      null,
    );
    return {
      ...fixture,
      setSurfaceActive: (next) => act(() => setSurfaceActive(next)),
      runIn: (next) => act(() => run.setState({ folder: next })),
    };
  }

  it("names Claude's default from the project it runs in, never from the account, and reads it again when the picker opens after the refresh window", async () => {
    let answerProject: (resolvedModel: string) => void = () => undefined;
    let project = new Promise<string>((resolve) => {
      answerProject = resolve;
    });
    const fixture = renderClaudeDefaultIn("/repo", (folder) =>
      folder === "/repo" ? project : Promise.resolve("claude-opus-5-6"),
    );
    await waitFor(() => {
      expect(fixture.calls.listModels).toHaveLength(2);
      expect(fixture.queryClient.isFetching()).toBe(1);
    });
    const button = screen.getByRole("button", { name: /^Default/ });
    expect(button.textContent).not.toContain("Opus");

    answerProject("claude-haiku-5-5");
    await screen.findByRole("button", { name: /^Default \(Haiku 5\.5\)/ });

    project = Promise.resolve("claude-fable-5-2");
    ageCachePastRefreshWindow();
    await openPickerByTriggerName(/^Default/);
    await screen.findByRole("button", {
      name: /^Default \(Fable 5\.2\)/,
      hidden: true,
    });
  });

  it("stops naming Claude's default once its project's list cannot be read again", async () => {
    let project = Promise.resolve("claude-haiku-5-5");
    const fixture = renderClaudeDefaultIn("/repo", (folder) =>
      folder === "/repo" ? project : Promise.resolve("claude-opus-5-6"),
    );
    await screen.findByRole("button", { name: /^Default \(Haiku 5\.5\)/ });

    project = Promise.reject(new Error("Claude did not answer"));
    project.catch(() => undefined);
    ageCachePastRefreshWindow();
    await openPickerByTriggerName(/^Default/);
    await waitFor(() => {
      expect(fixture.calls.listModels.length).toBeGreaterThanOrEqual(4);
      expect(fixture.queryClient.isFetching()).toBe(0);
    });
    const button = screen.getByRole("button", {
      name: /^Default/,
      hidden: true,
    });
    expect(button.textContent).not.toMatch(/Haiku|Opus/);
  });

  it.each(["/repo", null])(
    "reads the list of %s again when the run moves back to it after the refresh window, and prewarms no commands",
    async (home) => {
      let atHome = "claude-haiku-5-5";
      const { calls, queryClient, runIn } = renderClaudeDefaultIn(
        home,
        (folder) =>
          Promise.resolve(folder === home ? atHome : "claude-opus-5-6"),
      );
      await screen.findByRole("button", { name: /^Default \(Haiku 5\.5\)/ });
      runIn("/other");
      await screen.findByRole("button", { name: /^Default \(Opus 5\.6\)/ });

      atHome = "claude-fable-5-2";
      ageCachePastRefreshWindow();
      runIn(home);
      await screen.findByRole("button", { name: /^Default \(Fable 5\.2\)/ });
      await waitFor(() => expect(queryClient.isFetching()).toBe(0));
      expect(calls.listCommands).toEqual([]);
    },
  );

  it("reads the project again when the person comes back to the chat after the refresh window, and not before", async () => {
    let repo = "claude-haiku-5-5";
    const { calls, setSurfaceActive } = renderClaudeDefaultIn(
      "/repo",
      (folder) =>
        Promise.resolve(folder === "/repo" ? repo : "claude-opus-5-6"),
    );
    await screen.findByRole("button", { name: /^Default \(Haiku 5\.5\)/ });
    const asked = calls.listModels.length;
    setSurfaceActive(false);
    setSurfaceActive(true);
    await flushPendingWork();
    expect(calls.listModels).toHaveLength(asked);

    setSurfaceActive(false);
    repo = "claude-fable-5-2";
    ageCachePastRefreshWindow();
    setSurfaceActive(true);
    await screen.findByRole("button", { name: /^Default \(Fable 5\.2\)/ });
  });

  it("names Claude's default from the account for a run in no project, and not at all where the folder is unknown", async () => {
    const account = () => Promise.resolve("claude-opus-5-6");
    renderClaudeDefaultIn(null, account);
    await screen.findByRole("button", { name: /^Default \(Opus 5\.6\)/ });
    cleanup();

    const unknown = renderClaudeDefaultIn(undefined, account);
    await waitFor(() => {
      expect(unknown.calls.listModels).toHaveLength(1);
      expect(unknown.queryClient.isFetching()).toBe(0);
    });
    const button = screen.getByRole("button", { name: /^Default/ });
    expect(button.textContent).not.toContain("Opus");
  });

  it("asks the selected account's slot again on open when its first answer was an empty list, and shows the models that come back", async () => {
    const fixture = createPickerRpcFixture([harnessEntry("codex", true)], {
      providers: [codexProviderWithProfiles()],
    });
    fixture.modelCountAnswer.current = ({ nth }) => (nth === 1 ? 0 : 10);
    renderPickerWithFixture(
      fixture,
      profileSelection("codex", "profile-work"),
      null,
    );
    await waitFor(() => {
      expect(fixture.calls.listModels).toHaveLength(1);
      expect(fixture.queryClient.isFetching()).toBe(0);
    });

    await openPickerByTriggerName(/^Select model/);
    await findModelRow("codex Model 10");

    expect(fixture.calls.listModels.map((call) => call.profileId)).toEqual([
      "profile-work",
      "profile-work",
    ]);
    const rows = within(screen.getByTestId("virtuoso-scroller"));
    for (let position = 1; position <= 10; position += 1) {
      rows.getByText(`codex Model ${String(position)}`);
    }
    expect(screen.queryByText("No models available")).toBeNull();
  });

  it("asks an account's slot again when the person returns to it and its earlier answer was an empty list", async () => {
    const codex = codexProviderWithProfiles();
    const fixture = createPickerRpcFixture([harnessEntry("codex", true)], {
      providers: [
        {
          ...codex,
          profiles: [
            ...codex.profiles,
            providerProfile("profile-other", "managed", "Other account"),
          ],
        },
      ],
    });
    fixture.modelCountAnswer.current = ({ profileId, nth }) =>
      profileId === "profile-other" && nth === 1 ? 0 : 10;
    renderPickerWithFixture(
      fixture,
      profileSelection("codex", "profile-work"),
      null,
    );
    await screen.findByText("codex Model 1");
    await openPickerByTriggerName(/^codex Model 1/);

    fireEvent.click(screen.getByRole("menuitem", { name: /^Other account/ }));
    await screen.findByText("No models available");
    fireEvent.click(screen.getByRole("menuitem", { name: /^Work account/ }));
    await findModelRow("codex Model 10");
    await waitFor(() => {
      expect(fixture.queryClient.isFetching()).toBe(0);
    });
    expect(fixture.calls.listModels.map((call) => call.profileId)).toEqual([
      "profile-work",
      "profile-other",
    ]);

    fireEvent.click(screen.getByRole("menuitem", { name: /^Other account/ }));
    await waitFor(() => {
      expect(screen.queryByText("No models available")).toBeNull();
    });
    await findModelRow("codex Model 10");

    expect(fixture.calls.listModels.map((call) => call.profileId)).toEqual([
      "profile-work",
      "profile-other",
      "profile-other",
    ]);
  });
});
