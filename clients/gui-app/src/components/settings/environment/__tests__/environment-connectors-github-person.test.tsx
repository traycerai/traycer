import {
  APPROVED_ACCOUNT,
  DISCONNECTED_ACCOUNT,
  WAITING_ACCOUNT,
  newWorld,
  servicesReads,
  githubMenu,
  mountGithub,
  renderPage,
  githubItem,
} from "./environment-connectors-github-test-support";
import { offeredBy } from "./connector-list-test-support";
import { waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { TeamPageHarness } from "./team-configuration-test-support";
import { githubAccount } from "./environment-connectors-support";

const UNCONNECTED = [
  { state: "no account", accounts: [], top: "Connect" },
  {
    state: "a request waiting for an owner",
    accounts: [WAITING_ACCOUNT],
    top: "Connect another account",
  },
  {
    state: "an approved account",
    accounts: [APPROVED_ACCOUNT],
    top: "Connect another account",
  },
  {
    state: "a disconnected account",
    accounts: [DISCONNECTED_ACCOUNT],
    top: "Connect another account",
  },
];

/** The GitHub item once the accounts read has answered and nothing is in flight. */
async function loadedGithub(harness: TeamPageHarness): Promise<HTMLElement> {
  renderPage(harness);
  await waitFor(() => expect(servicesReads(harness)).toBeGreaterThan(0));
  await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
  return githubItem();
}

describe("what the GitHub row offers", () => {
  describe("for an editor", () => {
    it.each(UNCONNECTED)(
      "keeps its one way to $top beside $state",
      async ({ accounts, top }) => {
        const github = await loadedGithub(
          mountGithub(newWorld([...accounts]), "editor", [], []),
        );

        // A tile or a "⋯": either way GitHub itself offers this and no more.
        expect(offeredBy(github)).toEqual([top]);
        expect(within(github).queryAllByRole("listitem")).toHaveLength(
          accounts.length,
        );
      },
    );
  });

  describe("for a viewer", () => {
    it.each(UNCONNECTED)(
      "offers nothing to press beside $state",
      async ({ accounts }) => {
        const github = await loadedGithub(
          mountGithub(newWorld([...accounts]), "viewer", [], []),
        );

        expect(within(github).queryAllByRole("listitem")).toHaveLength(
          accounts.length,
        );
        // The tile of a person who can't change connectors takes no press.
        for (const button of within(github).queryAllByRole("button"))
          expect(button).toHaveProperty("disabled", true);
        expect(githubMenu()).toEqual([]);
      },
    );
  });

  describe.each([
    { state: "one connected account", accounts: [githubAccount(1, {})] },
    {
      state:
        "a connected account beside a request waiting and a disconnected one",
      accounts: [
        githubAccount(1, {}),
        githubAccount(2, {
          status: "awaiting_approval",
          statusReason: "github_install_requested",
        }),
        githubAccount(3, {
          status: "disconnected",
          statusReason: "github_reproving",
        }),
      ],
    },
  ])("beside $state, for a person with no link", ({ accounts }) => {
    it("gives an editor a menu that holds Connect another account alone", async () => {
      await loadedGithub(
        mountGithub(newWorld([...accounts]), "editor", [], []),
      );

      expect(githubMenu()).toEqual(["Connect another account"]);
    });

    it("gives a viewer no menu on GitHub's row", async () => {
      const github = await loadedGithub(
        mountGithub(newWorld([...accounts]), "viewer", [], []),
      );

      expect(
        within(github).queryByRole("button", { name: "More for GitHub" }),
      ).toBeNull();
    });
  });
});
