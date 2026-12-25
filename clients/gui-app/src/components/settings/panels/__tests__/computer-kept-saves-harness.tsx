import "../../../../../__tests__/test-browser-apis";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { expect, vi, type MockInstance } from "vitest";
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
  providersListResponseSchema,
  type ProvidersListResponse,
} from "@traycer/protocol/host/provider-schemas";
import { DEFAULT_PROVIDER_NATIVE_CAPABILITIES } from "@traycer/protocol/host/provider-native-schemas";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import type { AuthService } from "@/lib/auth/auth-service";
import { HostRuntimeContext } from "@/lib/host/runtime";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import {
  keptBrowserSaves,
  keptProviderSaves,
  keptVariableSaves,
} from "@/lib/environment/kept-saves";
import { RecordCommits } from "@/hooks/environment/__tests__/drawn-from-now";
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

export const ENVIRONMENT_ID = "env-kept";
export const NOT_PICKED_UP = "Saved. Dev box hasn't picked up the change yet.";
export const FAILED = "Couldn't update profile availability.";

const surroundings = {
  scope: null as HostScope | null,
};

export function getKeptSavesScope(): HostScope {
  if (surroundings.scope === null) throw new Error("no computer is chosen");
  return surroundings.scope;
}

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

export const HOST_A = entry("kept-host-a", "Dev box");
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

export function listOf(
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

export interface Held<T> {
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
export interface Computer {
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

export interface Harness {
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

export type Surface = "Providers page" | "usage popover";

/** The chosen computer's surface, signed in, once it draws both accounts. */
export async function open(surface: Surface): Promise<Harness> {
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
export async function showAccounts(surface: Surface): Promise<void> {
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
export function isOn(label: "Work" | "Home"): boolean {
  const shown = new Set(
    accountSwitches(label).map(
      (element) => element.getAttribute("aria-checked") === "true",
    ),
  );
  expect(shown.size).toBe(1);
  return shown.has(true);
}

export function isUsable(label: "Work" | "Home"): boolean {
  return accountSwitches(label).every(
    (element) => !element.hasAttribute("disabled"),
  );
}

export function press(label: "Work" | "Home"): void {
  fireEvent.click(accountSwitches(label)[0]);
}

/** The service takes the `index`th switch sent to it. */
export async function serviceSaves(
  held: Harness,
  index: number,
): Promise<void> {
  await waitFor(() =>
    expect(held.serviceAnswers.length).toBeGreaterThan(index),
  );
  await act(async () => {
    held.serviceAnswers[index]?.answer({ kind: "ok" });
    await Promise.resolve();
  });
}

export async function computerAnswers(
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
export async function switchWorkOff(held: Harness): Promise<void> {
  press("Work");
  await serviceSaves(held, 0);
  await waitFor(() => expect(held.a.handOvers).toHaveLength(1));
}

/** The list asked for again, as any poll or invalidation does. */
export async function readList(held: Harness): Promise<void> {
  const before = held.a.lists;
  await act(async () => {
    void held.queryClient.invalidateQueries();
    await Promise.resolve();
  });
  await waitFor(() => expect(held.a.lists).toBeGreaterThan(before));
  await waitFor(() => expect(held.queryClient.isFetching()).toBe(0));
}

export function warned(): unknown[] {
  return vi.mocked(toast.warning).mock.calls.map((call) => call[0]);
}

/** The service answers one held request with `value`. */
export async function answer<T>(held: Array<Held<T>>, value: T): Promise<void> {
  await waitFor(() => expect(held).toHaveLength(1));
  await act(async () => {
    held[0].answer(value);
    await Promise.resolve();
  });
}

export const ACCEPTED = {
  kind: "ok",
  profileId: "work",
  harnessId: "claude",
  recordRevision: "2",
} as const;

/** Work's edit dialog, opened from the Providers page. */
export async function openWorkDialog(): Promise<HTMLElement> {
  const user = userEvent.setup({ delay: null });
  await user.keyboard("{Escape}");
  await user.click(screen.getByText("Manage profile"));
  return screen.findByRole("dialog");
}

export function toastedErrors(): unknown[] {
  return vi.mocked(toast.error).mock.calls.map((call) => call[0]);
}

export function profileMenuButton(label: string): HTMLElement | null {
  return screen.queryByLabelText(`Claude Code profile: ${label}`);
}

export function workSwatch(): string | null {
  return (
    profileMenuButton("Work")
      ?.querySelector('[aria-hidden="true"][style]')
      ?.getAttribute("style") ?? null
  );
}

export function setupComputerKeptSaves(): void {
  resetNegotiatedManifests();
  vi.spyOn(toast, "warning");
  vi.spyOn(toast, "error");
}

export function teardownComputerKeptSaves(): void {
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
}
