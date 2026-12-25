import {
  SPINNER,
  WAITING_LINE,
  CHANGED_LINE,
  verifierShape,
  RECEIPT,
  NEXT_PHASE_ID,
  type World,
  newWorld,
  servicesReads,
  mountGithubReturns,
  renderPage,
  githubItem,
  accountItem,
  pressConnect,
} from "./environment-connectors-github-test-support";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import {
  deliverConnectorReturn,
  refreshConnectorReturns,
} from "@/components/settings/environment/connector-return-broker";
import type { GithubChoice } from "@/hooks/environment/use-github-connect";
import type { TeamPageHarness } from "./team-configuration-test-support";
import {
  GITHUB_AUTHORIZE_URL,
  GITHUB_AWAITING_RESULT,
  githubAccount,
  githubCandidate,
  githubChooseResult,
  githubConnectedResult,
} from "./environment-connectors-support";
import {
  WIRE_LAUNCH_NONCE,
  WIRE_PHASE_ID,
  wireEnvelope,
  type ConnectorReturnWire,
  type ConnectorReturnWireOptions,
} from "./connector-return-runtime-test-support";

describe("the readback of a GitHub result", () => {
  const COMMITTED = githubAccount(2, { revision: 6 });

  function renderVisit(harness: TeamPageHarness) {
    const onReturn = vi.fn<(connected: boolean) => void>();
    const onConnected =
      vi.fn<
        (eventsInstallKey: string | null, github: GithubChoice | null) => void
      >();
    const visit = {
      environmentId: "env-a",
      catalogueId: "github",
      claimStart: () => false,
      onReturn,
      onConnected,
    };
    render(<EnvironmentMcpServersPage visit={visit} />, {
      wrapper: harness.Wrapper,
    });
    return { onReturn, onConnected };
  }

  /**
   * A visit that pressed Connect once. The attempt's status answers `result`
   * and moves the world to `fresh`, so a list read that began earlier cannot
   * hold the committed account.
   */
  async function pressedVisit(
    world: World,
    result: unknown,
    fresh: () => void,
  ) {
    const { harness, runtime } = await mountGithubReturns(world, "editor", {
      attempt: (call, operation) => {
        if (operation !== "status") return null;
        fresh();
        return wireEnvelope(call, result, WIRE_PHASE_ID);
      },
    });
    const visit = renderVisit(harness);
    fireEvent.click(
      await screen.findByRole("button", {
        name: /^Connect( another account)?$/u,
      }),
    );
    await waitFor(() => expect(runtime.opened).toEqual([WIRE_LAUNCH_NONCE]));
    return { harness, ...visit };
  }

  it("returns the exact committed account once, only after a read that began after the result agrees, and accepts a later revision", async () => {
    const world = newWorld([githubAccount(1, {})]);
    const later = { ...COMMITTED, revision: 7 };
    const { harness, onConnected, onReturn } = await pressedVisit(
      world,
      githubConnectedResult(COMMITTED),
      () => {
        world.accounts = [githubAccount(1, {}), later];
      },
    );
    expect(onConnected).not.toHaveBeenCalled();
    const reads = servicesReads(harness);

    act(() => {
      refreshConnectorReturns();
    });

    await waitFor(() => expect(onConnected).toHaveBeenCalledTimes(1));
    expect(servicesReads(harness)).toBeGreaterThan(reads);
    expect(onConnected).toHaveBeenCalledWith(COMMITTED.installKey, {
      kind: "connected",
      linkId: COMMITTED.linkId,
      ownershipGeneration: COMMITTED.ownershipGeneration,
      revision: COMMITTED.revision,
      installKey: COMMITTED.installKey,
    });
    expect(onReturn).not.toHaveBeenCalled();
    // A further return reads nothing and calls nothing again.
    act(() => {
      refreshConnectorReturns();
    });
    expect(onConnected).toHaveBeenCalledTimes(1);
  });

  it.each([
    {
      title: "another link",
      held: { ...COMMITTED, linkId: "99999999-0000-4000-8000-000000000009" },
    },
    {
      title: "another ownership generation",
      held: {
        ...COMMITTED,
        ownershipGeneration: "99999999-0000-4000-8000-000000000008",
      },
    },
    {
      title: "another install key",
      held: { ...COMMITTED, installKey: `github:${"9".repeat(64)}` },
    },
    { title: "a lower revision", held: { ...COMMITTED, revision: 5 } },
    {
      title: "an account that is not connected",
      held: {
        ...COMMITTED,
        status: "disconnected",
        statusReason: "github_reproving",
      } as const,
    },
  ])(
    "does not accept a result when the fresh read holds $title",
    async ({ held }) => {
      const world = newWorld([githubAccount(1, {})]);
      const { harness, onConnected, onReturn } = await pressedVisit(
        world,
        githubConnectedResult(COMMITTED),
        () => {
          world.accounts = [githubAccount(1, {}), held];
        },
      );
      const reads = servicesReads(harness);

      act(() => {
        refreshConnectorReturns();
      });

      expect(await screen.findByText(CHANGED_LINE)).toBeTruthy();
      expect(servicesReads(harness)).toBeGreaterThan(reads);
      expect(onConnected).not.toHaveBeenCalled();
      expect(onReturn).not.toHaveBeenCalled();
    },
  );

  it("does not accept a matching row that was cached before the result when the fresh read no longer holds it", async () => {
    // The cache already shows the account; the attempt's own read must not trust it.
    const world = newWorld([githubAccount(1, {}), COMMITTED]);
    const { harness, onConnected } = await pressedVisit(
      world,
      githubConnectedResult(COMMITTED),
      () => {
        world.accounts = [githubAccount(1, {})];
      },
    );
    const reads = servicesReads(harness);

    act(() => {
      refreshConnectorReturns();
    });

    expect(await screen.findByText(CHANGED_LINE)).toBeTruthy();
    expect(servicesReads(harness)).toBeGreaterThan(reads);
    expect(onConnected).not.toHaveBeenCalled();
  });

  it("records a request waiting for approval without connecting it or calling back", async () => {
    const world = newWorld([githubAccount(1, {})]);
    const { harness, onConnected } = await pressedVisit(
      world,
      GITHUB_AWAITING_RESULT,
      () => {
        world.accounts = [
          githubAccount(1, {}),
          githubAccount(2, {
            status: "awaiting_approval",
            statusReason: "github_install_requested",
          }),
        ];
      },
    );
    const reads = servicesReads(harness);

    act(() => {
      refreshConnectorReturns();
    });

    await waitFor(() =>
      expect(accountItem(document.body, "octo-2").textContent).toContain(
        "Waiting for a GitHub owner", // S1
      ),
    );
    expect(servicesReads(harness)).toBeGreaterThan(reads);
    expect(
      within(accountItem(document.body, "octo-2")).queryByText("Connected"),
    ).toBeNull();
    expect(onConnected).not.toHaveBeenCalled();
  });

  it("labels a connected account by its matching login, or by the approved fallback when GitHub names none", async () => {
    const unnamed = githubAccount(2, { revision: 6, accountLogin: null });
    const world = newWorld([githubAccount(1, {})]);
    const { onConnected } = await pressedVisit(
      world,
      githubConnectedResult(unnamed),
      () => {
        world.accounts = [githubAccount(1, {}), unnamed];
      },
    );

    act(() => {
      refreshConnectorReturns();
    });

    await waitFor(() => expect(onConnected).toHaveBeenCalledTimes(1));
    const page = document.body.textContent;
    expect(page).toContain("GitHub account"); // S10
    for (const never of [
      unnamed.linkId,
      unnamed.installKey ?? "",
      GITHUB_AUTHORIZE_URL,
    ])
      expect(page).not.toContain(never);
  });
});

describe("the GitHub account picker over the return wire", () => {
  const CANDIDATES = [githubCandidate(1), githubCandidate(2)];

  async function mountPicker(
    world: World,
    options: Partial<ConnectorReturnWireOptions>,
  ) {
    const returns = await mountGithubReturns(world, "editor", options);
    renderPage(returns.harness);
    const github = await githubItem();
    pressConnect(github);
    await waitFor(() =>
      expect(returns.runtime.opened).toEqual([WIRE_LAUNCH_NONCE]),
    );
    const attemptId = returns.wire.prepares().at(0)?.attemptId;
    if (attemptId === undefined || attemptId === null)
      throw new Error("No attempt was prepared.");
    act(() => {
      deliverConnectorReturn({ attemptId, receipt: RECEIPT });
    });
    // A tile gives way to a row, a new element, once connecting starts.
    return { ...returns, github: await githubItem(), attemptId };
  }

  function chooseCalls(wire: ConnectorReturnWire) {
    return wire.attemptCalls().filter((call) => call.operation === "choose");
  }

  it("offers one button per account login, with no type, id or link", async () => {
    const world = newWorld([]);
    const { github, harness } = await mountPicker(world, {
      attempt: (call, operation) =>
        operation === "redeem"
          ? wireEnvelope(
              call,
              githubChooseResult(CANDIDATES, true),
              WIRE_PHASE_ID,
            )
          : null,
    });

    expect(
      await within(github).findByRole("heading", {
        name: "Choose a GitHub account",
      }),
    ).toBeTruthy();
    for (const candidate of CANDIDATES)
      expect(
        within(github).getByRole("button", { name: candidate.accountLogin }),
      ).toBeTruthy();
    expect(
      within(github).getByRole("button", { name: "Another account" }),
    ).toBeTruthy();
    expect(within(github).getByRole("button", { name: "Cancel" })).toBeTruthy();
    const page = JSON.stringify([
      document.body.textContent,
      harness.queryClient
        .getQueryCache()
        .getAll()
        .map((q) => q.state.data),
    ]);
    for (const hidden of [
      CANDIDATES[0].accountType,
      CANDIDATES[0].installationId,
      GITHUB_AUTHORIZE_URL,
      RECEIPT,
    ])
      expect(page).not.toContain(hidden);
  });

  it("chooses an account with its installation and the current phase", async () => {
    const world = newWorld([]);
    const { github, wire } = await mountPicker(world, {
      attempt: (call, operation) =>
        operation === "redeem"
          ? wireEnvelope(
              call,
              githubChooseResult(CANDIDATES, true),
              WIRE_PHASE_ID,
            )
          : null,
    });

    fireEvent.click(
      await within(github).findByRole("button", {
        name: CANDIDATES[1].accountLogin,
      }),
    );

    await waitFor(() => expect(chooseCalls(wire)).toHaveLength(1));
    expect(chooseCalls(wire)[0].body).toEqual({
      verifier: verifierShape,
      phaseId: WIRE_PHASE_ID,
      choice: { kind: "github", installationId: CANDIDATES[1].installationId },
    });
  });

  it("sends the github-another choice only when another account is allowed", async () => {
    const world = newWorld([]);
    const allowed = await mountPicker(world, {
      attempt: (call, operation) =>
        operation === "redeem"
          ? wireEnvelope(
              call,
              githubChooseResult(CANDIDATES, true),
              WIRE_PHASE_ID,
            )
          : null,
    });
    fireEvent.click(
      await within(allowed.github).findByRole("button", {
        name: "Another account",
      }),
    );
    await waitFor(() => expect(chooseCalls(allowed.wire)).toHaveLength(1));
    expect(chooseCalls(allowed.wire)[0].body).toEqual({
      verifier: verifierShape,
      phaseId: WIRE_PHASE_ID,
      choice: { kind: "github-another" },
    });
  });

  it("disables every choice and shows progress while a choice is pending, keeping the labels and Cancel", async () => {
    const world = newWorld([]);
    const held = Promise.withResolvers<void>();
    const { github, wire } = await mountPicker(world, {
      attempt: (call, operation) => {
        if (operation === "redeem")
          return wireEnvelope(
            call,
            githubChooseResult(CANDIDATES, true),
            WIRE_PHASE_ID,
          );
        if (operation === "choose")
          return held.promise.then(() =>
            wireEnvelope(call, { kind: "waiting" }, WIRE_PHASE_ID),
          );
        return null;
      },
    });
    const heading = await within(github).findByRole("heading", {
      name: "Choose a GitHub account",
    });
    const picker = heading.parentElement;
    if (!picker) throw new Error("No picker controls.");
    expect(picker.querySelectorAll(SPINNER)).toHaveLength(0);

    fireEvent.click(
      within(github).getByRole("button", { name: CANDIDATES[0].accountLogin }),
    );

    await waitFor(() => expect(chooseCalls(wire)).toHaveLength(1));
    await waitFor(() =>
      expect(picker.querySelectorAll(SPINNER)).toHaveLength(1),
    );
    for (const name of [
      CANDIDATES[0].accountLogin,
      CANDIDATES[1].accountLogin,
      "Another account",
    ])
      expect(within(github).getByRole("button", { name })).toHaveProperty(
        "disabled",
        true,
      );
    expect(
      within(github).getByRole("button", { name: "Cancel" }),
    ).toHaveProperty("disabled", false);

    held.resolve();
    // The picker goes with its progress once the choice is answered.
    await waitFor(() => expect(picker.isConnected).toBe(false));
    expect(await within(github).findByText(WAITING_LINE)).toBeTruthy();
    expect(chooseCalls(wire)).toHaveLength(1);
  });

  it("shows no Another account button when it is not allowed", async () => {
    const world = newWorld([]);
    const { github } = await mountPicker(world, {
      attempt: (call, operation) =>
        operation === "redeem"
          ? wireEnvelope(
              call,
              githubChooseResult(CANDIDATES, false),
              WIRE_PHASE_ID,
            )
          : null,
    });

    await within(github).findByRole("heading", {
      name: "Choose a GitHub account",
    });
    expect(
      within(github).queryByRole("button", { name: "Another account" }),
    ).toBeNull();
  });

  it("cancels the attempt from the picker", async () => {
    const world = newWorld([]);
    const { github, wire } = await mountPicker(world, {
      attempt: (call, operation) =>
        operation === "redeem"
          ? wireEnvelope(
              call,
              githubChooseResult(CANDIDATES, true),
              WIRE_PHASE_ID,
            )
          : null,
    });

    // The waiting row has its own Cancel: act on the picker's, once it shows.
    await within(github).findByRole("heading", {
      name: "Choose a GitHub account",
    });
    fireEvent.click(within(github).getByRole("button", { name: "Cancel" }));

    await waitFor(() =>
      expect(
        wire.attemptCalls().filter((call) => call.operation === "cancel"),
      ).toHaveLength(1),
    );
    expect(chooseCalls(wire)).toEqual([]);
  });

  it("shows no picker and sends no choice for an empty list that allows no other account, and reads the attempt back instead", async () => {
    const world = newWorld([]);
    const { github, wire } = await mountPicker(world, {
      attempt: (call, operation) =>
        operation === "redeem"
          ? wireEnvelope(call, githubChooseResult([], false), WIRE_PHASE_ID)
          : null,
    });
    const operations = () => wire.attemptCalls().map((call) => call.operation);

    // The unreadable answer is uncertain, so the attempt is read back.
    await waitFor(() =>
      expect(operations().slice(0, 2)).toEqual(["redeem", "status"]),
    );
    expect(await within(github).findByText(WAITING_LINE)).toBeTruthy();
    expect(
      within(github).queryByRole("heading", {
        name: "Choose a GitHub account",
      }),
    ).toBeNull();
    expect(chooseCalls(wire)).toEqual([]);
  });

  it("sends nothing from a picker whose phase a status read has moved", async () => {
    const world = newWorld([]);
    let moved = false;
    const { github, wire } = await mountPicker(world, {
      attempt: (call, operation) => {
        if (operation === "redeem")
          return wireEnvelope(
            call,
            githubChooseResult(CANDIDATES, true),
            WIRE_PHASE_ID,
          );
        if (operation === "status" && moved)
          return wireEnvelope(call, { kind: "waiting" }, NEXT_PHASE_ID);
        return null;
      },
    });
    const stale = await within(github).findByRole("button", {
      name: CANDIDATES[0].accountLogin,
    });
    moved = true;

    act(() => {
      refreshConnectorReturns();
    });
    await waitFor(() =>
      expect(
        within(github).queryByRole("heading", {
          name: "Choose a GitHub account",
        }),
      ).toBeNull(),
    );
    fireEvent.click(stale);

    expect(chooseCalls(wire)).toEqual([]);
  });
});
