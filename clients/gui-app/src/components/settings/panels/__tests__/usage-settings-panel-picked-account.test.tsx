import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  recordNegotiatedHostManifest,
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { UsageSettingsPanel } from "@/components/settings/panels/usage-settings-panel";
import { PersonalPageFrame } from "@/components/settings/personal/personal-page-frame";
import {
  creditTransaction,
  transactionsAnswer,
} from "@/components/usage-analytics/__tests__/credit-transaction-fixtures";
import {
  ENVIRONMENTS,
  PERSONAL_ID,
  TEAM_ID,
  createUsageHostClient,
  hostBucket,
  response,
  type UsageSummaryRequest,
  type UsageSummaryResponse,
} from "@/components/usage-analytics/__tests__/usage-summary-fixtures";
import { destroyedSandboxReport } from "@/components/usage-analytics/__tests__/usage-summary-panel-sandbox-harness";
import type { HostRpcRegistry } from "@/lib/host";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  creditsAuth,
  makeCreditsQueryClient,
  useCreditsAuthFixture,
} from "./credits-auth-fixture";
import {
  listCreditsEnvironments,
  pickPersonal,
  pickTeam,
  resetEnvironmentPick,
} from "./credits-environment-fixture";

const HOST_ID = mockLocalHostEntry.hostId;

const usageHost = vi.hoisted(
  (): {
    client: HostClient<HostRpcRegistry> | null;
    hostId: string | null;
  } => ({ client: null, hostId: null }),
);
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useAuthService: () => useCreditsAuthFixture(),
  useHostBinding: () => ({ auth: useCreditsAuthFixture() }),
  useHostClient: () => usageHost.client,
}));
vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => usageHost.hostId,
}));
const captureUsageExportImageBlob = vi.hoisted(() =>
  vi.fn<(input: { readonly subheading: string }) => Promise<Blob>>(),
);
vi.mock("@/lib/usage-analytics/usage-export-image", () => ({
  USAGE_EXPORT_REGION_SELECTOR: "[data-usage-export-region]",
  captureUsageExportImageBlob,
}));
// Usage mounts no team configuration, so it asks for no team host. A frame that
// did would reach the team's settings, which need no computer in this suite.
vi.mock("@/hooks/host/use-host-client-for-host-id", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-client-for-host-id")
  >()),
  useHostClientForHostId: () => null,
}));
vi.mock("@/components/settings/host-scope/use-host-scope", async () => {
  const { hostScopeFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  const { mockLocalHostEntry: entry } =
    await import("@traycer-clients/shared/host-client/mock/mock-host-directory");
  const scope = () => ({
    ...hostScopeFixture({ activeHostId: entry.hostId, host: null }),
    hosts: [{ hostId: "host-a", name: "Studio Mac" }],
    activeHost: { hostId: entry.hostId, name: "This machine" },
    isLoading: false,
  });
  return {
    useAccountHostScope: scope,
    usePersonalHostScope: scope,
    useHostScopeFor: scope,
    WINDOW_HOST_SELECTION: {},
  };
});

// The team's environment id has the shape the host's request schema takes.
const ACME = { teamId: "team-1", environmentId: TEAM_ID, label: "acme" };
const ACME_OWNER = { kind: "environment", environmentId: TEAM_ID };
const ACME_ROSTER = [{ teamId: ACME.teamId, slug: "acme", avatarUrl: null }];

/** Personal and acme, by ids of the shape the host's request schema takes. */
function listAccountEnvironments(): void {
  listCreditsEnvironments(creditsAuth, [ACME]);
  creditsAuth.listEnvironments.mockResolvedValue({
    kind: "ok",
    list: { environments: [...ENVIRONMENTS] },
  });
  creditsAuth.summaryTransport.mockResolvedValue({
    status: 200,
    text: JSON.stringify({
      version: 1,
      summaries: ENVIRONMENTS.map(({ environmentId, ownerKind }) => ({
        environmentId,
        hostCount: 0,
        effectiveRole: ownerKind === "user" ? "owner" : "admin",
        memberCount: ownerKind === "user" ? null : 2,
      })),
    }),
  });
}

interface Harness {
  readonly requests: UsageSummaryRequest[];
  readonly sandboxReads: () => number;
  /** From now on, each summary read waits for the returned release. */
  readonly holdSummaries: () => () => void;
  readonly failSummaries: () => void;
}

let queryClient: QueryClient;

/** Personal is $3.00, one computer of it $1.00, and a team $8.00. */
function amountOf(request: UsageSummaryRequest): number {
  if (request.owner?.kind === "environment") {
    if (request.owner.environmentId === TEAM_ID) return 8;
  }
  return request.hostId === "host-a" ? 1 : 3;
}

function signIn(
  userId: string,
  teams: readonly {
    teamId: string;
    slug: string;
    avatarUrl: string | null;
  }[],
): void {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId, userName: userId, email: `${userId}@example.com` },
      { userId, username: userId },
      [...teams],
    );
}

/** The host the app is served by, which serves `host.usage.summary@major`. */
function serveHost(major: number): void {
  recordNegotiatedHostManifest(HOST_ID, {
    "host.usage.summary": { major, minor: 0 },
    "host.usage.sandboxSummary": { major: 2, minor: 0 },
  });
}

function setUpHost(): Harness {
  let sandboxReads = 0;
  let gate: Promise<void> | null = null;
  let failing = false;
  const answer = (request: UsageSummaryRequest): UsageSummaryResponse => {
    if (failing) throw new Error("host.usage.summary failed");
    // A team's other computer is one no list of the person's can name.
    const other =
      request.owner?.kind === "environment" &&
      request.owner.environmentId === TEAM_ID
        ? "host-retired"
        : "host-b";
    return response({
      servedBy: "cloud",
      hostBuckets: [
        hostBucket("host-a", amountOf(request)),
        hostBucket(other, 0),
      ],
    });
  };
  const { client, requests } = createUsageHostClient(
    (request) => {
      if (gate === null) return answer(request);
      return gate.then(() => answer(request));
    },
    () => {
      sandboxReads += 1;
      return destroyedSandboxReport(1250);
    },
  );
  usageHost.client = client;
  usageHost.hostId = HOST_ID;
  return {
    requests,
    sandboxReads: () => sandboxReads,
    holdSummaries: () => {
      const held = Promise.withResolvers<void>();
      gate = held.promise;
      return () => held.resolve();
    },
    failSummaries: () => {
      failing = true;
    },
  };
}

function mount(children: ReactNode): void {
  render(
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
  );
}

function mountPage(): void {
  mount(<UsageSettingsPanel />);
}

function costFigure(): string {
  return screen.queryByTestId("usage-cost-figure")?.textContent ?? "";
}

async function expectCost(amount: string): Promise<void> {
  await waitFor(() => expect(costFigure()).toContain(amount));
}

function note(): string | null {
  return screen.queryByTestId("usage-account-note")?.textContent ?? null;
}

function pickLocal(hostId: string): void {
  useSettingsEnvironmentPickStore
    .getState()
    .setPick({ kind: "local", hostId, hostName: "studio" });
}

function loseConfirmation(userId: string): void {
  useAuthStore
    .getState()
    .setUnverifiedSession(
      { userId, userName: userId, email: `${userId}@example.com` },
      { userId, username: userId },
    );
}

function transactionsTab(): HTMLElement | null {
  return screen.queryByRole("tab", { name: "Transactions" });
}

async function openTransactions(): Promise<void> {
  await userEvent.click(screen.getByRole("tab", { name: "Transactions" }));
}

beforeEach(() => {
  queryClient = makeCreditsQueryClient();
  creditsAuth.listEnvironments.mockReset();
  creditsAuth.summaryTransport.mockReset();
  creditsAuth.teamTransport.mockReset();
  creditsAuth.teamTransport.mockResolvedValue({
    status: 200,
    text: JSON.stringify({ hosts: [] }),
  });
  captureUsageExportImageBlob.mockReset();
  captureUsageExportImageBlob.mockResolvedValue(new Blob(["png"]));
  creditsAuth.listCreditTransactions.mockReset();
  creditsAuth.listCreditTransactions.mockResolvedValue(
    transactionsAnswer([creditTransaction({ name: "Voice minutes" })], null),
  );
  listAccountEnvironments();
  resetEnvironmentPick();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  signIn("u1", ACME_ROSTER);
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  resetNegotiatedManifests();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

describe("Settings › Usage shows the account the Environment picker picked", () => {
  it("reads the person's own usage on every computer, then only the picked team's, dropping Personal's figure at once", async () => {
    serveHost(4);
    const host = setUpHost();
    mountPage();

    await expectCost("$3.00");
    for (const request of host.requests) {
      expect(request.owner).toEqual({ kind: "mine" });
      expect(request.hostId ?? null).toBeNull();
    }
    expect(note()).toBeNull();

    const before = host.requests.length;
    const release = host.holdSummaries();
    act(() => pickTeam(ACME));
    await waitFor(() => expect(host.requests.length).toBeGreaterThan(before));
    expect(screen.queryByTestId("usage-cost-figure")).toBeNull();
    for (const request of host.requests.slice(before)) {
      expect(request.owner).toEqual(ACME_OWNER);
    }

    release();
    await expectCost("$8.00");
  });

  it("waits with no read until the picker knows which account it is on", async () => {
    serveHost(4);
    const host = setUpHost();
    useSettingsEnvironmentPickStore.setState(
      useSettingsEnvironmentPickStore.getInitialState(),
      true,
    );
    mountPage();

    expect(screen.getByTestId("environment-source-loading")).toBeTruthy();
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(host.requests).toEqual([]);
    expect(creditsAuth.listCreditTransactions).not.toHaveBeenCalled();
  });

  it("waits with no read while the team's list is loading", async () => {
    serveHost(4);
    const host = setUpHost();
    creditsAuth.listEnvironments.mockReturnValue(new Promise(() => undefined));
    pickTeam(ACME);
    mountPage();

    expect(await screen.findByText("Loading usage…")).toBeTruthy();
    await waitFor(() =>
      expect(creditsAuth.listEnvironments).toHaveBeenCalled(),
    );
    expect(host.requests).toEqual([]);
    expect(host.sandboxReads()).toBe(0);
  });

  it.each([
    {
      name: "a team the list and the account do not have",
      roster: [],
      arrange: () => listCreditsEnvironments(creditsAuth, []),
      line: "You don't have access to this team.",
    },
    {
      name: "a list that can't be read",
      roster: ACME_ROSTER,
      arrange: () =>
        creditsAuth.listEnvironments.mockResolvedValue({ kind: "unavailable" }),
      line: "Couldn't read this team's usage.",
    },
  ])(
    "says so for $name, reads no usage, and shows the team's after Retry",
    async ({ roster, arrange, line }) => {
      serveHost(4);
      const host = setUpHost();
      signIn("u1", roster);
      arrange();
      pickTeam(ACME);
      mountPage();

      expect(await screen.findByText(line)).toBeTruthy();
      expect(screen.queryByTestId("usage-cost-figure")).toBeNull();
      expect(host.requests).toEqual([]);
      expect(host.sandboxReads()).toBe(0);

      listAccountEnvironments();
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));

      await expectCost("$8.00");
      for (const request of host.requests) {
        expect(request.owner).toEqual(ACME_OWNER);
      }
    },
  );

  it("names a team the person was removed from, and reads it no more", async () => {
    serveHost(4);
    const host = setUpHost();
    pickTeam(ACME);
    mountPage();
    await expectCost("$8.00");

    const before = host.requests.length;
    listCreditsEnvironments(creditsAuth, []);
    act(() => signIn("u1", []));
    await act(() => queryClient.invalidateQueries());

    expect(await screen.findByText("You're no longer in acme.")).toBeTruthy();
    expect(screen.queryByTestId("usage-cost-figure")).toBeNull();
    expect(host.requests.slice(before)).toEqual([]);
  });

  it("reads only what is under no environment on a computer, on that computer, with no computer filter", async () => {
    serveHost(4);
    const host = setUpHost();
    pickLocal(HOST_ID);
    mountPage();

    await expectCost("$3.00");
    expect(note()).toBe("Only your usage on studio, outside any environment.");
    expect(host.requests.length).toBeGreaterThan(0);
    for (const request of host.requests) {
      expect(request.owner).toEqual({ kind: "none" });
      expect(request.hostId).toBe(HOST_ID);
    }
    expect(screen.queryByTestId("usage-host-filter")).toBeNull();
  });

  it("says what a host older than owners leaves out of Personal", async () => {
    serveHost(2);
    const host = setUpHost();
    mountPage();

    await expectCost("$3.00");
    expect(note()).toBe(
      "Only your usage outside any environment. Update This machine to see the rest.",
    );
    for (const request of host.requests) {
      expect(request.owner).toEqual({ kind: "none" });
    }
  });

  it("asks for a newer host before showing a team, and sends nothing", async () => {
    serveHost(2);
    const host = setUpHost();
    pickTeam(ACME);
    mountPage();

    expect(
      await screen.findByText("Update This machine to see acme's usage."),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(host.requests).toEqual([]);
    expect(host.sandboxReads()).toBe(0);
  });

  it("reads Personal's own environment on a host that takes one owner at a time", async () => {
    serveHost(3);
    const host = setUpHost();
    mountPage();

    await expectCost("$3.00");
    expect(note()).toBe(
      "Only your usage in Personal. Update This machine to see the rest.",
    );
    for (const request of host.requests) {
      expect(request.owner).toEqual({
        kind: "environment",
        environmentId: PERSONAL_ID,
      });
    }
  });

  it("says Personal's usage can't be read when that host needs the list and it fails, and reads it after Retry", async () => {
    serveHost(3);
    const host = setUpHost();
    creditsAuth.listEnvironments.mockResolvedValue({ kind: "unavailable" });
    mountPage();

    expect(await screen.findByText("Couldn't read your usage.")).toBeTruthy();
    expect(host.requests).toEqual([]);

    listAccountEnvironments();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    await expectCost("$3.00");
  });

  it("keeps a computer picked in the filter to Personal, and back there", async () => {
    const user = userEvent.setup();
    serveHost(4);
    const host = setUpHost();
    mountPage();
    await expectCost("$3.00");
    await user.click(screen.getByTestId("usage-host-filter"));
    await user.click(
      await screen.findByTestId("usage-host-filter-option-host-a"),
    );
    await expectCost("$1.00");

    const before = host.requests.length;
    act(() => pickTeam(ACME));
    await expectCost("$8.00");
    for (const request of host.requests.slice(before)) {
      expect(request.hostId ?? null).toBeNull();
    }

    act(() => pickPersonal());
    await expectCost("$1.00");
    expect(screen.getByTestId("usage-host-filter").textContent).toContain(
      "Studio Mac",
    );
  });

  it("offers only the owner's own computers in the filter, after another owner's were shown", async () => {
    const user = userEvent.setup();
    serveHost(4);
    setUpHost();
    mountPage();
    await expectCost("$3.00");
    await user.click(screen.getByTestId("usage-host-filter"));
    await user.click(
      await screen.findByTestId("usage-host-filter-option-host-a"),
    );
    await expectCost("$1.00");

    act(() => pickTeam(ACME));
    await expectCost("$8.00");
    act(() => pickPersonal());
    await expectCost("$1.00");
    await user.click(screen.getByTestId("usage-host-filter"));

    expect(
      await screen.findByTestId("usage-host-filter-option-host-b"),
    ).toBeTruthy();
    expect(
      screen.queryByTestId("usage-host-filter-option-host-retired"),
    ).toBeNull();
  });

  it.each([
    {
      name: "a computer in no environment",
      arrange: () => {
        serveHost(4);
        pickLocal(HOST_ID);
      },
      exportName: "One computer, no environment",
    },
    {
      name: "Personal on a host older than owners",
      arrange: () => serveHost(2),
      exportName: "No environment",
    },
    {
      name: "Personal with the sign-in not confirmed",
      arrange: () => {
        serveHost(4);
        loseConfirmation("u1");
      },
      exportName: "One computer, no environment",
    },
    {
      name: "Personal",
      arrange: () => serveHost(4),
      exportName: "Personal",
    },
    {
      name: "a team",
      arrange: () => {
        serveHost(4);
        pickTeam(ACME);
      },
      exportName: "Team",
    },
  ])(
    "names $name by its kind alone in an exported image",
    async ({ arrange, exportName }) => {
      const user = userEvent.setup();
      setUpHost();
      arrange();
      mountPage();
      const download = await screen.findByTestId("usage-download-image");
      await waitFor(() =>
        expect(download.hasAttribute("disabled")).toBe(false),
      );

      await user.click(download);

      await waitFor(() =>
        expect(captureUsageExportImageBlob).toHaveBeenCalled(),
      );
      const subheading =
        captureUsageExportImageBlob.mock.calls[0][0].subheading;
      expect(subheading.split(" · ")[0]).toBe(exportName);
      expect(subheading).not.toMatch(/studio|acme|This machine/);
    },
  );

  it("shows no first person's page to the next one to sign in", async () => {
    const user = userEvent.setup();
    serveHost(4);
    const host = setUpHost();
    mountPage();
    await expectCost("$3.00");
    await user.click(screen.getByTestId("usage-host-filter"));
    await user.click(
      await screen.findByTestId("usage-host-filter-option-host-a"),
    );
    await expectCost("$1.00");
    await openTransactions();
    expect(await screen.findByText("Voice minutes")).toBeTruthy();

    creditsAuth.listCreditTransactions.mockResolvedValue(
      transactionsAnswer([], null),
    );
    const before = host.requests.length;
    const release = host.holdSummaries();
    act(() => signIn("u2", []));

    expect(
      screen.getByRole("tab", { name: "Models" }).getAttribute("aria-selected"),
    ).toBe("true");
    expect(screen.queryByText("Voice minutes")).toBeNull();
    expect(screen.queryByTestId("usage-cost-figure")).toBeNull();
    release();
    await expectCost("$3.00");
    for (const request of host.requests.slice(before)) {
      expect(request.hostId ?? null).toBeNull();
    }
    expect(screen.getByTestId("usage-host-filter").textContent).toContain(
      "All computers",
    );
  });
});

describe("Settings › Usage while the sign-in is not confirmed", () => {
  it("reads only what is under no environment from the computer's own records", async () => {
    serveHost(4);
    const host = setUpHost();
    loseConfirmation("u1");
    mountPage();

    await expectCost("$3.00");
    expect(note()).toBe("Only your usage outside any environment.");
    for (const request of host.requests) {
      expect(request).toMatchObject({
        owner: { kind: "none" },
        plane: "local-only",
      });
    }
    expect(transactionsTab()).toBeNull();
  });

  it("drops a team's figure for a line, and asks for no share of it", async () => {
    serveHost(4);
    const host = setUpHost();
    // With no roster before or after, the list just read still holds the team.
    signIn("u1", []);
    pickTeam(ACME);
    mountPage();
    await expectCost("$8.00");

    const before = host.requests.length;
    act(() => loseConfirmation("u1"));

    expect(await screen.findByText("Couldn't read acme's usage.")).toBeTruthy();
    expect(screen.queryByTestId("usage-cost-figure")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(host.requests.slice(before)).toEqual([]);
  });

  it("offers no Retry for a team that is gone, since its list can't be read again", async () => {
    serveHost(4);
    setUpHost();
    signIn("u1", []);
    listCreditsEnvironments(creditsAuth, []);
    pickTeam(ACME);
    mountPage();
    expect(
      await screen.findByText("You don't have access to this team."),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();

    act(() => loseConfirmation("u1"));

    expect(
      screen.getByText("You don't have access to this team."),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("can't read a computer other than the one that answers", async () => {
    serveHost(4);
    const host = setUpHost();
    loseConfirmation("u1");
    pickLocal("host-a");
    mountPage();

    expect(
      await screen.findByText("Couldn't read studio's usage."),
    ).toBeTruthy();
    expect(host.requests).toEqual([]);
  });
});

describe("Settings › Usage transactions", () => {
  it("offers the tab on Personal and on a computer, which Personal's credit pays for, and none on a team", async () => {
    const paidByPersonal = "These are paid from your Personal credit.";
    serveHost(4);
    setUpHost();
    mountPage();
    await expectCost("$3.00");
    expect(transactionsTab()).not.toBeNull();

    act(() => pickTeam(ACME));
    await expectCost("$8.00");
    expect(transactionsTab()).toBeNull();

    act(() => pickLocal(HOST_ID));
    await waitFor(() => expect(note()).toContain("studio"));
    const tabs = within(
      screen.getByRole("tablist", { name: "Usage" }),
    ).getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent)).toEqual([
      "Models",
      "Transactions",
    ]);
    expect(creditsAuth.listCreditTransactions).not.toHaveBeenCalled();

    await openTransactions();
    expect(await screen.findByText("Voice minutes")).toBeTruthy();
    expect(screen.getByText(paidByPersonal)).toBeTruthy();

    act(() => pickPersonal());
    expect(await screen.findByText("Voice minutes")).toBeTruthy();
    expect(screen.queryByText(paidByPersonal)).toBeNull();
  });

  it.each([
    {
      name: "no host is connected",
      arrange: () => {
        usageHost.hostId = null;
      },
      blocked: () => screen.findByText("No host connected"),
    },
    {
      name: "the host has no usage to report",
      arrange: () => {
        resetNegotiatedManifests();
        recordNegotiatedHostMethods(HOST_ID, ["epic.list"]);
      },
      blocked: () => screen.findByTestId("usage-unsupported-notice"),
    },
    {
      name: "the host's answer is an error",
      arrange: (host: Harness) => host.failSummaries(),
      blocked: () => screen.findByTestId("usage-error-card"),
    },
  ])(
    "lists them when $name, and reads them only once the tab is opened",
    async ({ arrange, blocked }) => {
      serveHost(4);
      const host = setUpHost();
      arrange(host);
      mountPage();
      expect(await blocked()).toBeTruthy();
      expect(creditsAuth.listCreditTransactions).not.toHaveBeenCalled();

      await openTransactions();

      expect(await screen.findByText("Voice minutes")).toBeTruthy();
      expect(creditsAuth.listCreditTransactions).toHaveBeenCalledTimes(1);
    },
  );

  it("keeps the open list, without reading again, when the host's support changes", async () => {
    setUpHost();
    recordNegotiatedHostMethods(HOST_ID, ["epic.list"]);
    mountPage();
    await openTransactions();
    const table = await screen.findByTestId("usage-transactions");

    act(() => serveHost(4));
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));

    expect(screen.getByTestId("usage-transactions")).toBe(table);
    expect(creditsAuth.listCreditTransactions).toHaveBeenCalledTimes(1);
  });
});

describe("Settings › Usage in the page frame", () => {
  it("keeps a team that is gone picked, and says so with no figure and no read", async () => {
    serveHost(4);
    const host = setUpHost();
    signIn("u1", []);
    listCreditsEnvironments(creditsAuth, []);
    pickTeam(ACME);
    mount(
      <PersonalPageFrame section="usage">
        <UsageSettingsPanel />
      </PersonalPageFrame>,
    );

    expect(
      await screen.findByText("You don't have access to this team."),
    ).toBeTruthy();
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));

    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: TEAM_ID,
    });
    expect(screen.queryByTestId("usage-cost-figure")).toBeNull();
    expect(host.requests).toEqual([]);
    expect(host.sandboxReads()).toBe(0);
  });
});
