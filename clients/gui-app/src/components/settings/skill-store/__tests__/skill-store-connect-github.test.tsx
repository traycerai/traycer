import "../../../../../__tests__/test-browser-apis";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OpenLink } from "@/lib/links/open-link";
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { EnvironmentTransportRequest } from "@traycer-clients/shared/environment/environment-cloud";
import {
  CONNECTOR_RETRY_LINK_CAPABILITY,
  type GithubConnectorAccount,
  type GithubSignIn,
} from "@traycer/protocol/environment/connector-installs";
import { authRecordRegistry } from "@traycer/protocol/auth/registry";
import { loadRecord } from "@traycer/protocol/framework";
import { connectGithubAccountDirectly } from "@/hooks/environment/github-account-operations";
import { useGithubAccountsStore } from "@/stores/settings/github-accounts-store";
import { deliverConnectorReturn } from "@/components/settings/environment/connector-return-broker";
import {
  LAUNCH_PATH,
  WIRE_LAUNCH_NONCE,
  WIRE_PHASE_ID,
  mountConnectorReturns,
  wireEnvelope,
  wireJson,
  type ConnectorRuntimeFixture,
} from "@/components/settings/environment/__tests__/connector-return-runtime-test-support";
import type { TeamPageHarness } from "@/components/settings/environment/__tests__/team-configuration-test-support";
import {
  GITHUB_AUTHORIZE_URL,
  GITHUB_AWAITING_RESULT,
  GITHUB_CAPABILITY_HEADER,
  GITHUB_SELECTION_VERSION,
  githubConnectedLink,
  githubAccount,
  githubConnectedResult,
  githubRow,
  githubSelection,
} from "@/components/settings/environment/__tests__/environment-connectors-support";
import {
  BRANCH_SCAN_SOURCE,
  openAddSkillDialog,
  submitRepoInput,
} from "./skill-repository-import-test-support";
import { encoder, makeFile } from "./add-skill-test-support";
import {
  SkillStoreShell,
  SIGNED_IN_USER,
  answered,
  dropFiles,
  mountSkillsPage,
  unmountSkillsPage,
} from "./skill-store-test-support";

const linkOpen = vi.hoisted(() => ({
  openLink: vi.fn<OpenLink>(() => Promise.resolve()),
}));

// The spinner has no accessible name; a marker lets the cases see which control shows it.
vi.mock("@/components/ui/agent-spinning-dots", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/components/ui/agent-spinning-dots")
  >()),
  MutedAgentSpinner: () => <span data-testid="pending-spinner" />,
}));

vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => linkOpen.openLink,
}));

beforeEach(() => {
  __resetTabNavigationControllerForTesting();
  linkOpen.openLink.mockClear();
  window.localStorage.clear();
});

afterEach(() => {
  unmountSkillsPage();
  __resetTabNavigationControllerForTesting();
});

describe("Connect GitHub from an unreadable private repository", () => {
  const PRIVATE = "acme/private-skills";
  const PRIVATE_SCAN = {
    outcome: "unreadable",
    owner: "acme",
    repo: "private-skills",
    canConnect: true,
  } as const;
  const FOUND_SCAN = {
    outcome: "ok",
    source: BRANCH_SCAN_SOURCE,
    truncated: false,
    skills: [
      {
        name: "private-skill",
        description: "A skill from the private repository.",
        path: "skills/private-skill",
        alreadyHere: false,
        reserved: false,
      },
    ],
  } as const;
  const RECEIPT = "A".repeat(43);
  const VERIFIER_SHAPE = /^[A-Za-z0-9_-]{43}$/u;
  const verifierShape: unknown = expect.stringMatching(VERIFIER_SHAPE);

  type Redemption = "connected" | "awaiting" | "mismatch";

  /** What each redemption answers the claim with. */
  const REDEEM_RESULTS = {
    connected: githubConnectedResult(
      githubAccount(1, { status: "connected", revision: 3 }),
    ),
    awaiting: GITHUB_AWAITING_RESULT,
    mismatch: {
      kind: "refused",
      code: "github_identity_mismatch",
      reason: null,
    },
  } as const;

  interface PrivateImport {
    readonly user: UserEvent;
    readonly dialog: HTMLElement;
    readonly harness: TeamPageHarness;
    readonly runtime: ConnectorRuntimeFixture;
    readonly scans: () => number;
    readonly attemptId: () => string;
    /** Presses Connect GitHub and waits for the one launch the app opens. */
    readonly press: () => Promise<void>;
    /** The wire requests since `from`, as "METHOD route" in the order they were sent. */
    readonly steps: (from: number) => string[];
    readonly requests: (
      from: number,
      method: string,
      route: string,
    ) => readonly EnvironmentTransportRequest[];
    /** Hands the system browser's receipt to the app; false when no attempt owns it. */
    readonly deliver: () => boolean;
    readonly setAccounts: (accounts: GithubConnectorAccount[]) => void;
    /** The row's read says the person's GitHub user from here on. */
    readonly setSignIn: (signIn: GithubSignIn) => void;
    readonly redeem: (result: Redemption) => void;
  }

  function bodyOf(value: unknown): Record<string, unknown> {
    return typeof value === "object" && value !== null
      ? Object.fromEntries(Object.entries(value))
      : {};
  }

  function only<T>(items: readonly T[]): T {
    const [item] = items;
    if (items.length !== 1 || item === undefined) {
      throw new Error(`Expected one request, saw ${String(items.length)}.`);
    }
    return item;
  }

  function headerOf(
    request: EnvironmentTransportRequest,
    name: string,
  ): string | undefined {
    return Object.entries(request.headers).find(
      ([key]) => key.toLowerCase() === name,
    )?.[1];
  }

  /**
   * The Add skill dialog on a private repository: the first scan cannot read
   * it, the next one can. The cloud is the harness's fake of the v1 connect
   * wire for the environment the page is on, over the real return runtime.
   */
  async function openPrivateImport(
    environment: "team" | "personal",
    role: "owner" | "admin",
  ): Promise<PrivateImport> {
    const shell = new SkillStoreShell();
    let scans = 0;
    shell.onRepositoryScan = () => {
      scans += 1;
      return answered(scans === 1 ? PRIVATE_SCAN : FOUND_SCAN);
    };
    const { harness } = mountSkillsPage(shell, environment, role);
    validateSessionAsSkillViewer(harness);
    const { runtime } = await mountConnectorReturns(harness, {});
    bindSkillViewer(harness);
    const base = `/api/v3/environments/${String(shell.environmentId)}`;
    const returns = `${base}/connector-returns`;
    let accounts = [githubAccount(1, { status: "disconnected" })];
    let signIn: GithubSignIn | undefined;
    let redemption: Redemption = "connected";
    let attemptId = "";
    function envelope(request: EnvironmentTransportRequest, result: unknown) {
      return wireEnvelope(
        { provider: "github", attemptId, body: bodyOf(request.body) },
        result,
        WIRE_PHASE_ID,
      );
    }
    harness.cloudResponses.set(`GET ${base}/connector-services`, () => {
      const row = githubRow(accounts, false);
      return wireJson(200, {
        connectors: [{ ...row, github: { ...row.github, signIn } }],
      });
    });
    harness.cloudResponses.set(`GET ${returns}/capabilities`, () =>
      wireJson(200, {
        version: 1,
        providers: ["github"],
        fixedMcpCatalogueIds: [],
      }),
    );
    harness.cloudResponses.set(`POST ${returns}/github/prepare`, (request) => {
      const prepared = bodyOf(request.body).attemptId;
      if (typeof prepared !== "string") {
        throw new Error("The prepare named no attempt.");
      }
      attemptId = prepared;
      harness.cloudResponses.set(
        `POST ${returns}/${attemptId}/redeem`,
        (call) => envelope(call, REDEEM_RESULTS[redemption]),
      );
      harness.cloudResponses.set(
        `POST ${returns}/${attemptId}/status`,
        (call) => envelope(call, { kind: "waiting" }),
      );
      return wireJson(200, {
        attemptId,
        expiresAtMs: Date.now() + 60_000,
      });
    });
    harness.cloudResponses.set(`POST ${returns}/github/start`, (request) =>
      envelope(request, {
        kind: "authorize",
        url: GITHUB_AUTHORIZE_URL,
        launchNonce: WIRE_LAUNCH_NONCE,
      }),
    );
    const user = userEvent.setup();
    const dialog = await openAddSkillDialog(user);
    await submitRepoInput(user, dialog, PRIVATE);
    return {
      user,
      dialog,
      harness,
      runtime,
      scans: () => scans,
      attemptId: () => attemptId,
      press: async () => {
        await user.click(
          await within(dialog).findByRole("button", { name: "Connect GitHub" }),
        );
        await waitFor(() =>
          expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]),
        );
      },
      steps: (from) =>
        harness.cloudRequests.slice(from).flatMap((request) => {
          const path = new URL(request.url).pathname;
          if (!path.startsWith(`${base}/`)) return [];
          const route = path
            .slice(base.length + 1)
            .replace(
              /^connector-returns\/(?!capabilities|github\/)[^/]+\//u,
              "connector-returns/:attempt/",
            );
          return route === "connector-services" ||
            route.startsWith("connector-returns/")
            ? [`${request.method} ${route}`]
            : [];
        }),
      requests: (from, method, route) =>
        harness.cloudRequests
          .slice(from)
          .filter(
            (request) =>
              request.method === method &&
              new URL(request.url).pathname === `${base}/${route}`,
          ),
      deliver: () => {
        let delivered = false;
        act(() => {
          delivered = deliverConnectorReturn({ attemptId, receipt: RECEIPT });
        });
        return delivered;
      },
      setAccounts: (next) => {
        accounts = next;
      },
      setSignIn: (next) => {
        signIn = next;
      },
      redeem: (next) => {
        redemption = next;
      },
    };
  }

  /** The return is answered and its fresh read is in: nothing is left in flight. */
  async function settled(page: PrivateImport, from: number) {
    await waitFor(() =>
      expect(page.steps(from)).toContain(
        "POST connector-returns/:attempt/redeem",
      ),
    );
    await waitFor(() => {
      expect(page.harness.queryClient.isFetching()).toBe(0);
      expect(page.harness.queryClient.isMutating()).toBe(0);
    });
  }

  const CONNECT_STEPS = [
    "GET connector-services",
    "GET connector-returns/capabilities",
    "POST connector-returns/github/prepare",
    "POST connector-returns/github/start",
  ];

  it("shows Connect GitHub for an admin on an unreadable private repository and omits it for a member", async () => {
    const adminShell = new SkillStoreShell();
    adminShell.onRepositoryScan = () =>
      answered({
        outcome: "unreadable",
        owner: "acme",
        repo: "private-skills",
        canConnect: true,
      });
    const { harness } = mountSkillsPage(adminShell, "team", "admin");
    bindSkillViewer(harness);
    harness.cloudResponses.set(
      `GET /api/v3/environments/${adminShell.environmentId}/connector-services`,
      () => ({
        status: 200,
        text: JSON.stringify({ connectors: [githubRow([], false)] }),
      }),
    );
    const user = userEvent.setup();
    const adminDialog = await openAddSkillDialog(user);

    dropFiles(adminDialog, [
      makeFile("notes.txt", encoder.encode("not a skill")),
    ]);
    expect(
      await within(adminDialog).findByText(
        "notes.txt is not a skill. It needs a SKILL.md with a name and a description.",
      ),
    ).toBeTruthy();

    await submitRepoInput(user, adminDialog, "acme/private-skills");

    expect(
      await within(adminDialog).findByText(
        "Traycer can't see this repository. If it is private, connect it.",
      ),
    ).toBeTruthy();
    expect(
      await within(adminDialog).findByRole("button", {
        name: "Connect GitHub",
      }),
    ).toBeTruthy();
    expect(linkOpen.openLink).not.toHaveBeenCalled();

    unmountSkillsPage();

    const memberShell = new SkillStoreShell();
    memberShell.reviewer = false;
    memberShell.onRepositoryScan = () =>
      answered({
        outcome: "unreadable",
        owner: "acme",
        repo: "private-skills",
        canConnect: false,
      });
    const { harness: memberHarness } = mountSkillsPage(
      memberShell,
      "team",
      "editor",
    );
    const memberDialog = await openAddSkillDialog(user);

    await submitRepoInput(user, memberDialog, "acme/private-skills");

    expect(
      await within(memberDialog).findByText(
        "Traycer can't see this repository. If it is private, ask an admin to connect it.",
      ),
    ).toBeTruthy();
    expect(
      within(memberDialog).queryByRole("button", { name: "Connect GitHub" }),
    ).toBeNull();
    expect(
      memberHarness.cloudRequests.filter((request) => {
        const path = new URL(request.url).pathname;
        return (
          path.endsWith("/connector-services") ||
          path.includes("/connector-returns/")
        );
      }),
    ).toEqual([]);
  });

  it.each([
    { environment: "team", role: "admin" },
    { environment: "personal", role: "owner" },
  ] as const)(
    "opens only the launch link, keeps the dialog and the input, and searches again once for the committed account ($environment)",
    async ({ environment, role }) => {
      const page = await openPrivateImport(environment, role);
      const row = githubRow(
        [githubAccount(1, { status: "disconnected" })],
        false,
      );
      const from = page.harness.cloudRequests.length;

      await page.press();

      // Only the dedicated launcher opens anything, and only the launch link.
      expect(page.runtime.launchPaths).toEqual([LAUNCH_PATH]);
      expect(linkOpen.openLink).not.toHaveBeenCalled();
      expect(page.steps(from)).toEqual(CONNECT_STEPS);
      const freshRead = only(page.requests(from, "GET", "connector-services"));
      const prepared = only(
        page.requests(from, "POST", "connector-returns/github/prepare"),
      );
      const started = only(
        page.requests(from, "POST", "connector-returns/github/start"),
      );
      expect(headerOf(freshRead, GITHUB_CAPABILITY_HEADER.name)).toBe(
        `${GITHUB_CAPABILITY_HEADER.value},connector-return`,
      );
      for (const request of [prepared, started]) {
        expect(headerOf(request, GITHUB_CAPABILITY_HEADER.name)).toBe(
          `${GITHUB_CAPABILITY_HEADER.value},${CONNECTOR_RETRY_LINK_CAPABILITY}`,
        );
      }
      expect(prepared.body).toEqual({
        attemptId: page.attemptId(),
        challenge: verifierShape,
        scheme: "traycer-dev",
        purpose: "install",
        selection: githubSelection(row),
      });
      expect(started.body).toEqual({
        attemptId: page.attemptId(),
        verifier: verifierShape,
      });
      // The provider's own page never reaches the DOM, the stores or the caches.
      const kept = JSON.stringify([
        page.runtime.opened,
        page.runtime.saved(),
        page.harness.queryClient
          .getQueryCache()
          .getAll()
          .map((query) => query.state.data),
        page.harness.queryClient
          .getMutationCache()
          .getAll()
          .map((mutation) => mutation.state.variables),
      ]);
      expect(kept).not.toContain(GITHUB_AUTHORIZE_URL);
      expect(document.body.textContent).not.toContain(GITHUB_AUTHORIZE_URL);

      // Connect stays on the dialog while the visit lasts, held by native `disabled`.
      expect(
        within(page.dialog).getByRole("button", { name: "Connect GitHub" }),
      ).toHaveProperty("disabled", true);
      // Only the pressed Connect GitHub shows the spinner.
      expect(
        within(page.dialog)
          .getAllByRole("button")
          .filter(
            (button) =>
              button.querySelector('[data-testid="pending-spinner"]') !== null,
          ),
      ).toEqual([
        within(page.dialog).getByRole("button", { name: "Connect GitHub" }),
      ]);
      expect(screen.getByLabelText("From a repository")).toHaveProperty(
        "value",
        PRIVATE,
      );
      expect(page.scans()).toBe(1);

      page.setAccounts([
        githubAccount(1, { status: "connected", revision: 3 }),
      ]);
      expect(page.deliver()).toBe(true);

      expect(
        await within(page.dialog).findByText("private-skill"),
      ).toBeTruthy();
      expect(page.scans()).toBe(2);
      const steps = page.steps(from);
      expect(
        steps.filter((step) => step.endsWith("github/prepare")),
      ).toHaveLength(1);
      expect(
        steps.filter((step) => step.endsWith("github/start")),
      ).toHaveLength(1);
      expect(steps.filter((step) => step.endsWith("/redeem"))).toHaveLength(1);
      // The committed result is proved by a read that begins after it.
      expect(steps.lastIndexOf("GET connector-services")).toBeGreaterThan(
        steps.indexOf("POST connector-returns/:attempt/redeem"),
      );
    },
  );

  it("opens no browser for a known GitHub user, and searches again once the list's Connect lands", async () => {
    const page = await openPrivateImport("team", "admin");
    await within(page.dialog).findByRole("button", { name: "Connect GitHub" });
    page.setSignIn({
      status: "known",
      login: "octo-user",
      version: GITHUB_SELECTION_VERSION,
      severalUsers: false,
    });
    await act(() => page.harness.queryClient.invalidateQueries());
    const from = page.harness.cloudRequests.length;
    useGithubAccountsStore.setState({
      environments: new Map(),
      views: new Map(),
    });

    await page.user.click(
      within(page.dialog).getByRole("button", { name: "Connect GitHub" }),
    );

    const environment = [
      ...useGithubAccountsStore.getState().environments.entries(),
    ];
    expect(environment).toHaveLength(1);
    const [environmentId, { cloud, listOpen }] = environment[0];
    expect(listOpen).toBe(true);
    expect(page.runtime.opened).toEqual([]);
    expect(page.steps(from)).not.toContain(
      "POST connector-returns/github/prepare",
    );

    const account = githubAccount(1, { status: "connected", revision: 3 });
    page.harness.cloudResponses.set(
      `POST /api/v3/environments/${environmentId}/connector-installs/github/accounts/connect`,
      () =>
        wireJson(200, {
          kind: "connected",
          actionSnapshot: { tools: null, install: null },
          githubLink: githubConnectedLink(account),
        }),
    );
    page.setAccounts([account]);
    const listsView = vi.fn();
    // What the list's Connect does, from whichever view shows the list.
    await act(() =>
      connectGithubAccountDirectly(
        {
          client: page.harness.queryClient,
          cloud,
          environmentId,
          viewerId: useAuthStore.getState().contextMetadata?.userId ?? "",
        },
        {
          installationId: "111",
          accountLogin: "octo-1",
          accountType: "Organization",
        },
        GITHUB_SELECTION_VERSION,
        [listsView],
      ),
    );

    expect(await within(page.dialog).findByText("private-skill")).toBeTruthy();
    expect(page.scans()).toBe(2);
    // The view that shows the list is told with the one that opened it.
    expect(listsView).toHaveBeenCalledTimes(1);
  });

  it("creates no connector timer, reads the status once on a focus and writes nothing while the visit waits", async () => {
    const page = await openPrivateImport("team", "admin");
    const connect = await within(page.dialog).findByRole("button", {
      name: "Connect GitHub",
    });

    // Only intervals are fake, so waitFor, user-event and the query cache keep real timers.
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const baseline = vi.getTimerCount();
      const user = userEvent.setup({
        advanceTimers: async (ms) => {
          await vi.advanceTimersByTimeAsync(ms);
        },
      });
      await user.click(connect);
      await waitFor(() =>
        expect(page.runtime.opened).toEqual([WIRE_LAUNCH_NONCE]),
      );
      const sent = page.harness.cloudRequests.length;
      expect(vi.getTimerCount()).toBe(baseline);

      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5001);
      });

      // A real focus makes the page refetch its own reads, which re-arm the
      // Skills page's own refetch intervals, so the global timer count says
      // nothing about the connector. What it must not do is poll: after the
      // one status read the focus asked for, ten more seconds send neither a
      // write nor any other connect-wire request.
      const connectorWire = () =>
        page.harness.cloudRequests
          .slice(sent)
          .map(
            (request) => `${request.method} ${new URL(request.url).pathname}`,
          )
          .filter(
            (request) =>
              !request.startsWith("GET ") ||
              request.includes("/connector-returns/"),
          );
      const settled = connectorWire();
      expect(settled).toHaveLength(1);
      expect(settled[0]).toMatch(
        new RegExp(
          `^POST .*/connector-returns/${page.attemptId()}/status$`,
          "u",
        ),
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_001);
      });
      expect(connectorWire()).toEqual(settled);
    } finally {
      vi.useRealTimers();
    }
    expect(page.scans()).toBe(1);
  });

  it("does not search again while GitHub is still awaiting approval", async () => {
    const page = await openPrivateImport("team", "admin");
    const from = page.harness.cloudRequests.length;
    await page.press();
    page.redeem("awaiting");
    page.setAccounts([githubAccount(1, { status: "awaiting_approval" })]);

    expect(page.deliver()).toBe(true);
    await settled(page, from);

    expect(page.scans()).toBe(1);
  });

  it("does not search again when the fresh read names another account than the committed link", async () => {
    const page = await openPrivateImport("team", "admin");
    const from = page.harness.cloudRequests.length;
    await page.press();
    page.setAccounts([githubAccount(2, { status: "connected" })]);

    expect(page.deliver()).toBe(true);
    await settled(page, from);

    expect(page.scans()).toBe(1);
  });

  it("does not search again when the input changed while GitHub was open", async () => {
    const page = await openPrivateImport("team", "admin");
    const from = page.harness.cloudRequests.length;
    await page.press();
    page.setAccounts([githubAccount(1, { status: "connected", revision: 3 })]);

    await page.user.type(screen.getByLabelText("From a repository"), "x");
    page.deliver();
    await settled(page, from);

    expect(page.scans()).toBe(1);
  });

  it("does not search again, nor update a closed dialog, when the dialog closed before the return", async () => {
    const errors = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    try {
      const page = await openPrivateImport("team", "admin");
      const from = page.harness.cloudRequests.length;
      await page.press();
      page.setAccounts([
        githubAccount(1, { status: "connected", revision: 3 }),
      ]);

      await page.user.keyboard("{Escape}");
      await waitFor(() =>
        expect(screen.queryByRole("dialog", { name: "Add skill" })).toBeNull(),
      );
      page.deliver();
      await settled(page, from);

      expect(page.scans()).toBe(1);
      expect(errors).not.toHaveBeenCalled();
    } finally {
      errors.mockRestore();
    }
  });

  it("shows the failed line for an identity mismatch without a login", async () => {
    const page = await openPrivateImport("team", "admin");
    page.setAccounts([]);
    const from = page.harness.cloudRequests.length;
    await page.press();
    page.redeem("mismatch");

    expect(page.deliver()).toBe(true);
    await settled(page, from);

    expect(
      await within(page.dialog).findByText("Couldn't connect"),
    ).toBeTruthy();
    expect(
      page.steps(from).filter((step) => step.endsWith("github/prepare")),
    ).toHaveLength(1);
    expect(page.scans()).toBe(1);
  });
});

// The skill harness signs the viewer into the store, while connector reads
// also check the identity on the fake host's current sign-in.
function bindSkillViewer(harness: TeamPageHarness) {
  const era = harness.auth.currentAuthEra();
  vi.spyOn(harness.auth, "currentAuthEra").mockReturnValue({
    ...era,
    identity: SIGNED_IN_USER,
  });
}

/**
 * The skills harness mounts without a sign-in and without the team harness's
 * fake authn fetch, so the runner could not validate the family-bearing
 * session the return runtime ingests. It answers that session as the viewer
 * the page is signed in as, naming the teams the store holds when it is asked:
 * validation re-projects the shareable teams from the answer, so the mounted
 * team must stay in it.
 */
function validateSessionAsSkillViewer(harness: TeamPageHarness) {
  vi.spyOn(harness.runnerHost, "validateAuthTokenIdentity").mockImplementation(
    () =>
      Promise.resolve({
        kind: "valid",
        user: loadRecord(
          authRecordRegistry,
          "authenticated-user-response",
          {
            user: {
              id: SIGNED_IN_USER,
              name: "Me",
              providerId: "skill-test-provider",
              providerHandle: "skill-test-handle",
              providerType: "GITHUB",
              email: "me@example.test",
              avatarUrl: null,
              activatedAt: null,
              createdAt: "2024-01-01T00:00:00.000Z",
              updatedAt: "2024-01-01T00:00:00.000Z",
              lastSeenAt: null,
              privacyMode: false,
              isLearningEnabled: true,
            },
            userSubscription: {
              id: "skill-test-subscription",
              userID: SIGNED_IN_USER,
              orgID: null,
              teamID: null,
              customerId: "skill-test-customer",
              createdAt: "2024-01-01T00:00:00.000Z",
              updatedAt: "2024-01-01T00:00:00.000Z",
              subscriptionExpiry: null,
              trialEndsAt: null,
              subscriptionStatus: "FREE",
              hasPaymentMethod: false,
              isInTrial: false,
              rechargeRateSeconds: 0,
            },
            teamSubscriptions: useAuthStore
              .getState()
              .shareableTeams.map((team) => ({
                id: `skill-test-subscription-${team.teamId}`,
                userID: null,
                orgID: team.teamId,
                teamID: team.teamId,
                customerId: "skill-test-customer",
                createdAt: "2024-01-01T00:00:00.000Z",
                updatedAt: "2024-01-01T00:00:00.000Z",
                subscriptionExpiry: null,
                trialEndsAt: null,
                subscriptionStatus: "FREE",
                hasPaymentMethod: false,
                isInTrial: false,
                rechargeRateSeconds: 0,
                totalPlanCredits: 0,
                hasActiveBundle: false,
                bundleSummary: {
                  bundleTotal: 0,
                  bundleConsumed: 0,
                  bundleRemaining: 0,
                },
                team: {
                  id: team.teamId,
                  slug: team.slug,
                  avatarUrl: team.avatarUrl,
                  privacyMode: false,
                  createdAt: "2024-01-01T00:00:00.000Z",
                  updatedAt: "2024-01-01T00:00:00.000Z",
                },
              })),
            payAsYouGoUsage: { allowPayAsYouGo: false },
          },
          { major: 2, minor: 0 },
        ),
      }),
  );
}
