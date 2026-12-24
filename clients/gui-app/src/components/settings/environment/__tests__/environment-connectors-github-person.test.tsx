import {
  APPROVED_ACCOUNT,
  DISCONNECTED_ACCOUNT,
  WAITING_ACCOUNT,
  newWorld,
  servicesReads,
  topConnects,
  mountGithub,
  renderPage,
  renderVisit,
  githubItem,
} from "./environment-connectors-github-test-support";
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { TeamPageHarness } from "./team-configuration-test-support";
import { githubAccount } from "./environment-connectors-support";

const LINK = "Link my account";
const UNLINK = "Unlink";
const ROLES = ["editor", "viewer"] as const;

const UNCONNECTED = [
  { state: "no account", accounts: [], top: "Connect" },
  {
    state: "a request waiting for an owner",
    accounts: [WAITING_ACCOUNT],
    top: "Connect",
  },
  {
    state: "an approved account",
    accounts: [APPROVED_ACCOUNT],
    top: "Connect",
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

function buttonsNamed(scope: HTMLElement, name: string): HTMLElement[] {
  return within(scope).queryAllByRole("button", { name });
}

describe("the person control on the GitHub row", () => {
  describe("for an editor", () => {
    it.each(UNCONNECTED)(
      "offers no Link my account beside $state when the viewer is not linked, and keeps its one $top button",
      async ({ accounts, top }) => {
        const github = await loadedGithub(
          mountGithub(newWorld([...accounts]), "editor", [], []),
        );

        expect(topConnects(github).map((button) => button.textContent)).toEqual(
          [top],
        );
        expect(within(github).queryAllByRole("listitem")).toHaveLength(
          accounts.length,
        );
        expect(buttonsNamed(github, LINK)).toEqual([]);
      },
    );
  });

  describe("for a viewer", () => {
    it.each(UNCONNECTED)(
      "offers nothing to press beside $state when the viewer is not linked",
      async ({ accounts }) => {
        const github = await loadedGithub(
          mountGithub(newWorld([...accounts]), "viewer", [], []),
        );

        expect(within(github).queryAllByRole("listitem")).toHaveLength(
          accounts.length,
        );
        expect(within(github).queryAllByRole("button")).toEqual([]);
      },
    );
  });

  describe.each(ROLES)("for a %s", (role) => {
    it.each([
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
    ])(
      "offers Link my account beside $state when the viewer is not linked",
      async ({ accounts }) => {
        const github = await loadedGithub(
          mountGithub(newWorld([...accounts]), role, [], []),
        );

        expect(buttonsNamed(github, LINK)).toHaveLength(1);
      },
    );
  });

  it.each([
    {
      role: "viewer",
      state: "a connected account",
      accounts: [githubAccount(1, {})],
    },
    {
      role: "editor",
      state: "a connected account",
      accounts: [githubAccount(1, {})],
    },
    { role: "viewer", state: "no account", accounts: [] },
    { role: "editor", state: "no account", accounts: [] },
  ] as const)(
    "offers a linked $role neither Unlink nor Link my account beside $state",
    async ({ role, accounts }) => {
      const world = newWorld([...accounts]);
      world.personLinked = true;

      const github = await loadedGithub(mountGithub(world, role, [], []));

      expect(buttonsNamed(github, LINK)).toEqual([]);
      expect(buttonsNamed(github, UNLINK)).toEqual([]);
    },
  );

  describe("on a focused Connect visit", () => {
    it.each([
      { state: "an unlinked viewer beside a connected account", linked: false },
      { state: "a linked viewer beside a connected account", linked: true },
    ])("shows no person control to $state", async ({ linked }) => {
      const world = newWorld([githubAccount(1, {})]);
      world.personLinked = linked;
      const harness = mountGithub(world, "editor", [], []);

      renderVisit(harness);

      // The focused row rendered: its one Connect shows.
      expect(
        await screen.findByRole("button", { name: "Connect" }),
      ).toBeTruthy();
      expect(screen.queryByRole("button", { name: LINK })).toBeNull();
      expect(screen.queryByRole("button", { name: UNLINK })).toBeNull();
    });
  });
});
