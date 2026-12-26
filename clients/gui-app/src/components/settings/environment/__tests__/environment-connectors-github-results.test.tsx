import {
  CHANGED_LINE,
  type World,
  newWorld,
  servicesReads,
  mountGithubReturns,
  accountItem,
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
import { refreshConnectorReturns } from "@/components/settings/environment/connector-return-broker";
import type { GithubChoice } from "@/hooks/environment/use-github-connect";
import type { TeamPageHarness } from "./team-configuration-test-support";
import {
  GITHUB_AUTHORIZE_URL,
  GITHUB_AWAITING_RESULT,
  githubAccount,
  githubConnectedResult,
} from "./environment-connectors-support";
import {
  WIRE_LAUNCH_NONCE,
  WIRE_PHASE_ID,
  wireEnvelope,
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
