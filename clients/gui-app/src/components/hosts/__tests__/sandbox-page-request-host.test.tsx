// What a person gets after pressing a sandbox's Details: the root request
// host, the real Settings resolver and the real sandbox list query, over the
// account's host lists and hosts. Only the network edge and platform are
// stood in.
// First: registers the Settings shell's boundary mocks and its reset.
import "@/components/settings/hosts/__tests__/hosts-moved-computer-fixture";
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
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { SandboxListFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { SandboxPageRequestHost } from "@/components/hosts/sandbox-page-request-host";
import { MovedComputerShell } from "@/components/settings/hosts/__tests__/hosts-moved-computer-shell";
import { reachableHost } from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import type { TeamPageHarness } from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { TEST_TEAM_A_ID } from "@/components/settings/move/one-plan/__tests__/one-plan-move-test-fixtures";
import {
  deferred,
  DEVELOPMENT_MANIFEST,
  listItem,
  mountWindowHost,
  PERSONAL_ENV,
  PERSONAL_ENVIRONMENT,
  personalStatusHandler,
  shownHostName,
  TEAM_ID,
  WINDOW_HOST_ID,
  type Deferred,
} from "@/components/settings/personal/__tests__/local-pick-computer-away-support";
import { world } from "@/components/settings/personal/__tests__/local-pick-computer-away-mocks";
import { refusal } from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import {
  sandboxListQueryOptions,
  sandboxListReadBoundary,
} from "@/hooks/sandboxes/use-sandbox-list-query";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { sandboxHostEntry } from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { sandboxFailedRowLine } from "@/lib/sandboxes/sandbox-row-lines";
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

/** A host the team page harness can dial. */
const SANDBOX_HOST = "host-a";
const SANDBOX_ID = "sbx_1";
const SANDBOX_NAME = "build-box";
const TEAM = { id: TEST_TEAM_A_ID, name: "Team T" };
const TEAM_ENVIRONMENT = {
  ...PERSONAL_ENVIRONMENT,
  environmentId: TEAM_ID,
  ownerKind: "organization" as const,
  ownerId: TEAM.id,
  roomId: "room-team",
  label: TEAM.name,
  effectiveRole: "editor" as const,
  kind: "team" as const,
  providerHandle: "handle-team",
};

/** What the account's cloud and hosts answer; a case changes it as it goes. */
const account: {
  /** The sandbox list's rows, or `null` while it cannot be read. */
  sandboxes: readonly SandboxSummary[] | null;
  /** The configuration the sandbox's host says it runs. */
  binding: "personal" | "team";
  personalMembers: readonly string[];
  teamMembers: readonly string[];
  holdSandboxList: Deferred | null;
  holdHostList: Deferred | null;
  bindingReads: number;
} = {
  sandboxes: [],
  binding: "personal",
  personalMembers: [],
  teamMembers: [],
  holdSandboxList: null,
  holdHostList: null,
  bindingReads: 0,
};

const openSettings = vi.fn();
const settingsStandIn = systemTabModalApiFixture(openSettings);

beforeEach(() => {
  account.sandboxes = [];
  account.binding = "personal";
  account.personalMembers = [];
  account.teamMembers = [];
  account.holdSandboxList = null;
  account.holdHostList = null;
  account.bindingReads = 0;
  openSettings.mockReset();
});

afterEach(() => {
  account.holdSandboxList?.resolve();
  account.holdHostList?.resolve();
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

function mountAccount(): TeamPageHarness {
  recordNegotiatedHostManifest(SANDBOX_HOST, {
    ...DEVELOPMENT_MANIFEST,
    "environment.host.read": { major: 1, minor: 1 },
  });
  recordNegotiatedHostManifest(WINDOW_HOST_ID, DEVELOPMENT_MANIFEST);
  world.registry = [listItem(WINDOW_HOST_ID, "connectable")];
  world.directory = [mockLocalHostEntry];
  world.activeHostId = WINDOW_HOST_ID;
  world.options = null;
  mountTestSelectionAuthority({
    hosts: [
      {
        hostId: WINDOW_HOST_ID,
        kind: "local",
        teamOwned: false,
        route: "relay",
      },
    ],
    localHostId: WINDOW_HOST_ID,
    readyComputers: [WINDOW_HOST_ID],
    pool: "disabled",
  });
  const harness = mountWindowHost({
    ...personalStatusHandler("moved"),
    "environment.host.read": () => {
      account.bindingReads += 1;
      return {
        hostId: SANDBOX_HOST,
        environment:
          account.binding === "team" ? TEAM_ENVIRONMENT : PERSONAL_ENVIRONMENT,
        explicit: account.binding === "team",
        enrolledByUserId: null,
        canUnbind: false,
        sharingGeneration: null,
      };
    },
    "environment.list": () => ({
      environments: [PERSONAL_ENVIRONMENT, TEAM_ENVIRONMENT],
    }),
    "environment.host.list": async (params) => {
      await account.holdHostList?.promise;
      const members =
        params.environmentId === PERSONAL_ENV
          ? account.personalMembers
          : account.teamMembers;
      return {
        hosts: members.map((hostId) => ({
          ...reachableHost,
          hostId,
          hostLabel: hostId,
        })),
      };
    },
  });
  // The app's own cache ages: a list read a moment ago is not read again by
  // mounting one more reader of it.
  harness.queryClient.setDefaultOptions({
    queries: {
      ...harness.queryClient.getDefaultOptions().queries,
      staleTime: 60_000,
      gcTime: 60_000,
    },
  });
  useAuthStore.setState({
    contextMetadata: { userId: "user-me", username: "user-me" },
  });
  vi.spyOn(harness.auth, "listSandboxes").mockImplementation(
    async (): Promise<SandboxListFetchResult> => {
      await account.holdSandboxList?.promise;
      return account.sandboxes === null
        ? refusal(503, "unavailable")
        : { kind: "ok", response: { sandboxes: [...account.sandboxes] } };
    },
  );
  return harness;
}

/** The app root's request host beside the real Settings. */
function renderWithSettings(harness: TeamPageHarness): void {
  render(
    <MovedComputerShell harness={harness} probePersonal={false}>
      <SandboxPageRequestHost />
    </MovedComputerShell>,
  );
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

/** Settings ▸ Hosts shows the sandbox's Overview, and nothing covers it. */
async function showsSandboxOverview(): Promise<void> {
  await waitFor(
    () => {
      // The host record's own name heads the Overview.
      expect(shownHostName()).toBe("Sandbox");
      expect(dialog()).toBeNull();
    },
    { timeout: 12_000 },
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
    account.personalMembers = [SANDBOX_HOST];
    useHostsPageStore.getState().selectTab("updates");
    renderWithSettings(harness);

    act(() => requestSandboxPage(SANDBOX_ID, null));

    await showsSandboxOverview();
    expect(screen.queryByTestId("hosts-return-link")).toBeNull();
  });

  it("opens a team's sandbox from the Sandboxes page, moving Settings to the team with the way back", async () => {
    const harness = mountAccount();
    listSandboxHost(TEAM);
    account.sandboxes = [row({ environmentId: TEAM_ID })];
    account.binding = "team";
    account.teamMembers = [SANDBOX_HOST];
    renderWithSettings(harness);

    act(() => requestSandboxPage(SANDBOX_ID, RETURN_TO_SANDBOXES));

    await showsSandboxOverview();
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: TEAM_ID,
    });
    expect(screen.getByTestId("hosts-return-link").textContent).toBe(
      "Sandboxes",
    );
  });

  it("waits out a just-created sandbox and opens its page by itself once the team runs it", async () => {
    const harness = mountAccount();
    listSandboxHost(TEAM);
    const creating = row({ state: "creating", environmentId: TEAM_ID });
    account.sandboxes = [creating];
    renderWithSettings(harness);

    act(() => requestSandboxPage({ summary: creating, listBoundary: 0 }, null));

    // Its host answers Personal until it has joined, and Personal does not
    // run it: the request has given up on that answer once.
    const shown = await findDialog("This sandbox is still starting");
    expect(shown.textContent).toContain(
      `Its page opens here by itself when ${SANDBOX_NAME} is ready.`,
    );
    await waitFor(() => expect(account.bindingReads).toBeGreaterThan(0));
    await waitFor(() =>
      expect(harness.paramsOf("environment.host.list")).not.toEqual([]),
    );

    account.binding = "team";
    account.teamMembers = [SANDBOX_HOST];
    account.sandboxes = [row({ environmentId: TEAM_ID })];

    await showsSandboxOverview();
  }, 20_000);

  it("offers Try again when the sandbox cannot be placed, and opens once it can", async () => {
    const harness = mountAccount();
    listSandboxHost(null);
    account.sandboxes = [row({})];
    renderWithSettings(harness);

    act(() => requestSandboxPage(SANDBOX_ID, null));
    const shown = await findDialog("Couldn't open this sandbox");
    expect(shown.textContent).toContain(
      "Check your connection, then try again.",
    );

    account.personalMembers = [SANDBOX_HOST];
    account.holdSandboxList = deferred();
    account.holdHostList = deferred();
    fireEvent.click(within(shown).getByRole("button", { name: "Try again" }));

    const opening = await findDialog("Opening this sandbox");
    expect(opening.textContent).toContain("One moment.");
    act(() => {
      account.holdSandboxList?.resolve();
      account.holdHostList?.resolve();
    });

    await showsSandboxOverview();
  });

  it("says so when the sandbox list cannot be read, and Try again recovers", async () => {
    const harness = mountAccount();
    listSandboxHost(null);
    account.sandboxes = null;
    account.personalMembers = [SANDBOX_HOST];
    renderAlone(harness);

    act(() => requestSandboxPage(SANDBOX_ID, null));
    const shown = await findDialog("Couldn't open this sandbox");
    expect(openSettings).not.toHaveBeenCalled();

    account.sandboxes = [row({})];
    fireEvent.click(within(shown).getByRole("button", { name: "Try again" }));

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
  });

  it("reads an older list again before deciding, and never calls the sandbox destroyed", async () => {
    const harness = mountAccount();
    listSandboxHost(null);
    account.personalMembers = [SANDBOX_HOST];
    await harness.queryClient.fetchQuery(
      sandboxListQueryOptions(harness.auth, "user-me", true),
    );
    account.sandboxes = [row({})];
    renderAlone(harness);
    const headings: string[] = [];
    const observer = new MutationObserver(() => {
      headings.push(dialog()?.textContent ?? "");
    });
    observer.observe(document.body, { childList: true, subtree: true });

    act(() => requestSandboxPage(SANDBOX_ID, null));

    await waitFor(() =>
      expect(openSettings).toHaveBeenCalledWith(
        expect.objectContaining({ hostId: SANDBOX_HOST, tab: "overview" }),
      ),
    );
    observer.disconnect();
    expect(headings.join(" ")).not.toContain("destroyed");
  });

  it("names a sandbox that is being destroyed and never opens its page", async () => {
    const harness = mountAccount();
    listSandboxHost(null);
    account.sandboxes = [row({ state: "destroying" })];
    account.personalMembers = [SANDBOX_HOST];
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
    await act(() => harness.queryClient.fetchQuery(list));
    await findDialog("This sandbox was destroyed");
  });

  it.each([
    {
      failure: "a create that failed before its machine signed in",
      sandbox: row({
        state: "failed",
        failureCode: "provider-capacity",
        guestConfigured: false,
      }),
    },
    {
      failure: "a failed sandbox whose host record was removed",
      sandbox: row({
        state: "failed",
        failureCode: "host-lost",
        guestConfigured: true,
        lastActivityAt: 1_791_000_020_000,
      }),
    },
  ])("heads $failure with its own failure line", async ({ sandbox }) => {
    const harness = mountAccount();
    account.sandboxes = [sandbox];
    renderAlone(harness);

    act(() => requestSandboxPage(SANDBOX_ID, null));

    const shown = await findDialog(sandboxFailedRowLine(sandbox));
    expectReferenceCloseOnly(shown);
    // The title says it all: no sentence under it.
    expect(shown.getAttribute("aria-describedby")).toBeNull();
    expect(openSettings).not.toHaveBeenCalled();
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
