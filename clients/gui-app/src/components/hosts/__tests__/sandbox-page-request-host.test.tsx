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
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { SandboxPageRequestHost } from "@/components/hosts/sandbox-page-request-host";
import type { TeamPageHarness } from "@/components/settings/environment/__tests__/team-configuration-test-support";
import {
  deferred,
  PERSONAL_ENV,
  shownHostName,
  TEAM_ID,
} from "@/components/settings/personal/__tests__/local-pick-computer-away-support";
import { world } from "@/components/settings/personal/__tests__/local-pick-computer-away-mocks";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import {
  sandboxListQueryOptions,
  sandboxListReadBoundary,
} from "@/hooks/sandboxes/use-sandbox-list-query";
import { hostQueryKeys } from "@/lib/query-keys";
import { sandboxHostEntry } from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import {
  RETURN_TO_SANDBOXES,
  clearSandboxPageRequest,
  requestSandboxPage,
  useSandboxPageRequestStore,
} from "@/stores/sandboxes/sandbox-page-request-store";
import { useHostsPageStore } from "@/stores/settings/hosts-page-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsSectionStore } from "@/stores/tabs/settings-section-store";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { systemTabModalApiFixture } from "@/stores/tabs/__tests__/system-tab-modal-api-fixture";

const SANDBOX_ID = "sbx_1";
const SANDBOX_NAME = "build-box";
const LISTED = [{ hostId: SANDBOX_HOST, kind: "sandbox" as const }];
/** How often a sandbox that is still starting is looked up again. */
const STARTING_POLL_MS = 5_000;

const openSettings = vi.fn();
const settingsStandIn = systemTabModalApiFixture(openSettings);

beforeEach(() => {
  openSettings.mockReset();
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

  it("stays on Opening while a list read before the sandbox joined it is read again", async () => {
    const harness = mountAccount();
    listSandboxHost(null);
    account.sandboxes = [row({})];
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
  });

  it.each([
    { from: "the create that just answered", created: true },
    { from: "a row that is still starting", created: false },
  ])(
    "waits out a sandbox asked for from $from, and opens its page by itself once the team runs it",
    async ({ created }) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const harness = mountAccount();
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
    {
      unread: "which configuration it belongs to",
      fail: () => (account.bindingFails = true),
      recover: () => (account.bindingFails = false),
    },
    {
      unread: "that configuration's hosts",
      fail: () => (account.membersFail = true),
      recover: () => (account.membersFail = false),
    },
    {
      unread: "its machine, and the account does not place it",
      fail: () => {
        machine.statusFails = true;
        account.personalMembers = [];
      },
      recover: () => (account.personalMembers = LISTED),
    },
  ])(
    "says so when it cannot read $unread, and Try again opens the page",
    async ({ fail, recover }) => {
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
      fireEvent.click(within(shown).getByRole("button", { name: "Try again" }));
      await opensSandboxOverview();
    },
  );

  it("shows Opening from Try again until the account has answered", async () => {
    const harness = mountAccount();
    listSandboxHost(null);
    account.sandboxes = [row({})];
    renderAlone(harness);
    act(() => requestSandboxPage(SANDBOX_ID, null));
    const shown = await findDialog("Couldn't open this sandbox");

    account.personalMembers = LISTED;
    account.holdMembers = deferred();
    fireEvent.click(within(shown).getByRole("button", { name: "Try again" }));

    const opening = await findDialog("Opening this sandbox");
    expect(opening.textContent).toContain("One moment.");
    const said = watchDialog();
    account.holdMembers.resolve();
    await opensSandboxOverview();
    expect(said()).not.toContain("Couldn't open");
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
    fireEvent.click(within(shown).getByRole("button", { name: "Try again" }));

    await opensSandboxOverview();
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
    },
  ])("heads $failure with its own failure line", async ({ sandbox, line }) => {
    const harness = mountAccount();
    account.sandboxes = [sandbox];
    renderAlone(harness);

    act(() => requestSandboxPage(SANDBOX_ID, null));

    const shown = await findDialog(line);
    expectReferenceCloseOnly(shown);
    // The title says it all: no sentence under it.
    expect(shown.getAttribute("aria-describedby")).toBeNull();
    expect(openSettings).not.toHaveBeenCalled();
  });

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
