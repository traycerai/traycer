import "../../../../../__tests__/test-browser-apis";
import {
  QueryClient,
  QueryClientProvider,
  queryOptions,
  useQuery,
} from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type {
  ProfileRecordActionResult,
  ProfileRecordNameResult,
} from "@traycer-clients/shared/host-client/profile-record-actions";
import type { ProfileRecordEnablementResult } from "@traycer-clients/shared/host-client/provider-profile-enablement";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  PROVIDER_PROFILE_ACCENT_COLORS,
  providersListResponseSchema,
  type ProvidersListResponse,
} from "@traycer/protocol/host/provider-schemas";
import { DEFAULT_PROVIDER_NATIVE_CAPABILITIES } from "@traycer/protocol/host/provider-native-schemas";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import type { AuthService } from "@/lib/auth/auth-service";
import { hostQueryKeys } from "@/lib/query-keys";
import { HOST_UNSUPPORTED_MESSAGE } from "@/lib/host-error-toast";
import { useProfileEligibilityGate } from "@/components/chat/composer/use-profile-eligibility-gate";
import { useProvidersListForClient } from "@/hooks/providers/use-providers-list-query";
import { useProviderProfileEnablementPending } from "@/hooks/providers/use-providers-set-profile-enabled-mutation";
import { HostRuntimeContext } from "@/lib/host/runtime";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import {
  keptBrowserSaves,
  keptProviderSaves,
  keptVariableSaves,
} from "@/lib/environment/kept-saves";
import {
  drawnFromNow,
  RecordCommits,
} from "@/hooks/environment/__tests__/drawn-from-now";
import { commitProvidersListPatch } from "@/hooks/providers/commit-authoritative-providers-list";
import { useEnvironmentUndoMutation } from "@/hooks/environment/use-environment-undo-mutation";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import {
  hostScopeFixture,
  hostScopeOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
import type { HostScope } from "@/components/settings/host-scope/use-host-scope";
import {
  NO_NOTICES,
  PersonalPageContext,
} from "@/components/settings/personal/personal-page-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Popover, PopoverTrigger } from "@/components/ui/popover";
import { RateLimitPopover } from "@/components/layout/header/rate-limit-popover";
import { ProvidersSettingsPanel } from "@/components/settings/panels/providers-settings-panel";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useProvidersFocusStore } from "@/stores/settings/providers-focus-store";
import { useRateLimitPopoverStore } from "@/stores/rate-limits/rate-limit-popover-store";
import { useAuthStore } from "@/stores/auth/auth-store";

const ENVIRONMENT_ID = "env-kept";
const NOT_PICKED_UP = "Saved. Dev box hasn't picked up the change yet.";
const FAILED = "Couldn't update profile availability.";

const surroundings = vi.hoisted(() => ({
  scope: null as HostScope | null,
}));

vi.mock(
  "@/components/settings/host-scope/use-host-scope",
  async (importOriginal) => {
    const fixtureScope = (): HostScope => {
      if (surroundings.scope === null) throw new Error("no computer is chosen");
      return surroundings.scope;
    };
    return {
      ...(await importOriginal<
        typeof import("@/components/settings/host-scope/use-host-scope")
      >()),
      usePersonalHostScope: fixtureScope,
      usePersonalComputerScope: fixtureScope,
    };
  },
);

vi.mock("@/hooks/host/use-effective-host-id", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-effective-host-id")
  >()),
  useEffectiveHostId: () => "kept-host-a",
}));

vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({ openSettings: () => undefined }),
  useSystemOverlayActive: () => false,
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useRouterState: (args: {
    readonly select: (state: {
      readonly location: {
        readonly pathname: string;
        readonly search: string;
      };
    }) => unknown;
  }) => args.select({ location: { pathname: "/settings", search: "" } }),
  useNavigate: () => () => undefined,
}));

function entry(hostId: string, label: string): HostDirectoryEntry {
  return {
    hostId,
    label,
    kind: "local",
    websocketUrl: `ws://${hostId}.invalid`,
    version: "test",
    transportDialability: "dialable",
  };
}

const HOST_A = entry("kept-host-a", "Dev box");
const HOST_B = entry("kept-host-b", "Old laptop");

/** What a computer lists: two shared accounts, each on or off. */
interface Accounts {
  readonly work: boolean;
  readonly home: boolean;
}

function account(profileId: string, label: string, enabled: boolean) {
  return {
    profileId,
    environmentProfileId: profileId,
    enabled,
    kind: "managed",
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
    accentColor: null,
    ambientDriftNotice: null,
    aliases: [],
  };
}

function listOf(
  accounts: Accounts,
  environmentId: string | undefined,
): ProvidersListResponse {
  return providersListResponseSchema.parse({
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
        nativeCapabilities: {
          ...DEFAULT_PROVIDER_NATIVE_CAPABILITIES,
          supportedTabs: ["general", "usage"],
        },
        profiles: [
          account("work", "Work", accounts.work),
          account("home", "Home", accounts.home),
        ],
        managedInstallState: null,
        versionVisibility: null,
        advisory: null,
        usageReporting: true,
      },
    ],
    native: null,
    profileRecordsEnvironmentId: environmentId,
  });
}

interface Held<T> {
  readonly answer: (value: T) => void;
  readonly fail: () => void;
}

function hold<T>(into: Array<Held<T>>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    into.push({
      answer: resolve,
      fail: () => reject(new Error("the computer did not answer")),
    });
  });
}

/** A computer: what it lists, and the calls it has been made. */
interface Computer {
  accounts: Accounts;
  /** True to leave each list read unanswered, in `heldLists`. */
  holdsLists: boolean;
  /** Undefined for a computer too old to say which environment its records are in. */
  environmentId: string | undefined;
  lists: number;
  /** The accounts whose usage it was asked for. */
  readonly usageAsked: Array<string | null>;
  readonly heldLists: Array<Held<ProvidersListResponse>>;
  /** Its `environment.readNow` calls, unanswered until a test answers them. */
  readonly handOvers: Array<Held<{ applied: boolean }>>;
  readonly client: HostClient<HostRpcRegistry>;
}

interface Write {
  readonly profileId: string;
  readonly enabled: boolean;
}

interface Harness {
  readonly signIn: RealSignInBinding;
  readonly queryClient: QueryClient;
  readonly a: Computer;
  readonly b: Computer;
  readonly enablement: MockInstance<AuthService["setProfileRecordEnabled"]>;
  readonly recolor: MockInstance<AuthService["setProfileRecordColor"]>;
  /** The switches sent to the service, in the order sent. */
  readonly writes: Write[];
  readonly serviceAnswers: Array<Held<ProfileRecordEnablementResult>>;
  /** The account edits and person actions the service has not answered. */
  readonly renames: Array<Held<ProfileRecordNameResult>>;
  readonly colors: Array<Held<ProfileRecordEnablementResult>>;
  readonly removals: Array<Held<ProfileRecordActionResult>>;
  readonly signOuts: Array<Held<ProfileRecordActionResult>>;
  readonly show: (computer: Computer, surface: Surface) => void;
  /** A hook run beside the page, on the same cache and the first computer. */
  readonly beside: <T>(hook: () => T) => { readonly current: T };
  /** An Undo on the Personal page, pressed beside the computer's page. */
  readonly undo: (outcome: "saved" | "needs_grant" | "stale") => Promise<void>;
}

let harness: Harness | null = null;

function computer(
  queryClient: QueryClient,
  host: HostDirectoryEntry,
): Computer {
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => `kept-${host.hostId}`,
    handlers: {
      "providers.list": () => {
        state.lists += 1;
        return state.holdsLists
          ? hold(state.heldLists)
          : listOf(state.accounts, state.environmentId);
      },
      "environment.readNow": () => hold(state.handOvers),
      "host.getRateLimitUsage": (params) => {
        state.usageAsked.push(params.profileId ?? null);
        return {
          totalTokens: 0,
          remainingTokens: 0,
          providerRateLimits: null,
        };
      },
    },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) => (hostId === host.hostId ? host : null),
    messenger,
    schedulingPolicy: hostRpcSchedulingPolicy,
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  recordNegotiatedHostManifest(host.hostId, {
    "environment.readNow": { major: 1, minor: 1 },
    "providers.setProfileEnabled": { major: 1, minor: 0 },
  });
  const state: Computer = {
    accounts: { work: true, home: true },
    holdsLists: false,
    environmentId: ENVIRONMENT_ID,
    lists: 0,
    usageAsked: [],
    heldLists: [],
    handOvers: [],
    client: spine.createRequester(host),
  };
  return state;
}

/** The service's side of an Undo: the Personal environment and its answer. */
function stubPersonalUndo(outcome: "saved" | "needs_grant" | "stale"): void {
  const signedInFetch = globalThis.fetch;
  vi.stubGlobal(
    "fetch",
    (input: string | URL | Request, init: RequestInit | undefined) => {
      const url = input instanceof Request ? input.url : String(input);
      if (new URL(url).pathname.endsWith("/api/environments")) {
        return Promise.resolve(
          Response.json({
            environments: [
              {
                environmentId: ENVIRONMENT_ID,
                ownerKind: "user",
                ownerId: "user-a",
                roomId: "room-personal",
                label: "Personal",
              },
            ],
          }),
        );
      }
      if (url.endsWith("/undo")) {
        if (outcome === "needs_grant") {
          return Promise.resolve(
            Response.json(
              { code: "executable_write_needs_grant" },
              { status: 403 },
            ),
          );
        }
        if (outcome === "stale") {
          return Promise.resolve(
            Response.json(
              { code: "superseded", current: null },
              { status: 409 },
            ),
          );
        }
        return Promise.resolve(
          Response.json({
            item: {
              kind: "variable",
              key: "KEY",
              os: null,
              value: { value: "v" },
              revision: 2,
              updatedAt: 1,
              writtenBy: { source: "user", hostId: null, hostName: null },
            },
          }),
        );
      }
      return signedInFetch(input, init);
    },
  );
}

type Surface = "Providers page" | "usage popover";

/** The chosen computer's surface, signed in, once it draws both accounts. */
async function open(surface: Surface): Promise<Harness> {
  const signIn = await createRealSignInBinding();
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const a = computer(queryClient, HOST_A);
  const b = computer(queryClient, HOST_B);
  const writes: Write[] = [];
  const serviceAnswers: Array<Held<ProfileRecordEnablementResult>> = [];
  const enablement = vi
    .spyOn(signIn.auth, "setProfileRecordEnabled")
    .mockImplementation((_target, _harnessId, change) => {
      writes.push({ profileId: change.profileId, enabled: change.enabled });
      return hold(serviceAnswers);
    });
  const renames: Array<Held<ProfileRecordNameResult>> = [];
  const colors: Array<Held<ProfileRecordEnablementResult>> = [];
  const removals: Array<Held<ProfileRecordActionResult>> = [];
  const signOuts: Array<Held<ProfileRecordActionResult>> = [];
  vi.spyOn(signIn.auth, "nameProfileRecord").mockImplementation(() =>
    hold(renames),
  );
  const recolor = vi
    .spyOn(signIn.auth, "setProfileRecordColor")
    .mockImplementation(() => hold(colors));
  vi.spyOn(signIn.auth, "removeProfileRecord").mockImplementation(() =>
    hold(removals),
  );
  vi.spyOn(signIn.auth, "signOutProfileRecord").mockImplementation(() =>
    hold(signOuts),
  );
  const page = (shown: Computer, on: Surface) => {
    const host = shown === a ? HOST_A : HOST_B;
    const option = hostScopeOptionFixture({
      hostId: host.hostId,
      name: host.label,
    });
    const scope = hostScopeFixture({
      status: "ready",
      hostId: host.hostId,
      host: option,
      client: shown.client,
    });
    surroundings.scope = scope;
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "local", hostId: host.hostId, hostName: host.label },
    });
    const binding: HostRuntimeBinding<HostRpcRegistry> = {
      ...signIn.binding,
      hostClient: shown.client,
      hostId: host.hostId,
    };
    return (
      <RecordCommits>
        <RunnerHostProvider runnerHost={signIn.runnerHost}>
          <QueryClientProvider client={queryClient}>
            <HostRuntimeContext.Provider value={binding}>
              <TooltipProvider>
                {on === "usage popover" ? (
                  <Popover open>
                    <PopoverTrigger>Open usage</PopoverTrigger>
                    <RateLimitPopover
                      onClose={() => undefined}
                      profileSelection={{
                        shownProfiles: {},
                        lastProfileByHarness: {},
                      }}
                      scope={scope}
                      hasExplicitPick={false}
                      side="bottom"
                      align="end"
                    />
                  </Popover>
                ) : (
                  <PersonalPageContext.Provider
                    value={{
                      section: "providers",
                      pick: {
                        kind: "local",
                        hostId: host.hostId,
                        hostName: host.label,
                      },
                      state: {
                        kind: "ready",
                        status: environmentStatusFixture({}),
                      },
                      hostName: host.label,
                      hostId: host.hostId,
                      client: shown.client,
                      notices: NO_NOTICES,
                    }}
                  >
                    <ProvidersSettingsPanel />
                  </PersonalPageContext.Provider>
                )}
              </TooltipProvider>
            </HostRuntimeContext.Provider>
          </QueryClientProvider>
        </RunnerHostProvider>
      </RecordCommits>
    );
  };
  useProvidersFocusStore.setState({
    focusHarnessId: "claude",
    focusHostId: null,
    focusTargetHostId: null,
    focusProfileId: null,
    startSignIn: false,
    focusTab: "usage",
  });
  const view = render(page(a, surface));
  await showAccounts(surface);
  const beside = <T,>(hook: () => T): { readonly current: T } =>
    renderHook(hook, {
      wrapper: (props) => (
        <HostRuntimeContext.Provider
          value={{
            ...signIn.binding,
            hostClient: a.client,
            hostId: HOST_A.hostId,
          }}
        >
          <QueryClientProvider client={queryClient}>
            {props.children}
          </QueryClientProvider>
        </HostRuntimeContext.Provider>
      ),
    }).result;
  harness = {
    signIn,
    queryClient,
    a,
    b,
    enablement,
    recolor,
    writes,
    serviceAnswers,
    renames,
    colors,
    removals,
    signOuts,
    show: (shown, on) => view.rerender(page(shown, on)),
    beside,
    undo: async (outcome: "saved" | "needs_grant" | "stale") => {
      stubPersonalUndo(outcome);
      const pressedOn = beside(() => useEnvironmentUndoMutation());
      await waitFor(() => expect(queryClient.isFetching()).toBe(0));
      await act(async () => {
        void pressedOn.current.mutateAsync({
          noticeId: JSON.stringify([1, "variable", "KEY", null]),
        });
        await Promise.resolve();
      });
    },
  };
  return harness;
}

/**
 * The popover draws a switch on each account's card; the Providers page keeps
 * them in its profile menu.
 */
async function showAccounts(surface: Surface): Promise<void> {
  if (surface === "Providers page") {
    await userEvent
      .setup({ delay: null })
      .click(await screen.findByLabelText(/^Claude Code profile:/));
  }
  await screen.findAllByLabelText("Allow agents to use Work");
}

/** The account's switches: one, or the profile menu's and the open card's. */
function accountSwitches(label: "Work" | "Home"): HTMLElement[] {
  return screen.getAllByLabelText(`Allow agents to use ${label}`);
}

/** What every switch of the account shows, which they must agree on. */
function isOn(label: "Work" | "Home"): boolean {
  const shown = new Set(
    accountSwitches(label).map(
      (element) => element.getAttribute("aria-checked") === "true",
    ),
  );
  expect(shown.size).toBe(1);
  return shown.has(true);
}

function isUsable(label: "Work" | "Home"): boolean {
  return accountSwitches(label).every(
    (element) => !element.hasAttribute("disabled"),
  );
}

function press(label: "Work" | "Home"): void {
  fireEvent.click(accountSwitches(label)[0]);
}

/** The service takes the `index`th switch sent to it. */
async function serviceSaves(held: Harness, index: number): Promise<void> {
  await waitFor(() =>
    expect(held.serviceAnswers.length).toBeGreaterThan(index),
  );
  await act(async () => {
    held.serviceAnswers[index]?.answer({ kind: "ok" });
    await Promise.resolve();
  });
}

async function computerAnswers(
  on: Computer,
  index: number,
  applied: boolean,
): Promise<void> {
  await waitFor(() => expect(on.handOvers.length).toBeGreaterThan(index));
  await act(async () => {
    on.handOvers[index]?.answer({ applied });
    await Promise.resolve();
  });
}

/** Work switched off, saved at the service, the computer not yet answered. */
async function switchWorkOff(held: Harness): Promise<void> {
  press("Work");
  await serviceSaves(held, 0);
  await waitFor(() => expect(held.a.handOvers).toHaveLength(1));
}

/** The list asked for again, as any poll or invalidation does. */
async function readList(held: Harness): Promise<void> {
  const before = held.a.lists;
  await act(async () => {
    void held.queryClient.invalidateQueries();
    await Promise.resolve();
  });
  await waitFor(() => expect(held.a.lists).toBeGreaterThan(before));
  await waitFor(() => expect(held.queryClient.isFetching()).toBe(0));
}

function warned(): unknown[] {
  return vi.mocked(toast.warning).mock.calls.map((call) => call[0]);
}

/** The service answers one held request with `value`. */
async function answer<T>(held: Array<Held<T>>, value: T): Promise<void> {
  await waitFor(() => expect(held).toHaveLength(1));
  await act(async () => {
    held[0].answer(value);
    await Promise.resolve();
  });
}

const ACCEPTED = {
  kind: "ok",
  profileId: "work",
  harnessId: "claude",
  recordRevision: "2",
} as const;

/** Work's edit dialog, opened from the Providers page. */
async function openWorkDialog(): Promise<HTMLElement> {
  const user = userEvent.setup({ delay: null });
  await user.keyboard("{Escape}");
  await user.click(screen.getByText("Manage profile"));
  return screen.findByRole("dialog");
}

function profileMenuButton(label: string): HTMLElement | null {
  return screen.queryByLabelText(`Claude Code profile: ${label}`);
}

function workSwatch(): string | null {
  return (
    profileMenuButton("Work")
      ?.querySelector('[aria-hidden="true"][style]')
      ?.getAttribute("style") ?? null
  );
}

function pickColor(dialog: HTMLElement): void {
  fireEvent.click(
    within(dialog).getByRole("button", {
      name: `Use color ${PROVIDER_PROFILE_ACCENT_COLORS[2]}`,
    }),
  );
  fireEvent.click(within(dialog).getByRole("button", { name: "Save changes" }));
}

/** The provider's own Enabled switch, above its accounts. */
function providerSwitchIsUsable(): boolean {
  return !screen.getByLabelText("Enabled").hasAttribute("disabled");
}

/** The service's account records, taking each write with `status`. */
function serviceAnswersWritesWith(held: Harness, status: number): void {
  held.enablement.mockRestore();
  held.recolor.mockRestore();
  const signedInFetch = globalThis.fetch;
  vi.stubGlobal(
    "fetch",
    (input: string | URL | Request, init: RequestInit | undefined) => {
      const url = input instanceof Request ? input.url : String(input);
      if (!url.includes("/items")) return signedInFetch(input, init);
      if (init?.method === "PUT") {
        return Promise.resolve(Response.json({}, { status }));
      }
      return Promise.resolve(
        Response.json({
          items: [
            {
              kind: "managed_profile",
              key: "claude:work",
              value: { enabled: true },
              revision: 1,
            },
          ],
        }),
      );
    },
  );
}

function toastedErrors(): unknown[] {
  return vi.mocked(toast.error).mock.calls.map((call) => call[0]);
}

beforeEach(() => {
  resetNegotiatedManifests();
  vi.spyOn(toast, "warning");
  vi.spyOn(toast, "error");
});

afterEach(() => {
  cleanup();
  keptProviderSaves.store.setState([], true);
  keptVariableSaves.store.setState([], true);
  keptBrowserSaves.store.setState([], true);
  harness?.signIn.dispose();
  harness = null;
  surroundings.scope = null;
  useSettingsEnvironmentPickStore.setState({ pick: null });
  useProvidersFocusStore.setState({ focusHarnessId: null, focusTab: null });
  useRateLimitPopoverStore.setState({ activeTab: "overview" });
  useAuthStore.getState().setSignedOut();
  resetNegotiatedManifests();
  toast.dismiss();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("a saved account switch on one computer's own pages", () => {
  it.each(["Providers page", "usage popover"] as const)(
    "moves at the press on the %s and ends at the service's answer",
    async (surface) => {
      const held = await open(surface);

      press("Work");

      await waitFor(() => expect(isOn("Work")).toBe(false));
      expect(isUsable("Home")).toBe(true);
      await serviceSaves(held, 0);
      await waitFor(() => expect(held.a.handOvers).toHaveLength(1));
      await waitFor(() => expect(isUsable("Work")).toBe(true));
      expect(isOn("Work")).toBe(false);
      expect(isUsable("Home")).toBe(true);
    },
  );

  it("stays through a list read answered with the old value during the hand-over", async () => {
    const held = await open("Providers page");
    await switchWorkOff(held);

    await readList(held);

    expect(isOn("Work")).toBe(false);
  });

  it("follows the computer's list once a list begun after its answer has arrived", async () => {
    const held = await open("Providers page");
    await switchWorkOff(held);
    held.a.holdsLists = true;
    await act(async () => {
      void held.queryClient.invalidateQueries();
      await Promise.resolve();
    });
    await waitFor(() => expect(held.a.heldLists).toHaveLength(1));

    await computerAnswers(held.a, 0, true);
    // The list read the computer's answer asks for, beside the one already out.
    await waitFor(() => expect(held.a.heldLists).toHaveLength(2));
    await act(async () => {
      held.a.heldLists[0]?.answer(
        listOf({ work: true, home: true }, ENVIRONMENT_ID),
      );
      await Promise.resolve();
    });
    expect(isOn("Work")).toBe(false);

    // Another person has switched Work back on since.
    await act(async () => {
      held.a.heldLists[1]?.answer(
        listOf({ work: true, home: true }, ENVIRONMENT_ID),
      );
      await Promise.resolve();
    });

    await waitFor(() => expect(isOn("Work")).toBe(true));
    expect(warned()).toEqual([]);
  });

  it.each([
    {
      name: "did not apply it",
      end: (held: Harness) => computerAnswers(held.a, 0, false),
    },
    {
      name: "failed",
      end: async (held: Harness) => {
        await act(async () => {
          held.a.handOvers[0]?.fail();
          await Promise.resolve();
        });
      },
    },
    {
      name: "had not answered for 30 s",
      end: async () => {
        await act(() => vi.advanceTimersByTimeAsync(30_000));
      },
    },
  ])(
    "shows the computer's own value and says so once when it $name",
    async ({ end }) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const held = await open("Providers page");
      await switchWorkOff(held);
      const before = held.a.lists;
      expect(isOn("Work")).toBe(false);

      await end(held);

      await waitFor(() => expect(isOn("Work")).toBe(true));
      await waitFor(() => expect(warned()).toEqual([NOT_PICKED_UP]));
      expect(held.a.lists).toBeGreaterThan(before);
    },
  );

  it("says nothing when the list it then reads has the change after all", async () => {
    const held = await open("Providers page");
    await switchWorkOff(held);
    expect(isOn("Work")).toBe(false);
    held.a.accounts = { work: false, home: true };
    const before = held.a.lists;

    await computerAnswers(held.a, 0, false);

    await waitFor(() => expect(held.a.lists).toBeGreaterThan(before));
    await waitFor(() => expect(held.queryClient.isFetching()).toBe(0));
    expect(isOn("Work")).toBe(false);
    expect(warned()).toEqual([]);
  });

  it("sends one save at a time for two quick presses, and ends on the second", async () => {
    const held = await open("Providers page");

    press("Work");
    await waitFor(() => expect(isOn("Work")).toBe(false));
    press("Work");

    await waitFor(() => expect(isOn("Work")).toBe(true));
    expect(held.writes).toEqual([{ profileId: "work", enabled: false }]);
    await serviceSaves(held, 0);
    await serviceSaves(held, 1);
    expect(held.writes).toEqual([
      { profileId: "work", enabled: false },
      { profileId: "work", enabled: true },
    ]);
    expect(isOn("Work")).toBe(true);
  });

  it("settles both saves on the second one's hand-over, sent without waiting for the first", async () => {
    const held = await open("Providers page");
    press("Work");
    await waitFor(() => expect(isOn("Work")).toBe(false));
    press("Work");
    await serviceSaves(held, 0);
    await serviceSaves(held, 1);
    await waitFor(() => expect(held.a.handOvers).toHaveLength(2));
    const before = held.a.lists;

    await computerAnswers(held.a, 1, true);

    await waitFor(() => expect(held.a.lists).toBeGreaterThan(before));
    await waitFor(() => expect(held.queryClient.isFetching()).toBe(0));
    expect(isOn("Work")).toBe(true);
    // Neither save is drawn over the list any more.
    held.a.accounts = { work: false, home: true };
    await readList(held);
    await waitFor(() => expect(isOn("Work")).toBe(false));
    expect(warned()).toEqual([]);
  });

  it("stays when the read the computer's answer asks for is cancelled by another", async () => {
    const held = await open("Providers page");
    await switchWorkOff(held);
    held.a.holdsLists = true;
    await computerAnswers(held.a, 0, true);
    await waitFor(() => expect(held.a.heldLists).toHaveLength(1));

    // As the computer's own notice of a new revision does.
    await act(async () => {
      await held.queryClient.cancelQueries();
      void held.queryClient.invalidateQueries();
    });
    await waitFor(() => expect(held.a.heldLists).toHaveLength(2));

    expect(isOn("Work")).toBe(false);
    await act(async () => {
      held.a.heldLists[1]?.answer(
        listOf({ work: true, home: true }, ENVIRONMENT_ID),
      );
      await Promise.resolve();
    });
    await waitFor(() => expect(isOn("Work")).toBe(true));
  });

  it.each([
    {
      first: "hand-over answers that it was not applied",
      end: (held: Harness) => computerAnswers(held.a, 0, false),
    },
    {
      first: "30 s run out",
      end: async () => {
        await act(() => vi.advanceTimersByTimeAsync(10_000));
      },
    },
  ])(
    "keeps the second save's value after the first one's $first, and says one line",
    async ({ end }) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const held = await open("Providers page");
      await switchWorkOff(held);
      await act(() => vi.advanceTimersByTimeAsync(20_000));
      press("Work");
      await serviceSaves(held, 1);
      await waitFor(() => expect(held.a.handOvers).toHaveLength(2));
      // The computer has the first save and never gets the second.
      held.a.accounts = { work: false, home: true };

      await end(held);

      await waitFor(() => expect(held.queryClient.isFetching()).toBe(0));
      expect(isOn("Work")).toBe(true);
      expect(warned()).toEqual([]);
      await computerAnswers(held.a, 1, false);
      await waitFor(() => expect(isOn("Work")).toBe(false));
      await waitFor(() => expect(warned()).toEqual([NOT_PICKED_UP]));
    },
  );

  it("leaves the first saved value when the service refuses the second press", async () => {
    const held = await open("Providers page");
    await switchWorkOff(held);

    press("Work");
    await waitFor(() => expect(held.serviceAnswers).toHaveLength(2));
    await act(async () => {
      held.serviceAnswers[1]?.answer({ kind: "failed", mayHaveLanded: false });
      await Promise.resolve();
    });

    await waitFor(() => expect(toastedErrors()).toEqual([FAILED]));
    await waitFor(() => expect(isOn("Work")).toBe(false));
  });

  it("stays through a failed list read after the computer's answer, and ends at the next good one", async () => {
    const held = await open("usage popover");
    await switchWorkOff(held);
    held.a.holdsLists = true;
    await computerAnswers(held.a, 0, true);
    await waitFor(() => expect(held.a.heldLists).toHaveLength(1));

    await act(async () => {
      held.a.heldLists[0]?.fail();
      await Promise.resolve();
    });
    await waitFor(() => expect(held.queryClient.isFetching()).toBe(0));
    expect(isOn("Work")).toBe(false);

    held.a.holdsLists = false;
    await readList(held);
    await waitFor(() => expect(isOn("Work")).toBe(true));
    expect(warned()).toEqual([]);
  });

  it("stays while the app writes the list itself after the computer's answer, and ends at 30 s without a line", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const held = await open("Providers page");
    await switchWorkOff(held);
    held.a.holdsLists = true;
    await computerAnswers(held.a, 0, true);
    await waitFor(() => expect(held.a.heldLists).toHaveLength(1));

    // As a local profile's switch on the same page does.
    await act(() =>
      commitProvidersListPatch({
        queryClient: held.queryClient,
        hostId: HOST_A.hostId,
        update: (previous) => ({
          ...listOf({ work: true, home: false }, ENVIRONMENT_ID),
          native: previous.native,
        }),
      }),
    );
    await waitFor(() => expect(isOn("Home")).toBe(false));
    expect(isOn("Work")).toBe(false);
    const before = held.a.lists;

    await act(() => vi.advanceTimersByTimeAsync(30_000));

    await waitFor(() => expect(isOn("Work")).toBe(true));
    expect(held.a.lists).toBe(before + 1);
    expect(warned()).toEqual([]);
  });

  it("ends at its own computer's next good list read, whatever the app's active computer does", async () => {
    const held = await open("Providers page");
    act(() => held.show(held.b, "Providers page"));
    await waitFor(() => expect(held.b.lists).toBe(1));
    await showAccounts("Providers page");
    // The app's one client reaches the active computer by name.
    const named = held.b.client.createRequesterForHostId.bind(held.b.client);
    vi.spyOn(held.b.client, "createRequesterForHostId").mockImplementation(
      (hostId) => (hostId === HOST_A.hostId ? held.a.client : named(hostId)),
    );
    press("Work");
    await serviceSaves(held, 0);
    await waitFor(() => expect(held.b.handOvers).toHaveLength(1));
    await waitFor(() => expect(held.a.handOvers).toHaveLength(1));
    expect(isOn("Work")).toBe(false);

    await computerAnswers(held.b, 0, true);

    await waitFor(() => expect(isOn("Work")).toBe(true));
  });

  it("keeps a save made while a refresh was out, when the refresh answers from before it", async () => {
    const held = await open("Providers page");
    held.a.holdsLists = true;
    fireEvent.click(screen.getByLabelText("Refresh all providers"));
    await waitFor(() => expect(held.a.heldLists).toHaveLength(1));
    held.a.holdsLists = false;
    await switchWorkOff(held);

    await act(async () => {
      held.a.heldLists[0]?.answer(
        listOf({ work: true, home: true }, ENVIRONMENT_ID),
      );
      await Promise.resolve();
    });

    await waitFor(() => expect(held.queryClient.isMutating()).toBe(0));
    expect(isOn("Work")).toBe(false);
  });

  it("goes to the computer it was pressed on when the popover has moved to another", async () => {
    const held = await open("usage popover");
    held.b.accounts = { work: false, home: true };
    held.b.environmentId = "env-other";
    // Seen before, so the popover moves to it without drawing a loading state.
    act(() => held.show(held.b, "usage popover"));
    await waitFor(() => expect(isOn("Work")).toBe(false));
    act(() => held.show(held.a, "usage popover"));
    await waitFor(() => expect(isOn("Work")).toBe(true));
    press("Work");
    await waitFor(() => expect(isOn("Work")).toBe(false));
    press("Work");
    await waitFor(() => expect(isOn("Work")).toBe(true));

    act(() => held.show(held.b, "usage popover"));
    expect(isOn("Work")).toBe(false);

    await serviceSaves(held, 0);
    await serviceSaves(held, 1);

    await waitFor(() => expect(held.a.handOvers).toHaveLength(2));
    expect(held.enablement.mock.calls[1]?.[0].environmentId).toBe(
      ENVIRONMENT_ID,
    );
    expect(held.b.handOvers).toEqual([]);
    expect(isOn("Work")).toBe(false);
  });

  it("returns the row at once when the service refuses, and hands nothing over", async () => {
    const held = await open("Providers page");

    press("Work");
    await waitFor(() => expect(isOn("Work")).toBe(false));
    await act(async () => {
      held.serviceAnswers[0]?.answer({ kind: "failed", mayHaveLanded: false });
      await Promise.resolve();
    });

    await waitFor(() => expect(isOn("Work")).toBe(true));
    await waitFor(() =>
      expect(vi.mocked(toast.error).mock.calls.map((call) => call[0])).toEqual([
        FAILED,
      ]),
    );
    expect(held.a.handOvers).toEqual([]);
  });

  it("is not drawn on another computer", async () => {
    const held = await open("Providers page");
    await switchWorkOff(held);
    expect(isOn("Work")).toBe(false);

    act(() => held.show(held.b, "Providers page"));

    await waitFor(() => expect(held.b.lists).toBe(1));
    await showAccounts("Providers page");
    await waitFor(() => expect(isOn("Work")).toBe(true));
    act(() => held.show(held.a, "Providers page"));
    await showAccounts("Providers page");
    await waitFor(() => expect(isOn("Work")).toBe(false));
  });

  it("is not drawn for another account", async () => {
    const held = await open("Providers page");
    await switchWorkOff(held);
    expect(isOn("Work")).toBe(false);

    await act(() => held.signIn.switchTo("user-b"));

    await waitFor(() => expect(isOn("Work")).toBe(true));
  });

  it("shows a second person the computer's value, and saves their press, while the first one's save is out", async () => {
    const held = await open("Providers page");
    press("Work");
    await waitFor(() => expect(isOn("Work")).toBe(false));

    await act(() => held.signIn.switchTo("user-b"));
    await waitFor(() => expect(isOn("Work")).toBe(true));
    press("Work");

    await waitFor(() => expect(held.writes).toHaveLength(2));
    expect(held.writes[1]).toEqual({ profileId: "work", enabled: false });
    await serviceSaves(held, 1);
    await serviceSaves(held, 0);
    expect(isOn("Work")).toBe(false);
    expect(vi.mocked(toast.error)).not.toHaveBeenCalled();
    expect(warned()).toEqual([]);
  });

  it("gives way to what the computer answers when the person refreshes", async () => {
    const held = await open("Providers page");
    await switchWorkOff(held);
    expect(isOn("Work")).toBe(false);

    fireEvent.click(screen.getByLabelText("Refresh all providers"));

    await waitFor(() => expect(isOn("Work")).toBe(true));
    expect(warned()).toEqual([]);
  });

  it("gives way to what the computer answers after an Undo on the Personal page", async () => {
    const held = await open("Providers page");
    await switchWorkOff(held);
    press("Home");
    await serviceSaves(held, 1);
    await waitFor(() => expect(held.a.handOvers).toHaveLength(2));
    expect([isOn("Work"), isOn("Home")]).toEqual([false, false]);

    await held.undo("saved");

    await waitFor(() => expect(isOn("Work")).toBe(true));
    await waitFor(() => expect(isOn("Home")).toBe(true));
  });

  it.each(["needs_grant", "stale"] as const)(
    "keeps a computer's saved value when Personal undo answers %s",
    async (outcome) => {
      const held = await open("Providers page");
      await switchWorkOff(held);
      expect(isOn("Work")).toBe(false);

      await held.undo(outcome);
      await waitFor(() => expect(held.queryClient.isMutating()).toBe(0));

      expect(held.a.handOvers).toHaveLength(1);
      expect(isOn("Work")).toBe(false);
    },
  );

  it("keeps another environment's saved value and its timeout notice after Personal undo", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const held = await open("Providers page");
    held.b.environmentId = "env-other-team";
    held.show(held.b, "Providers page");
    await waitFor(() => expect(held.b.lists).toBeGreaterThan(0));
    press("Work");
    await serviceSaves(held, 0);
    await waitFor(() => expect(held.b.handOvers).toHaveLength(1));
    expect(isOn("Work")).toBe(false);

    await held.undo("saved");
    await computerAnswers(held.a, 0, true);
    await waitFor(() => expect(held.queryClient.isMutating()).toBe(0));

    expect(isOn("Work")).toBe(false);
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    await waitFor(() => expect(isOn("Work")).toBe(true));
    await waitFor(() =>
      expect(warned()).toEqual([
        "Saved. Old laptop hasn't picked up the change yet.",
      ]),
    );
  });

  it("reports a hung computer at 30 s without waiting for its stalled list reread", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const held = await open("Providers page");
    await switchWorkOff(held);
    held.a.holdsLists = true;
    expect(isOn("Work")).toBe(false);

    await act(() => vi.advanceTimersByTimeAsync(30_000));

    await waitFor(() => expect(isOn("Work")).toBe(true));
    await waitFor(() => expect(warned()).toEqual([NOT_PICKED_UP]));
    expect(held.a.heldLists.length).toBeGreaterThan(0);
  });

  it("keeps a queued switch's pending state on the computer it was pressed on after moving to another", async () => {
    const held = await open("usage popover");
    // Both computers already have cached lists, so moving between them keeps the block mounted.
    held.show(held.b, "usage popover");
    await waitFor(() => expect(held.b.lists).toBeGreaterThan(0));
    held.show(held.a, "usage popover");
    await screen.findAllByLabelText("Allow agents to use Work");
    const pendingOnA = held.beside(() => {
      // Keep Computer A's providers query active while the popover shows B so
      // press 1's hand-over clears its kept save and only press 2 stays in flight.
      useProvidersListForClient(held.a.client, {
        enabled: true,
        subscribed: true,
      });
      return useProviderProfileEnablementPending(held.a.client, "claude-code");
    });
    const pendingOnB = held.beside(() =>
      useProviderProfileEnablementPending(held.b.client, "claude-code"),
    );

    press("Work");
    await waitFor(() => expect(held.serviceAnswers).toHaveLength(1));
    press("Work");

    held.show(held.b, "usage popover");
    await waitFor(() => expect(held.queryClient.isFetching()).toBe(0));

    await serviceSaves(held, 0);
    await waitFor(() => expect(held.serviceAnswers).toHaveLength(2));
    // Settle press 1's hand-over so Computer A no longer has a kept save:
    // pendingOnA must stay true from press 2's in-flight switch alone.
    await computerAnswers(held.a, 0, true);
    await waitFor(() => expect(keptProviderSaves.store.getState()).toEqual([]));

    expect(pendingOnA.current("work")).toBe(true);
    expect(pendingOnB.current("work")).toBe(false);

    await serviceSaves(held, 1);
    await waitFor(() => expect(held.a.handOvers).toHaveLength(2));
    expect(held.writes).toEqual([
      { profileId: "work", enabled: false },
      { profileId: "work", enabled: true },
    ]);
  });

  it("suppresses the 30 s notice on a stalled reread when an arrived list already has the save", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const held = await open("Providers page");
    await switchWorkOff(held);
    held.a.accounts = { work: false, home: true };
    await readList(held);
    held.a.holdsLists = true;

    await act(() => vi.advanceTimersByTimeAsync(30_000));
    await waitFor(() => expect(keptProviderSaves.store.getState()).toEqual([]));

    expect(isOn("Work")).toBe(false);
    expect(warned()).toEqual([]);
  });
});

describe("what still waits for the computer after a save on its page", () => {
  it.each([true, false])(
    "keeps Send and the provider's switch closed until the computer has an account switched to %s in Settings",
    async (to) => {
      const held = await open("Providers page");
      held.a.accounts = { work: !to, home: true };
      await readList(held);
      const gate = held.beside(() =>
        useProfileEligibilityGate(held.a.client, "claude", "work", true),
      );
      await waitFor(() => expect(gate.current.disabled).toBe(to));

      press("Work");
      await serviceSaves(held, 0);
      await waitFor(() => expect(held.a.handOvers).toHaveLength(1));
      await waitFor(() => expect(held.queryClient.isMutating()).toBe(0));

      expect(isOn("Work")).toBe(to);
      expect(gate.current.disabled).toBe(true);
      expect(gate.current.enablePending).toBe(true);
      act(() => gate.current.enableProfile());
      expect(held.writes).toHaveLength(1);
      expect(providerSwitchIsUsable()).toBe(false);
      // The account chooser draws this list: the computer's own.
      expect(
        gate.current.providersList?.providers[0]?.profiles[0]?.enabled,
      ).toBe(!to);

      held.a.accounts = { work: to, home: true };
      await computerAnswers(held.a, 0, true);

      await waitFor(() => expect(gate.current.enablePending).toBe(false));
      expect(gate.current.disabled).toBe(!to);
      expect(providerSwitchIsUsable()).toBe(true);
    },
  );

  it("guard: keeps the composer's own Enable profile pending until the computer has it", async () => {
    const held = await open("Providers page");
    held.a.accounts = { work: false, home: true };
    await readList(held);
    const gate = held.beside(() =>
      useProfileEligibilityGate(held.a.client, "claude", "work", true),
    );
    await waitFor(() => expect(gate.current.disabled).toBe(true));

    act(() => gate.current.enableProfile());
    await serviceSaves(held, 0);
    await waitFor(() => expect(held.a.handOvers).toHaveLength(1));
    expect(gate.current.enablePending).toBe(true);
    held.a.accounts = { work: true, home: true };
    await computerAnswers(held.a, 0, true);

    await waitFor(() => expect(gate.current.disabled).toBe(false));
  });

  it("guard: keeps a sign-out open until the computer has it", async () => {
    const held = await open("Providers page");
    const dialog = await openWorkDialog();
    fireEvent.click(within(dialog).getByRole("button", { name: "Sign out" }));
    const confirmation = await screen.findByRole("dialog", {
      name: /Sign out of Work/,
    });
    fireEvent.click(
      within(confirmation).getByRole("button", { name: "Sign out" }),
    );

    await answer(held.signOuts, ACCEPTED);
    await waitFor(() => expect(held.a.handOvers).toHaveLength(1));

    expect(held.queryClient.isMutating()).toBe(1);
    await computerAnswers(held.a, 0, true);
    await waitFor(() => expect(held.queryClient.isMutating()).toBe(0));
  });
});

describe("an account edited from one computer's Providers page", () => {
  it("closes the dialog at the service's answer and shows the new name", async () => {
    const held = await open("Providers page");
    const dialog = await openWorkDialog();
    fireEvent.change(
      within(dialog).getByRole("textbox", { name: "Profile name" }),
      { target: { value: "Renamed" } },
    );
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Save changes" }),
    );

    await answer(held.renames, { ...ACCEPTED, name: "Renamed" });
    await waitFor(() => expect(held.a.handOvers).toHaveLength(1));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(profileMenuButton("Renamed")).not.toBeNull();
  });

  it("removes an account renamed a moment before, with neither save on the computer", async () => {
    const held = await open("Providers page");
    const dialog = await openWorkDialog();
    fireEvent.change(
      within(dialog).getByRole("textbox", { name: "Profile name" }),
      { target: { value: "Renamed" } },
    );
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Save changes" }),
    );
    await answer(held.renames, { ...ACCEPTED, name: "Renamed" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    const again = await openWorkDialog();
    fireEvent.click(
      within(again).getByRole("button", { name: "Remove profile" }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Remove" }));
    await answer(held.removals, ACCEPTED);

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(profileMenuButton("Renamed")).toBeNull();
    expect(profileMenuButton("Work")).toBeNull();
    expect(profileMenuButton("Home")).not.toBeNull();
  });

  it("closes the dialog at the service's answer and shows the new colour", async () => {
    const held = await open("Providers page");
    const dialog = await openWorkDialog();
    const before = workSwatch();
    pickColor(dialog);

    await answer(held.colors, { kind: "ok" });
    await waitFor(() => expect(held.a.handOvers).toHaveLength(1));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(workSwatch()).not.toBe(before);
  });

  it("drops a removed account at the service's answer, on the page and in usage, and reads the other lists once the computer has it", async () => {
    const held = await open("Providers page");
    let harnessReads = 0;
    held.beside(() =>
      useQuery(
        queryOptions({
          queryKey: hostQueryKeys.method<
            HostRpcRegistry,
            "agent.gui.listHarnesses"
          >(HOST_A.hostId, "agent.gui.listHarnesses", {}),
          queryFn: () => {
            harnessReads += 1;
            return harnessReads;
          },
        }),
      ),
    );
    await waitFor(() => expect(harnessReads).toBe(1));
    const dialog = await openWorkDialog();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Remove profile" }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Remove" }));

    await answer(held.removals, ACCEPTED);
    await waitFor(() => expect(held.a.handOvers).toHaveLength(1));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(profileMenuButton("Work")).toBeNull();
    expect(profileMenuButton("Home")).not.toBeNull();
    expect(harnessReads).toBe(1);
    act(() => held.show(held.a, "usage popover"));
    await screen.findByLabelText("Allow agents to use Home");
    expect(screen.queryByLabelText("Allow agents to use Work")).toBeNull();

    held.a.accounts = { work: false, home: true };
    await computerAnswers(held.a, 0, true);
    await waitFor(() => expect(harnessReads).toBe(2));
  });

  it.each([
    {
      status: 500,
      said: "Couldn't confirm this change was saved.",
      reads: 1,
    },
    { status: 422, said: FAILED, reads: 0 },
  ])(
    "says whether an account switch answered with $status may have been saved, and reads the list $reads times",
    async ({ status, said, reads }) => {
      const held = await open("Providers page");
      serviceAnswersWritesWith(held, status);
      const before = held.a.lists;

      press("Work");

      await waitFor(() => expect(toastedErrors()).toEqual([said]));
      await waitFor(() => expect(held.queryClient.isFetching()).toBe(0));
      expect(held.a.lists).toBe(before + reads);
    },
  );

  it.each([
    { status: 500, said: "Couldn't confirm this change was saved." },
    { status: 422, said: "Couldn't recolor profile." },
  ])(
    "says whether an account colour answered with $status may have been saved",
    async ({ status, said }) => {
      const held = await open("Providers page");
      serviceAnswersWritesWith(held, status);
      const dialog = await openWorkDialog();

      pickColor(dialog);

      expect(await within(dialog).findByText(said)).toBeTruthy();
    },
  );

  it("guard: says a computer too old for the call needs an update", async () => {
    const held = await open("Providers page");
    held.a.environmentId = undefined;
    await readList(held);

    press("Work");

    await waitFor(() =>
      expect(toastedErrors()).toEqual([HOST_UNSUPPORTED_MESSAGE]),
    );
  });
});

describe("usage of an account switched on from the popover", () => {
  it("is not asked for until the computer's own list has the account on", async () => {
    const held = await open("Providers page");
    held.a.accounts = { work: false, home: true };
    await readList(held);
    // The popover opens with nothing read about either account's usage.
    held.queryClient.removeQueries({
      queryKey: hostQueryKeys.methodScope(
        HOST_A.hostId,
        "host.getRateLimitUsage",
      ),
    });
    held.a.usageAsked.length = 0;
    act(() => held.show(held.a, "usage popover"));
    await screen.findByLabelText("Allow agents to use Home");
    await waitFor(() => expect(held.a.usageAsked).toContain("home"));
    expect(isOn("Work")).toBe(false);

    press("Work");
    await serviceSaves(held, 0);
    await waitFor(() => expect(held.a.handOvers).toHaveLength(1));
    await readList(held);
    expect(isOn("Work")).toBe(true);
    expect(held.a.usageAsked).not.toContain("work");

    held.a.accounts = { work: true, home: true };
    await computerAnswers(held.a, 0, true);
    await waitFor(() => expect(held.a.usageAsked).toContain("work"));
  });
});

/** The page's computer takes what it was handed, and lists `listed` from then on. */
async function computerCatchesUp(
  held: Harness,
  listed: ProvidersListResponse,
): Promise<void> {
  await waitFor(() => expect(held.a.handOvers.length).toBeGreaterThan(0));
  held.a.holdsLists = true;
  held.a.handOvers.forEach((handOver) => handOver.answer({ applied: true }));
  await waitFor(() => expect(held.a.heldLists.length).toBeGreaterThan(0));
  held.a.heldLists.forEach((list) => list.answer(listed));
  await waitFor(() => expect(keptProviderSaves.store.getState()).toEqual([]));
  await waitFor(() => expect(held.queryClient.isFetching()).toBe(0));
}

/** The list once the computer has a change to Work: null when it is removed. */
function listedWithWork(
  change: (
    work: ProvidersListResponse["providers"][number]["profiles"][number],
  ) => ProvidersListResponse["providers"][number]["profiles"][number] | null,
): ProvidersListResponse {
  const list = listOf({ work: true, home: true }, ENVIRONMENT_ID);
  return {
    ...list,
    providers: list.providers.map((provider) => ({
      ...provider,
      profiles: provider.profiles.flatMap((profile) => {
        if (profile.profileId !== "work") return [profile];
        const changed = change(profile);
        return changed === null ? [] : [changed];
      }),
    })),
  };
}

/** What the account's switches show: one value while they agree. */
function switchValue(label: "Work" | "Home"): string {
  const shown = document.querySelectorAll(
    `[aria-label="Allow agents to use ${label}"]`,
  );
  return [
    ...new Set(
      Array.from(shown, (element) => element.getAttribute("aria-checked")),
    ),
  ].join("/");
}

/** "dialog" while one is open, then what the page behind it shows. */
function behindDialog(read: () => string): () => string {
  return () =>
    document.querySelector('[role="dialog"]') === null ? read() : "dialog";
}

/** Every control's name that says one of the accounts `names`. */
function accountNames(names: RegExp): string {
  const labels = Array.from(
    document.querySelectorAll("[aria-label]"),
    (element) => element.getAttribute("aria-label") ?? "",
  );
  return [...new Set(labels.filter((label) => names.test(label)))].join(", ");
}

describe("every value a row draws, from the press until the computer lists it", () => {
  it.each([
    { surface: "Providers page", to: false },
    { surface: "Providers page", to: true },
    { surface: "usage popover", to: false },
    { surface: "usage popover", to: true },
  ] as const)(
    "an account switched to $to on the $surface",
    async ({ surface, to }) => {
      const held = await open(surface);
      held.a.accounts = { work: !to, home: true };
      await readList(held);
      const drawn = drawnFromNow(() => switchValue("Work"));

      press("Work");
      await waitFor(() => expect(held.serviceAnswers).toHaveLength(1));
      held.serviceAnswers[0]?.answer({ kind: "ok" });
      await waitFor(() => expect(held.a.handOvers).toHaveLength(1));
      held.a.accounts = { work: to, home: true };
      await computerCatchesUp(held, listOf(held.a.accounts, ENVIRONMENT_ID));

      expect(drawn).toEqual([String(!to), String(to)]);
    },
  );

  it("an account renamed", async () => {
    const held = await open("Providers page");
    const dialog = await openWorkDialog();
    fireEvent.change(
      within(dialog).getByRole("textbox", { name: "Profile name" }),
      { target: { value: "Renamed" } },
    );
    const drawn = drawnFromNow(
      behindDialog(() => accountNames(/Work|Renamed/)),
    );

    fireEvent.click(
      within(dialog).getByRole("button", { name: "Save changes" }),
    );
    await waitFor(() => expect(held.renames).toHaveLength(1));
    held.renames[0]?.answer({ ...ACCEPTED, name: "Renamed" });
    await computerCatchesUp(
      held,
      listedWithWork((work) => ({ ...work, label: "Renamed" })),
    );

    expect(drawn).toEqual(["dialog", accountNames(/Renamed/)]);
    expect(accountNames(/Work/)).toBe("");
  });

  it("an account recoloured", async () => {
    const held = await open("Providers page");
    const before = workSwatch();
    const dialog = await openWorkDialog();
    const color = PROVIDER_PROFILE_ACCENT_COLORS[2];
    fireEvent.click(
      within(dialog).getByRole("button", { name: `Use color ${color}` }),
    );
    const drawn = drawnFromNow(behindDialog(() => String(workSwatch())));

    fireEvent.click(
      within(dialog).getByRole("button", { name: "Save changes" }),
    );
    await waitFor(() => expect(held.colors).toHaveLength(1));
    held.colors[0]?.answer({ kind: "ok" });
    await computerCatchesUp(
      held,
      listedWithWork((work) => ({ ...work, accentColor: color })),
    );

    expect(workSwatch()).not.toBe(before);
    expect(drawn).toEqual(["dialog", workSwatch()]);
  });

  it("an account removed", async () => {
    const held = await open("Providers page");
    const dialog = await openWorkDialog();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Remove profile" }),
    );
    const confirm = await screen.findByRole("button", { name: "Remove" });
    const drawn = drawnFromNow(behindDialog(() => accountNames(/Work|Home/)));

    fireEvent.click(confirm);
    await waitFor(() => expect(held.removals).toHaveLength(1));
    held.removals[0]?.answer(ACCEPTED);
    await computerCatchesUp(
      held,
      listedWithWork(() => null),
    );

    expect(drawn).toEqual(["dialog", accountNames(/Home/)]);
    expect(accountNames(/Work/)).toBe("");
  });

  it.each(["Providers page", "usage popover"] as const)(
    "an account switch the service refuses, on the %s",
    async (surface) => {
      const held = await open(surface);
      const drawn = drawnFromNow(() => switchValue("Work"));

      press("Work");
      await waitFor(() => expect(held.serviceAnswers).toHaveLength(1));
      held.serviceAnswers[0]?.answer({ kind: "failed", mayHaveLanded: false });
      await waitFor(() => expect(toastedErrors()).toEqual([FAILED]));
      await waitFor(() => expect(held.queryClient.isFetching()).toBe(0));
      await waitFor(() => expect(held.queryClient.isMutating()).toBe(0));

      expect(drawn).toEqual(["true", "false", "true"]);
    },
  );
});
