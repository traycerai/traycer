// What a person gets after pressing a sandbox's Details: the root request
// host, the real Settings resolver and the real sandbox list query, over the
// account's cloud and the sandbox's own machine.
// First: registers the Settings shell's boundary mocks and its reset.
import {
  account,
  machine,
  mountAccount,
  renderSettings,
  SUBJECT_HOST as SANDBOX_HOST,
  TEAM,
} from "./account-hosts-fixture";
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { SandboxCapacityWait } from "@/components/hosts/sandbox-capacity-wait";
import { QueryObserver } from "@tanstack/react-query";
import { ListCheckReader } from "@traycer/protocol/common/list-check-reader";
import { SandboxPageRequestHost } from "@/components/hosts/sandbox-page-request-host";
import type { TeamPageHarness } from "@/components/settings/environment/__tests__/team-configuration-test-support";
import {
  deferred,
  PERSONAL_ENV,
  shownHostName,
  TEAM_ID,
} from "@/components/settings/personal/__tests__/local-pick-computer-away-support";
import { world } from "@/components/settings/personal/__tests__/local-pick-computer-away-mocks";
import { hostEnvironmentBindingQueryKey } from "@/hooks/environment/use-host-environment-bindings-query";
import { refusal } from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import {
  sandboxListQueryOptions,
  sandboxListReadBoundary,
  sandboxRowQueryOptions,
} from "@/hooks/sandboxes/use-sandbox-list-query";
import { useSandboxPatch } from "@/hooks/sandboxes/use-sandbox-patch-mutation";
import { redialHostForRetry } from "@/lib/host/session-connectivity";
import { hostQueryKeys } from "@/lib/query-keys";
import { sandboxHostEntry } from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import {
  RETURN_TO_SANDBOXES,
  clearSandboxPageRequest,
  requestSandboxPage,
  useSandboxPageRequestStore,
} from "@/stores/sandboxes/sandbox-page-request-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useHostsPageStore } from "@/stores/settings/hosts-page-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsSectionStore } from "@/stores/tabs/settings-section-store";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { systemTabModalApiFixture } from "@/stores/tabs/__tests__/system-tab-modal-api-fixture";

vi.mock("@/lib/host/session-connectivity", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/host/session-connectivity")>();
  return {
    ...actual,
    redialHostForRetry: vi.fn(actual.redialHostForRetry),
  };
});

const SANDBOX_ID = "sbx_1";
const SANDBOX_NAME = "build-box";
const LISTED = [{ hostId: SANDBOX_HOST, kind: "sandbox" as const }];
/** How often a sandbox that is still starting is looked up again. */
const STARTING_POLL_MS = 5_000;

const openSettings = vi.fn();
const settingsStandIn = systemTabModalApiFixture(openSettings);

beforeEach(() => {
  openSettings.mockReset();
  vi.mocked(redialHostForRetry).mockClear();
});

afterEach(() => {
  clearSandboxPageRequest();
  setSystemTabModalApi(null);
  useSettingsSectionStore.getState().setSection("general");
  vi.unstubAllGlobals();
});

function row(overrides: Partial<SandboxSummary>): SandboxSummary {
  return sandboxSummaryFixture({
    id: SANDBOX_ID,
    hostId: SANDBOX_HOST,
    displayName: SANDBOX_NAME,
    ...overrides,
  });
}

/** Lists the sandbox's host record among the account's hosts. */
function listSandboxHost(team: { id: string; name: string } | null): void {
  world.directory = [mockLocalHostEntry, sandboxHostEntry(SANDBOX_HOST, team)];
  world.options = null;
}

/** The app root's request host beside the real Settings. */
function renderWithSettings(harness: TeamPageHarness): void {
  renderSettings(harness, <SandboxPageRequestHost />);
}

/** The request host alone, over a Settings that records what it is asked. */
function renderAlone(harness: TeamPageHarness): void {
  setSystemTabModalApi(settingsStandIn);
  render(
    <harness.Wrapper>
      <SandboxPageRequestHost />
    </harness.Wrapper>,
  );
}

/** How often a configuration's hosts were asked for. */
function memberReads(harness: TeamPageHarness): number {
  return harness.paramsOf("environment.host.list").length;
}

/** How often the sandbox's own machine was asked where its settings live. */
function machineReads(harness: TeamPageHarness): number {
  return harness.messenger.calls.filter(
    ({ method, authority }) =>
      method === "environment.status" &&
      authority.endpoint.hostId === SANDBOX_HOST,
  ).length;
}

function dialog(): HTMLElement | null {
  return screen.queryByTestId("sandbox-page-dialog");
}

/** The open dialog once it is headed `title`. */
function findDialog(title: string): Promise<HTMLElement> {
  return screen.findByRole("dialog", { name: title }, { timeout: 5_000 });
}

/** Everything the dialog says from now on. */
function watchDialog(): () => string {
  const said: string[] = [];
  const observer = new MutationObserver(() => {
    said.push(dialog()?.textContent ?? "");
  });
  observer.observe(document.body, { childList: true, subtree: true });
  return () => {
    observer.disconnect();
    return said.join(" ");
  };
}

/** The request opened the sandbox's Overview in the stood-in Settings. */
async function opensSandboxOverview(): Promise<void> {
  await waitFor(() =>
    expect(openSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        section: "host",
        tab: "overview",
        hostId: SANDBOX_HOST,
      }),
    ),
  );
  await waitFor(() => expect(dialog()).toBeNull());
}

/** Settings ▸ Hosts shows the sandbox's Overview, and nothing covers it. */
async function showsSandboxOverview(name: string): Promise<void> {
  await waitFor(
    () => {
      expect(shownHostName()).toBe(name);
      expect(dialog()).toBeNull();
    },
    { timeout: 5_000 },
  );
  expect(useSettingsSectionStore.getState().section).toBe("host");
  expect(
    screen
      .getByTestId("host-overview-tab-overview")
      .getAttribute("aria-selected"),
  ).toBe("true");
  expect(useSandboxPageRequestStore.getState().request).toBeNull();
}

function expectReferenceCloseOnly(shown: HTMLElement): void {
  expect(within(shown).getByText(SANDBOX_ID)).not.toBeNull();
  expect(
    within(shown).getByRole("button", { name: "Copy the support reference" }),
  ).not.toBeNull();
  expect(within(shown).getByRole("button", { name: "Close" })).not.toBeNull();
  expect(within(shown).queryByRole("button", { name: "Try again" })).toBeNull();
}

describe("a sandbox's page, asked for by its id", () => {
  it("opens a personal sandbox's Overview and leaves no dialog", async () => {
    const harness = mountAccount();
    listSandboxHost(null);
    account.sandboxes = [row({})];
    account.personalMembers = LISTED;
    useHostsPageStore.getState().selectTab("updates");
    renderWithSettings(harness);

    act(() => requestSandboxPage(SANDBOX_ID, null));

    await showsSandboxOverview("Sandbox");
    expect(screen.queryByTestId("hosts-return-link")).toBeNull();
  });

  it("opens a team's sandbox from the Sandboxes page, moving Settings to the team with the way back", async () => {
    const harness = mountAccount();
    listSandboxHost(TEAM);
    account.sandboxes = [row({ environmentId: TEAM_ID })];
    account.binding = "team";
    account.teamMembers = LISTED;
    renderWithSettings(harness);

    act(() => requestSandboxPage(SANDBOX_ID, RETURN_TO_SANDBOXES));

    await showsSandboxOverview("Sandbox");
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: TEAM_ID,
    });
    expect(screen.getByTestId("hosts-return-link").textContent).toBe(
      "Sandboxes",
    );
  });

  it.each(["refuses", "never answers"])(
    "opens an awake sandbox's Overview when its machine %s",
    async (silence) => {
      const harness = mountAccount();
      listSandboxHost(null);
      account.sandboxes = [row({})];
      account.personalMembers = LISTED;
      if (silence === "refuses") machine.statusFails = true;
      else machine.holdStatus = deferred();
      renderWithSettings(harness);

      const said = watchDialog();
      act(() => requestSandboxPage(SANDBOX_ID, null));

      await showsSandboxOverview("Sandbox");
      expect(said()).not.toContain("Couldn't open");
    },
  );

  it.each([
    {
      awaited: "which configuration it belongs to",
      hold: () => (account.holdBinding = deferred()),
    },
    {
      awaited: "that configuration's hosts",
      hold: () => (account.holdMembers = deferred()),
    },
  ])(
    "stays on Opening when its machine refuses before the account says $awaited",
    async ({ hold }) => {
      const harness = mountAccount();
      listSandboxHost(null);
      account.sandboxes = [row({})];
      account.personalMembers = LISTED;
      machine.statusFails = true;
      const held = hold();
      renderAlone(harness);

      const said = watchDialog();
      act(() => requestSandboxPage(SANDBOX_ID, null));
      await waitFor(() =>
        expect(
          harness.queryClient.getQueryCache().findAll({
            queryKey: hostQueryKeys.methodScope(
              SANDBOX_HOST,
              "environment.status",
            ),
            predicate: (query) => query.state.status === "error",
          }),
        ).toHaveLength(1),
      );
      await findDialog("Opening this sandbox");

      held.resolve();
      await opensSandboxOverview();
      expect(said()).not.toContain("Couldn't open");
    },
  );

  it("opens a listed sandbox while the account's host lists cannot be read", async () => {
    const harness = mountAccount();
    world.listsFailed = true;
    account.sandboxes = [row({})];
    account.personalMembers = LISTED;
    renderWithSettings(harness);

    act(() => requestSandboxPage(SANDBOX_ID, null));

    await showsSandboxOverview(SANDBOX_NAME);
  });

  it.each([
    { state: "awake", its: "answers", silent: false },
    { state: "awake", its: "refuses", silent: true },
    { state: "creating", its: "refuses", silent: true },
  ] as const)(
    "opens a sandbox still $state from a list read before it joined, once that is read again, when its machine $its",
    async ({ state, silent }) => {
      const harness = mountAccount();
      listSandboxHost(null);
      account.sandboxes = [row({ state })];
      machine.statusFails = silent;
      renderWithSettings(harness);
      // Settings has read Personal's hosts, and the sandbox is not among them.
      await waitFor(() =>
        expect(harness.paramsOf("environment.host.list")).toContainEqual({
          environmentId: PERSONAL_ENV,
        }),
      );
      await screen.findByTestId("host-identity-card");
      account.personalMembers = LISTED;

      const said = watchDialog();
      act(() => requestSandboxPage(SANDBOX_ID, null));

      await showsSandboxOverview("Sandbox");
      expect(said()).not.toContain("Couldn't open");
    },
  );

  it.each([
    {
      from: "the create that just answered",
      created: true,
      its: "answers",
      silent: false,
    },
    {
      from: "a row that is still starting",
      created: false,
      its: "answers",
      silent: false,
    },
    {
      from: "a row that is still starting",
      created: false,
      its: "refuses",
      silent: true,
    },
  ])(
    "waits out a sandbox asked for from $from whose machine $its, and opens its page by itself once the team runs it",
    async ({ created, silent }) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const harness = mountAccount();
      machine.statusFails = silent;
      listSandboxHost(TEAM);
      const creating = row({ state: "creating", environmentId: TEAM_ID });
      const awake = row({ environmentId: TEAM_ID });
      // A create's answer can be older than the list, which has it awake.
      account.sandboxes = [created ? awake : creating];
      renderWithSettings(harness);

      const said = watchDialog();
      act(() =>
        requestSandboxPage(
          created ? { summary: creating, listBoundary: 0 } : SANDBOX_ID,
          null,
        ),
      );

      const shown = await findDialog("This sandbox is still starting");
      expect(shown.textContent).toContain(
        `Its page opens here by itself when ${SANDBOX_NAME} is ready.`,
      );
      // Awake, but in no configuration yet: the team runs it only once it has
      // joined, and until then the account answers Personal, which does not.
      account.sandboxes = [awake];
      await act(() => vi.advanceTimersByTimeAsync(STARTING_POLL_MS));
      await findDialog("This sandbox is still starting");

      account.binding = "team";
      account.teamMembers = LISTED;
      await act(() => vi.advanceTimersByTimeAsync(STARTING_POLL_MS));

      await showsSandboxOverview("Sandbox");
      expect(said()).not.toContain("Couldn't open");
    },
  );

  it.each([
    { its: "refuses", silent: true, joins: "personal" },
    { its: "answers", silent: false, joins: "team" },
  ] as const)(
    "stays on still starting through a failed read of the hosts it joins, and then opens by itself, when its machine $its",
    async ({ silent, joins }) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const harness = mountAccount();
      listSandboxHost(null);
      account.sandboxes = [row({ state: "creating" })];
      machine.statusFails = silent;
      renderAlone(harness);
      act(() => requestSandboxPage(SANDBOX_ID, null));
      await findDialog("This sandbox is still starting");
      await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));

      const said = watchDialog();
      account.binding = joins;
      account.membersFail = true;
      const reads = memberReads(harness);
      await act(() => vi.advanceTimersByTimeAsync(STARTING_POLL_MS));
      await waitFor(() => {
        expect(memberReads(harness)).toBeGreaterThan(reads);
        expect(harness.queryClient.isFetching()).toBe(0);
      });
      await findDialog("This sandbox is still starting");

      account.membersFail = false;
      account.personalMembers = LISTED;
      account.teamMembers = LISTED;
      await act(() => vi.advanceTimersByTimeAsync(STARTING_POLL_MS));

      await opensSandboxOverview();
      expect(said()).not.toContain("Couldn't open");
    },
  );

  it("stops saying still starting once the sandbox has failed and the hosts it joined cannot be read", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const harness = mountAccount();
    listSandboxHost(null);
    account.sandboxes = [row({ state: "creating" })];
    account.binding = "team";
    account.membersFail = true;
    renderAlone(harness);
    act(() => requestSandboxPage(SANDBOX_ID, null));
    await findDialog("This sandbox is still starting");

    account.sandboxes = [row({ state: "failed", failureCode: "boot-timeout" })];
    await act(() => vi.advanceTimersByTimeAsync(STARTING_POLL_MS));

    await findDialog("Couldn't open this sandbox");
  });

  it.each([
    {
      unread: "which configuration it belongs to",
      fail: () => (account.bindingFails = true),
      recover: () => (account.bindingFails = false),
      dialsMachine: false,
    },
    {
      unread: "that configuration's hosts",
      fail: () => (account.membersFail = true),
      recover: () => (account.membersFail = false),
      dialsMachine: false,
    },
    {
      unread: "the account's configurations",
      fail: () => (account.environmentsFail = true),
      recover: () => (account.environmentsFail = false),
      dialsMachine: false,
    },
    {
      unread: "its machine, and the account does not place it",
      fail: () => {
        machine.statusFails = true;
        account.personalMembers = [];
      },
      recover: () => (account.personalMembers = LISTED),
      dialsMachine: true,
    },
  ])(
    "says so when it cannot read $unread, and Try again opens the page",
    async ({ fail, recover, dialsMachine }) => {
      const harness = mountAccount();
      listSandboxHost(null);
      account.sandboxes = [row({})];
      account.personalMembers = LISTED;
      fail();
      renderAlone(harness);

      act(() => requestSandboxPage(SANDBOX_ID, null));
      const shown = await findDialog("Couldn't open this sandbox");
      expect(shown.textContent).toContain(
        "Check your connection, then try again.",
      );
      expect(openSettings).not.toHaveBeenCalled();

      recover();
      vi.mocked(redialHostForRetry).mockClear();
      fireEvent.click(within(shown).getByRole("button", { name: "Try again" }));
      await opensSandboxOverview();
      expect(
        vi
          .mocked(redialHostForRetry)
          .mock.calls.some(([hostId]) => hostId === SANDBOX_HOST),
      ).toBe(dialsMachine);
    },
  );

  it("says it couldn't open as soon as the account has answered, while the machine it asked again still hangs", async () => {
    const harness = mountAccount();
    listSandboxHost(null);
    account.sandboxes = [row({})];
    const firstRead = deferred();
    machine.holdStatus = firstRead;
    machine.statusFails = true;
    renderAlone(harness);
    act(() => requestSandboxPage(SANDBOX_ID, null));
    await waitFor(() => expect(machineReads(harness)).toBe(1));
    await findDialog("Opening this sandbox");

    machine.holdStatus = deferred();
    firstRead.resolve();

    await findDialog("Couldn't open this sandbox");
    expect(machineReads(harness)).toBe(2);
  });

  it("dials a machine that refuses at once only once more while the account is read again", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const harness = mountAccount();
    listSandboxHost(null);
    account.sandboxes = [row({})];
    machine.statusFails = true;
    renderWithSettings(harness);
    await screen.findByTestId("host-identity-card");
    account.personalMembers = LISTED;
    account.holdMembers = deferred();

    act(() => requestSandboxPage(SANDBOX_ID, null));

    await waitFor(() => expect(redialHostForRetry).toHaveBeenCalled());
    // Its refusals arrive meanwhile.
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(redialHostForRetry).toHaveBeenCalledTimes(1);
    account.holdMembers.resolve();
    await showsSandboxOverview("Sandbox");
  });

  it("reads the other configuration's hosts again when the account now names that one", async () => {
    const harness = mountAccount();
    listSandboxHost(null);
    account.sandboxes = [row({})];
    renderAlone(harness);
    // Both lists were read before the sandbox joined the team.
    for (const binding of ["team", "personal"] as const) {
      account.binding = binding;
      await harness.queryClient.refetchQueries({
        queryKey: hostEnvironmentBindingQueryKey(SANDBOX_HOST, "user-me"),
      });
      act(() => requestSandboxPage(SANDBOX_ID, null));
      const shown = await findDialog("Couldn't open this sandbox");
      fireEvent.click(within(shown).getByRole("button", { name: "Close" }));
    }
    account.binding = "team";
    account.teamMembers = LISTED;

    act(() => requestSandboxPage(SANDBOX_ID, null));

    await opensSandboxOverview();
  });

  it("does not go back to Opening when the hosts of the configuration it left answer last", async () => {
    const harness = mountAccount();
    listSandboxHost(null);
    account.sandboxes = [row({})];
    renderAlone(harness);
    act(() => requestSandboxPage(SANDBOX_ID, null));
    const first = await findDialog("Couldn't open this sandbox");
    fireEvent.click(within(first).getByRole("button", { name: "Close" }));
    const readBefore = memberReads(harness);
    account.binding = "team";
    const personalHosts = deferred();
    account.holdMembers = personalHosts;
    account.holdBinding = deferred();

    act(() => requestSandboxPage(SANDBOX_ID, null));
    await waitFor(() =>
      expect(memberReads(harness)).toBeGreaterThan(readBefore),
    );
    account.holdMembers = null;
    account.holdBinding.resolve();
    await findDialog("Couldn't open this sandbox");
    await act(async () => {
      personalHosts.resolve();
      await personalHosts.promise;
    });
    await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));

    expect(dialog()?.textContent).toContain("Couldn't open this sandbox");
  });

  it("keeps Try again, waiting, from its press until the account has answered", async () => {
    const harness = mountAccount();
    listSandboxHost(null);
    account.sandboxes = [row({})];
    renderAlone(harness);
    act(() => requestSandboxPage(SANDBOX_ID, null));
    const shown = await findDialog("Couldn't open this sandbox");

    account.personalMembers = LISTED;
    account.holdMembers = deferred();
    const tryAgain = within(shown).getByRole("button", { name: "Try again" });
    const said = watchDialog();
    fireEvent.click(tryAgain);

    await waitFor(() => expect(tryAgain.hasAttribute("disabled")).toBe(true));
    expect(dialog()?.textContent).toContain("Couldn't open this sandbox");
    account.holdMembers.resolve();
    await opensSandboxOverview();
    expect(said()).not.toContain("Opening this sandbox");
  });

  it("opens nothing on what the account answered before the request once it cannot be asked again", async () => {
    const harness = mountAccount();
    listSandboxHost(null);
    account.sandboxes = [row({})];
    account.personalMembers = LISTED;
    machine.holdStatus = deferred();
    renderAlone(harness);
    act(() => requestSandboxPage(SANDBOX_ID, null));
    await opensSandboxOverview();
    openSettings.mockReset();

    account.membersFail = true;
    act(() => requestSandboxPage(SANDBOX_ID, null));

    await findDialog("Couldn't open this sandbox");
    expect(openSettings).not.toHaveBeenCalled();
    // Its machine's own answer needs no newer one.
    machine.holdStatus.resolve();
    await opensSandboxOverview();
  });

  it("says so when the sandbox list cannot be read, and Try again recovers", async () => {
    const harness = mountAccount();
    listSandboxHost(null);
    account.sandboxes = null;
    account.personalMembers = LISTED;
    renderAlone(harness);

    act(() => requestSandboxPage(SANDBOX_ID, null));
    const shown = await findDialog("Couldn't open this sandbox");
    expect(openSettings).not.toHaveBeenCalled();

    account.sandboxes = [row({})];
    const reads = vi.spyOn(harness.auth, "listSandboxes");
    fireEvent.click(within(shown).getByRole("button", { name: "Try again" }));

    await opensSandboxOverview();
    expect(reads).toHaveBeenCalledWith("sandbox-page:user-action");
  });

  it("gives up on the first list that cannot be read, without asking for another", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const harness = mountAccount();
    const listSandboxes = vi.spyOn(harness.auth, "listSandboxes");
    listSandboxes.mockImplementation(
      () =>
        new Promise((resolve) => {
          setTimeout(() => resolve(refusal(503, "unavailable")), 3_000);
        }),
    );
    renderAlone(harness);

    act(() => requestSandboxPage(SANDBOX_ID, null));
    await act(() => vi.advanceTimersByTimeAsync(2_900));
    await findDialog("Opening this sandbox");
    await act(() => vi.advanceTimersByTimeAsync(200));

    expect(dialog()?.textContent).toContain("Couldn't open this sandbox");
    await act(() => vi.advanceTimersByTimeAsync(2 * STARTING_POLL_MS));
    expect(listSandboxes).toHaveBeenCalledTimes(1);
  });

  it("asks for the list again when the last read before the request failed", async () => {
    const harness = mountAccount();
    listSandboxHost(null);
    account.personalMembers = LISTED;
    const list = sandboxListQueryOptions(harness.auth, "user-me", true);
    await harness.queryClient.fetchQuery(list);
    account.sandboxes = null;
    await harness.queryClient.refetchQueries({ queryKey: list.queryKey });
    account.sandboxes = [row({})];
    renderAlone(harness);

    const said = watchDialog();
    act(() => requestSandboxPage(SANDBOX_ID, null));

    await opensSandboxOverview();
    expect(said()).not.toContain("Couldn't open");
  });

  async function rotatingList(sandbox: SandboxSummary | null, change: string) {
    const harness = mountAccount();
    const { auth, queryClient } = harness;
    if (change === "pending send")
      account.sandboxes = [row({ state: "suspended" })];
    const list = sandboxListQueryOptions(auth, "user-me", true);
    const replacement = Promise.withResolvers<void>();
    const started = deferred();
    let stop: (() => void) | undefined;
    if (change === "first read") {
      account.holdSandboxList = deferred();
      stop = new QueryObserver(queryClient, list).subscribe(() => undefined);
    } else await queryClient.fetchQuery(list);
    const serverBaseUrl = "https://server.test";
    const text = JSON.stringify({ sandboxes: sandbox ? [sandbox] : [] });
    const answer = { kind: "response", status: 200, hint: null, text } as const;
    let generation = 1;
    const outcomes: string[] = [];
    const reader = new ListCheckReader({ bytes: 100000, count: 1 });
    vi.spyOn(auth, "beginSandboxListQuery").mockImplementation(() => {
      const credentialGeneration = generation;
      const chosen = auth.chosenSignIn();
      return {
        reader,
        userId: "user-me",
        credentialGeneration,
        current: () => credentialGeneration === generation,
        rotated: () =>
          credentialGeneration < generation && auth.signInCurrent(chosen),
        prepare: () =>
          Promise.resolve({ id: credentialGeneration, serverBaseUrl }),
        send: () => {
          if (generation === 1) {
            generation++;
            if (change === "new sign-in")
              vi.spyOn(auth, "signInCurrent").mockReturnValue(false);
            if (change === "different account")
              useAuthStore.setState({
                contextMetadata: { userId: "other", username: "other" },
              });
          }
          if (
            (change === "first read" || change === "held") &&
            credentialGeneration === 2
          ) {
            started.resolve();
            return replacement.promise.then(() => answer);
          }
          return Promise.resolve(answer);
        },
        finish: (_id, outcome) => {
          outcomes.push(outcome);
          return Promise.resolve();
        },
      };
    });
    return { harness, outcomes, started, replacement, stop };
  }

  const operationId = "0b1f6a52-9d0e-4c53-8a57-2f4f2d7a9c11";
  const waiting = row({
    state: "resuming",
    capacityWaitSupported: true,
    wakeOperationId: operationId,
    capacityWait: { operationId, since: 1_791_000_020_000 },
  });

  function pressCancel(harness: TeamPageHarness, summary: SandboxSummary) {
    vi.spyOn(harness.auth, "supportsCapacityWait").mockReturnValue(true);
    const cancel = vi
      .spyOn(harness.auth, "cancelSandboxWake")
      .mockResolvedValue({ kind: "ok" });
    render(
      <harness.Wrapper>
        <SandboxCapacityWait summary={summary} />
      </harness.Wrapper>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    return cancel;
  }

  it("keeps Cancel disabled through the rotated post-cancel refresh", async () => {
    account.sandboxes = [waiting];
    const { harness, started, replacement, outcomes } = await rotatingList(
      row({ state: "suspended" }),
      "held",
    );
    const list = new QueryObserver(
      harness.queryClient,
      sandboxListQueryOptions(harness.auth, "user-me", true),
    );
    onTestFinished(list.subscribe(() => undefined));
    const cancel = pressCancel(harness, waiting);
    await act(() => started.promise);
    const button = screen.getByRole("button", { name: "Cancel" });
    expect(harness.queryClient.isMutating()).toBe(1);
    await waitFor(() => expect(button.hasAttribute("disabled")).toBe(true));
    fireEvent.click(button);
    replacement.resolve();
    await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
    expect(cancel).toHaveBeenCalledExactlyOnceWith(SANDBOX_ID, operationId);
    expect(list.getCurrentResult().data?.sandboxes[0].state).toBe("suspended");
    expect(outcomes).toEqual(["discard", "accept"]);
  });

  it("keeps Try again disabled through the rotated list check before showing destroyed", async () => {
    account.sandboxes = [row({})];
    const { harness, started, replacement, outcomes } = await rotatingList(
      null,
      "held",
    );
    listSandboxHost(null);
    renderAlone(harness);
    act(() => requestSandboxPage(SANDBOX_ID, null));
    const shown = await findDialog("Couldn't open this sandbox");
    const button = within(shown).getByRole("button", { name: "Try again" });
    fireEvent.click(button);
    await act(() => started.promise);
    await waitFor(() => expect(harness.queryClient.isFetching()).toBe(1));
    expect(button.hasAttribute("disabled")).toBe(true);
    fireEvent.click(button);
    replacement.resolve();
    await findDialog("This sandbox was destroyed");
    expect(outcomes).toEqual(["discard", "accept"]);
  });

  it.each(["Cancel", "Rename"])(
    "publishes the changed row immediately when credentials rotate during the refresh after %s",
    async (action) => {
      account.sandboxes = [action === "Cancel" ? waiting : row({})];
      const changed =
        action === "Cancel"
          ? row({ state: "suspended" })
          : row({ displayName: "renamed" });
      const { harness, outcomes } = await rotatingList(changed, "same sign-in");
      const { auth, queryClient } = harness;
      const list = new QueryObserver(
        queryClient,
        sandboxListQueryOptions(auth, "user-me", true),
      );
      onTestFinished(list.subscribe(() => undefined));
      if (action === "Cancel") {
        const cancel = pressCancel(harness, waiting);
        await waitFor(() => expect(queryClient.isMutating()).toBe(0));
        expect(cancel).toHaveBeenCalledExactlyOnceWith(SANDBOX_ID, operationId);
      } else {
        const patch = vi
          .spyOn(auth, "patchSandbox")
          .mockResolvedValue({ kind: "ok", settled: true });
        const { result } = renderHook(() => useSandboxPatch(SANDBOX_ID), {
          wrapper: harness.Wrapper,
        });
        const request = {
          displayName: changed.displayName,
          idleMinutes: null,
          destroyAfterRestingMinutes: null,
        };
        await act(async () => {
          expect(await result.current.mutateAsync(request)).toBe("saved");
        });
        expect(patch).toHaveBeenCalledExactlyOnceWith(SANDBOX_ID, request);
      }
      expect(outcomes).toEqual(["discard", "accept"]);
      expect(list.getCurrentResult().data?.sandboxes).toEqual([changed]);
    },
  );

  it("joins the second catch-up read started while Cancel retires the first", async () => {
    const harness = mountAccount();
    const { auth, queryClient } = harness;
    const reads = vi.spyOn(auth, "listSandboxes");
    account.sandboxes = [row({ state: "suspended" })];
    await queryClient.fetchQuery(
      sandboxListQueryOptions(auth, "user-me", true),
    );
    const first = deferred();
    account.holdSandboxList = first;
    vi.spyOn(auth, "getSandbox").mockResolvedValue({
      kind: "ok",
      sandbox: waiting,
    });
    await queryClient.fetchQuery(
      sandboxRowQueryOptions(auth, "user-me", SANDBOX_ID, true),
    );
    expect(reads).toHaveBeenCalledTimes(2);
    account.holdSandboxList = null;
    account.sandboxes = [waiting];
    const cancel = pressCancel(harness, waiting);
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    first.resolve();
    expect(reads).toHaveBeenCalledTimes(3);
    expect(cancel).toHaveBeenCalledExactlyOnceWith(SANDBOX_ID, operationId);
  });

  it.each(["listed", "failed", "failed after sign-in change"])(
    "awaits the active observer's replacement after rotation during Cancel with no cached list (%s)",
    async (result) => {
      const { harness, started, replacement, stop, outcomes } =
        await rotatingList(waiting, "first read");
      const cancel = pressCancel(harness, waiting);
      await act(() => started.promise);
      if (!stop) throw new Error("Missing list observer");
      stop();
      expect(harness.queryClient.isMutating()).toBe(1);
      if (result === "failed after sign-in change")
        vi.spyOn(harness.auth, "signInCurrent").mockReturnValue(false);
      if (result === "listed") replacement.resolve();
      else replacement.reject(new Error("Network unavailable"));
      await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
      if (result === "listed") {
        expect(outcomes).toEqual(["discard", "accept"]);
        expect(cancel).toHaveBeenCalledExactlyOnceWith(SANDBOX_ID, operationId);
      } else {
        expect(cancel).not.toHaveBeenCalled();
        if (result === "failed")
          expect((await screen.findByRole("alert")).textContent).toBe(
            "Couldn't cancel the wait. Try again.",
          );
        else expect(screen.queryByRole("alert")).toBeNull();
      }
    },
  );

  it.each(["same sign-in", "pending send", "new sign-in", "different account"])(
    "checks a new wait across a credential rotation during Cancel (%s)",
    async (change) => {
      const summary =
        change === "pending send"
          ? waiting
          : row({ ...waiting, state: "starting" });
      const { harness, outcomes } = await rotatingList(summary, change);
      const cancel = pressCancel(harness, summary);
      await waitFor(() => expect(harness.queryClient.isMutating()).toBe(0));
      if (change === "same sign-in" || change === "pending send") {
        expect(cancel).toHaveBeenCalledExactlyOnceWith(SANDBOX_ID, operationId);
        expect(outcomes).toEqual(["discard", "accept"]);
      } else {
        expect(cancel).not.toHaveBeenCalled();
        expect(outcomes).toEqual(["discard"]);
      }
    },
  );

  it("opens a newly listed sandbox across a credential rotation during the one-shot reread", async () => {
    const { harness, outcomes } = await rotatingList(row({}), "same sign-in");
    listSandboxHost(null);
    account.personalMembers = LISTED;
    renderAlone(harness);
    act(() => requestSandboxPage(SANDBOX_ID, null));
    await opensSandboxOverview();
    expect(outcomes).toEqual(["discard", "accept"]);
  });

  it("reads an older list again before deciding, and never calls the sandbox destroyed", async () => {
    const harness = mountAccount();
    listSandboxHost(null);
    account.personalMembers = LISTED;
    await harness.queryClient.fetchQuery(
      sandboxListQueryOptions(harness.auth, "user-me", true),
    );
    account.sandboxes = [row({})];
    renderAlone(harness);

    const said = watchDialog();
    act(() => requestSandboxPage(SANDBOX_ID, null));

    await opensSandboxOverview();
    expect(said()).not.toContain("destroyed");
  });

  it("names a sandbox that is being destroyed and never opens its page", async () => {
    const harness = mountAccount();
    listSandboxHost(null);
    account.sandboxes = [row({ state: "destroying" })];
    account.personalMembers = LISTED;
    renderAlone(harness);

    act(() => requestSandboxPage(SANDBOX_ID, null));

    const shown = await findDialog("This sandbox is being destroyed");
    expect(shown.textContent).toContain(
      `${SANDBOX_NAME} leaves your list when that finishes.`,
    );
    expectReferenceCloseOnly(shown);
    expect(openSettings).not.toHaveBeenCalled();
  });

  it.each([
    {
      gone: "from a list read after the request",
      sandboxes: [],
      body: "It is no longer in your list.",
    },
    {
      gone: "as destroyed",
      sandboxes: [row({ state: "destroyed" })],
      body: `${SANDBOX_NAME} is no longer in your list.`,
    },
  ])(
    "says a sandbox listed $gone was destroyed",
    async ({ sandboxes, body }) => {
      const harness = mountAccount();
      account.sandboxes = sandboxes;
      renderAlone(harness);

      act(() => requestSandboxPage(SANDBOX_ID, null));

      const shown = await findDialog("This sandbox was destroyed");
      expect(shown.textContent).toContain(body);
      expectReferenceCloseOnly(shown);
      expect(openSettings).not.toHaveBeenCalled();
    },
  );

  it("trusts the create's own answer until a list read sent after it says otherwise", async () => {
    const harness = mountAccount();
    const creating = row({ state: "creating" });
    const list = sandboxListQueryOptions(harness.auth, "user-me", true);
    await harness.queryClient.fetchQuery(list);
    const listBoundary = sandboxListReadBoundary();
    renderAlone(harness);

    act(() => requestSandboxPage({ summary: creating, listBoundary }, null));

    await findDialog("This sandbox is still starting");
    await act(() =>
      harness.queryClient.refetchQueries({ queryKey: list.queryKey }),
    );
    await findDialog("This sandbox was destroyed");
  });

  it.each([
    {
      failure: "a create that failed before its machine signed in",
      sandbox: row({
        state: "failed",
        failureCode: "boot-timeout",
        guestConfigured: false,
      }),
      line: "Failed to start · The sandbox took too long to start. · SBX-0414",
      silent: false,
      membersFail: false,
    },
    {
      failure: "a failed sandbox whose host record was removed",
      sandbox: row({
        state: "failed",
        failureCode: "host-lost",
        guestConfigured: true,
        lastActivityAt: 1_791_000_020_000,
      }),
      line: "Failed to start",
      silent: false,
      membersFail: false,
    },
    {
      failure: "a failed sandbox whose machine does not answer",
      sandbox: row({ state: "failed", failureCode: "boot-timeout" }),
      line: "Failed to start · The sandbox took too long to start. · SBX-0414",
      silent: true,
      membersFail: false,
    },
    {
      failure: "a failed sandbox whose machine and configuration do not answer",
      sandbox: row({ state: "failed", failureCode: "boot-timeout" }),
      line: "Failed to start · The sandbox took too long to start. · SBX-0414",
      silent: true,
      membersFail: true,
    },
  ])(
    "heads $failure with its own failure line",
    async ({ sandbox, line, silent, membersFail }) => {
      const harness = mountAccount();
      if (silent) listSandboxHost(null);
      machine.statusFails = silent;
      account.membersFail = membersFail;
      account.sandboxes = [sandbox];
      renderAlone(harness);

      act(() => requestSandboxPage(SANDBOX_ID, null));

      const shown = await findDialog(line);
      expectReferenceCloseOnly(shown);
      // The title says it all: no sentence under it.
      expect(shown.getAttribute("aria-describedby")).toBeNull();
      expect(openSettings).not.toHaveBeenCalled();
    },
  );

  it("starts over for a second sandbox asked for while the first still waits", async () => {
    const harness = mountAccount();
    account.sandboxes = [
      row({ state: "creating" }),
      row({ id: "sbx_2", hostId: "host-b", displayName: "other-box" }),
    ];
    renderAlone(harness);
    act(() => requestSandboxPage(SANDBOX_ID, null));
    await findDialog("This sandbox is still starting");

    act(() => requestSandboxPage("sbx_2", null));

    // It was never seen starting, so there is nothing to wait for.
    await findDialog("Couldn't open this sandbox");
  });

  it("copies the sandbox id, and Close and Escape drop the request", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    const harness = mountAccount();
    account.sandboxes = [row({ state: "destroying" })];
    renderAlone(harness);

    act(() => requestSandboxPage(SANDBOX_ID, null));
    const first = await findDialog("This sandbox is being destroyed");
    fireEvent.click(
      within(first).getByRole("button", { name: "Copy the support reference" }),
    );
    expect(writeText).toHaveBeenCalledWith(SANDBOX_ID);
    await within(first).findByRole("button", { name: "Copied" });
    fireEvent.click(within(first).getByRole("button", { name: "Close" }));
    expect(useSandboxPageRequestStore.getState().request).toBeNull();
    await waitFor(() => expect(dialog()).toBeNull());

    act(() => requestSandboxPage(SANDBOX_ID, null));
    const second = await findDialog("This sandbox is being destroyed");
    fireEvent.keyDown(second, { key: "Escape" });
    expect(useSandboxPageRequestStore.getState().request).toBeNull();
    await waitFor(() => expect(dialog()).toBeNull());
  });

  it("drops a request made while Settings cannot open, so publishing Settings later opens nothing", async () => {
    const harness = mountAccount();
    account.sandboxes = [row({ state: "destroying" })];
    render(
      <harness.Wrapper>
        <SandboxPageRequestHost />
      </harness.Wrapper>,
    );

    act(() => requestSandboxPage(SANDBOX_ID, null));

    await waitFor(() =>
      expect(useSandboxPageRequestStore.getState().request).toBeNull(),
    );
    expect(dialog()).toBeNull();
    act(() => setSystemTabModalApi(settingsStandIn));
    expect(dialog()).toBeNull();
    expect(openSettings).not.toHaveBeenCalled();
  });
});
