import {
  APPROVED_ACCOUNT,
  DISCONNECTED_ACCOUNT,
  WAITING_ACCOUNT,
  json,
  newWorld,
  posts,
  servicesReads,
  topConnects,
  mountGithub,
  renderPage,
  renderVisit,
  githubItem,
} from "./environment-connectors-github-test-support";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { TeamPageHarness } from "./team-configuration-test-support";
import {
  GITHUB_PATHS,
  GITHUB_SELECTION_VERSION,
  githubAccount,
} from "./environment-connectors-support";

const LINK = "Link my account";
const UNLINK = "Unlink";
const ROLES = ["editor", "viewer"] as const;

const UNCONNECTED = [
  { state: "no account", accounts: [] },
  { state: "a request waiting for an owner", accounts: [WAITING_ACCOUNT] },
  { state: "an approved account", accounts: [APPROVED_ACCOUNT] },
  { state: "a disconnected account", accounts: [DISCONNECTED_ACCOUNT] },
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
      "offers neither Link my account nor Unlink beside $state when the viewer is not linked, and its one Connect stays",
      async ({ accounts }) => {
        const github = await loadedGithub(
          mountGithub(newWorld([...accounts]), "editor", [], []),
        );

        expect(topConnects(github).map((button) => button.textContent)).toEqual(
          ["Connect"],
        );
        expect(within(github).queryAllByRole("listitem")).toHaveLength(
          accounts.length,
        );
        expect(buttonsNamed(github, LINK)).toEqual([]);
        expect(buttonsNamed(github, UNLINK)).toEqual([]);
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
      "offers Link my account and no Unlink beside $state when the viewer is not linked",
      async ({ accounts }) => {
        const github = await loadedGithub(
          mountGithub(newWorld([...accounts]), role, [], []),
        );

        expect(buttonsNamed(github, LINK)).toHaveLength(1);
        expect(buttonsNamed(github, UNLINK)).toEqual([]);
      },
    );
  });

  // The editor's Unlink beside a connected account is the actions file's case.
  it.each([
    {
      role: "viewer",
      state: "a connected account",
      accounts: [githubAccount(1, {})],
      linksAfterUnlink: 1,
    },
    {
      role: "viewer",
      state: "no account",
      accounts: [],
      linksAfterUnlink: 0,
    },
    {
      role: "editor",
      state: "no account",
      accounts: [],
      linksAfterUnlink: 0,
    },
  ] as const)(
    "offers Unlink, never Link my account, to a linked $role beside $state, unlinks only after the confirmation, and then shows $linksAfterUnlink Link my account",
    async ({ role, accounts, linksAfterUnlink }) => {
      const world = newWorld([...accounts]);
      world.personLinked = true;
      const harness = mountGithub(world, role, [], []);
      harness.cloudResponses.set(`POST ${GITHUB_PATHS.unlink}`, () => {
        world.personLinked = false;
        return json(200, { status: "unlinked" });
      });
      const github = await loadedGithub(harness);
      expect(buttonsNamed(github, LINK)).toEqual([]);

      fireEvent.click(within(github).getByRole("button", { name: UNLINK }));

      const dialog = await screen.findByRole("dialog");
      expect(within(dialog).getByText("Unlink GitHub?")).toBeTruthy();
      expect(
        within(dialog).getByText(
          "Unlinks it in every environment. Bots and sandboxes lose access through it.",
        ),
      ).toBeTruthy();
      expect(posts(harness, GITHUB_PATHS.unlink)).toHaveLength(0);
      fireEvent.click(within(dialog).getByRole("button", { name: UNLINK }));

      await waitFor(() =>
        expect(posts(harness, GITHUB_PATHS.unlink)).toHaveLength(1),
      );
      expect(posts(harness, GITHUB_PATHS.unlink)[0].body).toEqual({
        selectionVersion: GITHUB_SELECTION_VERSION,
      });
      // The row shows what the fresh read says: Link only beside a connected account.
      const refreshed = await githubItem();
      await waitFor(() => expect(buttonsNamed(refreshed, UNLINK)).toEqual([]));
      await waitFor(() =>
        expect(buttonsNamed(refreshed, LINK)).toHaveLength(linksAfterUnlink),
      );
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
